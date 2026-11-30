package fs

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent/enttest"
	_ "realm.pub/tavern/internal/ent/runtime"
	tavernhttp "realm.pub/tavern/internal/http"
	"realm.pub/tavern/internal/logging"
	"realm.pub/tavern/internal/portals/mux"
)

// heartbeatAuditRecorder captures audit entries so tests can assert on
// server-side session teardown (portal.fs_session_closed) directly, rather
// than only inferring it from client-observed socket/read behavior.
type heartbeatAuditRecorder struct {
	mu      sync.Mutex
	entries []logging.AuditEntry
}

func (r *heartbeatAuditRecorder) Enqueue(e logging.AuditEntry) {
	r.mu.Lock()
	r.entries = append(r.entries, e)
	r.mu.Unlock()
}

func (r *heartbeatAuditRecorder) closedPortal(id int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.entries {
		if e.TargetType == "portal" && e.TargetID == strconv.Itoa(id) && e.Action == "portal.fs_session_closed" {
			return true
		}
	}
	return false
}

// newHeartbeatTestServer builds the minimum fixture needed to dial the FS
// bridge: one activated user and one open portal with no attached beacon.
// readWaitTimeout/pingPeriod are set on this call's own *Handler instance
// (not a shared package var), so shortening them for a test can never race
// a concurrently running session — whether from another test or a
// previous one whose goroutine outlives its own test function returning.
func newHeartbeatTestServer(t *testing.T, readWaitTimeout, pingPeriod time.Duration) (wsURL string, header map[string][]string, portalID int, audits *heartbeatAuditRecorder, cleanup func()) {
	t.Helper()
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	portalMux := mux.New()
	audits = &heartbeatAuditRecorder{}
	logging.SetAuditPersister(audits)
	u, err := graph.User.Create().SetOauthID("hb-user").SetName("HB User").SetPhotoURL("http://example.com/u").SetSessionToken("hb-session").SetIsActivated(true).Save(ctx)
	require.NoError(t, err)
	host, err := graph.Host.Create().SetName("hb-host").SetIdentifier("hb-host").SetPrimaryIP("127.0.0.1").SetPlatform(c2pb.Host_PLATFORM_LINUX).Save(ctx)
	require.NoError(t, err)
	beacon, err := graph.Beacon.Create().SetIdentifier("hb-beacon").SetName("hb-beacon").SetHost(host).SetTransport(c2pb.Transport_TRANSPORT_HTTP1).Save(ctx)
	require.NoError(t, err)
	tome, err := graph.Tome.Create().SetName("hb-tome").SetDescription("hb tome").SetAuthor("hb-user").SetTactic("COMMAND_AND_CONTROL").SetEldritch("print('hi')").Save(ctx)
	require.NoError(t, err)
	quest, err := graph.Quest.Create().SetName("hb-quest").SetCreator(u).SetTome(tome).Save(ctx)
	require.NoError(t, err)
	task, err := graph.Task.Create().SetBeacon(beacon).SetQuest(quest).Save(ctx)
	require.NoError(t, err)
	id, teardownPortal, err := portalMux.CreatePortal(ctx, graph, task.ID, 0)
	require.NoError(t, err)
	// A subscriber on TopicIn mirrors the real imix side of the portal;
	// without one, the scoped CLOSE mote this handler publishes on
	// teardown has nothing local to dispatch to and may fall through to a
	// slower path, which would pad every test in this file by several
	// seconds without it actually being the heartbeat's own timing.
	agentIn, unsubscribe := portalMux.Subscribe(portalMux.TopicIn(id))
	go func() {
		for range agentIn { //nolint:revive // drain only
		}
	}()

	handler := NewHandler(graph, portalMux)
	handler.readWaitTimeout = readWaitTimeout
	handler.pingPeriod = pingPeriod
	server := httptest.NewServer(tavernhttp.NewServer(tavernhttp.RouteMap{"/portals/fs/ws": tavernhttp.Endpoint{Handler: handler}}, tavernhttp.WithAuthentication(graph)))

	url := "ws" + strings.TrimPrefix(server.URL, "http") + fmt.Sprintf("/portals/fs/ws?portal_id=%d", id)
	return url, map[string][]string{auth.HeaderAPIAccessToken: {u.AccessToken}}, id, audits, func() {
		server.Close()
		unsubscribe()
		teardownPortal()
		graph.Close()
		logging.SetAuditPersister(nil)
	}
}

// readLoop keeps calling ReadMessage so gorilla/websocket's default ping
// handler can observe and auto-answer server Pings with Pongs, the same way
// a browser's WebSocket stack answers Pings at the network layer regardless
// of whether application code is reading. Non-control frames are forwarded
// on the returned channel; the first error (close/deadline) it sees is
// recorded for stop() to report.
func readLoop(conn *websocket.Conn) (messages <-chan []byte, stop func() error) {
	ch := make(chan []byte, 16)
	done := make(chan error, 1)
	go func() {
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				done <- err
				close(ch)
				return
			}
			select {
			case ch <- data:
			default:
			}
		}
	}()
	return ch, func() error {
		select {
		case err := <-done:
			return err
		case <-time.After(300 * time.Millisecond):
			return nil // no error surfaced; still alive
		}
	}
}

