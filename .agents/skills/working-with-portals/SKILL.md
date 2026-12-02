---
name: working-with-portals
description: Comprehensive architecture, protocol, and development guide for Realm's Portal infrastructure, bidirectional gRPC streams, PubSub motes, SSH adapter, and imix agent TCP/UDP tunneling.
---

# Working with Portals

> [!IMPORTANT]
> **Self-Updating Contract**: Whenever you make changes to the portal infrastructure (including `tavern/internal/portals/...`, `tavern/internal/c2/api_create_portal.go`, `tavern/portals/...`, or `implants/imix/src/portal/...`), you **MUST** update this document to keep architectural contracts, sequence conventions, stream ID mappings, timeouts, and tests accurate for future agents.

---

## 1. Architectural Overview

Portals provide multiplexed, bi-directional proxying and pivoting capabilities through an agent (e.g. imix) to target internal networks (acting like an authenticated SOCKS5 proxy or protocol-specific pivot).

```mermaid
sequenceDiagram
    autonumber
    actor Operator as Operator (Browser/UI)
    participant TavernWS as Tavern (HTTP/WS Instance)
    participant PubSub as In-Memory PubSub / Topic Mux
    participant TavernGRPC as Tavern (gRPC Instance + ssh.Mux)
    participant Agent as Imix Agent (Target Host)
    participant Remote as Internal Destination (SSH/TCP Server)

    Note over Agent,TavernGRPC: 1. Portal Established
    Agent->>TavernGRPC: gRPC CreatePortal() [Bidirectional Stream]
    TavernGRPC->>PubSub: Registers portal topics (PORTAL_IN_<id>, PORTAL_OUT_<id>)

    Note over Operator,TavernWS: 2. SSH Pivot Initiated in Web UI
    Operator->>TavernWS: WebSocket connect (?portal_id=&target=user:pass@host:port)
    TavernWS->>PubSub: Publish SSHPayload(CONNECT) on PORTAL_IN [stream_id = sshStreamID]
    TavernWS->>PubSub: Subscribe to PORTAL_OUT [filter by sshStreamID]

    Note over TavernGRPC: 3. Intercept & SSH Protocol Negotiation
    TavernGRPC->>PubSub: Receive SSHPayload(CONNECT) via sendPortalInput
    TavernGRPC->>TavernGRPC: ssh.Mux starts stream, generates fresh tcpStreamID (UUID)
    TavernGRPC->>Agent: gRPC CreatePortalResponse [TCP mote, seq=0, stream_id=tcpStreamID]

    Note over Agent,Remote: 4. Target Connection
    Agent->>Remote: TcpStream::connect(host:port)
    Remote-->>Agent: SSH Banner (e.g. SSH-2.0-OpenSSH)
    Agent->>TavernGRPC: gRPC CreatePortalRequest [TCP mote, seq=0, stream_id=tcpStreamID]

    Note over TavernGRPC,Operator: 5. Handshake & Decrypted I/O
    TavernGRPC->>TavernGRPC: RouteAgentMote matches tcpStreamID -> feeds pnet.Conn -> gossh client
    TavernGRPC->>PubSub: Publish SSHPayload(DATA, "Welcome...") on PORTAL_OUT [stream_id=sshStreamID]
    PubSub-->>TavernWS: Receive SSHPayload(DATA)
    TavernWS-->>Operator: WebSocket frame (plaintext terminal output)
```

---

## 2. Core Concepts & Data Structures

### 2.1 The Mote (`portal.proto`)
A **Mote** is an ordered packet in a stream on a portal:
- `stream_id` (string): Identifies the logical stream. Multiple independent streams share the same portal.
- `seq_id` (uint64): Monotonically increasing sequence number starting from 0 for each stream.
- `payload` (oneof):
  - `tcp` (`TCPPayload`): Raw TCP stream chunk (`data`, `dst_addr`, `dst_port`).
  - `udp` (`UDPPayload`): UDP datagram chunk.
  - `bytes` (`BytesPayload`): Control signals (`Close`, `Ping`, `Keepalive`, `Trace`).
  - `ssh` (`SSHPayload`): High-level unencrypted SSH payloads (`Connect`, `Data`, `Resize`, `Close`).
  - `pty_resize`: PTY window dimensions.
  - `fs` (`FSPayload`): Host filesystem request or response; only one body is set.

### 2.2 PubSub Topics
Each portal uses two primary pubsub topics managed by `tavern/internal/portals/mux/mux.go`:
- `PORTAL_IN_<portal_id>`: Input destined for the agent or the gRPC-side adapter (Tavern WebSocket/CLI -> gRPC Tavern).
- `PORTAL_OUT_<portal_id>`: Output emitted by the agent or gRPC-side adapter (gRPC Tavern -> WebSocket/PubSub subscribers).

