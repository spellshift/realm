package cryptocodec_test

import (
	"context"
	"crypto/ed25519"
	"crypto/mlkem"
	"errors"
	"fmt"
	"io"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc"
	"google.golang.org/protobuf/types/known/wrapperspb"
	"realm.pub/tavern/internal/crypto"
	"realm.pub/tavern/internal/cryptocodec"
)

func testContext(t testing.TB) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func newStream(t testing.TB, ctx context.Context, conn *grpc.ClientConn, desc *grpc.StreamDesc, path string) grpc.ClientStream {
	t.Helper()
	stream, err := conn.NewStream(ctx, desc, path)
	require.NoError(t, err)
	return stream
}

func recvString(t testing.TB, stream grpc.ClientStream) string {
	t.Helper()
	out := new(wrapperspb.StringValue)
	require.NoError(t, stream.RecvMsg(out))
	return out.GetValue()
}

func recvAll(t testing.TB, stream grpc.ClientStream) []string {
	t.Helper()
	var res []string
	for {
		out := new(wrapperspb.StringValue)
		err := stream.RecvMsg(out)
		if errors.Is(err, io.EOF) {
			return res
		}
		require.NoError(t, err)
		res = append(res, out.GetValue())
	}
}

func sendString(t testing.TB, stream grpc.ClientStream, msg string) {
	t.Helper()
	require.NoError(t, stream.SendMsg(wrapperspb.String(msg)))
}

func TestGRPCUnaryHandshakeThenSessionRoundTrip(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	require.Len(t, keys.PublicKey(), cryptocodec.MLKEM1024PubKeySize)
	addr := startReplica(t, keys)
	client := newTestClient(t, keys.PublicKey())
	conn := dialReplica(t, addr, client)
	ctx := testContext(t)

	out, err := callUnary(ctx, conn, "hello")
	require.NoError(t, err)
	assert.Equal(t, "echo:hello", out)
	assert.Equal(t, []byte{hdrHandshake}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket}, client.received())
	assert.Len(t, client.currentTicket(), cryptocodec.TicketSize)

	out, err = callUnary(ctx, conn, "again")
	require.NoError(t, err)
	assert.Equal(t, "echo:again", out)
	out, err = callUnary(ctx, conn, "third")
	require.NoError(t, err)
	assert.Equal(t, "echo:third", out)
	assert.Equal(t, []byte{hdrHandshake, hdrSession, hdrSession}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket, hdrResp, hdrResp}, client.received())

	firstSID := client.sessionID()
	client.forceNewHandshake()
	client.resetCounters()
	out, err = callUnary(ctx, conn, "rekeyed")
	require.NoError(t, err)
	assert.Equal(t, "echo:rekeyed", out)
	assert.NotEqual(t, firstSID, client.sessionID())
	assert.Equal(t, []byte{hdrHandshake}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket}, client.received())
}

func TestGRPCServerStreamingSendsTicketOnlyOnFirstChunk(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	addr := startReplica(t, keys)
	client := newTestClient(t, keys.PublicKey())
	conn := dialReplica(t, addr, client)
	ctx := testContext(t)
	desc := &grpc.StreamDesc{ServerStreams: true}

	stream := newStream(t, ctx, conn, desc, echoCountPath)
	sendString(t, stream, "abcd")
	require.NoError(t, stream.CloseSend())
	assert.Equal(t, []string{"chunk-0", "chunk-1", "chunk-2", "chunk-3"}, recvAll(t, stream))
	assert.Equal(t, []byte{hdrHandshake}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket, hdrResp, hdrResp, hdrResp}, client.received())

	client.resetCounters()
	stream = newStream(t, ctx, conn, desc, echoCountPath)
	sendString(t, stream, "xyz")
	require.NoError(t, stream.CloseSend())
	assert.Equal(t, []string{"chunk-0", "chunk-1", "chunk-2"}, recvAll(t, stream))
	assert.Equal(t, []byte{hdrSession}, client.sent())
	assert.Equal(t, []byte{hdrResp, hdrResp, hdrResp}, client.received())
}

