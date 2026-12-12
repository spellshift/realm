package cdn_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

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
	missingStore := mem.New()
	tests := []struct {
		name           string
		nilHandler     http.Handler
		missingHandler http.Handler
		id             int
	}{
		{"hostfile", cdn.NewHostFileDownloadHandler(graph, nil, "/download/"), cdn.NewHostFileDownloadHandler(graph, missingStore, "/download/"), file.ID},
		{"screenshot", cdn.NewScreenshotDownloadHandler(graph, nil, "/download/"), cdn.NewScreenshotDownloadHandler(graph, missingStore, "/download/"), shot.ID},
		{"thumbnail", cdn.NewScreenshotThumbnailDownloadHandler(graph, nil, "/download/"), cdn.NewScreenshotThumbnailDownloadHandler(graph, missingStore, "/download/"), shot.ID},
		{"archive", cdn.NewHostScreenshotsDownloadHandler(graph, nil, "/download/"), cdn.NewHostScreenshotsDownloadHandler(graph, missingStore, "/download/"), host.ID},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			url := fmt.Sprintf("/download/%d", tc.id)
			nilResponse := httptest.NewRecorder()
			tc.nilHandler.ServeHTTP(nilResponse, httptest.NewRequest(http.MethodGet, url, nil))
			require.Equal(t, http.StatusInternalServerError, nilResponse.Code)
			missingResponse := httptest.NewRecorder()
			tc.missingHandler.ServeHTTP(missingResponse, httptest.NewRequest(http.MethodGet, url, nil))
			require.Equal(t, http.StatusNotFound, missingResponse.Code)
			require.Empty(t, missingResponse.Header().Get(cdn.HeaderEtag))
			require.NotEqual(t, "application/zip", missingResponse.Header().Get("Content-Type"))
			require.NotContains(t, missingResponse.Body.String(), "missing-hash")
		})
	}
}
