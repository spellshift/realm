package cdn_test

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
	"realm.pub/tavern/internal/logging"
)

type spyResponseRecorder struct {
	*httptest.ResponseRecorder
	writeHeaderCalls int
}

func (s *spyResponseRecorder) WriteHeader(code int) {
	s.writeHeaderCalls++
	s.ResponseRecorder.WriteHeader(code)
}

func (s *spyResponseRecorder) Write(p []byte) (int, error) {
	if !s.Flushed && s.writeHeaderCalls == 0 {
		s.writeHeaderCalls++
	}
	return s.ResponseRecorder.Write(p)
}

type failingReader struct {
	data []byte
	pos  int
	err  error
}

func (r *failingReader) Read(p []byte) (int, error) {
	if r.pos < len(r.data) {
		n := copy(p, r.data[r.pos:])
		r.pos += n
		return n, nil
	}
	return 0, r.err
}

func (r *failingReader) Close() error { return nil }

type customReadStore struct {
	filestorage.Store
	openFunc func(ctx context.Context, key string) (io.ReadCloser, error)
}

func (s *customReadStore) NewReader(ctx context.Context, key string) (io.ReadCloser, error) {
	return s.openFunc(ctx, key)
}

func incompressibleBytes(n int) []byte {
	rng := rand.New(rand.NewSource(42))
	buf := make([]byte, n)
	_, _ = rng.Read(buf)
	return buf
}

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

func TestDownloadHostScreenshotsEmptyHost(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	ctx := context.Background()

	host := graph.Host.Create().SetIdentifier("empty-screen-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
	handler := cdn.NewHostScreenshotsDownloadHandler(graph, testStore, "/download/")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "application/zip", w.Header().Get("Content-Type"))
	require.Equal(t, fmt.Sprintf("attachment; filename=host-%d-screenshots.zip", host.ID), w.Header().Get("Content-Disposition"))
	archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	require.NoError(t, err)
	require.Empty(t, archive.File)
}

