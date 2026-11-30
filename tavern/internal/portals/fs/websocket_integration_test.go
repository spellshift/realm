package fs_test

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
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
	"realm.pub/tavern/internal/portals/fs"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/portals/portalpb"
)

type auditRecorder struct {
	mu      sync.Mutex
	entries []logging.AuditEntry
}

func (r *auditRecorder) Enqueue(e logging.AuditEntry) {
	r.mu.Lock()
	r.entries = append(r.entries, e)
	r.mu.Unlock()
}
func (r *auditRecorder) snapshot() []logging.AuditEntry {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]logging.AuditEntry(nil), r.entries...)
}

func readControl(t *testing.T, conn *websocket.Conn, kind string) map[string]any {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var frame map[string]any
	require.NoError(t, conn.ReadJSON(&frame))
	require.Equal(t, kind, frame["type"])
	return frame
}

func TestFSWebsocketBridge(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	portalMux := mux.New()
	audits := &auditRecorder{}
	logging.SetAuditPersister(audits)
	defer logging.SetAuditPersister(nil)
	u, err := graph.User.Create().SetOauthID("fs-user").SetName("FS User").SetPhotoURL("http://example.com/u").SetSessionToken("fs-session").SetIsActivated(true).Save(ctx)
	require.NoError(t, err)
	unactivated, err := graph.User.Create().SetOauthID("fs-inactive").SetName("Inactive FS User").SetPhotoURL("http://example.com/i").SetSessionToken("fs-inactive-session").SetIsActivated(false).Save(ctx)
	require.NoError(t, err)
	host, err := graph.Host.Create().SetName("fs-host").SetIdentifier("fs-host").SetPrimaryIP("127.0.0.1").SetPlatform(c2pb.Host_PLATFORM_LINUX).Save(ctx)
	require.NoError(t, err)
	beacon, err := graph.Beacon.Create().SetIdentifier("fs-beacon").SetName("fs-beacon").SetHost(host).SetTransport(c2pb.Transport_TRANSPORT_HTTP1).Save(ctx)
	require.NoError(t, err)
	tome, err := graph.Tome.Create().SetName("fs-tome").SetDescription("fs tome").SetAuthor("fs-user").SetTactic("COMMAND_AND_CONTROL").SetEldritch("print('hi')").Save(ctx)
	require.NoError(t, err)
	quest, err := graph.Quest.Create().SetName("fs-quest").SetCreator(u).SetTome(tome).Save(ctx)
	require.NoError(t, err)
	task, err := graph.Task.Create().SetBeacon(beacon).SetQuest(quest).Save(ctx)
	require.NoError(t, err)
	id, teardown, err := portalMux.CreatePortal(ctx, graph, task.ID, 0)
	require.NoError(t, err)
	defer teardown()

	server := httptest.NewServer(tavernhttp.NewServer(tavernhttp.RouteMap{"/portals/fs/ws": tavernhttp.Endpoint{Handler: fs.NewHandler(graph, portalMux)}}, tavernhttp.WithAuthentication(graph)))
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + fmt.Sprintf("/portals/fs/ws?portal_id=%d", id)
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	require.Error(t, err)
	require.Equal(t, http.StatusUnauthorized, resp.StatusCode)
	_, resp, err = websocket.DefaultDialer.Dial(wsURL, http.Header{auth.HeaderAPIAccessToken: []string{unactivated.AccessToken}})
	require.Error(t, err)
	require.Equal(t, http.StatusForbidden, resp.StatusCode)
	goodHeader := http.Header{auth.HeaderAPIAccessToken: []string{u.AccessToken}}
	badOrigin := goodHeader.Clone()
	badOrigin.Set("Origin", "https://attacker.example")
	_, resp, err = websocket.DefaultDialer.Dial(wsURL, badOrigin)
	require.Error(t, err)
	require.Equal(t, http.StatusForbidden, resp.StatusCode)

	agentIn, unsubscribe := portalMux.Subscribe(portalMux.TopicIn(id))
	defer unsubscribe()
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, goodHeader)
	require.NoError(t, err)
	defer conn.Close()
	require.Equal(t, strconv.Itoa(id), readControl(t, conn, "hello")["portalId"])
	path := []byte{'/', 'a', 0xff}
	for _, reqID := range []string{"18446744073709551615", "2"} {
		require.NoError(t, conn.WriteJSON(map[string]any{"requestId": reqID, "operation": "READDIR", "path": base64.StdEncoding.EncodeToString(path), "offset": "0", "size": 2}))
	}
	motes := make(map[uint64]*portalpb.Mote)
	for range 2 {
		select {
		case m := <-agentIn:
			require.NotNil(t, m.GetFs().GetRequest())
			require.Equal(t, path, m.GetFs().GetRequest().Path)
			motes[m.GetFs().GetRequest().RequestId] = m
		case <-time.After(5 * time.Second):
			t.Fatal("no request on TopicIn")
		}
	}
	require.Len(t, motes, 2)
	require.Equal(t, motes[uint64(2)].StreamId, motes[^uint64(0)].StreamId)
	require.NotEmpty(t, motes[uint64(2)].StreamId)
	require.True(t, strings.HasPrefix(motes[uint64(2)].StreamId, "fs-"), "stream ID %q lacks fs- prefix", motes[uint64(2)].StreamId)
	require.Equal(t, uint64(0), motes[^uint64(0)].SeqId)
	require.Equal(t, uint64(1), motes[uint64(2)].SeqId)
	name := []byte{'n', 0xfe}
	data := []byte{0, 0xff, 1}
	require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: "other-stream", SeqId: 0, Payload: &portalpb.Mote_Fs{Fs: &portalpb.FSPayload{Body: &portalpb.FSPayload_Response{Response: &portalpb.FSResponse{RequestId: 2}}}}}))
	// Own-stream non-FS motes consume their sequence ID without ending the FS session.
	require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: motes[2].StreamId, SeqId: 0, Payload: &portalpb.Mote_Tcp{Tcp: &portalpb.TCPPayload{Data: []byte("ignore")}}}))
	// Deliver sequence 2 first. The ordered reader must still emit sequence 1 first.
	for _, item := range []struct{ seq, reqID uint64 }{{2, ^uint64(0)}, {1, 2}} {
		seq, reqID := item.seq, item.reqID
		res := &portalpb.FSResponse{RequestId: reqID, Error: portalpb.FSError_FS_ERROR_UNSPECIFIED, Entries: []*portalpb.FSDirEntry{{Name: name, Metadata: &portalpb.FSMetadata{Size: ^uint64(0), Inode: ^uint64(0), Dev: 259}}}, Data: data, LinkTarget: []byte{0xff, 'x'}, NextOffset: ^uint64(0), Eof: true}
		require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: motes[reqID].StreamId, SeqId: uint64(seq), Payload: &portalpb.Mote_Fs{Fs: &portalpb.FSPayload{Body: &portalpb.FSPayload_Response{Response: res}}}}))
	}
	for _, wantID := range []string{"2", "18446744073709551615"} {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		var result struct {
			RequestID string `json:"requestId"`
			Entries   []struct {
				Name     []byte `json:"name"`
				Metadata struct {
					Size  string `json:"size"`
					Inode string `json:"inode"`
					Dev   string `json:"dev"`
				} `json:"metadata"`
			} `json:"entries"`
			Data       []byte `json:"data"`
			LinkTarget []byte `json:"linkTarget"`
			NextOffset string `json:"nextOffset"`
		}
		require.NoError(t, conn.ReadJSON(&result))
		require.Equal(t, wantID, result.RequestID)
		require.Equal(t, name, result.Entries[0].Name)
		require.Equal(t, "18446744073709551615", result.Entries[0].Metadata.Size)
		require.Equal(t, "18446744073709551615", result.Entries[0].Metadata.Inode)
		require.Equal(t, "259", result.Entries[0].Metadata.Dev, "dev must round-trip so entries colliding on inode across filesystems stay distinguishable")
		require.Equal(t, data, result.Data)
		require.Equal(t, []byte{0xff, 'x'}, result.LinkTarget)
		require.Equal(t, "18446744073709551615", result.NextOffset)
	}
	require.NoError(t, conn.WriteJSON(map[string]any{"requestId": "99", "operation": "READ", "path": "L2E=", "size": 1}))
	var oversizedRequest *portalpb.Mote
	select {
	case oversizedRequest = <-agentIn:
	case <-time.After(5 * time.Second):
		t.Fatal("no oversized request")
	}
	require.Equal(t, uint64(2), oversizedRequest.SeqId)
	require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: oversizedRequest.StreamId, SeqId: 3, Payload: &portalpb.Mote_Fs{Fs: &portalpb.FSPayload{Body: &portalpb.FSPayload_Response{Response: &portalpb.FSResponse{RequestId: 99, Data: make([]byte, 1<<20)}}}}}))
	require.Equal(t, "99", readControl(t, conn, "error")["requestId"])
	require.NoError(t, conn.WriteJSON(map[string]any{"requestId": "100", "operation": "GETATTR", "path": "L2E="}))
	var followup *portalpb.Mote
	select {
	case followup = <-agentIn:
	case <-time.After(5 * time.Second):
		t.Fatal("no follow-up request")
	}
	require.Equal(t, uint64(3), followup.SeqId)
	require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: followup.StreamId, SeqId: 4, Payload: &portalpb.Mote_Fs{Fs: &portalpb.FSPayload{Body: &portalpb.FSPayload_Response{Response: &portalpb.FSResponse{RequestId: 100}}}}}))
	var followupResult struct {
		RequestID string `json:"requestId"`
	}
	require.NoError(t, conn.ReadJSON(&followupResult))
	require.Equal(t, "100", followupResult.RequestID)
	// Invalid operations are rejected locally and never reach TopicIn.
	require.NoError(t, conn.WriteMessage(websocket.TextMessage, []byte(`{"requestId":"3","operation":"WRITE","path":"L2E="}`)))
	var rejection map[string]any
	require.NoError(t, conn.ReadJSON(&rejection))
	require.Equal(t, "3", rejection["requestId"])
	require.Equal(t, "EINVAL", rejection["error"])
	require.NoError(t, conn.WriteMessage(websocket.TextMessage, []byte(`{"requestId":"777","operation":"GETATTR","path":"L2E="} trailing`)))
	require.Equal(t, "777", readControl(t, conn, "error")["requestId"])
	select {
	case m := <-agentIn:
		t.Fatalf("invalid request published: %v", m)
	case <-time.After(100 * time.Millisecond):
	}

	// A second browser connection has a distinct FS stream and closes it on disconnect.
	other, _, err := websocket.DefaultDialer.Dial(wsURL, goodHeader)
	require.NoError(t, err)
	require.Equal(t, strconv.Itoa(id), readControl(t, other, "hello")["portalId"])
	require.NoError(t, other.WriteJSON(map[string]any{"requestId": "1", "operation": "GETATTR", "path": "L2E="}))
	var otherRequest *portalpb.Mote
	select {
	case otherRequest = <-agentIn:
	case <-time.After(5 * time.Second):
		t.Fatal("no second socket request")
	}
	require.NotEqual(t, motes[uint64(2)].StreamId, otherRequest.StreamId)
	require.Equal(t, uint64(0), otherRequest.SeqId)
	require.NoError(t, other.Close())
	select {
	case m := <-agentIn:
		require.Equal(t, otherRequest.StreamId, m.StreamId)
		require.Equal(t, uint64(1), m.SeqId)
		require.Equal(t, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE, m.GetBytes().Kind)
	case <-time.After(5 * time.Second):
		t.Fatal("no stream close on client disconnect")
	}

	// Keep 64 requests pending to exercise duplicate and in-flight limit errors.
	for requestID := 4; requestID < 68; requestID++ {
		require.NoError(t, conn.WriteJSON(map[string]any{"requestId": strconv.Itoa(requestID), "operation": "GETATTR", "path": "L2E="}))
	}
	for requestID := 4; requestID < 68; requestID++ {
		select {
		case m := <-agentIn:
			require.Equal(t, uint64(requestID), m.GetFs().GetRequest().RequestId)
		case <-time.After(5 * time.Second):
			t.Fatal("pending request not published")
		}
	}
	require.NoError(t, conn.WriteJSON(map[string]any{"requestId": "4", "operation": "GETATTR", "path": "L2E="}))
	require.Equal(t, "4", readControl(t, conn, "error")["requestId"])
	require.NoError(t, conn.WriteJSON(map[string]any{"requestId": "68", "operation": "GETATTR", "path": "L2E="}))
	require.Equal(t, "68", readControl(t, conn, "error")["requestId"])

	require.NoError(t, portalMux.Publish(ctx, portalMux.TopicOut(id), &portalpb.Mote{StreamId: "", Payload: &portalpb.Mote_Bytes{Bytes: &portalpb.BytesPayload{Kind: portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE}}}))
	require.Equal(t, "portal_closed", readControl(t, conn, "closed")["reason"])
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, _, err = conn.ReadMessage()
	require.Error(t, err)
	select {
	case m := <-agentIn:
		require.Equal(t, motes[uint64(2)].StreamId, m.StreamId)
		require.Equal(t, uint64(68), m.SeqId)
		require.Equal(t, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE, m.GetBytes().Kind)
	case <-time.After(5 * time.Second):
		t.Fatal("no stream close on socket teardown")
	}
	// A close that predates Subscribe is replayed, so a late socket cannot hang.
	late, _, err := websocket.DefaultDialer.Dial(wsURL, goodHeader)
	require.NoError(t, err)
	defer late.Close()
	require.Equal(t, strconv.Itoa(id), readControl(t, late, "hello")["portalId"])
	require.Equal(t, "portal_closed", readControl(t, late, "closed")["reason"])
	require.Eventually(t, func() bool {
		var opened, closed bool
		for _, e := range audits.snapshot() {
			if e.TargetType != "portal" || e.TargetID != strconv.Itoa(id) || e.Actor.ID != strconv.Itoa(u.ID) {
				continue
			}
			if e.Action == "portal.fs_session_opened" {
				opened = true
			}
			if e.Action == "portal.fs_session_closed" && e.Details["reason"] == "portal_closed" {
				closed = true
			}
		}
		return opened && closed
	}, 5*time.Second, 10*time.Millisecond)
	newID, newTeardown, err := portalMux.CreatePortal(ctx, graph, task.ID, 0)
	require.NoError(t, err)
	defer newTeardown()
	require.NotEqual(t, id, newID)
	upgraded, _, err := websocket.DefaultDialer.Dial(wsURL, goodHeader)
	require.NoError(t, err)
	require.Equal(t, strconv.Itoa(newID), readControl(t, upgraded, "hello")["portalId"])
	require.NoError(t, upgraded.Close())
	require.Eventually(t, func() bool {
		for _, e := range audits.snapshot() {
			if e.Action == "portal.fs_session_opened" && e.TargetID == strconv.Itoa(newID) && fmt.Sprint(e.Details["requested_portal_id"]) == strconv.Itoa(id) {
				return true
			}
		}
		return false
	}, 5*time.Second, 10*time.Millisecond)

	newAgentIn, unsubscribeNew := portalMux.Subscribe(portalMux.TopicIn(newID))
	defer unsubscribeNew()
	oversize, _, err := websocket.DefaultDialer.Dial(wsURL, goodHeader)
	require.NoError(t, err)
	defer oversize.Close()
	require.Equal(t, strconv.Itoa(newID), readControl(t, oversize, "hello")["portalId"])
	require.NoError(t, oversize.WriteJSON(map[string]any{"requestId": "200", "operation": "GETATTR", "path": "L2E="}))
	var pending *portalpb.Mote
	requestDeadline := time.After(5 * time.Second)
	for pending == nil {
		select {
		case m := <-newAgentIn:
			if m.GetFs().GetRequest().GetRequestId() == 200 {
				pending = m
			}
		case <-requestDeadline:
			t.Fatal("no pending request before oversized frame")
		}
	}
	require.Equal(t, uint64(0), pending.SeqId)
	require.NoError(t, oversize.WriteMessage(websocket.TextMessage, []byte(strings.Repeat("x", (1<<20)+1))))
	require.Equal(t, "request_too_large", readControl(t, oversize, "closed")["reason"])
	_ = oversize.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, _, err = oversize.ReadMessage()
	require.Error(t, err)
	select {
	case m := <-newAgentIn:
		require.Equal(t, pending.StreamId, m.StreamId)
		require.Equal(t, uint64(1), m.SeqId)
		require.Equal(t, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE, m.GetBytes().Kind)
	case <-time.After(5 * time.Second):
		t.Fatal("no stream close after oversized frame")
	}
}
