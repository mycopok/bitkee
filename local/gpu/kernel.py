"""OpenCL kernel source for the GPU puzzle search.

Layout of one pass. Thread j owns a center point C = c*G. With one batched field inversion
it derives the H pairs C + iG and C - iG (i = 1..H): both points of a pair share the same
x-difference, so the pair costs a single inverse. Together with the center itself that is
2H + 1 consecutive keys c-H .. c+H. One more table entry (the "jump", N*(2H+1) keys ahead)
becomes the thread's next center, so consecutive passes tile the key range with no gaps.

Field elements are 4 little-endian 64-bit limbs, always fully reduced (< p).
p = 2^256 - 2^32 - 977, so 2^256 = PC (mod p) with PC = 2^32 + 977.
"""
from secp import TABLES

FIELD = r"""
typedef ulong u64;
typedef uint u32;

#define PC 0x1000003D1UL
#define P0 0xFFFFFFFEFFFFFC2FUL
#define ALL1 0xFFFFFFFFFFFFFFFFUL

// r = a - b (mod p). r may alias a or b.
static inline void fe_sub(u64 *r, const u64 *a, const u64 *b) {
  u64 t, br, bn;
  t = a[0] - b[0]; br = (a[0] < b[0]); r[0] = t;
  t = a[1] - b[1]; bn = (a[1] < b[1]); bn |= (t < br); r[1] = t - br; br = bn;
  t = a[2] - b[2]; bn = (a[2] < b[2]); bn |= (t < br); r[2] = t - br; br = bn;
  t = a[3] - b[3]; bn = (a[3] < b[3]); bn |= (t < br); r[3] = t - br; br = bn;
  if (br) {
    // went negative: add p, which is "subtract PC" modulo 2^256
    t = r[0]; r[0] = t - PC; br = (t < PC);
    t = r[1]; r[1] = t - br; br = (t < br);
    t = r[2]; r[2] = t - br; br = (t < br);
    r[3] -= br;
  }
}

// r = t (512 bits) mod p
static inline void fe_reduce(u64 *r, const u64 *t) {
  u64 s0, s1, s2, s3, lo, hi, carry, c;
  lo = t[4] * PC; hi = mul_hi(t[4], PC);
  s0 = t[0] + lo; hi += (s0 < lo); carry = hi;
  lo = t[5] * PC; hi = mul_hi(t[5], PC); lo += carry; hi += (lo < carry);
  s1 = t[1] + lo; hi += (s1 < lo); carry = hi;
  lo = t[6] * PC; hi = mul_hi(t[6], PC); lo += carry; hi += (lo < carry);
  s2 = t[2] + lo; hi += (s2 < lo); carry = hi;
  lo = t[7] * PC; hi = mul_hi(t[7], PC); lo += carry; hi += (lo < carry);
  s3 = t[3] + lo; hi += (s3 < lo); carry = hi;
  // carry < 2^34: fold carry * PC (< 2^68)
  lo = carry * PC; hi = mul_hi(carry, PC);
  s0 += lo; hi += (s0 < lo);
  s1 += hi; c = (s1 < hi);
  s2 += c; c = (s2 < c);
  s3 += c; c = (s3 < c);
  if (c) {
    // wrapped past 2^256 once more; what is left is tiny, so this cannot wrap again
    s0 += PC; c = (s0 < PC);
    s1 += c; c = (s1 < c);
    s2 += c; c = (s2 < c);
    s3 += c;
  }
  if (s3 == ALL1 && s2 == ALL1 && s1 == ALL1 && s0 >= P0) {
    s0 -= P0; s1 = 0; s2 = 0; s3 = 0;
  }
  r[0] = s0; r[1] = s1; r[2] = s2; r[3] = s3;
}

#define MUL_STEP(i, j) \
  lo = a[i] * b[j]; hi = mul_hi(a[i], b[j]); \
  lo += carry; hi += (lo < carry); \
  t[i + j] += lo; hi += (t[i + j] < lo); \
  carry = hi;

// r = a * b (mod p). r may alias a or b.
static inline void fe_mul(u64 *r, const u64 *a, const u64 *b) {
  u64 t[8];
  u64 lo, hi, carry;
  t[0] = 0; t[1] = 0; t[2] = 0; t[3] = 0;
  carry = 0; MUL_STEP(0, 0) MUL_STEP(0, 1) MUL_STEP(0, 2) MUL_STEP(0, 3) t[4] = carry;
  carry = 0; MUL_STEP(1, 0) MUL_STEP(1, 1) MUL_STEP(1, 2) MUL_STEP(1, 3) t[5] = carry;
  carry = 0; MUL_STEP(2, 0) MUL_STEP(2, 1) MUL_STEP(2, 2) MUL_STEP(2, 3) t[6] = carry;
  carry = 0; MUL_STEP(3, 0) MUL_STEP(3, 1) MUL_STEP(3, 2) MUL_STEP(3, 3) t[7] = carry;
  fe_reduce(r, t);
}

#define SQR_CROSS(i, j) \
  lo = a[i] * a[j]; hi = mul_hi(a[i], a[j]); \
  lo += carry; hi += (lo < carry); \
  t[i + j] += lo; hi += (t[i + j] < lo); \
  carry = hi;

// r = a^2 (mod p): 6 cross products doubled + 4 squares instead of 16 products.
static inline void fe_sqr(u64 *r, const u64 *a) {
  u64 t[8];
  u64 lo, hi, carry, c;
  t[0] = 0; t[1] = 0; t[2] = 0; t[3] = 0; t[4] = 0; t[5] = 0; t[6] = 0; t[7] = 0;
  // cross products a[i]*a[j], i < j
  carry = 0; SQR_CROSS(0, 1) SQR_CROSS(0, 2) SQR_CROSS(0, 3) t[4] = carry;
  carry = 0; SQR_CROSS(1, 2) SQR_CROSS(1, 3) t[5] = carry;
  carry = 0; SQR_CROSS(2, 3) t[6] = carry;
  // double them
  t[7] = t[6] >> 63;
  t[6] = (t[6] << 1) | (t[5] >> 63);
  t[5] = (t[5] << 1) | (t[4] >> 63);
  t[4] = (t[4] << 1) | (t[3] >> 63);
  t[3] = (t[3] << 1) | (t[2] >> 63);
  t[2] = (t[2] << 1) | (t[1] >> 63);
  t[1] = t[1] << 1;
  // add the squares a[i]^2 at limb 2i
  c = 0;
#define SQR_DIAG(i) \
  lo = a[i] * a[i]; hi = mul_hi(a[i], a[i]); \
  lo += c; hi += (lo < c); \
  t[2 * i] += lo; hi += (t[2 * i] < lo); \
  t[2 * i + 1] += hi; c = (t[2 * i + 1] < hi);
  SQR_DIAG(0) SQR_DIAG(1) SQR_DIAG(2) SQR_DIAG(3)
  fe_reduce(r, t);
}

static inline void fe_sqrn(u64 *r, const u64 *a, int n) {
  fe_sqr(r, a);
  for (int i = 1; i < n; i++) fe_sqr(r, r);
}

// r = a^(p-2) = 1/a (mod p). Same addition chain as libsecp256k1 / k256.
static inline void fe_inv(u64 *r, const u64 *a) {
  u64 x2[4], x3[4], x6[4], x9[4], x11[4], x22[4], x44[4], x88[4], x176[4], x220[4], x223[4], t[4];
  fe_sqr(t, a); fe_mul(x2, t, a);
  fe_sqr(t, x2); fe_mul(x3, t, a);
  fe_sqrn(t, x3, 3); fe_mul(x6, t, x3);
  fe_sqrn(t, x6, 3); fe_mul(x9, t, x3);
  fe_sqrn(t, x9, 2); fe_mul(x11, t, x2);
  fe_sqrn(t, x11, 11); fe_mul(x22, t, x11);
  fe_sqrn(t, x22, 22); fe_mul(x44, t, x22);
  fe_sqrn(t, x44, 44); fe_mul(x88, t, x44);
  fe_sqrn(t, x88, 88); fe_mul(x176, t, x88);
  fe_sqrn(t, x176, 44); fe_mul(x220, t, x44);
  fe_sqrn(t, x220, 3); fe_mul(x223, t, x3);
  fe_sqrn(t, x223, 23); fe_mul(t, t, x22);
  fe_sqrn(t, t, 5); fe_mul(t, t, a);
  fe_sqrn(t, t, 3); fe_mul(t, t, x2);
  fe_sqrn(t, t, 2); fe_mul(r, t, a);
}
"""


