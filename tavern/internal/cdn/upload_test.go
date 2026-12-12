package cdn_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/ioutil"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"

	"crypto/sha1"
	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestUpload asserts that the upload handler exhibits expected behavior.
func TestUpload(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	expectedContent := []byte("file_content")
	newExpectedContent := []byte("new_file_content")
	existingAsset := newAsset(graph, "ExistingTestAsset", expectedContent)

	t.Run("NewAsset", newUploadTest(
		graph,
		newUploadRequest(t, "NewUploadTestAsset", expectedContent),
		func(t *testing.T, id int, err error) {
			require.NoError(t, err)
			assert.NotEqual(t, 0, id)

			a, err := graph.Asset.Get(context.Background(), id)
			require.NoError(t, err)
			assert.Equal(t, id, a.ID)
			assert.Equal(t, "NewUploadTestAsset", a.Name)
			assert.Equal(t, len(expectedContent), a.Size)
			assert.Equal(t, fmt.Sprintf("%x", sha1.Sum(expectedContent)), a.Hash)
			assert.Equal(t, expectedContent, readStoredFile(t, a.StorageKey))
		},
	))
	t.Run("ExistingAsset", newUploadTest(
		graph,
		newUploadRequest(t, existingAsset.Name, newExpectedContent),
		func(t *testing.T, id int, err error) {
			require.NoError(t, err)
			assert.NotEqual(t, 0, id)

			a, err := graph.Asset.Get(context.Background(), id)
			require.NoError(t, err)
			assert.Equal(t, existingAsset.ID, a.ID)
			assert.Equal(t, existingAsset.Name, a.Name)
			assert.Equal(t, len(newExpectedContent), a.Size)
			assert.Equal(t, fmt.Sprintf("%x", sha1.Sum(newExpectedContent)), a.Hash)
			assert.NotEqual(t, existingAsset.StorageKey, a.StorageKey)
			assert.Equal(t, newExpectedContent, readStoredFile(t, a.StorageKey))
			_, oldErr := testStore.NewReader(context.Background(), existingAsset.StorageKey)
			assert.ErrorIs(t, oldErr, filestorage.ErrNotFound)
		},
	))

	t.Run("MultiChunkSkippedRejected", func(t *testing.T) {
		handler := cdn.NewUploadHandler(graph, testStore)
		assetName := "SkippedChunkAsset"

		// Send chunk 0 of 3 -> 200
		w0 := httptest.NewRecorder()
		handler.ServeHTTP(w0, newChunkedUploadRequest(t, assetName, []byte("part0-"), "0", "3"))
		require.Equal(t, http.StatusOK, w0.Code)

		// Skip chunk 1 and send chunk 2 of 3 -> 400 and asset not finalized
		w2 := httptest.NewRecorder()
		handler.ServeHTTP(w2, newChunkedUploadRequest(t, assetName, []byte("part2"), "2", "3"))
		require.Equal(t, http.StatusBadRequest, w2.Code)

		exists, err := graph.Asset.Query().Where(asset.Name(assetName)).Exist(context.Background())
		require.NoError(t, err)
		assert.False(t, exists, "asset must not be created when a chunk was skipped")

		// Invalid chunk metadata is rejected with 400
		wBad := httptest.NewRecorder()
		handler.ServeHTTP(wBad, newChunkedUploadRequest(t, assetName, []byte("bad"), "-1", "3"))
		require.Equal(t, http.StatusBadRequest, wBad.Code)

		// Sending chunks 0, 1, 2 in order succeeds and assembles full content
		for i, part := range [][]byte{[]byte("part0-"), []byte("part1-"), []byte("part2")} {
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, newChunkedUploadRequest(t, assetName, part, fmt.Sprintf("%d", i), "3"))
			require.Equal(t, http.StatusOK, w.Code)
		}
		a, err := graph.Asset.Query().Where(asset.Name(assetName)).Only(context.Background())
		require.NoError(t, err)
		assert.Equal(t, []byte("part0-part1-part2"), readStoredFile(t, a.StorageKey))
	})
}

// newUploadTest initializes a new test case for the upload handler.
func newUploadTest(graph *ent.Client, req *http.Request, checks ...func(t *testing.T, id int, err error)) func(*testing.T) {
	return func(t *testing.T) {
		// Initialize Upload Handler
		handler := cdn.NewUploadHandler(graph, testStore)

		// Send request and record response
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)

		// Attempt to read the response body
		result := w.Result()
		body, err := ioutil.ReadAll(result.Body)
		require.NoError(t, err, "failed to parse response body")
		defer result.Body.Close()

		// Parse AssetID from successful response and run checks
		if result.StatusCode == 200 {
			var resp struct {
				Data struct {
					Asset struct {
						ID int `json:"id"`
					} `json:"asset"`
				} `json:"data"`
			}
			require.NoError(t, json.Unmarshal(body, &resp), "failed to unmarshal json with 200 response code: %s", body)

			for _, check := range checks {
				check(t, resp.Data.Asset.ID, nil)
			}
			return
		}

		// Parse Error from failed response and run checks
		for _, check := range checks {
			check(t, 0, fmt.Errorf("%s", body))
		}
	}
}

// newUploadRequest is a helper to create an http.Request for a file upload
func newUploadRequest(t *testing.T, fileName string, fileContent []byte) *http.Request {
	return newChunkedUploadRequest(t, fileName, fileContent, "", "")
}

func newChunkedUploadRequest(t *testing.T, fileName string, fileContent []byte, chunkIndex, totalChunks string) *http.Request {
	// Create upload form
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)

	// Add file content
	fileWriter, err := writer.CreateFormFile("fileContent", fileName)
	require.NoError(t, err)
	n, err := fileWriter.Write(fileContent)
	require.NoError(t, err)
	require.Equal(t, len(fileContent), n)

	// Add file name
	err = writer.WriteField("fileName", fileName)
	require.NoError(t, err)

	if chunkIndex != "" {
		require.NoError(t, writer.WriteField("chunkIndex", chunkIndex))
	}
	if totalChunks != "" {
		require.NoError(t, writer.WriteField("totalChunks", totalChunks))
	}

	// Close the form writer
	require.NoError(t, writer.Close())

	// Create the request
	req := httptest.NewRequest(http.MethodPost, "/upload", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())

	return req
}

// newAsset is a helper to create assets directly via ent
func newAsset(graph *ent.Client, name string, content []byte) *ent.Asset {
	return graph.Asset.Create().
		SetName(name).
		SetStorageKey(storeFile(content)).
		SetSize(len(content)).
		SetHash(hashContent(content)).
		SaveX(context.Background())
}

func readStoredFile(t *testing.T, key string) []byte {
	t.Helper()
	rc, err := testStore.NewReader(context.Background(), key)
	require.NoError(t, err)
	defer rc.Close()
	data, err := io.ReadAll(rc)
	require.NoError(t, err)
	return data
}
