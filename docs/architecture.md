# How it works

Hey Y'all Watch This is a static page and one small server. The page captures, encodes,
encrypts and plays everything; the server introduces browsers to each other and, when two of
them cannot connect directly, passes their sealed bytes along.

```
   sharer's browser                                  viewer's browser
  ┌────────────────────┐   WebRTC data channel     ┌────────────────────┐
  │ capture → encode   │ ════════════════════════▶ │ open → decode      │
  │ (WebCodecs worker) │   (direct, or through a   │ → canvas + speakers│
  │ → seal (AES-GCM)   │    viewer that forwards)  │                    │
  └─────────┬──────────┘                           └─────────▲──────────┘
            │  wss://…/media  (fallback: the relay)          │
            └──────────────────▶ ┌────────┐ ─────────────────┘
               wss://…/ws        │ server │    wss://…/ws
            ◀──── signaling ───▶ │ (hywt) │ ◀──── signaling ───▶
                                 └────────┘
```

## Hosting

The site needs a server: something has to hold the room's roster, check passwords, carry
the WebRTC handshakes, and relay streams for people whose networks block peer-to-peer
connections. GitHub Pages only serves files, so by itself it cannot host this.

The site is hosted in two parts ([infra/azure-vm](../infra/azure-vm/README.md)):

- **The page** is on an Azure Static Web App, which serves `web/` as it is, for free. The
  deployment writes the server's address into its copy of the page
  (`<meta name="hywt-server">`, read by `config.js`) and gives the Static Web App the same
  security headers the server would send (`SECURITY_HEADERS` in `static.py`). The server
  runs with `HYWT_SITE=0`, serves no files, and takes connections only from that page
  (`HYWT_ALLOWED_ORIGINS`).
