// gpuWorker.js - puzzle search on the graphics card (WebGPU).
//
// Speaks the same message protocol as wasmWorker.js:
//   in:  { puzzleSearch: { targetAddress, rangeStart, rangeEnd, mode, throttleMs } }
//        { puzzleStop: true }   { puzzleUpdate: { throttleMs } }
//   out: { puzzleInfo }  { puzzleStats }  { puzzleResult }  { puzzleError }
//
// How it works. Each GPU thread owns one base point P = k*G. In one pass it derives
// P + 1G ... P + (M-1)G (keys k+1 .. k+M-1) with a single field inversion (Montgomery's
// batch trick), hashes every compressed public key (SHA-256 + RIPEMD-160) and compares it
// with the target. The last table entry is a jump of N*(M-1) keys that becomes the thread's
// next base point, so consecutive passes cover consecutive key ranges with no gaps.
//
// Safety net: the GPU never has the last word.
//   - before every search a self-test plants three known keys in the real key region and
//     requires the shader to report exactly those hits;
//   - a reported hit is re-derived on the CPU (WASM, k256) before it is shown.

/* global wasm_bindgen, importScripts, GPU_TABLES, GPUBufferUsage, GPUMapMode */

importScripts('/wasm/btc_wasm.js', '/wasm/gpuTables.js');

const MAX_HITS = 32;
const HITS_WORDS = 2 + MAX_HITS * 3;
const DBG_WORDS = 64;
const MAX_ITERS = 32;          // passes chained in one submit
const WORKGROUP = 64;
const MIN_RANGE_START = 1n << 40n; // below this a base point could collide with the table

let running = false;
let throttleMs = 0;
let wasmInit = null;
let gpu = null; // { device, adapterName, pipeline, buffers..., N, M }

function initWasm() {
  if (!wasmInit) wasmInit = wasm_bindgen({ module_or_path: '/wasm/btc_wasm_bg.wasm' });
  return wasmInit;
}

// ───────────────────────── shader ─────────────────────────

