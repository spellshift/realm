package realm

import (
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
		"implants/.cargo/config.toml",
		"implants/imix/Cargo.toml",
		"bin/reflective_loader/Cargo.toml",
		"tavern/internal/c2/proto/c2.proto",
		"tavern/portals/proto/portal.proto",
		"tavern/internal/www/src/assets/eldritch-docs.json",
	} {
		assert.FileExists(t, filepath.Join(dstDir, filepath.FromSlash(p)))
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
