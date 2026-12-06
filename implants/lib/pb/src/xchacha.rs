use anyhow::{Context, Result};
use bytes::{Buf, BufMut};
use chacha20poly1305::{
    aead::generic_array::GenericArray, aead::Aead, aead::Payload, AeadCore, KeyInit,
    XChaCha20Poly1305,
};
use hkdf::Hkdf;
use lru::LruCache;
use ml_kem::{array::Array, kem::Encapsulate, EncapsulationKey1024};
use prost::Message;
use rand::rngs::OsRng;
use sha2::Sha384;
use std::{
    io::{Read, Write},
    marker::PhantomData,
    num::NonZeroUsize,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tonic::{
    codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder},
    Status,
};
use zeroize::{Zeroize, Zeroizing};

pub const HDR_HANDSHAKE: u8 = 0x11;
pub const HDR_SESSION: u8 = 0x12;
pub const HDR_RESP_WITH_TICKET: u8 = 0x13;
pub const HDR_RESP: u8 = 0x14;

pub const MLKEM1024_PUBKEY_SIZE: usize = 1568;
pub const MLKEM1024_CIPHERTEXT_SIZE: usize = 1568;
pub const SESSION_ID_SIZE: usize = 8;
pub const XCHACHA_KEY_SIZE: usize = 32;
pub const XCHACHA_NONCE_SIZE: usize = 24;
pub const POLY1305_TAG_SIZE: usize = 16;
pub const TICKET_SIZE: usize = 72;
pub const DEFAULT_ROTATION_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

const RECENT_SESSIONS_CAPACITY: usize = 1024;
const SESSION_KDF_SALT: &[u8] = b"realm-pqc-v1-session";
const ROTATION_INTERVAL_ENV: &str = "REALM_PQC_ROTATION_INTERVAL_SECS";

