package realm

import (
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestExtractAgentSource_WritesEmbeddedTree(t *testing.T) {
	dstDir := filepath.Join(t.TempDir(), "realm")
	require.NoError(t, ExtractAgentSource(dstDir))

	for _, p := range []string{
		"implants/Cargo.toml",
		"implants/rust-toolchain",
		"implants/rustfmt.toml",
		"implants/.cargo/config.toml",
		"implants/.config/nextest.toml",
		"implants/imix/Cargo.toml",
		"implants/imix/Cargo.lock",
		"implants/golem/Cargo.toml",
		"bin/reflective_loader/Cargo.toml",
		"tavern/internal/c2/proto/c2.proto",
		"tavern/portals/proto/portal.proto",
		"tavern/internal/www/src/assets/eldritch-docs.json",
	} {
		assert.FileExists(t, filepath.Join(dstDir, filepath.FromSlash(p)))
	}

	for _, p := range []string{
		"bin/create_file_dll",
		"bin/embedded_files_test",
	} {
		_, err := os.Stat(filepath.Join(dstDir, filepath.FromSlash(p)))
		assert.True(t, os.IsNotExist(err), "expected %s to be excluded from the embed", p)
	}
}

func TestExtractFS_SkipsTargetDirsButKeepsTargetFiles(t *testing.T) {
	fsys := fstest.MapFS{
		"implants/Cargo.toml":                      &fstest.MapFile{Data: []byte("[workspace]")},
		"implants/target/debug/imix":               &fstest.MapFile{Data: []byte("huge-binary")},
		"bin/reflective_loader/target/release/out": &fstest.MapFile{Data: []byte("loader-artifact")},
		"implants/imix/src/target.rs":              &fstest.MapFile{Data: []byte("// keep me")},
		"implants/imix/src/target_info.rs":         &fstest.MapFile{Data: []byte("// keep me too")},
	}

	dstDir := filepath.Join(t.TempDir(), "out")
	require.NoError(t, extractFS(fsys, dstDir))

	assert.FileExists(t, filepath.Join(dstDir, "implants", "Cargo.toml"))
	assert.FileExists(t, filepath.Join(dstDir, "implants", "imix", "src", "target.rs"))
	assert.FileExists(t, filepath.Join(dstDir, "implants", "imix", "src", "target_info.rs"))

	_, err := os.Stat(filepath.Join(dstDir, "implants", "target"))
	assert.True(t, os.IsNotExist(err), "expected implants/target to be skipped")

	_, err = os.Stat(filepath.Join(dstDir, "bin", "reflective_loader", "target"))
	assert.True(t, os.IsNotExist(err), "expected bin/reflective_loader/target to be skipped")
}

func TestAgentSourceFS_ExcludesTargetDirs(t *testing.T) {
	var embedded []string
	err := fs.WalkDir(AgentSourceFS, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() == "target" {
			embedded = append(embedded, path)
			return fs.SkipDir
		}
		return nil
	})
	require.NoError(t, err)
	assert.Empty(t, embedded, "Cargo target/ dirs must not be embedded (they exceed Go's ~2GB section limit)")
}
