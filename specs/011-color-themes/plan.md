# Color themes: plan

Built from [spec.md](spec.md). Page only: no server code, no protocol change.

## Files

| File | Change |
| --- | --- |
| `web/js/theme.js` (new) | Classic script: reads, applies, and keeps the theme. |
| `web/js/ui/theme-picker.js` (new) | The radios' checked state, clicks, and keys. |
| `web/js/ui/settings-dialog.js` | Calls the picker once, from the constructor. |
| `web/index.html` | The script tag, the Appearance section, `data-theme="dark"` on `#stage-hidden` and `#stage-sound`, `sign-mark` on `.tool-sign`. |
| `web/css/app.css` | Palettes, mixes, replacements, readability fixes, media queries, picker. |
| `web/js/ui/tiles.js` | `data-theme="dark"` on `.tile-name`, `.tile-wait`, and `.tile-bar`. |
| `web/js/ui/status-badge.js`, `people.js`, `room-view.js` | Each sign gets its own `span.sign-mark`. |
| `eslint.config.js` | `sourceType: 'script'` for `web/js/theme.js`. |

`static.py`, `deploy.py`, `version.js`, and `limits.py` need nothing: `theme.js` is one more
static `.js` file under the headers and allowances that exist.

## Design

### `theme.js`

- In `head`, after the `color-scheme` and `theme-color` metas and before the stylesheet:
  `<script src="js/theme.js"></script>`. It's one IIFE.
- `BG = {id: bg}` for the eleven themes is also the list of valid ids (`Object.hasOwn`).
- `read()` returns a valid id, `dark` for anything else, and `null` where storage throws.
- `apply(id)` sets `document.documentElement.dataset.theme`, both metas, and dispatches a
  `hywt-theme` event on `window`. After load it also sets `data-theming` on the root, forces
  one style recalculation, and removes it, so nothing eases
  (`[data-theming] *, [data-theming] *::before, [data-theming] *::after {transition: none !important}`).
- At load: `apply(read() || 'dark')`.
- `storage` (key `hywt.theme`, or `null` for a clear) and `pageshow` with `persisted`:
  apply `read()` unless it's `null`.
- `window.hywtTheme = {get, set}`. `set` applies, then stores inside `try`.

### Picker

- Static markup between the You and Sound sections: `section.settings-section` with an
  `h3.settings-title` "Appearance", three `fieldset`s with a `legend` each, and in each
  choice `label.theme-choice[data-theme=id]` holding
  `input.visually-hidden[type=radio][name=theme][value=id]`, a dot, the name, and
  `#i-check` (`aria-hidden`). The legends don't use `.settings-title`.
- `.theme-picker` declares `--page-accent: var(--accent)` and `--page-edge: var(--control-border)`,
  so a label with its own palette still draws the page's border and ring. The ring is
  `.theme-choice:has(:focus-visible)`.
- `theme-picker.js`: when constructed it checks the radio for `hywtTheme.get()`, the applied id,
  since `theme.js` fired its first event before the module could listen. `change` calls `hywtTheme.set`; `keydown` prevents the default for Enter,
  and for an arrow key with `event.repeat`; `hywt-theme` checks the radio.
- Where `window.hywtTheme` is missing (the script failed), the section is hidden.
- The choices are a wrapping grid (`repeat(auto-fill, minmax(130px, 1fr))`), with no ellipsis.

### `app.css`

Three blocks at the top:

1. **Palettes.** One rule per theme. Dark's selector is
   `:root, [data-theme="dark"], .room.immersive .empty, .sign-mark, [data-theme="solarized-light"] #room-hands`;
   the others are `[data-theme="id"]`. Each holds the 14 colors (`control-border` is written
   as `--edge`), `--arrow` (the list arrow's data URL), and `color-scheme`. `:root` alone
   keeps `--relay`, radius, gap, font, and `--ring: 2px`. So Dark is written once, and the
   sign backing is Dark's `var(--note-bg)` with no extra literal.
2. **Derived.** `--control-border: var(--edge)` and every mix in the spec's table, on
   `:root, [data-theme]` plus Dark's other selectors.
3. **`prefers-contrast: more`.** The same selector list: `--muted` and `--soft` become
   `var(--text)`, `--border: var(--edge)`, `--control-border: var(--text)`, `--ring: 3px`,
   and the tile's three backings `.85`.

Then, rule by rule:

- Replace literals as the spec's two tables say. `select` takes `background-image: var(--arrow)`.
- `.icon-button` (translucent white, not in the spec) becomes `raised`, and `hover` on hover.
- `.tile-wait`: a centered pill (`top/left: 50%`, `translate(-50%, -50%)`,
  `white-space: nowrap`, `.62`) in place of `inset: 0`.
- `.tile-name`, `.tile-wait`, `.tile-bar`, `.tile-badge`: `#fff`. The volume figure's rule is
  today's `.tile .volume-value` (line 501), changed in place: a new rule earlier in the file
  would lose to it.
  They must set `color` themselves, since an inherited color is the page's.
- `.tile-bar`: `linear-gradient(transparent, rgba(0,0,0,.72) 22px)`, and its slider track is
  `var(--muted)`.
- `.tile-name span` (line 362) clips and ellipsizes, which would cut the backing where it
  reaches past its wrapper. The rule moves to the name's span and to a new
  `span.status-words` that `status-badge.js` puts after the mark for a custom status. The
  sign's wrapper gets no `overflow`. On a tile, a custom wrapper is
  `display: flex; gap: .3em; flex: 0 1 auto; min-width: 0` (today's `flex: none` would keep
  the words from being cut).
- `#room-hands` gets `white-space: pre`: it's `inline-flex`, so the space in "✋ 2" would
  collapse once the sign has its own span.
- `.topbar .button span:not(.unread)` also excludes `.sign-mark`, or the count loses its sign
  at 860 px.
- Focus: `:focus-visible` uses `var(--ring)`. `input[type="text"]:focus` and `select:focus`
  drop `outline: none` for the accent outline; `.chat-box:has(.chat-input:focus)` gets one.
  `.topic-form input[type="text"]` takes the muted border (line 272), which ties with the
  `:focus` rule and comes later, so it gets a `:focus` rule of its own for the accent border.
  `.tile-badges > :focus-visible`, `#stage-hidden:focus-visible`, and
  `#stage-sound:focus-visible` get `outline: var(--ring) solid #fff`, `outline-offset: 0`, and
  `box-shadow: 0 0 0 calc(var(--ring) * 2) #000`. With the global 2 px offset, the black would
  sit inside the white.
- **Signs.** `.sign-mark` gets the backing under `:root[data-theme="solarized-light"]`,
  `.tile`, and `forced-colors: active`. There, the backed marks, and only those, also get
  `forced-color-adjust: none` and `color: var(--text)` (Dark's): Chromium draws most sign
  emoji as flat shapes in the text color, which would be `#073642` on the backing in
  Solarized Light. An exempt mark keeps the system's colors. Exceptions: none
  on `.person > .status-sign.custom`, and none on `.tool.raised` above 520 px. At 520 px and
  narrower in Solarized Light, the mark stretches over the whole raised button and stays in
  flow, since it's the button's only content there: `padding: 10px 12px`, a 1 px border in
  Dark's accent, `margin: -11px -13px`, and Dark's inset ring. Everywhere else the backing's
  padding also has an equal negative margin, so a sign never changes a size. `#room-hands` in
  Solarized Light takes Dark's palette, so it fills whole.
- The hand-down **Raise hand** sign gets the backing too: the spec exempts only the hand-up
  button.
- **`forced-colors: active`.** Knob and slider thumb `CanvasText` (checked knob `Highlight`)
  with `forced-color-adjust: none`; a `CanvasText` border on the track; the chat thumb
  `CanvasText`; a 2 px `Highlight` border on pressed, raised, sharing, muted, marked, and
  chosen; a 1 px border on icon buttons and badges; `select {appearance: auto; background-image: none}`.
- The header comment no longer says "one dark theme".

## Protocol, privacy, and limits

- **Protocol:** none.
- **Privacy:** one `localStorage` key, `hywt.theme`, never sent and never logged. Only an id
  from `BG` reaches the DOM.
- **Limits:** one value. No new request, message, or socket beyond one static file.

## Tests

On Windows, without coturn:

```sh
npm run lint
npm run test:unit
HYWT_NO_TURN=1 npm run test:e2e
.venv/Scripts/python -m pytest
```

New:

- `tests/web/unit/theme.test.mjs`: runs `theme.js` in `node:vm` with a stub page and
  `fake-storage.mjs`.
- `tests/web/unit/theme-css.test.mjs`: parses `app.css` and the spec's tables.
- `tests/web/e2e/themes.test.cjs`: pages through `person`.
- `rgb()` in `helpers.cjs`: parses `rgb(...)` and `color(srgb ...)`.

Existing tests that break:

| Test | Why | Fix |
| --- | --- | --- |
| `settings.test.cjs:71` | Expects You, Sound, Streaming. | Add Appearance. |
| `signals-mixed.test.cjs:198-212` | The fill is now a `color-mix`, reported as `color(srgb …)`. | Convert with `rgb()` and compare with Dark's note-bg, `#262420`. |

Must keep passing, and are easy to break: `status.test.cjs:69` (the custom sign's
`textContent`), `room.test.cjs:264` (`.tile-name` text), `signals-mixed.test.cjs:187`
(`#room-hands` text) and its 360 px fit, `settings.test.cjs` "every list draws the page's own
arrow" and "on a short window".

### Criteria

| # | Test |
| --- | --- |
| 1 | e2e: lobby and room: section order, group names, eleven radios in order. |
| 2 | e2e: `colorScheme: 'light'`, nothing stored: Dark checked and Dark's values. |
| 3 | e2e: each theme: the 14 values on the root, and a button's and `.tool`'s color read in the same task as the click. |
| 4 | e2e: check mark, arrows, ring; `keyboard.down` twice on an arrow (the second is a trusted repeat) moves once, and twice on Tab moves twice; Enter. |
| 5 | e2e: hold `js/main.js` with `page.route`, reload with `waitUntil: 'commit'`, read `body`'s background. |
| 6 | unit: bad value, throwing storage. e2e: `localStorage` getter throws; page loads, a choice applies. |
| 7 | e2e: two pages in one context; save another setting in each. unit: `storage`, clear, `pageshow`. |
| 8 | e2e: two people; first wait until only `ping` frames have gone for 7 s (card and key messages retry 2 to 6 s around a join); after the click, only `ping` frames and no new request; the other's root is unchanged. |
| 9 | e2e: `securitypolicyviolation` listener. unit: `index.html` has no inline script or `style=`. |
| 10 | unit: every literal outside palettes and data URLs is in an allow list of (selector, literal). |
| 11 | unit: all contrast pairs; palettes, `BG`, and arrow colors equal the spec's table; the `var(--danger)` text selectors are exactly the three icon rules plus `.button.danger-quiet`, `.error`, and `.chat-count.over`, none of which sit on `raised` or `hover`. |
| 12 | e2e, Solarized Light: tile text and pills, Relayed, full screen and its empty words, and each sign's backing in rows, on tiles, on the button (wide and 360 px, where it's the same size hand up and down), and in the count. Tiles again in another theme, and all with `forcedColors: 'active'`, where Solarized Light also checks each backed mark's computed color (Dark's text) and each exempt mark's `forced-color-adjust: auto`. |
| 13 | e2e: each theme: arrow URL holds its `muted`, computed `color-scheme`, `theme-color`. |
| 14 | e2e: `contrast: 'more'`, on the body and on `.tile-bar`. |
| 15 | e2e: `forcedColors: 'active'`: knob differs from switch, track has a border, a slider screenshot has more than the background color, pressed and chosen borders differ from the rest. Thumb also in person check 1. |
| 16 | e2e: 640 by 360: `scrollWidth`, each radio and Done scrolled into view, no label overflows. |
| 17 | The whole suite. |
| 18 | Person: read the diff of the docs. |
| 19 | e2e: focus each by keyboard and read `outline`, `outline-offset` (0 for the two-tone ring), and `box-shadow`; the topic field's border is the accent. |