func TestGRPCClientStreamingKeepsHandshakeTicketAcrossFrames(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	addr := startReplica(t, keys)
	client := newTestClient(t, keys.PublicKey())
	conn := dialReplica(t, addr, client)
	ctx := testContext(t)
	desc := &grpc.StreamDesc{ClientStreams: true}

	stream := newStream(t, ctx, conn, desc, echoCollectPath)
	for _, msg := range []string{"a", "b", "c"} {
		sendString(t, stream, msg)
	}
	require.NoError(t, stream.CloseSend())
	assert.Equal(t, "a,b,c", recvString(t, stream))
	assert.Equal(t, []byte{hdrHandshake, hdrHandshake, hdrHandshake}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket}, client.received())
	assert.Len(t, client.currentTicket(), cryptocodec.TicketSize)

	client.resetCounters()
	stream = newStream(t, ctx, conn, desc, echoCollectPath)
	for _, msg := range []string{"d", "e"} {
		sendString(t, stream, msg)
	}
	require.NoError(t, stream.CloseSend())
	assert.Equal(t, "d,e", recvString(t, stream))
	assert.Equal(t, []byte{hdrSession, hdrSession}, client.sent())
	assert.Equal(t, []byte{hdrResp}, client.received())
}

func TestGRPCBidiStreamingTransitionsFromHandshakeToSession(t *testing.T) {
	tests := []struct {
		name   string
		path   string
		prefix string
	}{
		{name: "SameGoroutineSender", path: echoChatPath, prefix: "chat:"},
		{name: "RegisteredSenderGoroutine", path: echoChatAsyncPath, prefix: "async:"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			keys := newServerKeys(t, newSecretsPath(t))
			addr := startReplica(t, keys)
			client := newTestClient(t, keys.PublicKey())
			conn := dialReplica(t, addr, client)
			ctx := testContext(t)

			stream := newStream(t, ctx, conn, &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}, tc.path)
			sendString(t, stream, "one")
			assert.Equal(t, tc.prefix+"one", recvString(t, stream))
			sendString(t, stream, "two")
			assert.Equal(t, tc.prefix+"two", recvString(t, stream))
			sendString(t, stream, "three")
			assert.Equal(t, tc.prefix+"three", recvString(t, stream))
			require.NoError(t, stream.CloseSend())
			assert.Empty(t, recvAll(t, stream))

			assert.Equal(t, []byte{hdrHandshake, hdrSession, hdrSession}, client.sent())
			assert.Equal(t, []byte{hdrRespWithTicket, hdrResp, hdrResp}, client.received())
		})
	}
}

func TestGRPCConcurrentSessionsAreIsolated(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	addr := startReplica(t, keys)
	ctx := testContext(t)

	const workers = 24
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			client := newTestClient(t, keys.PublicKey())
			conn := dialReplica(t, addr, client)
			for j := 0; j < 3; j++ {
				want := fmt.Sprintf("w%d-m%d", i, j)
				got, err := callUnary(ctx, conn, want)
				if err != nil {
					errs <- err
					return
				}
				if got != "echo:"+want {
					errs <- fmt.Errorf("worker %d got %q", i, got)
					return
				}
			}
			wantHdrs := []byte{hdrRespWithTicket, hdrResp, hdrResp}
			if string(client.received()) != string(wantHdrs) {
				errs <- fmt.Errorf("worker %d response headers %x", i, client.received())
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		assert.NoError(t, err)
	}
}

func TestMultiReplicaStatelessTicketHandoff(t *testing.T) {
	path := newSecretsPath(t)
	keysA := newServerKeys(t, path)
	replicaA := startReplica(t, keysA)
	keysB := newServerKeys(t, path)
	replicaB := startReplica(t, keysB)
	assert.NotSame(t, keysA, keysB)
	assert.Equal(t, keysA.PublicKey(), keysB.PublicKey())
	assert.Equal(t, keysA.Fingerprint(), keysB.Fingerprint())

	edPriv, err := crypto.GetPrivKeyED25519(newFileSecrets(t, path))
	require.NoError(t, err)
	mlkemSeed, ticketKey := refServerKeys(edPriv.Seed())
	refDK, err := mlkem.NewDecapsulationKey1024(mlkemSeed)
	require.NoError(t, err)
	assert.Equal(t, refDK.EncapsulationKey().Bytes(), keysA.PublicKey())
	assert.Equal(t, ticketKey, keysA.TicketKey)

	client := newTestClient(t, keysA.PublicKey())
	connA := dialReplica(t, replicaA, client)
	connB := dialReplica(t, replicaB, client)
	ctx := testContext(t)

	out, err := callUnary(ctx, connA, "to-a")
	require.NoError(t, err)
	assert.Equal(t, "echo:to-a", out)
	assert.Equal(t, []byte{hdrRespWithTicket}, client.received())
	sid := client.sessionID()
	ticket := client.currentTicket()
	require.Len(t, ticket, cryptocodec.TicketSize)

	aead, err := chacha20poly1305.NewX(ticketKey)
	require.NoError(t, err)
	secret, err := aead.Open(nil, ticket[:24], ticket[24:], []byte("realm-ticket-v1"))
	require.NoError(t, err)
	assert.Equal(t, client.secret, secret)

	out, err = callUnary(ctx, connB, "to-b")
	require.NoError(t, err)
	assert.Equal(t, "echo:to-b", out)
	assert.Equal(t, []byte{hdrHandshake, hdrSession}, client.sent())
	assert.Equal(t, []byte{hdrRespWithTicket, hdrResp}, client.received())
	assert.Equal(t, sid, client.sessionID())
	assert.Equal(t, ticket, client.currentTicket())

	stream := newStream(t, ctx, connB, &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}, echoChatPath)
	sendString(t, stream, "x")
	assert.Equal(t, "chat:x", recvString(t, stream))
	sendString(t, stream, "y")
	assert.Equal(t, "chat:y", recvString(t, stream))
	require.NoError(t, stream.CloseSend())
	assert.Empty(t, recvAll(t, stream))
	assert.Equal(t, []byte{hdrRespWithTicket, hdrResp, hdrResp, hdrResp}, client.received())

	out, err = callUnary(ctx, connA, "back-to-a")
	require.NoError(t, err)
	assert.Equal(t, "echo:back-to-a", out)
}

