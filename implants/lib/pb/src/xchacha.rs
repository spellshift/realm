use anyhow::{Context, Result};
use bytes::{Buf, BufMut};
use chacha20poly1305::{aead::generic_array::GenericArray, aead::Aead, AeadCore, KeyInit};
use lru::LruCache;
use prost::Message;
use rand::rngs::OsRng;
use rand_chacha::rand_core::SeedableRng;
use std::{
    io::{Read, Write},
    marker::PhantomData,
    num::NonZeroUsize,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tonic::{
    codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder},
    Status,
};
use x25519_dalek::{EphemeralSecret, PublicKey};

// Default / fallback pubkey used when no real server pubkey has been configured.
// Standalone builds of eldritch, golem, etc. that do not need encrypted C2 will use this.
const DEFAULT_PUBKEY: [u8; 32] = [
    165, 30, 122, 188, 50, 89, 111, 214, 247, 4, 189, 217, 188, 37, 200, 190, 2, 180, 175, 107,
    194, 147, 177, 98, 103, 84, 99, 120, 72, 73, 87, 37,
];

/// Override set by imix at runtime via `set_server_pubkey`. If not set, DEFAULT_PUBKEY is used.
static SERVER_PUBKEY_OVERRIDE: OnceLock<[u8; 32]> = OnceLock::new();

/// Called by imix early in startup to provide the real server public key.
/// Subsequent calls are no-ops.
pub fn set_server_pubkey(key: [u8; 32]) {
    let _ = SERVER_PUBKEY_OVERRIDE.set(key);
}

fn get_server_pubkey() -> [u8; 32] {
    *SERVER_PUBKEY_OVERRIDE.get().unwrap_or(&DEFAULT_PUBKEY)
}

// ------------

/// Default client key rotation interval: 24 hours.
pub const DEFAULT_KEY_ROTATION_INTERVAL: Duration = Duration::from_secs(86400);

/// Override set by imix at runtime via `set_key_rotation_interval`. If not set,
/// `DEFAULT_KEY_ROTATION_INTERVAL` is used.
static KEY_ROTATION_INTERVAL_OVERRIDE: OnceLock<Duration> = OnceLock::new();

/// Called by imix early in startup to configure the client key rotation interval.
/// Subsequent calls are no-ops.
pub fn set_key_rotation_interval(interval: Duration) {
    let _ = KEY_ROTATION_INTERVAL_OVERRIDE.set(interval);
}

fn get_key_rotation_interval() -> Duration {
    *KEY_ROTATION_INTERVAL_OVERRIDE
        .get()
        .unwrap_or(&DEFAULT_KEY_ROTATION_INTERVAL)
}

struct ActiveKey {
    pub_key: [u8; 32],
    shared_secret: [u8; 32],
    server_pubkey: [u8; 32],
    created_at: Instant,
}

fn active_key() -> &'static Mutex<Option<ActiveKey>> {
    static ACTIVE_KEY: OnceLock<Mutex<Option<ActiveKey>>> = OnceLock::new();
    ACTIVE_KEY.get_or_init(|| Mutex::new(None))
}

fn generate_keypair(server_pubkey: [u8; 32]) -> ([u8; 32], [u8; 32]) {
    let server_public = PublicKey::from(server_pubkey);
    let rng = rand_chacha::ChaCha20Rng::from_entropy();
    let client_secret = EphemeralSecret::random_from_rng(rng);
    let client_public = PublicKey::from(&client_secret);
    let shared_secret = client_secret.diffie_hellman(&server_public);
    (*client_public.as_bytes(), *shared_secret.as_bytes())
}

fn get_or_rotate_active_key() -> ([u8; 32], [u8; 32]) {
    let interval = get_key_rotation_interval();
    let server_pubkey = get_server_pubkey();

    if interval.is_zero() {
        let (pub_key, shared_secret) = generate_keypair(server_pubkey);
        add_key_history(pub_key, shared_secret);
        return (pub_key, shared_secret);
    }

    let mut guard = active_key().lock().unwrap(); // Mutex's must unwrap

    if let Some(active) = guard.as_ref() {
        if active.created_at.elapsed() < interval && active.server_pubkey == server_pubkey {
            return (active.pub_key, active.shared_secret);
        }
    }

    let (pub_key, shared_secret) = generate_keypair(server_pubkey);
    add_key_history(pub_key, shared_secret);
    *guard = Some(ActiveKey {
        pub_key,
        shared_secret,
        server_pubkey,
        created_at: Instant::now(),
    });

    (pub_key, shared_secret)
}

