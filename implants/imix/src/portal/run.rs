use anyhow::Result;
use eldritch_agent::Context;
use pb::c2::{CreatePortalRequest, CreatePortalResponse, create_portal_request};
use pb::portal::{BytesPayloadKind, Mote, mote::Payload};
use pb::trace::{TraceData, TraceEvent, TraceEventKind};
use portal_stream::{OrderedReader, PayloadSequencer};
use prost::Message;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc;
use transport::Transport;

use super::pty::PtyManager;
use crate::shell::manager::ShellManagerMessage;

use super::{bytes, fs, tcp, udp};

/// Context for a single stream ID
struct StreamContext {
    reader: OrderedReader,
    tx: mpsc::Sender<Mote>,
    is_fs: bool,
    /// Output sequencer shared between the FS handler and the dispatcher so
    /// dispatcher-generated terminal CLOSE stays contiguous with handler replies.
    fs_seq: Option<Arc<PayloadSequencer>>,
}

/// Maximum number of closed FS stream IDs remembered to drop stale, reordered
/// requests that arrive after a CLOSE.
const FS_TOMBSTONE_CAPACITY: usize = 256;
/// Per-FS-stream queue depth. FS dispatch never waits on this queue: when it is
/// full the stream is evicted instead of stalling the shared portal loop.
const FS_STREAM_QUEUE: usize = 100;

/// Prefix Tavern puts on every FS session stream ID it generates (see
/// `tavern/internal/portals/fs/websocket.go`). Used to recognize an FS stream
/// from its ID alone, independent of which payload type happens to arrive
/// first on it (reordering can put a non-FS control mote, e.g. a reordered
/// CLOSE, ahead of the stream's first FS request) and independent of whether
/// the stream has been created yet (e.g. a CLOSE reordered ahead of it).
const FS_STREAM_PREFIX: &str = "fs-";

fn is_fs_stream_id(stream_id: &str) -> bool {
    stream_id.starts_with(FS_STREAM_PREFIX)
}

/// Bounded FIFO set of recently closed/evicted FS stream IDs.
#[derive(Default)]
struct FsTombstones {
    order: VecDeque<String>,
    set: HashSet<String>,
}

impl FsTombstones {
    fn insert(&mut self, id: String) {
        if self.set.insert(id.clone()) {
            self.order.push_back(id);
            while self.order.len() > FS_TOMBSTONE_CAPACITY {
                if let Some(old) = self.order.pop_front() {
                    self.set.remove(&old);
                }
            }
        }
    }
    fn contains(&self, id: &str) -> bool {
        self.set.contains(id)
    }
}

fn close_mote(stream_id: &str, seq_id: u64) -> Mote {
    Mote {
        stream_id: stream_id.to_owned(),
        seq_id,
        payload: Some(Payload::Bytes(pb::portal::BytesPayload {
            kind: BytesPayloadKind::Close as i32,
            data: Vec::new(),
        })),
    }
}

/// Removes an FS stream and tombstones its ID — both done synchronously,
/// before this function returns — then hands the handler's `JoinHandle` to a
/// detached background task that aborts it, awaits its *actual* completion,
/// and (when `send_close` is set) only then emits a terminal CLOSE.
///
/// This function itself must never await the handler. `JoinHandle::abort()`
/// only *requests* cancellation: a handler stuck in non-cancellable
/// `spawn_blocking` host I/O (slow/hung FS mount) keeps running on its
/// blocking-pool thread regardless, and `.await`ing its `JoinHandle` inline
/// here — on the shared main portal `select!` loop — would stall dispatch of
/// every other stream (other FS sessions, PTY, Wisp, SSH, TCP/UDP, the
/// output-forwarding branch) for as long as that I/O takes, defeating the
/// entire point of the non-blocking FS queue. Doing the abort+await in a
/// spawned task keeps the main loop free to keep dispatching while a stalled
/// handler winds down in the background.
///
/// `fs_seq` is pulled out of the removed `StreamContext` before spawning, so
/// by the time the background task reaches `seq.next_seq_id()` the handler
/// is guaranteed to have been awaited to completion (and therefore can never
/// touch the sequencer again) — the CLOSE's sequence number cannot race or
/// be overtaken by anything the handler sends.
///
/// `send_close` is false for a Tavern-initiated graceful close (Tavern
/// already knows it is closing — nothing to echo back) and true for
/// dispatcher-initiated eviction (queue full/closed, or an `OrderedReader`
/// buffer fault), where Tavern needs the CLOSE to tear down the WebSocket
/// and fail every request still pending from the browser.
fn evict_fs_stream(
    stream_id: &str,
    streams: &mut HashMap<String, StreamContext>,
    tasks: &mut HashMap<String, tokio::task::JoinHandle<()>>,
    tombstones: &mut FsTombstones,
    out_tx: &mpsc::Sender<Mote>,
    send_close: bool,
) {
    let fs_seq = streams.remove(stream_id).and_then(|ctx| ctx.fs_seq);
    tombstones.insert(stream_id.to_owned());
    let task = tasks.remove(stream_id);
    let stream_id = stream_id.to_owned();
    let out_tx = out_tx.clone();
    tokio::spawn(async move {
        if let Some(task) = task {
            task.abort();
            let _ = task.await;
        }
        if !send_close {
            return;
        }
        let Some(seq) = fs_seq else { return };
        // Bounded: never wait forever for output capacity either.
        if let Ok(Ok(permit)) =
            tokio::time::timeout(std::time::Duration::from_secs(5), out_tx.reserve()).await
        {
            permit.send(close_mote(&stream_id, seq.next_seq_id()));
        }
    });
}

