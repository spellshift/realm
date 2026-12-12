package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha1"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	entsql "entgo.io/ent/dialect/sql"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/mem"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"realm.pub/tavern/internal/builder"
	"realm.pub/tavern/internal/builder/builderpb"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/ent/buildprofile"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/ent/host"
	"realm.pub/tavern/internal/ent/hostfile"
	"realm.pub/tavern/internal/ent/screenshot"
	"realm.pub/tavern/internal/filestorage/local"
	tavernhttp "realm.pub/tavern/internal/http"
)

type c2ClientCodec struct {
	clientPriv *ecdh.PrivateKey
	serverPub  *ecdh.PublicKey
}

func (c *c2ClientCodec) Name() string { return "xchacha20-poly1305" }

func (c *c2ClientCodec) Marshal(v any) (mem.BufferSlice, error) {
	msg, ok := v.(proto.Message)
	if !ok {
		return nil, fmt.Errorf("unexpected message type %T", v)
	}
	raw, err := proto.Marshal(msg)
	if err != nil {
		return nil, err
	}
	shared, err := c.clientPriv.ECDH(c.serverPub)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(shared)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	sealed := aead.Seal(nonce, nonce, raw, nil)
	out := append(c.clientPriv.PublicKey().Bytes(), sealed...)
	return mem.BufferSlice{mem.SliceBuffer(out)}, nil
}

func (c *c2ClientCodec) Unmarshal(buf mem.BufferSlice, v any) error {
	msg, ok := v.(proto.Message)
	if !ok {
		return fmt.Errorf("unexpected message type %T", v)
	}
	raw := buf.Materialize()
	const pubKeyLen = 32
	if len(raw) < pubKeyLen {
		return fmt.Errorf("encrypted frame too short: %d", len(raw))
	}
	shared, err := c.clientPriv.ECDH(c.serverPub)
	if err != nil {
		return err
	}
	aead, err := chacha20poly1305.NewX(shared)
	if err != nil {
		return err
	}
	payload := raw[pubKeyLen:]
	if len(payload) < aead.NonceSize() {
		return fmt.Errorf("encrypted payload missing nonce: %d", len(payload))
	}
	plain, err := aead.Open(nil, payload[:aead.NonceSize()], payload[aead.NonceSize():], nil)
	if err != nil {
		return err
	}
	return proto.Unmarshal(plain, msg)
}

var _ encoding.CodecV2 = (*c2ClientCodec)(nil)

type e2eEnv struct {
	t          *testing.T
	ctx        context.Context
	srv        *Server
	graph      *ent.Client
	store      *local.Store
	storageDir string
	addr       string
	baseURL    string
	httpClient *http.Client
	c2Client   c2pb.C2Client
}

func startE2EServer(t *testing.T) *e2eEnv {
	t.Helper()

	t.Setenv(EnvSecretsManagerPath.Key, filepath.Join(t.TempDir(), "secrets"))
	t.Setenv(EnvDisableDefaultTomes.Key, "1")
	t.Setenv(EnvEnableTestData.Key, "")
	t.Setenv(EnvEnableTestRunAndExit.Key, "")
	t.Setenv(EnvResourcePrefix.Key, "tavern")
	t.Setenv(EnvGCPProjectID.Key, "")
	t.Setenv(EnvOAuthClientID.Key, "")
	t.Setenv(EnvOAuthClientSecret.Key, "")
	t.Setenv(EnvOAuthDomain.Key, "")
	t.Setenv(EnvOAuthProxyURL.Key, "")
	t.Setenv(EnvSchedulerURI.Key, "mem://")
	t.Setenv(EnvPubSubTopicShellInput.Key, "mem://shell_input")
	t.Setenv(EnvPubSubSubscriptionShellInput.Key, "mem://shell_input")
	t.Setenv(EnvPubSubTopicShellOutput.Key, "mem://shell_output")
	t.Setenv(EnvPubSubSubscriptionShellOutput.Key, "mem://shell_output")

	storageDir := t.TempDir()
	store, err := local.New(storageDir)
	require.NoError(t, err)
	t.Cleanup(func() {
		require.NoError(t, store.Close())
	})

	sqlDB := enttest.NewDB(t)
	drv := entsql.OpenDB("sqlite3", sqlDB)
	graph := ent.NewClient(ent.Driver(&utcDriver{Driver: drv}))

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := lis.Addr().String()

	ctx, cancel := context.WithCancel(context.Background())
	srv, err := NewServer(
		ctx,
		ConfigureMySQLFromClient(graph),
		ConfigureFileStorage(store),
		ConfigureHTTPServerFromEnv(func(s *http.Server) { s.Addr = addr }),
	)
	if err != nil {
		cancel()
		_ = lis.Close()
		require.NoError(t, err)
	}

	serveErr := make(chan error, 1)
	go func() {
		err := srv.HTTP.Serve(lis)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
			return
		}
		serveErr <- nil
	}()
	t.Cleanup(func() {
		cancel()
		require.NoError(t, srv.Close())
		require.NoError(t, <-serveErr)
	})

	serverPub, err := GetPubKey()
	require.NoError(t, err)
	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	c2Conn, err := grpc.NewClient(
		addr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.ForceCodecV2(&c2ClientCodec{
			clientPriv: clientPriv,
			serverPub:  serverPub,
		})),
	)
	require.NoError(t, err)
	t.Cleanup(func() {
		_ = c2Conn.Close()
	})

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)

	httpClient := &http.Client{
		Jar:       jar,
		Transport: http.DefaultTransport.(*http.Transport).Clone(),
		Timeout:   30 * time.Second,
	}
	t.Cleanup(httpClient.CloseIdleConnections)

	return &e2eEnv{
		t:          t,
		ctx:        ctx,
		srv:        srv,
		graph:      graph,
		store:      store,
		storageDir: storageDir,
		addr:       addr,
		baseURL:    "http://" + addr,
		httpClient: httpClient,
		c2Client:   c2pb.NewC2Client(c2Conn),
	}
}

