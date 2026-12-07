package cryptocodec_test

import (
	"context"
	"crypto/hmac"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha512"
	"errors"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/mem"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/wrapperspb"
	"realm.pub/tavern/internal/crypto"
	"realm.pub/tavern/internal/cryptocodec"
	"realm.pub/tavern/internal/secrets"
)

const (
	hdrHandshake      byte = 0x11
	hdrSession        byte = 0x12
	hdrRespWithTicket byte = 0x13
	hdrResp           byte = 0x14

	kemCTSize = 1568
	ticketLen = 72
	nonceLen  = 24
	tagLen    = 16
	sidLen    = 8

	echoUnaryPath      = "/realm.test.Echo/Echo"
	echoCountPath      = "/realm.test.Echo/Count"
	echoCollectPath    = "/realm.test.Echo/Collect"
	echoChatPath       = "/realm.test.Echo/Chat"
	echoChatAsyncPath  = "/realm.test.Echo/ChatAsync"
	echoServiceDescKey = "realm.test.Echo"
)

func hmacSHA384(key []byte, parts ...[]byte) []byte {
	mac := hmac.New(sha512.New384, key)
	for _, p := range parts {
		mac.Write(p)
	}
	return mac.Sum(nil)
}

func refHKDFExtract(secret []byte, salt string) []byte {
	return hmacSHA384([]byte(salt), secret)
}

func refHKDFExpand(prk []byte, info string, length int) []byte {
	var okm, prev []byte
	for counter := byte(1); len(okm) < length; counter++ {
		prev = hmacSHA384(prk, prev, []byte(info), []byte{counter})
		okm = append(okm, prev...)
	}
	return okm[:length]
}

func refServerKeys(seed []byte) (mlkemSeed []byte, ticketKey []byte) {
	prk := refHKDFExtract(seed, "realm-pqc-v1-server")
	return refHKDFExpand(prk, "mlkem1024-seed", 64), refHKDFExpand(prk, "ticket-key", 32)
}

type testClient struct {
	mu        sync.Mutex
	serverPub *mlkem.EncapsulationKey1024
	kemCT     []byte
	secret    []byte
	c2s       []byte
	s2c       []byte
	sid       []byte
	ticket    []byte
	sentHdrs  []byte
	recvHdrs  []byte
}

func newTestClient(t testing.TB, serverPub []byte) *testClient {
	t.Helper()
	ek, err := mlkem.NewEncapsulationKey1024(serverPub)
	require.NoError(t, err)
	return &testClient{serverPub: ek}
}

func (c *testClient) beginHandshake() {
	c.secret, c.kemCT = c.serverPub.Encapsulate()
	prk := refHKDFExtract(c.secret, "realm-pqc-v1-session")
	c.c2s = refHKDFExpand(prk, "c2s", 32)
	c.s2c = refHKDFExpand(prk, "s2c", 32)
	c.sid = refHKDFExpand(prk, "sid", 8)
	c.ticket = nil
}

func (c *testClient) forceNewHandshake() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.beginHandshake()
}

func (c *testClient) setTicket(ticket []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ticket = ticket
}

func (c *testClient) currentTicket() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]byte(nil), c.ticket...)
}

func (c *testClient) sessionID() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]byte(nil), c.sid...)
}

func (c *testClient) sent() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]byte(nil), c.sentHdrs...)
}

func (c *testClient) received() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]byte(nil), c.recvHdrs...)
}

func (c *testClient) resetCounters() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sentHdrs = nil
	c.recvHdrs = nil
}

func sealFrame(key []byte, prefix []byte, payload []byte, aadOf func(prefix []byte, nonce []byte) []byte) []byte {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		panic(err)
	}
	nonce := make([]byte, nonceLen)
	if _, err := rand.Read(nonce); err != nil {
		panic(err)
	}
	frame := append(append([]byte(nil), prefix...), nonce...)
	return aead.Seal(frame, nonce, payload, aadOf(prefix, nonce))
}

func prefixAAD(prefix []byte, _ []byte) []byte {
	return prefix
}

func (c *testClient) handshakeFrame(payload []byte) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.kemCT == nil || c.ticket != nil {
		c.beginHandshake()
	}
	return c.handshakeFrameLocked(payload, prefixAAD)
}

