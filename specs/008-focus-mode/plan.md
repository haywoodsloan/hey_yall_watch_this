# Focus mode: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

Focus is all in the page. `server/`, the protocol, `web/js/engine/`, and `popout.html` don't
change.

## Files

| File | Change |
| --- | --- |
| `web/js/focus.js` | New: the six choices (`hywt.focus`), other tabs, `focusMode`, `still(win)`, and `data-still` on the page. |
| `web/js/name-match.js` | New, pure: `namesYou(name, message)`. |
| `web/js/chimes.js` | `due` takes `quiet`. |
| `web/js/chat.js` | `onHeard` is handed the message. |
| `web/js/room.js` | `namesMe(message)`, quiet chimes, and `news(text)` for the quieted notices. |
| `web/js/main.js` | The opening message. |
| `web/js/marks-board.js` | `writers` says `point` as well as `line`. |
| `web/js/ui/marks-place.js` | `shownMarks(view, me, quiet)`. |
| `web/js/ui/marks-controls.js` | `noteWords(writers, quiet)`. |
| `web/js/ui/tiles.js` | Draws `shownMarks`, and asks `still`. |
| `web/js/ui/room-view.js` | Quiet previews, the note, and a redraw on a Focus change. |
| `web/js/ui/chat-view.js` | Quiet reading, the stop as the switch turns on, and `still`. |
| `web/js/ui/popouts.js` | Each window gets `data-still`, as it opens and on a change. |
| `web/js/ui/settings-dialog.js` | The section's switches, **All off**, and two new `addSwitch` options. |
| `web/index.html` | The Focus section, between Sound and Streaming. |
| `web/css/app.css` | The section's foot, and the motion rules. |

## Design

### The choices (`focus.js`)

Built as `comfort.js` is: `createFocus({storage, events, apply})`, so Node can test it.

- The value is `{chimes, notices, ripples, drawings, reading, motion}`, stored as JSON under
  `hywt.focus`. Only `true` is on. Anything else, garbled text included, reads as off.
- `set(name, on)`, `allOff()` (one write), `onChange(listener)`, and `value`. A `storage`
  event for the key, or a cleared storage, is read again. Storage that throws keeps the
  value in memory.
- `apply` toggles the `data-still` attribute on `<html>` to match `motion`.
- `still(win)` is `motion` or the window's `prefers-reduced-motion`. Script that asks about
  motion asks this.
- The export is `focusMode`. `focus` already means the keyboard's in several modules.

Nothing in it touches the room, so nothing is sent or logged.

It must import safely in Node, since `chat-view.test.mjs` imports `chat-view.js`: `apply` does
nothing without a document, and `focus.test.mjs` imports the real export.

### Your name (`name-match.js`)

- What the sender wrote: a poll's question and each choice (never `message.text`, which
  starts with the page's own "Poll: "), nothing for a picture, else `ttsCommand(text).body`.
  Each string is matched on its own.
- Both sides: NFC, each run of `\s` as one space, then `toLowerCase`.
- Two needles: the whole name, and the name with its ends stripped of `\p{P}`,
  `\p{Extended_Pictographic}`, `\p{Regional_Indicator}`, `\p{Emoji_Modifier}`, U+200D,
  U+FE0F, U+20E3, the tag characters, and spaces. The second counts only if a `\p{L}` or
  `\p{N}` remains. `\p{Emoji}` is not used, as it takes digits.
- A needle matches with no `[\p{L}\p{N}\p{M}]` right before or after it (a `u` regex with
  lookarounds, the needle escaped). `@` needs no rule of its own. U+FE0F and U+20E3 are marks,
  but are left out of the "right before" check, so "❤️Sam" names Sam. A real combining mark
  after the name still blocks a match. `name-match.test.mjs` covers both.