func (e *e2eEnv) graphqlDo(query string, variables map[string]any, out any) {
	e.t.Helper()
	payload, err := json.Marshal(map[string]any{
		"query":     query,
		"variables": variables,
	})
	require.NoError(e.t, err)

	resp, err := e.httpClient.Post(e.baseURL+"/graphql", "application/json", bytes.NewReader(payload))
	require.NoError(e.t, err)
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	require.NoError(e.t, err)
	require.Equal(e.t, http.StatusOK, resp.StatusCode, string(body))

	var envelope struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	require.NoError(e.t, json.Unmarshal(body, &envelope), string(body))
	require.Empty(e.t, envelope.Errors, "graphql errors: %s", string(body))
	if out != nil {
		require.NoError(e.t, json.Unmarshal(envelope.Data, out), string(body))
	}
}

func (e *e2eEnv) httpGet(path string, headers map[string]string) (*http.Response, []byte) {
	e.t.Helper()
	req, err := http.NewRequestWithContext(e.ctx, http.MethodGet, e.baseURL+path, nil)
	require.NoError(e.t, err)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := e.httpClient.Do(req)
	require.NoError(e.t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(e.t, err)
	return resp, body
}

func (e *e2eEnv) registerBeaconAndClaimTask(beaconID, hostID string) (int64, string, int) {
	e.t.Helper()
	beaconReq := &c2pb.Beacon{
		Identifier: beaconID,
		Principal:  "root",
		Agent:      &c2pb.Agent{Identifier: "imix"},
		Host: &c2pb.Host{
			Identifier: hostID,
			Name:       "host-" + hostID,
			Platform:   c2pb.Host_PLATFORM_LINUX,
			PrimaryIp:  "10.0.0.10",
		},
		AvailableTransports: &c2pb.AvailableTransports{
			ActiveIndex: 0,
			Transports: []*c2pb.Transport{
				{Uri: e.baseURL, Interval: 5, Type: c2pb.Transport_TRANSPORT_GRPC},
			},
		},
	}

	// Register host and beacon via real ClaimTasks RPC.
	_, err := e.c2Client.ClaimTasks(e.ctx, &c2pb.ClaimTasksRequest{Beacon: beaconReq})
	require.NoError(e.t, err)

	h, err := e.graph.Host.Query().Where(host.IdentifierEQ(hostID)).WithBeacons().Only(e.ctx)
	require.NoError(e.t, err)
	require.Len(e.t, h.Edges.Beacons, 1)

	var tomeResp struct {
		CreateTome struct {
			ID string `json:"id"`
		} `json:"createTome"`
	}
	e.graphqlDo(`mutation($input: CreateTomeInput!) { createTome(input: $input) { id } }`, map[string]any{
		"input": map[string]any{
			"name":        "e2e-tome-" + beaconID,
			"description": "e2e test tome",
			"author":      "e2e",
			"eldritch":    "print('ok')",
		},
	}, &tomeResp)

	e.graphqlDo(`mutation($beaconIDs: [ID!]!, $input: CreateQuestInput!) { createQuest(beaconIDs: $beaconIDs, input: $input) { id } }`, map[string]any{
		"beaconIDs": []string{strconv.Itoa(h.Edges.Beacons[0].ID)},
		"input": map[string]any{
			"name":   "e2e-quest-" + beaconID,
			"tomeID": tomeResp.CreateTome.ID,
		},
	}, nil)

	claimResp, err := e.c2Client.ClaimTasks(e.ctx, &c2pb.ClaimTasksRequest{Beacon: beaconReq})
	require.NoError(e.t, err)
	require.Len(e.t, claimResp.Tasks, 1)
	return claimResp.Tasks[0].Id, claimResp.Tasks[0].Jwt, h.ID
}

func (e *e2eEnv) reportFileChunks(taskID int64, jwt string, path string, kind c2pb.ReportFileKind, chunks [][]byte) error {
	stream, err := e.c2Client.ReportFile(e.ctx)
	if err != nil {
		return err
	}
	for i, chunk := range chunks {
		req := &c2pb.ReportFileRequest{
			Chunk: &epb.File{Chunk: chunk},
		}
		if i == 0 {
			req.Kind = kind
			req.Context = &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: taskID, Jwt: jwt},
			}
			req.Chunk.Metadata = &epb.FileMetadata{
				Path:        path,
				Owner:       "root",
				Group:       "root",
				Permissions: "0644",
			}
		}
		if err := stream.Send(req); err != nil {
			return err
		}
	}
	_, err = stream.CloseAndRecv()
	return err
}

