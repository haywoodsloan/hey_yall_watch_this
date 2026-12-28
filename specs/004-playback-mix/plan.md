# Playback mix: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Files

| File | Change |
| --- | --- |
| `web/js/engine/ceiling.worklet.js` | New: the limiter, `hywt-ceiling`. |
| `web/js/engine/audio.js` | The ceiling stage after today's limiter, `setCeiling`, `loadCeiling(ctx)`, `stageEnd(ctx)`, the screen bus `screens(ctx)`, and `duck(on)`. |
| `web/js/ceiling.js` | New: the five steps, `hywt.ceiling`, the `storage` event, a change callback, and `setCeiling` on import. `main.js` imports it. |
| `web/js/voice-places.js` | New, pure: automatic and chosen places. |
| `web/js/duck.js` | New, pure: when a friend is talking and screens are down. Takes `SOUND_DB` from `muted-talk.js`. |
| `web/js/person-prefs.js` | `mic.place`, `setPlace`. |
| `web/js/settings.js` | `spreadVoices` and `quietScreens`, both off. |
| `web/js/room.js` | Owns places and ducking, and feeds them from the tick, members, and cards. |
| `web/js/streams.js` | A watcher's `place` and `slide` go into `options`. |
| `web/js/engine/index.js`, `watch.js` | `tick` takes `place`; `outlet` sends screens to the bus and places voices; `stop` disconnects the place nodes. |
| `web/js/devices.js` | `testCeiling(done)`, which returns a stop function. |
| `web/js/ui/settings-dialog.js` | The three controls, before **Join and stream sounds**, so they follow **Speakers**. |
| `web/js/ui/people.js` | The place row under **Mic**, and **Auto**. |
| `web/css/app.css` | The ceiling field and the place row, in theme colors. |

The server, `net/protocol.js`, `index.html`, and `static.py` don't change.

## Design

### The sound's path

```text
screen:  decoder -> link.gain (volume) -> screen bus (duck) --+
voice:   gauge -> link.gain (volume) -> [place nodes] --------+-> limiter (today's compressor)
chimes, robot voice, test tones ------------------------------+      |
     [hywt-ceiling worklet] -> pre (1/c) -> WaveShaper [-1, 1] -> post (c) -> exit
```

- `exit` is `ctx.destination`, or Firefox's piped `MediaStreamDestination`. `route` moves
  `post`, not the limiter.
- Call audio already enters at `outlet` (`call.js`'s `hear`), so it needs nothing of its own,
  in Firefox too. A call falling back to the stream keeps the link's nodes.
- `output(ctx)` still returns the compressor, so callers and `sounds.test.cjs`'s tap don't
  change. Splicing the worklet in disconnects only the compressor's edge to `pre`.
- `output` and `screens` cache per context (a `WeakMap`), not in one variable, so a test's
  `OfflineAudioContext` doesn't replace the page's stage. `exit` uses the piped node only for
  its own context.
- The call unit test's fake context (`call.test.mjs`) needs the new node kinds.

### The hard limit

`c` is the step as an amplitude (1 at **No limit**).

| Part | Does |
| --- | --- |
| Clamp (`pre`, `WaveShaper`, `post`) | Cuts each sample at `c`. It needs no loading, so it holds from the first sample, and stays as the last resort. A two-point curve is an exact clamp. A step sets both gains with `setValueAtTime` at one time. |
| Worklet | Below **No limit**, turns both ears down together before the clamp has to. At **No limit** it copies its input. |

The worklet measures the peak as the largest absolute sample of the two channels, one sample
frame at a time. Its target is `c` less 0.5 dB, so a steady tone ends under the clamp. Attack
is at once (`gain = target / peak`), release is 150 ms toward 1, and there's no lookahead, so
it adds no delay. `c` is a k-rate `AudioParam`, `ceiling`. When it rises, the gain goes back to
1, and the next loud sample sets it. When it falls, the gain is kept, so lowering a step never
makes a held-down sound louder, and attack takes it the rest of the way. A step applies within
half a cycle both ways. The node is explicit stereo. `process` always returns true, and writes
nothing where its input has no channels.

`audioContext()` calls `addModule` when it makes the clock, at every step (AC 25). The load and
the first `output(ctx)` can finish in either order, so each context notes both, and whichever
comes second splices the worklet in. Where the load fails, or a browser has no `audioWorklet`,
the clamp alone holds. On the node's `processorerror`, the compressor is connected to `pre`
again.

A headless probe (Chromium 159 and Firefox 159, offline renders) showed:

- The compressor adds 1.71 dB and 6 ms, as today. The new stage adds no samples of delay.
- A full-scale square wave at 500% leaves Chromium's compressor at +0.05 dBFS.
- With the clamp and worklet, a full-scale tone at 500% peaks 0.50 dB under the step, with no
  sample at the level. The clamp alone never passes it.
- Under the level, the stage differs from today by under 1e-7.
- `setTargetAtTime` calls chain without cancelling. With the constants below, screens are
  within 1 dB of -12 dB in 0.16 s, and back within 1 dB in 0.29 s.

The probe didn't run a live context or Firefox's piped element. Tasks 1 and 2 test those.

### Place

`voice-places.js` keeps, for each member ID, `auto` (a percent from -100 to 100) and `chosen`:
`undefined` (nothing known), `null` (**Auto**, no choice), or a percent. 0 is a chosen center.

| Call | Rule |
| --- | --- |
| `take(id)` | If it has no `auto`: the first of -60, 60, 0, -30, 30, -80, 80 that the fewest hold. |
| `choose(id, value)` | The slider (a percent) or **Auto** (`null`). |
| `known(id, stored)` | A card arrived. With `chosen` undefined, takes the stored place. Else returns `chosen` to be saved, so a move made first wins. |
| `drop(id)`, `keep(ids)` | A member left, or a welcome's roster. A welcome that didn't resume clears all. |
| `at(id)` | `chosen` if a number, else `auto`. |

- Each tick with **Spread voices** on, `room.js` calls `take` for every other member whose
  microphone is on, by ascending ID (join order), and sets each voice watcher's `place`. With
  it off, `place` is `null`.
- Saving is apart from volume. `setPlace(person, value)` writes it, and `set` keeps whatever
  place the entry has, so `choiceOf` and `savePrefs` don't change (AC 17). `has` ignores
  `place`: a stored place alone mustn't reset a volume changed before the card came.
- `place` joins the mic's `FIELDS`, and `valid` checks it as a number (it takes any other
  field for a boolean, so `read` would drop it). An entry with only a place survives `read`,
  and survives `set` when nothing else differs from the defaults.
