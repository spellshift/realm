package crypto

import (
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"

	"realm.pub/tavern/internal/logging"
	"realm.pub/tavern/internal/secrets"
)

var cryptoLog = logging.For("c2.crypto")

// generateKeyPair generates an ED25519 key pair
func generateKeyPair() (ed25519.PublicKey, ed25519.PrivateKey, error) {
	pubKey, privKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		cryptoLog.Error("failed to generate ED25519 key pair", "error", err)
		return nil, nil, err
	}
	return pubKey, privKey, nil
}

// getKeyPair retrieves or generates the ED25519 key pair from the secrets manager
func getKeyPair(secretsManager secrets.SecretsManager) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	if secretsManager == nil {
		return nil, nil, fmt.Errorf("secrets manager is nil")
	}

	// Check if we already have a key stored (now using ED25519)
	privateKeyBytes, err := secretsManager.GetValue("tavern_ed25519_private_key")
	if errors.Is(err, secrets.ErrSecretNotFound) {
		// Generate a new ED25519 key pair if it doesn't exist
		pubKey, privKey, err := generateKeyPair()
		if err != nil {
			return nil, nil, fmt.Errorf("key generation failed: %v", err)
		}

		// Store the ED25519 private key (64 bytes: seed + public key)
		_, err = secretsManager.SetValue("tavern_ed25519_private_key", privKey)
		if err != nil {
			return nil, nil, fmt.Errorf("unable to set 'tavern_ed25519_private_key' using secrets manager: %v", err)
		}
		return pubKey, privKey, nil
	}
	if err != nil {
		// Don't generate a new key on other errors (e.g. a transient secrets backend failure),
		// that would replace the server key and cut off every deployed implant.
		return nil, nil, fmt.Errorf("unable to get 'tavern_ed25519_private_key' using secrets manager: %w", err)
	}

	// ED25519 private key is 64 bytes
	if len(privateKeyBytes) != ed25519.PrivateKeySize {
		return nil, nil, fmt.Errorf("invalid ED25519 private key size: got %d, expected %d", len(privateKeyBytes), ed25519.PrivateKeySize)
	}

	privateKey := ed25519.PrivateKey(privateKeyBytes)
	publicKey := privateKey.Public().(ed25519.PublicKey)

	return publicKey, privateKey, nil
}

// GetPubKeyED25519 returns the server's ED25519 public key
func GetPubKeyED25519(secretsManager secrets.SecretsManager) (ed25519.PublicKey, error) {
	pub, _, err := getKeyPair(secretsManager)
	if err != nil {
		return nil, err
	}
	return pub, nil
}

// GetPrivKeyED25519 returns the server's ED25519 private key
func GetPrivKeyED25519(secretsManager secrets.SecretsManager) (ed25519.PrivateKey, error) {
	_, priv, err := getKeyPair(secretsManager)
	if err != nil {
		return nil, err
	}
	return priv, nil
}

const (
	serverKDFSalt     = "realm-pqc-v1-server"
	mlkemSeedInfo     = "mlkem1024-seed"
	ticketKeyInfo     = "ticket-key"
	MLKEM1024SeedSize = 64
	TicketKeySize     = 32
)

type ServerKeys struct {
	DecapsulationKey *mlkem.DecapsulationKey1024
	TicketKey        []byte
}

func DeriveServerKeys(privKey ed25519.PrivateKey) (*ServerKeys, error) {
	if len(privKey) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("invalid ED25519 private key size: got %d, expected %d", len(privKey), ed25519.PrivateKeySize)
	}
	seed := privKey.Seed()
	defer clear(seed)

	mlkemSeed, err := hkdf.Key(sha512.New384, seed, []byte(serverKDFSalt), mlkemSeedInfo, MLKEM1024SeedSize)
	if err != nil {
		return nil, fmt.Errorf("failed to derive ML-KEM-1024 seed: %w", err)
	}
	defer clear(mlkemSeed)
	ticketKey, err := hkdf.Key(sha512.New384, seed, []byte(serverKDFSalt), ticketKeyInfo, TicketKeySize)
	if err != nil {
		return nil, fmt.Errorf("failed to derive ticket key: %w", err)
	}
	dk, err := mlkem.NewDecapsulationKey1024(mlkemSeed)
	if err != nil {
		return nil, fmt.Errorf("failed to create ML-KEM-1024 decapsulation key: %w", err)
	}
	return &ServerKeys{DecapsulationKey: dk, TicketKey: ticketKey}, nil
}

func GetServerKeys(secretsManager secrets.SecretsManager) (*ServerKeys, error) {
	privKey, err := GetPrivKeyED25519(secretsManager)
	if err != nil {
		return nil, err
	}
	return DeriveServerKeys(privKey)
}

func (k *ServerKeys) PublicKey() []byte {
	return k.DecapsulationKey.EncapsulationKey().Bytes()
}

func (k *ServerKeys) PublicKeyBase64() string {
	return base64.StdEncoding.EncodeToString(k.PublicKey())
}

func (k *ServerKeys) Fingerprint() string {
	sum := sha256.Sum256(k.PublicKey())
	return hex.EncodeToString(sum[:])
}