func (e *e2eEnv) uploadAssetChunks(name string, chunks [][]byte) int {
	e.t.Helper()
	var assetID int
	total := len(chunks)
	for i, chunk := range chunks {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		require.NoError(e.t, mw.WriteField("fileName", name))
		if total > 1 {
			require.NoError(e.t, mw.WriteField("chunkIndex", strconv.Itoa(i)))
			require.NoError(e.t, mw.WriteField("totalChunks", strconv.Itoa(total)))
		}
		part, err := mw.CreateFormFile("fileContent", name)
		require.NoError(e.t, err)
		_, err = part.Write(chunk)
		require.NoError(e.t, err)
		require.NoError(e.t, mw.Close())

		req, err := http.NewRequestWithContext(e.ctx, http.MethodPost, e.baseURL+"/cdn/upload", &body)
		require.NoError(e.t, err)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		resp, err := e.httpClient.Do(req)
		require.NoError(e.t, err)
		respBody, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		require.NoError(e.t, err)
		require.Equal(e.t, http.StatusOK, resp.StatusCode, string(respBody))

		if i == total-1 {
			var parsed struct {
				Data struct {
					Asset struct {
						ID int `json:"id"`
					} `json:"asset"`
				} `json:"data"`
			}
			require.NoError(e.t, json.Unmarshal(respBody, &parsed), string(respBody))
			assetID = parsed.Data.Asset.ID
		}
	}
	require.NotZero(e.t, assetID)
	return assetID
}

func (e *e2eEnv) storagePath(key string) string {
	return filepath.Join(e.storageDir, filepath.FromSlash(key))
}