def _rotr(x, n):
    return f"rotate({x}, (u32){32 - n})"


def _rotl(x, n):
    return f"rotate({x}, (u32){n})"


def _gen_sha():
    """SHA-256 of the 33-byte compressed public key (prefix byte + x, big-endian). One block."""
    t = TABLES
    s = "static inline void sha256_pubkey(u32 *out, u32 prefix, const u64 *x) {\n"
    for k in range(4):
        s += f"  const u32 x{2 * k} = (u32)(x[{3 - k}] >> 32); const u32 x{2 * k + 1} = (u32)x[{3 - k}];\n"
    s += "  const u32 w0 = (prefix << 24) | (x0 >> 8);\n"
    for k in range(1, 8):
        s += f"  const u32 w{k} = (x{k - 1} << 24) | (x{k} >> 8);\n"
    s += "  const u32 w8 = (x7 << 24) | 0x00800000u;\n"
    for k in range(9, 15):
        s += f"  const u32 w{k} = 0u;\n"
    s += "  const u32 w15 = 264u;\n"  # message length in bits
    for i in range(16, 64):
        a, b = f"w{i - 15}", f"w{i - 2}"
        s += (f"  const u32 w{i} = w{i - 16} + ({_rotr(a, 7)} ^ {_rotr(a, 18)} ^ ({a} >> 3)) + w{i - 7} + "
              f"({_rotr(b, 17)} ^ {_rotr(b, 19)} ^ ({b} >> 10));\n")
    v = []
    for name, h in zip("abcdefgh", t["SHA_H0"]):
        s += f"  const u32 {name}i = {h}u;\n"
        v.append(f"{name}i")
    for i in range(64):
        a, b, c, d, e, f, g, h = v
        s += (f"  const u32 t1_{i} = {h} + ({_rotr(e, 6)} ^ {_rotr(e, 11)} ^ {_rotr(e, 25)}) + "
              f"(({e} & {f}) ^ (~{e} & {g})) + {t['SHA_K'][i]}u + w{i};\n")
        s += (f"  const u32 t2_{i} = ({_rotr(a, 2)} ^ {_rotr(a, 13)} ^ {_rotr(a, 22)}) + "
              f"(({a} & {b}) ^ ({a} & {c}) ^ ({b} & {c}));\n")
        s += f"  const u32 e{i} = {d} + t1_{i};\n  const u32 a{i} = t1_{i} + t2_{i};\n"
        v = [f"a{i}", a, b, c, f"e{i}", e, f, g]
    for k in range(8):
        s += f"  out[{k}] = {v[k]} + {t['SHA_H0'][k]}u;\n"
    return s + "}\n"


