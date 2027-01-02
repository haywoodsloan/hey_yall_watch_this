# Codecs

Every browser plays H.264, so that's the baseline. With **Stronger compression** on, a
share's full layer goes out in AV1 or HEVC, which look about as sharp on half the data.
This guide covers how a share picks its codec, what happens to viewers that can't play it
or can't keep up, and how a viewer's GPU can convert the stream for others.

It builds on [streaming](streaming.md) and [balancing](balancing.md).

## Stronger compression

A switch under Streaming in Settings. What's remembered is the person's choice
(`strongChoice`): on, off, or none made yet. With none made, it's on where the computer's
GPU has an AV1 or HEVC encoder and off where the CPU would have to do the work (`strongOn`
in `settings.js`). A software AV1 encoder costs about three times the CPU of H.264, so
there the switch shows a warning.

While it's on, the full layer is planned at half its rung's bitrate. The limits:

- **Only the full layer.** The world layer is H.264 for every browser, and so is a full
  layer that just repeats it.
- **Off means untouched.** With the switch off and no viewer asking for a fallback form,
  every encoder configuration and every byte a share sends is exactly what it would be
  without the feature.
- **Never layered.** A strong plan doesn't use temporal layers. AV1 overshot its bitrate
  by 20 to 54% with them.

### Which codec a share uses

For each rung, the worker picks the first of these (`strongPick` in `encoder.worker.js`):

1. AV1 on the GPU.
2. HEVC on the GPU.
3. AV1 on the CPU.

HEVC is only ever a GPU's. No browser encodes or decodes it in software. `strongPlace` in
`engine/index.js` mirrors this rule for the UI, so change both together.

If a strong encoder fails to start or breaks, the rung moves to H.264 for the rest of the
share, and the sharer is told once.

### The GPU

The worker never sets `hardwareAcceleration` on a share's encoder. Left at its default,
Chromium tries the GPU's encoder first and falls back to software by itself. The page asks
the browser what to expect (`isConfigSupported` with `prefer-hardware`) and uses the answer
for the default and for the GPU and CPU marks in the Quality menu.

The GPU is used only for the sizes and frame rates the browser lists it for. Nothing tells
an encoder a different frame rate to get onto the GPU. This is the owner's decision.
Chromium lists NVIDIA's encoders up to 1920x1080 at 120 fps and above that only at 30, so
on those cards 1440p60 is encoded on the CPU in every codec, while 1440p30 and 1080p60 use
the GPU.

Measured on an RTX 5070 Ti at 1080p60, AV1 on the GPU at half the bitrate was about 5 dB
sharper than the GPU's H.264 at the full bitrate, for 5% of the GPU's encoder and almost no
CPU.

### Desktop or video

An AV1 encoder told the picture is text (`contentHint: 'text'`) keeps a desktop much
sharper on less data, but the same hint costs up to a third more data on video. So the
worker looks at the picture once a second (`content.js`): it samples twelve tiles and
counts the 16x16 blocks whose pixels are all equal. Half or more flat is a desktop, and
under a third is video. Three looks in a row change the verdict, never within ten seconds
of the last change, and each change restarts the encoder with the new hint.

Only AV1 plans get a hint. H.264 given one ignores its bitrate, and HEVC has none.

### HEVC

Far more GPUs encode HEVC than AV1, and a GPU's HEVC keeps a moving picture as sharp as
its AV1 at the same bitrate. So a computer whose GPU has HEVC but not AV1 doesn't have to
choose between H.264 and AV1 on its CPU.

HEVC is for moving pictures only. On a page of text it spends more bits than H.264 for a
gain nobody can see. So while the content check says desktop, a share whose strong codec
is HEVC is planned as if the setting were off, in H.264, and returns to HEVC when the
picture moves.

Who can play it:

