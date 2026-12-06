package e2e_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cloud.google.com/go/pubsub/v2/pstest"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/metadata"
	"realm.pub/tavern/portals/portalpb"
)

const (
	pqcHdrHandshake      byte = 0x11
	pqcHdrSession        byte = 0x12
	pqcHdrRespWithTicket byte = 0x13
	pqcHdrResp           byte = 0x14

	pqcMLKEM1024PubKeySize = 1568
	pqcSessionIDSize       = 8
)

type pqcRawCodec struct{}

func (pqcRawCodec) Marshal(v any) ([]byte, error) {
	b, ok := v.([]byte)
	if !ok {
		return nil, fmt.Errorf("expected []byte, got %T", v)
	}
	return b, nil
}

func (pqcRawCodec) Unmarshal(data []byte, v any) error {
	ptr, ok := v.(*[]byte)
	if !ok {
		return fmt.Errorf("expected *[]byte, got %T", v)
	}
	*ptr = data
	return nil
}

func (pqcRawCodec) Name() string {
	return "pqc-raw"
}

func init() {
	encoding.RegisterCodec(pqcRawCodec{})
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

type managedProc struct {
	cmd *exec.Cmd
	log *syncBuffer
}

func (p *managedProc) stop() {
	if p == nil || p.cmd == nil || p.cmd.Process == nil {
		return
	}
	_ = p.cmd.Process.Kill()
	_ = p.cmd.Wait()
}

type tavernInstance struct {
	proc   *managedProc
	port   int
	addr   string
	url    string
	pubkey string
}

var (
	pqcBinOnce    sync.Once
	pqcTavernBin  string
	pqcImixBin    string
	pqcRepoRoot   string
	pqcBinErr     error
	pqcSeqCounter atomic.Uint64
)

func TestMain(m *testing.M) {
	code := m.Run()
	if pqcTavernBin != "" {
		_ = os.Remove(pqcTavernBin)
	}
	os.Exit(code)
}

func ensurePQCBinaries(t *testing.T) (string, string, string) {
	t.Helper()
	pqcBinOnce.Do(func() {
		pqcRepoRoot, pqcBinErr = filepath.Abs("../..")
		if pqcBinErr != nil {
			return
		}
		pqcTavernBin = filepath.Join(os.TempDir(), fmt.Sprintf("realm_pqc_tavern_e2e_%d", os.Getpid()))
		cmd := exec.Command("go", "build", "-o", pqcTavernBin, "./tavern")
		cmd.Dir = pqcRepoRoot
		cmd.Env = append(filterEnv(os.Environ(), "CGO_ENABLED="), "CGO_ENABLED=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			pqcBinErr = fmt.Errorf("failed to build tavern: %w: %s", err, string(out))
			return
		}
		pqcImixBin = filepath.Join(pqcRepoRoot, "implants", "target", "debug", "imix")
		imixBuild := exec.Command("cargo", "build", "-p", "imix", "--bin", "imix")
		imixBuild.Dir = filepath.Join(pqcRepoRoot, "implants")
		if out, err := imixBuild.CombinedOutput(); err != nil {
			pqcBinErr = fmt.Errorf("failed to build imix: %w: %s", err, string(out))
			return
		}
	})
	require.NoError(t, pqcBinErr)
	return pqcRepoRoot, pqcTavernBin, pqcImixBin
}

func filterEnv(env []string, dropPrefixes ...string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		drop := false
		for _, prefix := range dropPrefixes {
			if strings.HasPrefix(entry, prefix) {
				drop = true
				break
			}
		}
		if !drop {
			out = append(out, entry)
		}
	}
	return out
}

func cleanProcessEnv() []string {
	return filterEnv(
		os.Environ(),
		"MYSQL_",
		"IMIX_",
		"REALM_PQC_",
		"SECRETS_FILE_PATH=",
		"HTTP_LISTEN_ADDR=",
		"PUBSUB_EMULATOR_HOST=",
		"GCP_PROJECT_ID=",
	)
}

func getFreeUDPPort(t *testing.T) int {
	t.Helper()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	require.NoError(t, err)
	port := conn.LocalAddr().(*net.UDPAddr).Port
	_ = conn.Close()
	return port
}