function buildShader() {
  const T = GPU_TABLES;
  const u = (a) => a.map((v) => `${v >>> 0}u`).join(', ');
  return /* wgsl */ `
alias Fe = array<u32, 16>;   // field element: 16 little-endian limbs of 16 bits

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
  data: array<u32, ${MAX_HITS * 3}>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> bases: array<u32>;
@group(0) @binding(2) var<storage, read> gtab: array<u32>;
@group(0) @binding(3) var<storage, read_write> scratch: array<u32>;
@group(0) @binding(4) var<storage, read_write> hits: Hits;
@group(0) @binding(5) var<storage, read_write> dbg: array<u32>;
@group(1) @binding(0) var<uniform> iter: Iter;

const SHA_K = array<u32, 64>(${u(T.SHA_K)});
const RMD_RL = array<u32, 80>(${u(T.RMD_RL)});
const RMD_RR = array<u32, 80>(${u(T.RMD_RR)});
const RMD_SL = array<u32, 80>(${u(T.RMD_SL)});
const RMD_SR = array<u32, 80>(${u(T.RMD_SR)});
const RMD_KL = array<u32, 5>(${u(T.RMD_KL)});
const RMD_KR = array<u32, 5>(${u(T.RMD_KR)});

// 2p with every limb >= 0xFFFF, so a[i] + P2[i] - b[i] never goes negative.
// p = 2^256 - 2^32 - 977
const P2 = array<u32, 16>(
  0x1F85Eu, 0x1FFFEu, 0x1FFFCu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu,
  0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu, 0x1FFFEu);

// Carry-propagate loose limbs down to 16 bits each. Returns the carry out of limb 15.
fn prop(t: ptr<function, Fe>) -> u32 {
  var c = 0u;
  for (var i = 0u; i < 16u; i++) {
    let v = (*t)[i] + c;
    (*t)[i] = v & 0xffffu;
    c = v >> 16u;
  }
  return c;
}

// Fold a small overflow o (value o * 2^256) back in: 2^256 = 2^32 + 977 (mod p).
// Leaves a value < 2^256 (not necessarily < p).
fn fold(t: ptr<function, Fe>, o_in: u32) {
  var o = o_in;
  if (o != 0u) {
    (*t)[0] += o * 977u;
    (*t)[2] += o;
    o = prop(t);
    if (o != 0u) {
      (*t)[0] += o * 977u;
      (*t)[2] += o;
      o = prop(t);
    }
  }
}

fn fe_add(a: Fe, b: Fe) -> Fe {
  var av = a; var bv = b; var t: Fe;
  for (var i = 0u; i < 16u; i++) { t[i] = av[i] + bv[i]; }
  let o = prop(&t);
  fold(&t, o);
  return t;
}

fn fe_sub(a: Fe, b: Fe) -> Fe {
  var av = a; var bv = b; var t: Fe;
  for (var i = 0u; i < 16u; i++) { t[i] = av[i] + P2[i] - bv[i]; }
  let o = prop(&t);
  fold(&t, o);
  return t;
}

fn fe_mul(a: Fe, b: Fe) -> Fe {
  var av = a; var bv = b;
  var lo: array<u32, 32>;
  var hi: array<u32, 32>;
  for (var i = 0u; i < 16u; i++) {
    let ai = av[i];
    for (var j = 0u; j < 16u; j++) {
      let p = ai * bv[j];
      lo[i + j] += p & 0xffffu;
      hi[i + j] += p >> 16u;
    }
  }
  // 512-bit product as 32 limbs
  var r: array<u32, 32>;
  var c = 0u;
  for (var k = 0u; k < 32u; k++) {
    var v = lo[k] + c;
    if (k > 0u) { v += hi[k - 1u]; }
    r[k] = v & 0xffffu;
    c = v >> 16u;
  }
  // reduce: low + high * (2^32 + 977)
  var t: array<u32, 18>;
  for (var i = 0u; i < 16u; i++) { t[i] = r[i] + r[16u + i] * 977u; }
  for (var i = 0u; i < 16u; i++) { t[i + 2u] += r[16u + i]; }
  c = 0u;
  for (var i = 0u; i < 18u; i++) {
    let v = t[i] + c;
    t[i] = v & 0xffffu;
    c = v >> 16u;
  }
  // overflow O = t[16] + t[17]*2^16 + c*2^32 ; fold O * (2^32 + 977) once more
  var f: Fe;
  for (var i = 0u; i < 16u; i++) { f[i] = t[i]; }
  f[0] += t[16] * 977u;
  f[1] += t[17] * 977u;
  f[2] += c * 977u + t[16];
  f[3] += t[17];
  f[4] += c;
  let o = prop(&f);
  fold(&f, o);
  return f;
}

fn fe_sqr_n(a: Fe, n: u32) -> Fe {
  var x = a;
  for (var i = 0u; i < n; i++) { x = fe_mul(x, x); }
  return x;
}

// a^(p-2), same addition chain as k256.
fn fe_inv(a: Fe) -> Fe {
  let x2 = fe_mul(fe_sqr_n(a, 1u), a);
  let x3 = fe_mul(fe_sqr_n(x2, 1u), a);
  let x6 = fe_mul(fe_sqr_n(x3, 3u), x3);
  let x9 = fe_mul(fe_sqr_n(x6, 3u), x3);
  let x11 = fe_mul(fe_sqr_n(x9, 2u), x2);
  let x22 = fe_mul(fe_sqr_n(x11, 11u), x11);
  let x44 = fe_mul(fe_sqr_n(x22, 22u), x22);
  let x88 = fe_mul(fe_sqr_n(x44, 44u), x44);
  let x176 = fe_mul(fe_sqr_n(x88, 88u), x88);
  let x220 = fe_mul(fe_sqr_n(x176, 44u), x44);
  let x223 = fe_mul(fe_sqr_n(x220, 3u), x3);
  var r = fe_mul(fe_sqr_n(x223, 23u), x22);
  r = fe_mul(fe_sqr_n(r, 5u), a);
  r = fe_mul(fe_sqr_n(r, 3u), x2);
  r = fe_mul(fe_sqr_n(r, 2u), a);
  return r;
}

// Canonical form (< p) of a value < 2^256.
fn fe_norm(a: Fe) -> Fe {
  var t = a;
  t[0] += 977u;
  t[2] += 1u;
  let c = prop(&t);
  if (c != 0u) { return t; }   // a >= p, and t = a - p
  return a;
}

fn fe_is_zero(a: Fe) -> bool {
  var av = fe_norm(a);
  var acc = 0u;
  for (var i = 0u; i < 16u; i++) { acc |= av[i]; }
  return acc == 0u;
}

fn load_base(off: u32) -> Fe {
  var r: Fe;
  for (var k = 0u; k < 16u; k++) { r[k] = bases[off + k]; }
  return r;
}
fn load_tab(off: u32) -> Fe {
  var r: Fe;
  for (var k = 0u; k < 16u; k++) { r[k] = gtab[off + k]; }
  return r;
}
fn load_scratch(off: u32) -> Fe {
  var r: Fe;
  for (var k = 0u; k < 16u; k++) { r[k] = scratch[off + k]; }
  return r;
}

fn rotr(x: u32, n: u32) -> u32 { return (x >> n) | (x << (32u - n)); }
fn rotl(x: u32, n: u32) -> u32 { return (x << n) | (x >> (32u - n)); }
fn bswap(x: u32) -> u32 {
  return (x << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | (x >> 24u);
}

// SHA-256 of the 33-byte compressed public key: prefix byte + x (big-endian). One block.
fn sha256_pubkey(prefix: u32, x: Fe) -> array<u32, 8> {
  var xv = x;
  var xw: array<u32, 8>;   // x as big-endian 32-bit words, most significant first
  for (var k = 0u; k < 8u; k++) { xw[k] = (xv[15u - 2u * k] << 16u) | xv[14u - 2u * k]; }
  var w: array<u32, 64>;
  w[0] = (prefix << 24u) | (xw[0] >> 8u);
  for (var k = 1u; k < 8u; k++) { w[k] = (xw[k - 1u] << 24u) | (xw[k] >> 8u); }
  w[8] = (xw[7] << 24u) | 0x00800000u;
  w[15] = 264u;            // message length in bits
  for (var i = 16u; i < 64u; i++) {
    let s0 = rotr(w[i - 15u], 7u) ^ rotr(w[i - 15u], 18u) ^ (w[i - 15u] >> 3u);
    let s1 = rotr(w[i - 2u], 17u) ^ rotr(w[i - 2u], 19u) ^ (w[i - 2u] >> 10u);
    w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
  }
  var a = ${T.SHA_H0[0]}u; var b = ${T.SHA_H0[1]}u; var c = ${T.SHA_H0[2]}u; var d = ${T.SHA_H0[3]}u;
  var e = ${T.SHA_H0[4]}u; var f = ${T.SHA_H0[5]}u; var g = ${T.SHA_H0[6]}u; var h = ${T.SHA_H0[7]}u;
  for (var i = 0u; i < 64u; i++) {
    let S1 = rotr(e, 6u) ^ rotr(e, 11u) ^ rotr(e, 25u);
    let ch = (e & f) ^ (~e & g);
    let t1 = h + S1 + ch + SHA_K[i] + w[i];
    let S0 = rotr(a, 2u) ^ rotr(a, 13u) ^ rotr(a, 22u);
    let maj = (a & b) ^ (a & c) ^ (b & c);
    let t2 = S0 + maj;
    h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
  }
  return array<u32, 8>(
    a + ${T.SHA_H0[0]}u, b + ${T.SHA_H0[1]}u, c + ${T.SHA_H0[2]}u, d + ${T.SHA_H0[3]}u,
    e + ${T.SHA_H0[4]}u, f + ${T.SHA_H0[5]}u, g + ${T.SHA_H0[6]}u, h + ${T.SHA_H0[7]}u);
}

fn rmd_f(j: u32, x: u32, y: u32, z: u32) -> u32 {
  if (j < 16u) { return x ^ y ^ z; }
  if (j < 32u) { return (x & y) | (~x & z); }
  if (j < 48u) { return (x | ~y) ^ z; }
  if (j < 64u) { return (x & z) | (y & ~z); }
  return x ^ (y | ~z);
}

// RIPEMD-160 of a 32-byte SHA-256 digest. One block. Result as little-endian words.
fn ripemd160_digest(sha: array<u32, 8>) -> array<u32, 5> {
  var sv = sha;
  var m: array<u32, 16>;
  for (var k = 0u; k < 8u; k++) { m[k] = bswap(sv[k]); }
  m[8] = 0x80u;
  m[14] = 256u;            // message length in bits
  let h0 = ${T.RMD_H0[0]}u; let h1 = ${T.RMD_H0[1]}u; let h2 = ${T.RMD_H0[2]}u;
  let h3 = ${T.RMD_H0[3]}u; let h4 = ${T.RMD_H0[4]}u;
  var al = h0; var bl = h1; var cl = h2; var dl = h3; var el = h4;
  var ar = h0; var br = h1; var cr = h2; var dr = h3; var er = h4;
  for (var j = 0u; j < 80u; j++) {
    let rnd = j >> 4u;
    var t = rotl(al + rmd_f(j, bl, cl, dl) + m[RMD_RL[j]] + RMD_KL[rnd], RMD_SL[j]) + el;
    al = el; el = dl; dl = rotl(cl, 10u); cl = bl; bl = t;
    t = rotl(ar + rmd_f(79u - j, br, cr, dr) + m[RMD_RR[j]] + RMD_KR[rnd], RMD_SR[j]) + er;
    ar = er; er = dr; dr = rotl(cr, 10u); cr = br; br = t;
  }
  return array<u32, 5>(h1 + cl + dr, h2 + dl + er, h3 + el + ar, h4 + al + br, h0 + bl + cr);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let j = gid.x;
  if (j >= params.n) { return; }
  let m = params.m;
  let px = load_base(j * 32u);
  let py = load_base(j * 32u + 16u);

  // forward pass: prefix products of dx_i = x(table_i) - x(P)
  var acc: Fe;
  for (var i = 0u; i < m; i++) {
    let dx = fe_sub(load_tab(i * 32u), px);
    if (i == 0u) { acc = dx; } else { acc = fe_mul(acc, dx); }
    let off = (j * m + i) * 16u;
    for (var k = 0u; k < 16u; k++) { scratch[off + k] = acc[k]; }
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
    let dx = fe_sub(qx, px);
    var inv_dx = inv;
    if (i > 0u) { inv_dx = fe_mul(inv, load_scratch((j * m + i - 1u) * 16u)); }
    inv = fe_mul(inv, dx);

    let lam = fe_mul(fe_sub(qy, py), inv_dx);
    let x3 = fe_sub(fe_sub(fe_mul(lam, lam), px), qx);
    let y3 = fe_sub(fe_mul(lam, fe_sub(px, x3)), py);

    if (i == m - 1u) {
      // jump point: next base for this thread
      var xs = x3; var ys = y3;
      for (var k = 0u; k < 16u; k++) {
        bases[j * 32u + k] = xs[k];
        bases[j * 32u + 16u + k] = ys[k];
      }
      continue;
    }

    let xn = fe_norm(x3);
    var yn = fe_norm(y3);
    let sha = sha256_pubkey(2u + (yn[0] & 1u), xn);
    let h = ripemd160_digest(sha);

    if (params.debug == 1u && j == 0u && i == 0u && iter.index == 0u) {
      var xd = xn; var sd = sha; var hd = h;
      for (var k = 0u; k < 16u; k++) { dbg[k] = xd[k]; dbg[16u + k] = yn[k]; }
      for (var k = 0u; k < 8u; k++) { dbg[32u + k] = sd[k]; }
      for (var k = 0u; k < 5u; k++) { dbg[40u + k] = hd[k]; }
    }

    if (h[0] == params.tgt0 && h[1] == params.tgt1 && h[2] == params.tgt2 &&
        h[3] == params.tgt3 && h[4] == params.tgt4) {
      let idx = atomicAdd(&hits.count, 1u);
      if (idx < ${MAX_HITS}u) {
        hits.data[idx * 3u] = iter.index;
        hits.data[idx * 3u + 1u] = j;
        hits.data[idx * 3u + 2u] = i;
      }
    }
  }
}
`;
}

