// gpuShader.js - generates the WGSL compute shader for the GPU puzzle search.
//
// The 256-bit arithmetic and both hash functions are emitted as straight-line code over
// scalar u32 values (no loops, no local arrays): GPUs run that several times faster than
// the same math written with loops and array indexing.
//
// Field elements are 16 little-endian limbs of 16 bits each (WGSL has no 64-bit integers,
// so 16x16-bit products are the largest that fit a u32 exactly).
//
// Correctness of this generated code is checked at run time: before every search the worker
// plants known keys and requires the shader to find exactly those (see gpuWorker.js).

/* global GPU_TABLES */

(function (root) {
  const R = (n) => Array.from({ length: n }, (_, i) => i);
  const MASK = '0xffffu';
  const FE = 'array<u32, 16>';

  // 2p with every limb >= 0xFFFF, so a[i] + P2[i] - b[i] never goes negative.
  // p = 2^256 - 2^32 - 977
  const P2 = [0x1f85e, 0x1fffe, 0x1fffc].concat(R(13).map(() => 0x1fffe));

  // Loose limbs (each < 2^31) -> value < 2^256 with 16-bit limbs.
  // 2^256 = 2^32 + 977 (mod p), so an overflow o is folded back as o*977 at limb 0 and o at limb 2.
  // Callers guarantee: the first overflow is at most 2, after which the second overflow is 0 or 1
  // and its fold only touches the low limbs (the remaining value is below 2^35).
  function genFinish() {
    let s = `fn fe_finish(${R(16).map((i) => `l${i}: u32`).join(', ')}) -> Fe {\n`;
    s += `  let c0 = l0;\n`;
    for (let i = 1; i < 16; i++) s += `  let c${i} = l${i} + (c${i - 1} >> 16u);\n`;
    s += `  let o = c15 >> 16u;\n`;
    s += `  let d0 = (c0 & ${MASK}) + o * 977u;\n`;
    s += `  let d1 = (c1 & ${MASK}) + (d0 >> 16u);\n`;
    s += `  let d2 = (c2 & ${MASK}) + o + (d1 >> 16u);\n`;
    for (let i = 3; i < 16; i++) s += `  let d${i} = (c${i} & ${MASK}) + (d${i - 1} >> 16u);\n`;
    s += `  let o2 = d15 >> 16u;\n`;
    s += `  let e0 = (d0 & ${MASK}) + o2 * 977u;\n`;
    s += `  let e1 = (d1 & ${MASK}) + (e0 >> 16u);\n`;
    s += `  let e2 = (d2 & ${MASK}) + o2 + (e1 >> 16u);\n`;
    s += `  let e3 = (d3 & ${MASK}) + (e2 >> 16u);\n`;
    s += `  let e4 = (d4 & ${MASK}) + (e3 >> 16u);\n`;
    const limbs = R(16).map((i) => (i < 5 ? `e${i} & ${MASK}` : `d${i} & ${MASK}`));
    s += `  return ${FE}(${limbs.join(', ')});\n}\n`;
    return s;
  }

  function genAddSub() {
    let s = `fn fe_add(a: Fe, b: Fe) -> Fe {\n  return fe_finish(${R(16).map((i) => `a[${i}] + b[${i}]`).join(', ')});\n}\n`;
    s += `fn fe_sub(a: Fe, b: Fe) -> Fe {\n  return fe_finish(${R(16).map((i) => `a[${i}] + ${P2[i]}u - b[${i}]`).join(', ')});\n}\n`;
    return s;
  }

  // Schoolbook 16x16 limb product, column-wise, then reduction mod p.
  function genMul(square) {
    let s = square ? `fn fe_sqr(a: Fe) -> Fe {\n` : `fn fe_mul(a: Fe, b: Fe) -> Fe {\n`;
    for (let i = 0; i < 16; i++) s += `  let a${i} = a[${i}];${square ? '' : ` let b${i} = b[${i}];`}\n`;
    const lo = R(31).map(() => []);
    const hi = R(31).map(() => []);
    for (let i = 0; i < 16; i++) {
      for (let j = square ? i : 0; j < 16; j++) {
        const p = `p${i}_${j}`;
        s += `  let ${p} = a${i} * ${square ? 'a' : 'b'}${j};\n`;
        if (square && i !== j) {
          // the mirrored product a_j*a_i is the same value: count it twice
          lo[i + j].push(`((${p} & ${MASK}) << 1u)`);
          hi[i + j].push(`((${p} >> 16u) << 1u)`);
        } else {
          lo[i + j].push(`(${p} & ${MASK})`);
          hi[i + j].push(`(${p} >> 16u)`);
        }
      }
    }
    for (let k = 0; k < 31; k++) {
      s += `  let lo${k} = ${lo[k].join(' + ')};\n  let hi${k} = ${hi[k].join(' + ')};\n`;
    }
    // 512-bit product as 32 limbs r0..r31
    s += `  let v0 = lo0;\n`;
    for (let k = 1; k < 31; k++) s += `  let v${k} = lo${k} + hi${k - 1} + (v${k - 1} >> 16u);\n`;
    s += `  let v31 = hi30 + (v30 >> 16u);\n`;
    const r = (k) => `(v${k} & ${MASK})`;
    // low + high * (2^32 + 977): 18 limbs t0..t17
    for (let i = 0; i < 16; i++) {
      s += `  let t${i} = ${r(i)} + ${r(16 + i)} * 977u${i >= 2 ? ` + ${r(14 + i)}` : ''};\n`;
    }
    s += `  let t16 = ${r(30)};\n  let t17 = ${r(31)};\n`;
    s += `  let w0 = t0;\n`;
    for (let i = 1; i < 18; i++) s += `  let w${i} = t${i} + (w${i - 1} >> 16u);\n`;
    // overflow O = q0 + q1*2^16 + q2*2^32, folded once more as O*977 + O*2^32
    s += `  let q0 = w16 & ${MASK};\n  let q1 = w17 & ${MASK};\n  let q2 = w17 >> 16u;\n`;
    const f = R(16).map((i) => `(w${i} & ${MASK})`);
    f[0] += ` + q0 * 977u`;
    f[1] += ` + q1 * 977u`;
    f[2] += ` + q2 * 977u + q0`;
    f[3] += ` + q1`;
    f[4] += ` + q2`;
    s += `  return fe_finish(${f.join(', ')});\n}\n`;
    return s;
  }

  // Canonical form (< p) of a value < 2^256: if a + (2^32 + 977) overflows 2^256 then a >= p
  // and the low 256 bits of that sum are a - p.
  function genNorm() {
    let s = `fn fe_norm(a: Fe) -> Fe {\n`;
    s += `  let c0 = a[0] + 977u;\n  let c1 = a[1] + (c0 >> 16u);\n  let c2 = a[2] + 1u + (c1 >> 16u);\n`;
    for (let i = 3; i < 16; i++) s += `  let c${i} = a[${i}] + (c${i - 1} >> 16u);\n`;
    s += `  let ge = (c15 >> 16u) != 0u;\n`;
    s += `  return ${FE}(${R(16).map((i) => `select(a[${i}], c${i} & ${MASK}, ge)`).join(', ')});\n}\n`;
    return s;
  }

  const rotr = (x, n) => `((${x} >> ${n}u) | (${x} << ${32 - n}u))`;
  const rotl = (x, n) => `((${x} << ${n}u) | (${x} >> ${32 - n}u))`;

  // SHA-256 of the 33-byte compressed public key (prefix byte + x, big-endian). One block.
  function genSha(T) {
    let s = `fn sha256_pubkey(prefix: u32, x: Fe) -> array<u32, 8> {\n`;
    // x as big-endian 32-bit words, most significant first
    for (let k = 0; k < 8; k++) s += `  let x${k} = (x[${15 - 2 * k}] << 16u) | x[${14 - 2 * k}];\n`;
    s += `  let w0 = (prefix << 24u) | (x0 >> 8u);\n`;
    for (let k = 1; k < 8; k++) s += `  let w${k} = (x${k - 1} << 24u) | (x${k} >> 8u);\n`;
    s += `  let w8 = (x7 << 24u) | 0x00800000u;\n`;
    for (let k = 9; k < 15; k++) s += `  let w${k} = 0u;\n`;
    s += `  let w15 = 264u;\n`; // message length in bits
    for (let i = 16; i < 64; i++) {
      const a = `w${i - 15}`, b = `w${i - 2}`;
      s += `  let w${i} = w${i - 16} + (${rotr(a, 7)} ^ ${rotr(a, 18)} ^ (${a} >> 3u)) + w${i - 7} + (${rotr(b, 17)} ^ ${rotr(b, 19)} ^ (${b} >> 10u));\n`;
    }
    let v = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((n, i) => {
      s += `  let ${n}i = ${T.SHA_H0[i]}u;\n`;
      return `${n}i`;
    });
    for (let i = 0; i < 64; i++) {
      const [a, b, c, d, e, f, g, h] = v;
      s += `  let t1_${i} = ${h} + (${rotr(e, 6)} ^ ${rotr(e, 11)} ^ ${rotr(e, 25)}) + ((${e} & ${f}) ^ (~${e} & ${g})) + ${T.SHA_K[i]}u + w${i};\n`;
      s += `  let t2_${i} = (${rotr(a, 2)} ^ ${rotr(a, 13)} ^ ${rotr(a, 22)}) + ((${a} & ${b}) ^ (${a} & ${c}) ^ (${b} & ${c}));\n`;
      s += `  let e${i} = ${d} + t1_${i};\n  let a${i} = t1_${i} + t2_${i};\n`;
      v = [`a${i}`, a, b, c, `e${i}`, e, f, g];
    }
    s += `  return array<u32, 8>(${v.map((n, i) => `${n} + ${T.SHA_H0[i]}u`).join(', ')});\n}\n`;
    return s;
  }

  const rmdF = (j, x, y, z) => {
    if (j < 16) return `(${x} ^ ${y} ^ ${z})`;
    if (j < 32) return `((${x} & ${y}) | (~${x} & ${z}))`;
    if (j < 48) return `((${x} | ~${y}) ^ ${z})`;
    if (j < 64) return `((${x} & ${z}) | (${y} & ~${z}))`;
    return `(${x} ^ (${y} | ~${z}))`;
  };

  // RIPEMD-160 of a 32-byte SHA-256 digest. One block. Result as little-endian words.
  function genRipemd(T) {
    let s = `fn bswap(x: u32) -> u32 {\n  return (x << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | (x >> 24u);\n}\n`;
    s += `fn ripemd160_digest(sha: array<u32, 8>) -> array<u32, 5> {\n`;
    for (let k = 0; k < 8; k++) s += `  let m${k} = bswap(sha[${k}]);\n`;
    s += `  let m8 = 0x80u;\n`;
    for (let k = 9; k < 14; k++) s += `  let m${k} = 0u;\n`;
    s += `  let m14 = 256u;\n  let m15 = 0u;\n`; // message length in bits
    T.RMD_H0.forEach((h, k) => { s += `  let h${k} = ${h}u;\n`; });
    const H = T.RMD_H0.map((_, k) => `h${k}`);
    const line = (tag, order, shifts, consts, fIndex) => {
      let [a, b, c, d, e] = H;
      for (let j = 0; j < 80; j++) {
        const sum = `${tag}x${j}`, t = `${tag}t${j}`, cr = `${tag}c${j}`;
        s += `  let ${sum} = ${a} + ${rmdF(fIndex(j), b, c, d)} + m${order[j]} + ${consts[j >> 4]}u;\n`;
        s += `  let ${t} = ${rotl(sum, shifts[j])} + ${e};\n`;
        s += `  let ${cr} = ${rotl(c, 10)};\n`;
        [a, b, c, d, e] = [e, t, b, cr, d];
      }
      return [a, b, c, d, e];
    };
    const [al, bl, cl, dl, el] = line('l', T.RMD_RL, T.RMD_SL, T.RMD_KL, (j) => j);
    const [ar, br, cr, dr, er] = line('r', T.RMD_RR, T.RMD_SR, T.RMD_KR, (j) => 79 - j);
    s += `  return array<u32, 5>(${H[1]} + ${cl} + ${dr}, ${H[2]} + ${dl} + ${er}, ${H[3]} + ${el} + ${ar}, ${H[4]} + ${al} + ${br}, ${H[0]} + ${bl} + ${cr});\n}\n`;
    return s;
  }

  function build(opts) {
    const T = opts.tables || root.GPU_TABLES;
    const load = (buf) => `${FE}(${R(16).map((k) => `${buf}[off + ${k}u]`).join(', ')})`;
    const store = (buf, off, val) => R(16).map((k) => `${buf}[${off} + ${k}u] = ${val}[${k}];`).join(' ');

    return `
alias Fe = ${FE};   // field element: 16 little-endian limbs of 16 bits

struct Params {
  tgt0: u32, tgt1: u32, tgt2: u32, tgt3: u32, tgt4: u32,  // target hash160, little-endian words
  m: u32,       // table entries per thread: m-1 consecutive points + 1 jump point
  n: u32,       // number of threads
  debug: u32,
};
struct Iter { index: u32, };
struct Hits {
  count: atomic<u32>,
  err: atomic<u32>,
  data: array<u32, ${opts.maxHits * 3}>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> bases: array<u32>;
@group(0) @binding(2) var<storage, read> gtab: array<u32>;
@group(0) @binding(3) var<storage, read_write> scratch: array<u32>;
@group(0) @binding(4) var<storage, read_write> hits: Hits;
@group(0) @binding(5) var<storage, read_write> dbg: array<u32>;
@group(1) @binding(0) var<uniform> iter: Iter;

${genFinish()}
${genAddSub()}
${genMul(false)}
${genMul(true)}
${genNorm()}
${genSha(T)}
${genRipemd(T)}

fn fe_is_zero(a: Fe) -> bool {
  let n = fe_norm(a);
  return (${R(16).map((i) => `n[${i}]`).join(' | ')}) == 0u;
}

// a^(p-2), same addition chain as k256, written as a tiny program so the big multiply and
// square bodies appear only once each:
//   step s: cur = cur^(2^N[s]) * operand[OP[s]]
//   operands: 0 = a, 1 = x2, 2 = x3, 3 = x22, 4 = x44, 5 = cur before the squarings
const INV_N = array<u32, 15>(1u, 1u, 3u, 3u, 2u, 11u, 22u, 44u, 88u, 44u, 3u, 23u, 5u, 3u, 2u);
const INV_OP = array<u32, 15>(0u, 0u, 2u, 2u, 1u, 5u, 5u, 5u, 5u, 4u, 2u, 3u, 0u, 1u, 0u);
const INV_DST = array<u32, 15>(1u, 2u, 9u, 9u, 9u, 3u, 4u, 9u, 9u, 9u, 9u, 9u, 9u, 9u, 9u);

fn fe_inv(a: Fe) -> Fe {
  var regs: array<Fe, 5>;
  regs[0] = a;
  var cur = a;
  for (var s = 0u; s < 15u; s++) {
    let before = cur;
    let n = INV_N[s];
    for (var q = 0u; q < n; q++) { cur = fe_sqr(cur); }
    var operand = before;
    let op = INV_OP[s];
    if (op < 5u) { operand = regs[op]; }
    cur = fe_mul(cur, operand);
    let dst = INV_DST[s];
    if (dst < 5u) { regs[dst] = cur; }
  }
  return cur;
}

fn load_base(off: u32) -> Fe { return ${load('bases')}; }
fn load_tab(off: u32) -> Fe { return ${load('gtab')}; }
fn load_scratch(off: u32) -> Fe { return ${load('scratch')}; }

@compute @workgroup_size(${opts.workgroup})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let j = gid.x;
  if (j >= params.n) { return; }
  let m = params.m;
  let px = load_base(j * 32u);
  let py = load_base(j * 32u + 16u);

  // forward pass: prefix products of dx_i = x(table_i) - x(P)
  var acc = fe_sub(load_tab(0u), px);
  {
    let off0 = j * m * 16u;
    ${store('scratch', 'off0', 'acc')}
  }
  for (var i = 1u; i < m; i++) {
    acc = fe_mul(acc, fe_sub(load_tab(i * 32u), px));
    let off = (j * m + i) * 16u;
    ${store('scratch', 'off', 'acc')}
  }

  // one inversion for the whole batch
  var inv = fe_inv(acc);
  if (fe_is_zero(inv)) {
    // some dx was zero (base point collides with the table): results would be garbage
    atomicStore(&hits.err, 1u);
    return;
  }

  // backward pass: one point per step
  for (var ii = m; ii > 0u; ii--) {
    let i = ii - 1u;
    let qx = load_tab(i * 32u);
    let qy = load_tab(i * 32u + 16u);
    var inv_dx = inv;
    if (i > 0u) { inv_dx = fe_mul(inv, load_scratch((j * m + i - 1u) * 16u)); }
    inv = fe_mul(inv, fe_sub(qx, px));

    let lam = fe_mul(fe_sub(qy, py), inv_dx);
    let x3 = fe_sub(fe_sub(fe_sqr(lam), px), qx);
    let y3 = fe_sub(fe_mul(lam, fe_sub(px, x3)), py);

    if (i == m - 1u) {
      // jump point: next base for this thread
      let ob = j * 32u;
      ${store('bases', 'ob', 'x3')}
      ${store('bases', 'ob + 16u', 'y3')}
      continue;
    }

    let xn = fe_norm(x3);
    let yn = fe_norm(y3);
    let sha = sha256_pubkey(2u + (yn[0] & 1u), xn);
    let h = ripemd160_digest(sha);

    if (params.debug == 1u && j == 0u && i == 0u && iter.index == 0u) {
      ${store('dbg', '0u', 'xn')}
      ${store('dbg', '16u', 'yn')}
      ${R(8).map((k) => `dbg[${32 + k}u] = sha[${k}];`).join(' ')}
      ${R(5).map((k) => `dbg[${40 + k}u] = h[${k}];`).join(' ')}
    }

    if (h[0] == params.tgt0 && h[1] == params.tgt1 && h[2] == params.tgt2 &&
        h[3] == params.tgt3 && h[4] == params.tgt4) {
      let idx = atomicAdd(&hits.count, 1u);
      if (idx < ${opts.maxHits}u) {
        hits.data[idx * 3u] = iter.index;
        hits.data[idx * 3u + 1u] = j;
        hits.data[idx * 3u + 2u] = i;
      }
    }
  }
}
`;
  }

  root.buildGpuShader = build;
  if (typeof module !== 'undefined' && module.exports) module.exports = build;
})(typeof self !== 'undefined' ? self : this);