These Unicode classes are fine here: the check never reaches the server (spec "Your name in
chat").

`Room.namesMe(message)` is false for this person's own message (`chat.mine`), a note, and a
gap. Otherwise it calls `namesYou` with the roster's name for `me` now. History after a
reload never passes through `onMessage` or `onHeard`.

### Chimes

The check comes **before** the 2 s wait starts. `main.js`'s `onChime` is too late: `due`
has already noted the time, so a quieted chat sound would hold back the next one (AC 16).

- `Chimes.due(sound, key, now, quiet = false)`: after it has used up the `gone` entry, and
  before it writes `played`, `quiet` returns false.
- `Room.chimeFor(sound, key, on, named = false)` passes `focusMode.value.chimes && !named`.
  `ended` runs as today.
- `chat.onHeard(message)`: with `chatSound` on, `chimeFor('chat', '', true, namesMe(message))`.
- `main.js`'s `roomSounds` test stays, so Focus only takes away (AC 7).

A message sent again never reaches `onHeard`, so it stays silent.

### Notices

- `Room.news(text)` calls `onNotice` unless `notices` is on. Only these use it: joined, left,
  kicked by someone else, renamed, a raised hand, and the third branch of `handedOver`
  (between two other people). Every other notice keeps `onNotice`, so a new one gets
  through.
- `RoomView`'s chat `preview` returns false while `notices` is on and the message doesn't
  name you. `arrived` then counts it unread, and `#chat-said` still speaks for a poll or a
  picture, as it does now when no toast did.

### The opening message

In `main.js`'s join callback, after `view.greetMic()`, which makes it the last one: with any
choice on, `toast('Focus is on. You can change it in Settings.', false, JOIN_SHOWN_MS)`.
That callback runs for each join and reload, and never for a resume or a rejoin after a
lost place, which stay inside `Room`.

### Reading aloud

- `ChatView.announce` also returns while `reading` is on, unless `room.namesMe(message)`.
- `ChatView` listens to `focusMode`, and calls `hush()` only as `reading` goes from off to
  on, and only with something being read. A change to another switch must not stop a pressed
  reading, and `Speaker.stop` would also cut Settings' voice test.
- The speaker button doesn't ask Focus.

### Marks

- `shownMarks(view, me, {ripples, drawings})` drops other people's points with `ripples`,
  and their lines with `drawings`. Names go with them, as the layer draws names from what it
  is given. `marks.js` and the board hold everything, so turning a switch off shows what is
  still current at once.
- `Tile.markFrame` passes `marks.view(sharer)` through it. That one path covers the room,
  full screen, pop-outs, and your own preview. The crosshair is not part of it.
- **The note.** `writers()` returns only `line` today, which can't tell someone who only
  drew from someone who drew and pointed. It returns `{id, line, point}`, each true if that
  kind came within the time. `noteWords(writers, quiet)` drops a quieted kind from each,
  then drops the writers with nothing left, then picks its words. With **Drawings on
  screens** on, someone who only drew is not named, and the words are "pointing at".
- A note already under the pointer or the keyboard stays, as today.

### Motion

CSS:

```css
@media (prefers-reduced-motion: reduce) {
	*, *::before, *::after { transition: none !important; animation: none !important; }
}
:root[data-still] *, :root[data-still] *::before, :root[data-still] *::after {
	transition: none !important;
	animation: none !important;
}
```

CSS alone isn't enough. Three places ask in script, and each changes to `still(win)`:

| Where | Decides |
| --- | --- |
| `chat-view.js` `render` (about line 436) | A poll's countdown, and the stamp that redraws it. |
| `chat-view.js` `updatePolls` (about line 547) | The same, on an update. |
| `tiles.js` `markFrame` (about line 227) | Whether a line fades. It passes the tile's own window. |

**Pop-outs** are their own documents, so the attribute on the main page doesn't reach them.
`Popouts.ready` sets `data-still` on the window's `<html>`, and a `focusMode` listener sets
it again on every ready window. Setting a `data-` attribute is within the CSP rules.

`RoomView` also listens and calls `render()`, so a countdown changes step at once.

### The section

`index.html`, a `<section id="settings-section-focus" class="settings-section" role="group"
aria-labelledby="settings-focus">` holding, in order:

1. `<h3>` **Focus**.
2. `<p id="settings-focus-intro" class="settings-note">`: "Switch on what to quiet, only for
   you".
3. An empty `.settings-section` div that `addSwitch` fills.
4. A `.focus-foot` row, which wraps: "Your name in chat and problems still get through" and
   `<button type="button">` **All off**. Without `type`, it would submit and close the dialog.
5. A `.visually-hidden` `role="status"` line. **All off** writes "All Focus switches are
   off." there. It's emptied as the dialog opens and as any switch turns on, so a later
   press is said again.

`addSwitch` gains two options, and existing calls behave as before:

- `describes`: IDs that lead `aria-describedby`. The six Focus switches pass the intro.
- `quieted()`: while true, the switch shows "Focus is quieting this." in a `.switch-note`.

`refresh` now builds `aria-describedby`, and names a note or that line only while it has
words. A hidden element that is still referenced would still be read out.

- The six switches are `settings-focus-chimes`, `-notices`, `-ripples`, `-drawings`,
  `-reading`, and `-motion`. `-reading` is added only where `canSpeak()`.
- `quieted` goes on `settings-sounds` and `settings-chat-sound` (`chimes`), and on
  `settings-tts-play` (`reading`).
- Motion's note is a function: "Your computer already asks for this." while the media query
  matches, else empty. A `change` on the query, and `focusMode.onChange`, run
  `refreshSwitches`.
- The switches keep Settings' usual layout, switch first **(choice)**. The mockup draws them
  at the row's end.
- Only existing classes and theme variables, plus `.focus-foot` for layout. No colors. The
  global focus ring and the forced-color switch rules already cover the new controls.

## Privacy, security, and older pages

- `hywt.focus` is six booleans in `localStorage`, read only by this page. It gets its own
  key because `settings.js` rewrites its whole object, and an older tab would drop them.
- No message, request, log line, or report line. No server change, no new address, header,
  or dependency, and nothing that costs money.
- The name match runs on text this page has already opened. Nothing about a match is kept.
  The name is escaped before it goes into a regex, and message text is already bounded, so
  a hostile name can't make the match slow.
- An older page or tab behaves as before. It can't see anyone's Focus.

## Tasks

In order. Each starts with its tests where the code is pure, ends with
`npm run lint; npm run test:unit` and the browser files it touches passing, and is committed.

1. `focus.js` and `focus.test.mjs` (with `fake-storage.mjs`): defaults, garbled and non-`true`
   values, `allOff`, another tab, storage that throws, `apply`, and `still`.
2. `name-match.js` and `name-match.test.mjs`: every case of AC 14, plus a flag, a keycap, a
   digit at a name's end, an emoji-only name, a name with regex characters, and "Poll".
3. The section: markup, CSS, `addSwitch`'s options, **All off**, the overridden lines, and
   Motion's note. `focus.test.cjs` for AC 1, 3, 4, 5, and 25. The switches quiet nothing yet.
   `settings.test.cjs` lists every section title and `.switch-label` text, so the same commit
   updates it: **Focus** between **Sound** and **Streaming**, and the six labels between
   **Extra noise cancelling** and **Bandwidth saver**.
4. Chimes: `due`'s `quiet` (`chimes.test.mjs` first: a quieted sound starts no wait),
   `onHeard(message)` (`chat.test.mjs`), `namesMe`, and `chimeFor`. Browser tests for AC 6,
   7, 13, and 16.
5. Notices and the opening message: `news`, the preview, and `main.js`. AC 8, 9, and 11.
6. Reading: `announce` and the stop. AC 10, 12, 15, and 17.
7. Marks: `writers` (update `marks-board.test.mjs`), `shownMarks` (`marks-place.test.mjs`),
   `noteWords` (`marks-note.test.mjs`, new), the tiles, and the note. `focus-marks.test.cjs`
   for AC 18-22.
8. Motion: failing tests first for the pseudo-elements and the pop-out, then the CSS, the
   three script sites, pop-outs, and the redraw. AC 23 and 24.
9. The whole: AC 2, 26, and 27.
10. Docs, then every suite.

## Tests

Windows, with no coturn:

```powershell
.venv\Scripts\python -m pytest
.venv\Scripts\ruff check server infra; .venv\Scripts\ruff format --check server infra
npm run lint; npm run test:unit
$env:HYWT_NO_TURN = '1'; npm run test:e2e
```

GitHub runs the TURN and network tests.

The browser tests hear chimes by wrapping `OscillatorNode.start` (`sounds.test.cjs`), and
reading through the stand-in `speechSynthesis` (`tts.test.cjs`). "Nothing plays" is checked
next to a page without Focus that does play, or past `GAP_MS`, so that a wait alone can't
pass a test. Put each guard back out once to see its test fail.

| Test | Acceptance criteria |
| --- | --- |
| `focus.test.mjs` | 3 |
| `name-match.test.mjs` | 14 |
| `chimes.test.mjs` | 16 |
| `marks-note.test.mjs`, `marks-board.test.mjs` | 22 |
| `marks-place.test.mjs` | 18, 19 |
| `focus.test.cjs`: the section, by keyboard, in all eleven themes, more contrast, forced colors, and 360 pixels | 1, 3, 4, 5, 25 |
| `focus.test.cjs`: sounds, toasts, reading, names, and the opening message | 6-13, 15-17 |
| `focus.test.cjs`: a fresh page, sent frames (only `ping`) and CSP errors, and a page with all on beside one with none | 2, 26, 27 |
| `focus-marks.test.cjs`: stage, full screen, pop-out, own preview, kept lines, **Clear all**, and the note | 18-22 |
| `focus-marks.test.cjs`: computed `transition` and `animation`, `::after` included, a line's opacity, a poll's countdown, in the room and a pop-out, with the switch and with `emulateMedia` | 23, 24 |
| The existing suites, and the recorder in every file | 2 |

P 1-6 are the spec's person checks. Add them to the run's `for-you.md`.

## Docs

| File | What |
| --- | --- |
| `docs/features.md` | A Focus section, the Settings table's row, and a line in Room sounds, Marks, and Reading aloud that points to it. |
| `docs/security.md` | A `hywt.focus` row (`localStorage`, one) in [what the browser keeps](../../docs/security.md#what-the-browser-keeps). |
| `docs/architecture.md` | `focus.js` and `name-match.js` in the code map. |
| `docs/testing.md` | The two new browser files, if its suite list names files. |
| `CLAUDE.md` | A new sound, notice about other people, or motion goes through Focus, and a problem never does. Script asks `still`, not the media query. A quiet check comes before `Chimes.due` starts its wait. |
