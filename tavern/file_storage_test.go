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

func TestFileStorageClose(t *testing.T) {
	store := &closeTrackingStore{}
	srv := &Server{fileStore: store}
	require.NoError(t, srv.Close())
	require.NoError(t, srv.Close())
	require.Equal(t, 1, store.closes)

	srv = &Server{}
	require.NoError(t, srv.Close())
}

func TestFileStorageConfig(t *testing.T) {
	ctx := context.Background()
	injected := mem.New()
	cfg := &Config{}
	ConfigureFileStorage(injected)(cfg)
	store, err := cfg.NewFileStorage(ctx)
	require.NoError(t, err)
	require.Same(t, injected, store)

	t.Setenv(EnvFileStorageURI.Key, "mem://")
	store, err = (&Config{}).NewFileStorage(ctx)
	require.NoError(t, err)
	require.IsType(t, &mem.Store{}, store)
	require.NoError(t, store.Close())
	var nilConfig *Config
	store, err = nilConfig.NewFileStorage(ctx)
	require.NoError(t, err)
	require.IsType(t, &mem.Store{}, store)
	require.NoError(t, store.Close())

	dir := filepath.Join(t.TempDir(), "files")
	t.Setenv(EnvFileStorageURI.Key, (&url.URL{Scheme: "file", Path: dir}).String())
	store, err = (&Config{}).NewFileStorage(ctx)
	require.NoError(t, err)
	writer, err := store.NewWriter(ctx, "test")
	require.NoError(t, err)
	require.NoError(t, writer.Abort())
	require.NoError(t, store.Close())

	t.Setenv(EnvFileStorageURI.Key, "bad://")
	_, err = (&Config{}).NewFileStorage(ctx)
	require.Error(t, err)
	require.ErrorContains(t, err, "unknown driver")
}
