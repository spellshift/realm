package cdn_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
)

// TestDownloadHostFile asserts that the download handler exhibits expected behavior.
func TestDownloadHostFile(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	ctx := context.Background()
	existingHost := graph.Host.Create().
		SetIdentifier("test-host").
		SetPlatform(c2pb.Host_PLATFORM_LINUX).
		SaveX(ctx)
	existingBeacon := graph.Beacon.Create().
		SetHost(existingHost).
		SetIdentifier("ABCDEFG").
		SetTransport(c2pb.Transport_TRANSPORT_UNSPECIFIED).
		SaveX(ctx)
	existingTome := graph.Tome.Create().
		SetName("Wowza").
		SetDescription("Why did we require this?").
		SetAuthor("kcarretto").
		SetEldritch("blah").
		SaveX(ctx)
	existingQuest := graph.Quest.Create().
		SetName("HelloWorld").
		SetTome(existingTome).
		SaveX(ctx)
	existingTask := graph.Task.Create().
		SetBeacon(existingBeacon).
		SetQuest(existingQuest).
		SaveX(ctx)

	existingHostFile := graph.HostFile.Create().
		SetPath("/existing/file").
		SetStorageKey(storeFile([]byte(`some data`))).SetSize(uint64(len([]byte(`some data`)))).SetHash(hashContent([]byte(`some data`))).
		SetHost(existingHost).
		SetTask(existingTask).
		SaveX(ctx)

	handler := cdn.NewHostFileDownloadHandler(graph, testStore, "/download/")

	tests := []struct {
		name string

		reqURL     string
		reqMethod  string
		reqBody    io.Reader
		reqHeaders map[string][]string

		wantStatus int
		wantBody   []byte
		wantErr    error
	}{
		{
			name:     "Valid",
			reqURL:   fmt.Sprintf("/download/%d", existingHostFile.ID),
			wantBody: []byte(`some data`),
		},
		{
			name:       "NotFound",
			reqURL:     "/download/123",
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotFound.Error())),
			wantStatus: cdn.ErrFileNotFound.StatusCode,
		},
		{
			name:       "InvalidID/Alphabet",
			reqURL:     "/download/abcd",
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrInvalidFileID.Error())),
			wantStatus: cdn.ErrInvalidFileID.StatusCode,
		},
		{
			name:       "InvalidID/Empty",
			reqURL:     "/download/",
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrInvalidFileID.Error())),
			wantStatus: cdn.ErrInvalidFileID.StatusCode,
		},
		{
			name:   "Cached",
			reqURL: fmt.Sprintf("/download/%d", existingHostFile.ID),
			reqHeaders: map[string][]string{
				cdn.HeaderIfNoneMatch: {existingHostFile.Hash},
			},
			wantBody:   []byte(fmt.Sprintf("%s\n", cdn.ErrFileNotModified.Error())),
			wantStatus: cdn.ErrFileNotModified.StatusCode,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// Build Request
			req, reqErr := http.NewRequest(tc.reqMethod, tc.reqURL, tc.reqBody)
			require.NoError(t, reqErr)
			for key, vals := range tc.reqHeaders {
				for _, val := range vals {
					req.Header.Add(key, val)
				}
			}

			// Default to wanting OK status
			if tc.wantStatus == 0 {
				tc.wantStatus = http.StatusOK
			}

			// Send request and record response
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)

			result := w.Result()
			assert.Equal(t, tc.wantStatus, result.StatusCode)

			// Attempt to read the response body
			body, err := io.ReadAll(result.Body)
			require.NoError(t, err, "failed to parse response body")
			defer result.Body.Close()

			assert.Equal(t, tc.wantBody, body)
		})
	}

	t.Run("ChunkedDownload", func(t *testing.T) {
		// Set a small chunk size for testing
		origMaxChunkSize := cdn.MaxChunkSize
		cdn.MaxChunkSize = 4
		defer func() { cdn.MaxChunkSize = origMaxChunkSize }()

		largeContent := []byte("abcdefghijklmnop") // 16 bytes, 4 chunks of 4 bytes
		largeHostFile := graph.HostFile.Create().
			SetPath("/large/file").
			SetStorageKey(storeFile(largeContent)).SetSize(uint64(len(largeContent))).SetHash(hashContent(largeContent)).
			SetHost(existingHost).
			SetTask(existingTask).
			SaveX(ctx)

		req, reqErr := http.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", largeHostFile.ID), nil)
		require.NoError(t, reqErr)

		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)

		result := w.Result()
		assert.Equal(t, http.StatusOK, result.StatusCode)

		body, err := io.ReadAll(result.Body)
		require.NoError(t, err)
		defer result.Body.Close()

		assert.Equal(t, largeContent, body)
	})
}
