package executor

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/docker/docker/api/types/mount"
	"github.com/stretchr/testify/require"
)

func TestCacheKeyFor_StablePerToolchain(t *testing.T) {
	base := BuildSpec{
		BuildImage:  "spellshift/devcontainer:main",
		TargetOS:    "linux",
		BuildScript: "cargo build --release",
	}
	require.Equal(t, cacheKeyFor(base), cacheKeyFor(base),
		"identical recipes must produce the same cache key")

	require.Len(t, cacheKeyFor(base), 16, "key must be a 16-char hex string")
}

func TestCacheKeyFor_DiffersOnInputs(t *testing.T) {
	base := BuildSpec{
		BuildImage:  "spellshift/devcontainer:main",
		TargetOS:    "linux",
		BuildScript: "cargo build --release",
	}

	require.NotEqual(t, cacheKeyFor(base), cacheKeyFor(BuildSpec{
		BuildImage:  "rust:latest",
		TargetOS:    "linux",
		BuildScript: "cargo build --release",
	}), "different build image must change the key")

	require.NotEqual(t, cacheKeyFor(base), cacheKeyFor(BuildSpec{
		BuildImage:  "spellshift/devcontainer:main",
		TargetOS:    "windows",
		BuildScript: "cargo build --release",
	}), "different target OS must change the key")

	require.Equal(t, cacheKeyFor(base), cacheKeyFor(BuildSpec{
		BuildImage:     "spellshift/devcontainer:main",
		TargetOS:       "linux",
		BuildScript:    "cargo build --release --features extra",
		PreBuildScript: "echo hi",
	}), "recipe differences share Cargo's cache and file locks")
}

func TestRemapArtifactPath(t *testing.T) {
	// Default-derived path points at the workspace target dir; with
	// CARGO_TARGET_DIR set, cargo redirects output into the cache volume.
	got := remapArtifactPath(
		"/tmp/realm-build/realm/implants/target/x86_64-unknown-linux-musl/release/imix",
		"/realm-cache/target/abc123",
	)
	require.Equal(t, "/realm-cache/target/abc123/x86_64-unknown-linux-musl/release/imix", got)

	// A user-overridden path that doesn't look default-derived is returned as-is.
	require.Equal(t, "/opt/custom/imix",
		remapArtifactPath("/opt/custom/imix", "/realm-cache/target/abc123"))

	// Saved tasks from before stable recipe paths still need artifact extraction.
	require.Equal(t, "/realm-cache/target/abc123/x86_64-unknown-linux-musl/release/imix",
		remapArtifactPath("/tmp/realm-build-01234567-89ab-cdef-0123-456789abcdef/realm/implants/target/x86_64-unknown-linux-musl/release/imix", "/realm-cache/target/abc123"))
	require.Equal(t, "/tmp/realm-build-custom/realm/implants/target/release/imix",
		remapArtifactPath("/tmp/realm-build-custom/realm/implants/target/release/imix", "/realm-cache/target/abc123"))

	// Empty artifact path is returned unchanged.
	require.Equal(t, "", remapArtifactPath("", "/realm-cache/target/abc123"))
}

func TestCachedArtifactSpecKeepsScriptAndExtractionPathsEqual(t *testing.T) {
	spec := BuildSpec{
		ArtifactPath: "/tmp/realm-build/realm/implants/target/x86_64-unknown-linux-musl/release/imix",
		Env:          []string{"IMIX_CONFIG=example", "ARTIFACT_PATH=/tmp/realm-build/realm/implants/target/x86_64-unknown-linux-musl/release/imix"},
	}
	got := cachedArtifactSpec(spec, "/realm-cache/target/shared")
	require.Equal(t, "/realm-cache/target/shared/x86_64-unknown-linux-musl/release/imix", got.ArtifactPath)
	require.Equal(t, "ARTIFACT_PATH="+got.ArtifactPath, got.Env[1])
	require.Equal(t, "ARTIFACT_PATH="+spec.ArtifactPath, spec.Env[1], "the task spec must not be mutated")
}

func TestPrepareCacheDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "cache")
	require.NoError(t, prepareCacheDir(dir, "key"))
	for _, path := range []string{"cargo", "target/key"} {
		info, err := os.Stat(filepath.Join(dir, path))
		require.NoError(t, err)
		require.Equal(t, os.FileMode(0o777), info.Mode().Perm(), path)
	}
	require.NoError(t, prepareCacheDir(dir, "key"))
	require.Error(t, prepareCacheDir("relative", "key"))
	file := filepath.Join(t.TempDir(), "file")
	require.NoError(t, os.WriteFile(file, nil, 0o600))
	require.Error(t, prepareCacheDir(file, "key"))
}