### 2.3 Per-Stream Close vs Global Portal Termination
`portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE` is used for **two distinct purposes**:
1. **Per-Stream EOF**: When a specific TCP or UDP stream ends (e.g. client FIN/EOF), a close mote is sent with `stream_id = <target_stream_uuid>`.
2. **Global Portal Shutdown**: When the entire portal session terminates (e.g. portal closed in Tavern or agent shutting down), a close mote is sent with `stream_id = ""`.

> [!CAUTION]
> **StreamId Check**: Any portal loop monitoring for portal termination (e.g. in `tavern/internal/portals/api_open_portal.go`, `tavern/internal/c2/api_create_portal.go`, `shell/handler.go`) **MUST check `mote.StreamId == ""`** before treating a `CLOSE` mote as portal-wide termination:
> ```go
> if payload := mote.GetBytes(); payload != nil && payload.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE {
>     if mote.StreamId == "" {
>         // Entire portal closed
>         return fmt.Errorf("portal closed")
>     }
> }
> ```
> Missing `mote.StreamId == ""` causes the very first finished TCP stream (e.g. an HTTP request through SOCKS5 closing) to abort the entire portal session.

### 2.4 Application-Layer Crypto & Goroutine ID Inheritance (`cryptocodec`)
gRPC in Realm uses custom application-layer cryptography (`StreamDecryptCodec` in `tavern/internal/cryptocodec/`). Because gRPC's `encoding.CodecV2` interface (`Marshal(v any)`) does not accept a `context.Context` parameter, `cryptocodec` maps client public keys to Goroutines via an internal LRU cache (`session_pub_keys`).

- **Bidirectional Streams (`CreatePortal`)**: During `CreatePortal`, the initial `Recv()` registers the client public key for the main handler goroutine.
- **Child Goroutines**: If child goroutines or asynchronous subsystems (such as `pnet.Dial`, `ssh.Mux`, or internal `golang.org/x/crypto/ssh` worker goroutines) call `gstream.Send` directly, `Marshal` -> `Encrypt` cannot locate the public key because grandchild goroutines are not in `session_pub_keys`. This emits `public key not found for id: 0`, sends unencrypted corrupt frames, and immediately terminates the agent's transport loop.
- **Architecture Requirement**: `CreatePortal` must route all outgoing agent motes through a buffered channel (`agentSendCh`) drained exclusively by the primary `CreatePortal` handler goroutine (registered via `cryptocodec.RegisterCurrentGoroutine(clientPubKey)`). This guarantees both gRPC stream send serialization and seamless cryptographic encryption.

---

## 3. SSH Pivot Architecture (`tavern/internal/portals/ssh/`)

Historically, Tavern negotiated SSH directly on the HTTP WebSocket instance. To improve latency, reliability, and support multi-instance distributed deployments, SSH session negotiation was moved to the **gRPC-receiving Tavern instance**.

### 3.1 Stream ID Decoupling & Sequence Number Isolation
**CRITICAL**: The SSH stream (operator <-> Tavern) and the TCP tunnel stream (Tavern <-> Imix agent) **MUST NOT** share the same `stream_id` or sequence counters!

```text
[Browser WebSocket]
         │  SSHPayload (Plaintext / Terminal I/O)
         │  stream_id: sshStreamID (e.g. "ssh-ws-173000000000")
         │  seq_id: 0, 1, 2, ...
         ▼
[tavern/internal/portals/ssh/mux.go: Mux]
         │  TCPPayload (Encrypted SSH Wire Protocol)
         │  stream_id: tcpStreamID (Fresh UUID v4)
         │  seq_id: 0, 1, 2, ...
         ▼
[implants/imix (Agent) & Remote SSH Server]
```

- **`sshStreamID`**: Generated by the WebSocket handler (`fmt.Sprintf("ssh-ws-%d", time.Now().UnixNano())`). Used exclusively for `SSHPayload` motes over `TopicIn` and `TopicOut`.
- **`tcpStreamID`**: Generated by `Mux.startStream` (`uuid.New().String()`). Passed into `pnet.Dial` and used exclusively for raw TCP motes over gRPC to/from the agent.
- **Why?**:
  1. TCP packet count does **not** map 1:1 with SSH terminal output packets.
  2. Independent sequence numbers prevent sequence collisions in `stream.OrderedReader` and `stream.OrderedWriter`.
  3. Prevents PubSub subscribers from receiving raw encrypted agent TCP packets or premature close signals intended only for the internal `pnet` connection.

### 3.2 Dual Routing in `ssh.Mux`
The `ssh.Mux` struct maintains dual mappings protected by `sync.RWMutex`:
- `sshStreams map[string]*portalSSHStream`: Keyed by `sshStreamID`. Used by `HandleMote` when incoming SSH motes arrive from `PORTAL_IN`.
- `tcpStreams map[string]*portalSSHStream`: Keyed by `tcpStreamID`. Used by `RouteAgentMote` when agent TCP/Close motes arrive from the gRPC stream.
- `pending map[string][]*portalpb.SSHPayload`: Buffers early `DATA` or `RESIZE` motes arriving on `PORTAL_IN` before the `CONNECT` mote has been processed.

