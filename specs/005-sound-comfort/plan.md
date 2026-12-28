# Sound comfort: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Files

| File | Change |
| --- | --- |
| `web/js/engine/comfort.worklet.js` | New: `hywt-gate` and `hywt-even`. |
| `web/js/engine/comfort.js` | New: the preset and cleanup chains, lazy loading, and failures. |
| `web/js/engine/denoise.js`, `denoise.worklet.js` | An optional `mix`, the share of the uncleaned sound, lined up in the worklet. |
| `web/js/comfort.js` | New: `hywt.comfort`, the `storage` event, and applying it to the engine. `main.js` imports it. |
| `web/js/voice-cleanup.js` | New, pure: own settings by member, and who gets noise cancelling. |
| `web/js/person-prefs.js` | `mic.own`, `own`, `setOwn`. |
| `web/js/room.js`, `streams.js`, `engine/index.js`, `engine/watch.js` | Each voice watch's `clean` travels as `place` does. `outlet`, `conceal`, and `stop` use the chain. |
| `web/js/chimes.js`, `ui/robot/voice.js` | Room sounds go through a chain. |
| `web/js/ui/settings-dialog.js` | The **Sound comfort** part, last in the Sound section. |
| `web/js/ui/people.js` | **Cleanup** and its two switches. |
| `web/css/app.css` | The new controls, in theme colors. |

The server, `net/protocol.js`, `index.html`, and `static.py` don't change. `devices.js`
doesn't either: both test sounds still go straight to `output(ctx)`.

## Design

### The sound's path

```text
voice:  source -> head -> [noise] -> [gate] -> gauge -> [gentle] -> [clear] -> [even] -> volume -> [place] -> output
screen: source -> head ------------------------------> [gentle] -> [clear] -> [even] -> volume -> screens bus
room:   source -> head ------------------------------> [gentle] -> [clear] -> [even] -> [Reading volume] -> output
```

`engine/comfort.js` owns everything from `head` to the volume:

| Export | Does |
| --- | --- |
| `chain(ctx, kind, into, {meter})` | `kind` is `voice`, `screen`, or `room`. Returns `{head, set(clean), stop()}`. Its last stage connects to `into`. |
| `setPresets(config)` | Keeps the presets and **Which sounds**, and rebuilds every live chain. |
| `roomHead(ctx)` | One `room` chain for each context, for the chimes. |
| `loadComfort(ctx)`, `retry(what)`, `state`, `onChange(f)` | Loading and failures. |

- A stage that's off isn't in the path. `head` is a gain of 1, which changes no sample. It's
  there so that sounds already scheduled, and a call's source, keep their connection while
  stages come and go. A rewire connects the new path before it cuts the old one.
- `outlet` returns `head`. `link.gauge` is the chain's meter, now after cleanup, so the mic
  icon and ducking follow the cleaned voice. `conceal` connects to `head`.
- `seat` and the duck bus don't change. `stop` calls the chain's `stop`, which disconnects
  its nodes, tells its processors to end, and stops its suppressor.
- The robot voice makes a chain for each reading, into its level gain, and stops it at the
  end. A probe showed that a new worklet node passes its first sample.
- A call and the stream both arrive through `outlet`, so both get cleanup. A new watch of the
  same voice has a new chain, so **Automatic** learns again. `hear` already hangs up the old
  watch, so a voice is never heard twice.

### Presets

| Preset | Built from | Light, Medium, Strong |
| --- | --- | --- |
| Gentler | `highshelf` at 3500 Hz | gain -6.3, -10.4, -13.5 dB |
| Clearer | `highpass` at 120 Hz with `Q` -3.01, then `peaking` at 2500 Hz with `Q` 1 | gain +3, +6, +9 dB |
| Even out | `hywt-even` | The table in the spec |

The filter values come from `getFrequencyResponse`: every row of the spec's table is within
0.3 dB.

`hywt-even` works sample by sample, adds no delay, and gives all its channels one gain. It
takes as many channels as come in.

- The level `e` is `max(|x| of every channel, e * r)`, with `r` for a 50 ms release.
- The target gain is read from a curve in dB against `e`, with straight lines between
  (input, output) points: (-60, -60), (-54, -54), (-36, the table), (-24, -24), (-12, the
  table). Above -12 the last slope goes on. Below -54 the gain is 0 dB. The curve never
  falls, and never boosts over 9 dB.
- A lower target applies at once. A higher one is approached with a 150 ms time constant.

Since `e` is at least each sample's own size, no sample comes out above the curve's output
for `e`. That gives AC 3 from the first sample.

### The voice gate

`hywt-gate` delays by 480 samples (10 ms). With no input channels it runs on zeros, so
digital silence counts and the delay line empties.

- **Opening:** the RMS of the last 480 samples, updated each sample, against the threshold.
  At or over it, the gain ramps to 1 in 2 ms. It holds 0.25 s after the last such sample,
  then falls to -60 dB over 0.15 s, then to 0.
- **Learning:** input is cut into stretches of 480 samples from the node's first. A stretch
  is heard when it and the five on each side are at -80 dBFS or above, so it's decided 50 ms
  late. Stretches before the first are silent. It keeps the last 500.
