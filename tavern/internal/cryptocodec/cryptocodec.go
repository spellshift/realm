package cryptocodec

import (
	"bytes"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"fmt"
	"runtime/debug"
	"strconv"
	"sync"

	lru "github.com/hashicorp/golang-lru/v2"
	"golang.org/x/crypto/chacha20poly1305"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/mem"
	"realm.pub/tavern/internal/logging"
)

const (
	HdrHandshake      byte = 0x11
	HdrSession        byte = 0x12
	HdrRespWithTicket byte = 0x13
	HdrResp           byte = 0x14

	MLKEM1024PubKeySize     = 1568
	MLKEM1024CiphertextSize = 1568
	MLKEM1024SeedSize       = 64
	MLKEM1024SharedKeySize  = 32
	SessionIDSize           = 8
	XChaChaKeySize          = 32
	XChaChaNonceSize        = 24
	Poly1305TagSize         = 16
	TicketSize              = XChaChaNonceSize + MLKEM1024SharedKeySize + Poly1305TagSize

	sessionKDFSalt = "realm-pqc-v1-session"
	ticketAAD      = "realm-ticket-v1"
	infoC2S        = "c2s"
	infoS2C        = "s2c"
	infoSID        = "sid"
)

var (
	log            = logging.For("c2.crypto")
	reply_sessions = NewSyncMap()
)

type ReplySession struct {
	SessionID []byte
	S2CKey    []byte
	NewTicket []byte
	mu        sync.Mutex
}

func (r *ReplySession) TakeTicket() []byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	ticket := r.NewTicket
	r.NewTicket = nil
	return ticket
}

// This size limits the number of concurrent connections each server can handle.
// I can't imagine a single server handling more than 10k connections at once but just in case.
const LRUCACHE_SIZE = 10480

type SyncMap struct {
	Map *lru.Cache[int, *ReplySession]
}

func NewSyncMap() *SyncMap {
	l, err := lru.New[int, *ReplySession](LRUCACHE_SIZE)
	if err != nil {
		log.Error("failed to create session LRU cache", "error", err)
	}
	return &SyncMap{Map: l}
}

func (s *SyncMap) String() string {
	var res string
	allkeys := s.Map.Keys()
	for _, k := range allkeys {
		v, _ := s.Map.Peek(k)
		res = fmt.Sprintf("%sid: %d sid: %s\n", res, k, hex.EncodeToString(v.SessionID))
	}
	return res
}

func (s *SyncMap) Load(key int) (*ReplySession, bool) {
	return s.Map.Get(key)
}

func (s *SyncMap) Store(key int, value *ReplySession) {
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
	log.Debug("registered mlkem1024-xchacha20-poly1305 gRPC codec")
}

type StreamDecryptCodec struct {
	Csvc CryptoSvc
}

func NewStreamDecryptCodec() StreamDecryptCodec {
	return StreamDecryptCodec{}
}

func (s StreamDecryptCodec) Marshal(v any) (mem.BufferSlice, error) {
	proto := encoding.GetCodecV2("proto")
	res, err := proto.Marshal(v)
	if err != nil {
		log.Error("failed to marshal protobuf message", "error", err)
		return res, err
	}
	enc_res := s.Csvc.Encrypt(res.Materialize())
	byte_enc_res, err := castBytesToBufSlice(enc_res)

	return byte_enc_res, err
}

func (s StreamDecryptCodec) Unmarshal(buf mem.BufferSlice, v any) error {
	dec_buf, _ := s.Csvc.Decrypt(buf.Materialize())

	proto := encoding.GetCodecV2("proto")
	if proto == nil {
		log.Error("proto codec is not registered")
		return errors.New("'proto' codec is not registered")
	}
	dec_mem_slice, err := castBytesToBufSlice(dec_buf)
	if err != nil {
		log.Error("failed to cast decrypted bytes to buffer slice", "error", err)
		return err
	}
	return proto.Unmarshal(dec_mem_slice, v)
}

func (s StreamDecryptCodec) Name() string {
	return "xchacha20-poly1305"
}

