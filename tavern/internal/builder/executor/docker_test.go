package executor_test

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/client"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"realm.pub/tavern/internal/builder/executor"
)

// skipIfNoDocker skips the test if Docker is not available or functional.
func skipIfNoDocker(t *testing.T) client.APIClient {
	t.Helper()
	cli, err := client.NewClientWithOpts(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		t.Skipf("skipping docker test: %v", err)
	}
	ctx := context.Background()
	_, err = cli.Ping(ctx)
	if err != nil {
		t.Skipf("skipping docker test: docker not reachable: %v", err)
	}

	// Verify we can actually start a container (handles dind/mount issues)
	exec := executor.NewDockerExecutor(cli)
	spec := executor.BuildSpec{
		TaskID:      999,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "true",
	}
	outputCh := make(chan string, 10)
	errorCh := make(chan string, 10)
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	if _, err := exec.Build(ctx, spec, outputCh, errorCh); err != nil {
		t.Skipf("skipping docker test: docker functional check failed: %v", err)
	}

	return cli
}

func TestDockerExecutor_ImplementsInterface(t *testing.T) {
	var _ executor.Executor = (*executor.DockerExecutor)(nil)
}

func TestDockerExecutor_Build_SimpleEcho(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      1,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "echo hello world",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	_, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.NoError(t, err)

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	assert.Contains(t, output, "hello world")
}

func TestDockerExecutor_Build_MultiLineOutput(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      2,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "echo line1 && echo line2 && echo line3",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	_, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.NoError(t, err)

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	assert.Equal(t, []string{"==> Running /mnt/scripts/4_build.sh", "line1", "line2", "line3"}, output)
}

func TestDockerExecutor_Build_StderrOutput(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      3,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "echo stdout_line && echo stderr_line >&2",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	_, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.NoError(t, err)

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	var errOutput []string
	for line := range errorCh {
		errOutput = append(errOutput, line)
	}

	assert.Contains(t, output, "stdout_line")
	assert.Contains(t, errOutput, "stderr_line")
}

func TestDockerExecutor_Build_NonZeroExit(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      4,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "echo before_fail && exit 42",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	_, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "42")

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	assert.Contains(t, output, "before_fail")
}

func TestDockerExecutor_Build_ContextCancellation(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      5,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "echo started && sleep 120",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	var buildErr error
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, buildErr = exec.Build(ctx, spec, outputCh, errorCh)
	}()

	wg.Wait()

	// The build should have been cancelled or errored due to timeout.
	require.Error(t, buildErr)
}

func TestDockerExecutor_Build_StreamsOutputInRealTime(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	spec := executor.BuildSpec{
		TaskID:      6,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: "for i in 1 2 3 4 5; do echo line_$i; sleep 0.1; done",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	var wg sync.WaitGroup
	wg.Add(1)

	var output []string
	go func() {
		defer wg.Done()
		for line := range outputCh {
			output = append(output, line)
		}
	}()

	_, err := exec.Build(ctx, spec, outputCh, errorCh)
	// Build closes outputCh, which unblocks the range loop in the goroutine.
	wg.Wait()

	require.NoError(t, err)
	require.Len(t, output, 6)
	assert.Equal(t, "==> Running /mnt/scripts/4_build.sh", output[0])
	for i, line := range output[1:] {
		assert.True(t, strings.HasPrefix(line, "line_"), "unexpected line %d: %s", i+1, line)
	}
}

func TestDockerExecutor_Build_ExtractsEmbeddedAgentSource(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	setupChecks := strings.Join([]string{
		"test ! -e /tmp/realm-build/realm",
		"test -f \"$REALM_SOURCE_DIR/implants/.cargo/config.toml\"",
		"test -f \"$REALM_SOURCE_DIR/implants/imix/Cargo.toml\"",
		"test -f \"$REALM_SOURCE_DIR/bin/reflective_loader/Cargo.toml\"",
		"test -f \"$REALM_SOURCE_DIR/tavern/internal/c2/proto/c2.proto\"",
	}, " && ")

	spec := executor.BuildSpec{
		TaskID:      7,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		SetupScript: setupChecks,
		BuildScript: "echo docker_extracted_ok",
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	result, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.NoError(t, err)
	require.NotNil(t, result)
	assert.Equal(t, int64(0), result.ExitCode)

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	assert.Contains(t, output, "docker_extracted_ok")
}

func TestDockerExecutor_Build_AgentSourceWritableByNonRootUser(t *testing.T) {
	cli := skipIfNoDocker(t)
	exec := executor.NewDockerExecutor(cli)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Exercise both in-place mutation of staged files and copying into
	// /tmp/realm-build/realm as a non-root user (mirrors USER vscode in
	// spellshift/devcontainer:main).
	nonRootScript := strings.Join([]string{
		"su -s /bin/sh nobody -c 'mkdir -p /tmp/realm-build && rm -rf /tmp/realm-build/realm && cp -r \"$REALM_SOURCE_DIR\" /tmp/realm-build/realm && touch /tmp/realm-build/realm/implants/imix/install_scripts/staged.txt && touch \"$REALM_SOURCE_DIR/implants/imix/install_scripts/writable.txt\"'",
		"echo non_root_write_ok",
	}, " && ")

	spec := executor.BuildSpec{
		TaskID:      8,
		TargetOS:    "linux",
		BuildImage:  "alpine:latest",
		BuildScript: nonRootScript,
	}

	outputCh := make(chan string, 100)
	errorCh := make(chan string, 100)

	result, err := exec.Build(ctx, spec, outputCh, errorCh)
	require.NoError(t, err)
	require.NotNil(t, result)
	assert.Equal(t, int64(0), result.ExitCode)

	var output []string
	for line := range outputCh {
		output = append(output, line)
	}
	assert.Contains(t, output, "non_root_write_ok")
}
