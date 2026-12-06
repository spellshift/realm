package cryptocodec

import (
	"bytes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"errors"
	"fmt"
	"runtime/debug"
	"strconv"

	"github.com/cloudflare/circl/dh/x25519"
	lru "github.com/hashicorp/golang-lru/v2"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/mem"
	"realm.pub/tavern/internal/logging"
)

var (
	log              = logging.For("c2.crypto")
	session_pub_keys = NewSyncMap()
	codecBufferPool  = mem.NewTieredBufferPool(
		4<<10,
		16<<10,
		32<<10,
		256<<10,
		(1<<20)+(64<<10),
		(2<<20)+(64<<10),
		(4<<20)+(64<<10),
	)
)

// This size limits the number of concurrent connections each server can handle.
// I can't imagine a single server handling more than 10k connections at once but just in case.
const LRUCACHE_SIZE = 10480

type SyncMap struct {
	Map *lru.Cache[int, []byte] // Example data map
}

func NewSyncMap() *SyncMap {
	l, err := lru.New[int, []byte](LRUCACHE_SIZE)
	if err != nil {
		log.Error("failed to create session key LRU cache", "error", err)
	}
	return &SyncMap{Map: l}
}

func (s *SyncMap) String() string {
	var res string
	allkeys := s.Map.Keys()
	for _, k := range allkeys {
		v, _ := s.Map.Peek(k)
		res = fmt.Sprintf("%sid: %d pubkey: %x\n", res, k, v)
	}
	return res
}

func (s *SyncMap) Load(key int) ([]byte, bool) {
	return s.Map.Get(key)
}

func (s *SyncMap) Store(key int, value []byte) {
	s.Map.Add(key, value)
}

// TODO: Should we make this a random long byte array in case it gets used anywhere to avoid encrypting data with a weak key? - Sliver handles errors in this way.
var FAILURE_BYTES = []byte{}

func castBytesToBufSlice(buf []byte) (mem.BufferSlice, error) {
	r := bytes.NewBuffer(buf)
	res, e := mem.ReadAll(r, mem.DefaultBufferPool())
	if e != nil {
		log.Error("failed to read buffer slice", "error", e)
		return res, e
	}
	return res, nil
}

func init() {
	encoding.RegisterCodecV2(StreamDecryptCodec{})
	log.Debug("registered xchacha20-poly1305 gRPC codec")
}

type StreamDecryptCodec struct {
	Csvc CryptoSvc
	pool mem.BufferPool
}

func NewStreamDecryptCodec() StreamDecryptCodec {
	return StreamDecryptCodec{}
}

func (s StreamDecryptCodec) bufferPool() mem.BufferPool {
	if s.pool != nil {
		return s.pool
	}
	return codecBufferPool
}

func (s StreamDecryptCodec) Marshal(v any) (mem.BufferSlice, error) {
	proto := encoding.GetCodecV2("proto")
	if proto == nil {
		log.Error("proto codec is not registered")
		return nil, errors.New("'proto' codec is not registered")
	}

	res, err := proto.Marshal(v)
	if err != nil {
		res.Free()
		log.Error("failed to marshal protobuf message", "error", err)
		return nil, err
	}
	defer res.Free()

	pool := s.bufferPool()
	matBuf := res.MaterializeToBuffer(pool)
	defer matBuf.Free()

	return s.Csvc.encryptToBuffer(matBuf.ReadOnlyData(), pool), nil
}

func (s StreamDecryptCodec) Unmarshal(buf mem.BufferSlice, v any) error {
	proto := encoding.GetCodecV2("proto")
	if proto == nil {
		log.Error("proto codec is not registered")
		return errors.New("'proto' codec is not registered")
	}

	pool := s.bufferPool()
	matBuf := buf.MaterializeToBuffer(pool)
	defer matBuf.Free()

	decBuf := s.Csvc.decryptToBuffer(matBuf.ReadOnlyData(), pool)
	if decBuf == nil {
		return proto.Unmarshal(mem.BufferSlice{}, v)
	}
	defer decBuf.Free()

	return proto.Unmarshal(mem.BufferSlice{decBuf}, v)
}

func (s StreamDecryptCodec) Name() string {
	return "xchacha20-poly1305"
}

type CryptoSvc struct {
	// Aead cipher.AEAD
	priv_key *ecdh.PrivateKey
}

func NewCryptoSvc(priv_key *ecdh.PrivateKey) CryptoSvc {
	return CryptoSvc{
		priv_key: priv_key,
	}
}

