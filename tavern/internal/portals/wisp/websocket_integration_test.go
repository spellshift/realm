package wisp_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/enttest"
	tavernhttp "realm.pub/tavern/internal/http"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/internal/portals/wisp"
	"realm.pub/tavern/portals/portalpb"

	_ "github.com/mattn/go-sqlite3"
	_ "realm.pub/tavern/internal/ent/runtime"
)

type wispTestEnv struct {
	EntClient       *ent.Client
	Mux             *mux.Mux
	Server          *httptest.Server
	WSURL           string
	User            *ent.User
	UnactivatedUser *ent.User
	TaskEnt         *ent.Task
	BeaconEnt       *ent.Beacon
}

func (env *wispTestEnv) Close() {
	env.Server.Close()
	env.EntClient.Close()
}

func setupWispTestEnv(t *testing.T) *wispTestEnv {
	t.Helper()
	ctx := context.Background()

	entClient := enttest.OpenTempDB(t)
	portalMux := mux.New()

	u, err := entClient.User.Create().
		SetOauthID("wisp-test-user").
		SetName("Wisp Test User").
		SetPhotoURL("http://example.com/photo.jpg").
		SetSessionToken("wisp-test-session").
		SetIsActivated(true).
		Save(ctx)
	require.NoError(t, err)

	unactivated, err := entClient.User.Create().
		SetOauthID("wisp-unactivated-user").
		SetName("Wisp Unactivated User").
		SetPhotoURL("http://example.com/photo2.jpg").
		SetSessionToken("wisp-unactivated-session").
		SetIsActivated(false).
		Save(ctx)
	require.NoError(t, err)

	h, err := entClient.Host.Create().
		SetName("wisp-host").
		SetIdentifier("wisp-host-1").
		SetPrimaryIP("127.0.0.1").
		SetPlatform(c2pb.Host_PLATFORM_LINUX).
		Save(ctx)
	require.NoError(t, err)

	b, err := entClient.Beacon.Create().
		SetIdentifier("wisp-beacon").
		SetName("wisp-beacon").
		SetHost(h).
		SetTransport(c2pb.Transport_TRANSPORT_HTTP1).
		Save(ctx)
	require.NoError(t, err)

	tom, err := entClient.Tome.Create().
		SetName("wisp-tome").
		SetDescription("wisp tome").
		SetAuthor("wisp-user").
		SetTactic("COMMAND_AND_CONTROL").
		SetEldritch("print('hello')").
		Save(ctx)
	require.NoError(t, err)

	q, err := entClient.Quest.Create().
		SetName("wisp-quest").
		SetCreator(u).
		SetTome(tom).
		Save(ctx)
	require.NoError(t, err)

	task, err := entClient.Task.Create().
		SetBeacon(b).
		SetQuest(q).
		Save(ctx)
	require.NoError(t, err)

	srv := tavernhttp.NewServer(
		tavernhttp.RouteMap{
			"/portals/wisp/ws": tavernhttp.Endpoint{
				Handler: wisp.NewHandler(entClient, portalMux),
			},
		},
		tavernhttp.WithAuthentication(entClient),
	)
	server := httptest.NewServer(srv)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/portals/wisp/ws"

	return &wispTestEnv{
		EntClient:       entClient,
		Mux:             portalMux,
		Server:          server,
		WSURL:           wsURL,
		User:            u,
		UnactivatedUser: unactivated,
		TaskEnt:         task,
		BeaconEnt:       b,
	}
}

func (env *wispTestEnv) dialAuthenticated(t *testing.T, portalID int) *websocket.Conn {
	t.Helper()
	header := http.Header{
		auth.HeaderAPIAccessToken: []string{env.User.AccessToken},
	}
	conn, resp, err := websocket.DefaultDialer.Dial(fmt.Sprintf("%s?portal_id=%d", env.WSURL, portalID), header)
	require.NoError(t, err)
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
	return conn
}

func makeConnectFrame(streamID uint32, streamType byte, dstPort uint16, dstAddr string) []byte {
	frame := make([]byte, 5+1+2+len(dstAddr))
	frame[0] = 0x01
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	frame[5] = streamType
	binary.LittleEndian.PutUint16(frame[6:8], dstPort)
	copy(frame[8:], dstAddr)
	return frame
}

func makeDataFrame(streamID uint32, payload []byte) []byte {
	frame := make([]byte, 5+len(payload))
	frame[0] = 0x02
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	copy(frame[5:], payload)
	return frame
}

func makeCloseFrame(streamID uint32, reason byte) []byte {
	frame := make([]byte, 6)
	frame[0] = 0x04
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	frame[5] = reason
	return frame
}

