package executor

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/system"
	"github.com/docker/docker/client"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"
	"github.com/stretchr/testify/require"
)

const giB int64 = 1 << 30
const miB int64 = 1 << 20

func TestComputeBuildMemoryBudget(t *testing.T) {
	tests := []struct {
		name           string
		totalMem       int64
		minBuildMem    int64
		maxConcurrency int
		wantConc       int
		wantPerBuild   int64
		wantReserve    int64
	}{
		{
			name:           "4 GiB e2-medium drops to 1 build with 1 GiB reserve",
			totalMem:       4 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       1,
			wantPerBuild:   3 * giB,
			wantReserve:    1 * giB,
		},
		{
			name:           "8 GiB e2-standard-2 runs 1 build with 15 percent reserve",
			totalMem:       8 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       1,
			wantPerBuild:   8*giB - (8*giB*15)/100,
			wantReserve:    (8 * giB * 15) / 100,
		},
		{
			name:           "16 GiB e2-standard-4 runs 3 builds",
			totalMem:       16 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       3,
			wantPerBuild:   (16*giB - (16*giB*15)/100) / 3,
			wantReserve:    (16 * giB * 15) / 100,
		},
		{
			name:           "32 GiB e2-highmem-4 clamps to max concurrency 4",
			totalMem:       32 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       4,
			wantPerBuild:   (32*giB - (32*giB*15)/100) / 4,
			wantReserve:    (32 * giB * 15) / 100,
		},
		{
			name:           "custom max concurrency caps slots and gives each build more RAM",
			totalMem:       32 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 2,
			wantConc:       2,
			wantPerBuild:   (32*giB - (32*giB*15)/100) / 2,
			wantReserve:    (32 * giB * 15) / 100,
		},
		{
			name:           "custom min build memory lowers concurrency",
			totalMem:       16 * giB,
			minBuildMem:    6 * giB,
			maxConcurrency: 4,
			wantConc:       2,
			wantPerBuild:   (16*giB - (16*giB*15)/100) / 2,
			wantReserve:    (16 * giB * 15) / 100,
		},
		{
			name:           "2 GiB host reserves 1 GiB and gives 1 GiB to single build",
			totalMem:       2 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       1,
			wantPerBuild:   1 * giB,
			wantReserve:    1 * giB,
		},
		{
			name:           "1 GiB host caps reserve at half so build keeps positive budget",
			totalMem:       1 * giB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       1,
			wantPerBuild:   512 * miB,
			wantReserve:    512 * miB,
		},
		{
			name:           "impossibly tiny host omits invalid sub-6MiB docker memory limit",
			totalMem:       8 * miB,
			minBuildMem:    4 * giB,
			maxConcurrency: 4,
			wantConc:       1,
			wantPerBuild:   0,
			wantReserve:    4 * miB,
		},
		{
			name:           "zero host memory falls back safely to 1 build",
			totalMem:       0,
			minBuildMem:    0,
			maxConcurrency: 0,
			wantConc:       1,
			wantPerBuild:   0,
			wantReserve:    0,
		},
		{
			name:           "zero minBuildMem and maxConcurrency apply defaults",
			totalMem:       32 * giB,
			minBuildMem:    0,
			maxConcurrency: 0,
			wantConc:       DefaultMaxConcurrentBuilds,
			wantPerBuild:   (32*giB - (32*giB*15)/100) / int64(DefaultMaxConcurrentBuilds),
			wantReserve:    (32 * giB * 15) / 100,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ComputeBuildMemoryBudget(tt.totalMem, tt.minBuildMem, tt.maxConcurrency)
			require.Equal(t, tt.wantConc, got.MaxConcurrentBuilds)
			require.Equal(t, tt.wantPerBuild, got.PerBuildMemoryBytes)
			require.Equal(t, tt.wantReserve, got.HostReserveBytes)

			if tt.totalMem > 0 {
				require.LessOrEqual(t, int64(got.MaxConcurrentBuilds)*got.PerBuildMemoryBytes, tt.totalMem-got.HostReserveBytes)
				require.Greater(t, got.HostReserveBytes, int64(0))
			}
		})
	}
}

type fakeDockerClient struct {
	client.APIClient

	info      system.Info
	infoErr   error
	infoCalls int
	infoFn    func(call int) (system.Info, error)
	createErr []error
	created   []*container.HostConfig
	exitCode  int64
	oomKilled bool
}

func (f *fakeDockerClient) Info(ctx context.Context) (system.Info, error) {
	f.infoCalls++
	if f.infoFn != nil {
		return f.infoFn(f.infoCalls)
	}
	return f.info, f.infoErr
}

func (f *fakeDockerClient) ImagePull(ctx context.Context, refStr string, options image.PullOptions) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(nil)), nil
}

