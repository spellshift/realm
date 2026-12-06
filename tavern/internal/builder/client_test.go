package builder

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"golang.org/x/sync/semaphore"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"realm.pub/tavern/internal/builder/builderpb"
	"realm.pub/tavern/internal/builder/executor"
)

// fakeStreamOutputClient is a minimal builderpb.Builder_StreamBuildTaskOutputClient
// whose Send always fails, simulating a broken gRPC output stream (network
// drop, server restart, etc).
type fakeStreamOutputClient struct {
	grpc.ClientStream
}

func (f *fakeStreamOutputClient) Send(*builderpb.StreamBuildTaskOutputRequest) error {
	return errors.New("simulated stream send failure")
}

func (f *fakeStreamOutputClient) CloseAndRecv() (*builderpb.StreamBuildTaskOutputResponse, error) {
	return &builderpb.StreamBuildTaskOutputResponse{}, nil
}

// fakeBuilderClient only implements the StreamBuildTaskOutput RPC used by
// this test; all other methods are inherited (nil) and must not be called.
type fakeBuilderClient struct {
	builderpb.BuilderClient
}

func (f *fakeBuilderClient) StreamBuildTaskOutput(ctx context.Context, opts ...grpc.CallOption) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
	return &fakeStreamOutputClient{}, nil
}

type recordingBuildOutputStream struct {
	grpc.ClientStream
	final *builderpb.StreamBuildTaskOutputRequest
}

func (s *recordingBuildOutputStream) Send(req *builderpb.StreamBuildTaskOutputRequest) error {
	if req.Finished {
		s.final = req
	}
	return nil
}

func (s *recordingBuildOutputStream) CloseAndRecv() (*builderpb.StreamBuildTaskOutputResponse, error) {
	return &builderpb.StreamBuildTaskOutputResponse{}, nil
}

type recordingBuilderClient struct {
	builderpb.BuilderClient
	stream *recordingBuildOutputStream
}

func (c *recordingBuilderClient) StreamBuildTaskOutput(context.Context, ...grpc.CallOption) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
	return c.stream, nil
}

func TestExecuteTask_ArtifactlessBuild(t *testing.T) {
	for _, tc := range []struct {
		name         string
		artifactPath string
		wantError    string
	}{
		{name: "no artifact requested"},
		{name: "expected artifact missing", artifactPath: "output/imix", wantError: "build produced no artifact"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stream := &recordingBuildOutputStream{}
			client := &recordingBuilderClient{stream: stream}
			executeTask(context.Background(), "", client, executor.NewMockExecutor(), &builderpb.BuildTaskSpec{
				Id:           1,
				ArtifactPath: tc.artifactPath,
			})
			if stream.final == nil {
				t.Fatal("missing final build message")
			}
			if stream.final.Error != tc.wantError {
				t.Fatalf("final error = %q, want %q", stream.final.Error, tc.wantError)
			}
			if stream.final.ExitCode != 0 {
				t.Fatalf("final exit code = %d, want 0", stream.final.ExitCode)
			}
		})
	}
}

// TestExecuteTask_CancelsBuildContextOnStreamSendFailure verifies that when
// the output stream's Send fails, executeTask cancels the context passed to
// the executor instead of leaving it running forever. Without this,
// streamBuildLines' select on ctx.Done() can never fire, and a build
// producing more output than the channel buffer deadlocks permanently.
func TestExecuteTask_CancelsBuildContextOnStreamSendFailure(t *testing.T) {
	buildCtxCancelled := make(chan struct{})

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		// Triggers the (failing) stream.Send in executeTask's collector goroutine.
		outputCh <- "line 1"

		select {
		case <-ctx.Done():
			close(buildCtxCancelled)
		case <-time.After(5 * time.Second):
			t.Error("build context was not cancelled after stream send failure")
		}
		return &executor.BuildResult{}, nil
	}

	done := make(chan struct{})
	go func() {
		executeTask(context.Background(), "", &fakeBuilderClient{}, mock, &builderpb.BuildTaskSpec{Id: 1})
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("executeTask did not return in time")
	}

	select {
	case <-buildCtxCancelled:
	default:
		t.Error("expected build context to have been cancelled")
	}
}

