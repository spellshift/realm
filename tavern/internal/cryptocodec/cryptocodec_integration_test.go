package cryptocodec

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/mem"
	"google.golang.org/grpc/test/bufconn"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/epb"
)

type trackingBufferPool struct {
	inner       mem.BufferPool
	gets        atomic.Int64
	puts        atomic.Int64
	invalidGets atomic.Int64
	invalidPuts atomic.Int64
}

func newTrackingBufferPool() *trackingBufferPool {
	return &trackingBufferPool{inner: codecBufferPool}
}

func (p *trackingBufferPool) Get(length int) *[]byte {
	p.gets.Add(1)
	buf := p.inner.Get(length)
	if buf == nil || len(*buf) != length || cap(*buf) < length {
		p.invalidGets.Add(1)
	}
	return buf
}

func (p *trackingBufferPool) Put(buf *[]byte) {
	p.puts.Add(1)
	if buf == nil || cap(*buf) == 0 {
		p.invalidPuts.Add(1)
	}
	p.inner.Put(buf)
}

type clientCryptoCodec struct {
	clientPriv *ecdh.PrivateKey
	serverPub  *ecdh.PublicKey
}

func (c clientCryptoCodec) Name() string {
	return "xchacha20-poly1305"
}

func (c clientCryptoCodec) Marshal(v any) (mem.BufferSlice, error) {
	proto := encoding.GetCodecV2("proto")
	if proto == nil {
		return nil, errors.New("'proto' codec is not registered")
	}
	res, err := proto.Marshal(v)
	if err != nil {
		return nil, err
	}
	defer res.Free()

	shared, err := c.clientPriv.ECDH(c.serverPub)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(shared)
	if err != nil {
		return nil, err
	}

	mat := res.MaterializeToBuffer(mem.DefaultBufferPool())
	defer mat.Free()

	pubBytes := c.clientPriv.PublicKey().Bytes()
	totalLen := len(pubBytes) + aead.NonceSize() + mat.Len() + aead.Overhead()
	out := make([]byte, totalLen)
	sealed, ok := sealInto(out, pubBytes, aead, mat.ReadOnlyData())
	if !ok {
		return nil, errors.New("failed to seal client message")
	}
	return mem.BufferSlice{mem.SliceBuffer(sealed)}, nil
}

func (c clientCryptoCodec) Unmarshal(data mem.BufferSlice, v any) error {
	proto := encoding.GetCodecV2("proto")
	if proto == nil {
		return errors.New("'proto' codec is not registered")
	}
	mat := data.MaterializeToBuffer(mem.DefaultBufferPool())
	defer mat.Free()

	raw := mat.ReadOnlyData()
	pubLen := len(c.clientPriv.PublicKey().Bytes())
	if len(raw) < pubLen {
		return errors.New("server frame shorter than public key")
	}

	shared, err := c.clientPriv.ECDH(c.serverPub)
	if err != nil {
		return err
	}
	aead, err := chacha20poly1305.NewX(shared)
	if err != nil {
		return err
	}

	payload := raw[pubLen:]
	if len(payload) < aead.NonceSize() {
		return errors.New("server frame shorter than nonce")
	}
	plaintext, err := aead.Open(nil, payload[:aead.NonceSize()], payload[aead.NonceSize():], nil)
	if err != nil {
		return err
	}
	if len(plaintext) == 0 {
		return proto.Unmarshal(mem.BufferSlice{}, v)
	}
	return proto.Unmarshal(mem.BufferSlice{mem.SliceBuffer(plaintext)}, v)
}

type testC2Server struct {
	c2pb.UnimplementedC2Server
	received [][]byte
	toSend   [][]byte
}

func (s *testC2Server) ReportFile(stream c2pb.C2_ReportFileServer) error {
	for {
		req, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			return stream.SendAndClose(&c2pb.ReportFileResponse{})
		}
		if err != nil {
			return err
		}
		var chunk []byte
		if req.Chunk != nil {
			chunk = req.Chunk.Chunk
		}
		s.received = append(s.received, chunk)
	}
}