func readWSFrame(t *testing.T, conn *websocket.Conn) (byte, uint32, []byte) {
	t.Helper()
	require.NoError(t, conn.SetReadDeadline(time.Now().Add(5*time.Second)))
	msgType, msg, err := conn.ReadMessage()
	require.NoError(t, err)
	require.Equal(t, websocket.BinaryMessage, msgType)
	require.GreaterOrEqual(t, len(msg), 5)
	return msg[0], binary.LittleEndian.Uint32(msg[1:5]), msg[5:]
}

func readMote(t *testing.T, ch <-chan *portalpb.Mote) *portalpb.Mote {
	t.Helper()
	select {
	case m := <-ch:
		require.NotNil(t, m)
		return m
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for portal mote")
		return nil
	}
}

func TestWispInitialHandshake(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	portalID, teardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer teardown()

	conn := env.dialAuthenticated(t, portalID)
	defer conn.Close()

	pktType, streamID, payload := readWSFrame(t, conn)
	assert.Equal(t, byte(0x03), pktType)
	assert.Equal(t, uint32(0), streamID)
	require.Len(t, payload, 4)
	assert.Equal(t, uint32(128), binary.LittleEndian.Uint32(payload))
}

func TestWispTCPRoundTripCreditsAndClose(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	portalID, teardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer teardown()

	agentIn, cancelAgentIn := env.Mux.Subscribe(env.Mux.TopicIn(portalID))
	defer cancelAgentIn()

	conn := env.dialAuthenticated(t, portalID)
	defer conn.Close()

	pktType, streamID, payload := readWSFrame(t, conn)
	require.Equal(t, byte(0x03), pktType)
	require.Equal(t, uint32(0), streamID)
	require.Equal(t, uint32(128), binary.LittleEndian.Uint32(payload))

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(7, 0x01, 8080, "10.0.0.5")))

	dialMote := readMote(t, agentIn)
	portalStreamID := dialMote.StreamId
	assert.NotEqual(t, "7", portalStreamID)
	_, err = uuid.Parse(portalStreamID)
	assert.NoError(t, err)
	assert.Equal(t, uint64(0), dialMote.SeqId)
	require.NotNil(t, dialMote.GetTcp())
	assert.Empty(t, dialMote.GetTcp().Data)
	assert.Equal(t, "10.0.0.5", dialMote.GetTcp().DstAddr)
	assert.Equal(t, uint32(8080), dialMote.GetTcp().DstPort)

	for i := 0; i < 65; i++ {
		msg := fmt.Sprintf("pkt-%d", i)
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeDataFrame(7, []byte(msg))))
	}

	for i := 0; i < 65; i++ {
		m := readMote(t, agentIn)
		assert.Equal(t, portalStreamID, m.StreamId)
		assert.Equal(t, uint64(i+1), m.SeqId)
		require.NotNil(t, m.GetTcp())
		assert.Equal(t, fmt.Sprintf("pkt-%d", i), string(m.GetTcp().Data))
		assert.Equal(t, "10.0.0.5", m.GetTcp().DstAddr)
		assert.Equal(t, uint32(8080), m.GetTcp().DstPort)
	}

	pktType, streamID, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x03), pktType)
	assert.Equal(t, uint32(7), streamID)
	require.Len(t, payload, 4)
	assert.Equal(t, uint32(128), binary.LittleEndian.Uint32(payload))

	firstReply := []byte("hello-ordered")
	largeReply := bytes.Repeat([]byte("A"), 70000)

	require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
		StreamId: portalStreamID,
		SeqId:    1,
		Payload: &portalpb.Mote_Tcp{
			Tcp: &portalpb.TCPPayload{
				Data:    largeReply,
				DstAddr: "10.0.0.5",
				DstPort: 8080,
			},
		},
	}))
	require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
		StreamId: portalStreamID,
		SeqId:    0,
		Payload: &portalpb.Mote_Tcp{
			Tcp: &portalpb.TCPPayload{
				Data:    firstReply,
				DstAddr: "10.0.0.5",
				DstPort: 8080,
			},
		},
	}))

	pktType, streamID, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x02), pktType)
	assert.Equal(t, uint32(7), streamID)
	assert.Equal(t, firstReply, payload)

	var reconstructed []byte
	for len(reconstructed) < len(largeReply) {
		pktType, streamID, chunk := readWSFrame(t, conn)
		assert.Equal(t, byte(0x02), pktType)
		assert.Equal(t, uint32(7), streamID)
		assert.LessOrEqual(t, len(chunk), 65536)
		reconstructed = append(reconstructed, chunk...)
	}
	assert.Equal(t, largeReply, reconstructed)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeCloseFrame(7, 0x02)))

	closeMote := readMote(t, agentIn)
	assert.Equal(t, portalStreamID, closeMote.StreamId)
	assert.Equal(t, uint64(66), closeMote.SeqId)
	require.NotNil(t, closeMote.GetBytes())
	assert.Equal(t, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE, closeMote.GetBytes().Kind)
}

