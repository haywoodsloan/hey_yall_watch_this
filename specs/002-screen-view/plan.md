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
| Closing | The pop-out's `pagehide` (close, reload, or navigation) brings the screen back and calls `close()`. The upkeep tick also checks `closed`. The main page's `pagehide` and `view.close()` close them all. |
| Per-screen state | A map in `RoomView`, keyed by `streamKey`: `{zoom, popout}`. `renderStage` drops an entry when the screen is hidden or its key leaves `streams.remote('screen')`. |
| New watcher, same key | `renderStage` rebuilds the tile when `tile.watcher !== watcher`, into the same window, with the same zoom. Today it keeps the old tile, so this also fixes a rejoin as a new member. |
| Drawing | A pop-out runs its own `requestAnimationFrame` loop that calls `watcher.show()`. `streams.show()` (the main page's loop) skips popped-out watchers. |
| Updates while hidden | `popouts.tick()` runs from `upkeep` in `main.js` on every tick, hidden or not: name, status, badges, wait words, title, wake lock, and `closed`. |
| Away, per screen | `watch.js` keeps its visibility state (`shown`, `shownAt`, `hiddenAt`, `returnedAt`, and the `watchedFor` clock) in a "view". The page is one view, and each pop-out is another. `link.view` picks it (`null` is the page), set from `engine.tick`'s options, which come from `Watcher.view`. |
| Switching views | Popping out or back is no return. `link.climbedAt` is carried to the new view's clock, so a retry's `HELD_MS` stays right. |
| Focus | `focused` stays one value for all the windows. While a pop-out is open, a `blur` counts only if no `focus` follows within 200 ms (checked on the upkeep tick). With none open, it counts at once, as today. |
| Zoom math | `ui/zoom.js`, pure: state is `{level, x, y}`, the translation as a share of the frame, so it survives a resize, full screen, and the move. It is applied to the canvas as `element.style.transform`. At 100% the style is removed, so the page draws as today. |
| Zoom input | The canvas sits in a new `div.tile-view` that takes the wheel, pointer, gesture, and key events and is the focus stop (`role="application"`). `touch-action: none`. Your own tile gets none of it. |
| Zoom steps | A wheel notch is `exp(-delta × ln 1.2 / 100)`, with line deltas counted as 33 pixels. Ctrl+wheel with a delta under 50 (a pinch) is `exp(-delta × 0.01)`. A drag starts at 4 pixels and swallows the `click` and `dblclick` after it. |
| One pinch | Gesture events are ignored while two touch pointers are down. |
| Full layer | `tile.sized()` multiplies the drawn size by the zoom, and measures with its own window's size and `devicePixelRatio`. It runs on zoom, layout, and the pop-out's `resize`. |
| Rest | `ui/rest.js`: one rest timer for a window (`IDLE_MS`, `idle` class, and what keeps overlays). `Immersive` uses it for the room, in full screen or not. Each pop-out has one on its own window's timers. |
| What keeps overlays | The class `kept` on a tile: the mouse on an overlay, a drag, focus that the keyboard put there, or an open note. The toolbar or people panel being out keeps everything, as today. A zoom or pan key and a tap hold it for 2.5 s. |
| Touch | A tap with overlays hidden sets `kept` and swallows the click. A click with `detail === 0` (keyboard or screen reader) always acts. The `@media (hover: none)` rule changes from every bar to the tapped tile's bar. |
| Notes | `tip.js` uses its anchor's `ownerDocument` and window for its home, size, focus, and timers, and listens on each pop-out's document. |
| Chips | A `#stage-back` row, bottom left, holds the bring-back chips. `ui/chips.js`, pure: from the chip and tile boxes, how far each tile's bar (or **Reset zoom**) moves up and its name and badges move down. In full screen the bottom chips sit above `max(TOOLS_EDGE, toolbar height + 16)`. |
| Focus moves | `ui/chips.js` also picks where focus goes: **Pop out** or the picture, the next chip, then `#tool-full` (with `immersive.hold('tools')`). Read `activeElement` before removing anything. |
| Live region | In the tile's frame, so it moves with the tile. Says the level 500 ms after the last change. |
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

How to run it:

1. Make a throwaway patch, never committed: a button in `main.js` that opens `popout.html`,
   moves the first watched canvas there, draws it from the pop-out's
   `requestAnimationFrame`, and writes each second into the pop-out: pictures drawn, animation
   frames, both pages' `visibilityState`, and upkeep ticks. Also log the order of `blur` and
   `focus` when you click between the windows.
2. Run the real server locally. Share from a second browser (a moving window or video).
3. Watch in the installed Chrome, then Edge, then Firefox: headed, a fresh profile, and
   started by a plain script. Don't use Playwright to drive them: it turns background
   throttling off and reports every page visible.
4. Minimize the main window: CDP `Browser.setWindowBounds` `{windowState: 'minimized'}` over
   the debugging pipe (as `hidden.test.cjs` does) in Chrome and Edge, and Win32 `ShowWindow`
   from PowerShell in Firefox. Leave the pop-out uncovered for 3 minutes.
5. Screenshot the pop-out's place on the desktop twice, a few seconds apart.

It passes, in all three browsers, when all of these hold for the whole 3 minutes:

- the main page reports `hidden` and the pop-out `visible`,
- pictures drawn a second stay at 90% or more of the rate before minimizing,
- no gap between pictures is over 1 second, and
- the two screenshots differ (the screen really updates).

**If any browser fails, stop and ask**, with the numbers. No second stream, and nothing else
gets built. Report the results either way, then delete the patch.

### Build

| # | Task | Test first | Covers |
| --- | --- | --- | --- |
| 1 | `zoom.js` math | `zoom.test.mjs`: pointer anchor, 100% to 800%, clamp and center, sixty 1% steps, 3% snap, shape change | AC 1 to 3 |
| 2 | Views in `watch.js`, `Watcher.view`, and `options.view` | `views.test.mjs`: away and judged per view, a return per screen, focus moving between windows, the carried clock. Existing watch tests pass unchanged | AC 15, 19, 20 |
| 3 | `chips.js` and `stage-empty.js` | `chips.test.mjs` and `stage-empty.test.mjs` | AC 12, 13, 32 |
| 4 | Zoom on the stage: tile, input, level, **Reset zoom**, keys, live region, and full layer | `zoom.test.cjs` | AC 1 to 9, 30 |
| 5 | `rest.js`, overlays at rest, and touch | `rest.test.cjs`, and `full-screen.test.cjs` still passes | AC 26 to 30 |
| 6 | Pop-outs: open, move, chips, focus, close, rejoin, and blocked. Hook pop-up pages in `recorder.cjs` (`context.on('page')`) first | `popout.test.cjs` | AC 10 to 18, 22, 23, 25, 36 |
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
| 10, 11, 12, 13, 14 | `popout.test.cjs` (14 drops the viewer's place until it rejoins as new) |
| 15 | `views.test.mjs`; `popout.test.cjs` for the real `blur` and `focus` order |
| 16, 17, 18 | `popout.test.cjs` (18 kicks, leaves, hides, stops, and reloads) |
| 19, 20 | `popout.test.cjs`; `views.test.mjs`; task 0 and P1, P2 |
| 21, 22, 23 | `popout.test.cjs` (22 stubs `window.open` to return `null`) |
| 24 | `awake.test.mjs` with a fake window; `popout.test.cjs` with a stubbed `wakeLock` |
| 25 | `popout.test.cjs` with a touch context |
| 26, 27, 28, 29 | `rest.test.cjs` |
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