// ───────────────────────── helpers ─────────────────────────

const hex64 = (n) => n.toString(16).padStart(64, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// hash160 (20 bytes) of a P2PKH address. The checksum is verified later by the WASM side
// (check_keys_batch refuses an address with a bad checksum), here we only need the bytes.
function addressToHash160(addr) {
  let n = 0n;
  for (const ch of addr) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const hex = n.toString(16).padStart(50, '0');
  if (hex.length !== 50 || hex.slice(0, 2) !== '00') return null;
  const out = new Uint8Array(20);
  for (let i = 0; i < 20; i++) out[i] = parseInt(hex.substr(2 + i * 2, 2), 16);
  return out;
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
// hash160 bytes -> 5 little-endian words (the shader's RIPEMD-160 output order)
function hashWords(bytes) {
  const w = new Uint32Array(5);
  for (let k = 0; k < 5; k++) {
    w[k] = (bytes[4 * k] | (bytes[4 * k + 1] << 8) | (bytes[4 * k + 2] << 16) | (bytes[4 * k + 3] << 24)) >>> 0;
  }
  return w;
}
function randomBigIntBelow(max) {
  if (max <= 0n) return 0n;
  const bytes = new Uint8Array(40);
  crypto.getRandomValues(bytes);
  let r = 0n;
  for (const b of bytes) r = (r << 8n) | BigInt(b);
  return r % max;
}

// ───────────────────────── GPU setup ─────────────────────────

async function initGpu(cfg) {
  if (gpu && gpu.N === cfg.n && gpu.M === cfg.m) return gpu;
  if (gpu) { try { gpu.device.destroy(); } catch (e) {} gpu = null; }

  if (!self.navigator || !navigator.gpu) throw new Error('webgpu_unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('webgpu_no_adapter');

  let N = cfg.n;
  const M = cfg.m;
  const maxBinding = Math.min(adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize);
  while (N > 1024 && N * M * 64 > maxBinding) N >>= 1;
  if (N * M * 64 > maxBinding) throw new Error('webgpu_not_enough_memory');
  const scratchBytes = N * M * 64;

  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: Math.max(scratchBytes, 134217728),
      maxBufferSize: Math.max(scratchBytes, 268435456),
    },
  });
  const info = adapter.info || {};
  const adapterName = info.description || info.device || info.vendor || 'GPU';

  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code: buildShader() });
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
  const scopeErr = await device.popErrorScope();
  if (scopeErr) throw new Error('webgpu_shader: ' + scopeErr.message);

  const S = GPUBufferUsage;
  const paramsBuf = device.createBuffer({ size: 32, usage: S.UNIFORM | S.COPY_DST });
  const basesBuf = device.createBuffer({ size: N * 128, usage: S.STORAGE | S.COPY_DST });
  const tabBuf = device.createBuffer({ size: M * 128, usage: S.STORAGE | S.COPY_DST });
  const scratchBuf = device.createBuffer({ size: scratchBytes, usage: S.STORAGE });
  const hitsBuf = device.createBuffer({ size: HITS_WORDS * 4, usage: S.STORAGE | S.COPY_DST | S.COPY_SRC });
  const dbgBuf = device.createBuffer({ size: DBG_WORDS * 4, usage: S.STORAGE | S.COPY_SRC });
  const readBuf = device.createBuffer({ size: (HITS_WORDS + DBG_WORDS) * 4, usage: S.MAP_READ | S.COPY_DST });

  const bg0 = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramsBuf } },
      { binding: 1, resource: { buffer: basesBuf } },
      { binding: 2, resource: { buffer: tabBuf } },
      { binding: 3, resource: { buffer: scratchBuf } },
      { binding: 4, resource: { buffer: hitsBuf } },
      { binding: 5, resource: { buffer: dbgBuf } },
    ],
  });
  const iterBGs = [];
  for (let i = 0; i < MAX_ITERS; i++) {
    const b = device.createBuffer({ size: 16, usage: S.UNIFORM | S.COPY_DST });
    device.queue.writeBuffer(b, 0, new Uint32Array([i, 0, 0, 0]));
    iterBGs.push(device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: b } }],
    }));
  }

  // table: 1G .. (M-1)G, then the jump point (N*(M-1))G
  const stride = BigInt(M - 1);
  const jump = BigInt(N) * stride;
  const consecutive = wasm_bindgen.gen_points(hex64(1n), 1, M - 1);
  const jumpPoint = wasm_bindgen.gen_points(hex64(jump), 1, 1);
  if (consecutive.length !== (M - 1) * 128 || jumpPoint.length !== 128) throw new Error('table_generation_failed');
  device.queue.writeBuffer(tabBuf, 0, consecutive);
  device.queue.writeBuffer(tabBuf, (M - 1) * 128, jumpPoint);

  gpu = {
    device, adapterName, pipeline, N, M, stride, jump,
    paramsBuf, basesBuf, tabBuf, hitsBuf, dbgBuf, readBuf, bg0, iterBGs,
    lost: null,
  };
  device.lost.then((info2) => {
    if (gpu && gpu.device === device) {
      gpu.lost = info2.message || 'device lost';
      gpu = null;
    }
  });
  return gpu;
}

