package tools_test

import (
	"context"
	"io"
	"testing"
	"testing/fstest"

	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
	"realm.pub/tavern/tools"
)

func TestUploadTools(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	store := mem.New()

	fsV1 := fstest.MapFS{
		"tool.bin": &fstest.MapFile{Data: []byte("tool-v1")},
	}
	require.NoError(t, tools.UploadTools(ctx, graph, fsV1, store))

	a1 := graph.Asset.Query().Where(asset.Name("tool.bin")).OnlyX(ctx)
	assert.Equal(t, len("tool-v1"), a1.Size)
	rc, err := store.NewReader(ctx, a1.StorageKey)
	require.NoError(t, err)
	data, err := io.ReadAll(rc)
	require.NoError(t, rc.Close())
	require.NoError(t, err)
	assert.Equal(t, []byte("tool-v1"), data)

	// Re-uploading unchanged content skips rewriting storage and DB rows.
	require.NoError(t, tools.UploadTools(ctx, graph, fsV1, store))
	aUnchanged := graph.Asset.Query().Where(asset.Name("tool.bin")).OnlyX(ctx)
	assert.Equal(t, a1.ID, aUnchanged.ID)
	assert.Equal(t, a1.StorageKey, aUnchanged.StorageKey)
	assert.Equal(t, a1.Hash, aUnchanged.Hash)
	assert.Equal(t, a1.LastModifiedAt, aUnchanged.LastModifiedAt)
	rcUnchanged, err := store.NewReader(ctx, aUnchanged.StorageKey)
	require.NoError(t, err)
	require.NoError(t, rcUnchanged.Close())

	// Re-uploading changed content replaces the storage key and deletes the old object.
	fsV2 := fstest.MapFS{
		"tool.bin": &fstest.MapFile{Data: []byte("tool-v2-updated")},
	}
	require.NoError(t, tools.UploadTools(ctx, graph, fsV2, store))

	a2 := graph.Asset.Query().Where(asset.Name("tool.bin")).OnlyX(ctx)
	assert.Equal(t, a1.ID, a2.ID)
	assert.NotEqual(t, a1.StorageKey, a2.StorageKey)
	assert.Equal(t, len("tool-v2-updated"), a2.Size)

	rc2, err := store.NewReader(ctx, a2.StorageKey)
	require.NoError(t, err)
	data2, err := io.ReadAll(rc2)
	require.NoError(t, rc2.Close())
	require.NoError(t, err)
	assert.Equal(t, []byte("tool-v2-updated"), data2)

	_, oldErr := store.NewReader(ctx, a1.StorageKey)
	assert.ErrorIs(t, oldErr, filestorage.ErrNotFound)

	// Deleting the backing storage object causes UploadTools to self-heal and restore it.
	require.NoError(t, store.Delete(ctx, a2.StorageKey))
	_, missingErr := store.NewReader(ctx, a2.StorageKey)
	require.ErrorIs(t, missingErr, filestorage.ErrNotFound)

	require.NoError(t, tools.UploadTools(ctx, graph, fsV2, store))
	aHealed := graph.Asset.Query().Where(asset.Name("tool.bin")).OnlyX(ctx)
	assert.Equal(t, a2.ID, aHealed.ID)
	assert.NotEqual(t, a2.StorageKey, aHealed.StorageKey)
	rcHealed, err := store.NewReader(ctx, aHealed.StorageKey)
	require.NoError(t, err)
	healedData, err := io.ReadAll(rcHealed)
	require.NoError(t, rcHealed.Close())
	require.NoError(t, err)
	assert.Equal(t, []byte("tool-v2-updated"), healedData)
}
