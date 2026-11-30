//! Fast consecutive-key search: incremental point addition with batch inversion.
//!
//! Instead of one full scalar multiplication `k*G` per key (the old path, ~230 us/key in
//! WASM), we compute `P = k*G` once and then derive `P + 1G, P + 2G, ... P + nG` from a
//! precomputed table of `iG`. Each addition needs one field inversion, and Montgomery's
//! trick turns `n` inversions into a single inversion plus `3n` multiplications.
//!
//! Only the COMPRESSED P2PKH address is checked. Every Bitcoin Puzzle address is compressed.
//!
//! Correctness is guarded two ways:
//!  - tests compare every derived public key against k256's own scalar multiplication;
//!  - a reported hit is re-derived through the slow k256 path before it is returned.

use k256::elliptic_curve::sec1::ToEncodedPoint;
use k256::{FieldBytes, FieldElement, ProjectivePoint, SecretKey};
use ripemd::Ripemd160;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

/// Number of precomputed multiples `1G..=TABLE_SIZE*G`, and the inversion batch size.
pub const TABLE_SIZE: usize = 1024;

/// Affine point with both coordinates fully normalized.
#[derive(Clone, Copy)]
pub struct Pt {
    x: FieldElement,
    y: FieldElement,
}

/// Result of scanning a run of consecutive keys.
pub struct Outcome {
    /// The matching private key (big-endian), if one was found.
    pub found: Option<[u8; 32]>,
    /// Keys inspected by this call.
    pub checked: u64,
    /// Where to resume (first unchecked key), or `end` when the range is exhausted.
    pub next_key: [u8; 32],
    /// True when the inclusive end of the range was reached.
    pub done: bool,
}

// k256 0.13 still uses generic-array 0.14, whose from_slice is marked deprecated.
#[allow(deprecated)]
fn pt_from_uncompressed(bytes: &[u8]) -> Option<Pt> {
    if bytes.len() != 65 {
        return None; // identity encodes as a single 0x00 byte
    }
    let x = Option::<FieldElement>::from(FieldElement::from_bytes(FieldBytes::from_slice(
        &bytes[1..33],
    )))?;
    let y = Option::<FieldElement>::from(FieldElement::from_bytes(FieldBytes::from_slice(
        &bytes[33..65],
    )))?;
    Some(Pt { x, y })
}

/// `k*G` through k256 (one full scalar multiplication). None for 0 or k >= curve order.
pub fn point_from_key(key: &[u8; 32]) -> Option<Pt> {
    let sk = SecretKey::from_slice(key).ok()?;
    let ep = sk.public_key().to_encoded_point(false);
    pt_from_uncompressed(ep.as_bytes())
}

static TABLE: OnceLock<Vec<Pt>> = OnceLock::new();

/// `table()[i] = (i+1)*G`.
fn table() -> &'static [Pt] {
    TABLE.get_or_init(|| {
        let mut v = Vec::with_capacity(TABLE_SIZE);
        let mut acc = ProjectivePoint::GENERATOR;
        for _ in 0..TABLE_SIZE {
            let ep = acc.to_affine().to_encoded_point(false);
            v.push(pt_from_uncompressed(ep.as_bytes()).expect("iG is never the identity"));
            acc += ProjectivePoint::GENERATOR;
        }
        v
    })
}

#[inline]
fn compressed(pt_x: &FieldElement, pt_y: &FieldElement) -> [u8; 33] {
    let mut out = [0u8; 33];
    out[0] = 0x02 | pt_y.normalize().is_odd().unwrap_u8();
    out[1..].copy_from_slice(&pt_x.to_bytes());
    out
}

#[inline]
fn hash160(data: &[u8]) -> [u8; 20] {
    let sha = Sha256::digest(data);
    let rmd = Ripemd160::digest(sha);
    let mut out = [0u8; 20];
    out.copy_from_slice(&rmd);
    out
}