| Browser | HEVC playback |
| --- | --- |
| Chrome | On a GPU. Nothing to install. |
| Edge on Windows | Only with Microsoft's free HEVC Video Extensions. The front page offers them. |
| Safari | Nearly always. |
| Firefox on Windows and Linux | Not through WebCodecs. |

The site only ever links the free extension. It never points anyone at the paid one.

The browser tests have no HEVC, so they stand VP9 in for it. A real HEVC share is only
ever checked on a real GPU.

## What viewers get

There's one full layer for everyone. Each watch takes it in a **form**, the best its
computer can manage (`form` in `watch.js`):

| Form | The full layer it gets | When |
| --- | --- | --- |
| 1 | As sent. | At the start. |
| 2 | Another codec at the same size and rate: H.264, or the other strong codec from a [converter](#converters). | The browser can't decode the share's codec, or its decoder fell behind on it. |
| 3 | H.264 at half the frame rate. | Its decoder fell behind in H.264. |
| 0 | None. It rests on the world layer. | It fell behind at form 3, or nobody was at the window, or its source can't give it H.264. |

A page learns what its browser decodes once at load, and its join tells the room
(`no_av1`, `no_hevc`), so a sharer knows before the first report. A page that decodes one
strong codec but not the other is barred from form 1 only for shares in the other.

### Stepping down

A watch falls behind when three full-layer pictures in ten seconds find more than eight
waiting to be decoded while the page holds fewer than two decoded ones. The second half of
that test [rules out a GPU decoder](streaming.md#decoders-that-fall-behind) that only
looks slow.

Asking for form 2 or 3 can turn the share to H.264 for the whole room, so only a person
who is actually at the window may start asking. A page is **attended** when it's visible
and focused.

- An attended watch that falls behind steps down one form, and that form is marked as too
  much for this computer.
- An unattended watch that falls behind rests on the world layer instead, which costs
  nobody else anything. The browser may just be saving resources for a window nobody is
  at. When the person comes back, it goes straight back up.
- A hidden page isn't judged at all.

### Climbing back

A watch steps back up one form every 30 seconds. Each form also has its own wait, which
starts at 30 seconds and doubles each time the form fails again within two minutes of a
retry, up to five minutes. A slide from 1 to 0 in one busy moment is back at the top in
about a minute and a half, while a form that keeps failing is retried only every few
minutes.

The viewer's badge has a **Try again now** button that skips the waits.

### When the whole room goes to H.264

While any viewer asks for form 2 or 3 and no converter answers it, the sharer's worker
plans the full layer as if the setting were off: H.264 for everyone, at about twice the
bits. It goes back to the strong codec by itself ten seconds after the last such request
stops.

- For a viewer at form 3, the H.264 is encoded with two temporal layers. The viewer drops
  the upper layer's pictures before decoding, which halves its decoding work. This happens
  only where the encoder can layer without falling back to software: the sharer's CPU
  shouldn't pay for a viewer's step.
- A viewer whose own form is the reason sends the sharer a `behind` signal every four
  seconds, so the sharer's page can name it.
- A request from a page that's [away](streaming.md#hidden-and-away-pages) doesn't count.

### Streaming sticks

A stick's browser says it decodes AV1 even where only its processor could, which is far too
slow. So in the [TV app](features.md#on-a-tv) the page asks the stick's chip what it plays
(`engine/reach.js`), once, as it loads:

- **Size.** 1440p if the chip plays that in H.264 at 30 fps or more, else 1080p.
- **Codec.** AV1 and HEVC count only where the chip plays them at that size at 60 fps.
  Otherwise the stick says `no_av1` or `no_hevc` as it joins and starts at form 2, so a
  [converter](#converters) or the whole room gives it another codec at the same size and
  rate. 30 fps is form 3, as for anyone.

A 1440p share is too large for a stick that plays nothing over 1080p (`no_1440`). There are two
ways to serve it, and the sharer's page picks one (`engine/size.js`):

- **A converter** makes a [1080p picture](#what-a-converter-makes) for the stick, and everyone
  else keeps 1440p.
- **The whole room** goes down to 1080p at the same frame rate (`Share.top` in `streams.js`),
  while no converter covers the stick. The sharer's own tile says whom it's for.

A room that's down goes back to 1440p when the stick leaves, or once somebody can convert for it.
In that case the stick moves under the converter first, and the picture grows three seconds
later, so the stick never loses it. If a picture that grew has to shrink again within a minute,
the next try waits a minute, and then twice as long each time.

### What people see

- **The viewer** gets a badge in the theme's accent color on the sharer's tile while it gets
  less than it could: "H.264", "Half rate", or the small picture's height ("720p"). The note
  says why, and that H.264 costs about twice the bandwidth. Nobody else sees it.
- **The sharer** gets an accent-colored "H.264" badge on their own tile while the share is
  held to H.264. Its note lists the people whose browsers can't decode the codec and the people
  whose computers can't keep up with it.
- **The front page** tells a browser without AV1 that the streams it watches come in
  H.264. It also offers the free HEVC extension to Edge on Windows, and tells a Chromium
  browser with graphics acceleration switched off where to switch it on.

## Converters

Without converters, one viewer that can't play the share's codec turns the full layer to
H.264 for everyone, and one [stick](#streaming-sticks) that can't play its size turns it to
1080p. With them, that viewer watches through another viewer whose GPU re-encodes the layer
for it, and the share stays as it is.

### Who converts

A page asks the browser once which strong codecs its GPU decodes and which rungs it
encodes in H.264, HEVC, and AV1 (`convert.js`). A watch offers to convert while it:

- is live in the tree and takes viewers, so never with the bandwidth saver on,
- decodes the stream as sent,
- isn't running late, and hasn't lately failed to keep up, and
- is on a page that converts fewer than two streams already.

A converter's encoder is always configured with `prefer-hardware`. It must fail rather
than run on someone's CPU for another person's picture. This is the one encoder with that
setting.

### What a converter makes

`pickTarget` in `codecs.js` is the one rule. The converter's page follows it and the
sharer's page plans by it, so a change to it changes both.

- **Size.** The rung the picture belongs to, or the next rung down that the GPU encodes. For a
  stick, that's the next rung down from 1080p at the share's frame rate, so 1080p30 where the
  GPU encodes no 1080p60. It never scales a picture up, and never makes a rung the world layer
  already gives.
- **Codec.** The one with the fewest bits that all of its viewers can play: the other
  strong codec at half the rung's bitrate, or else H.264 at the full bitrate. A smaller picture
  may be in the share's own codec. A share in H.264 is converted only to make it smaller.
- **Exceptions.** Never HEVC for a picture of text. Only H.264 with two temporal layers
  when one of its viewers needs form 3.

### How a conversion runs

- It decodes the stream with a decoder of its own. It can't use the pictures the page
  shows: those wait for their time to play, and a hidden page shows none.
- Each picture keeps the timestamp the sharer gave it, so the converted stream plays in
  step with the rest of the room. Sound passes through untouched.
- The output is encrypted under the room key the sharer is using and sent as a third
  layer beside the two the converter receives.
- Its viewers pass the converted stream on like any stream, so one converter serves a
  whole sub-tree.
- It starts with its first viewer and stops ten seconds after its last.

On an RTX 5070 Ti, converting AV1 at 1080p60 to H.264 added 5 ms of delay and used 8% of
the GPU's encoder.

### Requests and reports

A source that offers `CONVERTS` gets more detail from its viewers: each request says
which strong codecs the viewer and those under it can play, and each report adds what the
viewer's GPU decodes, which rungs it encodes, and how busy it is. A source that offers `SIZES`
also hears whether the viewer makes a picture smaller for a stick, and whether its GPU decodes
H.264 at 1440p. A page from before either, and the relay, see exactly what they always did.

A converter answers requests for a plain codec itself, so the sharer's worker never hears
of them and the share keeps its codec. A stick asks for nothing special. Everyone in the room
knows it by its `no_1440`, so a converter makes the smaller picture for a stick under it, and for
a viewer under it that has a stick under it and can't convert.

### Placing viewers

The sharer's page reads the reports to work out which codecs each viewer can play, who
could convert, and who is left with no codec it can play (`cover.js`). A picture over 1080p
counts as a codec of its own there, which a stick doesn't play.

- A newcomer that can't play the share as sent is sent where it's covered: under a viewer
  already fed a conversion it can play, or under a converter.
- If there's no such place yet but someone may still turn out to be a converter, as in the
  first second or two of a share, the newcomer waits up to three seconds. Placed at once,
  it used to take a seat, turn the room to H.264 for ten seconds, and get moved a second
  later.
- Once a second `planCover` moves at most one viewer with no playable codec to a place
  that covers it. That comes ahead of every other planned move.
- Every other planned move is checked against the same picture (`veto`). None may leave a
  viewer without a codec it can play, put a viewer into a conversion it doesn't need, take
  a viewer from a strong codec to H.264 or from 1440p to 1080p, change what a running
  conversion makes, or put an idle converter to work.
- A converter makes one stream for all of its viewers. So a viewer that needs another codec and
  shares a converter with a stick gets 1080p too, until another converter has room for it.

### The fallback

The whole room in H.264 is always possible. The sharer's page keeps plain requests from
its worker only while every viewer is covered. The room falls back when there's no
converter, or when a viewer has had no playable codec for a second and a half with no
place in sight, or four seconds with one. For a stick that only the size keeps from playing the
share, the room goes to 1080p by the same rule and keeps its codec.

A converter that can't keep up stops offering for a minute, then twice as long each time,
up to eight minutes.

### When a converter goes away for a moment

A viewer that loses its converter isn't a reason to turn the room to H.264 at once. The
converter may have dropped to the relay for a few seconds. So the viewer waits on the
world layer as the sharer's own direct viewer, and the room keeps its codec, for up to 20
seconds (`SPARE_MS`). That's about one trip to the relay and back.

- The wait applies only while the converter is still in the room and still able. It
  doesn't apply if the converter left, turned on the bandwidth saver, or its GPU gave up.
- A second viewer that loses the same converter waits under the first, so one seat holds
  them all and the others stay free for the converter's return.
- The waiting viewer sees a "720p" badge whose note says a higher quality will come back
  within a few seconds.

Don't lengthen that wait without the owner. It's the bound on how long a viewer sits at
the small picture.

### Whose GPU converts

No browser says how busy a GPU is, so its work is counted in pixels encoded per second
(`gpu.js`): the page's own screen share plus whatever it converts. Decoding is left out,
because everyone who watches decodes.

- A conversion starts on the GPU with the least other work, once everything that matters
  more to the viewer has been weighed. A conversion already running still beats starting
  another.
- A running conversion moves to a less busy GPU only if the busier of the two ends up with
  at least a quarter less to do. A move is an interruption and has to buy something.
- When several screens are shared, each sharer's page tells the others at once whose GPU
  it has put to work, so two don't pick the same idle GPU before the reports catch up.
- A GPU that gave up on a conversion counts as busy for eight minutes, so one that never
  failed is asked first.

### Limits

- A conversion is a second encode. Its picture is about 1 dB softer than the sharer's own
  H.264 would be, and it arrives a few milliseconds later.
- Only a viewer with a suitable GPU converts. A room of laptops without one falls back to
  H.264.
- Nothing is converted for a slow network or a small window, only for a codec or a stick's
  size.
- A viewer on the server's relay is never covered. The relay passes on only what the
  sharer sends.
- The browser tests have no GPU and convert in software (`__hywtMediaConvert`), so a
  conversion on a real GPU is only ever checked by hand.
