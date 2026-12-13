package cdn_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestDownloadStorageUnavailable(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	host := graph.Host.Create().SetIdentifier("download-storage-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
	file := graph.HostFile.Create().SetHost(host).SetPath("/missing").SetHash("missing-hash").SaveX(ctx)
	shot := graph.Screenshot.Create().SetHost(host).SetName("missing.png").SetHash("missing-hash").SaveX(ctx)
	missingAsset := graph.Asset.Create().SetName("missing-asset.bin").SetHash("missing-hash").SetSize(12).SaveX(ctx)
	missingLink := graph.Link.Create().SetAsset(missingAsset).SetExpiresAt(time.Now().Add(time.Hour)).SaveX(ctx)
	missingStore := mem.New()
	tests := []struct {
		name           string
		nilHandler     http.Handler
		missingHandler http.Handler
		path           string
	}{
		{"hostfile", cdn.NewHostFileDownloadHandler(graph, nil, "/download/"), cdn.NewHostFileDownloadHandler(graph, missingStore, "/download/"), fmt.Sprintf("/download/%d", file.ID)},
		{"screenshot", cdn.NewScreenshotDownloadHandler(graph, nil, "/download/"), cdn.NewScreenshotDownloadHandler(graph, missingStore, "/download/"), fmt.Sprintf("/download/%d", shot.ID)},
		{"thumbnail", cdn.NewScreenshotThumbnailDownloadHandler(graph, nil, "/download/"), cdn.NewScreenshotThumbnailDownloadHandler(graph, missingStore, "/download/"), fmt.Sprintf("/download/%d", shot.ID)},
		{"archive", cdn.NewHostScreenshotsDownloadHandler(graph, nil, "/download/"), cdn.NewHostScreenshotsDownloadHandler(graph, missingStore, "/download/"), fmt.Sprintf("/download/%d", host.ID)},
		{"asset", cdn.NewDownloadHandler(graph, nil, "/download/"), cdn.NewDownloadHandler(graph, missingStore, "/download/"), "/download/" + missingAsset.Name},
		{"link", cdn.NewLinkDownloadHandler(graph, nil, "/download/"), cdn.NewLinkDownloadHandler(graph, missingStore, "/download/"), "/download/" + missingLink.Path},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			nilResponse := httptest.NewRecorder()
			tc.nilHandler.ServeHTTP(nilResponse, httptest.NewRequest(http.MethodGet, tc.path, nil))
			require.Equal(t, http.StatusInternalServerError, nilResponse.Code)
			missingResponse := httptest.NewRecorder()
			tc.missingHandler.ServeHTTP(missingResponse, httptest.NewRequest(http.MethodGet, tc.path, nil))
			require.Equal(t, http.StatusNotFound, missingResponse.Code)
			require.Empty(t, missingResponse.Header().Get(cdn.HeaderEtag))
			require.Empty(t, missingResponse.Header().Get("Content-Disposition"))
			require.NotEqual(t, "application/zip", missingResponse.Header().Get("Content-Type"))
			require.NotEqual(t, "application/octet-stream", missingResponse.Header().Get("Content-Type"))
			require.NotContains(t, missingResponse.Body.String(), "missing-hash")
		})
	}

	t.Run("upload_nil_store", func(t *testing.T) {
		handler := cdn.NewUploadHandler(graph, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, newUploadRequest(t, "nil-store.bin", []byte("data")))
		require.Equal(t, http.StatusInternalServerError, rec.Code)
	})
}
