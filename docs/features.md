# Features

What the page does, feature by feature, with the reasoning behind the choices that aren't
obvious. Each section names the module to start reading from. The page's code is in
`web/js`, and its UI is in `web/js/ui`.

## Joining a room

The front page (`ui/lobby.js`) asks for a name, then creates a room or joins one by code or
invite link.

- **Straight from a link.** With a name remembered, an invite link joins at once and the
  room opens with a toast saying which name was used. A room with a password still asks
  for it, and a link to one says so (`#-CODE`), so the page asks before it connects.
  This happens only when a link is opened, never on the way back from a room, so a failing
  room can't loop. "Always ask for my name before joining" in Settings turns it off.
- **Reloading** brings you back into the room as the same person, without a second join
  sound ([how](protocol.md#reloading)).
- **Empty rooms wait.** A room stays open for 30 seconds after everyone leaves.
- **Notices.** The front page tells a browser up front what it can't do: share a screen
  (anything but Chromium), decode AV1, or play HEVC until something is installed or
  switched on. The HEVC and graphics-acceleration notices can be dismissed for good.

### Room rules

What a room may not be used for, and that it's for people 18 or older (`#rules-dialog` in
`index.html`). An app store asks an app that shows what other people share for rules, an age
check, and a way to [report someone](#reporting-someone).

- **Before your first room** in a browser, the dialog asks with **Agree**
  (`ui/rules-dialog.js`). The rules' first line says you must be 18 or older. That includes a
  room an invite link would join by itself. **Cancel** and Escape join nothing, and the ask
  starts on the heading, so a second Enter after **Join room** doesn't agree.
- **The browser remembers** the answer and sends it to nobody (`rules.js`). It asks again only
  when the rules change.
- **Rules**, under the front page and at the foot of Settings, opens the dialog to read.

A [TV](#on-a-tv) shows the same words in its front page's place.

### Reporting someone

Anyone but the room's owner has a flag on everyone else's row in the people panel
(`ui/report-dialog.js`). It asks what the report is about, breaking the room rules or child
abuse material, says what a report does, and starts on Cancel.

- **A report tells the room's owner** who reported whom, and for which of the two. The owner's
  page shows a notice and marks the person's row with a flag, beside the
  [kick button](#owner-controls). Acting on it is the owner's choice.
- **Child abuse material goes to the authorities too.** The site can't see what is shared in
  a room, so it can't report anything itself, and telling the owner tells no authority. The
  question says to call the emergency number if a child is in danger now. In the US, sexual
  abuse goes to the CyberTipline of the National Center for Missing & Exploited Children, which
  takes nothing else. Other abuse, and everything anywhere else, goes to the local police. It
  says not to save, record, or share what was seen, which can be a crime even to report it, and
  to write down the time and the names people used instead. The owner's notice carries the same
  help and stays a minute. Someone already reported for breaking the rules can still be
  reported for this.
- **Nobody else learns of it.** The report is [sealed for the owner alone](security.md#chat-cards-and-marks),
  so the site never sees it, the person reported isn't told, and nothing is kept or made public.
- **You're told what came of it.** The owner's page answers, and a notice says your report
  reached the owner. With no answer after a few tries, it says the report may not have, and you
  can report again (`reports.js`). After a report for child abuse material, the question says
  how to stop seeing it: hide the screen, or leave.
- **There's nobody to report the owner to.** The flag on the owner's row says so, and that you
  can hide their screen, mute them, or leave. It asks nothing and tells nobody in the room. It
  says how to reach the authorities, which is all anyone can do about an owner.

### Owner controls

The owner's row in the people panel has a filled star. On everyone else's row the owner
sees an empty star, which makes that person the owner, and a kick button. Both ask first,
and the question starts on Cancel. A kicked person can rejoin unless the room has a
password they don't know, and the question says so. A [TV](#on-a-tv) has no star: it can't
run a room.

Setting or changing the password makes everyone in the room type it. Until they do, their
stage asks for it, they see and send nothing, and **Mic**, **Share screen**, and the chat box
wait. The owner sees who hasn't typed it under their name, and can't make them the owner.
After a removal, everyone else leaves and joins again by a new invite link, and a chat message
still on its way comes back to its box unsent.

The password dialog can generate a strong password: twenty random letters and digits in
four groups, copied to the clipboard. The page doesn't keep a password once it's set. The
password fields are text fields drawn as dots, not `type="password"`, so browsers don't
offer to save a password that's different for every room.

## The stage

Tiles share one cell size. For every possible number of columns the page works out how
large each screen would be drawn and picks the layout that draws them largest
(`ui/grid.js`). A tile's frame has the picture's own shape, so the picture fills it to the
edge.

- A tile drawn larger than 960x540 device pixels asks for the full-quality layer. A
  smaller one shows the [world layer](streaming.md#two-video-layers).
- A hidden screen isn't decoded, and a stream that's both hidden and muted isn't received
  at all.
- With no screen to show, the stage says why (`ui/stage-empty.js`): nobody is sharing,
  only you are and your own view is off, or you've hidden every screen. It never says
  nobody is sharing while someone is.
- A sharer chooses whether their own screen shows as a tile (**See my screen**).

Volume runs from 0% to 500% per stream. Drag the slider, or click the percentage and type a
number, which also unmutes the stream. Everything plays through a limiter, so 500% is loud and
not clipped.

On a tile 200 pixels tall or less, the bar has mute without the volume slider (the people
panel has it), and **Reset zoom** reads **Reset**. It stays on one row where the tile is at
least 220 pixels wide, and wraps on a narrower one.

### Marks

Anyone can point and draw on a shared screen, their own included (`marks.js`, `ui/marks-*.js`).
Everyone who shows that screen sees each mark with its maker's name, at the same spot on the
picture, whatever the size or zoom. Marks are drawn over the picture by each page. They're
never on the real desktop or in the picture that's sent.

| Input | Does |
| --- | --- |
| Click or tap | Points: a ring and your name for 3 seconds. |
| **Draw**, then drag | Draws a line, which goes 5 seconds after you let go. |
| **Keep lines** | Lines you start stay until cleared. |
| **Clear mine** | Removes your marks from that screen, for everyone. |
| **Clear all** (your preview) | Removes everyone's marks from your screen. |
| **Marks: on** or **off** (your preview) | Turns marks on your screen on or off. The browser remembers it. |
| `D` with the picture focused | Turns **Draw** on or off. |
| With **Draw** on: arrows, Enter, and Space | Move a crosshair, point, and start or end a line. |

- [Focus](#focus) can hide other people's points and drawings, on your page alone.
- A click waits 300 ms for a second one, so a double click still fills the screen and points
  at nothing. A click on black, on an overlay, one that closes a note or menu, and one that
  only brings the window forward point at nothing.
- On a touch screen with **Draw** off, the first tap shows the overlays and a tap while they
  show points. In full screen, taps only show and hide the panels.
- With **Draw** on, one finger draws, two zoom, and a drag no longer moves a zoomed picture.
- A tile in the room that's at most 200 pixels tall and under 320 wide, or in full screen at
  most 200 tall, has no **Draw**. A click still points.
- With **See my screen** off, a note at the bottom of the stage says who's marking your
  screen, and **Show it** brings it up.
- In full screen, the mark buttons are at each tile's bottom right. While **Draw** is on, the
  pointer over that tile brings no panel, and no press that began on a picture does.

### Overlays at rest

What a tile draws over its picture (the name, badges, and bar) and the stage's chips fade
after 2.5 seconds without the pointer moving, and come back when it moves (`ui/rest.js`).
This is in the room, in full screen, and in a popped-out window, each by its own pointer.
They stay while the pointer is on one, a drag is under way, a note is open, or the
keyboard's focus is in the tile. **Connecting…**, **Reconnecting…**, and **Click to turn
sound on** never fade, and nor do the chips while no tile is on the stage.

On a touch screen, a tap shows a tile's overlays for 2.5 seconds, and a tap on a control
that isn't showing only shows it.

### Zoom and pan

Someone else's screen zooms from 100% to 800% (`ui/zoom.js`). Your own tile doesn't. With
[**Draw**](#marks) on, a drag and the arrow keys draw instead of moving the picture.

| Input | Does |
| --- | --- |
| Scroll wheel or pinch | Zooms toward the pointer. |
| Drag, or two fingers | Moves a zoomed picture. |
| `+` or `=`, and `-`, with the picture focused | Zooms around the center, 1.25 times a press. |
| Arrow keys, with the picture focused and zoomed | Moves a tenth of what's in view. |
| `0` with the picture focused, or **Reset zoom** | Back to 100%. |

A tile zoomed past the small picture asks for the full-quality layer. Each screen keeps its
zoom until you hide it or the share stops.

### Pop out

**Pop out** on a screen's tile bar moves it into a browser window of its own
(`popout.html`, `ui/popouts.js`), which you can put on another monitor. It's there only
with a pointer that can hover. No new stream starts, and nobody is told.

The tile itself moves into the window, and the page that opened it drives it. A chip at the
bottom left of the stage, or **Bring back** in the window, returns it. Closing or reloading
the window does too. The window closes when the share stops, when you hide that screen, and
when you leave the room. All sound stays on the main page.

A visible window holds its own screen wake lock. Whether a popped-out screen is
[away](streaming.md#hidden-and-away-pages) follows its window, not the page.

### Badges

A badge on a tile, or a compact chip in the people panel, tells one person something about
their own connection. Nobody else sees it.

| Badge | Shown to | Means |
| --- | --- | --- |
| Red "Relayed" | The viewer | The stream reaches you through the server's relay or TURN server. Direct is better, and relayed streams spend the server's bandwidth. |
| Accent-colored "H.264", "Half rate", "720p" | The viewer | You're getting less than the full picture, and why ([what viewers get](codecs.md#what-viewers-get)). |
| Accent-colored "H.264" | The sharer | Your share is going out in H.264 for the people listed. |

Each badge opens a note on hover, focus, or tap (`ui/tip.js`). A note with a button, like
**Try again now**, can be reached by pointer, touch, and keyboard.

## The toolbar

The toolbar groups what belongs together:

- **Screen:** Share screen, Quality, Stream audio, and See my screen. Each works before a
  share, as what the next share starts with, and during one, where it takes effect at
  once. Stream audio turns amber with a warning sign while it's on but the share has no
  sound, because audio was left off in the browser's picker. Its note says how to fix it.
- **Microphone:** Mic. [How it sounds](#noise-cancelling) is set in Settings.
- **Full screen** stands apart.

Every control in the screen group is switched off in a browser that can't share a screen.
The controls stay focusable and open a note that says why.

**Quality** opens a menu of the eight rungs. Each is marked **GPU** or **CPU** for what
would encode it on this computer, in the codec a share would start in. The last line says
which codec that is.

## Settings

One dialog (`ui/settings-dialog.js`), opened from the room's top bar or from the gear on
the front page. Everything applies at once.

| Section | Holds |
| --- | --- |
| You | Your name, "Always ask for my name before joining", and "Post a chat note when I pick a status". |
| Appearance | The [color theme](#themes). |
| Sound | Microphone with [noise cancelling](#noise-cancelling), [Only send my voice](#only-send-my-voice), and [Hear what friends hear](#hear-what-friends-hear), speakers with a test tone, [left and right voices](#left-and-right-voices), the [loudness ceiling](#loudness-ceiling) with its own test, [quieter screen sound](#quieter-screen-sound), the switches for join and stream sounds and for the chat message sound, the voice for reading aloud, its volume, "Play /tts messages", and [sound comfort](#sound-comfort). |
| Focus | [Focus](#focus)'s six switches and **All off**. |
| Streaming | The bandwidth saver and stronger compression. |

- **Renaming** in a room asks the server. The new name is yours, here and for everyone,
  only once the server says so (`member_renamed`). A name the server refuses changes
  nothing, and the reason shows under the field.
- **Adding a switch** is one call: `addSwitch(section, {id, label, note, get, set})`. The
  file's header has an example.
- What's remembered between visits is in `settings.js`, stored in `localStorage`, except the
  color theme, which has [its own key](#themes).

### Themes

Each person picks one of eleven themes under **Appearance**, and nobody else sees it. Dark is
what you see until you choose: the page doesn't follow the computer's light or dark setting.

| Group | Themes |
| --- | --- |
| Calm | Dark and Soft dark. |
| Editor | Monokai, Dracula, One Dark, Solarized Dark, and Solarized Light. |
| Colorful | Synthwave, Forest, Ocean, and Sunset. |

- A theme applies the moment you choose it, with nothing fading. Other open tabs follow.
- `theme.js` is a classic script in the head, so your theme is in place before anything is
  drawn. It keeps the choice in `hywt.theme`, apart from `settings.js`: an open tab rewrites
  all of its settings at once, which would put an old theme back.
- Every color is one of the theme's palette or a mix of it (`app.css`). What lies over a
  picture, full screen's surround, and the **Relayed** badge look the same in every theme.
- An emoji sign keeps its own colors. It sits on a dark backing everywhere in Solarized
  Light, on tiles, and with forced colors, unless words beside it say the same.
- With the system asking for more contrast, muted text and borders are stronger. With forced
  colors, the system's colors win.

### Issues and feedback

**Report an issue or feedback**, at the foot of Settings, opens a form
(`ui/feedback-dialog.js`). What you write becomes an issue in the project's repository on
GitHub, labeled `bug` or `feedback`, and you get a link to it. You don't need a GitHub
account: the [server posts it](protocol.md#feedback-feedback). Issues are public, and the form
says so.

- **When the server can't post it,** the form says why and links to GitHub's own form with
  your note filled in, for anyone with an account.
- **Closing the form keeps what you wrote** until the page closes.
- **Connection details** go along unless you turn them off. Outside a room, that's the browser
  and the system.

In a room, the details are the **connection report** (`report.js`), as it was when the form
opened. For each stream it gives the route, codec, size, frame rate, delay, freezes, route
changes, keyframes asked for, and how the sound fared. It lives in memory only. It numbers
people ("Person 2", the same number on everyone's page) and holds no name, room code,
password, address, or chat.

## Focus

Settings' **Focus** section has a switch for each thing that can pull your attention
(`focus.js`), each off until you turn it on. They change only your own page. The other people
aren't told, and nothing is sent.

| Switch | While it's on |
| --- | --- |
| **Join and chat chimes** | No [room sounds](#room-sounds): no join, screen-share, or chat sound. |
| **Pop-up notices** | No toast for news about other people, and no chat preview. |
| **Pointing ripples** | Other people's [points](#marks) don't show. |
| **Drawings on screens** | Other people's lines don't show. |
| **Reading messages aloud** | Nothing is [read by itself](#reading-aloud). The switch also stops what's being read. |
| **Motion** | No animations or transitions, as when your computer asks to reduce motion. |

- **Your name gets through.** A chat message or poll from someone else that has your name in it
  makes the chat sound, shows its preview, and is read, if your other settings would have done
  each. Case and `@` don't matter, emoji, symbols, and punctuation at the ends of your
  name may be left out, and no letter or number may touch it (`name-match.js`).
- **Problems get through.** Only joins, leaves, renames, kicks and owner changes between other
  people, raised hands, and chat previews are quieted. Every other toast shows.
- **Your own settings stay.** **Join and stream sounds**, **Chat message sound**, and **Play
  /tts messages** keep your choice, and say "Focus is quieting this." while Focus overrides
  them. Focus never turns anything on.
- A message's speaker button still reads it, and your own marks always show. The note about who
  marks your screen leaves out the kinds you quieted.
- **Motion** covers pop-outs too: a point's ring appears at full size, lines go without fading,
  and a timed poll counts down in steps of 10 seconds. It can't bring motion back where your
  computer asks for less.
- **All off** turns the six off and changes nothing else.
- Entering a room with a switch on shows "Focus is on. You can change it in Settings."
- The choices are remembered under `hywt.focus`, and your other tabs follow.

## Left and right voices

**Spread voices left and right** in Settings (off at first) gives each friend's voice a
place, from 100% left to 100% right (`voice-places.js`). It needs headphones or stereo
speakers: on mono speakers, a voice moved to one side only gets quieter.

- Only voices are placed. Screen sound, the robot voice, and the chimes play as they are.
- A voice takes the first of these places that the fewest voices hold: left 60, right 60,
  center, left 30, right 30, left 80, and right 80. Voices that are on when you turn the
  switch on, or when you join, take places in the order their people joined the room.
- You keep a person's place until they leave, through their microphone going off and on,
  muting, and reconnecting. No one else's voice moves because someone came or went.
- A centered voice sounds as it does with the switch off. Moving one to a side keeps that ear
  as loud and turns the other one down, to silence at the far end.
- A slider under a friend's **Mic** row, in steps of 10, moves their voice at once. You've then
  chosen that person's place, and this browser remembers it for them across names, rejoins,
  and rooms, as it does their volume. **Auto** forgets it and puts the voice back in the
  automatic place it holds. The row shows while the switch is on and their microphone is on.
- A remembered place is known once the friend's card arrives. A voice already playing by then
  slides there over 0.2 seconds, the one time a voice moves without you. A move you made
  first wins.

## Loudness ceiling

A slider under **Speakers** with five steps, kept in `hywt.ceiling` (`ceiling.js`). Nothing
the site's own sound plays is louder than the level you pick: voices, screen sound, the
robot voice, the chimes, and the test sounds. It doesn't cover your computer's own voices,
which play outside the page. Use **Reading volume** for those.

| Step | No sample is above |
| --- | --- |
| **Quietest** | -24 dBFS |
| **Quiet** | -18 dBFS |
| **Medium** | -12 dBFS |
| **Loud** | -6 dBFS |
| **No limit** (the start) | 0 dBFS, which is the sound without a ceiling |

- A new step applies at once, to sounds already playing too, and your other open tabs
  follow.
- **Test** plays a soft tone of 1.5 seconds that rises from silence to the step you picked
  (-6 dBFS at **No limit**), so it never starts with a jolt. It reads **Stop the test**
  while it plays. Pressing it, moving the slider, or closing Settings stops the tone.
  Moving the slider plays nothing.
- How it holds is in [the sound's path](streaming.md#the-sounds-path).

## Quieter screen sound

With **Quieter screen sound while someone talks** on in Settings (off at first), shared
screens you watch drop by 12 dB while a friend talks, and come back after (`duck.js`).

| | |
| --- | --- |
| A friend is talking | Their voice arrives at -40 dBFS or louder on three upkeep ticks within 0.3 s, so a click isn't talking. |
| Screens go down | Within 0.4 s, smoothly over 0.15 s. |
| They stay down | Until 1 s with no friend talking, so they don't pump between words. |
| They come back | Smoothly over 0.5 s. |

- Only voices you can hear count: not your own, not one you muted or turned to 0%, and not the
  robot voice or a chime.
- It changes no slider and nothing stored. The volume you set is what comes back.
- It works while the page is hidden, with a screen popped out, and in full screen.
- Where the limiter or the ceiling already holds a screen down, the drop you hear is smaller.

## Sound comfort

Presets that shape what you hear, for people with auditory processing disorder, misophonia, or
other sound sensitivity (`comfort.js`, `engine/comfort.js`). They change only what you hear,
and all start off.

| Preset | Does | Light, Medium, Strong |
| --- | --- | --- |
| **Gentler sound** | Lowers the high frequencies. | 6, 10, and 13 dB quieter at 8 kHz. 500 Hz is unchanged. |
| **Clearer speech** | Lifts the band around 2.5 kHz, and takes out rumble below about 120 Hz. | +3, +6, and +9 dB at 2.5 kHz. 100 Hz is 5 dB quieter. |
| **Even out loudness** | Turns loud sounds down and quiet ones up, around -24 dBFS. | See below. |

- The three mix any way, in that order: **Even out loudness** works on what the other two made.
- **Which sounds** picks what they act on: **All sound** (voices, shared screens' sound, the
  robot voice, and the join, stream, and chat chimes), **Friends' voices**, or **Shared audio**.
  The speaker test and the ceiling's test are never shaped, and a computer voice can't be.
- **Even out loudness** evens each voice, screen, and room sound on its own, so a quiet friend
  comes up while a loud one talks. Both ears get one gain, set by the louder.
- It turns down at once, from the first sample of a sudden sound, and comes back up over about
  0.5 s. It never turns anything up by more than 9 dB, or at all below -54 dBFS, so faint
  breathing and key noise don't get louder.
- The robot voice's **Reading volume** comes after the presets.
- The switches are a part at the end of Settings' **Sound**, in the lobby or a room. A preset
  has a **Strength** slider while it's on, and keeps its step while off. A change applies at once,
  to sounds already playing, and your other open tabs follow. Your choices are kept in
  `hywt.comfort`, a key of their own, so an older tab saving its settings can't drop them.

A steady tone comes out of **Even out loudness** like this:

| Comes in at | Light | Medium | Strong |
| --- | --- | --- | --- |
| -12 dBFS | -16 | -18 | -21 |
| -24 dBFS | -24 | -24 | -24 |
| -36 dBFS | -32 | -30 | -27 |
| -60 dBFS | -60 | -60 | -60 |

### Cleaning up friends' mics

Under **Clean up friends' mics** in Settings, for friends' voices only, however they arrive: call
audio or the stream, direct or relayed. Screen sound and room sounds are never cleaned, and your
own microphone keeps its own noise cancelling, unchanged.

**Voice gate** silences a voice while it's below a threshold. Each voice has its own gate.

| Strictness | Opens at |
| --- | --- |
| **Gentle** | -55 dBFS |
| **Automatic** | 10 dB over that voice's quietest moment in the last 5 s, but no lower than -55 and no higher than -35 dBFS |
| **Strict** | -35 dBFS |

- It opens before the sound that opens it plays, so first syllables aren't clipped. It stays open
  0.25 s after the sound drops, then closes over 0.15 s.
- **Automatic** uses -55 dBFS until it has heard 1 s of that voice, as it starts and after a long
  silence, so a quiet first word back isn't measured against itself. It learns again when the
  voice's watch is made again.
- A steady noise louder than -35 dBFS keeps it open.

**Extra noise cancelling** runs RNNoise, the page's **Standard** [noise
cancelling](#noise-cancelling), on each friend's voice as it arrives.

| Strength | Steady noise is lowered by |
| --- | --- |
| **Light** | 6 dB |
| **Medium** | 12 dB |
| **Strong** | 30 dB or more |

- At most 4 voices are cancelled at once, because each costs about 4% of a core on the one
  thread that plays all the sound. Voices with settings of their own come first, then the rest,
  each in the order their people joined. A voice you muted or turned to 0% takes no place. A
  place that frees up goes to the next.
- It makes the voice mono. A friend whose own noise cancelling is on gets yours on top.

### Settings for one friend

A friend's row has a **Cleanup** button while their microphone is on. It opens the same two
switches for that voice alone.

- Once you use one, both switches are that friend's own, and your usual ones no longer move
  them. The button takes the accent color and a dot. **Use my usual settings** undoes it.
- Own settings are remembered for the person, so they return when that person rejoins, even
  under another name.
- Strength and strictness are always your usual ones.

## Microphone

### Mic off keeps the microphone open

The first click on **Mic** opens the microphone and shares it. Turning it off stops
sending but keeps the capture open (`room.heldMic`), for two reasons: turning it on again
is instant, and the page can tell you when you're talking with it off.

- The microphone is only ever opened by your click. One you never turned on is never
  opened.
- It closes when you leave or reload. That's how you get Bluetooth headphones out of
  call mode.
- **Mic** takes the theme's color for on while it's on and its danger color while it's off,
  and its icon changes too.

### Talking while muted

While the microphone is off but open, the page listens to its level (`muted-talk.js`).
About 600 ms of sound within two seconds counts as talking, and then a toast says nobody
can hear you. It shows again only after three quiet minutes, or every five minutes while
the sound goes on.

### After a reload

Reloading into the same room turns a microphone that was on back on (`mic-memory.js`,
`sessionStorage`). One that was off stays closed.

### Level icons

A microphone that's on fills its icon from the bottom with how loud it is
(`ui/mic-meter.js`). Your own is measured where it's captured and only counts while it's
being sent, so a filling icon means the room is getting your sound. Someone else's is
measured as it arrives, before your volume setting for them.

## Noise cancelling

**Noise cancelling** is a choice in Settings, under the microphone: **Standard**, **Advanced**, or
**Off**, for music or an instrument. It works in the lobby too, and a change moves an open
microphone over without a new share.

| Level | What it is | Cost |
| --- | --- | --- |
| Standard | [RNNoise](../web/vendor/rnnoise/README.md), the suppressor OBS and Jitsi Meet use. Removes fans, typing, and background voices. | About 6% of one core. Delays your voice 30 ms. |
| Advanced | [DeepFilterNet 3](../web/vendor/deepfilternet/README.md), for loud places like a TV, a crowd, or traffic. Much stronger, and the voice can come out a little thinner. | A 10 MB download the first time, more CPU, and 60 to 70 ms. |

Measured with a spoken sentence under noise 9 dB louder, Standard removed 22 dB of the
noise and Advanced 34 dB.

- **Standard** runs in an audio worklet (`engine/denoise.js`, `denoise.worklet.js`).
- **Advanced** runs in a worker, because the audio thread must never wait for it
  (`engine/deepfilter.js`, `deepfilter.worker.js`, `deepfilter.worklet.js`). Its files are
  downloaded only when someone chooses it, checked against their SHA-256, and kept in
  Cache Storage. Until they arrive, the microphone stays on Standard.
- **Quiet voices.** DeepFilterNet mutes anything quieter than about -47 dBFS outright. So
  the worker lifts quiet sound toward -30 dBFS before the network sees it and lowers the
  result by the same amount.
- **Clear voices.** DeepFilterNet's library skips its second stage on clear speech unless
  told otherwise, which takes about 12 dB out of the voice. So the page has both stages run
  on every frame (`deepfilter-stages.js`), as the project's own command line does.
- **Too slow.** If Advanced can't keep up on this computer, the microphone moves to
  Standard and says so.
- **Fallback.** Where neither can run, the browser's own noise suppression stands in.

With one of ours running, the microphone is opened without the browser's noise
suppression. Echo cancelling and gain control stay on.

## Only send my voice

The switch **Only send my voice** puts the [gate](streaming.md#your-own-microphone) on your own
microphone, after noise cancelling. Your friends get silence between your words instead of the
room around you. It's off to start with.

**Strictness** says how loud a sound must be to open it: **Gentle**, **Automatic** (the middle,
and the default), or **Strict**. The gate learns the quietest your microphone gets, so it needs
no level set. It delays your voice 10 ms. With noise cancelling off, Settings says that the gate
works best with it on.

If the gate can't start, your microphone sends everything and a message says so. Off and on again
tries again. The [mic-off notice](#talking-while-muted) goes by what the gate lets through.

## Hear what friends hear

**Record** takes 5 seconds of what your microphone sends, after noise cancelling and Only send my
voice, and **Play** plays it back once on your chosen speakers. The recording stays in the page:
nothing is uploaded or kept, and closing Settings, leaving, or a reload drops it.

- **With your mic on,** your friends hear you while it records. While it plays, and for 0.3
  seconds after, your mic sends silence, so the recording doesn't reach them a second time.
- **With your mic off** in a room, nothing is sent. The microphone opens and stays open, as with
  Mic off.
- **In the lobby,** or before you first turn on your mic, the microphone is open only while it
  records.
- With Advanced chosen and not yet downloaded, it records with Standard and says so.

The first 1.5 seconds with the gate on and no earlier sound are for it to learn the room, and
aren't recorded. A loudness test or a speaker test and this stop each other.

## Devices

Settings picks the microphone and speakers and remembers them (`devices.js`).

- **Microphone.** Changing it during a share swaps the device in place. The share, noise
  cancelling, and the level icon carry on.
- **Speakers.** All sound plays through one `AudioContext`. Chrome and Edge move the
  context itself. Firefox can only move an `<audio>` element, so there the sound is piped
  through one, which plays about 50 ms later. Firefox also asks permission per speaker and
  forgets it between visits, so the page asks again at the first click. Safari can't
  choose speakers, so the choice is hidden.
- **Names.** A browser names its devices only once the page may use the microphone. Until
  then Settings says so in a notice at the top of **Sound**, with an **Allow** button.
- A device that's unplugged falls back to the system default and is used again when it
  returns.

## Bandwidth saver

A switch in Settings that keeps your page from passing streams on to other viewers or
converting them. [Balancing](balancing.md#the-bandwidth-saver) covers what it does to the
tree.

## Room sounds

A short, soft sound plays when someone joins, and a different one when someone starts
sharing a screen (`chimes.js`). Both are synthesized on the page, so nothing is
downloaded, and they play while the page is in the background too.

No sound plays for your own join or screen, for anyone already there when you arrive, for
a microphone, or for someone coming straight back after a reload. A crowd joining at once
makes one sound. One switch in Settings turns both off, and [Focus](#focus) can quiet every
room sound.

A third, softer sound can play for each message from someone else. It has its own switch,
**Chat message sound**, which is off until you turn it on. A burst of messages makes one
sound, and messages sent again after a reconnect make none.

A browser keeps a page silent until you use it, so the sound starts on your first click or
key press.

## Chat

The side panel has People on top and Chat under it (`ui/chat-view.js`, `chat.js`).

- **Encrypted.** Messages are encrypted in the browser like the streams. The server passes
  them along and can't read them.
- **No history for newcomers.** Someone who joins later doesn't see earlier messages.
- **Kept locally.** After a reload or a return to the same room, your browser shows what
  you received before, with a line marking where you were away. `chat-store.js` keeps the
  newest 200 messages per room, for six rooms, for seven days.
- **Same order for everyone.** A message shows only when the server has passed it back,
  for its sender too.
- **Names follow the person.** A message always shows its sender's current name.
- **Limits.** A message holds 1,000 characters. The box never cuts a paste: past the
  limit, the count turns red and Send does nothing.
- **Unread.** Messages that arrive while the chat is out of view are counted on the People
  button and in the tab's title. With the panel closed, each shows briefly as a toast.
- **Polls and pictures** are messages too. [Polls](#polls) start with `/poll`, and
  [pictures](#pasted-pictures) are pasted.

### The box

Enter sends, and Shift+Enter makes a new line. The Send button sits inside the box at its
bottom right, and the last line of text wraps around it. A `<textarea>` can't do that, so
the box is a `contenteditable` element (`ui/plain-box.js`).

Read and set its text through its `value`, never `textContent` or `innerText`. Browsers
represent a line break in an editable element three different ways.

### Markdown

Messages take basic Markdown (`ui/markdown.js`): bold, italic, strikethrough, inline code,
code blocks, links, lists, quotes, headings, and rules. Bare addresses become links.

It's parsed when drawn. What travels and what's stored is the text as written. The parser
is pure and returns a small tree of plain objects, which `chat-view.js` builds with
`createElement` and text nodes.

The safety rules:

- **Never `innerHTML`.** A message can only produce a fixed list of elements.
- **Links go to http or https only**, through the browser's `URL` parser, and open in a
  new tab with `rel="noopener noreferrer"`.
- **A link can't dress up as another site.** If its text names a site that the destination
  isn't, it's shown as plain text with each address linked to where it says.
- **Images are only ever links.** Loading one would tell its host who is in the room. Only a
  [pasted picture](#pasted-pictures), which travels in the room, shows as one.
- **Bounded.** The parser never throws, and input past 4,000 characters is shown as plain
  text with only its bare addresses linked.

### Slash commands

Typing `/` at the start of a message lists the commands, and each letter narrows the list
(`ui/commands.js`). Up and Down move, Tab, Enter, or a click writes the marked command, and
Escape hides the list. Enter never sends while the list is open, unless the whole box is a
command that takes no message, such as `/away`, or `/poll`. A new command needs its line in `COMMANDS`.

| Command | Does |
| --- | --- |
| `/tts` | Reads the message aloud to everyone. |
| `/code-aloud` | After `/tts`, reads its code blocks too. |
| `/poll` | Opens the form for a [poll](#polls). `/poll What next?` fills in the question. |
| `/away`, `/bathroom`, `/eating`, `/busy`, `/noisy` | Sets that [status](#status). |
| `/status <text>` | Sets a status of your own, up to 32 characters. |
| `/here` | Sets your status back to Here. |

### Pasted code

Pasted code gets a fence around it, so it shows as code (`ui/code-paste.js`). One undo takes
the fence off. Only a paste is changed, never what you type.

Code copied from VS Code is known by the language it carries. Anything else is judged by its
shape: at least two lines, half of them looking like code. The guess errs toward leaving
text alone, so shell commands and YAML mostly stay as they are.

### Reading aloud

Every message has a speaker button in its top right corner. Press it to hear the message,
and press it again to stop. Only the message's first line makes room for the button, so the
rest runs the panel's full width. A message that starts with `/tts` is read on every page as
it arrives, unless **Play /tts
messages** is off or [Focus](#focus) quiets reading. Messages are read one at a time, and each
starts with who sent it, as in "Bill says" (`ui/speech.js`).

- **Markdown shapes the voice.** Bold is louder, italic is higher, headings are louder and
  slower, and quotes are lower and slower. Struck text is skipped, and a link is read by its
  words, never its address.
- **Code blocks** are announced as skipped, unless the message says `/tts /code-aloud`.
- **The voice** is a robot one by default (`ui/robot/`): Flite, in a worker on your computer,
  in English only. It's about 3 MB, downloaded the first time it speaks, and it plays on the
  speakers chosen in Settings.
- **The first word** is heard whole on headsets that doze off in silence, because a room
  [keeps the speakers awake](streaming.md#awake-speakers). Outside a room, as for the sample
  in Settings, the robot voice first gives them a second to wake.
- **Your computer's voices** can be chosen instead. They play on the computer's default
  output, because the browser can't move them, and Settings says so while one is chosen.
- A poll's speaker button reads its question and choices, never the counts. A poll is never
  read by itself, and a picture has no button.

### Polls

`/poll` is the only way in. The form takes a question (1 to 200 characters), up to 10
choices (1 to 60 each), **Let others add choices** (off), and a timer: **Off**, **1 min**,
**5 min**, or **Custom** (1 to 120 minutes). A poll needs two choices, or none where others
add theirs. Cancel keeps what you wrote until you post, leave, or reload.

- **Voting.** Each choice is a button with its count and a bar. Each browser has one vote,
  which can be moved but not taken back. Your choice has a check mark. No name is shown.
- **Adding a choice.** **+ Add your own choice** adds one and votes for it. Choices that
  differ only in case are one. A poll holds 10 choices and counts 200 people.
- **Closing.** Only the creator has **Close poll**. A timed poll closes by itself on each
  page, 5 seconds after its time, which the line counts down. The creator can leave: the
  poll stays open, and they can still close it in the same browser. A close's result is said once
  no earlier vote still waits for a key.
- **Coming back.** A page that reloads or reconnects learns what it missed from the others,
  about its newest three polls. See [catching up](protocol.md#catching-up-on-polls).
- A new poll counts as a message. Votes, added choices, and a close are quiet, and never move
  a list you've scrolled up.
- A screen reader hears a new poll, a close, and what the line under a poll tells you, once
  each. Counts and the time left aren't read.

### Pasted pictures

Paste a picture in the chat box and it waits in a tray above it, with **Remove**. Send or
Enter sends it, with any text after it as a message of its own. If the clipboard holds text
too, only the text goes in.

- The picture is drawn again and encoded before it goes, upright and on white, at most 800
  pixels on its longest side. Nothing else in the file, such as where a photo was taken, is
  sent. It takes PNG, JPEG, WebP, GIF (its first frame), and BMP, up to 50 MB.
- What fits follows from the [chat allowance](security.md#per-visitor-limits): about 24 KB
  for up to 7 people, about 11 KB for 16, and under 3 KB for 64.
- **Every picture arrives covered**, your own too. Press the cover to see it, and **Hide** to
  cover it again. It isn't decoded until you press.
- **Pictures aren't kept after a reload.**

## Status

Pick a status from your row under People, the one with the amber icon: Here, Away, Bathroom,
Eating, Busy, or Noisy room (`status.js`). Everyone sees its sign by your name and on your
screen, and pointing at the sign, or tapping it, says what it means. Here shows nothing. The
list looks like plain text until you point at it or reach it with the keyboard.

Or pick **Custom…** and type your own message, up to 32 characters. Enter or clicking away
sets it, and Escape cancels. The people panel shows a speech bubble by your name, and pointing
at it shows the message. A tile keeps your name whole and cuts the message short beside it.

You set it yourself, and nothing detects or checks it. It survives a reload, and leaving the
room clears it. It travels in your [card](security.md#chat-cards-and-marks), so the server never
sees it, and someone who joins later gets it too.

The [commands](#slash-commands) set it from the chat box. A refused `/status` stays in the
box with the reason.

### Chat notes

A status change posts a short line in the chat, such as "Ana is eating", in italics
(`status-note.js`). A command always posts one. A pick from your row posts one only while
"Post a chat note when I pick a status" is on.

- A note goes 3 seconds after the last change, so switching quickly posts one note, and
  switching back posts none.
- A note counts as no unread message, makes no sound, and is never read aloud.
- A note refused by the server's limit is dropped.

## Raised hand

**Raise hand** in the toolbar asks to speak (`hand.js`, `ui/hand-queue.js`). While any hand
is up, **Waiting to speak** above People lists them, longest wait first, and every row and
the People button show it. The same button reads **Lower hand** and puts yours down.

- The room's owner can lower anyone's hand, and that person is told. The owner is also told
  when someone raises one, at most once every 10 seconds for each person.
- A hand survives a dropped connection and a rejoin, keeping its place. A reload, leaving,
  and being kicked put it down.
- A hand posts no chat note.

## Topic

One line at the top of the room says what you're all doing (`topic.js`, `ui/topic-bar.js`).
Anyone can add, edit, or remove it: **Add a topic** in the top bar, then **Edit** on the
line. It's plain text, up to 100 characters.

- Enter or **Save** sets it, and Escape or **Cancel** drops the draft. Clicking away keeps
  the draft open.
- If someone else saves while you're editing, your draft stays and a line shows theirs.
  Saving yours replaces it.
- Saving it empty removes it.
- Someone who joins later gets it. It lasts as long as someone in the room holds it.
- In full screen the line is hidden, and screen readers still hear each change.

## The same person across names and rooms

A browser makes a key pair the first time it needs one, and the **person ID** derived from
it is the same in every room (`crypto/person.js`). Members exchange it encrypted, and the
server never sees it ([how](security.md#identity-across-rooms)).

That's what lets your choices follow someone. A screen's volume, mute, and hidden state,
a microphone's volume and mute, and a [TV's block](#on-a-tv) are remembered by person ID
(`person-prefs.js`). Ana's microphone at 150% is still at 150% when she comes back under
another name or in another room.

Clearing the site's data makes you a new person.

## Full screen

**Full screen** leaves only the grid, edge to edge on black (`ui/immersive.js`). One
shared screen then fills the display the way the sharer's own monitor would.

The toolbar and the people panel become floating panels that stay out of sight until asked
for. Moving the pointer to the bottom edge brings the toolbar, and to the right side
brings the people panel. On a touch screen, a tap brings both. They leave again when the
pointer does, or after 2.5 seconds without it moving, and the pointer itself then hides.
Esc, **Exit full screen**, or a double click on a picture leaves full screen.

Tile bars are hidden here, so **Reset zoom** and the buttons for [marks](#marks) are in a
group at the tile's bottom right, above where the toolbar comes.

A tile's own full-screen button shows that one screen alone.

## Staying awake

From joining a room until leaving it, the computer and its screen don't go to sleep by
themselves (`awake.js`). This is deliberate: someone in a room wants its streams, even
with the page minimized for a while. To get your sleep timers back, leave the room. The
[TV app](#on-a-tv) is the exception.

A page has no single call for that, so it does two things:

- **The screen** is held by a screen wake lock. A browser grants one only to a visible
  page and takes it back when the page hides, so the page asks again each time it's shown.
- **The computer** is kept awake by silent audio going to the sound device, which the
  system counts as the computer being in use. It's the same silent source that keeps the
  [sound clock](streaming.md#the-sound-clock) honest.

Leaving releases both at once. Every way out of a room has to go through `onClosed`, or
the computer never sleeps again.

## On a TV

On a TV the page only watches and listens, and a remote does everything (`ui/tv-view.js`).
It's a TV when the page runs in the [TV app](../tv/android/README.md), or at the address with
`?tv` in a TV's own browser (`tv.js`).

- **The front page** asks for the room code and has a name filled in, "TV". A room's
  password takes the tagline's place, so that the whole card stays on the screen, and a join
  that fails leaves the remote on what to change.
- **A TV that can't play streams,** because its WebView is too old, is told to update Android
  System WebView. Where the app can show Google Play's page for it
  ([the app](../tv/android/README.md#how-it-works)), **Open Google Play** takes **Join room**'s
  place.
- **The [room rules](#room-rules)** come before a TV's first room, with **Agree** and **Back**
  (`ui/tv-rules.js`). **Rules**, beside **Join room**, shows them at any time.
- **The room** is the shared screens alone, edge to edge, as in [full screen](#full-screen).
  A chat message shows for a moment, as it does while the chat is out of sight.
- **OK** opens a menu: who is there, the size, rate, and codec each screen is playing at,
  **Mute voices** (remembered, for a TV in the same room as your computer), **People**, and
  **Leave the room**. After the stick fell behind, **Try the best quality again** is there
  too. A key held down counts once, so OK held a moment too long doesn't also press the
  menu's first button.
- **People** lists everyone else in the room (`ui/tv-people.js`). For each person:
  - **Hide their screen** takes that picture and its sound off the TV until you show it
    again or leave the room.
  - **Block** takes everything of theirs off the TV: their screen, their voice, their chat
    messages, and the notices that name them. The TV keeps a block
    [by person](#the-same-person-across-names-and-rooms), so it holds in later rooms and
    under other names. Nothing is sent to anyone, and the person isn't told. While a TV has
    anyone blocked, a newcomer's streams wait until the TV knows who they are.
  - **Report** [tells the room's owner](#reporting-someone), on a page of its own that says so
    first. **Report rule break** there makes the report, and the page then says what came of
    it. **Report child abuse material** opens a page that also says how to reach the
    authorities, as words, since the app opens nothing. The button of the same name there
    makes that report.
    These pages are wider than the menu, so all their words show at once under any names. A TV
    that owns the room, which it does only while nobody but TVs is in it, has no Report.
- **Left and right** go through the screens where several are shared: all together, then each
  alone. A screen left out gives no picture and no sound, but stays connected
  (`Watcher.aside`).
- **Back** closes the menu, a People page at a time, and pressed twice, leaves the room. On
  the front page it closes the room rules, or the app.

A TV always has the [bandwidth saver](#bandwidth-saver) on, so it never passes a stream on.
It asks for the full picture whatever size its browser thinks the screen is, and [what its
chip plays](codecs.md#streaming-sticks) decides what it's sent.

A TV's view has nothing to set a password with, kick anyone, or pick a new owner. So its
hello says `tv`, and a TV that is left as the owner hands the room by itself to the first
person there who isn't a TV (`heir`), who is told "TV made you the room owner."

The app differs from a TV's browser in three ways:

- **It leaves the room when you leave the app,** and goes back in when you return. A room
  with a password asks for it again, as after any reload.
- **It keeps the TV awake only while a screen shows.** With none shared, the TV's screen
  saver may start, as app stores ask of a TV app. Voices alone don't hold it.
- **A page that stops working is opened again,** in its room. One that stops twice within a
  minute shows a button to try again instead, so a page that can't run on a stick doesn't
  loop.

## After a deployment

A page keeps the version it loaded for as long as it's open. So when a room ends, the page
checks whether the site was deployed again (`version.js`) and, if so, reloads before the
front page shows. An open room is never interrupted.

## Browsers that can't share a screen

Only Chromium browsers can share a screen (`browser.js`). Any other browser with
WebCodecs, workers, and Web Audio can join to watch, listen, and talk. The microphone uses
only what all of them have.

The page's sound runs at 48 kHz, Opus's own rate. Firefox before 148 can't connect a
microphone to a page whose rate differs from the computer's, so there the room says the
browser couldn't use it.
