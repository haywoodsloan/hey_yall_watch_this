# Focus mode

A **Focus** section in Settings with a switch for each thing that can pull your attention:
chimes, pop-up notices, other people's pointing and drawings, reading aloud, and motion.
Turn on what you want quieted. It changes only your own page. A chat message with your name
in it, and anything that's a problem for you, still get through.

Design source: [Focus mode decisions](https://claude.ai/artifact/AXLXRbRPKWqdzao7KKbtLY).
Its decisions are fixed. Where it was silent or not yet agreed, the choice made here is
marked **(choice)**.

| Mockup | Shows |
| --- | --- |
| [Focus in Settings](images/fm-1-list.png) | The switches and **All off**. |
| [Toolbar](images/fm-2-toolbar.png) | The room gets no new button. |

The mockups are simplified. Match their layout and behavior, not their pixels. Settings has
no side menu: it's one dialog with its sections stacked, and Focus is one more section. The
real toolbar also has **Quality**, **Stream audio**, and **See my screen**. Keep them. Where
a mockup and this text differ, follow this text.

## What the page does today

| Thing | Today |
| --- | --- |
| Join and screen sounds | `chimes.js`, under one Settings switch, **Join and stream sounds** (on at first). |
| Chat sound | **Chat message sound** (off at first). At most one every 2 seconds. |
| Reading aloud | A message starting `/tts` is read as it arrives, under **Play /tts messages** (on at first). Every message also has a speaker button. |
| Pop-up notices | Toasts (`ui/toast.js`): room news, chat previews, your own actions, and problems. Nothing tells them apart. |
| Marks | Everyone who shows a screen sees every point and line on it. A viewer can't hide them. |
| Motion | Only the computer's reduce-motion setting reduces it. |
| Your name in chat | Nothing detects it. This is new. |
| Focus | Doesn't exist. |

## The section

**Focus** is a section of Settings, in the room and in the lobby, after **Sound** and before
**Streaming**. **(choice)** It has no toolbar button.

From the top:

1. The heading **Focus**.
2. The line "Switch on what to quiet, only for you".
3. Six switches, each off until you turn it on.
4. The line "Your name in chat and problems still get through", with an **All off** button
   beside it.

The switches are the same kind as the rest of Settings' (`addSwitch`). A change applies at
once.

| Switch | While it's on |
| --- | --- |
| **Join and chat chimes** | No join sound, screen-share sound, or chat sound. **(choice)** The screen-share sound is included, since Focus covers both of today's sound switches. |
| **Pop-up notices** | No [room news or chat previews](#pop-up-notices). |
| **Pointing ripples** | Other people's points don't show: neither the ring nor its name. **(choice)** |
| **Drawings on screens** | Other people's lines don't show, nor their names. |
| **Reading messages aloud** | Nothing is read by itself. |
| **Motion** | The page moves as it does with [reduced motion](#motion). |

**All off** turns all six switches off. It changes nothing else, and the focus stays on it. A
polite status then says "All Focus switches are off." **(choice)**
**Reading messages aloud** isn't there in a browser that can't read aloud, as today's
reading settings aren't.

### What's remembered

- The six choices are kept in `localStorage` under their own key, `hywt.focus`, so they're
  on the next time you join a room, and an older open tab that saves Settings can't drop
  them. **(choice)**
- Your other open tabs follow a change, as with sound comfort. **(choice)**
- A stored value that isn't `true` counts as off. Where the browser refuses storage, the
  choices last for this visit.

### Your other switches

Focus overrides **Join and stream sounds**, **Chat message sound**, and **Play /tts
messages** without changing them. Each keeps showing your own choice and still works as a
switch. While Focus overrides one, a line under it says "Focus is quieting this."
**(choice)** That line, and **Motion**'s note, are part of their switch's
`aria-describedby`. Turn the Focus switch off, and your choice is back in charge.

Focus only ever takes away. It never turns on a sound or a reading that your own switches
have off.

## Knowing that Focus is on

Nothing in the room shows that Focus is on, so a quiet room could look broken. So when you
enter a room with any Focus switch on, the page shows "Focus is on. You can change it in
Settings." **(choice)**

- It's a toast that stays as long as the other opening messages (`JOIN_SHOWN_MS`).
- It comes last of the opening messages. At most four toasts show at once, so the newest
  stays longest.
- It shows even with **Pop-up notices** on. It shows after a reload too, and not when a lost
  connection comes back by itself.
- There's no badge, icon, or button. The [line under an overridden
  switch](#your-other-switches) answers "why is this quiet?" in Settings.

## Pop-up notices

**Pop-up notices** quiets news about other people. Every other toast shows as today, so a
new or unlisted one gets through. **(choice)**

| Quieted | Example |
| --- | --- |
| Someone joined or left | "Sam joined." |
| Someone was renamed | "Sam is now Sammy." |
| Someone kicked someone else | "Priya kicked Sam from the room." |
| The owner changed between other people | "Priya made Sam the room owner." |
| Someone raised a hand (owner only) | "✋ Sam raised a hand · only the owner sees this" |
| A chat preview, unless it [names you](#your-name-in-chat) | "Sam: look at this" |

These still show, among others:

- **Problems:** sharing stopped or couldn't start, your quality was lowered, stronger
  compression stopped, your share has no sound, your microphone stopped or couldn't open,
  you're talking with your mic off, noise cancelling gave way, a refused request, and
  anything red.
- **News about you:** someone lowered your hand, or made you the room owner.
- **Answers to what you just did:** a copied link, a set password, "You kicked Sam from the
  room.", the full-screen hint, and what a room says as it opens.

A quieted notice isn't shown or read out by a screen reader, and doesn't come back later.
The people panel shows how things stand now: who's here, their names, the owner, and
**Waiting to speak**. Who left, who was kicked, and what someone was called before aren't
kept anywhere. With the panel closed or in full screen, you see none of it until you open
the panel. Unread messages are still counted on the People button and in the tab's title. A new poll or picture is still
announced to a screen reader, as it is today when no toast says it. **(choice)** Poll and
topic announcements don't change, and the [sharer's note](#pointing-ripples-and-drawings)
follows the two marks switches, not this one.

## Pointing ripples and drawings

- Your own points, lines, and crosshair always show. **(choice)** Without them you couldn't
  tell what you sent. Your clicks and drags work as today, and everyone else sees them.
- The two switches work on their own: points can be quiet while lines show, and the other
  way around.
- They apply everywhere marks show: the room, full screen, a pop-out, and your own preview.
- Quieted marks are only hidden. The page still holds them, so turning a switch off shows at
  once whatever is still current, kept lines included.
- **Draw**, **Keep lines**, **Clear mine**, **Clear all**, and **Marks** stay as they are.
  **Clear all** removes everyone's marks, hidden ones too.
- The note "Jordan is drawing on your screen" counts only marks of a kind you haven't
  quieted. With **Drawings on screens** on, it can only say "pointing at". With both on, it
  never shows. **Pop-up notices** doesn't affect it. **(choice)**

## Reading messages aloud

- A `/tts` message isn't read as it arrives, unless it [names you](#your-name-in-chat).
- Turning the switch on stops what's being read and drops what waits, all of it: readings
  you started with a speaker button and messages that name you too.
- A message's speaker button still reads it. Pressing it is asking. **(choice)**
- The robot voice's test and **Reading volume** work as today.

## Motion

The switch adds to the computer's reduce-motion setting. It can't bring motion back where
the computer asks for less. Where the computer already does, the switch has the note "Your
computer already asks for this." **(choice)**

With either one on, the whole page behaves as it does today under reduced motion, in the
lobby, the room, full screen, and pop-outs:

- no CSS animations or transitions, pseudo-elements included (a switch's knob too),
- a point's ring appears at full size, and lines go without fading, and
- a timed poll counts down in steps of 10 seconds.

Today's reduce-motion rule names only `*`, so `::before` and `::after` still move. The rule
for the computer's setting and the one for this switch both cover `*`, `*::before`, and
`*::after`.

It doesn't touch shared screens' pictures, the microphone level icons, or progress bars.
Those are information. **(choice)**

## Your name in chat

A message that **names you** is treated as if the Focus switches were off: it makes the chat
sound, shows its preview, and, if it's a `/tts` message, is read. Your own switches and
today's rules still decide whether each of those happens. For example, with **Chat message
sound** off, a message naming you makes no sound.

A message names you when your name, as the room has it when the message arrives, appears in
it: **(choice)**

- Both are compared in Unicode NFC, with each run of whitespace as one space, and without the
  variation selectors U+FE0E and U+FE0F.
- Upper and lower case don't matter, and `@Sam` counts as well as `Sam`.
- The whole name has to be there. "Sam Lee" isn't named by "Sam".
- Emoji, symbols, and punctuation at a name's start or end may be left out, as long as letters
  or numbers remain: "Sam 🎸", "~Sam~", and "Sam ★" are each named by "Sam". An emoji's
  joiners (U+200D) and skin tones go with it. Digits are never stripped, though `\p{Emoji}`
  matches 0 to 9.
- No letter, number, or combining mark may be right before or after it. "Sam" isn't in
  "Samantha". This check is the page's own and never reaches the server, so it isn't one of
  the name rules that the protocol mirrors.
- It looks only at what the sender wrote: a message's text, code and links included, after
  `ttsCommand` strips `/tts`, or a poll's question and choices. The page's own words around
  them don't count, and a picture never names anyone.

Only another person's message counts: never your own or a status note, and not history
shown after a reload. A message sent again after a resume (`message.again`) that names you
keeps today's rules: an ordinary one shows its preview and is read, with no sound, and a
poll stays silent. The message looks the same in the chat. A quieted message doesn't start
the chat sound's 2-second wait, so one naming you right after it still sounds.

## Edge cases

| Case | What happens |
| --- | --- |
| A switch turns on while a toast or chime is up | It finishes. Only reading aloud stops. |
| A switch turns off | Nothing that was quieted plays or shows late. Marks still current show. |
| You're renamed | The new name counts from the next message. |
| Two people have your name | A message naming it gets through for both. |
| Your name is a common word, such as "Will" | It gets through more often than it should. That's accepted. |
| Your name sits inside text with no spaces, as in Japanese | It isn't found. That's accepted. |
| Many people join at once with chimes quiet, and you turn the switch off | The next join sounds as usual. |
| A new member joins just after a reload | Their sounds and notices follow the same switches. |
| An older page is in the room | Nothing changes for it. Its messages can still name you. |
| An older server | Focus works. There are no marks to hide. |
| An older tab of yours is open | It ignores `hywt.focus` and behaves as before. |

Focus sends nothing: no message, setting, or log line. The server and the protocol don't
change, and the connection report doesn't mention it.

## Neurodivergent accessibility

- **Yours to choose.** Everything starts off, and each thing has its own switch, so quieting
  pop-ups doesn't cost you drawings.
- **Easy to undo.** **All off** is one press, and your other settings are as you left them.
- **What matters gets through.** Problems and your name do. The people panel shows how
  things stand now, though past comings and goings aren't kept.
- **An answer in one place.** The opening message says Focus is on, but it goes after a
  few seconds, and newer toasts can push it out. The Focus section is where the answer
  stays. Nothing new stays on screen to catch your eye.
- **Predictable.** Focus only takes away, and never turns anything on.
- **Little time pressure.** Nothing needs an answer in time. Only the opening message goes
  by itself.
- **Keyboard and screen readers.** Each switch has its visible name and says whether it's
  on. Because "Motion, on" alone could sound like motion is on, the section is a group, and
  each switch is also described by "Switch on what to quiet, only for you". **(choice)** The
  focus ring shows on every control.
- **Colors.** The section uses the Settings dialog's existing styles and theme variables
  only, so it works in all eleven themes, with more contrast, and with forced colors. No
  inline style or script, and no `setAttribute('style')`.

## Docs

Update in the same change: [features](../../docs/features.md) (a Focus section, and the
Settings table), [security](../../docs/security.md#what-the-browser-keeps) (the
`hywt.focus` row), [architecture](../../docs/architecture.md) (code map), and `CLAUDE.md` (a
short rule: a new sound, notice about other people, or motion goes through Focus, and a
problem never does).

## Out of scope

- A toolbar button, keyboard shortcut, or slash command for Focus.
- One master switch, presets, schedules, or choices per room or per person.
- Quieting voices or screen sound. Volume and mute do that.
- Quieting the sharer's note with **Pop-up notices**, badges, unread counts, raised-hand
  lists, status signs, or the microphone level icons.
- Highlighting your name in chat, suggesting names as you type, nicknames, or extra words
  that get through.
- Desktop notifications.
- A list of what was quieted.
- Telling others that you have Focus on.

## Acceptance criteria

### The section

1. Settings has a **Focus** section between **Sound** and **Streaming**, in the lobby and in
   a room, with the two lines, six switches, and **All off**. The toolbar has no new button.
2. In a fresh browser all six are off, and sounds, toasts, marks, reading, and motion behave
   as before this branch.
3. A switch holds after a reload, after leaving and joining another room, and follows in a
   second open tab. A garbled `hywt.focus` reads as all off.
4. **All off** turns all six off, leaves every other setting as it was, keeps the focus, and
   a polite status says so.
5. With a Focus switch on, each of the three overridden switches it covers keeps its value
   and shows "Focus is quieting this." With it off, the line is gone and the value is
   unchanged. The line, and **Motion**'s note while it shows, are in that switch's
   `aria-describedby`.

### Chimes, notices, and reading

6. With chimes quiet, a join, a screen share, and a chat message (with **Chat message
   sound** on) make no sound. With the switch off again, each sounds as before.
7. With chimes off in Focus and **Join and stream sounds** off, turning the Focus switch off
   leaves joins silent.
8. With notices quiet, each row of the [quieted table](#pop-up-notices) shows no toast, and
   the people panel, unread count, and **Waiting to speak** still update.
9. With notices quiet, these toasts still show: a share that fails, a lowered quality,
   talking with the mic off, a lowered hand, being made owner, and a copied invite link.
10. With reading quiet, an arriving `/tts` message isn't read, and its speaker button reads
    it. Turning the switch on during a reading, a pressed one or one naming you included, stops it,
    and nothing queued follows.
11. Entering a room with any switch on shows "Focus is on. You can change it in Settings.",
    with notices quiet too, and again after a reload. With all off it doesn't show, and
    reconnecting doesn't repeat it.

### Your name

12. With chimes, notices, and reading quiet, and the three existing switches on, a message
    naming you sounds, shows its preview (panel closed), and, as `/tts`, is read. One that
    doesn't name you does none of these.
13. With **Chat message sound** off, a message naming you makes no sound.
14. A unit test of the match: case and `@` are ignored, a name inside a longer word doesn't
    count, part of a two-word name doesn't count, a name with punctuation,
    a symbol, or an emoji matches, and a poll's question and choices count. "Sam 🎸" is matched by
    "Sam", as are "Sam ❤️" and "Sam 👩‍💻". "Sam2" isn't. NFC and NFD forms match, as do runs of spaces, and a following combining mark
    stops a match. `/tts` itself and a picture never match.
15. Your own message, a status note, and history after a reload set off nothing. A message
    sent again after a resume that names you previews and is read, and makes no sound.
16. A message naming you less than 2 seconds after a quieted one still sounds.
17. After a rename, the new name gets through and the old one doesn't.

### Marks

18. With ripples quiet, another person's point shows no ring or name on your page, on the
    stage, in full screen, in a pop-out, and on your own preview. Yours still shows, and
    everyone else sees both.
19. The same for lines with drawings quiet. Each switch leaves the other kind showing.
20. Turning drawings back on shows another person's kept line drawn while it was quiet.
21. **Clear all** still removes hidden marks for everyone.
22. With **See my screen** off, the note leaves out quieted kinds, and doesn't show when
    both are quiet.

### Motion and everywhere

23. With **Motion** on, a toast, a switch and its knob, the full-screen panels, and a point's ring don't
    animate, a line goes without fading, and a timed poll counts in 10-second steps, in the
    room and in a pop-out. Off, with no system setting, they move as before.
24. With the computer asking for reduced motion, the page is still with the switch off, a switch's
    knob included, and **Motion** shows its note.
25. Every control in the section works by keyboard, has its name and state, and shows a
    focus ring in all eleven themes, with `prefers-contrast: more`, and with forced colors.
    At 360 pixels wide, nothing is clipped.
26. With no other activity in the room, toggling all six switches and pressing **All off**
    sends only keep-alives, and nothing sent mentions Focus. No page logs a content security policy error.
27. A page with every switch on shares a room with a current page with none: the second
    behaves as today.

## Checks only a person can do

1. Compare the built section with the mockup, in Dark and one light theme.
2. Spend an evening with friends with everything on. Does the room feel broken at any point?
   Is the opening message enough to explain the quiet?
3. Did anything pull your attention that you expected to be quiet, or did you miss something
   you needed?
4. Ask friends to use your name in a few ways, including a nickname. Does what gets through
   match what you'd expect?
5. With a screen reader, go through the section. Is it clear that a switch that's on means
   quieted, most of all for **Motion**?
6. Ask someone who is neurodivergent whether six switches are the right amount, and whether
   the labels say what they'll do.