- **Threshold:** **Gentle** -55, **Strict** -35. **Automatic** is -55 while fewer than 100 of
  the last 500 are heard, else the quietest heard one plus 10, within -55 and -35.
- A strictness change is a port message, so what was learned stays.

The class takes plain arrays, so the unit tests run it in Node. A simulation of these rules
on robot voice speech with seeded noise kept 99% to 100% of speech stretches in AC 8's five
runs, and silenced every far stretch of AC 9.

### Noise cancelling

One `denoiser(ctx, true, 'standard', mix)` for each cleaned voice. It makes the voice mono.

- `mix` is 0.501 (**Light**), 0.251 (**Medium**), or 0 (**Strong**). The worklet puts out
  `(1 - mix) * cleaned + mix * came`, with `came` delayed 1440 samples (30 ms). It ramps to a
  `mix` sent as a port message. Without `mix`, as for your own mic, it does what it does
  today.
- The chain puts the node in once `denoiser` resolves. Its 30 ms of start and stop are within
  the 50 ms a switch may lose.
- A probe in Chromium showed `denoiser` resolving in an `OfflineAudioContext` before
  rendering, the cleaned sound exactly 1440 samples late, noise at -30 dBFS lowered by 6.0,
  12.0, and 74 dB, and speech within 0.05 dB.

#### The limit of 4

`voice-cleanup.js` keeps `own` for each member ID, as `voice-places.js` keeps a place:
`undefined` (nothing known), `null` (usual), or `{gate, denoise}`. It has `choose`, `known`,
`drop`, and `keep`, and:

`plan(voices, usual)`: `voices` are the watched voices with a mic on. For each it returns
`{gate, denoise, limited}`. Among those that ask for noise cancelling, aren't muted, and are
above 0%, the four first get `denoise`: own settings first, then by ID (join order). The rest
get `limited`.

`room.js`'s `cleanVoices` runs where `placeVoices` does, and on a change of `hywt.comfort`.
It sets `watcher.clean` to `{gate, strictness, denoise, strength}` and `limited` for the row.
`Watcher.options` passes `clean`, none for a probe, and `engine.tick` calls the chain's
`set`.

### Loading and failure

| What | Loads | When it fails or stops |
| --- | --- | --- |
| `comfort.worklet.js` | On the first chain that needs **Even out** or the gate, once per context | Chains go without both. `state` says `failed`. |
| `denoise.worklet.js`, `rnnoise.wasm` | On the first voice that gets noise cancelling | Voices play as they came. |

Until a load resolves, the chain leaves that stage out, then rebuilds. A `processorerror`
takes the stage out of every chain. Turning a switch on, in Settings or on a row, calls
`retry`. `state` also says `unable`: no `AudioWorklet` for **Even out** and the gate, and
`!canDenoise` for noise cancelling. `onChange` redraws the dialog and the people panel.

### Settings and the row

- The part has the line, **Which sounds** (a `fieldset` of three radios, with the computer
  voices line under it), three preset switches, and two cleanup switches. Switches use
  `addSwitch`. Each slider is a range from 0 to 2 with the step's word beside its name and in
  `aria-valuetext`, hidden while its switch is off. A switch that's `unable` is disabled.
- A change goes to `web/js/comfort.js`, which saves it, calls `setPresets`, and tells its
  listeners, one of which is the room. So it applies at once, in a room or not.
- **Cleanup** is the last item of a friend's head line, shown while their mic is on, with
  `aria-expanded`. The head line wraps only while it shows. The name is then
  `flex: 1 1 100px; max-width: max-content`, so the button moves to its own line only where
  the name would get under 100 px.
- It opens a block under the sliders: two switches, their failure lines, the limit's line
  while `limited`, and **Use my usual settings** with own settings. That link focuses
  **Cleanup** before it goes. With own settings the button has the class for the accent and
  the dot.

## Protocol

None.

## Privacy and storage

| Key | Holds | Cap |
| --- | --- | --- |
| `hywt.comfort` | `{which, even, gentle, clear, gate, denoise}`: `which` is `all`, `voices`, or `screens`, and each other is `{on, step}` with `step` 0 to 2. An unknown value reads as its start value. | One. |
| `hywt.people.v1` | Now also `mic.own`, `{gate, denoise}`, both booleans. | 200 people, as now. |

- `own` is kept with both off. `valid` checks its shape, `has` ignores it as it does
  `place`, and `set` keeps it.
- Refused storage leaves choices for the page load. Nothing is logged or sent.

## Limits and processing cost

No new allowance: nothing reaches the server.

| Cost | Figure |
| --- | --- |
| Noise cancelling | About 41 ms of audio thread a second for each voice (measured), so 16% of a core at 4. |
| Gate and Even out | A few operations a sample for each sound. |
| Filters | The browser's own. |
| Delay | Gate 10 ms, noise cancelling 30 ms, presets none. |
| Memory | The gate keeps 480 samples and 500 levels for each voice. |

## Tests

No test may sound on the user's speakers.

