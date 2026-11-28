package builder_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/builder"
)

func writeTestConfig(t *testing.T, dir string, body string) string {
	t.Helper()
	path := filepath.Join(dir, "builder.yaml")
	require.NoError(t, os.WriteFile(path, []byte(body), 0600))
	return path
}

func TestParseConfig_ResolvesIdentityFileRelativeToConfigDir(t *testing.T) {
	dir := t.TempDir()
	path := writeTestConfig(t, dir, "supported_targets: [linux]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\n")

	cfg, err := builder.ParseConfig(path)
	require.NoError(t, err)
	require.Equal(t, filepath.Join(dir, "builder.identity"), cfg.IdentityFile)
}

func TestParseConfig_AbsoluteIdentityFileUnchanged(t *testing.T) {
	dir := t.TempDir()
	abs := filepath.Join(t.TempDir(), "builder.identity")
	path := writeTestConfig(t, dir, "supported_targets: [linux]\nidentity_file: "+abs+"\nupstream: http://127.0.0.1:8000\n")

	cfg, err := builder.ParseConfig(path)
	require.NoError(t, err)
	require.Equal(t, abs, cfg.IdentityFile)
}

func TestParseConfigBytes_DefaultsAndPartialOverrides(t *testing.T) {
	cfg, err := builder.ParseConfigBytes(nil)
	require.NoError(t, err)
	require.Equal(t, &builder.Config{
		PollInterval: 5, SupportedTargets: []string{"linux", "windows"},
		IdentityFile: "builder.identity", Upstream: "http://127.0.0.1:8000", Executor: "docker",
		CacheDir: builder.DefaultConfig().CacheDir,
	}, cfg)
	require.True(t, filepath.IsAbs(cfg.CacheDir))

	cfg, err = builder.ParseConfigBytes([]byte("upstream: https://tavern.example.com\npoll_interval: 10\n"))
	require.NoError(t, err)
	require.Equal(t, "https://tavern.example.com", cfg.Upstream)
	require.Equal(t, 10, cfg.PollInterval)
	require.Equal(t, []string{"linux", "windows"}, cfg.SupportedTargets)

	cfg, err = builder.ParseConfigBytes([]byte("cache_dir: ''\n"))
	require.NoError(t, err)
	require.Empty(t, cfg.CacheDir)
}

func TestParseConfigBytes_RejectsExplicitInvalidFields(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{"identity file", "identity_file: ''\n", "identity_file"},
		{"supported targets", "supported_targets: []\n", "supported_target"},
		{"upstream", "upstream: ''\n", "upstream"},
		{"executor", "executor: ''\n", "executor"},
		{"cache dir", "cache_dir: relative/path\n", "cache_dir must be an absolute path"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := builder.ParseConfigBytes([]byte(tt.body))
			require.ErrorContains(t, err, tt.want)
		})
	}
}

func TestParseConfigBytes_RejectsUnsupportedTarget(t *testing.T) {
	_, err := builder.ParseConfigBytes([]byte("supported_targets: [plan9]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\n"))
	require.ErrorContains(t, err, "unsupported target")
}

func TestParseConfigBytes_RejectsPollIntervalOutOfRange(t *testing.T) {
	_, err := builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\npoll_interval: 0\n"))
	require.ErrorContains(t, err, "poll_interval")

	_, err = builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\npoll_interval: 999999\n"))
	require.ErrorContains(t, err, "poll_interval")
}

func TestParseConfigBytes_DefaultsAndRejectsUnsupportedExecutor(t *testing.T) {
	cfg, err := builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\n"))
	require.NoError(t, err)
	require.Equal(t, "docker", cfg.Executor)
	require.Equal(t, builder.DefaultPollInterval, cfg.PollInterval)

	_, err = builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: builder.identity\nupstream: http://127.0.0.1:8000\nexecutor: unsupported\n"))
	require.ErrorContains(t, err, "unsupported executor")
}

