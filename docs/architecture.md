# Architecture

Hey Y'all Watch This is a static page and one small server. The page does all the media
work: it captures, encodes, encrypts, sends, receives, decodes, and plays. The server keeps
the rooms, introduces browsers to each other, and relays a stream only when two browsers
can't connect any other way.

```
   sharer's browser                                  viewer's browser
  ┌────────────────────┐   WebRTC data channels    ┌────────────────────┐
  │ capture → encode   │ ════════════════════════▶ │ decrypt → decode   │
  │ (WebCodecs worker) │   (direct, or through a   │ → canvas, speakers │
  │ → encrypt          │    viewer that forwards)  │                    │
  └─────────┬──────────┘                           └─────────▲──────────┘
            │  wss://…/media  (last resort: the relay)       │
            └──────────────────▶ ┌────────┐ ─────────────────┘
               wss://…/ws        │ server │    wss://…/ws
            ◀──── signaling ───▶ │ (hywt) │ ◀──── signaling ───▶
                                 └────────┘
```

This page is the overview. Each area has a guide of its own:

| Guide | Covers |
| --- | --- |
| [Features](features.md) | What the page does, feature by feature. |
| [Server and protocol](protocol.md) | Rooms, signaling messages, and the relay's wire format. |
| [Streaming](streaming.md) | Encoding, playback, sync, connections, and recovery. |
| [Balancing](balancing.md) | The viewer tree: who watches through whom, and when someone moves. |
| [Codecs](codecs.md) | AV1 and HEVC, what viewers fall back to, and converters. |
| [Security and privacy](security.md) | Encryption, what the server knows, logs, and limits. |
| [Testing](testing.md) | The test suites and how to run them. |
| [Hosting](../infra/azure-vm/README.md) | The Azure deployment. |

## How a stream travels

1. **Capture and encode.** The sharer's page hands the captured screen to a worker, which
   encodes it with WebCodecs into two layers: a small one (720p30 at most) that is always
   available, and a full one at the chosen quality that is only encoded while someone's
   tile is big enough to need it. Sound is encoded as Opus.
2. **Encrypt.** Every message is sealed with AES-256-GCM under a key only the room's
   members hold.
3. **Send.** A viewer takes the stream by the best route it can get, in this order:
   directly from the sharer, from another viewer that passes it on, through the site's TURN
   server, or through the server's WebSocket relay.
4. **Play.** The viewer decrypts, decodes, and draws each picture when the sound clock says
   it's due, so picture and sound stay together and everyone watching a screen sees it at
   the same moment.

Viewers that pass a stream on form a tree under the sharer. The sharer's page plans that
tree: it places newcomers, measures uploads, and moves viewers when a connection weakens.
Voices are small, so they skip the tree and go straight from each talker to each listener.

## Design rules

These hold everywhere. Most were learned the hard way, and several are the owner's
decisions. Change one only on purpose.

- **The server can't read anything shared.** Pictures, sound, chat, and who someone is
  across rooms are all encrypted in the browser. The server never adds a field that would
  carry any of that in the clear.
- **Logs hold nobody's data.** A log line is a fixed sentence with numbers filled in:
  never an address, name, room code, or error text. Nothing on the host logs visitors
  either.
- **Direct is better.** The relay and TURN cost the server bandwidth and add delay, so
  nobody stays on the relay for good: a viewer there keeps trying the direct route for as
  long as the share lasts.
- **Live first.** A viewer that falls behind jumps to what's live. Nothing it missed is
  replayed.
- **A move must buy something.** Changing a viewer's source interrupts its picture, so the
  planner moves someone only when the room gets measurably better for it.
- **Nobody's CPU works for someone else's picture.** A viewer that re-encodes a stream for
  others does it on its GPU or not at all.
- **Old pages keep working.** A room can hold pages from different deployments. New
  messages are sent only to a page that advertised the capability, because a source sends
  a viewer that says something unknown to the relay.
- **A setting that's off changes nothing.** With stronger compression off, a share's
  encoder settings and every byte it sends are exactly what they were before the feature
  existed. The same goes for one shared screen versus the multi-screen planner.
- **Hidden tabs keep working.** A sharer is usually looking at another window, and
  browsers throttle a hidden page's timers. Anything that must keep running goes on the
  upkeep tick, which a worker drives, and never on `setInterval`.
- **Nothing to buy.** The site never points anyone at something that costs money.
- **One server.** Rooms live in memory. There's no database and no second machine.

## Code map

### Server (`server/hywt`)

Python on the `websockets` library: one process, one port.

