package e2e_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"cloud.google.com/go/pubsub/v2/pstest"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fsGraphQLResponse struct {
	Data   json.RawMessage `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

func fsQueryGraphQL(t *testing.T, tavernURL string, query string, variables map[string]interface{}) json.RawMessage {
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

	var gqlResp fsGraphQLResponse
	require.NoError(t, json.Unmarshal(respBytes, &gqlResp), "failed to unmarshal graphql response: %s", string(respBytes))
	if len(gqlResp.Errors) > 0 {
		t.Fatalf("graphql returned errors: %v (response: %s)", gqlResp.Errors, string(respBytes))
	}
	return gqlResp.Data
}

func fsGetFreePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	port := l.Addr().(*net.TCPAddr).Port
	_ = l.Close()
	return port
}

func fsSanitizedEnv(env []string) []string {
	filtered := make([]string, 0, len(env))
	for _, entry := range env {
		if strings.HasPrefix(entry, "MYSQL_") || strings.HasPrefix(entry, "OAUTH_") {
			continue
		}
		filtered = append(filtered, entry)
	}
	return filtered
}

type fsWireMetadata struct {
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

type fsWireResponse struct {
	Type      string          `json:"type,omitempty"`
	Reason    string          `json:"reason,omitempty"`
	RequestID string          `json:"requestId"`
	Error     string          `json:"error"`
	Metadata  *fsWireMetadata `json:"metadata,omitempty"`
	Entries   []struct {
		Name     []byte          `json:"name"`
		Metadata *fsWireMetadata `json:"metadata"`
	} `json:"entries,omitempty"`
	Data       []byte `json:"data,omitempty"`
	LinkTarget []byte `json:"linkTarget,omitempty"`
	NextOffset string `json:"nextOffset"`
	EOF        bool   `json:"eof"`
}

func TestFSPortalE2E(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix host filesystem portal E2E test")
	}

	repoRoot, err := filepath.Abs("../..")
	require.NoError(t, err)

	fixtureDir := t.TempDir()
	binaryData := []byte("alpha\x00\xffbeta-gamma")
	require.NoError(t, os.WriteFile(filepath.Join(fixtureDir, "a.bin"), binaryData, 0o644))
	require.NoError(t, os.Mkdir(filepath.Join(fixtureDir, "sub"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(fixtureDir, "sub", "note.txt"), []byte("hello"), 0o644))
	require.NoError(t, os.Symlink(filepath.Join(fixtureDir, "a.bin"), filepath.Join(fixtureDir, "link")))

	psServer := pstest.NewServer()
	defer psServer.Close()

	tavernBin := filepath.Join(t.TempDir(), "tavern_fs_e2e_bin")
	buildTavern := exec.Command("go", "build", "-o", tavernBin, "./tavern")
	buildTavern.Dir = repoRoot
	if out, buildErr := buildTavern.CombinedOutput(); buildErr != nil {
		require.NoError(t, buildErr, "failed to build tavern: %s", string(out))
	}

	tavernPort := fsGetFreePort(t)
	tavernAddr := fmt.Sprintf(":%d", tavernPort)
	tavernURL := fmt.Sprintf("http://127.0.0.1:%d", tavernPort)

	tavernCmd := exec.Command(tavernBin)
	tavernCmd.Dir = repoRoot
	tempSecretsFile := filepath.Join(t.TempDir(), "secrets.yaml")
	tavernCmd.Env = append(fsSanitizedEnv(os.Environ()),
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
		data := fsQueryGraphQL(t, tavernURL, `query { beacons { edges { node { id } } } }`, nil)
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

	tomeData := fsQueryGraphQL(t, tavernURL, `query { tomes { edges { node { id name } } } }`, nil)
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
	require.NotEmpty(t, portalTomeID)

	_ = fsQueryGraphQL(t, tavernURL, `
		mutation CreatePortalQuest($beaconIDs: [ID!]!, $input: CreateQuestInput!) {
			createQuest(beaconIDs: $beaconIDs, input: $input) {
				id
			}
		}
	`, map[string]interface{}{
		"beaconIDs": []string{beaconID},
		"input": map[string]interface{}{
			"name":   "e2e-fs-portal-quest",
			"tomeID": portalTomeID,
		},
	})

	var portalID string
	portalDeadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(portalDeadline) {
		pData := fsQueryGraphQL(t, tavernURL, `query { portals { edges { node { id closedAt } } } }`, nil)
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

	meData := fsQueryGraphQL(t, tavernURL, `query { me { id apiKey } }`, nil)
	var meRes struct {
		Me struct {
			ID     string `json:"id"`
			APIKey string `json:"apiKey"`
		} `json:"me"`
	}
	require.NoError(t, json.Unmarshal(meData, &meRes))

	wsHeaders := http.Header{
		"X-Tavern-Access-Token": []string{meRes.Me.APIKey},
		"Origin":                []string{tavernURL},
	}

	// Open Wisp socket concurrently, matching Ghost Shell's runtime setup.
	wispConn, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://127.0.0.1:%d/portals/wisp/ws?portal_id=%s", tavernPort, portalID), wsHeaders)
	require.NoError(t, err)
	defer wispConn.Close()

	fsURL := fmt.Sprintf("ws://127.0.0.1:%d/portals/fs/ws?portal_id=%s", tavernPort, portalID)
	conn, resp, err := websocket.DefaultDialer.Dial(fsURL, wsHeaders)
	require.NoError(t, err, "FS WS dial failed. Tavern log:\n%s", tavernLog.String())
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
	defer conn.Close()

	require.NoError(t, conn.SetReadDeadline(time.Now().Add(10*time.Second)))
	var hello map[string]string
	require.NoError(t, conn.ReadJSON(&hello))
	require.Equal(t, "hello", hello["type"])
	require.Equal(t, portalID, hello["portalId"])

	sendReq := func(req map[string]any) fsWireResponse {
		t.Helper()
		require.NoError(t, conn.WriteJSON(req))
		require.NoError(t, conn.SetReadDeadline(time.Now().Add(10*time.Second)))
		var res fsWireResponse
		require.NoError(t, conn.ReadJSON(&res), "FS request failed. Tavern log:\n%s\nImix log:\n%s", tavernLog.String(), imixLog.String())
		return res
	}

	b64 := func(p string) string {
		return base64.StdEncoding.EncodeToString([]byte(p))
	}

	// 1. GETATTR "/" (initial /host mount probe)
	rootRes := sendReq(map[string]any{"requestId": "1", "operation": "GETATTR", "path": b64("/"), "offset": "0"})
	require.Equal(t, "UNSPECIFIED", rootRes.Error)
	require.NotNil(t, rootRes.Metadata)
	assert.Equal(t, "DIRECTORY", rootRes.Metadata.Type)
	assert.NotEmpty(t, rootRes.Metadata.Dev)
	assert.NotEmpty(t, rootRes.Metadata.Inode)

	// 2. Paginated READDIR on fixture directory (size 2 across multiple pages)
	var names []string
	offset := "0"
	reqID := 2
	for {
		res := sendReq(map[string]any{
			"requestId": fmt.Sprintf("%d", reqID),
			"operation": "READDIR",
			"path":      b64(fixtureDir),
			"offset":    offset,
			"size":      2,
		})
		reqID++
		require.Equal(t, "UNSPECIFIED", res.Error)
		for _, e := range res.Entries {
			names = append(names, string(e.Name))
			require.NotNil(t, e.Metadata)
		}
		if res.EOF {
			break
		}
		offset = res.NextOffset
	}
	sort.Strings(names)
	assert.Equal(t, []string{"a.bin", "link", "sub"}, names)

	// 3. GETATTR on symlink uses lstat semantics + READLINK returns raw target
	linkPath := filepath.Join(fixtureDir, "link")
	linkAttr := sendReq(map[string]any{"requestId": fmt.Sprintf("%d", reqID), "operation": "GETATTR", "path": b64(linkPath), "offset": "0"})
	reqID++
	require.Equal(t, "UNSPECIFIED", linkAttr.Error)
	require.NotNil(t, linkAttr.Metadata)
	assert.Equal(t, "SYMLINK", linkAttr.Metadata.Type)

	linkRes := sendReq(map[string]any{"requestId": fmt.Sprintf("%d", reqID), "operation": "READLINK", "path": b64(linkPath), "offset": "0"})
	reqID++
	require.Equal(t, "UNSPECIFIED", linkRes.Error)
	assert.Equal(t, filepath.Join(fixtureDir, "a.bin"), string(linkRes.LinkTarget))

	// 4. Offset-based binary READ
	readRes := sendReq(map[string]any{
		"requestId": fmt.Sprintf("%d", reqID),
		"operation": "READ",
		"path":      b64(filepath.Join(fixtureDir, "a.bin")),
		"offset":    "5",
		"size":      7,
	})
	reqID++
	require.Equal(t, "UNSPECIFIED", readRes.Error)
	assert.Equal(t, binaryData[5:12], readRes.Data)

	// 5. ENOENT error mapping
	missingRes := sendReq(map[string]any{
		"requestId": fmt.Sprintf("%d", reqID),
		"operation": "GETATTR",
		"path":      b64(filepath.Join(fixtureDir, "does-not-exist")),
		"offset":    "0",
	})
	assert.Equal(t, "ENOENT", missingRes.Error)

	// 6. Portal close emits terminal closed frame and tears down WebSocket
	_ = fsQueryGraphQL(t, tavernURL, `
		mutation ClosePortal($id: ID!) {
			closePortal(portalID: $id) {
				id
			}
		}
	`, map[string]interface{}{"id": portalID})

	require.NoError(t, conn.SetReadDeadline(time.Now().Add(15*time.Second)))
	var closedFrame fsWireResponse
	require.NoError(t, conn.ReadJSON(&closedFrame))
	assert.Equal(t, "closed", closedFrame.Type)
	assert.Equal(t, "portal_closed", closedFrame.Reason)
}
