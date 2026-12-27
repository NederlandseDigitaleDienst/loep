#!/bin/sh
# Builds toolbox/src/lib/png-exact.wasm from this folder. Run it after a change here, and commit the result.
# The paths of the machine stay out of the file, so the same source and the same rustc give the same bytes.
set -eu
cd "$(dirname "$0")"
rustup target add wasm32-unknown-unknown
RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/png-exact" \
  cargo build --locked --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/png_exact.wasm ../../src/lib/png-exact.wasm
