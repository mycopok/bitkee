# Reproducible build environment for the btc_wasm crate.
# Everything (tests + WASM build) runs inside this container; nothing is installed on the host.
#
#   docker build -t bitkee-wasm wasm/btc_wasm
#   docker run --rm -v "<repo>:/src" -v bitkee-target:/target bitkee-wasm
#
FROM rust:1.99-slim

RUN rustup target add wasm32-unknown-unknown \
 && cargo install wasm-bindgen-cli --version 0.2.130 --locked

ENV CARGO_TARGET_DIR=/target
WORKDIR /src/wasm/btc_wasm

# 1. native tests (debug: k256 asserts field magnitudes; release: the optimized code path)
# 2. wasm32 release build
# 3. wasm-bindgen glue (no-modules: the worker loads it via importScripts)
# 4. copy the artifacts into public/wasm
CMD set -e; \
    cargo test --locked; \
    cargo test --locked --release; \
    cargo build --locked --release --target wasm32-unknown-unknown; \
    wasm-bindgen /target/wasm32-unknown-unknown/release/btc_wasm.wasm --out-dir /tmp/out --target no-modules; \
    cp /tmp/out/btc_wasm_bg.wasm /tmp/out/btc_wasm.js /src/public/wasm/; \
    sha256sum /src/public/wasm/btc_wasm_bg.wasm /src/public/wasm/btc_wasm.js
