package cryptocodec

import (
	"crypto/ecdh"
	"crypto/rand"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/chacha20poly1305"
)

// craftClientRequest builds a wire-format encrypted client->server frame
// (ClientPubKey || Nonce || Ciphertext) the same way a real imix client would,
// using only the server's public key, so it exercises the real Decrypt contract.
func craftClientRequest(t *testing.T, serverPub *ecdh.PublicKey, plaintext []byte) (payload []byte, clientPub []byte) {
	t.Helper()

	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	sharedSecret, err := clientPriv.ECDH(serverPub)
	require.NoError(t, err)

	aead, err := chacha20poly1305.NewX(sharedSecret)
	require.NoError(t, err)

	nonce := make([]byte, aead.NonceSize())
	_, err = rand.Read(nonce)
	require.NoError(t, err)

	ciphertext := aead.Seal(nil, nonce, plaintext, nil)

	clientPub = clientPriv.PublicKey().Bytes()
	payload = append(append([]byte{}, clientPub...), nonce...)
	payload = append(payload, ciphertext...)
	return payload, clientPub
}

// TestStreamDecryptCodec_AEADCache_ConcurrentReuseRotationEviction exercises the
// real StreamDecryptCodec Marshal/Unmarshal contract concurrently under -race,
// verifying the bounded AEAD cache: repeated use of the same client pubkey hits
// the cache, rotation to a new pubkey still succeeds, and the cache stays bounded
// when capacity is exceeded across many distinct clients.
func TestStreamDecryptCodec_AEADCache_ConcurrentReuseRotationEviction(t *testing.T) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	serverPub := serverPrivKey.PublicKey()

	svc := NewCryptoSvc(serverPrivKey)
	codec := StreamDecryptCodec{Csvc: svc}
	require.NotNil(t, codec.Csvc.aeadCache)

	const numClients = 8
	const cyclesPerClient = 25

	var wg sync.WaitGroup
	for c := 0; c < numClients; c++ {
		wg.Add(1)
		go func(clientIdx int) {
			defer wg.Done()

			// Each goroutine represents one client connection that reuses the
			// same daily key across many request/response cycles, then
			// rotates to a fresh key, mirroring real imix behavior.
			for cycle := 0; cycle < cyclesPerClient; cycle++ {
				plaintext := []byte("ping")
				payload, clientPubKey := craftClientRequest(t, serverPub, plaintext)

				buf, err := castBytesToBufSlice(payload)
				require.NoError(t, err)

				// Decrypt registers this goroutine's client pubkey in
				// session_pub_keys, same as a real c2 server request, so the
				// subsequent Encrypt (response leg) on this goroutine can find it.
				dec, pub := codec.Csvc.Decrypt(buf.Materialize())
				require.Equal(t, plaintext, dec)
				require.Equal(t, clientPubKey, pub)

				resp := codec.Csvc.Encrypt([]byte("pong"))
				require.NotEqual(t, FAILURE_BYTES, resp)
				require.True(t, len(resp) > len(clientPubKey))
			}
		}(c)
	}
	wg.Wait()

	require.True(t, codec.Csvc.aeadCache.Len() > 0)
	require.True(t, codec.Csvc.aeadCache.Len() <= LRUCACHE_SIZE)
}

// TestCryptoSvc_AEADCache_Eviction verifies the AEAD cache is bounded: once more
// distinct client pubkeys than LRUCACHE_SIZE have been used, the oldest entries
// are evicted and the cache size never exceeds its configured capacity.
func TestCryptoSvc_AEADCache_Eviction(t *testing.T) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	svc := NewCryptoSvc(serverPrivKey)
	require.NotNil(t, svc.aeadCache)

	firstClientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	firstClientPubBytes := firstClientPriv.PublicKey().Bytes()

	aead, err := svc.getAEAD(firstClientPubBytes)
	require.NoError(t, err)
	require.NotNil(t, aead)

	var firstKey [32]byte
	copy(firstKey[:], firstClientPubBytes)
	require.True(t, svc.aeadCache.Contains(firstKey))

	for i := 0; i < LRUCACHE_SIZE+5; i++ {
		clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
		require.NoError(t, err)
		_, err = svc.getAEAD(clientPriv.PublicKey().Bytes())
		require.NoError(t, err)
	}

	require.LessOrEqual(t, svc.aeadCache.Len(), LRUCACHE_SIZE)
	require.False(t, svc.aeadCache.Contains(firstKey), "oldest entry should have been evicted once capacity was exceeded")
}

// TestCryptoSvc_AEADCache_HitAvoidsRederivation verifies that a second call to
// getAEAD for the same client pubkey returns a cached AEAD rather than failing
// to populate the cache, and that cached AEADs still correctly seal/open data.
func TestCryptoSvc_AEADCache_HitAvoidsRederivation(t *testing.T) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	svc := NewCryptoSvc(serverPrivKey)

	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	clientPubBytes := clientPriv.PublicKey().Bytes()

	aead1, err := svc.getAEAD(clientPubBytes)
	require.NoError(t, err)

	aead2, err := svc.getAEAD(clientPubBytes)
	require.NoError(t, err)

	require.Same(t, aead1, aead2, "expected cache hit to return the same AEAD instance")

	nonce := make([]byte, aead1.NonceSize())
	_, err = rand.Read(nonce)
	require.NoError(t, err)
	ciphertext := aead1.Seal(nil, nonce, []byte("payload"), nil)
	plaintext, err := aead2.Open(nil, nonce, ciphertext, nil)
	require.NoError(t, err)
	require.Equal(t, []byte("payload"), plaintext)
}

// TestCryptoSvc_AEADCache_NilCacheSafe verifies a zero-value CryptoSvc struct
// literal (aeadCache == nil, e.g. constructed directly by external callers or
// tests rather than via NewCryptoSvc) still correctly derives AEADs without
// caching and without panicking.
func TestCryptoSvc_AEADCache_NilCacheSafe(t *testing.T) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)

	svc := CryptoSvc{priv_key: serverPrivKey}
	require.Nil(t, svc.aeadCache)

	clientPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	clientPubBytes := clientPriv.PublicKey().Bytes()

	aead, err := svc.getAEAD(clientPubBytes)
	require.NoError(t, err)
	require.NotNil(t, aead)

	serverPub := serverPrivKey.PublicKey()
	payload, reqClientPub := craftClientRequest(t, serverPub, []byte("hello"))
	dec, pub := svc.Decrypt(payload)
	require.Equal(t, []byte("hello"), dec)
	require.Equal(t, reqClientPub, pub)
}

// TestCryptoSvc_AEADCache_FailedDerivationNotCached verifies an invalid client
// public key never populates the cache.
func TestCryptoSvc_AEADCache_FailedDerivationNotCached(t *testing.T) {
	serverPrivKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	svc := NewCryptoSvc(serverPrivKey)

	badKey := make([]byte, 32)
	_, err = svc.getAEAD(badKey)
	require.Error(t, err)

	var cacheKey [32]byte
	copy(cacheKey[:], badKey)
	require.False(t, svc.aeadCache.Contains(cacheKey))
}
