mod fast;

use wasm_bindgen::prelude::*;
use k256::{SecretKey, elliptic_curve::sec1::ToEncodedPoint};
use sha2::{Sha256, Digest};
use ripemd::Ripemd160;

/// Initialize panic hook for better error messages
#[wasm_bindgen(start)]
pub fn init() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

/// Hash160 = RIPEMD160(SHA256(data))
fn hash160(data: &[u8]) -> [u8; 20] {
    let sha256_hash = Sha256::digest(data);
    let ripemd_hash = Ripemd160::digest(&sha256_hash);
    let mut result = [0u8; 20];
    result.copy_from_slice(&ripemd_hash);
    result
}

/// Convert public key hash to Bitcoin address (Base58Check)
fn pubkey_hash_to_address(hash: &[u8; 20]) -> String {
    // Version byte 0x00 for mainnet
    let mut payload = vec![0x00];
    payload.extend_from_slice(hash);

    // Double SHA256 for checksum
    let checksum = Sha256::digest(&Sha256::digest(&payload));
    payload.extend_from_slice(&checksum[..4]);

    bs58::encode(payload).into_string()
}

/// Generate Bitcoin address from private key bytes (one full scalar multiplication).
fn generate_address(private_key_bytes: &[u8; 32], compressed: bool) -> String {
    let secret_key = match SecretKey::from_slice(private_key_bytes) {
        Ok(sk) => sk,
        Err(_) => return String::from("invalid_key"),
    };

    let public_key = secret_key.public_key();
    let encoded_point = public_key.to_encoded_point(compressed);
    let pubkey_bytes = encoded_point.as_bytes();

    let pubkey_hash = hash160(pubkey_bytes);
    pubkey_hash_to_address(&pubkey_hash)
}