```go
// tavern/internal/portals/ssh/mux.go
type Mux struct {
    portalID    int
    mux         *mux.Mux
    sendToAgent AgentSenderFunc

    mu         sync.RWMutex
    sshStreams map[string]*portalSSHStream       // keyed by sshStreamID
    tcpStreams map[string]*portalSSHStream       // keyed by tcpStreamID
    pending    map[string][]*portalpb.SSHPayload // keyed by sshStreamID
    closed     bool
}
```

### 3.3 Interception in `api_create_portal.go`
In `tavern/internal/c2/api_create_portal.go`:
- **Input direction (`sendPortalInput`)**:
  ```go
  if mote.GetSsh() != nil && sshMux != nil {
      sshMux.HandleMote(ctx, mote)
      continue
  }
  // All other motes forwarded directly to agent
  ```
- **Output direction (`sendPortalOutput`)**:
  ```go
  // Intercept agent TCP/Close motes that belong to gRPC-side SSH sessions
  if sshMux != nil && sshMux.RouteAgentMote(mote) {
      continue
  }
  // All other motes published to PORTAL_OUT
  ```

---

## 4. Wisp v1 Portal Bridge (`tavern/internal/portals/wisp/`)

The Wisp v1 adapter exposes `/portals/wisp/ws` (requiring standard Tavern authentication and account activation) to multiplex TCP and UDP streams from browser clients (such as Ghost Shell / `unkernel`) strictly over an active Realm portal (`PORTAL_IN_<id>` / `PORTAL_OUT_<id>`).

### 4.1 Portal Resolution & Auto-Upgrade
- Parses `portal_id` from the query string and resolves `ent.Portal` from the database (rejecting missing/invalid IDs with `400` and missing portals with `404`).
- Whenever the portal has an associated beacon, looks up the beacon's newest open portal (`ClosedAtIsNil()`, ordered by `Desc(portal.FieldID)`) and upgrades to it if one exists (matching `tavern/internal/portals/ssh/websocket.go`). If the resolved portal is still closed, rejects with `410 Gone`.

### 4.2 Stream ID Decoupling, Limits & Wire Mapping
- **Never reuse Wisp's numeric `uint32` `stream_id` as a portal `Mote.StreamId`**: Each `0x01 CONNECT` allocates a fresh UUID v4 `portalStreamID` with an independent `stream.OrderedWriter` (0-based monotonic `seq_id`, serialized per-stream with a write mutex) and `stream.OrderedReader`.
- **Bounds & Backpressure**: WebSocket reads are capped at 1 MiB, `dstAddr` is capped at 253 bytes (`0x41`), and active streams per session are capped at `512` (excess `CONNECT` frames rejected with `0x04 CLOSE` reason `0x49` throttled). Outbound portal demuxing uses non-blocking delivery to per-stream channels so a stalled stream is evicted cleanly without head-of-line blocking other streams.
- **Handshake & Flow Control (`0x03 CONTINUE`)**: Immediately after WebSocket upgrade and `PORTAL_OUT_<id>` subscription, sends `CONTINUE(stream_id=0, buffer_remaining=128)`. For active TCP streams, tracks forwarded client `DATA` frames and replenishes `CONTINUE(stream_id=wispID, buffer_remaining=128)` once `64` packets are forwarded. UDP streams do not use `CONTINUE`.
- **TCP (`0x01`)**: `CONNECT` immediately publishes an empty `TCPPayload{Data: nil, DstAddr, DstPort}` (`seq_id = 0`) on `PORTAL_IN_<id>` so `imix` dials immediately. Outbound agent `TCPPayload` motes from `PORTAL_OUT_<id>` are ordered via `OrderedReader` and sent as `0x02 DATA` frames split into chunks `<= 64 KiB`.
- **UDP (`0x02`)**: `CONNECT` records `(dstAddr, dstPort)` without sending an empty mote; client `0x02 DATA` publishes `UDPPayload` motes and agent `UDPPayload` motes return as `0x02 DATA` frames.
- **Per-Stream vs Global Close**:
  - Client `0x04 CLOSE` removes the stream and publishes per-stream `BytesPayload{Kind: BYTES_PAYLOAD_KIND_CLOSE}` with `stream_id = portalStreamID`.
  - Agent `BYTES_PAYLOAD_KIND_CLOSE` with `stream_id == portalStreamID` removes only that stream and sends `0x04 CLOSE` with reason mapped from payload text (empty/`"EOF"` → `0x02`, `"timeout"` → `0x43`, `"refused"` → `0x44`, `"unreachable"` → `0x42`, other → `0x03`).
  - Global portal `BYTES_PAYLOAD_KIND_CLOSE` with **`mote.StreamId == ""`** notifies every active Wisp stream with `0x04 CLOSE` (`0x03`) and closes the WebSocket cleanly.
  - On WebSocket disconnect, remaining open streams emit per-stream `BYTES_PAYLOAD_KIND_CLOSE` motes onto `PORTAL_IN_<id>` before unsubscribing and releasing `OpenPortal`.

