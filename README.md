# BitKeys (local build)

A local tool for exploring the Bitcoin private key space and searching the
[Bitcoin Puzzle](https://bitcointalk.org/index.php?topic=1306983.0) addresses.

This is a fork of [IlgizIlgiz/bitkee](https://github.com/IlgizIlgiz/bitkee), audited and rebuilt
to run entirely on your own machine: the browser is only the dashboard, the search runs locally.

## Run

```
start.bat
```

It starts a server on `127.0.0.1:4780` (not reachable from the network) and opens the dashboard.
Close the console window to stop everything.

## Search engines

| Device | Where it runs | Speed (measured on an RTX 5080 machine) |
|---|---|---|
| CPU | WebAssembly workers in the browser | about 39 M keys/s on 32 threads |
| GPU | native OpenCL engine (`local/gpu`) started by the local server | about 3.5 B keys/s |
| GPU fallback | WebGPU in the browser, used when the native engine is not installed | about 0.8 B keys/s |

All three use the same method: one scalar multiplication to get a base point, then consecutive
keys by point addition with a batched field inversion (Montgomery's trick), then SHA-256 +
RIPEMD-160 of the compressed public key.

The speed is shown live. So is the honest estimate: puzzle #71 has 2^70 keys, which is about
ten thousand years at 3.5 B keys/s. This is a lottery ticket, not an income.

## No key is checked twice

The GPU engine keeps a file per target address (`data/coverage/<address>.txt`) with the pieces
of the range that are already checked. A search, sequential or random, only ever takes pieces
that are not in it, so stopping and starting again continues the work instead of repeating it.
Jumping to another spot of the range is one point addition per GPU thread, so the random mode
costs nothing extra. `local/gpu/test_coverage_run.py` checks this on the real card: a small
range is walked in random order until the engine reports it done, and every key of it must be
covered exactly once (the overshoot past stretch ends is about 0.2%).

The engine waits for the card without spinning a CPU core: about 9% of one core while searching.

## Journal

The search panel has two layers, so it stays readable after hours of work:

- live values that change in place: speed, keys checked, search time, position in the range,
  card temperature, power draw and load;
- an event journal where a line appears only when something happened: start, engine ready,
  self-test, new search position, a summary once a minute (every ten minutes after the first
  ten), the speed dropping by a quarter or more and coming back, the card getting hot, stop,
  a find, errors.

Private keys are never written to the journal or to the browser console.

## Why the results can be trusted

- CPU: every derived public key is tested against k256's own scalar multiplication
  (`wasm/btc_wasm/src/fast.rs`, 20 tests, run on every build).
- GPU: before every search a self-test plants known keys in the real key region and requires
  the kernel to report exactly those hits. A reported hit is re-derived on the CPU before it is shown.
- Hash constant tables are checked against published test vectors (`node local/test-hash-tables.mjs`).
- A found key is written to `found/found.txt` before it is sent to the dashboard, so it survives
  a closed tab. That folder is in `.gitignore`.

## If you ever find a key

Do not send a normal transaction. As soon as it reaches the public mempool the public key is
visible, and for a puzzle key (known narrow range) bots compute the private key within seconds
and replace your transaction with a higher fee. Withdraw with a single transaction sent straight
to a miner, bypassing the mempool. Do not paste the key anywhere and do not sign anything with it.

## Privacy and network

- Private keys never leave the machine. The only outgoing requests are balance and price
  lookups to `blockchain.info` (addresses only) and Google Fonts.
- The engine API needs a random per-start token that only the dashboard served by the local
  server can read, so other web pages cannot drive the GPU.

## Build from source

Everything is built inside Docker containers, nothing is installed on the host:

```
local\build.bat        Rust tests + WASM module + the site  ->  build\
local\setup-gpu.bat    Python environment for the native GPU engine (pyopencl, numpy)
```

Layout:

```
start.bat                 start the local server and open the dashboard
local/serve.mjs           local server: static site + bridge to the GPU engine
local/gpu/engine.py       native GPU engine (host side, self-test, hit confirmation)
local/gpu/kernel.py       OpenCL kernel source (field arithmetic, curve, hashes)
local/gpu/secp.py         pure Python reference math used to check the GPU
local/gpu/coverage.py     which keys are already checked (interval file per address)
public/wasm/              WASM module, CPU worker, WebGPU fallback worker and shader
wasm/btc_wasm/            Rust source of the WASM module, Dockerfile for the build
src/                      the dashboard (React)
cli/, cli-fast/           the original author's native CLI solvers (not used by this build)
```

## Disclaimer

Educational project. Searching random pages of the key space means looking for other people's
wallets: never spend coins that are not yours. The puzzle addresses are a public challenge.
