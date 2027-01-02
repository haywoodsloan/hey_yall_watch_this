# Color themes

Each person picks one of eleven themes in Settings. The whole interface follows it, and nobody
else sees the choice.

Design source: [Color themes decisions](https://claude.ai/artifact/529EfVoTtQN9fDKovpt8nP).
The mockups predate `room-signals`, so they have no **Raise hand** button or topic line.

![All eleven themes](images/00-sheet.png)

| Mockup | Shows |
| --- | --- |
| [Picker](images/12-picker.png) | Appearance in Settings. |
| [Everywhere](images/13-everywhere.png) | The quality menu, Settings, and the front page in three themes. |
| [Light theme](images/06-solarized-light.png) | Solarized Light close up. |

Where a mockup and this text differ, follow this text.

## Behavior

### Themes

| Group | Themes, in order | Ids |
| --- | --- | --- |
| Calm | Dark, Soft dark | `dark`, `soft-dark` |
| Editor | Monokai, Dracula, One Dark, Solarized Dark, Solarized Light | `monokai`, `dracula`, `one-dark`, `solarized-dark`, `solarized-light` |
| Colorful | Synthwave, Forest, Ocean, Sunset | `synthwave`, `forest`, `ocean`, `sunset` |

- Dark is what you see until you choose. The page doesn't follow the computer's light or dark
  preference.
- There are no custom colors.
- No text in the page or the docs says a theme suits a condition.

### Picker

- Settings has an **Appearance** section between **You** and **Sound**, in a room and on the
  front page.
- It holds one set of native radio buttons, one for each theme, under the headings **Calm**,
  **Editor**, and **Colorful**. Each group is a `fieldset` with a `legend`, or has an
  equivalent accessible name.
- Each choice shows its name on its own theme's background, with a dot of its accent color.
- The chosen one has a check mark and a 2 px border in the current accent color. The others
  have a border in the current control border color. A screen reader hears the name, group,
  and checked state, not the check mark.
- Tab reaches the set once, at the chosen theme. Arrow keys move and choose, as native radios
  do. The focused choice has the focus ring.
- A held arrow key moves once: the picker ignores repeated arrow-key `keydown`s
  (`event.repeat`), much as **Lower** does in `ui/hand-queue.js`. Other held keys, such as
  Tab, work as usual. Solarized Light sits between dark themes, so a held
  key would flash the page about 2.7 times a second.
- Enter on a radio keeps Settings open, as in the Name field. Without that, it submits the
  form, which closes the dialog.
- A theme applies the moment it's chosen. Nothing fades or slides, including the buttons that
  usually ease their colors (`transition` in `app.css`). There's no Save and no confirmation.
- Closing Settings keeps the theme. To undo, choose another.

### Memory

- The choice is kept in `localStorage` under its own key, `hywt.theme`, as one id from the
  table. It isn't part of `hywt.settings.v1`: an open tab rewrites that whole object from
  what it loaded, which would put an old theme back.
- Any other value means Dark. Only an id from the table ever reaches the page.
- Where the browser refuses storage, the choice works until the page is closed or reloaded.
- Other open tabs of the site follow at once (the `storage` event), including their picker.
- Nothing is sent anywhere. The theme isn't in a card, a message, a report, or a request.
- [What the browser keeps](../../docs/security.md#what-the-browser-keeps) gets a row:
  `hywt.theme` (`localStorage`), the color theme, one.

### Loading

- A chosen theme is in place before anything is drawn. The page never shows Dark first.
- The content security policy stays as it is (`SECURITY_HEADERS` in `static.py`), so the
  theme is read by a small script file of the site, loaded in `head` as a classic, blocking
  script before the stylesheet. No inline script or style, and no `setAttribute('style')`.
- That script also sets `<meta name="color-scheme">`: `light` for Solarized Light, `dark`
  for the rest. The `theme-color` meta follows the theme's `--bg`.
- Known limit: on a slow load, the first or a later one (files are served `no-cache`), the
  blank page can be dark for a moment before that script arrives. It's an empty canvas, not the Dark interface.

### What follows the theme

Everything the page draws: the front page, the room, the top bar, the topic line, the people
panel, **Waiting to speak**, chat and its command list, the toolbar and its menus, notes
(tips), badges in the people panel, toasts, all four dialogs, fields, lists and their arrows,
switches, sliders, scroll thumbs, and the browser's own parts (`color-scheme`).

These stay the same in every theme:

| What | Looks like |
| --- | --- |
| Labels and controls over a picture: the tile's name (with its status sign), waiting words, and bar | Dark backing, white text, and Dark's colors. |
| The frame behind a picture (`.tile-frame`) | `#05060a`. |
| **Show hidden screens** and **Click to turn sound on** chips | Dark's surface, solid, with Dark's colors. |
| The **Relayed** badge | `#c62828` with white. |
| Full screen's surround, and a full-screen tile | Black. Words on it, such as the empty stage's, use Dark's colors. |
| Shadows, the dimmed page behind a dialog, and fade masks | As today. |
| The favicon and the shared pictures | As today. |

The amber badges (H.264, Half rate, 720p) are solid, so they follow the theme's accent, on
tiles too.

Set Dark on the tile's name, waiting words, and bar only, never on the whole tile. A note
opened in a full-screen tile (`open` in `ui/tip.js` puts it inside that tile) uses the
page's theme, as every note does.

### Emoji signs

The page doesn't recolor an emoji (only forced colors does), and some mean something on their own: the status signs
(`STATUSES` in `status.js`: Away, Bathroom, Eating, Busy, and Noisy room), the custom
status's speech balloon, and the raised hand. One rule covers them all.

**A sign sits on a solid backing of Dark's `note-bg` (`#262420`):**

- everywhere in Solarized Light,
- on a tile, in every theme, because the name's backing is too thin over a white picture
  for Away and Busy, and
- with `forced-colors: active`, where the backing keeps its color
  (`forced-color-adjust: none`), because the system's background may be white. Chromium draws
  most of these emoji there as flat shapes in the text color, so a backed sign also takes
  Dark's `text`.

Elsewhere in the other ten themes, it sits on the theme's own fill.

The backing goes behind the sign, not behind words that follow it. These two are filled
whole: in Solarized Light, the toolbar button with the hand up at 520 px and narrower
(which shows only the sign), and the raised-hands count on **People** (`#room-hands`), with
Dark's text. Their ring and border take Dark's accent there (Solarized Light's is 2.52:1 on
this backing).

A sign needs no backing where words beside it say the same thing:

| Where | Words |
| --- | --- |
| The status list, open or closed | The status's name. |
| A custom status's own line in a People row | The message. |
| The toast "✋ Name raised a hand" (`room.js`) | The sentence. |
| The toolbar button with the hand up on a wider window, on its accent fill | **Lower hand**. |

Emoji in names, messages, statuses, and topics that people type are their content, like a
picture, and are left alone.

### Palettes

`--relay` (`#c62828`), radius, gap, and font don't change. `--control-border` is new.

| Theme | bg | surface | raised | hover | border | text | muted |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Dark | `#0e1014` | `#161920` | `#1e222b` | `#272c37` | `#2b303c` | `#e9ebf0` | `#99a2b3` |
| Soft dark | `#1c1d20` | `#222428` | `#292b30` | `#31343a` | `#383b41` | `#cfcdc7` | `#9f9e99` |
| Monokai | `#272822` | `#2d2e27` | `#383930` | `#44453b` | `#49483e` | `#f8f8f2` | `#b7b39e` |
| Dracula | `#21222c` | `#282a36` | `#343746` | `#3f4254` | `#44475a` | `#f8f8f2` | `#a9b1d6` |
| One Dark | `#21252b` | `#282c34` | `#31363f` | `#3a404b` | `#3e4451` | `#d7dae0` | `#a6adbb` |
| Solarized Dark | `#002b36` | `#073642` | `#0d4250` | `#134c5b` | `#1c5666` | `#eee8d5` | `#abb8b8` |
| Solarized Light | `#fdf6e3` | `#eee8d5` | `#f7f0da` | `#e6dfc8` | `#d3cbb1` | `#073642` | `#4f666d` |
| Synthwave | `#1a1030` | `#241744` | `#2f1f57` | `#3a286a` | `#4a3480` | `#f5edff` | `#b9a8e0` |
| Forest | `#0f1a14` | `#15231b` | `#1c2d23` | `#24392c` | `#2e4637` | `#e6efe6` | `#9db5a4` |
| Ocean | `#0a1622` | `#0f2030` | `#162b3f` | `#1d364d` | `#28465f` | `#e4f0f8` | `#94b3c8` |
| Sunset | `#1f1220` | `#2a182b` | `#372037` | `#442944` | `#553352` | `#fbeee8` | `#c9a7b6` |

| Theme | accent | accent-strong | accent-ink | on | danger | danger-bg | control-border |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Dark | `#ffb020` | `#ffc247` | `#1c1400` | `#3ddc84` | `#ff6b6b` | `#3a1c20` | `#6b6e77` |
| Soft dark | `#a9b6c6` | `#bac5d3` | `#1b2119` | `#93b89a` | `#d99a95` | `#33262a` | `#74767a` |
| Monokai | `#e6db74` | `#efe68c` | `#1b1e0d` | `#a6e22e` | `#ff6196` | `#4a1f2e` | `#85847e` |
| Dracula | `#c5a0fa` | `#caa9fa` | `#1e1433` | `#50fa7b` | `#ff6e6e` | `#44222a` | `#828490` |
| One Dark | `#69b3f0` | `#7cbef2` | `#0b1a2a` | `#98c379` | `#e8838b` | `#3f252a` | `#7e828a` |
| Solarized Dark | `#d0b35c` | `#dcc272` | `#1a1400` | `#b0bd59` | `#ff7b72` | `#3c2a30` | `#698f9a` |
| Solarized Light | `#1865a0` | `#145687` | `#ffffff` | `#526900` | `#b3261e` | `#f9dcd6` | `#878271` |
| Synthwave | `#ff7edb` | `#ff9ae3` | `#2a0a22` | `#36f9f6` | `#ff6b81` | `#481a33` | `#7d6da4` |
| Forest | `#e8a94a` | `#f2bb63` | `#241703` | `#6fd08c` | `#ff7a6b` | `#3b2019` | `#697a6f` |
| Ocean | `#33c7c0` | `#55d6d0` | `#03201f` | `#4fdc9a` | `#ff7d7d` | `#3a1e28` | `#62788a` |
| Sunset | `#ff8a5b` | `#ffa27a` | `#2b0d02` | `#8fd694` | `#ff6f91` | `#46182a` | `#856c82` |

Each palette is written once, in `app.css`. The only copies are the theme script's `bg`
values (for `theme-color`, which it sets before the stylesheet loads) and each theme's
`muted` inside its list arrow's data URL. A unit test compares both with the palettes.

A picker choice and the over-picture parts must be able to use
a theme other than the page's on one element. A mixed color declared only on `:root` doesn't
follow, so declare the mixes on every element that sets a theme.

### Mixed colors

Every other color is a mix of the palette, with `color-mix(in srgb, …)`. "a 14% b" means
14% of a and 86% of b. These replace every fixed color in `app.css` not listed under
[what follows the theme](#what-follows-the-theme).

| Name | Mix | Used for (today's fixed color) |
| --- | --- | --- |
| soft | text 80% muted | Chat text and tip text (`#c9cedb`). |
| on-bg | on 14% surface | Pressed buttons and checked switches (`#16301f`). |
| on-hover | on 20% surface | Their hover (`#1b3b27`). |
| on-border | on 40% surface | A pressed button's border (`#2f6b48`). A checked switch's border is `--on`. |
| on-text | on 40% text | A pressed button's text (`#a5f0c5`). |
| green | on 70% text | GPU marks and the noise level (`#7fcfa0`). |
| danger-border | danger 35% danger-bg | Danger, sharing, and muted buttons and bad toasts (`#5a2a30`). |
| danger-text | danger 45% text | Their text (`#ffb4b4`). |
| danger-hover | danger 10% danger-bg | Their hover (`#4a2228`). |
| note-bg | accent 7% surface | Notices, the topic line, the warning pill, the raised-hands count, and the narrow raised button (`#2a2210`, `#3a2e10`). |
| note-border | accent 35% surface | Notice borders (`#5c4a1d`, `#7a6226`). |
| note-text | accent 35% text | Notice and pill words, all sizes (`#ffd88a`, `#d9bd83`, `#ffe9bd`). |
| note-btn | accent 14% surface | A notice's button (`#3b3015`). |
| note-btn-hover | accent 20% surface | Its hover (`#4a3d1c`). |
| tip-hover | text 5% hover | A tip button's hover (`#323846`). |
| glow | accent 8% bg | The front page's glow (`#23201a`). |

Other replacements:

| Today | Becomes |
| --- | --- |
| Dim grays `#5f6878`, `#6c7586`, and `#7b8394` (placeholders, the front page's small print, settings headings and notes, menu and legend small lines) | `--muted` |
| `#3a4150` and `#4a5263` (slider track, chat scroll thumb, dividers) | `--control-border` |
| Borders of text fields, lists, the chat box, and unchecked switches (`--border`) | `--control-border`. The topic field's is `--muted`. |
| The list arrow's `#99a2b3` | The theme's `--muted` (one data URL per theme, which the policy's `img-src data:` allows). |
| The translucent `.chip` and full-screen panels | Solid `--surface`. |

Borders of buttons, cards, and panels keep `--border`. They're decoration: the words
identify the control.

### Readability fixes, today's Dark included

- The dim grays become `--muted` (they're 3.4:1 to 4.6:1 today).
- Fields, lists, and unchecked switches get a border you can see (3:1).
- Text fields, lists, and the chat box also show the 2 px accent focus ring. Today only the
  border color changes.
- The tile bar gets a solid backing of `rgba(0, 0, 0, .72)` behind its controls, with the
  fade above them only. Its buttons are solid Dark `raised` (`hover` on hover), its text is
  white, and its slider track is Dark `muted`.
- The waiting words (**Reconnecting…** is drawn over the last picture, which may be white) sit
  on a pill of `rgba(0, 0, 0, .62)` around the words, like the name's, not over the whole tile.
- On a tile, the waiting words, the name, and the "people watching" note in the bar
  (`.tile-badge`) are white. The note is muted gray on the fade today, hard to read over a
  white picture. The amber badges keep `accent-ink`.
- A control directly over a picture, such as a badge, has a two-tone focus ring: 2 px white
  with 2 px black around it. So do the **Show hidden screens** and **Click to turn sound
  on** chips, which can sit on the stage's own background (Dark's accent ring is 1.7:1 on
  Solarized Light's).
- Full-screen panels are solid, so their contrast doesn't depend on the picture.

### High contrast and forced colors

With `prefers-contrast: more`, the chosen theme stays. These overrides apply wherever a
theme is set, including the over-picture parts, not on `:root` alone:

- `--muted` and soft text become `--text`.
- `--border` takes the theme's own `control-border`, and `--control-border` becomes
  `--text`. Don't chain one `var()` to the other, or both end up as `--text`.
- The focus ring is 3 px.
- The tile's backings are at least `rgba(0, 0, 0, .85)`.

With `forced-colors: active`, the system's colors win, and:

- A switch's knob and on or off state, slider tracks and thumbs, and the chat scroll thumb
  stay visible.
- Pressed, raised, sharing, muted, and marked states stay distinct without their fill, for
  example with a `Highlight` border. The chosen theme keeps its check mark and gets a
  `Highlight` border.
- Icon buttons and badges keep a visible edge.
- Lists use the system's own arrow.
- Every focus ring is an `outline`, so it stays.

## Edge cases

| Case | Result |
| --- | --- |
| Nothing stored, cleared site data, or an unknown value | Dark. |
| Storage refused, as in some private windows | Dark at load. A choice lasts for this page. |
| The theme script fails to load | Dark, and the page works. |
| JavaScript off | Dark `noscript` message. |
| A choice made while sharing or watching | Only colors change. The share's encoder, its bytes, and the watch carry on. |
| Menus, tips, toasts, or dialogs open when another tab changes the theme | They change at once. |
| An arrow key held in the picker | One move. |
| A tab restored from the back/forward cache | It gets no `storage` event, so it reads the key again on `pageshow` when `persisted`. Where storage is refused, it keeps its current theme. |
| Full screen | Settings isn't reachable there, as today. The floating panels follow the theme, and the surround stays black. |
| A reload after a deployment, or a return to the front page | The theme stays. |
| An older page open in another tab | It can't overwrite the choice, which has its own key. |
| The site served by the room server and by the Static Web App | Two origins, so two choices. |

## Neurodivergent accessibility

- Nothing changes unless you change it. No automatic, scheduled, or room-driven theme.
- A change is instant, with no animation.
- The calm group comes first, and Dark stays the default.
- Names and groups make the list easy to scan. The choice is marked by a check and a border,
  never by color alone.
- One click or key press tries a theme, and one more goes back.
- The page's states stay readable without color: an icon, words, or a ring changes for Mic,
  noise cancelling, Stream audio, See my screen, and Raise hand, and a switch's knob moves.
  This matters because `on` is cyan or olive in some themes, not green.
- No theme is described as being for a condition. The evidence doesn't support that.

## Contrast

Computed with the WCAG 2.2 formula from the palettes and mixes above. Text needs 4.5:1 at
every size. Borders of fields and switches, knobs, icons, and focus rings need 3:1. The
figure is the lowest of the eleven themes.

| Pair (front on back) | Needs | Lowest |
| --- | --- | --- |
| text on bg, surface, raised, hover | 4.5 | 7.44 (One Dark) |
| text on note-bg, tip-hover, glow | 4.5 | 6.60 (One Dark) |
| soft on surface, raised | 4.5 | 7.93 (One Dark) |
| muted on bg, surface, raised, hover | 4.5 | 4.56 (Solarized Light) |
| muted on note-bg, glow | 4.5 | 4.52 (Solarized Light) |
| accent on bg, surface, raised, hover, note-bg | 4.5 | 4.58 (Solarized Light) |
| accent-strong on surface, raised | 4.5 | 5.93 (Dracula) |
| accent-ink on accent, accent-strong | 4.5 | 6.16 (Solarized Light) |
| on on surface, raised, hover | 4.5 | 4.64 (Solarized Dark) |
| on-text on on-bg, on-hover | 4.5 | 5.71 (One Dark) |
| green on surface, raised, hover, on-bg, on-hover | 4.5 | 4.95 (Solarized Light) |
| danger on bg, surface, danger-bg | 4.5 | 4.83 (Monokai) |
| danger (icon) on raised, hover | 3 | 3.43 (Monokai) |
| danger-text on surface, raised, danger-bg, danger-hover | 4.5 | 6.31 (One Dark) |
| note-text on note-bg, note-btn, note-btn-hover | 4.5 | 5.76 (One Dark) |
| accent (focus ring) on bg, surface, raised, hover, note-bg, danger-bg, on-bg, glow | 3 | 4.18 (Solarized Light) |
| control-border on bg, surface, raised, glow | 3 | 3.11 (Soft dark) |
| muted (topic field border) on note-bg | 3 | 4.52 (Solarized Light) |
| muted (knob off) on bg | 3 | 5.64 (Solarized Light) |
| on (knob and border on) on on-bg, surface | 3 | 4.22 (Solarized Light) |
| accent-strong (Send's icon) on hover | 3 | 4.99 (Dracula) |

Emoji signs have many colors, so their figures are measured: the median contrast of a
sign's solid pixels (at least half opaque), rendered in Chromium 159 on Windows 11 with
Segoe UI Emoji.

| Sign and background | Needs | Lowest |
| --- | --- | --- |
| Status signs on surface, raised (ten themes) | 3 | 3.43 (Busy, Solarized Dark) |
| Raised hand on raised, hover, note-bg (ten themes) | 3 | 5.89 |
| Any sign on the backing, Dark's note-bg | 3 | 4.85 (Busy) |
| Without the backing, in Solarized Light (why it's there) | 3 | 1.11 to 2.96: all fail |
| Without the backing, on a tile's name over a white picture | 3 | Away 2.11, Busy 1.94: fail |

Over a picture, the worst case is a white one:

| Pair | Needs | Result |
| --- | --- | --- |
| White on the backing of the tile's name and waiting words (`.62`) | 4.5 | 6.2 |
| White on the tile bar's backing (`.72`) | 4.5 | 9.2 |
| Dark `muted` slider track on that backing | 3 | 3.6 |
| Dark accent focus ring on that backing | 3 | 5.0 |
| Dark text, accent, and danger on Dark `raised` and `hover` | 4.5 | 5.0 or more |
| White on Relayed red | 4.5 | 5.6 |

### Pairs that fail

The palettes are copied as decided. One pair in them falls short:

| Pair | Theme and ratio | Effect |
| --- | --- | --- |
| danger on raised, as text | Monokai 4.12, Dracula 4.33, Solarized Dark 4.36 | None today: only icons draw `danger` on `raised` or `hover`, and they need 3:1. Never put `danger` text on either. Use `danger-text`. |

Exempt or unchanged, and below the figures above:

- Controls that are switched off or unavailable are dimmed (WCAG exempts inactive controls).
- An away person's avatar letter is dimmed. The name beside it says who.
- Send fades to 15% while chat text scrolls under it, until you point at it or focus it
  (an owner's decision in `app.css`).
- The signs listed as needing no backing under [emoji signs](#emoji-signs), where words say
  the same.

## Docs

| File | Change |
| --- | --- |
| `docs/features.md` | An Appearance row in the Settings table, and a short section on themes. Reword what a theme makes untrue: the "Amber" badges (lines 63 and 64), and "**Mic** is green while on and red while off" (line 125). "Everything remembered between visits is in `settings.js`" (line 102) now has an exception. |
| `docs/codecs.md` | The "amber" badges (lines 156 and 159) follow the theme's accent. |
| `docs/security.md` | The `hywt.theme` row. |
| `docs/architecture.md` | The new files in the code map. `settings.js` no longer holds everything remembered in `localStorage` (line 122). |
| `CLAUDE.md` | A rule: a new color comes from the palette or a mix, never a literal, and a new emoji sign gets the backing. "Plain ES modules" gains "except the theme script". |
| `docs/architecture.md`, `README.md` | "ES modules" (line 108, and lines 40 and 127) gains "except the theme script". |
| `web/css/app.css` | The header no longer says "one dark theme". |

## Out of scope

- Custom colors, or changes to the palettes.
- Following the computer's light or dark preference.
- Syncing across browsers or devices, per-room themes, or showing your theme to others.
- A themed favicon, fonts, spacing, or motion settings.
- Any change to the shared pictures, the server, or the protocol.

## Acceptance criteria

1. Settings, in a room and on the front page, has Appearance between You and Sound, with
   eleven native radios in the three named groups and the order above.
2. With nothing stored, Dark is checked and the page uses Dark's palette, also on a computer
   set to light.
3. Choosing each theme sets every palette value to the table's, at once, with no transition.
4. The chosen radio shows a check mark, and arrow keys choose and show a focus ring. A
   repeated arrow `keydown` chooses nothing, a held Tab still moves, and Enter leaves Settings
   open.
5. After a reload, the theme is in place while `js/main.js` is held back, so before any
   module runs: `body`'s background is the theme's `bg`.
6. An unknown stored value gives Dark. With `localStorage` throwing, the page loads, and a
   choice still applies.
7. A second tab follows a choice without a reload. Saving another setting in either tab
   keeps the theme.
8. Choosing a theme sends nothing: no WebSocket message and no request beyond the site's own
   files. Another person in the room sees no change.
9. Served with `SECURITY_HEADERS` unchanged, the page reports no policy violation, and
   `index.html` has no inline script or style.
10. `app.css` has no color literal outside the palettes and the fixed items in
    [what follows the theme](#what-follows-the-theme) and
    [readability fixes](#readability-fixes-todays-dark-included), the list arrows' data URLs,
    and the `.85` backing under [high contrast](#high-contrast-and-forced-colors).
11. A unit test reads the palettes and mixes from `app.css`, computes every pair in
    [contrast](#contrast) for all eleven themes, except the measured emoji figures, and every
    pair passes. It checks that the only rules drawing `danger` on `raised` or `hover` are
    for icons: `.icon-button.off`, `.people .icon-button.off`, and
    `.person-end .person-kick:hover`. It also compares the palettes, and their two copies,
    with this spec's table.
12. In Solarized Light: the tile's name, waiting words, and bar text are white, the name and
    the waiting words each on a `rgba(0, 0, 0, .62)` pill no wider than their words need, the Relayed badge is
    `#c62828`, full screen is black, and the empty stage's words in full screen are light.
    Each status sign, the custom balloon on a tile, and the raised hand have Dark's `note-bg`
    behind them (and with `forced-colors: active`, Dark's `text` as their color) wherever [emoji signs](#emoji-signs) says: in People rows, on tiles, on the
    toolbar button, and in the count on **People**. On a tile they have it in every theme,
    and with `forced-colors: active` everywhere.
13. In each theme, the lists' arrows are that theme's `muted`, `color-scheme` is `light` only
    for Solarized Light, and `theme-color` is its `bg`.
14. With `prefers-contrast: more` emulated, muted text computes to `--text`, `--border` and
    `--control-border` differ, and the focus ring is 3 px. The same holds on the tile bar,
    an over-picture part.
15. With `forced-colors: active` emulated, a switch's knob, a slider's track and thumb, a
    pressed toolbar button, and the chosen theme are all visible and distinct.
16. At a 640 by 360 viewport (200% zoom of 1280 by 720), Settings scrolls with no sideways
    scroll, every radio and Done are reachable, and no name is cut.
17. The existing tests pass, with these updated: `settings.test.cjs` (line 71, which expects
    exactly You, Sound, and Streaming) gains Appearance, and `signals-mixed.test.cjs` expects
    the new raised-hand fill. Chromium reports a `color-mix` as `color(srgb …)`, so tests convert
    colors before comparing them.
18. The docs in [docs](#docs) are updated, and no text says a theme is for a condition.
19. A focused text field, list, and chat box each show a 2 px outline in the accent color. A
    focused tile badge, **Show hidden screens**, and **Click to turn sound on** show the
    two-tone ring: 2 px white with 2 px black around it.

## Checks only a person can do

1. In Windows, turn on each contrast theme and use the front page, a room, and Settings.
2. At 200% zoom in a real window, check tiles, the tile bar, menus, and tips.
3. Over a bright, busy shared screen, hover and Tab through a tile's controls and badges.
4. In each theme, hover and Tab through the room, and say whether anything is hard to see.
   Check that Dark still feels like Dark.
5. In Solarized Light, open a list and check the browser's own dropdown.
6. On a Mac, iPhone, or Android phone, whose emoji fonts weren't measured, check the status
   signs and the raised hand in a few themes.
7. Ask neurodivergent people to try the themes and the picker.
