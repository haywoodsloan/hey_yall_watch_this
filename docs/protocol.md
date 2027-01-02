# Server and protocol

The server (`server/hywt`) is one Python process on one port. It answers four things:

| Path | What it is |
| --- | --- |
| `/ws` | Signaling: a WebSocket that carries JSON messages. |
| `/media` | The relay: a WebSocket that carries binary media for viewers who can't connect directly. |
| `/healthz` | Counts only: rooms, people, sockets, bytes relayed, and how often each limit refused someone. |
| everything else | The page's files, unless `HYWT_SITE=0`. |

The page keeps its own copy of the protocol's constants in `web/js/net/protocol.js` and
`web/js/engine/state.js`. `server/tests/test_protocol_drift.py` fails when the two sides
differ, so change both together.

## Rooms

- A room has a code of 5 to 12 characters. Generated codes are 6 characters from an
  alphabet with no look-alikes.
- A room holds up to `HYWT_MAX_MEMBERS` people (16 by default) and the server up to
  `HYWT_MAX_ROOMS` rooms (64).
- Each member can share one `screen` and one `mic`. A stream is named by who shares it and
  its kind.
- A room stays open for 30 seconds after its last member leaves (`EMPTY_ROOM_MS`), password
  and all, so a reload or everyone stepping out at once doesn't lose it. Whoever comes back
  first owns it. When the server is full, a new room replaces the one that has been empty
  longest.

### Names

A display name is 1 to 32 characters, with at least one visible character and no space at
either end. `protocol.py` spells out what a name can't contain as three lists of code
points: `NAME_DROPPED` (controls, zero-width characters, direction marks, private-use
characters), `NAME_SPACES` (spaces that aren't the plain one), and `NAME_UNSEEN` (characters
that show nothing by themselves).

The lists are code points and not Unicode classes on purpose. A browser and Python carry
different versions of Unicode's tables, so `\p{...}` and `isprintable` can disagree. The
page mirrors the lists and cleans what's typed (`cleanName`), so a name it sends is always
one the server accepts. `tests/names.json` holds names both sides are tested against.

### Staying connected

- The page pings every 2 seconds, and the server closes a socket that has been silent for
  10. The ping runs on the upkeep tick and not on a page timer, because Chrome runs a
  hidden page's timers as rarely as once a minute.
- A socket that drops without a goodbye keeps its place for 30 seconds (`RESUME_GRACE_MS`).
  The page reconnects with its resume token and carries on with the same member id and
  streams. Meanwhile the others see the member as away.
- After a resume, a page that isn't the owner sends one `key_request`. A page that is
  still the owner sends everyone their key boxes again a second later, and its password
  (`set_password`) 5 seconds after that, in case either was lost with the socket.
- The server sends nothing to a member that's away. So that a resuming member doesn't miss
  chat, a room keeps its last messages, still encrypted, for 40 seconds: at most 64
  messages and 256 KB. A member that resumes gets them after its welcome and drops any it
  already has. A member that joins fresh gets none.

### The owner

