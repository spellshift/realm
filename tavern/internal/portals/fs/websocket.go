package fs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/beacon"
	"realm.pub/tavern/internal/ent/portal"
	"realm.pub/tavern/internal/http/shell"
	"realm.pub/tavern/internal/logging"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/portals/portalpb"
	"realm.pub/tavern/portals/stream"
)

const (
	maxFrame   = 1 << 20
	maxPending = 64
	// pendingRequestTTL bounds how long an in-flight request occupies a slot
	// in session.pending. If imix never answers (crash, hung mount, dropped
	// portal) the browser's own per-request timer gives up client-side, but
	// nothing tells the bridge to forget the request; without an expiry the
	// slot leaks forever and, once maxPending such requests have leaked, the
	// whole session permanently rejects every new request. The TTL is kept
	// comfortably above the browser's per-request budget (REQUEST_TIMEOUT_MS
	// in portal-fs.ts, 15s) so it never races a normal in-flight request.
	pendingRequestTTL = 45 * time.Second
	// defaultReadWaitTimeout/defaultPingPeriod implement the WebSocket
	// heartbeat and detect a peer that goes away without a TCP close or
	// WebSocket close frame (sleeping laptop, severed Wi-Fi, a NAT/proxy
	// that silently drops an idle connection). Without this, inputLoop's
	// blocking NextReader() never returns and the session (its mux
	// subscription, the OpenPortal reference, the goroutines) leaks until
	// something unrelated closes the portal. The pong handler renews the
	// read deadline on every pong a live peer answers with; a dead peer
	// answers none, so the deadline lapses and NextReader() errors out,
	// unwinding the session the same way any other read error does.
	//
	// These are consts, copied into per-Handler fields (Handler.
	// readWaitTimeout/pingPeriod) at NewHandler time rather than read
	// directly: a test that wants to shorten them constructs its own
	// Handler with different field values, so it never mutates state a
	// concurrently running production session (or another test's session)
	// could still be reading — see heartbeat_test.go.
	defaultReadWaitTimeout = 60 * time.Second
	defaultPingPeriod      = 25 * time.Second // comfortably under defaultReadWaitTimeout so a live peer always renews before it expires
)

var (
	errPortalClosed  = errors.New("portal closed")
	errFrameTooLarge = errors.New("response too large")
)

var upgrader = websocket.Upgrader{
	ReadBufferSize: 4096, WriteBufferSize: 4096,
	CheckOrigin: sameOrigin,
}

func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if forwarded := r.Header.Get("X-Forwarded-Proto"); forwarded == "http" || forwarded == "https" {
		scheme = forwarded
	}
	return strings.EqualFold(u.Host, r.Host) && u.Scheme == scheme
}

type Handler struct {
	graph *ent.Client
	mux   *mux.Mux
	// readWaitTimeout/pingPeriod implement the WebSocket heartbeat: see the
	// fsReadWaitTimeout/fsPingPeriod doc comment. They are fields (set once
	// per Handler, read-only afterward) rather than shared mutable package
	// vars specifically so tests can shorten them on a Handler instance
	// they alone own without racing a concurrently running session that is
	// still reading the production Handler's values.
	readWaitTimeout time.Duration
	pingPeriod      time.Duration
}

