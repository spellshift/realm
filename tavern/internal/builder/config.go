package builder

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"realm.pub/tavern/internal/builder/executor"
)

// DefaultPollInterval is the builder polling interval in seconds.
const DefaultPollInterval = 5

// MaxPollInterval is the largest poll_interval (in seconds) ParseConfig accepts.
const MaxPollInterval = 86400

// DefaultMaxConcurrentBuilds is the default upper bound on concurrent builds.
const DefaultMaxConcurrentBuilds = executor.DefaultMaxConcurrentBuilds

// DefaultMinBuildMemoryMB is the default minimum RAM budget per build in MiB.
const DefaultMinBuildMemoryMB = int(executor.DefaultMinBuildMemoryBytes / (1 << 20))

// MinBuildMemoryMBFloor is the smallest explicit min_build_memory_mb allowed.
const MinBuildMemoryMBFloor = 64

// MaxMinBuildMemoryMB is the largest min_build_memory_mb allowed (16 TiB in MiB),
// preventing int64 overflow when converting MiB to bytes.
const MaxMinBuildMemoryMB = 1 << 24

// MaxStaleAge is the longest a builder can go without checking in and still be
// considered healthy, even at MaxPollInterval. Callers that need to bound a
// freshness query at the database layer (before BuilderHealthy's per-builder
// check, which needs each builder's own interval) can use this as a
// conservative upper bound.
const MaxStaleAge = 3 * MaxPollInterval * time.Second

// BuilderHealthy reports whether a builder has polled within three polling intervals.
func BuilderHealthy(lastSeen time.Time, interval int, now time.Time) bool {
	return interval > 0 && interval <= MaxPollInterval && !lastSeen.Before(now.Add(-3*time.Duration(interval)*time.Second))
}

// Config represents the YAML configuration for a builder.
type Config struct {
	PollInterval     int      `yaml:"poll_interval"`
	SupportedTargets []string `yaml:"supported_targets"`
	IdentityFile     string   `yaml:"identity_file"`
	Upstream         string   `yaml:"upstream"`
	Executor         string   `yaml:"executor"`

	// CacheDir is a host directory shared with Docker and bind-mounted into builds.
	// An empty value disables caching.
	CacheDir string `yaml:"cache_dir"`

	// MaxConcurrentBuilds caps how many builds may run simultaneously. Zero uses
	// DefaultMaxConcurrentBuilds. With the Docker executor, effective concurrency
	// may be reduced further based on host RAM and MinBuildMemoryMB.
	MaxConcurrentBuilds int `yaml:"max_concurrent_builds,omitempty"`

	// MinBuildMemoryMB is the minimum RAM budget (in MiB) targeted per build when
	// deriving concurrency from host memory. Zero uses DefaultMinBuildMemoryMB.
	MinBuildMemoryMB int `yaml:"min_build_memory_mb,omitempty"`
}

func (cfg *Config) effectiveMaxConcurrentBuilds() int {
	if cfg.MaxConcurrentBuilds <= 0 {
		return DefaultMaxConcurrentBuilds
	}
	return cfg.MaxConcurrentBuilds
}

func (cfg *Config) effectiveMinBuildMemoryBytes() int64 {
	if cfg.MinBuildMemoryMB <= 0 || cfg.MinBuildMemoryMB > MaxMinBuildMemoryMB {
		return executor.DefaultMinBuildMemoryBytes
	}
	return int64(cfg.MinBuildMemoryMB) << 20
}

func defaultCacheDir() string {
	base, err := os.UserCacheDir()
	if err != nil {
		base = os.TempDir()
	}
	return filepath.Join(base, "realm", "builder")
}

// DefaultConfig returns the settings used when no builder configuration is provided.
func DefaultConfig() *Config {
	return &Config{
		PollInterval:     DefaultPollInterval,
		SupportedTargets: []string{"linux", "windows"},
		IdentityFile:     "builder.identity",
		Upstream:         "http://127.0.0.1:8000",
		Executor:         "docker",
		CacheDir:         defaultCacheDir(),
	}
}

// ParseConfig reads and parses a builder YAML configuration file.
func ParseConfig(path string) (*Config, error) {
	return parseConfig(path, nil)
}

// ParseConfigWithExecutor reads a builder YAML file with a CLI executor override.
func ParseConfigWithExecutor(path, executor string) (*Config, error) {
	return parseConfig(path, &executor)
}

func parseConfig(path string, executor *string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("failed to read config file %q: %w", path, err)
	}
	cfg, err := parseConfigBytes(data, executor)
	if err != nil {
		return nil, err
	}
	if !filepath.IsAbs(cfg.IdentityFile) {
		cfg.IdentityFile = filepath.Join(filepath.Dir(path), cfg.IdentityFile)
	}
	return cfg, nil
}

// ParseConfigBytes parses builder YAML configuration from bytes.
func ParseConfigBytes(data []byte) (*Config, error) {
	return parseConfigBytes(data, nil)
}