func (s *testC2Server) FetchAsset(_ *c2pb.FetchAssetRequest, stream c2pb.C2_FetchAssetServer) error {
	for _, chunk := range s.toSend {
		if err := stream.Send(&c2pb.FetchAssetResponse{Chunk: chunk}); err != nil {
			return err
		}
	}
	return nil
}

func TestStreamDecryptCodec_GRPCStreamingIntegration(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	makeChunk := func(size int) []byte {
		b := make([]byte, size)
		_, err := rand.Read(b)
		require.NoError(t, err)
		return b
	}

	uploadChunks := [][]byte{
		nil,
		makeChunk(64),
		makeChunk(1 << 20),
		makeChunk(1 << 20),
		makeChunk(1 << 20),
	}
	downloadChunks := [][]byte{
		nil,
		makeChunk(64),
		makeChunk(1 << 20),
		makeChunk(1 << 20),
		makeChunk(1 << 20),
	}

	pool := newTrackingBufferPool()
	serverCodec := StreamDecryptCodec{
		Csvc: NewCryptoSvc(serverPriv),
		pool: pool,
	}
	srvImpl := &testC2Server{toSend: downloadChunks}

	lis := bufconn.Listen(2 << 20)
	grpcSrv := grpc.NewServer(grpc.ForceServerCodecV2(serverCodec))
	c2pb.RegisterC2Server(grpcSrv, srvImpl)
	go func() {
		_ = grpcSrv.Serve(lis)
	}()

	conn, err := grpc.NewClient(
		"passthrough:///bufnet",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) {
			return lis.Dial()
		}),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.ForceCodecV2(clientCryptoCodec{
			clientPriv: clientPriv,
			serverPub:  serverPriv.PublicKey(),
		})),
	)
	require.NoError(t, err)

	client := c2pb.NewC2Client(conn)
	ctx := context.Background()

	reportStream, err := client.ReportFile(ctx)
	require.NoError(t, err)
	for _, chunk := range uploadChunks {
		req := &c2pb.ReportFileRequest{}
		if chunk != nil {
			req.Chunk = &epb.File{Chunk: chunk}
		}
		require.NoError(t, reportStream.Send(req))
	}
	_, err = reportStream.CloseAndRecv()
	require.NoError(t, err)
	require.Len(t, srvImpl.received, len(uploadChunks))
	for i := range uploadChunks {
		assert.Equal(t, uploadChunks[i], srvImpl.received[i])
	}

	fetchStream, err := client.FetchAsset(ctx, &c2pb.FetchAssetRequest{Name: "payload"})
	require.NoError(t, err)
	var gotDownload [][]byte
	for {
		resp, err := fetchStream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		require.NoError(t, err)
		gotDownload = append(gotDownload, resp.Chunk)
	}
	require.Len(t, gotDownload, len(downloadChunks))
	for i := range downloadChunks {
		assert.Equal(t, downloadChunks[i], gotDownload[i])
	}

	require.NoError(t, conn.Close())
	grpcSrv.GracefulStop()
	_ = lis.Close()

	assert.Greater(t, pool.gets.Load(), int64(0))
	assert.Equal(t, pool.gets.Load(), pool.puts.Load())
	assert.Zero(t, pool.invalidGets.Load())
	assert.Zero(t, pool.invalidPuts.Load())
}

type concurrentC2Server struct {
	c2pb.UnimplementedC2Server
	mu       sync.Mutex
	uploads  map[int64][][]byte
	toSendBy map[string][][]byte
}