func NewHandler(graph *ent.Client, portalMux *mux.Mux) *Handler {
	return &Handler{graph: graph, mux: portalMux, readWaitTimeout: defaultReadWaitTimeout, pingPeriod: defaultPingPeriod}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(r.URL.Query().Get("portal_id"))
	if err != nil || id <= 0 {
		http.Error(w, "invalid portal_id", http.StatusBadRequest)
		return
	}
	requestedID := id
	p, err := h.resolvePortal(r.Context(), id)
	if ent.IsNotFound(err) {
		http.Error(w, "portal not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "failed to resolve portal", http.StatusInternalServerError)
		return
	}
	if !p.ClosedAt.IsZero() {
		http.Error(w, "portal is closed", http.StatusGone)
		return
	}
	id = p.ID
	beaconID, hostID := 0, 0
	if p.Edges.Beacon != nil {
		beaconID = p.Edges.Beacon.ID
		if p.Edges.Beacon.Edges.Host != nil {
			hostID = p.Edges.Beacon.Edges.Host.ID
		}
	}
	ctx := logging.WithStreamAttrs(r.Context(), slog.Int("portal_id", id), slog.Int("beacon_id", beaconID), slog.Int("host_id", hostID))
	if !sameOrigin(r) {
		http.Error(w, "cross-origin websocket denied", http.StatusForbidden)
		return
	}
	cleanupPortal, err := h.mux.OpenPortal(ctx, id)
	if err != nil {
		http.Error(w, "failed to open portal", http.StatusInternalServerError)
		return
	}
	recv, unsubscribe := h.mux.Subscribe(h.mux.TopicOut(id), mux.WithHistoryReplay())
	stillOpen, err := h.graph.Portal.Query().Where(portal.ID(id), portal.ClosedAtIsNil()).Exist(ctx)
	if err != nil || !stillOpen {
		unsubscribe()
		cleanupPortal()
		if err != nil {
			http.Error(w, "failed to recheck portal", http.StatusInternalServerError)
		} else {
			http.Error(w, "portal is closed", http.StatusGone)
		}
		return
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		unsubscribe()
		cleanupPortal()
		return
	}
	sessionCtx, cancel := context.WithCancel(logging.DetachContext(ctx))
	// The "fs-" prefix lets imix recognize an FS stream from its ID alone
	// (see FS_STREAM_PREFIX in implants/imix/src/portal/run.rs), independent
	// of payload reordering, so it only ever tombstones FS stream IDs on an
	// unrecognized CLOSE and never a reordered TCP/UDP portal stream.
	s := &session{ctx: sessionCtx, cancel: cancel, conn: conn, mux: h.mux, topic: h.mux.TopicIn(id), streamID: "fs-" + uuid.NewString(), recv: recv, pending: make(map[uint64]time.Time), closeReason: "client_disconnect", pingPeriod: h.pingPeriod}
	// inputLoop bounds each message while reading so it can send a terminal
	// frame before the WebSocket library sends its automatic 1009 close.
	conn.SetReadLimit(0)
	readWaitTimeout := h.readWaitTimeout
	_ = conn.SetReadDeadline(time.Now().Add(readWaitTimeout))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(readWaitTimeout))
	})
	if err := s.write(map[string]string{"type": "hello", "portalId": strconv.Itoa(id)}); err != nil {
		cancel()
		_ = conn.Close()
		unsubscribe()
		cleanupPortal()
		return
	}
	auditArgs := append(logging.TargetIntAttrs("portal", id, "host root"), logging.PortalAttrs(id, beaconID, hostID)...)
	auditArgs = append(auditArgs, slog.Int("requested_portal_id", requestedID), slog.String("stream_id", s.streamID))
	logging.Audit(sessionCtx, "portal", "portal.fs_session_opened", "operator opened host filesystem session", auditArgs...)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); s.outputLoop() }()
	s.inputLoop()
	cancel()
	_ = conn.Close()
	wg.Wait()
	// A scoped close frees the imix FS context. It has its own next sequence ID.
	_ = s.publish(&portalpb.Mote{StreamId: s.streamID, SeqId: s.nextSeq, Payload: &portalpb.Mote_Bytes{Bytes: &portalpb.BytesPayload{Kind: portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE}}})
	unsubscribe()
	cleanupPortal()
	logging.Audit(sessionCtx, "portal", "portal.fs_session_closed", "operator closed host filesystem session", append(auditArgs, slog.String("reason", s.reason()))...)
}

func (h *Handler) resolvePortal(ctx context.Context, id int) (*ent.Portal, error) {
	p, err := shell.RetryOnLock(ctx, func() (*ent.Portal, error) {
		return h.graph.Portal.Query().Where(portal.ID(id)).WithBeacon(func(bq *ent.BeaconQuery) { bq.WithHost() }).Only(ctx)
	})
	if err != nil || p.Edges.Beacon == nil {
		return p, err
	}
	latest, err := shell.RetryOnLock(ctx, func() (*ent.Portal, error) {
		return h.graph.Portal.Query().Where(portal.HasBeaconWith(beacon.ID(p.Edges.Beacon.ID)), portal.ClosedAtIsNil()).WithBeacon(func(bq *ent.BeaconQuery) { bq.WithHost() }).Order(ent.Desc(portal.FieldID)).First(ctx)
	})
	if err == nil {
		return latest, nil
	}
	return p, nil
}