const DEFAULT_PUBKEY: [u8; MLKEM1024_PUBKEY_SIZE] = [
    75, 244, 194, 255, 101, 109, 103, 184, 79, 181, 162, 180, 179, 3, 63, 187, 89, 73, 125, 208,
    29, 174, 232, 140, 179, 91, 64, 106, 234, 23, 146, 214, 174, 189, 9, 154, 43, 88, 156, 26, 185,
    49, 203, 102, 53, 15, 204, 187, 178, 140, 109, 123, 250, 196, 214, 97, 133, 39, 58, 123, 8, 92,
    167, 101, 153, 187, 196, 114, 44, 113, 71, 194, 179, 80, 90, 86, 170, 165, 152, 6, 86, 94, 24,
    185, 37, 27, 194, 127, 154, 21, 142, 58, 189, 35, 38, 64, 153, 88, 109, 54, 84, 82, 66, 123,
    46, 40, 150, 18, 249, 151, 24, 140, 137, 129, 248, 199, 108, 99, 35, 86, 108, 72, 87, 159, 176,
    75, 50, 131, 28, 59, 248, 123, 67, 33, 73, 240, 138, 35, 63, 39, 169, 43, 228, 188, 52, 198,
    90, 196, 227, 159, 226, 58, 11, 253, 203, 75, 199, 225, 193, 202, 252, 202, 215, 23, 26, 189,
    40, 22, 208, 101, 7, 64, 80, 168, 196, 116, 145, 252, 217, 170, 187, 81, 10, 238, 75, 8, 30,
    39, 54, 59, 246, 15, 144, 128, 176, 52, 140, 45, 218, 71, 139, 72, 9, 110, 197, 49, 200, 160,
    199, 2, 24, 248, 101, 240, 177, 117, 39, 120, 204, 60, 145, 124, 13, 140, 27, 189, 201, 100,
    28, 161, 71, 104, 91, 187, 104, 70, 92, 104, 226, 32, 112, 64, 0, 127, 183, 166, 43, 36, 49, 0,
    22, 84, 233, 34, 180, 246, 151, 173, 127, 233, 148, 24, 202, 128, 73, 3, 48, 192, 87, 137, 152,
    188, 28, 142, 180, 146, 149, 88, 24, 205, 167, 186, 43, 129, 142, 111, 245, 171, 251, 171, 129,
    198, 137, 33, 122, 121, 81, 137, 219, 92, 28, 32, 194, 201, 156, 179, 240, 74, 153, 57, 195,
    83, 100, 101, 14, 23, 155, 120, 219, 64, 139, 8, 217, 149, 5, 150, 134, 253, 152, 76, 118, 138,
    157, 146, 220, 83, 212, 216, 65, 219, 104, 151, 253, 182, 176, 160, 64, 69, 189, 72, 200, 105,
    108, 69, 130, 3, 160, 126, 66, 139, 228, 57, 128, 174, 250, 174, 170, 40, 112, 15, 233, 193, 4,
    137, 147, 101, 213, 202, 91, 23, 187, 178, 211, 74, 242, 8, 159, 171, 39, 190, 76, 193, 195,
    51, 128, 103, 229, 176, 184, 178, 182, 59, 72, 176, 30, 65, 195, 88, 177, 87, 206, 50, 233, 13,
    231, 52, 48, 170, 186, 18, 22, 92, 96, 216, 195, 142, 125, 150, 206, 70, 113, 87, 14, 250, 131,
    85, 179, 0, 67, 214, 107, 122, 155, 86, 131, 0, 71, 67, 246, 101, 231, 252, 194, 236, 232, 35,
    211, 122, 173, 226, 1, 6, 79, 66, 191, 173, 1, 76, 30, 243, 28, 205, 249, 143, 113, 168, 65,
    219, 168, 66, 72, 180, 118, 56, 213, 86, 104, 114, 169, 182, 106, 90, 89, 19, 200, 214, 186,
    16, 178, 185, 198, 26, 169, 2, 134, 150, 40, 172, 11, 41, 223, 23, 150, 206, 32, 167, 150, 103,
    52, 5, 114, 15, 51, 250, 194, 231, 0, 123, 15, 84, 40, 115, 236, 32, 188, 218, 88, 47, 52, 7,
    247, 241, 5, 211, 243, 60, 240, 169, 129, 25, 176, 157, 132, 43, 119, 164, 37, 65, 53, 43, 81,
    143, 72, 170, 225, 55, 176, 102, 119, 158, 35, 242, 177, 40, 164, 158, 229, 9, 29, 196, 84, 70,
    143, 246, 182, 53, 144, 110, 70, 70, 81, 64, 83, 119, 64, 200, 47, 140, 122, 77, 117, 48, 139,
    176, 224, 50, 134, 6, 183, 138, 106, 177, 88, 41, 40, 213, 198, 169, 191, 169, 71, 34, 233, 85,
    54, 42, 63, 117, 139, 86, 135, 236, 7, 79, 121, 23, 111, 84, 120, 120, 76, 106, 104, 224, 151,
    45, 9, 31, 144, 227, 169, 216, 0, 100, 106, 54, 81, 214, 133, 175, 48, 122, 7, 144, 113, 127,
    103, 123, 148, 44, 113, 9, 204, 195, 154, 45, 51, 179, 227, 2, 8, 169, 24, 58, 48, 183, 111,
    47, 16, 2, 29, 151, 104, 238, 177, 159, 13, 209, 169, 149, 209, 95, 10, 99, 17, 136, 23, 184,
    78, 129, 10, 74, 210, 186, 149, 198, 179, 112, 34, 175, 192, 43, 116, 115, 183, 185, 9, 73,
    126, 187, 138, 99, 103, 55, 92, 241, 228, 182, 110, 25, 165, 189, 58, 88, 80, 219, 48, 216, 36,
    185, 196, 87, 15, 160, 18, 108, 1, 66, 112, 183, 23, 179, 100, 44, 70, 241, 187, 2, 172, 120,
    143, 110, 36, 134, 126, 76, 203, 225, 236, 84, 184, 6, 86, 234, 248, 25, 91, 216, 8, 187, 5,
    161, 70, 104, 27, 197, 116, 112, 168, 208, 134, 20, 65, 206, 193, 2, 39, 150, 166, 24, 26, 69,
    24, 92, 204, 50, 94, 7, 154, 187, 66, 120, 253, 6, 6, 165, 160, 32, 56, 212, 5, 116, 151, 93,
    234, 199, 86, 199, 185, 101, 176, 234, 200, 192, 16, 49, 32, 97, 80, 112, 102, 161, 95, 44, 58,
    139, 104, 113, 140, 36, 74, 247, 96, 67, 70, 105, 191, 17, 40, 156, 145, 134, 120, 198, 72, 88,
    155, 179, 22, 255, 160, 82, 155, 70, 176, 147, 169, 87, 136, 245, 155, 223, 129, 0, 236, 120,
    106, 242, 36, 39, 44, 130, 122, 14, 115, 85, 192, 6, 128, 193, 68, 66, 74, 172, 131, 93, 187,
    17, 62, 186, 138, 188, 40, 202, 74, 117, 0, 113, 66, 117, 51, 28, 177, 45, 89, 91, 151, 90,
    118, 98, 233, 186, 160, 144, 78, 48, 183, 1, 129, 43, 67, 175, 68, 31, 140, 50, 78, 55, 38,
    118, 214, 180, 41, 163, 209, 164, 104, 115, 61, 171, 20, 162, 109, 48, 86, 182, 60, 130, 6,
    148, 38, 216, 136, 65, 31, 91, 139, 250, 229, 128, 199, 36, 202, 105, 210, 103, 227, 7, 117,
    163, 241, 175, 28, 36, 187, 180, 68, 174, 202, 74, 145, 216, 122, 149, 254, 218, 155, 196, 145,
    157, 227, 10, 164, 179, 54, 146, 46, 152, 204, 245, 165, 69, 156, 101, 21, 181, 112, 174, 169,
    177, 17, 101, 82, 25, 164, 87, 145, 126, 106, 93, 35, 135, 119, 96, 89, 96, 146, 107, 195, 110,
    3, 185, 219, 69, 87, 252, 154, 42, 141, 5, 52, 106, 17, 33, 59, 16, 2, 92, 243, 43, 108, 23,
    112, 228, 219, 53, 238, 6, 98, 100, 97, 84, 144, 117, 3, 237, 85, 175, 132, 35, 173, 207, 131,
    4, 56, 16, 166, 166, 85, 50, 242, 103, 95, 44, 243, 162, 153, 133, 4, 178, 155, 132, 89, 231,
    148, 197, 82, 82, 3, 147, 19, 51, 130, 35, 159, 196, 139, 114, 186, 161, 40, 139, 48, 138, 49,
    76, 229, 107, 31, 60, 82, 25, 193, 53, 86, 56, 123, 117, 250, 164, 180, 222, 73, 56, 22, 40,
    116, 220, 132, 77, 136, 234, 88, 237, 249, 188, 121, 220, 203, 109, 9, 143, 48, 162, 164, 242,
    220, 132, 23, 115, 48, 100, 156, 9, 51, 185, 25, 29, 160, 130, 80, 48, 175, 8, 8, 173, 89, 90,
    42, 126, 249, 176, 33, 10, 108, 191, 236, 130, 83, 56, 144, 174, 202, 114, 245, 76, 30, 194,
    165, 157, 39, 0, 136, 29, 5, 203, 27, 162, 193, 180, 75, 76, 135, 213, 43, 115, 201, 2, 83,
    137, 36, 221, 67, 150, 30, 22, 143, 211, 3, 109, 92, 218, 102, 175, 243, 56, 151, 167, 198,
    196, 160, 136, 56, 165, 30, 244, 215, 111, 120, 112, 0, 210, 152, 194, 135, 178, 175, 0, 137,
    163, 38, 91, 137, 72, 27, 19, 3, 188, 116, 38, 166, 51, 87, 244, 87, 178, 210, 99, 196, 171,
    176, 207, 230, 41, 240, 53, 17, 117, 153, 206, 114, 59, 117, 133, 43, 27, 145, 69, 58, 23, 113,
    20, 142, 1, 35, 172, 1, 93, 16, 118, 101, 183, 20, 153, 218, 168, 109, 170, 196, 37, 86, 104,
    98, 12, 249, 28, 18, 73, 75, 98, 102, 196, 225, 242, 164, 249, 151, 186, 206, 50, 196, 212,
    233, 202, 131, 187, 6, 36, 92, 124, 73, 244, 118, 114, 192, 28, 146, 67, 64, 220, 80, 21, 76,
    25, 157, 230, 3, 145, 15, 154, 192, 186, 203, 206, 117, 83, 83, 36, 233, 38, 130, 203, 155,
    246, 22, 123, 59, 36, 162, 124, 56, 141, 155, 19, 128, 247, 28, 34, 242, 100, 57, 213, 20, 101,
    72, 129, 75, 137, 55, 104, 45, 214, 195, 95, 149, 106, 67, 84, 132, 46, 208, 204, 39, 122, 87,
    21, 100, 167, 255, 2, 120, 37, 120, 77, 221, 140, 166, 243, 49, 99, 212, 149, 5, 216, 91, 34,
    248, 73, 156, 121, 146, 115, 244, 91, 72, 110, 217, 138, 120, 39, 12, 169, 4, 200, 0, 123, 117,
    177, 48, 129, 142, 132, 80, 205, 9, 106, 106, 181, 83, 89, 0, 118, 43, 75, 8, 2, 178, 134, 107,
    185, 204, 158, 21, 207, 167, 243, 176, 181, 88, 47, 231, 25, 124, 60, 106, 143, 104, 58, 100,
    55, 212, 114, 83, 219, 105, 24, 132, 189, 226, 131, 48, 169, 84, 56, 13, 230, 184, 113, 79,
    210, 14, 85, 106, 71, 129, 158, 229, 107,
];

