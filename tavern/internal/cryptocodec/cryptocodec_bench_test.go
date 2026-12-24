package cryptocodec

import (
	"crypto/ecdh"
	"crypto/rand"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
	_ "google.golang.org/grpc/encoding/proto"
	"google.golang.org/grpc/mem"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/epb"
)

func BenchmarkEncrypt(b *testing.B) {
	// Setup keys
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	svc := NewCryptoSvc(serverPrivKey)

	// Register current goroutine ID with client public key
	trace, err := goAllIds()
	require.NoError(b, err)
	session_pub_keys.Store(trace.Id, clientPubKey)

	payload := make([]byte, 1024)
	_, err = rand.Read(payload)
	require.NoError(b, err)

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(payload)))

	for i := 0; i < b.N; i++ {
		encrypted := svc.Encrypt(payload)
		if len(encrypted) == 0 {
			b.Fatal("Encrypt returned empty slice")
		}
	}
}

func BenchmarkDecrypt(b *testing.B) {
	// Setup keys
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	// Compute shared secret manually to encrypt
	sharedSecret, err := clientPrivKey.ECDH(serverPrivKey.PublicKey())
	require.NoError(b, err)

	// Create AEAD
	aead, err := chacha20poly1305.NewX(sharedSecret)
	require.NoError(b, err)

	plaintext := make([]byte, 1024)
	_, err = rand.Read(plaintext)
	require.NoError(b, err)

	nonce := make([]byte, aead.NonceSize())
	_, err = rand.Read(nonce)
	require.NoError(b, err)

	ciphertext := aead.Seal(nil, nonce, plaintext, nil)

	// Construct payload: ClientPubKey + Nonce + Ciphertext
	payload := append(clientPubKey, nonce...)
	payload = append(payload, ciphertext...)

	svc := NewCryptoSvc(serverPrivKey)

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(plaintext)))

	for i := 0; i < b.N; i++ {
		decrypted, _ := svc.Decrypt(payload)
		if len(decrypted) == 0 {
			b.Fatal("Decrypt returned empty slice")
		}
	}
}

func BenchmarkEncrypt_1MiB(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	svc := NewCryptoSvc(serverPrivKey)
	RegisterCurrentGoroutine(clientPubKey)

	payload := make([]byte, 1<<20)
	_, err = rand.Read(payload)
	require.NoError(b, err)

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(payload)))

	for i := 0; i < b.N; i++ {
		encrypted := svc.Encrypt(payload)
		if len(encrypted) == 0 {
			b.Fatal("Encrypt returned empty slice")
		}
	}
}

func BenchmarkDecrypt_1MiB(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	sharedSecret, err := clientPrivKey.ECDH(serverPrivKey.PublicKey())
	require.NoError(b, err)

	aead, err := chacha20poly1305.NewX(sharedSecret)
	require.NoError(b, err)

	plaintext := make([]byte, 1<<20)
	_, err = rand.Read(plaintext)
	require.NoError(b, err)

	payload := make([]byte, len(clientPubKey)+aead.NonceSize()+len(plaintext)+aead.Overhead())
	sealed, ok := sealInto(payload, clientPubKey, aead, plaintext)
	require.True(b, ok)

	svc := NewCryptoSvc(serverPrivKey)

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(plaintext)))

	for i := 0; i < b.N; i++ {
		decrypted, _ := svc.Decrypt(sealed)
		if len(decrypted) == 0 {
			b.Fatal("Decrypt returned empty slice")
		}
	}
}

func BenchmarkStreamDecryptCodec_Marshal_1MiB(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	codec := StreamDecryptCodec{Csvc: NewCryptoSvc(serverPrivKey)}
	RegisterCurrentGoroutine(clientPubKey)

	chunk := make([]byte, 1<<20)
	_, err = rand.Read(chunk)
	require.NoError(b, err)
	msg := &c2pb.FetchAssetResponse{Chunk: chunk}

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(chunk)))

	for i := 0; i < b.N; i++ {
		buf, err := codec.Marshal(msg)
		if err != nil {
			b.Fatal(err)
		}
		if buf.Len() == 0 {
			b.Fatal("Marshal returned empty buffer slice")
		}
		buf.Free()
	}
}

func BenchmarkStreamDecryptCodec_Unmarshal_1MiB(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	codec := StreamDecryptCodec{Csvc: NewCryptoSvc(serverPrivKey)}
	RegisterCurrentGoroutine(clientPubKey)

	chunk := make([]byte, 1<<20)
	_, err = rand.Read(chunk)
	require.NoError(b, err)
	wire, err := codec.Marshal(&c2pb.FetchAssetResponse{Chunk: chunk})
	require.NoError(b, err)
	defer wire.Free()

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(chunk)))

	for i := 0; i < b.N; i++ {
		var out c2pb.FetchAssetResponse
		if err := codec.Unmarshal(wire, &out); err != nil {
			b.Fatal(err)
		}
		if len(out.Chunk) != len(chunk) {
			b.Fatalf("unexpected chunk len: %d", len(out.Chunk))
		}
	}
}