- `watch.js` builds the place nodes only for a number: a one-channel explicit `GainNode` (the
  mono mix), a gain for each ear, and a `ChannelMergerNode`, then the compressor. With `null`
  the volume node goes straight there, as today.
- Ear gains: left `1 - max(0, p) / 100`, right `1 + min(0, p) / 100`.
- A new node takes its value at once, so a voice is placed from its first sample. A change
  uses `setTargetAtTime`, with a time constant of 10 ms for the slider and **Auto**, and 50 ms
  (a 0.2 s slide) when a card moved it.

### Ducking

`duck.js`: `hear(voices, now)`, `voices` being `[{id, loudness}]` of the friends' voices this
page plays (not muted, above 0%). For each, it keeps the loud ticks (-40 dBFS or more) that are
at least 40 ms apart. Three within 300 ms is talking. It returns true until 1 s after the last
talking tick. `room.js` passes the watchers' `loudness`, which is read before the volume, and
passes an empty list and resets while the switch is off.

`audio.duck(on)` keeps the wanted state, and `screens(ctx)` makes the bus at that state's gain
(0.251 or 1), so a screen that starts while a friend talks starts down. When the state changes
and the bus exists, its gain moves with `setTargetAtTime`: to 0.251 with 50 ms, or to 1 with
150 ms. `shutdown` calls `duck(false)`. The tick comes from `ticker.worker.js`, so it works
while the page is hidden.

### The controls

- **Ceiling:** a range from 0 to 4 with the step's word beside its name and in
  `aria-valuetext`, the two lines as its description, and **Test**.
- **Test:** a 440 Hz sine into `output(ctx)`. Its input peak is the step (at most -6 dBFS)
  less the compressor's 1.7 dB. A linear rise of 1 s, then 0.5 s held. Stopping goes through a
  second gain: 20 ms to 0, then the oscillator stops. A second press, the slider, and the
  dialog's `closed` stop it. A stop before `resumeAudio` resolves cancels the start. `done`
  runs when the tone ends, is stopped, or can't start, so the button never stays at **Stop the
  test**.
- **Place row:** **Left**, a range from -100 to 100 in steps of 10 with a middle mark drawn in
  CSS, and **Right**. It shows while **Spread voices** is on and the mic row exists. Its value
  isn't rewritten while focused and equal, and it stops click and pointer events, as
  `volume.js` does. **Auto** shows while `chosen` is a number. Pressing it focuses the slider.
  A focused control that's about to go is blurred, as `showOwnerButton` does.

## Protocol

None. No message, card field, or server limit changes.

## Privacy and storage

| Key | Holds | Cap |
| --- | --- | --- |
| `hywt.ceiling` | `quietest`, `quiet`, `medium`, `loud`, or `none`. Anything else reads as `none`. | One. |
| `hywt.people.v1` | Now also `mic.place`, an integer from -100 to 100 in tens. | 200 people, as now. |
| `hywt.settings.v1` | Now also the two switches. | One. |

Refused storage leaves each choice for the page load. Nothing is logged or sent.

## Limits

No new allowance. Place state is bounded by the room's members. Each voice adds four nodes, and
the page adds one screen bus and one ceiling stage. `loudness` runs once a tick for each voice.