// fakeClaimClient implements just enough of builderpb.BuilderClient to drive
// claimAndExecuteTasks: ClaimBuildTasks returns a fixed set of tasks, and
// StreamBuildTaskOutput returns a stream whose Send always fails (the test
// doesn't care about streamed output, only whether/when the build starts).
type fakeClaimClient struct {
	builderpb.BuilderClient
	tasks    []*builderpb.BuildTaskSpec
	hostname string
}

func (f *fakeClaimClient) ClaimBuildTasks(ctx context.Context, req *builderpb.ClaimBuildTasksRequest, opts ...grpc.CallOption) (*builderpb.ClaimBuildTasksResponse, error) {
	f.hostname = req.GetHostname()
	return &builderpb.ClaimBuildTasksResponse{Tasks: f.tasks}, nil
}

func (f *fakeClaimClient) StreamBuildTaskOutput(ctx context.Context, opts ...grpc.CallOption) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
	return &fakeStreamOutputClient{}, nil
}

func TestClaimAndExecuteTasksReportsHostname(t *testing.T) {
	hostname, err := os.Hostname()
	if err != nil {
		t.Skipf("hostname unavailable: %v", err)
	}
	client := &fakeClaimClient{}
	if err := claimAndExecuteTasks(context.Background(), "", client, nil, semaphore.NewWeighted(1)); err != nil {
		t.Fatal(err)
	}
	if client.hostname != hostname {
		t.Fatalf("reported hostname %q, want %q", client.hostname, hostname)
	}
}

// TestClaimAndExecuteTasks_DoesNotBlockWhenAtCapacity verifies that
// claimAndExecuteTasks returns promptly even when the build semaphore is
// fully occupied, instead of blocking on sem.Acquire. This is what lets the
// builder's polling loop keep calling ClaimBuildTasks (which refreshes the
// builder's heartbeat) while at max concurrency. See spellshift/realm#2400.
func TestClaimAndExecuteTasks_DoesNotBlockWhenAtCapacity(t *testing.T) {
	ctx := context.Background()
	sem := semaphore.NewWeighted(1)

	// Occupy the only slot, simulating a builder already at max concurrency.
	if err := sem.Acquire(ctx, 1); err != nil {
		t.Fatalf("failed to pre-acquire semaphore: %v", err)
	}

	buildStarted := make(chan struct{})
	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		close(buildStarted)
		return &executor.BuildResult{}, nil
	}

	client := &fakeClaimClient{tasks: []*builderpb.BuildTaskSpec{{Id: 1}}}

	done := make(chan error, 1)
	go func() {
		done <- claimAndExecuteTasks(ctx, "", client, mock, sem)
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("claimAndExecuteTasks returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("claimAndExecuteTasks blocked instead of returning immediately while at capacity")
	}

	// The build must not have started yet: the only semaphore slot is still held.
	select {
	case <-buildStarted:
		t.Fatal("build started before a semaphore slot was available")
	default:
	}

	// Freeing the slot should let the queued task run.
	sem.Release(1)

	select {
	case <-buildStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("queued build never started after semaphore slot became available")
	}
}

type scriptedOutputStream struct {
	grpc.ClientStream
	sendFn         func(*builderpb.StreamBuildTaskOutputRequest) error
	closeAndRecvFn func() (*builderpb.StreamBuildTaskOutputResponse, error)
}

func (s *scriptedOutputStream) Send(req *builderpb.StreamBuildTaskOutputRequest) error {
	if s.sendFn != nil {
		return s.sendFn(req)
	}
	return nil
}

func (s *scriptedOutputStream) CloseAndRecv() (*builderpb.StreamBuildTaskOutputResponse, error) {
	if s.closeAndRecvFn != nil {
		return s.closeAndRecvFn()
	}
	return &builderpb.StreamBuildTaskOutputResponse{}, nil
}

type scriptedBuilderClient struct {
	builderpb.BuilderClient
	openStreamFn   func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error)
	downloadTomeFn func(ctx context.Context, req *builderpb.DownloadTomeRequest) (builderpb.Builder_DownloadTomeClient, error)
	uploadFn       func(ctx context.Context) (builderpb.Builder_UploadBuildArtifactClient, error)
}