---

## 5. Timeout Hierarchy & Deadlines

A major source of `i/o timeout` during the SSH handshake is deadline mismatch.

| Component | Setting | Value | Purpose |
|---|---|---|---|
| Imix Agent | `tcp::CONNECT_TIMEOUT` | `30s` | Maximum time Tokio waits for `TcpStream::connect` |
| Tavern `ssh.Mux` | `handshakeIdleTimeout` | `45s` | Idle read/write deadline during SSH handshake |
| Imix Agent | `OrderedReader::stale_timeout`| `5s` | Max wait for out-of-order packets before failing |
| Tavern `ssh.Mux` | Keepalive Interval | `15s` | Openssh keepalive ping to target host |

> [!CAUTION]
> **Timeout Rule**: Tavern's `handshakeIdleTimeout` in `mux.go` **MUST be strictly greater** than Imix's `CONNECT_TIMEOUT` (e.g. 45s vs 30s).
>
> If they are equal or Tavern's is smaller, an unreachable host or connection timeout causes Tavern's `net.Conn` deadline to fire first, emitting a misleading `SSH handshake failed: read: i/o timeout`. With `handshakeIdleTimeout = 45s`, the agent's 30s timeout expires first, sending a `Close` mote with `tcp connect timeout: <addr>`, which Tavern cleanly surfaces to the operator.

---

## 6. Agent (`imix`) Handling (`implants/imix/src/portal/`)

### 6.1 Keepalive Filtering
Tavern sends periodic keepalive pings (`BytesPayloadKind::Keepalive`) every 5 seconds to keep the gRPC stream alive.
- In `implants/imix/src/portal/run.rs`, keepalive motes on non-FS streams **must be dropped immediately** in the outer loop before stream dispatch:
  ```rust
  if bytes_payload.kind == BytesPayloadKind::Keepalive as i32
      && !streams.get(&mote.stream_id).is_some_and(|ctx| ctx.is_fs)
  {
      continue;
  }
  ```
- Failure to drop the usual empty-ID keepalives causes Imix to allocate an empty stream for `stream_id = ""` and log sequence warnings. A keepalive addressed to an established FS stream is malformed traffic and returns FS `EINVAL` with request ID 0.

### 6.2 Outgoing Sequence Generation
Imix uses `PayloadSequencer::new(stream_id)` in `portal-stream`. Each call to `new_tcp_mote` or `new_bytes_mote` increments an atomic `seq_id` starting at `0`. When routing back to Tavern, Tavern's `stream.NewOrderedReader` verifies these sequence IDs.

