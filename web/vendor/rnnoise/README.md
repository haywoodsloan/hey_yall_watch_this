# RNNoise

`rnnoise.wasm` is [RNNoise](https://github.com/xiph/rnnoise), Xiph.Org's recurrent network
noise suppressor (release 0.2 and its model), compiled to WebAssembly by Jitsi for Jitsi
Meet. The microphone's noise cancelling runs it (`web/js/engine/denoise.js` and
`denoise.worklet.js`; [docs/architecture.md](../../../docs/architecture.md#noise-cancelling)).

- **From:** the npm package `@jitsi/rnnoise-wasm` 0.2.1, `dist/rnnoise-sync.js`, which carries
  the module inline as base64 (`wasmBinaryFile = "data:application/octet-stream;base64,…"`).
  That is the build Jitsi Meet runs in its audio worklet; the package's separate
  `dist/rnnoise.wasm` is the older 0.1 model. The bytes here are that string decoded, and
  nothing else of the package is used.
- **SHA-256:** `4f513a50613de74378331237886138eab52fa2650e8b1a41eb587d932d9b8850`
- **Built by** Jitsi's `build.sh`: Emscripten at `-Os` with `emmalloc` and memory growth.
- **Licenses:** RNNoise is BSD-3-Clause ([COPYING.txt](COPYING.txt)); Jitsi's build is
  Apache-2.0 ([LICENSE-jitsi.txt](LICENSE-jitsi.txt)).

The build's minifier renamed what it imports and exports, so `denoise.worklet.js` names
them itself:

| Name | Is |
| --- | --- |
| import `a.a` | `emscripten_resize_heap(size)`: grow the memory to at least `size` bytes |
| import `a.b` | `emscripten_memcpy_big(dest, src, count)` |
| `c` | the memory |
| `d` | `__wasm_call_ctors`, called once first |
| `e`, `f` | `malloc`, `free` |
| `g` | `rnnoise_init` |
| `h` | `rnnoise_create(model)`: 0 for the built-in model |
| `i` | `rnnoise_destroy` |
| `j` | `rnnoise_process_frame(state, out, in)`: 480 samples at 48 kHz, 16-bit scale |

To take a newer build, decode the same string from the new package, check its imports and
exports (`WebAssembly.Module.imports` and `.exports` in Node) against the glue in
`rnnoise-sync.js`, update this table and the worklet, and run the browser tests: the noise
cancelling scene fails if hiss gets through.
