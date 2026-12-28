# RNNoise

`rnnoise.wasm` is [RNNoise](https://github.com/xiph/rnnoise), Xiph.Org's noise suppressor
(release 0.2 and its model), compiled to WebAssembly by Jitsi for Jitsi Meet. Standard
[noise cancelling](../../../docs/features.md#noise-cancelling) runs it from
`web/js/engine/denoise.js` and `denoise.worklet.js`. Nothing in it is modified.

| | |
| --- | --- |
| Source | The npm package `@jitsi/rnnoise-wasm` 0.2.1, file `dist/rnnoise-sync.js`. That file carries the module inline as base64, and `rnnoise.wasm` is that string decoded. Nothing else from the package is used. |
| SHA-256 | `4f513a50613de74378331237886138eab52fa2650e8b1a41eb587d932d9b8850` |
| Built by | Jitsi's `build.sh`: Emscripten at `-Os` with `emmalloc` and memory growth. |
| Licenses | RNNoise is BSD-3-Clause ([COPYING.txt](COPYING.txt)). Jitsi's build is Apache-2.0 ([LICENSE-jitsi.txt](LICENSE-jitsi.txt)). |

Use the inline module, not the package's separate `dist/rnnoise.wasm`. That file is the
older 0.1 model. The inline one is the build Jitsi Meet runs in its audio worklet.

## Imports and exports

The build's minifier renamed what the module imports and exports, so `denoise.worklet.js`
refers to them by these names:

| Name | What it is |
| --- | --- |
| import `a.a` | `emscripten_resize_heap(size)`: grow the memory to at least `size` bytes |
| import `a.b` | `emscripten_memcpy_big(dest, src, count)` |
| `c` | The memory |
| `d` | `__wasm_call_ctors`, called once first |
| `e`, `f` | `malloc`, `free` |
| `g` | `rnnoise_init` |
| `h` | `rnnoise_create(model)`: 0 for the built-in model |
| `i` | `rnnoise_destroy` |
| `j` | `rnnoise_process_frame(state, out, in)`: 480 samples at 48 kHz, 16-bit scale |

## Updating

1. Decode the same string from the new package: the base64 after
   `wasmBinaryFile = "data:application/octet-stream;base64,` in `dist/rnnoise-sync.js`.
2. Check its imports and exports (`WebAssembly.Module.imports` and `.exports` in Node)
   against the glue in `rnnoise-sync.js`.
3. Update the table above, the hash, and the worklet.
4. Run the browser tests. The noise cancelling test fails if hiss gets through.