func TestDownloadHostScreenshotsErrorHandling(t *testing.T) {
	ctx := context.Background()

	t.Run("PreStreamStorageErrorDoesNotSetZipHeadersOrLeakDetails", func(t *testing.T) {
		graph := enttest.OpenTempDB(t)
		defer graph.Close()

		host := graph.Host.Create().SetIdentifier("pre-err-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
		graph.Screenshot.Create().SetName("broken.png").SetHost(host).SaveX(ctx)

		store := &customReadStore{
			Store: mem.New(),
			openFunc: func(context.Context, string) (io.ReadCloser, error) {
				return nil, errors.New("secret-bucket-internal-error")
			},
		}
		handler := cdn.NewHostScreenshotsDownloadHandler(graph, store, "/download/")
		w := &spyResponseRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

		require.Equal(t, http.StatusInternalServerError, w.Code)
		require.Equal(t, 1, w.writeHeaderCalls)
		require.Empty(t, w.Header().Get("Content-Disposition"))
		require.NotEqual(t, "application/zip", w.Header().Get("Content-Type"))
		require.NotContains(t, w.Body.String(), "secret-bucket-internal-error")
	})

	t.Run("BufferedFirstEntryMissingSecondReturnsClean404", func(t *testing.T) {
		graph := enttest.OpenTempDB(t)
		defer graph.Close()

		store := mem.New()
		smallPayload := []byte("small screenshot")
		firstKey := filestorage.NewKey(filestorage.PrefixScreenshots)
		writer, err := store.NewWriter(ctx, firstKey)
		require.NoError(t, err)
		_, err = writer.Write(smallPayload)
		require.NoError(t, err)
		require.NoError(t, writer.Close())

		host := graph.Host.Create().SetIdentifier("buffered-missing-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
		now := time.Now().UTC()
		graph.Screenshot.Create().SetName("missing.png").SetCreatedAt(now.Add(-time.Minute)).SetHost(host).SaveX(ctx)
		graph.Screenshot.Create().SetName("present.png").SetStorageKey(firstKey).SetSize(uint64(len(smallPayload))).SetHash(hashContent(smallPayload)).SetCreatedAt(now).SetHost(host).SaveX(ctx)

		handler := cdn.NewHostScreenshotsDownloadHandler(graph, store, "/download/")
		w := &spyResponseRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

		require.Equal(t, http.StatusNotFound, w.Code)
		require.Equal(t, 1, w.writeHeaderCalls)
		require.Empty(t, w.Header().Get("Content-Disposition"))
		require.NotEqual(t, "application/zip", w.Header().Get("Content-Type"))
	})

	t.Run("MidStreamMissingSecondScreenshotDoesNotCorruptWithHTTPError", func(t *testing.T) {
		graph := enttest.OpenTempDB(t)
		defer graph.Close()

		rec := &cdnAuditRecorder{}
		logging.SetAuditPersister(rec)
		t.Cleanup(func() { logging.SetAuditPersister(nil) })

		store := mem.New()
		// 256 KiB of incompressible data guarantees deflate + zip.Writer flush to w before the second entry.
		largePayload := incompressibleBytes(256 * 1024)
		firstKey := filestorage.NewKey(filestorage.PrefixScreenshots)
		writer, err := store.NewWriter(ctx, firstKey)
		require.NoError(t, err)
		_, err = writer.Write(largePayload)
		require.NoError(t, err)
		require.NoError(t, writer.Close())

		host := graph.Host.Create().SetIdentifier("mid-missing-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
		now := time.Now().UTC()
		// Ordered descending by CreatedAt/ID, so newer (valid, >256 KiB) streams first and older (missing) fails second.
		graph.Screenshot.Create().SetName("missing.png").SetCreatedAt(now.Add(-time.Minute)).SetHost(host).SaveX(ctx)
		graph.Screenshot.Create().SetName("present.png").SetStorageKey(firstKey).SetSize(uint64(len(largePayload))).SetHash(hashContent(largePayload)).SetCreatedAt(now).SetHost(host).SaveX(ctx)

		handler := cdn.NewHostScreenshotsDownloadHandler(graph, store, "/download/")
		w := &spyResponseRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

		require.Equal(t, http.StatusOK, w.Code)
		require.Equal(t, 1, w.writeHeaderCalls)
		require.Equal(t, "application/zip", w.Header().Get("Content-Type"))
		require.NotEmpty(t, w.Body.Bytes())
		require.NotContains(t, w.Body.String(), cdn.ErrFileNotFound.Error())
		_, zipErr := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
		require.Error(t, zipErr, "incomplete archive must not be finalized with a valid ZIP footer")
		require.Empty(t, rec.byAction("cdn.screenshot_downloaded"))
	})

	t.Run("MidStreamReadErrorDoesNotCorruptWithHTTPError", func(t *testing.T) {
		graph := enttest.OpenTempDB(t)
		defer graph.Close()

		rec := &cdnAuditRecorder{}
		logging.SetAuditPersister(rec)
		t.Cleanup(func() { logging.SetAuditPersister(nil) })

		host := graph.Host.Create().SetIdentifier("mid-read-err-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
		graph.Screenshot.Create().SetName("partial.png").SetHost(host).SaveX(ctx)

		store := &customReadStore{
			Store: mem.New(),
			openFunc: func(context.Context, string) (io.ReadCloser, error) {
				return &failingReader{
					data: incompressibleBytes(256 * 1024),
					err:  errors.New("mid-stream-storage-failure"),
				}, nil
			},
		}

		handler := cdn.NewHostScreenshotsDownloadHandler(graph, store, "/download/")
		w := &spyResponseRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", host.ID), nil))

		require.Equal(t, http.StatusOK, w.Code)
		require.Equal(t, 1, w.writeHeaderCalls)
		require.Equal(t, "application/zip", w.Header().Get("Content-Type"))
		require.NotEmpty(t, w.Body.Bytes())
		require.NotContains(t, w.Body.String(), "mid-stream-storage-failure")
		require.NotContains(t, w.Body.String(), cdn.ErrDownloadUnavailable.Error())
		_, zipErr := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
		require.Error(t, zipErr, "incomplete archive must not be finalized with a valid ZIP footer")
		require.Empty(t, rec.byAction("cdn.screenshot_downloaded"))
	})
}