static SERVER_PUBKEY_OVERRIDE: OnceLock<[u8; MLKEM1024_PUBKEY_SIZE]> = OnceLock::new();

pub fn set_server_pubkey(key: [u8; MLKEM1024_PUBKEY_SIZE]) -> Result<()> {
    parse_encapsulation_key(&key)?;
    SERVER_PUBKEY_OVERRIDE
        .set(key)
        .map_err(|_| anyhow::anyhow!("server pubkey already configured"))
}

fn get_server_pubkey() -> [u8; MLKEM1024_PUBKEY_SIZE] {
    *SERVER_PUBKEY_OVERRIDE.get().unwrap_or(&DEFAULT_PUBKEY)
}

fn parse_encapsulation_key(bytes: &[u8; MLKEM1024_PUBKEY_SIZE]) -> Result<EncapsulationKey1024> {
    let arr: Array<u8, _> = Array::try_from(bytes.as_slice())
        .map_err(|_| anyhow::anyhow!("invalid ML-KEM-1024 encapsulation key length"))?;
    EncapsulationKey1024::new(&arr)
        .map_err(|_| anyhow::anyhow!("invalid ML-KEM-1024 encapsulation key encoding"))
}

fn server_encapsulation_key() -> Result<EncapsulationKey1024> {
    parse_encapsulation_key(&get_server_pubkey())
}