/// Parse hex string to bytes
fn hex_to_bytes(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.is_ascii() {
        return None;
    }

    let mut bytes = [0u8; 32];
    for i in 0..32 {
        bytes[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

/// Bytes to hex string
fn bytes_to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Convert private key to WIF format
fn private_key_to_wif(key: &[u8; 32], compressed: bool) -> String {
    let mut payload = vec![0x80]; // Mainnet prefix
    payload.extend_from_slice(key);
    if compressed {
        payload.push(0x01);
    }

    // Double SHA256 for checksum
    let checksum = Sha256::digest(&Sha256::digest(&payload));
    payload.extend_from_slice(&checksum[..4]);

    bs58::encode(payload).into_string()
}

/// Generate a single address from a hex private key.
/// Used by the normal address-generation worker path (manual/auto modes).
#[wasm_bindgen]
pub fn generate_single_address(private_key_hex: &str, compressed: bool) -> String {
    match hex_to_bytes(private_key_hex) {
        Some(key) => generate_address(&key, compressed),
        None => String::from("invalid_key"),
    }
}

/// hash160 (40 hex chars) of the compressed public key of a private key, or "invalid_key".
/// Used by the GPU engine to build self-test targets.
#[wasm_bindgen]
pub fn key_hash160(private_key_hex: &str) -> String {
    match hex_to_bytes(private_key_hex).and_then(|k| fast::key_hash160(&k)) {
        Some(h) => bytes_to_hex(&h),
        None => String::from("invalid_key"),
    }
}

/// Points `(start + j*stride) * G` for `j = 0..count` in the WebGPU shader's layout
/// (128 bytes per point: x then y, each 16 little-endian u32 limbs of 16 bits).
/// Returns an empty array on invalid input.
#[wasm_bindgen]
pub fn gen_points(start_key_hex: &str, stride: u32, count: u32) -> Vec<u8> {
    hex_to_bytes(start_key_hex)
        .and_then(|k| fast::gen_points(&k, stride, count))
        .unwrap_or_default()
}

const ERR_JSON: &str = r#"{"found":false,"error":"invalid_input","checked":0,"done":true}"#;
const ERR_VERIFY_JSON: &str = r#"{"found":false,"error":"verify_failed","checked":0,"done":true}"#;

/// Check a batch of CONSECUTIVE keys starting at `start_key_hex`, for up to
/// `iterations` keys or until `end_key_hex` (inclusive), whichever comes first.
///
/// The scan runs on the fast path in `fast.rs` (incremental point addition with batch
/// inversion). Only the COMPRESSED P2PKH form is matched: every Bitcoin Puzzle address is
/// compressed. A hit is re-derived through the slow k256 path before it is reported.
///
/// Covers both puzzle-search modes:
///  - sequential: the worker passes its current position as `start_key_hex`.
///  - random:     the worker passes a random segment start (from `crypto.getRandomValues`),
///                so no RNG is needed inside Rust at all.
///
/// Returns a JSON string:
///   found: {"found":true,"key":"<hex>","wif":"<wif>","address":"<addr>","checked":N,"done":false}
///   miss:  {"found":false,"key":null,"wif":null,"address":null,"checked":N,"next_key":"<hex>","done":bool}
///   error: {"found":false,"error":"invalid_input","checked":0,"done":true}
#[wasm_bindgen]
pub fn check_keys_batch(
    target_address: &str,
    start_key_hex: &str,
    end_key_hex: &str,
    iterations: u32,
) -> String {
    let start = match hex_to_bytes(start_key_hex) {
        Some(k) => k,
        None => return String::from(ERR_JSON),
    };
    let end = match hex_to_bytes(end_key_hex) {
        Some(k) => k,
        None => return String::from(ERR_JSON),
    };
    let target = match fast::address_to_hash160(target_address) {
        Some(h) => h,
        None => return String::from(ERR_JSON),
    };

    let out = match fast::search(&target, &start, &end, iterations) {
        Some(o) => o,
        None => return String::from(ERR_JSON),
    };

    match out.found {
        Some(key) => {
            // Independent confirmation through the slow path: never report an unverified hit.
            let address = generate_address(&key, true);
            if address != target_address {
                return String::from(ERR_VERIFY_JSON);
            }
            format!(
                r#"{{"found":true,"key":"{}","wif":"{}","address":"{}","checked":{},"done":false}}"#,
                bytes_to_hex(&key),
                private_key_to_wif(&key, true),
                address,
                out.checked
            )
        }
        None => format!(
            r#"{{"found":false,"key":null,"wif":null,"address":null,"checked":{},"next_key":"{}","done":{}}}"#,
            out.checked,
            bytes_to_hex(&out.next_key),
            out.done
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hexkey(s: &str) -> [u8; 32] {
        hex_to_bytes(s).unwrap()
    }

    const K01: &str = "0000000000000000000000000000000000000000000000000000000000000001";
    const K0A: &str = "000000000000000000000000000000000000000000000000000000000000000a";

    #[test]
    fn test_known_address() {
        // Test vector: private key = 1 (canonical secp256k1 generator point).
        let key = hexkey(K01);
        // Uncompressed P2PKH address
        assert_eq!(generate_address(&key, false), "1EHNa6Q4Jz2uvNExL497mE43ikXhwF6kZm");
        // Compressed P2PKH address
        assert_eq!(generate_address(&key, true), "1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH");
    }

    #[test]
    fn test_hex_rejects_garbage() {
        assert!(hex_to_bytes("xyz").is_none());
        assert!(hex_to_bytes(&"zz".repeat(32)).is_none());
        assert!(hex_to_bytes(&"é".repeat(32)).is_none()); // 64 bytes, not ASCII
    }

    #[test]
    fn test_batch_finds_key() {
        // target = compressed address of key 0x05, search range [01..0a]
        let key5 = hexkey("0000000000000000000000000000000000000000000000000000000000000005");
        let target = generate_address(&key5, true);

        let json = check_keys_batch(&target, K01, K0A, 10);

        assert!(json.contains(r#""found":true"#), "json={}", json);
        assert!(
            json.contains(r#""key":"0000000000000000000000000000000000000000000000000000000000000005""#),
            "json={}",
            json
        );
        // WIF must match the canonical encoding
        let expected_wif = private_key_to_wif(&key5, true);
        assert!(json.contains(&format!(r#""wif":"{}""#, expected_wif)), "json={}", json);
        // keys 1..5 inspected → checked == 5
        assert!(json.contains(r#""checked":5"#), "json={}", json);
    }

    #[test]
    fn test_batch_not_found_done() {
        // A burn address that no key in [01..0a] maps to.
        let json = check_keys_batch("1BitcoinEaterAddressDontSendf59kuE", K01, K0A, 100);
        assert!(json.contains(r#""found":false"#), "json={}", json);
        assert!(json.contains(r#""done":true"#), "json={}", json);
        // Range is 10 keys (01..0a inclusive)
        assert!(json.contains(r#""checked":10"#), "json={}", json);
    }

    #[test]
    fn test_batch_resume_next_key() {
        // iterations < range size: check 01,02,03 then resume at 04
        let json = check_keys_batch("1BitcoinEaterAddressDontSendf59kuE", K01, K0A, 3);
        assert!(json.contains(r#""checked":3"#), "json={}", json);
        assert!(json.contains(r#""done":false"#), "json={}", json);
        assert!(
            json.contains(r#""next_key":"0000000000000000000000000000000000000000000000000000000000000004""#),
            "json={}",
            json
        );
    }

    #[test]
    fn test_batch_invalid_input() {
        // bad checksum in the target address
        let json = check_keys_batch("1BitcoinEaterAddressDontSendf59kuF", K01, K0A, 3);
        assert!(json.contains(r#""error":"invalid_input""#), "json={}", json);
        // key 0 is not a valid private key
        let zero = "0".repeat(64);
        let json = check_keys_batch("1BitcoinEaterAddressDontSendf59kuE", &zero, K0A, 3);
        assert!(json.contains(r#""error":"invalid_input""#), "json={}", json);
    }

    #[test]
    fn test_test_puzzle_found_with_wif() {
        // The app's built-in Test Puzzle: key 0x1abcd in [0x10000..0x1ffff].
        let start = format!("{:0>64}", "10000");
        let end = format!("{:0>64}", "1ffff");
        let json = check_keys_batch("187NV15KwFeijFa4EHCXyTFJA9Hvdjo4y8", &start, &end, 100_000);
        assert!(json.contains(r#""found":true"#), "json={}", json);
        assert!(json.contains(&format!(r#""key":"{:0>64}""#, "1abcd")), "json={}", json);
        let wif = private_key_to_wif(&hexkey(&format!("{:0>64}", "1abcd")), true);
        assert!(json.contains(&wif), "json={}", json);
    }
}
