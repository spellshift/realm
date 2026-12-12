package c2_test

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/c2test"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent/hostfile"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
)

func reportTestFile(t *testing.T, client c2pb.C2Client, taskID int, token, path string, kind c2pb.ReportFileKind, chunks ...[]byte) {
	t.Helper()
	ctx := context.Background()
	stream, err := client.ReportFile(ctx)
	require.NoError(t, err)
	for i, chunk := range chunks {
		req := &c2pb.ReportFileRequest{Kind: kind, Chunk: &epb.File{Chunk: chunk}}
		if i == 0 {
			req.Context = &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(taskID), Jwt: token}}
			req.Chunk.Metadata = &epb.FileMetadata{Path: path}
		}
		require.NoError(t, stream.Send(req))
	}
	_, err = stream.CloseAndRecv()
	require.NoError(t, err)
}
func downloadTestFile(t *testing.T, handler http.Handler, id int) []byte {
	t.Helper()
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/download/%d", id), nil))
	require.Equal(t, http.StatusOK, w.Code)
	return w.Body.Bytes()
}

func TestReportFileStorageRoundTrip(t *testing.T) {
	ctx := context.Background()
	store := mem.New()
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	host := beacon.QueryHost().OnlyX(ctx)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	token := mint(beacon.ID)
	reportTestFile(t, client, task.ID, token, "/versioned", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, []byte("first"))
	first := host.QueryFiles().OnlyX(ctx)
	reportTestFile(t, client, task.ID, token, "/versioned", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, []byte("second"))
	second := host.QueryFiles().OnlyX(ctx)
	require.NotEqual(t, first.ID, second.ID)
	require.NotEqual(t, first.StorageKey, second.StorageKey)
	fileHandler := cdn.NewHostFileDownloadHandler(graph, store, "/download/")
	require.Equal(t, []byte("first"), downloadTestFile(t, fileHandler, first.ID))
	require.Equal(t, []byte("second"), downloadTestFile(t, fileHandler, second.ID))
	reportTestFile(t, client, task.ID, token, "shot.png", c2pb.ReportFileKind_REPORT_FILE_KIND_SCREENSHOT, []byte("invalid image, use fallback"))
	shot := host.QueryScreenshots().OnlyX(ctx)
	screenshotHandler := cdn.NewScreenshotDownloadHandler(graph, store, "/download/")
	thumbHandler := cdn.NewScreenshotThumbnailDownloadHandler(graph, store, "/download/")
	require.Equal(t, []byte("invalid image, use fallback"), downloadTestFile(t, screenshotHandler, shot.ID))
	require.Equal(t, []byte("invalid image, use fallback"), downloadTestFile(t, thumbHandler, shot.ID))
	archiveHandler := cdn.NewHostScreenshotsDownloadHandler(graph, store, "/download/")
	data := downloadTestFile(t, archiveHandler, host.ID)
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	require.NoError(t, err)
	require.Len(t, zr.File, 1)
	rc, err := zr.File[0].Open()
	require.NoError(t, err)
	archiveContent, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.NoError(t, rc.Close())
	require.Equal(t, []byte("invalid image, use fallback"), archiveContent)
}

func TestReportFileSplitUTF8(t *testing.T) {
	ctx := context.Background()
	store := mem.New()
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	token := mint(beacon.ID)
	reportTestFile(t, client, task.ID, token, "/utf8", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, []byte{0xe2}, []byte{0x82}, []byte{0xac})
	reportTestFile(t, client, task.ID, token, "/utf8-valid", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, []byte{0xe2, 0x82}, []byte{0xac, 0xe2, 0x82, 0xac, 'a'})
	reportTestFile(t, client, task.ID, token, "/utf8-invalid", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, []byte{0xe2}, []byte{0x82, 0xac, 0xe2, 'a'}, []byte{0x82, 0xac})
	require.Equal(t, []byte("€"), graph.HostFile.Query().Where(hostfile.Path("/utf8")).OnlyX(ctx).Preview)
	require.Equal(t, []byte("€€a"), graph.HostFile.Query().Where(hostfile.Path("/utf8-valid")).OnlyX(ctx).Preview)
	invalid := graph.HostFile.Query().Where(hostfile.Path("/utf8-invalid")).OnlyX(ctx)
	require.Empty(t, invalid.Preview)
	require.Equal(t, hostfile.PreviewTypeNONE, invalid.PreviewType)
}

func TestReportFileRejectsOversizedPreMetadataChunks(t *testing.T) {
	ctx := context.Background()
	store := mem.New()
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	stream, err := client.ReportFile(ctx)
	require.NoError(t, err)
	require.NoError(t, stream.Send(&c2pb.ReportFileRequest{
		Context: &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: mint(beacon.ID)}},
		Chunk:   &epb.File{Chunk: bytes.Repeat([]byte("x"), (1<<20)+1)},
	}))
	_, err = stream.CloseAndRecv()
	require.Equal(t, codes.InvalidArgument, status.Code(err))
	require.Zero(t, graph.HostFile.Query().CountX(ctx))
}