func (s *concurrentC2Server) ReportFile(stream c2pb.C2_ReportFileServer) error {
	var taskID int64
	var chunks [][]byte
	for {
		req, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			s.mu.Lock()
			s.uploads[taskID] = chunks
			s.mu.Unlock()
			return stream.SendAndClose(&c2pb.ReportFileResponse{})
		}
		if err != nil {
			return err
		}
		if tc := req.GetTaskContext(); tc != nil {
			taskID = tc.TaskId
		}
		var chunk []byte
		if req.Chunk != nil {
			chunk = req.Chunk.Chunk
		}
		chunks = append(chunks, chunk)
	}
}

func (s *concurrentC2Server) FetchAsset(req *c2pb.FetchAssetRequest, stream c2pb.C2_FetchAssetServer) error {
	for _, chunk := range s.toSendBy[req.Name] {
		if err := stream.Send(&c2pb.FetchAssetResponse{Chunk: chunk}); err != nil {
			return err
		}
	}
	return nil
}

func TestStreamDecryptCodec_GRPCConcurrentMultiClientStreams(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	makeChunk := func(size int) []byte {
		b := make([]byte, size)
		_, err := rand.Read(b)
		require.NoError(t, err)
		return b
	}

	const numClients = 6
	clientPrivs := make([]*ecdh.PrivateKey, numClients)
	uploadByClient := make([][][]byte, numClients)
	downloadByName := make(map[string][][]byte, numClients)

	for i := 0; i < numClients; i++ {
		priv, err := ecdh.X25519().GenerateKey(rand.Reader)
		require.NoError(t, err)
		clientPrivs[i] = priv
		uploadByClient[i] = [][]byte{
			nil,
			makeChunk(64),
			makeChunk(1 << 20),
			makeChunk(1 << 20),
		}
		downloadByName[fmt.Sprintf("asset-%d", i)] = [][]byte{
			nil,
			makeChunk(64),
			makeChunk(1 << 20),
			makeChunk(1 << 20),
		}
	}

	pool := newTrackingBufferPool()
	serverCodec := StreamDecryptCodec{
		Csvc: NewCryptoSvc(serverPriv),
		pool: pool,
	}
	srvImpl := &concurrentC2Server{
		uploads:  make(map[int64][][]byte, numClients),
		toSendBy: downloadByName,
	}

	lis := bufconn.Listen(4 << 20)
	grpcSrv := grpc.NewServer(grpc.ForceServerCodecV2(serverCodec))
	c2pb.RegisterC2Server(grpcSrv, srvImpl)
	go func() {
		_ = grpcSrv.Serve(lis)
	}()

	var wg sync.WaitGroup
	errs := make(chan error, numClients*2)

	for i := 0; i < numClients; i++ {
		clientIdx := i
		taskID := int64(100 + clientIdx)
		assetName := fmt.Sprintf("asset-%d", clientIdx)

		conn, err := grpc.NewClient(
			"passthrough:///bufnet",
			grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) {
				return lis.Dial()
			}),
			grpc.WithTransportCredentials(insecure.NewCredentials()),
			grpc.WithDefaultCallOptions(grpc.ForceCodecV2(clientCryptoCodec{
				clientPriv: clientPrivs[clientIdx],
				serverPub:  serverPriv.PublicKey(),
			})),
		)
		require.NoError(t, err)

		client := c2pb.NewC2Client(conn)
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { _ = conn.Close() }()

			ctx := context.Background()
			var streamWG sync.WaitGroup
			streamWG.Add(2)

			go func() {
				defer streamWG.Done()
				reportStream, err := client.ReportFile(ctx)
				if err != nil {
					errs <- err
					return
				}
				for j, chunk := range uploadByClient[clientIdx] {
					req := &c2pb.ReportFileRequest{
						Context: &c2pb.ReportFileRequest_TaskContext{
							TaskContext: &c2pb.TaskContext{TaskId: taskID},
						},
					}
					if chunk != nil {
						req.Chunk = &epb.File{
							Metadata: &epb.FileMetadata{
								Path: fmt.Sprintf("/tmp/client-%d/part-%d.bin", clientIdx, j),
								Size: uint64(len(chunk)),
							},
							Chunk: chunk,
						}
					}
					if err := reportStream.Send(req); err != nil {
						errs <- err
						return
					}
				}
				if _, err := reportStream.CloseAndRecv(); err != nil {
					errs <- err
				}
			}()

			go func() {
				defer streamWG.Done()
				fetchStream, err := client.FetchAsset(ctx, &c2pb.FetchAssetRequest{Name: assetName})
				if err != nil {
					errs <- err
					return
				}
				var got [][]byte
				for {
					resp, err := fetchStream.Recv()
					if errors.Is(err, io.EOF) {
						break
					}
					if err != nil {
						errs <- err
						return
					}
					got = append(got, resp.Chunk)
				}
				expected := downloadByName[assetName]
				if len(got) != len(expected) {
					errs <- fmt.Errorf("client %d: got %d chunks, want %d", clientIdx, len(got), len(expected))
					return
				}
				for j := range expected {
					if string(got[j]) != string(expected[j]) {
						errs <- fmt.Errorf("client %d chunk %d mismatch", clientIdx, j)
						return
					}
				}
			}()

			streamWG.Wait()
		}()
	}

	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}

	grpcSrv.GracefulStop()
	_ = lis.Close()

	for i := 0; i < numClients; i++ {
		got := srvImpl.uploads[int64(100+i)]
		require.Len(t, got, len(uploadByClient[i]))
		for j := range uploadByClient[i] {
			assert.Equal(t, uploadByClient[i][j], got[j])
		}
	}

	assert.Greater(t, pool.gets.Load(), int64(0))
	assert.Equal(t, pool.gets.Load(), pool.puts.Load())
	assert.Zero(t, pool.invalidGets.Load())
	assert.Zero(t, pool.invalidPuts.Load())
}