pub async fn run(
    context: Context,
    mut transport: Box<dyn Transport + Send + Sync>,
    shell_manager_tx: mpsc::Sender<ShellManagerMessage>,
) -> Result<()> {
    let (req_tx, req_rx) = mpsc::channel::<CreatePortalRequest>(100);
    let (resp_tx, mut resp_rx) = mpsc::channel::<CreatePortalResponse>(100);

    // Start transport loop
    // Note: We use a separate task for transport since it might be long-running
    let transport_handle = tokio::spawn(async move {
        if let Err(_e) = transport.create_portal(req_rx, resp_tx).await {
            #[cfg(feature = "print_debug")]
            log::error!("Portal transport error: {}", _e);
        }
        #[cfg(feature = "print_debug")]
        log::info!("Portal transport loop exited");
    });

    // Map of stream_id -> StreamContext
    // Each stream has its own OrderedReader and a sender to its handler task
    let mut streams: HashMap<String, StreamContext> = HashMap::new();

    // PTY Manager for handling PTY portal sessions
    let mut pty_manager = PtyManager::new();

    // Map to track running tasks
    let mut tasks = HashMap::new();
    let mut fs_tombstones = FsTombstones::default();

    // Channel for handler tasks to send outgoing motes back to main loop
    let (out_tx, mut out_rx) = mpsc::channel::<Mote>(100);

    let context_val = match &context {
        Context::Task(tc) => Some(create_portal_request::Context::TaskContext(tc.clone())),
        Context::ShellTask(stc) => Some(create_portal_request::Context::ShellTaskContext(
            stc.clone(),
        )),
    };

    // Send initial registration message
    if let Err(_e) = req_tx
        .send(CreatePortalRequest {
            context: context_val.clone(),
            mote: None,
        })
        .await
    {
        #[cfg(feature = "print_debug")]
        log::error!("Failed to send initial portal registration: {}", _e);
        return Err(anyhow::anyhow!(
            "Failed to send initial portal registration"
        ));
    }

    loop {
        tokio::select! {
            // Incoming message from C2 (via transport)
            msg = resp_rx.recv() => {
                match msg {
                    Some(resp) => {
                         #[allow(clippy::collapsible_if)]
                         if let Some(mote) = resp.mote {
                            // Handle global Close message
                            if let Some(Payload::Bytes(bytes_payload)) = &mote.payload {
                                if bytes_payload.kind == BytesPayloadKind::Close as i32 && mote.stream_id.is_empty() {
                                    #[cfg(feature = "print_debug")]
                                    log::info!("Received global close portal mote, shutting down portal loop");
                                    break;
                                }
                                if bytes_payload.kind == BytesPayloadKind::Keepalive as i32
                                    && !streams.get(&mote.stream_id).is_some_and(|ctx| ctx.is_fs)
                                {
                                    continue;
                                }
                            }

                            if let Err(_e) = handle_incoming_mote(mote, &mut streams, &out_tx, &mut tasks, &shell_manager_tx, &mut pty_manager, &mut fs_tombstones).await {
                                #[cfg(feature = "print_debug")]
                                log::error!("Error handling incoming mote: {}", _e);
                            }
                         }
                    }
                    None => {
                        // Transport closed
                        #[cfg(feature = "print_debug")]
                        log::info!("Transport channel closed (resp_rx), shutting down portal loop");
                        break;
                    }
                }
            }

            // Outgoing message from handler tasks
            msg = out_rx.recv() => {
                match msg {
                    Some(mote) => {
                        let context_val = match &context {
                            Context::Task(tc) => Some(create_portal_request::Context::TaskContext(tc.clone())),
                            Context::ShellTask(stc) => {
                                Some(create_portal_request::Context::ShellTaskContext(stc.clone()))
                            }
                        };
                        let req = CreatePortalRequest {
                            context: context_val,
                            mote: Some(mote),
                        };
                        if let Err(_e) = req_tx.send(req).await {
                            #[cfg(feature = "print_debug")]
                            log::error!("Failed to send outgoing mote to transport: {}", _e);
                            break;
                        }
                    }
                    None => {
                        #[cfg(feature = "print_debug")]
                        log::info!("Outgoing mote channel (out_rx) closed");
                        break; // All handlers closed? Unlikely.
                    }
                }
            }
        }
    }

    // Cleanup
    transport_handle.abort();
    for task in tasks.into_values() {
        task.abort();
    }

    Ok(())
}