struct SessionKeys {
    k_c2s: [u8; XCHACHA_KEY_SIZE],
    k_s2c: [u8; XCHACHA_KEY_SIZE],
    seq: u64,
}

impl Zeroize for SessionKeys {
    fn zeroize(&mut self) {
        self.k_c2s.zeroize();
        self.k_s2c.zeroize();
    }
}

impl Drop for SessionKeys {
    fn drop(&mut self) {
        self.zeroize();
    }
}

struct ActiveSession {
    sid: [u8; SESSION_ID_SIZE],
    ticket: [u8; TICKET_SIZE],
    k_c2s: [u8; XCHACHA_KEY_SIZE],
    k_s2c: [u8; XCHACHA_KEY_SIZE],
    seq: u64,
    acquired_at: Instant,
}

impl Zeroize for ActiveSession {
    fn zeroize(&mut self) {
        self.sid.zeroize();
        self.ticket.zeroize();
        self.k_c2s.zeroize();
        self.k_s2c.zeroize();
    }
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        self.zeroize();
    }
}

fn next_handshake_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn lookup_session(
    sid: &[u8; SESSION_ID_SIZE],
) -> Result<([u8; XCHACHA_KEY_SIZE], [u8; XCHACHA_KEY_SIZE], u64)> {
    if let Some(active) = active_session().lock().unwrap().as_ref() {
        if active.sid == *sid {
            return Ok((active.k_c2s, active.k_s2c, active.seq));
        }
    }
    let mut guard = recent_sessions().lock().unwrap();
    let entry = guard.get(sid).context("no session keys found for sid")?;
    Ok((entry.k_c2s, entry.k_s2c, entry.seq))
}

fn active_session() -> &'static Mutex<Option<ActiveSession>> {
    static CELL: OnceLock<Mutex<Option<ActiveSession>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

fn recent_sessions() -> &'static Mutex<LruCache<[u8; SESSION_ID_SIZE], SessionKeys>> {
    static CELL: OnceLock<Mutex<LruCache<[u8; SESSION_ID_SIZE], SessionKeys>>> = OnceLock::new();
    CELL.get_or_init(|| {
        Mutex::new(LruCache::new(
            NonZeroUsize::new(RECENT_SESSIONS_CAPACITY).unwrap(),
        ))
    })
}