func TestStreamDecryptCodec_ErrorPathsReturnPooledBuffers(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	pool := newTrackingBufferPool()
	codec := StreamDecryptCodec{
		Csvc: NewCryptoSvc(serverPriv),
		pool: pool,
	}

	rawPlain := make([]byte, 1<<20)

	bs, marshalErr := codec.Marshal(&c2pb.FetchAssetResponse{Chunk: rawPlain})
	require.NoError(t, marshalErr)
	assert.Equal(t, 0, bs.Len())
	bs.Free()

	shared, err := clientPriv.ECDH(serverPriv.PublicKey())
	require.NoError(t, err)
	aead, err := chacha20poly1305.NewX(shared)
	require.NoError(t, err)

	pubBytes := clientPriv.PublicKey().Bytes()
	wire := make([]byte, len(pubBytes)+aead.NonceSize()+len(rawPlain)+aead.Overhead())
	sealed, ok := sealInto(wire, pubBytes, aead, rawPlain)
	require.True(t, ok)
	sealed[len(sealed)-1] ^= 0xFF

	mid := len(sealed) / 2
	multiBuf := mem.BufferSlice{
		mem.SliceBuffer(sealed[:mid]),
		mem.SliceBuffer(sealed[mid:]),
	}
	var out c2pb.FetchAssetResponse
	require.NoError(t, codec.Unmarshal(multiBuf, &out))
	assert.Empty(t, out.Chunk)

	shortCiphertext := make([]byte, len(pubBytes)+aead.NonceSize()+aead.Overhead()-1)
	copy(shortCiphertext, pubBytes)
	require.NoError(t, codec.Unmarshal(mem.BufferSlice{mem.SliceBuffer(shortCiphertext)}, &out))
	assert.Empty(t, out.Chunk)

	require.NoError(t, codec.Unmarshal(mem.BufferSlice{}, &out))
	assert.Empty(t, out.Chunk)

	assert.Greater(t, pool.gets.Load(), int64(0))
	assert.Equal(t, pool.gets.Load(), pool.puts.Load())
	assert.Zero(t, pool.invalidGets.Load())
	assert.Zero(t, pool.invalidPuts.Load())
}