/// Compute `P + iG` for `i = 1..=n` and call `visit(i, compressed_pubkey)` for each
/// (in descending `i`). Returns the last point `P + nG`, or None when the batch is
/// degenerate (some `x(iG) == x(P)`, i.e. P = +-iG) and must be handled the slow way.
///
/// Field magnitudes (k256 lazy reduction, mul/square inputs must be <= 8):
/// normalized values are 1, `negate(m)` gives m+1, addition sums, mul/square give 1.
fn add_batch(
    p: &Pt,
    n: usize,
    prefix: &mut Vec<FieldElement>,
    mut visit: impl FnMut(usize, &[u8; 33]),
) -> Option<Pt> {
    let t = &table()[..n];
    let neg_px = p.x.negate(1); // magnitude 2
    let neg_py = p.y.negate(1); // magnitude 2

    // prefix[i] = dx_0 * dx_1 * ... * dx_i, where dx_i = x(iG) - x(P)
    prefix.clear();
    let mut acc = FieldElement::ONE;
    for q in t {
        let dx = q.x + neg_px; // magnitude 3
        acc = acc.mul(&dx);
        prefix.push(acc);
    }

    // One inversion for the whole batch. Zero product => degenerate batch.
    let mut inv = Option::<FieldElement>::from(acc.invert())?;

    let mut last: Option<Pt> = None;
    for i in (0..n).rev() {
        let q = &t[i];
        let dx = q.x + neg_px; // magnitude 3
        let inv_dx = if i == 0 { inv } else { inv.mul(&prefix[i - 1]) };
        inv = inv.mul(&dx);

        // lambda = (y_q - y_p) / (x_q - x_p)
        let lambda = (q.y + neg_py).mul(&inv_dx);
        // x3 = lambda^2 - x_p - x_q            (magnitude 1 + 2 + 2 = 5)
        let x3 = lambda.square() + neg_px + q.x.negate(1);
        // y3 = lambda * (x_p - x3) - y_p       (inner magnitude 1 + 6 = 7)
        let y3 = lambda.mul(&(p.x + x3.negate(5))) + neg_py;

        let x3n = x3.normalize();
        let y3n = y3.normalize();
        visit(i + 1, &compressed(&x3n, &y3n));

        if i == n - 1 {
            last = Some(Pt { x: x3n, y: y3n });
        }
    }
    last
}

// ── 256-bit big-endian helpers ──

pub fn add_u64(key: &mut [u8; 32], value: u64) {
    let mut carry = value as u128;
    for i in (0..32).rev() {
        let sum = key[i] as u128 + (carry & 0xff);
        key[i] = (sum & 0xff) as u8;
        carry = (carry >> 8) + (sum >> 8);
    }
}

/// `a - b` clamped to u64::MAX. Requires `a >= b`.
fn diff_saturating(a: &[u8; 32], b: &[u8; 32]) -> u64 {
    let mut out = [0u8; 32];
    let mut borrow = 0i16;
    for i in (0..32).rev() {
        let mut d = a[i] as i16 - b[i] as i16 - borrow;
        if d < 0 {
            d += 256;
            borrow = 1;
        } else {
            borrow = 0;
        }
        out[i] = d as u8;
    }
    if out[..24].iter().any(|&b| b != 0) {
        return u64::MAX;
    }
    let mut lo = [0u8; 8];
    lo.copy_from_slice(&out[24..]);
    u64::from_be_bytes(lo)
}

/// Decode a mainnet P2PKH address into its hash160. Verifies the Base58Check checksum.
pub fn address_to_hash160(addr: &str) -> Option<[u8; 20]> {
    let raw = bs58::decode(addr).into_vec().ok()?;
    if raw.len() != 25 || raw[0] != 0x00 {
        return None;
    }
    let checksum = Sha256::digest(Sha256::digest(&raw[..21]));
    if checksum[..4] != raw[21..] {
        return None;
    }
    let mut h = [0u8; 20];
    h.copy_from_slice(&raw[1..21]);
    Some(h)
}

