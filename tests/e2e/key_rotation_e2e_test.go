package e2e_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/status"

	"cloud.google.com/go/pubsub/v2/pstest"
	"github.com/stretchr/testify/require"
)

const claimTasksMethod = "/c2.C2/ClaimTasks"
const rawCodecName = "raw-e2e-keyrot"

func init() {
	encoding.RegisterCodec(rawTestCodec{})
}

type rawTestCodec struct{}

func (rawTestCodec) Marshal(v any) ([]byte, error) {
	if b, ok := v.([]byte); ok {
		return b, nil
	}
	return nil, fmt.Errorf("failed to marshal, message is %T", v)
}

func (rawTestCodec) Unmarshal(data []byte, v any) error {
	if b, ok := v.(*[]byte); ok {
		*b = data
		return nil
	}
	return fmt.Errorf("failed to unmarshal, message is %T", v)
}

func (rawTestCodec) Name() string {
	return rawCodecName
}

type capturedFrame struct {
	pubKey [32]byte
	nonce  [24]byte
	at     time.Time
	respOK bool
}

type frameCapture struct {
	mu     sync.Mutex
	frames []capturedFrame
}

func (c *frameCapture) add(data []byte) int {
	if len(data) < 32+24 {
		return -1
	}
	var f capturedFrame
	copy(f.pubKey[:], data[0:32])
	copy(f.nonce[:], data[32:56])
	f.at = time.Now()
	c.mu.Lock()
	c.frames = append(c.frames, f)
	idx := len(c.frames) - 1
	c.mu.Unlock()
	return idx
}

func (c *frameCapture) pubKeyAt(idx int) [32]byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.frames[idx].pubKey
}

func (c *frameCapture) markResponseOK(idx int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if idx >= 0 && idx < len(c.frames) {
		c.frames[idx].respOK = true
	}
}

func (c *frameCapture) snapshot() []capturedFrame {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]capturedFrame, len(c.frames))
	copy(out, c.frames)
	return out
}

func startInterceptingProxy(t *testing.T, upstreamAddr string, capture *frameCapture) (addr string, stop func()) {
	t.Helper()

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)

	upstreamConn, err := grpc.NewClient(upstreamAddr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.CallContentSubtype(rawCodecName)),
	)
	require.NoError(t, err)

	handler := func(_ any, ss grpc.ServerStream) error {
		fullMethodName, ok := grpc.MethodFromServerStream(ss)
		if !ok {
			return status.Errorf(codes.Internal, "failed to get method from server stream")
		}

		cs, err := upstreamConn.NewStream(ss.Context(), &grpc.StreamDesc{
			StreamName:    fullMethodName,
			ServerStreams: true,
			ClientStreams: true,
		}, fullMethodName, grpc.CallContentSubtype(rawCodecName))
		if err != nil {
			return status.Errorf(codes.Internal, "failed to open upstream stream: %v", err)
		}

		reqIndexCh := make(chan int, 1)
		errChan := make(chan error, 2)
		go proxyClientToUpstream(ss, cs, errChan, fullMethodName, capture, reqIndexCh)
		go proxyUpstreamToClient(cs, ss, errChan, fullMethodName, capture, reqIndexCh)

		err = <-errChan
		if err == io.EOF {
			err = <-errChan
		}
		if err != nil && err != io.EOF {
			return err
		}
		return nil
	}

	s := grpc.NewServer(
		grpc.UnknownServiceHandler(handler),
		grpc.ForceServerCodec(encoding.GetCodec(rawCodecName)),
	)

	go func() {
		_ = s.Serve(lis)
	}()

	return lis.Addr().String(), func() {
		s.Stop()
		_ = upstreamConn.Close()
	}
}

func proxyClientToUpstream(from grpc.ServerStream, to grpc.ClientStream, errChan chan<- error, method string, capture *frameCapture, reqIndexCh chan<- int) {
	for {
		var msg []byte
		if err := from.RecvMsg(&msg); err != nil {
			if err == io.EOF {
				_ = to.CloseSend()
				errChan <- io.EOF
				return
			}
			errChan <- err
			return
		}

		if method == claimTasksMethod {
			idx := capture.add(msg)
			reqIndexCh <- idx
		}

		if err := to.SendMsg(msg); err != nil {
			errChan <- err
			return
		}
	}
}

