# Screen markup

Anyone in the room can point at a shared screen with a click, or draw on it. Everyone who
sees that screen in the site sees the marks in the same spot, with a name and a color for
each person. The person sharing can clear every mark or turn marks off.

Design source: [Screen markup decisions](https://claude.ai/artifact/8eQwjH878oWuHN9zbSmGhJ).
Its decisions are fixed. Where it was silent, the choice made here is marked **(choice)**.

| Mockup | Shows |
| --- | --- |
| [Point](images/sm-1-point.png) | A click shows a ripple and a name. |
| [Draw](images/sm-2-draw.png) | Lines with a name, and the buttons while **Draw** is on. |
| [Presenter preview](images/sm-3-presenter-preview.png) | The sharer's own tile, with **Clear all** and **Marks: on**. |
| [Preview off](images/sm-4-preview-off.png) | The note to a sharer who doesn't show their own screen. |

The mockups are simplified. Match their layout and behavior, not their pixels. The real tile
bar has icon buttons and a volume slider, and the real toolbar also has **Quality**, **Stream
audio**, **See my screen**, and **Noise cancelling**. Keep them. Where a mockup and this text
differ, follow this text.

## Words used here

| Word | Means |
| --- | --- |
| Mark | A point or a line on a shared screen. |
| Point | A ripple and a name where someone clicked. |
| Line | What one drag draws. |
| Kept line | A line started while its person's **Keep lines** was on. |
| Full screen | The room's own full screen, from the toolbar, where tile bars are hidden. A single tile's full screen (its own button, or a double click) keeps its bar and follows the rules for the room, on touch too. |
| Own preview | The tile of your own shared screen (**See my screen**). |
| Picture | A screen's picture itself, without any black beside it. |
| Overlays, at rest, pop-out | As in the [screen view spec](../002-screen-view/spec.md#words-used-here). |

## Where marks can be made

A screen takes marks once all of these are true:

- the server supports marks (it says so in its welcome),
- the sharer's page has said that marks are on for this screen, and
- the tile has a picture. **Connecting…** takes none, and **Reconnecting…** still does.

An older sharer's page never says so, so its screen takes no marks and shows no **Draw**.
Its person couldn't clear them or turn them off. **(choice)**

Marks work on other people's screens and on your own preview, in the room, in full screen,
and in a pop-out.

## Pointing

- A click on the picture points, with **Draw** on or off. The mouse, a pen, and a finger all
  count, but only the main button.
- A press that moves less than 4 pixels is a click (`DRAG_PX` in `ui/zoom.js`).
- The point waits 300 ms for a second click. If one comes, nothing is pointed at, and the
  double click enters or leaves full screen as today. **(choice)** Someone who
  double-clicks slower than that points once and still gets full screen.
- A point is a ring that spreads for 0.6 seconds, then stays still with the person's name
  beside it. It goes 3 seconds after it came. **(choice)** The ripple in the mockup is short,
  and the name needs time to be read.
- Each person has one point on a screen at a time. A new one replaces the old one.
- These clicks do what they do today and point at nothing: **(choice)**
  - one on the black beside a picture, or on an overlay,
  - one made while the page's sound waits for a click (**Click to turn sound on**),
  - one that closes an open note or menu, and
  - one whose press began within 200 ms of its window gaining focus, which only brings the
    window forward.

### On a touch screen

- With **Draw** off, the first tap shows the tile's overlays, as today. A tap while they show
  points. **(choice)** So reaching for a button never sends a ripple to everyone.
- In full screen with **Draw** off, a tap only shows or hides the panels, as today, and
  never points.
- With **Draw** on, each tap points and also shows that tile's overlays, so **Draw** can
  always be found again. In full screen it doesn't show or hide the panels.
- A tap on a hidden button only shows it, as today.

## Drawing

### The buttons

| Button | Where | Does |
| --- | --- | --- |
| **Draw** | Every screen that takes marks, and your own preview | Switches drag from moving the picture to drawing. Pressed while on. |
| **Keep lines** | Beside **Draw**, only while it's on | While pressed, lines you start stay until cleared. |
| **Clear mine** | Beside **Keep lines**, only while **Draw** is on | Removes all your marks from this screen, for everyone. |
| **Clear all** | Your own preview, while marks are on | Removes everyone's marks from your screen, for everyone. |
| **Marks: on** or **Marks: off** | Your own preview | Turns marks on or off for your screen. |

- They're in the tile's bar. **Draw** comes first in it, so it never moves. **Keep lines** and
  **Clear mine** come right after it.
- **Draw** belongs to one screen. It stays on through full screen, popping out and back, and
  a new layout. It goes off when you press it again, you hide the screen, the share stops,
  marks are turned off, or you leave or rejoin as a new member. **(choice)**
- **Keep lines** is one choice for all screens. It starts off, and nothing stores it.
  **(choice)** It counts when a line starts. Turning it off later doesn't make a kept line
  fade, and turning it on doesn't keep a line you've already drawn.

### Lines

- With **Draw** on, a drag that starts on the picture draws. Past the picture's edge, the
  line follows the edge. A line may pass under a tile's buttons.
- While **Draw** is on, the empty parts of the tile's bar let presses through to the picture,
  so its bottom strip can be marked too. Only the buttons and the slider take them.
  **(choice)**
- Others see a line grow while it's drawn, within about half a second.
- A line ends when you let go, a second finger lands, the browser cancels the press, you lose
  the connection, or 30 seconds pass without a new point.
- A line that isn't kept stays 5 seconds after it ends, then fades over half a second.
- A line holds 200 points, at least 10 seconds of drawing. A longer drag goes on as another
  line that starts where the last one stopped. Nobody sees the join. The pieces end together
  when the drag does, so they fade together.
- Zooming still works: the wheel and a pinch zoom, and two fingers move the picture. With a
  mouse, turn **Draw** off to drag the picture.
- A finger's line isn't sent for its first 300 ms. If a second finger lands in that time, the
  line is dropped and the touch is a pinch. **(choice)**
- Each person can have 100 lines and 2,000 points on a screen. Past either, their oldest
  line goes. **(choice)**

### With the keyboard

`D` with the picture focused turns **Draw** on or off. With **Draw** on, these keys work on
the focused picture: **(choice)**

| Key | Does |
| --- | --- |
| Arrow keys | Move a crosshair by 2% of what's in view, or 10% with Shift. |
| Enter | Points at the crosshair. |
| Space | Starts a line at the crosshair, and ends it. The arrows draw it. |
| `+`, `=`, `-`, and `0` | Zoom, as today. |

- The crosshair starts in the middle of what's in view. It shows only while the picture has
  the keyboard's focus and **Draw** is on. Nobody else sees it.
- While zoomed, moving the crosshair past the edge of the view moves the picture with it.
- A line drawn with the keys also ends when the picture loses focus or **Draw** goes off.
- The keys work only without Ctrl, Alt, or Meta. Holding Enter points once, and holding Space
  or `D` acts once.
- With **Draw** off, the keys do what they do today, and Enter and Space do nothing.
- Your own preview has a focus stop on its picture only while **Draw** is on. Zoom keys do
  nothing there. This is the one change to the screen view spec, which gave it none.

## How marks look

- Marks are drawn over the picture and under every overlay. They take no clicks.
- A mark's place is a share of the picture's width and height, so it's the same spot at any
  size, zoom, or window shape. Marks move with a zoomed picture and are cut off at the
  frame's edge.
- Marks stay where they were made. They don't follow a page that scrolls underneath or a
  window that's resized.
- A line is 4 pixels wide on the display at any zoom, with a dark edge (`#0e1014`) 1 pixel
  wide on each side, so it shows on light and dark pictures. On a tile 200 pixels tall or
  less, it's 3 pixels wide.
- Marks aren't overlays: they don't hide at rest. While **Draw** is on, the pointer over the
  picture is a crosshair, and it hides at rest wherever it does today.

### Names

- Each person has one name label on a screen for their lines, beside the rightmost point of
  their newest one, and one beside their point. Your own say "You". **(choice)**
- A label has dark text (`#0e1014`) on the person's color. It takes the person's current
  name, shows at most 160 pixels of it, and then ends in an ellipsis.
- A label stays inside the part of the picture in view, on the other side of its mark if it
  has to. It moves down rather than cover another label. If its mark is out of view, so is
  the label.

### Colors

Each person has one color, the same on every page and in every theme, like everything else
that lies over a picture. **(choice)** The 16 colors, in order:

`#ffb020`, `#3ddc84`, `#5cc8ff`, `#ff8fc7`, `#fff176`, `#b69cff`, `#ff8a65`, `#4de0d0`,
`#c6f06a`, `#f5b8ff`, `#8fb4ff`, `#ffd3a6`, `#a8f0c8`, `#ff9d9d`, `#d8d8e8`, `#d9b36c`

- Each has a contrast of at least 8:1 with `#0e1014`, its edge and its label's text.
- Your page picks your color with your first mark: the color at your member id modulo 16, or
  the next one that nobody in the room is known to hold. You keep it until you leave.
- If two people turn out to hold the same color, the one with the higher member id takes a
  free one from their next mark on.
- A room set up for more than 16 people reuses colors. Names always tell people apart.

## The person sharing

- Marks never appear on the real desktop, and they aren't part of the picture that's sent.
  No encoder setting or stream byte changes. If you share the window or monitor that shows
  this site, your viewers see the site's marks in the picture, like anything else in it.
- Your own preview shows marks, takes clicks and drawing, and has the buttons above.
- **Clear all** also ends lines being drawn. Their people's drags draw nothing more until
  the next press.
- **Marks: off** removes every mark and stops new ones, yours too. On your preview, **Draw**,
  **Keep lines**, **Clear mine**, and **Clear all** go until you turn marks on again.
- Marks start on. Your choice is remembered under its own `localStorage` key (`hywt.marks`),
  as the theme is, so an older open tab that rewrites Settings' values can't undo it. Each
  share reads it as it starts. **(choice)**

For viewers, turning marks off turns **Draw** off, and it stays in its place as an
unavailable button with a note: "Sam turned marks off." **(choice)** A click on the picture
does nothing. If your **Draw** was on, the tile's polite live region says the same words.

### With your own screen not shown

While **See my screen** is off and someone else marks your screen, a note shows at the
bottom center of the stage, as in the [mockup](images/sm-4-preview-off.png).

| Who | Words |
| --- | --- |
| One person | "Jordan is drawing on your screen" |
| Two | "Jordan and Priya are drawing on your screen" |
| More | "Jordan and 2 others are drawing on your screen" |
| Only points, no lines | "pointing at" in place of "drawing on" |

- It counts people whose last mark came within 10 seconds, and it goes when there are none.
  **(choice)** A kept line doesn't hold it up.
- **Show it** turns on **See my screen**. The preview shows the marks still there.
- It stays while the pointer is on it or its button has the keyboard's focus.
- It isn't a toast and makes no sound. It doesn't hide at rest, because it's news and not a
  control. In full screen it sits above the toolbar's place.
- It counts as a stage chip, so tile bars, names, and badges move clear of it, and it never
  covers another chip (`ui/chips.js`). At 360 pixels wide its words wrap.
- A polite live region says its words when it appears, at most once every 30 seconds.
- Someone sharing usually looks at another window, and then sees nothing. That's accepted.

## Full screen, small tiles, and pop-outs

- In full screen, where tile bars are hidden, a group at the tile's bottom right holds
  **Reset zoom** and the buttons that the tile's bar would have for marks. It follows **Reset
  zoom**'s rules: always above the toolbar's place, never moving when the toolbar comes or
  goes. **Draw** is at the far right, so it never moves. **Reset zoom** is on its left, and
  the others are left of that. At 360 pixels wide the group wraps.
- **Reset zoom** shows there as today. The mark buttons show only for the tile under the
  pointer, holding the keyboard's focus, or just tapped, as a bar does in the room.
- The buttons have an icon and words on a tile at least 720 pixels wide, and only an icon on
  a narrower one. Their accessible names and titles are always the full words. **(choice)**
- Two kinds of tile are too small for **Draw**, **Keep lines**, **Clear mine**, and **Clear
  all**: one in the room both 200 pixels tall or less and under 320 pixels wide, and one in
  full screen 200 pixels tall or less. Clicks still point there. In the room, your own
  preview keeps its **Marks** button at any size. **(choice)**
- If a tile becomes too small while **Draw** is on, **Draw** goes off.
- On a short tile of 320 pixels or more, the bar stays on one row. On your own preview, the
  count of people watching is cut short to make room.
- In a pop-out, the bar has the same buttons as in the room. Marks there are drawn, faded,
  and sent by the window's own frames and events or the upkeep tick, never by a timer of the
  main page, which may be hidden.

### The floating panels

In full screen, the toolbar and the people panel come when the pointer nears the bottom or the
right side (`ui/immersive.js`), and they'd cover the very spot being marked. So:

- While **Draw** is on for a tile, the pointer over that tile never brings a panel in, and one
  that's out goes as if the pointer had left it. To reach the panels, turn **Draw** off, move
  the pointer off that tile, or use the Tab key.
- While a press that began on any picture is under way, no panel comes, with **Draw** on or
  off and wherever the pointer goes. The screen view spec already promises this for a drag
  that moves a zoomed picture, but today's code calls the panels during one. This branch
  fixes that.
- With **Draw** off and nothing pressed, panels come as today. A click on a panel is the
  panel's and points at nothing.

## Focus

- **Draw** keeps the focus when it's pressed. So do **Keep lines**, **Clear mine**, **Clear
  all**, and **Marks**.
- If **Keep lines** or **Clear mine** goes while focused, the focus moves to **Draw**.
- If **Draw** or **Clear all** goes while focused, or your own preview's picture stops being
  a focus stop while focused, the focus moves to the first of these that shows:
  **Draw**, the **Marks** button, the tile's picture (where it's a focus stop), the tile's
  full-screen button, and the toolbar's **Full screen** button.
- When a whole tile goes, the screen view spec's rule applies. For your own preview, the
  focus moves to the toolbar's **See my screen**.
- After **Show it**, the focus moves to the preview's **Draw** button. If the note goes
  another way while its button is focused (the share stops), the focus moves to **See my
  screen**. In full screen, the toolbar comes out for it.
- Focus never moves if it wasn't on what went.

## How marks travel

Marks go over the signaling socket in a new message, `mark`, sealed like chat. The server
passes boxes it can't open.

| Message | Meaning |
| --- | --- |
| `mark {box, to?}`, from the page | A sealed box for everyone else present, or for one member (`to`). Base64url, at most 2,048 characters (`MAX_MARK_BOX_LENGTH`). |
| `mark {from, box}`, from the server | The same box, with who sent it. |
| `marks: true` in `welcome` | This server passes marks on. |
| `error {reason: 'marks_too_fast'}` | A box was refused. The member stays in the room. |

- The server doesn't send a mark back to its sender and doesn't hold any for a resume. A `to`
  that names nobody present, or the sender, is dropped without a word, as for a card.
- A box is sealed under the room's current secret with a key derived for marks alone, bound
  to the room and the sender's member id. So a chat box never opens as a mark, and nobody's
  mark opens as someone else's.
- A box under a secret the page doesn't hold yet waits up to 15 seconds for it, at most 32
  boxes, as in chat. Later boxes from the same sender wait behind it, so they stay in order.
- Each box has a number that rises with every box its sender sends. A page drops a box whose
  number isn't higher than the last from that sender, so a replayed one draws nothing.
- Each box also says the highest member id its sender has known in the room. A page drops a
  box that names a lower id than its own, because it was made before the page joined. Ids only
  rise, and the roster tells every sender about every newcomer, so a new box always passes.
  A page never has to wait for someone before their marks count.

### What a box says

| Kind | From | Says |
| --- | --- | --- |
| Point | Anyone | The screen, the color, the point's number, and the place. |
| Line | Anyone | The screen, the color, the line's number, whether it's kept, which point the first one here is, the points, and whether the line has ended or goes on in the next one. |
| Clear | Anyone | The sender's own marks on a screen go, up to a mark's number. |
| Screen | Its sharer | Whether marks are on, and how many times they've been cleared. |
| Ask | Anyone | Please send me what you have. |
| State | Anyone | The sender's color, and for each screen, the number of the last mark they cleared and of the line they're drawing now, if any. |

- A person's points and lines are numbered together, in the order they're started.
- Each coordinate is a whole number from 0 to 65535. A whole line of 200 points fits one box
  (about 1,600 characters).
- Points already held are skipped, and points that would leave a gap are ignored. So a line
  sent again whole changes nothing.
- **Clear all**, **Marks: off**, and each `stream` message that says the sharer's screen is on
  raise the sharer's count of clears. Every point and line carries the count its sender last
  heard, and one with an older count is dropped. So a line that crosses with a **Clear all**
  disappears everywhere. One with a newer count waits, unseen, for the sharer's word.
- Only a sharer's own box says anything about their screen. Only a person's own box adds or
  clears their marks. Anything else is ignored.
- A page checks everything it opens: types, ranges, and the limits on lines and points. It
  ignores what doesn't fit, and any kind it doesn't know. Marks for a screen it hasn't heard
  the sharer's word on wait, unseen, within the same limits.

### Catching up

A page sends **what it has** in this order: a State box, its screen's state if it shares one,
then its kept and unfinished lines, whole. Points and lines that have ended and aren't kept
aren't sent. A page with no color and no share has nothing to send.

| When | A page sends |
| --- | --- |
| It joins, or rejoins as a new member, once it holds any room key | An Ask to everyone. |
| It resumes its place, once the [key check](#a-missed-key) is done | What it has, then an Ask, to everyone. |
| A key check brings it a key it didn't hold | The same again. |
| It gets an Ask | What it has, to the asker alone. |
| It shares a screen (a new one too), and **Marks** changes, **Clear all** is pressed, or the server says its screen is on | Its screen's state, to everyone. |
| A box waited 15 seconds and still couldn't be opened | An Ask to its sender, at most once every 30 seconds. |
| A screen has been on for 5 seconds with no word from its sharer, or a mark on it carries a newer count than the sharer's last word | An Ask to that sharer, again every 5 seconds, at most 3 times. The count starts over when the sharer comes back from away, the screen comes on, or this page gets a welcome. |

What a page gets adds to what it holds:

- A State box removes the sender's marks up to the last one cleared, and ends any unfinished
  line but the one being drawn now and the pieces before it in the same drag. A point,
  or a line that has ended, otherwise stays its full time.
- Lines already held change nothing. Past the limits, the lowest numbers go.

So each way to miss something has its own cure:

| What happened | What puts it right |
| --- | --- |
| Someone was away when a page joined | They send everyone what they have when they resume. |
| A page's connection dropped, whether or not the server noticed | Its Ask gets what it missed, and what it sends covers what others missed. |
| A place was lost, and the page rejoined as a new member | Its old marks go with the old id. It asks as a newcomer. |
| The room's keys changed while someone was away | [A key check](#a-missed-key). |
| A box was refused | It's [sent again](#limits), Asks and answers too. A refused Ask isn't counted. |
| The server says a screen stopped, then that it's on again, with no new share (its relay connection was down for over 15 seconds) | The sharer sends the screen's state again. |
| An older page | It never answers. Nothing waits for it but its own screen, which takes no marks. |

A page answers one member at most once every 2 seconds, and after 3 answers at most once
every 30 seconds, until that member joins as a new one or comes back from away. A later Ask
waits its turn and is never dropped. While the page has less than a quarter of its allowance
left, an answer's lines wait too, and the rest of it goes. So a page that keeps asking can't
use up others' allowances.

### A missed key

Today a page that's away while the keys change never gets the new one. The server drops the
owner's `key` message to an away member, nothing sends it again, and a page asks for keys only
while it has none (`RoomKeys.tick`), or when a stream it watches doesn't open. Someone who
only shares would never see marks, and after three changes (`KEPT_SECRETS`) their **Clear
all** and **Marks: off** would reach nobody. So this branch adds a key check:

- A page that resumes sends the owner a `key_request` at once. It waits for the answer up to
  2 seconds before it sends what it has, so that goes out under the newest key. Until the
  owner answers, it asks again on the schedule below, and at once if the owner changes. An
  owner that resumes asks nobody, and waits as long for its stand-in's handover.
- A page that has held a mark box for 2 seconds without its key also sends a `key_request`:
  every 6 seconds at most, and after 3 that bring no new key, every 60 seconds at most.
- When the key comes, the waiting boxes open.
- The owner's own page never asks and never makes a new key for this, so nobody can force
  key changes with bad boxes. A member who stood in for the owner hands over what changed, as
  today. That's why `RoomKeys.repair` can't be used as it is.
- A new key takes effect for streams as any other does, through `keyTurn`.
- The check also mends chat, which has the same gap today.

**A limit that stays:** if the password changed while someone was away, the owner's answer is
sealed with the new password, which their page doesn't know. Marks and chat then don't work
between them and the others until they reload and enter it. If they're sharing, stopping the
share still removes every mark on their screen.

### Limits

- A new allowance, `MARKS`: a mark message's bytes plus every copy sent on, 1 MB saved up and
  1.5 KB a second coming back, for each visitor. Past it, `marks_too_fast`.
- It counts within the signaling allowance (4 MB and 8 KB a second), which closes the socket
  when it runs out. Marks alone can never use that up, and the most one visitor can cost
  the site doesn't rise.
- A page sends a growing line at most 5 times a second, with at most 20 points a second, and
  points at most 5 times a second. It sends at most 16 `mark` messages a second in all.
- The page keeps the same count for itself. With less than half left, it sends each line
  once, when it ends. With too little left for a whole line, it takes no new marks.
- After `marks_too_fast` (others may share the address), the page sets its own count to
  nothing left, and it fills again from there. It takes no new marks for at least 5 seconds,
  and until the count covers what must be sent again and one whole line. It sends again what
  it sent in the 2 seconds before the refusal and that still counts. Clears and its screen's
  state go first, each as soon as the count covers that one box. Whole lines still showing,
  Asks, and answers go when the wait is over. From then on it sends whole lines only, as with
  any count below half. If it's refused again, it does the same again.
- A **Clear mine**, **Clear all**, or **Marks** press during the wait also goes as soon as the
  count covers it.
- While it takes no marks, a press on the picture shows "Too many marks. Wait a moment." for
  3 seconds in the middle of the tile, where **Connecting…** shows. While the page's
  connection to the server is down, it shows "Reconnecting. Marks aren't sent." The same
  words go to the tile's polite live region.

### Privacy

- The server can tell who sends marks, when, about how much, and who is sent an answer. It
  can't tell which screen, where on it, or a color.
- Marks are never stored: not by the server, not in the browser, and not in the connection
  report. Only the **Marks** choice is, under a key of its own, with a row in
  [what the browser keeps](../../docs/security.md#what-the-browser-keeps).
- No log line is added. `/healthz` counts refusals of `MARKS`, as it does for every
  allowance.
- A member with a changed page can draw anything under their own name, and nothing under
  anyone else's. The sharer's **Clear all** removes what it drew so far, and **Marks: off**
  keeps it off every current page.
- A dishonest server can delay or drop marks, as it can chat. To replay old ones to a
  newcomer, it would first have to show everyone a member who isn't there.

### Hosting

No new service, port, header, or setting. The page and the server deploy together as today,
and either may be the older one.

## Colors and contrast

- The buttons keep Dark's colors over a picture, in all eleven themes. A pressed **Draw** or
  **Keep lines** has the accent border and a check mark, so color isn't its only sign.
- The note to the sharer is a stage chip in Dark's colors, with the accent border.
- Each new button, the note's button, and the own preview's picture have the two-color focus
  ring used over pictures.
- With `prefers-contrast: more`, a line's dark edge is 2 pixels wide, and the buttons and the
  note take the stronger backing and borders.
- With forced colors, marks and name labels keep their own colors, since they're content like
  the picture. The buttons and the note have a visible edge, and a pressed button has a
  `Highlight` one. These rules go in the forced-colors block at the end of `app.css`.
- New icons are drawn in the page's icon sprite, never as emoji. A pop-out copies the sprite.
  An emoji in someone's name shows in a label as it does in a tile's name.
- No inline style or script, and no `setAttribute('style')`.

## Edge cases

| Case | What happens |
| --- | --- |
| The drawer's connection drops and they resume | Their unfinished line ends. Kept lines stay. |
| The drawer leaves, is kicked, reloads, or rejoins as a new member | All their marks go, on every page and their own. |
| The sharer stops, or comes back as a new member | Every mark on that screen goes. A new share starts clean. |
| The sharer's stream reconnects | Marks stay on the last picture. |
| The server says the screen stopped, then that it's on again, in one share | Every mark goes, and marks can be made again. |
| Someone joins later | They get kept lines and lines being drawn, not fading ones. |
| Someone hides a screen, then shows it | Kept lines are still there. |
| The room's keys change | Marks on show stay. New ones use the new key. |
| The password changes while someone is away | A [limit](#a-missed-key) that exists today for chat. |
| A page is hidden | Its marks still end on time. When it shows again, nothing expired is drawn. |
| Two people share | Each screen has its own marks, **Draw**, and **Clear mine**. |
| Two people have the same name | Their labels read the same, in different colors. |
| Someone is renamed | Their labels change at once. |
| A viewer gets the small or a converted picture | Marks land in the same spot, since places are shares of the picture. |
| An older viewer's page is in the room | It sees no marks and logs no error. |
| An older server | It never says `marks: true`, so no page offers marks. |

## Neurodivergent accessibility

- **Calm.** One ring that spreads once, and no flashing, bouncing, or sound. A person has one
  point at a time, so clicking fast doesn't fill the screen.
- **Reduced motion.** The ring appears at its full size, and marks go without fading.
- **No time pressure.** A name stays 3 seconds, and **Keep lines** keeps a drawing for as
  long as it's needed.
- **Predictable.** A click always points, and a drag changes only with **Draw**, whose button
  and crosshair say so. **Draw** never moves.
- **Hard to do by accident.** A double click, a tap to find the buttons, and a click to come
  back to the window send nothing.
- **Easy to undo.** **Clear mine** takes one press, and lines go by themselves by default.
- **Not by color alone.** Every mark has a name.
- **Motor.** Pointing needs one click. Everything the pointer does here has a key.
- **Screen readers.** The buttons are real buttons with names, and **Draw** and **Keep lines**
  say whether they're pressed. The picture's name says which keys work: "Jordan's screen,
  zoom with plus and minus, D to draw", and with **Draw** on, "Jordan's screen, drawing.
  Arrows move, Enter points, Space starts and ends a line". The marks themselves are hidden
  from screen readers.

| Control | Accessible name |
| --- | --- |
| Draw | "Draw on Jordan's screen", or "Draw on your screen" |
| Keep lines | "Keep lines" |
| Clear mine | "Clear mine" |
| Clear all | "Clear all" |
| Marks | "Marks: on" or "Marks: off", with no pressed state, since the name changes |
| Show it | "Show it" |

## Docs

Update in the same change: [features](../../docs/features.md) (marks, the tile bar, and full
screen), [protocol](../../docs/protocol.md) (the message, the welcome's flag, the refusal,
and what a box says), [security](../../docs/security.md) (how marks are sealed, the key
check, what the server knows, and the allowance), [testing](../../docs/testing.md) (the hook
`__hywtMediaNoMarks`, which makes a page one from before marks),
[architecture](../../docs/architecture.md) (code map), and `CLAUDE.md` (a short rule on marks).

## Out of scope

- Marks on the sharer's real desktop, or in the picture that's sent.
- Shapes, text, an eraser, line widths, choosing a color, and undoing one line.
- Marks that follow what's on the screen as it scrolls.
- Saving or exporting a drawing.
- A viewer hiding marks for themselves, and the sharer blocking one person's marks.
- A sound or a desktop notification for marks.
- Describing marks to someone who can't see them. The names say who, and the voice in the
  room says what.
- Lines from someone who left.

## Acceptance criteria

"Everyone" means every current page in the room that shows the screen.

### Pointing

1. A click on a screen shows a ring and the clicker's name to everyone, the sharer's preview
   included, and "You" to the clicker. It's gone 3 seconds later.
2. A point and a line land within 2 pixels of the same picture point on pages with different
   tile sizes, at 100% and 400% zoom, in a tile's own full screen with the picture
   letterboxed, and in a pop-out.
3. A double click with its clicks under 300 ms apart toggles full screen and sends no `mark`
   message, with **Draw** on and off.
4. Two clicks a second apart from one person leave one point showing.
5. Nothing is sent for a click on the black beside a picture, on an overlay, while the sound
   waits for a click, that closes a note, or whose press began within 200 ms of the window's
   `focus` event. A press that began 300 ms after it points, however long it's held.
6. On touch with **Draw** off, a first tap shows the overlays and sends nothing, and a second
   tap while they show points. In full screen, taps show and hide the panels and send
   nothing.

### Drawing

7. With **Draw** off, a drag moves a zoomed picture and draws nothing. With it on, a drag
   draws and the picture stays. The wheel zooms either way.
8. Others see part of a line before the drag ends.
9. A line is there 4.5 seconds after it ends and gone after 6, on every page, also when a
   page was hidden meanwhile and shows again.
10. A line started with **Keep lines** on is there after 10 seconds. Turning **Keep lines**
    off doesn't remove it. Someone else's lines still fade.
11. **Clear mine** removes only the presser's marks, only on that screen, for everyone.
12. A 30-second drag shows as one unbroken line until 5 seconds after it ends, then all of it
    goes.
13. A drag past the picture's edge follows the edge, and one started outside draws nothing.
14. On touch with **Draw** on, one finger draws and points, and two fingers zoom and move. A
    second finger within 300 ms leaves no line on any page.
15. After a person's 101st kept line, every page shows 100, without the first.
16. By keyboard alone, someone can turn **Draw** on, move the crosshair, point, draw a line,
    keep it, and clear it, on another's screen and on their own preview. The same keys typed
    in the chat box, or with Ctrl, Alt, or Meta, do none of this.
17. **Draw** on one screen leaves the others' drags alone. It's still on after popping out,
    bringing back, and full screen, and off after hide and show.

### The person sharing

18. The sharer can point and draw on their own preview, and everyone sees it.
19. **Clear all** removes everyone's marks for everyone. A line in progress stops, and one
    whose message crosses with the clear is on no page afterward.
20. **Marks: off** removes every mark, and no click or drag on that screen shows on any page.
    A viewer's **Draw** goes off and is unavailable, with its note. A newcomer sees the same.
21. Marks are on in a fresh browser. The choice holds for the next share and after a reload.
22. A `mark` box from someone who isn't the sharer changes neither the screen's state nor
    anyone else's marks.
23. With **See my screen** off, the note names one, two, and three people as in the table,
    says "pointing at" for points alone, and goes 10 seconds after the last mark. It stays
    while hovered or focused.
24. **Show it** shows the preview with the marks still there, and focus is on **Draw**.
25. A test compares the sharer's encoder configurations with and without marks. They're the
    same.

### Names and colors

26. Two people marking at once have different colors, and each person's color is the same on
    every page and in two different themes.
27. Each of the 16 colors is distinct and has a contrast of at least 8:1 with `#0e1014` (unit
    test).
28. A rename changes the labels on show. A 32-character name ends in an ellipsis and stays in
    view.

### Joining, leaving, and old pages

29. A newcomer sees kept lines in place, and no faded one.
30. A viewer whose connection drops and resumes ends with the same marks as everyone else,
    though lines were added and cleared meanwhile. So does everyone else, when the one who
    dropped had pressed **Clear mine** just as the connection went.
31. When someone leaves, is kicked, reloads, or rejoins as a new member, their marks go on
    every page.
32. Stopping and starting a share leaves no old marks.
33. With one viewer on `__hywtMediaNoMarks`, the others' marks work and that page logs no
    error. With the sharer on it, no page shows **Draw** for that screen, and no
    page sends a point or a line for it. No page sends more than 4 Asks in a minute.
34. With a server that doesn't say `marks: true`, no page sends a `mark` message or offers
    marks.

### Limits and privacy

35. The server refuses a box over 2,048 characters, an extra field, and a bad `to` with
    `invalid_message`. A whole 200-point line with the largest values fits.
36. In a server test, marks past the allowance get `marks_too_fast`, and the socket stays
    open. The charge is the message's bytes plus every copy.
37. In a unit test with a counted `send` in a room of 16, one person drawing for 5 minutes
    without a pause never passes the page's own count of the allowance and never sends more
    than 16 messages a second.
38. In a room of three, after one refusal while the server's allowance has room, the page
    takes marks again within 10 seconds, sends each line once, and a kept line that was
    refused is then on every page.
39. A box replayed by the server, a chat box sent as a mark, and a mark sent as another member
    all draw nothing.
40. No place, color, or name appears in the clear in a `mark` message, and `test_privacy.py`
    passes with marks in flight.
41. `test_protocol_drift.py` compares the new constants, and drawing changes nothing in
    browser storage.

### Everywhere

42. Every new control works by keyboard, has the name in the table, and shows its focus ring,
    in all eleven themes, with `prefers-contrast: more`, and with forced colors, on the stage
    and in a pop-out. A pressed **Draw** differs from an unpressed one in each.
43. When a focused control goes, focus moves as under [Focus](#focus), and never lands on the
    page's body.
44. At 360 pixels wide and at 1440x900, in the room, in full screen, and in a pop-out, with
    **Draw** on and chips up, no new control is clipped or covers another control, name, or
    badge. In full screen, the buttons are above the toolbar's place.
45. On a tile in the room 190 pixels tall, **Draw** shows at 330 pixels wide, with the bar on
    one row, and not at 300. A click still points at 300. **Marks** shows on the own preview
    at both.
46. At rest, the buttons hide and the marks stay. Marks never take a click from what's under
    them.
47. With the main page hidden, marks made by others appear, fade, and go in a visible pop-out,
    and a line drawn in it reaches everyone.
48. With reduced motion, a point has no animation, and a line goes without fading.
49. No page logs a content security policy error, and `evening.test.cjs`'s moments include
    pointing, drawing, and clearing.
50. In full screen with a mouse and **Draw** on, a slow line to the right edge and along the
    bottom edge, a pause of a second there, and a click at each edge bring no panel, and
    everyone sees the marks. With **Draw** off, dragging a zoomed picture there brings no panel
    either, and moving there with nothing pressed does.
51. In the room with **Draw** on, a click and a line in the bottom strip of a picture, between
    the bar's buttons, show for everyone, and each button still works.
52. Boxes the server kept from before a page joined, an answer to someone else among them, draw
    nothing on that page. The marks people make after it joins do show.
53. In a unit test, a member who asks every 2 seconds for 5 minutes gets at most 13 answers,
    and the page answering can still draw.
54. When a sharer's screen is said to be off and then on again without a new share, viewers
    can make marks again within 5 seconds, and no old mark shows.
55. With an older page in the room, someone joins while another member is away. That member
    resumes 20 seconds after the join. Their kept lines, and the marks they make next, show on
    the newcomer's page. The same holds when the member away is the sharer, and then the
    newcomer can draw on that screen.
56. When a page resumes, a point and an ended line that others already see from it keep their
    full time, and marks it cleared as the connection went are gone.
57. An Ask or an answer that's refused once still ends with the asker showing every kept line.
58. When the sharer turns marks off, a viewer whose **Draw** was on hears it from the tile's live
    region.
59. Someone leaves, so the room's keys change, while a member with kept lines is away. That
    member resumes, and a newcomer who joined meanwhile ends with those lines. The same holds
    when the member away is the only one sharing and watches nothing: they see kept lines from
    before and marks made after, and after two more people leave, their **Clear all** and
    **Marks: off** still work on every page.
60. After a box that never opens, a box that opens from the same sender draws within 20
    seconds. Marks from other senders don't wait.
61. In a unit test, boxes with unknown keys make a page send at most 3 `key_request`
    messages in the first 20 seconds and one a minute after, and never make the owner change
    the keys.
62. After a refusal, a **Clear all** reaches everyone before any line is sent again.
63. A member who was away for a key change reads chat sent after they're back, with no stream
    to watch.

## Checks only a person can do

1. Compare the built page with the four mockups.
2. With a friend on another computer, point and draw while talking. Do marks come soon enough
   to follow, and are 5 seconds and 3 seconds long enough?
3. Draw with a real finger and, if you have one, a pen. Does the line follow well, and does a
   pinch ever leave a stray line?
4. Look at marks on a white document, a dark editor, and a game. Can you see every color?
5. With a screen reader, turn **Draw** on, draw with the keys, and hear the sharer's note. Is
   anything said twice, or too much?
6. Ask someone who is neurodivergent whether the marks feel calm, and whether anything was
   sent that they didn't mean to send.
