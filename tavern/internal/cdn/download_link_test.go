package cdn_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"crypto/sha1"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
)

type failingReaderStore struct {
	filestorage.Store
	readErr error
}

func (s *failingReaderStore) NewReader(context.Context, string) (io.ReadCloser, error) {
	return nil, s.readErr
}

// TestDownloadLink asserts that the link download handler exhibits expected behavior.
func TestDownloadLink(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	ctx := context.Background()

	expectedContent := []byte("link_file_content")
	existingAsset := newAsset(graph, "LinkTestAsset", expectedContent)
	downloadLimit := 10

	existingLink := graph.Link.Create().
		SetAsset(existingAsset).
		SetExpiresAt(time.Now().Add(1 * time.Hour)).
		SetDownloadLimit(downloadLimit).
		SaveX(ctx)

	expiredLink := graph.Link.Create().
		SetAsset(existingAsset).
		SetExpiresAt(time.Now().Add(-1 * time.Hour)).
		SaveX(ctx)
	pendingAsset := graph.Asset.Create().SetName("PendingLinkAsset").SetStatus("IN_PROGRESS").SaveX(ctx)
	pendingLink := graph.Link.Create().SetAsset(pendingAsset).SetExpiresAt(time.Now().Add(time.Hour)).SaveX(ctx)

	handler := cdn.NewLinkDownloadHandler(graph, testStore, "/download/")

	tests := []struct {
		name       string
		reqURL     string
		wantStatus int
		wantBody   []byte
	}{
		{
			name:       "Valid",
			reqURL:     fmt.Sprintf("/download/%s", existingLink.Path),
			wantStatus: http.StatusOK,
			wantBody:   expectedContent,
		},
		{
			name:       "NotFound",
			reqURL:     "/download/nonexistent-path",
			wantStatus: cdn.ErrFileNotFound.StatusCode,
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotFound.Error())),
		},
		{
			name:       "PendingAsset",
			reqURL:     fmt.Sprintf("/download/%s", pendingLink.Path),
			wantStatus: cdn.ErrFileNotFound.StatusCode,
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotFound.Error())),
		},
		{
			name:       "Expired",
			reqURL:     fmt.Sprintf("/download/%s", expiredLink.Path),
			wantStatus: cdn.ErrFileNotFound.StatusCode,
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotFound.Error())),
		},
		{
			name:       "EmptyPath",
			reqURL:     "/download/",
			wantStatus: cdn.ErrFileNotFound.StatusCode,
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotFound.Error())),
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.reqURL, nil)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)

			result := w.Result()
			assert.Equal(t, tc.wantStatus, result.StatusCode)

			body, err := io.ReadAll(result.Body)
			require.NoError(t, err)
			defer result.Body.Close()

			if tc.wantStatus == http.StatusOK {
				assert.Equal(t, tc.wantBody, body)
				hash := fmt.Sprintf("%x", sha1.Sum(body))
				assert.Equal(t, hash, result.Header.Get(cdn.HeaderEtag))
			} else {
				assert.Equal(t, tc.wantBody, body)
			}
		})
	}

	t.Run("ChunkedDownload", func(t *testing.T) {
		// Set a small chunk size for testing
		origMaxChunkSize := cdn.MaxChunkSize
		cdn.MaxChunkSize = 4
		defer func() { cdn.MaxChunkSize = origMaxChunkSize }()

		largeContent := []byte("abcdefghijklmnop") // 16 bytes, 4 chunks of 4 bytes
		largeAsset := newAsset(graph, "LargeLinkAsset", largeContent)
		chunkedLink := graph.Link.Create().
			SetAsset(largeAsset).
			SetExpiresAt(time.Now().Add(1 * time.Hour)).
			SaveX(ctx)

		req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%s", chunkedLink.Path), nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)

		result := w.Result()
		assert.Equal(t, http.StatusOK, result.StatusCode)

		body, err := io.ReadAll(result.Body)
		require.NoError(t, err)
		defer result.Body.Close()

		assert.Equal(t, largeContent, body)
	})

	t.Run("ConcurrentDownloadLimit", func(t *testing.T) {
		limitedLink := graph.Link.Create().
			SetAsset(existingAsset).
			SetExpiresAt(time.Now().Add(1 * time.Hour)).
			SetDownloadLimit(1).
			SaveX(ctx)

		var ok atomic.Int32
		var wg sync.WaitGroup
		for i := 0; i < 20; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%s", limitedLink.Path), nil)
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, req)
				if w.Result().StatusCode == http.StatusOK {
					ok.Add(1)
				}
			}()
		}
		wg.Wait()

		assert.Equal(t, int32(1), ok.Load())
		assert.Equal(t, 1, graph.Link.GetX(ctx, limitedLink.ID).Downloads)
	})

	t.Run("MissingStorageObjectDoesNotConsumeDownload", func(t *testing.T) {
		missingAsset := graph.Asset.Create().
			SetName("MissingStorageLinkAsset").
			SetHash("deadbeef").
			SetSize(42).
			SaveX(ctx)
		missingLink := graph.Link.Create().
			SetAsset(missingAsset).
			SetExpiresAt(time.Now().Add(1 * time.Hour)).
			SetDownloadLimit(1).
			SaveX(ctx)

		missingHandler := cdn.NewLinkDownloadHandler(graph, mem.New(), "/download/")
		w := httptest.NewRecorder()
		missingHandler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/download/"+missingLink.Path, nil))

		assert.Equal(t, http.StatusNotFound, w.Code)
		assert.Equal(t, 0, graph.Link.GetX(ctx, missingLink.ID).Downloads)
	})

	t.Run("StorageErrorSanitizedAndDoesNotConsumeDownload", func(t *testing.T) {
		errLink := graph.Link.Create().
			SetAsset(existingAsset).
			SetExpiresAt(time.Now().Add(1 * time.Hour)).
			SetDownloadLimit(1).
			SaveX(ctx)

		errStore := &failingReaderStore{
			Store:   mem.New(),
			readErr: errors.New("open /var/lib/secret-bucket/assets/leak-me: permission denied"),
		}
		errHandler := cdn.NewLinkDownloadHandler(graph, errStore, "/download/")
		w := httptest.NewRecorder()
		errHandler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/download/"+errLink.Path, nil))

		assert.Equal(t, http.StatusInternalServerError, w.Code)
		assert.NotContains(t, w.Body.String(), "secret-bucket")
		assert.NotContains(t, w.Body.String(), "leak-me")
		assert.NotContains(t, w.Body.String(), "permission denied")
		assert.Contains(t, w.Body.String(), cdn.ErrDownloadUnavailable.Error())
		assert.Equal(t, 0, graph.Link.GetX(ctx, errLink.ID).Downloads)
	})
}