fn rotation_interval_cell() -> &'static Mutex<Duration> {
    static CELL: OnceLock<Mutex<Duration>> = OnceLock::new();
    CELL.get_or_init(|| {
        let interval = match std::env::var(ROTATION_INTERVAL_ENV) {
            Ok(raw) => match raw.trim().parse::<u64>() {
                Ok(secs) => Duration::from_secs(secs),
                Err(_) => {
                    eprintln!(
                        "WARNING: {} is set to {:?} but failed to parse as u64, falling back to {}s",
                        ROTATION_INTERVAL_ENV,
                        raw,
                        DEFAULT_ROTATION_INTERVAL.as_secs()
                    );
                    DEFAULT_ROTATION_INTERVAL
                }
            },
            Err(_) => DEFAULT_ROTATION_INTERVAL,
        };
        Mutex::new(interval)
    })
}

pub fn set_rotation_interval(interval: Duration) {
    *rotation_interval_cell().lock().unwrap() = interval;
}

fn rotation_interval() -> Duration {
    *rotation_interval_cell().lock().unwrap()
}

fn new_handshake() -> Result<(Vec<u8>, Zeroizing<[u8; XCHACHA_KEY_SIZE]>)> {
    let ek = server_encapsulation_key()?;
    let mut rng = rand_pqc::rng();
    let (ct, mut ss) = ek.encapsulate_with_rng(&mut rng);
    let mut secret = Zeroizing::new([0u8; XCHACHA_KEY_SIZE]);
    secret.copy_from_slice(ss.as_slice());
    let ss_slice: &mut [u8] = ss.as_mut();
    ss_slice.zeroize();
    Ok((ct.to_vec(), secret))
}

fn derive_session_keys(
    session_secret: Zeroizing<[u8; XCHACHA_KEY_SIZE]>,
) -> Result<(
    [u8; XCHACHA_KEY_SIZE],
    [u8; XCHACHA_KEY_SIZE],
    [u8; SESSION_ID_SIZE],
)> {
    let hk = Hkdf::<Sha384>::new(Some(SESSION_KDF_SALT), session_secret.as_slice());
    let mut k_c2s = [0u8; XCHACHA_KEY_SIZE];
    let mut k_s2c = [0u8; XCHACHA_KEY_SIZE];
    let mut sid = [0u8; SESSION_ID_SIZE];
    hk.expand(b"c2s", &mut k_c2s)
        .map_err(|e| anyhow::anyhow!("hkdf expand c2s failed: {:?}", e))?;
    hk.expand(b"s2c", &mut k_s2c)
        .map_err(|e| anyhow::anyhow!("hkdf expand s2c failed: {:?}", e))?;
    hk.expand(b"sid", &mut sid)
        .map_err(|e| anyhow::anyhow!("hkdf expand sid failed: {:?}", e))?;
    Ok((k_c2s, k_s2c, sid))
}