func TestGRPCRejectsTicketFromDifferentServerKey(t *testing.T) {
	keysA := newServerKeys(t, newSecretsPath(t))
	keysC := newServerKeys(t, newSecretsPath(t))
	require.NotEqual(t, keysA.PublicKey(), keysC.PublicKey())
	replicaA := startReplica(t, keysA)
	replicaC := startReplica(t, keysC)

	client := newTestClient(t, keysA.PublicKey())
	connA := dialReplica(t, replicaA, client)
	connC := dialReplica(t, replicaC, client)
	ctx := testContext(t)

	_, err := callUnary(ctx, connA, "legit")
	require.NoError(t, err)
	_, err = callUnary(ctx, connC, "foreign-ticket")
	assert.Error(t, err)

	client.forceNewHandshake()
	_, err = callUnary(ctx, connC, "foreign-handshake")
	assert.Error(t, err)
}

func TestGRPCRejectsTamperedTicketAndRecovers(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	addr := startReplica(t, keys)
	client := newTestClient(t, keys.PublicKey())
	conn := dialReplica(t, addr, client)
	ctx := testContext(t)

	_, err := callUnary(ctx, conn, "legit")
	require.NoError(t, err)

	good := client.currentTicket()
	for _, idx := range []int{0, 23, 24, cryptocodec.TicketSize - 1} {
		bad := append([]byte(nil), good...)
		bad[idx] ^= 0x01
		client.setTicket(bad)
		_, err = callUnary(ctx, conn, "tampered")
		assert.Error(t, err, "ticket byte %d", idx)
	}

	client.setTicket(good)
	out, err := callUnary(ctx, conn, "restored")
	require.NoError(t, err)
	assert.Equal(t, "echo:restored", out)
}

func decryptReply(svc cryptocodec.CryptoSvc, frame []byte, reply []byte) (plaintext []byte, session *cryptocodec.ReplySession, response []byte) {
	onGoroutine(func() {
		plaintext, session = svc.Decrypt(frame)
		if session == nil {
			response = svc.Encrypt(reply)
			return
		}
		response = svc.Encrypt(reply)
	})
	return plaintext, session, response
}

func mutate(frame []byte, idx int) []byte {
	out := append([]byte(nil), frame...)
	out[idx] ^= 0x01
	return out
}

type frameMutation struct {
	name   string
	mutate func(frame []byte) []byte
}

func commonMutations(prefixLen int) []frameMutation {
	return []frameMutation{
		{name: "EmptyFrame", mutate: func(f []byte) []byte { return nil }},
		{name: "UnknownHeader", mutate: func(f []byte) []byte { out := append([]byte(nil), f...); out[0] = 0x00; return out }},
		{name: "ResponseHeader", mutate: func(f []byte) []byte { out := append([]byte(nil), f...); out[0] = hdrResp; return out }},
		{name: "FirstPrefixByte", mutate: func(f []byte) []byte { return mutate(f, 1) }},
		{name: "LastPrefixByte", mutate: func(f []byte) []byte { return mutate(f, prefixLen-1) }},
		{name: "NonceFirstByte", mutate: func(f []byte) []byte { return mutate(f, prefixLen) }},
		{name: "NonceLastByte", mutate: func(f []byte) []byte { return mutate(f, prefixLen+23) }},
		{name: "CiphertextByte", mutate: func(f []byte) []byte { return mutate(f, prefixLen+24) }},
		{name: "TagByte", mutate: func(f []byte) []byte { return mutate(f, len(f)-1) }},
		{name: "TruncatedTag", mutate: func(f []byte) []byte { return f[:len(f)-1] }},
		{name: "TruncatedToPrefix", mutate: func(f []byte) []byte { return f[:prefixLen] }},
		{name: "TruncatedInsideNonce", mutate: func(f []byte) []byte { return f[:prefixLen+10] }},
		{name: "TrailingByte", mutate: func(f []byte) []byte { return append(append([]byte(nil), f...), 0x00) }},
	}
}