| Module | Role |
| --- | --- |
| `transport.py` | The listener: static files, the `/ws`, `/media`, and `/feedback` WebSockets, and `/healthz`. |
| `rooms.py` | Rooms, members, the owner, passwords, resuming after a dropped socket, and passing chat along. |
| `media_signal.py` | Which members may ask which for a stream. |
| `peer_signal.py` | The WebRTC handshake between two members. |
| `media_relay.py` | The relay: tickets, the two video layers, the keyframe cache, and slow viewers. |
| `protocol.py` | Constants, validators, and JSON framing. The page mirrors these. |
| `static.py` | The page's files, served from memory with a strict Content-Security-Policy. |
| `turn.py` | Day passes to the TURN server. |
| `visitors.py`, `limits.py` | Who a connection belongs to (as a keyed hash, never an address) and what one visitor may use. |
| `spent.py` | Who the machine's firewall says has had their allowance of relayed data. |
| `feedback.py` | Posts feedback from the page as issues on GitHub. |
| `logs.py` | The one log handler. |
| `config.py`, `app.py` | Settings and the entry point. |

### Page (`web/js`)

Plain ES modules, loaded as written, except the theme script (`theme.js`), a classic script
that runs before the stylesheet. The Content-Security-Policy allows no inline script or
style, which is why it, workers, and audio worklets are separate files.

