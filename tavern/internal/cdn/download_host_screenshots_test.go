package cdn_test

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
)

func TestDownloadHostScreenshots(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	ctx := context.Background()

	host := graph.Host.Create().SetIdentifier("screen-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
	other := graph.Host.Create().SetIdentifier("other-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
	first := graph.Screenshot.Create().SetName("first.png").SetStorageKey(storeFile([]byte("first image"))).SetSize(uint64(len([]byte("first image")))).SetHash(hashContent([]byte("first image"))).SetHost(host).SaveX(ctx)
	second := graph.Screenshot.Create().SetName("../../second.png").SetStorageKey(storeFile([]byte("second image"))).SetSize(uint64(len([]byte("second image")))).SetHash(hashContent([]byte("second image"))).SetHost(host).SaveX(ctx)
	graph.Screenshot.Create().SetName("other.png").SetStorageKey(storeFile([]byte("other image"))).SetSize(uint64(len([]byte("other image")))).SetHash(hashContent([]byte("other image"))).SetHost(other).SaveX(ctx)

	handler := cdn.NewHostScreenshotsDownloadHandler(graph, testStore, "/download/")
	req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "application/zip", w.Header().Get("Content-Type"))
	require.Contains(t, w.Header().Get("Content-Disposition"), "attachment;")
	archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	require.NoError(t, err)
	require.Len(t, archive.File, 2)
	contents := map[string]string{}
	for _, item := range archive.File {
		reader, err := item.Open()
		require.NoError(t, err)
		body, err := io.ReadAll(reader)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		contents[item.Name] = string(body)
	}
	require.Equal(t, map[string]string{
		fmt.Sprintf("%d-first.png", first.ID):   "first image",
		fmt.Sprintf("%d-second.png", second.ID): "second image",
	}, contents)

	for _, tc := range []struct {
		path string
		code int
	}{
		{"/download/abc", cdn.ErrInvalidFileID.StatusCode},
		{"/download/99999", cdn.ErrFileNotFound.StatusCode},
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path, nil))
		require.Equal(t, tc.code, w.Code)
	}
}

func TestDownloadHostScreenshots_MissingObjectSkipped(t *testing.T) {
	for _, tc := range []struct {
		name        string
		missingIdx  int
		expectedIdx int
	}{
		{"NewestMissing", 1, 0},
		{"OldestMissing", 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			graph := enttest.OpenTempDB(t)
			defer graph.Close()
			ctx := context.Background()

			host := graph.Host.Create().SetIdentifier("missing-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
			contents := []string{"older image", "newer image"}
			names := []string{"older.png", "newer.png"}
			shots := make([]int, 0, 2)
			keys := make([]string, 0, 2)
			for i := range contents {
				key := storeFile([]byte(contents[i]))
				keys = append(keys, key)
				s := graph.Screenshot.Create().SetName(names[i]).SetStorageKey(key).
					SetSize(uint64(len(contents[i]))).SetHash(hashContent([]byte(contents[i]))).SetHost(host).SaveX(ctx)
				shots = append(shots, s.ID)
			}
			require.NoError(t, testStore.Delete(ctx, keys[tc.missingIdx]))

			handler := cdn.NewHostScreenshotsDownloadHandler(graph, testStore, "/download/")
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

			require.Equal(t, http.StatusOK, w.Code)
			archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
			require.NoError(t, err)
			require.Len(t, archive.File, 1)
			require.Equal(t, fmt.Sprintf("%d-%s", shots[tc.expectedIdx], names[tc.expectedIdx]), archive.File[0].Name)
			rc, err := archive.File[0].Open()
			require.NoError(t, err)
			body, err := io.ReadAll(rc)
			require.NoError(t, err)
			require.NoError(t, rc.Close())
			require.Equal(t, contents[tc.expectedIdx], string(body))
		})
	}
}
