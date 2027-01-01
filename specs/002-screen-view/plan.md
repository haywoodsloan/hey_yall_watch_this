# Screen view: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Design

Everything is page code. Watches stay where they are, and only what draws and lays out a
screen changes.

| Piece | How |
| --- | --- |
| Pop-out document | A new static file, `web/popout.html`: a doctype, `lang`, the `color-scheme` and `theme-color` metas that `theme.js` needs, `js/theme.js`, and `css/app.css`. No module script. The opener drives it. A real file gives standards mode and a harmless reload. |
| What moves | The screen's own `ScreenTile` element (canvas, name, badges, wait words, and bar) is moved into the pop-out, and moved back. One tile, so nothing has two copies to keep current. Listeners survive the move. |
| Opening | `window.open('popout.html', '', 'popup,width=…,height=…')` inside the click. `null` shows the toast. The tile moves once the file has loaded. The opener also copies the sprite (`svg.sprite`) and `lang`, and sets the title. |
| Window size | The picture's shape. Width is the picture's, at least 480 and at most 60% of the monitor's. Height is capped by the monitor's, and the width shrinks with it. |
| Closing | The pop-out's `pagehide` (close, reload, or navigation) brings the screen back and calls `close()`. The opener keeps the window handle, and the upkeep tick checks `closed` and closes again a window that didn't. The main page's `pagehide` and `view.close()` close them all. |
| Per-screen state | A map in `RoomView`, keyed by `streamKey`: `{zoom, popout}`. `renderStage` drops an entry when the screen is hidden or its key leaves `streams.remote('screen')`. |
| New watcher, same key | `renderStage` rebuilds the tile when `tile.watcher !== watcher`, into the same window, with the same zoom, and puts focus back on the same control. |
| Rejoin | `welcomed()` in `room.js` calls `streams.stop()`, then `chat.begin()`, which renders, then `streams.reset()`. So that render sees no streams. `Room` sets a flag from `stop` to `reset`, and `renderStage` returns while it's set. The `onChange` at the end of `welcomed` reconciles. |
| Stage order | `renderStage` re-appends every tile when the order changes, which blurs focus inside them and can end a drag or a tile's full screen. It moves only a node that is out of place (`insertBefore`), so a screen coming back disturbs no other. |
| Drawing | A pop-out runs its own `requestAnimationFrame` loop that calls `watcher.show()`. `streams.show()` (the main page's loop) skips popped-out watchers. |
| Updates while hidden | `popouts.tick()` runs from `upkeep` in `main.js` on every tick, hidden or not: name, status, badges, wait words, title, wake lock, and `closed`. |
| Away, per screen | `watch.js` keeps its visibility state (`shown`, `shownAt`, `hiddenAt`, `returnedAt`, and the `watchedFor` clock) in a "view". The page is one view, and each pop-out is another. `link.view` picks it (`null` is the page), set from `engine.tick`'s options, which come from `Watcher.view`. |
| Switching views | Popping out or back is no return. `link.climbedAt` is carried to the new view's clock, so a retry's `HELD_MS` stays right. |
| Focus | `focused` stays one value for all the windows. From `window.open` until the pop-out has loaded or failed, and while one closes, a `blur` is held. While any pop-out is open, a `blur` is settled on an upkeep tick at least 200 ms later, by `document.hasFocus()` across the page's windows. With none, it counts at once, as today. |
| Zoom math | `ui/zoom.js`, pure: state is `{level, u, v}`, where `u, v` is the point of the picture at the frame's center, as a share of the picture. So it means the same in a fitted and a letterboxed frame. Drawing clamps a copy; only your input changes the stored point. It is applied to the canvas as `element.style.transform`. At 100% the style is removed, so the page draws as today. |
| Zoom input | The canvas sits in a new `div.tile-view` that takes the wheel, pointer, gesture, and key events and is the focus stop (`role="application"`). `touch-action: none`. Your own tile gets none of it. |
| Zoom steps | A wheel notch is `exp(-delta × ln 1.2 / 100)`, with line deltas counted as 33 pixels. Ctrl+wheel with a delta under 50 (a pinch) is `exp(-delta × 0.01)`. A drag starts at 4 pixels and swallows the `click` and `dblclick` after it. |
| One pinch | Gesture events are ignored while two touch pointers are down. |
| Full layer | `tile.sized()` multiplies the drawn size by the zoom, and measures with its own window's size and `devicePixelRatio`. It runs on zoom and layout. A popped-out tile isn't laid out, so the tick compares its picture's shape (a resized share, or the 16x9 placeholder of **Connecting…**), its window's size, and `devicePixelRatio`, and on a change applies the zoom and `sized()` again. |
| Rest | `ui/rest.js`: one rest timer for a window (`IDLE_MS`, `idle` class, and what keeps overlays). `Immersive` uses it for the room, in full screen or not. Each pop-out has one on its own window's timers. |
| What keeps overlays | The class `kept` on a tile: the mouse on an overlay, a drag, focus that the keyboard put there, or an open note. The toolbar or people panel being out keeps everything, as today. A zoom or pan key and a tap hold it for 2.5 s. |
| Touch | While overlays are hidden, the volume slider and the badges have `pointer-events: none`: a slider changes on press (`volume.js`), and a badge opens its note on `pointerenter` and focus (`tip.js`). A mouse moves before it presses, so it isn't affected. A tap with overlays hidden sets `kept`, and swallows the click only if it's on a control, so `Immersive.tapped` still gets a tap on the picture. A click with `detail === 0` (keyboard or screen reader) always acts. The `@media (hover: none)` rule changes from every bar to the tapped tile's bar. |
| Notes | `tip.js` uses its anchor's `ownerDocument` and window for its home, size, focus, and timers, and listens on each pop-out's document. |
| Chips | A `#stage-back` row, bottom left, holds the bring-back chips. `ui/chips.js`, pure: from the chip and tile boxes, how far each tile's bar (or **Reset zoom**) moves up and its name and badges move down. In full screen the bottom chips sit above `max(TOOLS_EDGE, toolbar height + 16)`. |
| Focus moves | `ui/chips.js` also picks where focus goes: **Pop out** or the picture, the next chip, then `#tool-full` (with `immersive.hold('tools')`). Read `activeElement` before removing anything. |
| Live region | In the tile's frame, so it moves with the tile. Says the level 500 ms after the last change, timed by the window that shows the tile. |
| Wake lock | `awake.js` gets a second holder for a window: asks while it's visible, retries on the tick every `RETRY_MS`, and releases on close. |

One trap: `Immersive`'s `OVERLAY` selector and the full-screen CSS treat every child of
`.tile-frame` except `canvas, video` as an overlay. Exclude `.tile-view` from all of them, or
the pointer on the picture is never at rest and the picture fades.

## Files

| File | Change |
| --- | --- |
| `web/popout.html` | New. |
| `web/js/ui/zoom.js`, `rest.js`, `chips.js`, `popouts.js` | New: zoom math and input; the rest timer; chip and focus rules; windows. |
| `web/js/engine/watch.js` | Views. `away`, `judged`, `attended`, and `watchedFor` take the link's view. |
| `web/js/engine/index.js` | `tick` takes `view`. |
| `web/js/streams.js` | `Watcher.view`, `show()` skips popped-out ones, and the journal's `seen` asks the screen's window. |
| `web/js/ui/tiles.js` | `.tile-view`, zoom level, **Reset zoom**, **Pop out**, **Bring back**, and `ownerDocument` for full screen and size. |
| `web/js/room.js` | The flag around a new member's `stop` and `reset`. |
| `web/js/ui/room-view.js`, `main.js` | Per-screen map, chips, ticks, and closing. |
| `web/js/ui/immersive.js`, `tip.js`, `volume.js`, `stage-empty.js` | Rest moves out; notes per document; `ownerDocument.activeElement`; no words while a screen is popped out. |
| `web/js/ui/lowered-badge.js`, `browser.js` | `openHevcStore` clicks its link in the badge's document. |
| `web/js/awake.js` | The window holder, and fix its comments. |
| `web/index.html` | `#stage-back` and two symbols (pop out and return). |
| `web/css/app.css` | Below. |

Styles: overlays use Dark's colors (`data-theme="dark"`) and the existing variables, so all
eleven themes and `prefers-contrast: more` follow. `theme-css.test.mjs` rejects a fixed color
the themes spec doesn't keep: reuse the over-a-picture ring rules. The picture's ring is drawn
inside the frame by `.tile-view`'s `::after`. Edges for the zoom level, **Reset zoom**, and
chips with forced colors go in the block at the **end** of `app.css`. Pop-out rules are
`.popout …`, with a wrapping bar. The pop-out loads `theme.js`, and the opener also passes
each `hywt-theme` on with `hywtTheme.set`, for a browser that refuses storage.

## Protocol, privacy, and limits

- No server, protocol, wire format, CSP, header, or storage key change. No encoder change.
- A sharer's name reaches the window title and the taskbar, on your computer only. It goes in
  as text, never in the URL. Nothing new is logged or stored.
- `popout.html` is one more static file, already counted by `REQUESTS` and `PAGE_BYTES`. The
  deploy copies all of `web/`, so it needs nothing.
- The room simulator doesn't change: a page still asks the same things when a screen is away.

## Tasks

Run with `HYWT_NO_TURN=1` (no coturn on Windows). Write each task's test first and see it
fail.

### 0. Spike: does a pop-out keep playing with the main page minimized?

How to run it, from a plain script:

1. Make a throwaway patch, never committed. Opened with a spike query, the page joins by
   itself, and once a screen is watched it opens `popout.html`, moves the canvas there, and
   draws it from the pop-out's `requestAnimationFrame`. Each second the upkeep tick writes
   into the pop-out's title: pictures drawn, the longest gap, both pages' `visibilityState`,
   and ticks. It also records the order of `blur` and `focus` between the windows. The patch
   can stop drawing on request (for step 3).
2. Run the real server locally. The sharer is a second browser the script starts, with a
   synthetic screen (as `fakeTabWithSound`) that draws a large running clock. Never a real
   screen picker.
3. Watch in the installed Chrome, then Edge, then Firefox: headed, each with a throwaway
   profile that allows pop-ups and autoplay, so `window.open` needs no click (Chrome and
   Edge: `--disable-popup-blocking --autoplay-policy=no-user-gesture-required`; Firefox:
   `dom.disable_open_during_load` false and `media.autoplay.default` 0 in `user.js`). Don't
   use Playwright to drive the watcher: it turns background throttling off and reports every
   page visible.
4. Capture only the pop-out's window, found among the windows of the processes the script
   started, with Win32 `PrintWindow` and `PW_RENDERFULLCONTENT`. No desktop screenshot.
5. Check the capture method first, with nothing minimized: two captures while drawing differ
   and aren't blank, and two with drawing stopped match. If not, the result is **unproven**,
   not a pass.
6. Minimize the main window: CDP `Browser.setWindowBounds` `{windowState: 'minimized'}` over
   the debugging pipe (as `hidden.test.cjs` does) in Chrome and Edge, and Win32 `ShowWindow`
   in Firefox. Leave the pop-out uncovered for 3 minutes, and capture it near the start, the
   middle, and the end.
7. Close what it started by process id (the whole tree), never by browser name.

It passes, in all three browsers, when all of these hold:

- the main page reports `hidden` and the pop-out `visible`,
- between captures, pictures drawn a second stay at 90% or more of the rate before
  minimizing, with no gap over 1 second, and
- each capture's clock matches the picture just drawn, within about 1 second.

Don't count `getImageData` as proof: it reads the canvas, not what reached the screen. The
counts alone don't either, since `present()` counts a picture before `draw()`, which
swallows errors.

**If any browser fails or is unproven, stop and ask**, with the numbers. No second stream, and
nothing else gets built. Report the results either way, then delete the patch.

#### Result, 2026-12-28: unproven in Chrome and Edge

The PC was locked for every run. Chrome and Edge then report each page `hidden`, minimized or
not, so unmodified they never open the pop-out. They were measured with
`--disable-features=CalculateNativeWinOcclusion`, which is not what a viewer runs. With it,
all three browsers met the pass rule. Firefox met it unmodified.

| Browser | Conditions | Pictures a second, before, then minimized for over 3 minutes | Longest gap while minimized |
| --- | --- | --- | --- |
| Firefox 162.0.2 | Unmodified | 30.0, then 29.4 to 29.8 | 495 ms |
| Chrome 159.0.8154.113 | Flag, locked PC | 29.5, then 29.6 to 29.9 | 100 ms |
| Edge 159.0.4402.78 | Flag, locked PC | 29.6, then 29.6 to 29.8 | 109 ms |

- In each run the main page reported `hidden` and the pop-out `visible`.
- The capture method passed its check: captures differed while drawing and matched with
  drawing stopped. Each capture's clock was within 1 s of the time it was taken.
- Minimizing was Win32 `ShowWindow` in all three, not CDP.
- A probe that also read the canvas back (`getImageData`) once a second crashed the Chrome
  and Edge renderer (`STATUS_INTEGER_DIVIDE_BY_ZERO`) about 106 s after the pop-out opened,
  minimized or not. Without the readback, the same run did not crash. The page never reads a
  watch's canvas back, but the browser tests do (`pictured` in `helpers.cjs`).

#### Result, 2027-01-01: Chrome and Edge pass

The gate set on 2026-12-28 is met: both ran again with the PC unlocked and no flag.

| Browser | Conditions | Pictures a second, before, then minimized for over 3 minutes | Longest gap while minimized |
| --- | --- | --- | --- |
| Chrome 159.0.8154.113 | Unmodified | 29.5, then 29.7 | 104 ms |
| Edge 159.0.4402.78 | Unmodified | 29.8, then 29.6 to 29.7 | 97 ms |

A window that another window covers counts as hidden too, so the first try, under another
browser's window, never opened the pop-out and showed nothing either way.

### Build

| # | Task | Test first | Covers |
| --- | --- | --- | --- |
| 1 | `zoom.js` math | `zoom.test.mjs`: pointer anchor, 100% to 800%, clamp and center, sixty 1% steps, 3% snap, shape change, and to a letterboxed frame and back | AC 1 to 3, 10 |
| 2 | Views in `watch.js`, `Watcher.view`, and `options.view` | `views.test.mjs`: away and judged per view, a return per screen, a held blur, focus moving between windows, the carried clock. Existing watch tests pass unchanged | AC 15, 19, 20 |
| 3 | `chips.js` and `stage-empty.js` | `chips.test.mjs` and `stage-empty.test.mjs` | AC 12, 13, 32 |
| 4 | Zoom on the stage: tile, input, level, **Reset zoom**, keys, live region, and full layer | `zoom.test.cjs` | AC 1 to 9, 30 |
| 5 | `rest.js`, overlays at rest, and touch | `rest.test.cjs`, and `full-screen.test.cjs` still passes | AC 26 to 30 |
| 6 | Pop-outs: open, move, chips, focus, close, rejoin, and blocked. First hook pop-up pages in `recorder.cjs` (`context.on('page')`) with its listeners only: `attach` can't run twice on a context, as `exposeFunction` throws | `popout.test.cjs`, including `popout.html` held back by `context.route`, focus on screen B while A comes back, and the chips on an empty stage | AC 10 to 18, 22, 23, 25, 29, 36 |
| 7 | Hidden windows: the tick, away, journal, and wake lock | `popout.test.cjs` and `awake.test.mjs` | AC 19 to 21, 24 |
| 8 | Themes, forced colors, contrast, and sizes | `themes.test.cjs` and `popout.test.cjs` | AC 31 to 34 |
| 9 | `evening.test.cjs` moments: zoom, pop out, and bring back | The moments themselves | AC 35 |
| 10 | Docs, then the whole run | `npm run lint`, `npm run test:unit`, `npm run test:e2e`, and pytest | All |

## Tests

New files: `tests/web/unit/{zoom,views,chips}.test.mjs` and
`tests/web/e2e/{zoom,rest,popout}.test.cjs`.

Playwright reports every page and pop-up visible and focused, and never throttles them. So
the tests override `document.hidden` on either page and send `visibilitychange`, and they
hold back the main page's `requestAnimationFrame` to prove a pop-out draws from its own.
Real throttling is task 0 and P1. Trackpad and touch feel are P3.

| AC | Proved by |
| --- | --- |
| 1, 2, 3 | `zoom.test.mjs`; `zoom.test.cjs` for the wheel and drag |
| 4, 5, 6, 7 | `zoom.test.cjs` (7 includes a full-screen tile) |
| 8 | `zoom.test.cjs`: Ctrl+wheel is `defaultPrevented` and the zoom changes; P3 |
| 9 | `zoom.test.cjs`: `watching().full` |
| 10, 11, 12, 13, 14 | `popout.test.cjs` (13 has focus on another screen while one comes back; 14 drops the viewer's place until it rejoins as new) |
| 15 | `views.test.mjs`; `popout.test.cjs` with a `blur` while `popout.html` is held back; task 0 for the real `blur` and `focus` order |
| 16, 17, 18 | `popout.test.cjs` (18 kicks, leaves, hides, stops, and reloads) |
| 19, 20 | `popout.test.cjs`; `views.test.mjs`; task 0 and P1, P2 |
| 21, 22, 23 | `popout.test.cjs` (22 stubs `window.open` to return `null`) |
| 24 | `awake.test.mjs` with a fake window; `popout.test.cjs` with a stubbed `wakeLock` |
| 25 | `popout.test.cjs` with a touch context |
| 26, 27, 28 | `rest.test.cjs` (28 taps the hidden slider and badges too) |
| 29 | `rest.test.cjs`; `popout.test.cjs` for the empty stage |
| 30 | `zoom.test.cjs` and `rest.test.cjs` |
| 31 | `themes.test.cjs`: every theme, forced colors, and more contrast, on both documents; P5 |
| 32 | `popout.test.cjs`: boxes and `elementFromPoint` at 360 and 1440 |
| 33 | `themes.test.cjs` |
| 34 | `recorder.cjs` on every page and pop-up; `git diff` shows no `server/` or storage change |
| 35 | `evening.test.cjs` |
| 36 | `recorder.cjs`'s hook, proved by a pop-up that logs an error on purpose |

Person checks P1 to P6 are the spec's, run after task 10. P4 needs a GPU, and P6 and part of
P3 need a Mac and a phone.

## Docs

| File | What changes |
| --- | --- |
| `docs/features.md` | The stage, badges, full screen, staying awake, and new sections for zoom, pop out, and overlays at rest. |
| `docs/streaming.md` | "Hidden and away pages": away is per screen. |
| `docs/architecture.md` | Code map: `popout.html` and the four new modules. |
| `docs/testing.md` | The new browser files, if it lists them, and how pop-ups are recorded. |
| `CLAUDE.md` | `AWAY_MS`: away is decided for each screen by the window that shows it. "Staying awake": a visible pop-out holds a screen wake lock. The `.tile-view` overlay trap. |
| `web/js/awake.js` | The comments that say nothing keeps the screen on for a hidden page. |

## Differences found in the build

- A window whose `popout.html` fails to load stays open with the browser's error page.
  `Cross-Origin-Opener-Policy: same-origin` cuts the opener off from it, so the page can't
  close it. The tile stays on the stage.
- Hidden badges and sliders have `pointer-events: none` only where there is a touch screen
  (`any-pointer: coarse`, or no hover). A mouse moves before it presses.
- The new moments in `evening.test.cjs` have dice of their own, so the fixed evenings play
  their other moments as before.
- A tile 200 pixels tall or less hides the bar's volume slider and figure, and **Reset zoom**
  reads **Reset**, so that the bar stays one row and clears the name even above a chip. A
  tile under 220 pixels wide wraps the bar instead, and under 150 its buttons are smaller.
- A zoomed tile under about 80 pixels wide, or a narrow one under about 130 tall, has no room
  for its bar and its zoom level both.
- A tile under about 125 pixels tall with a chip below it (several screens in a window around
  360 by 580) has no room for all three, and its lifted bar reaches its name.
