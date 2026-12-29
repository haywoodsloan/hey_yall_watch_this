# Cleaner mic: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Files

| File | Change |
| --- | --- |
| `web/js/engine/cough.worklet.js` | New: `hywt-cough`. Features, the net, the muting times, and the muting, in one file with no import. |
| `web/js/engine/cough.bin`, `cough.LICENSE.txt` | New: the net's figures, and CC BY-SA 4.0 with the data credits. |
| `web/js/engine/mic-chain.js` | New: your microphone's gate and cough stages, lazy loading, and failures. |
| `web/js/engine/comfort.worklet.js` | `hywt-gate` takes `own` for your mic's rule. |
| `web/js/capture.js` | `Mic` gets `head` ahead of `source`, and `setCleanup`. |
| `web/js/mic-cleanup.js` | New: `hywt.mic-cleanup` and the `storage` event, as `comfort.js` does. |
| `web/js/self-check.js`, `engine/record.worklet.js` | New: recording and playing back. |
| `web/js/room.js` | Passes the cleanup to the mic, and notices. Lends a mic to the self-check. Quiets the mic off notice. |
| `web/js/ui/settings-dialog.js`, `web/css/app.css` | The **Noise cancelling** part. |
| `web/js/ui/room-view.js`, `web/index.html` | The toolbar button and its menu go. |
| `tools/cough/` | New: `requirements.txt`, `fetch.py`, `prepare.py`, `augment.mjs`, `features.mjs`, `train.py`, `evaluate.mjs`. |
| `eslint.config.js`, `package.json` | Lint covers `tools/`. |
| `specs/006-cleaner-mic/detector-results.md` | New: the run's figures and verdict. |

The server, `net/protocol.js`, and `static.py` don't change: `.bin` and `.txt` are served
already, and the CSP covers worklets.

## Design

### The microphone's path

```text
input -+-> [suppressor] -> head -> [gate] -> [cough mute] -> source -> call, stream, gauge, recorder
       +------------------------------------> detector (second input of the cough node)
```

- `head` is a gain of 1. Today's code connects the input or the suppressor to `source`. It
  connects to `head` instead. `source` stays the same node, so the share, call audio, and the
  gauge never notice.
- `mic-chain.js` exports `micChain(ctx, head, into)`, returning `{set({gate, cough}), raw(node),
  path({suppressor}), ready(), state, stop()}`. It runs in an `OfflineAudioContext` too, so
  tests render the real path.
- **The detector's edge stays.** `Mic.insert` and `remove` call a bare `input.disconnect()`,
  which would cut it and leave the detector deaf. They disconnect only the edge they replace
  (`input.disconnect(old)`, the old suppressor or `head`). `plugIn` calls `raw(input)` for each
  new input: the first, a reopened one, and a changed microphone. `raw` ignores the error from
  disconnecting the old input, since `reopen` has already disconnected it in `unplug`.