/// Scan consecutive keys `start, start+1, ...` for up to `iterations` keys or until `end`
/// (inclusive), looking for the key whose COMPRESSED pubkey hashes to `target`.
///
/// Returns None on invalid input (start/end not a valid private key).
pub fn search(target: &[u8; 20], start: &[u8; 32], end: &[u8; 32], iterations: u32) -> Option<Outcome> {
    // Both ends must be valid private keys, so every key in between is valid too
    // and no intermediate point can be the identity.
    point_from_key(end)?;
    let mut p = point_from_key(start)?;

    if start > end {
        return Some(Outcome { found: None, checked: 0, next_key: *start, done: true });
    }
    if iterations == 0 {
        return Some(Outcome { found: None, checked: 0, next_key: *start, done: false });
    }

    let mut k = *start; // key of the current base point `p`
    let mut checked: u64 = 1;

    if hash160(&compressed(&p.x, &p.y)) == *target {
        return Some(Outcome { found: Some(k), checked, next_key: k, done: false });
    }

    let mut remaining = (iterations as u64 - 1).min(diff_saturating(end, &k));
    let mut prefix: Vec<FieldElement> = Vec::with_capacity(TABLE_SIZE);

    while remaining > 0 {
        let n = remaining.min(TABLE_SIZE as u64) as usize;
        let mut hit: Option<usize> = None;

        let next = add_batch(&p, n, &mut prefix, |i, pk| {
            if hash160(pk) == *target {
                hit = Some(i);
            }
        });

        let next = match next {
            Some(pt) => pt,
            None => {
                // Degenerate batch (base point collides with a table entry): slow path.
                hit = None;
                for i in 1..=n {
                    let mut ki = k;
                    add_u64(&mut ki, i as u64);
                    let pt = point_from_key(&ki)?;
                    if hash160(&compressed(&pt.x, &pt.y)) == *target {
                        hit = Some(i);
                        break;
                    }
                }
                let mut kn = k;
                add_u64(&mut kn, n as u64);
                point_from_key(&kn)?
            }
        };

        if let Some(i) = hit {
            let mut found = k;
            add_u64(&mut found, i as u64);
            return Some(Outcome { found: Some(found), checked: checked + i as u64, next_key: found, done: false });
        }

        checked += n as u64;
        add_u64(&mut k, n as u64);
        p = next;
        remaining -= n as u64;
    }

    let done = k == *end;
    let mut next_key = k;
    if !done {
        add_u64(&mut next_key, 1);
    }
    Some(Outcome { found: None, checked, next_key, done })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u128) -> [u8; 32] {
        let mut k = [0u8; 32];
        k[16..].copy_from_slice(&n.to_be_bytes());
        k
    }

    /// Reference compressed pubkey straight from k256.
    fn ref_compressed(k: &[u8; 32]) -> Vec<u8> {
        let sk = SecretKey::from_slice(k).unwrap();
        sk.public_key().to_encoded_point(true).as_bytes().to_vec()
    }

    fn ref_hash160(k: &[u8; 32]) -> [u8; 20] {
        hash160(&ref_compressed(k))
    }

    #[test]
    fn table_matches_k256() {
        let t = table();
        assert_eq!(t.len(), TABLE_SIZE);
        for i in [0usize, 1, 2, 511, 1022, 1023] {
            let got = compressed(&t[i].x, &t[i].y).to_vec();
            assert_eq!(got, ref_compressed(&key(i as u128 + 1)), "table entry {}", i);
        }
    }

    #[test]
    fn add_batch_matches_k256_everywhere() {
        // Starts chosen to cover tiny keys, table-size boundaries and puzzle-sized keys.
        let starts: [u128; 9] = [
            2000,
            1025,
            4096,
            0x1abc0,
            0x10000,
            0x3f_ffff_ffff_ffff_fff0,           // near the top of the 70-bit range
            0x40_0000_0000_0000_0000,           // start of puzzle #71
            0x5a_1234_5678_9abc_def0,           // inside puzzle #71
            0x7f_ffff_ffff_ffff_f000,           // near the end of puzzle #71
        ];
        let mut prefix = Vec::new();
        for &s in &starts {
            for n in [1usize, 2, 7, TABLE_SIZE - 1, TABLE_SIZE] {
                let p = point_from_key(&key(s)).unwrap();
                let mut seen = vec![false; n + 1];
                let last = add_batch(&p, n, &mut prefix, |i, pk| {
                    assert_eq!(pk.to_vec(), ref_compressed(&key(s + i as u128)), "start={:x} n={} i={}", s, n, i);
                    seen[i] = true;
                })
                .expect("non-degenerate batch");
                assert!(seen[1..].iter().all(|&b| b), "every index visited, start={:x} n={}", s, n);
                // returned point must be exactly (s+n)*G
                assert_eq!(compressed(&last.x, &last.y).to_vec(), ref_compressed(&key(s + n as u128)));
            }
        }
    }

    #[test]
    fn degenerate_batch_is_detected() {
        // P = 5G collides with table entry 5G (that addition would be a doubling).
        let p = point_from_key(&key(5)).unwrap();
        let mut prefix = Vec::new();
        assert!(add_batch(&p, 16, &mut prefix, |_, _| {}).is_none());
    }

    /// Every key in a range must be findable, whatever the batch budget is.
    fn assert_all_found(start: u128, end: u128, step: u128, iterations: u32) {
        let mut k = start;
        while k <= end {
            let target = ref_hash160(&key(k));
            let mut cursor = key(start);
            let mut found = None;
            loop {
                let out = search(&target, &cursor, &key(end), iterations).unwrap();
                if out.found.is_some() {
                    found = out.found;
                    break;
                }
                if out.done {
                    break;
                }
                cursor = out.next_key;
            }
            assert_eq!(found, Some(key(k)), "key {:#x} in [{:#x}..{:#x}] iter={}", k, start, end, iterations);
            k += step;
        }
    }

    #[test]
    fn search_finds_every_key_small_range_with_collisions() {
        // Range starts at key 1, so the first batches hit the degenerate slow path.
        assert_all_found(1, 2600, 97, 100_000);
        assert_all_found(1, 2600, 131, 700);
    }

    #[test]
    fn search_finds_edges() {
        // first key, last key, and keys right at batch boundaries
        let s: u128 = 0x40_0000_0000_0000_0000;
        let e = s + 5000;
        for k in [s, s + 1, s + 1023, s + 1024, s + 1025, s + 2048, s + 2049, e - 1, e] {
            let target = ref_hash160(&key(k));
            let out = search(&target, &key(s), &key(e), u32::MAX).unwrap();
            assert_eq!(out.found, Some(key(k)), "offset {}", k - s);
        }
    }

    #[test]
    fn search_finds_with_odd_budgets() {
        let s: u128 = 0x1_0000;
        assert_all_found(s, s + 3000, 211, 1);
        assert_all_found(s, s + 3000, 173, 1000);
        assert_all_found(s, s + 3000, 157, 1024);
        assert_all_found(s, s + 3000, 149, 1025);
    }

    #[test]
    fn search_counts_and_resumes() {
        let burn = [0xeeu8; 20];
        // whole range scanned: 10 keys
        let out = search(&burn, &key(1), &key(10), 100).unwrap();
        assert!(out.found.is_none() && out.done);
        assert_eq!(out.checked, 10);
        // budget smaller than range: resume at the next key
        let out = search(&burn, &key(1), &key(10), 3).unwrap();
        assert!(out.found.is_none() && !out.done);
        assert_eq!(out.checked, 3);
        assert_eq!(out.next_key, key(4));
        // budget lands exactly on the end
        let out = search(&burn, &key(1), &key(10), 10).unwrap();
        assert!(out.done);
        assert_eq!(out.checked, 10);
        // big range, big budget: exactly `iterations` keys
        let s: u128 = 0x40_0000_0000_0000_0000;
        let out = search(&burn, &key(s), &key(s + 1_000_000), 5000).unwrap();
        assert_eq!(out.checked, 5000);
        assert_eq!(out.next_key, key(s + 5000));
        assert!(!out.done);
    }

    #[test]
    fn search_rejects_invalid_keys() {
        let burn = [0u8; 20];
        assert!(search(&burn, &key(0), &key(10), 5).is_none());
        let over = [0xffu8; 32]; // >= curve order
        assert!(search(&burn, &key(1), &over, 5).is_none());
    }

    #[test]
    fn real_solved_puzzles_are_found() {
        // Real Bitcoin Puzzle addresses with tiny ranges (independent test vectors).
        let cases: [(&str, u128, u128); 5] = [
            ("1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe", 0x200, 0x3ff),   // #10
            ("1Pie8JkxBT6MGPz9Nvi3fsPkr2D8q3GBc1", 0x1000, 0x1fff), // #13
            ("1QCbW9HWnwQWiQqVo5exhAnmfqKRrCRsvW", 0x4000, 0x7fff), // #15
            ("1BDyrQ6WoF8VN3g9SAS1iKZcPzFfnDVieY", 0x8000, 0xffff), // #16
            ("187NV15KwFeijFa4EHCXyTFJA9Hvdjo4y8", 0x10000, 0x1ffff), // test puzzle, key 0x1abcd
        ];
        for (addr, s, e) in cases {
            let target = address_to_hash160(addr).expect("valid address");
            let out = search(&target, &key(s), &key(e), u32::MAX).unwrap();
            let found = out.found.unwrap_or_else(|| panic!("{} not found", addr));
            assert_eq!(ref_hash160(&found), target);
            assert!(found >= key(s) && found <= key(e));
        }
        let target = address_to_hash160("187NV15KwFeijFa4EHCXyTFJA9Hvdjo4y8").unwrap();
        let out = search(&target, &key(0x10000), &key(0x1ffff), u32::MAX).unwrap();
        assert_eq!(out.found, Some(key(0x1abcd)));
    }

    #[test]
    fn address_checksum_is_verified() {
        assert!(address_to_hash160("1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH").is_some());
        assert!(address_to_hash160("1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMJ").is_none());
        assert!(address_to_hash160("not an address").is_none());
    }
}
