# Screen view

You can zoom into a shared screen, move it into its own window, and watch it without buttons
and labels over it. All three happen on your page only. Nobody else sees or hears anything
about them.

Design source: [Screen view decisions](https://claude.ai/artifact/Lf1XkciZUnC61GkLGkr2xh).

| Mockup | Shows |
| --- | --- |
| [Zoomed, pointer moving](images/sv-1-zoom-pointer-moving.png) | Buttons, the name, and the zoom level. |
| [Zoomed, pointer still](images/sv-2-zoom-at-rest.png) | Only the picture. |
| [Popped out](images/sv-3-popped-out.png) | One screen in its own window. |
| [After pop out](images/sv-4-after-pop-out.png) | The other screens fill the space, with a button to bring it back. |

The mockups are simplified. The real tile bar has icon buttons and a volume slider, and the
real toolbar also has **Quality**, **Stream audio**, **See my screen**, and **Noise
cancelling**. Keep them. Where a mockup and this text differ, follow this text.

## Words used here

| Word | Means |
| --- | --- |
| Screen | A screen someone else shares, as you see it. Your own preview isn't one. |
| Overlays | What a tile draws over its picture: the name and status sign, badges, the zoom level, and the buttons. Also the stage's **Show** and bring-back chips. |
| At rest | The pointer hasn't moved for 2.5 seconds. |
| Pop-out | The window that holds one screen. |

## Zoom and pan

| Input | Does |
| --- | --- |
| Scroll wheel over the picture | Zooms toward the pointer, about 1.2 times a notch. |
| Trackpad pinch, or Ctrl+scroll, over the picture | The same, smoothly. The browser's page zoom doesn't change. |
| Trackpad pinch in Safari on a Mac, which sends `gesturestart` and `gesturechange`, not Ctrl+scroll | The same. The page doesn't zoom. |
| Two-finger pinch on a touch screen | Zooms around the point between the fingers. |
| Drag (mouse or one finger) while zoomed | Moves the picture. |
| `+` or `=`, and `-`, with the picture focused | Zooms around the center, 1.25 times a press. |
| Arrow keys, with the picture focused and zoomed | Moves a tenth of what's in view. |
| `0` with the picture focused, or **Reset zoom** | Back to 100%. |

- One pinch zooms once, even where a browser sends both gesture and pointer events.
- The range is 100% to 800%. 100% is the whole picture fitted in its frame. Zooming out to
  within 3% of 100% lands on 100%. Zooming in never snaps, however small the step.
- Each way, across and down, a picture larger than its frame covers it, and you can't drag
  an edge into view. One smaller (letterboxed, as in full screen or a pop-out) is centered.
- The keys work only without Ctrl, Alt, or Meta, so browser shortcuts stay the browser's.
- A zoom or pan key shows that tile's overlays for 2.5 seconds.
- While zoomed, the tile shows the level as a small whole percentage in its top right
  corner, after any badges. At 100% it shows none.
- While zoomed, the tile bar has a **Reset zoom** button with those words. In full screen,
  where tile bars are hidden, **Reset zoom** shows alone at the tile's bottom right, never
  lower than [the toolbar's place](#chips-and-tiles).
- If **Reset zoom** goes while it has the keyboard's focus, the focus moves to the picture.
- Each screen has its own zoom. It stays through full screen, popping out and back, a new
  layout, and a reconnect. It's forgotten when you hide the screen, the share stops, or you
  leave. Nothing stores it.
- If the picture changes shape (a shared window is resized), the level stays and the
  position is kept in bounds.
- A screen with no picture yet (**Connecting…**) doesn't zoom.
- A drag that moves more than a few pixels is not a click. It never starts or leaves full
  screen, and it never shows or hides the full-screen panels.
- A double click still enters or leaves full screen, at any zoom.
- The wheel over a tile's buttons, sliders, or notes, or over the people panel or chat,
  works as it does today.
- A zoomed screen asks for the full-quality picture when its drawn size times the zoom is
  larger than 960x540 device pixels. So a small tile gets sharp text when you zoom. This is
  the same request a large tile makes today, with the same effect on the room.

## Pop out

### Opening and closing

- Each screen's tile bar has a **Pop out** button (icon, named "Pop out Jordan's screen").
  It's there only with a pointer that can hover (`(hover: hover)`), so not on phones.
- It opens a normal browser window, not one that stays on top, and not picture-in-picture.
  You can put it on any monitor. You can have one for each screen.
- The window is titled "Jordan's screen · Hey Y'all Watch This". A rename updates it. It
  opens in the picture's shape, at least 480 pixels wide where the monitor allows.
- The picture moves. No new stream starts, the sharer's viewer count doesn't change, and no
  one hears a sound or sees a message.
- If the browser blocks the window, the screen stays where it is, and a toast says "Your
  browser blocked the window. Allow pop-ups for this site, then try again."

The screen comes back to the stage when you:

- close the window,
- reload it (the window then closes), or navigate it elsewhere (the server's
  `Cross-Origin-Opener-Policy: same-origin` can cut the page's hold on the window, so it may
  stay open),
- press **Bring back** in the window, or
- press its bring-back chip on the main page.

The window also closes when the share stops, you hide that screen from the people panel, or
you leave the room any way (including being kicked, a reload, or closing the main page). A
share that stopped leaves no chip, and starting again shows a normal tile. A reload never
reopens a window.

A sharer's dropped connection doesn't close the window. It keeps the last picture and says
**Reconnecting…**, as a tile does.

Nor does your own rejoin as a new member, which forgets every watch and builds them again
(`welcomed` in `room.js`, `stop` in `streams.js`). Pop-outs and zoom levels are kept by
sharer and stream kind, not by watch. Once the new welcome's list of streams is in, a
screen on it goes on in the same window with the new picture, and the others' windows close.

### On the main page

- The tile is gone, and the other screens fill the space. There's no placeholder.
- A small chip at the bottom left of the stage has a return icon and the sharer's name. Its
  accessible name is "Bring back Jordan's screen". The icon is drawn like the site's other
  icons, not typed as a character, so it takes the text color.
- Several chips sit in a row and wrap. A long name is cut short with an ellipsis. At 360
  pixels wide every chip can be reached.
- While any screen is popped out and no tile is left, the stage holds only the chips, with
  no words. Today's words would claim that nobody is sharing, or that you hid the only
  screen (`ui/stage-empty.js`). The **Show** chip still shows if you've also hidden screens.
- Toasts and dialogs stay on the main page. So does all sound, on the speakers you chose.
  The people panel's volume, mute, and badges work as before.

### Chips and tiles

Stage chips (bring-back, **Show**, and the sound chip) never cover a tile's words or
controls:

- A tile whose bar would meet a chip moves its bar (in full screen, **Reset zoom**) above
  the chips.
- A tile whose badges, zoom level, or name would meet a chip moves them below it.

In full screen, chips and **Reset zoom** always sit above the floating toolbar's place,
whether the toolbar is out or not. So they never move from under the pointer when it comes
(`TOOLS_EDGE` in `ui/immersive.js`), where a missed click could become a double click that
leaves full screen. That place follows the toolbar's height, which changes when it wraps.
The floating panels may cover other overlays, as they cover pictures today, until you send
them away.

### Focus

- After **Pop out**, the main page's focus is on the new chip.
- When a focused chip goes (the screen comes back by any route, the share stops, or you hide
  it), focus moves to the first of these that exists:
  1. that tile's **Pop out** button, or its picture where tile bars are hidden,
  2. the next chip,
  3. the toolbar's **Full screen** button (in full screen, the toolbar comes out for it).
- The same rule covers any other focused control this feature adds or removes with a tile.
- Focus never moves if it wasn't on what went.

### In the window

The window shows the picture, fitted, on the theme's `--bg`. It's a standards-mode document
(not a bare `about:blank`, which is in quirks mode) with its own language, theme, and copy
of the icon sprite, because an icon's `<use>` only finds symbols in its own document
(`ui/dom.js`). Over the picture, and hidden at rest:

- the name and status sign, and the badges with their notes (a note opens in the window
  whose badge you used),
- the zoom level, and
- a bar with volume, **Reset zoom** while zoomed, **Bring back**, and **Full screen**.

Zoom, pan, and the keys work there as on the stage. A double click or **Full screen** fills
that monitor, and Escape leaves. The window has no **Hide** button and no toasts. At 360
pixels wide the bar wraps, and every control stays reachable.

### Hidden and minimized windows

Today a page hidden for 10 seconds takes the small picture (`away` in `watch.js`), and its
pictures are drawn from the page's own animation frames, which stop when it's hidden. For a
popped-out screen, both follow the window that shows it.

| Main page | Pop-out | That screen |
| --- | --- | --- |
| Any | Visible | Plays at full rate and asks for what its window's size needs. |
| Any | Hidden or minimized for 10 seconds | Away: the small picture. |

- "Visible" is the pop-out's own `visibilityState`. The wait is still `AWAY_MS`.
- Screens not popped out follow the main page, as today.
- Away is decided per screen, not per page. A forwarded watch of a visible pop-out names its
  form as any watched screen does.
- Falling behind on a popped-out screen is judged while its window is visible. A screen is
  attended while the window showing it is visible and any of the page's windows has focus.
- The time a climb back to a better form has held (`watchedFor` in `watch.js`) also follows
  the screen's window: it counts while the screen's own window is visible.
- Moving focus between the page's own windows is neither leaving nor returning
  (`pageFocused` in `watch.js`). Nor is popping a screen out or bringing it back.
- Its picture size is measured with its own window's size and device pixel ratio. Resizing
  the window updates it.
- Its name, badges, status, and **Reconnecting…** stay current while the main page is
  hidden. Those updates come from the upkeep tick, and its hide timer is the window's own,
  never a timer on a hidden page.
- While a pop-out is visible, its window holds a screen wake lock, so the computer's screen
  stays on with the main page minimized. Leaving the room releases it.
- The connection report counts the screen as seen while its window is visible.

## Buttons hide at rest

- Overlays on every tile, your own preview included, fade out when the pointer is at rest,
  and return when it moves. This is in the room, in full screen, and in pop-outs, on each
  window by its own pointer. There's no button or setting for it.
- One timer of 2.5 seconds does this: the one full screen already has
  (`IDLE_MS` in `ui/immersive.js`). The room uses it too.
- As today, a tile's bar shows only for the tile under the pointer or holding keyboard focus.
  On touch, where every bar always shows today (`@media (hover: none)` in `app.css`), a tap
  shows that tile's bar.
- Overlays stay while:
  - the pointer is on an overlay, or a drag is under way (a volume slider included),
  - the keyboard's focus is in that tile or on that chip,
  - a note or menu from an overlay is open, or
  - in full screen, the toolbar or the people panel is out (as `wake` does today).
- Focus left by a mouse click or a tap doesn't keep them.
- On a touch screen, a tap shows them for 2.5 seconds. A tap on a hidden button only shows
  it. A drag or pinch doesn't count as a tap. In full screen a tap still shows and hides the
  panels as today.
- Hidden overlays stay in the page for screen readers and the Tab key.
- **Connecting…**, **Reconnecting…**, and **Click to turn sound on** never hide. With every
  screen popped out or hidden, the chips don't hide either.
- The pointer itself hides at rest only in full screen (as today) and over a pop-out.
- The toolbar, the top bar, and the people panel don't change.

## Your own preview

Your own tile has no zoom, no pan, no **Pop out**, no zoom level, and no focus stop on its
picture. The wheel over it does what it does today. Only the hiding at rest applies to it.

## Colors and contrast

- Everything new works in all eleven themes, with `prefers-contrast: more`, and with forced
  colors.
- Overlays keep Dark's colors over a picture, as today: the zoom level on the tile's dark
  backing, and **Reset zoom** and the chips in Dark's colors.
- A pop-out takes your theme, and follows a change while it's open.
- With forced colors, the zoom level, **Reset zoom**, and the chips have a visible edge.
- The focused picture and every new button have the two-color focus ring used over pictures,
  drawn so the frame's clipping doesn't hide it.
- Status signs in a pop-out have the same backing as on a tile.
- A pop-out uses the site's stylesheet. The content security policy and headers don't
  change: no inline script or style, and no `setAttribute('style')`.

## What doesn't change

- No server, protocol, or wire format change, so nothing to mirror, limit, or log. Older
  pages in the same room see only the picture requests they already understand.
- No share's encoder settings change because of this feature itself. A zoomed screen that
  asks for the full picture counts as a large tile does.
- Nothing new is stored in the browser.

## Edge cases

| Case | What happens |
| --- | --- |
| Two sharers have the same name | Their chips and windows read the same. Each still brings back its own screen. |
| A screen is popped out while its tile is full screen | Full screen ends, then the window opens. |
| The main page is full screen | Tile bars are hidden, so there's no **Pop out**. Open windows stay, and their chips hide at rest. |
| You also share your screen and capture a pop-out | It's captured like any window. |
| You resume your place or rejoin as a new member | Windows stay open for screens still shared. See [opening and closing](#opening-and-closing). |
| A sharer comes back as a new member | Their old share stopped, so its window closes and its zoom is forgotten. |
| The share is relayed, lowered, or converted | The same badges show in the window. |
| A phone, or a 360 pixel window | Zoom works by pinch, or by keys with a keyboard. No **Pop out** without hover. |

## Neurodivergent accessibility

- **Less to look at.** A still pointer leaves only the picture.
- **Predictable.** Controls always return to the same place, after the same wait, and never
  go from under the pointer or the keyboard.
- **No time pressure.** Nothing must be clicked before it fades. Any movement brings it back.
- **Easy to undo.** **Reset zoom** or `0`, and one click to bring a screen back.
- **Never lost.** The percentage says you're zoomed, and a chip says where a screen went.
- **Calm.** No new sound, no animation of the zoom or the move, and no toast except for a
  blocked window. With reduced motion, overlays appear and go without fading.
- **Motor and keyboard.** Dragging the whole picture needs no precision, and everything the
  pointer does has a key.
- **Screen readers.** The picture's focus stop has the `application` role, so arrows and
  other keys reach it, and the name "Jordan's screen, zoom with plus and minus". A polite
  live region in the window that shows the screen says the new zoom level once you stop
  changing it. A button activated by a key or a screen reader always acts, hidden or not.

## Docs

Update these in the same change: [features](../../docs/features.md) (the stage, badges, full
screen, staying awake, and the new behavior), [streaming](../../docs/streaming.md) (hidden
and away pages), [architecture](../../docs/architecture.md) (code map), and `CLAUDE.md` (the
rules on `AWAY_MS`, away is decided for each screen by the window that shows it, and on
"Staying awake", a visible pop-out holds a screen wake lock too). Correct the comments in
`awake.js`, which say nothing keeps the screen on for a hidden page.

## Out of scope

- Zoom or pop-out for your own preview.
- A window that stays on top, or picture-in-picture.
- Remembering windows, their places, or zoom levels.
- A button or setting that hides overlays or keeps them showing.
- Popping out on phones.
- Telling anyone what you zoomed or popped out.
- Zoom and pan buttons. This is a known limit (WCAG 2.5.1 and 2.5.7): without a keyboard,
  zooming on a phone needs a pinch, and panning needs a drag, with a finger or a mouse.
  **Reset zoom** is a single tap.

## Risk to settle first

A test showed that a live canvas moves into a blank pop-out under the site's content
security policy in Chromium, Firefox, and WebKit. Still unproven: that it keeps playing with
the main page minimized, which needs real windows. Show that in Chrome, Edge, and Firefox
before building the rest. If it can't, stop and ask. Don't replace it with a second stream.

## Acceptance criteria

### Zoom

1. Scrolling up over a screen zooms in, and the picture point under the pointer stays under
   it (within 2 pixels) until an edge limits it.
2. The level never goes below 100% or above 800%. No drag shows an empty edge along a side
   where the picture is larger than its frame, and a smaller side stays centered.
3. Sixty zoom-in steps of 1% each, from 100%, end well above 100% (about 180%). Zooming
   out to within 3% of 100% lands on 100%.
4. The percentage and **Reset zoom** show only while zoomed. **Reset zoom** and `0` return
   to 100%.
5. `+`, `-`, `0`, and the arrows work only with a screen's picture focused. Typing them in
   chat changes no zoom, and with Ctrl, Alt, or Meta they do nothing here. A zoom or pan
   key shows the tile's overlays for 2.5 seconds.
6. A drag neither toggles full screen nor shows the full-screen panels. A double click does
   what it did before.
7. Scrolling and dragging work in full screen and in a full-screen tile, and full screen
   stays on.
8. Ctrl+scroll over a screen changes its zoom and not the browser's.
9. A screen too small for the full picture gets it when zoomed past 960x540 device pixels,
   and goes back after **Reset zoom**.
10. Zoom is kept through pop-out, bring back, and a reconnect, and is 100% after hide and
   show.

### Pop out

11. **Pop out** opens one window per screen with the stated title, showing moving pictures,
    and the sharer's viewer count and the page's connections don't change.
12. The stage has no placeholder, and there's one named chip per popped-out screen. With one
    screen popped out and one hidden, the stage shows no words, only the chips.
13. When a focused chip goes, focus moves as under [Focus](#focus), both in the room and in
    full screen, and never lands on the page's body.
14. After a rejoin as a new member, a popped-out screen that is still shared plays on in the
    same window at the same zoom, and one that isn't has its window closed.
15. Moving focus between the main page and a pop-out starts no return (no climb, and no
    reset of the slow counts).
16. A pop-out is in standards mode, and its icons draw. A reloaded pop-out closes. One navigated
    elsewhere brings its screen back.
17. Closing the window, **Bring back**, and the chip each put the tile back, still playing.
18. The window closes when the share stops, the screen is hidden from the people panel, the
    viewer is kicked or leaves, and the main page reloads.
19. With the main page hidden for over 10 seconds and the pop-out visible, the pop-out keeps
    playing new pictures and still asks for the full layer, and other screens take the small
    one.
20. With the pop-out hidden for over 10 seconds, its screen asks as an away screen, whether
    or not the main page is visible. It asks as before when the window shows again.
21. A visible pop-out on a hidden page updates its **Reconnecting…** words, name, and badges,
    and hides its overlays 2.5 seconds after the pointer stops.
22. A blocked window leaves the tile in place and shows the toast.
23. Sound, volume, and mute are unchanged by popping out and bringing back.
24. A visible pop-out asks its window for a screen wake lock, and leaving releases it.
25. There's no **Pop out** where the pointer can't hover.

### At rest

26. After 2.5 seconds without movement, every tile's name, badges, bar, and percentage are
    invisible, and movement brings them back. In full screen they stay while the toolbar or
    people panel is out. The page has no second rest timer for tiles.
27. They stay while the pointer is on one, while keyboard focus is in the tile, and while a
    note is open. Focus left by a click doesn't keep them.
28. On touch, a first tap on hidden controls shows them and does nothing else.
29. **Connecting…**, **Click to turn sound on**, and the chips on an empty stage stay.

### Everywhere

30. Your own preview has no zoom, **Pop out**, or focus stop, and hides its overlays at rest.
31. Every new control is reachable by Tab with a visible focus ring in all eleven themes,
    with `prefers-contrast: more`, and with forced colors, on the stage and in a pop-out.
32. At 360 pixels wide and at 1440x900, in the room, in full screen, and in a pop-out, no
    new control is clipped or covers another. With bring-back and **Show** chips up, mute, the
    volume slider, badges, and the zoom level are all uncovered and clickable. In full
    screen, **Reset zoom** and the chips are above the toolbar's place, and don't move when
    the toolbar comes or goes.
33. Changing the theme changes open pop-outs at once.
34. No browser test page records a content security policy error, and the server, protocol,
    and storage keys are unchanged.
35. `evening.test.cjs`'s moments include zooming, popping a screen out, and bringing it back.
36. Pop-out windows in browser tests are held to `recorder.cjs`'s rules, as every page is.

## Checks only a person can do

1. On two monitors, pop out two screens, minimize the main window, and watch for several
   minutes. Pictures stay sharp and smooth, sound stays in step, and the screens stay on.
2. Cover a pop-out with another window, then uncover it. It recovers within a few seconds.
3. Zoom with a real trackpad and a real touch screen. It feels controllable. On a Mac, pinch
   in Safari too: the picture zooms and the page doesn't.
4. With a GPU, zoom into small text. It's readable at the full layer.
5. Check the window's look, its address strip, and its title in the taskbar in Chrome, Edge,
   and Firefox.
6. With a screen reader, pop out, zoom, and bring back. With VoiceOver and TalkBack, check
   that tap-shows-first doesn't stop a button from being activated.