function setParams(g, targetWords, debug) {
  device_write(g, g.paramsBuf, new Uint32Array([
    targetWords[0], targetWords[1], targetWords[2], targetWords[3], targetWords[4], g.M, g.N, debug ? 1 : 0,
  ]));
}
function device_write(g, buf, data) { g.device.queue.writeBuffer(buf, 0, data); }

// Thread j gets base point (baseKey + j*(M-1))*G.
function setBases(g, baseKey) {
  const bytes = wasm_bindgen.gen_points(hex64(baseKey), g.M - 1, g.N);
  if (bytes.length !== g.N * 128) throw new Error('base_generation_failed');
  device_write(g, g.basesBuf, bytes);
}

const ZERO_HITS = new Uint32Array(HITS_WORDS);

// Run `iters` chained passes. Returns { count, err, hits: [{it, j, i}], dbg }.
async function runPasses(g, iters) {
  device_write(g, g.hitsBuf, ZERO_HITS);
  const enc = g.device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(g.pipeline);
  pass.setBindGroup(0, g.bg0);
  for (let it = 0; it < iters; it++) {
    pass.setBindGroup(1, g.iterBGs[it]);
    pass.dispatchWorkgroups(Math.ceil(g.N / WORKGROUP));
  }
  pass.end();
  enc.copyBufferToBuffer(g.hitsBuf, 0, g.readBuf, 0, HITS_WORDS * 4);
  enc.copyBufferToBuffer(g.dbgBuf, 0, g.readBuf, HITS_WORDS * 4, DBG_WORDS * 4);
  g.device.queue.submit([enc.finish()]);
  await g.readBuf.mapAsync(GPUMapMode.READ);
  const data = new Uint32Array(g.readBuf.getMappedRange().slice(0));
  g.readBuf.unmap();
  const count = data[0];
  const hits = [];
  for (let k = 0; k < Math.min(count, MAX_HITS); k++) {
    hits.push({ it: data[2 + k * 3], j: data[3 + k * 3], i: data[4 + k * 3] });
  }
  return { count, err: data[1], hits, dbg: data.slice(HITS_WORDS) };
}

