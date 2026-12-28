# Playback mix

Three controls over how the room sounds to you: friends' voices placed left and right, a
loudness ceiling, and quieter screen sound while a friend talks. All of them change only what
you hear. Nothing about them is sent to anyone.

Design source: [Playback mix decisions](https://claude.ai/artifact/BtvDS4rBXscG7kHUTs63eH).
Its decisions are fixed. Where it was silent or not yet agreed, the choice made here is
marked **(choice)**.

| Mockup | Shows |
| --- | --- |
| [People rows](images/pm-1-people-rows.png) | A left and right slider under a friend's volume. |
| [Settings](images/pm-2-settings.png) | **Spread voices**, the ceiling with **Test**, and the quieter screen sound switch. |

The mockups are simplified. Match their layout and behavior, not their pixels. Where a mockup
and this text differ, follow this text, and see
[where the design differs from the page](#where-the-design-differs-from-the-page).

## Words used here

| Word | Means |
| --- | --- |
| Voice | A friend's microphone as it plays on your page. |
| Screen sound | The sound of a shared screen you watch. |
| Site's sound | Everything the page plays itself: voices, screen sound, the robot voice, the room's chimes, and the test sounds. |
| Computer voice | A voice of your computer's, chosen under **Voice for reading messages aloud**. It plays outside the site's sound. |
| Place | Where a voice sits between left and right. |
| dBFS | Decibels below the loudest a digital sound can be. 0 is the loudest. |

## The controls in Settings

The three controls sit together in the **Sound** section, after **Speakers**, in this order.
Settings opens from the lobby too, and they work there.

| Control | Kind | Starts as | Line under it |
| --- | --- | --- | --- |
| **Spread voices left and right** | Switch | Off | Needs headphones or stereo speakers |
| **Loudness ceiling** | Slider of five steps, with **Test** | **No limit** | See [the ceiling](#loudness-ceiling) |
| **Quieter screen sound while someone talks** | Switch | Off | Turns shared screens down while a friend talks. |

Each applies as you change it, like every other setting. The switches look and work like the
dialog's other switches (`addSwitch`), with the button before its name.

## Left and right voices

### What it does

- With **Spread voices** off, every voice plays as it does today, and the people panel has no
  place slider. **(choice)**
- With it on, each friend's voice gets a place by itself, and you can move any one of them.
- Only voices are placed. Screen sound, the robot voice, and the chimes play as today.
- Your own row has no slider, since you don't hear yourself.
- A voice whose two channels are the same sounds, in the middle, exactly as it does with the
  switch off. Moving a voice to one side keeps that ear as loud as before and turns the other
  one down, to silence at the far end. So a move never makes anything louder. **(choice)**
- A placed voice is first mixed to mono, and only the far ear's gain changes. Don't use
  `StereoPannerNode`: it changes a centered voice's level or moves sound between ears.
- Place (and the [quieter screen sound](#quieter-screen-sound)) needs gain nodes of its own,
  after the volume. Each upkeep tick rewrites the volume node's gain (`engine/index.js`), and
  stopping a watch must disconnect the new nodes too.
- A voice stays in its place however it arrives (call audio or the stream, direct or
  relayed), and when it changes from one to another.

### Automatic places

A place runs from 100% left, through center, to 100% right. A voice takes the first of these places
that the fewest automatically placed voices hold: **(choice)**

left 60, right 60, center, left 30, right 30, left 80, right 80.

- Voices that are on when you turn the switch on, or when you join, take places in the order
  their people joined the room. Later ones take a place when their microphone first comes on.
- A person keeps their place until they leave the room, through their microphone going off and
  on, muting, and reconnecting. No one else's voice ever moves because someone came or went.
- If your own connection is out so long that your place in the room expired, you rejoin, and
  places are handed out afresh.
- Every voice takes an automatic place, also one you've moved, and holds it while you hear it
  somewhere else. It counts there for later voices.
- A friend's remembered place is known only once their card arrives. If their voice is
  already playing by then, it slides there over 0.2 s. This is the one time a voice moves
  without you.

### The slider

- It's a row under the friend's **Mic** row, with **Left** at one end, **Right** at the other,
  and a mark in the middle. It runs in steps of 10.
- It shows only while **Spread voices** is on and the friend's microphone is on, as their
  volume does. **(choice)**
- Moving it places the voice at once. You've then chosen that person's place, and it's
  remembered for them in this browser, across names, rejoins, and rooms, as their volume is.
  A chosen center is remembered too: "no choice" is a value of its own.
- A move you make before the friend's card arrives wins over a remembered place, and is saved.
- A voice you moved has an **Auto** button on its row. It forgets your choice and puts the
  voice back in the automatic place it holds. **(choice)** Undoing a move mustn't depend on
  remembering where the voice was.
- **Auto** then goes away, and focus moves to that row's slider. If a focused slider or button
  disappears because the friend's microphone goes off, focus is dropped, as for the owner's
  buttons in the panel.
- Turning the switch off keeps your choices for next time.

## Loudness ceiling

Nothing the site's own sound plays is louder than the level you pick.

### The steps

| Step | No sample is above |
| --- | --- |
| **Quietest** | -24 dBFS |
| **Quiet** | -18 dBFS |
| **Medium** | -12 dBFS |
| **Loud** | -6 dBFS |
| **No limit** (start) | 0 dBFS, which is today's sound |

**(choice)** The word for the step shows beside the slider's name. The level is a level of the
sound the page makes: your computer's and headphones' volume still apply after it.

Under the slider:

- "Nothing the site's own sound plays is louder than the level you pick."
- "Doesn't cover your computer's voices. Use Reading volume."

Don't change which voice reads messages because of the ceiling. A person who picked a computer
voice keeps it.

### How it holds

- It covers all of the [site's sound](#words-used-here), on whichever speakers are chosen.
- It's a hard limit. No sample leaves above the step's level, from the first sample of a sound,
  on either ear, with any number of sounds at once, and with any volume up to 500%.
- Today's compressor adds about 1.7 dB of its own gain (a -36 dBFS tone comes out at
  -34.3 dBFS), and loud sounds can leave it above 0 dBFS. That gain is part of today's sound
  and stays the same at every step.
- **No limit** only clips at 0 dBFS. It adds no smoothing.
- The turn-down is the same on both ears, so a placed voice doesn't shift while it's limited.
  Only the last-resort clip works sample by sample.
- If the hard limit is a worklet, something that needs no loading (a `WaveShaper` clamp, say)
  holds the ceiling from the first sound until the worklet runs.
- A limiter worklet loads with the sound clock at every step, **No limit** included, so choosing
  a step never fetches anything.
- Turning down the page's present limiter (`output` in `engine/audio.js`) isn't enough. A
  Web Audio compressor adds gain of its own and lets the first few milliseconds through. The
  ceiling needs a hard limit stage as the last thing before the speakers.
- Below **No limit**, a long loud sound is turned down cleanly, not chopped flat. The hard
  limit only catches what gets past that.
- Lowering the ceiling never makes any sound louder, and a sound well under the ceiling plays
  as it does at **No limit**.
- It adds at most 10 ms of delay, and pictures and sound stay in step.
- A new step applies within 0.1 s, to sounds already playing too.
- It's stored in a key of its own, `hywt.ceiling`, so an older tab saving settings can't raise
  it. Your other open tabs follow at once. **(choice)**

### The test sound

**Test** plays a soft tone of 1.5 seconds. It rises from silence over the first second to the
step you picked, so it never starts with a jolt. At **No limit** it stops rising at -6 dBFS.
These are levels as they leave the page, after the compressor's gain.

While the tone plays, the button reads **Stop the test**, and pressing it stops the tone. So do
moving the slider and closing Settings. A stopped tone ends with a short fade. Moving the slider
plays nothing by itself. **(choice)**

The tone goes through the ceiling like everything else, so what you hear is the highest peak the
page will get (except at **No limit**).

## Quieter screen sound

With the switch on, every screen sound drops by 12 dB while a friend talks, and comes back
after. **(choice)**

| | |
| --- | --- |
| A friend counts as talking | Their voice arrives at -40 dBFS or louder (the level `muted-talk.js` counts as sound) on three upkeep ticks within 0.3 s. Only ticks at least 40 ms apart count, since queued ticks can bunch. A tick is 50 ms, and each measures the last 43 ms, so one short click can show on two. |
| Screen sound goes down | Within 0.4 s of the talking starting, smoothly over 0.15 s. |
| It stays down | Until 1 s with no friend talking, so it doesn't pump between words. |
| It comes back | Smoothly over 0.5 s. |

- Only voices you can hear count. A voice you muted or turned to 0% doesn't.
- Your own voice doesn't count.
- A message read aloud and the chimes don't count, and aren't turned down. **(choice)**
- It changes no slider and nothing stored: the volume you set is what returns.
- It works while the page is hidden, with a screen popped out, and in full screen.
- Where the page's limiter or the ceiling is already holding a screen down (a high volume or a
  low ceiling), the drop you hear is smaller than 12 dB. That's accepted.

## Edge cases

| Case | What happens |
| --- | --- |
| A loud screen under a low ceiling | The limit turns everything down together, so voices get quieter while the screen is loud. Turn the screen's volume down. |
| Mono speakers | A moved voice is quieter, down to half at either end. The page can't tell, which is why the switch says what it needs. |
| Hearing in one ear | A voice at the far end is silent in one ear. Leave the switch off, or move that voice. |
| More than seven voices | They share places, the least used first. |
| A friend has no card (an older page) | Their place lasts for this visit only. |
| A friend reloads | Their choice comes back with them. An automatic place may differ. |
| An older tab saves your choices | It may drop remembered places and turn the two switches off. The ceiling stays. |
| The browser refuses storage | Choices last for this page load. |
| Someone joins straight from a link | Sound starts on the first click, placed and limited from its first sample. |
| A call falls back to the stream | Place, ceiling, and ducking carry over, and the voice is never heard twice. |
| A sharer's open microphone picks up their own screen's sound | The screen may stay turned down. Noise and echo cancellation usually prevent it. |
| Steady noise on a friend's microphone above -40 dBFS | It counts as talking, so screens stay down until their noise stops or you mute them. |
| You change speakers | The ceiling and places apply on the new ones from the first sound. |
| A computer voice reads a message | It isn't limited or placed. **Reading volume** sets how loud it is. |

## Neurodivergent accessibility

- **No surprises.** The ceiling exists so nothing can startle you. The test rises from silence,
  and nothing plays because a slider moved.
- **Opt in.** Both switches start off and the ceiling starts at **No limit**, so nothing sounds
  different until you ask.
- **Predictable.** Voices don't move on their own (except once, when a
  [remembered place](#automatic-places) arrives late, and then by sliding). Screen sound drops
  by the same amount every time, unless the limiter or ceiling already holds it down, and
  doesn't pump between words.
- **Words, not numbers.** The ceiling's steps have names. A place is shown by the knob between
  **Left** and **Right**.
- **Easy to undo.** **Auto** puts a voice back, and each switch turns its feature off at once.
- **No time pressure.** Nothing here expires or asks for an answer.
- **Keyboard.** Every control is reachable by Tab with a visible focus ring, and sliders move
  with the arrow keys, Home, and End.
- **Screen readers.** Names and values:

| Control | Accessible name | Value read |
| --- | --- | --- |
| Place slider | "Left and right of Sam's mic" | "60% left", "center", or "30% right" |
| Auto | "Auto: put Sam's mic back in its automatic place" | |
| Ceiling slider | "Loudness ceiling" | The step's word |
| Ceiling Test | "Test the loudness ceiling", and "Stop the test" while it plays | |

The two lines under the ceiling describe the slider. New controls take their colors from the
theme (all eleven, `prefers-contrast: more`, and forced colors).

## Where the design differs from the page

Checked against the page on this branch (3077b24).

| The design says | The page | This spec |
| --- | --- | --- |
| Each friend has one volume slider, with left and right under it. | A friend has a **Screen** row and a **Mic** row, each only while it's on. | The place slider goes under **Mic**. |
| A slider shows for every friend. | A friend with their microphone off has no sound row. | No slider until their microphone is on. |
| Settings is a small box titled Sound with **Done**. | It's one dialog with **You**, **Appearance**, **Sound**, and **Streaming**, and Sound already has devices, a **Test** for the speakers and one for the reading voice, chime switches, and **Reading volume**. | Add to **Sound**. Name the new **Test** apart. |
| Switches sit to the right. Slider tracks fill with color. | The switch is before its name, and tracks don't fill. | Follow the page. |
| Fixed dark colors. | Eleven themes. | Theme colors. |
| "Nothing plays louder than this for you." | Computer voices play outside the page. | The two lines in [the ceiling](#loudness-ceiling). |
| Build the ceiling on the limiter. | The limiter is a compressor at -3 dBFS, not a hard limit. | A hard limit stage after it. |
| The toolbar. | It's simplified in the mockup. | Unchanged. |
| All sound goes through the limiter. | A share's tap also connects straight to the speakers' node, but puts out silence (`engine/share.js`). | Only audible paths go through the ceiling. |

The design's other claims hold: streams go from 0% to 500%, call audio and streamed voices
meet in the same place (`outlet` in `engine/watch.js`), and the robot voice, the chimes, and
the speaker test play through the limiter.

## Docs

Update in the same change: [features](../../docs/features.md) (the three controls, the people
panel, and **Settings**), [streaming](../../docs/streaming.md) (the sound's path on the
watching side), [security](../../docs/security.md#what-the-browser-keeps) (`hywt.ceiling`, and
places in `hywt.people.v1`), [architecture](../../docs/architecture.md) (code map), and
`CLAUDE.md` (a short rule: every sound the page plays goes through the ceiling).

## Out of scope

- A ceiling over computer voices, or anything else outside the page.
- Measuring or limiting how loud your speakers or headphones actually are.
- Evening out loudness between people, or making quiet sounds louder.
- Placing screen sound, the robot voice, or chimes, and front and back or distance.
- Choosing how far screen sound drops, or how soon.
- Telling others your places or settings, or changing anything that's sent.
- Any server or protocol change.

## Acceptance criteria

"Measured" means read from the samples that leave the page's last sound stage, in a browser
test that renders them (an `OfflineAudioContext` or a tap on that stage).

### Ceiling

1. For each of the five steps, no measured sample is above the step's level (within 0.01 dB)
   for: a full-scale sine and square wave at 500%, a full-scale burst that starts after
   silence (measured from its first sample), and four such sounds at once, on both channels.
2. The same holds for sound from each source: a streamed voice, a voice on call audio, screen
   sound, the robot voice, each chime, the speaker test, and the ceiling's test. No audible
   path reaches the speakers around the stage (a share's silent tap isn't one). A test fails if
   one is added.
3. At each step below **No limit**, from 0.2 s after a steady full-scale 440 Hz tone at 500%
   starts, its peak is within 3 dB under the step's level, and fewer than 1% of its samples sit
   at the level.
4. A tone at -36 dBFS comes out at every step within 0.5 dB of its level at **No limit**.
5. At **No limit**, the output of a given input differs from today's output, clipped at
   0 dBFS, by no more than 0.1 dB.
6. The stage adds at most 10 ms of delay.
7. Changing the step while a loud tone plays takes effect within 0.1 s.
8. The step survives a reload, follows in a second tab without one, and isn't changed when
   another setting is saved. An unknown stored value gives **No limit**.
9. The ceiling holds after the speakers are changed, including where the sound goes through an
   `<audio>` element (Firefox's way).
10. **Test** rises from silence, lasts 1.5 s, and peaks, measured at the output, at the
    step's level (-6 dBFS at **No limit**) within 1 dB. While it plays the button reads
    **Stop the test**. Pressing it, moving the slider, or closing Settings stops the tone.
    Moving the slider plays nothing.
11. Settings shows both lines under the slider, word for word, in a room and in the lobby.
    Choosing a step changes no voice setting.

### Left and right

12. With the switch off (the start), no place slider shows, and a voice's two channels are as
    today.
13. With it on and three friends' microphones on, they're at left 60, right 60, and center, in
    join order. A fourth goes to left 30.
14. A friend who turns their microphone off and on, is muted and unmuted, or reconnects keeps
    their place, and no one else's place changes when someone joins or leaves.
15. A voice whose two channels are the same measures, at center, the same on both as with the
    switch off (within 0.5 dB). At full left, the left channel is unchanged (within 0.5 dB) and
    the right is below -60 dBFS. Full right mirrors it.
16. A moved slider places the voice at once, on a call voice and on a streamed one, and the
    place holds when the voice changes from one to the other.
17. The choice survives a reload and a rejoin under another name. **Auto** removes it, puts
    the voice in the automatic place it held, and leaves focus on the slider. Changing that
    friend's volume or mute keeps the place.
18. Each channel of screen sound, chimes, and the robot voice is as with **Spread voices** off,
    wherever voices are placed.

### Quieter screen sound

19. With the switch on and the ceiling at **No limit**, a friend's voice at -20 dBFS lowers a
    quiet screen sound at 100% by 12 dB (within 1 dB) within 0.4 s, and it's back to within
    1 dB between 1 s and 2 s after the voice stops.
20. It stays down through gaps of 0.5 s between words.
21. Screen sound doesn't drop for: your own voice, a muted voice, a voice at 0%, a voice below
    -40 dBFS, a click of 10 ms, the robot voice, or a chime.
22. With the switch off (the start), a friend talking changes no screen sound. Turning it off
    while screens are down brings them back within 0.6 s.
23. It works with the page hidden.
24. The volume slider, the stored volume, and the mute state don't change while screen sound is
    down.

### Everywhere

25. Changing any of the three sends no WebSocket or data channel message and no request that
    wouldn't have been sent anyway, and no other page in the room changes.
26. Every new control has the name and value in the
    [table](#neurodivergent-accessibility), is reachable by Tab with a visible focus ring, and
    works from the keyboard.
27. At 360 pixels wide and at 1440x900, in the room and in full screen, nothing new is clipped
    or covers another control, in all eleven themes.
28. No browser test page records a content security policy error, `recorder.cjs`'s rules hold,
    and the server and protocol are unchanged.
29. `evening.test.cjs`'s moments include turning each switch on and off and changing the
    ceiling.
30. The existing tests pass.

## Checks only a person can do

1. On headphones, turn on **Spread voices** with two or more friends talking. Each voice is
   easy to tell apart, none is uncomfortably far to one side, and a moved slider does what it
   says.
2. On stereo speakers and on a laptop's own speakers, say whether placing still helps.
3. Try each ceiling step against a loud video and a friend shouting. Nothing jumps out, and
   loud sound doesn't crackle or pump.
4. Say whether the five steps are usefully far apart, and whether **Test** is comfortable.
5. With a video playing and a friend talking, say whether 12 dB and the timing feel right.
6. With a sharer on open speakers, check that their screen's own sound doesn't keep it turned
   down.
7. In Firefox and on a phone, check that sound plays, is limited, and stays in step with the
   picture.
8. Ask neurodivergent people whether anything here is startling or confusing.