async fn handle_incoming_mote(
    mut mote: Mote,
    streams: &mut HashMap<String, StreamContext>,
    out_tx: &mpsc::Sender<Mote>,
    tasks: &mut HashMap<String, tokio::task::JoinHandle<()>>,
    shell_manager_tx: &mpsc::Sender<ShellManagerMessage>,
    pty_manager: &mut PtyManager,
    fs_tombstones: &mut FsTombstones,
) -> Result<()> {
    let is_fs_payload = matches!(mote.payload, Some(Payload::Fs(_)));
    if is_fs_payload && mote.stream_id.is_empty() {
        // FS streams need an explicit ID; the empty ID is reserved for global control.
        return Ok(());
    }
    if is_fs_payload && !is_fs_stream_id(&mote.stream_id) {
        // FS payloads are only valid on `fs-` streams. Drop them so they can
        // never reach the generic (blocking) queue or spawn a non-FS handler.
        return Ok(());
    }
    if !streams.contains_key(&mote.stream_id) && fs_tombstones.contains(&mote.stream_id) {
        // Stream IDs are single-use session UUIDs: drop everything after a
        // CLOSE/eviction, including a request that arrives after its CLOSE.
        return Ok(());
    }
    let is_fs_stream = streams.get(&mote.stream_id).is_some_and(|ctx| ctx.is_fs);
    // Classified by ID so non-FS interception is also skipped before the
    // stream context exists (pre-creation Trace/Pty/PtyResize/Shell).
    let is_fs_id = is_fs_stream || is_fs_stream_id(&mote.stream_id);
    // Handle Trace Mote
    if !is_fs_id
        && let Some(Payload::Bytes(ref mut bytes_payload)) = mote.payload
        && bytes_payload.kind == BytesPayloadKind::Trace as i32
    {
        #[cfg(feature = "print_debug")]
        log::trace!("portal trace mote received: {:?}", &bytes_payload.clone());

        // 1. Add Agent Recv Event
        add_trace_event(&mut bytes_payload.data, TraceEventKind::AgentRecv)?;

        // 2. Add Agent Send Event
        add_trace_event(&mut bytes_payload.data, TraceEventKind::AgentSend)?;

        // 3. Echo back immediately
        out_tx
            .send(mote)
            .await
            .map_err(|e| anyhow::anyhow!("Failed to echo trace mote: {}", e))?;
        return Ok(());
    }

    // Handle PTY Mote (BytesPayload with PTY kind)
    if !is_fs_id
        && let Some(Payload::Bytes(ref bytes_payload)) = mote.payload
        && bytes_payload.kind == BytesPayloadKind::Pty as i32
    {
        let stream_id = mote.stream_id.clone();
        let data = bytes_payload.data.clone();
        pty_manager
            .handle_mote(stream_id, data, out_tx.clone())
            .await?;
        return Ok(());
    }

    // Handle PTY Resize Mote
    if !is_fs_id && let Some(Payload::PtyResize(ref pty_resize)) = mote.payload {
        let stream_id = mote.stream_id.clone();
        pty_manager
            .handle_resize(
                stream_id,
                pty_resize.rows as u16,
                pty_resize.cols as u16,
                out_tx.clone(),
            )
            .await?;
        return Ok(());
    }

    // Handle stream-scoped Close Mote (PTY close or stale unknown stream)
    if let Some(Payload::Bytes(ref bytes_payload)) = mote.payload
        && bytes_payload.kind == BytesPayloadKind::Close as i32
    {
        if is_fs_stream {
            // Tavern-initiated graceful close of an already-open FS session:
            // Tavern already knows it is closing, so there is nothing to
            // echo back — just free the local context. Never awaits the
            // handler (see `evict_fs_stream`): the main loop must stay free
            // to dispatch other streams even if this handler is stalled.
            evict_fs_stream(
                &mote.stream_id,
                streams,
                tasks,
                fs_tombstones,
                out_tx,
                false,
            );
            return Ok(());
        }
        if pty_manager
            .handle_close(&mote.stream_id, out_tx.clone())
            .await
        {
            return Ok(());
        }
        if !streams.contains_key(&mote.stream_id) {
            // CLOSE reordered ahead of the stream's first mote: remember it so the
            // late seq-0 request does not recreate (and leak) the stream. Only do
            // this for FS stream IDs (recognizable by the `fs-` prefix Tavern
            // puts on every FS session it opens, see FS_STREAM_PREFIX) — FS is the
            // only stream kind that is ever tombstoned, so blindly tombstoning any
            // unknown ID here would let a CLOSE that got reordered ahead of a
            // brand-new TCP/UDP stream's first packet permanently blackhole that
            // (legitimate, not-yet-seen) stream once its first packet arrives.
            if mote.seq_id > 0 && is_fs_stream_id(&mote.stream_id) {
                fs_tombstones.insert(mote.stream_id.clone());
            }
            return Ok(());
        }
    }

    // Handle Shell Mote
    let is_shell = matches!(mote.payload, Some(Payload::Shell(_)));
    if is_shell && !is_fs_id {
        let _ = shell_manager_tx.try_send(ShellManagerMessage::ProcessPortalPayload(
            mote,
            out_tx.clone(),
        ));
        return Ok(());
    }

    let stream_id = mote.stream_id.clone();

    // Get or create context
    if !streams.contains_key(&stream_id) {
        #[cfg(feature = "print_debug")]
        {
            let seq_id = mote.seq_id;
            let size = mote.payload.as_ref().map_or(0, |p| match p {
                Payload::Bytes(b) => b.data.len(),
                Payload::Tcp(t) => t.data.len(),
                Payload::Udp(u) => u.data.len(),
                Payload::Shell(s) => s.input.len(),
                Payload::Ssh(s) => s.data.len(),
                Payload::PtyResize(_) => 0,
                Payload::Fs(_) => 0,
            });
            log::info!("new portal stream {stream_id} seq={seq_id} size={size}");
        }

        // Create new stream context
        let (tx, rx) = mpsc::channel::<Mote>(FS_STREAM_QUEUE);
        let reader = OrderedReader::new();

        // Classify by stream ID, not by the first payload that happens to
        // arrive: reordering can put a non-FS control mote (e.g. a CLOSE)
        // ahead of an FS stream's first FS request, which would otherwise
        // misclassify the stream as non-FS for its whole lifetime (losing the
        // non-blocking queue, eviction, and tombstoning behavior FS needs).
        let is_fs = is_fs_stream_id(&stream_id);
        streams.insert(
            stream_id.clone(),
            StreamContext {
                reader,
                tx,
                is_fs,
                fs_seq: is_fs.then(|| Arc::new(PayloadSequencer::new(stream_id.clone()))),
            },
        );

        // Spawn a generic handler that processes the first packet to decide implementation.
        let out_tx_clone = out_tx.clone();
        let fs_seq = streams.get(&stream_id).and_then(|c| c.fs_seq.clone());
        let stream_id_clone = stream_id.clone();

        let task = tokio::spawn(async move {
            if let Err(_e) = stream_handler(stream_id_clone.clone(), rx, out_tx_clone, fs_seq).await
            {
                #[cfg(feature = "print_debug")]
                log::error!("Stream handler error for {}: {}", stream_id_clone, _e);
            }
            #[cfg(feature = "print_debug")]
            log::info!("Stream handler finished for {}", stream_id_clone);
        });
        tasks.insert(stream_id.clone(), task);
    }

    let ctx = streams.get_mut(&stream_id).unwrap();
    let is_fs = ctx.is_fs;
    // Only ever set (and acted on) for FS streams. Non-FS streams are never
    // evicted here — see the rationale below where it's checked — so for
    // them this just stops forwarding motes for the rest of this call.
    let mut evict = false;

    // Process through OrderedReader
    // Note: OrderedReader.process is synchronous, so we can call it here.
    let result = match ctx.reader.process(mote) {
        Ok(Some(ordered_motes)) => {
            for m in ordered_motes {
                if evict {
                    // Stream already failed: drop anything else ready to deliver.
                    continue;
                }
                if is_fs {
                    // Never await here: a hung host FS call must not freeze the
                    // shared portal loop (PTY/Wisp/SSH streams).
                    match ctx.tx.try_send(m) {
                        Ok(()) => {}
                        Err(mpsc::error::TrySendError::Full(_)) => {
                            #[cfg(feature = "print_debug")]
                            log::warn!("FS stream {} queue full, evicting", stream_id);
                            evict = true;
                        }
                        Err(mpsc::error::TrySendError::Closed(_)) => {
                            evict = true;
                        }
                    }
                } else if ctx.tx.send(m).await.is_err() {
                    // The handler task has already exited on its own (e.g. TCP/UDP
                    // connection closed and its handler returned). Matches
                    // pre-FS-queue behavior: just log and leave the stream/task
                    // entries in place. We deliberately do NOT evict non-FS
                    // streams here: `evict_fs_stream` aborts the *outer*
                    // `stream_handler` task, but TCP/UDP handlers (tcp::handle_tcp,
                    // udp::handle_udp) spawn their own *inner* socket-read task
                    // that the outer task merely owns a JoinHandle for. Aborting
                    // the outer task drops that JoinHandle without aborting the
                    // inner task, leaking it (and its socket) running forever in
                    // the background. Since the handler is already gone, there is
                    // nothing left to abort anyway.
                    #[cfg(feature = "print_debug")]
                    log::warn!("Stream handler closed for {}", stream_id);
                }
            }
            Ok(())
        }
        Ok(None) => Ok(()), // Buffered or duplicate
        Err(e) => {
            // Buffer overflow or timeout. For FS this is a terminal condition for
            // the stream, so evict it below. For non-FS, preserve prior behavior:
            // report the error and leave the stream/handler running as before —
            // evicting here would hit the same outer/inner task leak described
            // above for TCP/UDP.
            if is_fs {
                evict = true;
            }
            Err(e)
        }
    };
    if evict && is_fs {
        // Never awaits the handler here (see `evict_fs_stream`): the main
        // portal loop must keep dispatching other streams even if this
        // handler is stuck in non-cancellable blocking host I/O. Removal
        // from `streams`/`tasks` and the tombstone insert still happen
        // synchronously, before this call returns, so a replayed/reordered
        // mote for this stream is dropped immediately rather than racing the
        // background cleanup.
        evict_fs_stream(&stream_id, streams, tasks, fs_tombstones, out_tx, true);
    }
    result
}