// ------------

const KEY_CACHE_SIZE: usize = 1024;
const PUBKEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;

// The client and server may have multiple connections open and they may not resolve in order or sequentially.
// To handle this ephemeral public keys and shared secrets are stored in a hashmap key_history where they can be looked up
// by public key.
fn key_history() -> &'static Mutex<LruCache<[u8; 32], [u8; 32]>> {
    static ARRAY: OnceLock<Mutex<LruCache<[u8; 32], [u8; 32]>>> = OnceLock::new();
    ARRAY.get_or_init(|| Mutex::new(LruCache::new(NonZeroUsize::new(KEY_CACHE_SIZE).unwrap())))
}

fn add_key_history(pub_key: [u8; 32], shared_secret: [u8; 32]) {
    key_history().lock().unwrap().put(pub_key, shared_secret); // Mutex's must unwrap
}

fn get_key(pub_key: [u8; 32]) -> Result<[u8; 32]> {
    // Lookup the shared secret based on the public key
    let res = *key_history()
        .lock()
        .unwrap() // Mutex's must unwrap
        .get(&pub_key)
        .context("Unable to find shared secret for the public key received")?;
    Ok(res)
}

fn encrypt_impl(pt_vec: Vec<u8>) -> Result<Vec<u8>> {
    let (client_pub_key, shared_secret) = get_or_rotate_active_key();

    // Generate nonce and cipher
    let cipher = chacha20poly1305::XChaCha20Poly1305::new(GenericArray::from_slice(&shared_secret));
    let nonce = chacha20poly1305::XChaCha20Poly1305::generate_nonce(&mut OsRng);

    // Encrypt data
    let ciphertext: Vec<u8> = match cipher.encrypt(&nonce, pt_vec.as_slice()) {
        Ok(ct) => ct,
        Err(err) => {
            #[cfg(feature = "print_debug")]
            log::debug!(
                "encode error unable to read bytes while encrypting: {:?}",
                err
            );
            return Err(anyhow::anyhow!("Encryption failed: {:?}", err));
        }
    };

    // Build result: pubkey + nonce + ciphertext
    let mut result = Vec::new();
    result.extend_from_slice(&client_pub_key);
    result.extend_from_slice(nonce.as_slice());
    result.extend_from_slice(&ciphertext);

    Ok(result)
}

fn decrypt_impl(ct_vec: Vec<u8>) -> Result<Vec<u8>> {
    if ct_vec.is_empty() {
        return Ok(vec![]);
    }

    if ct_vec.len() < PUBKEY_LEN + NONCE_LEN {
        anyhow::bail!("Message too small to contain public key and nonce");
    }

    // Extract components
    let client_public = ct_vec
        .get(0..PUBKEY_LEN)
        .context("Input buffer doesn't have enough bytes for public key")?;

    let nonce = ct_vec
        .get(PUBKEY_LEN..PUBKEY_LEN + NONCE_LEN)
        .context("Input buffer doesn't have enough bytes for nonce")?;

    let ciphertext = ct_vec
        .get(PUBKEY_LEN + NONCE_LEN..)
        .context("Input buffer doesn't have enough bytes for ciphertext")?;

    // Get private key based on messages public key

    let client_private_bytes = get_key(client_public.try_into()?).map_err(from_anyhow_error)?;

    let cipher =
        chacha20poly1305::XChaCha20Poly1305::new(GenericArray::from_slice(&client_private_bytes));

    let plaintext = cipher
        .decrypt(GenericArray::from_slice(nonce), ciphertext)
        .map_err(|e| anyhow::anyhow!("Decryption failed: {:?}", e))?;

    Ok(plaintext)
}

// ------------

#[derive(Debug, Clone, Default)]
pub struct ChaChaSvc {}

#[derive(Debug, Clone)]
pub struct ChachaCodec<T, U>(PhantomData<(T, U)>, ChaChaSvc);

impl<T, U> Default for ChachaCodec<T, U> {
    fn default() -> Self {
        #[cfg(feature = "print_debug")]
        log::debug!("Loaded custom codec with xchacha encryption");
        Self(PhantomData, ChaChaSvc::default())
    }
}