func startTavernInstance(t *testing.T, tavernBin, repoRoot, secretsPath, pubsubAddr string) *tavernInstance {
	t.Helper()
	port := getFreePort(t)
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	url := fmt.Sprintf("http://%s", addr)

	env := append(cleanProcessEnv(),
		fmt.Sprintf("HTTP_LISTEN_ADDR=%s", addr),
		fmt.Sprintf("SECRETS_FILE_PATH=%s", secretsPath),
		"ENABLE_DEBUG_LOGGING=true",
	)
	if pubsubAddr != "" {
		env = append(env,
			"GCP_PROJECT_ID=test-project",
			fmt.Sprintf("PUBSUB_EMULATOR_HOST=%s", pubsubAddr),
		)
	}

	logBuf := &syncBuffer{}
	cmd := exec.Command(tavernBin)
	cmd.Dir = repoRoot
	cmd.Env = env
	cmd.Stdout = logBuf
	cmd.Stderr = logBuf
	require.NoError(t, cmd.Start())

	proc := &managedProc{cmd: cmd, log: logBuf}
	t.Cleanup(proc.stop)

	var pubkey string
	statusClient := &http.Client{Timeout: 2 * time.Second}
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := statusClient.Get(url + "/status")
		if err == nil && resp.StatusCode == http.StatusOK {
			var statusResp struct {
				Pubkey string `json:"Pubkey"`
			}
			if decErr := json.NewDecoder(resp.Body).Decode(&statusResp); decErr == nil && statusResp.Pubkey != "" {
				pubkey = statusResp.Pubkey
				_ = resp.Body.Close()
				break
			}
			_ = resp.Body.Close()
		}
		time.Sleep(150 * time.Millisecond)
	}
	require.NotEmpty(t, pubkey, "tavern failed to start:\n%s", logBuf.String())

	decodedKey, err := base64.StdEncoding.DecodeString(pubkey)
	require.NoError(t, err)
	require.Len(t, decodedKey, pqcMLKEM1024PubKeySize)

	return &tavernInstance{
		proc:   proc,
		port:   port,
		addr:   addr,
		url:    url,
		pubkey: pubkey,
	}
}

func startImixAgent(t *testing.T, imixBin, repoRoot, callbackURI, pubkey, beaconIdentifier string, extraEnv ...string) *managedProc {
	t.Helper()
	env := append(cleanProcessEnv(),
		fmt.Sprintf("IMIX_CALLBACK_URI=%s", callbackURI),
		fmt.Sprintf("IMIX_SERVER_PUBKEY=%s", pubkey),
		fmt.Sprintf("IMIX_BEACON_ID=%s", beaconIdentifier),
		"IMIX_CALLBACK_INTERVAL=1",
		"IMIX_RETRY_INTERVAL=1",
		"RUST_LOG=info",
	)
	env = append(env, extraEnv...)

	logBuf := &syncBuffer{}
	cmd := exec.Command(imixBin)
	cmd.Dir = filepath.Join(repoRoot, "implants", "imix")
	cmd.Env = env
	cmd.Stdout = logBuf
	cmd.Stderr = logBuf
	require.NoError(t, cmd.Start())

	proc := &managedProc{cmd: cmd, log: logBuf}
	t.Cleanup(proc.stop)
	return proc
}

func startRedirector(t *testing.T, tavernBin, repoRoot, transport, listenOn, upstreamURL string) *managedProc {
	t.Helper()
	logBuf := &syncBuffer{}
	cmd := exec.Command(tavernBin, "redirector", "--transport", transport, "--listen", listenOn, upstreamURL)
	cmd.Dir = repoRoot
	cmd.Env = cleanProcessEnv()
	cmd.Stdout = logBuf
	cmd.Stderr = logBuf
	require.NoError(t, cmd.Start())

	proc := &managedProc{cmd: cmd, log: logBuf}
	t.Cleanup(proc.stop)

	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if strings.Contains(logBuf.String(), "started ") {
			return proc
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("redirector %s failed to start on %s:\n%s", transport, listenOn, logBuf.String())
	return proc
}

func uniqueID(prefix string) string {
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixNano(), pqcSeqCounter.Add(1))
}

