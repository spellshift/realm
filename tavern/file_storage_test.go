package main

import (
	"context"
	"io"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
)

type closeTrackingStore struct{ closes int }

func (*closeTrackingStore) NewWriter(context.Context, string) (filestorage.WriteCloser, error) {
	return nil, nil
}
func (*closeTrackingStore) NewReader(context.Context, string) (io.ReadCloser, error) { return nil, nil }
func (*closeTrackingStore) Delete(context.Context, string) error                     { return nil }
func (s *closeTrackingStore) Close() error                                           { s.closes++; return nil }

func TestFileStorageOwnership(t *testing.T) {
	owned := &closeTrackingStore{}
	srv := &Server{fileStore: owned, fileStoreOwned: true}
	require.NoError(t, srv.Close())
	require.NoError(t, srv.Close())
	require.Equal(t, 1, owned.closes)

	injected := &closeTrackingStore{}
	srv = &Server{fileStore: injected}
	require.NoError(t, srv.Close())
	require.Zero(t, injected.closes)

	srv = &Server{fileStoreOwned: true}
	require.NoError(t, srv.Close())
}

func TestFileStorageConfig(t *testing.T) {
	ctx := context.Background()
	injected := mem.New()
	cfg := &Config{}
	ConfigureFileStorage(injected)(cfg)
	store, owned, err := cfg.NewFileStorage(ctx)
	require.NoError(t, err)
	require.False(t, owned)
	require.Same(t, injected, store)

	t.Setenv(EnvFileStorageURI.Key, "mem://")
	store, owned, err = (&Config{}).NewFileStorage(ctx)
	require.NoError(t, err)
	require.True(t, owned)
	require.IsType(t, &mem.Store{}, store)
	require.NoError(t, store.Close())
	var nilConfig *Config
	store, owned, err = nilConfig.NewFileStorage(ctx)
	require.NoError(t, err)
	require.True(t, owned)
	require.IsType(t, &mem.Store{}, store)
	require.NoError(t, store.Close())

	dir := filepath.Join(t.TempDir(), "files")
	t.Setenv(EnvFileStorageURI.Key, (&url.URL{Scheme: "file", Path: dir}).String())
	store, owned, err = (&Config{}).NewFileStorage(ctx)
	require.NoError(t, err)
	require.True(t, owned)
	writer, err := store.NewWriter(ctx, "test")
	require.NoError(t, err)
	require.NoError(t, writer.Abort())
	require.NoError(t, store.Close())

	t.Setenv(EnvFileStorageURI.Key, "bad://")
	_, owned, err = (&Config{}).NewFileStorage(ctx)
	require.Error(t, err)
	require.False(t, owned)
	require.ErrorContains(t, err, "unknown driver")
}
