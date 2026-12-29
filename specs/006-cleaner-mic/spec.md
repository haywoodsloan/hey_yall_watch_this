# Cleaner mic

Ways to send your friends less than your whole room: your microphone can close between words,
and it can mute your coughs and sneezes. A five second self-check lets you hear the result.
Noise cancelling moves off the toolbar into Settings, beside them. All of it happens on your
computer, to your own microphone, before anything is sent.

Design source: [Cleaner mic decisions](https://claude.ai/artifact/WGksEgj7wX4xjSaJSQFAun).
Its decisions are fixed, and so are the owner's later answers on the cough detector. Where
both were silent or not yet agreed, the choice made here is marked **(choice)**. It builds on
[sound comfort](../005-sound-comfort/spec.md).

| Mockup | Shows |
| --- | --- |
| [Settings](images/cm-1-menu.png) | The noise cancelling levels, **Only send my voice**, the cough switch, and **Record 5 seconds**. |
| [Self-check](images/cm-2-playback.png) | **Play**, **Record again**, and a progress bar. |

The mockups are simplified. Match their layout and behavior, not their pixels. Where a mockup
and this text differ, follow this text, and see
[where the design differs from the page](#where-the-design-differs-from-the-page).

## Words used here

| Word | Means |
| --- | --- |
| Sent sound | Your microphone's sound after all of this: what call audio and the stream take, and what your own microphone icon shows. |
| Gate | What **Only send my voice** does. The processor of friends' **Voice gate**, with a rule of its own. |
| Detector | The small classifier of our own that hears coughs and sneezes. |
| Self-check | Recording 5 seconds of your sent sound and playing it back to yourself. |
| Stretch | 10 ms of sound. |
| dBFS | Decibels below the loudest a digital sound can be. |

## The controls

Settings gets a **Noise cancelling** part in the **Sound** section, right after
**Microphone** and **Speakers**. **(choice)** It works in a room and in the lobby.

| Control | Kind | Starts as | Line under it |
| --- | --- | --- | --- |
| **Noise cancelling** | One of **Standard**, **Advanced**, **Off** | **Standard**, or what you chose before | Removes background noise like fans and typing from your mic. Turn it off for music. |
| **Only send my voice** | Switch | Off | Closes your mic between words |
| **Strictness** | Slider: **Gentle**, **Automatic**, **Strict** | **Automatic** | None |
| **Mute coughs and sneezes** | Switch | Off | Experimental |
| **Hear what friends hear** | Button **Record 5 seconds** | | None |

- **The toolbar button goes.** **Noise cancelling** and its menu leave the toolbar, so turning
  it off takes a few clicks. **Mic** stays. Every other toolbar button stays.
- **Strictness** shows only while **Only send my voice** is on. Its word shows beside its name.
- While noise cancelling is **Off**, a line under **Only send my voice** adds "Works best with
  noise cancelling on", whether the switch is on or off. **(choice)**
- Each change applies to an open microphone at once, on or off, without a new share.
- The three switches and levels are independent. The gate and the cough switch also work with
  noise cancelling **Off**. **(choice)**
- **Advanced** works as it does today: a one-time 10 MB download, Standard until it arrives,
  and a move back to Standard with a notice if it fails or the computer is too slow. The words
  the toolbar showed move under the choice: "Needs a one-time 10 MB download." while its files
  aren't kept, and how far the download is. **(choice)** Choosing it in the lobby stores the
  choice, and the download starts when a microphone is next opened. **(choice)**
- Choices are remembered in this browser. The new ones are kept in `hywt.mic-cleanup`, a key of
  their own, so an older open tab can't drop them, and other tabs follow at once. Noise
  cancelling stays where it is today. An unknown stored value counts as the start value.
  **(choice)**

## Only send my voice

While it's on, your sent sound is silent whenever your microphone is below a threshold. It's a
level gate, not voice recognition: a sound as loud as your voice passes, whatever it is.

Your mic's gate learns as the [voice gate](../005-sound-comfort/spec.md#voice-gate) does, from
the quietest moment it heard in the last 5 s, but opens much closer to it, so soft starts of
words get through. **(choice)** Friends' **Voice gate** is unchanged.

| | **Gentle** | **Automatic** | **Strict** |
| --- | --- | --- | --- |
| Opens above the quietest moment by | 2 dB | 3 dB | 4 dB |
| Never lower than | -65 dBFS | -65 dBFS | -62 dBFS |
| Never higher than | -42 dBFS | -40 dBFS | -38 dBFS |
| Until it has heard 1 s of sound | -65 dBFS | -65 dBFS | -62 dBFS |
| Stays open after the sound drops | 0.4 s | 0.25 s | 0.15 s |

- It opens 10 ms ahead of the sound that opens it, and closes over 0.15 s. Closed, it sends
  silence.
- It listens after noise cancelling.
- It adds 10 ms to your voice while on.
- What noise cancelling leaves of steady noise closes it. With noise cancelling **Off**, steady
  hiss closes it, but most fans and room noise hold it open, even perfectly steady pink noise
  and low fan noise. That's the price of keeping soft words. **(choice)**
- Your microphone stays open and your connection stays as it is. Nothing is sent to say the
  gate closed: friends hear silence and see your microphone icon empty.

## Mute coughs and sneezes

This switch ships only if the detector [passes the bar](#the-bar). If it ships:

- While on, the detector listens to your microphone and silences your sent sound while it
  hears a cough or a sneeze. Speech during a cough is silenced with it.
- **Cough muting adds no delay.** (The gate's own 10 ms is separate.) Muting can only start once
  the cough has started, so its first moment is sent. The design estimates 0.1 s. The
  [evaluation](#the-evaluation) measures it.
- The detector listens to your microphone before noise cancelling, and the muting happens
  after. Noise cancelling's own delay gives it a head start, and the level you choose doesn't
  change what it hears. **(choice)**
- Because it hears the cough that much early, it holds the mute that much longer, so the end
  of the cough isn't sent.
- Muting fades out and back over about 5 ms, so it doesn't click. It ends within 0.3 s of the
  end of the cough. One mute never lasts more than 3 s, and after that your sound passes for at
  least 0.5 s, so a mistake can't silence you for long. **(choice)**
- Nothing announces a mute. Your microphone icon empties while it lasts, because it shows your
  sent sound. **(choice)**
- It costs no more than 5% of one core, and its code and figures are no larger than 200 KB,
  loaded only when the switch is first used. It runs on the audio thread, so it works while the
  page is hidden.

## Self-check

The row reads **Hear what friends hear** and **Record 5 seconds**.

| State | The row shows | What happens |
| --- | --- | --- |
| Ready | **Record 5 seconds** | |
| Recording | "Recording", a progress bar, and **Stop** | 5 s of your sent sound is kept in memory. **Stop** ends early and keeps what there is. |
| Recorded | "After cleanup", **Play**, and **Record again** | **Record again** drops the old recording and starts a new one. |
| Playing | "After cleanup", **Stop**, **Record again**, and a progress bar | The recording plays on your chosen speakers. |

- With **Only send my voice** on, a self-check that opens the microphone starts recording about
  1.5 s later, once the gate has learned. Until then the row shows "Getting ready" and **Stop**,
  which closes the microphone and keeps nothing. **(choice)**
- What's recorded is your sent sound, taken before it's encoded, so your cleanup choices are in
  it. A change of choice doesn't alter a recording already made: record again.
- **With no microphone open**, in the lobby or a room, the button opens one as **Mic** would,
  records, and closes it when recording ends. Nobody hears it. It doesn't turn your mic on or
  change what a reload reopens. **(choice)** If you press **Mic** meanwhile, the microphone
  stays open and is yours as usual.
- In the lobby, it starts the page's sound clock and stops it again afterwards. If **Advanced**
  is chosen but not downloaded, it records with **Standard** and says "Recorded with Standard:
  Advanced isn't downloaded yet." **(choice)**
- **With your mic off** but still open, it records from that one and leaves it open.
- **With your mic on**, your friends hear you while it records, and a line says so: "Your
  friends hear you while this records." While it plays, your mic sends silence, so they don't
  hear the playback, and a line says "Your mic is paused while this plays." It resumes by itself
  0.3 s after playback ends, so the last of it isn't picked up. **(choice)**
- While it records or plays, and for 2 s after, the mic off notice hears nothing, so testing
  with your mic off never says "Your mic is off".
- Playback goes through the loudness limiter and ceiling only, like the speaker test. Sound
  comfort and ducking don't shape it, and it doesn't count as a friend talking. **(choice)**
- The recording is dropped when Settings closes, when you leave the room, and on reload.
  Closing Settings while recording or playing stops it.

## The order of your microphone's sound

```
mic -> browser (echo cancelling, gain) -+-> noise cancelling -> [gate] -> [cough mute] -> sent sound
                                        +-> [detector] ------------------------^
```

- Sent sound is the one thing every listener gets: call audio, the stream, and the relay.
  Nothing takes the microphone from anywhere earlier, except the detector, which only decides.
- The mic off notice listens to the sent sound, so it goes by what friends would have heard.
  A sound that doesn't open the gate doesn't raise it.
- Switching microphone or noise cancelling level keeps the gate and the detector.
- With both switches off, nothing new is in the path or loaded.
- Nothing runs from a page timer. Worklets are real files (CSP).

## Failures and loading

- With a switch on, nothing is sent from a newly opened microphone until that stage is in.
- A stage that isn't in after 5 s counts as failed.
- If a stage can't load, or stops, your sound goes on without it rather than falling silent.
  Its switch says "Couldn't start.", and in a room a notice says so once, for example "Only send
  my voice couldn't start, so your mic sends everything." Switching it off and on tries again.
  **(choice)**
- Where the browser has no `AudioWorklet`, the two switches and **Record 5 seconds** are out of
  use, with "This browser can't do this."

## Edge cases

| Case | What happens |
| --- | --- |
| A fan or room noise with noise cancelling **Off** | Most hold the gate open, even perfectly steady pink noise and low fan noise. Use noise cancelling. |
| Noise louder than about -41 dBFS that reaches the gate | The gate stays open. |
| You breathe near the mic | It passes at every step. |
| Loud typing near the mic | It may open the gate. Noise cancelling takes most of it out first. |
| You play an instrument or sing softly | Turn noise cancelling and both switches off. |
| Your mic opens in a noisy room | The noise passes for about 1.5 s while the gate learns it. |
| Your mic is digitally silent for over 4 s, then noisy | The noise passes for about 1.4 s while the gate learns it. |
| You change microphone | The gate learns the new one. |
| You turn a switch on while talking | No more than 50 ms of your voice is lost or repeated. |
| A friend coughs on your speakers | The browser's echo cancelling handles it, as today. |
| You laugh, sigh, or clear your throat | It should pass. The evaluation reports how often it doesn't. |
| Permission to use the mic is refused for the self-check | The same message as for **Mic**. The button stays. |
| Your microphone stops while recording | Recording ends and keeps what there is. |
| You turn **Mic** on or off during a self-check | It does what it says. The self-check goes on, on the same microphone. |

## Neurodivergent accessibility

- **Opt in.** Both switches start off. Noise cancelling stays as you had it.
- **No surprises.** No control plays a sound except **Play**. Recording never starts by itself,
  has no beeps or countdown tones, and never replays unasked.
- **Know before you're heard.** The lines say when friends hear you and when your mic pauses.
- **Hear yourself privately.** You can check how you sound with your mic off.
- **No time pressure.** A recording waits as long as Settings is open.
- **Predictable.** Named steps. The gate adapts only to your room's quiet, the same way every
  time.
- **Keyboard.** Every control is reached by Tab with a visible focus ring. The level radios and
  the slider move with the arrow keys. Focus never jumps to the page when a button changes its
  words: it stays on the button that took its place.

| Control | Accessible name | Value or state read |
| --- | --- | --- |
| Level | "Noise cancelling", a radio group | The chosen one |
| Each switch | Its label, described by its line | On or off |
| Strictness | "Strictness" | The step's word |
| Self-check buttons | "Record 5 seconds", "Stop recording", "Play recording", "Stop playing", "Record again" | |
| Progress | "Recording" or "Playback", a progress bar | Seconds done of seconds in all |
| Changes of state | A polite live region: "Recording", "Recording ready", "Playing", and the two mic lines | |

New controls take their colors from the theme: all eleven, `prefers-contrast: more`, and
forced colors.

## Privacy

- All processing is on your computer. No sound, recording, detection, or choice is sent
  anywhere, logged, or counted. There's no server or protocol change.
- The recording is only in the page's memory: never in storage, a file, or a request.
- A self-check with your mic off closes the microphone only if the self-check opened it.
- Nothing says which of these you use. A muted cough or a closed gate reaches friends as
  silence, which they may notice.
- The recordings used to teach and test the detector are public datasets. You record nothing,
  and none of them is committed or shipped.
- New files come from the site itself. The CSP is unchanged.

## The detector

It's a very small classifier of our own, taught from the data below. Its code and figures are
files of the site. It uses no third-party model or runtime.

### Data

The files are kept in `.claude/orchestrator/data/` and never committed or shipped.

| Data | Used for |
| --- | --- |
| VocalSound 16 kHz, its training split | Learning |
| VocalSound, its validation split | Tuning |
| VocalSound, its test split | Final test |
| Mini LibriSpeech `train-clean-5`, 4 of every 5 speakers | Learning (speech) |
| Mini LibriSpeech `train-clean-5`, the other speakers | Tuning (speech) |
| Mini LibriSpeech `dev-clean-2` | Final test only (speech) |
| ESC-50 `audio/*-24.wav` (coughing) and `audio/*-21.wav` (sneezing) | Final test only |

- Before anything is downloaded, `.claude/orchestrator/data/` is added to `.git/info/exclude`.
- No VocalSound or LibriSpeech speaker is in more than one of learning, tuning, and final test.
  The evaluation checks their speaker IDs, and moves any VocalSound speaker found in two splits
  wholly into the test split. ESC-50 has no speaker IDs. It's a separate collection, used only
  for the final test.
- COUGHVID is downloaded, for learning only, if the detector still misses the cough bar on the
  tuning data. The final test data never takes part in that decision.

The coughs and the speech were recorded very differently, and the detector must not learn that
difference instead of the cough. So:

- It hears nothing above 7 kHz.
- Coughs, sneezes, and speech get the same random changes in learning: level (-12 to +6 dB),
  tone (up to 6 dB up or down in any band), and noise (15 to 40 dB below the sound).
- VocalSound's laughs, sighs, sniffs, and throat clearing are taught as not a cough.
- Clips have low noise around them, not digital silence, and so does some of the speech.

The docs credit VocalSound (CC BY-SA 4.0), Mini LibriSpeech (CC BY 4.0), ESC-50 (CC BY-NC,
test only), and COUGHVID (CC BY 4.0) if it's used. The detector's figures are published under
CC BY-SA 4.0, with a license notice and these credits in a file beside them. **(choice)**

### The evaluation

The evaluation runs the same detector code and figures as the page, causally, so each decision
uses only sound already heard. Each clip is resampled to 48 kHz, at its own level, with 1 s of
low noise (white, -60 dBFS) before it and the same noise under it, and the detector starts
fresh. Speech is run as one continuous stream for each speaker, over the same noise. Muting is
timed as with noise cancelling **Off** and no gate, so the detector has no head start.

| Term | Definition |
| --- | --- |
| Active stretch | A stretch within 20 dB of the clip's loudest stretch. |
| Muted stretch | A stretch the muting lowers by 20 dB or more. |
| Caught clip | A cough or sneeze clip with more than half of its active stretches muted. A clip is one trial, however many coughs it holds. |
| False mute | A time the muting lowers speech by 6 dB or more. Times less than 0.5 s apart count as one. |
| False mutes per 10 minutes | False mutes ÷ all seconds of final test speech × 600. |
| Changed speech | The final test speech with the random changes above, from a seed fixed in the committed script before the final run. |
| Burst | A run of active stretches after at least 0.2 s without one. |
| Leak | The time from a burst's start to its first muted stretch, or the burst's whole length if none. |

### The bar

The switch ships only if all of these hold in one run of the final test:

| Measure | Data | Bar |
| --- | --- | --- |
| Coughs caught | VocalSound test coughs | At least 7 of 10 |
| Coughs caught | ESC-50 cough clips | At least 7 of 10 (28 of 40) |
| False mutes per 10 minutes | `dev-clean-2` | No more than 1.0 |
| False mutes per 10 minutes | `dev-clean-2`, changed speech | No more than 1.0 |

- Each cough set must pass on its own, so a large set can't carry a small one. **(choice)**
- **Sneezes** are held to the same 7 of 10 on each sneeze set. If coughs and false mutes pass
  but sneezes miss, the switch ships as **Mute coughs**, and every place that names it says
  coughs only. **(choice)**
- The detector's files are frozen before the final test, and the muting times live in one of
  those hashed files. Criteria 18 to 22, and the detector part of criterion 35, must already
  pass on the frozen files.
- The final test is run once. Any later change to what decides or times a mute needs a new
  test on data no final test has used. Without one, the switch is left out.

The run also reports, with no bar: leak (median and 95th percentile), the share of cough and
sneeze energy sent, the catch rates and false mutes with every clip 12 dB quieter, and how
often VocalSound's test laughter, sighs, throat clearing, and sniffs are muted.

The figures, the data's file counts, the detector files' SHA-256, and the verdict are written
to `specs/006-cleaner-mic/detector-results.md` and committed.

### If it misses the bar

The switch is left out: no control, no greyed-out row, no stored choice, no detector files, and
no muting code in the microphone's path. Everything else here ships.
`detector-results.md` records the figures and why, and the decisions log gets a line.

## Where the design differs from the page

Checked against this branch (1b95e1b).

| The design says | The page | This spec |
| --- | --- | --- |
| Settings has a side menu, **General**, **Sound**, **Noise cancelling**, and **Done**. | One scrolling dialog with **You**, **Appearance**, **Sound**, and **Streaming**. The design calls its menu illustrative. | A part of **Sound**. |
| Switches sit to the right. | A switch is before its name. | Follow the page. |
| The toolbar has no noise cancelling button, and also lacks Quality, Stream audio, and See my screen. | It has all four. | Only noise cancelling moves. |
| Noise cancelling is a choice of three in one row. | A toolbar toggle with a two item menu, and a line naming the level or the download. | Three radios, with the download words under them. |
| Standard and Advanced stay as they are. | The docs say Standard adds 10 ms. It adds 30 ms on and 10 ms off (measured in 005), so switching it jumps 20 ms. | Unchanged here. |
| Only send my voice closes the mic between words. | Nothing gates your own mic today. Friends' voices have a gate (`comfort.worklet.js`). | The same processor, on your microphone, opening closer to the room's quiet. |
| Closing the mic must not clip the start of words or quiet voices. | The friends' gate's rule clips soft starts of quiet words in noise. Standard noise cancelling itself removes some: about 1 in 5 first moments of a -36 dBFS voice in -45 dBFS noise. | A rule of its own, held to [criteria](#only-send-my-voice-1) at every step down to -36 dBFS. |
| Muting a cough may need a short delay. | The owner has since ruled out added voice delay for it. | No delay for cough muting, and its first moment leaks. The gate adds 10 ms. |
| The recording stays on your computer. | Nothing records today. The mic has one processing path, which call audio and the stream both take (`capture.js`'s `source`). | Record from that path's end. |
| Echo from speakers is handled by the browser. | The mic opens with echo cancelling, as said. | Nothing added. |

## Docs

Update in the same change: [features](../../docs/features.md) (the toolbar, noise cancelling,
**Settings**, the new controls, and the data credits), [streaming](../../docs/streaming.md)
(the microphone's path), [security](../../docs/security.md#what-the-browser-keeps)
(`hywt.mic-cleanup`, and the recording), [architecture](../../docs/architecture.md) (code map),
[testing](../../docs/testing.md) (the evaluation), and `CLAUDE.md` (a short rule: the order of
the microphone's path, and that the detector's files change only with a new evaluation).

## Out of scope

- Telling your voice from other people's or from noise as loud as it.
- Added echo cancelling, and any change to Standard or Advanced.
- Muting other sounds, such as throat clearing, sniffs, chewing, or typing.
- Muting friends' coughs on your side.
- A push to talk key.
- Saving, downloading, or sharing a recording, and hearing yourself live.
- Own words or sounds recorded to teach the detector.
- Any server or protocol change.

## Acceptance criteria

"Sent" means read from the samples of the sent sound, in a browser test that renders them or
feeds the microphone. Speech is the robot voice's, and noise is seeded white noise. Criteria
17 to 22 apply only if the switch ships.

### Controls

1. The toolbar has no noise cancelling button or menu, in a room at any width, and keeps every
   other button.
2. Settings shows the part, its controls, and its lines, word for word, in a room and in the
   lobby. **Strictness** is there only while **Only send my voice** is on, and "Works best with
   noise cancelling on" only while noise cancelling is **Off**.
3. Choosing **Standard**, **Advanced**, or **Off** switches an open microphone, on or off,
   without a new share, and the choice survives a reload. **Advanced** downloads nothing until
   chosen, shows its words and progress, and falls back to **Standard** as today.
4. The new choices survive a reload, follow in a second tab, and aren't changed when another
   setting is saved.
5. With both switches off, the sent sound of each level is within 0.1 dB of this branch before
   the change, with the same delay, and no new file is requested.

### Only send my voice

The speech for criteria 6 and 7 is at least 20 phrases, many starting with "f", "s", "h", or
"th", with 0.8 s between them. A **counted stretch** is one in which the clean speech is within
20 dB of its level and louder than any added noise, and what arrives at the gate is no more
than 6 dB below the clean speech. Sound under the noise, or already removed by noise
cancelling, isn't the gate's clipping.

6. At every **Strictness** step, with noise cancelling **Off** and **Standard**, speech at -24
   and -36 dBFS RMS, and no noise or white noise at -55 or -45 dBFS RMS: at least 98% of
   counted stretches change by less than 1 dB from the same run with the gate off. In the
   **Standard** runs, from 0.6 s after each phrase until 30 ms before the next, the sent sound
   is below -80 dBFS.
7. In the same runs, so do at least 95% of counted stretches in the first 50 ms after a pause
   of 0.5 s or more. Each of these runs has at least 100 counted stretches of that kind.
8. **Automatic** and **Strict**: white noise alone at -45 dBFS RMS, from 2 s after it starts,
   is at least 40 dB down with **Off** and with **Standard**.
9. A steady -20 dBFS tone passes at every step.
10. With **Advanced**, at **Automatic**, speech at -24 keeps at least 98% of its stretches
    within 1 dB of Advanced without the gate, and the gaps between sentences are silent (below
    -80 dBFS).
11. The gate adds at most 11 ms. Switching it during a steady -20 dBFS tone leaves no gap over
    50 ms.
12. A screen's sound, friends' voices, and room sounds are unchanged by every control here.

### Both kinds of listener

13. A listener on call audio and one on the stream both get the gated sound: noise that the
    gate closes on arrives at least 40 dB down for both, and speech arrives for both.
14. With the gate on, a newly opened microphone's first sent sample has already been through the
    gate. The same holds after a reload that turns the mic back on.
15. A gate that fails to load or stops leaves the mic sending, with "Couldn't start." and the
    notice, and switching it off and on tries again.
16. The mic off notice appears for speech that opens the gate, and not for noise it closes on.

### Coughs and sneezes

17. `detector-results.md` shows a run that meets [the bar](#the-bar), with the label the switch
    has, and a test fails if the shipped detector files' SHA-256 differ from the ones it names.
18. With the switch on and nothing detected, the sent samples are identical to those with it
    off, so cough muting adds no delay. The robot voice reading for 60 s is never muted.
19. With a test hook that marks a cough: the sent sound is at least 20 dB down within 10 ms of
    the mark, returns within 0.3 s of its end and not before the head start has passed, never stays muted over 3 s at a stretch, and
    each edge has no step between samples larger than the sound's own.
20. The detector processes 60 s of audio in Node in under 3 s.
21. It gives the same decisions for the same input, in Node and on the page, and decides
    nothing from sound it hasn't yet received.
22. Its files are requested only once the switch is used, total no more than 200 KB, and a
    failure behaves as criterion 15 says.

### Self-check

23. **Record 5 seconds** keeps 5 s (within 0.1 s) of the sent sound, after cleanup: noise the
    gate closes on is silent in it.
24. **Play** plays it once on the chosen speakers, within 0.1 dB of what was recorded with the
    ceiling at **No limit**, never above the ceiling otherwise, and unshaped by sound comfort or
    ducking.
25. In the lobby and in a room with the mic never turned on, the microphone's tracks are
    stopped when recording ends, no listener receives anything, and a reload opens no mic.
    Pressing **Mic** during it leaves the microphone open and shared. In the lobby, the sound
    clock is stopped again afterwards.
26. With the mic on, listeners hear it while recording, receive silence while it plays and for
    0.3 s after, and then hear it again. With the mic off, they receive nothing throughout, it
    stays open, and speech during recording or playback, or within 2 s after, raises no mic off
    notice.
27. The states, words, and buttons follow [the table](#self-check). Closing Settings, leaving,
    and reload drop the recording and stop recording and playback.
28. Recording and playing add no request, WebSocket message, data channel message, or stored
    item.

### Everywhere

29. Every new control has the name and state in the
    [table](#neurodivergent-accessibility), is reached by Tab with a visible focus ring, works
    from the keyboard, and keeps focus when its words change.
30. At 360 pixels wide and at 1440x900, in the room, full screen, and the lobby, nothing new is
    clipped or covers another control, in all eleven themes.
31. The gate and the detector work with the page hidden.
32. No browser test page records a content security policy error, `recorder.cjs`'s rules hold,
    and the server and protocol are unchanged.
33. `evening.test.cjs`'s moments include each control here, and a self-check.
34. The existing tests pass, with those that used the toolbar button using Settings instead.
35. In Firefox (`tests/web/browsers/firefox.test.cjs`), an offline render shows the gate
    closing on noise on your microphone's path, and, if it ships, the detector's decisions
    matching Node's.

## Checks only a person can do

1. With a friend listening, speak softly and normally with **Only send my voice** at each step.
   Say whether any first or last sounds of words go missing, especially "f", "s", "h", and
   "th", and whether the silence between words is comfortable or feels like a dropped call.
2. Type, rustle, and breathe near the mic with it on, and say what still gets through.
3. If the switch ships: cough, sneeze, and have a conversation for 10 minutes with it on. A
   friend says how much of each cough they hear and whether your speech was ever cut. Also
   laugh and clear your throat.
4. Try the self-check on headphones and on speakers, with your mic on and off. Say whether your
   friends hear any echo.
5. Check that the playback sounds like what a friend says they hear.
6. In Firefox, and on a phone, try both switches and the self-check.
7. Ask people who are sensitive to sound, or anxious about being heard, whether the self-check
   and the lines about being heard are clear.