func (c *scriptedBuilderClient) StreamBuildTaskOutput(ctx context.Context, opts ...grpc.CallOption) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
	return c.openStreamFn(ctx)
}

func (c *scriptedBuilderClient) DownloadTome(ctx context.Context, in *builderpb.DownloadTomeRequest, opts ...grpc.CallOption) (builderpb.Builder_DownloadTomeClient, error) {
	return c.downloadTomeFn(ctx, in)
}

func (c *scriptedBuilderClient) UploadBuildArtifact(ctx context.Context, opts ...grpc.CallOption) (builderpb.Builder_UploadBuildArtifactClient, error) {
	return c.uploadFn(ctx)
}

func withFastStreamRetry(t *testing.T) {
	t.Helper()
	orig := streamRetryBaseDelayNanos.Swap(int64(time.Millisecond))
	t.Cleanup(func() { streamRetryBaseDelayNanos.Store(orig) })
}

// TestExecuteTask_ReconnectsOnTransientStreamEOF verifies that when a long-lived
// StreamBuildTaskOutput RPC drops mid-build (returning io.EOF on Send, e.g. from
// a proxy idle reset), executeTask unwraps the real status via CloseAndRecv,
// reconnects on a fresh stream, delivers all lines, and finishes the build
// without cancelling the executor.
func TestExecuteTask_ReconnectsOnTransientStreamEOF(t *testing.T) {
	withFastStreamRetry(t)

	var (
		mu          sync.Mutex
		streamCount int
		receivedOut []string
		finalReq    *builderpb.StreamBuildTaskOutputRequest
		closeCalled bool
	)

	client := &scriptedBuilderClient{
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			mu.Lock()
			streamCount++
			num := streamCount
			mu.Unlock()

			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					mu.Lock()
					defer mu.Unlock()
					// Simulate stream #1 breaking with io.EOF on line 2.
					if num == 1 && req.Output == "line 2" {
						return io.EOF
					}
					if req.Output != "" {
						receivedOut = append(receivedOut, req.Output)
					}
					if req.Finished {
						finalReq = req
					}
					return nil
				},
				closeAndRecvFn: func() (*builderpb.StreamBuildTaskOutputResponse, error) {
					mu.Lock()
					defer mu.Unlock()
					if num == 1 {
						closeCalled = true
						return nil, status.Error(codes.Unavailable, "proxy reset stream")
					}
					return &builderpb.StreamBuildTaskOutputResponse{}, nil
				},
			}, nil
		},
	}

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "line 1"
		outputCh <- "line 2"
		outputCh <- "line 3"
		if ctx.Err() != nil {
			t.Errorf("build context was unexpectedly cancelled: %v", ctx.Err())
		}
		return &executor.BuildResult{ExitCode: 0}, nil
	}

	executeTask(context.Background(), "", client, mock, &builderpb.BuildTaskSpec{Id: 42})

	mu.Lock()
	defer mu.Unlock()
	if !closeCalled {
		t.Fatal("expected CloseAndRecv to be called on broken stream to unwrap EOF")
	}
	if streamCount != 2 {
		t.Fatalf("opened %d streams, want 2", streamCount)
	}
	wantLines := []string{"line 1", "line 2", "line 3"}
	if strings.Join(receivedOut, ",") != strings.Join(wantLines, ",") {
		t.Fatalf("received output = %v, want %v", receivedOut, wantLines)
	}
	if finalReq == nil || !finalReq.Finished || finalReq.Error != "" {
		t.Fatalf("unexpected final request: %+v", finalReq)
	}
}