// TestFSWebsocketHeartbeatKeepsLiveConnectionOpen shortens the heartbeat
// timers so a peer that keeps answering Pings survives well past what the
// original (much longer) read deadline would have been, proving the pong
// handler is actually renewing the deadline rather than the ping being an
// inert no-op.
func TestFSWebsocketHeartbeatKeepsLiveConnectionOpen(t *testing.T) {
	const readWaitTimeout = 150 * time.Millisecond
	const pingPeriod = 40 * time.Millisecond

	wsURL, header, _, _, cleanup := newHeartbeatTestServer(t, readWaitTimeout, pingPeriod)
	defer cleanup()

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, header)
	require.NoError(t, err)
	defer conn.Close()

	messages, stop := readLoop(conn)
	// Outlive the original (shortened) read deadline several times over;
	// without pong-driven renewal the server would have closed by now.
	time.Sleep(10 * readWaitTimeout)
	require.NoError(t, stop(), "connection must still be open; the heartbeat should have kept it alive")

	// Prove the session is still genuinely usable end-to-end, not just
	// quiet: a request sent after the extended idle period must still get
	// a prompt reply. An invalid operation is rejected locally by the
	// bridge without needing a live imix agent on the other end.
	require.NoError(t, conn.WriteJSON(map[string]any{"requestId": "9", "operation": "WRITE", "path": "L2E="}))
	deadline := time.After(2 * time.Second)
	for {
		select {
		case data := <-messages:
			var frame map[string]any
			require.NoError(t, json.Unmarshal(data, &frame))
			if frame["requestId"] == "9" {
				require.Equal(t, "error", frame["type"])
				return
			}
			// Earlier frame (e.g. the initial hello); keep looking.
		case <-deadline:
			t.Fatal("no response to a request sent after an extended idle period; the session did not stay usable")
		}
	}
}

// TestFSWebsocketHeartbeatClosesDeadConnection verifies the other half: a
// peer that stops reading (and therefore never answers a Ping with a Pong,
// exactly like a client whose TCP path silently died) must have its session
// torn down once the read deadline lapses, instead of leaking forever.
func TestFSWebsocketHeartbeatClosesDeadConnection(t *testing.T) {
	const readWaitTimeout = 100 * time.Millisecond
	const pingPeriod = 30 * time.Millisecond

	wsURL, header, portalID, audits, cleanup := newHeartbeatTestServer(t, readWaitTimeout, pingPeriod)
	defer cleanup()

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, header)
	require.NoError(t, err)
	defer conn.Close()

	// Read exactly the hello frame, then go completely silent: no further
	// reads at all, on this goroutine or any other. gorilla/websocket only
	// processes (and auto-answers) control frames like Ping while a Read
	// call is in flight, so not issuing one means this peer never answers
	// a server Ping with a Pong — simulating a peer whose network path
	// died without a TCP close or WebSocket close frame. Critically, this
	// must NOT be done via a background goroutine blocked in ReadMessage:
	// a blocked ReadMessage still transparently auto-pongs incoming Pings
	// even though no data frame has arrived (and its own read deadline
	// would then race the server's, letting the test pass even if the
	// server's own deadline never actually fires). That blocked-but-live
	// case is exactly what the other test in this file covers; here there
	// is deliberately no concurrent read of any kind during the silent
	// window below.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err = conn.ReadMessage()
	require.NoError(t, err)

	// Stay silent well past the shortened read deadline. With no pong
	// renewing it, the server's deadline lapses, inputLoop's NextReader
	// errors out, and ServeHTTP closes the underlying TCP connection — at
	// the OS level, independent of whether this test ever calls Read
	// again.
	time.Sleep(10 * readWaitTimeout)

	// Assert the server-side teardown directly via its audit log, rather
	// than only inferring it from this test's own subsequent read: the
	// "portal.fs_session_closed" audit is emitted after inputLoop/
	// outputLoop have both exited, the scoped CLOSE mote was published,
	// and the mux subscription (agentIn) plus the OpenPortal reference
	// were released, so its presence is direct, unambiguous proof the
	// resources actually got cleaned up — not just that the socket
	// happened to look closed from this end.
	require.Eventually(t, func() bool { return audits.closedPortal(portalID) }, 2*time.Second, 10*time.Millisecond,
		"server must have torn down the dead peer's session (mux subscription, OpenPortal reference) during the silent window, not leaked it")

	// A read issued now must observe the server's close (already queued
	// by the OS) near-instantly, corroborating the audit signal above. If
	// it instead blocks for anywhere close to its own deadline, the
	// server never actually closed and the session leaked.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	start := time.Now()
	_, _, err = conn.ReadMessage()
	require.Error(t, err, "a dead peer's session must eventually be torn down, not leak forever")
	require.Less(t, time.Since(start), 500*time.Millisecond, "the server should have already closed during the silent period, not left the socket open")
}