type request struct {
	RequestID string `json:"requestId"`
	Operation string `json:"operation"`
	Path      []byte `json:"path"`
	Offset    string `json:"offset,omitempty"`
	Size      uint32 `json:"size,omitempty"`
}

func parseRequest(data []byte) (*portalpb.FSRequest, error) {
	var wire request
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&wire); err != nil {
		return nil, err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return nil, errors.New("multiple JSON values")
	}
	id, err := strconv.ParseUint(wire.RequestID, 10, 64)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != wire.RequestID {
		return nil, errors.New("invalid requestId")
	}
	if len(wire.Path) == 0 || len(wire.Path) > 4095 || wire.Path[0] != '/' || bytes.IndexByte(wire.Path, 0) >= 0 {
		return nil, errors.New("invalid path")
	}
	for _, part := range bytes.Split(wire.Path, []byte{'/'}) {
		if bytes.Equal(part, []byte("..")) {
			return nil, errors.New("invalid path")
		}
	}
	op := map[string]portalpb.FSOperation{"GETATTR": portalpb.FSOperation_FS_OPERATION_GETATTR, "READDIR": portalpb.FSOperation_FS_OPERATION_READDIR, "READLINK": portalpb.FSOperation_FS_OPERATION_READLINK, "READ": portalpb.FSOperation_FS_OPERATION_READ}[wire.Operation]
	if op == 0 {
		return nil, errors.New("invalid operation")
	}
	if wire.Offset == "" {
		wire.Offset = "0"
	}
	offset, err := strconv.ParseUint(wire.Offset, 10, 64)
	if err != nil || strconv.FormatUint(offset, 10) != wire.Offset {
		return nil, errors.New("invalid offset")
	}
	if (op == portalpb.FSOperation_FS_OPERATION_READ && (wire.Size < 1 || wire.Size > 65536)) || (op == portalpb.FSOperation_FS_OPERATION_READDIR && (wire.Size < 1 || wire.Size > 256)) {
		return nil, errors.New("invalid size")
	}
	if (op == portalpb.FSOperation_FS_OPERATION_GETATTR || op == portalpb.FSOperation_FS_OPERATION_READLINK) && (offset != 0 || wire.Size != 0) {
		return nil, errors.New("unexpected offset or size")
	}
	return &portalpb.FSRequest{RequestId: id, Operation: op, Path: wire.Path, Offset: offset, Size: wire.Size}, nil
}

type metadata struct {
	Type      string `json:"type"`
	Size      string `json:"size"`
	Mode      uint32 `json:"mode"`
	UID       uint32 `json:"uid"`
	GID       uint32 `json:"gid"`
	MtimeSec  string `json:"mtimeSec"`
	MtimeNsec uint32 `json:"mtimeNsec"`
	AtimeSec  string `json:"atimeSec"`
	AtimeNsec uint32 `json:"atimeNsec"`
	CtimeSec  string `json:"ctimeSec"`
	CtimeNsec uint32 `json:"ctimeNsec"`
	Inode     string `json:"inode"`
	Nlink     string `json:"nlink"`
	Dev       string `json:"dev"`
}

func encodeMetadata(m *portalpb.FSMetadata) *metadata {
	if m == nil {
		return nil
	}
	return &metadata{Type: strings.TrimPrefix(m.Type.String(), "FS_FILE_TYPE_"), Size: strconv.FormatUint(m.Size, 10), Mode: m.Mode, UID: m.Uid, GID: m.Gid, MtimeSec: strconv.FormatInt(m.MtimeSec, 10), MtimeNsec: m.MtimeNsec, AtimeSec: strconv.FormatInt(m.AtimeSec, 10), AtimeNsec: m.AtimeNsec, CtimeSec: strconv.FormatInt(m.CtimeSec, 10), CtimeNsec: m.CtimeNsec, Inode: strconv.FormatUint(m.Inode, 10), Nlink: strconv.FormatUint(m.Nlink, 10), Dev: strconv.FormatUint(m.Dev, 10)}
}