fn seal(key: &[u8; XCHACHA_KEY_SIZE], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let aead = XChaCha20Poly1305::new(GenericArray::from_slice(key));
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = aead
        .encrypt(
            &nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|e| anyhow::anyhow!("encryption failed: {:?}", e))?;
    let mut out = Vec::with_capacity(aad.len() + XCHACHA_NONCE_SIZE + ciphertext.len());
    out.extend_from_slice(aad);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn open(key: &[u8; XCHACHA_KEY_SIZE], frame: &[u8], aad_len: usize) -> Result<Vec<u8>> {
    let nonce_end = aad_len + XCHACHA_NONCE_SIZE;
    if frame.len() < nonce_end + POLY1305_TAG_SIZE {
        anyhow::bail!("frame shorter than nonce and tag");
    }
    let aead = XChaCha20Poly1305::new(GenericArray::from_slice(key));
    aead.decrypt(
        GenericArray::from_slice(&frame[aad_len..nonce_end]),
        Payload {
            msg: &frame[nonce_end..],
            aad: &frame[..aad_len],
        },
    )
    .map_err(|e| anyhow::anyhow!("decryption failed: {:?}", e))
}

fn encrypt_impl(pt_vec: Vec<u8>) -> Result<Vec<u8>> {
    let reuse = {
        let guard = active_session().lock().unwrap();
        guard.as_ref().and_then(|s| {
            if s.acquired_at.elapsed() < rotation_interval() {
                Some((s.ticket, s.k_c2s))
            } else {
                None
            }
        })
    };

    let (header, k_c2s) = if let Some((ticket, k_c2s)) = reuse {
        let mut header = Vec::with_capacity(1 + TICKET_SIZE);
        header.push(HDR_SESSION);
        header.extend_from_slice(&ticket);
        (header, k_c2s)
    } else {
        let (kem_ct, session_secret) = new_handshake()?;
        let (k_c2s, k_s2c, sid) = derive_session_keys(session_secret)?;
        let seq = next_handshake_seq();
        recent_sessions()
            .lock()
            .unwrap()
            .put(sid, SessionKeys { k_c2s, k_s2c, seq });
        let mut header = Vec::with_capacity(1 + MLKEM1024_CIPHERTEXT_SIZE);
        header.push(HDR_HANDSHAKE);
        header.extend_from_slice(&kem_ct);
        (header, k_c2s)
    };

    seal(&k_c2s, &header, &pt_vec)
}

fn decrypt_resp_with_ticket(data: &[u8]) -> Result<Vec<u8>> {
    let aad_len = 1 + SESSION_ID_SIZE + TICKET_SIZE;
    if data.len() < aad_len {
        anyhow::bail!("RESP_WITH_TICKET frame too short");
    }
    let mut sid = [0u8; SESSION_ID_SIZE];
    sid.copy_from_slice(&data[1..1 + SESSION_ID_SIZE]);
    let mut ticket = [0u8; TICKET_SIZE];
    ticket.copy_from_slice(&data[1 + SESSION_ID_SIZE..aad_len]);

    let (k_c2s, k_s2c, seq) =
        lookup_session(&sid).context("no session keys found for sid in RESP_WITH_TICKET")?;

    let plaintext = open(&k_s2c, data, aad_len)?;

    let mut active = active_session().lock().unwrap();
    let should_promote = match active.as_ref() {
        None => true,
        Some(a) => seq > a.seq,
    };
    if should_promote {
        *active = Some(ActiveSession {
            sid,
            ticket,
            k_c2s,
            k_s2c,
            seq,
            acquired_at: Instant::now(),
        });
    }
    drop(active);

    Ok(plaintext)
}

fn decrypt_resp(data: &[u8]) -> Result<Vec<u8>> {
    let aad_len = 1 + SESSION_ID_SIZE;
    if data.len() < aad_len {
        anyhow::bail!("RESP frame too short");
    }
    let mut sid = [0u8; SESSION_ID_SIZE];
    sid.copy_from_slice(&data[1..aad_len]);

    let (_k_c2s, k_s2c, _seq) =
        lookup_session(&sid).context("no session keys found for sid in RESP")?;

    open(&k_s2c, data, aad_len)
}

fn decrypt_impl(data: Vec<u8>) -> Result<Vec<u8>> {
    if data.is_empty() {
        return Ok(vec![]);
    }
    match data[0] {
        HDR_RESP_WITH_TICKET => decrypt_resp_with_ticket(&data),
        HDR_RESP => decrypt_resp(&data),
        other => Err(anyhow::anyhow!("unknown response header: 0x{:02x}", other)),
    }
}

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
    use ml_kem::kem::{Decapsulate, Kem};
    use ml_kem::{DecapsulationKey1024, KeyExport, MlKem1024};

    fn install_test_server_key() -> DecapsulationKey1024 {
        let mut rng = rand_pqc::rng();
        let (dk, ek) = MlKem1024::generate_keypair_from_rng(&mut rng);
        let ek_bytes = ek.to_bytes();
        let mut key = [0u8; MLKEM1024_PUBKEY_SIZE];
        key.copy_from_slice(ek_bytes.as_slice());
        let _ = set_server_pubkey(key);
        dk
    }

    fn server_open_handshake(
        dk: &DecapsulationKey1024,
        frame: &[u8],
    ) -> Result<(Vec<u8>, [u8; SESSION_ID_SIZE], [u8; XCHACHA_KEY_SIZE])> {
        let aad_len = 1 + MLKEM1024_CIPHERTEXT_SIZE;
        let ct = frame[1..aad_len]
            .try_into()
            .map_err(|_| anyhow::anyhow!("bad ct"))?;
        let ss = dk.decapsulate(&ct);
        let mut secret = Zeroizing::new([0u8; XCHACHA_KEY_SIZE]);
        secret.copy_from_slice(ss.as_slice());
        let (server_k_c2s, server_k_s2c, sid) = derive_session_keys(secret)?;
        let plaintext = open(&server_k_c2s, frame, aad_len)?;
        Ok((plaintext, sid, server_k_s2c))
    }

    struct RotationGuard;

    impl Drop for RotationGuard {
        fn drop(&mut self) {
            set_rotation_interval(DEFAULT_ROTATION_INTERVAL);
        }
    }

    #[test]
    fn pqc_handshake_session_and_rotation_contract() {
        let _rotation_guard = RotationGuard;
        let dk = install_test_server_key();

        let client_frame = encrypt_impl(b"hello-handshake".to_vec()).unwrap();
        assert_eq!(client_frame[0], HDR_HANDSHAKE);
        assert_eq!(
            client_frame.len(),
            1 + MLKEM1024_CIPHERTEXT_SIZE
                + XCHACHA_NONCE_SIZE
                + b"hello-handshake".len()
                + POLY1305_TAG_SIZE
        );

        let (server_plain, sid, server_k_s2c) = server_open_handshake(&dk, &client_frame).unwrap();
        assert_eq!(server_plain, b"hello-handshake");

        let ticket = [7u8; TICKET_SIZE];
        let mut resp_header = Vec::with_capacity(1 + SESSION_ID_SIZE + TICKET_SIZE);
        resp_header.push(HDR_RESP_WITH_TICKET);
        resp_header.extend_from_slice(&sid);
        resp_header.extend_from_slice(&ticket);
        let resp_frame = seal(&server_k_s2c, &resp_header, b"welcome").unwrap();

        let client_plain = decrypt_impl(resp_frame).unwrap();
        assert_eq!(client_plain, b"welcome");
        assert!(active_session().lock().unwrap().is_some());
        let promoted_seq = active_session().lock().unwrap().as_ref().unwrap().seq;

        let stale_ticket = [9u8; TICKET_SIZE];
        let mut stale_header = Vec::with_capacity(1 + SESSION_ID_SIZE + TICKET_SIZE);
        stale_header.push(HDR_RESP_WITH_TICKET);
        stale_header.extend_from_slice(&sid);
        stale_header.extend_from_slice(&stale_ticket);
        let stale_frame = seal(&server_k_s2c, &stale_header, b"stale-replay").unwrap();
        let stale_plain = decrypt_impl(stale_frame).unwrap();
        assert_eq!(stale_plain, b"stale-replay");
        let active_after_replay = active_session().lock().unwrap();
        assert_eq!(active_after_replay.as_ref().unwrap().seq, promoted_seq);
        assert_eq!(active_after_replay.as_ref().unwrap().ticket, ticket);
        drop(active_after_replay);

        let session_frame = encrypt_impl(b"second-call".to_vec()).unwrap();
        assert_eq!(session_frame[0], HDR_SESSION);
        assert_eq!(&session_frame[1..1 + TICKET_SIZE], &ticket);

        let aad_len = 1 + TICKET_SIZE;
        let client_k_c2s = recent_sessions().lock().unwrap().peek(&sid).unwrap().k_c2s;
        let plain = open(&client_k_c2s, &session_frame, aad_len).unwrap();
        assert_eq!(plain, b"second-call");

        let mut ack_header = Vec::with_capacity(1 + SESSION_ID_SIZE);
        ack_header.push(HDR_RESP);
        ack_header.extend_from_slice(&sid);
        let ack_frame = seal(&server_k_s2c, &ack_header, b"ack").unwrap();
        assert_eq!(decrypt_impl(ack_frame).unwrap(), b"ack");

        recent_sessions().lock().unwrap().pop(&sid);
        let ack_frame_active_only = seal(&server_k_s2c, &ack_header, b"ack-active-only").unwrap();
        assert_eq!(
            decrypt_impl(ack_frame_active_only).unwrap(),
            b"ack-active-only"
        );

        set_rotation_interval(Duration::from_secs(0));
        let after_rotation = encrypt_impl(b"rotated".to_vec()).unwrap();
        assert_eq!(after_rotation[0], HDR_HANDSHAKE);
    }
}