- Chromium tests run headless, where Playwright passes `--mute-audio`.
- Locally, from `tests/web/browsers/`, run only the new offline Firefox test, by
  `--test-name-pattern`. The rest of that folder and `test:net` run on GitHub.
- "Measured" tests render in an `OfflineAudioContext` through `chain` and `output(ctx)`.
  Speech is made in the page with `voice.worker.js`, and noise is seeded.

## Tasks

In order. Each ends with lint, the unit tests, `HYWT_NO_TURN=1` e2e, and its docs, each run
with its own time limit. Watch a new test fail before the code is in, or with the bug put
back.

1. **Presets and the chain.** `comfort.worklet.js` (`hywt-even`), `engine/comfort.js`,
   `watch.js`, `chimes.js`, `robot/voice.js`.
   - `comfort.test.mjs`: the Even curve (the table, never falling, at most +9, nothing under
     -54), instant down, slow up, linked channels, and no input.
   - `comfort.test.cjs`, offline: AC 1 (against today's path built by hand, for each kind of
     sound), 2 to 6, 18, 31 (preset switches, by rewiring at a `suspend`). The call test's
     fake context still passes.
2. **Storage and Settings.** `web/js/comfort.js`, the dialog, CSS, `main.js`.
   - `comfort.test.mjs`: unknown values, the `storage` event, refused storage, and that
     `settings.set` leaves the key alone.
   - `comfort.test.cjs`, live: AC 1 (no new file on joining), 7 (every source, measured at
     `stageEnd`), 23, 25 (the key), 27 and 28 for the part.
3. **The gate.** `hywt-gate`, the chain's cleanup, `clean` through `room.js`, `streams.js`,
   and the engine, and the **Voice gate** switch.
   - `comfort.test.mjs`: thresholds, the 100-stretch rule, the heard rule, the five-stretch
     border, silence before the first, hold, close, and delay.
   - `comfort.test.cjs`, offline: AC 8, 9, 10, 11, 15 (gate), 31. Live: AC 20, 30, a failed
     load and its retry, and a `processorerror`.
4. **Noise cancelling.** The `mix`, `voice-cleanup.js`, the switch, and the limit.
   - `voice-cleanup.test.mjs`: the order, mutes and 0%, a freed place, and a choice before
     and after the card.
   - `comfort.test.cjs`, offline: AC 12 to 15. Live: AC 16 (with six friends' mics), a 404
     for `rnnoise.wasm` and its retry. `noise.test.cjs` still passes, so your mic is as it
     was.
5. **A friend's row.** `person-prefs.js`, `people.js`, CSS.
   - `person-prefs.test.mjs`: both off is kept, `null` removes, `set` and `setPlace` keep
     it, and `has` ignores it.
   - `comfort.test.cjs`: AC 16 (the rows' words), 24, 25, 26, 27, 28.
6. **Everywhere.**
   - `comfort.test.cjs`: AC 17 (both ways a voice arrives, and a fallback between them, using
     `__hywtMediaNoCall`), 19, 21, 29 (WebSocket and data channel sends counted, and new
     requests listed).
   - `evening.test.cjs`: each preset and cleanup switch as moments, in the `mixes` list with
     its own dice (AC 33).
   - `firefox.test.cjs`: AC 35, offline, awaiting `denoiser()`.
   - Push, and look at the GitHub run (AC 22, 32, 34).

## Criteria

| AC | Checked by |
| --- | --- |
| 1 to 7 | `comfort.test.cjs`. 2 to 4 also `comfort.test.mjs`. |
| 8 to 11 | `comfort.test.cjs`, with `comfort.test.mjs`. |
| 12 to 15 | `comfort.test.cjs`. |
| 16 | `comfort.test.cjs`, with `voice-cleanup.test.mjs`. |
| 17 to 21 | `comfort.test.cjs`. |
| 22 | `ceiling.test.cjs` and `mix.test.cjs`, unchanged. |
| 23 to 29 | `comfort.test.cjs`. 25 also `person-prefs.test.mjs`. |
| 30, 31 | `comfort.test.cjs`. |
| 32 | The recorder in every e2e test, and no change under `server/` or to `protocol.js`. |
| 33 | `evening.test.cjs`. |
| 34 | All suites, and GitHub. |
| 35 | `firefox.test.cjs`. |

Person checks: P1 to P4 and P7 need headphones and friends, P5 a slow laptop or phone, and
P6 a real Firefox. Add them to the orchestrator's `for-you.md` when the branch is done.

## Docs

| Doc | Change |
| --- | --- |
| [features](../../docs/features.md) | The presets, cleanup, the row's button, and **Settings**. |
| [streaming](../../docs/streaming.md) | The path, the gate's and Even out's rules, and the delays. |
| [security](../../docs/security.md#what-the-browser-keeps) | `hywt.comfort`, and own settings in `hywt.people.v1`. |
| [architecture](../../docs/architecture.md) | The new modules in the code map. |
| [testing](../../docs/testing.md) | The new test files, where it lists them. |
| `CLAUDE.md` | Every sound but the two tests enters a chain (`engine/comfort.js`), in this order: cleanup, meter, presets, volume, place, duck bus, limiter, ceiling. |
