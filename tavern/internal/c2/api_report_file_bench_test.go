package c2_test

import (
	"bytes"
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/c2test"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/filestorage/local"
)

func BenchmarkReportFile(b *testing.B) {
	for _, size := range []int{1 << 20, 10 << 20, 32 << 20} {
		b.Run(fmt.Sprintf("%dMB", size>>20), func(b *testing.B) {
			store, err := local.New(b.TempDir())
			require.NoError(b, err)
			defer store.Close()
			client, graph, close, mintJWT := c2test.NewWithFileStorage(b, store)
			defer close()
			ctx := context.Background()
			beacon := c2test.NewRandomBeacon(ctx, graph)
			task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
			token := mintJWT(beacon.ID)
			chunk := bytes.Repeat([]byte("x"), 1<<20)
			b.SetBytes(int64(size))
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				stream, err := client.ReportFile(ctx)
				if err != nil {
					b.Fatal(err)
				}
				for offset := 0; offset < size; offset += len(chunk) {
					req := &c2pb.ReportFileRequest{Chunk: &epb.File{Chunk: chunk}}
					if offset == 0 {
						req.Context = &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: token}}
						req.Chunk.Metadata = &epb.FileMetadata{Path: fmt.Sprintf("/bench/%d", i)}
					}
					if err := stream.Send(req); err != nil {
						b.Fatal(err)
					}
				}
				if _, err := stream.CloseAndRecv(); err != nil {
					b.Fatal(err)
				}
			}
			b.StopTimer()
		})
	}
}