// key of hit (it, j, i) for passes that started at baseKey
const hitKey = (g, baseKey, h) => baseKey + BigInt(h.it) * g.jump + BigInt(h.j) * g.stride + BigInt(h.i + 1);

// Plant known keys in the real key region and require exactly those hits.
// On failure, says which stage (curve math or hashing) disagrees with the CPU.
async function selfTest(g, baseKey) {
  const cases = [
    { it: 0, j: g.N - 1, i: g.M - 2 },                        // last thread, last consecutive key
    { it: 1, j: 1, i: 0 },                                    // after one jump
    { it: 2, j: (g.N >> 1) + 3, i: Math.min(100, g.M - 2) },  // after two jumps
  ];
  for (const c of cases) {
    const key = hitKey(g, baseKey, c);
    const h160 = wasm_bindgen.key_hash160(hex64(key));
    if (h160.length !== 40) throw new Error('selftest_key_invalid');
    setParams(g, hashWords(hexToBytes(h160)), true);
    setBases(g, baseKey);
    const res = await runPasses(g, 3);
    const ok = res.err === 0 && res.count === 1 &&
      res.hits[0].it === c.it && res.hits[0].j === c.j && res.hits[0].i === c.i;
    if (!ok) {
      // diagnose with the debug dump of key baseKey+1 (thread 0, index 0, pass 0)
      const want = wasm_bindgen.gen_points(hex64(baseKey + 1n), 1, 1);
      const wantWords = new Uint32Array(want.buffer, want.byteOffset, 32);
      const wantHash = hashWords(hexToBytes(wasm_bindgen.key_hash160(hex64(baseKey + 1n))));
      let stage = 'hit_reporting';
      for (let k = 0; k < 32; k++) if (res.dbg[k] !== wantWords[k]) { stage = k < 16 ? 'curve_x' : 'curve_y'; break; }
      if (stage === 'hit_reporting') {
        for (let k = 0; k < 5; k++) if (res.dbg[40 + k] !== wantHash[k]) { stage = 'hash'; break; }
      }
      throw new Error(`gpu_selftest_failed (${stage}; case it=${c.it} j=${c.j} i=${c.i}; ` +
        `got count=${res.count} err=${res.err} hits=${JSON.stringify(res.hits)})`);
    }
  }
}