func (f *fakeDockerClient) ContainerCreate(ctx context.Context, config *container.Config, hostConfig *container.HostConfig, networkingConfig *network.NetworkingConfig, platform *ocispec.Platform, containerName string) (container.CreateResponse, error) {
	var copied *container.HostConfig
	if hostConfig != nil {
		hc := *hostConfig
		copied = &hc
	}
	f.created = append(f.created, copied)

	idx := len(f.created) - 1
	if idx < len(f.createErr) && f.createErr[idx] != nil {
		return container.CreateResponse{}, f.createErr[idx]
	}
	return container.CreateResponse{ID: "ctr-1"}, nil
}

func (f *fakeDockerClient) CopyToContainer(ctx context.Context, containerID, dstPath string, content io.Reader, options container.CopyToContainerOptions) error {
	_, _ = io.Copy(io.Discard, content)
	return nil
}

func (f *fakeDockerClient) ContainerStart(ctx context.Context, containerID string, options container.StartOptions) error {
	return nil
}

func (f *fakeDockerClient) ContainerLogs(ctx context.Context, containerID string, options container.LogsOptions) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(nil)), nil
}

func (f *fakeDockerClient) ContainerWait(ctx context.Context, containerID string, condition container.WaitCondition) (<-chan container.WaitResponse, <-chan error) {
	statusCh := make(chan container.WaitResponse, 1)
	errCh := make(chan error, 1)
	statusCh <- container.WaitResponse{StatusCode: f.exitCode}
	return statusCh, errCh
}

func (f *fakeDockerClient) ContainerInspect(ctx context.Context, containerID string) (container.InspectResponse, error) {
	return container.InspectResponse{
		ContainerJSONBase: &container.ContainerJSONBase{
			State: &container.State{OOMKilled: f.oomKilled},
		},
	}, nil
}

func (f *fakeDockerClient) ContainerRemove(ctx context.Context, containerID string, options container.RemoveOptions) error {
	return nil
}

func TestDockerExecutor_ConfigureMemoryBudget_AppliesContainerLimits(t *testing.T) {
	t.Run("with swap limit support", func(t *testing.T) {
		fake := &fakeDockerClient{
			info: system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true},
		}
		exec := NewDockerExecutor(fake)

		budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)
		require.Equal(t, 1, budget.MaxConcurrentBuilds)
		require.Equal(t, 3*giB, budget.PerBuildMemoryBytes)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		_, err := exec.Build(context.Background(), BuildSpec{TaskID: 1, BuildImage: "alpine:latest", BuildScript: "true"}, outCh, errCh)
		require.NoError(t, err)
		require.Len(t, fake.created, 1)
		require.NotNil(t, fake.created[0])
		require.Equal(t, 3*giB, fake.created[0].Resources.Memory)
		require.Equal(t, 3*giB, fake.created[0].Resources.MemorySwap)
		require.Equal(t, DefaultOomScoreAdj, fake.created[0].OomScoreAdj)
	})

	t.Run("without swap limit support omits MemorySwap", func(t *testing.T) {
		fake := &fakeDockerClient{
			info: system.Info{MemTotal: 16 * giB, MemoryLimit: true, SwapLimit: false},
		}
		exec := NewDockerExecutor(fake)

		budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)
		require.Equal(t, 3, budget.MaxConcurrentBuilds)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		_, err := exec.Build(context.Background(), BuildSpec{TaskID: 2, BuildImage: "alpine:latest", BuildScript: "true"}, outCh, errCh)
		require.NoError(t, err)
		require.Len(t, fake.created, 1)
		require.NotNil(t, fake.created[0])
		require.Equal(t, budget.PerBuildMemoryBytes, fake.created[0].Resources.Memory)
		require.Equal(t, int64(0), fake.created[0].Resources.MemorySwap)
		require.Equal(t, DefaultOomScoreAdj, fake.created[0].OomScoreAdj)
	})

	t.Run("memory limit unsupported falls back to 1 build without memory cap", func(t *testing.T) {
		fake := &fakeDockerClient{
			info: system.Info{MemTotal: 16 * giB, MemoryLimit: false, SwapLimit: true},
		}
		exec := NewDockerExecutor(fake)

		budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)
		require.Equal(t, 1, budget.MaxConcurrentBuilds)
		require.Equal(t, int64(0), budget.PerBuildMemoryBytes)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		_, err := exec.Build(context.Background(), BuildSpec{TaskID: 4, BuildImage: "alpine:latest", BuildScript: "true"}, outCh, errCh)
		require.NoError(t, err)
		require.Len(t, fake.created, 1)
		require.Equal(t, int64(0), fake.created[0].Resources.Memory)
		require.Equal(t, int64(0), fake.created[0].Resources.MemorySwap)
	})

	t.Run("transient docker info failure retries lazily before first build", func(t *testing.T) {
		fake := &fakeDockerClient{
			infoFn: func(call int) (system.Info, error) {
				if call == 1 {
					return system.Info{}, errors.New("daemon starting")
				}
				return system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true}, nil
			},
		}
		exec := NewDockerExecutor(fake)

		budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)
		require.Equal(t, 1, budget.MaxConcurrentBuilds)
		require.Equal(t, int64(0), budget.PerBuildMemoryBytes)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		_, err := exec.Build(context.Background(), BuildSpec{TaskID: 5, BuildImage: "alpine:latest", BuildScript: "true"}, outCh, errCh)
		require.NoError(t, err)
		require.Equal(t, 2, fake.infoCalls)
		require.Len(t, fake.created, 1)
		require.Equal(t, 3*giB, fake.created[0].Resources.Memory)
		require.Equal(t, 3*giB, fake.created[0].Resources.MemorySwap)
	})

	t.Run("docker info error falls back to 1 build and sets OomScoreAdj", func(t *testing.T) {
		fake := &fakeDockerClient{infoErr: errors.New("daemon unavailable")}
		exec := NewDockerExecutor(fake)

		budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)
		require.Equal(t, 1, budget.MaxConcurrentBuilds)
		require.Equal(t, int64(0), budget.PerBuildMemoryBytes)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		_, err := exec.Build(context.Background(), BuildSpec{TaskID: 3, BuildImage: "alpine:latest", BuildScript: "true"}, outCh, errCh)
		require.NoError(t, err)
		require.Len(t, fake.created, 1)
		require.NotNil(t, fake.created[0])
		require.Equal(t, int64(0), fake.created[0].Resources.Memory)
		require.Equal(t, DefaultOomScoreAdj, fake.created[0].OomScoreAdj)
	})
}