type entry struct {
	Name     []byte    `json:"name"`
	Metadata *metadata `json:"metadata"`
}
type response struct {
	RequestID  string    `json:"requestId"`
	Error      string    `json:"error"`
	Metadata   *metadata `json:"metadata,omitempty"`
	Entries    []entry   `json:"entries,omitempty"`
	Data       []byte    `json:"data,omitempty"`
	LinkTarget []byte    `json:"linkTarget,omitempty"`
	NextOffset string    `json:"nextOffset"`
	EOF        bool      `json:"eof"`
}

type session struct {
	ctx             context.Context
	cancel          context.CancelFunc
	conn            *websocket.Conn
	mux             *mux.Mux
	topic, streamID string
	recv            <-chan *portalpb.Mote
	mu              sync.Mutex
	writeMu         sync.Mutex
	wsClosed        bool
	pending         map[uint64]time.Time // request ID -> expiry, guarded by mu
	nextSeq         uint64
	closeReason     string // guarded by mu
	pingPeriod      time.Duration
}

// sweepPendingLocked evicts pending requests past their TTL. Callers must
// hold s.mu. A late response for an evicted request ID finds no entry in
// pending and is silently dropped by outputLoop, the same as any other
// response that arrives after the browser's own request already gave up.
func (s *session) sweepPendingLocked(now time.Time) {
	for id, expiry := range s.pending {
		if now.After(expiry) {
			delete(s.pending, id)
		}
	}
}

func (s *session) reason() string { s.mu.Lock(); defer s.mu.Unlock(); return s.closeReason }

func (s *session) setReason(reason string) {
	s.mu.Lock()
	if s.closeReason == "client_disconnect" {
		s.closeReason = reason
	}
	s.mu.Unlock()
}

func (s *session) publish(m *portalpb.Mote) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(s.ctx), 5*time.Second)
	defer cancel()
	return s.mux.Publish(ctx, s.topic, m)
}

func (s *session) write(v any) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.wsClosed {
		return errors.New("websocket closed")
	}
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(data) > maxFrame {
		return errFrameTooLarge
	}
	_ = s.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return s.conn.WriteMessage(websocket.TextMessage, data)
}

func (s *session) terminal(reason string) {
	s.setReason(reason)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.wsClosed {
		return
	}
	s.wsClosed = true
	_ = s.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_ = s.conn.WriteJSON(map[string]string{"type": "closed", "reason": reason})
	_ = s.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseGoingAway, reason), time.Now().Add(time.Second))
	_ = s.conn.Close()
}

func requestIDFromFrame(data []byte) string {
	var envelope struct {
		RequestID string `json:"requestId"`
	}
	if json.NewDecoder(bytes.NewReader(data)).Decode(&envelope) != nil {
		return ""
	}
	id, err := strconv.ParseUint(envelope.RequestID, 10, 64)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != envelope.RequestID {
		return ""
	}
	return envelope.RequestID
}

func (s *session) reject(id, code, message string) error {
	return s.write(struct {
		Type      string `json:"type"`
		RequestID string `json:"requestId,omitempty"`
		Error     string `json:"error"`
		Message   string `json:"message"`
	}{Type: "error", RequestID: id, Error: code, Message: message})
}