func TestParseConfigWithExecutor_ValidatesEffectiveConfig(t *testing.T) {
	dir := t.TempDir()
	path := writeTestConfig(t, dir, "executor: unsupported\nidentity_file: custom.identity\n")
	_, err := builder.ParseConfig(path)
	require.ErrorContains(t, err, "unsupported executor")

	cfg, err := builder.ParseConfigWithExecutor(path, "docker")
	require.NoError(t, err)
	require.Equal(t, "docker", cfg.Executor)
	require.Equal(t, filepath.Join(dir, "custom.identity"), cfg.IdentityFile)

	_, err = builder.ParseConfigWithExecutor(path, "")
	require.ErrorContains(t, err, "unsupported executor")
}

func TestParseConfig_RejectsUnknownFields(t *testing.T) {
	path := writeTestConfig(t, t.TempDir(), "upsteam: https://tavern.example.com\nexecutor: unsupported\n")
	_, err := builder.ParseConfig(path)
	require.ErrorContains(t, err, `unknown builder config field "upsteam"`)
	_, err = builder.ParseConfigWithExecutor(path, "docker")
	require.ErrorContains(t, err, `unknown builder config field "upsteam"`)

	_, err = builder.ParseConfigBytes([]byte("upsteam: https://tavern.example.com\n"))
	require.ErrorContains(t, err, `unknown builder config field "upsteam"`)
}

func TestParseConfigBytes_ValidatesUpstreamURL(t *testing.T) {
	for _, upstream := range []string{"tavern:8000", "ftp://tavern.example.com", "http://", "https:///path", "127.0.0.1:8000"} {
		_, err := builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: id\nupstream: " + upstream + "\n"))
		require.Error(t, err, upstream)
	}
	for _, upstream := range []string{"http://127.0.0.1:8000", "https://tavern.example.com", "https://tavern.example.com/realm"} {
		_, err := builder.ParseConfigBytes([]byte("supported_targets: [linux]\nidentity_file: id\nupstream: " + upstream + "\n"))
		require.NoError(t, err, upstream)
	}
}

func TestParseConfigBytes_RejectsUpstreamQueryAndFragment(t *testing.T) {
	tests := []struct {
		upstream string
		want     string
	}{
		{"https://tavern.example.com/realm?token=abc", "query"},
		{"https://tavern.example.com/realm?", "query"},
		{"https://tavern.example.com/realm#section", "fragment"},
		{"https://tavern.example.com/realm#", "fragment"},
	}
	for _, tt := range tests {
		t.Run(tt.upstream, func(t *testing.T) {
			_, err := builder.ParseConfigBytes([]byte("upstream: '" + tt.upstream + "'\n"))
			require.ErrorContains(t, err, tt.want)
		})
	}
}

func TestParseConfigBytes_ConcurrencyAndMemorySettings(t *testing.T) {
	cfg, err := builder.ParseConfigBytes([]byte("max_concurrent_builds: 2\nmin_build_memory_mb: 6144\n"))
	require.NoError(t, err)
	require.Equal(t, 2, cfg.MaxConcurrentBuilds)
	require.Equal(t, 6144, cfg.MinBuildMemoryMB)

	tests := []struct {
		name string
		body string
		want string
	}{
		{"zero concurrency", "max_concurrent_builds: 0\n", "max_concurrent_builds"},
		{"negative concurrency", "max_concurrent_builds: -1\n", "max_concurrent_builds"},
		{"null concurrency", "max_concurrent_builds: null\n", "max_concurrent_builds must not be null"},
		{"zero min memory", "min_build_memory_mb: 0\n", "min_build_memory_mb"},
		{"too small min memory", "min_build_memory_mb: 32\n", "min_build_memory_mb"},
		{"above max min memory", "min_build_memory_mb: 16777217\n", "min_build_memory_mb"},
		{"shift overflow min memory", "min_build_memory_mb: 17592186044417\n", "min_build_memory_mb"},
		{"null min memory", "min_build_memory_mb: null\n", "min_build_memory_mb must not be null"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := builder.ParseConfigBytes([]byte(tt.body))
			require.ErrorContains(t, err, tt.want)
		})
	}
}
