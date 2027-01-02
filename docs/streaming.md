# Streaming

How a screen or a voice gets from one browser to another, stays in sync, and recovers when
something goes wrong. The code is in `web/js/engine`.

Two neighbors cover the rest of the engine: [balancing](balancing.md) decides who watches
through whom, and [codecs](codecs.md) covers AV1, HEVC, and what viewers fall back to.

## Sharing

`share.js` hands a captured screen or microphone to a worker (`encoder.worker.js`), which
encodes it with WebCodecs, encrypts it, and sends it.

### Two video layers

| Layer | Size | When it's encoded |
| --- | --- | --- |
| World | 1280x720 at 30 fps at most, and never larger than the chosen quality | Whenever someone watches. |
| Full | The sharer's chosen quality, up to 2560x1440 at 60 fps | Only while some viewer's tile is drawn larger than 960x540 device pixels. |

A small tile shows the world layer, and a large one asks for the full layer. Nothing is
encoded while nobody watches.

The world layer is always H.264, so every browser can play it. It gets 1.9 Mbit/s above
960x540 and 1.2 Mbit/s at or below. The full layer is H.264 too, unless
[stronger compression](codecs.md) puts it in AV1 or HEVC.

### The quality ladder

The sharer picks one of eight rungs (`ladder.js`), before a share or during one:

| Rung | Size | Frames a second | Planned bitrate (H.264) |
| --- | --- | --- | --- |
| 1440p60 | 2560x1440 | 60 | 9.4 Mbit/s |
| 1440p30 | 2560x1440 | 30 | 5.5 Mbit/s |
| 1080p60 (default) | 1920x1080 | 60 | 6.0 Mbit/s |
| 1080p30 | 1920x1080 | 30 | 3.5 Mbit/s |
| 720p60 | 1280x720 | 60 | 3.2 Mbit/s |
| 720p30 | 1280x720 | 30 | 1.9 Mbit/s |
| 540p60 | 960x540 | 60 | 2.1 Mbit/s |
| 540p30 | 960x540 | 30 | 1.2 Mbit/s |

A strong codec is planned at half its rung's bitrate. A picture is never scaled up: a tab
smaller than the rung goes out at its own size. When the full layer's picture would be the
same as the world layer's (540p30, and 720p30 unless it's in a strong codec), the full
layer just repeats the world layer and isn't encoded twice.

**Changing quality during a share.** The capture is held to the rung's size and frame
rate, so a lower choice also captures less. Chromium restarts a running capture at a new
size only for a track that's alone on its source, so the page ends the worker's copy of the
track, applies the new size to the one that's left, and hands the worker a new copy. The
browser's picker doesn't open again, and the stream stays up.

**A screen where nothing moves.** The browser gives a picture only when something on the
screen changes, so the worker keeps the last one and encodes it again twice a second.
What it keeps is a copy of its own (`last-picture.js`). Chromium lets a page have only two
pictures of a shared screen or window open at once, and gives no new one until one of them
closes. Now and then, as a share starts or changes quality, Chromium loses track of one
itself. If the worker held the other, no new picture could come, and viewers would be left
with a still one.

### Encoder settings

- **H.264 profile.** Constrained Baseline by default. Where the browser lists the GPU's
  encoder for High profile at the plan's size, the worker uses High, which kept a game
  about 3 dB sharper at the same bitrate on an RTX 5070 Ti. A software encoder is asked for
  exactly what it always was.
- **No `hardwareAcceleration` preference.** Left at its default, Chromium uses the GPU's
  encoder where there is one and falls back to software by itself. The worker only ever
  passes `prefer-hardware` to `isConfigSupported`, to find out what to expect.
- **Keyframes** every two seconds' worth of pictures, on every plan. More often made the
  picture softer or cost more data.
