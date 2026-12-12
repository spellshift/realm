package cdn_test

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/local"
)

type discardResponse struct {
	header       http.Header
	status       int
	bytesWritten int
}

func (w *discardResponse) Header() http.Header { return w.header }
func (w *discardResponse) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	w.bytesWritten += len(p)
	return len(p), nil
}
func (w *discardResponse) WriteHeader(status int) { w.status = status }
func (w *discardResponse) Flush()                 {}

func BenchmarkDownloadHostFile(b *testing.B) {
	for _, size := range []int{1 << 20, 10 << 20} {
		b.Run(fmt.Sprintf("%dMB", size>>20), func(b *testing.B) {
			ctx := context.Background()
			graph := enttest.OpenTempDB(b)
			defer graph.Close()
			store, err := local.New(b.TempDir())
			require.NoError(b, err)
			defer store.Close()
			key := filestorage.NewKey("hostfiles")
			payload := bytes.Repeat([]byte("x"), size)
			sum := sha1.Sum(payload)
			writer, err := store.NewWriter(ctx, key)
			require.NoError(b, err)
			_, err = writer.Write(payload)
			require.NoError(b, err)
			require.NoError(b, writer.Close())
			host := graph.Host.Create().SetIdentifier("benchmark-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
			file := graph.HostFile.Create().SetHost(host).SetPath("/benchmark").SetStorageKey(key).SetHash(hex.EncodeToString(sum[:])).SetSize(uint64(size)).SaveX(ctx)
			handler := cdn.NewHostFileDownloadHandler(graph, store, "/download/")
			req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", file.ID), nil)
			b.SetBytes(int64(size))
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				w := &discardResponse{header: make(http.Header)}
				handler.ServeHTTP(w, req)
				if w.status != http.StatusOK || w.bytesWritten != size {
					b.Fatalf("download: status %d, bytes %d; want 200 and %d", w.status, w.bytesWritten, size)
				}
			}
			b.StopTimer()
		})
	}
}