| Module | Role |
| --- | --- |
| `main.js` | The lobby, then the room. Runs the 50 ms upkeep tick and the draw loop. |
| `room.js` | One membership of one room: signaling, the roster, keys, captures, and streams. |
| `streams.js` | One share link per capture and one watch link per stream someone else shares. |
| `net/` | The signaling socket (`signaling.js`) and the protocol constants (`protocol.js`). |
| `crypto/`, `room-keys.js` | Key exchange, the room's secrets, generated passwords, and the person key. |
| `capture.js`, `devices.js` | The screen picker, the microphone, and the device lists. |
| `chat.js`, `chat-store.js`, `cards.js`, `person-prefs.js`, `status.js` | Chat, its local history, who is who, what this person set for others, and statuses. |
| `marks.js`, `marks-board.js`, `marks-send.js`, `marks-sync.js` | Points and lines on shared screens: sealing and opening them, what's on each screen, what gets sent, and catching up. |
| `polls.js`, `poll-sync.js` | A poll's rules, and catching up on the polls a page may have missed. |
| `chat-picture-file.js`, `chat-picture.js` | A pasted picture's bytes and the walk through a received one, and the copy that is sent. |
| `status-note.js`, `hand.js`, `topic.js`, `pad.js` | When a status posts a chat note, the raised hand, the topic line, and the padding of sealed boxes. |
| `auto-quality.js`, `return.js` | Stepping a share's quality down and back, and returning from the relay. |
| `settings.js` | What's remembered in `localStorage`, except what has a key of its own (the theme, chat, and others' volumes). |
| `theme.js` | The color theme: read, applied, and kept. |
| `ceiling.js` | The loudness ceiling this person chose. |
| `duck.js` | When a friend's talking turns shared screens down. |
| `comfort.js` | Sound comfort's choices: kept, read, and handed to the engine. |
| `focus.js`, `name-match.js` | Focus's choices and whether the page keeps still, and whether a chat message names you. |
| `mic-cleanup.js`, `self-check.js` | Your own microphone's switches, and recording what it sends to play it back. |
| `voice-cleanup.js` | Friends' own cleanup switches, and whose voices get noise cancelling. |
| `voice-places.js` | Where each friend's voice sits between left and right. |
| `awake.js`, `version.js`, `chimes.js`, `muted-talk.js`, `report.js`, `feedback.js` | Small features: staying awake, reloading after a deployment, sounds, the muted-talk warning, the connection report, and feedback. |
| `popout.html` | The empty page a popped-out screen's tile moves into. It has no script of its own. |
| `ui/` | The lobby, the stage and its tiles (with zoom, marks, pop-outs, the rest timer, and the chips' rules), the people panel, the speaker queue (`hand-queue.js`), the topic line (`topic-bar.js`), chat (with slash commands, pasted code, reading aloud, polls, and pictures), settings and the theme picker (`theme-picker.js`), and full screen. |
| `ui/robot/` | The robot voice, made in a worker. |
| `tv.js`, `ui/tv-view.js`, `ui/spatial.js` | The page on a TV, for a remote. The app around it is in `tv/android`. |
| `engine/` | The streaming engine, below. |

### Engine (`web/js/engine`)

`index.js` is the engine's public face and `state.js` holds what the modules share.

| Area | Modules |
| --- | --- |
| Sharing | `share.js`, `encoder.worker.js`, `tap.worklet.js`, `ladder.js`, `quality.js`, `content.js`, `last-picture.js`, `boost.js` |
| Sound comfort | `comfort.js`, `comfort.worklet.js` |
| Your own microphone | `mic-chain.js`, `record.worklet.js` |
| Watching | `watch.js`, `audio.js`, `ceiling.worklet.js`, `sync.js`, `timing.js`, `rise.js` |
| Connections | `peers.js`, `lane.js`, `pictures.js`, `call.js`, `call.worker.js`, `upload-check.js` |
| The viewer tree | `direct.js`, `joins.js`, `capacity.js`, `seats.js`, `rescue.js`, `screens.js` |
| Converting | `convert.js`, `cover.js`, `codecs.js`, `gpu.js` |
| Streaming sticks | `reach.js`, `size.js` |
| Encryption | `seal.js` |
| Loading worklets | `worklet.js` |
| Noise cancelling | `denoise.js`, `denoise.worklet.js`, `deepfilter.js`, `deepfilter.worker.js`, `deepfilter-stages.js`, `deepfilter.worklet.js` |

Three files are large and central: `direct.js` (direct links, reports, and the planner's
tick), `watch.js` (decoding and playback), and `encoder.worker.js` (the share's encoder).

## Hosting

The site needs a server, so GitHub Pages alone can't host it. It runs in two parts:

- **The page** is on an Azure Static Web App, which serves `web/` as is. The deployment
  writes the server's address into its copy of the page (`<meta name="hywt-server">`, read
  by `config.js`) and gives the Static Web App the same security headers the server sends
  (`SECURITY_HEADERS` in `static.py`).
- **The server** is one small virtual machine: the room server behind Caddy, which holds
  the HTTPS certificate, and a TURN server (coturn). TURN is why it's a virtual machine and
  not a container platform: TURN runs over UDP, and container ingress passes only HTTP.

The server can also serve the page itself (`HYWT_SITE=1`, the default). That's how it runs
on a developer's computer and in the tests.

Because rooms live in memory, restarting the server ends every open room. A deployment
restarts it only when the server's code changed, and both that and the restarts security
updates need wait until no room is open. GitHub deploys each commit on `main` once its tests
pass. The [hosting guide](../infra/azure-vm/README.md) has the
details.

## Glossary

The code and these docs use a few terms of their own.

| Term | Meaning |
| --- | --- |
| Share, watch | The two kinds of link. A share sends a capture. A watch receives one stream. |
| Stream | One person's screen or microphone. It's named by who shares it and its kind, `screen` or `mic`. |
| World layer | The small video layer, 720p30 at most, that every viewer can always get. The name comes from the game the engine was ported from. |
| Full layer | The video layer at the sharer's chosen quality. |
| Rung | One of the eight qualities on the ladder, from 540p30 to 1440p60. |
| Plan | The encoder configuration the worker picked for a layer: codec, size, frame rate, and bitrate. |
| Strong codec | AV1 or HEVC. A plain codec is one every browser decodes, which here means H.264. |
| Form | How a viewer takes the full layer: as sent, in another codec, at half the frame rate, or not at all. |
| Source | Whoever a viewer gets a stream from: the sharer, a forwarder, or the relay. |
| Forwarder | A viewer that passes the encrypted stream on to other viewers. |
| Leaf | A viewer that forwards to nobody. |
| Seat | One of the sharer's own places for direct viewers: three, with a fourth as a last resort. |
| Converter | A viewer whose GPU re-encodes the stream in another codec for the viewers under it. |
| Lane | An extra data channel beside a stream's main one: one for sound, one for pictures. |
| Relay | The server's WebSocket fallback at `/media`. Not the same as TURN. |
| Report | What a viewer tells its source every second: its health, its upload, and what it can do. |
| Planned move | A change of source that the sharer's page decides on, as opposed to one a viewer makes because its source went away. |
| Upkeep tick | The 50 ms tick, driven by a worker, that runs everything that must survive a hidden tab. |
| Member, person | A member is one visit to one room. A person is a browser's lasting identity across rooms. |

## Known limits

- **One server, in memory.** A restart ends open rooms, and people land on the front page.
  Spreading rooms over several servers would need shared state and isn't built.
- **TURN over UDP only.** Where UDP is blocked altogether, a stream uses the WebSocket
  relay. Either way a relayed 1080p60 viewer costs the server about 6 Mbit/s, within that
  visitor's [allowance](security.md#per-visitor-limits).
- **Only Chromium can share a screen.** Capturing a tab's or screen's sound, and sharing
  from a hidden tab, rely on Chromium. Safari is allowed to watch and talk but hasn't been
  tested.
- **Voices are a full mesh.** Every talker connects to every listener. That's fine for a
  room of friends and wrong for a conference.
- **Chat has no history for a newcomer.** The server keeps nothing beyond 40 seconds for
  a member whose connection dropped. A page keeps what it received in that browser's own
  storage, as plain text.
- **An owner accepts a newer key set from any member.** That's how a stand-in hands the
  room back. A misbehaving member could use it to disrupt streams, but not to read
  anything they couldn't already.

## Where the code came from

The streaming engine and the relay are ports of the media code in Untitled Friends Game, a
private project. None of the game's UI came across. The engine was split into ES modules
and draws to a canvas instead of a game texture, the quality ladder and auto-quality were
rewritten in JavaScript, and streams are named by sharer and kind instead of by venue.
Rooms with passwords and an owner, the key exchange, the per-visitor limits, and the
private logs were written for this site.