func TestWispAgentErrorCloseMappingAndStreamIsolation(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	portalID, teardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer teardown()

	agentIn, cancelAgentIn := env.Mux.Subscribe(env.Mux.TopicIn(portalID))
	defer cancelAgentIn()

	conn := env.dialAuthenticated(t, portalID)
	defer conn.Close()

	pktType, _, _ := readWSFrame(t, conn)
	require.Equal(t, byte(0x03), pktType)

	portalStreamIDs := make(map[uint32]string)
	for _, id := range []uint32{1, 2, 3, 4} {
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(id, 0x01, 22, fmt.Sprintf("10.0.0.%d", id))))
		m := readMote(t, agentIn)
		portalStreamIDs[id] = m.StreamId
	}

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(0, 0x01, 22, "10.0.0.99")))
	pktType, sid, payload := readWSFrame(t, conn)
	assert.Equal(t, byte(0x04), pktType)
	assert.Equal(t, uint32(0), sid)
	assert.Equal(t, []byte{0x41}, payload)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(1, 0x01, 22, "10.0.0.99")))
	pktType, sid, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x04), pktType)
	assert.Equal(t, uint32(1), sid)
	assert.Equal(t, []byte{0x41}, payload)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(5, 0x99, 22, "10.0.0.99")))
	pktType, sid, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x04), pktType)
	assert.Equal(t, uint32(5), sid)
	assert.Equal(t, []byte{0x41}, payload)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(6, 0x01, 22, strings.Repeat("a", 254))))
	pktType, sid, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x04), pktType)
	assert.Equal(t, uint32(6), sid)
	assert.Equal(t, []byte{0x41}, payload)

	closeCases := []struct {
		wispID     uint32
		errMsg     string
		wantReason byte
	}{
		{wispID: 2, errMsg: "tcp connect failed 10.0.0.2:22: connection refused", wantReason: 0x44},
		{wispID: 3, errMsg: "tcp connect timeout: 10.0.0.3:22", wantReason: 0x43},
		{wispID: 4, errMsg: "EOF", wantReason: 0x02},
	}

	for _, tc := range closeCases {
		require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
			StreamId: portalStreamIDs[tc.wispID],
			SeqId:    0,
			Payload: &portalpb.Mote_Bytes{
				Bytes: &portalpb.BytesPayload{
					Kind: portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE,
					Data: []byte(tc.errMsg),
				},
			},
		}))
		pktType, sid, payload = readWSFrame(t, conn)
		assert.Equal(t, byte(0x04), pktType)
		assert.Equal(t, tc.wispID, sid)
		assert.Equal(t, []byte{tc.wantReason}, payload)
	}

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeDataFrame(1, nil)))
	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeDataFrame(1, []byte("still-alive"))))
	aliveIn := readMote(t, agentIn)
	assert.Equal(t, portalStreamIDs[1], aliveIn.StreamId)
	assert.Equal(t, uint64(1), aliveIn.SeqId)
	assert.Equal(t, "still-alive", string(aliveIn.GetTcp().Data))

	require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
		StreamId: portalStreamIDs[1],
		SeqId:    0,
		Payload: &portalpb.Mote_Tcp{
			Tcp: &portalpb.TCPPayload{
				Data:    []byte("pong"),
				DstAddr: "10.0.0.1",
				DstPort: 22,
			},
		},
	}))
	pktType, sid, payload = readWSFrame(t, conn)
	assert.Equal(t, byte(0x02), pktType)
	assert.Equal(t, uint32(1), sid)
	assert.Equal(t, []byte("pong"), payload)

	require.NoError(t, conn.Close())
	disconnectClose := readMote(t, agentIn)
	assert.Equal(t, portalStreamIDs[1], disconnectClose.StreamId)
	assert.Equal(t, uint64(2), disconnectClose.SeqId)
	require.NotNil(t, disconnectClose.GetBytes())
	assert.Equal(t, portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE, disconnectClose.GetBytes().Kind)
}