// ───────────────────────── search loop ─────────────────────────

async function runSearch(search) {
  const { targetAddress, rangeStart, rangeEnd, mode } = search;
  throttleMs = typeof search.throttleMs === 'number' ? search.throttleMs : 0;
  running = true;

  const fail = (msg) => { running = false; console.error('[GPU] search aborted:', msg); self.postMessage({ puzzleError: String(msg) }); };

  try {
    await initWasm();
    const start = BigInt('0x' + rangeStart);
    const end = BigInt('0x' + rangeEnd);
    if (start < MIN_RANGE_START) return fail('gpu_range_too_small');
    const targetBytes = addressToHash160(targetAddress);
    if (!targetBytes) return fail('invalid_target_address');

    const cfg = Object.assign({ n: 16384, m: 256 }, search.gpu || {});
    const t0 = performance.now();
    const g = await initGpu(cfg);
    self.postMessage({ puzzleInfo: { device: g.adapterName, threads: g.N, batch: g.M, initMs: Math.round(performance.now() - t0) } });

    await selfTest(g, start - 1n);
    if (!running) return;

    setParams(g, hashWords(targetBytes), false);

    const span = end - start + 1n;
    const perPass = g.jump;                       // keys covered by one pass
    const REBASE_EVERY = 8;                       // random mode: submits between jumps
    let baseKey = start - 1n;                     // passes cover baseKey+1 ...
    let submitsSinceRebase = REBASE_EVERY;        // force initial base upload
    let iters = 1;
    let keysChecked = 0;
    const startTime = performance.now();
    let lastReport = startTime;
    const win = [{ t: startTime, c: 0 }];         // sliding window for the live speed
    let done = false;

    while (running && !done) {
      if (gpu !== g) return fail('gpu_device_lost: ' + (g.lost || 'unknown'));

      if (mode === 'random') {
        if (submitsSinceRebase >= REBASE_EVERY) {
          const room = span - perPass * BigInt(MAX_ITERS * REBASE_EVERY);
          baseKey = start - 1n + (room > 0n ? randomBigIntBelow(room) : 0n);
          setBases(g, baseKey);
          submitsSinceRebase = 0;
        }
      } else if (submitsSinceRebase >= REBASE_EVERY && keysChecked === 0) {
        setBases(g, baseKey);
        submitsSinceRebase = 0;
      }

      const tSubmit = performance.now();
      const res = await runPasses(g, iters);
      const elapsed = performance.now() - tSubmit;

      if (res.err !== 0) return fail('gpu_degenerate_batch');
      if (res.count > 0) {
        for (const h of res.hits) {
          const keyHex = hex64(hitKey(g, baseKey, h));
          const check = JSON.parse(wasm_bindgen.check_keys_batch(targetAddress, keyHex, keyHex, 1));
          if (check.found) {
            running = false;
            self.postMessage({
              puzzleResult: {
                found: true,
                private_key_hex: check.key,
                private_key_wif: check.wif,
                address_found: check.address,
                keys_checked: keysChecked,
              },
            });
            return;
          }
        }
        return fail('gpu_hit_not_confirmed_by_cpu');
      }

      const covered = Number(perPass) * iters;
      keysChecked += covered;
      baseKey += perPass * BigInt(iters);
      submitsSinceRebase++;
      if (mode !== 'random' && baseKey >= end) done = true;

      // keep one submit around the target slice (shorter when a pause is requested)
      const slice = throttleMs > 0 ? 40 : 150;
      const ideal = iters * (slice / Math.max(elapsed, 1));
      iters = Math.max(1, Math.min(MAX_ITERS, Math.round((iters + ideal) / 2)));

      const now = performance.now();
      win.push({ t: now, c: keysChecked });
      while (win.length > 2 && now - win[0].t > 2000) win.shift();
      if (now - lastReport >= 500 || done) {
        const dt = (now - win[0].t) / 1000;
        const speed = dt > 0 ? Math.round((keysChecked - win[0].c) / dt) : 0;
        let progress = null;
        if (mode !== 'random') {
          const p = Number(((baseKey + 1n - start) * 1000000n) / span) / 10000;
          progress = Math.min(100, Math.max(0, p));
        }
        self.postMessage({ puzzleStats: { keysChecked, speed, running: !done, progress, done } });
        lastReport = now;
      }

      await sleep(throttleMs > 0 ? throttleMs : 0);
    }
  } catch (e) {
    fail(e && e.message ? e.message : e);
  }
}

self.onmessage = (e) => {
  const { puzzleSearch, puzzleStop, puzzleUpdate } = e.data;
  if (puzzleStop) { running = false; return; }
  if (puzzleUpdate) {
    if (typeof puzzleUpdate.throttleMs === 'number') throttleMs = puzzleUpdate.throttleMs;
    return;
  }
  if (puzzleSearch) runSearch(puzzleSearch);
};