func (e *e2eEnv) tryListDiskFiles() ([]string, error) {
	var files []string
	err := filepath.WalkDir(e.storageDir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(e.storageDir, path)
		if err != nil {
			return err
		}
		files = append(files, filepath.ToSlash(rel))
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

func (e *e2eEnv) listDiskFiles() []string {
	e.t.Helper()
	files, err := e.tryListDiskFiles()
	require.NoError(e.t, err)
	return files
}

func sha1Hex(data []byte) string {
	sum := sha1.Sum(data)
	return hex.EncodeToString(sum[:])
}

func makeTestPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{
				R: uint8((x * 255) / max(1, width)),
				G: uint8((y * 255) / max(1, height)),
				B: 128,
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	require.NoError(t, png.Encode(&buf, img))
	return buf.Bytes()
}

func TestFileStorageE2E(t *testing.T) {
	t.Run("HostFileLifecycle", func(t *testing.T) {
		env := startE2EServer(t)
		taskID, jwt, hostID := env.registerBeaconAndClaimTask("beacon-hf", "host-hf")

		// 1. Multi-chunk UTF-8 text: 4-byte rune split across chunk1/chunk2 and another straddling the 100 KiB preview cap.
		runeBytes := []byte("🌍")
		chunk1 := append(bytes.Repeat([]byte("a"), 1000), runeBytes[:2]...)
		chunk2 := append(append(append([]byte(nil), runeBytes[2:]...), bytes.Repeat([]byte("b"), 100*1024-1006)...), runeBytes...)
		chunk3 := []byte("日本語テスト-tail")
		utf8Payload := append(append(append([]byte(nil), chunk1...), chunk2...), chunk3...)
		require.True(t, utf8.Valid(utf8Payload))

		require.NoError(t, env.reportFileChunks(taskID, jwt, "/etc/utf8.txt", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, [][]byte{chunk1, chunk2, chunk3}))

		utf8Row, err := env.graph.HostFile.Query().Where(hostfile.Path("/etc/utf8.txt")).Only(env.ctx)
		require.NoError(t, err)
		require.NotEmpty(t, utf8Row.StorageKey)
		require.Equal(t, uint64(len(utf8Payload)), utf8Row.Size)
		require.Equal(t, sha1Hex(utf8Payload), utf8Row.Hash)
		require.Equal(t, hostfile.PreviewTypeTEXT, utf8Row.PreviewType)
		require.Equal(t, utf8Payload[:100*1024-2], utf8Row.Preview)
		require.True(t, utf8.Valid(utf8Row.Preview))
		require.FileExists(t, env.storagePath(utf8Row.StorageKey))

		// Verify GET /cdn/hostfiles/{id} bytes, Etag, and If-None-Match 304.
		resp, got := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", utf8Row.ID), nil)
		require.Equal(t, http.StatusOK, resp.StatusCode)
		require.Equal(t, utf8Row.Hash, resp.Header.Get(cdn.HeaderEtag))
		require.Equal(t, utf8Payload, got)

		resp304, body304 := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", utf8Row.ID), map[string]string{
			cdn.HeaderIfNoneMatch: utf8Row.Hash,
		})
		require.Equal(t, http.StatusNotModified, resp304.StatusCode)
		require.Empty(t, body304)

		// 2. Multi-chunk binary file (non-UTF-8 -> PreviewTypeNONE).
		binChunk1 := append([]byte{0xff, 0xfe, 0x00, 0x80}, bytes.Repeat([]byte{0xab, 0xcd}, 4096)...)
		binChunk2 := bytes.Repeat([]byte{0xde, 0xad, 0xbe, 0xef}, 4096)
		binPayload := append(append([]byte(nil), binChunk1...), binChunk2...)
		require.NoError(t, env.reportFileChunks(taskID, jwt, "/bin/blob.bin", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, [][]byte{binChunk1, binChunk2}))

		binRow, err := env.graph.HostFile.Query().Where(hostfile.Path("/bin/blob.bin")).Only(env.ctx)
		require.NoError(t, err)
		require.NotEmpty(t, binRow.StorageKey)
		require.Equal(t, uint64(len(binPayload)), binRow.Size)
		require.Equal(t, sha1Hex(binPayload), binRow.Hash)
		require.Equal(t, hostfile.PreviewTypeNONE, binRow.PreviewType)
		require.Empty(t, binRow.Preview)

		respBin, gotBin := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", binRow.ID), nil)
		require.Equal(t, http.StatusOK, respBin.StatusCode)
		require.Equal(t, binRow.Hash, respBin.Header.Get(cdn.HeaderEtag))
		require.Equal(t, binPayload, gotBin)

		// 3. Versioning: re-report same (host, path) -> Host.files points to new file AND both IDs remain downloadable.
		v2Payload := []byte("version-two-content-for-utf8-path")
		require.NoError(t, env.reportFileChunks(taskID, jwt, "/etc/utf8.txt", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, [][]byte{v2Payload[:12], v2Payload[12:]}))

		currentFiles, err := env.graph.Host.Query().Where(host.ID(hostID)).QueryFiles().Where(hostfile.Path("/etc/utf8.txt")).All(env.ctx)
		require.NoError(t, err)
		require.Len(t, currentFiles, 1)
		v2Row := currentFiles[0]
		require.NotEqual(t, utf8Row.ID, v2Row.ID)
		require.NotEqual(t, utf8Row.StorageKey, v2Row.StorageKey)

		respV1, gotV1 := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", utf8Row.ID), nil)
		require.Equal(t, http.StatusOK, respV1.StatusCode)
		require.Equal(t, utf8Payload, gotV1)
		respV2, gotV2 := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", v2Row.ID), nil)
		require.Equal(t, http.StatusOK, respV2.StatusCode)
		require.Equal(t, v2Payload, gotV2)

		// 4. Concurrent double-writes to the same (host, path).
		concPath := "/var/log/concurrent.log"
		concA := bytes.Repeat([]byte("AAAA"), 8192)
		concB := bytes.Repeat([]byte("BBBB"), 8192)
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for _, payload := range [][]byte{concA, concB} {
			wg.Add(1)
			go func(p []byte) {
				defer wg.Done()
				mid := len(p) / 2
				errs <- env.reportFileChunks(taskID, jwt, concPath, c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, [][]byte{p[:mid], p[mid:]})
			}(payload)
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			require.NoError(t, err)
		}

		concRows, err := env.graph.HostFile.Query().Where(hostfile.Path(concPath)).All(env.ctx)
		require.NoError(t, err)
		require.Len(t, concRows, 2)
		require.NotEqual(t, concRows[0].StorageKey, concRows[1].StorageKey)
		gotHashes := map[string]bool{}
		for _, row := range concRows {
			respC, dataC := env.httpGet(fmt.Sprintf("/cdn/hostfiles/%d", row.ID), nil)
			require.Equal(t, http.StatusOK, respC.StatusCode)
			require.Equal(t, row.Hash, sha1Hex(dataC))
			gotHashes[row.Hash] = true
		}
		require.True(t, gotHashes[sha1Hex(concA)])
		require.True(t, gotHashes[sha1Hex(concB)])
		concCurrent, err := env.graph.Host.Query().Where(host.ID(hostID)).QueryFiles().Where(hostfile.Path(concPath)).All(env.ctx)
		require.NoError(t, err)
		require.Len(t, concCurrent, 1)

		// 5. Aborted mid-stream upload leaves no DB row, no file on disk, and preserves previous Host.files.
		countBefore, err := env.graph.HostFile.Query().Count(env.ctx)
		require.NoError(t, err)
		diskBefore := env.listDiskFiles()

		abortCtx, abortCancel := context.WithCancel(env.ctx)
		abortStream, err := env.c2Client.ReportFile(abortCtx)
		require.NoError(t, err)
		require.NoError(t, abortStream.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: taskID, Jwt: jwt},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{Path: "/etc/utf8.txt"},
				Chunk:    bytes.Repeat([]byte("partial-"), 4096),
			},
		}))

		// Wait until server has opened the temporary storage file on disk before aborting.
		require.Eventually(t, func() bool {
			files, err := env.tryListDiskFiles()
			if err != nil {
				return false
			}
			for _, f := range files {
				if strings.Contains(filepath.Base(f), ".tmp-") {
					return true
				}
			}
			return false
		}, 5*time.Second, 10*time.Millisecond)

		abortCancel()
		_, abortErr := abortStream.CloseAndRecv()
		require.Error(t, abortErr)

		require.Eventually(t, func() bool {
			files, err := env.tryListDiskFiles()
			return err == nil && len(files) == len(diskBefore)
		}, 5*time.Second, 10*time.Millisecond)
		require.Equal(t, diskBefore, env.listDiskFiles())

		countAfter, err := env.graph.HostFile.Query().Count(env.ctx)
		require.NoError(t, err)
		require.Equal(t, countBefore, countAfter)

		currentAfterAbort, err := env.graph.Host.Query().Where(host.ID(hostID)).QueryFiles().Where(hostfile.Path("/etc/utf8.txt")).Only(env.ctx)
		require.NoError(t, err)
		require.Equal(t, v2Row.ID, currentAfterAbort.ID)
	})

	t.Run("ScreenshotLifecycle", func(t *testing.T) {
		env := startE2EServer(t)
		taskID, jwt, hostID := env.registerBeaconAndClaimTask("beacon-ss", "host-ss")

		// 1. Valid PNG streamed in multiple chunks -> verify StorageKey + Thumbnail.
		pngData := makeTestPNG(t, 640, 480)
		mid := len(pngData) / 2
		require.NoError(t, env.reportFileChunks(taskID, jwt, "desktop.png", c2pb.ReportFileKind_REPORT_FILE_KIND_SCREENSHOT, [][]byte{pngData[:mid], pngData[mid:]}))

		ss, err := env.graph.Screenshot.Query().Where(screenshot.Name("desktop.png")).Only(env.ctx)
		require.NoError(t, err)
		require.NotEmpty(t, ss.StorageKey)
		require.Equal(t, uint64(len(pngData)), ss.Size)
		require.Equal(t, sha1Hex(pngData), ss.Hash)
		require.NotEmpty(t, ss.Thumbnail)
		require.FileExists(t, env.storagePath(ss.StorageKey))

		thumbImg, err := png.Decode(bytes.NewReader(ss.Thumbnail))
		require.NoError(t, err)
		require.LessOrEqual(t, thumbImg.Bounds().Dx(), 320)
		require.LessOrEqual(t, thumbImg.Bounds().Dy(), 240)

		// Download full PNG + Etag + 304.
		respFull, gotFull := env.httpGet(fmt.Sprintf("/cdn/screenshots/%d", ss.ID), nil)
		require.Equal(t, http.StatusOK, respFull.StatusCode)
		require.Equal(t, "image/png", respFull.Header.Get("Content-Type"))
		require.Equal(t, ss.Hash, respFull.Header.Get(cdn.HeaderEtag))
		require.Equal(t, pngData, gotFull)

		resp304, _ := env.httpGet(fmt.Sprintf("/cdn/screenshots/%d", ss.ID), map[string]string{
			cdn.HeaderIfNoneMatch: ss.Hash,
		})
		require.Equal(t, http.StatusNotModified, resp304.StatusCode)

		// Download thumbnail.
		respThumb, gotThumb := env.httpGet(fmt.Sprintf("/cdn/screenshots/thumbnail/%d", ss.ID), nil)
		require.Equal(t, http.StatusOK, respThumb.StatusCode)
		require.Equal(t, "image/png", respThumb.Header.Get("Content-Type"))
		require.Equal(t, ss.Hash, respThumb.Header.Get(cdn.HeaderEtag))
		require.Equal(t, ss.Thumbnail, gotThumb)

		// 2. Non-PNG screenshot -> no thumbnail generated -> thumbnail endpoint falls back to full content from storage.
		fallbackData := []byte("raw-non-png-screenshot-fallback-bytes")
		require.NoError(t, env.reportFileChunks(taskID, jwt, "raw.bin", c2pb.ReportFileKind_REPORT_FILE_KIND_SCREENSHOT, [][]byte{fallbackData[:10], fallbackData[10:]}))

		ssFallback, err := env.graph.Screenshot.Query().Where(screenshot.Name("raw.bin")).Only(env.ctx)
		require.NoError(t, err)
		require.NotEmpty(t, ssFallback.StorageKey)
		require.Empty(t, ssFallback.Thumbnail)

		respFB, gotFB := env.httpGet(fmt.Sprintf("/cdn/screenshots/thumbnail/%d", ssFallback.ID), nil)
		require.Equal(t, http.StatusOK, respFB.StatusCode)
		require.Equal(t, fallbackData, gotFB)

		// 3. Host ZIP archive contains both screenshots with exact bytes.
		respZip, zipBytes := env.httpGet(fmt.Sprintf("/cdn/screenshots/all/%d", hostID), nil)
		require.Equal(t, http.StatusOK, respZip.StatusCode)
		require.Equal(t, "application/zip", respZip.Header.Get("Content-Type"))

		zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
		require.NoError(t, err)
		entries := map[string][]byte{}
		for _, f := range zr.File {
			rc, err := f.Open()
			require.NoError(t, err)
			data, err := io.ReadAll(rc)
			require.NoError(t, rc.Close())
			require.NoError(t, err)
			entries[f.Name] = data
		}
		require.Len(t, entries, 2)
		require.Equal(t, pngData, entries[fmt.Sprintf("%d-desktop.png", ss.ID)])
		require.Equal(t, fallbackData, entries[fmt.Sprintf("%d-raw.bin", ssFallback.ID)])
	})

	t.Run("AssetLifecycle", func(t *testing.T) {
		env := startE2EServer(t)
		taskID, jwt, _ := env.registerBeaconAndClaimTask("beacon-asset", "host-asset")

		// 1. Multi-chunk HTTP POST /cdn/upload (> 1 MiB so FetchAsset streams multiple chunks too).
		c0 := bytes.Repeat([]byte("chunk0-"), 90000) // ~630 KiB
		c1 := bytes.Repeat([]byte("chunk1-"), 90000) // ~630 KiB
		c2 := bytes.Repeat([]byte("chunk2-"), 40000) // ~280 KiB
		payloadV1 := append(append(append([]byte(nil), c0...), c1...), c2...)

		assetID := env.uploadAssetChunks("e2e-payload.bin", [][]byte{c0, c1, c2})
		a1, err := env.graph.Asset.Get(env.ctx, assetID)
		require.NoError(t, err)
		require.Equal(t, asset.StatusFINISHED, a1.Status)
		require.NotEmpty(t, a1.StorageKey)
		require.Equal(t, len(payloadV1), a1.Size)
		require.Equal(t, sha1Hex(payloadV1), a1.Hash)
		require.FileExists(t, env.storagePath(a1.StorageKey))

		// 2. Download via /assets/download/{name}.
		respDL, gotDL := env.httpGet("/assets/download/e2e-payload.bin", nil)
		require.Equal(t, http.StatusOK, respDL.StatusCode)
		require.Equal(t, a1.Hash, respDL.Header.Get(cdn.HeaderEtag))
		require.Equal(t, payloadV1, gotDL)

		resp304, _ := env.httpGet("/assets/download/e2e-payload.bin", map[string]string{
			cdn.HeaderIfNoneMatch: a1.Hash,
		})
		require.Equal(t, http.StatusNotModified, resp304.StatusCode)

		// 3. Download via time/limit-bounded /cdn/{linkPath}.
		var linkResp struct {
			CreateLink struct {
				ID   string `json:"id"`
				Path string `json:"path"`
			} `json:"createLink"`
		}
		env.createLink(assetID, "e2e-limited-link", time.Now().UTC().Add(time.Hour), 1, &linkResp)

		respLink1, gotLink1 := env.httpGet("/cdn/"+linkResp.CreateLink.Path, nil)
		require.Equal(t, http.StatusOK, respLink1.StatusCode)
		require.Equal(t, a1.Hash, respLink1.Header.Get(cdn.HeaderEtag))
		require.Equal(t, payloadV1, gotLink1)

		respLink2, _ := env.httpGet("/cdn/"+linkResp.CreateLink.Path, nil)
		require.Equal(t, http.StatusNotFound, respLink2.StatusCode)

		var expiredLinkResp struct {
			CreateLink struct {
				Path string `json:"path"`
			} `json:"createLink"`
		}
		env.createLink(assetID, "e2e-expired-link", time.Now().UTC().Add(-time.Minute), 5, &expiredLinkResp)
		respExpired, _ := env.httpGet("/cdn/"+expiredLinkResp.CreateLink.Path, nil)
		require.Equal(t, http.StatusNotFound, respExpired.StatusCode)

		// 4. Download via gRPC C2.FetchAsset (verify headers + multi-chunk bytes).
		fetchStream, err := env.c2Client.FetchAsset(env.ctx, &c2pb.FetchAssetRequest{
			Name: "e2e-payload.bin",
			Context: &c2pb.FetchAssetRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: taskID, Jwt: jwt},
			},
		})
		require.NoError(t, err)
		hdr, err := fetchStream.Header()
		require.NoError(t, err)
		require.Equal(t, []string{a1.Hash}, hdr.Get("sha1-checksum"))
		require.Equal(t, []string{strconv.Itoa(len(payloadV1))}, hdr.Get("file-size"))

		var fetched bytes.Buffer
		chunkCount := 0
		for {
			msg, err := fetchStream.Recv()
			if err == io.EOF {
				break
			}
			require.NoError(t, err)
			fetched.Write(msg.Chunk)
			chunkCount++
		}
		require.Greater(t, chunkCount, 1)
		require.Equal(t, payloadV1, fetched.Bytes())

		// 5. Overwrite via POST /cdn/upload with same name -> new bytes, new StorageKey, old file deleted on disk.
		oldKey := a1.StorageKey
		payloadV2 := []byte("overwritten-asset-v2-payload")
		overwriteID := env.uploadAssetChunks("e2e-payload.bin", [][]byte{payloadV2[:10], payloadV2[10:]})
		require.Equal(t, assetID, overwriteID)

		a2, err := env.graph.Asset.Get(env.ctx, assetID)
		require.NoError(t, err)
		require.NotEqual(t, oldKey, a2.StorageKey)
		require.Equal(t, len(payloadV2), a2.Size)
		require.Equal(t, sha1Hex(payloadV2), a2.Hash)
		require.FileExists(t, env.storagePath(a2.StorageKey))
		require.NoFileExists(t, env.storagePath(oldKey))

		respOver, gotOver := env.httpGet("/assets/download/e2e-payload.bin", nil)
		require.Equal(t, http.StatusOK, respOver.StatusCode)
		require.Equal(t, payloadV2, gotOver)

		// 6. GraphQL deleteAsset removes DB row and backing file on disk.
		delPayload := []byte("asset-to-be-deleted")
		delAssetID := env.uploadAssetChunks("e2e-delete-me.bin", [][]byte{delPayload})
		delAsset, err := env.graph.Asset.Get(env.ctx, delAssetID)
		require.NoError(t, err)
		require.FileExists(t, env.storagePath(delAsset.StorageKey))

		env.graphqlDo(`mutation($id: ID!) { deleteAsset(assetID: $id) }`, map[string]any{
			"id": strconv.Itoa(delAssetID),
		}, nil)

		_, err = env.graph.Asset.Get(env.ctx, delAssetID)
		require.True(t, ent.IsNotFound(err))
		require.NoFileExists(t, env.storagePath(delAsset.StorageKey))
		respGone, _ := env.httpGet("/assets/download/e2e-delete-me.bin", nil)
		require.Equal(t, http.StatusNotFound, respGone.StatusCode)

		// 7. GraphQL dropAllData deletes HostFile & Screenshot rows + backing files while preserving Assets.
		require.NoError(t, env.reportFileChunks(taskID, jwt, "/tmp/drop-file.txt", c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED, [][]byte{[]byte("drop-me")}))
		require.NoError(t, env.reportFileChunks(taskID, jwt, "drop.png", c2pb.ReportFileKind_REPORT_FILE_KIND_SCREENSHOT, [][]byte{makeTestPNG(t, 64, 64)}))

		hfRow, err := env.graph.HostFile.Query().Where(hostfile.Path("/tmp/drop-file.txt")).Only(env.ctx)
		require.NoError(t, err)
		ssRow, err := env.graph.Screenshot.Query().Where(screenshot.Name("drop.png")).Only(env.ctx)
		require.NoError(t, err)
		require.FileExists(t, env.storagePath(hfRow.StorageKey))
		require.FileExists(t, env.storagePath(ssRow.StorageKey))

		var dropResp struct {
			DropAllData bool `json:"dropAllData"`
		}
		env.graphqlDo(`mutation { dropAllData }`, nil, &dropResp)
		require.True(t, dropResp.DropAllData)

		hfCount, err := env.graph.HostFile.Query().Count(env.ctx)
		require.NoError(t, err)
		require.Zero(t, hfCount)
		ssCount, err := env.graph.Screenshot.Query().Count(env.ctx)
		require.NoError(t, err)
		require.Zero(t, ssCount)
		require.NoFileExists(t, env.storagePath(hfRow.StorageKey))
		require.NoFileExists(t, env.storagePath(ssRow.StorageKey))

		// Asset row and backing file remain intact and downloadable.
		stillThere, err := env.graph.Asset.Get(env.ctx, assetID)
		require.NoError(t, err)
		require.Equal(t, a2.StorageKey, stillThere.StorageKey)
		require.FileExists(t, env.storagePath(stillThere.StorageKey))
		respIntact, gotIntact := env.httpGet("/assets/download/e2e-payload.bin", nil)
		require.Equal(t, http.StatusOK, respIntact.StatusCode)
		require.Equal(t, payloadV2, gotIntact)
	})

	t.Run("BuilderLifecycle", func(t *testing.T) {
		env := startE2EServer(t)

		// 1. Create enrollment token via GraphQL and enroll a real builder over HTTP.
		var tokResp struct {
			Token string `json:"createBuilderEnrollmentToken"`
		}
		env.graphqlDo(`mutation { createBuilderEnrollmentToken }`, nil, &tokResp)
		require.NotEmpty(t, tokResp.Token)

		_, builderPriv, err := ed25519.GenerateKey(rand.Reader)
		require.NoError(t, err)
		keyDER, err := x509.MarshalPKCS8PrivateKey(builderPriv)
		require.NoError(t, err)
		keyPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}))
		csrDER, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{}, builderPriv)
		require.NoError(t, err)
		csrPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: csrDER}))

		pollInterval := 30
		enrollReqBody, err := json.Marshal(tavernhttp.BuilderEnrollRequest{
			Token:            tokResp.Token,
			CSR:              csrPEM,
			SupportedTargets: []string{"linux"},
			Upstream:         env.baseURL,
			PollInterval:     &pollInterval,
			Executor:         "local",
		})
		require.NoError(t, err)

		enrollResp, err := env.httpClient.Post(env.baseURL+"/auth/builder/enroll", "application/json", bytes.NewReader(enrollReqBody))
		require.NoError(t, err)
		enrollBody, err := io.ReadAll(enrollResp.Body)
		enrollResp.Body.Close()
		require.NoError(t, err)
		require.Equal(t, http.StatusOK, enrollResp.StatusCode, string(enrollBody))

		var enrolled tavernhttp.BuilderEnrollResponse
		require.NoError(t, json.Unmarshal(enrollBody, &enrolled))
		require.NotEmpty(t, enrolled.BuilderID)
		require.NotEmpty(t, enrolled.MTLSCert)

		idPath := filepath.Join(t.TempDir(), "builder.identity")
		require.NoError(t, builder.SaveIdentity(idPath, &builder.Identity{
			ID:          enrolled.BuilderID,
			Certificate: enrolled.MTLSCert,
			PrivateKey:  keyPEM,
		}))
		creds, err := builder.NewCredentialsFromConfig(&builder.Config{IdentityFile: idPath})
		require.NoError(t, err)

		builderConn, err := grpc.NewClient(
			env.addr,
			grpc.WithTransportCredentials(insecure.NewCredentials()),
			grpc.WithPerRPCCredentials(creds),
		)
		require.NoError(t, err)
		defer builderConn.Close()
		builderClient := builderpb.NewBuilderClient(builderConn)

		// Heartbeat so Tavern considers the builder healthy when creating a build task.
		hbResp, err := builderClient.ClaimBuildTasks(env.ctx, &builderpb.ClaimBuildTasksRequest{Hostname: "e2e-builder"})
		require.NoError(t, err)
		require.Empty(t, hbResp.Tasks)

		// 2. Upload an asset, attach it to a tome, and create a build task via GraphQL.
		tomeAssetBytes := []byte("embedded-tome-asset-payload-1234567890")
		tomeAssetID := env.uploadAssetChunks("builder/helper.bin", [][]byte{tomeAssetBytes})

		const eldritchCode = "print('embedded-build-tome')"
		var tomeResp struct {
			CreateTome struct {
				ID string `json:"id"`
			} `json:"createTome"`
		}
		env.graphqlDo(`mutation($input: CreateTomeInput!) { createTome(input: $input) { id } }`, map[string]any{
			"input": map[string]any{
				"name":        "e2e-build-tome",
				"description": "tome embedded in build",
				"author":      "e2e",
				"eldritch":    eldritchCode,
				"assetIDs":    []string{strconv.Itoa(tomeAssetID)},
			},
		}, &tomeResp)
		tomeID, err := strconv.Atoi(tomeResp.CreateTome.ID)
		require.NoError(t, err)

		defaultProfile, err := env.graph.BuildProfile.Query().Where(buildprofile.Name(builder.DefaultBuildProfileName)).Only(env.ctx)
		require.NoError(t, err)

		var btResp struct {
			CreateBuildTask struct {
				ID       string `json:"id"`
				Artifact struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"artifact"`
			} `json:"createBuildTask"`
		}
		env.graphqlDo(`mutation($input: CreateBuildTaskInput!) { createBuildTask(input: $input) { id artifact { id name } } }`, map[string]any{
			"input": map[string]any{
				"targetOS":  "PLATFORM_LINUX",
				"profileID": strconv.Itoa(defaultProfile.ID),
				"tomes": []map[string]any{
					{"tomeID": tomeResp.CreateTome.ID, "params": "{}"},
				},
			},
		}, &btResp)
		buildTaskID, err := strconv.Atoi(btResp.CreateBuildTask.ID)
		require.NoError(t, err)
		artifactName := btResp.CreateBuildTask.Artifact.Name
		require.NotEmpty(t, artifactName)

		// 3. Claim build task and download frozen tome via Builder.DownloadTome.
		claimResp, err := builderClient.ClaimBuildTasks(env.ctx, &builderpb.ClaimBuildTasksRequest{Hostname: "e2e-builder"})
		require.NoError(t, err)
		require.Len(t, claimResp.Tasks, 1)
		require.Equal(t, int64(buildTaskID), claimResp.Tasks[0].Id)

		tomeStream, err := builderClient.DownloadTome(env.ctx, &builderpb.DownloadTomeRequest{
			TaskId: int64(buildTaskID),
			TomeId: int64(tomeID),
		})
		require.NoError(t, err)
		var tomeTarGz bytes.Buffer
		var tomeName string
		for {
			msg, err := tomeStream.Recv()
			if err == io.EOF {
				break
			}
			require.NoError(t, err)
			if msg.Name != "" {
				tomeName = msg.Name
			}
			tomeTarGz.Write(msg.Chunk)
		}
		require.Equal(t, "e2e-build-tome", tomeName)

		gzr, err := gzip.NewReader(&tomeTarGz)
		require.NoError(t, err)
		tr := tar.NewReader(gzr)
		tarFiles := map[string][]byte{}
		for {
			hdr, err := tr.Next()
			if err == io.EOF {
				break
			}
			require.NoError(t, err)
			data, err := io.ReadAll(tr)
			require.NoError(t, err)
			tarFiles[hdr.Name] = data
		}
		require.NoError(t, gzr.Close())
		require.Equal(t, []byte(eldritchCode), tarFiles["main.eldritch"])
		require.Equal(t, tomeAssetBytes, tarFiles["builder/helper.bin"])

		// 4. Upload multi-chunk build artifact via Builder.UploadBuildArtifact.
		artChunk1 := bytes.Repeat([]byte{0x7f, 'E', 'L', 'F'}, 150000) // ~600 KiB
		artChunk2 := bytes.Repeat([]byte{0x90, 0xc3, 0x01, 0x02}, 150000)
		artChunk3 := []byte("imix-compiled-trailer")
		artifactBytes := append(append(append([]byte(nil), artChunk1...), artChunk2...), artChunk3...)

		uploadArtifact := func(chunks [][]byte) (*builderpb.UploadBuildArtifactResponse, error) {
			stream, err := builderClient.UploadBuildArtifact(env.ctx)
			if err != nil {
				return nil, err
			}
			for i, ch := range chunks {
				req := &builderpb.UploadBuildArtifactRequest{Chunk: ch}
				if i == 0 {
					req.TaskId = int64(buildTaskID)
					req.ArtifactName = "imix"
				}
				if err := stream.Send(req); err != nil {
					if errors.Is(err, io.EOF) {
						return stream.CloseAndRecv()
					}
					return nil, err
				}
			}
			return stream.CloseAndRecv()
		}

		upResp1, err := uploadArtifact([][]byte{artChunk1, artChunk2, artChunk3})
		require.NoError(t, err)
		require.NotZero(t, upResp1.AssetId)

		artAsset, err := env.graph.Asset.Get(env.ctx, int(upResp1.AssetId))
		require.NoError(t, err)
		require.Equal(t, asset.StatusFINISHED, artAsset.Status)
		require.Equal(t, artifactName, artAsset.Name)
		require.Equal(t, len(artifactBytes), artAsset.Size)
		require.Equal(t, sha1Hex(artifactBytes), artAsset.Hash)
		require.FileExists(t, env.storagePath(artAsset.StorageKey))

		diskAfterUpload := env.listDiskFiles()

		// Idempotent retry with identical bytes returns the same asset ID and leaves no extra file on disk.
		upResp2, err := uploadArtifact([][]byte{artChunk1, artChunk2, artChunk3})
		require.NoError(t, err)
		require.Equal(t, upResp1.AssetId, upResp2.AssetId)
		require.Equal(t, diskAfterUpload, env.listDiskFiles())

		// Mismatched retry returns FailedPrecondition and leaves no extra file on disk.
		_, err = uploadArtifact([][]byte{[]byte("different-binary-content")})
		require.Error(t, err)
		require.Equal(t, codes.FailedPrecondition, status.Code(err))
		require.Equal(t, diskAfterUpload, env.listDiskFiles())

		// 5. Download compiled artifact via /assets/download/{name}.
		respArt, gotArt := env.httpGet("/assets/download/"+artifactName, nil)
		require.Equal(t, http.StatusOK, respArt.StatusCode)
		require.Equal(t, artAsset.Hash, respArt.Header.Get(cdn.HeaderEtag))
		require.Equal(t, artifactBytes, gotArt)
	})
}

func (e *e2eEnv) createLink(assetID int, path string, expiresAt time.Time, downloadLimit int, out any) {
	e.t.Helper()
	e.graphqlDo(`mutation($input: CreateLinkInput!) { createLink(input: $input) { id path } }`, map[string]any{
		"input": map[string]any{
			"path":          path,
			"expiresAt":     expiresAt.Format(time.RFC3339),
			"downloadLimit": downloadLimit,
			"assetID":       strconv.Itoa(assetID),
		},
	}, out)
}