func assertRejected(t *testing.T, svc cryptocodec.CryptoSvc, frame []byte) {
	t.Helper()
	plaintext, session, response := decryptReply(svc, frame, []byte("reply"))
	assert.Empty(t, plaintext)
	assert.Nil(t, session)
	assert.Empty(t, response)
}

func TestTamperedHandshakeFramesRejected(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	svc := newCryptoSvc(keys)
	client := newTestClient(t, keys.PublicKey())
	payload := []byte("handshake payload")

	frame := client.handshakeFrame(payload)
	plaintext, session, response := decryptReply(svc, frame, []byte("reply"))
	require.Equal(t, payload, plaintext)
	require.NotNil(t, session)
	assert.Equal(t, client.sid, session.SessionID)
	assert.Equal(t, hdrRespWithTicket, response[0])

	prefixLen := 1 + cryptocodec.MLKEM1024CiphertextSize
	for _, m := range commonMutations(prefixLen) {
		t.Run(m.name, func(t *testing.T) {
			assertRejected(t, svc, m.mutate(frame))
		})
	}

	wrongAAD := map[string]func(prefix []byte, nonce []byte) []byte{
		"PrefixPlusNonce": func(prefix []byte, nonce []byte) []byte { return append(append([]byte(nil), prefix...), nonce...) },
		"WithoutHeader":   func(prefix []byte, nonce []byte) []byte { return prefix[1:] },
		"HeaderOnly":      func(prefix []byte, nonce []byte) []byte { return prefix[:1] },
		"Empty":           func(prefix []byte, nonce []byte) []byte { return nil },
		"ShortByOne":      func(prefix []byte, nonce []byte) []byte { return prefix[:len(prefix)-1] },
	}
	for name, aadOf := range wrongAAD {
		t.Run("WrongAAD"+name, func(t *testing.T) {
			assertRejected(t, svc, client.handshakeFrameWithAAD(payload, aadOf))
		})
	}
}

func TestTamperedSessionFramesRejected(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	svc := newCryptoSvc(keys)
	client := newTestClient(t, keys.PublicKey())

	_, _, response := decryptReply(svc, client.handshakeFrame([]byte("hello")), []byte("welcome"))
	opened, err := client.openResponse(response)
	require.NoError(t, err)
	require.Equal(t, hdrRespWithTicket, opened.hdr)
	client.setTicket(opened.ticket)

	payload := []byte("session payload")
	frame := client.sessionFrame(payload)
	plaintext, session, response := decryptReply(svc, frame, []byte("ack"))
	require.Equal(t, payload, plaintext)
	require.NotNil(t, session)
	assert.Equal(t, client.sid, session.SessionID)
	assert.Empty(t, session.NewTicket)
	require.Equal(t, hdrResp, response[0])
	opened, err = client.openResponse(response)
	require.NoError(t, err)
	assert.Equal(t, []byte("ack"), opened.plaintext)

	prefixLen := 1 + cryptocodec.TicketSize
	for _, m := range commonMutations(prefixLen) {
		t.Run(m.name, func(t *testing.T) {
			assertRejected(t, svc, m.mutate(frame))
		})
	}

	wrongAAD := map[string]func(prefix []byte, nonce []byte) []byte{
		"PrefixPlusNonce": func(prefix []byte, nonce []byte) []byte { return append(append([]byte(nil), prefix...), nonce...) },
		"WithoutHeader":   func(prefix []byte, nonce []byte) []byte { return prefix[1:] },
		"HeaderOnly":      func(prefix []byte, nonce []byte) []byte { return prefix[:1] },
		"Empty":           func(prefix []byte, nonce []byte) []byte { return nil },
		"ShortByOne":      func(prefix []byte, nonce []byte) []byte { return prefix[:len(prefix)-1] },
	}
	for name, aadOf := range wrongAAD {
		t.Run("WrongAAD"+name, func(t *testing.T) {
			assertRejected(t, svc, client.sessionFrameWithAAD(payload, aadOf))
		})
	}

	otherKeys := newServerKeys(t, newSecretsPath(t))
	otherClient := newTestClient(t, otherKeys.PublicKey())
	_, _, otherResponse := decryptReply(newCryptoSvc(otherKeys), otherClient.handshakeFrame([]byte("hi")), []byte("welcome"))
	otherOpened, err := otherClient.openResponse(otherResponse)
	require.NoError(t, err)

	t.Run("TicketFromDifferentServerKey", func(t *testing.T) {
		client.setTicket(otherOpened.ticket)
		assertRejected(t, svc, client.sessionFrame(payload))
	})

	t.Run("TicketSwappedBetweenSessions", func(t *testing.T) {
		foreign := newTestClient(t, keys.PublicKey())
		_, _, foreignResponse := decryptReply(svc, foreign.handshakeFrame([]byte("hi")), []byte("welcome"))
		foreignOpened, err := foreign.openResponse(foreignResponse)
		require.NoError(t, err)
		client.setTicket(foreignOpened.ticket)
		assertRejected(t, svc, client.sessionFrame(payload))
	})
}

