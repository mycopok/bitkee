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

/* global wasm_bindgen, importScripts, buildGpuShader, GPUBufferUsage, GPUMapMode */

importScripts('/wasm/btc_wasm.js', '/wasm/gpuTables.js', '/wasm/gpuShader.js');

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
  const module = device.createShaderModule({ code: buildGpuShader({ maxHits: MAX_HITS, workgroup: WORKGROUP }) });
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

    // 16384 threads x 512 points per pass (about 8.4M keys per pass, 512 MB of GPU memory).
    // Measured on an RTX 5080: 256 -> 783M keys/s, 512 -> 838M keys/s; more threads did not help.
    const cfg = Object.assign({ n: 16384, m: 512 }, search.gpu || {});
    const t0 = performance.now();
    const g = await initGpu(cfg);
    self.postMessage({ puzzleInfo: { device: g.adapterName, threads: g.N, batch: g.M, initMs: Math.round(performance.now() - t0) } });

    const tTest = performance.now();
    await selfTest(g, start - 1n);
    self.postMessage({ puzzleLog: { code: 'selftest_ok', params: { cases: 3, seconds: Math.round((performance.now() - tTest) / 100) / 10 } } });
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
    const announcePosition = () => {
      const pos = baseKey + 1n - start;
      self.postMessage({ puzzleLog: { code: 'position', params: { percent: Number((pos * 1000000n) / span) / 10000, key: (baseKey + 1n).toString(16) } } });
    };

    while (running && !done) {
      if (gpu !== g) return fail('gpu_device_lost: ' + (g.lost || 'unknown'));

      if (mode === 'random') {
        if (submitsSinceRebase >= REBASE_EVERY) {
          const room = span - perPass * BigInt(MAX_ITERS * REBASE_EVERY);
          baseKey = start - 1n + (room > 0n ? randomBigIntBelow(room) : 0n);
          setBases(g, baseKey);
          submitsSinceRebase = 0;
          // a jump every few submits is too chatty for the journal: announce the first one only
          if (keysChecked === 0) announcePosition();
        }
      } else if (submitsSinceRebase >= REBASE_EVERY && keysChecked === 0) {
        setBases(g, baseKey);
        submitsSinceRebase = 0;
        announcePosition();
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