func proxyUpstreamToClient(from grpc.ClientStream, to grpc.ServerStream, errChan chan<- error, method string, capture *frameCapture, reqIndexCh <-chan int) {
	for {
		var msg []byte
		if err := from.RecvMsg(&msg); err != nil {
			if err == io.EOF {
				errChan <- io.EOF
				return
			}
			errChan <- err
			return
		}

		if method == claimTasksMethod && len(msg) >= 32 {
			idx := <-reqIndexCh
			if idx >= 0 {
				reqPubKey := capture.pubKeyAt(idx)
				if bytes.Equal(msg[0:32], reqPubKey[:]) {
					capture.markResponseOK(idx)
				}
			}
		}

		if err := to.SendMsg(msg); err != nil {
			errChan <- err
			return
		}
	}
}

func groupFramesByPubKey(frames []capturedFrame) [][]capturedFrame {
	var groups [][]capturedFrame
	for _, f := range frames {
		if len(groups) == 0 || groups[len(groups)-1][0].pubKey != f.pubKey {
			groups = append(groups, []capturedFrame{f})
		} else {
			groups[len(groups)-1] = append(groups[len(groups)-1], f)
		}
	}
	return groups
}

func requireDistinctNonces(t *testing.T, frames []capturedFrame) {
	t.Helper()
	seen := make(map[[24]byte]bool)
	for _, f := range frames {
		require.False(t, seen[f.nonce], "duplicate nonce observed within same key window")
		seen[f.nonce] = true
	}
}

func requireAllResponsesOK(t *testing.T, frames []capturedFrame) {
	t.Helper()
	for i, f := range frames {
		require.True(t, f.respOK, "expected Tavern to successfully respond to request %d under its active key", i)
	}
}