type CryptoSvc struct {
	dk        *mlkem.DecapsulationKey1024
	ticketKey []byte
}

func NewCryptoSvc(dk *mlkem.DecapsulationKey1024, ticketKey []byte) CryptoSvc {
	return CryptoSvc{
		dk:        dk,
		ticketKey: ticketKey,
	}
}

func deriveSessionKeys(sessionSecret []byte) (c2s []byte, s2c []byte, sid []byte, err error) {
	prk, err := hkdf.Extract(sha512.New384, sessionSecret, []byte(sessionKDFSalt))
	if err != nil {
		return nil, nil, nil, err
	}
	defer clear(prk)
	c2s, err = hkdf.Expand(sha512.New384, prk, infoC2S, XChaChaKeySize)
	if err != nil {
		return nil, nil, nil, err
	}
	s2c, err = hkdf.Expand(sha512.New384, prk, infoS2C, XChaChaKeySize)
	if err != nil {
		return nil, nil, nil, err
	}
	sid, err = hkdf.Expand(sha512.New384, prk, infoSID, SessionIDSize)
	if err != nil {
		return nil, nil, nil, err
	}
	return c2s, s2c, sid, nil
}

func sealTicket(ticketKey []byte, sessionSecret []byte) ([]byte, error) {
	aead, err := chacha20poly1305.NewX(ticketKey)
	if err != nil {
		return nil, err
	}
	ticket := make([]byte, XChaChaNonceSize, TicketSize)
	if _, err := rand.Read(ticket); err != nil {
		return nil, err
	}
	return aead.Seal(ticket, ticket[:XChaChaNonceSize], sessionSecret, []byte(ticketAAD)), nil
}

func openTicket(ticketKey []byte, ticket []byte) ([]byte, error) {
	if len(ticket) != TicketSize {
		return nil, fmt.Errorf("invalid ticket size: got %d, expected %d", len(ticket), TicketSize)
	}
	aead, err := chacha20poly1305.NewX(ticketKey)
	if err != nil {
		return nil, err
	}
	return aead.Open(nil, ticket[:XChaChaNonceSize], ticket[XChaChaNonceSize:], []byte(ticketAAD))
}

func openFrame(c2sKey []byte, frame []byte, aadLen int) ([]byte, error) {
	aead, err := chacha20poly1305.NewX(c2sKey)
	if err != nil {
		return nil, err
	}
	nonceEnd := aadLen + XChaChaNonceSize
	if len(frame) < nonceEnd+Poly1305TagSize {
		return nil, errors.New("frame shorter than nonce and tag")
	}
	return aead.Open(nil, frame[aadLen:nonceEnd], frame[nonceEnd:], frame[:aadLen])
}

func (csvc *CryptoSvc) openHandshake(frame []byte) ([]byte, *ReplySession, error) {
	aadLen := 1 + MLKEM1024CiphertextSize
	if len(frame) < aadLen+XChaChaNonceSize+Poly1305TagSize {
		return nil, nil, fmt.Errorf("handshake frame too short: %d", len(frame))
	}
	if csvc.dk == nil {
		return nil, nil, errors.New("decapsulation key not configured")
	}
	sessionSecret, err := csvc.dk.Decapsulate(frame[1:aadLen])
	if err != nil {
		return nil, nil, fmt.Errorf("failed to decapsulate: %w", err)
	}
	defer clear(sessionSecret)
	c2sKey, s2cKey, sid, err := deriveSessionKeys(sessionSecret)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to derive session keys: %w", err)
	}
	plaintext, err := openFrame(c2sKey, frame, aadLen)
	if err != nil {
		return nil, nil, err
	}
	ticket, err := sealTicket(csvc.ticketKey, sessionSecret)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to mint ticket: %w", err)
	}
	return plaintext, &ReplySession{SessionID: sid, S2CKey: s2cKey, NewTicket: ticket}, nil
}