// TestExecuteTask_ReportsErrorAfterUnrecoverableStreamFailure verifies that when
// output streaming fails past all reconnect attempts, executeTask cancels the
// build AND reports the unwrapped server error (not just "EOF") in a final
// Finished=true message so the server marks the task and asset as failed.
func TestExecuteTask_ReportsErrorAfterUnrecoverableStreamFailure(t *testing.T) {
	withFastStreamRetry(t)

	var (
		mu             sync.Mutex
		streamCount    int
		finalReq       *builderpb.StreamBuildTaskOutputRequest
		buildCancelled bool
	)

	client := &scriptedBuilderClient{
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			mu.Lock()
			streamCount++
			num := streamCount
			mu.Unlock()

			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					// Fail all live output streaming attempts with io.EOF,
					// then accept the final completion report stream.
					if !req.Finished {
						return io.EOF
					}
					mu.Lock()
					finalReq = req
					mu.Unlock()
					return nil
				},
				closeAndRecvFn: func() (*builderpb.StreamBuildTaskOutputResponse, error) {
					if num <= streamReconnectAttempts+1 {
						return nil, status.Error(codes.Internal, "database flush failed")
					}
					return &builderpb.StreamBuildTaskOutputResponse{}, nil
				},
			}, nil
		},
	}

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "compiling..."
		select {
		case <-ctx.Done():
			buildCancelled = true
			return nil, ctx.Err()
		case <-time.After(2 * time.Second):
			t.Error("build context was not cancelled after unrecoverable stream failure")
			return &executor.BuildResult{}, nil
		}
	}

	executeTask(context.Background(), "", client, mock, &builderpb.BuildTaskSpec{Id: 99})

	if !buildCancelled {
		t.Fatal("expected build context to be cancelled")
	}
	mu.Lock()
	defer mu.Unlock()
	if finalReq == nil {
		t.Fatal("expected final failure message to be reported to server")
	}
	if !finalReq.Finished {
		t.Fatal("expected final message to set Finished=true")
	}
	if !strings.Contains(finalReq.Error, "database flush failed") {
		t.Fatalf("final error = %q, want unwrapped server error containing %q", finalReq.Error, "database flush failed")
	}
}

// TestExecuteTask_ReportsTomeDownloadFailure verifies that if downloading a tome
// fails before execution begins, executeTask reports Finished=true with the error
// instead of leaving the task stuck in Claimed forever.
func TestExecuteTask_ReportsTomeDownloadFailure(t *testing.T) {
	withFastStreamRetry(t)

	var finalReq *builderpb.StreamBuildTaskOutputRequest
	client := &scriptedBuilderClient{
		downloadTomeFn: func(ctx context.Context, req *builderpb.DownloadTomeRequest) (builderpb.Builder_DownloadTomeClient, error) {
			return nil, status.Error(codes.NotFound, "tome bundle missing")
		},
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					if req.Finished {
						finalReq = req
					}
					return nil
				},
			}, nil
		},
	}

	buildRan := false
	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		buildRan = true
		return &executor.BuildResult{}, nil
	}

	executeTask(context.Background(), "", client, mock, &builderpb.BuildTaskSpec{
		Id:    7,
		Tomes: []*builderpb.Tome{{Id: 123, Name: "bad-tome"}},
	})

	if buildRan {
		t.Fatal("executor should not run when tome download fails")
	}
	if finalReq == nil || !finalReq.Finished {
		t.Fatalf("expected Finished=true report, got %+v", finalReq)
	}
	if finalReq.ExitCode != -1 {
		t.Fatalf("final exit code = %d, want -1", finalReq.ExitCode)
	}
	if !strings.Contains(finalReq.Error, "failed to download tome 123") {
		t.Fatalf("final error = %q, want tome download error", finalReq.Error)
	}
}

// TestExecuteTask_ReconnectsToDeliverFinalMessage verifies that if the output
// stream dies between the last build line and final reporting (e.g. while idle
// during artifact upload), executeTask opens a fresh stream to deliver Finished=true.
func TestExecuteTask_ReconnectsToDeliverFinalMessage(t *testing.T) {
	withFastStreamRetry(t)

	var (
		streamCount int
		finalReq    *builderpb.StreamBuildTaskOutputRequest
	)
	client := &scriptedBuilderClient{
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			streamCount++
			num := streamCount
			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					if num == 1 && req.Finished {
						return io.EOF
					}
					if req.Finished {
						finalReq = req
					}
					return nil
				},
				closeAndRecvFn: func() (*builderpb.StreamBuildTaskOutputResponse, error) {
					if num == 1 {
						return nil, status.Error(codes.Unavailable, "idle stream closed")
					}
					return &builderpb.StreamBuildTaskOutputResponse{}, nil
				},
			}, nil
		},
	}

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "built ok"
		return &executor.BuildResult{ExitCode: 0}, nil
	}

	executeTask(context.Background(), "", client, mock, &builderpb.BuildTaskSpec{Id: 55})

	if streamCount != 2 {
		t.Fatalf("opened %d streams, want 2", streamCount)
	}
	if finalReq == nil || !finalReq.Finished || finalReq.Error != "" {
		t.Fatalf("unexpected final request: %+v", finalReq)
	}
}

