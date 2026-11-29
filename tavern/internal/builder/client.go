package builder

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"io"
	"net/url"
	"os"
	"time"

	"golang.org/x/sync/semaphore"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"

	"realm.pub/tavern/internal/builder/builderpb"
	"realm.pub/tavern/internal/builder/executor"
	"realm.pub/tavern/internal/logging"
)

var clientLog = logging.For("builder.client")

const (
	maxOutputChSize = 64
	maxErrorChSize  = 64
)

func resolveBuildConcurrency(ctx context.Context, cfg *Config, exec executor.Executor) int {
	concurrency := cfg.effectiveMaxConcurrentBuilds()
	if memExec, ok := exec.(executor.MemoryAwareExecutor); ok {
		budget := memExec.ConfigureMemoryBudget(ctx, cfg.effectiveMinBuildMemoryBytes(), concurrency)
		if budget.MaxConcurrentBuilds >= 1 {
			concurrency = budget.MaxConcurrentBuilds
		}
	}
	return concurrency
}

// builderCredentials implements grpc.PerRPCCredentials for mTLS authentication.
type builderCredentials struct {
	certDER []byte
	privKey ed25519.PrivateKey
}

// GetRequestMetadata generates fresh authentication metadata for each RPC call.
// It signs the current timestamp with the builder's private key to prove possession.
// Binary metadata (keys ending in "-bin") is automatically base64 encoded by gRPC.
func (c *builderCredentials) GetRequestMetadata(ctx context.Context, uri ...string) (map[string]string, error) {
	timestamp := time.Now().UTC().Format(time.RFC3339Nano)

	sig := ed25519.Sign(c.privKey, []byte(timestamp))

	return map[string]string{
		mdKeyBuilderCert:      string(c.certDER),
		mdKeyBuilderSignature: string(sig),
		mdKeyBuilderTimestamp: timestamp,
	}, nil
}

// RequireTransportSecurity returns false since Tavern uses h2c (HTTP/2 cleartext)
// with TLS terminated at the reverse proxy level.
func (c *builderCredentials) RequireTransportSecurity() bool {
	return false
}

// NewCredentialsFromConfig creates gRPC per-RPC credentials from a builder config.
func NewCredentialsFromConfig(cfg *Config) (credentials.PerRPCCredentials, error) {
	identity, err := LoadIdentity(cfg.IdentityFile)
	if err != nil {
		return nil, err
	}
	return parseMTLSCredentials(identity.Certificate, []byte(identity.PrivateKey))
}

func parseMTLSCredentials(certPEM string, keyPEM []byte) (*builderCredentials, error) {
	certBlock, certRest := pem.Decode([]byte(certPEM))
	if certBlock == nil || certBlock.Type != "CERTIFICATE" || len(bytes.TrimSpace(certRest)) != 0 {
		return nil, fmt.Errorf("invalid builder certificate PEM")
	}
	cert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("invalid builder certificate: %w", err)
	}
	keyBlock, keyRest := pem.Decode(keyPEM)
	if keyBlock == nil || keyBlock.Type != "PRIVATE KEY" || len(bytes.TrimSpace(keyRest)) != 0 {
		return nil, fmt.Errorf("invalid builder private key PEM")
	}
	key, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("invalid builder private key: %w", err)
	}
	privKey, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("builder private key is not Ed25519")
	}
	pubKey, ok := cert.PublicKey.(ed25519.PublicKey)
	if !ok || !pubKey.Equal(privKey.Public()) {
		return nil, fmt.Errorf("builder key does not match certificate")
	}

	return &builderCredentials{
		certDER: cert.Raw,
		privKey: privKey,
	}, nil
}