### 6.3 Read-only Host Filesystem Service
- A client uses one long-lived, nonempty portal `stream_id` for FS traffic. Incoming request motes have consecutive `seq_id` values beginning at 0; imix replies on the same stream with its own consecutive 0-based sequence. `FSRequest.request_id` must be nonzero and is echoed in `FSResponse.request_id` so concurrent requests can be matched independently of mote sequence. A malformed FS payload with no request has no ID, so its `EINVAL` response uses ID 0. A stream-scoped `BytesPayload CLOSE` releases the FS context and handler; the browser bridge sends it when the FS session ends. A `CLOSE` with empty stream ID remains portal-wide.
- `FSPayload.request` supports `GETATTR` (lstat), `READDIR` (entry names as raw Unix bytes and lstat metadata), `READLINK` (raw target bytes), and `READ` (offset-based regular-file bytes). `FSPayload.response` is the reply form. Unknown operations, including future mutations, return `ENOTSUP`; empty/malformed FS payloads and non-FS motes on an established FS stream return `EINVAL` with request ID 0. Stream-scoped `BytesPayload CLOSE` is handled separately and gets no FS reply.
- Paths are raw Unix bytes, absolute host paths (the later `/host` mount maps onto `/`), evaluated with the imix process's permissions. Paths must be shorter than the host `PATH_MAX` including its terminating NUL, and are capped at 4095 bytes even on hosts with larger limits. Relative paths, NUL bytes, and `..` components return `EINVAL`. A `READ` size must be 1 through 65536 bytes; a successful read with empty `data` means EOF at or beyond file size, including an extreme `uint64` offset.
- `GETATTR` uses Unix `lstat` semantics. A trailing slash forces directory resolution, so `GETATTR` of a symlink to a directory reports a symlink without the slash and a directory with it. `READDIR` follows a directory symlink as Unix `opendir` does, while its returned entries use lstat. `READLINK` on a trailing-slash directory path returns `EINVAL`. `READ` does not follow a final symlink without a trailing slash.
- `READDIR` interprets `offset` as a zero-based host iterator position and `size` as a page length from 1 through 256. Responses carry `next_offset` and `eof`; continue at `next_offset` until `eof` is true. Each page is bounded to 256 entries. **Entries before `offset` are never stat-ed**: `collect_directory_page` only calls `DirEntryLike::metadata` (lstat) on an entry once it has cleared both the offset skip and the page-size bound, so paging deep into a large directory costs one stat per kept entry, not one per entry scanned. An entry that disappears before metadata lookup is skipped, and its iterator position still advances `next_offset`; other errors fail the page. Entry ordering follows the host directory iterator; concurrent directory changes may cause repeats or omissions across pages, so clients should restart enumeration if they need a consistent snapshot.
- `FSMetadata` includes type, size, Unix mode (including type bits), uid, gid, inode, link count, `dev` (Unix `st_dev`), and nanosecond atime/mtime/ctime. **`dev` distinguishes inodes that collide across filesystems** — procfs, sysfs, bind mounts, and other pseudo-filesystems routinely reuse small inode numbers across distinct mounts, so an SDK or consumer that keys identity on inode alone can conflate two unrelated files; `(dev, inode)` together is the real identity, and every layer (proto `FSMetadata.dev`, imix's `metadata_to_proto`/`DirEntryLike`, the Go bridge's `metadata.Dev`, and `convertMetadata`/`UnkernelFs` on the frontend) carries it end to end. `FSError` supplies stable `ENOENT`, `EACCES`, `ENOTDIR`, `EISDIR`, `EINVAL`, `EIO`, `ENOTSUP`, `ELOOP`, and `ENAMETOOLONG` codes; zero means success.
- Reads use Unix `FileExt::read_at`, `O_NOFOLLOW | O_NONBLOCK`, and an opened-descriptor regular-file check. Symlinks can be inspected and readlinked but are not followed by `READ`; devices and other special files are rejected, including a FIFO swapped into place during open. **Procfs/sysfs files report `st_size == 0` (or another meaningless value) even though they have real content**, so a nonzero reported length is required before `offset >= len` is trusted as EOF; for a zero-length stat the handler always attempts the `pread` and lets the kernel's own zero-byte read decide EOF. Non-Unix builds answer `ENOTSUP` for valid FS requests.
- `process_request` is pure/sync and does blocking file IO (stat, readdir, pread). `fs::handle_fs` runs it via `tokio::task::spawn_blocking` rather than inline on the async task, so a slow or hung mount cannot stall the tokio worker thread other beacons' portals and the C2 transport loop happen to share. Ordering is preserved because `handle_fs` awaits each response to completion before taking the next mote off the stream's channel, so one FS stream is still answered strictly in order; a `spawn_blocking` join failure (panic) answers with `EIO` and the original request ID instead of dropping the reply.

- **Nonblocking dispatch / eviction**: `run.rs` never awaits an FS stream's per-stream queue (100 slots; `try_send`). If the queue is full (e.g. a host FS call hung inside `spawn_blocking`), the stream is evicted (handler aborted first) and each rejected request is answered with `EIO` (with its request ID) using the stream's **shared output sequencer** (`Arc<PayloadSequencer>` held by both the dispatcher and `handle_fs`), so the reply is contiguous with earlier handler replies and the bridge's ordered reader accepts it. The handler reserves `out_tx` capacity before taking a sequence number so an aborted handler never leaves a gap. If `out_tx` is full the error is delivered by a bounded (5s) background task instead of blocking or dropping. Context is also released and (handler task aborted, context removed) and the main portal loop keeps serving PTY/Wisp/SSH streams. Any stream is also evicted on an `OrderedReader` error (buffer overflow/timeout) or a closed handler channel. An FS mote with an empty `stream_id` is ignored (empty ID is reserved for portal-wide control). Stream IDs are single-use session UUIDs. Closed/evicted FS stream IDs, and any stream ID whose stream-scoped CLOSE (`seq_id > 0`) arrives before the stream exists, go into a bounded (256, FIFO) tombstone set; **all** later motes on a tombstoned ID are dropped (no reopen, so a CLOSE reordered ahead of the first request cannot leak a stream). Eviction of the oldest tombstone beyond 256 is an accepted limit. `READ` offsets above `i64::MAX` return empty EOF data.
- `DirEntryLike::metadata` for a real `std::fs::DirEntry` resolves via `fs::symlink_metadata(self.path())` explicitly rather than relying on `DirEntry::metadata()`'s own no-follow guarantee: a readdir entry must report the symlink itself, not what it points to, and must not error out the whole page on a dangling target. Being explicit here means correctness doesn't depend on remembering (or on some future Rust/platform nuance preserving) that particular documented behavior.

---

## 7. Browser FS Bridge (`tavern/internal/portals/fs/`)

`/portals/fs/ws?portal_id=<decimal>` is a Tavern `Endpoint`, so it requires normal authentication and an activated account. It resolves the requested portal and upgrades to the beacon's newest open portal, as the other portal WebSocket handlers do. The first browser frame is `{"type":"hello","portalId":"42"}` and identifies the **actual resolved portal**, which can differ from the requested ID. Closed portals return 410. The bridge subscribes with output history replay and rechecks the portal's database state before upgrading, to catch closure during setup. WebSocket upgrades with an `Origin` must match the request host and scheme; TLS-terminating proxies must overwrite `X-Forwarded-Proto` accurately. Clients without `Origin` can authenticate with an API token.