- **The server** is one small virtual machine: the room server behind Caddy, which holds
  the HTTPS certificate, and a TURN server (coturn) of the site's own: coturn's own release,
  pinned and built on the machine, since Ubuntu's package gets no security fixes
  ([the TURN server's release](../infra/azure-vm/README.md#the-turn-servers-release)). TURN is why it is a
  virtual machine: TURN runs over UDP, and a container platform's ingress passes only
  HTTP. Two browsers that cannot connect directly meet at the TURN server over UDP, where
  one lost packet delays only itself; the WebSocket relay, whose TCP holds a whole stream
  behind a lost packet, is left for networks that block UDP.

The server can still serve the page itself from one address (`HYWT_SITE=1`, the default),
which is how it runs on a developer's computer and in the tests.

Rooms live in the server's memory. That keeps the server tiny and means there is no
database, but it also means one replica (see [limits](#limits)), and that restarting it
ends every room: a deployment restarts it only when its code changed, and the restarts
security updates need wait for no room to be open
([security updates](../infra/azure-vm/README.md#security-updates)).

## The server (`server/hywt`)

Python on the `websockets` library, one process, one port.

| Module | What it does |
| --- | --- |
| `transport.py` | The listener: static files over HTTP, `/ws` and `/media` WebSockets, `/healthz`. |
| `rooms.py` | Rooms, members, the owner, passwords, resume after a dropped socket, sealed chat and cards passed along. |
| `media_signal.py` | Which members may ask which for a stream, and be answered. |
| `peer_signal.py` | The WebRTC handshake two members make their one connection with. |
| `media_relay.py` | The relay: tickets, the two video layers, the keyframe cache, slow viewers. |
| `protocol.py` | Constants, validators and JSON framing shared with the page. |
| `static.py` | The site's files from memory, with a strict Content-Security-Policy. |
| `turn.py` | A day's pass to the TURN server for each welcome, made from a secret coturn shares. |
| `visitors.py` | Whose connection is whose, as a keyed hash instead of an address. |
| `limits.py` | What one visitor may have: requests, signaling, rooms, chat, relayed data. |
| `logs.py` | The one log handler, which cannot hold anyone's data. |
| `config.py`, `app.py` | Settings and the process entry point. |

### Signaling (`/ws`, JSON)

| From the page | Meaning |
| --- | --- |
| `create {v, name, pub, no_av1?, no_hevc?}` | Start a room. `pub` is the member's ECDH public key; `no_av1: true` says this browser cannot decode AV1 and `no_hevc: true` that it cannot decode HEVC, and the member's roster entry carries each. |
| `join {v, room, name, pub, auth?, resume?, replaces?, no_av1?, no_hevc?}` | Join one; `auth` proves the password, `resume` takes a held place back (keeping the entry's `no_av1` and `no_hevc`), `replaces` names the place the page before this one held ([a reload](#a-reload-back-into-the-room)), never beside `resume`, `no_av1` and `no_hevc` as for `create`. |
| `set_password {auth \| null}` | Owner only: set, change or remove the password. |
| `set_owner {to}` | Owner only: make another present member the owner ([below](#the-rooms-owner)). Answered `error` with `not_owner`, `owner_away` (that member is away or gone), or `owner_too_often` where it cannot be, and nothing changes; naming oneself does nothing. |
| `kick {to}` | Owner only: kick another present member ([below](#kicking-someone)). Answered `error` with `not_owner`, `kick_away` (that member is away), or `kick_too_often` where it cannot be, and nothing changes; naming oneself or someone already gone does nothing. |
| `rename {name}` | Take another display name; the same name again does nothing. One that cannot be a name, or one name too many in a short while, is answered `error` with `invalid_name` or `too_many_renames`, and nothing changes. |
| `key {to, box}` / `key_request` | A sealed key box for one member; a member asking the owner for one. |
| `chat {box}` | A sealed message for the room, base64url, at most 8192 characters (`MAX_CHAT_BOX_LENGTH`). One past the sender's [chat allowance](#holding-one-visitor-back) is answered `error` with `chat_too_fast`, and nothing is sent. |
| `card {to, box}` | A sealed card for one member, saying who the sender is across names and visits; base64url, at most 1024 characters (`MAX_CARD_BOX_LENGTH`). |
| `media_ticket {sharer, kind, role}` | Ask for a one-use relay ticket to share or watch a stream. |
| `media_signal {sharer, kind, to, signal, …}` | A viewer asking a source for a stream (`ask`), and the source's answer: `accept`, `relay`, `forward` (try these members), `end`. A viewer also tells the sharer itself (never a forwarder) that its computer cannot keep up and it is asking for H.264 (`behind`, no other keys), every 4 seconds while it does; any other `behind` is dropped. |
| `peer_signal {to, signal, …}` | The WebRTC handshake between two members: `call`, `offer`, `answer`, `candidate`, `bye`. |
| `ping`, `leave` | Keep-alive; leave for good. |

The server answers with `welcome` (the roster, the streams being shared, STUN servers, a
day's pass to the TURN server where there is one (`turn.py`), a resume token, and `replaces:
true`, `set_owner: true`, and `kick: true`, that it takes a join's `replaces`, a `set_owner`, and a `kick`), and broadcasts `member_joined` (with `back: true`
for someone back, below), `member_left` (with `kicked: true` and `by`, the owner's id, for someone the owner kicked), `member_away`, `member_renamed` (to the sender too), `room` (owner
and whether it is locked, with `given: true` where the owner made someone else the owner), `stream` (someone started or stopped sharing) and `chat` (to
everyone present, the sender too, so every page shows the same order). It passes `key`,
`key_request` and `card` to one member, with who sent it. A malformed `chat` or `card` is
answered `error` with `invalid_message`, and the member stays. The server opens neither.

**Held messages.** The server sends nothing to a member that is away, so a room keeps its
last `chat` messages, sealed, for 40 seconds (`CHAT_HELD_MS`: the resume grace and the time a
dead socket takes to be noticed), at most 64 of them and 256 KB. A member that resumes is
sent every one still held, after its welcome and in order, whether or not the server had
noticed it was gone; the page drops those it already has by their id. A member that joins
afresh is sent none, and a room that empties forgets them.

A stream is named by **who shares it and what kind it is**: `screen` or `mic`. Each member
can share one of each.

**Names.** A display name is 1 to 32 characters with something to see among them, and no
space at either end. `protocol.py` lists what it may not hold (`NAME_DROPPED`: controls, the
zero-width space and its kin, marks that turn the text's direction, private-use characters),
the spaces that are not the plain one (`NAME_SPACES`) and what shows nothing by itself
(`NAME_UNSEEN`), as code points and not as Unicode's classes, because a browser and Python
carry different versions of Unicode's tables. The page mirrors the three lists and cleans
what is typed with them (`cleanName`: dropped, turned into a plain space, cut to length), so a
name it sends is one the server takes. Emoji keep the joiners they are spelled with.
`tests/names.json` holds names both sides are tested against.

A socket that drops without a goodbye keeps its place for 30 seconds; the page reconnects
with its resume token and carries on with the same id and streams. The server closes a socket
it has heard nothing from for 10 seconds (`SOCKET_TIMEOUT_MS`), so the page pings every 2
seconds (`PING_INTERVAL_MS`) and gives up on a socket silent for as long itself. Both run on
the upkeep tick (`tick` in `net/signaling.js`, from `room.js`), never on a timer of the page's
own: Chrome runs a repeating timer of a page hidden for a minute only once a minute, unless
the page plays sound or holds a live track or an open data channel, and a minimised member
watching nothing directly was marked away and joined again every 24 seconds (measured,
2026-12-20).

#### The room's owner

One present member owns the room: it sets the password and hands out the [keys](#encryption).
That is the member with the lowest id, usually whoever created it, until the owner makes someone
else the owner (Sloan, 2026-12-27: the owner can set a new one, and is asked first). The server
keeps that choice (`Room.chosen`) while the member has its place:

- While the chosen owner's connection is down, the present member with the lowest id stands in,
  and the owner has the room back on its return. A stand-in is the owner meanwhile, and may hand
  the room on for good.
- Once it leaves, reloads its page (which makes it a new member), or is away past the grace, the
  choice is forgotten and the present member with the lowest id owns the room.

On the page (`Room.setOwner`, `ui/people.js`) the owner has an empty star on the row of everyone
else who is present, beside the filled one that marks the owner. It opens a question
(`#owner-dialog`, `askOwner` in `ui/room-view.js`) that starts on Cancel, follows a change of
name, and closes by itself once that person leaves or drops, or once the room is no longer this
page's to hand on. Then the server's `room` with `given` has every page say who made whom the
owner; a change of owner that nobody asked for is not said. A page offers none of this where the
server's welcome has no `set_owner`.

#### Kicking someone

The owner can kick anyone else who is present (Sloan, 2026-12-27: the owner can kick a member,
and is asked first). A second button on their row, after the star, opens a question
(`#kick-dialog`, `askKick` in `ui/room-view.js`) that behaves as the one above does. On a yes
(`Room.kick`) the server (`_kick` in `rooms.py`):

- **Sends them out.** It tells them `kicked`, a fatal error, and closes their socket (4006,
  `CLOSE_KICKED`). A page told a fatal error never comes back by itself, one from before this
  either. Their place goes at once, with nothing held for a resume, and so do their relay
  tickets, sockets, and streams.
- **Tells the others.** `member_left` says who kicked them, and every page says so in a toast.
  From then on it is as if they had left: each page closes its connection to them, their viewers
  find another source, and the owner's page changes the [keys](#encryption), so they open nothing
  shared afterwards unless they join again.

Nothing else keeps them out: they may join again as anyone may, and only a password they do not
know stops them. The question says so, and the server keeps no list of people who were kicked
(Sloan, 2026-12-27, who had one that turned their network away taken out again).

The page of someone kicked closes the microphone and whatever it shared, and takes the room's
code out of the address bar, so a reload does not bring them back. Someone whose connection is
down cannot be kicked, since they are back or gone within the grace; so someone standing in for
the owner cannot kick them.

#### A reload back into the room

Sloan (2026-12-21): a page reloaded back into its room needs no second join sound, and the
place the page before held can go at once, since it is the same person back. A reload is a new
page with new keys, so it joins as a new member; what makes it the same person is the place it
names. The page leaving (`pagehide`, `room.leave()` without `chosen`) keeps in
`sessionStorage` the room's code and its place's resume token, where the server said it takes
them (`seat-memory.js`, `hywt.seat`); the next page in the tab takes them out as it loads, and
its first join of that room names the place (`replaces`), also after a password asked for
first. Kept only from leaving to loading, a tab duplicated while in a room never starts with it
and so never takes the first tab's place, and one kept over a minute ago is let go.

The server (`_replace` in `rooms.py`), once the join may enter (a wrong password leaves the old
place be): a place still there goes at once, held or on a socket it has not yet seen die (that
socket is closed `CLOSE_REPLACED`), with `member_left` as if it had left, and the join is
announced with `back: true`, and so is one naming a place that went within a minute
(`RETURN_MS`: a goodbye that arrived, then a password typed again). Each place counts back
once, and a room remembers at most 32 that went (`RETURNS_KEPT`). A token naming nothing is a
plain join. Someone `back` makes no [join sound](#sounds); the toasts say they left and joined,
as before.

A room outlives its last member by 30 seconds (`EMPTY_ROOM_MS`), password and all, so a
reload or everyone stepping out at once does not lose it; whoever comes back first owns it.
An empty room holds nothing, so it counts against nobody's [rooms](#holding-one-visitor-back),
and a server with every room taken ends the one empty longest to make space for a new one.

### Passwords

The password never leaves the browser. The page stretches it with PBKDF2-SHA256 (200,000
rounds, salted with the room code) and derives two independent values with HKDF:

- `auth`, a verifier. The server stores only its SHA-256 and compares it on each join. After
  ten wrong tries within a minute, further tries at that room are refused until the minute
  has passed.
- `kex`, which the server never sees. It salts the key exchange below, so a server (or
  anyone who got past it) that does not know the password cannot read the room's keys.

Both password fields are text fields drawn as dots (`.secret` in `app.css`), never
`type="password"`: a browser offers to save what is typed into one of those, and there is a
new password for every room. `autocomplete="off"` keeps them out of the browser's form
history too. **Generate** in the owner's dialog (`crypto/password.js`) makes twenty random
letters and digits (100 bits) in four groups, copies it and says so; **Save** still sets it.
The page keeps no password once it is set, so an owner who loses a generated one makes
another.

### The relay (`/media`, binary)

A relay connection opens with a ticket from signaling, then carries messages that start
`[version][kind][flags]`. The relay reads nothing past that header: it forwards a sharer's
configuration, video and sound messages to the viewers of that stream, keeps everything
since the last keyframe so a late viewer starts at once, and lets a viewer that falls behind
skip video (never sound) until its backlog is nearly gone and the next keyframe comes, so
it picks the stream up live. Bodies are sealed, so it could not read
them if it tried. What it sends a viewer is counted against that viewer's
[allowance](#holding-one-visitor-back).

A viewer's one message asks for a layer: 0 the world layer, 1 the full layer as sent, 2 the
full layer only in a codec every browser decodes (`LAYER_PLAIN`), 3 that with pictures it may
drop (`LAYER_STEPPED`). The relay says it takes 2 and 3 with `CAP_FORMS` in its accepted
message, and tells the sharer how many viewers ask for each (`KIND_VIEWERS`: viewers, then
requests of 1 or more, 2 or more, and exactly 3). Two header flags tell it what the sharer
sends: `FLAG_STRONG` on the full layer's configuration (its video is AV1 or HEVC, which not
every browser decodes), and
`FLAG_DROPPABLE` on every message of a full-layer picture nothing else refers to. A viewer that
asked for 2 or 3 is never moved onto a strong full layer: it leaves one that turns strong at
the next chunk, without its configuration, and joins one that turns plain at its first
keyframe. Neither flag is in a body's additional data, so a page that knows neither still
opens every body ([Stronger compression](#stronger-compression)).

A viewer may also ask for a keyframe (`KIND_KEY_ASK`, `[version, 15, 0, 0]`), as a WebRTC
receiver sends a picture loss indication, once the relay says it takes one (`CAP_KEYS`): the
relay asks the sharer for a keyframe of the layer that viewer is sent, and the worker makes one
as for a direct viewer's ask. It asks by itself too where a viewer would otherwise wait for the
sharer's next keyframe, half a minute away on a still desktop: one that joins or moves to a
layer whose cache does not start at a keyframe, and one caught up after it skipped. It asks at
most once a second a layer (`KEY_ASK_MS`), never a held sharer; a viewer's asks past its
allowance for layer requests are let go, and a malformed one closes its socket. A sharer's page
from before Dec 21 does not read the ask and goes on as it did.

A sharer's socket that is lost rather than closed by its page (no close code, as when the
server's pings go unanswered through a network cut, or one other than 1000 and 1001) leaves
its channel held for `SHARE_HOLD_MS` (15 seconds, `MEDIA_HOLD_MS`): its viewers stay, waiting,
and the stream stays shared, so its direct viewers lose nothing either. That goes for a socket
found lost by a send (telling the sharer its viewer count) as well as by the step that reads
every socket. The sharer's page opens a new socket with a new ticket, which takes the audience
over as a newer socket always does; with none in time, or when the member or room goes, the
stream ends as a close would have ([Cuts and breaks](#the-engine-webjsengine)). A share its
page stops while its socket is lost has no socket to say goodbye on, so its viewers wait out
the hold before it ends.

## The page (`web/js`)

Plain ES modules, loaded as they are. A strict CSP (`script-src 'self' 'wasm-unsafe-eval'`,
no inline script or style) is why workers and the audio worklets are separate files. The
WebAssembly it allows is the microphone's noise suppressors, files of the site like any other
([Noise cancelling](#noise-cancelling)); no JavaScript can be made from a string.

| Module | What it does |
| --- | --- |
| `main.js` | Lobby until in a room, then the room; the 50 ms upkeep tick and the draw loop. |
| `room.js` | One membership: signaling, the roster, the keys, captures, streams, who each member is (`room.cards`), the messages (`room.chat`), and applying and saving what this person set for others. |
| `net/signaling.js` | The signaling socket, with reconnect, resume, and its keep-alive on the upkeep tick. |
| `room-keys.js`, `crypto/keys.js` | The room's secrets and the boxes that carry them. |
| `crypto/password.js` | The strong password the owner's dialog can generate. |
| `crypto/person.js` | This browser's lasting key pair, the person ID made from it, and making and reading a card. |
| `cards.js` | Who is who: sends this page's card to each member, holds each member's verified person ID, and asks again for a missing one. |
| `chat.js` | The room's messages on this page: cleaning, sealing and sending, receiving, waiting for keys, and whose name each shows. |
| `chat-store.js` | A room's messages kept in this browser, for a reload or a return. |
| `person-prefs.js` | What this person set for others (volume, mute, a hidden screen), by person ID. |
| `streams.js` | A share link per capture and a watch link per stream others share. |
| `return.js` | Trying the direct route again after falling back to the relay. |
| `auto-quality.js` | Stepping a share's quality down while its upload cannot keep up. |
| `capture.js` | The browser's screen picker and the microphone, with its noise cancelling. |
| `muted-talk.js` | When to tell this person they are talking with their microphone off ([below](#mic-off)). |
| `chimes.js` | The sounds for someone joining and someone starting to share a screen ([below](#sounds)). |
| `mic-memory.js` | Whether this tab's microphone was on in its room, for a reload into it ([below](#mic-off)). |
| `seat-memory.js` | The place this tab held in its room, from the page leaving to the next loading, for a reload back into it ([above](#a-reload-back-into-the-room)). |
| `browser.js` | Which browsers may share a screen: Chromium's. The rest watch, listen, and talk. |
| `settings.js` | What is remembered in `localStorage` (besides the person, the kept messages, and the choices for others, [below](#privacy)): name, whether the people panel is out, self view, stream audio, quality, noise cancelling and its level, whether to ask for a name, the microphone and speakers, the join and stream sounds, the bandwidth saver, stronger compression. |
| `devices.js` | The microphones and speakers for Settings, and the speakers the page's sound plays on ([below](#devices-and-the-bandwidth-saver)). |
| `report.js` | The connection report Settings copies: each stream's story, kept in memory while in the room ([below](#the-connection-report)). |
| `version.js` | Whether the site was deployed again since the page loaded (below). |
| `awake.js` | Keeping the computer and its screen awake from joining a room to leaving it (below). |
| `engine/` | The streaming engine (below). |
| `ui/` | The lobby, the stage and its tiles, the people panel, the toolbar, full screen. |
| `ui/chat-view.js` | The Chat section: the list, the box, the way down to new messages, and the unread count ([below](#chat)). |
| `ui/plain-box.js` | The chat's box to write in: an editable element that takes plain text, read back as it shows ([below](#chat)). |
| `ui/markdown.js` | A message's markdown as a tree of plain objects, the words a preview shows, and which addresses are links ([below](#chat)). |
| `ui/settings-dialog.js` | Settings: the name, the microphone and speakers, the join and stream sounds, the bandwidth saver, stronger compression ([below](#settings)). |

A page keeps the version it loaded for as long as it is open, and a room ending does not
reload it, so a tab open across a deployment would take the old page into its next room.
So when a room ends, whether left or lost, the page asks for its own address again past
every cache (`version.js`) and, if the version differs, reloads before the lobby shows,
keeping the lobby's message and the room's code. The version is the response's ETag: the
Static Web App gives every file of one deployment the same one, and the room server each
file its content's hash. A room that is open keeps its version: the page changes only
between rooms.

**Staying awake.** A person in a room wants its streams at some point, also while the page is
minimised or behind another tab for a while. So from joining a room until it ends, however it
ends, the computer and its screen do not go to sleep by themselves; a person who wants their
sleep timers back leaves the room (Sloan, 2026-12-18). A page has no one call for that, so
`awake.js` does two things (`stayAwake`, from `main.js`):

- **The screen**: a screen wake lock (`navigator.wakeLock`). A browser gives one only to a
  page that is showing and takes it back when the page is hidden, so the page asks again each
  time it is shown, and every five seconds while the browser refuses (a battery saver does) or
  has taken it back for a reason of its own (`awakeTick`, from the upkeep tick).
- **The computer**, also while the page is hidden: sound going to the device, which the
  system counts as the computer being in use. It is the engine's own silent source ([the
  sound clock](#the-engine-webjsengine), `steady` in `audio.js`), held for the room as well
  as for its streams, so it lasts until the last of the two lets go. Like a stream's sound it
  needs the click that starts the page's sound: a join straight from a link has it from the
  first click in the room.

Nothing keeps the screen on for a page that is hidden: no browser lets a page do that. A
Chromium page that shares a screen is the one exception, and it is the browser's own doing:
it holds the screen on for as long as a capture runs (`RequestWakeLock` in its
`desktop_capture_device.cc` and `frame_sink_video_capture_device.cc`).

Leaving gives both back at once. The lock is released, and the sound clock is stopped
(`rest` in `audio.js`, an `AudioContext.suspend`), because a clock that runs keeps the sound
device in use, silent or not: Chromium lets a silent one go only after 30 seconds, and Windows
still counted the computer as in use 43 seconds after a room was left (measured on Windows 11,
Chrome 159, 2026-12-18). Only the room ending stops the clock, and never while a stream still
holds it; the click that joins the next room starts it again (`resumeAudio`), also where a
browser has not yet said that it stopped.

### The engine (`web/js/engine`)

- **Sharing** (`share.js`, `encoder.worker.js`, `tap.worklet.js`). A worker encodes the
  screen with WebCodecs (H.264, else VP8 or VP9) into two layers: a small one (the world
  layer), at most 1280x720 at 30 frames a second and no larger than the chosen quality's box
  (so 960x540 at a 540p choice), at 1.9 Mbit/s above 960x540 and 1.2 below (`worldBits` in
  `ladder.js`), and a full one at the sharer's chosen quality (up to 1440p60) that is only
  encoded while a viewer's tile is big enough to want it. With
  [stronger compression](#stronger-compression) on, the full one is AV1, or HEVC where the GPU
  encodes that and not AV1. H.264 goes out in
  Constrained Baseline, or in High at the same level (`highOf` in `ladder.js`) where the
  browser lists the GPU's encoder for High at the plan's size (`withHigh` in
  `encoder.worker.js`): measured on an RTX 5070 Ti, the GPU's High kept a game about 3 dB
  sharper on the same bits (27.8 dB to 24.6 at 1080p60, 26.5 to 23.5 for the 720p world layer),
  while a software encoder is asked for exactly what it was before. A High encoder that fails
  gives way to the ladder's own codecs for the rest of the share (`highBroken`). Both layers
  have a keyframe every two seconds' worth of pictures on every plan: at one a second, the H.264
  full layer was about 0.7 dB softer on a game (27.8 dB to 28.5 on the GPU) and spent a third
  more on a code editor (2.1 Mbit/s to 1.5 on the GPU, 1.5 to 1.0 on the CPU), since an encoder
  holding its bitrate takes a keyframe's bits back from the pictures after it. A desktop's
  capture makes a picture only when something changes (and the worker sends a still screen
  twice a second), so there keyframes can be 10 to 30 seconds apart. A direct viewer that loses
  its place (its source drained it, or it could not open or decode a picture) therefore asks
  for one (`askKey`, `keyFor` in `direct.js`, to a source offering `KEYS`): a forwarder passes
  the ask up, a converter makes one itself, and the sharer's worker makes the layer's next
  picture one at once from the frame it holds, at most about once a second a layer: an ask
  within a second of the last keyframe makes the first picture after that second one
  (`askedKey`, `keyDue`). A one-picture loss on a 1440p desktop changing
  twice a second froze the viewer 14 to 23 seconds before (Dec 21), 0.6 after. A viewer on
  the relay asks the relay, which asks the sharer ([The relay](#the-relay-media-binary)). The
  browser's own
  H.264 encoder (OpenH264) has no High profile, and the GPU's ignores `bitrateMode:
  'constant'` and `latencyMode: 'quality'` to within 0.1 dB, so neither is asked. Sound is
  tapped by an AudioWorklet and encoded as Opus. Where the browser can hand a track's frames
  to a worker, a hidden or minimised tab keeps sharing. Nothing is encoded while nobody
  watches, and a still screen is re-sent twice a second so a newcomer gets a picture.
  Silence is nearly free: of a run of Opus's three-byte packets of it, two or three a second
  are sent instead of fifty. (Opus's own DTX is not used: Chromium's encoder then stamps
  the sound that follows as if no time had passed, which would pull it away from the
  picture.) A chunk goes out in messages of at most 16 KB.
- **Quality** (`ladder.js`, `requalify` in `share.js`, `auto-quality.js`). The sharer picks
  one of eight rungs, 540p30 to 1440p60, before a share or during one. The capture is held
  to the chosen rung's size and frame rate, so a lower choice also captures less. Chromium
  starts a running capture again at a new size or rate only for a track that is alone on
  its source; with a second track it just scales down and thins what it already captures,
  which can never grow. So to move a share the page ends the worker's copy of the track,
  applies the new size to the one that is left, and hands the worker a new copy. The
  browser's picker does not open again and the stream stays up. The worker reads the
  pictures' real size from the new track's first frame, and never scales a picture up: a
  tab smaller than the rung goes out at its own size. A share whose upload or encoder
  cannot keep up steps down by itself and back (`auto-quality.js`); that is the worker's
  alone, scaling and pacing what is captured, and leaves the capture where the sharer put
  it. The sharer is told which it was: the computer, when more than half the pictures lost
  over the looks that led to the step were ones the encoder's queue had no room for
  (`quality.slow`), else the connection. A step takes three strained looks of a second and goes
  one rung down, unless the sharer's upload is measured
  ([One upload per person](#the-engine-webjsengine)) and one viewer's copy of the rung is more
  than it carries (`room` in `quality.js`, `within`): then one strained look is enough, it goes
  straight to the first rung that fits, and no climb goes to one that does not until the measure
  rises. A share whose upload is known before anyone was sent the large picture starts at the
  first rung that fits, with no strained look at all. It steps no lower than a full layer that
  repeats the world layer, or one no larger than 1280x720 at 30 frames a second (`atFloor`): at a 1080p
  choice it stops at 720p30, since 540p60 below it would be a second encode again, and at a
  540p60 choice it may go on to 540p30. A step goes to the next rung no faster than the choice
  (`lower`, `higher`): a 30 frames a second choice steps 1440p30, 1080p30, 720p30, never to a
  60 rung, which plans more bits than the rung above it (1080p60's 6 Mbit/s to 1440p30's 5.5)
  and keyframes half as often on a screen captured at 30. The worker reports each plan's bits a second, and
  the upload planning (`layerBits` in `direct.js`) counts those, so a strong plan counts as
  half its rung. Those are the bits a share is planned at; its encoder is given up to twice as
  many where everyone's connection carries them ("More bits than the plan", below).

  The world layer follows the capture's box: when a new choice moves it (the worker's
  `quality` message with a box that changed, or the first frame of the new track it is handed),
  the worker fits the world layer's picture again, and where its size changes it starts a new
  world encoder at the new size and bits (same codecs), sends that layer's configuration before
  anything the new encoder makes, forces a keyframe, drops pictures made for the old size, and
  plans the full layer again (`refit` in `encoder.worker.js`). It reports the world layer's
  size in its status (`world`), which the page grabs its pictures at where it grabs them itself
  and which `layerBits` counts. A window the person resizes during a share is kept for the next
  plan, as before; it does not move the world layer by itself.
- **Capture rate.** A capture is asked for the rate that is sent, and on Windows it can give less
  (Chrome and Edge 159 on a 143 Hz screen, 2026-12-22): a 60 came at 46 to 57 whether the browser
  was in sight, covered, or minimised, since Windows hands over a new picture at most every 1/60 s
  unless the browser asks it for more (Chromium issue 565075148). Asking for twice the rate gained
  nothing. For part of that afternoon a minimised browser's 60 came at 32 and its 30 at 21; the same
  states gave 46 to 57 that evening, so the cause is not known. A fallback for it was built and taken
  out again the same day (Sloan): do not ask a capture for more than it sends.
- **The sound clock** (`audio.js`, `audible` in `state.js`). Every share is stamped on the
  page's one `AudioContext` and every watch is played on it, so a picture and its sound stay
  together; that only works while the clock runs in real time, which a browser does not
  promise of a silent one. Chromium stops sending a context's sound to the device once it has
  been silent for 30 seconds and runs the context from a timer instead, every 10 ms (its
  `SilentSinkSuspender`, `media/base`), and a late timer's missed turns are not made up. Where
  Windows gives the page's timers only its usual tick of 15.6 ms, which it did in some runs
  of windows lying behind one another and not in others, the clock then runs at 64% of real
  time. A share stamped on it reaches every viewer a third of a
  second later each second: their timing follows the sharer's once a second, so each sees a
  need of about 390 ms, the room's delay climbs towards its most, about two of three pictures
  are shown, nobody offers to convert (a late viewer does not), and captured sound is pulled a
  third too slowly. Measured on Windows 11, Chrome 159 (2026-12-18): three of five runs of a
  room with no sound in it. Chromium never does this to a graph that holds a node it must
  pull by itself (`SetDetectSilenceIfNecessary` in Blink's
  `realtime_audio_destination_handler.cc`), which an analyser with sound coming in and
  nothing connected after it is. A microphone's gauge is one, so a room where everyone had a
  microphone open never showed it. So from the first share or watch to the last (`create` and
  `drop` in `state.js`) the page keeps one such analyser, fed by a source no speaker hears
  (`steady` in `audio.js`). The device then stays in use for as long as a stream is up, as it
  does on any page with a microphone open, and a computer does not go to sleep by itself
  meanwhile: which is wanted, and why the room holds the same source from joining to leaving
  ([staying awake](#the-page-webjs)).
- **Watching** (`watch.js`, `timing.js`, `sync.js`). Decodes with WebCodecs, plays sound
  through one shared `AudioContext`, and draws each picture on the tile's canvas when the
  sound clock says it is due, so picture and sound stay together. Viewers of one screen
  play in step with each other: they measure their clock offset to the sharer and agree on
  a shared delay between 150 and 500 ms. A full layer this browser cannot decode at all is
  refused for good, and the watch keeps the world layer, unless it is in a strong codec, AV1 or
  HEVC (below). One its
  decoder cannot keep up with (three full-layer pictures within ten seconds that find more
  than eight waiting to be decoded while the page has fewer than two decoded ones waiting to
  play, `HELD_FREE`) is taken in a lighter form instead, one step at a time
  ([what viewers get](#stronger-compression)), and climbs back one form every 30 seconds
  (`slowDecode` and `rested` in `watch.js`; the waits are below). The second half of that
  test is there for GPUs. A GPU's decoder lends out a few pictures at a time and decodes no
  more until the page closes one (in Chromium's `d3d_video_decoder.cc` the stream's reference
  pictures and six more: ten for H.264 at 1080p, twelve for HEVC, fourteen for AV1), and the
  page keeps each decoded picture until its time to play, which at 60 pictures a second and
  the room's delay is 9 to 30 of them. So on a GPU the decoder's queue is long for as long as
  the share lasts, the picture is on time all the same, and the page holding decoded pictures
  is how to tell that from a decoder that fell behind, which leaves the page with none.
  Without it every 1080p60 watch on a GPU was taken for slow about once per keyframe, froze
  until the next one each time, and stepped down within seconds (measured on an RTX 5070 Ti,
  2026-12-18). A queue the page's own pictures explain is let grow to what the page's queue
  holds (`FULL_QUEUE` in all); past that the oldest decoded picture goes unseen, which is
  what keeps a hidden page's decoder running. Only a visible page is
  judged (`!document.hidden`), whether or not its window has focus, so a stream on a second
  monitor steps down as one in the focused window does. Slow pictures while the page is hidden
  (a background tab, or a window the browser reports as minimized or covered), or in the five
  seconds after it is visible again or after the person comes back to it, do not count: nobody
  sees a hidden page's pictures. A step-down made while the window had no focus is tried again
  at once when the person comes back; one made while they were at it is not. Only a person at
  the window can take a share from AV1 (or HEVC) to H.264: out of focus, a watch behind on it
  rests on the world layer instead, and a hidden or unfocused page climbs from there straight
  back to it
  ([what viewers get](#stronger-compression)). A page hidden for `AWAY_MS` (ten seconds:
  `away` in `watch.js`, read each tick into `link.away`) is away, and each of its screen
  watches asks as if its tile did not want the full layer: with no viewers of its own it takes
  the world layer, its own form adds nothing to what its viewers ask for, and a forwarded one
  names no form, so a page nobody sees neither holds a share in H.264 nor costs anyone a full
  copy. A window shown without focus is not away. Its report does not change (`OWN_FULL` stays
  the person's choice), or the sharer's planner would move people each time someone minimized.
  It asks as before on the first tick after the page shows again, and the full picture is back
  within about a second.
- **One connection per pair** (`peers.js`). Two members share a single WebRTC connection
  (direct, or through the server's TURN server when no direct route is found), whatever
  passes between them: each stream one takes from the other,
  in either direction, is a data channel of its own on it. A second stream between the same
  two starts in a millisecond with no handshake, everything between them shares one
  congestion window instead of competing, and a backlog on one channel does not hold up
  another, which takes its turn message by message (hence the 16 KB messages: a voice
  never waits long behind a picture). The member with the lower id offers; the other asks
  it to. A pair whose connection does not form in seven seconds is not tried again for 15
  seconds, doubling up to a minute, so every stream between them goes another way at
  once instead of each finding out for itself. A connection nothing has used for 30
  seconds is closed, and one that loses its route has three seconds (`LOST_MS`) to find it
  again before it is closed and made anew: left alone, a browser takes half a minute to call
  it failed.
  Every ten seconds a connection reads its own statistics for whether it runs through a
  TURN server (`relayed`). Beside its channels, the offerer's first offer has one audio
  transceiver, sending and receiving, which the answerer takes up before it answers: it
  carries the two members' voices on the browser's own call audio
  ([Voices](#the-engine-webjsengine)). A page that cannot seal call audio, or one from before
  it, neither offers nor takes it up, and an answer that only receives leaves the pair without
  it. Everything on a connection shares one route (`bundlePolicy: 'max-bundle'`), so the audio
  adds no candidates to the handshake.
- **Direct links** (`direct.js`, `joins.js`, `capacity.js`). A viewer asks the sharer for
  the stream and, once accepted, opens its channel. The viewer speaks first on that channel
  (a request for the world layer), and the source sends its opening messages only when it
  hears it, or after `ADMIT_MS` (250 ms) for a page from before the hello: Chromium can drop
  what a source sends in the `datachannel` event without a word, which left a viewer with the
  stream and no `CONFIG`. A sharer serves three viewers itself;
  beyond that it names viewers that are keeping up, and newcomers connect to one of those
  instead. A forwarder passes on the sealed messages it receives without decoding them for
  its own viewers, so the audience grows as a tree up to five hops deep. The sharer
  measures its upload and rebalances the tree; a viewer whose source leaves moves to
  another and keeps its picture. A viewer that cannot connect to the sharer says so, and
  is named forwarders it may be able to reach instead, so the server's relay is only for
  someone who can reach nobody that has the stream. The sharer's answer to an ask (`route` in
  `joins.js`) is, in order: a forwarder that costs nothing, a wait for one (or, for a viewer
  that cannot take the share's codec, for word of [a converter](#converters)), its own spare seat,
  the swap seat (below), a forwarder reached only through TURN (below), and only then the
  relay. A watch that is a leaf (a return probe,
  a voice, or any watch while the bandwidth saver is on) forwards to nobody. A forwarder's
  viewers get whatever layer it receives, so a forwarder asks its source for the highest
  request among them (`wantsFull`), and a viewer's report says it watches full screen only
  while it takes the full layer. A forwarded watch cannot be moved to another layer by its own
  request, so it also names the form it could take without asking for the layer (`ASK_IF` with
  2 or 3, to a forwarder only; `request` in `watch.js`): its forwarder raises its own request to
  the highest form named (`namedBelow`), but only while it or a viewer wants the layer, so a
  viewer that cannot decode AV1 is sent H.264 the moment its branch carries the large picture,
  and nothing is kept up once nobody watches it. One resting at form 0 names 3 (nothing of its
  own while its page is not attended and can decode AV1: below) and decodes what it is sent as at
  form 3 rather than show nothing new; it is never moved for its form, which is the tree's to
  plan (a watch moving itself would circle the forwarders). A viewer whose GPU can re-encode
  the stream answers such requests itself, with a stream of its own making for the viewers
  under it, and the sharer plans the tree around who takes which codec
  ([converters](#converters)).
- **Sound on a lane of its own** (`lane.js`), as WebRTC sends a call's sound as a stream of its
  own beside its video. On a stream's one ordered, reliable channel a sound waited behind every
  picture queued before it, and for anything the network lost to be sent again, so a keyframe,
  a viewer falling behind or a lossy stretch held the sound up with the pictures. A page source
  offers `APART` (128) in its accepted message; a viewer that hears it opens a second channel on
  the pair's connection, labelled as the stream with `:sound` after it, unordered and never
  sending a message again (`maxRetransmits: 0`), and speaks first on it, once a second: whether
  it lost sound in the last ten seconds (`LOSS_MS`). From the first word the source sends that
  viewer's sound there and nowhere else, numbered: what arrives plays at once in its place, and
  what is lost stays lost. To a viewer that says it lost some the source sends each packet with
  the one before it for 15 seconds (`RED_MS`), as Chromium sends Opus with redundancy (RED) when
  the other side reports loss, but only while the link has room (`RED_ROOM`: the lane holds under
  4 KB unsent and the viewer is not behind), since loss from a link too narrow for the stream
  only grows with more sent. What both copies lost the viewer covers (`conceal` in
  `watch.js`): the last sound played backwards (so it starts where that one ended) and fading
  out, and the next fading in, a plain stand-in for WebRTC's NetEQ; before, a lost stretch was
  spliced shut, with a click, and the lead shrank by its length. A forwarder numbers what it
  passes on afresh, leaving a number out for each sound it lost so its viewers cover it too; a
  sound that comes on its lane while its source is partway through a picture in parts waits for
  the last part before it goes on a viewer's stream channel or into the cache (`flushSounds` in
  `direct.js`), where it would cost that picture. Sound that still comes on the stream's
  channel after the lane carried some was sent before the lane opened, and is dropped. A lane
  backed up past 16 KB skips sound rather than sending it stale. A viewer or source from before
  the lane, the relay, and a lane that closes keep the sound on the stream's channel. A voice
  between two current pages takes neither: it rides call audio (below). Pictures
  take a lane of their own too (next). On the stream's channel a sound waited behind the pictures, so the lead its arrivals set
  covered them too; on the lane it does not, so while the sound sets the watch's time each whole
  picture's arrival counts toward the lead (`pictureHeard` in `watch.js`) or, in step, the need
  (`syncArrived` in `timing.js`), as WebRTC holds a call's sound back to play with its pictures.
  It only raises what the sound's own steering moves to: a picture never cuts the sound. The
  cost, measured on a link policed to 100 KB/s for a stream that wants more (the outage kit's
  `narrow`): sound played about twice as much of the time as on the stream's channel, but most
  pictures came seconds late and were skipped as stale (about 2 a second against 9), where
  before they showed as late as the sound; at 200 KB/s and up, and under 5% loss, both played
  in full. A link too narrow for the stream needs it to send less: the next two.
- **Pictures on a lane of their own** (`pictures.js`), as WebRTC resends a lost video packet
  only while it can still be shown. On the stream's one reliable channel a lost message was sent
  again until it arrived and everything after it waited; when one upload carrying two friends'
  connections overflowed, one connection's resends were lost again and again and it starved,
  sound and all, for up to a minute (measured Dec 21 on a link with a real queue). A page source
  offers `PICTURES` in a second capabilities byte of its accepted message (an older page reads
  one byte); a viewer that hears it opens a third channel on the pair's connection, labelled
  as the stream with `:pictures` after it, unordered and given up `LIFE_MS` (1.5 s) after it was
  sent (`maxPacketLifeTime`), and speaks on it first, once a second. From the next keyframe on
  the source sends that viewer's pictures there and nowhere else, each message numbered, and each
  configuration both there and on the stream's channel with the same number, so a configuration
  given up still arrives and one sent alone on the channel cannot come after its keyframe; the
  viewer takes a configuration numbered past the last it took, from whichever channel brings it
  first. The viewer puts what comes back in turn by its number, as WebRTC's packet buffer does
  (an ordered lane made everything behind one resent message wait for it, and held a friend's
  pictures 20 s on a narrow link); a gap that later messages waited `HOLE_MS` (500 ms) for is
  given up: the viewer drops that picture, waits for a keyframe and asks for one, and a
  forwarder's own viewers of that layer wait for it too. A source judges a lane behind once its
  oldest message still waiting to leave has waited `LANE_WAIT_MS` (800 ms, `picsWait`, from what
  it sent less what still waits), and then skips whole pictures as for a channel behind (above),
  rather than let the connection give up parts of every picture; a keyframe's own time on a
  narrow link fits under it. A lane that closes sends the pictures back to the stream's channel
  from the next keyframe. A viewer or source from before the lane keeps the pictures on the
  stream's channel, and so does the relay. A forwarder still passes on whole what it received,
  so a loss is never repeated down the tree.
- **Sending less as soon as delay rises** (`rise.js`), as WebRTC's delay-based estimate does:
  a link that carries less than it is sent queues first, and loses or falls behind only once its
  queue is full, by which time friends are seconds behind. A watch counts each sound and whole
  picture's arrival less the sharer's stamp for it; the least of each second over 30 s is the
  base (the path with nothing queued), and the least of the last 500 ms less the base is the
  queue, so one late keyframe is no queue, only a time when everything waits. Past 150 ms (and
  until under 75 ms) its report says `QUEUED` (64 in the report's last flags byte, `MORE_BITS`)
  to its source, which then counts that viewer's full-layer pictures as lost for the quality
  steps (`fanned` in `quality.js`), as pressed for the upload measure (`limited` in
  `capacity.js`), and takes no viewer while one says it (`accepting`), each from a report of the
  last `FRESH_MS` (3 s, `queuedBelow`). A forwarder whose own stream queues takes none of its
  viewers' word for its own: its queue is on the way in. A queue that stands for 30 s becomes the
  base: whatever acts on it has acted by then. Two more rules go with it: every direct viewer
  of a page weak at once is the page's own upload short, so none of them is sent to the relay
  for falling behind (the relay carries the same bytes over the same upload, later: a narrow
  upload had sent both friends there for good, 6 to 10 s behind) and none counts as a weak branch
  for the planner, which then moves one under another; and a direct viewer late only because its
  stream queues (`late` in `direct.js`) still takes viewers and is no weak link, since the move
  that puts one under it is the cure. Measured with the queue kit (a sharer's upload held to
  3 Mbit/s with a 400 ms queue, two friends, a stream that wants more): before, both friends
  ended on the relay about 6 s behind with about 7 pictures and 21 to 25 sounds a second;
  after, both stay direct, one moves under the other within seconds, about 18 pictures and 48
  sounds a second, about 1 s behind. At 5 Mbit/s: 14 pictures a second 3 s behind on the relay
  before, 27 a second half a second behind after. (That kit limited the sharer's own computer,
  which holds its programs back; a home router drops what does not fit instead. The numbers
  below are from a kit with the limit on a router of its own.)
- **More bits than the plan** (`boost.js`). A rung's bits are what a room is planned by (who goes
  under whom, what an upload holds, which rung a slow one drops to), and they are low for a fast
  game: 6 Mbit/s at 1080p60 in H.264, the least YouTube asks of a live stream, and half that in
  AV1. So the plan stays at them, and the full layer's encoder is given up to twice as many
  (`MOST`) on top, in every codec alike, wherever everyone's connection carries it. The sharer's
  page raises what it gives by 15% every three seconds (`STEP`, `STEP_MS`) once nothing has gone
  wrong for five (`CALM_MS`), so a share reaches twice its plan about twenty seconds after its
  viewers came, and takes all of it back at the first sign of trouble: a viewer late or
  `QUEUED`, one that now needs H.264 or skipped pictures, or pictures the encoder had no room
  for (`troubled`). One more viewer on the sharer or on any forwarder takes it back too
  (`grown`), as what they carried before says nothing of the copy more, and already as that
  viewer asks (`unboost`): taken back only at the next look, a friend joining two others on a
  14 Mbit/s upload stopped everyone's picture for 0.7 s. After trouble the step
  below is the most for 20 seconds, then four times as long each time it comes again (`cap`,
  `wait`), and a measured upload is never given more than it holds (`most`). A picture that does
  not use its bits stays where it is (`USED`, weighed by the picture, as an encoder deals them
  out): a still desktop takes about 1 Mbit/s whatever it is given, and proves nothing about the
  uploads. Nothing past the plan goes out while anyone gets the stream through the site's server
  (the relay or TURN: `barred`, and the worker by itself), so what the server carries costs what
  it did; nor while the picture is stepped down. The world layer, a full layer that repeats it,
  and a converted copy keep to their own bits. The worker changes the running encoder's bitrate
  in place (`reboost`), with no keyframe, no new encoder, and the same configuration to the
  viewers, whose `bitrate` stays the plan's: a forwarder weighs its places by that (`comesIn`,
  `pastPlan` in `direct.js`), not by what it is sent for the moment. A rung is not stepped down
  for pictures lost while the queue of a step too far drains (`boost` in `auto-quality.js`).
  Measured on real games on an RTX 5070 Ti at 1080p60 (VMAF, 0 to 100, the average of four
  clips): H.264 71 at its plan and 84 at twice; HEVC 63 and 75; AV1 61 and 71 (three of the
  clips). In rooms of real pages behind a router: three friends on a 22 Mbit/s upload reach
  twice the plan at 20 seconds and stay; on 17 it is tried twice, each try taken back within two
  seconds, and stays at one and a half times from 52 seconds on, with no freeze in either.
- **One upload per person** (`capacity.js`). Everything a page sends leaves by one uplink:
  its own screen and voice, and each stream it passes on. So the upload is measured once,
  for the page, as what all its links sent together in a second when the viewers of one of
  them all fell behind (one slow viewer beside others keeping up is that viewer's own
  trouble, and measures nothing). Such a second counts only once the shortage has lasted ten
  seconds, with no gap of more than fifteen (`short`, `CONFIRM_MS`, `APART_MS`): one hiccup of
  the uplink is not its measure, and what a still desktop's sharer was seen to send is far less
  than its uplink carries, so such a measure had moved one viewer under another for good
  (Dec 21). The exception is a shortage that begins within five seconds of a viewer the page
  took on (`fresh`, `NEW_MS`), as at the start of a share: that viewer's copy is one too many,
  and it counts after three seconds without a break (`QUICK_MS`, `BREAK_MS`), and what the page
  sends has been over since it began (`overFrom`), so the cure comes about six seconds into a
  share. A stall, which sends next to nothing (`STEADY`), is no such shortage. What the page
  sends is what its connections put on the wire over the last three seconds, from the browser's
  own statistics (`wireRate` in `peers.js`), voices and resends included: what the channels
  drain swings from a third of what the uplink carries to one and a half times that. A browser
  that gives no such count is measured by its channels, as before. Measured on a 3 Mbit/s
  upload with two friends (Dec 22): a 720p screen smooth from 7 to 9 seconds into the
  share, where it took 18 to 20; a 1080p one from about 7, one step down, where it took 20 and
  three steps; at 5 Mbit/s a 1080p one from 9 to 13 instead of 17. That is the measure of last
  resort: the opening pictures overfill the uplink before anything is known of it, so the
  uplink is checked before that where it can be (the upload check, below).
  Each stream is then allowed what the page's other streams
  do not need, the page's own shares first: a forwarder tells each sharer only what it has
  left for that stream, takes no viewer it cannot carry, and when the page is over lets go
  of one passed-on viewer at a time, never one of its own. A measured uplink is only ever
  filled to 80% (`SAFE`, `holds`), and the fifth kept spare is a fifth of the whole uplink
  however many streams share it: what a stream is allowed (`uploadFor`) is the measure less the
  other streams' needs taken as 80% of themselves, so a stream fits only where it and the rest
  together stay within 80% of the measure. A stream's need is its
  highest rate lately, fading over seconds, but a viewer let go (dropped, sent to the relay)
  takes its copy out of that at once (`eased`), so the page's other streams, and the sharers
  that read their reports, see the room it left straight away; the second that still carried
  that viewer's bytes is not taken as the stream's need. A measure fades when the uplink
  proves worse, and one that nothing has confirmed for 30 seconds is looked at again: by a new
  upload check where one can be made, which costs nobody's picture anything, or else it lifts, so
  a connection that was bad for a while gets its viewers back; found wanting again, it waits
  four times as long before the next try (`CALM_TIMES`), up to eight minutes: half a minute,
  two minutes, then eight. A lift goes no higher than the most
  the page was seen to send and one more copy of the largest stream it sends a viewer, so the
  uplink takes one viewer more than it has carried, and only once that viewer has gone out
  without a shortage does the ceiling rise by the next. A viewer that copy proves one too many
  (a shortage while the measure lifts, `failedAt`) leaves at once: a forwarder over its
  allowance lets go of the newest viewer it took within 15 seconds before that shortage
  (`TRIAL_MS`) without waiting the usual five seconds (`OVER_MS`), since every viewer of the
  page is late while it stays, and the page still lets go of one viewer at a time. `sureFor`
  is a stream's allowance without what a lift added, for a decision that must not rest on a
  guess. A forwarder that would take a viewer only on what a lift added (`guessing`) says so in
  its report (`GUESS`, 128 in the last flags byte, which is now full): it is named after every
  forwarder that knows it can, and no move but an overload, a rescue, or a cover move puts a
  viewer under it, since each such move risked a picture that was fine on a bet already lost
  once (rooms of five and six friends on 3 and 4 Mbit/s uploads traded viewers some 45 times in
  ten simulated minutes). A viewer on the relay is who tries it, out of sight
  ([Back from the relay](#the-engine-webjsengine)): the forwarder tells it so when it takes it
  (`TRIAL`, 2 in ACCEPTED's second capabilities byte), and a try that holds ends the guess. A
  viewer let go is told on its sound and picture lanes too (`letGo`), since the stream's channel
  holds seconds of stream at such a time and closing it drops what has not left: viewers sat up
  to 14 seconds on a source that had let them go. A viewer that a
  planned move sent off the sharer less than `MOVE_GAP_MS` ago and that comes straight back is
  taken by the sharer again, up to its fourth seat, even where its measure says no (`expected`
  in `direct.js`), and a source whose stream queued within the last eight seconds is not late for it
  (`late`): one friend in eight had been left on the relay by a move that did not take. A measure
  is only ever made of a shortage, or of a check that found less than plenty, and an uplink with
  neither has shown nothing less, so where an upload ranks or weighs one forwarder against
  another it counts for no more than 10 Mbit/s, what an unmeasured one counts as (`rated`): a
  measured uplink never ranks above one that was never measured.
- **The upload check** (`upload-check.js`). An uplink used to be measured only by falling short:
  a share on 3 Mbit/s began with every picture frozen for five seconds or more, and a friend who
  could not pass a stream on was found out by freezing whoever was put under them. So a page
  finds out what its uplink carries first, as WebRTC probes a path with a burst of padding before
  it sends more. It opens a channel labelled `upload`, unordered and never resent, to another
  member on the connection the two share, and says `[2, 20, 0, 0]` (HELLO) until the other page
  answers `[2, 20, 1, 0]` (GO), which it does for one page at a time. Then come messages of 1,100
  bytes (`[2, 20, 2, 0]`, when each was sent and how many were), from 2 Mbit/s up, twice as fast
  each 60 ms or round trip, and the other page says every 5 ms how much of them has reached it
  and when (`[2, 20, 3, 0]`). Messages that come later and later at a rate that stays the same
  wait in a queue, and that rate is what the uplink carries (`judge`). Ones that keep up with
  16 Mbit/s (`FAST`) say it is quicker than anything here needs to know, and the page stays
  unmeasured, as every page was before. No more is ever on its way than arrives in a round trip
  and 80 ms (`inFlight`), so the queue the check builds stays about a tenth of a second. A check
  takes a third of a second and up to half a megabyte on most connections. Over a round trip of
  100 ms and more the pace takes most of its time (`MOST_MS`) or its 700 KB (`MOST_BYTES`) to
  double its way up, about a second on a connection that has sent nothing yet. So a check that
  runs out of either still hears what is on its way, and an uplink that kept up at 10 Mbit/s to
  the end is quick too (`settle`). Before that, all 12 checks from a quick connection to the
  site's TURN server and back, 100 ms, found nothing (Dec 23).
  - *What it does not say.* A lost message where no queue was makes the connection send half as
    much from then on, whatever the uplink carries, so such a check says nothing (`spoiled`), and
    an uplink called short is checked once more, with another member where there is one: the
    better of the two counts, and a second that says nothing leaves nothing known. Over a round
    trip of 150 ms and more a check mostly runs out of time and says nothing. A page from
    before the check closes the channel at once. In all of these the page is measured by a
    shortage as above, and its measure lifts.
  - *When.* As the browser's picker for a screen opens (`startScreen` in `room.js`), unless one
    was made in the last minute, so it is over before there is a picture to send; else as soon as
    there is someone to check with, and a screen's sharer holds whoever asks meanwhile
    unanswered, for up to two seconds (`CHECK_MS` in `direct.js`). A page that watches a screen
    checks once, with its source, or with the sharer where it comes through the relay. A page in a
    room with no screen checks with someone it is connected to already, as by a voice, and opens
    no connection for it. A page whose bandwidth saver is on passes nothing on and checks nothing
    unless it shares. A forwarder holds nobody for its own check: it takes a viewer, and lets it go
    at once where the check then says so.
  - *What it decides.* The figure is the page's measure from then on (`checked`), and is no guess
    (`sureFor`). The share starts at a rung that fits; the viewers the uplink cannot carry
    directly go under others as they ask, not after a freeze; a forwarder takes no viewer it
    cannot carry, reckoning by what the stream was planned at (`bitrate` in a full layer's
    configuration) for the stream's first three seconds, when what arrives still says little
    (`plannedIn`); and the page tells the sharers it watches (`[2, 20, 4, n]`, TELL, on a report's
    scale), so a viewer on the relay that could not pass the stream on is not given the swap seat
    (`uplinkOf`, `swaps`). What the page sends never raises the figure, since what it hands its
    connections in a burst still waits in the uplink's queue. A shortage lowers it as it lowers
    any measure, and shows the check was wrong: the next look then waits four times as long. One
    on an uplink that was called quick may be a busy computer's, so the look after the first
    waits half a minute, and only the look after another waits longer.
  - *Looking again.* A measure that has stood for 30 seconds, then two minutes, then eight is
    checked again. It rises where the check found 15% more (`AGAIN`), falls where it found that
    much less, and is gone where the uplink turned out quick. A check made beside pictures the page
    is sending finds less than the uplink carries, as they take their part, so it only ever raises
    a measure, and a page that has none yet is not checked then. What they take cannot be added
    to it, since the check pushes them aside: that read 4.8 Mbit/s on a 3 Mbit/s uplink. By
    itself it found 2.7 there, and 4.0 and 4.7 on uplinks that had gone from 3 to 5 and 6, enough
    for the share to climb back. A quick one is not looked at again but for a new share.
  A sharer always takes its first viewer itself, however small its uplink: the relay would take
  the same copy over the same upload. A seat after that goes to a newcomer only where a
  measured uplink holds the copies the sharer will soon send: a viewer asks for the small
  picture as it connects and for the large one moments later, so the newcomer is counted at
  what most of the others ask for, or at the large picture where nobody has said yet
  (`soonSent` in `joins.js`). Counting it at the small one gave seats an uplink of 6 to 11
  Mbit/s could not pay for: every friend's picture stood still for some seconds, and then one
  was moved (Dec 23). A second viewer that asks before the share's worker has said what it
  makes waits those 0.3 seconds, since until then a copy of either picture is taken to cost the
  small one's rate. On real pages, two friends on a 1600x900 share over 6 Mbit/s stood still
  for 6.2 s at the start before and 1.0 s after, the wait for the first picture included, and
  at 1080p over 8 Mbit/s 4.6 and 0.8 s; five friends on a quick upload saw their first picture
  in 0.8 s both ways. Two more rules came with it. While a forwarder is about to say whether it
  has room, a newcomer waits those moments for it rather than be sent to one that may refuse,
  which cost it ten seconds on the relay. And where the uplink holds no copy more and no viewer
  has room, a free seat still comes before the relay while nobody else is on it (`alike`): the
  relay's copy would go up the same uplink, and others can go under a viewer in a seat.
- **Slow and late connections** (`direct.js`, `rescue.js`). A viewer counts as behind once
  a second and a half of its layer is waiting to be sent to it, once its picture lane's oldest
  waiting message has waited 800 ms, or once its channel, behind, has not drained 16 KB in two
  seconds while over the mark it drains to (`STALL_MS`, `STALL_BYTES`): a connection whose
  resends stalled after a link overflowed holds little and sends nothing, and its viewer saw no
  picture for a minute. Nobody should watch
  through a viewer the stream reaches in fits and starts, or more than 300 ms late, so
  such a viewer is marked weak in the tree: by its source, which sees its channel back up,
  or by itself, from the lag it already measures to stay in step. A weak viewer keeps
  watching, but no newcomer is sent to it, no planned move puts anyone under it, and the
  sharer moves the viewers it already has, with theirs, to a healthy place (a rescue, one
  every five seconds; to a place that leaves someone without a codec they take only once the
  source has been weak for ten seconds without a break, [below](#converters)). A viewer sent
  to the relay for falling behind is taken back after a minute, every time.
- **Seats** (`seats.js`). The sharer's places (seats: three, a fourth as a last resort) go to
  viewers that pass the stream on, not to whoever asked first, since a seat held by someone who
  forwards to nobody sends everyone after them deeper or to the relay. A direct viewer is idle
  once it has reported, serves nobody, and does not offer to take a viewer (its bandwidth saver
  is on, or its uplink is full) or is weak; idle without a break for ten seconds (`SEAT_MS`) it
  is idle for a seat. The rules, each run on the sharer's page:
  - *The swap seat.* When every seat is held, nobody anywhere in the tree offers to take a
    viewer and some seat-holder is idle, a viewer that would otherwise wait or go to the relay
    for want of a seat is taken as one more (`swaps`, from `route`), so that it can become the
    forwarder the idle viewers move under. Past the fourth seat that lasts 15 seconds at most
    (`SWAP_MS`): unresolved by then, the newest direct viewer goes to the relay (`bounce`); the
    ones that held seats before it never do, and nobody is taken past the fourth seat for a
    minute after (`SWAP_REST_MS`), so viewers asking one after another do not keep the sharer
    sending a copy too many. A viewer that was idle for a seat is not given the swap seat for
    five minutes (`DULL_MS`), since it would only sit idle in it again, nor one whose own upload
    check said that it cannot pass on what an idle one gets. At three seats
    it is the fourth seat a viewer coming back from the relay would otherwise never take, so a
    room whose three seats are all idle does not leave it on the relay for good.
    While the sharer serves more than three, one coming back leaves the forwarders' room to the
    surplus, but only for ten seconds (`SURPLUS_MS`): a surplus still there then has nowhere to
    go, and waiting for it had left the viewer on the relay for good.
  - *Idle first.* While the sharer serves more than three, an idle seat-holder moves under a
    forwarder before any other direct viewer does (`seatSurplus`), into a branch already
    carrying its layer; past the fourth seat (a swap to resolve) into any branch with room.
    Its place is the deepest that adds no level: a leaf belongs at the bottom, and the shallow
    places stay free for viewers that pass the stream on.
  - *Promotion.* A seat that comes free is filled from below (`promoteMove`): the viewer that
    forwards or offers to and saves the most levels (its viewers come up with it) moves up to
    the sharer, which takes it when it asks. Only where the sharer's sure upload (`sureFor`)
    holds it: a guess never pulls a viewer onto the sharer. And only where the tree gets a level
    shallower for it, at once or with one lift (below) after it (`lifts`): everyone plays at the
    delay the slowest viewer needs, so a move that leaves others on the deepest level is an
    interruption that buys nobody anything, and the seat is better kept for the next to join
    (Dec 23; it was a fifth of all moves in simulated rooms).
  - *The swap.* With three seats held and one idle, where a viewer below forwards to viewers of
    its own and would be promoted once that seat is free, the idle seat-holder makes way
    (`swapMove`) and the promotion follows, where the tree gets a level shallower for the two moves,
    and one lift at most, by the place the idle one goes to as well. Offering alone is not enough, so a small
    settled room is not reshuffled for nothing. A viewer moved off a seat is not promoted back for
    five minutes (`SEAT_REST_MS`).
  - *Relief.* A viewer below the sharer's own that the stream has reached late for ten seconds
    without a break (`LATE_MS`), serving nobody, whose source is healthy (else a rescue moves
    it), moves once to another forwarder (`reliefMove`): one above it, where its path gets no
    longer, or, where none above it has room (a full tree has none), one at its own level, a
    level further from the sharer, as long as the tree gets no deeper for it. What makes a
    viewer late under a healthy source is that one connection far more often than one hop
    more. It is not moved again for five minutes (`LATE_REST_MS`). A relief never takes a
    place `veto` refuses, and never the sharer's free seat; a direct viewer is not relieved,
    its path being the shortest already.
  - *Undo.* A relief that took a viewer a level further from the sharer was no cure when the
    viewer is still late 30 seconds after it (`UNDO_AFTER_MS`): the lateness was its own. That
    alone does not send it back, since the way back is a second change of source for it: it
    stays unless the room would be better (Sloan, 2026-12-19). Better is one of two things,
    seen for ten seconds without a break (`track` keeps since when, `lowered`'s `better`): the
    viewer is the last one on the deepest level, so the tree gets a level shallower; or the
    room's slowest viewer needs at least 50 ms (`UNDO_GAIN_MS`) more delay than at any time in
    the ten seconds before the relief, so the relief made the delay everyone plays at worse
    (the shared delay of Watching above follows the slowest need; the needs reach the sharer
    without a viewer's id, so it is the room's slowest that is compared, `syncSlowest`). Then,
    up to 90 seconds after the relief (`UNDO_UNTIL_MS`), it goes
    back to the source it left (`undoMove`), if it still serves nobody, has been late for ten
    seconds without a break, and that source is healthy, at least two levels above it, has room
    and an upload that holds it, and `veto` lets it. The old place is not kept for it: if
    someone took it, the viewer stays. An undo is no second relief, which still waits
    `LATE_REST_MS`.

  Each second the sharer plans at most one move, in this order (`balance` in `direct.js`): a viewer
  left without a codec it takes ([converters](#converters)); then an overload move once the sharer
  has been past `SAFE` for `OVER_MS`, a rescue, an idle seat-holder off a surplus seat, any other
  surplus move, a relief, an undo; then, unless a full-screen choice is still settling, a layer
  move, a promotion, a swap, a peak move, a lift, and a late cover move. A peak move takes a viewer
  from the person who sends the most for their upload, and only where that is more than 10 Mbit/s
  over all the screens (`NOMINAL`), or the same share of a measured upload: below it nobody is
  short of anything, and evening the uploads out would interrupt someone for nothing. The time past
  `SAFE` adds up over the last three minutes (`overFor`, `OVER_KEEP_MS`): a share short of upload steps its
  picture down in less than `OVER_MS`, which fits, and climbs back to one of which a single copy
  fits, so before this a sharer whose upload fell to 5 Mbit/s with two viewers of its own was short
  for four seconds at every climb, for good, and never moved the one viewer too many. While others
  share too, each stretch counts by itself: adding them up only made more moves there. Within five
  seconds of a move only a surplus is moved (idle seat-holders first). A lift takes a viewer from
  the deepest level (the third or lower) to a place two levels up only when every viewer at that
  level can be given a place of its own at once, `veto` included (`liftMove` deals them out): a lift
  that cannot empty the level is for nothing. The sharer keeps where each planned move took its
  viewer from for five minutes (`cameFrom`, `BACK_MS`), and in that time the calm moves (a peak
  move, a lift, a late cover move) never put the viewer back under that source while it is still
  under the one it was under then (a source that has itself moved is a new place); a peak move or a
  lift takes its next choice instead. Two calm moves could otherwise trade one viewer back and forth
  for ever. A layer move, a peak move, and a lift also never put a viewer that does not take the
  stream as sent under one that does and is fed a conversion (`pins` in `cover.js`): that viewer
  would keep its new source in the conversion, which is what the late cover move undoes. The moves
  that are needed (overload, rescue, surplus, seat, relief, undo, a viewer left without its codec),
  a layer move (a viewer that turns full screen on and off gets its place back), and a promotion or
  a swap (with rests of their own) are not held back by the five minutes.
- **Several screens** (`screens.js`). Each sharer's page places and moves the viewers of its own
  screen, but the people who pass one screen on pass the others on too, each over one upload. Until
  Dec 22 each page planned alone: both gave the same person two viewers, and when that upload
  fell short both read it in the same reports and both moved a viewer off, one move too many. Now
  the sharers' pages hold one plan between them. Each two of them open a channel labelled
  `screens` on the connection they share (the lower id does), and once a second, or within a
  tenth of one of giving someone a viewer, each says what it has every person send of its screen
  (its own share included) and whom its next move touches. Nothing of this passes the server.
  Every page still decides for its own screen and nobody leads, so nothing is handed over when a
  sharer stops or leaves; what another page said counts until it has been silent for five seconds
  (`SILENT_MS`). What it changes:
  - *Placing.* A forwarder whom one viewer more would take past 10 Mbit/s over all the screens
    (`crowded`; `NOMINAL`, what one upload is taken to carry), some of it for another screen, is
    named after every one with room, before the levels count, unless that would take the tree to
    its last level (`MAX_DEPTH`). Where everyone is past it, the one furthest past comes last
    (`crowding`, in whole uploads). No relief, surplus move, or calm move
    puts a viewer there either, unless a viewer is waiting for a place or the sharer serves past
    its fourth seat.
  - *What is on its way.* A person's report shows a viewer another page gave them only seconds
    later, so for four seconds (`FLUX_MS`) that viewer is taken off the upload the report gives
    (`uploadNow`).
  - *Evening out.* A peak move or a lift has to leave both people it touches carrying clearly
    less, over every screen, than the one it relieves carries now (`worth`).
  - *One answer.* A move that can wait (a relief, an undo, a layer move, a promotion, a swap, a
    peak move, a lift, a late cover move) is said half a second before it is made (`agreed`,
    `NOTICE_MS`), by every page but the lowest id sharing, which makes its own at once. It is
    not made while another page's move touches either of its two people, nor within four seconds of
    another page having relieved the one or loaded the other. A move that cannot wait (an overload,
    a rescue, a surplus, a viewer without its codec) is made as before.
  - *The GPUs.* Beside its plan each page says whose GPU it has convert, and how much
    ([whose GPU converts](#whose-gpu-converts)).

  With one screen shared, or where the other sharer's page is from before this (it closes the
  channel, and is asked again ever more rarely, a minute apart at most) or cannot be reached, each
  screen is planned exactly as before. Over 400 random simulated rooms each, two screens took 11%
  fewer moves and three 16% fewer, viewers spent 7% and 8% less time on a source that could not
  carry them, and the times two pages moved a viewer off or onto the same person within three
  seconds fell by 87%; the price is a stream reaching its viewers 2% and 3% deeper in the tree. In
  fuller rooms (12 to 16 people) the gain is smaller: 6% and 14% fewer moves, and time spent
  behind much the same.
- **Viewers reached through TURN** (`heard` in `direct.js`, `anyDirect` in `peers.js`). A
  viewer whose stream reaches it through the TURN server, from a source whose own does not, is
  costly to put anyone under: every stream it passed on would cross the server too, where the
  viewers it would serve could have the stream from someone else for nothing (about $0.24 an
  hour each at 1080p60). The sharer's page keeps such a viewer's report without `TAKES`, so no
  newcomer is named it, no planned move targets it, and an idle one in a seat gives the seat up
  by the seat rules above; it is named only as the last thing before the relay (`forwarders`
  with `last`, which claims a place like any naming). The viewers it already has stay: a move is
  an interruption and would buy the room nothing. The sharer's page knows two ways: for its own
  direct viewers, its own look at their connection (`relayed`, `turned`), which counts only
  while it reaches some member without a relay (`anyDirect`); for viewers further down, the
  viewer's own word in its report (`TURNED`), which counts only where its source is not itself
  reached through TURN. It cannot tell, and plans as without the rule, where the sharer reaches
  everyone through TURN (then the sharer is the one behind the strict network), under a source
  that is reached so too (the route may be the source's doing), behind an older forwarder (which
  strips the bit), and in a room with no connection through TURN, where every report is kept
  as it came and every byte sent is the same. A viewer still says it takes more (`accepting`):
  one that refused viewers itself left people on the relay for good in rooms of many TURN-only
  viewers (measured, 2026-12-20). A costly viewer whose GPU could convert is given nobody to
  convert for.
- **Back from the relay** (`return.js`). Sloan's rule: nobody stays on the server relay for
  good. A viewer on it tries the direct route again after ten seconds, then twice as long
  after each try that fails, but never more than a minute apart, for as long as the share
  lasts. A try costs a handful of small signals. The try is a second, muted watch beside the
  relay's, and takes over at the first picture it plays, or, from a source that takes it on a
  guess (`trial`, above), once it has played for five seconds without its stream queueing
  (`PROVE_MS`): a try that fails is then never seen, as the relay's picture stays up. Other tries
  take over at once, since two copies of the stream may be more than the viewer's own connection
  carries. The page plays its pictures each display frame like the watch's own, on no canvas
  (`Watcher.show`), or it would never be seen to show one.
- **Live first.** Sloan's rule: a viewer that falls behind jumps to what is live, and
  nothing it missed is replayed. A source stops sending pictures to a viewer that is behind
  until its channel holds under an eighth of that mark, then starts again at a keyframe, which
  it asks for (see Sharing; the server relay does the same, and asks the sharer for it). On
  the watching page, a picture or sound arriving more
  than a quarter second after its time is what a stall held back: it is not shown or
  played and does not raise what the viewer asks the room to wait for, and a viewer left
  playing later than it needs moves up after a second, dropping the sound it had
  scheduled (`sync.js`, `watch.js`). Only when everything keeps arriving that late (a
  second of sound, three of pictures) is it a slower path, which the viewer then plays.
- **Cuts and breaks.** A short network cut or a broken coder costs a picture's pause, not the
  route (measured with each person's traffic dropped for 3 to 15 seconds, Dec 21; the kit is
  in the project's files, `interrupts/`). What each side does:
  - *A decoder or encoder that fails* is made again in place, up to `BREAKS` (3) times within
    `BREAK_MS` (ten seconds): a watch's decoder (`mend` and `pictureDecoder` in `watch.js`)
    asks its source for a keyframe and keeps its link, and the share's encoders (`mendable` in
    `encoder.worker.js`) start again, the full layer through a new plan (`broke`). Past that
    the watch or share fails as before (to the relay, or `FAILED_RETRY`). Before, one decoder
    error sent a direct viewer to the relay for ten seconds.
  - *A keyframe ask that comes within a second of the layer's last keyframe* is kept until the
    second is up (`keyDue` in `encoder.worker.js`) rather than let go, so a viewer back from a
    cut that lost its place again just after one does not wait for the next natural keyframe.
  - *A cut on a direct link.* The pair waits for its route (`LOST_MS`, above), and the source
    keeps the viewer: behind is not slow while the pair has no route, and counts towards
    `SLOW_MS` only from when it has one again (`steadySince` in `peers.js`). What a viewer
    sent during the cut arrives at once when it ends: reports, keyframe asks and pings past
    their rate are let go (`fromViewer` in `direct.js`, `heardBelow` in `timing.js`), where
    before the burst counted as misbehaving and sent the viewer to the relay; a malformed one,
    a layer ask past its rate, or more than `FLOOD` (600) messages of any kind in a second
    still does. The browser says a route is lost only five to seven seconds into a cut, so
    until then a viewer that pings (`synced`, every two seconds at most) and has said nothing
    for `HUSH_MS` (3 s) is taken to be cut off, not slow, and its time behind counts again only
    from when it is heard again (`backAt`): a slow viewer's own messages still come up.
  - *A forwarder that is gone.* A watch sent to a forwarder that left the room, or that the
    server holds away before it answered, asks the next one at once (`forwarderGone` in
    `streams.js`), not after `FORWARD_TIMEOUT_MS` (4 s). Someone who left just as a newcomer was
    named to them cost that newcomer the whole wait: 7 of the 5,161 streams of 200 busy evenings
    (Dec 27).
  - *The room connection lost.* Nothing new starts while the page is offline (`online` in
    `streams.js`), and a direct watch's connect wait (`DIRECT_TIMEOUT_MS`, the forwarded one's
    too) counts only while it is online (`offAt`): no route can form meanwhile, and the wait
    running out sent the watch to the relay. A watch asked for while the room or its source
    was down whose ask was never answered (`answered` in the link's stats) is asked again as
    soon as both are back (`downAt`, `reaches`), not after the eight seconds of the fallback:
    the room server never passed the ask on. A sharer's relay socket goes down with its room
    connection, since the server's pings go unanswered: the relay holds its channel for
    `SHARE_HOLD_MS` (15 s, above), the worker stops sending to it and says so (`lost`), and
    once the room is back the page asks for a share ticket and hands it to the worker
    (`relink` in `share.js`). The worker's new socket (`next`) takes the audience over once
    the relay accepts it, and sends both layers' configurations to the relay alone (the
    direct viewers hold them already, and a configuration again would make their decoders
    anew) and a keyframe of each. The page does so after any cut of the room connection
    (`cut`), since a socket the server closed meanwhile can still look open to the page, so
    the old socket carries on until the new one is accepted, and one that fails leaves the
    old one as it was, only doubted (`doubtAt`, reported as `lost`: the page asks again). One
    ask is out at a time: the page asks again `RELINK_MS` (two seconds) after a new socket
    failed, and `TICKET_TIMEOUT_MS` (five) after an ask or a socket that has not answered
    (`dialing`), and a newer ticket replaces a socket still on its way with a close that is
    not a goodbye, so a relay that took it meanwhile holds the share for the newer one. A
    worker whose relay stays lost or doubted for 20 seconds (`RELINK_WAIT_MS` in
    `encoder.worker.js`) ends the share as before. A sharer offline 15 seconds was back for both its viewers 1.8 seconds
    after its network returned, with the same links; before, 8.1 seconds, through a share
    started again.
  - *What is left.* A data channel sends its lost messages again after a wait that doubles
    from 0.4 s up to 3 s (Chromium's SCTP), so a link that kept its connection through a cut
    carries pictures again anywhere from at once to about 3 s after the network is back (3.1 s
    after a 3 s cut, 1.4 s after an 8 s one), and nothing a page can set changes that: the
    sound lane shares the connection, so it comes back with the pictures.
- **Voices** are small, so a microphone skips the tree: its sharer sends it straight to
  every listener, with a shorter playback delay.
- **Voices on call audio** (`call.js`, 2026-12-21). Between two current pages a voice rides
  WebRTC's own audio path (RTP) on the pair's connection instead of a data channel, as any
  video call sends its sound: the browser encodes it as Opus with its in-band loss cover
  (FEC), held to the voice's own 64 kbps (`CALL_BITS`, where Chromium would pick 32 and still
  lowers it on a short route), sends it unreliably, and plays it through its jitter buffer (NetEQ), which conceals
  what is lost. A data channel waits on SCTP's resend timer after a cut, so a voice there came
  back up to 3 s after the network did. Measured with the outage kit (a talker's or listener's
  traffic dropped, one run each, sandbox loopback): after a talker's 3 s cut the voice came
  back 0.1 s after the network for both listeners on call audio, 0.4 and 2.8 s on the stream;
  after an 8 s cut 0.1 s against 0.3 and 0.4 s; after a listener's 3 s cut 0.1 s against
  0.3 s. With 30% of the talker's packets lost for 10 s, call audio had no silence over 0.2 s
  in two runs (Opus FEC rebuilt some packets, the jitter buffer concealed the rest at 20 to 37
  ms of delay); the stream had none in one run and 2.3 s of it in the other. The voice share
  still encodes for the relay and for listeners the call does not reach. When it admits a
  listener whose pair is `callable` (both pages took the transceiver up), it puts its sound
  on the pair's sender (`callTrack`: a `MediaStreamAudioDestinationNode` fed from the same node
  its encoder taps, so a new microphone or noise cancelling carries over, and silent while the
  share is muted), tells the listener `[WIRE, CALL, 0, 1]` before anything else (17, a kind
  only pages send each other), and sends it no sound on its channel or lane from then on. The
  listener plays the pair's receiver through a muted `<audio>` element (Chromium's Web Audio
  hears a remote track only while an element plays it) into the same measure and volume as
  the stream's sound (`outlet` in `watch.js`), so its icon and slider work as before, and
  drops sound that still comes on the stream. What the call opens counts as the watch's sound
  and what it cannot open as unopened, so a missing key is asked for again. A call that opens
  nothing within `CALL_WAIT_MS` (3 s) goes back to the stream for that watch: the listener
  says `[WIRE, CALL, 0, 0]` and the source sends its sound on the channel again. A call that
  comes before the listener's sound clock runs waits for it (`callWaiting`), and its watch
  counts as started meanwhile: a page that joined straight from a link has no clock before its
  first click, and Firefox's ran 1.3 to 1.8 s after the click that joined where Chromium's took
  about 10 ms (measured 2026-12-22 on Linux). Until then such a call was turned down at once, and
  every voice already talking when the person joined stayed on the stream. A share that
  ends, or a listener let go, takes the track off the sender, unless a newer share already put
  its own on. Each packet is sealed and opened in a worker (`call.worker.js`, through
  `RTCRtpScriptTransform`) with the same keys as the stream, so the server that passes the
  handshake never hears a voice; a browser without that API keeps voices on the stream. A
  screen's sound stays on the stream (on its lane), where it keeps time with the pictures.
- **Fallback.** A viewer that cannot get the stream from the sharer or a forwarder within
  eight seconds, or whose browser has no WebRTC, watches through the server's relay, and
  tries the direct route again later.

### Stronger compression

A switch under Streaming in Settings. In a browser that may not share a screen it is off and
out of use, and says that sharing needs a Chromium browser. What is remembered is
the person's choice, `strongChoice`: 'on', 'off', or '' while they have made none. With none
made it is on where the computer's GPU has an AV1 or HEVC encoder and off where the CPU would
have to encode (`strongOn` in `settings.js`, from `engine.strongHardware()`); there the switch
shows a warning that the CPU will do the work. Where the browser can encode neither AV1 nor, on
a GPU, HEVC the switch is off and out of use, and says why. `room.setStrongCompression(on)`
records a choice, and switches a screen shared at the time. While it is on, a shared screen's
full layer goes out in AV1 (main profile, at the level its rung's size and rate need, `av1` in
`ladder.js`) at half the rung's bits, and never past half of what H.264 would be given, with a keyframe every two seconds like every other plan;
on a computer whose GPU encodes HEVC and not AV1, its moving pictures go out in HEVC instead
([below](#stronger-compression), "HEVC"). AV1 keeps a picture about as sharp as H.264 on
half the data, and costs a software encoder about three times the work: a 1080p60 share took
about 50 ms of CPU a frame on a four-core test machine, so the setting suits a strong
computer and a weak upload. With it off, every encoder configuration and every byte a share
sends are what they are without it.

- **The plan.** The worker's `resolve` tries the rung's strong plan before its H.264 codecs,
  once it knows the full layer does not always repeat the world layer; `strongPick` says which
  codec that plan is in here (AV1, or a GPU's HEVC: below). A rung the browser cannot encode in
  either goes out as before. A page whose browser cannot encode the default rung in AV1, nor on
  a GPU in HEVC (`engine.strongSupported()`), never asks for it (`room.strongAvailable` is
  false). A strong plan's encoder that fails to start or breaks moves the same rung to H.264 for
  the rest of the share, and the sharer is told once.
- **The content look.** An AV1 encoder told the picture is text (`contentHint: 'text'`) keeps a
  desktop about 13 dB sharper on under half the data, and on video the same hint costs a fifth
  to a third more data, so it is given only to screens. Once a second, while the setting is on
  and someone watches, the worker draws the held frame on an `OffscreenCanvas`, reads twelve
  256-pixel tiles spread over it, and counts the 16x16 blocks whose pixels are all equal
  (`content.js`). Desktops measured 0.49 to 0.69 flat, games and cartoons 0.07 to 0.27, a video
  in a page about 0.4. Half or more flat is a desktop, under a third video; three looks in a
  row change the verdict, never within ten seconds of the last change, and each change
  restarts the encoder with the new hint. H.264 plans never get a hint: given one, it ignores
  its bitrate.
- **The GPU.** The worker never sets `hardwareAcceleration`. Left at its default, Chromium
  tries the GPU's encoder for a codec first and falls back to its own software one, so an AV1
  plan is encoded on the GPU where it has an AV1 encoder (NVIDIA RTX 40 series, AMD RX 7000
  series, Intel Arc and newer) and costs little CPU there; on any other computer libaom does
  the work on the CPU. `engine.strongHardware()` asks the browser which to expect
  (`prefer-hardware`): that answer is the default, and the switch's note or warning in
  Settings says it, in Sloan's words (2026-12-20): "Enables AV1 compression, which can save
  about half the bandwidth." (HEVC where that is the GPU's codec here), then "Your GPU
  supports this encoding for most resolutions and framerates." ("all" where it takes every
  quality), or, with no GPU encoder, the warning "Your GPU doesn't support this encoding, so
  your CPU will be used instead." `engine.encodePlaces()` asks the same of every rung at its
  own size and rate, for its AV1 plan and its H.264 one: the toolbar's quality menu marks each
  quality GPU or CPU by it ([the toolbar](#the-toolbar)), and where the GPU has an encoder but
  not for every quality, the switch warns while stronger compression is on and the quality
  chosen is one the CPU encodes.

  The GPU is used only for the sizes and rates the browser lists it for (Sloan's decision,
  2026-12-14): nothing tells an encoder another frame rate to get the GPU. Chromium lists an
  NVIDIA GPU's encoders up to 1920x1080 at 120 frames a second and above that at 30 only, so a
  1440p60 share is encoded on the CPU there, in AV1 and H.264 alike (AV1 took about 4 cores of
  a Ryzen 9 9950X3D and kept up), while 1440p30 and 1080p60 and below use the GPU.

  Measured on that GPU (Chromium 159, 1080p60, a game-like scene and a code editor), the strong
  plan on the GPU is all gain: the half share of the bits came out at 3.6 Mbit/s for a 3 Mbit/s
  target on the game (1.15 on the desktop), about 5 dB sharper than the GPU's H.264 at 6 Mbit/s
  (and its worst pictures on the desktop 16 dB sharper), for 5% of the GPU's encoder and almost
  no CPU (libaom: 2.7 cores). The GPU ignores the content hint; the half share of the bits, the
  hint and the keyframe spacing were chosen on the software encoder.
- **HEVC.** Far more GPUs encode HEVC than AV1, and a GPU's HEVC keeps a moving picture as
  sharp as its AV1 on the same bits, so a computer whose GPU has HEVC and not AV1 no longer has
  to choose between H.264 and AV1 on its CPU. Each rung names the HEVC main profile at the
  level its size and rate need (`hevc` in `ladder.js`), and the worker's `strongPick` gives a
  rung's strong plan the first of: AV1 where the GPU encodes it, HEVC where the GPU encodes
  that, AV1 on the browser's own encoder. HEVC is only ever a GPU's (`prefer-hardware`, only
  asked): no browser encodes or decodes it on the CPU. `engine.encodePlaces()` says the same of
  every rung (`codec`: 'av01' or 'hvc1', `strongPlace` in `engine/index.js`), and
  `engine.strongHardware()` is true for either, so such a computer has the switch on until its
  person says otherwise, and Settings names the codec. An HEVC plan has the rung's strong bits
  and `FLAG_STRONG` like an AV1 one, its parameter sets in the stream (`hevc: {format:
  'annexb'}`, so a viewer decodes it with no description), no content hint (the GPU's encoder
  gave the same bytes with one), and no temporal layers.

  HEVC is for moving pictures only. While the content look says desktop, `strongPick` gives no
  plan and the full layer is planned as without the setting (H.264, in High where the GPU takes
  it; not `plain`, since no viewer caused it), and it is HEVC again once the picture moves, by
  the content look's own three looks and ten seconds. Measured on an RTX 5070 Ti (Chromium
  159): on a game-like scene HEVC at half a rung's bits was within 0.1 dB of AV1 on the same
  bits (37.76 against 37.80 dB at 1080p60), and each needed 61 to 77% of the bits H.264 High
  needed for the same picture, HEVC for 14 to 19% of the GPU's encoder and 8 ms a picture (15
  to 17 ms at 1440p30) against AV1's 5% and 3 ms. On a page of text HEVC was as sharp as H.264
  High on the same bits or sharper, but given half a rung's bits it spent 18 to 74% more than
  H.264 High spent of a whole rung's (1.9 against 1.1 Mbit/s at 1080p60) for a picture 1 dB
  better at 51 dB, which nobody sees; AV1 spent less than either. Chromium lists no HEVC
  encoder at 1440p60 on that GPU, so on a card like it without AV1 that rung's strong plan is
  AV1 on the CPU, as it was. Chrome and Edge decode HEVC on a GPU; by a public data set, not
  seen here, Safari nearly always does and Firefox on Windows and Linux does not through
  WebCodecs, and those viewers get H.264 (below). Not seen yet on a computer whose GPU has HEVC
  and no AV1; the measurements are from one that has both.
- **A slow encoder.** A picture the AV1 encoder's queue has no room for is dropped without
  asking for a keyframe (a keyframe after every dropped picture would push a busy encoder
  further behind). Those pictures are counted as slow, which is how
  [quality](#the-engine-webjsengine) tells the sharer the computer could not keep up.
- **What viewers get.** The full layer's configuration names AV1 or HEVC (and carries
  `FLAG_STRONG`), and a viewer decodes it with no description. There is one full layer for everyone, and each
  watch takes it in a form, the best its computer manages (`form` in `watch.js`):

  | Form | The full layer it gets | Taken when |
  | --- | --- | --- |
  | 1 | As sent | The start |
  | 2 | Another codec than the share's strong one, same size and rate (asks 2): H.264, or the other strong codec from a [converter](#converters) | The browser cannot decode the share's strong codec, or its decoder fell behind on it while the page was attended |
  | 3 | H.264 at half the frame rate (asks 3) | Its decoder fell behind in H.264 |
  | 0 | None: the world layer, for a rest | It fell behind at form 3, or at form 1 while the page was not attended, or a source cannot give H.264 |

  The page asks once at load whether the browser decodes AV1, and whether it decodes HEVC
  (`engine/index.js`), and a configuration's `isConfigSupported` answer can say so too
  (`cannotDecode` in `watch.js`, by codec family). A page that decodes neither never asks for
  form 1 (`plainOnly`). One that decodes one of them starts every watch at form 1, and a watch
  whose share's strong configuration is in the other is barred from form 1 by itself
  (`strongNo`, `plainBound`), so a browser with HEVC and no AV1 (an older Safari) plays an HEVC
  share as sent and only an AV1 one in H.264. The bar lifts when the H.264 layer it gets
  instead says the share would now send a codec the page does decode (`video.instead`,
  `reconfigure`), and the same word sets it for a watch that joins a share already held to
  H.264 for someone else, so the share does not go back under it to a codec it cannot play. Falling behind never sets either: nothing a watch learns from falling
  behind lasts until a reload. The lobby tells a browser without AV1 (`#lobby-no-av1`, from
  `engine.decodesStrong()`) that the streams it watches come in H.264, at about twice the
  bitrate (measured at 720p30 on this code path, H.264 took 83% more than AV1 on moving pictures
  and 141% more on text). A join straight from a link skips the lobby's form, and the room says
  nothing of it until a stream shows the viewer's badge, which says the same: no toast repeats a
  badge (Sloan, 2026-12-24). The lobby does not say the whole room turns to H.264, which is no longer
  always so with [converters](#converters) (Sloan, 2026-12-20): every note about H.264, the
  sharer's included, speaks only of the people who need it. Its join says so too (`no_av1`), so the roster tells a sharer who it is;
  a browser without HEVC says `no_hevc` the same way, and is told nothing in the lobby (it
  costs only the shares of computers whose strong codec is HEVC) unless the person can do
  something about it. There are two such things, both for Chromium on Windows or a Mac
  (`codecFix` in `browser.js`, from `engine.decodesHevc()` and `engine.decodesOnGpu()`, which
  asks for H.264 with `prefer-hardware`). Edge on Windows plays HEVC through Windows' own
  decoder, which is there only once Microsoft's HEVC Video Extensions are installed: the lobby
  offers them (`#lobby-get-hevc`) with a link that opens the Microsoft Store on the listing
  Microsoft's help for Edge names (`ms-windows-store://pdp/?ProductId=9N4WGH0Z6VHQ`, the free
  one, and the only one the site names: it never points anyone at something to buy), and the
  viewer's badge note has a
  button for the same while an HEVC share is held to H.264 for that browser, or converted for
  it. A browser whose
  graphics card decodes no video has graphics acceleration switched off: HEVC cannot play and
  the processor does the rest, so the lobby says where the switch is (`#lobby-gpu-off`, with
  the settings address to copy, since a page cannot open it), and says that alone, because the
  extensions change nothing until it is on. Either notice is put away for good by its "Don't
  show this again" (`codecHelp` in `settings.js`). Chrome needs nothing installed, and nothing
  a person can switch on helps Firefox or Safari. Not seen on a real Edge without the
  extensions: SLOAN-PC has them, so the tests fake the browser's answers. The settings
  addresses are each browser's own System page (`settingsAddress`); Chromium has a settings
  redesign in the works (`kSettingsRefresh2026`, off by default in December 2026) that moves
  that page to `/general`, and an address Chrome does not know lands on its main settings
  page, so the notice needs the new address once that ships.
  A source that does not offer FORMS (an older page) is asked at most for 1, and a watch at
  form 2 or 3 goes straight to the world layer there. A watch at form 2 or 3 that asked for it
  and is still sent AV1 five seconds later (an older sharer) goes to form 0 for a rest; a
  forwarder that asked only for a viewer keeps its own form and the AV1 it decodes, and a
  converter's strong layer in a codec the watch said it takes is what it asked for. The five
  seconds run from the request, or from the moment a strong layer the watch does not take
  came back after one it did (`unwantedIn` in `configure`: its converter stopped, and the
  room needs the same few seconds to find it another or to turn to H.264); counted from a
  request made minutes before, a viewer whose converter stopped went to the small picture
  for 30 seconds at once.

  A watch steps back up one form (0, 3, 2, 1) once REST_MS (30 seconds) has passed since its
  last step either way (from 0 straight to 1 while the page is not attended: below), and only
  into a form whose own wait has passed since the watch last fell out of it (`wait` and `tryAt`,
  one per form, in `watch.js`). A form's wait is 30
  seconds; one that fails again within two minutes (`HELD_MS`) of being stepped back into
  doubles it (60, 120, 240 seconds, then every five minutes, `REST_MOST_MS`), and one that
  held for longer before it fell starts again at 30 seconds. What one form learned is kept
  while the watch slides further, so a slide from 1 to 0 in one busy moment is back at the top
  in about a minute and a half, while a form that keeps failing is tried only every few
  minutes.

  Only a shown page is judged (`pageWatched`, `judged`): one that is visible
  (`!document.hidden`). Whether its window has focus (`document.hasFocus()` at load, then the
  window's `focus` and `blur`, `pageFocused`) does not matter for that; a page both shown and
  focused is attended. A hidden page's slow pictures, and those within `WATCHED_GRACE_MS` (five
  seconds) of its being shown again or of a return (below), do not count, but a hidden page
  does climb. A step-down for falling behind while the page is attended is legitimate: it marks
  the form it left as proven too much for this computer (`proven`, per watch and form) and
  forgets the watch's return form. One while the page is not attended is unsure, since the
  browser may be saving resources for a window nobody is at, unless the form it left is
  already proven; the watch keeps the best form it left in unsure step-downs since the last
  return (`returnForm`). A proven mark lapses once the form held: a step-down out of a form that
  was not a failed retry (stepped into and left within `HELD_MS`) clears its mark first.

  While any viewer asks for form 2 or 3, and no [converter](#converters) answers it, the
  sharer sends the full layer to everyone in H.264,
  at about twice the bits, so only a person at the window may begin asking for one. A watch at
  form 1 whose page is not attended steps down for falling behind to form 0 instead of 2 or 3
  (`slowDecode`), whatever the full layer's codec is then: the world layer costs nobody else
  anything, and a share in H.264 anyway can turn to AV1 later, where a request left standing
  would hold it back. It is still a
  step-down for falling behind, unsure where form 1 is not proven (its return form is 1); where
  form 1 is proven, its return form is the form the step would otherwise have gone to (2 from
  AV1, 3 from H.264), unless it has a better one, so a person who comes back goes at once to the
  H.264 form this computer needs without falling behind again first. A page that is not attended
  and can decode AV1 climbs from form 0 straight to 1 once its rest and form 1's own wait have
  passed, never to 3 (`rested`), and a forwarded watch of one names no form of its own while it
  rests (`request`). A watch already at 2 or 3 began asking while someone was at the window, and
  steps and climbs as usual; so does one in a browser that cannot decode AV1 (`plainOnly`).

  A return is the page going from not attended to attended: focus gained while shown, or shown
  again while focused. Shown again without focus (a covered window on a second monitor
  uncovered) is none. On a return every watch's slow pictures are forgotten, and each with a
  return form better than the one it is at goes to it at once, never above its top form and
  never for a full layer refused for good, counted as a climb as "Try again now" is (below);
  its return form is then forgotten. A watch without one, as after a legitimate step-down, is
  left to the usual climbs. Climbing to the return form or past it, and "Try again now", forget
  it too. Whether a retry failed within `HELD_MS` is measured on a clock that runs only while
  the page is visible (`watchedFor`), so a watch tried again on a return that falls soon after
  counts as a failed retry and doubles that form's wait for the periodic retries; `tryAt` and
  `upAt` stay on the wall clock. Playwright's own pages report themselves visible and focused
  throughout, so the browser tests hide a page by overriding `document.hidden` and take its
  focus by dispatching `blur` and `focus` on the window. In a headed Chromium under Xvfb with no GPU (software H.264
  decoding of a 1080p share that arrived at about 25 frames a second), a background tab kept
  decoding every picture at the same rate, and no decoder queue built up while it was hidden
  or after it came back; the five seconds are a margin, not a measured catch-up time.

  For as long as a viewer's page wants the full layer and gets less of it than it
  could, it is shown an amber badge (`ui/lowered-badge.js`, from `lowered` in `watch.js`
  through `quality.lowered` and `Watcher.lowered`) in the corner of the sharer's tile, left of
  any "Relayed" badge, and as a compact chip (its icon alone, its word kept as its name for a
  screen reader) in the sharer's row of the people panel, with the same note and button; the
  sharer and everyone else are shown nothing: "H.264" while the
  share goes out to everyone in H.264 because of this page (its form is 2 or 3 and the
  configuration says `plain`), "Half rate" at form 3 on a layered full layer, and the world
  layer's picture height at form 0 or with the full layer refused: "720p", or "540p" where the
  sharer chose a 540p quality (`smallHeight`, from the world layer's last configuration, 720
  until one arrives). A forwarded watch at form 0 is named by what it is sent: the world layer, or
  the full one its branch wants, shown as at form 3. The badge is all that says so: a toast at each
  step said the same (removed on Sloan's word, 2026-12-24). Its note says why (this browser cannot decode it, or
  this computer could not keep up, in which case it will try again by itself) and, for H.264,
  that it costs about twice the bandwidth. When the cause is this computer, the note ends with
  a "Try again now" button (`Watcher.restore`, `engine.restore`, `restore` in `watch.js`): the
  watch goes straight to its top form (1, or 2 where the page cannot decode the share's strong
  codec) with every
  form's retry due at once and its slow pictures forgotten, and its next `ask` sends the new
  request. That counts as a climb, so falling again within `HELD_MS` doubles the top form's
  wait as usual; the waits themselves are kept. A full layer refused for good is not tried. A
  watch at form 2 on a share that is H.264 anyway
  costs nobody anything and shows nothing; the sharer, and everyone else watching, are shown
  no viewer's badge. A watch that gets the share from a [converter](#converters) is shown the
  codec it gets instead, with a note of its own.
- **The holds.** While any viewer asks for 2 or 3 from a page that is not
  [away](#the-engine-webjsengine) (the relay's and the direct counts; a request a
  [converter](#converters) answers, or one the room's converters cover, is not counted, nor
  for up to `SPARE_MS` one from a viewer whose converter went away a moment ago:
  [converters](#converters)), and for ten seconds after the last stops, the worker plans the full layer as without the setting:
  H.264 for every viewer, and back to AV1 or HEVC by itself once the hold runs out. The plan
  says which strong codec it would have been in (`plan.instead`, 'av01' or 'hvc1'; the
  configuration's `video.instead` when it is HEVC), and the words that follow name that codec
  (`Room.plainCodec`). For as long as it lasts (`plan.plain`) the sharer is shown an amber "H.264" badge
  (`ui/plain-badge.js`, from `Room.plainSent`) in the corner of their own tile, and as a
  compact chip in their own row of the people panel, whose note lists the present members whose entries carry `no_av1`
  (or `no_hevc` where the codec is HEVC: `Room.plainFor`), then those whose computers cannot keep up with it (`Room.behindFor`),
  each list under its own line (`ui/plain-help.js`), and says what it costs them ("They get your
  stream in H.264 instead, which requires about twice as much bandwidth."), or, when it names
  nobody (a viewer on an older page), says a member's computer cannot keep up with it; nobody
  else is shown it. A toast says it instead, once a share, only where neither badge has a place
  on the sharer's screen as it starts (`Room.badgeInSight`): their own screen hidden, and the
  people panel closed or, in full screen, out of sight. A watch whose own form, not a form its viewers asked for or named, makes its
  request one for H.264 (`holds` in `watch.js`, through `quality.holds`) sends its sharer a
  `behind` signal at once and every 4 seconds while it does (`Watcher.sayBehind`, from the
  watcher's tick), whatever the share's codec; the sharer's `Share` keeps when each viewer last
  said so and names it for 15 seconds after (one beat, the worker's ten second hold, and a
  second), so a name stays as long as that member holds the share to H.264 and one lost beat
  does not drop it. A page that already lists a member for `no_av1` or `no_hevc` leaves it out of the second
  list. An older sharer's page hands a `behind` to its engine, which ignores a signal it does
  not know, and an older server answers it with a non-fatal `invalid_media_signal` error, which
  the page ignores. Its note has no button: nothing on the
  sharer's page can make a viewer decode the codec. While any asks for 3, and as long after,
  an H.264 plan is encoded with two temporal layers (`scalabilityMode: 'L1T2'`), its
  configuration says `layers: 2` (and a plan held to H.264 where the strong plan would have
  run says `plain: true`, which tells the viewer that asked that it is the one paying for it:
  `plainIn` in `watch.js`), and each picture of the upper layer goes out with
  `FLAG_DROPPABLE`; a viewer at form 3 drops those before decoding, which halves its decoding.
  It is layered only where the browser can, and not where the GPU encodes the plan but not with
  the mode (`layerable` in `ladder.js`): Chromium would then encode in software, and the
  sharer's CPU must not pay for a viewer's step. With no viewer asking 2 or 3, every encoder
  configuration and every byte is as without them, but for `FLAG_STRONG` on a strong plan's
  configuration and `hint: 'text'` in an AV1 plan's while its picture is text (`plain` and
  `layers` are only ever set while one does). Measured on Chromium's software decoders, a 1080p60 game costs 535 CPU-ms a
  second in AV1, 202 in H.264 and 110 in H.264 at half rate.

Its limits: only the full layer is ever AV1 or HEVC; the world layer is H.264 for every browser. A
full layer whose picture fits the world layer's and 960x540 at 30 frames a second or less (the
540p30 rung), and any rung for a source that fits 960x540 and reaches neither side of the
capture's box (`smallSource` and `repeatsWorld` in `ladder.js`), repeats the world layer, so it
sends H.264 whatever the setting. A larger one that fits the world layer's picture at 30 or less (the
720p30 rung of a 720p or larger screen) repeats it too unless it is planned in a strong codec; held to
H.264 for a viewer, it still says `plain`. A 1280x720 window at a 60 fps rung gets a full layer
of its own. A strong plan is never layered: with temporal layers AV1 overshot its bitrate by 20
to 54%, and an HEVC plan is kept as simple.
Nor is the world layer, or a full layer that repeats it, so a viewer held to H.264 at a 720p30
choice gets no half rate: at form 3 it decodes the same pictures as at form 2, and falling
behind there takes it to the world layer.

### Converters

Sloan's ask (2026-12-17): a room whose viewers do not all play the same codec should keep the
strong one for those that do, by having some viewers re-encode it for a sub-tree of those that
cannot, on a GPU only; the tree is planned around AV1, HEVC, and H.264 together; and the whole
room in H.264 stays possible whenever no good conversion is. Without converters one viewer
whose browser cannot play the share's codec, or whose computer cannot keep up with it, turns
the full layer to H.264 for everyone at about twice the bits
([the holds](#stronger-compression)). With them, that viewer watches through another viewer
whose computer converts the layer for it, and the share stays as it is.

- **Who converts** (`convert.js`). A page asks the browser once (`probe`, with
  `prefer-hardware`) which strong codecs its GPU decodes at the largest rung, and for H.264,
  HEVC, and AV1 which rungs its GPU encodes (a byte each, bit `at` for rung `at`). A watch
  offers that (`offers`) while it is live in a tree room on a source it hears, takes viewers
  (so never with the bandwidth saver on, which is the way to opt out), decodes the stream at
  form 1, is not reached late (`lagging`) unless it converts already, has not lately failed to
  keep up, and fewer than two other
  watches of the page convert: a page converts up to two streams at a time (`MAX_CONVERTS`), so
  a viewer in two sharers' trees may convert for both. No conversion starts on a late stream,
  but one that runs carries on through a late spell: its report keeps its GPU and `BUSY`, with
  `WEAK`, so the sharer's page moves its viewers only once the spell has lasted `LATE_MS`
  (below), where letting go within a tick would turn the room to H.264. How much its GPU has to
  do already is no part of the offer: that is [weighed](#whose-gpu-converts) where the viewers
  are placed. After one of two conversions could not
  keep up, the other carries on and the page converts only one stream for a while
  (`pairBroken`, waiting as a broken converter does, below): a GPU that could not carry two is
  not asked to again at once. The converter's encoder is configured with
  `hardwareAcceleration: 'prefer-hardware'`, so it fails rather than fall back to the browser's
  software encoder: nobody's CPU is put to work for someone else's picture. (A share's own
  encoders are still never given a preference: there the software fallback is wanted.)
- **What it makes** (`pickTarget` in `codecs.js`, the one rule the converter's page follows and
  the sharer's page plans by). Codec families are bits: AV1 1, HEVC 2, H.264 4. For the viewers
  it converts for, a converter makes one stream: at the rung the picture belongs to
  (`naturalRung`: a window smaller than the sharer's choice belongs to a smaller rung), or the
  next rung down that is no larger and no faster where its GPU does not encode that one (a GPU
  the browser lists to 30 frames a second above 1080p turns a 1440p60 share into 1440p30),
  never scaling a picture up, and never a rung the world layer already gives (720p30 or 540p30:
  `pastWorld`); the best picture first, then the codec with the fewest bits that every one of
  those viewers takes: the other strong codec at half the rung's bits, else H.264 at the
  rung's (in High where the GPU takes it). Never HEVC for a picture of text (it spends more
  bits there than H.264 does; a strong plan's configuration says `hint: 'text'` while its
  picture is text), and only H.264, with two temporal layers, where one of them needs pictures
  it may skip (form 3). A change that costs no viewer anything it has (a better codec once the
  viewer that kept the rest from it left) waits ten seconds (`HOLD_MS`); any other is made at
  once.
- **How** (`convertTick`, `convertChunk`, `convertFrame`). A conversion decodes the stream
  itself: the watch hands it every full-layer chunk as it arrives, a decoder of its own (on
  the GPU, like its encoder) turns each into a picture, and the picture goes to the encoder
  and is closed at once. So a converter's GPU decodes the stream twice, once for its screen
  and once for its viewers (5% of an RTX 5070 Ti's decoder for AV1 at 1080p60). The watch's
  own decoder is no source for it: that one's pictures wait on the page for their time to
  play, and a GPU's decoder stops until the page gives pictures back
  ([above](#the-engine-webjsengine)), so the conversion would run as late as the room's
  delay, and would stop on a page nobody shows (a tab behind another gets no display frames).
  Only until the conversion's decoder has its first keyframe, up to two seconds, are the
  watch's pictures what it has (`convertOwn`). The decoder is the watch's, not the target's:
  it outlives a change of codec or rung, and is opened anew when the full layer is configured
  anew. One that does not open, or fails, is a converter that broke. Each picture keeps the
  stamp its sharer gave
  it, so the converted stream plays in step with the rest of the room, and the sound is passed
  on untouched. What is encoded is sealed under the room key the sharer seals with now (the
  key id of the last body the watch opened, `sealWith`), cut into 16 KB messages, and handed to
  `fanout` as the link's third layer (`CONVERTED`), beside the world layer and the full layer
  as its source sends it. Its configuration says `converted: true` and the family it was made
  `from` (and carries `FLAG_STRONG` where it is HEVC or AV1), with the sound and clock of the
  stream it was made from. A keyframe every two seconds, and one for each new viewer (at most
  one a second). A target slower than its source is paced on the pictures' stamps. The
  conversion starts with its first viewer and stops ten seconds after its last.
- **What a viewer takes** (`takesNow` in `watch.js`). Every watch says which strong codecs it
  takes the full layer in. At form 1, those its page decodes. At form 2, what is left of them
  after why it is there: a watch only barred from its share's codec takes the other one its
  page decodes (a browser with HEVC and no AV1 takes a share's AV1 converted to HEVC); one
  that fell behind on a strong codec (`slowOn`) takes only another, and only where its page's
  GPU decodes it (`gpuDecodes`), so a computer that could not keep up with one strong codec is
  never handed another for its CPU; one there for any other reason takes none. At form 3
  none: strong codecs are never layered. A watch at form 2 plays a converter's strong layer
  in a codec it said it takes (`takenIn`); falling behind on that gives the codec up before
  the form, so its next request brings H.264, and from there it steps as ever. A forwarded
  watch that asked for another codec keeps decoding the strong layer it still gets, where its
  page plays it, until the other codec comes (`awaits`): a picture that stutters for a moment
  beats one that stands still, and its slow pictures count for nothing meanwhile.
- **Who gets it** (`needs`, `holdsBack`, `targetLayer` in `direct.js`). A viewer of the
  converter whose request is for a plain codec (asked 2 or 3, or named with `ASK_IF`) and does
  not say it takes the family the layer is in is kept from the layer as sent and moved onto
  the converted one at its first keyframe; everyone else the converter serves gets what its
  source sends, as before. Those viewers pass the converted stream on to their own viewers
  like any stream, so one converter serves a whole sub-tree.
- **Requests** (`ask` in `watch.js`, `fromViewer` in `direct.js`). A source that offers
  `CONVERTS` (32 in `ACCEPTED`; every page does, the relay never) is told in each request
  which strong codecs the viewer and those it passes the stream to take: `ASK_AV1` (8) and
  `ASK_HEVC` (16) beside the form. A request without them means what it always did, and the
  relay still refuses any request above 3. A direct watch's first message on a new channel is
  a request for the world layer (`join`), which admits it (`attach`) and which a source from
  before it takes as an ordinary request, so neither side needs a new kind of message; its
  real request follows `ACCEPTED` as ever. A direct watch asks from the moment its source
  takes it, not only once it is live: one sent a full layer it cannot decode has nothing to go
  live on until its request brings another. A request can even come before the share itself is
  live, while its worker still waits for the relay's word or its key: the worker keeps it, and
  sets the full layer up as the share goes live (`begin` in `encoder.worker.js`). A converter
  answers requests for a plain codec itself (`absorbs`): the most it passes up for its viewers
  is the layer as sent, so the sharer's worker never hears of them. It stops answering, and the
  requests climb the tree as before, when it may not convert, when the layer is H.264 by the
  sharer's own plan or was already converted above it, or when nothing worth it can be made of
  the picture.
- **Reports** (`treeBytes`, `readTree`). A source that offers `CONVERTS` is sent the wide
  report (`TREE_WIDE`, 16 bytes an entry: the narrow entry and six more): whose word the entry
  is (`SAID` the viewer's own, `TOLD` its source's for a viewer on an older page: what its
  request said), whether it converts now (`BUSY`) or needs pictures it may skip (`STEPPED`),
  whether its page's GPU has other work (`ELSE`), whether its source reaches it through a relay
  (`TURNED`, from `relayed` in
  `peers.js`: [viewers reached through TURN](#the-engine-webjsengine)), the strong codecs it
  takes and those its GPU decodes, how much other work its page's GPU has (four bits beside
  those: [whose GPU converts](#whose-gpu-converts)), the three rung masks,
  and its upload in finer steps than the narrow entry's bucket (`fine` in `capacity.js`). A
  page strips the `more` bits it does not know (`MORE_BITS`), reading and passing on, and one
  from before the four bits strips those. A wide report from a
  viewer that was not offered one sends it to the relay like any malformed message. The
  sharer's page also knows from the roster whose browser plays neither AV1 nor HEVC (`no_av1`,
  `no_hevc`, as `link.cannot`), for a viewer that has not reported yet.
- **Placing viewers** (`cover.js`; `route` in `joins.js`; `balance` in `direct.js`). The
  sharer's page reads the room from the reports (`model`): which codecs each viewer takes, who
  could convert, what the full layer would reach each viewer in, and who is left `open`, with
  no codec it takes. A viewer that does not take the share's codec is first sent where one
  covers it (`coverJoin`): under a viewer already fed a conversion it takes, or under a
  converter that gets the stream as sent. While there is no such place but someone may yet turn
  out to convert (`awaits`: a direct viewer that has not reported yet and whose browser may play
  the codec, as in the first second or two of a share, or, while no direct viewer's may, someone
  else in the room), it is told to wait, for `WAIT_MS` (3 seconds) at most. Placed at once, it took
  a seat, the whole room went to H.264 for some ten seconds, it was moved under the converter a
  second later, and the seat was filled by moving someone else. The best place keeps no viewer that takes the stream
  as sent in a conversion on its account, leaves a running conversion as it is, brings a strong
  codec where the viewer takes one, takes nobody past 10 Mbit/s over all the screens shared
  (`crowding`, as for any other place), starts no new conversion, starts it on the GPU with the
  least other work ([whose GPU converts](#whose-gpu-converts)), and is shallow and lightly
  loaded. Never the source the reports still
  list the asking viewer under: it left that one to ask (a converter whose bandwidth saver just
  went on still reads as one for a second), and a viewer named only the source it left would go
  to the relay past a free slot of the sharer's. Each second `planCover` decides whether the
  room is covered and moves one viewer at most: a viewer left open goes to a place that covers
  it (ahead of every other planned move, one a second); where none has room, a converter kept
  from the stream as sent by the direct viewer it watches through is taken by the sharer
  itself, a viewer that takes the stream as sent leaves a full converter for it, or a converter
  that sits too deep to take it moves up with its own viewers to where it can (`raiseMove`).
  One that wants only the small picture needs no converter: it goes to a branch that carries
  only the world layer, or to a seat of the sharer's (`restPlace`), rather than hold the room
  to H.264. When nothing else is due, a viewer that takes the stream as sent but gets a
  conversion (it watches through one that needs it) moves to where the stream comes as sent,
  or, with no such place and only if it passes the stream on or offers to, to the sharer's last
  seat (a seat-holder that passes nothing on then moves under it, `seatSurplus`), and one in
  H.264 that takes a strong codec moves to where a conversion brings it one. A viewer that
  needs another codec and is covered only through one that takes the stream as sent (which then
  gets the conversion on its account) moves to a place out from under that one, never to
  another place still under it, or a place is made for it. A converter whose GPU has other work
  gives the viewers it converts for to one whose GPU has less, where that is worth it
  ([whose GPU converts](#whose-gpu-converts)). Every other
  planned move (overload, rescue, seat, surplus, relief, undo, layer, promotion, peak, lift) is
  checked against the same reading (`veto`): none may leave a viewer without a codec it takes,
  put one that takes the stream as sent into a conversion, take one from a strong codec to
  H.264, change what a running conversion makes, or set an idle converter to work. A room in
  H.264 with nobody in it who converts has no codec to keep, so there none of this applies
  (`mixed`). A rescue may still use a vetoed place when it has no other, but while the share
  sends its strong codec only for a viewer whose source has been weak for ten seconds without a
  break (`LATE_MS`): a converter's short stumble costs nobody a codec, where the vetoed place
  would turn the whole room to H.264. A room already in H.264 has no codec to lose, so there
  the vetoed place is used at once. A converter's upload counts each of its viewers at what that
  one is sent, the stream as it came or the conversion, about twice as much in H.264 (`sendsAll`),
  and a viewer more at the larger of the two (`sendsEach`), as it may need either. (Counted all at
  the larger, a converter with one viewer of each kind let one go that its upload held.)
- **The fallback** (`absorb`, `refresh`). While the room is covered the sharer's page tells
  its worker of no plain request, so the share stays in its strong codec. A share starts so, and
  stays so while a direct viewer that has not reported yet may still turn out to convert. The
  direct viewer that passes one on keeps the layer as sent (`passing`), and one that itself
  cannot take it waits on the world layer for its move. The moment that fails, the worker is told
  as before converters and the whole room gets H.264: with no converter in the room; when a viewer
  has been open for a second and a half (`GRACE_MS`, while reports are on their way) with no place
  found or being made for it, or for four seconds (`COVER_MS`) with one; or when a direct
  viewer asks for a plain codec and no report says who for. For a viewer that had a converter's
  stream, that comes up to `SPARE_MS` later (below). The share returns to its strong
  codec once the room is covered again and the worker's ten second hold has run out. A
  converter that cannot keep up (five pictures in ten seconds that its encoder's queue had no
  room for or the conversion's decoder fell behind on, or an error from either) stops offering
  for a minute. A coder that has made nothing yet is starting, which on a GPU takes a moment
  and on a busy one longer: what it is given meanwhile does not count, and one that has still
  made nothing two seconds on (`START_MS`) is broken. (Counted, an encoder configured as
  another closed lost five pictures in 110 ms and broke a conversion that had done nothing
  wrong.) The wait is a minute,
  twice as long each time up to eight minutes, and its viewers are covered elsewhere or the
  room falls back. One that broke while another of its page's conversions ran leaves the page
  converting one stream at most for a wait of its own that grows the same way.
- **When a converter goes away for a moment** (`SPARE_MS`, `spares` and `waiting` in
  `cover.js`). A viewer that had a converter's stream and lost it (its converter dropped to the
  relay for a few seconds, or it did, or a rescue took it off a converter that stayed weak) is
  no reason to turn the room to H.264 at once. It waits on the world layer as the sharer's own
  direct viewer, and the room keeps its codec, for up to `SPARE_MS` (20 seconds) after the
  sharer's page last saw it converted for, while a converter the room had in that time may
  still come back. `SPARE_MS` is one visit to the relay and back: `return.js`'s first wait (10
  seconds), the probe, a second of reports, the cover move, and a conversion's start (2
  seconds), with a few seconds to spare. The sharer's page keeps when each viewer that does not
  take the codec last had it from a converter (`coverSeen`) and when each viewer last could
  convert (`ableSeen`). A converter is waited for while it is still in the room (`link.here`,
  the members present as the page's room knows them: `here` in `room.js`, passed through the
  tick) and its reports do not say it no longer converts; one only reached late still counts,
  and so does a report under `SETTLE_MS` old, since a converter coming back from the relay
  reports first through its return's probe, which offers nothing until it becomes the watch.
  Three cases are not waited for: a converter that left the room, one whose bandwidth saver
  went on, and one whose GPU gave up; nor is a viewer that never had a converter (a newcomer to
  a room whose converter is away). The waiting viewer must be the sharer's own direct viewer,
  where `refuses` gives it the world layer while `absorb` holds; under any other forwarder than
  one that waits too it would be sent a stream it cannot play. So `route` gives it any seat up to `MAX_DIRECT` that the
  sharer's upload holds one more world layer on, a rescue off a converter offers it the
  sharer's seat (`invite`, ranked first among the places `veto` refuses), `veto` keeps a
  planned move from putting it under a source whose stream it cannot take, and those that wait
  (`link.sparing`, `room.waiting`) are no surplus for the seat rules or a surplus move, nor for
  a peak move while the sharer's upload carries them, nor a reason for a viewer coming back
  from the relay to wait: that viewer may be the converter. The next one to lose the converter
  waits beside the first, under it (`waitJoin`, and second among a rescue's vetoed places): the
  sharer sends that branch the world layer, so one seat holds them all and the others stay free
  for the converter. Those that lose it together all ask within milliseconds, so once
  the sharer has its usual three viewers the next is held until the one just taken has reported
  (`pairing` in `joins.js`; a moment, 3 seconds at most). Until Dec 24 one took the last seat too, and
  the converter came back below them on the small picture, where it could convert nothing and the
  room turned to H.264. Where there is no
  such place and every seat is taken it waits on the relay, whose world layer it can play, and
  never under a viewer with only the share's codec to pass on: a second viewer put there used to
  turn the room to H.264 three seconds after the first was rescued. A viewer on the relay holds its
  own request for a plain codec for the same
  time (`link.spared`, from the `Watcher`'s `coveredAt`, which outlives the link), since the
  relay would pass it straight to the sharer's worker; a direct channel's request goes as ever,
  and the sharer's page answers it. When the time is up the request goes through and the room
  is in H.264, as before. A page from before this change asks at once, as it always did.
- **A share that changes codec by itself.** A share in HEVC plans H.264 while its picture is
  text. Converters then make nothing and pass requests on, and the sharer's page goes on
  reading the room as covered for a minute (`KEEP_MS`, `strongOf`) without telling the worker
  of those requests, so HEVC and its conversions are back the moment the picture moves again.
- **What people see.** The sharer's "H.264" badge and note do not count a covered viewer
  (`Room.covered`, from the share's `quality.covered`): nothing is going out in H.264 on its
  account. The covered viewer's own amber badge names the codec it gets ("H.264", "HEVC", or
  "AV1": `lowered`'s `what: 'converted'`, with the share's codec and the one it gets), and its
  note says another viewer's computer is converting the stream for it and that everyone else
  still gets the share's codec; where its computer fell behind, the note has the usual "Try
  again now". A viewer that waits for a converter (`lowered`'s `cause: 'waiting'`) is shown
  "720p" (the small picture's height), and its note says: "The computer that was converting
  {name}'s stream for this browser has stopped for a moment, so it is showing at 720p. A
  higher quality will come back by itself within a few seconds." The sharer is shown nothing
  for it: the share has not changed. A converter is shown nothing. The bandwidth saver's line in Settings says it
  also keeps the computer from converting.

Measured on an RTX 5070 Ti (Chrome 159, eight-second runs of a game-like scene, the share
played into a decoder whose pictures go straight into an encoder configured as the
converter's): the GPU converted in real time at every size. AV1 at 1080p60 (3.0 Mbit/s,
37.8 dB) became H.264 High at 6.1 Mbit/s and 37.1 dB, where H.264 made straight from the
screen at those bits was 38.2 dB, for 5 ms more delay at the median (9 at the 95th
percentile), 479 of 480 pictures, 8% of the GPU's encoder, and 5% of its decoder; to HEVC at
half the bits it was 36.7 dB for 10 ms and 24% of the encoder. HEVC at 1080p60 became H.264
at 37.4 dB and AV1 at 37.1 dB in 3 to 4 ms. A 1440p60 share, which that card encodes on the
CPU, became 1440p30 on the GPU (36.9 dB at 5.5 Mbit/s, against the CPU's own 1440p60 H.264 at
36.3 dB and 9.4 Mbit/s). A converted code editor took 1.7 Mbit/s where H.264 from the screen
took 1.0. A decoder given no colour space read every stream as one given the encoder's did.
In the sandbox's software coders (Chromium 158, four cores) AV1 to H.264 added 7 ms at
720p30 and 14 ms at 1080p60.

Its limits: a conversion is a second encode, so its picture is about 1 dB softer than the
sharer's own H.264 would be and reaches its viewers a few milliseconds later, well inside
the delay the room already shares. Only a viewer with a GPU that the browser lists for the job
converts, so a room of laptops without one falls back as before. A converter serves at most
two viewers itself like any forwarder; more are served through those. Nothing is converted for
a slow network (a lower bitrate of the same codec), only for a codec. A viewer on the server's
relay is never covered: the relay passes on only what the sharer sends. Not seen yet: a real
room with a converter on a real GPU end to end (the browser test converts in software), a
second vendor's GPU, or Safari and Firefox as viewers of a converted stream.

#### Whose GPU converts

Sloan's ask (2026-12-23): balance the GPU load of the converters, as the uploads are balanced over
all the screens shared. Until then a planner knew one thing of a GPU, that it converted another
screen. It did not know that its person shared a screen of their own, which is as much encoding as
a conversion, nor how big any of it was. In simulated rooms with two screens, more than half of all
converting ran on the computer of someone who was sharing too, and half of that while another GPU in
the room had nothing to encode.

- **What counts** (`gpu.js`). No browser says how busy a GPU is, so its work is counted in pixels
  encoded a second: a 1080p60 conversion is twice a 1080p30 one, on any GPU. A page adds up its
  own screen share (the world layer and the full one, whether or not anyone asks for the full one
  now) and what it converts, for any screen. Decoding is left out: everyone who watches decodes.
- **What a report says** (`elsewhere`, `pack`). Each watch's report gives its page's work without
  that watch's own conversion, in four bits: steps of a third of a doubling. Of a page's two
  conversions only the newer watch's counts the other, so only one of two planners ever moves its
  viewers off for it. A page from before this says only that it converts another stream (`ELSE`),
  which counts as a 1080p60 conversion.
- **Starting one** (`coverPlaces`). A conversion starts on the GPU with the least other work, with
  everything that matters more to a viewer weighed first ([placing viewers](#converters)). One that
  runs already still comes before starting another: two viewers on one conversion cost one GPU one
  encoding. Someone who shares still converts where nobody better placed can.
- **Moving one** (the late cover move in `planCover`, `relieves`). A converter whose GPU has other
  work gives its viewers to one with less only where the busier of the two GPUs then has at
  least a quarter less to do than the one it leaves (`RELIEF`): a move is an interruption and must
  buy something. It takes a place with room and upload for all of the viewers (`coverPlaces`' count),
  so that the conversion it leaves really ends, and they go one at a time. So a GPU that joins a room
  where two sharers convert each other's screens takes one of the two conversions, not both.
  For a few hours only conversions counted, not a person's own screen: that moved a tenth fewer
  viewers, and had GPUs encode two streams beside an idle one four times as long. Sloan had the
  first rule back (the same day), with the moves to be saved elsewhere
  ([seats, peak moves](#the-engine-webjsengine), and the wait for a converter above).
- **At the same moment** (`WORKS` in `screens.js`, `starting`, `begins`). A report shows a new
  conversion seconds later, and two sharers' pages used to pick the same idle GPU meanwhile. Each now
  tells the others at once whose GPU it has put to work and with how much, beside what it has everyone
  send, and that counts until the reports say it (`FLUX_MS`). What it has a converter send is counted
  at what the converted stream takes: H.264 is about twice the bits of the stream it is made from.
- **A GPU that gave up** (`wore`, `WORN_MS`). One that could not keep up with a conversion offers
  again after its wait ([the fallback](#converters)), but counts as still doing that work for eight
  minutes, so that one that never failed is asked first.

Measured over 300 random simulated rooms each, the time a GPU encodes two streams, one of them a
conversion, while another in the room encodes none is 4 seconds a room with two screens shared and
23 with three. With conversions alone counted it was 38 and 56. With one screen shared every
choice of a GPU is what it was before this, unless a GPU gave up. Not measured: how a weak GPU and a
strong one differ. They are counted alike until one gives up.

What the savings of Dec 23 (a promotion, a swap, and a peak move only where they buy something, the
wait for a converter, a converter's upload counted as it is, and the less loaded of two busy people)
did beside that rule, over the same rooms, a move being any change of a viewer's source:

| Screens shared | Moves a room | Seconds a room an upload was short | Seconds a viewer was behind | Seconds a room in H.264 |
|---|---|---|---|---|
| 1 | 2.8 to 1.8 | 0.4 to 0.1 | 2.1 to 0.5 | 25 to 17 |
| 2 | 6.1 to 3.9 | 1.5 to 0.2 | 7.3 to 0.9 | 19 to 10 |
| 3 | 9.6 to 6.1 | 4.2 to 1.7 | 23 to 9 | 19 to 8 |

The trees are as deep as before (within 1% either way with one and three screens, 2% shallower with
two). The moves that are left are mostly ones nobody can save: a source left the room. In real pages
(one computer, converting in software) a viewer that needs H.264 had its first picture 0.7 seconds
after the share began both ways, where the share before went to H.264 half a second in and stayed
there until the eleventh second.

### What the stage does

Tiles share one cell size. For every possible number of columns the page works out how
large each screen would be drawn, keeping its own shape, and picks the layout that draws
them largest (`ui/grid.js`). A tile looks like the screen it shows: square corners, no
outline, and the picture filling it to the edge. Its frame has the picture's own shape,
rounded down to whole pixels, so the picture is stretched by under a pixel to fill it; fitted
inside instead, it would leave a thin line down each side. A tile drawn
larger than 960x540 device pixels (`SMALL_TILE_WIDTH` and `SMALL_TILE_HEIGHT` in `ladder.js`,
the largest tile left to the small picture) asks for the full-quality layer, so a tile up to
that size shows the world layer's picture, up to 1280x720; a hidden screen's picture is not decoded at all, and a stream that is
both hidden and muted is not received.

With no screen to show, the stage says why (`ui/stage-empty.js`), so it never says nobody
shares while someone does: nobody shares one ("Share yours, or invite people"); only this
person does, with See my screen off ("Nobody else is sharing a screen yet"); or this person
has hidden every screen shared, their own too where they share, with how to bring each back
(the "Show" chip at the top right, and See my screen).

Volume runs from 0% to 500% per stream. Everything plays through a limiter so 500% is loud
instead of clipped.

A stream that reaches someone through the relay, or over a connection that runs through a
TURN server, gets one red "Relayed" badge (`ui/relay.js`), because direct is better and
both spend the server's bandwidth. Only
the viewer on the relayed end sees it: labelled on the screen's tile, and as a compact red chip
(its icon alone, its word kept as its name for a screen reader) beside the sharer's name in the
people panel, which is where a relayed microphone shows. The sharer is shown nothing. A row's
chips sit together at its right end, before the tags for a shared screen and a microphone that
is on, and last, always the row's right-most icon, the owner's star (Sloan, 2026-12-27).
It is the viewer's connection to the sharer that could not be made, and each page knows
only its own links.

Resting the pointer on the badge, moving the keyboard's focus to it, or tapping it opens a
note (`ui/tip.js`) that says what being relayed means, why it happens, and what to try. The
words come from `ui/relay-help.js`, and differ for a browser that has no WebRTC at all. The
note is one floating element placed by script inside the window, and it moves into a tile
that is full screen so that it still shows there.

A note is only read, letting the pointer through and closing as the pointer leaves the badge,
unless it holds a button (the viewer's "Try again now"). Such a note takes the pointer, which
has a quarter of a second to cross the gap from the badge into it (and out of it, back to the
badge), and a press inside it leaves it open; a tap on the badge pins it open, so on a touch
screen the button can then be tapped. From the keyboard, Tab on the badge moves focus to the
note's button (the note lives elsewhere in the page), Shift+Tab goes back to the badge, Tab
from the button closes the note and goes on to whatever follows the badge, and Escape closes
it and puts focus back on the badge. The badge then names the note with `aria-controls` and
the note is a `group`, where a plain note is the badge's `tooltip` (`aria-describedby`).

### The toolbar

The toolbar keeps what belongs to one thing together. The first group is the screen share:
**Share screen**, **Quality**, **Stream audio** and **See my screen**. Each is usable
whether or not this person shares: chosen ahead it is what the next share starts with, and
changed during a share it takes effect at once ([quality](#the-engine-webjsengine)). Stream
audio, See my screen, Quality and Noise cancelling are remembered between rooms and visits
(`settings.js`). The second group is the
microphone: **Mic**, and **Noise cancelling** beside it, which can be set before the
microphone is on and switches while it is. Mic is green while on and red while off, as Stop
sharing is red, so a person can see at a glance that the room cannot hear them
([Mic off](#mic-off)). Full screen stands apart.

**Quality** shows the quality in use and opens a menu above it (`ui/menu.js`) of the eight,
the one in use checked. Once the browser has said (`engine.encodePlaces()`), each quality is
marked with what encodes it on this computer: a graphics card and **GPU** in green where the
GPU's encoder takes it, a chip and **CPU** in the accent colour where only the browser's own
encoder does, each with a tooltip, and the button shows the mark of the one in use. The mark
is for the codec a share would start in: the strong one (AV1, or a GPU's HEVC) while stronger
compression is on, where the browser encodes that quality in it, else H.264. A few lines under
the list say what each mark means and, last, in Sloan's words, which codec a share starts in:
"AV1 (stronger) compression is enabled" (or HEVC: the codec the quality in use is in here,
so on a computer with both it changes with the pick), or "Limited to H.264 compression" with
why: "(AV1 toggled off)", naming the codec the same way, while stronger compression is off,
by choice or, with none made, for want of a GPU encoder, and "(AV1/HEVC not supported)"
where the browser encodes neither. That line can make the menu wider than the list, and
wraps only in a window too narrow for it. A browser that may not share a screen shows the
button switched off, as the other sharing controls are.

The top bar's **People** button, between Settings and Leave, hides and shows the people
panel. It is styled like the buttons beside it; what says it is a switch is its icon, a
window with a panel on its right, shaded while the panel is out, and an arrow that points the
way a click moves the panel. Its tip is one line, the same either way, like the toolbar's.
The choice is remembered (`settings.js`), except on a narrow screen, where the panel would
cover the pictures and so starts away in every room.

### Settings

**Settings** (`ui/settings-dialog.js`) opens from the room's top bar, before People and
Leave, and from the gear in the lobby card's corner: one `<dialog>` for both, which acts on
the room while there is one and closes when the room does. Its sections are **You** (the name,
and "Always ask for my name before joining"), **Sound** (the microphone, and the speakers with
a Test tone, hidden where the browser cannot choose them: Safari, and the switch for the
[join and stream sounds](#sounds)) and **Streaming** (the bandwidth
saver and [stronger compression](#stronger-compression)).
Everything applies at once: a switch or a list when it changes, the name on Enter, on
leaving its field, and on Done or a close. In a room a new name is asked of the server
(`room.rename`) and is this person's, here and for everyone, once the server says so
(`member_renamed`): only then is it remembered for the next room and for a rejoin. One the
server does not take changes nothing, and the reason shows under the field with what was
typed left to change, or in a toast when the dialog has already closed. A rename asked for
as the socket dropped is asked again on the way back. Outside a room a name is only
remembered. An empty name is not taken, and one the
server cannot be told keeps the dialog open with the reason. The lists show the device in use,
and before the browser names its devices, System default alone; a note right under the Sound
heading says why, with an **Allow** button. What the devices and the saver do underneath is in
[Devices and the bandwidth saver](#devices-and-the-bandwidth-saver).

**Joining straight from a link.** With a name remembered and "Always ask" off, an invite link
joins at once (`ui/lobby.js`'s `straight`): the card says "Joining room CODE as NAME…" in
place of the form, and the room opens with a toast, "Joined as Ben (can be changed in Settings)." (Sloan's words, 2026-12-20). A room with
a password shows the form asking for it; any other refusal shows the form with the reason.
It happens only when a link is opened: when the page loads with no message carried over from
a room it lost (`main.js`), and on a `hashchange` to a room code while the lobby waits with
the remembered name in its form (with another name typed there, the link only fills the
form in). Never on the way back from a room, so a failing one cannot loop. A reload on a
room's link is a link opened, so it joins again.

A switch is one call: `addSwitch(section, {id, label, note, get, set})` adds a row at the end
of a section (`settings-section-you`, `-sound`, `-streaming`); `set(on, room)` is given the
room or null. The file's header has an example.

#### The connection report

In a room, Settings has **Copy connection report** beside Done: plain text, for the person to
paste to whoever looks into a problem, as WebRTC's own statistics let a call's makers see what
happened. Where the browser will not copy it, it is saved as `connection-report.txt`. It opens
with the time (UTC), the browser and system, the time in the room, how many times the room
connection dropped, and the upload measured ([One upload per person](#one-upload-per-person)).
Then a block per stream this page shares or has watched:

- **A watch**: whose stream it is; now, its route (direct, through which viewer, direct through
  the TURN server, or the server relay), codec, size, frame rate, full or small picture, the
  rate it arrives at over the last 5 seconds (`RATE_MS`), how far behind the sharer it
  shows, and how much later than usual it comes once that is 75 ms or more (`queue`, the
  [delay measure](#the-engine-webjsengine)); the time live on each route, how many times the route changed, and how long it took to
  go live; freezes (`FREEZE_MS`, a picture more than a second after the last, with the page
  showing and the picture on: a move between routes counts, a hidden page does not); pictures
  too late to show (live first), keyframes asked for, decoders set up again; pieces of pictures
  that came on their own lane and that the sharer gave up on the way; how many times
  the picture came lower than the page could take, and why; and its sound: how much came on
  its lane, was lost, saved by a second copy, or covered, and how much came too late to play,
  or for a voice on call audio, only that (the browser plays it).
- **A share**: its quality and codec now, viewers direct and in all and how many of those say
  their stream comes later than usual, the rate it sends at, how
  many times it stepped down, the pictures its upload had no room for or its encoder was too
  slow for, and how many times its relay socket was lost.

Each watch and share keeps a `Journal` (`report.js`), which `streams.js` gives every upkeep's
stats (`engine.tick`): a watch moves to a new link each time its route changes, so the
journal sums what each link counted (`keysAsked`, `remade`, `late`, `unplayed` and the lanes'
counts in the stats). It lives in memory only and is gone when the page leaves the room. The
report names people as the page shows them and holds no room code, password, address, or chat.

### Noise cancelling

**Noise cancelling** has two levels. While it is on (the default, at Standard), one click
turns it off. While it is off, a click opens a menu above it (`ui/menu.js`) to turn it
on at **Standard** or **Advanced**. Neither is marked there, since neither is on; the focus
starts on the last one chosen. On, a smaller line under its name says which level, and how
far Advanced has downloaded the first time. Whether it is on and its level are both
remembered in `settings.js`. Turned off and on again, the level is chosen each time, so
the voice goes out unfiltered for a moment between the two.

**Standard** is RNNoise, Xiph.Org's recurrent network noise suppressor, which OBS, Jitsi Meet
and Mumble use: it takes out fans, hum, typing and voices in the background, and leaves
speech. The page runs Jitsi's own WebAssembly build of release 0.2, the one Jitsi Meet runs
in its audio worklet ([`web/vendor/rnnoise`](../web/vendor/rnnoise/README.md)), so nothing
of the algorithm is ours.

- `engine/denoise.js` loads it the first time a microphone wants it: the 1.4 MB module is
  fetched and compiled on the page, while the browser asks for the microphone, and handed
  to the worklet (`engine/denoise.worklet.js`), which runs it on the audio thread.
- RNNoise takes 10 ms frames of 480 samples at 48 kHz, and the audio thread brings 128 at a
  time, so the voice goes out one frame (10 ms) later. Switched off, the worklet passes the
  sound through just as late, so switching never skips or repeats any, and costs no new
  connection: the capture's `source` stays the same node, and the share and its icon hang
  off it. RNNoise costs about 6% of one core while on.

**Advanced** is DeepFilterNet 3 (Hendrik Schröter's deep filtering network, MIT or
Apache-2.0), built for the browser from its own repository
([`web/vendor/deepfilternet`](../web/vendor/deepfilternet/README.md)), for loud places: a
television, a crowd, traffic. It takes out everything it can (no attenuation limit, and its
post-filter at the strength its own command line uses), so the voice can come out a little
thinner. With a spoken sentence under noise 9 dB louder, Standard took out 22 dB of the noise
and Advanced 36 dB, each keeping the voice within 2 dB (2026-12-06, in the sandbox's
Chromium).

- **Downloaded once, when chosen.** Its two files (an 11 MB module and its 8 MB model, about
  10 MB to download) are fetched only when someone chooses Advanced
  (`engine/deepfilter.js`'s `loadAdvanced`, which `room.js` starts, even with the microphone
  off), checked against their SHA-256, and kept in the browser's Cache Storage under a name
  made of those hashes; every later room and visit reads them from there, and a new build is
  downloaded once and the old one let go. The module is sent gzipped (2.2 MB,
  `df_bg.wasm.gz.bin`) and unpacked with `DecompressionStream`, since a host sends a `.wasm`
  whole and the model, compressed already, would barely shrink; it is checked packed and
  again unpacked, and kept unpacked under its own name, as it was before it was packed, so a
  browser that kept it then downloads nothing. Its name ends in `.bin`, like the model's, so
  no host sends it with `Content-Encoding: gzip`, which the browser would undo on the way;
  should one, bytes that do not start as gzip's are taken as the module itself and checked as
  that. Until both are kept, a smaller, dimmer line under Advanced in the menu says it needs a
  one-time download. Until the files are in, the microphone keeps Standard and moves over when
  they are. A download that fails leaves Standard on and chosen, and says so.
- **Off the audio thread.** The network runs in a worker (`engine/deepfilter.worker.js`):
  building it takes most of a second, and each 10 ms frame about 2.5 ms of a 2.3 GHz server
  core, which the audio thread, playing everyone else in the room, must never wait for. The
  worklet (`engine/deepfilter.worklet.js`) only carries the sound: it sends each frame to the
  worker on a port of their own and plays back what returns, starting 20 ms behind; a frame
  late in coming back holds playing back to wait for it, so the delay settles where this
  computer needs it (about 30 to 40 ms), and past 80 ms it drops what is waiting to catch
  up. DeepFilterNet itself is 30 ms behind (its window and look ahead), so the voice goes out
  60 to 70 ms after it was spoken. Switched off, frames are not sent and the sound plays as it
  came, just as late, so switching never skips or repeats any.
- **Quiet sound lifted.** DeepFilterNet takes sound quieter than about -47 dBFS for no voice
  at all and mutes it outright, however little noise is under it, and drops much of a soft
  voice that follows louder talk. The browser's own gain control lifts a soft voice only part
  of the way: in the sandbox's Chromium, a recorded voice about 30 dB under a loud one still
  reached the suppressor at -40 to -47 dBFS. So the worker lifts each frame by as much as
  brings the last second's average up to -30 dBFS, at most 30 dB, and lowers what comes back
  by the lift of the frame it is the sound of (three before, the network's delay). Sound at
  -30 dBFS or louder goes in untouched, exactly as before. The lift follows a second's average
  rather than each frame, because lifting the pauses between words more than the words made
  the network take more of the voice. Measured on 2026-12-13 with read speech, the network
  run in Node: a voice at -50 to -70 dBFS over noise 15 dB under it went from muted to
  within 1 dB; a soft voice after louder talk over a room's noise dropped 5 to 13% of its
  frames over its first six seconds instead of about a quarter; loud and ordinary sound came
  out the same. Where quiet sound is mostly noise (a voice at -50 dBFS under noise 9 dB
  louder, or a fan's hum 25 dB under a voice at -30 to -40 dBFS), the network now works as it
  does at ordinary loudness: it takes out 15 to 20 dB of the noise instead of 9 to 13, at a
  cost of 2 to 4 dB of the voice.
- **When it cannot keep up.** The worker counts its own time: if the work takes more than 85%
  of the sound's length for 3 seconds running, it says this computer is too slow, and the
  microphone moves to Standard, which is then the level remembered, with a note saying why.
  It does the same if the worker breaks. The suppressor that gives way stays in place until
  the next one is in, so no noise slips out meanwhile.

Common to both:

- With one of ours doing the work, the microphone is opened without the browser's own noise
  suppression (its echo cancelling and gain control stay on: the room plays on the same
  computer). Off sends every sound, for music or an instrument.
- Where neither can run (no worklet or WebAssembly, a clock that is not 48 kHz, RNNoise's
  file not loading, or a failure while running), the browser's own suppression stands in. A
  browser keeps a microphone's processing for as long as any track of it is live, and
  changing a track's constraints does not change it (Chromium 158 resolves and changes
  nothing), so switching that one closes the microphone and opens it again under the same
  share: the sound pauses for as long as opening takes.

### Devices and the bandwidth saver

Settings picks the microphone and the speakers, by the browser's device id ('' for the
system default), and remembers them (`settings.js`'s `micId` and `speakerId`).

- **Microphone.** `capture.js` opens the chosen one (`{exact}`), and the default where it is
  missing, without forgetting it. Chosen while shared, the new one opens with the processing
  the old one had and goes into the same suppressor before the old one closes (`useDevice`),
  so the share, noise cancelling and the icon carry on; one that cannot be opened leaves the
  old one in. It waits for a noise cancelling switch under way, and one asked for meanwhile
  follows it (`switching` is one queue), so the two never reopen the microphone at once.
- **Speakers.** All sound plays through the one `AudioContext`, so the speakers are where
  its sound goes. Chrome and Edge move the context itself (`AudioContext.setSinkId`).
  `devices.js` hands the remembered one to `engine/audio.js` (`setOutput`) when it loads,
  which `room.js` makes sure of; the context takes it when it is made. A device that cannot
  be used, and one unplugged (seen on `devicechange`), leave the sound on the system default
  rather than on nothing, and the remembered one plays again once it is back. Where neither
  the context nor an element can be moved (Safari) the choice is hidden.
- **Speakers in Firefox.** Firefox cannot move a context, only an `<audio>` element. So with
  a speaker chosen the limiter plays into a `MediaStreamAudioDestinationNode` instead of the
  context's own output, and an element plays that stream on the device (`pipe` in
  `engine/audio.js`); the system default still plays from the context itself, exactly as
  before. The sound moves into the stream only once the element plays (`engage`), so a
  held element leaves the default sounding. Measured in Firefox 162, the element plays 40 to
  55 ms behind the context's own output; nothing makes up for it.
  Firefox also wants the person's leave for each speaker. Picking one calls
  `selectAudioOutput({deviceId})` from the click (`allowSpeaker` in `devices.js`): Firefox
  shows its own prompt the first time for a device, and a no there leaves the default
  playing with nothing remembered. Between visits Firefox forgets that the page may use the
  speaker (`setSinkId` fails until it is asked again), and gives the leave back without a
  prompt, but only to a call made from a click or a key. So with a speaker remembered,
  `regain` asks at the first click or key of a visit. A remembered speaker that is unplugged
  then makes Firefox show its whole picker: a pick there is taken and remembered, a no
  forgets the speaker.
- **Names.** A browser names its devices only once the page may use the microphone. Until
  then `listDevices` lists none and says so (`named`), and `allowDevices` opens the
  microphone for a moment to ask. Firefox names a speaker it was asked about by itself, so
  `withheld` says the microphones' names are still kept back and the Allow button stays.
  A change of devices reaches the dialog's lists only after the speakers have followed it
  (`onDevicesChanged`), so they show where the sound is.

The **bandwidth saver** (`settings.js`'s `bandwidthSaver`) makes every watch of the page a
leaf of the relay tree (`streams.js`'s `Watcher.options`), read each tick. A leaf's report
never sets TAKES, so the sharer names it to nobody and moves nobody under it, and an ask that
reaches it anyway, from a report the sharer read before, is answered `relay` at once, so the
viewer tries its next forwarder. Turned on while the page passes a stream on, it lets every
viewer go at once, as a forwarder over its upload lets one go (`becomeLeaf` in `direct.js`:
LEAVE, then the channel closes; one still connecting is told `relay`), and each moves to
another source keeping its picture, as when a forwarder leaves. The page's own shares are
not watches, and a voice was a leaf already, so neither changes. Turned off, the next report
offers places again. A leaf never [converts](#converters) either, so the saver is also how a
person keeps their GPU out of it; turned on while the page converts, its viewers are covered
by another converter or the room falls back to H.264.

### Microphone icons

A microphone that is on fills its icon from the bottom with how loud it is
(`ui/mic-meter.js`): this person's own in the toolbar, and everyone's beside their name in
the people panel.

- **Their own** is measured where it is captured (`capture.js`) and counts only while its
  share is live, so an icon that fills means the room is being sent the sound.
- **Anyone else's** is measured as it arrives (`engine/watch.js`), ahead of the listener's
  volume for it: the icon shows how loud they are, not how loud the listener made them. A
  voice the listener muted is not received, so its icon stays empty.

Each measure is a node the sound flows through (`engine/audio.js`'s `gauge`), read once a
display frame for the loudness (RMS) of its last 43 ms. `ui/level.js` turns that into a
fill on a decibel scale, empty at -50 dB and full at -10 dB, so talking fills most of the
icon. The fill rises at once and falls over 300 ms, so it does not flicker between
syllables. The filled shape is a rectangle clipped to the microphone's body in the icon
sprite (`#i-mic-body` in `index.html`).

### Mic off

Sloan's asks (2026-12-20): tell a person who talks, or makes noise loud enough to notice, with
their microphone off; not again until there have been a few minutes of quiet, or the sound
has gone on for five minutes; only once they have turned the microphone on (a microphone
nobody turned on is never opened); a reload into the same room turns a microphone that was on
back on, but not one that was off; joining a room says it is off; and the button is red while
it is.

- **Off is held open.** The first click on Mic opens the microphone and shares it
  (`room.startMic`). Off (`room.micOff`) takes the share away, so the room is sent nothing and
  its people see no microphone, but keeps the capture open (`room.heldMic`), noise cancelling
  and all, until the room ends (`shutdown`), the person leaves or reloads, or the microphone
  is unplugged.
  On again shares that same capture at once, with no new permission or opening. Settings'
  microphone and noise cancelling act on the held one too (`room.mic` is the one open, on or
  off). While it is held the browser shows the microphone in use, and Bluetooth headphones stay
  in their call mode, as they are while it is on. `stopCapture('mic')` closes it for good.
- **Talking into it.** Every upkeep tick (50 ms, so also behind other windows) the room reads
  how loud the open microphone is (`gauge`, after noise cancelling), on or off, and
  `muted-talk.js` decides. A tick at -40 dBFS or louder (a quarter up the
  [icon](#microphone-icons)) is sound, and 600 ms of sound within 2 s is talking: a few words,
  where a cough, a click or one word is less. Sound in the first 1.5 s after turning it off is
  the end of a sentence and does not count. Talking while it is off shows a toast for 8 s, "Your
  mic is off, so nobody can hear you.", while the page shows (a hidden page keeps it for when
  it shows). The next one waits until talking follows 3 minutes with none (heard on or off), or
  until 5 minutes after the last while it goes on: a steady noise says so once every 5
  minutes. Turning the microphone on and off again does not start this over. "A few minutes"
  as 3, and the levels, are Claude's calls.
- **After a reload.** `mic-memory.js` keeps in `sessionStorage` (`hywt.mic`, which a reload
  keeps and a new tab does not start with) the code of the room the microphone is on in.
  Joining that room again (`view.greetMic`) turns the microphone on, without a click, once the
  page's sound runs (a share's sound needs the clock; after a reload that may wait for the
  first click, which the stage asks for). One that cannot be opened says why, as a click
  would, and is forgotten. Turning it off forgets it, so a reload with the microphone off
  leaves it closed: that is how a person who is done talking gets their Bluetooth headphones
  back to full quality (Sloan). Leave forgets it too (`room.leave(true)`); a tab that closes or
  reloads leaves the room as well, but keeps it. Every other join shows a toast in Sloan's words,
  "Your mic is currently muted.", for 8 s, as long as the toasts beside it ("Joined as Ben
  (can be changed in Settings)." and "Room created. ...") stay, where others stay 5 s.

### Sounds

Sloan's ask (2026-12-20): a sound when someone joins and when someone starts a stream,
different from each other, and not annoying to hear.

- **The two sounds** (`chimes.js`'s `SOUNDS`) are made on the page's sound clock, so nothing
  is downloaded: someone joined is two pure tones rising a fifth (D5, A5), like a soft
  doorbell; someone started sharing a screen is three quicker, lower, rounder notes up a
  G major chord (G4, B4, D5, triangle waves). Each note fades in over 10 ms and rings down to
  silence before it stops, so nothing clicks; each peaks at about -17.5 dBFS and is over in
  half a second, quieter than a voice. They play through the limiter every stream plays
  through (`output` in `audio.js`), so they come out of the speakers chosen in Settings, and a
  screen shared with its sound never carries them (`restrictOwnAudio`). Notes, waves and
  levels are Claude's calls.
- **When** (`room.chimeFor`, `Chimes`). Only what the server says as it happens: someone
  else's `member_joined` that is not someone `back` ([a reload](#a-reload-back-into-the-room)),
  and a `stream` turned on of someone else's screen. Whoever and
  whatever is already here when this page joins makes none, nor does this person's own join
  or screen, nor a microphone (people turn those on and off all the time). Someone back under
  the same name within 10 s of leaving (a reload, a lost place) and a screen shared again
  within 10 s of stopping (another window picked, the relay connected again) are returns, not
  news: no sound. The same sound plays at most once in 2 s, so a crowd joining at once makes
  one. They play while the page is hidden too, which is when they help most; one the
  browser's sound is held back for (a join straight from a link before any click) is let go,
  not played late.
- **Turning them off.** "Join and stream sounds" under Sound in Settings (`roomSounds` in
  `settings.js`), Sloan's ask of 2026-12-23: one switch for both, on until the person turns it
  off, remembered, and theirs alone. Only the playing is held back (`onChime` in `main.js`):
  who has just left is still noted, so switching it on again never takes a return for someone
  new.

### Chat

The side panel that holds People has a second section, **Chat**, under it
(`ui/chat-view.js`). People takes the height its list needs, up to 45% of the panel, and
scrolls past that; Chat takes the rest. The People button in the top bar hides and shows both,
and its tip says so: "Show or hide the people and the chat". On a narrow screen the panel
covers the stage as before, and in full screen the floating panel holds both
([below](#full-screen)).

- **A message** shows under a name line with the sender's name and the time it arrived, in
  the browser's language (with the month and day for another day). Messages one person sends
  within five minutes of each other share a name line. This person's own name is in the
  accent colour. Messages under one name line sit 4px apart. The text is markdown, read when
  it is drawn ([below](#chat)), with its line breaks kept and a long word
  wrapped anywhere.
- **Names follow the person.** A name line always shows the sender's name now, through a
  rename and on messages kept from before a reload. Someone who has left keeps the last name
  this page knew them by.
- **Writing.** The box at the bottom says "Message the room". Enter sends, Shift+Enter makes a
  new line (and Enter during an input method's composition belongs to the composition), and
  the box grows to five lines, then scrolls. Inside a code block that is still open (a fence
  before the caret with no closing one), Enter adds a line instead. Send sends too, and the
  focus stays in the box. Send is inside the box, at its bottom right, so the box is as wide
  as the panel allows, every line of the text runs its full width, and the box is only ever as
  tall as its text (Sloan, 2026-12-20: no spare line for Send). Send never covers a word: at
  the end of the text its icon stands full size beside the last line, level with it, and that
  line wraps around the icon's box (with a 3px gap) as text wraps around a picture (Sloan,
  2026-12-20: "the text should do it's wrap then"). A textarea's lines all have one width, so
  the box is an editable element (`ui/plain-box.js`, plain text only, `contenteditable`), with
  two floats before the text in what scrolls (`fit` in `ui/chat-view.js`): laid out at full
  width first, the text's last line is found, and from its top to the end a float as wide as
  the icon stands beside it. Only those last lines are narrower, so a word that runs into the
  icon goes to the next line, and comes back up to the end of its line once the next word
  makes that line no longer the last: the price of full-width lines above a last line that
  wraps (Sloan, 2026-12-21, chose it over Send stepping down to a line of its own, which moves
  nothing twice but leaves that line empty for a letter or two). A space at a line's end stays
  on that line, past its edge if need be, as in a textarea, so typing the space after a word
  never moves the word (a run of spaces can take the caret under Send until the next letter).
  While the text scrolls and is scrolled up from its end, lines scrolling past run under Send,
  which is faint (opacity .15, `faint`, from `place`), and shows again under the pointer or
  with the keyboard's focus (Sloan, 2026-12-21: "really transparent" rather than "really
  small"). What the box holds is read back as plain text the
  way it shows (`plainOf`): browsers keep a line break as a line feed, a `<br>`, or a line of
  its own, and the element has a `value` as a textarea has. A paste goes in as plain text.
  While the caret is at the end of text
  that scrolls, the end shows with the box's padding under the last line, where Send stands
  beside it (`toCaret`: the browser brings the caret into view without the padding). The box
  grows upward, so Send stays where it is on the screen. While the text scrolls, the box's
  own scroll bar is hidden (it sat in the rounded corner and ran down beside Send): a slim
  thumb in the box's right margin, from under the corner to just above Send, shows where the
  text is and can be dragged (`place`), and lines fade at the box's top or bottom edge while
  there is more of the text past it. A message holds 1000 characters, and the box never cuts what
  is pasted into it (it takes up to 20,000 UTF-16 units, only as a sanity bound): past 900
  characters a count shows under it, `940 / 1,000`, and past 1,000 the count is in the error
  colour, the box is `aria-invalid`, and Send and Enter do nothing (`send` answers `'long'`). While the page reconnects or does not hold the room's
  keys yet, the box is switched off and says "Connecting…".
- **The same order for everyone.** A message shows when the server has passed it back, for
  its sender as for everyone. One sent as the connection drops is sent again on the way back,
  and nobody sees it twice. A message from someone who has left by the time it arrives (the
  server sends a room's last messages again after a resume, [above](#signaling-ws-json)) is still
  shown as theirs: `Chat.left` keeps who each member was, 64 of them at most.
- **Too fast.** A message the server does not take (`chat_too_fast`) comes back into the box,
  if the box is empty, with "You are sending messages too fast. Wait a moment and try again."
  under it until the box changes or a message goes.
- **The newest message.** The list stays at the newest message unless the person has
  scrolled up to read; then a "New messages" button at the bottom of the list jumps down. A
  message of one's own goes to the newest.
- **Unread.** A message from someone else that arrives while the chat is not in view (the
  panel away, or out of sight in full screen, the list scrolled up, or the tab hidden) is
  counted. The count shows in an accent bubble on the People button while the panel is away
  (99, then 99+, and in the button's name for a screen reader), and before the page's title
  while the tab is hidden, as `(3) CODE · Hey Y'all Watch This`. It clears when the newest
  message is in view.
- **Previews.** With the panel away, or in full screen with the panel out of sight, a message
  from someone else shows for five seconds as a toast, `Ana: ok starting the movie`, on one
  line, as its words without the markdown (`plainText`), and cut to 120 characters. Nothing
  is toasted while the tab is hidden.
- **Empty.** "Messages are encrypted, only people in this room can read them. Someone who
  joins later doesn't see earlier messages." (Sloan's words, 2026-12-20.)
- **Coming back.** After a reload or a return to the same room, the messages kept for it show
  at once, then a thin line, "Messages sent while you were away are not shown.", then what
  arrives now.

**Markdown in messages** (`ui/markdown.js`). A message's text is markdown, read only when
it is drawn: what goes over the wire and into the cache is the text as written, so nothing
changes for the server or the protocol. It is pure, with no page and no library, and turns
the text into a small tree of plain objects, which `chat-view.js` builds with `createElement`
and text nodes, never `innerHTML`, `insertAdjacentHTML`, `outerHTML`, or `DOMParser`. It is a
chat's markdown, not a document's:

- **Inline:** `**bold**` and `__bold__`, `*italic*` and `_italic_`, `~~struck~~`, code
  between equal runs of backticks, `[words](address)`, `<https://…>`, and a picture,
  `![words](address)`, which is only ever a link to it (a picture's address would tell its
  host who is in the room). A backslash takes the punctuation after it literally. Emphasis is
  paired as CommonMark pairs delimiter runs, so `**bold *and italic***` nests; `*` and `~~`
  open only before a character that is not white space and close only after one, and `_`
  never opens or closes inside a word (`snake_case_name`). Nothing in code is formatted or
  linked. Bare addresses are found before emphasis: `http://` and `https://` anywhere but
  after a letter or digit, and `www.` at the start of a word with a dot in its host after it
  (to `https://`). A full stop, comma, a bracket the address did not open, or a run of `*`,
  `_`, or `~` the address does not hold earlier stays outside it, and a `]` it did not open
  ends it.
- **Blocks:** a line break is a line break and a blank line starts a paragraph; `# ` to
  `###### ` headings (a paragraph with a class, so a message never joins the page's heading
  outline); `- `, `* `, and `+ ` lists; `1. ` and `1) ` lists of 1 to 3 digits, starting at
  the first number; `> ` quotes; fenced code blocks of three or more backticks or tildes (the
  language dropped, an unclosed one running to the end); and `---`, `***`, or `___` rules.
  Any of them may follow a paragraph line directly. An item's own lines are indented two or
  more columns (a tab to the next multiple of four), so items hold nested lists, code, and
  quotes; a line that is not indented and not an item ends the list. Lists and quotes nest 4
  deep and inline formatting 8 deep; past that, markers show as typed. Anything else
  (tables, raw HTML, reference links, underlined headings, indented code) shows as typed, and
  so do empty constructs.
- **The elements a message can make**, in full: `p`, `strong`, `em`, `s`, `code`, `pre`, `a`,
  `blockquote`, `ul`, `ol`, `li`, `hr`, inside the `div.chat-text` that holds one message. The
  only attributes that come from a message are a link's `href` and `title` and a numbered
  list's `start` (0 to 999).
- **Links** go only to an address the browser's `URL` parser takes as http or https with a
  host; anything else (`javascript:`, `data:`, `mailto:`, a relative path) leaves the whole
  `[words](…)` as typed. The `href` is the parsed URL's own, every link opens in a new tab with
  `rel="noopener noreferrer"`, and one whose words are not its address says the address in its
  `title`. A link cannot dress up as another site: when its words name one that the
  destination is not, or is not part of (`example.com` for `www.example.com` or
  `clips.example.com`), there is no link with those words, and each address shows linked to
  where it says. The words name a site by an address (`https://…`, `www.…`) or by a bare
  host with an ending sites commonly have and files do not (`SITE_ENDINGS`: `.com`, `.tv`,
  and so on, so `[readme.md](…)` is still a link). They are read as they will show, without
  their markers and without characters that show as nothing, so `exam**ple**.com` is caught
  too. Letters from another alphabet that look the same are not caught; the `title` and the
  browser's own status line still say where a link goes.
- **Bounded.** `parseMarkdown` never throws (anything unexpected is one paragraph of plain
  text), text over 4,000 UTF-16 units is one paragraph with only bare addresses linked, and
  nothing in it can backtrack badly: the slowest inputs known parse in a few milliseconds.

The room's view redraws several times a second, so the section does nothing while the list's
version, whether a message can be sent, whether the chat is on screen, and whether the tab is
visible are as they were, and appends when only new messages arrived.

**The messages themselves** (`chat.js`). `send` cleans the text, refuses an empty one or one
while the page is not connected or holds no keys, seals `{id, text}` under the room's current
secret ([Encryption](#encryption)) and sends `chat`. It waits for its own echo, and after any
welcome whatever still waits is sealed and sent again under the same id. A box that arrives
from someone not in the roster is dropped; one sealed under a secret this page does not hold
yet waits up to 15 seconds (32 at most) for the keys to change; an id already shown is never
shown twice. Cleaning (`cleanChat`, on what goes out and on what comes in, since the server
cannot see the text) makes every line break `\n`, keeps a tab (pasted code keeps its indent;
the page shows it four wide), drops other control characters, lone surrogates, and the marks
that override or isolate the text's direction, keeps at most two line breaks in a row, trims
the ends, and cuts at 1000 characters, never through one. `send` never cuts: a text longer
than that (`chatLength`, characters once cleaned) is refused as `'long'`, so the cut only
meets a message another page made longer.

**Kept in the browser** (`chat-store.js`). What a page received is written after every
message to `localStorage` under `hywt.chat.v1.<CODE>`, with the last name it knew each sender
by, and read when a membership begins: the newest 200 messages and 100,000 characters of text
a room, six rooms (the one written longest ago goes first), seven days since a room was last
written. A join answered `room_not_found` forgets the room's entry, and so does creating a
room. A browser that refuses storage keeps the messages for the page load only.

### The same person across names and visits

A **person** is a key pair the browser makes the first time it needs one
(`crypto/person.js`): ECDSA P-256, which every browser's WebCrypto has, kept in
`localStorage` under `hywt.person.v1` as `{v: 1, key, pub}` (the private key as PKCS#8, the
public key raw, both base64url). Later visits import it; a browser that refuses storage has
one for the page load only. The **person ID** is the first 16 bytes of SHA-256 over
`hywt-person/1|` and the raw public key, as base64url, and is the same in every room. The
private key is readable by the site's own scripts and nothing else (the CSP allows no other
script), and is worth an anonymous identity and nothing more. Clearing the site's data makes
a new person.

A **card** is how a member tells another who it is: `{pub, sig}`, where `sig` is the person
key's signature over `hywt-card/1|<room code>|<member id>|<the member's session public key>`.
Bound to this membership's ECDH key, its member id, and the room, a card copied by someone
else proves nothing for them. `readCard` checks it against the sender's roster entry and
gives the person ID, or nothing.

**How cards travel** (`cards.js`). A card goes to one member at a time in a **card box**,
sealed with AES-256-GCM under a key both derive from their session keys' ECDH exchange,
salted with the room's `kex` (from the password; zeros for an open room), with its own label,
so a card box never opens as a key box or the reverse. The server passes `card {to, box}` to
that member alone, unread. A page sends its card to everyone present after a welcome that
starts a membership, to a member who joins, to a member back from away, and to everyone again
after its own resume. A present member whose card is still missing after 3 seconds is sent
this page's card with `want` in it, up to three times; a card that says `want` is answered
with a card that never says it, at most once every 2 seconds for one member. This heals a card
lost to a password changed at that moment or to a dropped socket. Cards and messages share
one queue, so a card leaves before a message typed after it. A member whose card never
verifies is still a member: its messages show under its roster name, tagged for this visit,
and nothing is remembered for it.

**Why the server cannot follow anyone.** It never receives the person ID, the public key, or
the signature in a form it can read: with a password it cannot derive the card boxes' keys,
and without one it could only by actively swapping members' keys, the limit the streams
already have ([Encryption](#encryption)). A server that watches and writes logs learns
nothing it could match to an ID read off a page. Other members do learn the ID, and would
know the same browser in another room; that is what lets their choices follow a person.

**What someone set for a person** (`person-prefs.js`). A screen's volume, mute, and hidden
picture, and a microphone's volume and mute, are remembered by person ID under
`hywt.people.v1`: only what differs from the defaults, at most 200 people (the one seen
longest ago goes first, and when each was last seen is written at most once a day). `room.js` applies them to a
watch the moment the watch and its sharer's card are both here, and twice a second saves what
changed on any watch, so every control is covered without knowing of this. Ana's microphone
at 150% is at 150% when she returns under another name, and in the next room; a screen hidden
stays hidden when its owner shares again, and the stage's "1 screen hidden · Show" chip says
so.

### Full screen

**Full screen** in the toolbar (`ui/immersive.js`) leaves only the grid, edge to edge on
black: no top bar, no borders, no controls on the pictures. One shared screen then fills
the display the way the sharer's own monitor would. The whole page goes full screen rather
than the stage, so toasts, dialogs and notes still show; where the browser has no full
screen to give (an iPhone), the same layout fills the window.

The toolbar and the people panel become floating panels that stay out of sight until asked
for:

- The pointer within 96 pixels of the bottom edge brings the toolbar. The people panel comes
  once the pointer is three quarters of the way across that panel's own box from its right
  side (240 of its 320 pixels, so 256 from the screen's edge), at any height. Each waits
  100 ms so that passing by brings nothing. A panel stays while the pointer is anywhere
  along its side of the screen and goes 350 ms after it leaves.
- The pointer on a badge or a chip that lies over the pictures brings no panel, or the
  people panel would slide in over the "Relayed" badge being reached for.
- The pointer on a note with a button, opened from a chip in the people panel, holds that
  panel out, though the note may reach past the panel's side.
- A tap on a touch screen brings both panels and the next tap sends them away.
- Focus the keyboard moved into a panel holds it out. Focus a click left there does not, or
  a panel would never go once something in it was clicked, except in the chat's box: the
  panel stays out while the box has focus, however it got there, and goes once the focus
  leaves it. A press on Send keeps the focus in the box.

After 2.5 seconds without the pointer moving, a panel the pointer is not on goes: the whole
right side calls the people panel, and a pointer left lying there would otherwise hold it
over the pictures for good. A panel the keyboard holds, or a tap brought, stays. Then the
names and badges on the tiles fade and the pointer hides, unless a panel is still out or
the pointer is on a badge. The pictures carry no bar of controls in this mode, because the
people panel has each stream's volume and hide controls. The floating panel is 640 pixels
tall (less on a short screen, and ending above the toolbar while that is out), so the chat
has room under the people. A message from someone else while the panel is out of sight
shows as a toast over the pictures ([Chat](#chat)). Esc, the browser's own way out,
**Exit full screen** in the toolbar or two clicks on a picture all leave. Where the layout only
fills the window, Esc with a dialog open closes the dialog alone. A tile's own
full-screen button still shows that one screen alone.

### Browsers that cannot share a screen

Screen sharing is built on and tested in Chromium (a tab's or a screen's sound, and sharing
from a hidden tab, rely on it), so `browser.js` lets only Chromium browsers share a screen:
it reads the browser's own list of brands (`navigator.userAgentData`) and falls back to the
user agent, where Chrome and Edge on an iPhone correctly read as Safari. Any other browser
that passes the engine's check (`engine.supported`: WebCodecs, workers, Web Audio) may join
to watch, listen, and talk: the microphone uses only what every such browser has
(`getUserMedia`, a worklet tap and `AudioEncoder`), so it is on for all of them. The front
page tells such a browser so before it joins, and in the room every control for sharing a
screen (screen, stream audio, self view and quality) looks switched off, does nothing when
clicked, and opens a note that says "Screen sharing is only available on Chrome, Edge, or
other Chromium based browsers." The controls stay focusable buttons marked `aria-disabled`,
because a truly disabled button gets no pointer events for a note to open on. A browser that
fails the engine's check cannot join at all, as before.

The page's sound runs at 48 kHz, Opus's own rate. Firefox before 148 cannot connect a
microphone to a page whose rate differs from the computer's, so there the microphone opens
and `captureMic` gives it back; the room says the browser could not use it.

## Encryption

Every picture and sound message is sealed in the browser with AES-256-GCM before it leaves,
and opened only in the viewers' browsers. Forwarders and the relay pass sealed bytes. A voice
on call audio is sealed packet by packet the same way, with the same keys, before the browser
sends it (`call.worker.js`); a packet that cannot be sealed is never sent, and the browser's
own DTLS-SRTP is a second layer under it, not the only one.

- **Room secrets.** The room holds up to three 32-byte secrets, each with an id. The key
  for one stream is derived from a secret with HKDF, bound to that stream's kind and
  sharer, so bytes replayed onto another stream never open.
- **Who hands them out.** The [owner](#the-rooms-owner). It makes the
  first secret and sends each joiner a **key box**: the secrets sealed under a key from an
  ECDH exchange (P-256, a fresh key pair per visit) between owner and joiner, salted with
  `kex` from the password.
- **When they change.** Whenever someone leaves or is kicked, or the password changes, the owner makes a
  new secret and sends it to everyone who remains, sealed under a secret they already hold.
  Shares, voices on the call among them, switch to it 1.5 seconds later (`SWITCH_MS`,
  `keyTurn` in `seal.js`). Where people leaving together change it
  more often than that, and the key a share still seals with is no longer among the three, or
  where a share starts within those 1.5 seconds, the
  share takes the oldest of them meanwhile, not the newest, which may not have reached everyone.
  Someone who left cannot open what is shared next. The word of a change does not reach everyone
  in the same moment either, so a page that watches or listens goes on opening what comes under a
  key that is no longer among the three for 30 seconds (`LINGER_MS`), as long as the room holds
  a sharer that lost its connection to the server and has not heard. A page never seals what it
  shares with such a key.
- **When the owner changes.** The next owner carries on with the secrets it holds. If the
  owner's connection only dropped, whoever stood in hands back what changed when it
  returns.
- **When the owner makes someone else the owner.** The secrets stay as they are, so no stream
  changes its key. The page asks the server only once every box it was still sealing has gone
  out (`setOwner` waits its turn in `RoomKeys.queue`), and a member takes a box from whoever
  owned the room when it came, so everyone holds the same secrets as the room changes hands. Of a
  change the old owner makes after that, because someone left before the server's word reached
  it, the others take nothing from it: the new owner does, as the box is newer, and passes it on
  to them. The old owner sets no password while it waits for the server's answer (`handing`):
  the server would refuse it, and the keys would change all the same.
- **Repair.** A viewer whose keys do not open a stream asks the owner again; an owner in
  that spot starts everyone over with a new secret.

- **Chat.** A message is sealed in the sender's browser with AES-256-GCM under a key HKDF
  derives from the room's current secret, bound to the room and the sender's member id
  (`hywt-chat/1|<room>|<sender>`), as `[secret id][IV][ciphertext and tag]`. It travels over
  the signaling socket and opens only in the members' browsers; a box replayed under another
  member's id does not open. A member that left holds none of the secrets made after it.
- **Cards.** Who someone is across names and visits passes member to member in card boxes,
  sealed under a key from the two members' ECDH exchange, salted with `kex` like the key
  boxes, with a label of their own ([above](#the-same-person-across-names-and-visits)).

What that does and does not promise:

- With a password, the server cannot read the keys, even if it tampered with the public
  keys it passes along, because it does not know `kex`.
- Without a password, the exchange protects against a server that only watches. A server
  that actively swapped public keys could put itself in the middle, and then read the
  messages and the cards as well as the streams. Set a password, shared by some other
  channel, for rooms where that matters.
- The server always knows who is in a room, their names, who shares and when, and, for
  relayed streams, how much data flows. [Privacy](#privacy) says what it keeps of that.
- Anyone in the room can record what they can see. A member also holds the room's secrets,
  so the protection is against outsiders, not against the people invited. Members learn each
  other's person IDs, and could recognise the same browser in another room.

## Privacy

The server is built to know as little as it can and to write down less.

| | In memory | In the logs |
| --- | --- | --- |
| Pictures and sound | Never opened: they pass sealed, and direct streams do not pass at all | Never |
| A room's password | Never. A SHA-256 of its verifier, while the room exists | Never |
| Network addresses | Never kept. A keyed hash of each, for the limits below | Never |
| Names, room codes, key boxes, WebRTC descriptions | While the room exists | Never |
| Chat messages | Never opened: they pass sealed, and a room keeps its last ones sealed for 40 seconds for a member that resumes | Never |
| A person's lasting ID | Never seen: it passes sealed between members | Never |
| How much is going on | Counts | Counts |

- **Addresses.** `visitors.py` turns the address a connection came from into a keyed hash at
  once (an IPv6 address by its /64), and only the hash is kept, to count that visitor's
  [allowances](#holding-one-visitor-back). The key is random, lives only in the process's
  memory and is new at every start, so a hash cannot be turned back into an address or
  matched to one later. Behind a proxy (Caddy on the virtual machine) the address is the last entry of `X-Forwarded-For`, which the proxy appends; whatever a client wrote before it is
  ignored (`HYWT_PROXY_HOPS`).
- **Logs.** `logs.py` gives the process one log handler that cannot hold anyone's data. A
  message from this package is a fixed sentence with only numbers filled in. An error is
  its type and the lines of code it passed through, never its text, because an exception's
  message routinely quotes the value that caused it. A message from any other library
  (asyncio, websockets, a Python warning) is withheld and replaced by where it came from.
  Errors nothing caught go the same way, and at most 30 lines are written a minute, so
  nobody can fill the log by making the server complain. A line looks like
  `ERROR: signaling message failed (KeyError at rooms.py:447 in _key < rooms.py:216 in receive)`.
- **The health check** (`/healthz`) answers with counts and nothing else: rooms, people,
  sockets, bytes relayed, visitors connected, and how often each limit refused someone.
- **The machine.** Everything else on the virtual machine is set up to write nothing about
  a visitor (`infra/azure-vm/host/setup.sh`). Caddy writes no request, error or proxy
  lines, since each would carry an address. coturn knows the addresses of the connections
  it is carrying while they last, as it must, and writes nothing at all. The firewall rule
  behind the TURN allowance keeps a keyed hash of each address, never the address. The
  server's lines go to the machine's journal, kept 30 days.
- **The browser.** The page keeps in `localStorage`, and sends to nobody: the settings
  (`hywt.settings.v1`); this browser's person key pair (`hywt.person.v1`, one); each room's
  messages it received (`hywt.chat.v1.<CODE>`: the newest 200 and 100,000 characters a room,
  six rooms, seven days, and forgotten when the room is found gone or this page creates a room);
  and what this person set for others (`hywt.people.v1`: at most 200 people, only what differs
  from the defaults). In `sessionStorage`, for one tab: the code of the room its microphone is
  on in (`hywt.mic`, one), until it is turned off or the room is left
  ([Mic off](#mic-off)); and, from a page leaving a room to the next one loading, that room's
  code and the token of the place it held (`hywt.seat`, one, a minute at most,
  [a reload](#a-reload-back-into-the-room)). The kept messages are plain text in the browser's own storage, as any web
  chat's cache is: readable by someone using that browser profile, and gone with the site's
  data.
- **Azure.** `infra/azure-vm` makes no log workspace, flow log or diagnostic setting, so
  Azure collects nothing from the machine or its network, and a test keeps it that way.

`server/tests/test_privacy.py` runs the real server with every kind of failure at once (a
handler, the relay, a socket's end, asyncio, a Python warning) while people's data is in
flight, and fails if an address, a name, a room code, a verifier, a token, a key box, a
chat or card box, a description or a stream's bytes reach the log. It also reads the package's source: every
log call must pass a literal sentence.

## Holding one visitor back

The site's bill grows with the bytes the server sends, so each visitor (everything from one
address) has an allowance of each thing the server does for it (`limits.py`). Someone using
the site as meant never meets one; a script hammering it is held back while everyone else
carries on. An allowance saves up to a burst and comes back steadily:

| What | Saved up | Comes back | Past it |
| --- | --- | --- | --- |
| Requests and WebSocket handshakes | 2000 | 25 a second | `429` |
| The site's files (a `304` is free) | 128 MB | 32 KB a second | `429` |
| Signaling: a message's bytes plus every byte sent on because of it | 4 MB | 8 KB a second | Closed: "too many messages" |
| Joins that fail (no such room, wrong password, lost place) | 20 | One in 10 seconds | Refused: `slow_down` |
| Rooms created | 30 | One in 20 seconds | Refused: `slow_down` |
| Changes of name, or of the room's owner, and people kicked, each told to the whole room | 30 | One in 10 seconds | Not taken: `too_many_renames`, `owner_too_often`, `kick_too_often` |
| A chat message's bytes times everyone it is sent to | 1 MB | 4 KB a second | Not passed on: `chat_too_fast` |
| Relayed stream data received | 15 GB | 5 GB a day | Not relayed until 5% is back |
| Stream data received through TURN | 15 GB | All of it, three days after the first byte | Dropped; the page goes on over the relay |

A visitor also holds at most 6 rooms with people in them, 32 signaling sockets and 128 relay sockets at once,
and the server holds a signaling socket for every place in every room plus 64.

- **Signaling is charged to whoever caused it.** A message the server passes on, or tells
  the whole room about, costs its sender every copy, so a room's broadcasts cannot be used
  to multiply what someone sends. A chat message is also counted on its own allowance, at
  half the signaling rate, so chat alone never reaches the limit that closes the socket: a
  room of 16 takes a short message a second from one address for good, and about 300 at
  once.
- **The relay is charged to whoever receives.** Each byte the relay sends a viewer is
  counted against the address that viewer's socket came from. A viewer out of allowance is
  closed and gets no ticket until some is back, while the page keeps trying the direct
  route, which costs the server nothing. Sharing is never counted, because receiving is
  free. A day's allowance is about 1.8 hours of relayed 1080p60 and three days' worth is
  saved up, so one sitting can run about five hours
  (`HYWT_RELAY_PERSON_MB_PER_DAY`).
- **TURN is counted by the machine's firewall.** coturn cannot count by address, so an
  nftables rule does (`hywt-turn-quota`, written by `infra/azure-vm/host/setup.sh`):
  whatever coturn sends one address past 15 GB in three days is dropped, counted against a
  keyed hash of the address that is forgotten when the three days end. That address's TURN
  connections then stop and the page carries on over the relay, within the allowance
  above. Its STUN answers stop with them, so it may find fewer direct routes until then.
  A pass comes only with a room's welcome and lasts a day, and coturn relays only to
  itself (both ends of a relayed pair hold a pass), so it is of no use for reaching
  anything else. Its password is an HMAC-SHA1 of its name under the shared secret, the
  one kind coturn checks (4.19.2 refuses any other length). GitHub's code scanning calls
  that weak hashing; SHA-1's broken collision resistance does not weaken an HMAC, so the
  alert is dismissed rather than "fixed" into passes coturn turns away.
- **What one address can cost.** Spending every allowance around the clock for a month
  draws about 240 GB, some $21, most of it relayed video, and 150 GB more ($13) through
  TURN where there is one. A refusal is 70 bytes, so a
  thousand refused requests a second on top would add about 6 GB a day.
- **The host's health check is always answered.** Behind a proxy, a `/healthz` request
  without the proxy's header came from the host itself; refusing it would have the host
  restart the server and end every room.
- **No server-wide relay cap unless asked for.** `HYWT_RELAY_SERVER_MB_PER_DAY` adds one
  (six days saved up) as a hard ceiling on what many addresses together can draw. Without
  it, an attack from many addresses is bounded by the rooms, their places and each
  address's own allowance, and the hosting's budget alert is what gives notice.
- **What this does not do.** It bounds cost, not availability: a flood from many addresses
  can still keep the one small server busy. Azure absorbs network-level floods before
  they reach it; filtering requests by what they ask would take a web application firewall
  in front, which costs more than the site does. Someone who keeps at it from one address
  can be shut out at the network ([how](../infra/azure-vm/README.md#shutting-someone-out)).

Once a minute, if any limit refused anyone, the server logs how many visitors were held back
and how many refusals of each kind: counts, never who.

## Where the code came from

The streaming engine and the relay are ports of Untitled Friends Game's media code (a private
project, so not linked here). None of the game's UI came across.

| Here | From the game | What changed |
| --- | --- | --- |
| `web/js/engine/*` | `scripts/media/web_media_*.gd` (JavaScript embedded in GDScript) | Split into ES modules; pictures draw to a canvas instead of a game texture; a voice mode for microphones; the venue's song mode, drink effects and game hooks removed. |
| `web/js/engine/ladder.js`, `auto-quality.js` | `media_quality.gd`, `media_auto_quality.gd` | Rewritten in JavaScript, same ladder and thresholds. A sharer can raise the quality during a share, which the game's capture could only lower: the capture is started again at the new size. |
| `web/js/streams.js`, `return.js` | `media_relay_links.gd`, `media_return.gd` | One share and watch per (sharer, kind) instead of one per venue. |
| `web/js/capture.js` | `web_local_media.gd` | Screen capture kept; file playback dropped; microphone added. |
| `web/js/crypto/keys.js`, `room-keys.js` | `media_keys.gd` | The game sent secrets over its own encrypted host links; here the owner hands them out in ECDH boxes, with epochs and hand-back. |
| `server/hywt/media_relay.py`, `media_signal.py` | `server/coordinator/media_relay.py`, `media_signal.py` | Streams named by sharer and kind instead of venue. |
| `server/hywt/rooms.py`, `transport.py` | New, in the coordinator's style | Rooms with passwords and an owner in place of the game's host selection; also serves the site. |
| `server/hywt/visitors.py`, `limits.py`, `logs.py` | New | Per-visitor allowances and logs that hold nobody's data, written for this site. |

## Testing

- `server/tests` drive rooms, chat and cards (passed on, held for a resume, and counted),
  the relay, the limits and the real listener, `infra/tests` the deploy script, and
  `test_protocol_drift.py` fails when the page's copy of the protocol
  constants or the media wire differs from the server's, or the two would not take the
  same names (`tests/names.json`, which the page's unit tests read too). `test_privacy.py`
  holds the logs
  to [what they may say](#privacy).
- `tests/web/unit` cover the pure modules with `node --test`: the key exchange played
  between pages over a message hub, the chat and the cards played the same way (a message's
  echo, its resend after a welcome, a box waiting for a key, duplicates, a refusal, a card on
  a join, on a return from away, and asked for again), sealing and opening a chat and a card
  (refused for another sender, member, room, or session key), the person kept across loads,
  cleaning a message, the kept messages' limits, forgetting, and the line for an absence,
  the choices for others with their defaults and cap, a message's markdown (every inline and
  block construct, nesting, the bare-address rules, refused destinations and the dressed-up
  link, the depth caps, markup as text, the 4,000-unit fence, 2,000 random strings never
  throwing, the slowest inputs timed, the words a preview shows, and Enter inside an open
  code block), what the Chat section makes of a
  message (name lines, the time's words, the preview's cut, and the unread count), the one connection two members share played the same
  way over a stand-in for WebRTC (and whether a page reaches anyone without a relay), the page's one upload measure, weak viewers and the
  moves that rescue theirs, the cryptography, generated passwords, the grid, quality
  stepping and what made it step, the ladder's AV1 and HEVC plans, codec families and their
  names, and what each layer is counted as
  sending, the content look's flat blocks and its verdicts, the forms a viewer whose decoder
  cannot keep up steps through, their per-form waits and climb back, a hidden page not being
  judged while a visible one without focus is, a return trying again only a step-down made out
  of focus (once, no higher than the form it left, and not a form proven too much unless it
  has since held), a page that is not attended never beginning to ask for H.264 (resting
  on the world layer instead, with the H.264 form a proven step needs as its return form,
  climbing from there straight to AV1, and naming no form to a forwarder), a page hidden for
  `AWAY_MS` asking only for its viewers and naming nothing, the grace after a return (and nothing for a watch lowered for its browser),
  when a microphone that is off says it is talked into (talking, steady noise, and what is
  too short or too quiet to count, the grace after turning it off, again after 3 minutes of
  quiet or 5 of sound, never twice in between, and nothing while the page is hidden:
  `muted-talk.test.mjs`),
  the world layer's bits, codecs, and box, when a full layer repeats it, the floor quality
  stepping stops at, the watched clock a failed retry is measured on, "Try again
  now" taking a watch to its top form, what the viewer's badge says of each (`lowered`), the requests a watch makes and the ones a
  share counts and moves its viewers by, when a plan may be layered, the playback timing maths, the relay badge's words, the sharer's "H.264" badge's words for whom it names, whether a watch's own form holds a share to H.264, how full a loudness draws a
  microphone's icon, what names a deployed version and which browsers count as Chromium, and
  Advanced noise cancelling's files against the sizes and hashes the page checks, the
  delay its worklet and worker copy from the model, and its worker, run with the real
  network, keeping a quiet voice the network alone mutes while handing loud sound to it
  untouched. Converters have three files of their own: `codecs.test.mjs` (the rung a picture
  belongs to and what a converter makes of it), `convert.test.mjs` (who offers, whose requests
  a converter answers, the wide reports and the request's codec bits, and a conversion from
  its first viewer to its last, with a stand-in for the browser's encoder), and
  `cover.test.mjs`, which plays whole rooms through `room-sim.mjs`: a simulator that runs the
  real planning (`balance`, `planCover`, `route`) over made-up viewers that join, leave, fall
  behind, and turn the saver on, a second at a time, and counts moves, codec changes, and
  viewers left without a picture. Within a second it keeps to what real pages do: everyone without
  a source asks at once, on the same reports, those the sharer holds are answered again four times
  a second, the last of several just taken reports a round after the others, a slow upload is known
  only once a newcomer has been there for a second (`checks` in `screens-sim.mjs`), and a
  conversion runs on for ten seconds after its last viewer. A stream always takes its planned bits
  there, where a real one swings around them. `simulator.test.cjs` holds it to that: it plays two
  rooms in real pages and in the simulator (`simulated.mjs`), and everyone must come to watch
  through the same person in the same codec: friends who leave, and a converter that drops to the
  relay and comes back. The simulated viewers keep up and measure alike, which real pages on a
  busy machine now and then do not, so a play that differs is played again, three times in all. A change to how pages ask, wait, or
  report changes the simulator with it. The rooms of `cover.test.mjs` are ten viewers of two kinds
  settling with no move, the fallback with no converter and the way back, a viewer that needs H.264
  waiting as a share starts and being placed once, a converter leaving, a viewer that left its
  converter asking before the reports say so, HEVC and H.264 viewers of one AV1 share, an HEVC
  share's text phase, and a viewer whose converter goes away for a moment waiting at the sharer for
  `SPARE_MS` and no longer: a converter or its viewer on the relay,
  a converter late by its own measure, one that left or gave up, all with the sharer within
  `MAX_DIRECT`; and a viewer whose page is away giving the room its codec back from a seat,
  under another viewer and on the relay, costing its converter nothing, and going on serving
  as a forwarder or a converter. `gpu.test.mjs` holds
  [how a GPU's work is counted](#whose-gpu-converts), packed into a report, and when moving a
  conversion is worth it, and `gpu-rooms.test.mjs` plays rooms of two and three screens through
  `screens-sim.mjs`: an idle GPU before a sharer's, one conversion each for two idle ones, one
  that joins taking one of two, and, over 40 random rooms each way, how long one GPU encodes two
  streams beside one with none. `convert.test.cjs` has a real sharer's page pass over a viewer who
  shares a screen too for one whose GPU is idle, and tell the other sharer's page so. A viewer is
  away while a test says so (`away`), and its report keeps `OWN_FULL`. Its viewers on the relay ask the worker for a plain codec themselves, unless
  they hold that request (`held`); a converter late by its own measure (`lateOwn`) offers as
  the real `offers` answers for one, so it stops in the tick it turns late unless it converts;
  and a viewer coming back from the relay is its return's probe for its first second
  (`returns`). `seats.test.mjs` plays the [seats](#the-engine-webjsengine)
  through the same simulator, whose viewers can also be late (`weakUntil`), have no room
  (`noRoom`), come back from the relay (`returns`) and be sent there by the sharer: savers
  that asked first giving up their seats to viewers that forward, the swap seat and its bounce,
  a freed seat filled from below only where the tree gets shallower and never on a crept measure, a
  weak seat-holder making way only for a forwarder, a late viewer's one move, which is undone only where the tree gets
  shallower or the room has needed more delay since (`needing` plays the needs), a saver kept to its layer's
  branch, and codecs kept through all of it; and viewers reached only through TURN (`turn`,
  `room.sharerTurn`, with the streams that cross the server counted by `crossing`): one that
  joined first giving up its seat, newcomers going under viewers that cost nothing, rooms where
  the sharer cannot tell planned as before, nobody left on the relay while a costly forwarder
  has room, and a costly forwarder's viewers staying; with unit tests of `swaps` and `route`.
  `turned.test.mjs` tests which reports the sharer keeps without `TAKES` (`heard`) and the
  `TURNED` bit a watch sends.
  A room played second by second hardly ever comes to the rarer rules (two places alike but for
  one thing, a viewer on its way to someone, an upload that just holds one copy more), so each
  of those has a test of its own, in a room written down for one tick of the planner
  (`planned.mjs`: a tree of viewers with what each would report): the planned moves one by one
  (`move-rules.test.mjs`), the order they come in and what the page remembers of whom and for
  how long (`balance-rules.test.mjs`, which also holds the times and limits to the numbers given
  here), who is named to a joiner (`join-rules.test.mjs`) and what a viewer that asks is told
  (`ask-rules.test.mjs`), converters (`cover-rules.test.mjs`), several screens
  (`screens-rules.test.mjs`), and what counts as a short upload, with how the upload check reads
  its answers (`upload-rules.test.mjs`). A ranking is tried with the viewers listed both ways
  round, so one that keeps whichever comes first fails, and a limit at the last moment before it
  holds and the first after. A rule changed on purpose changes its row there.
  `moves.test.mjs` lays rooms out by hand (`layout`) for the calm moves: a lift made only where
  the deepest level can empty, its places dealt so every deepest viewer has one, and a viewer
  not put back where a planned move took it from by a peak move, a lift, or a late cover
  move, a peak move only from someone past their upload, and a rescue that offers a covered viewer
  the sharer's seat. The watch's side (what it takes at each form, a converted layer it falls behind on, the
  badge's facts, a long decoder queue the page's own
  pictures explain, a converter that stopped) is in `slow-decode.test.mjs`. The browser tests
  have no GPU, so `pooled` in `helpers.cjs` gives a page a GPU's way with decoded pictures (a
  decoder that lends out a few and stops until one is closed): a viewer of a 60 a second share
  with it is not taken for slow (`compression.test.cjs`), and a converter with it goes on
  converting while its page shows nothing (`convert.test.cjs`). `sound-clock.test.mjs` holds
  the page to its analyser from the first stream to the last, with a stand-in for the
  `AudioContext`; a clock that runs slow is only ever seen on a real Windows computer.
  `awake.test.mjs` plays a browser's wake locks (given only to a page that is showing, taken
  back when it hides, refused, late), the room's hold on the sound source, and the clock
  stopped on leaving and started by the next join; the headless browser refuses every wake
  lock, so `room.test.cjs` gives the page a stand-in and sees it asked for on joining, again
  when the page is shown, and given back on leaving, with the clock stopped until the next
  room. Whether a system then really stays awake, and sleeps again afterwards, is only ever
  seen on a real computer.
  `capacity.test.mjs` also plays the [early measure](#the-engine-webjsengine) of a new viewer's
  copy, `leave.test.mjs` a forwarder letting a viewer go past what waits on its channel, and
  `return.test.mjs` a way back from the relay tried out of sight. What a narrow home upload does
  to the first seconds of a share is played on a real one by the
  [network tests](#a-real-network), and to friends passing it on only by the queue kit in the
  project's files (`delay/`), which needs root.
  `interrupts.test.mjs` plays [cuts and breaks](#the-engine-webjsengine) at the source and
  the watch: a cut's burst of reports, keyframe asks and pings let go (a malformed report
  or a flood still not), a viewer behind through a cut kept until `SLOW_MS` after its route
  is back, or after it is heard again when it went quiet before the browser noticed, a
  decoder made again in place with a keyframe ask and given up past `BREAKS`;
  `cut-asks.test.mjs` plays what a share and a watch ask around a cut: one relink ticket at a
  time, and a connect wait that stands still while the room is down; and
  `interrupts.test.cjs`, with its own server, plays them in real pages: a decoder failing
  (the same direct watch), an encoder failing twice (the same share, still watched), a
  sharer's relay socket lost (the share, its direct viewer and its decoder, and its relay
  viewer all kept, the new socket taking the relay viewer over), a relink whose ticket the
  relay refuses (the old socket carries on), and a watch asked for while the room is down
  (direct within five seconds of the room coming back, never the relay). Real outages, with
  a person's traffic dropped in the network, are played by the [network tests](#a-real-network).
  `sound-lane.test.mjs` plays the [sound lane](#the-engine-webjsengine): its messages, the
  source sending a viewer's sound only on a lane it spoke on (with the one before it while
  that viewer loses some, and none while the lane is backed up), the viewer taking each sound
  once and in turn, a forwarder holding a sound for the end of a picture in parts, and the
  covering of a gap; `key-ask.test.mjs` a watch on the relay asking it for a keyframe; and
  `recovery.test.cjs`, with its own server, plays both in real pages: a screen's sound on its
  lane, heard, directly and two hops on; a viewer and a sharer from before the lane keeping
  it on the stream's channel; a fifth of a lane lost (`__hywtMediaLaneDrop`), most of it
  brought by the second copies and the rest covered; and a viewer on the relay of a still
  screen back within seconds of losing its place. The relay's asks are played in
  `test_media_relay.py`.
  `pictures.test.mjs` plays the [picture lane](#the-engine-webjsengine): its messages, the
  source switching a viewer to it at a keyframe and back to the channel at the next one, a
  configuration numbered on both channels and taken once, the viewer putting messages back in
  turn and giving a gap up after `HOLE_MS`, and a message given up holding the viewer and those
  under it for a keyframe it asks for; `pictures.test.cjs` plays it in real pages: directly, two
  hops on, a viewer and a sharer from before it, and a fiftieth of a lane lost
  (`__hywtMediaPicsDrop`) costing keyframe asks, not the route. `rise.test.mjs` plays the delay
  measure (a base after two seconds, one late message no queue, the word's hysteresis, a standing
  queue becoming the base) and a source's reading of a viewer's word; `delay.test.cjs` a viewer
  whose stream comes 400 ms later than usual (`__hywtMediaRise`) making the sharer step down
  within seconds, and the word ending with the delay.
  `boost.test.mjs` plays the bits given [past the plan](#the-engine-webjsengine): the climb and
  what holds it back (a relayed viewer, a stepped-down picture, a still one, a measured upload),
  the way back for each kind of trouble, and the longer wait after each; `boost.test.cjs` a
  share of a busy picture climbing to twice its plan in real pages, back at it within seconds of
  a viewer's queue, and never past it with a viewer on the relay.
  `upload-check.test.mjs` plays the [upload check](#the-engine-webjsengine) over a stand-in for a
  network with a queue, a round trip, and lost messages: uplinks of 2 to 10 Mbit/s read within a
  tenth and with a queue under 120 ms, a quick one only found quick, a lost message or a page
  from before it saying nothing, pages taking turns, the second look, the sharers told, and an
  ask held until it is over; `upload-check.test.cjs` plays it in real pages.
  `screens.test.mjs` plays the plan [several screens](#the-engine-webjsengine) share: what the
  pages say and what they make of anything else, whose move goes first, the channel opened,
  closed, and tried again, and, in rooms of two and three screens (`screens-sim.mjs`: one
  `room-sim.mjs` room a screen, the same people in each, every page measuring its one upload over
  all of them with the engine's own code, or with `checks` also checking it beforehand, and a
  viewer on the relay trying the direct route again by `return.js`'s own waits), a short
  upload answered by one move. There a page can be
  from before the exchange (`old`), and every page can hear the others only after it has planned
  (`apart`, the worst timing). `screens-rooms.test.mjs` plays 100 random rooms each way and holds
  the plan to fewer moves than pages that plan alone, and one screen, or two with one older page,
  to exactly the same. `screens.test.cjs` has two real sharers' pages find each other, stop, share
  again, and leave, and one from before it plan alone.
  `report.test.mjs` plays the [connection report](#the-connection-report)'s journal (a freeze
  across a move, none for a still desktop or a hidden page, counts summed over links, a share's
  steps down) and its words; `report.test.cjs` reads the report of a direct viewer, a relay
  viewer, and a sharer in real pages, and the button that copies it.
  `call.test.mjs` plays [voices on call audio](#the-engine-webjsengine) over stand-ins for the
  browser: the transceiver offered and taken up only where both pages can, a voice share
  calling the listener it can and sending it no sound on the stream (and a screen's never
  calling), a listener's CALL 0 bringing the stream back without sending it to the relay, a
  listener let go stopping the sender unless a newer share took it, the listener hearing the
  call through its measure and volume and counting it, going back to the stream after
  `CALL_WAIT_MS`, a call that comes before the sound clock runs waiting for it, and the
  worker's sealing (nothing sent without a key, another voice's key opening nothing, a new key
  waiting its turn, and padding counted as no sound). `key-turn.test.mjs` holds which key a share
  seals with as the room's keys change, and how long a watch opens what comes under one the room
  let go. `call.test.cjs`, with its own server, plays it in real pages: a voice on
  call audio heard, silent when quiet, gone with the microphone and back on the call; a page
  from before it hearing and being heard on the stream either way round; a listener whose
  call opens nothing (its worker kept from the keys) going back to the stream by itself; a
  page whose sound starts 5 s after a voice called it hearing that voice on the call; and people
  leaving costing those who stay nothing of a voice.
- `tests/web/e2e` open several Chromium pages in one room through the real server, with
  Chromium's fake screen and microphone: direct, forwarded and relayed watching, a stream
  between two pages that may only use TURN, through a real coturn running the virtual
  machine's own configuration (`turn_machine.test.cjs`, which also has that coturn say whether it
  takes every line of it), four
  streams between two people on one connection, a viewer cut off from the sharer watching
  through another viewer, a viewer on the relay coming back to the direct route at its first
  try, a viewer whose page never says its hello still being let in (`opening.test.cjs`), who a
  stream comes from as people come and go (`passing.test.cjs`), silence
  costing next to nothing, passwords
  (typed and generated, in fields a browser does not offer to save), sound on and off,
  volume, a microphone's icons filling with how loud it is for its owner and a listener,
  in `noise.test.cjs`
  noise cancelling taking a microphone's hiss out and switching while it is shared (and the
  browser's own standing in where RNNoise does not load), its menu of levels, Advanced
  downloading once when chosen and coming from the browser's store on the next visit,
  moving to Standard where it cannot download or keep up, a room everyone left staying
  open, a page reloading to a newly deployed version between rooms, the
  grid, hiding, self view, the quality changed up and down during a share, the
  share's sound and preview set before a share and remembered, key changes when someone leaves, an owner leaving
  or making someone else the owner or kicking someone (and the question before each), a
  dropped connection resuming, and in `full-screen.test.cjs`
  full screen with its floating panels (by pointer, touch and keyboard), and a page that gives
  Firefox's name being kept from sharing a screen while it still watches and talks. That page is still Chromium underneath, so the tests show what
  the site decides, not that Firefox itself can decode a stream or send a microphone.
  `sounds.test.cjs`, with its own server, covers [Sounds](#sounds): the join sound heard by
  those already in, at its level after the limiter, and not by the one joining; the screen
  sound for the others, not the sharer, nor for a microphone or a screen shared again at
  once; no sound for someone back at once under the same name, nor for a page reloaded back
  into its room (never two places of it in the roster), also after a password typed again
  later than the page's own rule allows; neither sound on a page that switched them off in
  Settings, also after a reload, and both again once it switches them on; and a tab duplicated while in a room joining as
  someone new and leaving the first tab in. `seat-memory.test.mjs` holds the kept place to
  one load and a minute. `chimes.test.mjs` holds
  the two sounds apart and to their fades, and plays the timing rules.
  `mic.test.cjs`, with its own server, covers [Mic off](#mic-off): the note and the red
  button on joining, the microphone held open and sending nothing while off, the toast when
  it is talked into (once, and on that page only), the same capture going out again when
  on, leaving closing it, and a reload turning a microphone that was on back on and leaving
  one that was off closed, as leaving on purpose and a new tab do.
  `chat.test.cjs`, with its own server, covers the chat between people and the same person
  across visits: two people seeing their messages in one order with their own names marked,
  a later joiner seeing nothing earlier, a rename changing every earlier name line on both
  pages, a reload and a return showing the kept messages, the line for the absence, and
  nothing said while away, someone who leaves and returns under another name keeping their
  messages, a room with a password (and a page never handed its keys reading nothing), a
  dropped connection getting what was said while it was down exactly once, and an ended
  room's kept messages going when its link is opened again.
  `chat-choices.test.cjs` covers what one person set for
  another (a microphone's volume, a screen muted and hidden) holding through that other's
  return under another name and into a new room while someone else gets the defaults.
  `chat-text.test.cjs` covers what is written and how it shows: a
  link being a link and markup being text, Shift+Enter and Enter and the box growing to five
  lines, the unread bubble, the title of a hidden tab and the previews, the "New messages"
  button, a preview in full screen and the floating panel staying out while the box has
  focus, markdown shown formatted on every page, a hostile message making only the allowed
  elements and http or https links, pasted markdown going as one message and drawn again
  after a reload, the count under the box and a text past 1,000 characters kept and not
  sent, Enter inside an open code block, a formatted message's preview, and a message refused
  as too fast coming back into the box with the reason.
  `settings-plumbing.test.cjs` drives what Settings calls (a rename reaching the room once
  the server has taken it, one it does not take changing nothing, one lost with the socket
  asked again, the
  devices listed by name, the speakers moved and falling back, a shared microphone moved in
  place, the bandwidth saver letting viewers go), and `settings.test.cjs` the dialog itself:
  opening and closing it every way, a new name reaching the room and the next visit, a name
  the server refuses staying typed with the reason, joining
  straight from a link (and not after Leave, nor with "Always ask" on, nor with another name
  typed in the form, nor looping on a room
  that does not exist, a password room asking for its password), the device lists, the Test
  tone, the saver reaching the watches, and the dialog on a short window. The browser those
  run in gives every page load new device ids, so the one test of a microphone and speakers
  still being the ones used on the next visit runs Chromium itself on a profile folder.
  Firefox's way with speakers is tested in Chromium given its shape (`firefoxSpeakers` in
  `helpers.cjs` takes `AudioContext.setSinkId` away and answers `selectAudioOutput`): the
  sound reaching a chosen speaker through an element and back, a no being forgotten, another
  pick in the browser's prompt being taken, and a later visit asking at its first click.
  No real Firefox runs in these tests; what Firefox itself does was checked by hand
  (Firefox 162 driven by geckodriver, with PulseAudio null sinks to hear which speaker
  sounded) when this was built.
  `compression.test.cjs`, with its own server, covers stronger compression: a busy 720p30
  screen sending half as much in AV1 as in H.264 and switching both ways while shared, a page
  of text hinted as text and then as motion once it turns busy, a viewer that cannot decode
  AV1 (on the relay and direct) turning the share to H.264 for everyone while it watches large
  and back to AV1 after, the sharer told by her badges alone, and by one toast where neither is on
  her screen, a join straight from a link told by the badge alone, and back to AV1 while its page is hidden and to H.264 once it shows, a viewer that cannot keep up stepping to H.264, to half the frame rate
  and to 720p (at a 720p60 choice) with no toast and its badge on the sharer's tile and its
  chip in her people row saying each with the same note (on the H.264 viewer only, never the
  sharer or another viewer), the sharer's own tile badge and people chip naming that viewer as
  one whose computer cannot keep up until the share is back on AV1, the tile note's "Try
  again now" reached by keyboard and the chip note's clicked to go back to AV1 at
  once (a browser that cannot decode AV1 is offered no button), a forwarded viewer that cannot keep up shown the same badge
  once its branch is sent only the small picture, a viewer with its window out of
  focus still stepping down on AV1, but to 720p with the share staying AV1 (no H.264 plan,
  badge, or toast for the sharer), while a hidden one does not step down, focus coming back
  restoring that watch to AV1 at once, a step-down made in focus staying through blur and focus and through hide and
  show with "Try again now" still restoring it, a small tile's picture at 1280x720 for a 720p
  or larger choice and 960x540 for a 540p one, following the choice during a share on
  Chromium's own fake screen (read in the worker and grabbed by the page), a sharer that cannot encode it sharing as before with its
  switch out of use, a browser that may not share a screen having it out of use too, a
  browser whose GPU has an AV1 encoder sharing in AV1 with nothing
  chosen until its switch is turned off, and one without starting off beside the warning,
  its switch turning it on for a screen shared now and staying on for the next visit. This
  Chromium has no HEVC, so two scenes give the sharer's page and worker a stand-in GPU that
  lists HEVC and not AV1 (VP9 under HEVC's name, loaded into the worker through `content.js`)
  and a viewer a decoder for it: a busy screen going out in HEVC with nothing chosen, played as
  sent by a viewer with HEVC and by one with HEVC and no AV1, turning to H.264 with no badge
  while it shows a desktop and back, with Settings and the quality menu saying so; and a viewer
  without HEVC taking the share to H.264 for everyone while it watches large, named in the
  sharer's badge and told on its own, and HEVC again after. Four more give a page Edge's or
  Chrome's brands on Windows and a graphics card that decodes: the lobby's offer of the HEVC
  extensions with its Store link, put away for good; nothing offered to a browser that plays
  HEVC, to Chrome, or to this Chromium as it is; the graphics acceleration notice with its
  address copied; and in a room, the badge note's Store button for Edge and the switch's line
  for a browser with acceleration off, each of them a second viewer of a share already in
  H.264.
  `convert.test.cjs` has one room of three: a viewer that cannot decode AV1 joins a share in
  AV1 and gets H.264 that another viewer's page converts for it (in software there, by the
  seam below) while the share stays AV1 and the sharer's badge names nobody; the converter
  turns the bandwidth saver on and the whole room falls back to H.264 with the viewer named;
  off again, AV1 and the conversion return. In another, the converter drops to the relay: the
  viewer waits at the sharer on the world layer with the waiting note, the share stays AV1
  throughout, and the converter's return brings the conversion back. In a third, everyone is there
  before the share starts: it never leaves AV1, and the viewer that needs H.264 only ever watches
  through the converter.

The tree's reactions to a weak uplink, a slow viewer or a lost route are tested with
stand-ins for the channels and the clock, and the browser tests run on one machine where
nothing is ever slow. Only the [network tests](#a-real-network) put a real network between the
pages, and only one person's.

### What every page is held to

A test asserts what its author thought of, and most of what went wrong for friends was beside
it: a picture that stood still, a voice with holes, on a page nobody was asking about. So
`recorder.cjs` watches every page of every browser test (`person` attaches it), and the test
fails, whatever it was about, where a person would have noticed something:

| Rule | A page fails when |
| --- | --- |
| `start` | a screen or voice took more than 3.5 seconds from when it was wanted to its first picture or sound |
| `freeze` | a picture that was moving stood still for more than 3 seconds, by the page's own [report](#the-connection-report) |
| `unopened` | any piece of a screen or a voice that had begun could not be opened |
| `errors` | the page or a worker wrote an error, threw one, or crashed |
| `files` | the server answered a file with 400 or more |

The limits come from nine rounds of the suite and 360 busy evenings on GitHub's machines, where
the longest stop nobody had planned was 2.6 seconds and the slowest start of a stream whose way
did not fail 2.5. A way that fails costs 4 seconds or 8, so `start` lies below both. A test that
does harm on purpose says so: `person(browser, url, {rough: ['freeze']})` takes one rule off that
one page. The server is held to the same: one that logged an error fails its file (`stop`).
`HYWT_SEEN_OUT=<file>` keeps what every page went through, a line of JSON for each, which is what
to read before changing a limit.

### Busy evenings

`evening.test.cjs` plays what friends do rather than one thing at a time: up to six people in a
room who join, leave, close the tab, reload, share, talk, chat, and hand the room over, often two
or three of them within 300 ms, all through the page's own buttons. What the server says reaches
each page 10 to 150 ms late, each its own, so word of a change comes to them at different moments,
as it does to friends in different towns. Each person does one thing at a time, as with one mouse.
After each such moment everyone still there must see everyone, get every screen and voice again,
and have read every message, and the recorder holds every page to its rules on the way. What
happens comes from the evening's number: every push plays the same four, and `nightly.yml` plays
40 new ones each night. A failure names the evening and what had happened in it, and
`HYWT_EVENING=<number>` plays it again. One that found a problem joins those every push plays.

### A real network

`tests/web/net` puts one person's browser in a home of its own: a Linux network namespace behind
another that is the router (`net.cjs`). The test takes the network away with `iptables`, loses a
share of what passes, or gives the router's way out a queue that drops what does not fit, as a
slow upload does. `cuts.test.cjs` takes a sharer's network away for 8 seconds and a viewer's for
14, and loses three packets in ten of a talker's; `narrow.test.cjs` shares a game on uploads of 3
and 8 Mbit/s. Each limit there lies between what the page did before the change it is about and
what it has done since; both figures are beside it. It takes root, `ip`, `tc`, and `iptables`,
and fails without them.

### Real browsers

`tests/web/browsers` has what a page driven by Playwright's Chromium cannot show.
`firefox.test.cjs` has a friend in the real Firefox join a room where someone already talks and
shares, hear and see them within seconds, talk back, and chat. `hidden.test.cjs` leaves a page
behind another tab for over two minutes, in a browser started without Playwright's switches,
which would keep its timers running: someone who only sits in the room is never marked away,
and a share keeps its pace.

What still takes a real computer, and is only ever checked by hand: a GPU's encoder and decoder
(so HEVC, and a conversion on a GPU), Windows' slow sound clock, a system staying awake, a
screen capture's own rate, and Safari.

Globals that exist only for those tests include `__hywtTest` (the page exposes its room),
`__hywtMediaDirectLimit` and `__hywtMediaForwardLimit` (lower the fan-out so a small room
exercises forwarding), `__hywtMediaNoRoute` (members this page's connections find no
route to), `__hywtMediaTurnOnly` (members reached only through the TURN servers it
names), `__hywtMediaConvert` (`true` lets a page convert with the browser's software
coders, since the test machine has no GPU; `false` keeps it from ever offering), and
`__hywtMediaNoCheck` (a page neither checks its upload nor answers a check, as one from before
the upload check) and `__hywtMediaUplink` (what its checks find, in bits a second).
`turn.test.cjs` uses `__hywtMediaTurnOnly` with a real coturn on the same machine: a watch
through it is marked relayed, and a viewer reached only through it passes the stream to nobody
while the fourth viewer goes under the second or third. Both TURN tests run the coturn release
the virtual machine runs, not Ubuntu's package (`turnServer` in `helpers.cjs`:
`HYWT_TURNSERVER`, or `turnserver` on the PATH, built by
`bash infra/azure-vm/host/setup.sh turn-build <folder>`). Without it they fail and say why,
rather than being skipped where nobody looks; `HYWT_NO_TURN=1` leaves them out on purpose.

Each browser test file starts a server of its own, with the limits the site runs under, and each
person in it comes from an address of their own (`person` in `helpers.cjs` sends the
`X-Forwarded-For` the machine's proxy would), so each has [the allowances of one
visitor](#holding-one-visitor-back), as friends in a room do. When they all came from one
address, a long file spent it: a late page was refused a script and loaded blank, or was refused
its room, and good code failed about every other run. A file whose server refused a page anything
now fails and says what was refused (`stop`), and `visitors.test.cjs` tests both.

### On every push

GitHub runs all of it on each push, on any branch (`.github/workflows/tests.yml`): lint, the
server's and the deploy script's tests and the page's unit tests on one machine, the browser
tests, which time things and need a machine to themselves, dealt out by file over five, each
with the machine's coturn built for the TURN tests, the network tests on another, and Firefox
and the hidden page on the last. A run with a skipped test fails. A
deployment asks GitHub for that run of its commit first, waits for one still going, and stops
unless it passed ([infra/azure-vm](../infra/azure-vm/README.md#deploy)). It also says when the last
night's [evenings](#busy-evenings) went wrong, which stops nothing: what they find may be on the
site already.

## Limits

- **One server, in memory.** A restart or a new deployment ends open rooms; people land on
  the front page and start again. Spreading rooms over several replicas would need shared
  state and is not built.
- **TURN over UDP only.** Two browsers that cannot reach each other directly meet at the
  server's TURN server, and where UDP is blocked altogether they use the relay. Either
  way the stream costs the server bandwidth: a relayed 1080p60 viewer is about 6 Mbit/s,
  within [an allowance](#holding-one-visitor-back). The tree does not yet prefer a direct
  forwarder over a route through TURN.
- **Chromium only for sharing a screen.** Sharing a tab's or screen's sound, and sharing
  from a hidden tab, rely on Chromium features, so only Chromium browsers are allowed to
  share a screen ([above](#browsers-that-cannot-share-a-screen)). Watching and talking in
  Firefox and Safari are allowed but have not been tested in the real browsers.
- **A voice goes to every listener directly.** In a room where everyone talks, every two
  people hold a connection (one, whatever passes between them). Fine for a room of friends,
  not for a conference.
- **Chat has no history for a newcomer.** Someone who joins sees only what is said after;
  nothing is kept on the server beyond 40 seconds for a member whose connection dropped.
  What a page received is kept in that browser as plain text, readable by anyone using that
  browser profile. A room code names a room only while it lives, so a later room given the
  same code would show a page the earlier one's kept messages; codes are drawn from 887
  million and a page keeps six rooms, so this is left alone.
- **An owner trusts a newer key set from any member**, which is how a stand-in hands the
  room back. A misbehaving member could use that to disrupt streams (not to read anything
  they could not already).
