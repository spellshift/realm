package wisp

import (
	"context"
	"encoding/binary"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/beacon"
	"realm.pub/tavern/internal/ent/portal"
	"realm.pub/tavern/internal/http/shell"
	"realm.pub/tavern/internal/logging"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/portals/portalpb"
	"realm.pub/tavern/portals/stream"
)

var log = logging.For("portals.wisp")

var upgrader = websocket.Upgrader{
	ReadBufferSize:  maxTCPChunkSize,
	WriteBufferSize: maxTCPChunkSize,
	CheckOrigin:     func(r *http.Request) bool { return true },
}

type Handler struct {
	graph *ent.Client
	mux   *mux.Mux
}

func NewHandler(graph *ent.Client, portalMux *mux.Mux) *Handler {
	return &Handler{
		graph: graph,
		mux:   portalMux,
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	portalIDStr := r.URL.Query().Get("portal_id")
	if portalIDStr == "" {
		http.Error(w, "missing portal_id", http.StatusBadRequest)
		return
	}
	portalID, err := strconv.Atoi(portalIDStr)
	if err != nil || portalID <= 0 {
		http.Error(w, "invalid portal_id", http.StatusBadRequest)
		return
	}

	p, err := h.resolvePortal(ctx, portalID)
	if err != nil {
		if ent.IsNotFound(err) {
			http.Error(w, "portal not found", http.StatusNotFound)
			return
		}
		log.ErrorContext(ctx, "failed to look up portal for wisp", "portal_id", portalID, "error", err)
		http.Error(w, "failed to resolve portal", http.StatusInternalServerError)
		return
	}
	if !p.ClosedAt.IsZero() {
		http.Error(w, "portal is closed", http.StatusGone)
		return
	}
	portalID = p.ID
	ctx = logging.WithStreamAttrs(ctx, slog.Int("portal_id", portalID))

	cleanupPortal, err := h.mux.OpenPortal(ctx, portalID)
	if err != nil {
		log.ErrorContext(ctx, "failed to open portal for wisp", "portal_id", portalID, "error", err)
		http.Error(w, "failed to open portal", http.StatusInternalServerError)
		return
	}

	wsConn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		cleanupPortal()
		log.ErrorContext(ctx, "failed to upgrade wisp websocket", "portal_id", portalID, "error", err)
		return
	}
	wsConn.SetReadLimit(maxWSReadLimit)

	baseCtx := logging.DetachContext(ctx)
	sessionCtx, cancelSession := context.WithCancel(baseCtx)
	topicIn := h.mux.TopicIn(portalID)
	topicOut := h.mux.TopicOut(portalID)
	recvCh, recvCleanup := h.mux.Subscribe(topicOut)

	sess := &session{
		portalID:      portalID,
		mux:           h.mux,
		topicIn:       topicIn,
		wsConn:        wsConn,
		baseCtx:       baseCtx,
		ctx:           sessionCtx,
		cancel:        cancelSession,
		recvCh:        recvCh,
		recvCleanup:   recvCleanup,
		cleanupPortal: cleanupPortal,
		byWispID:      make(map[uint32]*wispStream),
		byPortalID:    make(map[string]*wispStream),
	}
	defer sess.shutdown()

	if err := sess.writeBinary(encodeContinue(0, initialBufferSize)); err != nil {
		log.WarnContext(ctx, "failed to send initial wisp continue handshake", "portal_id", portalID, "error", err)
		return
	}

	sess.wg.Add(1)
	go sess.runPortalOutput()

	sess.readLoop()
}

func (h *Handler) resolvePortal(ctx context.Context, portalID int) (*ent.Portal, error) {
	p, err := shell.RetryOnLock(ctx, func() (*ent.Portal, error) {
		return h.graph.Portal.Query().
			Where(portal.ID(portalID)).
			WithBeacon(func(bq *ent.BeaconQuery) {
				bq.WithHost()
			}).
			Only(ctx)
	})
	if err != nil {
		return nil, err
	}
	if p.Edges.Beacon == nil {
		return p, nil
	}

	latestPortal, latestErr := shell.RetryOnLock(ctx, func() (*ent.Portal, error) {
		return h.graph.Portal.Query().
			Where(
				portal.HasBeaconWith(beacon.ID(p.Edges.Beacon.ID)),
				portal.ClosedAtIsNil(),
			).
			WithBeacon(func(bq *ent.BeaconQuery) {
				bq.WithHost()
			}).
			Order(ent.Desc(portal.FieldID)).
			First(ctx)
	})
	if latestErr == nil && latestPortal != nil {
		return latestPortal, nil
	}
	return p, nil
}

type wispStream struct {
	wispID     uint32
	portalID   string
	streamType byte
	dstAddr    string
	dstPort    uint32
	consumed   uint32

	ctx       context.Context
	cancel    context.CancelFunc
	inCh      chan *portalpb.Mote
	reader    *stream.OrderedReader
	writer    *stream.OrderedWriter
	writeMu   sync.Mutex
	closeSent bool
	stopOnce  sync.Once
}