func (c *testClient) handshakeFrameLocked(payload []byte, aadOf func([]byte, []byte) []byte) []byte {
	prefix := append([]byte{hdrHandshake}, c.kemCT...)
	return sealFrame(c.c2s, prefix, payload, aadOf)
}

func (c *testClient) handshakeFrameWithAAD(payload []byte, aadOf func([]byte, []byte) []byte) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.beginHandshake()
	return c.handshakeFrameLocked(payload, aadOf)
}

func (c *testClient) sessionFrameLocked(payload []byte, aadOf func([]byte, []byte) []byte) []byte {
	prefix := append([]byte{hdrSession}, c.ticket...)
	return sealFrame(c.c2s, prefix, payload, aadOf)
}

func (c *testClient) sessionFrame(payload []byte) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sessionFrameLocked(payload, prefixAAD)
}

func (c *testClient) sessionFrameWithAAD(payload []byte, aadOf func([]byte, []byte) []byte) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sessionFrameLocked(payload, aadOf)
}

type respFrame struct {
	hdr       byte
	sid       []byte
	ticket    []byte
	plaintext []byte
}

func (c *testClient) openResponseLocked(frame []byte) (*respFrame, error) {
	if len(frame) == 0 {
		return nil, errors.New("empty response frame")
	}
	aadLen := 1 + sidLen
	hdr := frame[0]
	switch hdr {
	case hdrRespWithTicket:
		aadLen += ticketLen
	case hdrResp:
	default:
		return nil, fmt.Errorf("unexpected response header 0x%02x", hdr)
	}
	if len(frame) < aadLen+nonceLen+tagLen {
		return nil, errors.New("response frame too short")
	}
	if string(frame[1:1+sidLen]) != string(c.sid) {
		return nil, errors.New("response session id mismatch")
	}
	aead, err := chacha20poly1305.NewX(c.s2c)
	if err != nil {
		return nil, err
	}
	plaintext, err := aead.Open(nil, frame[aadLen:aadLen+nonceLen], frame[aadLen+nonceLen:], frame[:aadLen])
	if err != nil {
		return nil, err
	}
	res := &respFrame{hdr: hdr, sid: frame[1 : 1+sidLen], plaintext: plaintext}
	if hdr == hdrRespWithTicket {
		res.ticket = append([]byte(nil), frame[1+sidLen:aadLen]...)
	}
	return res, nil
}

func (c *testClient) openResponse(frame []byte) (*respFrame, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.openResponseLocked(frame)
}

func (c *testClient) Marshal(v any) (mem.BufferSlice, error) {
	msg, ok := v.(proto.Message)
	if !ok {
		return nil, fmt.Errorf("unexpected message type %T", v)
	}
	payload, err := proto.Marshal(msg)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ticket != nil {
		c.sentHdrs = append(c.sentHdrs, hdrSession)
		return mem.BufferSlice{mem.SliceBuffer(c.sessionFrameLocked(payload, prefixAAD))}, nil
	}
	if c.kemCT == nil {
		c.beginHandshake()
	}
	c.sentHdrs = append(c.sentHdrs, hdrHandshake)
	return mem.BufferSlice{mem.SliceBuffer(c.handshakeFrameLocked(payload, prefixAAD))}, nil
}

func (c *testClient) Unmarshal(data mem.BufferSlice, v any) error {
	msg, ok := v.(proto.Message)
	if !ok {
		return fmt.Errorf("unexpected message type %T", v)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	res, err := c.openResponseLocked(data.Materialize())
	if err != nil {
		return err
	}
	c.recvHdrs = append(c.recvHdrs, res.hdr)
	if res.hdr == hdrRespWithTicket {
		c.ticket = res.ticket
	}
	return proto.Unmarshal(res.plaintext, msg)
}

func (c *testClient) Name() string {
	return "xchacha20-poly1305"
}

func newFileSecrets(t testing.TB, path string) secrets.SecretsManager {
	t.Helper()
	sm, err := secrets.NewDebugFileSecrets(path)
	require.NoError(t, err)
	return sm
}

func newServerKeys(t testing.TB, path string) *crypto.ServerKeys {
	t.Helper()
	keys, err := crypto.GetServerKeys(newFileSecrets(t, path))
	require.NoError(t, err)
	return keys
}

func newSecretsPath(t testing.TB) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "secrets.yaml")
}

