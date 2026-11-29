package e2e_test

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cloud.google.com/go/pubsub/v2/pstest"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type wispGraphQLResponse struct {
	Data   json.RawMessage `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

func wispQueryGraphQL(t *testing.T, tavernURL string, query string, variables map[string]interface{}) json.RawMessage {
	t.Helper()
	bodyObj := map[string]interface{}{
		"query": query,
	}
	if variables != nil {
		bodyObj["variables"] = variables
	}
	bodyBytes, err := json.Marshal(bodyObj)
	require.NoError(t, err)

	resp, err := http.Post(tavernURL+"/graphql", "application/json", bytes.NewReader(bodyBytes))
	require.NoError(t, err)
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	require.NoError(t, err)

	var gqlResp wispGraphQLResponse
	require.NoError(t, json.Unmarshal(respBytes, &gqlResp), "failed to unmarshal graphql response: %s", string(respBytes))
	if len(gqlResp.Errors) > 0 {
		t.Fatalf("graphql returned errors: %v (response: %s)", gqlResp.Errors, string(respBytes))
	}
	return gqlResp.Data
}

func wispGetFreePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	port := l.Addr().(*net.TCPAddr).Port
	_ = l.Close()
	return port
}

func wispConnectFrame(streamID uint32, streamType byte, dstPort uint16, dstAddr string) []byte {
	frame := make([]byte, 5+1+2+len(dstAddr))
	frame[0] = 0x01
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	frame[5] = streamType
	binary.LittleEndian.PutUint16(frame[6:8], dstPort)
	copy(frame[8:], dstAddr)
	return frame
}

func wispDataFrame(streamID uint32, payload []byte) []byte {
	frame := make([]byte, 5+len(payload))
	frame[0] = 0x02
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	copy(frame[5:], payload)
	return frame
}

func wispCloseFrame(streamID uint32, reason byte) []byte {
	frame := make([]byte, 6)
	frame[0] = 0x04
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	frame[5] = reason
	return frame
}

func wispReadFrame(t *testing.T, conn *websocket.Conn, timeout time.Duration) (byte, uint32, []byte) {
	t.Helper()
	require.NoError(t, conn.SetReadDeadline(time.Now().Add(timeout)))
	msgType, msg, err := conn.ReadMessage()
	require.NoError(t, err)
	require.Equal(t, websocket.BinaryMessage, msgType)
	require.GreaterOrEqual(t, len(msg), 5)
	return msg[0], binary.LittleEndian.Uint32(msg[1:5]), msg[5:]
}

func startTCPEchoServer(t *testing.T) (int, <-chan struct{}, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)

	eofCh := make(chan struct{}, 4)
	go func() {
		for {
			conn, acceptErr := ln.Accept()
			if acceptErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.Copy(c, c)
				select {
				case eofCh <- struct{}{}:
				default:
				}
			}(conn)
		}
	}()

	return ln.Addr().(*net.TCPAddr).Port, eofCh, func() { _ = ln.Close() }
}

func startUDPEchoServer(t *testing.T) (int, func()) {
	t.Helper()
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	require.NoError(t, err)

	go func() {
		buf := make([]byte, 64*1024)
		for {
			n, addr, readErr := pc.ReadFrom(buf)
			if readErr != nil {
				return
			}
			_, _ = pc.WriteTo(buf[:n], addr)
		}
	}()

	return pc.LocalAddr().(*net.UDPAddr).Port, func() { _ = pc.Close() }
}

func wispSanitizedEnv(env []string) []string {
	filtered := make([]string, 0, len(env))
	for _, entry := range env {
		if strings.HasPrefix(entry, "MYSQL_") || strings.HasPrefix(entry, "OAUTH_") {
			continue
		}
		filtered = append(filtered, entry)
	}
	return filtered
}

func TestWispPivotE2E(t *testing.T) {
	repoRoot, err := filepath.Abs("../..")
	require.NoError(t, err)

	tcpEchoPort, tcpEOFCh, stopTCPEcho := startTCPEchoServer(t)
	defer stopTCPEcho()

	udpEchoPort, stopUDPEcho := startUDPEchoServer(t)
	defer stopUDPEcho()

	holdLn, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer holdLn.Close()
	holdPort := holdLn.Addr().(*net.TCPAddr).Port
	go func() {
		for {
			c, acceptErr := holdLn.Accept()
			if acceptErr != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(io.Discard, conn)
			}(c)
		}
	}()

	psServer := pstest.NewServer()
	defer psServer.Close()

	tavernBin := filepath.Join(t.TempDir(), "tavern_wisp_e2e_bin")
	buildTavern := exec.Command("go", "build", "-o", tavernBin, "./tavern")
	buildTavern.Dir = repoRoot
	if out, buildErr := buildTavern.CombinedOutput(); buildErr != nil {
		require.NoError(t, buildErr, "failed to build tavern: %s", string(out))
	}

	tavernPort := wispGetFreePort(t)
	tavernAddr := fmt.Sprintf(":%d", tavernPort)
	tavernURL := fmt.Sprintf("http://127.0.0.1:%d", tavernPort)

	tavernCmd := exec.Command(tavernBin)
	tavernCmd.Dir = repoRoot
	tempSecretsFile := filepath.Join(t.TempDir(), "secrets.yaml")
	tavernCmd.Env = append(wispSanitizedEnv(os.Environ()),
		fmt.Sprintf("HTTP_LISTEN_ADDR=%s", tavernAddr),
		"GCP_PROJECT_ID=test-project",
		fmt.Sprintf("PUBSUB_EMULATOR_HOST=%s", psServer.Addr),
		fmt.Sprintf("SECRETS_FILE_PATH=%s", tempSecretsFile),
		"ENABLE_DEBUG_LOGGING=true",
	)

	var tavernLog bytes.Buffer
	tavernCmd.Stdout = &tavernLog
	tavernCmd.Stderr = &tavernLog

	require.NoError(t, tavernCmd.Start())
	defer func() {
		if tavernCmd.Process != nil {
			_ = tavernCmd.Process.Kill()
			_ = tavernCmd.Wait()
		}
	}()

	var pubkey string
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		resp, getErr := http.Get(tavernURL + "/status")
		if getErr == nil {
			if resp.StatusCode == http.StatusOK {
				var statusResp struct {
					Pubkey string `json:"Pubkey"`
				}
				if decErr := json.NewDecoder(resp.Body).Decode(&statusResp); decErr == nil && statusResp.Pubkey != "" {
					pubkey = statusResp.Pubkey
					_ = resp.Body.Close()
					break
				}
			}
			_ = resp.Body.Close()
		}
		time.Sleep(200 * time.Millisecond)
	}
	require.NotEmpty(t, pubkey, "Tavern failed to start. Logs:\n%s", tavernLog.String())

	t.Run("UnkernelStaticAndRangeAssets", func(t *testing.T) {
		checkAsset := func(path string, expectedContentType string) []byte {
			t.Helper()
			resp, reqErr := http.Get(tavernURL + path)
			require.NoError(t, reqErr)
			defer resp.Body.Close()
			body, readErr := io.ReadAll(resp.Body)
			require.NoError(t, readErr)
			require.Equal(t, http.StatusOK, resp.StatusCode, "GET %s failed", path)
			require.Contains(t, resp.Header.Get("Content-Type"), expectedContentType)
			require.NotEmpty(t, body)
			return body
		}

		checkAsset("/wasm/unkernel/web.mjs", "application/javascript")
		checkAsset("/wasm/unkernel/_chunks/core.mjs", "application/javascript")
		wasmGz := checkAsset("/wasm/unkernel/unkernel.wasm.gz", "application/octet-stream")
		require.GreaterOrEqual(t, len(wasmGz), 2)
		require.Equal(t, []byte{0x1f, 0x8b}, wasmGz[:2])

		rangeReq, reqErr := http.NewRequest(http.MethodGet, tavernURL+"/wasm/unkernel/alpine.erofs", nil)
		require.NoError(t, reqErr)
		rangeReq.Header.Set("Range", "bytes=0-63")
		rangeResp, doErr := http.DefaultClient.Do(rangeReq)
		require.NoError(t, doErr)
		defer rangeResp.Body.Close()

		rangeBody, readErr := io.ReadAll(rangeResp.Body)
		require.NoError(t, readErr)
		require.Equal(t, http.StatusPartialContent, rangeResp.StatusCode)
		require.True(t, strings.HasPrefix(rangeResp.Header.Get("Content-Range"), "bytes 0-63/"))
		require.Len(t, rangeBody, 64)
	})

	imixBin := filepath.Join(repoRoot, "implants", "target", "debug", "imix")
	if _, statErr := os.Stat(imixBin); os.IsNotExist(statErr) {
		buildImix := exec.Command("cargo", "build", "--bin", "imix", "--manifest-path", filepath.Join(repoRoot, "implants", "imix", "Cargo.toml"))
		buildImix.Dir = repoRoot
		if out, buildErr := buildImix.CombinedOutput(); buildErr != nil {
			require.NoError(t, buildErr, "failed to build imix: %s", string(out))
		}
	}

	imixCmd := exec.Command(imixBin)
	imixCmd.Dir = filepath.Join(repoRoot, "implants", "imix")
	imixCmd.Env = append(os.Environ(),
		fmt.Sprintf("IMIX_CALLBACK_URI=%s", tavernURL),
		fmt.Sprintf("IMIX_SERVER_PUBKEY=%s", pubkey),
		"IMIX_CALLBACK_INTERVAL=1",
		"RUST_LOG=debug",
	)

	var imixLog bytes.Buffer
	imixCmd.Stdout = &imixLog
	imixCmd.Stderr = &imixLog

	require.NoError(t, imixCmd.Start())
	defer func() {
		if imixCmd.Process != nil {
			_ = imixCmd.Process.Kill()
			_ = imixCmd.Wait()
		}
	}()

	var beaconID string
	beaconDeadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(beaconDeadline) {
		data := wispQueryGraphQL(t, tavernURL, `query { beacons { edges { node { id } } } }`, nil)
		var res struct {
			Beacons struct {
				Edges []struct {
					Node struct {
						ID string `json:"id"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"beacons"`
		}
		if json.Unmarshal(data, &res) == nil && len(res.Beacons.Edges) > 0 {
			beaconID = res.Beacons.Edges[0].Node.ID
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	require.NotEmpty(t, beaconID, "Agent failed to register beacon. Imix log:\n%s\nTavern log:\n%s", imixLog.String(), tavernLog.String())

	tomeData := wispQueryGraphQL(t, tavernURL, `query { tomes { edges { node { id name } } } }`, nil)
	var tomesRes struct {
		Tomes struct {
			Edges []struct {
				Node struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"node"`
			} `json:"edges"`
		} `json:"tomes"`
	}
	require.NoError(t, json.Unmarshal(tomeData, &tomesRes))
	var portalTomeID string
	for _, edge := range tomesRes.Tomes.Edges {
		lowerName := strings.ToLower(edge.Node.Name)
		if strings.Contains(lowerName, "socks5") || strings.Contains(lowerName, "portal") {
			portalTomeID = edge.Node.ID
			break
		}
	}
	require.NotEmpty(t, portalTomeID, "could not find portal creation tome in Tavern")

	_ = wispQueryGraphQL(t, tavernURL, `
		mutation CreatePortalQuest($beaconIDs: [ID!]!, $input: CreateQuestInput!) {
			createQuest(beaconIDs: $beaconIDs, input: $input) {
				id
			}
		}
	`, map[string]interface{}{
		"beaconIDs": []string{beaconID},
		"input": map[string]interface{}{
			"name":   "e2e-wisp-portal-quest",
			"tomeID": portalTomeID,
		},
	})

	var portalID string
	portalDeadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(portalDeadline) {
		pData := wispQueryGraphQL(t, tavernURL, `query { portals { edges { node { id closedAt } } } }`, nil)
		var pRes struct {
			Portals struct {
				Edges []struct {
					Node struct {
						ID       string  `json:"id"`
						ClosedAt *string `json:"closedAt"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"portals"`
		}
		if json.Unmarshal(pData, &pRes) == nil {
			for _, edge := range pRes.Portals.Edges {
				if edge.Node.ClosedAt == nil {
					portalID = edge.Node.ID
					break
				}
			}
			if portalID != "" {
				break
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	require.NotEmpty(t, portalID, "Portal was not created in time. Tavern log:\n%s\nImix log:\n%s", tavernLog.String(), imixLog.String())

	meData := wispQueryGraphQL(t, tavernURL, `query { me { id apiKey } }`, nil)
	var meRes struct {
		Me struct {
			ID     string `json:"id"`
			APIKey string `json:"apiKey"`
		} `json:"me"`
	}
	require.NoError(t, json.Unmarshal(meData, &meRes))
	require.NotEmpty(t, meRes.Me.APIKey)

	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/portals/wisp/ws?portal_id=%s", tavernPort, portalID)
	wsHeaders := http.Header{
		"X-Tavern-Access-Token": []string{meRes.Me.APIKey},
	}
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, wsHeaders)
	require.NoError(t, err, "Wisp WS dial failed. Tavern log:\n%s", tavernLog.String())
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
	defer conn.Close()

	pktType, sid, payload := wispReadFrame(t, conn, 10*time.Second)
	require.Equal(t, byte(0x03), pktType)
	require.Equal(t, uint32(0), sid)
	require.Len(t, payload, 4)
	require.Equal(t, uint32(128), binary.LittleEndian.Uint32(payload))

	t.Run("WispTCPStreamRoundTripAndClose", func(t *testing.T) {
		const tcpStreamID uint32 = 1
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispConnectFrame(tcpStreamID, 0x01, uint16(tcpEchoPort), "127.0.0.1")))

		chunk1 := []byte("ghost-shell-wisp-tcp-chunk-1:")
		chunk2 := []byte("ghost-shell-wisp-tcp-chunk-2")
		expected := append(append([]byte(nil), chunk1...), chunk2...)

		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispDataFrame(tcpStreamID, chunk1)))
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispDataFrame(tcpStreamID, chunk2)))

		var received []byte
		for len(received) < len(expected) {
			pt, s, data := wispReadFrame(t, conn, 10*time.Second)
			if pt == 0x03 {
				continue
			}
			require.Equal(t, byte(0x02), pt)
			require.Equal(t, tcpStreamID, s)
			received = append(received, data...)
		}
		assert.Equal(t, expected, received)

		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispCloseFrame(tcpStreamID, 0x02)))
		select {
		case <-tcpEOFCh:
		case <-time.After(10 * time.Second):
			t.Fatalf("TCP echo server did not observe clean close. Tavern log:\n%s\nImix log:\n%s", tavernLog.String(), imixLog.String())
		}
	})

	t.Run("WispUDPStreamRoundTrip", func(t *testing.T) {
		const udpStreamID uint32 = 2
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispConnectFrame(udpStreamID, 0x02, uint16(udpEchoPort), "127.0.0.1")))

		want := []byte("ghost-shell-wisp-udp-datagram")
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispDataFrame(udpStreamID, want)))

		pt, s, data := wispReadFrame(t, conn, 10*time.Second)
		require.Equal(t, byte(0x02), pt)
		require.Equal(t, udpStreamID, s)
		assert.Equal(t, want, data)

		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispCloseFrame(udpStreamID, 0x02)))
	})

	t.Run("PortalCloseTearsDownWispWebSocket", func(t *testing.T) {
		const activeStreamID uint32 = 3
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispConnectFrame(activeStreamID, 0x01, uint16(holdPort), "127.0.0.1")))
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wispDataFrame(activeStreamID, []byte("keep-open"))))

		_ = wispQueryGraphQL(t, tavernURL, `
			mutation ClosePortal($id: ID!) {
				closePortal(portalID: $id) {
					id
				}
			}
		`, map[string]interface{}{
			"id": portalID,
		})

		closed := false
		sawStreamClose := false
		closeDeadline := time.Now().Add(15 * time.Second)
		for time.Now().Before(closeDeadline) {
			require.NoError(t, conn.SetReadDeadline(closeDeadline))
			msgType, msg, readErr := conn.ReadMessage()
			if readErr != nil {
				closed = true
				break
			}
			if msgType == websocket.BinaryMessage && len(msg) >= 6 && msg[0] == 0x04 && binary.LittleEndian.Uint32(msg[1:5]) == activeStreamID {
				sawStreamClose = true
			}
		}
		assert.True(t, sawStreamClose, "expected Wisp CLOSE frame for active stream on portal close")
		assert.True(t, closed, "expected Wisp WebSocket to close after portal close. Tavern log:\n%s\nImix log:\n%s", tavernLog.String(), imixLog.String())
	})
}