// TestExecuteTask_ReportsErrorOnParentContextCancellation verifies that when the
// builder shuts down mid-build (cancelling the parent ctx), executeTask still
// sends a Finished=true error report using a detached context.
func TestExecuteTask_ReportsErrorOnParentContextCancellation(t *testing.T) {
	withFastStreamRetry(t)

	parentCtx, cancelParent := context.WithCancel(context.Background())

	var (
		mu            sync.Mutex
		finalReq      *builderpb.StreamBuildTaskOutputRequest
		reportCtxLive bool
	)
	client := &scriptedBuilderClient{
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					if ctx.Err() != nil {
						return ctx.Err()
					}
					if req.Finished {
						mu.Lock()
						finalReq = req
						reportCtxLive = ctx.Err() == nil
						mu.Unlock()
					}
					return nil
				},
			}, nil
		},
	}

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		cancelParent()
		<-ctx.Done()
		return nil, ctx.Err()
	}

	executeTask(parentCtx, "", client, mock, &builderpb.BuildTaskSpec{Id: 88})

	mu.Lock()
	defer mu.Unlock()
	if finalReq == nil || !finalReq.Finished {
		t.Fatalf("expected Finished=true report on shutdown, got %+v", finalReq)
	}
	if !reportCtxLive {
		t.Fatal("expected completion report to use a non-cancelled detached context")
	}
	if !strings.Contains(finalReq.Error, "context canceled") {
		t.Fatalf("final error = %q, want context canceled", finalReq.Error)
	}
}

func TestExecuteTask_SanitizesInvalidUTF8Output(t *testing.T) {
	var sent []*builderpb.StreamBuildTaskOutputRequest
	client := &scriptedBuilderClient{
		openStreamFn: func(ctx context.Context) (builderpb.Builder_StreamBuildTaskOutputClient, error) {
			return &scriptedOutputStream{
				sendFn: func(req *builderpb.StreamBuildTaskOutputRequest) error {
					sent = append(sent, req)
					return nil
				},
			}, nil
		},
	}

	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "stdout \xff\xfe bytes"
		errorCh <- "stderr \xff\xfe bytes"
		return &executor.BuildResult{}, nil
	}

	executeTask(context.Background(), "", client, mock, &builderpb.BuildTaskSpec{Id: 11})

	for _, req := range sent {
		if !utf8.ValidString(req.Output) || !utf8.ValidString(req.Error) {
			t.Fatalf("sent invalid UTF-8 payload: %+v", req)
		}
	}
}

type fakeUploadArtifactStream struct {
	grpc.ClientStream
	sendErr  error
	closeErr error
}

func (s *fakeUploadArtifactStream) Send(*builderpb.UploadBuildArtifactRequest) error {
	return s.sendErr
}

func (s *fakeUploadArtifactStream) CloseAndRecv() (*builderpb.UploadBuildArtifactResponse, error) {
	if s.closeErr != nil {
		return nil, s.closeErr
	}
	return &builderpb.UploadBuildArtifactResponse{}, nil
}

func TestUploadArtifact_UnwrapsEOFSendError(t *testing.T) {
	client := &scriptedBuilderClient{
		uploadFn: func(ctx context.Context) (builderpb.Builder_UploadBuildArtifactClient, error) {
			return &fakeUploadArtifactStream{
				sendErr:  io.EOF,
				closeErr: status.Error(codes.FailedPrecondition, "cannot upload artifact for failed build"),
			}, nil
		},
	}

	err := uploadArtifact(context.Background(), client, 12, &executor.BuildResult{
		Artifact:     []byte("binary"),
		ArtifactName: "imix",
	})
	if err == nil {
		t.Fatal("expected error from uploadArtifact")
	}
	if !strings.Contains(err.Error(), "cannot upload artifact for failed build") {
		t.Fatalf("uploadArtifact error = %q, want unwrapped server status", err.Error())
	}
}