Each WebSocket gets one server-generated UUID portal stream ID. Browser messages cannot choose a stream ID. Requests go to `TopicIn`, responses come from `TopicOut`; the bridge ignores other streams and consumes own-stream non-FS motes without forwarding them. Both directions have independent 0-based mote sequence counters, and FS `request_id` correlates up to 64 concurrent requests. A stream-scoped Bytes `CLOSE` is published when the socket ends. On global portal `CLOSE` with empty stream ID, the bridge sends `{"type":"closed","reason":"portal_closed"}` followed by a WebSocket close frame. An own-stream `CLOSE` uses reason `stream_closed`, an output failure uses `stream_error`, and an input frame over 1 MiB uses `request_too_large`. Clients must reject all pending requests on a `closed` frame **or any WebSocket close/error**, since a network failure can prevent delivery of the terminal frame. The output subscription and `OpenPortal` reference are released on teardown. Session open/close audits include the requested and actual portal IDs, beacon/host IDs when present, the stream ID, and the authenticated actor.

Browser frames are JSON text, at most 1 MiB in either direction. The bridge reads no more than 1 MiB plus one byte from an input message before sending the `request_too_large` terminal frame and closing; it does not buffer the rest of an oversized message. Request example: `{"requestId":"1","operation":"READ","path":"L2V0Yy9ob3N0cw==","offset":"0","size":65536}`. `operation` is one of `GETATTR`, `READDIR`, `READLINK`, `READ`. `path` is base64 of an absolute raw Unix path, at most 4095 bytes; `offset` and `requestId` are canonical decimal strings for lossless uint64 values. `offset` is optional and defaults to `"0"`; `size` is required for `READ` (1–65536) and `READDIR` (1–256), and may be omitted for `GETATTR` and `READLINK`. These two operations require zero offset and size. Mutations, unknown fields, malformed paths, repeated IDs, and excess pending requests produce a JSON `{"type":"error","requestId":"1","error":"EINVAL","message":"..."}` frame without publishing a mote. For a rejected JSON text frame, the bridge decodes its first object to recover a valid `requestId` even if trailing bytes make the full frame invalid. `requestId` is omitted when that first object has no parseable nonzero ID; rejected non-text frames have no `requestId`. Local `error` values use stable FS error names such as `EINVAL` and `EIO`.

Response frames have `requestId` (decimal string), `error` (stable `FSError` name without `FS_ERROR_`, with `UNSPECIFIED` indicating success), optional `metadata`, optional `entries`, optional `data`, optional `linkTarget`, `nextOffset` (decimal string), and `eof` (boolean). `path`, each entry `name`, `data`, and `linkTarget` use JSON base64 byte fields. `metadata` includes `type`, `size`, `mode`, `uid`, `gid`, `mtimeSec`, `mtimeNsec`, `atimeSec`, `atimeNsec`, `ctimeSec`, `ctimeNsec`, `inode`, and `nlink`; all 64-bit integer fields are decimal strings. Empty `entries`, `data`, and `linkTarget` are omitted by JSON encoding; clients should treat absence as empty. An oversized response yields a local `EIO` error with the request ID and leaves the socket open; clients can retry with smaller `READDIR` pages. The bridge has no per-request timeout; clients should bound their own waits.