func (csvc *CryptoSvc) generate_shared_key(client_pub_key_bytes []byte) []byte {
	if csvc.priv_key == nil {
		log.Debug("server x25519 private key is nil")
		return FAILURE_BYTES
	}
	x22519_curve := ecdh.X25519()
	client_pub_key, err := x22519_curve.NewPublicKey(client_pub_key_bytes)
	if err != nil {
		log.Debug("failed to parse client x25519 public key", "key_len", len(client_pub_key_bytes), "error", err)
		return FAILURE_BYTES
	}

	shared_key, err := csvc.priv_key.ECDH(client_pub_key)
	if err != nil {
		log.Debug("failed to derive x25519 shared secret", "error", err)
		return FAILURE_BYTES
	}

	return shared_key
}

func (csvc *CryptoSvc) prepareDecrypt(in []byte) (cipher.AEAD, []byte, []byte, []byte, bool) {
	if len(in) == 0 {
		log.Trace("received empty encrypted c2 frame")
		return nil, nil, nil, nil, false
	}
	if len(in) < x25519.Size {
		log.Debug("encrypted c2 frame shorter than x25519 public key", "input_len", len(in), "min_len", x25519.Size)
		return nil, nil, nil, nil, false
	}

	clientPubKey := make([]byte, x25519.Size)
	copy(clientPubKey, in[:x25519.Size])

	ids, err := goAllIds()
	if err != nil {
		log.Error("failed to inspect goroutine id", "error", err)
		return nil, nil, nil, nil, false
	}
	session_pub_keys.Store(ids.Id, clientPubKey)

	derivedKey := csvc.generate_shared_key(clientPubKey)
	aead, err := chacha20poly1305.NewX(derivedKey)
	if err != nil {
		log.Debug("failed to initialize xchacha20-poly1305 cipher", "error", err)
		return nil, nil, nil, nil, false
	}

	payload := in[x25519.Size:]
	if len(payload) < aead.NonceSize() {
		log.Debug("encrypted c2 payload shorter than nonce", "payload_len", len(payload), "min_len", aead.NonceSize())
		return nil, nil, nil, nil, false
	}

	nonce, ciphertext := payload[:aead.NonceSize()], payload[aead.NonceSize():]
	if len(ciphertext) < aead.Overhead() {
		log.Debug("encrypted c2 ciphertext shorter than authentication tag", "ciphertext_len", len(ciphertext), "min_len", aead.Overhead())
		return nil, nil, nil, nil, false
	}
	return aead, nonce, ciphertext, clientPubKey, true
}

func (csvc *CryptoSvc) decryptToBuffer(in []byte, pool mem.BufferPool) mem.Buffer {
	aead, nonce, ciphertext, _, ok := csvc.prepareDecrypt(in)
	if !ok {
		return nil
	}

	plaintextLen := len(ciphertext) - aead.Overhead()
	if plaintextLen == 0 || pool == nil || mem.IsBelowBufferPoolingThreshold(plaintextLen) {
		plaintext, err := aead.Open(nil, nonce, ciphertext, nil)
		if err != nil {
			log.Warn("failed to decrypt c2 frame", "error", err)
			return nil
		}
		if len(plaintext) == 0 {
			return nil
		}
		return mem.SliceBuffer(plaintext)
	}

	bufPtr := pool.Get(plaintextLen)
	plaintext, err := aead.Open((*bufPtr)[:0], nonce, ciphertext, nil)
	if err != nil {
		pool.Put(bufPtr)
		log.Warn("failed to decrypt c2 frame", "error", err)
		return nil
	}
	*bufPtr = plaintext
	return mem.NewBuffer(bufPtr, pool)
}

func (csvc *CryptoSvc) Decrypt(in_arr []byte) ([]byte, []byte) {
	aead, nonce, ciphertext, clientPubKey, ok := csvc.prepareDecrypt(in_arr)
	if !ok {
		return FAILURE_BYTES, FAILURE_BYTES
	}

	plaintext, err := aead.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		log.Warn("failed to decrypt c2 frame", "error", err)
		return FAILURE_BYTES, FAILURE_BYTES
	}

	return plaintext, clientPubKey
}

// RegisterCurrentGoroutine associates the current goroutine ID with client public key bytes.
func RegisterCurrentGoroutine(clientPubKey []byte) {
	if len(clientPubKey) == 0 {
		return
	}
	ids, err := goAllIds()
	if err != nil {
		return
	}
	session_pub_keys.Store(ids.Id, clientPubKey)
}