func parseConfigBytes(data []byte, executor *string) (*Config, error) {
	if executor != nil && *executor != "docker" && *executor != "local" {
		return nil, fmt.Errorf("unsupported executor %q, must be one of: docker, local", *executor)
	}
	var fields map[string]interface{}
	if err := yaml.Unmarshal(data, &fields); err != nil {
		return nil, fmt.Errorf("failed to parse config: %w", err)
	}
	for name := range fields {
		switch name {
		case "identity_file", "supported_targets", "upstream", "executor", "poll_interval", "cache_dir", "max_concurrent_builds", "min_build_memory_mb":
		default:
			return nil, fmt.Errorf("unknown builder config field %q", name)
		}
	}
	for _, name := range []string{"identity_file", "supported_targets", "upstream", "poll_interval", "cache_dir", "max_concurrent_builds", "min_build_memory_mb"} {
		if value, present := fields[name]; present && value == nil {
			return nil, fmt.Errorf("%s must not be null", name)
		}
	}
	if executor == nil {
		if value, present := fields["executor"]; present && value == nil {
			return nil, fmt.Errorf("executor must not be null")
		}
		if fields["executor"] == "" {
			return nil, fmt.Errorf("unsupported executor %q, must be one of: docker, local", "")
		}
	}
	cfg := DefaultConfig()
	if err := yaml.Unmarshal(data, cfg); err != nil {
		return nil, fmt.Errorf("failed to parse config: %w", err)
	}
	if executor != nil {
		cfg.Executor = *executor
	}
	if _, present := fields["max_concurrent_builds"]; present && cfg.MaxConcurrentBuilds < 1 {
		return nil, fmt.Errorf("max_concurrent_builds must be at least 1")
	}
	if _, present := fields["min_build_memory_mb"]; present && (cfg.MinBuildMemoryMB < MinBuildMemoryMBFloor || cfg.MinBuildMemoryMB > MaxMinBuildMemoryMB) {
		return nil, fmt.Errorf("min_build_memory_mb must be between %d and %d", MinBuildMemoryMBFloor, MaxMinBuildMemoryMB)
	}

	if err := cfg.validate(); err != nil {
		return nil, err
	}

	return cfg, nil
}

func (cfg *Config) validate() error {
	if cfg.PollInterval < 1 || cfg.PollInterval > 86400 {
		return fmt.Errorf("poll_interval must be between 1 and 86400 seconds")
	}
	if cfg.IdentityFile == "" {
		return fmt.Errorf("config must specify identity_file")
	}
	if len(cfg.SupportedTargets) == 0 {
		return fmt.Errorf("config must specify at least one supported_target")
	}
	for _, target := range cfg.SupportedTargets {
		switch target {
		case "macos", "linux", "windows":
			// valid
		default:
			return fmt.Errorf("unsupported target %q, must be one of: macos, linux, windows", target)
		}
	}
	if cfg.Upstream == "" {
		return fmt.Errorf("config must specify an upstream server address")
	}
	if err := validateUpstream(cfg.Upstream); err != nil {
		return err
	}
	if cfg.Executor == "" {
		cfg.Executor = "docker"
	}
	switch cfg.Executor {
	case "docker", "local":
		// valid
	default:
		return fmt.Errorf("unsupported executor %q, must be one of: docker, local", cfg.Executor)
	}
	if cfg.CacheDir != "" && !filepath.IsAbs(cfg.CacheDir) {
		return fmt.Errorf("cache_dir must be an absolute path")
	}
	if cfg.MaxConcurrentBuilds < 0 {
		return fmt.Errorf("max_concurrent_builds must be at least 1")
	}
	if cfg.MinBuildMemoryMB < 0 || (cfg.MinBuildMemoryMB > 0 && (cfg.MinBuildMemoryMB < MinBuildMemoryMBFloor || cfg.MinBuildMemoryMB > MaxMinBuildMemoryMB)) {
		return fmt.Errorf("min_build_memory_mb must be between %d and %d", MinBuildMemoryMBFloor, MaxMinBuildMemoryMB)
	}
	return nil
}

// Validate exposes validate for callers outside this package, such as the
// enrollment handler that validates builder-supplied settings before
// consuming an enrollment token.
func (cfg *Config) Validate() error { return cfg.validate() }

// validateUpstream checks that upstream is an http or https URL with a host.
func validateUpstream(upstream string) error {
	u, err := url.Parse(upstream)
	if err != nil {
		return fmt.Errorf("invalid upstream server address %q: %w", upstream, err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("upstream server address %q must use http or https", upstream)
	}
	if u.Host == "" {
		return fmt.Errorf("upstream server address %q must include a host", upstream)
	}
	if u.RawQuery != "" || u.ForceQuery {
		return fmt.Errorf("upstream server address %q must not include a query", upstream)
	}
	if strings.Contains(upstream, "#") {
		return fmt.Errorf("upstream server address %q must not include a fragment", upstream)
	}
	return nil
}
