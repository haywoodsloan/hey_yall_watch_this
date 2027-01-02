# Sound comfort

Settings for making the room's sound easier to listen to, for people with auditory processing
disorder, misophonia, or other sound sensitivity: three presets that shape what you hear, and
two ways to clean up friends' microphones. All of it changes only what you hear. Nothing about
it is sent to anyone.

Design source: [Sound comfort decisions](https://claude.ai/artifact/DRuJ1uZkyhEeNEq3hGGtZo).
Its decisions are fixed. Where it was silent or not yet agreed, the choice made here is marked
**(choice)**. It builds on [playback mix](../004-playback-mix/spec.md).

| Mockup | Shows |
| --- | --- |
| [The panel](images/sc-1-panel.png) | One **Sound comfort** part of Settings with two headings. |
| [Per friend](images/sc-2-per-friend.png) | A **Cleanup** button on a friend's row, and the two switches it opens. |

The mockups are simplified. Match their layout and behavior, not their pixels. Where a mockup
and this text differ, follow this text, and see
[where the design differs from the page](#where-the-design-differs-from-the-page).

## Words used here

| Word | Means |
| --- | --- |
| Voice | A friend's microphone as it plays on your page. |
| Screen sound | The sound of a shared screen you watch. Settings calls it **Shared audio**. |
| Room sounds | The robot voice, and the join, stream, and chat message chimes. |
| Preset | **Even out loudness**, **Gentler sound**, or **Clearer speech**. |
| Cleanup | **Voice gate** and **Extra noise cancelling**, on friends' voices. |
| Usual settings | The cleanup switches in Settings, which every voice follows unless its row says otherwise. |
| Own settings | A friend's cleanup switches, set on their row. |
| dBFS | Decibels below the loudest a digital sound can be. A tone's level here is its peak. |

## The controls in Settings

A **Sound comfort** part ends the **Sound** section, just before **Streaming**, with the line
"Changes only what you hear." **(choice)** It has two headings. There's no new toolbar button.
Settings opens from the lobby too, and everything works there.

| Control | Heading | Kind | Starts as | Line under it |
| --- | --- | --- | --- | --- |
| **Which sounds** | How things sound | One of **All sound**, **Friends' voices**, **Shared audio** | **All sound** | None |
| **Even out loudness** | How things sound | Switch and **Strength** | Off, **Medium** | Brings loud and quiet closer together. |
| **Gentler sound** | How things sound | Switch and **Strength** | Off, **Medium** | Softens sharp, high sounds. |
| **Clearer speech** | How things sound | Switch and **Strength** | Off, **Medium** | Brings out the parts of speech that carry words. |
| **Voice gate** | Clean up friends' mics | Switch and **Strictness** | Off, **Automatic** | Silences a friend's mic between their words. |
| **Extra noise cancelling** | Clean up friends' mics | Switch and **Strength** | Off, **Medium** | Takes noise out of friends' mics. Cleans up to 4 voices at a time. |

- A slider shows only while its switch is on. **(choice)** Turning the switch off keeps the
  slider's step.
- **Strength** has three steps: **Light**, **Medium**, and **Strong**. **Strictness** has
  three: **Gentle**, **Automatic**, and **Strict**. **(choice)** The step's word shows beside
  the slider's name.
- Each change applies as you make it, to sounds already playing, within 0.2 s, except while a
  file [loads for the first time](#loading). No switch or slider plays a sound.
- The dialog already scrolls inside itself on a small window, and these scroll with it.

## How things sound

The three presets mix any way. **Which sounds** picks what all three act on.

| Which sounds | Voices | Screen sound | Room sounds |
| --- | --- | --- | --- |
| **All sound** | Yes | Yes | Yes |
| **Friends' voices** | Yes | No | No |
| **Shared audio** | No | Yes | No |

- **All sound** covers the join and stream chimes too, as well as the robot voice and the chat
  message sound. **(choice)**
- The speaker test and the ceiling's test are never shaped, so they test what they say.
- A computer voice can't be shaped. Under **Which sounds**, Settings says: "Your computer's
  voices can't be shaped."

### What each preset does

**Even out loudness** turns loud sounds down and quiet ones up, around -24 dBFS. Each voice,
each screen, and each room sound is evened on its own, so a quiet friend comes up even while a
loud one talks. **(choice)** For a steady tone:

| Comes in at | Light | Medium | Strong |
| --- | --- | --- | --- |
| -12 dBFS | -16 | -18 | -21 |
| -24 dBFS | -24 | -24 | -24 |
| -36 dBFS | -32 | -30 | -27 |
| -60 dBFS | -60 | -60 | -60 |

- No sound is turned up by more than 9 dB, and nothing under -54 dBFS is turned up at all.
  Faint breathing, chewing, and key noise don't get louder.
- It turns down at once, from the first sample of a sudden sound, so a bang after quiet talk
  is never let through at the quiet talk's boost. It comes back up smoothly over about 0.5 s.
- A louder sound in never comes out quieter than a softer one.
- Don't build it on `DynamicsCompressorNode` alone: it adds gain of its own and lets the first
  milliseconds through.

**Gentler sound** lowers the high frequencies. **Clearer speech** lifts the band around
2.5 kHz, and takes out rumble below about 120 Hz.

| Change to a tone | Light | Medium | Strong |
| --- | --- | --- | --- |
| Gentler sound at 8 kHz | -6 dB | -10 dB | -13 dB |
| Gentler sound at 500 Hz | none | none | none |
| Clearer speech at 2.5 kHz | +3 dB | +6 dB | +9 dB |
| Clearer speech at 100 Hz | -5 dB | -5 dB | -5 dB |
| Clearer speech at 500 Hz | about +0.3 dB | about +0.5 dB | about +0.7 dB |

With both on, their changes add up.

The presets run in this order: **Gentler sound**, **Clearer speech**, then **Even out
loudness**, so evening works on what the other two made. **(choice)** **Even out loudness**
gives both ears the same gain, set by the louder of the two, so nothing shifts sideways.

## Clean up friends' mics

Cleanup works on voices only, however they arrive: call audio or the stream, direct or
relayed. Screen sound and room sounds are never gated or noise cancelled. Your own microphone
keeps its present noise cancelling, unchanged.

### Voice gate

The gate silences a voice while it's below a threshold.

| Strictness | Opens at |
| --- | --- |
| **Gentle** | -55 dBFS |
| **Automatic** | 10 dB above that voice's quietest moment in the last 5 s, but no lower than -55 and no higher than -35 dBFS |
| **Strict** | -35 dBFS |

- These levels are RMS over 10 ms, of the voice as it arrives (after noise cancelling where
  that's on), before your volume for it. **(choice)**
- **Automatic** learns only from heard stretches. A stretch is heard when it, and every stretch
  within 50 ms before and after it, is at -80 dBFS or above. A voice often starts with, or
  pauses in, digital silence, and a stretch that is partly silent reads far quieter than the
  noise it starts, which would hold the threshold low and let that noise through for 5 s.
  Stretches before the voice's first count as silent.
- **Automatic** uses -55 dBFS while the last 5 s hold less than 1 s of heard stretches: as a
  voice starts, and again after a long silence, so a quiet friend's first word back isn't
  measured against itself.
- It opens before the sound that opens it plays (10 ms of look-ahead), so first syllables
  aren't clipped. It stays open 0.25 s after the sound drops, then closes over 0.15 s.
- Closed, the voice is at least 40 dB down.
- Each voice has its own gate.

### Extra noise cancelling

This runs RNNoise, the page's **Standard** noise cancelling, on each friend's voice as it
arrives. **(choice)** DeepFilterNet isn't used: it needs a 10 MB download and a worker for
each voice.

| Strength | Steady noise is lowered by |
| --- | --- |
| **Light** | 6 dB |
| **Medium** | 12 dB |
| **Strong** | 30 dB or more |

- Lower strengths mix the cleaned voice with the voice as it came. Both must be lined up to
  the sample, or the mix sounds hollow. The cleaned one is 30 ms behind what went in
  (measured), not the 10 ms that `denoise.worklet.js` says.
- It uses the same worklet and `rnnoise.wasm` as your own microphone's noise cancelling. See
  [loading](#loading).
- Where the page can't run it (`canDenoise`), the switch is off and out of use, and its line
  says "This browser can't cancel noise here."
- If it fails to load, or stops, voices play as they came, the line says "Noise cancelling
  couldn't start.", and switching it off and on tries again.

#### The limit of 4

At most 4 voices are noise cancelled at once. **(choice)** One voice took about 4% of a core
on the build computer, and the cost adds up per voice on the one thread that plays all the
sound. A slow computer running eight would break up.

- Voices whose own settings ask for it come first, then the rest, each in join order.
- A voice beyond the limit plays without noise cancelling. Its gate and presets still work.
  Its row says "Noise not cancelled: 4 voices at a time." once opened.
- When a place frees up (a mic goes off, is muted by you, or a person leaves), the next voice
  takes it. A voice you muted or turned to 0% takes no place.

### A friend's own settings

- A friend's row has a **Cleanup** button while their microphone is on. **(choice)** Your own
  row has none.
- Pressing it opens, under their sliders, the **Voice gate** and **Extra noise cancelling**
  switches, showing what applies to that friend now. Pressing it again closes them. The open
  state isn't stored.
- Flipping either switch gives that friend own settings: both switches as they then stand.
  Later changes to your usual switches don't move them. The sliders' steps always come from
  Settings, so a row has no sliders.
- **Use my usual settings** shows only for a friend with own settings. It removes them, and
  focus moves to **Cleanup**.
- With own settings, **Cleanup** takes the theme's accent color and a dot before its word, so
  color isn't the only sign. **(choice)**
- Own settings are remembered for that person in this browser, across names, rejoins, and
  rooms, as their volume is. A friend with no card (an older page) keeps them for this visit.
  A choice you make before their card arrives wins over remembered settings, and is saved, as
  a place is.
- The button sits at the right of the name's line. It never leaves a name under 100 px wide:
  where it would, it takes a line of its own under the name. **(choice)**

## Loading

Nothing loads until a sound needs it. A switch turned on in the lobby, or in a room with no
such sound, loads nothing until the first sound it acts on plays, and so does a setting that's
already on as you enter a room. **(choice)**

| Setting | Loads, on first use |
| --- | --- |
| **Gentler sound**, **Clearer speech** | Nothing |
| **Voice gate**, **Even out loudness** | The comfort worklet, a new file of the site |
| **Extra noise cancelling** | The noise cancelling worklet and `rnnoise.wasm` |

Until a file has loaded, the sound plays as it came for what needs it. If the comfort worklet
fails to load, or stops, the switches that need it say "Couldn't start.", and switching one off
and on tries again. A friend's row shows the same words, or "Noise cancelling couldn't
start.", under a switch their own settings turned on, and that switch retries the same way.

## Where it all sits in the sound's path

```
voice:   source -> noise cancelling -> gate -> [meter] -> presets -> volume -> [place] --+
screen:  source ---------------------------------------> presets -> volume -> duck bus --+-> limiter -> ceiling -> speakers
room:    source ---------------------------------------> presets -> [Reading volume] ----+
```

Only the robot voice has a **Reading volume**. It comes after the presets, so **Even out
loudness** can't undo it. A chime goes from the presets straight to the limiter.

The sound that covers a gap (`conceal` in `engine/watch.js`) enters at the front of that link's
chain, like any other sound, so it's cleaned and shaped too. It connects to the meter today,
which would skip cleanup.

This order is what makes it compose with [playback mix](../004-playback-mix/spec.md):

- **Ceiling.** Still last. Every preset and cleanup stage is ahead of it, so no setting here
  can make anything pass it, also **Clearer speech** at a volume of 500%.
- **Quieter screen sound.** Presets come before the duck bus, so the drop stays 12 dB and
  **Even out loudness** can't raise a ducked screen back up. A friend counts as talking by
  their voice after cleanup, and before the presets. Noise that the gate or noise cancelling
  removes no longer turns screens down.
- **Spread voices.** Cleanup and presets come before the volume and the place, so both work as
  today. Noise cancelling mixes a voice to mono, as placing does.
- **Volume and mute.** Unchanged. A preset never moves a slider.
- **Mic meter.** A friend's microphone icon shows their voice after cleanup, which is what you
  hear. **(choice)**
- **Everything off** (the start). No new stage is in any path, and the sound is exactly as
  before this change. Nothing new is loaded.
- **Delay.** Noise cancelling adds 30 ms to a voice, and the gate 10 ms. The presets add none.
  Screen sound and pictures aren't delayed, so they stay in step.
- All processing runs on the audio thread, so it goes on while the page is hidden. Nothing
  runs from a page timer. Worklets are real files (CSP).
- A voice that moves between call audio and the stream keeps its cleanup, and is never heard
  twice. A watch that ends disconnects its nodes and stops its suppressor.

## Stored settings

| What | Where |
| --- | --- |
| The switches, slider steps, and **Which sounds** | `hywt.comfort`, a key of its own, so an older tab saving settings can't drop it. Other open tabs follow at once. **(choice)** |
| A friend's own settings | `hywt.people.v1`, with that person's volume. |

Own settings are one value holding both switches. It's kept with both off too, which differs
from having none, so `person-prefs.js` mustn't drop it as a default. Saving that friend's
volume, mute, or place keeps it, and like a place, it alone doesn't count as a saved volume.

An unknown stored value counts as the start value.

## Edge cases

| Case | What happens |
| --- | --- |
| A steady noise above -35 dBFS on a friend's mic | The gate stays open. Turn on noise cancelling, or mute them. |
| A very quiet friend with **Strict** | Parts of their words are cut. Use **Automatic**, or **Gentle** on their row. |
| A friend plays music through their mic | The gate and noise cancelling may eat parts of it. Set their row's switches off. |
| A friend's own noise cancelling is on | Yours runs on top. It's off until you ask. |
| A friend joins while the gate is on **Automatic** | -55 dBFS until 1 s of their sound is heard. |
| A friend's mic is digitally silent for over 4 s, then sends noise | The noise passes for about 1.4 s while **Automatic** learns it. |
| A voice's watch is made again (a lost connection) | **Automatic** learns that voice again. |
| You turn cleanup on while someone talks | No more than 50 ms of their voice is lost or repeated. |
| A fifth voice wants noise cancelling | It plays without. See [the limit](#the-limit-of-4). |
| **Even out loudness** and a soft chime | The chime is evened like any sound, and stays under the ceiling. |
| **Shared audio** picked and no one is sharing | Nothing changes until someone does. |
| An older tab saves a friend's volume | It may drop their own settings. |
| The browser refuses storage | Choices last for this page load. |
| The browser has no `AudioWorklet` | Even out, the gate, and noise cancelling are off and out of use, with "This browser can't do this." Gentler and Clearer work. |

## Neurodivergent accessibility

- **Opt in.** Everything starts off.
- **No surprises.** Turning a switch on plays nothing. **Even out loudness** turns a sudden
  loud sound down from its first sample, and doesn't raise faint mouth or key noises.
- **Predictable.** Fixed steps, the same result for the same sound. Only **Automatic** adapts,
  and it says so. Nothing turns itself on or off.
- **Words, not numbers.** Every slider step has a name, and every switch a plain line.
- **Less on screen.** A slider shows only when it does something, and a friend's switches only
  when asked for.
- **Easy to undo.** Each switch turns its feature off at once, and **Use my usual settings**
  clears a friend's in one press.
- **No time pressure.** Nothing expires or asks for an answer.
- **Keyboard.** Every control is reachable by Tab with a visible focus ring. **Which sounds**
  moves with the arrow keys, and sliders with the arrow keys, Home, and End.

| Control | Accessible name | Value or state read |
| --- | --- | --- |
| Which sounds | "Which sounds", a radio group | The chosen one |
| Each preset switch and cleanup switch in Settings | Its label | On or off, described by its line |
| Each slider | "Even out loudness strength", "Gentler sound strength", "Clearer speech strength", "Voice gate strictness", "Noise cancelling strength" | The step's word |
| Cleanup | "Cleanup for Sam's mic", or "Cleanup for Sam's mic, own settings" | Expanded or collapsed |
| A row's switches | "Voice gate for Sam", "Extra noise cancelling for Sam" | On or off |
| Link | "Use my usual settings for Sam" | |

New controls take their colors from the theme: all eleven, `prefers-contrast: more`, and
forced colors.

## Where the design differs from the page

Checked against this branch (7547354).

| The design says | The page | This spec |
| --- | --- | --- |
| Settings is a small box, "Sound > Sound comfort", with **Done**. | One dialog with **You**, **Appearance**, **Sound**, and **Streaming**. | A part at the end of **Sound**. |
| Switches sit to the right, and slider tracks fill. | The switch is before its name, and tracks don't fill. | Follow the page. |
| Each friend has **Volume** and **Left**/**Right** rows. | Rows are **Screen** and **Mic** with mute buttons, only while on, and the place slider only with **Spread voices**. | Cleanup doesn't change them. |
| A **Cleanup** button on each row. | A friend with their mic off has no sound rows. The head line also holds warnings, tags, and the owner's two buttons. | Only while the mic is on, wrapping when tight. |
| Orange means own settings. | Orange is Dark's accent. Other themes differ, and color alone isn't enough. | The accent and a dot. |
| The toolbar has Quality, Stream audio, and See my screen (16e8003). | This branch has all of them. | Unchanged. |
| The panel scrolls on small windows. | It already does. | Nothing to add. |
| **All sound** covers the robot voice and the chat sound. | They play through the limiter, and so do the join and stream chimes and both test sounds. | The chimes are covered, the tests aren't. |
| The ceiling comes last. | It does: every sound goes into the limiter, then the ceiling stage. | Kept. |
| Presets and cleanup work on call audio and streamed sound. | Both meet in `outlet` (`engine/watch.js`). | Cleanup goes ahead of the meter there. |
| Extra noise cancelling must not overload a slow computer. | Each RNNoise voice costs about 39 ms of audio thread time per second on the build computer. | At most 4. |

Playback mix left evening out loudness, and making quiet sounds louder, out of scope. This
change adds them as **Even out loudness**. The ceiling's promise is unchanged.

## Docs

Update in the same change: [features](../../docs/features.md) (the controls, the people panel,
and **Settings**), [streaming](../../docs/streaming.md) (the sound's path),
[security](../../docs/security.md#what-the-browser-keeps) (`hywt.comfort`, and own settings in
`hywt.people.v1`), [architecture](../../docs/architecture.md) (code map),
[testing](../../docs/testing.md), and `CLAUDE.md` (a short rule: the order of the sound's path).

## Out of scope

- Shaping computer voices, or anything outside the page.
- Changing what you send. Your microphone and your screen's sound go out as before.
- DeepFilterNet on friends' voices, and more than 4 noise cancelled voices.
- Removing particular sounds, such as chewing, typing, coughs, or sneezes, while a friend talks.
- Frequency by frequency controls, presets of your own, or settings per screen.
- Own settings for presets, or own slider steps for one friend.
- Telling others your settings, and any server or protocol change.

## Acceptance criteria

"Measured" means read from the samples that leave the page's last sound stage, with the
ceiling at **No limit** and volumes at 100% unless said, in a browser test that renders them.
"Change" means the level with the setting minus the level of the same input with everything
off. Speech is the robot voice's, and noise is seeded white noise.

### Everything off

1. With everything off (the start), measured output for a voice, a screen, the robot voice,
   and each chime is within 0.1 dB of this branch before the change, with no added delay, and
   entering a room loads no file it didn't before.

### Presets

2. **Even out loudness**: for a steady 440 Hz tone at -12, -24, -36, and -60 dBFS, the change
   is the [table](#what-each-preset-does)'s output minus its input, within 1.5 dB, from 1 s
   after it starts, at each strength.
3. **Even out loudness** at **Strong**: after 2 s of a -36 dBFS tone, a tone at -12 dBFS that
   starts at once has no sample more than 0.5 dB above its settled level, on either ear.
4. **Even out loudness**: with a -12 dBFS voice and a -36 dBFS voice playing together, each
   gets the change it gets alone (within 1 dB). With it on, halving a voice's volume, or
   **Reading volume**, still lowers that sound by 6 dB (within 1 dB), and a stereo screen
   sound keeps the level difference between its ears (within 0.1 dB).
5. **Gentler sound**: the change at 8 kHz is within 1.5 dB of the table at each strength, and
   within 0.5 dB at 500 Hz, for a -24 dBFS tone.
6. **Clearer speech**: the change at 2.5 kHz is within 1 dB of the table at each strength, at
   100 Hz is -5 dB within 1.5 dB, and at 500 Hz is under 1.5 dB, for a -24 dBFS tone.
7. **Which sounds**: a voice, a screen, the robot voice, and each chime change or stay (within
   0.1 dB) exactly as its [table](#how-things-sound) says, for each of the three choices. The
   speaker test and the ceiling's test never change.

### Voice gate

8. **Automatic**, with speech at -24 and again at -36 dBFS RMS, each with no noise and with
   noise at -55 dBFS RMS, and -24 also with noise at -45: at least 98% of the speech stretches
   change by less than 1 dB. The first stretches of sentences count too: toward the 98%, not
   each required. A speech stretch is
   10 ms in which the speech alone, without the noise, is within 20 dB of its level. It holds
   also for speech that returns after earlier speech and 7 s of digital silence.
9. In the same runs, from 2 s after the voice's sound starts or returns after digital silence,
   stretches more than 0.5 s from any speech stretch come out at least 40 dB below their input, or below -80 dBFS.
10. Noise alone at -45 dBFS RMS passes with **Gentle** and is at least 40 dB down with
    **Automatic** (from 2 s after it starts) and **Strict**. **Automatic** holds that after 7 s of
    digital silence too, with the noise starting at sample offsets 0, 1, 127, 240, and 479
    within a 10 ms stretch, both at once and with a 50 ms fade-in. A tone at -20 dBFS passes at
    all three.
11. A screen's sound and every room sound are unchanged by the gate and by noise cancelling.

### Extra noise cancelling

12. Noise at -30 dBFS RMS on a voice, from 1 s after it starts, is lowered by 6 dB (within
    1.5) at **Light**, 12 dB (within 2) at **Medium**, and at least 30 dB at **Strong**.
13. Speech alone at -24 dBFS RMS keeps its level within 2 dB at each strength.
14. The cleaned and uncleaned parts are lined up: noise alone at **Medium** (only the uncleaned
    part is left) and speech alone at **Strong** (only the cleaned part) each come out 30 ms
    after they went in, within 1 ms.
15. It delays a voice by at most 31 ms, the gate by at most 11 ms, and both by at most 42 ms.
16. With six friends' mics on, exactly four voices are noise cancelled, own settings first and
    then join order. Turning one of the four off moves the next one in. The other two rows say
    why.

### Both kinds of arrival

17. Criteria 2, 10, and 12 hold for a voice on call audio and a streamed voice, and the setting
    holds when a voice changes from one to the other, heard once.

### With playback mix

18. At every ceiling step, with every preset at **Strong**, no measured sample is above the
    step's level (within 0.01 dB) for the inputs of playback mix's criterion 1.
19. With **Quieter screen sound** on and **Even out loudness** at **Strong**, a voice at
    -20 dBFS lowers a screen by 12 dB (within 1 dB), measured against the same screen with no one
    talking.
20. With the gate on, noise at -38 dBFS RMS on a friend's mic, too low to open **Automatic**,
    doesn't lower screen sound from 4 s after it starts, though it does with the gate off.
21. With **Spread voices** on, a voice with every preset and both kinds of cleanup stays in its
    place: the far ear's level follows the place as it does with everything off.
22. All playback mix criteria still pass with everything here off.

### Controls

23. Settings shows the part, the two headings, and the lines, word for word, in a room and in
    the lobby. A slider is there only while its switch is on.
24. A row's switch gives that friend own settings and doesn't follow later usual switches.
    It changes no one else's sound, except where [the limit of 4](#the-limit-of-4) moves a
    noise cancelling place. **Use my usual settings** removes them.
25. Own settings, also with both switches off, survive a reload, a rejoin under another name,
    and a change to that friend's volume or mute. The settings in
    `hywt.comfort` survive a reload, follow in a second tab, and aren't changed when another
    setting is saved.
26. **Cleanup** shows only on a friend's row with their mic on, has the dot and accent only
    with own settings, and each name is as wide with it as without it, or at least 100 px.
27. Every new control has the name and state in the
    [table](#neurodivergent-accessibility), is reachable by Tab with a visible focus ring, and
    works from the keyboard.
28. At 360 pixels wide and at 1440x900, in the room and in full screen, nothing new is clipped
    or covers another control, in all eleven themes.

### Everywhere

29. Changing any setting here sends no WebSocket or data channel message, and no other page in
    the room changes. The only new requests are the ones under [loading](#loading), on first
    use.
30. Cleanup and presets work with the page hidden.
31. Switching the gate or a preset during a steady -20 dBFS tone leaves no gap over 50 ms.
32. No browser test page records a content security policy error, `recorder.cjs`'s rules hold,
    and the server and protocol are unchanged.
33. `evening.test.cjs`'s moments include turning each preset and cleanup switch on and off.
34. The existing tests pass.
35. In Firefox (`tests/web/browsers/firefox.test.cjs`), an offline render, which makes no
    audible output, shows the gate closing on noise, **Even out loudness** turning a -12 dBFS
    tone down, and noise cancelling lowering noise, each as in criteria 2, 10, and 12. It may
    await `denoiser()` before rendering: in Playwright's Firefox 159 the ready message arrives
    without it (checked).

## Checks only a person can do

1. With friends talking, try each preset at each strength. Say which steps help, whether
   **Even out loudness** pumps or hisses, and whether **Gentler sound** leaves speech clear.
2. Try all three presets together, on voices and on a loud video.
3. With a friend who types, chews, or breathes into their mic, try each gate strictness. Check
   that no first or last syllables go missing.
4. Say whether extra noise cancelling at each strength sounds natural, or hollow or watery.
5. On a slow laptop or a phone, with 4 friends talking and noise cancelling on, listen for
   crackles or gaps for 10 minutes.
6. In Firefox, check that cleanup and presets work and sound the same.
7. Ask people with auditory processing disorder or misophonia whether this helps, and whether
   anything is startling or confusing.
