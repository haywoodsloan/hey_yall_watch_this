# DeepFilterNet 3

Advanced noise cancelling runs [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet), Hendrik
Schröter's deep filtering noise suppressor, with its DeepFilterNet 3 model
(`web/js/engine/deepfilter.js`, `deepfilter.worker.js` and `deepfilter.worklet.js`;
[docs/architecture.md](../../../docs/architecture.md#noise-cancelling)). Everything here was
built from the project's own repository, and nothing of the algorithm is ours.

| File | Is | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `df_bg.wasm` | `libDF` (its `wasm` feature) compiled to WebAssembly | 10808003 | `a1ff0441a02d7aa578a385f0140bfbb01dfa3e6d957c4267802faeddd862771f` |
| `df.js` | the JavaScript glue `wasm-bindgen` made for that module | 12235 | `8dbef8c1a5aca20df9ac239f29cab371e0162c660e907fa022dbf01a01892b01` |
| `DeepFilterNet3_onnx.bin` | the repository's `models/DeepFilterNet3_onnx.tar.gz`, byte for byte, renamed so no host serves it as compressed | 7983136 | `c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616` |

- **From:** `github.com/Rikorose/DeepFilterNet`, `main` at `7b14b89` (2026-11-06), the latest
  commit; release 0.5.6 predates the WebAssembly build.
- **Licenses:** code and model weights are MIT or Apache-2.0, at our choice
  ([LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE)).
- **Built** on 2026-12-06 with Rust 1.97.0 and `wasm-bindgen-cli` 0.2.92 (the version the
  repository's `Cargo.lock` pins), using the repository's own `release-lto` profile and WebAssembly
  SIMD, which every browser that can run the page has:

  ```sh
  git clone https://github.com/Rikorose/DeepFilterNet && cd DeepFilterNet && git checkout 7b14b89
  rustup target add wasm32-unknown-unknown
  cargo install wasm-bindgen-cli --version 0.2.92 --locked
  RUSTFLAGS="-C target-feature=+simd128" cargo build --profile release-lto \
    --target wasm32-unknown-unknown -p deep_filter --no-default-features --features wasm --lib
  wasm-bindgen --target web --out-dir out --out-name df --no-typescript \
    target/wasm32-unknown-unknown/release-lto/df.wasm
  ```

  The repository's lock file does not match its newest `Cargo.toml` files, so the build runs
  without `--locked`: of what `libDF` uses, cargo moved only `libc` (to 0.2.191) and
  `proc-macro2` (to 1.0.107); `tract` stays at 0.21.4.

The page checks a download against the sizes and hashes in `web/js/engine/deepfilter.js`, and
keeps the files in Cache Storage under a name made of the hashes. To take a new build, replace
the three files, update this table and `FILES` in `deepfilter.js` (the browsers then download
the new build once), check that `deepfilter.worker.js` still imports only what the new `df.js`
exports, and run `npm run test:unit` (which checks the files against both) and the browser
tests.
