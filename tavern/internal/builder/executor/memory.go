package executor

const (
	// DefaultMaxConcurrentBuilds is the default upper bound on simultaneous builds.
	DefaultMaxConcurrentBuilds = 4

	// DefaultMinBuildMemoryBytes is the default minimum RAM budget targeted per build.
	DefaultMinBuildMemoryBytes int64 = 4 << 30 // 4 GiB

	// MinHostReserveBytes is the minimum RAM kept free for the host OS, Docker
	// daemon, and builder process when host memory allows.
	MinHostReserveBytes int64 = 1 << 30 // 1 GiB

	// HostReservePercent is the percentage of host RAM reserved for the host OS,
	// Docker daemon, and builder process when larger than MinHostReserveBytes.
	HostReservePercent = 15

	// DefaultOomScoreAdj prioritizes build containers for OOM-killing ahead of
	// critical host daemons (dockerd, sshd, tavern builder).
	DefaultOomScoreAdj = 500

	// minDockerMemoryBytes is Docker's minimum supported container memory limit (6 MiB).
	minDockerMemoryBytes int64 = 6 << 20
)

// BuildMemoryBudget describes the derived build concurrency and per-container
// memory limit for a host with a given total memory.
type BuildMemoryBudget struct {
	MaxConcurrentBuilds int
	PerBuildMemoryBytes int64
	HostReserveBytes    int64
}

// ComputeBuildMemoryBudget derives safe build concurrency and a per-build
// memory limit from host RAM so concurrent builds cannot exhaust host memory:
//
//  1. Reserve max(MinHostReserveBytes, HostReservePercent% of totalMemBytes)
//     for the OS, Docker daemon, and builder process (capped at half of host
//     RAM on very small hosts so a single build still gets a positive budget).
//  2. Compute concurrency = clamp(floor(available / minBuildMemBytes), 1, maxConcurrency).
//  3. Cap each build container at available / concurrency.
//
// When totalMemBytes is non-positive (host memory unavailable), it falls back
// conservatively to a single concurrent build with no container memory cap.
func ComputeBuildMemoryBudget(totalMemBytes, minBuildMemBytes int64, maxConcurrency int) BuildMemoryBudget {
	if maxConcurrency < 1 {
		maxConcurrency = DefaultMaxConcurrentBuilds
	}
	if minBuildMemBytes <= 0 {
		minBuildMemBytes = DefaultMinBuildMemoryBytes
	}
	if totalMemBytes <= 0 {
		return BuildMemoryBudget{
			MaxConcurrentBuilds: 1,
		}
	}

	reserve := (totalMemBytes * HostReservePercent) / 100
	if reserve < MinHostReserveBytes {
		reserve = MinHostReserveBytes
	}
	if maxReserve := totalMemBytes / 2; reserve > maxReserve {
		reserve = maxReserve
	}

	available := totalMemBytes - reserve
	concurrency := int(available / minBuildMemBytes)
	if concurrency < 1 {
		concurrency = 1
	}
	if concurrency > maxConcurrency {
		concurrency = maxConcurrency
	}

	perBuild := available / int64(concurrency)
	if perBuild < minDockerMemoryBytes {
		perBuild = 0
	}

	return BuildMemoryBudget{
		MaxConcurrentBuilds: concurrency,
		PerBuildMemoryBytes: perBuild,
		HostReserveBytes:    reserve,
	}
}