func TestTamperedResponseFramesRejectedByClient(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	svc := newCryptoSvc(keys)
	client := newTestClient(t, keys.PublicKey())

	_, _, withTicket := decryptReply(svc, client.handshakeFrame([]byte("hello")), []byte("welcome"))
	require.Equal(t, hdrRespWithTicket, withTicket[0])
	require.Len(t, withTicket, 1+cryptocodec.SessionIDSize+cryptocodec.TicketSize+24+len("welcome")+16)
	opened, err := client.openResponse(withTicket)
	require.NoError(t, err)
	assert.Equal(t, []byte("welcome"), opened.plaintext)
	client.setTicket(opened.ticket)

	_, _, plain := decryptReply(svc, client.sessionFrame([]byte("again")), []byte("ack"))
	require.Equal(t, hdrResp, plain[0])
	require.Len(t, plain, 1+cryptocodec.SessionIDSize+24+len("ack")+16)
	_, err = client.openResponse(plain)
	require.NoError(t, err)

	tests := []struct {
		name  string
		frame []byte
		cases []frameMutation
	}{
		{name: "WithTicket", frame: withTicket, cases: commonMutations(1 + cryptocodec.SessionIDSize + cryptocodec.TicketSize)},
		{name: "Plain", frame: plain, cases: commonMutations(1 + cryptocodec.SessionIDSize)},
	}
	for _, tc := range tests {
		for _, m := range tc.cases {
			if m.name == "ResponseHeader" && tc.frame[0] == hdrResp {
				continue
			}
			t.Run(tc.name+m.name, func(t *testing.T) {
				_, err := client.openResponse(m.mutate(tc.frame))
				assert.Error(t, err)
			})
		}
	}

	t.Run("SessionIDSwap", func(t *testing.T) {
		_, err := client.openResponse(mutate(plain, 3))
		assert.Error(t, err)
	})

	t.Run("StrippedTicketDowngrade", func(t *testing.T) {
		stripped := append([]byte{hdrResp}, withTicket[1:1+cryptocodec.SessionIDSize]...)
		stripped = append(stripped, withTicket[1+cryptocodec.SessionIDSize+cryptocodec.TicketSize:]...)
		_, err := client.openResponse(stripped)
		assert.Error(t, err)
	})
}

func TestTicketHeaderBoundaryEncryptWithoutSession(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	svc := newCryptoSvc(keys)
	var out []byte
	onGoroutine(func() {
		out = svc.Encrypt([]byte("orphan"))
	})
	assert.Empty(t, out)
}

func TestServerKeyDerivationIsDeterministicFromEd25519Key(t *testing.T) {
	_, privA, err := ed25519.GenerateKey(nil)
	require.NoError(t, err)
	_, privB, err := ed25519.GenerateKey(nil)
	require.NoError(t, err)

	first, err := crypto.DeriveServerKeys(privA)
	require.NoError(t, err)
	second, err := crypto.DeriveServerKeys(privA)
	require.NoError(t, err)
	other, err := crypto.DeriveServerKeys(privB)
	require.NoError(t, err)

	assert.Equal(t, first.PublicKey(), second.PublicKey())
	assert.Equal(t, first.TicketKey, second.TicketKey)
	assert.NotEqual(t, first.PublicKey(), other.PublicKey())
	assert.NotEqual(t, first.TicketKey, other.TicketKey)
	assert.Len(t, first.PublicKey(), cryptocodec.MLKEM1024PubKeySize)
	assert.Len(t, first.TicketKey, cryptocodec.XChaChaKeySize)
}