def _rmd_f(j, x, y, z):
    if j < 16:
        return f"({x} ^ {y} ^ {z})"
    if j < 32:
        return f"(({x} & {y}) | (~{x} & {z}))"
    if j < 48:
        return f"(({x} | ~{y}) ^ {z})"
    if j < 64:
        return f"(({x} & {z}) | ({y} & ~{z}))"
    return f"({x} ^ ({y} | ~{z}))"


def _gen_ripemd():
    """RIPEMD-160 of a 32-byte SHA-256 digest. One block. Output: 5 little-endian words."""
    t = TABLES
    s = ("static inline u32 bswap32(u32 x) {\n"
         "  return (x << 24) | ((x & 0xff00u) << 8) | ((x >> 8) & 0xff00u) | (x >> 24);\n}\n")
    s += "static inline void ripemd160_digest(u32 *out, const u32 *sha) {\n"
    for k in range(8):
        s += f"  const u32 m{k} = bswap32(sha[{k}]);\n"
    s += "  const u32 m8 = 0x80u;\n"
    for k in range(9, 14):
        s += f"  const u32 m{k} = 0u;\n"
    s += "  const u32 m14 = 256u;\n  const u32 m15 = 0u;\n"  # message length in bits
    for k, h in enumerate(t["RMD_H0"]):
        s += f"  const u32 h{k} = {h}u;\n"
    hs = [f"h{k}" for k in range(5)]

    def line(tag, order, shifts, consts, f_index):
        nonlocal s
        a, b, c, d, e = hs
        for j in range(80):
            x, tt, cr = f"{tag}x{j}", f"{tag}t{j}", f"{tag}c{j}"
            s += f"  const u32 {x} = {a} + {_rmd_f(f_index(j), b, c, d)} + m{order[j]} + {consts[j >> 4]}u;\n"
            s += f"  const u32 {tt} = {_rotl(x, shifts[j])} + {e};\n"
            s += f"  const u32 {cr} = {_rotl(c, 10)};\n"
            a, b, c, d, e = e, tt, b, cr, d
        return a, b, c, d, e

    al, bl, cl, dl, el = line("l", t["RMD_RL"], t["RMD_SL"], t["RMD_KL"], lambda j: j)
    ar, br, cr, dr, er = line("r", t["RMD_RR"], t["RMD_SR"], t["RMD_KR"], lambda j: 79 - j)
    s += (f"  out[0] = h1 + {cl} + {dr};\n  out[1] = h2 + {dl} + {er};\n  out[2] = h3 + {el} + {ar};\n"
          f"  out[3] = h4 + {al} + {br};\n  out[4] = h0 + {bl} + {cr};\n}}\n")
    return s


