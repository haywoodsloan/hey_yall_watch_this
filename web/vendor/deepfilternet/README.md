# DeepFilterNet 3

Advanced [noise cancelling](../../../docs/features.md#noise-cancelling) runs
[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet), Hendrik Schröter's deep
filtering noise suppressor, with its DeepFilterNet 3 model. The page loads it from
`web/js/engine/deepfilter.js`, `deepfilter.worker.js`, and `deepfilter.worklet.js`.
Everything here was built from the project's own repository, unmodified.

## Files

| File | What it is | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `df_bg.wasm.gz.bin` | `df_bg.wasm` (next row) packed with `gzip -9n`. The page unpacks it. | 2161675 | `64391011e7ec41a360a73f87e8bba222fbe38f260de98ff083c948397b4039c6` |
| `df_bg.wasm` (not kept here) | `libDF` with its `wasm` feature, compiled to WebAssembly. | 10808003 | `a1ff0441a02d7aa578a385f0140bfbb01dfa3e6d957c4267802faeddd862771f` |
| `df.js` | The JavaScript glue `wasm-bindgen` made for that module. | 12235 | `8dbef8c1a5aca20df9ac239f29cab371e0162c660e907fa022dbf01a01892b01` |
| `DeepFilterNet3_onnx.bin` | The repository's `models/DeepFilterNet3_onnx.tar.gz`, byte for byte. | 7983136 | `c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616` |

Both large files end in `.bin` so that no host serves them with `Content-Encoding: gzip`,
which the browser would undo on the way.

- **Source:** `github.com/Rikorose/DeepFilterNet`, `main` at `7b14b89` (2026-11-06).
  Release 0.5.6 predates the WebAssembly build.
- **Licenses:** The code and the model weights are MIT or Apache-2.0, at our choice
  ([LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE)).

## How it was built

Built on 2026-12-06 with Rust 1.97.0 and `wasm-bindgen-cli` 0.2.92 (the version the
repository's `Cargo.lock` pins), using the repository's own `release-lto` profile and
WebAssembly SIMD:

```sh
git clone https://github.com/Rikorose/DeepFilterNet && cd DeepFilterNet && git checkout 7b14b89
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.92 --locked
RUSTFLAGS="-C target-feature=+simd128" cargo build --profile release-lto \
  --target wasm32-unknown-unknown -p deep_filter --no-default-features --features wasm --lib
wasm-bindgen --target web --out-dir out --out-name df --no-typescript \
  target/wasm32-unknown-unknown/release-lto/df.wasm
```

The repository's lock file doesn't match its newest `Cargo.toml` files, so the build runs
without `--locked`. Of what `libDF` uses, cargo moved only `libc` (to 0.2.191) and
`proc-macro2` (to 1.0.107). `tract` stays at 0.21.4.

Packed on 2026-12-20 with gzip 1.12 (Ubuntu 24.04's):

```sh
gzip -9n < out/df_bg.wasm > df_bg.wasm.gz.bin
```

Packing cuts the first download from 19 MB to about 10. A host sends a `.wasm` whole, and
the model is compressed already. `-n` leaves out the name and the time, so the same gzip
makes the same bytes every time.

`df_bg.wasm` itself isn't kept here. `df.js` would fetch it by that name if it were
started without a module, but the worker always hands it the one the page compiled.

## How the page uses it

The page checks each download against the sizes and hashes in `FILES`
(`web/js/engine/deepfilter.js`): the packed program first, then what it unpacks to. It
keeps the unpacked program and the model in Cache Storage under a name made of their
hashes, so packing the same program again downloads nothing new.

The worker also changes three limits in the running program (`web/js/engine/deepfilter-stages.js`).
The WebAssembly build starts with the library's own, which skip a stage on clear speech and
make it about 12 dB too quiet, and it has no call to set them.

## Updating

1. Build as above, and replace `df.js` and the model.
2. Pack the new `df_bg.wasm`.
3. Update the table above and `FILES` in `deepfilter.js`, including the program's
   `unpacked` size and hash. Browsers then download the new build once.
4. Check that `deepfilter.worker.js` still imports only what the new `df.js` exports, and
   that `deepfilter-stages.js` still finds the limits. If the new build has a call for them,
   use that instead.
5. Run `npm run test:unit`, which checks the files against both, and the browser tests.