func BenchmarkStreamDecryptCodec_Unmarshal_1MiB_Chunked(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	codec := StreamDecryptCodec{Csvc: NewCryptoSvc(serverPrivKey)}
	RegisterCurrentGoroutine(clientPubKey)

	chunk := make([]byte, 1<<20)
	_, err = rand.Read(chunk)
	require.NoError(b, err)
	wire, err := codec.Marshal(&c2pb.FetchAssetResponse{Chunk: chunk})
	require.NoError(b, err)
	raw := wire.Materialize()
	wire.Free()

	const frameSize = 16 << 10
	var chunked mem.BufferSlice
	for off := 0; off < len(raw); off += frameSize {
		end := min(off+frameSize, len(raw))
		chunked = append(chunked, mem.SliceBuffer(raw[off:end]))
	}

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(chunk)))

	for i := 0; i < b.N; i++ {
		var out c2pb.FetchAssetResponse
		if err := codec.Unmarshal(chunked, &out); err != nil {
			b.Fatal(err)
		}
		if len(out.Chunk) != len(chunk) {
			b.Fatalf("unexpected chunk len: %d", len(out.Chunk))
		}
	}
}

func BenchmarkStreamDecryptCodec_ReportFileRequest_Marshal_1MiB(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	codec := StreamDecryptCodec{Csvc: NewCryptoSvc(serverPrivKey)}
	RegisterCurrentGoroutine(clientPubKey)

	chunk := make([]byte, 1<<20)
	_, err = rand.Read(chunk)
	require.NoError(b, err)
	msg := &c2pb.ReportFileRequest{
		Context: &c2pb.ReportFileRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{
				TaskId: 42,
				Jwt:    "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJiZWFjb24tMSJ9.signature",
			},
		},
		Chunk: &epb.File{
			Metadata: &epb.FileMetadata{
				Path:         "/var/log/exfil/archive.tar.gz",
				Owner:        "root",
				Group:        "root",
				Permissions:  "0644",
				Size:         10 << 20,
				Sha3_256Hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			},
			Chunk: chunk,
		},
	}

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(chunk)))

	for i := 0; i < b.N; i++ {
		buf, err := codec.Marshal(msg)
		if err != nil {
			b.Fatal(err)
		}
		if buf.Len() <= len(chunk) {
			b.Fatalf("unexpected marshaled len: %d", buf.Len())
		}
		buf.Free()
	}
}

func BenchmarkStreamDecryptCodec_ReportFileRequest_Unmarshal_1MiB_Chunked(b *testing.B) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)

	clientPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(b, err)
	clientPubKey := clientPrivKey.PublicKey().Bytes()

	codec := StreamDecryptCodec{Csvc: NewCryptoSvc(serverPrivKey)}
	RegisterCurrentGoroutine(clientPubKey)

	chunk := make([]byte, 1<<20)
	_, err = rand.Read(chunk)
	require.NoError(b, err)
	msg := &c2pb.ReportFileRequest{
		Context: &c2pb.ReportFileRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{
				TaskId: 42,
				Jwt:    "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJiZWFjb24tMSJ9.signature",
			},
		},
		Chunk: &epb.File{
			Metadata: &epb.FileMetadata{
				Path:         "/var/log/exfil/archive.tar.gz",
				Owner:        "root",
				Group:        "root",
				Permissions:  "0644",
				Size:         10 << 20,
				Sha3_256Hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			},
			Chunk: chunk,
		},
	}

	wire, err := codec.Marshal(msg)
	require.NoError(b, err)
	raw := wire.Materialize()
	wire.Free()

	const frameSize = 16 << 10
	var chunked mem.BufferSlice
	for off := 0; off < len(raw); off += frameSize {
		end := min(off+frameSize, len(raw))
		chunked = append(chunked, mem.SliceBuffer(raw[off:end]))
	}

	b.ResetTimer()
	b.ReportAllocs()
	b.SetBytes(int64(len(chunk)))

	for i := 0; i < b.N; i++ {
		var out c2pb.ReportFileRequest
		if err := codec.Unmarshal(chunked, &out); err != nil {
			b.Fatal(err)
		}
		if out.Chunk == nil || len(out.Chunk.Chunk) != len(chunk) {
			b.Fatalf("unexpected chunk len")
		}
	}
}