func (csvc *CryptoSvc) openSession(frame []byte) ([]byte, *ReplySession, error) {
	aadLen := 1 + TicketSize
	if len(frame) < aadLen+XChaChaNonceSize+Poly1305TagSize {
		return nil, nil, fmt.Errorf("session frame too short: %d", len(frame))
	}
	sessionSecret, err := openTicket(csvc.ticketKey, frame[1:aadLen])
	if err != nil {
		return nil, nil, fmt.Errorf("failed to open ticket: %w", err)
	}
	defer clear(sessionSecret)
	c2sKey, s2cKey, sid, err := deriveSessionKeys(sessionSecret)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to derive session keys: %w", err)
	}
	plaintext, err := openFrame(c2sKey, frame, aadLen)
	if err != nil {
		return nil, nil, err
	}
	return plaintext, &ReplySession{SessionID: sid, S2CKey: s2cKey}, nil
}

func (csvc *CryptoSvc) open(frame []byte) ([]byte, *ReplySession, error) {
	switch frame[0] {
	case HdrHandshake:
		return csvc.openHandshake(frame)
	case HdrSession:
		return csvc.openSession(frame)
	}
	return nil, nil, fmt.Errorf("unknown frame header: 0x%02x", frame[0])
}

func (csvc *CryptoSvc) Decrypt(in_arr []byte) ([]byte, *ReplySession) {
	if len(in_arr) == 0 {
		log.Trace("received empty encrypted c2 frame")
		return FAILURE_BYTES, nil
	}

	plaintext, session, err := csvc.open(in_arr)
	if err != nil {
		log.Warn("failed to decrypt c2 frame", "error", err)
		return FAILURE_BYTES, nil
	}

	ids, err := goAllIds()
	if err != nil {
		log.Error("failed to inspect goroutine id", "error", err)
		return FAILURE_BYTES, nil
	}

	if in_arr[0] != HdrSession {
		reply_sessions.Store(ids.Id, session)
		return plaintext, session
	}

	existing, ok := reply_sessions.Load(ids.Id)
	if ok && bytes.Equal(existing.SessionID, session.SessionID) {
		return plaintext, existing
	}
	reply_sessions.Store(ids.Id, session)
	return plaintext, session
}

func RegisterCurrentGoroutine(session *ReplySession) {
	if session == nil {
		return
	}
	ids, err := goAllIds()
	if err != nil {
		return
	}
	reply_sessions.Store(ids.Id, session)
}

func GetReplySession() (*ReplySession, bool) {
	ids, err := goAllIds()
	if err != nil {
		return nil, false
	}
	candidateIDs := append([]int{ids.Id, ids.ParentId}, ids.Others...)
	for _, id := range candidateIDs {
		if id == 0 {
			continue
		}
		if session, ok := reply_sessions.Load(id); ok {
			return session, true
		}
	}
	return nil, false
}

func (csvc *CryptoSvc) Encrypt(in_arr []byte) []byte {
	session, ok := GetReplySession()
	if !ok {
		log.Debug("reply session not found for goroutine")
		return FAILURE_BYTES
	}

	aead, err := chacha20poly1305.NewX(session.S2CKey)
	if err != nil {
		log.Error("failed to initialize xchacha20-poly1305 cipher", "error", err)
		return FAILURE_BYTES
	}

	ticket := session.TakeTicket()
	header := make([]byte, 0, 1+SessionIDSize+len(ticket)+XChaChaNonceSize+len(in_arr)+Poly1305TagSize)
	header = append(header, HdrResp)
	if len(ticket) > 0 {
		header[0] = HdrRespWithTicket
	}
	header = append(header, session.SessionID...)
	header = append(header, ticket...)
	aadLen := len(header)

	nonce := make([]byte, XChaChaNonceSize)
	if _, err := rand.Read(nonce); err != nil {
		log.Error("failed to generate xchacha20-poly1305 nonce", "error", err)
		return FAILURE_BYTES
	}
	header = append(header, nonce...)
	return aead.Seal(header, nonce, in_arr, header[:aadLen])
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
		return GoidTrace{}, errors.New("no goroutine id found in stack trace")
	}
	res := GoidTrace{Id: ids[0]}
	if len(ids) > 1 {
		res.ParentId = ids[1]
	}
	if len(ids) > 2 {
		res.Others = ids[2:]
	}
	return res, nil
}