func TestDockerExecutor_Build_PreservesMemoryLimitOnCacheMountRetry(t *testing.T) {
	fake := &fakeDockerClient{
		info:      system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true},
		createErr: []error{errors.New("bind mount denied"), nil},
	}
	exec := NewDockerExecutor(fake)
	budget := exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)

	outCh := make(chan string, 4)
	errCh := make(chan string, 4)
	_, err := exec.Build(context.Background(), BuildSpec{
		TaskID:      10,
		BuildImage:  "alpine:latest",
		BuildScript: "true",
		CacheDir:    t.TempDir(),
	}, outCh, errCh)
	require.NoError(t, err)
	require.Len(t, fake.created, 2, "expected initial cached create + uncached retry")

	require.Len(t, fake.created[0].Mounts, 1)
	require.Equal(t, budget.PerBuildMemoryBytes, fake.created[0].Resources.Memory)
	require.Equal(t, budget.PerBuildMemoryBytes, fake.created[0].Resources.MemorySwap)
	require.Equal(t, DefaultOomScoreAdj, fake.created[0].OomScoreAdj)

	require.Empty(t, fake.created[1].Mounts)
	require.Equal(t, budget.PerBuildMemoryBytes, fake.created[1].Resources.Memory)
	require.Equal(t, budget.PerBuildMemoryBytes, fake.created[1].Resources.MemorySwap)
	require.Equal(t, DefaultOomScoreAdj, fake.created[1].OomScoreAdj)
}

func TestDockerExecutor_Build_DoesNotRetryCreateErrorWithoutCacheMount(t *testing.T) {
	fake := &fakeDockerClient{
		info:      system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true},
		createErr: []error{errors.New("invalid memory limit")},
	}
	exec := NewDockerExecutor(fake)
	exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)

	outCh := make(chan string, 4)
	errCh := make(chan string, 4)
	_, err := exec.Build(context.Background(), BuildSpec{
		TaskID:      11,
		BuildImage:  "alpine:latest",
		BuildScript: "true",
	}, outCh, errCh)
	require.ErrorContains(t, err, "invalid memory limit")
	require.Len(t, fake.created, 1)
}

func TestDockerExecutor_Build_ReportsOOMKilled(t *testing.T) {
	t.Run("OOMKilled true surfaces limit in error", func(t *testing.T) {
		fake := &fakeDockerClient{
			info:      system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true},
			exitCode:  137,
			oomKilled: true,
		}
		exec := NewDockerExecutor(fake)
		exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		res, err := exec.Build(context.Background(), BuildSpec{
			TaskID:      12,
			BuildImage:  "alpine:latest",
			BuildScript: "true",
		}, outCh, errCh)
		require.NotNil(t, res)
		require.Equal(t, int64(137), res.ExitCode)
		require.ErrorContains(t, err, "container killed by OOM limit (3072 MiB; exit status 137)")
	})

	t.Run("OOMKilled false returns standard exit code error", func(t *testing.T) {
		fake := &fakeDockerClient{
			info:      system.Info{MemTotal: 4 * giB, MemoryLimit: true, SwapLimit: true},
			exitCode:  137,
			oomKilled: false,
		}
		exec := NewDockerExecutor(fake)
		exec.ConfigureMemoryBudget(context.Background(), DefaultMinBuildMemoryBytes, DefaultMaxConcurrentBuilds)

		outCh := make(chan string, 4)
		errCh := make(chan string, 4)
		res, err := exec.Build(context.Background(), BuildSpec{
			TaskID:      13,
			BuildImage:  "alpine:latest",
			BuildScript: "true",
		}, outCh, errCh)
		require.NotNil(t, res)
		require.Equal(t, int64(137), res.ExitCode)
		require.EqualError(t, err, "container exited with status 137")
	})
}