// Run starts the builder process using the provided configuration.
// It connects to the configured upstream server with mTLS credentials,
// then enters a polling loop to claim and execute build tasks using the
// provided executor.
func Run(ctx context.Context, cfg *Config, exec executor.Executor) error {
	if cfg.PollInterval == 0 {
		copy := *cfg
		copy.PollInterval = DefaultPollInterval
		cfg = &copy
	}
	if err := cfg.validate(); err != nil {
		return err
	}
	identity, err := EnsureIdentity(ctx, cfg)
	if err != nil {
		return err
	}
	concurrency := resolveBuildConcurrency(ctx, cfg, exec)
	if err := ctx.Err(); err != nil {
		return err
	}

	clientLog.InfoContext(ctx, "builder started",
		"id", identity.ID,
		"supported_targets", cfg.SupportedTargets,
		"upstream", cfg.Upstream,
		"max_concurrent_builds", concurrency,
	)

	creds, err := NewCredentialsFromConfig(cfg)
	if err != nil {
		return fmt.Errorf("failed to parse mTLS credentials: %w", err)
	}

	url, err := url.Parse(cfg.Upstream)
	if err != nil {
		return fmt.Errorf("failed to parse upstream address: %v", err)
	}

	// Default to TLS on 443
	var (
		tc   = credentials.NewTLS(&tls.Config{})
		port = "443"
	)

	if url.Scheme == "http" {
		port = "80"
		tc = insecure.NewCredentials()
	}

	// If port is specified, use it
	if url.Port() != "" {
		port = url.Port()
	}

	parsedUpstream := fmt.Sprintf("%s:%s", url.Hostname(), port)

	conn, err := grpc.NewClient(parsedUpstream,
		grpc.WithTransportCredentials(tc),
		grpc.WithPerRPCCredentials(creds),
	)
	if err != nil {
		return fmt.Errorf("failed to connect to upstream %q: %w", cfg.Upstream, err)
	}
	defer conn.Close()

	client := builderpb.NewBuilderClient(conn)

	// Semaphore limits concurrent builds.
	sem := semaphore.NewWeighted(int64(concurrency))

	// Check for tasks immediately, then poll on interval
	if err := claimAndExecuteTasks(ctx, cfg.CacheDir, client, exec, sem); err != nil {
		clientLog.ErrorContext(ctx, "error processing build tasks", "error", err)
	}

	ticker := time.NewTicker(time.Duration(cfg.PollInterval) * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			// Wait for all in-flight builds to finish by acquiring all slots.
			//nolint:errcheck // context is already cancelled; use background to drain.
			sem.Acquire(context.Background(), int64(concurrency))
			return ctx.Err()
		case <-ticker.C:
			if err := claimAndExecuteTasks(ctx, cfg.CacheDir, client, exec, sem); err != nil {
				clientLog.ErrorContext(ctx, "error processing build tasks", "error", err)
			}
		}
	}
}

func claimAndExecuteTasks(ctx context.Context, cacheDir string, client builderpb.BuilderClient, exec executor.Executor, sem *semaphore.Weighted) error {
	// ClaimBuildTasks also refreshes the builder's last_seen_at heartbeat on
	// the server, so this call must happen on every poll regardless of how
	// many builds are currently running, instead of being blocked behind a
	// full semaphore (see spellshift/realm#2400).
	hostname, err := os.Hostname()
	if err != nil {
		clientLog.WarnContext(ctx, "failed to determine builder hostname", "error", err)
	}
	resp, err := client.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{Hostname: hostname})
	if err != nil {
		return fmt.Errorf("failed to claim build tasks: %w", err)
	}

	for _, task := range resp.Tasks {
		clientLog.InfoContext(ctx, "claimed build task",
			"task_id", task.Id,
			"target_os", task.TargetOs,
			"build_image", task.BuildImage,
		)

		// Dispatch immediately rather than blocking the polling/heartbeat
		// loop on sem.Acquire: the semaphore wait now happens inside the
		// goroutine, so claimAndExecuteTasks (and therefore the next
		// ClaimBuildTasks heartbeat) is never held up by build concurrency.
		go func(t *builderpb.BuildTaskSpec) {
			if err := sem.Acquire(ctx, 1); err != nil {
				clientLog.ErrorContext(ctx, "failed to acquire semaphore for build task",
					"task_id", t.Id, "error", err)
				return
			}
			defer sem.Release(1)
			executeTask(ctx, cacheDir, client, exec, t)
		}(task)
	}

	return nil
}

