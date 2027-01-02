# Flite

[Flite](https://github.com/festvox/flite), Carnegie Mellon University's small speech
synthesizer, with its `rms` voice: the robot voice chat messages are read in
(`web/js/ui/robot/flite.js`; [docs/features.md](../../../docs/features.md#reading-aloud)). The
words, sounds, and voice are Flite's; ours are the few lines that call it (`tools/flite/say.c`)
and the metallic ring, which the page puts on afterwards.

| File | Is | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `flite.wasm.gz.bin` | Flite and the voice compiled to WebAssembly, gzipped with `gzip -9n`, which the page unpacks; named so no host serves it as compressed | 3044798 | `05ef5e466106f66bae14fb8db9d714511591bf588bf2b1b9cf02400f058a68d9` |

- **From:** `github.com/festvox/flite` at `6c9f20dc915b17f5619340069889db0aa007fcdc`, unchanged.
- **License:** BSD-style, with a few files under others as free ([COPYING](COPYING)).
- **Built** on 2026-12-22 in the Emscripten project's own image, by `tools/flite/build.sh`. From
  the repository's folder, with Flite checked out at that commit in `<flite>`:

  ```sh
  docker run --rm --network none -v <flite>:/flite:ro -v "$PWD/tools/flite:/here:ro" \
    -v "$PWD/web/vendor/flite:/out" \
    emscripten/emsdk@sha256:a6f0feee5de8397aeec44ca9c01010e04b51dab9e78ac913db5f7a58750e99da \
    bash /here/build.sh /flite /here /out
  ```

To take a newer build, check out the new commit, run that, update the commit and this table, and
run `npm run test:unit`, which checks the file against it.
