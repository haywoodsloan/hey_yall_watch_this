# Screen markup: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Files

| File | Change |
| --- | --- |
| `server/hywt/protocol.py` | `MAX_MARK_BOX_LENGTH = 2048`, `MARK_ERRORS = ("marks_too_fast",)`, `MARKS_BURST = 1048576`, `MARKS_PER_SECOND = 1536`. |
| `server/hywt/limits.py` | The `MARKS` kind, `Policy.marks` from those two, and the table in the docstring. |
| `server/hywt/rooms.py` | `_mark`, the welcome's `marks: True`, and the docstring. |
| `server/hywt/transport.py` | "marks %d" in the existing held-back sentence. |
| `web/js/net/protocol.js` | The four constants, and `ERROR_TEXT.marks_too_fast` ("Too many marks. Wait a moment."). |
| `web/js/crypto/keys.js` | `sealMark` and `openMark`: chat's box layout with the info `hywt-mark/1\|<room>\|<sender>`. |
| `web/js/marks-sync.js` | New, pure: replay, catching up, answering, screen asks, and the key check's timing. |
| `web/js/marks-board.js` | New, pure: each screen's marks, authorship, limits, clears, expiry, and colors. |
| `web/js/marks-send.js` | New, pure: the page's allowance, the rate caps, what waits, and resending. |
| `web/js/marks.js` | New: box formats, checking, sealing, opening, held boxes, the Marks choice (`hywt.marks`), and the API the UI calls. |
| `web/js/room-keys.js` | `ask()`, `onAnswer`, and no change for an identical answer (below). `settings.js` doesn't change. |
| `web/js/room.js` | Makes `Marks`, and passes it welcomes, roster and owner changes, `stream`, a new screen capture, `mark`, its error, keys, connection state, and ticks. |
| `web/js/ui/marks-place.js` | New, pure: picture shares to pixels and back, the crosshair, and label placement. |
| `web/js/ui/marks-layer.js` | New: the SVG and labels in a tile's frame. |
| `web/js/ui/marks-input.js` | New: pointer and key input on `.tile-view`. |
| `web/js/ui/marks-controls.js` | New: the bar's and corner's buttons, their focus moves, and the sharer's note. |
| `web/js/ui/tiles.js` | Layer, controls, `drawing` and `small` classes, a `.tile-view` for the own preview, the corner group, notices, and accessible names. |
| `web/js/ui/zoom.js` | `screen.draws()`: one pointer doesn't pan, and arrows don't either. |
| `web/js/ui/room-view.js` | `draw` per screen (with the own preview's `me` entry), the note, focus, and drawing each frame. |
| `web/js/ui/popouts.js` | Its frame loop draws marks, and each window's `focus` is watched. |
| `web/js/ui/immersive.js` | No panel for a press on a picture or a `drawing` tile, and no tap toggle on a `drawing` one. |
| `web/js/ui/rest.js`, `tip.js` | `.tile-marks` isn't an overlay; corner controls; a note with no content doesn't open. |
| `web/index.html` | Symbols (draw, keep, clear mine, clear all, marks), `#stage-bottom` around `#stage-back`, the note, and its live region. |
| `web/css/app.css` | Below. |

`web/js/engine/` doesn't change, `state.js` included: marks never touch the media wire or an
encoder. `popout.html` doesn't change.

## Protocol

| Message | Server rule |
| --- | --- |
| `mark {box, to?}` | `has_keys` with `to` optional, `box` a `safe_token` of at most 2,048, `to` a member ID. Else `invalid_message`. |
| Passed on | `{type: "mark", from, box}` to each present member but the sender, or to `to`. A `to` that is the sender, absent, or away gets nothing. Never held. |
| Charge | `len(encode(message)) + len(encode(passed)) * copies` from `MARKS`. Refused: `error marks_too_fast`, socket open. `receive` counts the same bytes in `SIGNALING` as today. |

The page computes the same charge with `JSON.stringify`. `test_protocol_drift.py` compares the
four constants and checks `MARK_ERRORS` have words. A new page on an old server never sees
`marks: true`. An old page ignores `mark`.

A box opens to JSON: `{n, top, k, ...}`, where `n` is the box's number and `top` the highest
member ID known. `s` is the sharer's ID.

| `k` | Fields |
| --- | --- |
| `point` | `s, c, m, clears, u, v` |
| `line` | `s, c, m, clears, keep, at, p, end` |
| `clear` | `s, upto` |
| `screen` | `on, clears` |
| `ask` | none |
| `state` | `c, screens: [[s, clearedUpTo, drawingNow]]` |

- `c` is an index into the 16 colors, `m` the mark's number, `at` the first point's index, and
  `end` is `open`, `done`, or `more`.
- `p` is base64url of little-endian 16-bit pairs. A JSON array of 200 points wouldn't fit
  2,048 characters.
- `more` means the sender's next line on that screen continues this one **(choice)**.

## Design

### The sync module

`marks-sync.js` holds no marks, keys, or sockets. Events go in, and `tick(now, facts)` returns
actions. `facts` is `{connected, keysReady, owner, share}`, `share` being the part of the
allowance left.

| In | Out |
| --- | --- |
| `welcomed({me, resumed, supported, members, screens})` | New member: an Ask once a key is held. Resumed: opens a key check, then `have` and `ask` when answered or after 2 s. |
| `keyAnswered(isNew)` | Nothing unless a check is open. Closes it. If it was open over 2 s and `isNew`, `have` and `ask` again. |
| `owner(id)` | A new owner while a check is open: `key` at once. If it's this page, no more asks. |
| `held(from, at)`, `gaveUp(from)` | Opens a key check 2 s after the first box that's still unopened. `ask` that sender after 15 s, once every 30 s. |
| `asked(from)` | `have to from`, at most one each 2 s, after 3 one each 30 s. One pending, never dropped. `lines: false` while `share < 1/4`. |
| `screen(sharer, on)`, `sharerSpoke(sharer, clears)`, `newerCount(sharer, clears)` | `ask to sharer` after 5 s without a word, every 5 s, at most 3 times. |
| `joined`, `left`, `away(id, away)` | A new member or one back from away: that member's answer count and screen asks start over. Box numbers reset only on `left`, so a box replayed after an absence still draws nothing (AC 39). |
| `refused(asks)` | A refused Ask isn't counted. |
| `accept(from, n, top)` | A boolean: `top >= me`, and `n` above the last from `from`. |

`supported: false` stops every mark action but not `key`, which mends chat on any server.

**The key check** stays open until the owner answers, so a lost request or answer (the owner
changed, or its dead socket isn't noticed yet) is asked again. An open check returns `key` at
once, again 6 s later, and after 3 asks that bring no new key every 60 s. Resume and held
boxes share that count and the last send's time, so bad boxes make at most 3 asks in 20 s. A
resume sends one `key` at once whatever the count and time say, and that ask still counts for
held boxes. A resumed owner's check sends no `key`: it waits up to 2 s for its stand-in's handover.

Held boxes are capped. A box pushed out counts as `gaveUp`, and the 2 s runs from the first
unopened box, so a flood can't keep the check from opening.

### A missed key

`RoomKeys.ask()` sends `key_request` unless this page is the owner. It never calls `repair` or
`rotate`. `received()` then does two new things, for every page:

1. It calls `onAnswer(isNew)` for any box it takes from the owner, and for a handover box that
   a resumed owner accepts. `isNew` means an ID it didn't hold.
2. It returns without `changed()` when the current ID, epoch, `kex`, and every secret match
   what it holds. Without this, each resume would raise `version`, make `keysFor` return
   `null` until the keys are derived again, and re-key every link for nothing.

An owner that just resumed hasn't taken its stand-in's secrets yet. So `room.js` holds a
`key_request` while `rosterAt` is set (`HANDOVER_MS`, 1 s) and answers after it, inside the
asker's 2 s. Without this, two pages back at once could give one of them older secrets
**(choice)**.

Timing against `keyTurn` and `sealKit`, for a sharer that resumes mid-share:

| When | What happens |
| --- | --- |
| Welcome | `key_request`. The share goes on sealing with the key it has. Viewers present open it: it's still listed, or lingers `LINGER_MS` (30 s) after they dropped it. Marks wait. |
| Answer, one or two changes missed | `current` and `since` move. On the next tick `keys()` passes `fresh`. `keyTurn.take`: the old key is still listed, so it seals 1.5 s more (`SWITCH_MS`), then the new one. |
| Answer, three or more missed | The old key is gone from the list, and the sharer's kit forgets it at once (no linger). `take` seals with the oldest listed, which every viewer was handed, then the newest after 1.5 s. |
| Watches of the resumed page | `kit.set`. Keys dropped from the list still open for 30 s. |
| Marks and chat | Sealed with `current` at once, as chat is today. No `keyTurn`: a box that arrives before its key waits for it. |
| No answer in 2 s | Marks send under the old key. A later answer sends them again. |

A changed password can't be answered (spec "A missed key"): the box doesn't open, `onAnswer`
never fires, and nothing changes.

### The board and sending

- The board keys marks by sharer ID, whether or not a tile shows. A mark draws only when the
  sharer says on and its `clears` equals the sharer's. Higher waits, lower goes.
- It remembers each sender's highest point number and cleared-up-to per screen, so a resent box
  never brings one back.
- `stream off` drops the screen's marks and the sharer's word. `stream` and `mark` messages,
  roster removals (`member_left`, and those a welcome brings), and new-member welcomes go
  through one queue in `marks.js`. So a box still opening can't bring back a screen that went
  off or a person who left.
- A removal drops that sender's held boxes. After a box opens, and before `accept` and the
  board, it's dropped unless its sender is still in the roster, in the membership the box
  arrived in. `chat.js` accepts departed senders on purpose (`gone`): marks don't copy that.
- `stream on` for this page's own screen, and a new screen capture, raise its count and send
  `screen`. A quick re-share may bring no `stream` message: the relay hands the channel to the
  new socket (`_restart`).
- Colors: `id % 16`, then the next one nobody is known to hold.
- `marks-send.js` builds a payload when it sends it, so a resend says the newest state and takes
  a new `n`. It holds the bucket, the caps (16 boxes, 5 line, and 5 point boxes a second, 20
  points a second), the half-left and whole-line rules, and the last 2 s of what went.

### Input

Marks code starts no timers. The 300 ms click wait, the 300 ms touch hold, fades, notices, and
the 30 s line limit are times checked by the window's frame and the upkeep tick. So nothing is
left in a window that closed.

At `pointerdown` a capture listener on the window notes what later handlers change: an open
`.tip`, `.menu`, or command list (`menu.js` closes on a document capture listener), the sound
clock's state, the bar's opacity (`rest.js` keeps the tile on the click), and the time.

| Sequence | Result |
| --- | --- |
| Down and up under 4 px | A `click`. It waits 300 ms, and a second click cancels it. |
| Down within 200 ms after the window's `focus`, or up to 50 ms before it | No point. Chromium's order isn't fixed. |
| Draw off, press leaves the view before 4 px, up outside | No click. The next `pointerdown` starts over. |
| Draw on, down on the picture | `setPointerCapture` at once, so leaving never loses the press. The line starts at 4 px. |
| Draw on, down on black | Nothing. |
| Touch, second finger within 300 ms | The unsent line is dropped. `zoom.js` pinches. |
| Touch, up within 300 ms | The whole line goes then. |
| Second finger later, `pointercancel`, `lostpointercapture`, or a move without the button | The line ends. |
| `moved()`, tile removed, Draw off, **Clear all**, connection lost | The line and any waiting click end. |
| Touch, Draw off, bar at opacity 0, or `immersive` | No point. |
| Touch, Draw on | `click` bubbles on: `room-view.js`'s `unlock` needs it to start Firefox's sound. `Immersive.tapped` ignores a target in `.tile.drawing`. |

`zoom.js` swallows the `click` after a drag only where `zoomInput` is attached, and the own
preview has none. So `marks-input.js` ignores the `click` after any drag of 4 px or more, and
a drag never points. Keys are on `.tile-view`, so the chat box
never sees them.

`immersive.js` notes a press that began on a `.tile-view` from its document `pointerdown` and
clears it on `pointerup`, `pointercancel`, or a move with no button. While that's set, or the
target is inside `.tile.drawing`, `point()` wants neither panel (keyboard-held ones stay). This
also fixes the zoomed drag (AC 50).

### Drawing and layout

- The layer is one `.tile-marks` wrapper around the SVG and the label box, over the picture
  and under `.tile-wait`, with `pointer-events: none` and `aria-hidden`. A label box beside
  the SVG would match `OVERLAY` and the rest rules. Each line is two paths, edge then color, in
  frame pixels, so the width stays 4 px at any zoom. Colors and places are set with
  `element.style` and SVG attributes. DOM, not canvas, so tests can read it.
- Exclude `.tile-marks` wherever `.tile-view` is excluded: `rest.js`'s `OVERLAY` and the three
  rest rules in `app.css`. Otherwise marks fade at rest.
- The layer is `data-theme="dark"`, so the edge and label text are `var(--bg)`, which is
  `#0e1014`. No new color literal in CSS. The 16 colors are a constant in `marks-board.js`.
- `ripple` is a CSS animation on a node kept by point number. The reduced-motion rule already
  stops it. Lines skip the fade there.
- `small` is set by script from the frame's size (room: 200 tall or less and under 320 wide;
  full screen: 200 tall or less), so the hidden buttons and Draw going off can't disagree.
- Words on the buttons: a `@container (min-width: 720px)` rule, in the bar and the corner.
- `.tile-corner` holds the mark buttons and **Reset zoom**, Draw at the far right. It takes
  `--corner-lift`, and wraps. `rest.js`'s `CONTROLS` names its children.
- `.tile.drawing .tile-bar` has `pointer-events: none`, its buttons and inputs `auto`.
- The note is a `.chip` in `#stage-bottom`, a column above the `#stage-back` row, so `clear()`
  moves tiles clear of it and chips can't cover each other. It doesn't join the rest rules.
- New controls join the two-color focus ring selector. `theme-css.test.mjs`'s `FIXED` key for
  that rule changes with it.
- `prefers-contrast: more`: a 2 px edge. Forced colors go in the block at the **end** of
  `app.css`: `.tile-marks` keeps `forced-color-adjust: none`, the corner and note get a
  `CanvasText` edge, and `[aria-pressed="true"]` a `Highlight` one.
- Tile nodes move between documents: read `activeElement`, `defaultView`, and size through
  `ownerDocument`. Focus falls back to the toolbar only for a tile in the main document.

## Privacy and limits

- The server sees who sends a box, when, its size, and `to`, a member ID, as for a card.
  Places, colors, names, and screens are inside the box.
- No new log line. `/healthz` gets `refused_marks`. Only the Marks choice is stored, under its own key,
  `hywt.marks`, as the theme is: `settings.js` rewrites all its values, so an older open tab
  would undo it. It's read as each share starts, and it's on if unset or storage is refused.
- `MARKS` is per visitor, inside `SIGNALING`. It joins `KINDS` in `limits.py` (else `refuse`
  has no counter for it), and the positional `UNLIMITED` takes one more `None`.
- Names reach the DOM only through `textContent`.

## Tasks

Each starts with its tests where the code is pure. Commit after each.

1. Server: constants, allowance, `_mark`, welcome flag, log sentence, and `protocol.js`.
   Tests first: `test_rooms.py`, `test_limits.py`, drift, and privacy.
2. `keys.js` mark boxes and `room-keys.js` (`ask`, `onAnswer`, identical answer), with
   `keys.test.mjs` and `room-keys.test.mjs`. Include an owner change with a `key_request` out
   (the new owner answers the repeat, and `onAnswer` fires) and a resumed owner's handover.
3. `marks-sync.js` with `marks-sync.test.mjs`: walk join, away, resume, rejoin, key change,
   refusal, screen off and on, and an older page. Include a lost request, a lost answer, and an
   owner change while the key check is open, a resume with the ask count spent, and a box
   replayed after its sender was away.
4. `marks-board.js` with `marks-board.test.mjs`.
5. `marks-send.js` with `marks-send.test.mjs`.
6. `marks.js` and `room.js` wiring, with `marks.test.mjs`: several pages on a fake server and
   clock with real crypto. Add `__hywtMediaNoMarks`. Include `member_left` while a box is
   opening, and while one is held: nothing of theirs stays (AC 30, 31).
7. `marks-place.js` and its test, then the layer, input, `zoom.js`, and tile buttons for
   others' screens. `marks.test.cjs`.
8. Own preview: **Clear all**, **Marks**, the `hywt.marks` key, the note, and **Show it**. The preview now has a
   `.tile-view`, so change `rest.test.cjs:65` and `zoom.test.cjs:149`, which assert none, to
   "no focus stop while Draw is off".
9. Full screen corner, `immersive.js` fix (failing test first), pop-outs, focus, small tiles,
   themes, forced colors. `marks-ui.test.cjs`.
10. Mixed rooms, resume, and refusal: `marks-room.test.cjs`. Add marks to `evening.test.cjs`'s
    `looks`, and `marks` to `helpers.cjs`'s `REFUSED`.
11. Docs, then every suite.

## Tests

Windows, with no coturn:

```powershell
.venv\Scripts\python -m pytest
.venv\Scripts\ruff check server infra; .venv\Scripts\ruff format --check server infra
npm run lint; npm run test:unit
$env:HYWT_NO_TURN = '1'; npm run test:e2e
```

GitHub runs the TURN and network tests. Known Windows failures on untouched code are in the
run's decisions file.

How the browser tests reach the hard parts: `routeWebSocket` drops, replays, refuses, or
injects messages (as `signals-mixed.test.cjs`'s `wire`, moved to `signals-room.cjs`); two
fingers go through CDP `Input.dispatchTouchEvent`; and encoder configurations are read by
wrapping `VideoEncoder.prototype.configure` through `page.on('worker')`. Put each fixed bug
back once to see its test fail.

| Test | Acceptance criteria |
| --- | --- |
| `test_rooms.py` | 35 (refusals, and the largest line's size with `marks.test.mjs`), 36 |
| `test_protocol_drift.py` | 41 |
| `test_privacy.py` | 40 |
| `marks-sync.test.mjs` | 53, 54, 61 |
| `marks-board.test.mjs` | 12, 15, 19, 22, 27, 56 |
| `marks-send.test.mjs` | 37, 38, 62 |
| `marks.test.mjs` | 30, 35, 39, 52, 57, 59, 60 |
| `marks.test.cjs` | 1-15, 18-22, 25, 26, 41 |
| `marks-ui.test.cjs` | 16, 17, 23, 24, 28, 42-48, 50, 51, 58 |
| `marks-room.test.cjs` | 29-34, 38, 40, 52, 54-57, 59, 63 |
| `evening.test.cjs`, and the recorder in every file | 49 |

Also covered: a drag on the own preview leaves no point, and stopping and sharing again at
once clears the old marks (`marks.test.cjs`).

P 1-6 are the spec's person checks. Add them to the run's `for-you.md`.

## Docs

| File | What |
| --- | --- |
| `docs/features.md` | A marks section, the tile bar, keys, and full screen. |
| `docs/protocol.md` | `mark`, `marks: true`, `marks_too_fast`, box contents, and catching up. |
| `docs/security.md` | Mark boxes, the key check, what the server knows, the `MARKS` row, and a `hywt.marks` row (`localStorage`, one) in [what the browser keeps](../../docs/security.md#what-the-browser-keeps). |
| `docs/testing.md` | `__hywtMediaNoMarks`. |
| `docs/architecture.md` | The new modules. |
| `CLAUDE.md` | Marks: boxes only; no marks timers; every mark message goes through `marks-send.js`; replay and catching up live in `marks-sync.js`; never `repair` for a missed key; `.tile-marks` is excluded where `.tile-view` is. |