// executeTask runs a single build task through the executor, streaming output
// and errors back to the server via the StreamBuildTaskOutput RPC.
func executeTask(ctx context.Context, cacheDir string, client builderpb.BuilderClient, exec executor.Executor, task *builderpb.BuildTaskSpec) {
	// Download tomes before starting the build.
	var tomes []executor.TomeData
	for _, t := range task.Tomes {
		name, data, err := downloadTome(ctx, client, task.Id, t.Id)
		if err != nil {
			clientLog.ErrorContext(ctx, "failed to download tome",
				"task_id", task.Id, "tome_id", t.Id, "error", err)
			return
		}
		tomes = append(tomes, executor.TomeData{
			ID:       t.Id,
			Name:     name,
			Contents: data,
			Params:   t.Params,
		})
		clientLog.DebugContext(ctx, "tome downloaded",
			"task_id", task.Id, "tome_id", t.Id, "name", name, "size", len(data))
	}

	// taskCtx is cancelled if the output stream fails so the executor stops
	// instead of blocking on channels that nothing is reading anymore.
	taskCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	stream, err := client.StreamBuildTaskOutput(taskCtx)
	if err != nil {
		clientLog.ErrorContext(ctx, "failed to open build output stream",
			"task_id", task.Id, "error", err)
		return
	}

	outputCh := make(chan string, maxOutputChSize)
	errorCh := make(chan string, maxErrorChSize)

	// Stream output and errors to the server in a background goroutine.
	var sendErr error
	collectorDone := make(chan struct{})
	go func() {
		defer close(collectorDone)
		outCh, errCh := outputCh, errorCh
		for outCh != nil || errCh != nil {
			select {
			case line, ok := <-outCh:
				if !ok {
					outCh = nil
					continue
				}
				if sendErr != nil {
					continue // Keep draining so the executor never blocks while exiting.
				}
				if err := stream.Send(&builderpb.StreamBuildTaskOutputRequest{
					TaskId: task.Id,
					Output: line,
				}); err != nil {
					sendErr = err
					cancel()
					continue
				}
				clientLog.DebugContext(ctx, "build output",
					"task_id", task.Id, "line", line)
			case line, ok := <-errCh:
				if !ok {
					errCh = nil
					continue
				}
				if sendErr != nil {
					continue
				}
				if err := stream.Send(&builderpb.StreamBuildTaskOutputRequest{
					TaskId: task.Id,
					Error:  line,
				}); err != nil {
					sendErr = err
					cancel()
					continue
				}
				clientLog.DebugContext(ctx, "build stderr output",
					"task_id", task.Id, "line", line)
			}
		}
	}()

	// Run the build through the executor using taskCtx so a stream failure
	// cancels the subprocess. The executor closes both channels when done.
	result, buildErr := exec.Build(taskCtx, executor.BuildSpec{
		TaskID:          task.Id,
		TargetOS:        task.TargetOs,
		BuildImage:      task.BuildImage,
		BuildScript:     task.BuildScript,
		ArtifactPath:    task.ArtifactPath,
		Env:             task.Env,
		SetupScript:     task.SetupScript,
		PreBuildScript:  task.PreBuildScript,
		PostBuildScript: task.PostBuildScript,
		CacheDir:        cacheDir,
		Tomes:           tomes,
	}, outputCh, errorCh)

	// Wait for the collector goroutine to drain remaining channel data.
	<-collectorDone

	if sendErr != nil {
		clientLog.ErrorContext(ctx, "stream send failed during build",
			"task_id", task.Id, "error", sendErr)
		return
	}

	// Store the artifact before reporting success so an upload failure is visible
	// on both the task and its asset.
	if buildErr == nil {
		if result != nil && result.Artifact != nil {
			if err := uploadArtifact(ctx, client, task.Id, result); err != nil {
				buildErr = fmt.Errorf("upload build artifact: %w", err)
			}
		} else if task.ArtifactPath != "" {
			buildErr = fmt.Errorf("build produced no artifact")
		}
	}

	// Send the final message signaling completion.
	finalMsg := &builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Finished: true,
	}
	if result != nil {
		finalMsg.ExitCode = result.ExitCode
	}
	if buildErr != nil {
		finalMsg.Error = buildErr.Error()
		clientLog.ErrorContext(ctx, "build task failed",
			"task_id", task.Id, "error", buildErr)
	} else {
		clientLog.InfoContext(ctx, "build task completed",
			"task_id", task.Id)
	}

	if err := stream.Send(finalMsg); err != nil {
		clientLog.ErrorContext(ctx, "failed to send final stream message",
			"task_id", task.Id, "error", err)
		return
	}

	if _, err := stream.CloseAndRecv(); err != nil {
		clientLog.ErrorContext(ctx, "failed to close build output stream",
			"task_id", task.Id, "error", err)
		return
	}
}

// uploadArtifact streams the build artifact to the server in chunks via the
// UploadBuildArtifact RPC.
func uploadArtifact(ctx context.Context, client builderpb.BuilderClient, taskID int64, result *executor.BuildResult) error {
	stream, err := client.UploadBuildArtifact(ctx)
	if err != nil {
		return fmt.Errorf("failed to open artifact upload stream: %w", err)
	}

	const chunkSize = 1 * 1024 * 1024 // 1MB chunks
	data := result.Artifact

	for i := 0; i < len(data); i += chunkSize {
		end := i + chunkSize
		if end > len(data) {
			end = len(data)
		}

		msg := &builderpb.UploadBuildArtifactRequest{
			Chunk: data[i:end],
		}
		// Set metadata only on the first message.
		if i == 0 {
			msg.TaskId = taskID
			msg.ArtifactName = result.ArtifactName
		}

		if err := stream.Send(msg); err != nil {
			return fmt.Errorf("failed to send artifact chunk: %w", err)
		}
	}

	resp, err := stream.CloseAndRecv()
	if err != nil {
		return fmt.Errorf("failed to close artifact stream: %w", err)
	}

	clientLog.InfoContext(ctx, "artifact uploaded",
		"task_id", taskID,
		"asset_id", resp.AssetId,
		"size", len(data),
	)

	return nil
}

// downloadTome streams a tome's tar.gz content from the server via the
// DownloadTome RPC, returning the tome name and accumulated data.
func downloadTome(ctx context.Context, client builderpb.BuilderClient, taskID int64, tomeID int64) (string, []byte, error) {
	stream, err := client.DownloadTome(ctx, &builderpb.DownloadTomeRequest{
		TaskId: taskID,
		TomeId: tomeID,
	})
	if err != nil {
		return "", nil, fmt.Errorf("failed to open tome download stream: %w", err)
	}

	var (
		name string
		buf  bytes.Buffer
	)

	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", nil, fmt.Errorf("failed to receive tome chunk: %w", err)
		}

		if resp.Name != "" {
			name = resp.Name
		}
		buf.Write(resp.Chunk)
	}

	if buf.Len() == 0 {
		return "", nil, fmt.Errorf("empty tome data for tome %d", tomeID)
	}

	return name, buf.Bytes(), nil
}