fn add_trace_event(data: &mut Vec<u8>, kind: TraceEventKind) -> Result<()> {
    let mut trace_data = TraceData::decode(&data[..])?;
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_micros() as i64;

    trace_data.events.push(TraceEvent {
        kind: kind as i32,
        timestamp_micros: timestamp,
    });

    let mut buf = Vec::new();
    trace_data.encode(&mut buf)?;
    *data = buf;
    Ok(())
}

async fn stream_handler(
    stream_id: String,
    mut rx: mpsc::Receiver<Mote>,
    out_tx: mpsc::Sender<Mote>,
    fs_seq: Option<Arc<PayloadSequencer>>,
) -> Result<()> {
    // Wait for first message to determine type
    let first_mote = match rx.recv().await {
        Some(m) => m,
        None => return Ok(()),
    };

    let sequencer = PayloadSequencer::new(stream_id.clone());
    let fs_seq = fs_seq.unwrap_or_else(|| Arc::new(PayloadSequencer::new(stream_id.clone())));

    // FS streams (by ID) are routed exclusively to the FS handler with the
    // shared sequencer, whatever the first payload is (non-FS payloads get
    // an ordered EINVAL response there).
    if is_fs_stream_id(&stream_id) {
        return fs::handle_fs(first_mote, rx, out_tx, fs_seq).await;
    }

    // Determine handler based on payload
    if let Some(payload) = &first_mote.payload {
        match payload {
            Payload::Tcp(_) => tcp::handle_tcp(first_mote, rx, out_tx, sequencer).await,
            Payload::Udp(_) => udp::handle_udp(first_mote, rx, out_tx, sequencer).await,
            Payload::Fs(_) => fs::handle_fs(first_mote, rx, out_tx, fs_seq).await,
            Payload::Bytes(_) => bytes::handle_bytes(first_mote, rx, out_tx, sequencer).await,
            Payload::Shell(_) => {
                #[cfg(feature = "print_debug")]
                log::warn!("Shell payloads should have been intercepted before stream handler");
                Ok(())
            }
            Payload::Ssh(_) => {
                #[cfg(feature = "print_debug")]
                log::warn!("SSH payloads should be negotiated by Tavern before reaching agent");
                Ok(())
            }
            Payload::PtyResize(_) => {
                #[cfg(feature = "print_debug")]
                log::warn!("PTYResize payloads should have been intercepted before stream handler");
                Ok(())
            }
        }
    } else {
        #[cfg(feature = "print_debug")]
        log::warn!("Received mote with no payload for stream {}", stream_id);
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod fs_stream_tests {
    use super::*;
    use pb::portal::{BytesPayload, FsError, FsOperation, FsPayload, FsRequest, fs_payload};

    fn fs_request(stream_id: &str) -> Mote {
        Mote {
            stream_id: stream_id.to_owned(),
            seq_id: 0,
            payload: Some(Payload::Fs(FsPayload {
                body: Some(fs_payload::Body::Request(FsRequest {
                    request_id: 1,
                    operation: FsOperation::Getattr as i32,
                    path: b"/".to_vec(),
                    offset: 0,
                    size: 0,
                })),
            })),
        }
    }

    #[tokio::test]
    async fn fs_close_releases_context_and_allows_reopen() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);
        for i in 0..2 {
            // Stream IDs are single-use; each session gets a fresh one.
            let stream_id = format!("fs-session-{i}");
            let stream_id = stream_id.as_str();
            handle_incoming_mote(
                fs_request(stream_id),
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            )
            .await
            .unwrap();
            let reply = out_rx.recv().await.unwrap();
            assert_eq!(reply.stream_id, stream_id);
            assert_eq!(reply.seq_id, 0);
            assert_eq!(streams.len(), 1);
            assert_eq!(tasks.len(), 1);

            for (seq, payload) in [
                (1, Payload::Shell(Default::default())),
                (2, Payload::PtyResize(Default::default())),
                (
                    3,
                    Payload::Bytes(BytesPayload {
                        kind: BytesPayloadKind::Ping as i32,
                        data: Vec::new(),
                    }),
                ),
            ] {
                handle_incoming_mote(
                    Mote {
                        stream_id: stream_id.to_owned(),
                        seq_id: seq,
                        payload: Some(payload),
                    },
                    &mut streams,
                    &out_tx,
                    &mut tasks,
                    &shell_tx,
                    &mut pty_manager,
                    &mut tombstones,
                )
                .await
                .unwrap();
                let reply = tokio::time::timeout(std::time::Duration::from_secs(1), out_rx.recv())
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(reply.seq_id, seq);
                let Some(Payload::Fs(fs)) = reply.payload else {
                    panic!("expected FS reply");
                };
                let Some(fs_payload::Body::Response(response)) = fs.body else {
                    panic!("expected FS response");
                };
                assert_eq!(response.request_id, 0);
                assert_eq!(response.error, FsError::Einval as i32);
            }

            handle_incoming_mote(
                Mote {
                    stream_id: stream_id.to_owned(),
                    seq_id: 4,
                    payload: Some(Payload::Bytes(BytesPayload {
                        kind: BytesPayloadKind::Close as i32,
                        data: Vec::new(),
                    })),
                },
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            )
            .await
            .unwrap();
            assert!(streams.is_empty());
            assert!(tasks.is_empty());

            // A request replayed on the closed ID (even seq 0) is dropped.
            handle_incoming_mote(
                fs_request(stream_id),
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            )
            .await
            .unwrap();
            assert!(streams.is_empty() && tasks.is_empty());
        }
    }

    #[tokio::test]
    async fn close_reordered_before_first_request_does_not_leak_stream() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);
        let close = Mote {
            stream_id: "fs-early-close".to_owned(),
            seq_id: 1,
            payload: Some(Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Close as i32,
                data: Vec::new(),
            })),
        };
        for m in [close, fs_request("fs-early-close")] {
            handle_incoming_mote(
                m,
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            )
            .await
            .unwrap();
        }
        assert!(streams.is_empty() && tasks.is_empty());
        assert!(out_rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn full_fs_queue_does_not_block_and_evicts_with_tombstone() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (shell_tx, _shell_rx) = mpsc::channel(1);

        let fs_seq = Arc::new(PayloadSequencer::new("fs-hung"));
        // Simulate one earlier handler reply that consumed seq 0.
        assert_eq!(fs_seq.next_seq_id(), 0);
        // FS stream whose handler never drains (simulates a hung host FS call).
        let (tx, _rx_held) = mpsc::channel::<Mote>(1);
        streams.insert(
            "fs-hung".to_owned(),
            StreamContext {
                reader: OrderedReader::new(),
                tx,
                is_fs: true,
                fs_seq: Some(fs_seq.clone()),
            },
        );
        tasks.insert("fs-hung".to_owned(), tokio::spawn(std::future::pending()));
        // Unrelated stream must survive.
        let (other_tx, _other_rx) = mpsc::channel::<Mote>(1);
        streams.insert(
            "other".to_owned(),
            StreamContext {
                reader: OrderedReader::new(),
                tx: other_tx,
                is_fs: false,
                fs_seq: None,
            },
        );

        for seq in 0..3u64 {
            let mut m = fs_request("fs-hung");
            m.seq_id = seq;
            tokio::time::timeout(
                std::time::Duration::from_secs(1),
                handle_incoming_mote(
                    m,
                    &mut streams,
                    &out_tx,
                    &mut tasks,
                    &shell_tx,
                    &mut pty_manager,
                    &mut tombstones,
                ),
            )
            .await
            .expect("FS dispatch must not block")
            .unwrap();
        }
        assert!(!streams.contains_key("fs-hung"));
        assert!(!tasks.contains_key("fs-hung"));
        assert!(streams.contains_key("other"));
        assert!(tombstones.contains("fs-hung"));
        // Eviction emits a single terminal CLOSE (not a per-request EIO): Tavern's
        // FS session treats CLOSE as fatal and tears down the WebSocket, which
        // fails every request still pending on the browser side in one shot.
        let reply = out_rx.recv().await.unwrap();
        assert_eq!(reply.stream_id, "fs-hung");
        let Some(Payload::Bytes(b)) = reply.payload else {
            panic!("expected terminal CLOSE");
        };
        assert_eq!(b.kind, BytesPayloadKind::Close as i32);
        // Bridge-observable: contiguous with the one prior handler reply (seq 0).
        assert_eq!(reply.seq_id, 1);

        // Stale reordered request after eviction is dropped, not reopened.
        let mut stale = fs_request("fs-hung");
        stale.seq_id = 5;
        handle_incoming_mote(
            stale,
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(!streams.contains_key("fs-hung"));
        assert!(out_rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn empty_stream_id_fs_is_rejected() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, _out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);
        handle_incoming_mote(
            fs_request(""),
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(streams.is_empty() && tasks.is_empty());
    }

    #[test]
    fn tombstones_are_bounded() {
        let mut t = FsTombstones::default();
        for i in 0..(FS_TOMBSTONE_CAPACITY + 10) {
            t.insert(format!("s{i}"));
        }
        assert_eq!(t.set.len(), FS_TOMBSTONE_CAPACITY);
        assert!(!t.contains("s0"));
        assert!(t.contains(&format!("s{}", FS_TOMBSTONE_CAPACITY + 9)));
    }

    #[tokio::test]
    async fn close_is_delivered_even_when_output_channel_is_full() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(1);
        let (shell_tx, _shell_rx) = mpsc::channel(1);
        let fs_seq = Arc::new(PayloadSequencer::new("fs-hung"));
        assert_eq!(fs_seq.next_seq_id(), 0);
        let (tx, _rx_held) = mpsc::channel::<Mote>(1);
        streams.insert(
            "fs-hung".to_owned(),
            StreamContext {
                reader: OrderedReader::new(),
                tx,
                is_fs: true,
                fs_seq: Some(fs_seq),
            },
        );
        tasks.insert("fs-hung".to_owned(), tokio::spawn(std::future::pending()));
        // Output channel is already full with the handler's seq 0 reply.
        let mut filler = fs_request("fs-hung");
        filler.seq_id = 0;
        out_tx.try_send(filler).unwrap();

        for seq in 0..2u64 {
            let mut m = fs_request("fs-hung");
            m.seq_id = seq;
            tokio::time::timeout(
                std::time::Duration::from_secs(1),
                handle_incoming_mote(
                    m,
                    &mut streams,
                    &out_tx,
                    &mut tasks,
                    &shell_tx,
                    &mut pty_manager,
                    &mut tombstones,
                ),
            )
            .await
            .expect("must not block on full output channel")
            .unwrap();
        }
        assert!(!streams.contains_key("fs-hung"));
        assert_eq!(out_rx.recv().await.unwrap().seq_id, 0);
        // The terminal CLOSE couldn't fit when eviction happened (channel was
        // full), so it is retried from the bounded background task. It must
        // still land, sequenced right after the filler, once capacity frees up.
        let close = tokio::time::timeout(std::time::Duration::from_secs(1), out_rx.recv())
            .await
            .expect("deferred CLOSE must still be delivered")
            .unwrap();
        assert_eq!(close.seq_id, 1);
        let Some(Payload::Bytes(b)) = close.payload else {
            panic!("expected terminal CLOSE");
        };
        assert_eq!(b.kind, BytesPayloadKind::Close as i32);
    }

    /// (3) Non-FS streams must never be evicted by the dispatcher: aborting the
    /// outer `stream_handler` task would drop (not abort) a TCP/UDP handler's
    /// inner socket-read task, leaking it. This mirrors pre-FS-queue behavior:
    /// an `OrderedReader` buffer fault is reported but the stream/task survive.
    #[tokio::test]
    async fn non_fs_ordered_reader_error_does_not_evict_stream() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, _out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);

        let (tx, mut rx) = mpsc::channel::<Mote>(4);
        // Tiny buffer so two out-of-order motes deterministically overflow the
        // reader (no need to wait out the 5s stale-buffer timeout).
        let reader = OrderedReader::new().with_max_buffered_messages(1);
        streams.insert(
            "tcp-stream".to_owned(),
            StreamContext {
                reader,
                tx,
                is_fs: false,
                fs_seq: None,
            },
        );
        // Task is never aborted by eviction in this path; keep it alive so we
        // can assert it is untouched afterward.
        tasks.insert(
            "tcp-stream".to_owned(),
            tokio::spawn(async move { while rx.recv().await.is_some() {} }),
        );

        for seq in [5u64, 6u64] {
            let m = Mote {
                stream_id: "tcp-stream".to_owned(),
                seq_id: seq,
                payload: Some(Payload::Tcp(Default::default())),
            };
            let _ = handle_incoming_mote(
                m,
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            )
            .await;
        }

        // Non-FS: stream and its task must survive a reader error untouched.
        assert!(streams.contains_key("tcp-stream"));
        assert!(tasks.contains_key("tcp-stream"));
        assert!(!tombstones.contains("tcp-stream"));
        tasks.remove("tcp-stream").unwrap().abort();
    }

    /// (4) An unknown CLOSE for a non-FS-prefixed ID must not be tombstoned:
    /// doing so would permanently blackhole a legitimate TCP/UDP stream whose
    /// own CLOSE got reordered ahead of its first data packet.
    #[tokio::test]
    async fn unknown_close_without_fs_prefix_is_not_tombstoned() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, _out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);

        let reordered_close = Mote {
            stream_id: "tcp-session-1".to_owned(),
            seq_id: 1,
            payload: Some(Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Close as i32,
                data: Vec::new(),
            })),
        };
        handle_incoming_mote(
            reordered_close,
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(!tombstones.contains("tcp-session-1"));

        // The stream's real first packet, arriving after the reordered CLOSE,
        // must still be able to open the stream instead of being dropped.
        let first_packet = Mote {
            stream_id: "tcp-session-1".to_owned(),
            seq_id: 0,
            payload: Some(Payload::Tcp(Default::default())),
        };
        handle_incoming_mote(
            first_packet,
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(streams.contains_key("tcp-session-1"));
        tasks.remove("tcp-session-1").unwrap().abort();
    }

    /// (5) A non-FS mote (e.g. a reordered CLOSE) arriving first on an
    /// `fs-`-prefixed stream ID must not misclassify the stream as non-FS:
    /// classification is by ID prefix, not by the first payload's type.
    #[tokio::test]
    async fn fs_stream_classified_by_id_even_if_first_mote_is_not_fs_payload() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);

        // A non-FS Ping mote lands first (e.g. reordering) on an FS stream ID.
        let ping_first = Mote {
            stream_id: "fs-reordered".to_owned(),
            seq_id: 0,
            payload: Some(Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Ping as i32,
                data: Vec::new(),
            })),
        };
        handle_incoming_mote(
            ping_first,
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(streams.get("fs-reordered").unwrap().is_fs);
        let _ = out_rx.try_recv();
        tasks.remove("fs-reordered").unwrap().abort();
    }

    async fn recv_fs_response(out_rx: &mut mpsc::Receiver<Mote>) -> (u64, pb::portal::FsResponse) {
        let reply = tokio::time::timeout(std::time::Duration::from_secs(2), out_rx.recv())
            .await
            .unwrap()
            .unwrap();
        let Some(Payload::Fs(FsPayload {
            body: Some(fs_payload::Body::Response(r)),
        })) = reply.payload
        else {
            panic!("expected FS response");
        };
        (reply.seq_id as u64, r)
    }

    /// A malformed non-FS first mote (Ping, Tcp, Trace, Shell, Pty, PtyResize)
    /// at seq 0 on an `fs-` ID must route to the FS handler: ordered EINVAL at
    /// seq 0, then the valid FS request's response at seq 1, no non-FS handler.
    #[tokio::test]
    async fn malformed_first_mote_on_fs_id_gets_einval_then_fs_response() {
        let firsts = [
            Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Ping as i32,
                data: Vec::new(),
            }),
            Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Trace as i32,
                data: Vec::new(),
            }),
            Payload::Bytes(BytesPayload {
                kind: BytesPayloadKind::Pty as i32,
                data: Vec::new(),
            }),
            Payload::Tcp(Default::default()),
            Payload::Shell(Default::default()),
            Payload::PtyResize(Default::default()),
        ];
        for (i, first) in firsts.into_iter().enumerate() {
            let sid = format!("fs-malformed-{i}");
            let mut streams = HashMap::new();
            let mut tasks = HashMap::new();
            let mut pty_manager = PtyManager::new();
            let mut tombstones = FsTombstones::default();
            let (out_tx, mut out_rx) = mpsc::channel(8);
            let (shell_tx, mut shell_rx) = mpsc::channel(4);
            let mut valid = fs_request(&sid);
            valid.seq_id = 1;
            for m in [
                Mote {
                    stream_id: sid.clone(),
                    seq_id: 0,
                    payload: Some(first),
                },
                valid,
            ] {
                handle_incoming_mote(
                    m,
                    &mut streams,
                    &out_tx,
                    &mut tasks,
                    &shell_tx,
                    &mut pty_manager,
                    &mut tombstones,
                )
                .await
                .unwrap();
            }
            assert!(shell_rx.try_recv().is_err(), "case {i}: shell intercepted");
            assert!(streams.get(&sid).unwrap().is_fs);
            let (seq, r) = recv_fs_response(&mut out_rx).await;
            assert_eq!((seq, r.error), (0, FsError::Einval as i32), "case {i}");
            let (seq, r) = recv_fs_response(&mut out_rx).await;
            assert_eq!(
                (seq, r.request_id, r.error),
                (1, 1, FsError::Unspecified as i32),
                "case {i}"
            );
            assert!(out_rx.try_recv().is_err(), "case {i}: extra output");
            tasks.remove(&sid).unwrap().abort();
        }
    }

    /// FS payloads on a non-`fs-` stream ID are dropped: no stream/task created.
    #[tokio::test]
    async fn fs_payload_on_non_fs_id_is_dropped() {
        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(4);
        let (shell_tx, _shell_rx) = mpsc::channel(1);
        handle_incoming_mote(
            fs_request("tcp-not-fs"),
            &mut streams,
            &out_tx,
            &mut tasks,
            &shell_tx,
            &mut pty_manager,
            &mut tombstones,
        )
        .await
        .unwrap();
        assert!(streams.is_empty());
        assert!(tasks.is_empty());
        assert!(out_rx.try_recv().is_err());
    }

    /// Eviction must never await a stalled handler inline on the dispatcher.
    /// Models a handler that never yields back control on its own — e.g.
    /// stuck waiting on a hung host FS mount — with a task that awaits
    /// `std::future::pending()` forever. It only ever stops via cancellation,
    /// which `tokio` delivers by dropping the task's future; a guard held by
    /// the task sets a flag from its `Drop` impl, so "the handler is gone"
    /// can be checked deterministically (no wall-clock timing, which would
    /// be racy under load).
    ///
    /// Proves two things: (a) the dispatcher call that triggers eviction, and
    /// dispatch of a completely unrelated stream right after, both return
    /// immediately — they never await this task's `JoinHandle`, so neither
    /// blocks on the stalled handler; and (b) the terminal CLOSE is only
    /// ever observed once the handler is confirmed gone (the guard's `Drop`
    /// has already run by the time it arrives).
    #[tokio::test]
    async fn stalled_handler_does_not_block_dispatch_and_close_follows_handler_exit() {
        use std::sync::atomic::{AtomicBool, Ordering};

        struct FlagOnDrop(Arc<AtomicBool>);
        impl Drop for FlagOnDrop {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }

        let mut streams = HashMap::new();
        let mut tasks = HashMap::new();
        let mut pty_manager = PtyManager::new();
        let mut tombstones = FsTombstones::default();
        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (shell_tx, _shell_rx) = mpsc::channel(1);

        let handler_finished = Arc::new(AtomicBool::new(false));
        let guard = FlagOnDrop(handler_finished.clone());

        let fs_seq = Arc::new(PayloadSequencer::new("fs-stalled"));
        assert_eq!(fs_seq.next_seq_id(), 0); // simulate one prior handler reply
        let (tx, _rx_held) = mpsc::channel::<Mote>(1);
        streams.insert(
            "fs-stalled".to_owned(),
            StreamContext {
                reader: OrderedReader::new(),
                tx,
                is_fs: true,
                fs_seq: Some(fs_seq),
            },
        );
        tasks.insert(
            "fs-stalled".to_owned(),
            tokio::spawn(async move {
                // Never returns on its own; `guard` is only ever dropped when
                // this task's future itself is dropped, i.e. on cancellation.
                let _guard = guard;
                std::future::pending::<()>().await;
            }),
        );
        // Drive seq 0 through the OrderedReader: the stream's tx channel has
        // capacity 1, so this fills it (the stalled handler never drains it).
        // Then seq 1 overflows the full channel, forcing eviction.
        for seq in 0..2u64 {
            let mut m = fs_request("fs-stalled");
            m.seq_id = seq;
            tokio::time::timeout(
                std::time::Duration::from_millis(50),
                handle_incoming_mote(
                    m,
                    &mut streams,
                    &out_tx,
                    &mut tasks,
                    &shell_tx,
                    &mut pty_manager,
                    &mut tombstones,
                ),
            )
            .await
            .expect("dispatch that triggers eviction must not block on the stalled handler")
            .unwrap();
        }

        // Removal + tombstoning are synchronous: visible immediately. The
        // handler itself is still alive (its future is only dropped on
        // cancellation, which happens in the background).
        assert!(!streams.contains_key("fs-stalled"));
        assert!(!tasks.contains_key("fs-stalled"));
        assert!(tombstones.contains("fs-stalled"));
        assert!(!handler_finished.load(Ordering::SeqCst));

        // A completely unrelated stream, dispatched through the same maps
        // right after, must also proceed immediately: the stalled handler's
        // abort+await cleanup runs in the background, not on this path.
        tokio::time::timeout(
            std::time::Duration::from_millis(50),
            handle_incoming_mote(
                fs_request("fs-unrelated"),
                &mut streams,
                &out_tx,
                &mut tasks,
                &shell_tx,
                &mut pty_manager,
                &mut tombstones,
            ),
        )
        .await
        .expect("unrelated stream dispatch must not block on another stream's stalled handler")
        .unwrap();
        tasks.remove("fs-unrelated").unwrap().abort();

        // The terminal CLOSE for "fs-stalled" must eventually arrive, and by
        // the time it does, the handler must have already fully finished.
        let close = tokio::time::timeout(std::time::Duration::from_secs(1), out_rx.recv())
            .await
            .expect("terminal CLOSE must still be delivered once the handler exits")
            .unwrap();
        assert_eq!(close.stream_id, "fs-stalled");
        assert_eq!(close.seq_id, 1); // contiguous with the one prior handler reply
        let Some(Payload::Bytes(b)) = close.payload else {
            panic!("expected terminal CLOSE");
        };
        assert_eq!(b.kind, BytesPayloadKind::Close as i32);
        assert!(handler_finished.load(Ordering::SeqCst));
    }
}
