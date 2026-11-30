// Checks the SHA-256 / RIPEMD-160 constant tables used by the GPU shader (public/wasm/gpuTables.js)
// against published test vectors, using a plain JS implementation that mirrors the shader's logic.
//
//   node local/test-hash-tables.mjs
//
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const T = require('../public/wasm/gpuTables.js');

const rol = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
const ror = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

function sha256Block(w16) {
  const w = new Uint32Array(64);
  w.set(w16);
  for (let i = 16; i < 64; i++) {
    const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
    const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
  }
  let [a, b, c, d, e, f, g, h] = T.SHA_H0;
  for (let i = 0; i < 64; i++) {
    const S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + T.SHA_K[i] + w[i]) >>> 0;
    const S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h].map((v, i) => (v + T.SHA_H0[i]) >>> 0);
}

function rmdF(j, x, y, z) {
  if (j < 16) return (x ^ y ^ z) >>> 0;
  if (j < 32) return ((x & y) | (~x & z)) >>> 0;
  if (j < 48) return ((x | ~y) ^ z) >>> 0;
  if (j < 64) return ((x & z) | (y & ~z)) >>> 0;
  return (x ^ (y | ~z)) >>> 0;
}

function ripemd160Block(m16) {
  const h = T.RMD_H0;
  let [al, bl, cl, dl, el] = h;
  let [ar, br, cr, dr, er] = h;
  for (let j = 0; j < 80; j++) {
    const rnd = j >> 4;
    let t = (rol((al + rmdF(j, bl, cl, dl) + m16[T.RMD_RL[j]] + T.RMD_KL[rnd]) >>> 0, T.RMD_SL[j]) + el) >>> 0;
    al = el; el = dl; dl = rol(cl, 10); cl = bl; bl = t;
    t = (rol((ar + rmdF(79 - j, br, cr, dr) + m16[T.RMD_RR[j]] + T.RMD_KR[rnd]) >>> 0, T.RMD_SR[j]) + er) >>> 0;
    ar = er; er = dr; dr = rol(cr, 10); cr = br; br = t;
  }
  return [
    (h[1] + cl + dr) >>> 0, (h[2] + dl + er) >>> 0, (h[3] + el + ar) >>> 0,
    (h[4] + al + br) >>> 0, (h[0] + bl + cr) >>> 0,
  ];
}

const hexBE = (ws) => ws.map((v) => v.toString(16).padStart(8, '0')).join('');
const hexLE = (ws) => ws.map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 0xff).toString(16).padStart(2, '0')).join('')).join('');

// single-block padding helpers
function shaWords(bytes) {
  const b = new Uint8Array(64); b.set(bytes); b[bytes.length] = 0x80;
  const w = new Uint32Array(16);
  for (let i = 0; i < 16; i++) w[i] = ((b[4 * i] << 24) | (b[4 * i + 1] << 16) | (b[4 * i + 2] << 8) | b[4 * i + 3]) >>> 0;
  w[15] = bytes.length * 8;
  return w;
}
function rmdWords(bytes) {
  const b = new Uint8Array(64); b.set(bytes); b[bytes.length] = 0x80;
  const w = new Uint32Array(16);
  for (let i = 0; i < 16; i++) w[i] = (b[4 * i] | (b[4 * i + 1] << 8) | (b[4 * i + 2] << 16) | (b[4 * i + 3] << 24)) >>> 0;
  w[14] = bytes.length * 8;
  return w;
}

const enc = (s) => new TextEncoder().encode(s);
const cases = [
  ['sha256("")', hexBE(sha256Block(shaWords(enc('')))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['sha256("abc")', hexBE(sha256Block(shaWords(enc('abc')))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['ripemd160("")', hexLE(ripemd160Block(rmdWords(enc('')))), '9c1185a5c5e9fc54612808977ee8f548b2258d31'],
  ['ripemd160("abc")', hexLE(ripemd160Block(rmdWords(enc('abc')))), '8eb208f7e05d987a9b044a8e98c6b087f15a0bfc'],
  ['ripemd160("message digest")', hexLE(ripemd160Block(rmdWords(enc('message digest')))), '5d0689ef49d2fae572b881b123a85ffa21595f36'],
  ['ripemd160(a-z)', hexLE(ripemd160Block(rmdWords(enc('abcdefghijklmnopqrstuvwxyz')))), 'f71c27109c692c1b56bbdceb5b9d2865b3708dbc'],
];

// hash160 of the compressed public key of private key 1 -> address 1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH
const pub1 = Uint8Array.from(Buffer.from('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex'));
const sha = sha256Block(shaWords(pub1));
const shaBytes = Uint8Array.from(Buffer.from(hexBE(sha), 'hex'));
cases.push(['hash160(pubkey of key 1)', hexLE(ripemd160Block(rmdWords(shaBytes))), '751e76e8199196d454941c45d1b3a323f1433bd6']);

let bad = 0;
for (const [name, got, want] of cases) {
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${got}\n     want ${want}`}`);
}
process.exit(bad ? 1 : 0);