func TestPrepareBuildCache(t *testing.T) {
	spec := BuildSpec{
		CacheDir:     filepath.Join(t.TempDir(), "cache"),
		BuildImage:   "builder:latest",
		TargetOS:     "linux",
		ArtifactPath: "/tmp/realm-build/realm/implants/target/release/imix",
	}
	hostConfig, env, cached, err := prepareBuildCache(spec)
	require.NoError(t, err)
	require.Equal(t, []mount.Mount{{Type: mount.TypeBind, Source: spec.CacheDir, Target: DefaultCachePath}}, hostConfig.Mounts)
	require.Contains(t, env, "CARGO_HOME=/realm-cache/cargo")
	require.Contains(t, env, "CARGO_TARGET_DIR=/realm-cache/target/"+cacheKeyFor(spec))
	require.Equal(t, "/realm-cache/target/"+cacheKeyFor(spec)+"/release/imix", cached.ArtifactPath)

	spec.CacheDir = ""
	hostConfig, env, cached, err = prepareBuildCache(spec)
	require.NoError(t, err)
	require.Nil(t, hostConfig)
	require.Empty(t, env)
	require.Equal(t, spec, cached)
}

func TestPrepareBuildCacheForImage(t *testing.T) {
	spec := BuildSpec{
		CacheDir:     filepath.Join(t.TempDir(), "cache"),
		BuildImage:   "builder:latest",
		TargetOS:     "linux",
		ArtifactPath: "/tmp/realm-build/realm/implants/target/release/imix",
		Env:          []string{"ARTIFACT_PATH=/tmp/realm-build/realm/implants/target/release/imix", "CARGO_HOME=/custom/cargo"},
	}

	// Arch-scoped label (devcontainer multi-arch pattern) uses image-native cache on amd64.
	multiArchLabels := map[string]string{
		prewarmedTargetDirLabel + ".amd64": " /opt/realm-cache/target ",
		prewarmedTargetDirLabel + ".arm64": "noop",
	}
	host, env, got, err := prepareBuildCacheForImage(spec, multiArchLabels, "amd64")
	require.NoError(t, err)
	require.Nil(t, host)
	require.Equal(t, []string{"CARGO_TARGET_DIR=/opt/realm-cache/target"}, env)
	require.Equal(t, "/opt/realm-cache/target/release/imix", got.ArtifactPath)
	require.Equal(t, "ARTIFACT_PATH="+got.ArtifactPath, got.Env[0])
	require.Equal(t, "CARGO_HOME=/custom/cargo", got.Env[1])
	require.Equal(t, "ARTIFACT_PATH="+spec.ArtifactPath, spec.Env[0])
	_, statErr := os.Stat(spec.CacheDir)
	require.True(t, os.IsNotExist(statErr), "image cache must not create a host cache")

	// Single-arch custom image using unscoped label still works.
	host, env, got, err = prepareBuildCacheForImage(spec, map[string]string{prewarmedTargetDirLabel: "/opt/custom-target"}, "amd64")
	require.NoError(t, err)
	require.Nil(t, host)
	require.Equal(t, []string{"CARGO_TARGET_DIR=/opt/custom-target"}, env)
	require.Equal(t, "/opt/custom-target/release/imix", got.ArtifactPath)

	// arm64 "noop", missing, empty, or relative labels fall back to host cache.
	for _, tc := range []struct {
		labels map[string]string
		arch   string
	}{
		{labels: multiArchLabels, arch: "arm64"},
		{labels: nil, arch: "amd64"},
		{labels: map[string]string{prewarmedTargetDirLabel: ""}, arch: "amd64"},
		{labels: map[string]string{prewarmedTargetDirLabel: "noop"}, arch: "amd64"},
		{labels: map[string]string{prewarmedTargetDirLabel: "relative/target"}, arch: "amd64"},
	} {
		host, env, got, err = prepareBuildCacheForImage(spec, tc.labels, tc.arch)
		require.NoError(t, err)
		require.NotNil(t, host)
		require.Equal(t, spec.CacheDir, host.Mounts[0].Source)
		require.Contains(t, env, "CARGO_HOME=/realm-cache/cargo")
		require.Equal(t, "/realm-cache/target/"+cacheKeyFor(spec)+"/release/imix", got.ArtifactPath)
	}
}