## Tasks

In order. Each ends with lint, the unit tests, `HYWT_NO_TURN=1` e2e, and its docs, each run
with its own time limit. Watch a new test fail before the code is in, or with the bug put back.

1. **The stage.** The worklet, `audio.js`, `ceiling.js`.
   - `ceiling.test.mjs`: storage, unknown values, the `storage` event, refused storage, and
     the processor's `process` run in Node (target, linked ears, release, gain reset on a rise
     and kept on a fall, a pass-through at 1, no input channels, and a true return).
   - `sound-paths.test.mjs`: reads `web/js` and fails on a `.destination`, `new Audio`, or
     `createElement('audio')` outside a listed set (AC 2's guard).
   - `ceiling.test.cjs`, offline renders: AC 1 (also with the worklet not loaded), 3, 4, 5, 6.
     AC 3 runs with the load finished before `output(ctx)` and after it, and a
     `processorerror` sent to the node leaves the clamp holding.
2. **The ceiling's control and Test.** `settings-dialog.js`, `devices.js`, CSS.
   - `ceiling.test.cjs`, live pages, measured by an analyser on `stageEnd` (a `stagePeak`
     helper): AC 2 (streamed voice with `__hywtMediaNoCall`, call voice, screen sound, robot
     voice, chimes, speaker test, ceiling test), 7, 8, 9 (with `firefoxSpeakers`, and after a
     speaker change), 10, 11. Also **Test** stopped before the clock resumes plays nothing, and
     the button resets where no sound can start.
3. **Places.** `voice-places.js`, `person-prefs.js`, `settings.js`, `room.js`, `streams.js`,
   the engine, and the **Spread voices** switch.
   - `voice-places.test.mjs`: every row of the table, the order with eight voices, and card
     before and after a move.
   - `person-prefs.test.mjs`: a chosen 0 is kept, `null` removes, `set` keeps the place, `has`
     ignores it, and a place-only entry survives `read` and a `set` that puts the volume back
     to 100%.
   - `mix.test.cjs`: AC 12, 13, 14 (mic off and on, mute, a resume, joins and leaves), 15, 18.
4. **The slider and Auto.** `people.js`, CSS.
   - `mix.test.cjs`: AC 16 (both ways a voice arrives, and a fallback between them), 17 (also a
     move before the card, and a late card's slide), 26 for the row.
5. **Ducking.** `duck.js`, the bus, `room.js`, the switch.
   - `duck.test.mjs`: bunched ticks, two ticks, 300 ms, 0.5 s gaps, the 1 s hold, and two
     friends with one loud tick each.
   - `mix.test.cjs`: AC 19 to 24, and a screen that starts while a friend already talks starts
     down. The mic and screen tones need different frequencies, so `helpers.cjs` lets a test
     set the mic's, and the test reads the screen's alone.
6. **Everywhere.**
   - `mix.test.cjs`: AC 25 (WebSocket frames and data channel sends counted while each control
     changes, and no new request), 26, 27 (360x640 and 1440x900, room and full screen, the
     eleven themes, overlap by element boxes).
   - `evening.test.cjs`: both switches and the ceiling as moments, with dice of their own, so
     other moments stay as they were (AC 29).
   - `firefox.test.cjs`: the worklet loads, and an offline render holds the step.
   - Push, and look at the GitHub run (AC 28, 30).

## Criteria

| AC | Checked by |
| --- | --- |
| 1, 3, 4, 5, 6 | `ceiling.test.cjs`, offline. |
| 2 | `ceiling.test.cjs` live, and `sound-paths.test.mjs`. |
| 7 to 11 | `ceiling.test.cjs` live. 8 also `ceiling.test.mjs`. |
| 12 to 18 | `mix.test.cjs`, with `voice-places.test.mjs` and `person-prefs.test.mjs`. |
| 19 to 24 | `mix.test.cjs`, with `duck.test.mjs`. |
| 25, 26, 27 | `mix.test.cjs`. |
| 28 | The recorder in every e2e test, and no change under `server/`. |
| 29 | `evening.test.cjs`. |
| 30 | All suites, and GitHub. |

Person checks: P1 to P6 and P8 need headphones, speakers, and friends. P7 needs a real Firefox
and a phone. Add them to the orchestrator's `for-you.md` when the branch is done.

## Docs

| Doc | Change |
| --- | --- |
| [features](../../docs/features.md) | The three controls, the place row, and **Settings**. |
| [streaming](../../docs/streaming.md) | The path above and the hard limit. |
| [security](../../docs/security.md#what-the-browser-keeps) | The `hywt.ceiling` row, and places in `hywt.people.v1`. |
| [architecture](../../docs/architecture.md) | The new modules in the code map. |
| [testing](../../docs/testing.md) | The new test files, where it lists them. |
| `CLAUDE.md` | Every sound the page plays enters at `output(ctx)`, `screens(ctx)`, or `outlet`, so it goes through the ceiling. |