func TestWispUDPRoundTrip(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	portalID, teardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer teardown()

	agentIn, cancelAgentIn := env.Mux.Subscribe(env.Mux.TopicIn(portalID))
	defer cancelAgentIn()

	conn := env.dialAuthenticated(t, portalID)
	defer conn.Close()

	pktType, _, _ := readWSFrame(t, conn)
	require.Equal(t, byte(0x03), pktType)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(9, 0x02, 53, "10.0.0.53")))
	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeDataFrame(9, []byte("dns-query"))))

	udpIn := readMote(t, agentIn)
	assert.Equal(t, uint64(0), udpIn.SeqId)
	_, err = uuid.Parse(udpIn.StreamId)
	assert.NoError(t, err)
	require.NotNil(t, udpIn.GetUdp())
	assert.Equal(t, []byte("dns-query"), udpIn.GetUdp().Data)
	assert.Equal(t, "10.0.0.53", udpIn.GetUdp().DstAddr)
	assert.Equal(t, uint32(53), udpIn.GetUdp().DstPort)

	require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
		StreamId: udpIn.StreamId,
		SeqId:    0,
		Payload: &portalpb.Mote_Udp{
			Udp: &portalpb.UDPPayload{
				Data:    []byte("dns-reply"),
				DstAddr: "10.0.0.53",
				DstPort: 53,
			},
		},
	}))

	pktType, sid, payload := readWSFrame(t, conn)
	assert.Equal(t, byte(0x02), pktType)
	assert.Equal(t, uint32(9), sid)
	assert.Equal(t, []byte("dns-reply"), payload)
}

func TestWispGlobalPortalClose(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	portalID, teardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer teardown()

	agentIn, cancelAgentIn := env.Mux.Subscribe(env.Mux.TopicIn(portalID))
	defer cancelAgentIn()

	conn := env.dialAuthenticated(t, portalID)
	defer conn.Close()

	pktType, _, _ := readWSFrame(t, conn)
	require.Equal(t, byte(0x03), pktType)

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(1, 0x01, 443, "10.0.0.10")))
	_ = readMote(t, agentIn)

	require.NoError(t, env.Mux.Publish(ctx, env.Mux.TopicOut(portalID), &portalpb.Mote{
		StreamId: "",
		SeqId:    0,
		Payload: &portalpb.Mote_Bytes{
			Bytes: &portalpb.BytesPayload{
				Kind: portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE,
			},
		},
	}))

	pktType, sid, payload := readWSFrame(t, conn)
	assert.Equal(t, byte(0x04), pktType)
	assert.Equal(t, uint32(1), sid)
	assert.Equal(t, []byte{0x03}, payload)

	require.NoError(t, conn.SetReadDeadline(time.Now().Add(5*time.Second)))
	_, _, err = conn.ReadMessage()
	assert.Error(t, err)
}

func TestWispPortalResolutionAndAuth(t *testing.T) {
	ctx := context.Background()
	env := setupWispTestEnv(t)
	defer env.Close()

	oldPortalID, oldTeardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)

	_, resp, err := websocket.DefaultDialer.Dial(fmt.Sprintf("%s?portal_id=%d", env.WSURL, oldPortalID), nil)
	require.Error(t, err)
	require.NotNil(t, resp)
	assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)

	unactivatedHeader := http.Header{
		auth.HeaderAPIAccessToken: []string{env.UnactivatedUser.AccessToken},
	}
	_, resp, err = websocket.DefaultDialer.Dial(fmt.Sprintf("%s?portal_id=%d", env.WSURL, oldPortalID), unactivatedHeader)
	require.Error(t, err)
	require.NotNil(t, resp)
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)

	authHeader := http.Header{
		auth.HeaderAPIAccessToken: []string{env.User.AccessToken},
	}

	_, resp, err = websocket.DefaultDialer.Dial(fmt.Sprintf("%s?portal_id=999999", env.WSURL), authHeader)
	require.Error(t, err)
	require.NotNil(t, resp)
	assert.Equal(t, http.StatusNotFound, resp.StatusCode)

	oldTeardown()
	_, resp, err = websocket.DefaultDialer.Dial(fmt.Sprintf("%s?portal_id=%d", env.WSURL, oldPortalID), authHeader)
	require.Error(t, err)
	require.NotNil(t, resp)
	assert.Equal(t, http.StatusGone, resp.StatusCode)

	newPortalID, newTeardown, err := env.Mux.CreatePortal(ctx, env.EntClient, env.TaskEnt.ID, 0)
	require.NoError(t, err)
	defer newTeardown()
	require.NotEqual(t, oldPortalID, newPortalID)

	agentIn, cancelAgentIn := env.Mux.Subscribe(env.Mux.TopicIn(newPortalID))
	defer cancelAgentIn()

	conn := env.dialAuthenticated(t, oldPortalID)
	defer conn.Close()

	pktType, sid, payload := readWSFrame(t, conn)
	assert.Equal(t, byte(0x03), pktType)
	assert.Equal(t, uint32(0), sid)
	assert.Equal(t, uint32(128), binary.LittleEndian.Uint32(payload))

	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, makeConnectFrame(1, 0x01, 80, "10.0.0.80")))
	m := readMote(t, agentIn)
	require.NotNil(t, m.GetTcp())
	assert.Equal(t, "10.0.0.80", m.GetTcp().DstAddr)
	assert.Equal(t, uint32(80), m.GetTcp().DstPort)
}