func waitForBeaconByIdentifier(t *testing.T, tavernURL, beaconIdentifier string, timeout time.Duration, logs ...*syncBuffer) string {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		data := queryGraphQL(t, tavernURL, `query { beacons { edges { node { id identifier } } } }`, nil)
		var res struct {
			Beacons struct {
				Edges []struct {
					Node struct {
						ID         string `json:"id"`
						Identifier string `json:"identifier"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"beacons"`
		}
		if err := json.Unmarshal(data, &res); err == nil {
			for _, edge := range res.Beacons.Edges {
				if edge.Node.Identifier == beaconIdentifier {
					return edge.Node.ID
				}
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	var dump strings.Builder
	for i, l := range logs {
		if l != nil {
			fmt.Fprintf(&dump, "\n--- log %d ---\n%s", i, l.String())
		}
	}
	t.Fatalf("beacon %s did not register at %s within %s%s", beaconIdentifier, tavernURL, timeout, dump.String())
	return ""
}

func uploadAssetToTavern(t *testing.T, tavernURL, fileName string, content []byte, tavernLog *syncBuffer) string {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	require.NoError(t, writer.WriteField("fileName", fileName))
	require.NoError(t, writer.WriteField("chunkIndex", "0"))
	require.NoError(t, writer.WriteField("totalChunks", "1"))
	part, err := writer.CreateFormFile("fileContent", fileName)
	require.NoError(t, err)
	_, err = part.Write(content)
	require.NoError(t, err)
	require.NoError(t, writer.Close())

	httpClient := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
	}
	resp, err := httpClient.Post(tavernURL+"/cdn/upload", writer.FormDataContentType(), &body)
	require.NoError(t, err, "upload post failed; tavern log:\n%s", tavernLog.String())
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode, "asset upload failed: %s", string(respBytes))

	var parsed struct {
		Data struct {
			Asset struct {
				ID int64 `json:"id"`
			} `json:"asset"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(respBytes, &parsed), "bad upload response: %s", string(respBytes))
	require.NotZero(t, parsed.Data.Asset.ID)
	return strconv.FormatInt(parsed.Data.Asset.ID, 10)
}

func createCustomTome(t *testing.T, tavernURL, name, eldritch string, assetIDs []string) string {
	t.Helper()
	input := map[string]interface{}{
		"name":        name,
		"description": "pqc e2e tome",
		"author":      "pqc-e2e",
		"eldritch":    eldritch,
	}
	if len(assetIDs) > 0 {
		input["assetIDs"] = assetIDs
	}
	data := queryGraphQL(t, tavernURL, `
		mutation CreateTome($input: CreateTomeInput!) {
			createTome(input: $input) {
				id
			}
		}
	`, map[string]interface{}{
		"input": input,
	})
	var res struct {
		CreateTome struct {
			ID string `json:"id"`
		} `json:"createTome"`
	}
	require.NoError(t, json.Unmarshal(data, &res))
	require.NotEmpty(t, res.CreateTome.ID)
	return res.CreateTome.ID
}

func submitQuest(t *testing.T, tavernURL, beaconID, name, tomeID string) string {
	t.Helper()
	data := queryGraphQL(t, tavernURL, `
		mutation CreateQuest($beaconIDs: [ID!]!, $input: CreateQuestInput!) {
			createQuest(beaconIDs: $beaconIDs, input: $input) {
				id
			}
		}
	`, map[string]interface{}{
		"beaconIDs": []string{beaconID},
		"input": map[string]interface{}{
			"name":   name,
			"tomeID": tomeID,
		},
	})
	var res struct {
		CreateQuest struct {
			ID string `json:"id"`
		} `json:"createQuest"`
	}
	require.NoError(t, json.Unmarshal(data, &res))
	require.NotEmpty(t, res.CreateQuest.ID)
	return res.CreateQuest.ID
}

type taskInspection struct {
	ID             string  `json:"id"`
	Output         string  `json:"output"`
	Error          string  `json:"error"`
	ExecFinishedAt *string `json:"execFinishedAt"`
	ReportedFiles  struct {
		Edges []struct {
			Node struct {
				Path string `json:"path"`
				Size uint64 `json:"size"`
				Hash string `json:"hash"`
			} `json:"node"`
		} `json:"edges"`
	} `json:"reportedFiles"`
	ReportedProcesses struct {
		Edges []struct {
			Node struct {
				PID  uint64 `json:"pid"`
				Name string `json:"name"`
			} `json:"node"`
		} `json:"edges"`
	} `json:"reportedProcesses"`
	ReportedCredentials struct {
		Edges []struct {
			Node struct {
				Principal string `json:"principal"`
				Secret    string `json:"secret"`
			} `json:"node"`
		} `json:"edges"`
	} `json:"reportedCredentials"`
}

func waitForQuestTask(t *testing.T, tavernURL, questID string, timeout time.Duration, logs ...*syncBuffer) taskInspection {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		data := queryGraphQL(t, tavernURL, `
			query QuestTasks($questID: ID!) {
				tasks(where: { hasQuestWith: [{ id: $questID }] }) {
					edges {
						node {
							id
							output
							error
							execFinishedAt
							reportedFiles { edges { node { path size hash } } }
							reportedProcesses { edges { node { pid name } } }
							reportedCredentials { edges { node { principal secret } } }
						}
					}
				}
			}
		`, map[string]interface{}{"questID": questID})
		var res struct {
			Tasks struct {
				Edges []struct {
					Node taskInspection `json:"node"`
				} `json:"edges"`
			} `json:"tasks"`
		}
		if err := json.Unmarshal(data, &res); err == nil && len(res.Tasks.Edges) > 0 {
			task := res.Tasks.Edges[0].Node
			if task.ExecFinishedAt != nil {
				return task
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	var dump strings.Builder
	for i, l := range logs {
		if l != nil {
			fmt.Fprintf(&dump, "\n--- log %d ---\n%s", i, l.String())
		}
	}
	t.Fatalf("quest %s task did not complete within %s%s", questID, timeout, dump.String())
	return taskInspection{}
}

func waitForOpenPortalID(t *testing.T, tavernURL string, timeout time.Duration, logs ...*syncBuffer) int64 {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		data := queryGraphQL(t, tavernURL, `query { portals { edges { node { id closedAt } } } }`, nil)
		var res struct {
			Portals struct {
				Edges []struct {
					Node struct {
						ID       string  `json:"id"`
						ClosedAt *string `json:"closedAt"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"portals"`
		}
		if err := json.Unmarshal(data, &res); err == nil {
			for _, edge := range res.Portals.Edges {
				if edge.Node.ClosedAt == nil {
					id, err := strconv.ParseInt(edge.Node.ID, 10, 64)
					require.NoError(t, err)
					return id
				}
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	var dump strings.Builder
	for i, l := range logs {
		if l != nil {
			fmt.Fprintf(&dump, "\n--- log %d ---\n%s", i, l.String())
		}
	}
	t.Fatalf("portal did not become active within %s%s", timeout, dump.String())
	return 0
}

func startTCPEchoServer(t *testing.T) (int, net.Listener) {
	t.Helper()
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = lis.Close() })
	go func() {
		for {
			conn, err := lis.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.Copy(c, c)
			}(conn)
		}
	}()
	return lis.Addr().(*net.TCPAddr).Port, lis
}

func openPortalStream(t *testing.T, ctx context.Context, tavernAddr string, portalID int64) portalpb.Portal_OpenPortalClient {
	t.Helper()
	conn, err := grpc.NewClient(tavernAddr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })

	client := portalpb.NewPortalClient(conn)
	stream, err := client.OpenPortal(ctx)
	require.NoError(t, err)
	require.NoError(t, stream.Send(&portalpb.OpenPortalRequest{PortalId: portalID}))
	time.Sleep(300 * time.Millisecond)
	return stream
}

func portalTCPEchoRoundTrip(t *testing.T, stream portalpb.Portal_OpenPortalClient, streamID string, seqID uint64, dstPort int, payload string, timeout time.Duration) {
	t.Helper()
	require.NoError(t, stream.Send(&portalpb.OpenPortalRequest{
		Mote: &portalpb.Mote{
			StreamId: streamID,
			SeqId:    seqID,
			Payload: &portalpb.Mote_Tcp{
				Tcp: &portalpb.TCPPayload{
					DstAddr: "127.0.0.1",
					DstPort: uint32(dstPort),
					Data:    []byte(payload),
				},
			},
		},
	}))

	type recvRes struct {
		resp *portalpb.OpenPortalResponse
		err  error
	}
	ch := make(chan recvRes, 1)
	go func() {
		for {
			r, err := stream.Recv()
			if err != nil {
				ch <- recvRes{err: err}
				return
			}
			m := r.GetMote()
			if m == nil || m.GetStreamId() != streamID {
				continue
			}
			if tcp := m.GetTcp(); tcp != nil && len(tcp.GetData()) > 0 {
				ch <- recvRes{resp: r}
				return
			}
			if b := m.GetBytes(); b != nil && b.GetKind() == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE {
				ch <- recvRes{err: fmt.Errorf("portal stream closed early: %s", string(b.GetData()))}
				return
			}
		}
	}()

	var got bytes.Buffer
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for got.Len() < len(payload) {
		select {
		case res := <-ch:
			require.NoError(t, res.err)
			got.Write(res.resp.GetMote().GetTcp().GetData())
			if got.Len() < len(payload) {
				go func() {
					for {
						r, err := stream.Recv()
						if err != nil {
							ch <- recvRes{err: err}
							return
						}
						m := r.GetMote()
						if m != nil && m.GetStreamId() == streamID && m.GetTcp() != nil && len(m.GetTcp().GetData()) > 0 {
							ch <- recvRes{resp: r}
							return
						}
					}
				}()
			}
		case <-deadline.C:
			t.Fatalf("timed out waiting for portal TCP echo %q, got %q", payload, got.String())
		}
	}
	require.Equal(t, payload, got.String())
}

type observedFrame struct {
	target    string
	method    string
	direction string
	hdr       byte
	sidHex    string
	size      int
}

type inspectingProxy struct {
	addr    string
	server  *grpc.Server
	conns   map[string]*grpc.ClientConn
	mu      sync.Mutex
	frames  []observedFrame
	streams atomic.Int64
}

func startInspectingProxy(t *testing.T, targets map[string]string, choose func(p *inspectingProxy, method string, firstClientFrame []byte) string) *inspectingProxy {
	t.Helper()
	conns := make(map[string]*grpc.ClientConn, len(targets))
	for name, addr := range targets {
		conn, err := grpc.NewClient(addr, grpc.WithTransportCredentials(insecure.NewCredentials()))
		require.NoError(t, err)
		conns[name] = conn
	}

	p := &inspectingProxy{conns: conns}
	handler := func(_ any, ss grpc.ServerStream) error {
		method, ok := grpc.MethodFromServerStream(ss)
		if !ok {
			return errors.New("missing grpc method")
		}
		var firstMsg []byte
		if err := ss.RecvMsg(&firstMsg); err != nil {
			return err
		}
		p.streams.Add(1)
		targetName := choose(p, method, firstMsg)
		conn, exists := p.conns[targetName]
		if !exists {
			return fmt.Errorf("unknown proxy target %q", targetName)
		}
		p.record(targetName, method, "c2s", firstMsg)

		outCtx := ss.Context()
		if md, ok := metadata.FromIncomingContext(outCtx); ok {
			outCtx = metadata.NewOutgoingContext(outCtx, md.Copy())
		}
		relayCtx, relayCancel := context.WithCancel(outCtx)
		defer relayCancel()

		cs, err := conn.NewStream(relayCtx, &grpc.StreamDesc{
			StreamName:    method,
			ServerStreams: true,
			ClientStreams: true,
		}, method, grpc.CallContentSubtype("pqc-raw"))
		if err != nil {
			return err
		}
		if err := cs.SendMsg(firstMsg); err != nil {
			_ = cs.CloseSend()
			relayCancel()
			return err
		}

		errCh := make(chan error, 2)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			for {
				var msg []byte
				err := ss.RecvMsg(&msg)
				if errors.Is(err, io.EOF) {
					_ = cs.CloseSend()
					errCh <- io.EOF
					return
				}
				if err != nil {
					_ = cs.CloseSend()
					relayCancel()
					errCh <- err
					return
				}
				p.record(targetName, method, "c2s", msg)
				if err := cs.SendMsg(msg); err != nil {
					_ = cs.CloseSend()
					relayCancel()
					errCh <- err
					return
				}
			}
		}()
		go func() {
			defer wg.Done()
			for {
				var msg []byte
				err := cs.RecvMsg(&msg)
				if errors.Is(err, io.EOF) {
					errCh <- io.EOF
					return
				}
				if err != nil {
					_ = cs.CloseSend()
					relayCancel()
					errCh <- err
					return
				}
				p.record(targetName, method, "s2c", msg)
				if err := ss.SendMsg(msg); err != nil {
					_ = cs.CloseSend()
					relayCancel()
					errCh <- err
					return
				}
			}
		}()

		err = <-errCh
		if err != nil && !errors.Is(err, io.EOF) {
			_ = cs.CloseSend()
			relayCancel()
			return err
		}
		err = <-errCh
		if err != nil && !errors.Is(err, io.EOF) {
			_ = cs.CloseSend()
			relayCancel()
			return err
		}
		wg.Wait()
		return nil
	}

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	srv := grpc.NewServer(
		grpc.UnknownServiceHandler(handler),
		grpc.ForceServerCodec(encoding.GetCodec("pqc-raw")),
	)
	p.addr = lis.Addr().String()
	p.server = srv
	go func() { _ = srv.Serve(lis) }()

	t.Cleanup(func() {
		srv.Stop()
		for _, c := range conns {
			_ = c.Close()
		}
	})
	return p
}

func (p *inspectingProxy) record(target, method, direction string, frame []byte) {
	if len(frame) == 0 {
		return
	}
	sidHex := ""
	if direction == "s2c" && len(frame) >= 1+pqcSessionIDSize {
		sidHex = hex.EncodeToString(frame[1 : 1+pqcSessionIDSize])
	}
	p.mu.Lock()
	p.frames = append(p.frames, observedFrame{
		target:    target,
		method:    method,
		direction: direction,
		hdr:       frame[0],
		sidHex:    sidHex,
		size:      len(frame),
	})
	p.mu.Unlock()
}

func (p *inspectingProxy) snapshot() []observedFrame {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]observedFrame, len(p.frames))
	copy(out, p.frames)
	return out
}

func (p *inspectingProxy) hasObserved(target, direction string, hdr byte) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, f := range p.frames {
		if f.target == target && f.direction == direction && f.hdr == hdr {
			return true
		}
	}
	return false
}

func TestPQC_RPCPatterns(t *testing.T) {
	repoRoot, tavernBin, imixBin := ensurePQCBinaries(t)
	psServer := pstest.NewServer()
	defer psServer.Close()

	secretsPath := filepath.Join(t.TempDir(), "secrets.yaml")
	tavern := startTavernInstance(t, tavernBin, repoRoot, secretsPath, psServer.Addr)

	beaconUUID := uniqueID("pqc-rpc")
	imix := startImixAgent(t, imixBin, repoRoot, tavern.url, tavern.pubkey, beaconUUID)

	beaconID := waitForBeaconByIdentifier(t, tavern.url, beaconUUID, 20*time.Second, imix.log, tavern.proc.log)

	t.Run("Unary_ClaimAndReportOutput", func(t *testing.T) {
		tomeID := createCustomTome(t, tavern.url, uniqueID("unary-out"), `print("pqc-unary-ok")`, nil)
		questID := submitQuest(t, tavern.url, beaconID, uniqueID("q-unary"), tomeID)
		task := waitForQuestTask(t, tavern.url, questID, 20*time.Second, imix.log, tavern.proc.log)
		require.Empty(t, task.Error)
		require.Contains(t, task.Output, "pqc-unary-ok")
	})

	t.Run("Unary_ReportCredentialAndProcessList", func(t *testing.T) {
		script := `report.user_password("pqc_tester", "s3cret-pqc-val")
procs = process.list()
report.process_list(procs)
print("reported-cred-and-procs")`
		tomeID := createCustomTome(t, tavern.url, uniqueID("unary-reports"), script, nil)
		questID := submitQuest(t, tavern.url, beaconID, uniqueID("q-reports"), tomeID)
		task := waitForQuestTask(t, tavern.url, questID, 20*time.Second, imix.log, tavern.proc.log)
		require.Empty(t, task.Error)
		require.Contains(t, task.Output, "reported-cred-and-procs")
		require.NotEmpty(t, task.ReportedCredentials.Edges)
		assert.Equal(t, "pqc_tester", task.ReportedCredentials.Edges[0].Node.Principal)
		assert.Equal(t, "s3cret-pqc-val", task.ReportedCredentials.Edges[0].Node.Secret)
		require.NotEmpty(t, task.ReportedProcesses.Edges)
	})

	t.Run("ServerStreaming_FetchAssetMultiChunk", func(t *testing.T) {
		assetSize := 1536 * 1024
		assetBytes := make([]byte, assetSize)
		_, err := rand.Read(assetBytes)
		require.NoError(t, err)
		expectedSum := sha256.Sum256(assetBytes)
		expectedHex := hex.EncodeToString(expectedSum[:])

		assetName := uniqueID("pqc-asset") + ".bin"
		assetID := uploadAssetToTavern(t, tavern.url, assetName, assetBytes, tavern.proc.log)
		dstPath := filepath.Join(t.TempDir(), "fetched.bin")
		script := fmt.Sprintf("assets.copy(%q, %q)\nprint(\"copied-asset\")", assetName, dstPath)
		tomeID := createCustomTome(t, tavern.url, uniqueID("fetch-asset"), script, []string{assetID})
		questID := submitQuest(t, tavern.url, beaconID, uniqueID("q-fetch"), tomeID)
		task := waitForQuestTask(t, tavern.url, questID, 30*time.Second, imix.log, tavern.proc.log)
		require.Empty(t, task.Error)
		require.Contains(t, task.Output, "copied-asset")

		gotBytes, err := os.ReadFile(dstPath)
		require.NoError(t, err)
		require.Len(t, gotBytes, assetSize)
		gotSum := sha256.Sum256(gotBytes)
		require.Equal(t, expectedHex, hex.EncodeToString(gotSum[:]))
	})

	t.Run("ClientStreaming_ReportFile", func(t *testing.T) {
		reportSize := 1280 * 1024
		reportData := make([]byte, reportSize)
		_, err := rand.Read(reportData)
		require.NoError(t, err)
		srcPath := filepath.Join(t.TempDir(), "exfil-sample.bin")
		require.NoError(t, os.WriteFile(srcPath, reportData, 0600))

		script := fmt.Sprintf("report.file(%q)\nprint(\"reported-file\")", srcPath)
		tomeID := createCustomTome(t, tavern.url, uniqueID("report-file"), script, nil)
		questID := submitQuest(t, tavern.url, beaconID, uniqueID("q-report-file"), tomeID)
		task := waitForQuestTask(t, tavern.url, questID, 30*time.Second, imix.log, tavern.proc.log)
		require.Empty(t, task.Error)
		require.Contains(t, task.Output, "reported-file")
		require.NotEmpty(t, task.ReportedFiles.Edges)
		assert.Equal(t, srcPath, task.ReportedFiles.Edges[0].Node.Path)
		assert.Equal(t, uint64(reportSize), task.ReportedFiles.Edges[0].Node.Size)
		expectedFileHash := sha1.Sum(reportData)
		assert.Equal(t, hex.EncodeToString(expectedFileHash[:]), task.ReportedFiles.Edges[0].Node.Hash)
	})

	t.Run("BidiStreaming_CreatePortal", func(t *testing.T) {
		echoPort, _ := startTCPEchoServer(t)
		tomeID := createCustomTome(t, tavern.url, uniqueID("pqc-portal"), "portal.create()\nprint(\"portal-done\")", nil)
		_ = submitQuest(t, tavern.url, beaconID, uniqueID("q-portal"), tomeID)

		portalID := waitForOpenPortalID(t, tavern.url, 20*time.Second, imix.log, tavern.proc.log)
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		stream := openPortalStream(t, ctx, tavern.addr, portalID)
		portalTCPEchoRoundTrip(t, stream, "pqc-bidi-1", 0, echoPort, "hello-pqc-portal-1", 10*time.Second)
		portalTCPEchoRoundTrip(t, stream, "pqc-bidi-1", 1, echoPort, "hello-pqc-portal-2", 10*time.Second)
	})
}

func TestPQC_MultiReplicaStatelessHandoff(t *testing.T) {
	repoRoot, tavernBin, imixBin := ensurePQCBinaries(t)
	sharedSecretsPath := filepath.Join(t.TempDir(), "shared-secrets.yaml")

	replicaA := startTavernInstance(t, tavernBin, repoRoot, sharedSecretsPath, "")
	replicaB := startTavernInstance(t, tavernBin, repoRoot, sharedSecretsPath, "")
	require.Equal(t, replicaA.pubkey, replicaB.pubkey)

	proxy := startInspectingProxy(t, map[string]string{
		"A": replicaA.addr,
		"B": replicaB.addr,
	}, func(p *inspectingProxy, _ string, firstClientFrame []byte) string {
		if len(firstClientFrame) > 0 && firstClientFrame[0] == pqcHdrHandshake && !p.hasObserved("A", "s2c", pqcHdrRespWithTicket) {
			return "A"
		}
		return "B"
	})

	beaconUUID := uniqueID("pqc-handoff")
	imix := startImixAgent(t, imixBin, repoRoot, "http://"+proxy.addr, replicaA.pubkey, beaconUUID)

	_ = waitForBeaconByIdentifier(t, replicaA.url, beaconUUID, 20*time.Second, imix.log, replicaA.proc.log)
	beaconIDB := waitForBeaconByIdentifier(t, replicaB.url, beaconUUID, 20*time.Second, imix.log, replicaB.proc.log)

	tomeID := createCustomTome(t, replicaB.url, uniqueID("handoff-tome"), `print("replica-b-decrypted")`, nil)
	questID := submitQuest(t, replicaB.url, beaconIDB, uniqueID("q-handoff"), tomeID)
	task := waitForQuestTask(t, replicaB.url, questID, 20*time.Second, imix.log, replicaB.proc.log)
	require.Empty(t, task.Error)
	require.Contains(t, task.Output, "replica-b-decrypted")

	frames := proxy.snapshot()
	var (
		aReqHdrs  []byte
		aRespHdrs []byte
		bReqHdrs  []byte
		bRespHdrs []byte
		sidA      string
		sidB      string
	)
	for _, f := range frames {
		switch {
		case f.target == "A" && f.direction == "c2s":
			aReqHdrs = append(aReqHdrs, f.hdr)
		case f.target == "A" && f.direction == "s2c":
			aRespHdrs = append(aRespHdrs, f.hdr)
			if sidA == "" {
				sidA = f.sidHex
			}
		case f.target == "B" && f.direction == "c2s":
			bReqHdrs = append(bReqHdrs, f.hdr)
		case f.target == "B" && f.direction == "s2c":
			bRespHdrs = append(bRespHdrs, f.hdr)
			if sidB == "" {
				sidB = f.sidHex
			}
		}
	}

	require.Equal(t, []byte{pqcHdrHandshake}, aReqHdrs)
	require.Equal(t, []byte{pqcHdrRespWithTicket}, aRespHdrs)
	require.NotEmpty(t, bReqHdrs)
	require.NotEmpty(t, bRespHdrs)
	for _, hdr := range bReqHdrs {
		require.Equal(t, pqcHdrSession, hdr)
	}
	for _, hdr := range bRespHdrs {
		require.Equal(t, pqcHdrResp, hdr)
	}
	require.NotEmpty(t, sidA)
	require.Equal(t, sidA, sidB)
}

func TestPQC_SessionRotationAndActiveStreamContinuity(t *testing.T) {
	repoRoot, tavernBin, imixBin := ensurePQCBinaries(t)
	psServer := pstest.NewServer()
	defer psServer.Close()

	secretsPath := filepath.Join(t.TempDir(), "secrets.yaml")
	tavern := startTavernInstance(t, tavernBin, repoRoot, secretsPath, psServer.Addr)

	proxy := startInspectingProxy(t, map[string]string{
		"primary": tavern.addr,
	}, func(_ *inspectingProxy, _ string, _ []byte) string {
		return "primary"
	})

	echoPort, _ := startTCPEchoServer(t)
	beaconUUID := uniqueID("pqc-rot")
	imix := startImixAgent(
		t,
		imixBin,
		repoRoot,
		"http://"+proxy.addr,
		tavern.pubkey,
		beaconUUID,
		"REALM_PQC_ROTATION_INTERVAL_SECS=2",
	)

	beaconID := waitForBeaconByIdentifier(t, tavern.url, beaconUUID, 20*time.Second, imix.log, tavern.proc.log)
	portalTomeID := createCustomTome(t, tavern.url, uniqueID("rot-portal"), "portal.create()", nil)
	_ = submitQuest(t, tavern.url, beaconID, uniqueID("q-rot-portal"), portalTomeID)

	portalID := waitForOpenPortalID(t, tavern.url, 20*time.Second, imix.log, tavern.proc.log)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	portalStream := openPortalStream(t, ctx, tavern.addr, portalID)
	portalTCPEchoRoundTrip(t, portalStream, "rot-stream", 0, echoPort, "before-rotation-msg", 10*time.Second)

	var (
		firstSID  string
		secondSID string
	)
	rotDeadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(rotDeadline) {
		frames := proxy.snapshot()
		seenTicketSIDs := make([]string, 0, 4)
		for _, f := range frames {
			if f.direction == "s2c" && f.hdr == pqcHdrRespWithTicket && f.sidHex != "" {
				if len(seenTicketSIDs) == 0 || seenTicketSIDs[len(seenTicketSIDs)-1] != f.sidHex {
					seenTicketSIDs = append(seenTicketSIDs, f.sidHex)
				}
			}
		}
		if len(seenTicketSIDs) >= 2 {
			firstSID = seenTicketSIDs[0]
			secondSID = seenTicketSIDs[1]
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	require.NotEmpty(t, firstSID, "never observed first handshake ticket")
	require.NotEmpty(t, secondSID, "never observed proactive rotation handshake")
	require.NotEqual(t, firstSID, secondSID)

	beforePortalIdx := len(proxy.snapshot())
	portalTCPEchoRoundTrip(t, portalStream, "rot-stream", 1, echoPort, "after-rotation-msg", 10*time.Second)
	afterPortalFrames := proxy.snapshot()[beforePortalIdx:]

	sawPortalOldSID := false
	for _, f := range afterPortalFrames {
		if f.method == "/c2.C2/CreatePortal" && f.direction == "s2c" {
			require.Equal(t, pqcHdrResp, f.hdr)
			require.Equal(t, firstSID, f.sidHex)
			sawPortalOldSID = true
		}
	}
	require.True(t, sawPortalOldSID, "expected post-rotation CreatePortal s2c frame carrying oldSID %s", firstSID)

	beforeUnaryIdx := len(proxy.snapshot())
	postTomeID := createCustomTome(t, tavern.url, uniqueID("post-rot"), `print("post-rotation-rpc-ok")`, nil)
	postQuestID := submitQuest(t, tavern.url, beaconID, uniqueID("q-post-rot"), postTomeID)
	postTask := waitForQuestTask(t, tavern.url, postQuestID, 20*time.Second, imix.log, tavern.proc.log)
	require.Empty(t, postTask.Error)
	require.Contains(t, postTask.Output, "post-rotation-rpc-ok")

	postUnaryFrames := proxy.snapshot()[beforeUnaryIdx:]
	sawReportOutputNewSID := false
	for _, f := range postUnaryFrames {
		if f.method == "/c2.C2/ReportOutput" && f.direction == "s2c" && f.hdr == pqcHdrResp && f.sidHex == secondSID {
			sawReportOutputNewSID = true
		}
	}
	require.True(t, sawReportOutputNewSID, "expected post-rotation ReportOutput s2c 0x14 frame carrying newSID %s", secondSID)

	frames := proxy.snapshot()
	handshakes := 0
	for _, f := range frames {
		if f.direction == "c2s" && f.hdr == pqcHdrHandshake {
			handshakes++
		}
	}
	require.GreaterOrEqual(t, handshakes, 2)
}

func TestPQC_RedirectorTransparency(t *testing.T) {
	repoRoot, tavernBin, imixBin := ensurePQCBinaries(t)
	secretsPath := filepath.Join(t.TempDir(), "secrets.yaml")
	tavern := startTavernInstance(t, tavernBin, repoRoot, secretsPath, "")

	cases := []struct {
		name      string
		transport string
		setup     func(t *testing.T) (listenOn string, callbackURI string, extraEnv []string)
	}{
		{
			name:      "gRPC",
			transport: "grpc",
			setup: func(t *testing.T) (string, string, []string) {
				port := getFreePort(t)
				listenOn := fmt.Sprintf("127.0.0.1:%d", port)
				return listenOn, fmt.Sprintf("http://%s", listenOn), nil
			},
		},
		{
			name:      "HTTP1",
			transport: "http1",
			setup: func(t *testing.T) (string, string, []string) {
				port := getFreePort(t)
				listenOn := fmt.Sprintf("127.0.0.1:%d", port)
				return listenOn, fmt.Sprintf("http1://%s", listenOn), nil
			},
		},
		{
			name:      "QUIC",
			transport: "quic",
			setup: func(t *testing.T) (string, string, []string) {
				port := getFreeUDPPort(t)
				listenOn := fmt.Sprintf("127.0.0.1:%d", port)
				return listenOn, fmt.Sprintf("quic://%s", listenOn), nil
			},
		},
		{
			name:      "DNS",
			transport: "dns",
			setup: func(t *testing.T) (string, string, []string) {
				port := getFreeUDPPort(t)
				listenOn := fmt.Sprintf("127.0.0.1:%d?domain=c2.test", port)
				callbackURI := fmt.Sprintf("dns://127.0.0.1:%d", port)
				return listenOn, callbackURI, []string{`IMIX_TRANSPORT_EXTRA={"domain":"c2.test"}`}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			listenOn, callbackURI, extraEnv := tc.setup(t)
			redir := startRedirector(t, tavernBin, repoRoot, tc.transport, listenOn, tavern.url)
			beaconUUID := uniqueID("pqc-redir-" + tc.transport)
			imix := startImixAgent(t, imixBin, repoRoot, callbackURI, tavern.pubkey, beaconUUID, extraEnv...)

			beaconID := waitForBeaconByIdentifier(t, tavern.url, beaconUUID, 30*time.Second, imix.log, redir.log, tavern.proc.log)
			marker := fmt.Sprintf("redir-%s-ok", tc.transport)
			tomeID := createCustomTome(t, tavern.url, uniqueID("tome-"+tc.transport), fmt.Sprintf("print(%q)", marker), nil)
			questID := submitQuest(t, tavern.url, beaconID, uniqueID("q-"+tc.transport), tomeID)
			task := waitForQuestTask(t, tavern.url, questID, 30*time.Second, imix.log, redir.log, tavern.proc.log)
			require.Empty(t, task.Error)
			require.Contains(t, task.Output, marker)
		})
	}
}