func waitForBeaconCountAtLeast(t *testing.T, tavernURL string, want int, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		data := queryGraphQL(t, tavernURL, `query { beacons { edges { node { id } } } }`, nil)
		var res struct {
			Beacons struct {
				Edges []struct {
					Node struct {
						ID string `json:"id"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"beacons"`
		}
		if err := json.Unmarshal(data, &res); err == nil && len(res.Beacons.Edges) >= want {
			return
		}
		time.Sleep(300 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for at least %d beacon(s) to register", want)
}

// waitForRotationWindow polls until at least minGroups pubkey groups exist and the
// second group has at least minSecondGroupConfirmed frames with a confirmed (echoed,
// error-free) Tavern response, proving post-rotation requests actually succeeded.
func waitForRotationWindow(t *testing.T, capture *frameCapture, minGroups, minSecondGroupConfirmed int, timeout time.Duration) []capturedFrame {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		frames := capture.snapshot()
		groups := groupFramesByPubKey(frames)
		if len(groups) >= minGroups {
			confirmed := 0
			for _, f := range groups[1] {
				if f.respOK {
					confirmed++
				}
			}
			if confirmed >= minSecondGroupConfirmed {
				return frames
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for rotation window: groups=%d", len(groupFramesByPubKey(capture.snapshot())))
	return nil
}

// waitForConfirmedFrames polls until at least minFrames have been captured and the
// leading minFrames of them all have a confirmed Tavern response.
func waitForConfirmedFrames(t *testing.T, capture *frameCapture, minFrames int, timeout time.Duration) []capturedFrame {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		frames := capture.snapshot()
		if len(frames) >= minFrames {
			allOK := true
			for _, f := range frames[:minFrames] {
				if !f.respOK {
					allOK = false
					break
				}
			}
			if allOK {
				return frames[:minFrames]
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %d confirmed frames, got %d", minFrames, len(capture.snapshot()))
	return nil
}

// killAndWait kills the process exactly once and reaps it, so Wait() always runs
// after Kill() and logs are only read once the process is fully stopped.
type killAndWaiter struct {
	cmd  *exec.Cmd
	once sync.Once
}

func (k *killAndWaiter) stop() {
	k.once.Do(func() {
		if k.cmd.Process != nil {
			_ = k.cmd.Process.Kill()
		}
		_ = k.cmd.Wait()
	})
}

func waitForHTTPStatusPubkey(t *testing.T, tavernURL string, tavernLog *fmtStringerBuf, timeout time.Duration) string {
	t.Helper()
	client := &http.Client{Timeout: 2 * time.Second}
	var pubkey string
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		resp, err := client.Get(tavernURL + "/status")
		if err == nil {
			if resp.StatusCode == http.StatusOK {
				var statusResp struct {
					Pubkey string `json:"Pubkey"`
				}
				if decErr := json.NewDecoder(resp.Body).Decode(&statusResp); decErr == nil && statusResp.Pubkey != "" {
					pubkey = statusResp.Pubkey
					resp.Body.Close()
					break
				}
			}
			resp.Body.Close()
		}
		time.Sleep(200 * time.Millisecond)
	}
	require.NotEmpty(t, pubkey, "Tavern failed to start or return pubkey. Logs:\n%s", tavernLog.String())
	return pubkey
}

func imixTargetDir(repoRoot string) string {
	if d := os.Getenv("CARGO_TARGET_DIR"); d != "" {
		return d
	}
	return filepath.Join(repoRoot, "implants", "target")
}

func TestKeyRotationE2E(t *testing.T) {
	repoRoot, err := filepath.Abs("../..")
	require.NoError(t, err)

	tmpDir := t.TempDir()

	tavernBin := filepath.Join(tmpDir, "tavern_e2e_bin")
	t.Log("Building Tavern binary...")
	tavernBuildCmd := exec.Command("go", "build", "-o", tavernBin, "./tavern")
	tavernBuildCmd.Dir = repoRoot
	if out, err := tavernBuildCmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to build tavern: %s", string(out))
	}

	t.Log("Building imix binary...")
	imixBuildCmd := exec.Command("cargo", "build", "--bin", "imix", "--manifest-path", filepath.Join(repoRoot, "implants", "imix", "Cargo.toml"))
	imixBuildCmd.Dir = repoRoot
	if out, err := imixBuildCmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to build imix: %s", string(out))
	}
	imixBin := filepath.Join(imixTargetDir(repoRoot), "debug", "imix")

	psServer := pstest.NewServer()
	defer psServer.Close()

	tavernPort := getFreePort(t)
	tavernAddr := fmt.Sprintf("127.0.0.1:%d", tavernPort)
	tavernListenAddr := fmt.Sprintf(":%d", tavernPort)
	tavernURL := fmt.Sprintf("http://%s", tavernAddr)

	tavernCmd := exec.Command(tavernBin)
	tavernCmd.Dir = repoRoot
	tempSecretsFile := filepath.Join(t.TempDir(), "secrets.yaml")
	tavernCmd.Env = append(os.Environ(),
		fmt.Sprintf("HTTP_LISTEN_ADDR=%s", tavernListenAddr),
		"GCP_PROJECT_ID=test-project",
		fmt.Sprintf("PUBSUB_EMULATOR_HOST=%s", psServer.Addr),
		fmt.Sprintf("SECRETS_FILE_PATH=%s", tempSecretsFile),
		"ENABLE_DEBUG_LOGGING=true",
	)

	var tavernLog fmtStringerBuf
	tavernCmd.Stdout = &tavernLog
	tavernCmd.Stderr = &tavernLog

	require.NoError(t, tavernCmd.Start())
	tavernProc := &killAndWaiter{cmd: tavernCmd}
	defer tavernProc.stop()

	pubkey := waitForHTTPStatusPubkey(t, tavernURL, &tavernLog, 30*time.Second)
	t.Logf("Tavern started on %s with Pubkey: %s", tavernURL, pubkey)

	beaconsSoFar := 0

	t.Run("ReuseAndRotation", func(t *testing.T) {
		const rotationInterval = 4 * time.Second
		const callbackInterval = 1 * time.Second

		capture := &frameCapture{}
		proxyAddr, stopProxy := startInterceptingProxy(t, tavernAddr, capture)
		defer stopProxy()
		t.Logf("Intercepting proxy listening on %s -> %s", proxyAddr, tavernAddr)

		imixCmd := exec.Command(imixBin)
		imixCmd.Dir = filepath.Join(repoRoot, "implants", "imix")
		imixCmd.Env = append(os.Environ(),
			fmt.Sprintf("IMIX_CALLBACK_URI=http://%s", proxyAddr),
			fmt.Sprintf("IMIX_SERVER_PUBKEY=%s", pubkey),
			"IMIX_CALLBACK_INTERVAL=1",
			"IMIX_KEY_ROTATION_INTERVAL=4",
			"RUST_LOG=debug",
		)

		var imixLog fmtStringerBuf
		imixCmd.Stdout = &imixLog
		imixCmd.Stderr = &imixLog

		require.NoError(t, imixCmd.Start())
		imixProc := &killAndWaiter{cmd: imixCmd}
		defer imixProc.stop()

		beaconsSoFar++
		waitForBeaconCountAtLeast(t, tavernURL, beaconsSoFar, 20*time.Second)
		t.Log("Beacon registered with Tavern")

		frames := waitForRotationWindow(t, capture, 2, 2, 20*time.Second)

		imixProc.stop()

		require.NotContains(t, imixLog.String(), "Callback failed", "imix reported callback failures. Log:\n%s", imixLog.String())

		groups := groupFramesByPubKey(frames)
		require.GreaterOrEqual(t, len(groups), 2, "expected key rotation to produce at least 2 pubkey groups, got %d", len(groups))

		firstGroup := groups[0]
		require.GreaterOrEqual(t, len(firstGroup), 2, "expected multiple requests within first rotation window")
		requireDistinctNonces(t, firstGroup)
		requireAllResponsesOK(t, firstGroup)

		secondGroup := groups[1]
		require.GreaterOrEqual(t, len(secondGroup), 2, "expected multiple requests within second rotation window")
		require.NotEqual(t, firstGroup[0].pubKey, secondGroup[0].pubKey, "expected a new client pubkey after rotation")
		requireDistinctNonces(t, secondGroup)
		requireAllResponsesOK(t, secondGroup)

		elapsed := secondGroup[0].at.Sub(firstGroup[0].at)
		const slack = 1500 * time.Millisecond
		require.GreaterOrEqual(t, elapsed, rotationInterval-slack, "rotation happened too early: elapsed=%s interval=%s", elapsed, rotationInterval)
		require.LessOrEqual(t, elapsed, rotationInterval+3*callbackInterval+slack, "rotation happened too late: elapsed=%s interval=%s", elapsed, rotationInterval)
	})

	t.Run("ZeroIntervalPerRequestRotation", func(t *testing.T) {
		capture := &frameCapture{}
		proxyAddr, stopProxy := startInterceptingProxy(t, tavernAddr, capture)
		defer stopProxy()
		t.Logf("Intercepting proxy listening on %s -> %s", proxyAddr, tavernAddr)

		imixCmd := exec.Command(imixBin)
		imixCmd.Dir = filepath.Join(repoRoot, "implants", "imix")
		imixCmd.Env = append(os.Environ(),
			fmt.Sprintf("IMIX_CALLBACK_URI=http://%s", proxyAddr),
			fmt.Sprintf("IMIX_SERVER_PUBKEY=%s", pubkey),
			"IMIX_CALLBACK_INTERVAL=1",
			"IMIX_KEY_ROTATION_INTERVAL=0",
			"RUST_LOG=debug",
		)

		var imixLog fmtStringerBuf
		imixCmd.Stdout = &imixLog
		imixCmd.Stderr = &imixLog

		require.NoError(t, imixCmd.Start())
		imixProc := &killAndWaiter{cmd: imixCmd}
		defer imixProc.stop()

		beaconsSoFar++
		waitForBeaconCountAtLeast(t, tavernURL, beaconsSoFar, 20*time.Second)
		t.Log("Beacon registered with Tavern")

		frames := waitForConfirmedFrames(t, capture, 4, 20*time.Second)

		imixProc.stop()

		require.NotContains(t, imixLog.String(), "Callback failed", "imix reported callback failures. Log:\n%s", imixLog.String())

		seen := make(map[[32]byte]bool)
		for _, f := range frames {
			require.False(t, seen[f.pubKey], "expected a distinct client pubkey on every request with zero rotation interval")
			seen[f.pubKey] = true
		}
		requireAllResponsesOK(t, frames)
	})
}

type fmtStringerBuf struct {
	mu  sync.Mutex
	buf []byte
}

func (b *fmtStringerBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf = append(b.buf, p...)
	return len(p), nil
}

func (b *fmtStringerBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return string(b.buf)
}