- **Still screens.** A desktop capture produces a picture only when something changes, so
  the worker re-sends a still screen twice a second. Keyframes can then be 10 to 30 seconds
  apart, which is why viewers can [ask for one](#keyframe-asks).
- **Message size.** A chunk goes out in messages of at most 16 KB, so a voice never waits
  long behind a picture on the same connection.

### Sound

An AudioWorklet (`tap.worklet.js`) taps the sound, and the worker encodes it as Opus.
Silence is nearly free: of a run of Opus's three-byte silence packets, the worker sends two
or three a second and not fifty. Opus's own DTX isn't used, because Chromium's encoder then
stamps the sound that follows as if no time had passed, which pulls it away from the
picture.

### Stepping down automatically

When a share's upload or encoder can't keep up, `auto-quality.js` steps the full layer down
the ladder and back up later. This changes only what the worker scales and paces. The
capture stays where the sharer put it.

- A step takes three strained one-second looks and goes one rung down. If the sharer's
  upload has been [measured](balancing.md#measuring-uploads) and one copy of the rung is
  more than it carries, one look is enough and the step goes straight to the first rung
  that fits.
- A step keeps the frame-rate class. A 30 fps choice steps 1440p30, 1080p30, 720p30, and
  never to a 60 fps rung, which would cost more bits than the rung above it.
- It stops at 720p30, or lower only where the choice itself was lower. Below that, the
  full layer would only repeat the world layer.
- The sharer is told what caused the step: the computer, if most of the lost pictures were
  ones the encoder's queue had no room for, or else the connection.

### More bits than the plan

A rung's planned bitrate is what the room is [balanced](balancing.md) by, and it's low for
a fast game. So while every connection has room, `boost.js` gives the full layer's encoder
up to twice its planned bits, in every codec.

- It climbs 15% every three seconds once nothing has gone wrong for five, and drops back
  to the plan at the first sign of trouble: a viewer that's late or queueing, one that
  needs H.264 or skipped pictures, a new viewer anywhere in the tree, or pictures the
  encoder had no room for.
- After trouble it waits before trying that level again, and four times longer each time
  the trouble repeats.
- It never goes past the plan while anyone gets the stream through the relay or TURN,
  since those bytes cost the server money, nor while the picture is stepped down.
- The encoder's bitrate changes in place, with no new encoder and no keyframe. The
  configuration viewers see keeps the planned bitrate, and all planning uses that number.
  Raising the ladder itself would push viewers deeper into the tree.

Measured on real games at 1080p60 (VMAF, 0 to 100), twice the plan took H.264 from 71 to
84, HEVC from 63 to 75, and AV1 from 65 to 75.

### Capture rate on Windows

A capture is asked for the frame rate that's sent, and Windows can deliver less. On a
143 Hz screen, a 60 fps capture came in at 46 to 57 fps (Chrome and Edge 159). Asking for
twice the rate gained nothing. The rule that came out of it: don't ask a capture for more
than is sent.

## Watching

`watch.js` decrypts and decodes with WebCodecs, plays sound through the page's one
`AudioContext`, and draws each picture on its tile's canvas when the sound clock says it's
due.

### The sound's path

Everything the page plays goes through one limiter and the
[loudness ceiling](features.md#loudness-ceiling) behind it (`audio.js`):

```text
screen:  decoder -> [presets] -> volume -> duck bus ------------------+
voice:   decoder -> [noise cancelling] -> [gate] -> meter -> [presets] -> volume -> [place] --+-> limiter
chimes:  notes -> [presets] ------------------------------------------+      |
robot:   speech -> [presets] -> Reading volume -----------------------+      |
test tones -----------------------------------------------------------+      |
    [ceiling worklet] -> pre (1/c) -> clamp [-1, 1] -> post (c) -> speakers
```

Everything from a sound's front to its volume is a chain (`engine/comfort.js`): a `head`, a gain
of 1 that changes no sample, so that sounds already scheduled keep their connection while stages
come and go, and then only the stages that are on. A rewire disconnects first and connects again
in one task, reusing the chain's nodes. The sound that covers a gap on the lane enters at the
head too. Each watch, and each robot voice reading, has a chain of its own, and the chimes share
one on each sound clock. A chain is taken out with what it played.

The presets run in this order, each only while it's on for that sound:

| Preset | Built from |
| --- | --- |
| Gentler sound | A high shelf at 3500 Hz. |
| Clearer speech | A high pass at 120 Hz, then a peak at 2500 Hz. |
| Even out loudness | `hywt-even` (`comfort.worklet.js`): a level with a 50 ms release, never under the sample it scales, and a curve from the level in to the level out. It turns down at once and back up over 150 ms, and adds no delay. |

A voice's gate (`hywt-gate` in `comfort.worklet.js`) is its cleanup, so it comes ahead of the
meter: the mic icon and [quieter screen sound](features.md#quieter-screen-sound) follow the
cleaned voice. It delays the voice by 10 ms, its look-ahead:

- It opens where the RMS of the last 10 ms reaches the threshold, ramping up over 2 ms, holds
  0.25 s after the last such moment, and falls to -60 dB over 0.15 s, then to nothing.
- **Automatic** learns from the voice in stretches of 10 ms, and keeps the last 500. A stretch
  counts only where it and the five on each side are at -80 dBFS or above, so a stretch that is
  partly digital silence, which reads far quieter than the noise it starts, never counts.

Extra noise cancelling is the microphone's own suppressor (`denoise.worklet.js`), ahead of the
gate, with a `mix`: the share of the uncleaned sound, delayed 30 ms so the two line up (0.501 at
**Light**, 0.251 at **Medium**, none at **Strong**). The cleaned sound is 30 ms behind what went
in. A chain has at most one suppressor starting, and stops one it no longer wants. A voice that
was silent (new, or at 0%) and wants one whose files are already loaded stays silent until it's
in, so it's never heard uncleaned; its sounds play into a gain of 0 meanwhile, because a node
with nothing connected doesn't run. A switch turned on for a voice that's playing doesn't hold
it.

The presets add no delay. The comfort worklet loads when a sound first needs it, and until then,
or if it can't, the sound plays without that stage.

A voice with a [place](features.md#left-and-right-voices) is mixed to mono after its volume, and
each ear has a gain of its own, with only the far one turned down. It's the same however the
voice arrives, call audio or the stream. Without a place, the volume goes straight on.

Screens share a bus of their own, which [a talking friend](features.md#quieter-screen-sound)
turns down.

`c` is the ceiling as an amplitude, 1 at **No limit**. The speakers are the clock's own
output, or in Firefox a stream that an `<audio>` element plays on the chosen device.

The compressor alone is no ceiling: it adds gain of its own and lets the first few
milliseconds through. So two things follow it:

| Part | Does |
| --- | --- |
| Clamp (`pre`, a `WaveShaper`, and `post`) | Cuts every sample at the ceiling. It loads nothing, so it holds from the first sample, and it's the last resort. |
| Worklet (`ceiling.worklet.js`) | Below **No limit**, turns both ears down together, to 0.5 dB under the ceiling, before the clamp has to. It acts at once, releases over 150 ms, and adds no delay. At **No limit** it copies its input. |

The worklet loads with the sound clock at every step, so choosing a step fetches nothing.
Where it can't load, or its processor stops, the clamp holds alone.

### Your own microphone

What your microphone sends goes through noise cancelling and then the stages that are on
(`engine/mic-chain.js`), before the share, the call, and the level icon:

```text
mic -> [noise cancelling] -> head -> [gate] -> source -> call, stream, level icon, recorder
```

A newly opened microphone isn't shared until the stages that are on are in, so nothing goes out
unfiltered. A stage turned on while the microphone is open replaces the old path once it's made.
A stage that fails to load within 5 seconds, or stops, is left out, and the microphone sends
without it.

The gate is the same `hywt-gate` as a friend's (above) with a rule of its own, because it works
on sound that noise cancelling already cleaned. It opens 2, 3, or 4 dB over the quietest moment
it has heard (Gentle, Automatic, or Strict), kept between -65 and -42 dBFS, -65 and -40, or -62
and -38. It holds 0.4, 0.25, or 0.15 seconds. Until it has heard a second of sound, it opens at
the low end.

The self-check records `source` in a worklet (`record.worklet.js`, `self-check.js`) and plays
it past the [presets](#the-sounds-path), at the level it was sent.

### Playing in step

Viewers of one screen play in step with each other (`sync.js`, `timing.js`). Each measures
its clock offset to the sharer and reports how much delay it needs, and everyone plays at
a shared delay between 150 and 500 ms that follows the slowest need. A voice uses a shorter
delay.

Because everyone plays at the slowest viewer's delay, a deeper tree or one late viewer
costs the whole room. Much of the [balancing](balancing.md) exists to keep that number
down.

### Live first

A viewer that falls behind jumps to what's live. Nothing it missed is replayed.

- A source stops sending pictures to a viewer whose channel has backed up, waits until the
  backlog is nearly gone, and starts again at a keyframe. Sound keeps flowing.
- On the watching side, a picture or sound that arrives more than a quarter second after
  its time was held up by a stall. It isn't played, and it doesn't raise the delay the
  viewer asks the room for.
- Only when everything keeps arriving that late (a second of sound, three seconds of
  pictures) is it a slower path, which the viewer then plays at.

### The sound clock

Every share is stamped on the page's `AudioContext` and every watch is played on it, so the
clock has to run in real time. Chromium doesn't promise that of a silent context: after 30
seconds of silence it stops sending the context's sound to the device and runs it from a
timer. On Windows that timer can be coarse enough that the clock runs at 64% speed, and
then every viewer of that sharer falls a third of a second behind each second.

Chromium never does this to an audio graph that has an analyser with sound coming in and
nothing connected after it. So the page keeps exactly such an analyser, fed by a source no
speaker hears, for as long as any share or watch exists (`steady` in `audio.js`). Never
connect that analyser to anything.

### Awake speakers

Many wireless headsets, and speakers on a screen's cable, doze off while they get nothing but
zeros, and then miss up to a second of the next sound. A quiet room is nothing but zeros:
noise cancelling takes the pauses in a voice below what 16-bit sound can hold. So for as long
as the page keeps that analyser, it also plays a sound nobody can hear (`hum` in `audio.js`):
a 20 Hz tone and a faint hiss, about -74 dBFS as they reach the device. Any louder than
-72 dBFS and Chromium marks the tab as playing sound.

### Decoders that fall behind

A viewer whose decoder can't keep up with the full layer takes it in a lighter form, one
step at a time, and climbs back later. See [what viewers get](codecs.md#what-viewers-get).

Two things keep that judgment honest:

- **GPU decoders look slow when they aren't.** A GPU decoder lends out a few pictures and
  decodes no more until the page closes one. The page holds decoded pictures until their
  time to play, so the decoder's queue is long for the whole share while the picture is
  perfectly on time. A long `decodeQueueSize` only counts as slow when the page holds
  fewer than two decoded pictures (`HELD_FREE`). Every decoded `VideoFrame` must be
  closed, or the decoder stops for good.
- **Only a visible page is judged.** Nobody sees a hidden page's pictures, so slow
  pictures there don't count, nor do those in the five seconds after the page shows again.

### Hidden and away pages

A screen is away once the window that shows it has been hidden for ten seconds
(`AWAY_MS`): the page, or the screen's own window if it's
[popped out](features.md#pop-out). An away watch asks only for the world layer, so a
screen nobody is looking at neither costs anyone a full copy nor holds a share in H.264.
It asks as before on the first tick after its window shows again, and the full picture is
back within about a second. Slow pictures are judged the same way, window by window. The
person is at the page while any of its windows has focus, so moving between them isn't a
return.

A hidden page keeps working because everything that must run goes on the upkeep tick,
which `ticker.worker.js` drives 20 times a second. That includes the signaling
keep-alive. Chrome throttles a hidden page's own timers to once a minute unless the page
plays sound or holds a live track or an open data channel.

## Connections

### One connection per pair

Two members share a single WebRTC connection, whatever passes between them (`peers.js`).
Each stream one takes from the other is a data channel on it. A second stream between the
same two starts in a millisecond with no handshake, and everything between them shares one
congestion window.

- The member with the lower id makes the offer.
- A pair that can't connect in seven seconds isn't tried again for 15 seconds, doubling up
  to a minute, so every stream between them goes another way at once.
- A connection nothing has used for 30 seconds is closed.
- A connection that loses its route gets three seconds (`LOST_MS`) to find it again before
  it's closed and rebuilt. Left alone, a browser takes half a minute to call it failed.
- Every ten seconds a connection reads its own statistics to see whether it runs through
  a TURN server.

### Opening a stream

A viewer asks a source for a stream through signaling. Once accepted, it opens the
stream's data channel and speaks first: its hello is an ordinary request for the world
layer. The source sends its opening messages only after it hears that.

The order matters. Chromium can silently drop what a source sends inside the `datachannel`
event, which used to leave a viewer with a stream and no configuration. For a page from
before the hello existed, the source admits the viewer after 250 ms (`ADMIT_MS`), from the
upkeep tick.

### Lanes

A stream's main channel is ordered and reliable. That's right for configurations and wrong
for media: one lost packet holds up everything behind it. So between current pages, sound
and pictures each move to a channel of their own. Both follow what WebRTC does for calls.

**The sound lane** (`lane.js`) is unordered and never resends. What arrives plays at once
in its place, and what's lost stays lost.

- For 15 seconds after a viewer reports loss, the source sends each packet together with
  the one before it, as Opus redundancy (RED) does, but only while the link has room.
- A gap that both copies missed is concealed (`conceal` in `watch.js`): a fading echo of
  the last sound fills it, and the next sound fades in. Before, a gap was spliced shut
  with a click.
- A forwarder never puts a sound between two parts of a picture on a viewer's main
  channel. It holds the sound until the picture's last part has gone.

**The picture lane** (`pictures.js`) is unordered and gives up on a message 1.5 seconds
after it was sent (`LIFE_MS`).

- The source moves a viewer's pictures to the lane at the next keyframe. A configuration
  goes on both channels with the same number, because the lane may give it up and the main
  channel may deliver it after its keyframe.
- The viewer puts messages back in order by number. A gap that later messages have waited
  500 ms for (`HOLE_MS`) is given up: the viewer drops that picture, asks for a keyframe,
  and the viewers under it wait for that keyframe too.
- A source skips whole pictures when the lane's oldest waiting message has waited 800 ms.
  Otherwise the connection would give up parts of every picture.
- Keep the lane unordered. An ordered one held a friend's pictures 20 seconds behind a
  single resend.

A viewer or source from before the lanes, and the relay, keep everything on the main
channel. A source offers each lane with a capability bit (`APART`, `PICTURES`) in its
accepted message, and the viewer opens the lane and speaks on it first.

### Voices

A microphone skips the tree. Its sharer sends it straight to every listener.

Between two current pages, a voice rides WebRTC's own audio path (RTP) and not a data
channel (`call.js`). The browser encodes it as Opus with forward error correction, sends it
unreliably, and plays it through its jitter buffer, which conceals what's lost. The reason
is recovery time: after a network cut, a data channel waits on SCTP's resend timer, so a
voice there came back up to 3 seconds after the network did. On call audio it's back in
0.1 seconds.

- **No renegotiation.** The offerer's first offer carries one audio transceiver, and the
  answerer takes it up before answering. A track is never added later. A voice goes on
  with `replaceTrack` and comes off the same way.
- **Encrypted per packet.** `call.worker.js` seals every packet before it's sent and opens
  it before it's played, with the same keys as the stream. A packet with no key is
  dropped, never sent in the clear.
- **Fallback.** A call that opens nothing within three seconds (`CALL_WAIT_MS`) goes back
  to the data channel. A page from before call audio answers receive-only, and nothing
  changes for it.
- **Late sound clocks.** A page that joined straight from a link has no running
  `AudioContext` until its first click, and Firefox's starts a second or two late. A call
  that arrives before the clock runs waits for it and isn't turned down.

A screen's sound never goes on call audio. It stays on the stream, where it keeps time
with the pictures.

## Routes

A viewer takes the best route it can get:

1. **Direct** from the sharer.
2. **Forwarded** by another viewer, which passes on the encrypted messages without
   decoding them for its own viewers.
3. **Through TURN**, when two browsers can't find a direct route. This is still a WebRTC
   connection, just carried by the site's TURN server over UDP.
4. **Through the relay**, the server's WebSocket fallback, when nothing else works or the
   browser has no WebRTC.

A viewer that can't get the stream from the sharer or a forwarder within eight seconds
falls back to the relay. A stream that arrives through the relay or TURN shows a red
"Relayed" badge to that viewer only.

### Back from the relay

Nobody stays on the relay for good (`return.js`). A viewer there tries the direct route
again after ten seconds, then twice as long after each failure, up to a minute apart, for
as long as the share lasts.

The try is a second, muted watch beside the relay's. It takes over at the first picture it
plays, so a try that fails is never seen.

## Adapting to the network

### Delay is the early warning

A link that's sent more than it carries queues first and loses packets only once its queue
is full, by which time viewers are seconds behind. So a watch measures how much later than
usual its stream arrives (`rise.js`): the arrival time minus the sharer's stamp, compared
with the best it has seen in 30 seconds.

Past 150 ms the viewer's report says `QUEUED`. Its source then treats that viewer's
full-layer pictures as lost for the quality steps, counts its upload as pressed, and takes
no new viewer. The sharer steps down before anything is actually lost.

Two rules go with it:

- When every direct viewer of a page is weak at once, the problem is the page's own
  upload. None of them is sent to the relay for it, because the relay would carry the same
  bytes over the same upload.
- A forwarder whose own incoming stream is queueing doesn't take its viewers' word for
  anything. The queue is on its way in.

### Keyframe asks

A viewer that loses its place (its source skipped pictures for it, or it couldn't decrypt
or decode one) asks its source for a keyframe. A forwarder passes the ask up, a converter
makes one itself, and the sharer's worker makes the layer's next picture a keyframe.

Every hop asks at most once a second for each layer, and the worker holds an ask that
comes within a second of the last keyframe until the second is up. A viewer that keeps
failing can't turn every picture into a keyframe.

A viewer only asks a source that offered the capability (`KEYS`), because a source sends a
viewer that says anything unknown to the relay.

### Cuts and breaks

A short network cut or a broken coder should cost a pause, not the route.

- **A decoder or encoder error** rebuilds the coder in place, up to three times in ten
  seconds, before the watch or share fails.
- **A cut on a direct link.** The pair waits three seconds for its route, and the source
  keeps the viewer. Being behind doesn't count as slow while the pair has no route.
- **The burst after a cut.** Everything a viewer sent during the cut arrives at once when
  it ends. A source lets reports, keyframe asks, and pings past their rate limits then,
  where it used to treat the burst as misbehavior and send the viewer to the relay. More
  than 600 messages in a second still counts as a flood.
- **A forwarder that's gone.** A watch that was sent to a forwarder that left asks the
  next one at once.
- **The room connection lost.** Nothing new starts while the page is offline. A sharer's
  relay socket goes down with the room connection, so the relay
  [holds the stream](protocol.md#a-sharer-whose-socket-drops) for 15 seconds while the
  page gets a new ticket and reconnects. Direct viewers notice nothing.

One limit a page can't change: after a cut, a data channel resends lost messages on a
timer that backs off from 0.4 to 3 seconds, so pictures can take up to 3 seconds to
resume once the network is back.
