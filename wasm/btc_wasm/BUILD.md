# Building the `btc_wasm` module

`public/wasm/btc_wasm_bg.wasm` and `public/wasm/btc_wasm.js` are built from this crate and
committed to the repository. The build runs inside a Docker container, so no Rust toolchain is
needed on the host and the result does not depend on the host setup.

## Build

From the repository root:

```bash
docker build -t bitkee-wasm wasm/btc_wasm
docker run --rm -v "<repo>:/src" -v bitkee-target:/target -v bitkee-cargo:/usr/local/cargo/registry bitkee-wasm
```

(`local\build.bat` does this, then builds the site.)

The container, see `Dockerfile`:

1. runs the native tests in debug (k256 asserts its field magnitudes there) and in release;
2. builds the crate for `wasm32-unknown-unknown` in release mode;
3. runs `wasm-bindgen --target no-modules` (the workers load the glue with `importScripts`);
4. copies both files into `public/wasm/` and prints their SHA-256.

Versions are pinned: the Rust image tag in `Dockerfile`, `wasm-bindgen` (crate and CLI must be
the same version) in `Cargo.toml` and `Dockerfile`, every dependency in `Cargo.lock`.

## Exports

| Function | Used by |
|---|---|
| `generate_single_address(hex, compressed)` | page mode (128 addresses per page) |
| `check_keys_batch(target, start, end, iterations)` | CPU puzzle search, confirmation of GPU hits |
| `gen_points(start, stride, count)` | WebGPU fallback: base points and table in the shader's layout |
| `key_hash160(hex)` | WebGPU fallback: self-test targets |

The fast path lives in `src/fast.rs`: incremental point addition with batch inversion. Only the
compressed address form is matched, because every Bitcoin Puzzle address is compressed.