func (s *wispStream) stop() {
	s.stopOnce.Do(func() {
		s.cancel()
		_ = s.reader.Close()
	})
}

func (s *wispStream) writeTCP(data []byte) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closeSent {
		return context.Canceled
	}
	return s.writer.WriteTCP(data, s.dstAddr, s.dstPort)
}

func (s *wispStream) writeUDP(data []byte) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closeSent {
		return context.Canceled
	}
	return s.writer.WriteUDP(data, s.dstAddr, s.dstPort)
}

func (s *wispStream) writeClose() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closeSent {
		return nil
	}
	s.closeSent = true
	return s.writer.WriteBytes(nil, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE)
}

type session struct {
	portalID      int
	mux           *mux.Mux
	topicIn       string
	wsConn        *websocket.Conn
	baseCtx       context.Context
	ctx           context.Context
	cancel        context.CancelFunc
	recvCh        <-chan *portalpb.Mote
	recvCleanup   func()
	cleanupPortal func()

	writeMu sync.Mutex
	mu      sync.RWMutex
	closed  bool

	byWispID   map[uint32]*wispStream
	byPortalID map[string]*wispStream
	wg         sync.WaitGroup
}

func (sess *session) writeBinary(frame []byte) error {
	sess.writeMu.Lock()
	defer sess.writeMu.Unlock()
	_ = sess.wsConn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return sess.wsConn.WriteMessage(websocket.BinaryMessage, frame)
}

func (sess *session) writeClose() {
	sess.writeMu.Lock()
	defer sess.writeMu.Unlock()
	_ = sess.wsConn.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""),
		time.Now().Add(time.Second),
	)
}

func (sess *session) publish(mote *portalpb.Mote) error {
	pubCtx, cancel := context.WithTimeout(sess.baseCtx, 5*time.Second)
	defer cancel()
	return sess.mux.Publish(pubCtx, sess.topicIn, mote)
}

func (sess *session) readLoop() {
	for {
		msgType, msg, err := sess.wsConn.ReadMessage()
		if err != nil {
			return
		}
		if msgType != websocket.BinaryMessage || len(msg) < 5 {
			continue
		}

		pktType := msg[0]
		wispID := binary.LittleEndian.Uint32(msg[1:5])
		payload := msg[5:]

		switch pktType {
		case packetConnect:
			sess.handleConnect(wispID, payload)
		case packetData:
			sess.handleData(wispID, payload)
		case packetClose:
			if wispID == 0 {
				return
			}
			sess.handleClientClose(wispID)
		}
	}
}

func (sess *session) handleConnect(wispID uint32, payload []byte) {
	if wispID == 0 {
		_ = sess.writeBinary(encodeClose(0, closeReasonInvalidInfo))
		return
	}
	streamType, dstAddr, dstPort, ok := parseConnect(payload)
	if !ok {
		_ = sess.writeBinary(encodeClose(wispID, closeReasonInvalidInfo))
		return
	}

	sess.mu.Lock()
	if sess.closed {
		sess.mu.Unlock()
		return
	}
	if _, exists := sess.byWispID[wispID]; exists {
		sess.mu.Unlock()
		_ = sess.writeBinary(encodeClose(wispID, closeReasonInvalidInfo))
		return
	}
	if len(sess.byWispID) >= maxActiveStreams {
		sess.mu.Unlock()
		_ = sess.writeBinary(encodeClose(wispID, closeReasonThrottled))
		return
	}

	portalStreamID := uuid.NewString()
	streamCtx, streamCancel := context.WithCancel(sess.ctx)
	inCh := make(chan *portalpb.Mote, 1024)

	s := &wispStream{
		wispID:     wispID,
		portalID:   portalStreamID,
		streamType: streamType,
		dstAddr:    dstAddr,
		dstPort:    uint32(dstPort),
		ctx:        streamCtx,
		cancel:     streamCancel,
		inCh:       inCh,
		writer:     stream.NewOrderedWriter(portalStreamID, sess.publish),
		reader: stream.NewOrderedReader(func() (*portalpb.Mote, error) {
			select {
			case m := <-inCh:
				return m, nil
			case <-streamCtx.Done():
				return nil, streamCtx.Err()
			}
		}),
	}
	sess.byWispID[wispID] = s
	sess.byPortalID[portalStreamID] = s
	sess.wg.Add(1)
	sess.mu.Unlock()

	go sess.runStreamReader(s)

	if streamType == streamTypeTCP {
		if err := s.writeTCP(nil); err != nil {
			if sess.removeStream(s) {
				s.stop()
				_ = sess.writeBinary(encodeClose(wispID, closeReasonNetworkError))
			}
		}
	}
}