func (s *session) inputLoop() {
	for {
		kind, reader, err := s.conn.NextReader()
		if err != nil {
			return
		}
		data, err := io.ReadAll(io.LimitReader(reader, maxFrame+1))
		if err != nil {
			return
		}
		if len(data) > maxFrame {
			s.terminal("request_too_large")
			return
		}
		if kind != websocket.TextMessage {
			if s.reject("", "EINVAL", "invalid frame") != nil {
				return
			}
			continue
		}
		req, err := parseRequest(data)
		if err != nil {
			if s.reject(requestIDFromFrame(data), "EINVAL", err.Error()) != nil {
				return
			}
			continue
		}
		s.mu.Lock()
		now := time.Now()
		s.sweepPendingLocked(now)
		if _, exists := s.pending[req.RequestId]; exists || len(s.pending) >= maxPending {
			s.mu.Unlock()
			if s.reject(strconv.FormatUint(req.RequestId, 10), "EINVAL", "duplicate requestId or too many pending requests") != nil {
				return
			}
			continue
		}
		s.pending[req.RequestId] = now.Add(pendingRequestTTL)
		// The sequence counter only advances once publish succeeds below, so
		// a failed publish does not consume a sequence ID: the mote was
		// never actually sent, and skipping its number would leave a gap
		// that stalls imix's ordered reader waiting forever for a sequence
		// ID that will never arrive (including the terminal close mote sent
		// after this session tears down).
		seq := s.nextSeq
		s.mu.Unlock()
		m := &portalpb.Mote{StreamId: s.streamID, SeqId: seq, Payload: &portalpb.Mote_Fs{Fs: &portalpb.FSPayload{Body: &portalpb.FSPayload_Request{Request: req}}}}
		if err := s.publish(m); err != nil {
			s.mu.Lock()
			delete(s.pending, req.RequestId)
			s.mu.Unlock()
			_ = s.reject(strconv.FormatUint(req.RequestId, 10), "EIO", "failed to publish request")
			s.setReason("publish_failed")
			return
		}
		s.mu.Lock()
		s.nextSeq++
		s.mu.Unlock()
	}
}

func (s *session) outputLoop() {
	defer func() { s.cancel(); _ = s.conn.Close() }()
	pingTicker := time.NewTicker(s.pingPeriod)
	defer pingTicker.Stop()
	reader := stream.NewOrderedReader(func() (*portalpb.Mote, error) {
		for {
			select {
			case <-s.ctx.Done():
				return nil, s.ctx.Err()
			case <-pingTicker.C:
				// WriteControl may be called concurrently with the
				// NextWriter-based writes in s.write/s.terminal; no
				// extra locking is needed for it specifically.
				_ = s.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
				continue
			case m, ok := <-s.recv:
				if !ok {
					return nil, errors.New("portal output closed")
				}
				if m == nil {
					continue
				}
				if b := m.GetBytes(); b != nil && b.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE && m.StreamId == "" {
					return nil, errPortalClosed
				}
				if m.StreamId != s.streamID {
					continue
				}
				return m, nil
			}
		}
	}, stream.WithMaxBufferedMessages(maxPending))
	defer reader.Close()
	for {
		m, err := reader.Read()
		if err != nil {
			if errors.Is(err, errPortalClosed) {
				s.terminal("portal_closed")
			} else if s.ctx.Err() == nil {
				s.terminal("stream_error")
			}
			return
		}
		if b := m.GetBytes(); b != nil && b.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE {
			s.terminal("stream_closed")
			return
		}
		fs := m.GetFs()
		if fs == nil || fs.GetResponse() == nil {
			continue
		}
		res := fs.GetResponse()
		if res.RequestId == 0 {
			continue
		}
		s.mu.Lock()
		_, pending := s.pending[res.RequestId]
		delete(s.pending, res.RequestId)
		s.mu.Unlock()
		if !pending {
			continue
		}
		if proto.Size(m) > maxFrame {
			if s.reject(strconv.FormatUint(res.RequestId, 10), "EIO", "response too large") != nil {
				return
			}
			continue
		}
		errCode := res.Error
		if _, ok := portalpb.FSError_name[int32(errCode)]; !ok {
			errCode = portalpb.FSError_FS_ERROR_EIO
		}
		wire := response{RequestID: strconv.FormatUint(res.RequestId, 10), Error: strings.TrimPrefix(errCode.String(), "FS_ERROR_"), Metadata: encodeMetadata(res.Metadata), Data: res.Data, LinkTarget: res.LinkTarget, NextOffset: strconv.FormatUint(res.NextOffset, 10), EOF: res.Eof}
		for _, e := range res.Entries {
			wire.Entries = append(wire.Entries, entry{Name: e.Name, Metadata: encodeMetadata(e.Metadata)})
		}
		if err := s.write(wire); err != nil {
			if errors.Is(err, errFrameTooLarge) {
				if s.reject(wire.RequestID, "EIO", "response too large") != nil {
					return
				}
				continue
			}
			return
		}
	}
}