func TestReportFileConcurrentVersions(t *testing.T) {
	ctx := context.Background()
	store := mem.New()
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	token := mint(beacon.ID)
	host := beacon.QueryHost().OnlyX(ctx)
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			stream, err := client.ReportFile(ctx)
			if err != nil {
				errs <- err
				return
			}
			if err := stream.Send(&c2pb.ReportFileRequest{Context: &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: token}}, Chunk: &epb.File{Metadata: &epb.FileMetadata{Path: "/concurrent"}, Chunk: []byte(fmt.Sprintf("version-%d", i))}}); err != nil {
				errs <- err
				return
			}
			_, err = stream.CloseAndRecv()
			errs <- err
		}(i)
	}
	wg.Wait()
	for i := 0; i < 2; i++ {
		require.NoError(t, <-errs)
	}
	files := graph.HostFile.Query().AllX(ctx)
	require.Len(t, files, 2)
	require.Len(t, host.QueryFiles().Where(hostfile.Path("/concurrent")).AllX(ctx), 1)
	require.NotEqual(t, files[0].StorageKey, files[1].StorageKey)
	contents := make(map[string]bool)
	for _, file := range files {
		rc, err := store.NewReader(ctx, file.StorageKey)
		require.NoError(t, err)
		content, err := io.ReadAll(rc)
		require.NoError(t, err)
		require.NoError(t, rc.Close())
		require.Contains(t, []string{"version-0", "version-1"}, string(content))
		contents[string(content)] = true
	}
	require.Equal(t, map[string]bool{"version-0": true, "version-1": true}, contents)
}

type failSecondWriteStore struct {
	base *mem.Store
	key  string
}

func (s *failSecondWriteStore) NewWriter(ctx context.Context, key string) (filestorage.WriteCloser, error) {
	s.key = key
	w, err := s.base.NewWriter(ctx, key)
	if err != nil {
		return nil, err
	}
	return &failSecondWriter{WriteCloser: w}, nil
}
func (s *failSecondWriteStore) NewReader(ctx context.Context, key string) (io.ReadCloser, error) {
	return s.base.NewReader(ctx, key)
}
func (s *failSecondWriteStore) Delete(ctx context.Context, key string) error {
	return s.base.Delete(ctx, key)
}
func (s *failSecondWriteStore) Close() error { return s.base.Close() }

type failSecondWriter struct {
	filestorage.WriteCloser
	calls int
}

func (w *failSecondWriter) Write(p []byte) (int, error) {
	w.calls++
	if w.calls == 2 {
		return 0, io.ErrClosedPipe
	}
	return w.WriteCloser.Write(p)
}

func TestReportFileFailedStreamCleansUp(t *testing.T) {
	ctx := context.Background()
	store := &failSecondWriteStore{base: mem.New()}
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	stream, err := client.ReportFile(ctx)
	require.NoError(t, err)
	require.NoError(t, stream.Send(&c2pb.ReportFileRequest{Context: &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: mint(beacon.ID)}}, Chunk: &epb.File{Metadata: &epb.FileMetadata{Path: "/failed"}, Chunk: []byte("first")}}))
	require.NoError(t, stream.Send(&c2pb.ReportFileRequest{Chunk: &epb.File{Chunk: []byte("second")}}))
	_, err = stream.CloseAndRecv()
	require.Error(t, err)
	require.Zero(t, graph.HostFile.Query().CountX(ctx))
	require.NotEmpty(t, store.key)
	_, err = store.NewReader(ctx, store.key)
	require.ErrorIs(t, err, filestorage.ErrNotFound)
}

func TestReportFileSplitMetadata(t *testing.T) {
	ctx := context.Background()
	store := mem.New()
	client, graph, close, mint := c2test.NewWithFileStorage(t, store)
	defer close()
	beacon := c2test.NewRandomBeacon(ctx, graph)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	stream, err := client.ReportFile(ctx)
	require.NoError(t, err)
	require.NoError(t, stream.Send(&c2pb.ReportFileRequest{Context: &c2pb.ReportFileRequest_TaskContext{TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: mint(beacon.ID)}}, Chunk: &epb.File{Chunk: []byte("first")}}))
	require.NoError(t, stream.Send(&c2pb.ReportFileRequest{Chunk: &epb.File{Metadata: &epb.FileMetadata{Path: "/split"}, Chunk: []byte("second")}}))
	_, err = stream.CloseAndRecv()
	require.NoError(t, err)
	file := graph.HostFile.Query().OnlyX(ctx)
	require.Equal(t, uint64(11), file.Size)
	rc, err := store.NewReader(ctx, file.StorageKey)
	require.NoError(t, err)
	data, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.NoError(t, rc.Close())
	require.Equal(t, []byte("firstsecond"), data)
}