One member owns the room. The owner sets the password and hands out the
[encryption keys](security.md#encryption).

- The owner is the present member with the lowest id, usually whoever created the room,
  until the owner makes someone else the owner with `set_owner`.
- While a chosen owner's connection is down, the present member with the lowest id stands
  in, and the owner gets the room back on return. A stand-in can hand the room on for good.
- When a chosen owner leaves, reloads, or stays away past the grace, the choice is
  forgotten and the lowest id owns the room again.
- An owner whose page waits for the [password](#passwords) hands the room with `set_owner`
  to whoever asks it for keys after joining, if it was waiting before the room became its
  own. Never to a TV.

### Kicking

The owner can kick any other member who is present. The server tells that member `kicked`
(a fatal error, so the page won't rejoin by itself), closes the socket with code 4006, and
removes the place at once with nothing held for a resume. Everyone else gets `member_left`
with `kicked: true`, and the owner's page changes the room's keys.

Nothing else keeps a kicked person out. They can join again like anyone, and only a
password they don't know stops them. The server keeps no list of kicked people, by design.

A member whose connection is down can't be kicked. They're either back or gone within the
grace.

### Reloading

A reload makes a new page with new keys, so it joins as a new member. To make it the same
person coming back, the page saves its room code and resume token in `sessionStorage` as it
unloads (`seat-memory.js`), and the next page in that tab names the old place in its join
(`replaces`). The server removes the old place at once and announces the join with
`back: true`, so nobody hears a second join sound.

The saved place lasts one page load and at most a minute. A duplicated tab doesn't start
with it, so it never takes the first tab's place.

## Signaling (`/ws`)

Messages are JSON objects with a `type`. The protocol version is `VERSION` in
`protocol.py`. A page that offers another version is told to reload.

### From the page

| Message | Meaning |
| --- | --- |
| `create {v, name, pub, no_av1?, no_hevc?, no_1440?, tv?}` | Start a room. `pub` is the member's ECDH public key. `no_av1: true` and `no_hevc: true` say this browser can't decode that codec, `no_1440: true` that this [stick](codecs.md#streaming-sticks) plays nothing larger than 1080p, and `tv: true` that this is [a TV](features.md#on-a-tv), which can't run a room. They're only ever `true`, and they show in the member's roster entry. |
| `join {v, room, name, pub, auth?, resume?, replaces?, …}` | Join a room. `auth` proves the password, `resume` takes a held place back, and `replaces` names the place a reloaded page held. |
| `leave` | Leave for good. |
| `ping` | Keep-alive. |
| `rename {name}` | Take another display name. |
| `set_password {auth \| null}` | Owner only: set, change, or remove the password. |
| `set_owner {to}` | Owner only: make another present member the owner. |
| `kick {to}` | Owner only: kick another present member. |
| `key {to, box}`, `key_request` | An encrypted key box for one member, and a member asking the owner for one. |
| `chat {box}` | An encrypted message for the room: base64url, at most 8192 characters. |
| `card {to, box}` | An encrypted card (identity and status) for one member: base64url, at most 1024 characters. |
| `media_ticket {sharer, kind, role}` | Ask for a one-use relay ticket to share or watch a stream. |
| `media_signal {sharer, kind, to, signal, …}` | Stream setup between a viewer and a source. The signals are below. |
| `peer_signal {to, signal, …}` | The WebRTC handshake between two members: `call`, `offer`, `answer`, `candidate`, or `bye`. |

The media signals:

| Signal | From | Meaning |
| --- | --- | --- |
| `ask` | Viewer | Asks a source for the stream. |
| `accept` | Source | Takes the viewer. |
| `forward` | Source | Names up to four members to ask instead. |
| `relay` | Source | Sends the viewer to the relay. |
| `end` | Either | Lets the other go. |
| `behind` | Viewer, to the sharer only | Says the viewer's computer can't keep up and it's asking for H.264. Sent every 4 seconds while that lasts. |

### From the server

| Message | Meaning |
| --- | --- |
| `welcome` | The roster, the streams being shared, STUN servers, a TURN pass where there is one, a resume token, and flags for what this server supports (`replaces`, `set_owner`, `kick`). |
| `member_joined`, `member_left`, `member_away`, `member_renamed` | Roster changes. `member_joined` carries `back: true` for a reload. `member_left` carries `kicked: true` and `by` for a kick. `member_renamed` goes to the sender too. |
| `room` | The owner and whether the room is locked, with `given: true` when the owner handed the room on. |
| `stream` | Someone started or stopped sharing. |
| `chat` | A message, sent to everyone present including the sender, so every page shows the same order. |
| `key`, `key_request`, `card` | Passed to one member, with who sent it. |
| `error` | A refusal, with a code. |

Refusals leave everything as it was:

| For | Codes |
| --- | --- |
| A join or create | `protocol_version`, `invalid_join`, `room_not_found`, `room_full`, `server_full`, `password_required`, `wrong_password`, `try_later`, `resume_expired`, `slow_down` |
| A rename | `invalid_name`, `too_many_renames` |
| A change of owner | `not_owner`, `owner_away`, `owner_too_often` |
| A kick | `not_owner`, `kick_away`, `kick_too_often` |
| A chat message or card | `chat_too_fast`, `invalid_message` |

A new refusal for a join or a rename needs its words in `ERROR_TEXT` on the page.

## Passwords

The password never leaves the browser. The page stretches it with PBKDF2-SHA256 (200,000
rounds, salted with the room code) and derives two independent values with HKDF:

- `auth`, a verifier. The server stores only its SHA-256 and compares it on each join.
  After ten wrong tries in a minute, the room refuses more tries until the minute is up.
- `kex`, which the server never sees. It salts the key exchange, so a server that doesn't
  know the password can't read the room's keys.

An invite link to a room with a password has a dash after the `#` (`#-HYWT22`), which
browsers never send to a server. A page opened on such a link asks for the password before
it connects. Pages that don't know the dash drop it.

What a password does between the pages of a room (`room-keys.js`):

- **A set, change, or removal** by the owner starts a new list of secrets, then sends
  `set_password`. Each key box names the change it belongs to (an `era`), and a page never
  goes back to an era it left, or to an older box from the same sender.
- **Waiting.** A page that can't open the owner's box with its `kex` stops sharing and
  watching until its person types the password. No message takes a password off a page, and
  only a typed one ends a wait. After a removal, that means leaving and joining again.
- **Proof.** A [card](security.md#identity-across-rooms) that opens under the present `kex`
  shows that its sender has the password. A page that waits sends no card.
- **Epochs.** Every box carries its sender's `epoch` and `seen`, the highest epoch the sender
  has taken from the receiver. An owner takes a stand-in's box if `seen` is the owner's present
  epoch, or if the box's epoch is newer than both the owner's own and any taken from that
  sender. A page counts on from no epoch above 2^51, and an owner takes none above 2^52 from
  anyone else, so the count can't be used up.
- **Rekey boxes,** which older pages send, are never opened. The page sends `key_request`
  instead.

## The relay (`/media`)

A relay connection opens with a ticket from signaling, then carries binary messages that
start with a three-byte header: `[version][kind][flags]`. The relay reads nothing past the
header. Bodies are encrypted, so it couldn't read them if it tried.

What it does:

- Forwards a sharer's configuration, video, and sound messages to that stream's viewers.
- Keeps everything since the last keyframe, so a late viewer starts at once.
- Lets a viewer that falls behind skip video, never sound, until its backlog is nearly
  gone and the next keyframe comes. The viewer picks the stream up live.
- Counts what it sends each viewer against that viewer's
  [allowance](security.md#per-visitor-limits).

### Layers

A viewer's one message asks for a layer:

| Request | Layer |
| --- | --- |
| 0 | The world layer. |
| 1 | The full layer as sent. |
| 2 | The full layer, but only in a codec every browser decodes (`LAYER_PLAIN`). |
| 3 | The same, with pictures the viewer may drop (`LAYER_STEPPED`). |

The relay tells the sharer how many viewers ask for each (`KIND_VIEWERS`), and the sharer's
encoder plans around that. See [what viewers get](codecs.md#what-viewers-get).

Two header flags describe what the sharer sends. `FLAG_STRONG` on the full layer's
configuration says its video is AV1 or HEVC. `FLAG_DROPPABLE` marks every message of a
picture that nothing else refers to. A viewer that asked for 2 or 3 is never sent a strong
full layer. Neither flag is part of a body's authenticated data, so an older page still
opens every body.

### Capabilities

The relay's accepted message carries capability bits, so a page knows what it can ask for:
`CAP_FORMS` for requests 2 and 3, and `CAP_KEYS` for keyframe asks.

### Keyframe asks

A viewer can ask for a keyframe (`KIND_KEY_ASK`), the way a WebRTC receiver sends a picture
loss indication. The relay passes the ask to the sharer, whose encoder makes the next
picture of that layer a keyframe.

The relay also asks on its own where a viewer would otherwise wait: when a viewer joins or
moves to a layer whose cache doesn't start at a keyframe, and when a viewer catches up
after skipping. Without this, a viewer of a still desktop could wait half a minute for a
picture. The relay asks at most once a second for each layer (`KEY_ASK_MS`).

### A sharer whose socket drops

If a sharer's relay socket is lost and not closed (no close code, or one other than 1000
and 1001), the relay holds the stream for 15 seconds (`SHARE_HOLD_MS`). Its viewers wait,
and the stream stays listed as shared. The sharer's page opens a new socket with a new
ticket, which takes the audience over. If none comes in time, the stream ends.

So a page that stops a share on purpose must close with 1000 or 1001, or its viewers wait
15 seconds for nothing.