func newCryptoSvc(keys *crypto.ServerKeys) cryptocodec.CryptoSvc {
	return cryptocodec.NewCryptoSvc(keys.DecapsulationKey, keys.TicketKey)
}

func onGoroutine(fn func()) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		fn()
	}()
	<-done
}

type echoService struct{}

func echoUnary(_ any, ctx context.Context, dec func(any) error, _ grpc.UnaryServerInterceptor) (any, error) {
	in := new(wrapperspb.StringValue)
	if err := dec(in); err != nil {
		return nil, err
	}
	return wrapperspb.String("echo:" + in.GetValue()), nil
}

func echoCount(_ any, stream grpc.ServerStream) error {
	in := new(wrapperspb.StringValue)
	if err := stream.RecvMsg(in); err != nil {
		return err
	}
	for i := 0; i < len(in.GetValue()); i++ {
		if err := stream.SendMsg(wrapperspb.String(fmt.Sprintf("chunk-%d", i))); err != nil {
			return err
		}
	}
	return nil
}

func echoCollect(_ any, stream grpc.ServerStream) error {
	var parts []string
	for {
		in := new(wrapperspb.StringValue)
		err := stream.RecvMsg(in)
		if errors.Is(err, io.EOF) {
			return stream.SendMsg(wrapperspb.String(strings.Join(parts, ",")))
		}
		if err != nil {
			return err
		}
		parts = append(parts, in.GetValue())
	}
}

func echoChat(_ any, stream grpc.ServerStream) error {
	for {
		in := new(wrapperspb.StringValue)
		err := stream.RecvMsg(in)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := stream.SendMsg(wrapperspb.String("chat:" + in.GetValue())); err != nil {
			return err
		}
	}
}

func echoChatAsync(_ any, stream grpc.ServerStream) error {
	first := new(wrapperspb.StringValue)
	if err := stream.RecvMsg(first); err != nil {
		return err
	}
	session, ok := cryptocodec.GetReplySession()
	if !ok {
		return errors.New("no reply session registered for stream")
	}
	outbox := make(chan string, 16)
	sendErr := make(chan error, 1)
	go func() {
		cryptocodec.RegisterCurrentGoroutine(session)
		for msg := range outbox {
			if err := stream.SendMsg(wrapperspb.String(msg)); err != nil {
				sendErr <- err
				return
			}
		}
		sendErr <- nil
	}()
	defer func() {
		close(outbox)
		<-sendErr
	}()
	outbox <- "async:" + first.GetValue()
	for {
		in := new(wrapperspb.StringValue)
		err := stream.RecvMsg(in)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		outbox <- "async:" + in.GetValue()
	}
}

var echoServiceDesc = grpc.ServiceDesc{
	ServiceName: echoServiceDescKey,
	HandlerType: (*any)(nil),
	Methods:     []grpc.MethodDesc{{MethodName: "Echo", Handler: echoUnary}},
	Streams: []grpc.StreamDesc{
		{StreamName: "Count", Handler: echoCount, ServerStreams: true},
		{StreamName: "Collect", Handler: echoCollect, ClientStreams: true},
		{StreamName: "Chat", Handler: echoChat, ServerStreams: true, ClientStreams: true},
		{StreamName: "ChatAsync", Handler: echoChatAsync, ServerStreams: true, ClientStreams: true},
	},
}

func startReplica(t testing.TB, keys *crypto.ServerKeys) string {
	t.Helper()
	srv := grpc.NewServer(grpc.ForceServerCodecV2(cryptocodec.StreamDecryptCodec{Csvc: newCryptoSvc(keys)}))
	srv.RegisterService(&echoServiceDesc, &echoService{})
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	go srv.Serve(lis)
	t.Cleanup(srv.Stop)
	return lis.Addr().String()
}

func dialReplica(t testing.TB, addr string, codec *testClient) *grpc.ClientConn {
	t.Helper()
	conn, err := grpc.NewClient(
		addr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.ForceCodecV2(codec)),
	)
	require.NoError(t, err)
	t.Cleanup(func() { conn.Close() })
	return conn
}

func callUnary(ctx context.Context, conn *grpc.ClientConn, msg string) (string, error) {
	out := new(wrapperspb.StringValue)
	if err := conn.Invoke(ctx, echoUnaryPath, wrapperspb.String(msg), out); err != nil {
		return "", err
	}
	return out.GetValue(), nil
}
