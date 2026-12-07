package cryptocodec_test

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/cryptocodec"
)

func BenchmarkSessionDecryptEncrypt(b *testing.B) {
	keys := newServerKeys(b, newSecretsPath(b))
	svc := newCryptoSvc(keys)
	client := newTestClient(b, keys.PublicKey())

	_, _, response := decryptReply(svc, client.handshakeFrame(bytes.Repeat([]byte{0x01}, 64)), []byte("welcome"))
	opened, err := client.openResponse(response)
	require.NoError(b, err)
	client.setTicket(opened.ticket)

	payload := bytes.Repeat([]byte{0xAB}, 1024)
	frame := client.sessionFrame(payload)

	b.ReportAllocs()
	b.SetBytes(int64(len(payload)))
	b.ResetTimer()

	onGoroutine(func() {
		for i := 0; i < b.N; i++ {
			plaintext, session := svc.Decrypt(frame)
			if len(plaintext) == 0 || session == nil {
				b.Fatal("Decrypt rejected a valid session frame")
			}
			if len(svc.Encrypt(payload)) == 0 {
				b.Fatal("Encrypt returned an empty frame")
			}
		}
	})
}

func BenchmarkHandshakeDecrypt(b *testing.B) {
	keys := newServerKeys(b, newSecretsPath(b))
	svc := newCryptoSvc(keys)
	client := newTestClient(b, keys.PublicKey())
	payload := bytes.Repeat([]byte{0xAB}, 1024)
	frame := client.handshakeFrame(payload)

	b.ReportAllocs()
	b.SetBytes(int64(len(payload)))
	b.ResetTimer()

	onGoroutine(func() {
		for i := 0; i < b.N; i++ {
			plaintext, session := svc.Decrypt(frame)
			if len(plaintext) == 0 || session == nil || len(session.NewTicket) != cryptocodec.TicketSize {
				b.Fatal("Decrypt rejected a valid handshake frame")
			}
		}
	})
}