**Pending-request expiry**: `session.pending` maps each in-flight `request_id` to an expiry (`pendingRequestTTL`, 45s, comfortably above the browser's own 15s per-request budget). A sweep runs before every new request is admitted and evicts anything past its deadline. Without this, a request the browser already gave up on (imix crashed, a mount hung, the portal died mid-flight) leaves its slot occupied forever; once `maxPending` (64) such leaked slots accumulate, the session rejects every subsequent request for its remaining lifetime. A late response for an evicted ID finds nothing in `pending` and is dropped the same way a response arriving after the browser's own timeout already is — eviction never misroutes a response to the wrong requester, it only reclaims slots nothing will ever answer.

**Sequence IDs only advance on a successful publish**: the mote's `seq_id` is allocated from `session.nextSeq` but the counter is not incremented until `mux.Publish` actually succeeds. If publish fails, the session tears down and rejects the request, but the sequence ID that failed mote would have used is not skipped — the next published mote (including the terminal scoped `CLOSE` sent as the session unwinds) reuses it. Advancing the counter unconditionally would leave a gap: imix's `OrderedReader` buffers out-of-order motes by sequence number and would block forever waiting for the missing ID, so the stream (and its FS context on imix) would never see the `CLOSE` and would leak.

**WebSocket heartbeat**: the connection gets a read deadline (`Handler.readWaitTimeout`, default `defaultReadWaitTimeout` 60s) renewed by a `PongHandler` on every Pong, and `outputLoop` sends a WebSocket Ping (`session.pingPeriod`, default `defaultPingPeriod` 25s, comfortably under the read deadline) from the same `select` that already waits on `s.recv`/`s.ctx.Done()` — `WriteControl` is safe to call concurrently with the `NextWriter`-based writes in `s.write`/`s.terminal`, so no extra locking is needed for it. Without this, a peer that vanishes without a TCP close or WebSocket close frame (sleeping laptop, severed Wi-Fi, a NAT/proxy silently dropping an idle connection) leaves `inputLoop`'s blocking `NextReader()` parked forever, leaking the session's mux subscription, `OpenPortal` reference, and goroutines until something unrelated closes the portal. Note that a peer merely *blocked* in a read call (not reading data, but still inside one `ReadMessage`/`NextReader` invocation) still transparently auto-answers incoming Pings with Pongs — gorilla/websocket processes control frames inline while waiting for a data frame — so testing the "truly dead, never pongs" case requires the peer to not be in any read call at all during the idle window, not just to have stopped looping on reads (a background goroutine blocked in `ReadMessage` tests the *live-but-quiet* peer instead, which is a different, also-covered case). `readWaitTimeout`/`pingPeriod` are **per-`Handler` fields**, not shared package vars: each test in `heartbeat_test.go` builds its own `*Handler` (via `NewHandler` then overriding the two fields before serving) with shortened values, so a test's timing never races a concurrently running session — including one from a previous test whose goroutine outlives that test function returning, or a production `Handler` serving other requests — reading/restoring a value shared package-wide would (and, before this was a `Handler` field, did: confirmed with `go test -race`). `heartbeat_test.go`'s dead-peer test asserts the server-side teardown directly off the `portal.fs_session_closed` audit entry (proof the mux subscription and `OpenPortal` reference were actually released) rather than relying solely on how the test's own subsequent read behaves, which is kept only as a corroborating check; both heartbeat tests have been manually verified to fail if the deadline/pong-handler wiring is removed, so they are not vacuous.

## 8. Development & Testing Checklist

### Ghost Shell live `/host` mount

`tavern/internal/www/src/lib/portal-fs.ts` connects to `/portals/fs/ws?portal_id=<requested>`, waits for the `hello` frame, and records its actual portal ID. Each request uses a distinct canonical decimal uint64 ID and a base64 absolute host path. The client correlates concurrent replies, validates response fields, bounds hello and request waits (15 seconds by default), and rejects pending operations on terminal frames, socket close/error, abort, or teardown. Remote FS errors use `FsError`-compatible `code` strings; protocol failures and timeouts become `EIO` so 9p guest I/O does not hang.

`PortalHostFs` implements the pinned Unkernel async `Fs` contract: `getattr`, paged `readdir`, `readlink`, and read-only `open` with offset-based `read` (64 KiB bridge chunks). Metadata maps host file type, permission bits, uid/gid, size, inode, `dev`, link count, and millisecond timestamps. `useGhostTerminal` mounts it with `vm.mount('/host', fs, { readOnly: true, requestTimeout: 60000 })` after kernel boot and before `/bin/bash` spawn. **The `/host` mount is a convenience, not a shell dependency**: a non-Unix imix agent answers every FS request with `ENOTSUP`, and an older agent built before the FS protocol existed never answers at all (the bridge's hello/ready wait, or `vm.mount`'s own initial probe, eventually fails/times out) — either way `startGhostShell` catches that specific failure, warns in the terminal ("Host filesystem bridge unavailable, continuing without /host: ..."), releases the broken `PortalFsClient`, and still proceeds to spawn `/bin/bash`. Portal closure, terminal unmount, boot failure, PTY exit, and VM exit close the FS socket and unmount/stop the VM.

**Portal ID N → 0 → M restart**: `scheduleStart` is one-shot — it permanently no-ops once a session is `cancelled` or already `hasStarted`. A direct N → M change (both positive) bumps `sessionVersion` to get a fresh session, as does the N → 0 transition's teardown... except the 0 → M leg of an N → 0 → M sequence used to call `scheduleStart` on whatever session object `activeSessionRef.current` still pointed at — the one from the original N boot, already `cancelled` *and* `hasStarted` from the N → 0 teardown — so it silently did nothing and the shell never came back after a portal closed and reopened on a different ID. The `[portalId]` effect's `prevPortalId <= 0 && portalId > 0` branch now checks the session's own `cancelled`/`hasStarted` state: only a session that is genuinely still waiting for its first positive `portalId` (mount-time default, never started) reuses `scheduleStart`; anything else (including a torn-down one) gets a fresh session via the same `setSessionVersion` bump the direct N → M case uses. See the `"boots a new shell when portalId goes N -> 0 -> M"` and `"...boots again after N -> 0 -> M"` tests in `GhostTerminal.test.tsx`.

The pinned Unkernel SDK (`0.2.0-261127-3b71fa5`) uses JavaScript strings for `Fs.readdir` names, `Fs.readlink` targets, and guest paths, and its `Fs` type represents only files, directories, and symlinks. The bridge itself preserves raw bytes; the mount applies these explicit policies:
- **Directory entries the SDK cannot represent are omitted from `readdir`**: non-UTF-8 names and special files (wire type `OTHER`: devices, sockets, FIFOs). They are not mislabeled; a single odd entry (e.g. in `/dev`) no longer fails the whole listing. Consequently they are invisible under `/host`. Direct `getattr` of a special file still fails with `EIO`.
- **Symlink targets**: an absolute host target `T` is rewritten to `/host` + `T`. A relative target is preserved **unchanged** unless `resolveRelativeSymlinkTarget`'s lexical walk — using only the request path's own textual depth, e.g. "/a/b/link" has depth 2 — shows it would climb above the host root; only that overflow case is clamped into an absolute `/host`-rooted path. Clamping matters because the guest kernel has no notion that `/host` is a boundary: an unresolved `../../../etc/shadow`-style target on a link a few levels under `/host` would let the guest's own path resolution walk straight out of the mount. The lexical walk is deliberately **not** resolved against the symlink's path at all costs: it is approximate, since the request path is the textual path the SDK was given, not a fully resolved real path. If an ancestor directory component is itself a symlink elsewhere on the host (e.g. `/linkdir/sub/ln` where `/linkdir` -> `/real/a`), the target's true depth after following that ancestor can differ from what this walk sees — the SDK does not make the extra round trips needed to resolve ancestor symlinks. Preserving the target whenever the walk allows it keeps the common case exactly POSIX-faithful (left to the guest's own resolution) and confines the approximation to the one case where a wrong guess would be unsafe: a target that would otherwise escape the mount. Empty or missing targets, NUL bytes, and non-UTF-8 targets fail (`EIO`/`EILSEQ`).
- **Offsets**: the SDK's 9p reader converts uint64 read offsets to JavaScript numbers, so offsets beyond safe integer precision are not lossless.
- **Paging and time bounds**: `readdir` starts at 128 entries per page and, on the bridge's `EIO` "response too large", retries the same offset with 64, 32, ... down to 1. Each `readdir` or multi-chunk `read` has a total budget of `FS_OPERATION_DEADLINE_MS` (30 s); each bridge request waits at most min(15 s, remaining budget), so the operation fails with `EIO` before the 9p `requestTimeout` (`FS_NINEP_REQUEST_TIMEOUT_MS`, 60 s) can expire. Listings are also capped at 1,000,000 scanned entries. An error frame without a parseable request ID is a protocol violation and closes the FS session.