func (sess *session) handleData(wispID uint32, payload []byte) {
	sess.mu.RLock()
	s, ok := sess.byWispID[wispID]
	sess.mu.RUnlock()
	if !ok {
		return
	}

	if s.streamType == streamTypeTCP {
		if len(payload) > 0 {
			data := append([]byte(nil), payload...)
			if err := s.writeTCP(data); err != nil {
				if sess.removeStream(s) {
					s.stop()
					_ = sess.writeBinary(encodeClose(wispID, closeReasonNetworkError))
				}
				return
			}
		}
		s.consumed++
		if s.consumed >= continueThreshold {
			s.consumed = 0
			_ = sess.writeBinary(encodeContinue(wispID, initialBufferSize))
		}
		return
	}

	if len(payload) == 0 {
		return
	}
	data := append([]byte(nil), payload...)
	if err := s.writeUDP(data); err != nil {
		if sess.removeStream(s) {
			s.stop()
			_ = sess.writeBinary(encodeClose(wispID, closeReasonNetworkError))
		}
	}
}

func (sess *session) handleClientClose(wispID uint32) {
	s := sess.removeByWispID(wispID)
	if s == nil {
		return
	}
	s.stop()
	_ = s.writeClose()
}

func (sess *session) runPortalOutput() {
	defer sess.wg.Done()

	for {
		select {
		case <-sess.ctx.Done():
			return
		case m, ok := <-sess.recvCh:
			if !ok {
				if sess.ctx.Err() == nil {
					sess.handleGlobalPortalClose()
				}
				return
			}
			if m == nil {
				continue
			}
			if b := m.GetBytes(); b != nil && b.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE && m.StreamId == "" {
				sess.handleGlobalPortalClose()
				return
			}
			if m.StreamId == "" {
				continue
			}

			sess.mu.RLock()
			s := sess.byPortalID[m.StreamId]
			sess.mu.RUnlock()
			if s == nil {
				continue
			}

			select {
			case s.inCh <- m:
			default:
				if sess.ctx.Err() != nil {
					return
				}
				if sess.removeStream(s) {
					s.stop()
					sess.wg.Add(1)
					go func(st *wispStream) {
						defer sess.wg.Done()
						_ = st.writeClose()
						_ = sess.writeBinary(encodeClose(st.wispID, closeReasonNetworkError))
					}(s)
				}
			}
		}
	}
}

func (sess *session) runStreamReader(s *wispStream) {
	defer sess.wg.Done()
	defer s.stop()

	for {
		mote, err := s.reader.Read()
		if err != nil {
			if s.ctx.Err() != nil || sess.ctx.Err() != nil {
				return
			}
			if sess.removeStream(s) {
				_ = s.writeClose()
				_ = sess.writeBinary(encodeClose(s.wispID, closeReasonNetworkError))
			}
			return
		}

		switch p := mote.Payload.(type) {
		case *portalpb.Mote_Tcp:
			for data := p.Tcp.Data; len(data) > 0; {
				chunk := data
				if len(chunk) > maxTCPChunkSize {
					chunk = data[:maxTCPChunkSize]
				}
				if err := sess.writeBinary(encodeData(s.wispID, chunk)); err != nil {
					return
				}
				data = data[len(chunk):]
			}
		case *portalpb.Mote_Udp:
			if err := sess.writeBinary(encodeData(s.wispID, p.Udp.Data)); err != nil {
				return
			}
		case *portalpb.Mote_Bytes:
			if p.Bytes.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE {
				if sess.removeStream(s) {
					_ = sess.writeBinary(encodeClose(s.wispID, mapCloseReason(p.Bytes.Data)))
				}
				return
			}
		}
	}
}

func (sess *session) handleGlobalPortalClose() {
	streams := sess.drainStreams()
	for _, s := range streams {
		s.stop()
		_ = sess.writeBinary(encodeClose(s.wispID, closeReasonNetworkError))
	}
	sess.writeClose()
	sess.cancel()
	_ = sess.wsConn.Close()
}

func (sess *session) shutdown() {
	streams := sess.drainStreams()
	for _, s := range streams {
		s.stop()
		_ = s.writeClose()
	}
	sess.cancel()
	sess.recvCleanup()
	_ = sess.wsConn.Close()
	sess.wg.Wait()
	sess.cleanupPortal()
}

func (sess *session) drainStreams() []*wispStream {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	sess.closed = true
	streams := make([]*wispStream, 0, len(sess.byWispID))
	for _, s := range sess.byWispID {
		streams = append(streams, s)
	}
	clear(sess.byWispID)
	clear(sess.byPortalID)
	return streams
}

func (sess *session) removeByWispID(wispID uint32) *wispStream {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	s, ok := sess.byWispID[wispID]
	if !ok {
		return nil
	}
	delete(sess.byWispID, wispID)
	delete(sess.byPortalID, s.portalID)
	return s
}

func (sess *session) removeStream(s *wispStream) bool {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	cur, ok := sess.byWispID[s.wispID]
	if !ok || cur != s {
		return false
	}
	delete(sess.byWispID, s.wispID)
	delete(sess.byPortalID, s.portalID)
	return true
}