MAIN = r"""
// hits[0] = number of hits, hits[1] = error flag, then MAX_HITS triples (pass, thread, code)
// code: 0 = the center key c, 2i+1 = key c + (i+1), 2i+2 = key c - (i+1)
#define CHECK(px_, py_, code_) { \
  u32 sha[8]; u32 hh[5]; \
  sha256_pubkey(sha, 2u + (u32)((py_)[0] & 1UL), (px_)); \
  ripemd160_digest(hh, sha); \
  if (hh[0] == t0 && hh[1] == t1 && hh[2] == t2 && hh[3] == t3 && hh[4] == t4) { \
    u32 idx = (u32)atomic_inc(&hits[0]); \
    if (idx < MAX_HITS) { hits[2 + idx * 3] = pass_index; hits[3 + idx * 3] = (u32)j; hits[4 + idx * 3] = (code_); } \
  } \
}

__kernel void search(
    __global u64 *centers,          // N * 8: x[4], y[4]
    __global const u64 *table,      // (H + 1) * 8: iG for i = 1..H, then the jump point
    __global u64 *scratch,          // N * (H + 1) * 4: prefix products
    __global volatile u32 *hits,
    const u32 pass_index,
    const u32 t0, const u32 t1, const u32 t2, const u32 t3, const u32 t4)
{
  const size_t j = get_global_id(0);
  u64 cx[4], cy[4];
  for (int k = 0; k < 4; k++) { cx[k] = centers[j * 8 + k]; cy[k] = centers[j * 8 + 4 + k]; }

  CHECK(cx, cy, 0u)

  // forward pass: prefix products of dx_i = x(table_i) - x(C)
  __global u64 *sc = scratch + j * (size_t)(H + 1) * 4;
  u64 acc[4], dx[4], tx[4], ty[4];
  for (u32 i = 0; i <= H; i++) {
    for (int k = 0; k < 4; k++) tx[k] = table[i * 8 + k];
    fe_sub(dx, tx, cx);
    if (i == 0) { acc[0] = dx[0]; acc[1] = dx[1]; acc[2] = dx[2]; acc[3] = dx[3]; }
    else fe_mul(acc, acc, dx);
    sc[i * 4] = acc[0]; sc[i * 4 + 1] = acc[1]; sc[i * 4 + 2] = acc[2]; sc[i * 4 + 3] = acc[3];
  }

  // one inversion for the whole batch
  u64 inv[4];
  fe_inv(inv, acc);
  if ((inv[0] | inv[1] | inv[2] | inv[3]) == 0) {
    // some dx was zero (center collides with the table): results would be garbage
    hits[1] = 1u;
    return;
  }

  // backward pass
  u64 inv_dx[4], lam[4], x3[4], y3[4], t[4], pre[4];
  const u64 zero[4] = {0, 0, 0, 0};
  for (u32 ii = H + 1; ii > 0; ii--) {
    const u32 i = ii - 1;
    for (int k = 0; k < 4; k++) { tx[k] = table[i * 8 + k]; ty[k] = table[i * 8 + 4 + k]; }
    fe_sub(dx, tx, cx);
    if (i > 0) {
      pre[0] = sc[(i - 1) * 4]; pre[1] = sc[(i - 1) * 4 + 1]; pre[2] = sc[(i - 1) * 4 + 2]; pre[3] = sc[(i - 1) * 4 + 3];
      fe_mul(inv_dx, inv, pre);
    } else {
      inv_dx[0] = inv[0]; inv_dx[1] = inv[1]; inv_dx[2] = inv[2]; inv_dx[3] = inv[3];
    }
    fe_mul(inv, inv, dx);

    // C + table_i
    fe_sub(t, ty, cy);
    fe_mul(lam, t, inv_dx);
    fe_sqr(x3, lam);
    fe_sub(x3, x3, cx);
    fe_sub(x3, x3, tx);
    fe_sub(t, cx, x3);
    fe_mul(y3, lam, t);
    fe_sub(y3, y3, cy);

    if (i == H) {
      // jump point: next center of this thread
      for (int k = 0; k < 4; k++) { centers[j * 8 + k] = x3[k]; centers[j * 8 + 4 + k] = y3[k]; }
      continue;
    }
    CHECK(x3, y3, 2u * i + 1u)

    // C - table_i: same dx, y of the table point negated
    fe_sub(t, zero, ty);
    fe_sub(t, t, cy);
    fe_mul(lam, t, inv_dx);
    fe_sqr(x3, lam);
    fe_sub(x3, x3, cx);
    fe_sub(x3, x3, tx);
    fe_sub(t, cx, x3);
    fe_mul(y3, lam, t);
    fe_sub(y3, y3, cy);
    CHECK(x3, y3, 2u * i + 2u)
  }
}

// Move every center by the same point D = delta*G. This is how the search jumps to another
// part of the range: one point addition per thread instead of recomputing all centers on the host.
__kernel void shift(__global u64 *centers, __global const u64 *dpoint, __global volatile u32 *hits) {
  const size_t j = get_global_id(0);
  u64 cx[4], cy[4], qx[4], qy[4], dx[4], inv[4], lam[4], x3[4], y3[4], t[4];
  for (int k = 0; k < 4; k++) {
    cx[k] = centers[j * 8 + k]; cy[k] = centers[j * 8 + 4 + k];
    qx[k] = dpoint[k]; qy[k] = dpoint[4 + k];
  }
  fe_sub(dx, qx, cx);
  if ((dx[0] | dx[1] | dx[2] | dx[3]) == 0) { hits[1] = 1u; return; }   // center equals +-D
  fe_inv(inv, dx);
  fe_sub(t, qy, cy);
  fe_mul(lam, t, inv);
  fe_sqr(x3, lam);
  fe_sub(x3, x3, cx);
  fe_sub(x3, x3, qx);
  fe_sub(t, cx, x3);
  fe_mul(y3, lam, t);
  fe_sub(y3, y3, cy);
  for (int k = 0; k < 4; k++) { centers[j * 8 + k] = x3[k]; centers[j * 8 + 4 + k] = y3[k]; }
}

// Debug: the public key and hash160 the kernel computes for the center of thread 0.
__kernel void probe(__global const u64 *centers, __global u32 *out) {
  u64 cx[4], cy[4];
  for (int k = 0; k < 4; k++) { cx[k] = centers[k]; cy[k] = centers[4 + k]; }
  u32 sha[8]; u32 hh[5];
  sha256_pubkey(sha, 2u + (u32)(cy[0] & 1UL), cx);
  ripemd160_digest(hh, sha);
  for (int k = 0; k < 8; k++) out[k] = sha[k];
  for (int k = 0; k < 5; k++) out[8 + k] = hh[k];
  // field self-check: (cx * cy)^2 and 1/cx * cx
  u64 a[4], b[4];
  fe_mul(a, cx, cy); fe_sqr(a, a);
  for (int k = 0; k < 4; k++) { out[16 + 2 * k] = (u32)a[k]; out[17 + 2 * k] = (u32)(a[k] >> 32); }
  fe_inv(b, cx); fe_mul(b, b, cx);
  for (int k = 0; k < 4; k++) { out[24 + 2 * k] = (u32)b[k]; out[25 + 2 * k] = (u32)(b[k] >> 32); }
}
"""


def build_source():
    return FIELD + _gen_sha() + _gen_ripemd() + MAIN