Frontend contract tests live in `src/lib/__tests__/portal-fs.test.ts`; Ghost terminal tests cover mount lifecycle and shell startup.

When modifying any portal or SSH pivoting code:

1. **Decouple Stream IDs**: Never pass a WebSocket/operator `stream_id` directly to `pnet.Dial` or agent TCP calls. Always generate a dedicated UUID.
2. **Handle Out-of-Order Packets**: Network transit or pubsub delivery can reorder motes. Maintain buffer queues (`pending`) where necessary.
3. **Format Both Languages**:
   - Go: `go fmt ./tavern/... ./tests/...`
   - Rust: `cargo fmt --all --manifest-path implants/Cargo.toml` (Required by CI!)
4. **Run Unit & Integration Tests**:
   ```bash
   # Browser FS protocol, metadata, paging, and Ghost mount lifecycle
   (cd tavern/internal/www && npm test -- --run src/lib/__tests__/portal-fs.test.ts src/pages/shell/components/__tests__/GhostTerminal.test.tsx)

   # Tavern FS bridge protocol and WebSocket integration
   go test ./tavern/internal/portals/fs/...

   # Go portal SSH tests (covers stream decoupling, timeouts, credential parsing, multi-instance PubSub)
   go test -count=1 -v ./tavern/internal/portals/ssh/...

   # Go portal Wisp v1 bridge integration tests (TCP/UDP, credit replenishment, close mapping, auth, auto-upgrade)
   go test -race -count=1 -v ./tavern/internal/portals/wisp/...

   # Go C2 stream tests
   go test -v ./tavern/internal/c2/...

   # Full End-to-End Test (Real Imix, Real Tavern, GCP PubSub Emulator, Mock SSH Server)
   go test -v -timeout 120s ./tests/e2e/pivot_ssh_e2e_test.go

   # Rust portal stream and agent tests
   cargo test -p portal-stream --manifest-path implants/Cargo.toml
   cargo test -p imix --manifest-path implants/Cargo.toml
   ```
5. **CI Workflow (`.github/workflows/e2e-pivots.yml`)**:
   - Automated multi-protocol pivot validation pipeline.
   - Builds `tavern`, `imix`, `sshecho`, and `pssh` binaries and runs the E2E test suite under GCP PubSub emulation.
6. **Update This Skill**: If you add new mote kinds, alter the handshake flow, or change timeout values, update this document before concluding your task.