- A rewire disconnects, then connects, in one task (`comfort.js`'s rule). With both stages off,
  the path is `head -> source` and nothing is loaded.
- A stage that's wanted and not yet in leaves `head` unconnected until it loads, fails, or 5 s
  pass. `captureMic` awaits `ready()`, so a new mic is never shared before (AC 14). A switch
  turned on while the mic is open keeps the old path until the node is made.
- A load that fails, or a `processorerror`, takes that stage out, sets `state` to `failed`, and
  says the notice once. Turning the switch on again retries (`worklet.js`'s `addModule`).
- The gate loads through `loadComfort`. The detector loads `cough.worklet.js` and `cough.bin`
  the first time the switch is used.
- The cough node has two inputs, so its output would default to mono and lose the right
  channel with noise cancelling **Off**. It sets `channelCount: 2`, `channelCountMode:
  'explicit'`, and `outputChannelCount: [2]`, and mutes both. A mono mic becomes two equal
  channels, which changes nothing sent: the share's tap already makes stereo, and call audio
  mixes to mono. The detector hears the two mixed.

### The gate

`hywt-gate` gets a table of rules picked by `processorOptions.own`: the spec's thresholds,
hold, and start value for each step. Without `own` it does exactly what it does today.
Look-ahead, attack, close, and learning are shared.

### The detector

All in `cough.worklet.js`, in plain JavaScript.

| Part | Choice |
| --- | --- |
| Frame | 25 ms Hann window ending at the newest sample, every 10 ms. An FFT of its own, at the next power of two at or above the window: 2048 at 48 kHz. |
| Features | 40 log mel bands, 60 to 7000 Hz, at the context's own rate, so nothing is resampled and nothing above 7 kHz is heard. Normalized by figures from learning. |
| Net | A causal 1-D convolution (40 to 32 channels, 3 frames), four depthwise separable ones dilated 1, 2, 4, and 8, then one score through a sigmoid. About 0.3 s of context and under 10,000 figures. Each layer keeps a ring of its inputs. |
| `cough.bin` | A length, a JSON header (shapes, mel settings, normalization), then little-endian `float32`. |
| Cost | About 100 small FFTs and passes a second, well under 1% of a core. |

No look-ahead anywhere: a frame's score acts from the sample that completed it.

**Muting times** are constants at the top of the same file, so the SHA-256 covers them. Their
values come from the tuning data.

- Muting starts when the score reaches `ON`, and ends once it has stayed under `OFF` for
  `HOLD` (at most 0.2 s) plus the head start.
- Times are in seconds, turned into samples with `sampleRate`: the 25 ms window, the 10 ms
  step, the 5 ms ramp each way, and the rest. Nothing counts on 48 kHz.
- One mute lasts 3 s at most. Then the sound passes for 0.5 s at least.
- **Head start:** the page only names the node in place, `{suppressor: 'none' | 'standard' |
  'standard-passing' | 'advanced' | 'advanced-passing', gate}`. Off keeps the suppressor in
  place (`Mic.apply`), so it's `-passing`, not `none`. The file holds each one's delay in
  samples (suppressors run only at 48 kHz): 0, 1440, 480, and for both Advanced ones a figure
  measured in task 4 (about 2400, since a switched-off DeepFilterNet holds sound back as far).
  The gate adds its 480.
- **Advanced's delay grows** when its worker is late: up to `MOST` (8) frames wait against the
  usual `WAIT` (2), so up to 60 ms more, until it skips back. The figure in the file is the
  usual one, and `HOLD` is at least 60 ms so the end of a cough stays muted through it. The
  file's comment lists this.
- With nothing detected, output samples are copied, untouched (AC 18).
- Port messages for tests: `mark` acts at once, on the next sample, without waiting for a
  frame, so the 5 ms ramp meets AC 19's 10 ms. With `report`, the node posts each frame's
  score and the level of what the detector heard.

### Data and tools

Data lives in `C:\Users\Me\Git_Repos\hey_yall_watch_this\.claude\orchestrator\data\` (the
main checkout, not this worktree). Every script takes it as `--data`. Before the first
download, add `.claude/orchestrator/data/` to the main repository's `.git/info/exclude`,
which this worktree shares, and check `git status`.

Packages go in `tools/cough/.venv` (git-ignored), from `py -3.13 -m venv`, with pinned
`numpy`, `scipy`, `soundfile`, and the CPU build of `torch` (about 200 MB from PyPI). Nothing
else is installed, unless COUGHVID is used (below). ESLint's ignores become `**/.venv/**`,
since `.venv/**` covers only the top one.

| Script | Does |
| --- | --- |
| `fetch.py` | Downloads each approved set into `data/downloads/`, records its SHA-256, and extracts each into a new directory of its own. It reads the format from the file's first bytes and takes only tar or zip: tar through `tarfile`'s `data` filter, and zip after the same checks on every entry (no absolute path, `..`, link, or device). Fetches only ESC-50's `*-24.wav` and `*-21.wav`. |
| `prepare.py` | Decodes to 48 kHz `float32` and writes a manifest for each of learning and tuning, checking speaker IDs and moving doubled VocalSound speakers to test. `--final` does the same for the final data, and only then. |
| `augment.mjs` | Seeded level, tone (random peaking filters), and noise changes, and the 1 s of low noise. Learning and the changed speech share it. |
| `features.mjs` | Feature and label files from the worklet's own code, so learning and the page can't differ. |
| `train.py` | Trains with `torch`, seeded, and writes `cough.bin`. |
| `evaluate.mjs` | Feeds clips through `hywt-cough` in 128-sample blocks and measures the spec's terms from the samples out. `--split tune` or `final`, and `--sweep` for the muting times. |

- Scripts stay in `tools/cough/`. Python that reads downloaded files runs with `-I`, with paths
  as arguments, from the repository, never from a data directory.
- **Labels:** active stretches (within 20 dB of the clip's loudest) of coughs and sneezes are
  positive. Their quiet gaps are ignored. Speech, laughter, sighs, sniffs, throat clearing,
  and the noise around clips are negative.
- **Held out:** VocalSound's own train, validation, and test splits. LibriSpeech speakers of
  `train-clean-5` split 4 to 1 by a hash of the ID. `dev-clean-2` and ESC-50 only in `--final`.
- **Tuning:** pick the net and times that catch the most tuning coughs with at most 0.5 false
  mutes per 10 minutes of tuning speech, plain and changed. Half the bar is the margin.
- **Go or no-go:** if tuning coughs stay under 7 of 10, add COUGHVID to learning and try once
  more. If they're still under, take the miss path without spending the final data.
- **Before COUGHVID is downloaded,** settle its decoding: its clips are WebM and Ogg, and
  `soundfile` doesn't read WebM. Add a pinned `av` (PyAV) to the venv and decode a made WebM
  and Ogg file in `prepare.py --self-test`. Only clips whose `cough_detected` score is at least
  0.8 are used, since many of its recordings hold no cough.

### The freeze and the final run

1. Tune until AC 18 to 22 and the detector part of AC 35 pass. AC 18 failing on the robot
   voice is fixed here, on tuning data.
2. Dry-run `prepare.py --final` and `evaluate.mjs --split final` on a made data directory, in
   the layout of the real sets, so the one run can't fail on a path or a format. Its marker and
   results go to that directory.
3. Commit `cough.worklet.js`, `cough.bin`, `evaluate.mjs`, `augment.mjs`, and `prepare.py`,
   with the changed speech's seed in it, and note the first two's SHA-256. They're LF files
   with `core.autocrlf` off, so the hashes are the same here and in CI.
4. Run `evaluate.mjs --split final` once. It refuses if `data/final-run.json` exists, and
   writes it before reading a clip. A crash part way is logged, and only the same frozen files
   may run again.
5. It writes `detector-results.md`: the figures of the bar and the ones with no bar, file
   counts, both SHA-256, the label (**Mute coughs and sneezes** or **Mute coughs**), and the
   verdict.

A later change to either file fails the hash test, and needs data no final test has used.

### If it misses the bar

`git mv` the worklet to `tools/cough/`, delete `cough.bin` and its notice from `web/`, and
take the cough stage, its storage field, and its tests out. `detector-results.md` records why,
with a line in the decisions log. Tasks 5 to 9 go on without it.

### Self-check

- `self-check.js` holds one recording and the states of the spec's table. The room, or the
  lobby, gives it a microphone.
- **A mic of its own.** With none open it opens one as **Mic** would. In a room it's kept as
  `room.heldMic`, marked as the self-check's. `startMic` takes it and clears the mark, so only
  a still-marked mic is stopped afterwards.
- **Cancelled while opening** (**Stop**, the dialog closing, or leaving): each open has a
  number, and a capture that arrives for an old one is stopped at once, in a room or the lobby.
- **The lobby's clock:** **Record** and **Play** call `resumeAudio()` from the click, and
  `rest()` only when the self-check is idle: nothing opening, waiting, recording, or playing.
  Each run has a number, and `onended` or a cancel from an older one does nothing. Otherwise a
  cancelled playback's `rest()` would suspend the clock after **Record again** had resumed it,
  and the 0.3 s wait would never pass.
- **Recording:** `hywt-record` hangs off `source` (its silent output to the destination, as the
  share's tap). It skips 1.5 s first where the mic is new and the gate on, keeps 5 s at most
  (both times `sampleRate`), and posts them with progress. No page timer counts.
- **Playing:** a buffer source into a gain that undoes the limiter's make-up gain
  (`devices.js`'s `COMPRESSOR_DB`), then `output(ctx)`. No chain and no duck bus.
- **Silence while it plays:** `source.gain` is 0 from the start until 0.3 s after the end,
  scheduled on the audio clock. **Stop** schedules it from then. Every **Play** and **Stop**
  first calls `source.gain.cancelScheduledValues`, or an earlier return would let friends hear
  a later playback.
- **Record again** while playing stops playback and starts recording when the gain is back,
  0.3 s later, so it never records its own silence.
- `room.hearMutedTalk` hears 0 while recording, playing, and 2 s after.
- A track that ends ends the recording and keeps it. Closing the dialog, `onClosed`, and
  `shutdown` drop it.

### Settings and storage

| Key | Holds | Cap |
| --- | --- | --- |
| `hywt.mic-cleanup` | `{gate: {on, step}, cough: {on}}`, `step` 0 to 2. Unknown values read as the start value. | One. |
| `hywt.settings.v1` | `noiseCancel` and `noiseLevel`, as today. | As today. |

The three radios call `room.setNoiseCancel`, or in the lobby set the two settings. The
download words come from `advancedStored` and `advancedStatus`, redrawn as the toolbar was.
**Record 5 seconds** and both switches are disabled with "This browser can't do this." where
there's no `AudioWorklet`.

## Protocol, privacy, and limits

- No protocol or server change, and no new allowance: nothing reaches the server.
- The recording is only in memory. Nothing about detections or choices is logged or sent.
- Public datasets stay on this computer. CI needs none: it has only the two committed files.

| Cost | Figure |
| --- | --- |
| Detector | At most 5% of a core (AC 20), expected under 1%. Code and figures at most 200 KB. |
| Gate | A few operations a sample. 10 ms of delay. |
| Cough mute | No delay. |
| Recording | 960 KB of memory. |

## Tests

No test may sound on the user's speakers: Chromium runs headless with `--mute-audio`, and
measured tests render offline. Locally run only the new Firefox test, by
`--test-name-pattern`. The cough tests use seeded noise, tones, the robot voice, and `mark`.

## Tasks

In order. Each ends with lint, unit tests, and `HYWT_NO_TURN=1` e2e, each run with its own
time limit. Watch a new test fail first. Long data and training runs are tracked background
tasks.

1. **Data.** The exclude line, the venv, `fetch.py`, `prepare.py`.
   - `prepare.py --self-test`, on small files it makes itself: speaker moves, no speaker in two
     sets, and no final file in a learning or tuning manifest. `fetch.py --self-test`: a tar and
     a zip with a path that climbs out are refused.
2. **Detector code.** `cough.worklet.js` with a random net, `augment.mjs`, `features.mjs`,
   `evaluate.mjs`.
   - `cough.test.mjs`: the FFT against a direct transform, nothing above 7 kHz changes a
     feature, causality (change later samples, earlier scores stay), ring convolutions against
     whole ones, `mark` with 5 ms edges, hold, head starts, 3 s and 0.5 s, bit-exact pass
     (AC 18, 19, 21).
   - `cough-eval.test.mjs`: the spec's terms on made signals (caught, false mute, burst, leak).
3. **Learn and tune.** `train.py`, sweeps, and the go or no-go above. **Stop here on a miss.**
   - `cough.test.mjs`: 60 s in under 3 s (AC 20), files at most 200 KB (AC 22).
4. **The cough stage on the mic.** `mic-chain.js`, `capture.js`, with storage read but no UI.
   Measure Advanced's delay.
   - `cleaner.test.cjs`, offline: AC 18 (also the robot voice, 60 s), 19 for each head start,
     21 (page scores equal Node's). Live: AC 22 (no request until stored on, a 404 and a
     `processorerror` leave the mic sending). Live, by `report`: open with **Standard**, switch
     to **Advanced**, **Off**, and **Standard**, and change microphone, and after each the
     detector still hears the input. A stereo input with noise cancelling **Off** keeps both
     channels. A reopened microphone (noise cancelling where only the browser's can run) is
     heard too.
   - `firefox.test.cjs`: the detector's scores and decisions against Node's (AC 35).
5. **Freeze and final run**, as above. Add the hash test to `cough.test.mjs` (AC 17).
6. **The gate.** The `own` rules, the stage in `mic-chain.js`, the mic off notice's input.
   - `comfort.test.mjs`: each step's thresholds, start value, and hold, and friends' unchanged.
   - `cleaner.test.cjs`, offline: AC 6 to 11, with 60 phrases so AC 7 has its 100 stretches.
     Live: AC 5, 12, 13, 14 (also a reload), 15, 16, 31.
7. **Settings.** `mic-cleanup.js`, the dialog, CSS, and the toolbar button's removal. A helper
   in `helpers.cjs` picks a level through Settings, for `noise`, `mic`, `call`, `comfort`, and
   `room` tests, `live.cjs`, `net/cuts.test.cjs`, and `firefox.test.cjs` (AC 34).
   - `mic-cleanup.test.mjs`: unknown values, the `storage` event, refused storage, and that
     `settings.set` leaves the key alone.
   - `cleaner.test.cjs`: AC 1 to 4, 29, 30 (360 and 1440x900, room, full screen, lobby, eleven
     themes), and each switch's "Couldn't start." after a failed load (AC 15, 22).
8. **Self-check.** `record.worklet.js`, `self-check.js`, `room.js`, the dialog.
   - `self-check.test.mjs`: states, the marked mic, Mic on and off meanwhile, early stop, a
     cancel while opening (room and lobby) that stops the late capture, the lobby's resume and
     rest (none while a newer run is busy), and **Record again** during playback.
   - `cleaner.test.cjs`: AC 23 to 28. In the lobby, **Record again** during playback finishes,
     by the clock's real `state`: running until it ends, suspended after. **Play**, **Stop**,
     **Play** leaves the sent sound silent until 0.3 s after the second ends.
9. **Everywhere.**
   - `evening.test.cjs`: each level, both switches, and a self-check as moments (AC 33).
   - `firefox.test.cjs`: the mic's gate closing on noise (AC 35).
   - Docs. Push, and look at the GitHub run (AC 32, 34).

## Criteria

| AC | Checked by |
| --- | --- |
| 1 to 5 | `cleaner.test.cjs`. 4 also `mic-cleanup.test.mjs`. |
| 6 to 11 | `cleaner.test.cjs`, with `comfort.test.mjs`. |
| 12 to 16 | `cleaner.test.cjs`. |
| 17 | `detector-results.md`, and the hash and label test in `cough.test.mjs`. |
| 18 to 22 | `cough.test.mjs` and `cleaner.test.cjs`. |
| 23 to 28 | `cleaner.test.cjs`. 25 to 27 also `self-check.test.mjs`. |
| 29 to 31 | `cleaner.test.cjs`. |
| 32 | The recorder in every e2e test, and no change under `server/` or to `protocol.js`. |
| 33 | `evening.test.cjs`. |
| 34 | All suites, and GitHub. |
| 35 | `firefox.test.cjs`. |

Person checks: P1 and P5 need a friend listening, P2 and P4 a real mic, speakers, and
headphones, P3 (only if the switch ships) coughs and a 10-minute talk, P6 a real Firefox and a
phone, and P7 people sensitive to sound. Add them to the orchestrator's `for-you.md`.

## Docs and notices

| Doc | Change |
| --- | --- |
| [features](../../docs/features.md) | The toolbar, noise cancelling (also Standard's true delay, 30 ms), **Settings**, the switches, the self-check, and the data credits. |
| [streaming](../../docs/streaming.md) | The microphone's path, the gate's rule, the muting, and the delays. |
| [security](../../docs/security.md#what-the-browser-keeps) | `hywt.mic-cleanup`, and the recording. |
| [architecture](../../docs/architecture.md) | The new modules and `tools/cough/` in the code map. |
| [testing](../../docs/testing.md) | The new tests, and how to run the evaluation. |
| `CLAUDE.md` | The path's order, and that `cough.worklet.js` and `cough.bin` change only with a new evaluation. |

`cough.LICENSE.txt` says the figures in `cough.bin` are CC BY-SA 4.0 and credits VocalSound
(CC BY-SA 4.0), Mini LibriSpeech (CC BY 4.0), ESC-50 (CC BY-NC, test only), and COUGHVID
(CC BY 4.0) if used, each with its link. `features.md` repeats the credits.