// GetSessionPubKey attempts to retrieve the client public key for the current goroutine or its ancestors.
func GetSessionPubKey() ([]byte, bool) {
	ids, err := goAllIds()
	if err != nil {
		return nil, false
	}
	candidateIDs := append([]int{ids.Id, ids.ParentId}, ids.Others...)
	for _, id := range candidateIDs {
		if id == 0 {
			continue
		}
		if pk, ok := session_pub_keys.Load(id); ok {
			return pk, true
		}
	}
	return nil, false
}

func (csvc *CryptoSvc) prepareEncrypt() ([]byte, cipher.AEAD, bool) {
	ids, err := goAllIds()
	if err != nil {
		log.Error("failed to inspect goroutine id", "error", err)
		return nil, nil, false
	}

	var clientPubKey []byte
	ok := false
	candidateIDs := append([]int{ids.Id, ids.ParentId}, ids.Others...)
	for _, candID := range candidateIDs {
		if candID == 0 {
			continue
		}
		clientPubKey, ok = session_pub_keys.Load(candID)
		if ok {
			break
		}
	}
	if !ok {
		log.Debug("session public key not found for goroutine", "goid", ids.Id, "parent_goid", ids.ParentId)
		return nil, nil, false
	}

	sharedKey := csvc.generate_shared_key(clientPubKey)
	aead, err := chacha20poly1305.NewX(sharedKey)
	if err != nil {
		log.Error("failed to initialize xchacha20-poly1305 cipher", "error", err)
		return nil, nil, false
	}

	return clientPubKey, aead, true
}

func sealInto(dst, clientPubKey []byte, aead cipher.AEAD, plaintext []byte) ([]byte, bool) {
	headerLen := len(clientPubKey) + aead.NonceSize()
	copy(dst[:len(clientPubKey)], clientPubKey)
	nonce := dst[len(clientPubKey):headerLen]
	if _, err := rand.Read(nonce); err != nil {
		log.Error("failed to generate xchacha20-poly1305 nonce", "error", err)
		return nil, false
	}
	return aead.Seal(dst[:headerLen], nonce, plaintext, nil), true
}

func (csvc *CryptoSvc) encryptToBuffer(plaintext []byte, pool mem.BufferPool) mem.BufferSlice {
	clientPubKey, aead, ok := csvc.prepareEncrypt()
	if !ok {
		return mem.BufferSlice{}
	}

	totalLen := len(clientPubKey) + aead.NonceSize() + len(plaintext) + aead.Overhead()
	if pool == nil || mem.IsBelowBufferPoolingThreshold(totalLen) {
		out := make([]byte, totalLen)
		sealed, ok := sealInto(out, clientPubKey, aead, plaintext)
		if !ok {
			return mem.BufferSlice{}
		}
		return mem.BufferSlice{mem.SliceBuffer(sealed)}
	}

	bufPtr := pool.Get(totalLen)
	sealed, ok := sealInto(*bufPtr, clientPubKey, aead, plaintext)
	if !ok {
		pool.Put(bufPtr)
		return mem.BufferSlice{}
	}
	*bufPtr = sealed
	return mem.BufferSlice{mem.NewBuffer(bufPtr, pool)}
}

func (csvc *CryptoSvc) Encrypt(in_arr []byte) []byte {
	clientPubKey, aead, ok := csvc.prepareEncrypt()
	if !ok {
		return FAILURE_BYTES
	}

	totalLen := len(clientPubKey) + aead.NonceSize() + len(in_arr) + aead.Overhead()
	out := make([]byte, totalLen)
	sealed, ok := sealInto(out, clientPubKey, aead, in_arr)
	if !ok {
		return FAILURE_BYTES
	}
	return sealed
}

type GoidTrace struct {
	Id       int
	ParentId int
	Others   []int
}

func goAllIds() (GoidTrace, error) {
	buf := debug.Stack()
	// slog.Info(fmt.Sprintf("debug stack: %s", buf))
	var ids []int
	elems := bytes.Fields(buf)
	for i, elem := range elems {
		if bytes.Equal(elem, []byte("goroutine")) && i+1 < len(elems) {
			id, err := strconv.Atoi(string(elems[i+1]))
			if err != nil {
				return GoidTrace{}, err
			}
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return GoidTrace{}, errors.New("failed to parse goroutine id from stack")
	}
	if len(ids) == 1 {
		return GoidTrace{Id: ids[0]}, nil
	}
	res := GoidTrace{
		Id:       ids[0],
		ParentId: ids[1],
		Others:   ids[2:],
	}
	return res, nil
}