func tomeArchive(t *testing.T, files map[string]string) []byte {
	t.Helper()

	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gw)
	for name, body := range files {
		require.NoError(t, tw.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(body))}))
		_, err := tw.Write([]byte(body))
		require.NoError(t, err)
	}
	require.NoError(t, tw.Close())
	require.NoError(t, gw.Close())
	return buf.Bytes()
}

func prepareTomeDir(t *testing.T, files map[string]string, params string) string {
	t.Helper()

	dir, err := prepareMountDir(BuildSpec{Tomes: []TomeData{{ID: 7, Contents: tomeArchive(t, files), Params: params}}})
	t.Cleanup(func() { os.RemoveAll(dir) })
	require.NoError(t, err)
	return filepath.Join(dir, "tomes", "7")
}

func prepareTome(t *testing.T, mainSrc, params string) string {
	t.Helper()

	out, err := os.ReadFile(filepath.Join(prepareTomeDir(t, map[string]string{"main.eldritch": mainSrc}, params), "main.eldritch"))
	require.NoError(t, err)
	return string(out)
}

func TestPrepareMountDir_PrependsInputParams(t *testing.T) {
	params := `{"b":"say \"hi\" \\ back","a":"line1\nline2\ttab\r","u":"héllo 世界 😀 <&>","c":"\u0001\u007f","d":"nul\u0000end","e":"trail\\","k\"ey\\\n":"v"}`
	fixture, err := os.ReadFile(filepath.Join("testdata", "input_params_prelude.eldritch"))
	require.NoError(t, err)

	tomeDir := prepareTomeDir(t, map[string]string{"main.eldritch": "print(input_params)"}, params)

	got, err := os.ReadFile(filepath.Join(tomeDir, "main.eldritch"))
	require.NoError(t, err)
	require.Equal(t, string(fixture)+"print(input_params)", string(got))

	written, err := os.ReadFile(filepath.Join(tomeDir, "params.json"))
	require.NoError(t, err)
	require.Equal(t, params, string(written))
}

func TestPrepareMountDir_MissingMainWithParamsIsNoop(t *testing.T) {
	tomeDir := prepareTomeDir(t, map[string]string{"other.txt": "x"}, `{"a":"b"}`)

	_, err := os.Stat(filepath.Join(tomeDir, "main.eldritch"))
	require.True(t, os.IsNotExist(err))
	written, err := os.ReadFile(filepath.Join(tomeDir, "params.json"))
	require.NoError(t, err)
	require.Equal(t, `{"a":"b"}`, string(written))
}

func TestPrepareMountDir_EmptyParamsLeaveMainUntouched(t *testing.T) {
	src := "print('x')\n"
	for _, params := range []string{"", "{}", "not json", `{"a":1}`} {
		require.Equal(t, src, prepareTome(t, src, params), "params=%q", params)
	}
}

func TestTarDirectory_WidensPermissionsAndNormalizesPaths(t *testing.T) {
	dir := t.TempDir()
	subDir := filepath.Join(dir, "realm-src", "implants")
	require.NoError(t, os.MkdirAll(subDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(subDir, "Cargo.toml"), []byte("[workspace]\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(subDir, "build.sh"), []byte("#!/bin/sh\n"), 0o755))

	buf, err := tarDirectory(dir)
	require.NoError(t, err)

	got := map[string]*tar.Header{}
	tr := tar.NewReader(buf)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		require.NoError(t, err)
		got[hdr.Name] = hdr
	}

	require.Contains(t, got, "realm-src")
	require.Equal(t, int64(0o777), got["realm-src"].Mode&0o777)
	require.Equal(t, 0, got["realm-src"].Uid)
	require.Equal(t, 0, got["realm-src"].Gid)

	require.Contains(t, got, "realm-src/implants")
	require.Equal(t, int64(0o777), got["realm-src/implants"].Mode&0o777)

	require.Contains(t, got, "realm-src/implants/Cargo.toml")
	require.Equal(t, int64(0o666), got["realm-src/implants/Cargo.toml"].Mode&0o777)
	require.Equal(t, 0, got["realm-src/implants/Cargo.toml"].Uid)

	require.Contains(t, got, "realm-src/implants/build.sh")
	require.Equal(t, int64(0o777), got["realm-src/implants/build.sh"].Mode&0o777)
}