impl<T, U> Codec for ChachaCodec<T, U>
where
    T: Message + Send + 'static,
    U: Message + Default + Send + 'static,
{
    type Encode = T;
    type Decode = U;
    type Encoder = ChachaEncrypt<T, U>;
    type Decoder = ChachaDecrypt<T, U>;

    fn encoder(&mut self) -> Self::Encoder {
        ChachaEncrypt(PhantomData, ChaChaSvc::default())
    }

    fn decoder(&mut self) -> Self::Decoder {
        ChachaDecrypt(PhantomData, ChaChaSvc::default())
    }
}

// ---

#[derive(Debug)]
pub struct ChachaEncrypt<T, U>(PhantomData<(T, U)>, ChaChaSvc);

impl<T, U> Encoder for ChachaEncrypt<T, U>
where
    T: Message + Send + 'static,
    U: Message + Default + Send + 'static,
{
    type Item = T;
    type Error = Status;

    fn encode(&mut self, item: Self::Item, buf: &mut EncodeBuf<'_>) -> Result<(), Self::Error> {
        if !buf.has_remaining_mut() {
            // This should never happen but if it does the agent will be unable to queue new messages to the buffer until it's drained.
            #[cfg(feature = "print_debug")]
            log::debug!("DANGER can't add to the buffer.");
        }

        let _ = match encrypt_impl(item.encode_to_vec()) {
            Ok(pub_nonce_ct) => buf.writer().write_all(&pub_nonce_ct),
            Err(err) => return Err(Status::new(tonic::Code::Internal, err.to_string())),
        };

        Ok(())
    }
}

// ---
//

#[derive(Debug)]
pub struct ChachaDecrypt<T, U>(PhantomData<(T, U)>, ChaChaSvc);

impl<T, U> Decoder for ChachaDecrypt<T, U>
where
    T: Message + Send + 'static,
    U: Message + Default + Send + 'static,
{
    type Item = U;
    type Error = Status;

    fn decode(&mut self, buf: &mut DecodeBuf<'_>) -> Result<Option<Self::Item>, Self::Error> {
        // public key + xchacha nonce + ciphertext
        let mut reader = buf.reader();
        let mut bytes_in = Vec::new();
        let bytes_read = match reader.read_to_end(&mut bytes_in) {
            Ok(n) => n,
            Err(err) => {
                #[cfg(feature = "print_debug")]
                log::debug!(
                    "decode error unable to read bytes from decode reader: {:?}",
                    err
                );
                return Err(Status::new(tonic::Code::Internal, err.to_string()));
            }
        };

        log::debug!("Bytes read from server: {}", bytes_read);

        if bytes_read == 0 {
            let item = Message::decode(bytes_in.get(0..bytes_read).unwrap())
                .map(Option::Some)
                .map_err(from_decode_error)?;

            return Ok(item);
        }

        let plaintext = decrypt_impl(bytes_in.get(0..bytes_read).unwrap().to_vec())
            .map_err(from_anyhow_error)?;

        // Serialize
        let item = Message::decode(bytes::Bytes::from(plaintext))
            .map(Option::Some)
            .map_err(from_decode_error)?;

        Ok(item)
    }
}

fn from_anyhow_error(error: anyhow::Error) -> Status {
    Status::new(tonic::Code::Internal, error.to_string())
}

fn from_decode_error(error: prost::DecodeError) -> Status {
    // Map Protobuf parse errors to an INTERNAL status code, as per
    // https://github.com/grpc/grpc/blob/master/doc/statuscodes.md
    Status::new(tonic::Code::Internal, error.to_string())
}

pub fn encode_with_chacha<T, U>(msg: T) -> Result<Vec<u8>>
where
    T: Message + Send + 'static,
    U: Message + Default + Send + 'static,
{
    encrypt_impl(msg.encode_to_vec())
}

pub fn decode_with_chacha<T, U>(data: &[u8]) -> Result<U>
where
    T: Message + Send + 'static,
    U: Message + Default + Send + 'static,
{
    // Decode protobuf
    match decrypt_impl(data.to_vec()) {
        Ok(plaintext) => {
            U::decode(bytes::Bytes::from(plaintext)).context("Failed to decode protobuf message")
        }
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_key_history_bounded() {
        let mut key_history = key_history().lock().unwrap();
        for i in 0..KEY_CACHE_SIZE * 2 {
            let mut pub_key = [0u8; 32];
            let mut shared_secret = [0u8; 32];
            pub_key[0] = i as u8;
            pub_key[1] = (i >> 8) as u8;
            shared_secret[0] = i as u8;
            shared_secret[1] = (i >> 8) as u8;
            key_history.put(pub_key, shared_secret);
        }
        assert_eq!(key_history.len(), KEY_CACHE_SIZE);
    }
}
