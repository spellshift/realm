package cryptocodec_test

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"fmt"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/mem"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/wrapperspb"

	"realm.pub/tavern/internal/cryptocodec"
)

const echoMethod = "/cryptocodec.it.Echo/Echo"

type echoServer interface{}

type rawClientCodec struct{}

func (rawClientCodec) Marshal(v any) ([]byte, error) {
	b, ok := v.([]byte)
	if !ok {
		return nil, fmt.Errorf("unexpected marshal type %T", v)
	}
	return b, nil
}

func (rawClientCodec) Unmarshal(data []byte, v any) error {
	b, ok := v.(*[]byte)
	if !ok {
		return fmt.Errorf("unexpected unmarshal type %T", v)
	}
	*b = append([]byte(nil), data...)
	return nil
}

func (rawClientCodec) Name() string { return "raw-cryptocodec-it" }

func echoHandler(_ any, ctx context.Context, dec func(any) error, _ grpc.UnaryServerInterceptor) (any, error) {
	in := &wrapperspb.StringValue{}
	if err := dec(in); err != nil {
		return nil, err
	}
	return wrapperspb.String("echo:" + in.Value), nil
}

func startServer(t *testing.T, codec cryptocodec.StreamDecryptCodec) *grpc.ClientConn {
	t.Helper()

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)

	srv := grpc.NewServer(grpc.ForceServerCodecV2(codec))
	srv.RegisterService(&grpc.ServiceDesc{
		ServiceName: "cryptocodec.it.Echo",
		HandlerType: (*echoServer)(nil),
		Methods:     []grpc.MethodDesc{{MethodName: "Echo", Handler: echoHandler}},
	}, struct{}{})
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)

	conn, err := grpc.NewClient(lis.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func invokeRaw(conn *grpc.ClientConn, frame []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var resp []byte
	err := conn.Invoke(ctx, echoMethod, frame, &resp, grpc.ForceCodec(rawClientCodec{}))
	return resp, err
}

type testClient struct {
	pub  []byte
	aead interface {
		Seal(dst, nonce, plaintext, additionalData []byte) []byte
		Open(dst, nonce, ciphertext, additionalData []byte) ([]byte, error)
		NonceSize() int
	}
}

func newTestClient(serverPub *ecdh.PublicKey) (*testClient, error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	secret, err := priv.ECDH(serverPub)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(secret)
	if err != nil {
		return nil, err
	}
	return &testClient{pub: priv.PublicKey().Bytes(), aead: aead}, nil
}

func (c *testClient) call(conn *grpc.ClientConn, msg string) error {
	plain, err := proto.Marshal(wrapperspb.String(msg))
	if err != nil {
		return err
	}
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	frame := append(append(append([]byte{}, c.pub...), nonce...), c.aead.Seal(nil, nonce, plain, nil)...)

	resp, err := invokeRaw(conn, frame)
	if err != nil {
		return err
	}
	if len(resp) < 32+c.aead.NonceSize()+chacha20poly1305.Overhead {
		return fmt.Errorf("response too short: %d bytes", len(resp))
	}
	if !bytes.Equal(resp[:32], c.pub) {
		return fmt.Errorf("response does not echo client pubkey")
	}
	respNonce := resp[32 : 32+c.aead.NonceSize()]
	respPlain, err := c.aead.Open(nil, respNonce, resp[32+c.aead.NonceSize():], nil)
	if err != nil {
		return fmt.Errorf("failed to authenticate response: %w", err)
	}
	out := &wrapperspb.StringValue{}
	if err := proto.Unmarshal(respPlain, out); err != nil {
		return err
	}
	if want := "echo:" + msg; out.Value != want {
		return fmt.Errorf("unexpected payload %q, want %q", out.Value, want)
	}
	return nil
}

func TestStreamDecryptCodec_GRPC_ConcurrentKeyReuseAndRotation(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	serverPub := serverPriv.PublicKey()

	conn := startServer(t, cryptocodec.StreamDecryptCodec{Csvc: cryptocodec.NewCryptoSvc(serverPriv)})

	const numClients = 12
	const rpcsPerKey = 8
	const keysPerClient = 3

	errs := make([]error, numClients)
	var wg sync.WaitGroup
	for i := 0; i < numClients; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for k := 0; k < keysPerClient; k++ {
				c, err := newTestClient(serverPub)
				if err != nil {
					errs[i] = err
					return
				}
				for r := 0; r < rpcsPerKey; r++ {
					if err := c.call(conn, fmt.Sprintf("client-%d-key-%d-rpc-%d", i, k, r)); err != nil {
						errs[i] = fmt.Errorf("client %d key %d rpc %d: %w", i, k, r, err)
						return
					}
				}
			}
		}(i)
	}
	wg.Wait()

	for _, err := range errs {
		require.NoError(t, err)
	}
}

func TestStreamDecryptCodec_GRPC_InvalidPubKeyDoesNotBreakServer(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	serverPub := serverPriv.PublicKey()

	conn := startServer(t, cryptocodec.StreamDecryptCodec{Csvc: cryptocodec.NewCryptoSvc(serverPriv)})

	good, err := newTestClient(serverPub)
	require.NoError(t, err)
	require.NoError(t, good.call(conn, "before"))

	for i := 0; i < 3; i++ {
		bad := append(make([]byte, 32), make([]byte, 24+16+8)...)
		_, _ = rand.Read(bad[32:])
		resp, err := invokeRaw(conn, bad)
		if err == nil {
			require.Less(t, len(resp), 32+24+chacha20poly1305.Overhead)
		}

		require.NoError(t, good.call(conn, fmt.Sprintf("after-%d", i)))
	}

	fresh, err := newTestClient(serverPub)
	require.NoError(t, err)
	require.NoError(t, fresh.call(conn, "fresh"))
}

func TestStreamDecryptCodec_GRPC_ZeroValueCodecDoesNotPanic(t *testing.T) {
	serverPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	conn := startServer(t, cryptocodec.StreamDecryptCodec{})

	c, err := newTestClient(serverPriv.PublicKey())
	require.NoError(t, err)
	require.Error(t, c.call(conn, "zero-value"))
	require.Error(t, c.call(conn, "zero-value-again"))

	nilKeySvc := cryptocodec.NewCryptoSvc(nil)
	conn2 := startServer(t, cryptocodec.StreamDecryptCodec{Csvc: nilKeySvc})
	require.Error(t, c.call(conn2, "nil-key"))

	var out wrapperspb.StringValue
	require.NotPanics(t, func() {
		_ = cryptocodec.StreamDecryptCodec{}.Unmarshal(mem.BufferSlice{mem.SliceBuffer(make([]byte, 80))}, &out)
		_, _ = cryptocodec.StreamDecryptCodec{}.Marshal(wrapperspb.String("x"))
	})
}