The spec's seven [person checks](spec.md#checks-only-a-person-can-do) stay as written.

## Tasks

Each starts with its failing test where there is one.

1. `theme.test.mjs`, then `theme.js`, its tag, and the ESLint entry. (6, 7)
2. `theme-css.test.mjs`, then the palettes and derived blocks. (11)
3. Replace the literals; fix `signals-mixed.test.cjs`. (3, 10, 13)
4. Over-picture parts, fields, and focus rings. (12, 19)
5. Sign marks and backings. (12)
6. Picker; fix `settings.test.cjs`. (1, 2, 4, 16)
7. High contrast and forced colors. (14, 15)
8. The rest of `themes.test.cjs`, then the whole suite, lint, and pytest. (5, 8, 9, 17)
9. Docs. (18)

## Docs

| File | Change |
| --- | --- |
| `docs/features.md` | Appearance row in the Settings table, a themes section, lines 63, 64, 102, and 125. |
| `docs/codecs.md` | Lines 156 and 159. |
| `docs/security.md` | The `hywt.theme` row. |
| `docs/architecture.md` | `theme.js` and `theme-picker.js` in the code map, lines 108 and 122. |
| `README.md` | Lines 40 and 127: "except the theme script". |
| `CLAUDE.md` | "Except the theme script" in the intro, and the color and emoji rule. |
