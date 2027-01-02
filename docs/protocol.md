# Server and protocol

The server (`server/hywt`) is one Python process on one port. It answers four things:

| Path | What it is |
| --- | --- |
| `/ws` | Signaling: a WebSocket that carries JSON messages. |
| `/media` | The relay: a WebSocket that carries binary media for viewers who can't connect directly. |
| `/healthz` | Counts only: rooms, whether rooms may still come back after a restart, people, sockets, bytes relayed, and how often each limit refused someone. |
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
- After 35 seconds the page joins afresh instead, because a refused resume is a failed join.
  If it has a [ticket](#after-a-server-restart), it first sends `join {v: 0}`. The server
  refuses that with `protocol_version` and its `boot` ID, and doesn't count it, so the page
  learns whether the server restarted.
- The server sends nothing to a member that's away. So that a resuming member doesn't miss
  chat, a room keeps its last messages, still encrypted, for 40 seconds: at most 128
  messages and 256 KB. A member that resumes gets them after its welcome, each marked
  `again`, and drops any it already has. A member that joins fresh gets none.

### After a server restart

Rooms are in memory, but each member can bring theirs back. A ticket (`tickets.py`) is a
note the server signs, and the server keeps its secret and each open room's change count in
a folder (`HYWT_ROOMS_DIR`). Without one, there are no tickets and a restart ends rooms.

- Every welcome carries the server's `boot` ID. The welcome, or a later `ticket` message,
  gives the member a ticket: the code, the room's random label, the change count, the member's number, the chosen
  owner, the page's public key, and a check for the password that can't be tested without
  the secret.
- The change count goes up when someone leaves or is kicked, when the password changes, and
  when the room is handed on. It's on the disk before anyone hears of the change, and then
  everyone gets a new ticket. The server's own stop doesn't raise it: it says `stopping`, and
  from then on nobody counts as having left.
- A page uses its ticket only when a refusal carries another `boot` than the one it knew. It
  tries at least every 4 seconds, on the upkeep tick, for 2 minutes after it lost the server.
- For the first 2 minutes after a start (`RECOVERY_MS`), the first good ticket opens the room
  with its code, password, and chosen owner, and the others join it, each with the number it
  had. The welcome says `restored`. A ticket counts only with the count the room had at the
  start, and takes its place once. The same ticket from the same page key can retake it while
  it's held.
- A ticket from another page key, as after a reload, doesn't stand for the password, and the
  page gets a new number. An outdated ticket is a plain join once the room is open.
- When the time ends, each restored room's count goes up once more, and rooms nobody brought
  back are forgotten.
- A page that wasn't in the room can't bring it back. During the recovery time it reads
  `not_back_yet`.

Pages keep the room's secrets and choices, and the owner's page rotates the secret once, so
someone kicked just before the restart can't open what follows. A page told that the room has
no password now keeps its password key until the owner, or whoever stood in for an owner who
is back, [says it's gone](security.md#encryption). Until then it hands out no keys, and it
leaves with `password_gone` if that takes more than 10 seconds.

### The owner

One member owns the room. The owner sets the password and hands out the
[encryption keys](security.md#encryption).

- The owner is the present member with the lowest id, usually whoever created the room,
  until the owner makes someone else the owner with `set_owner`.
- While a chosen owner's connection is down, the present member with the lowest id stands
  in, and the owner gets the room back on return. A stand-in can hand the room on for good.
- When a chosen owner leaves, reloads, or stays away past the grace, the choice is
  forgotten and the lowest id owns the room again.
- A [restart](#after-a-server-restart) keeps the choice. A chosen owner who isn't back when
  the recovery time ends is forgotten.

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
with it, so it never takes the first tab's place. The page's ticket is saved with it, so a
reload while the server is down can still bring the room back, with the password typed again.

## Signaling (`/ws`)

Messages are JSON objects with a `type`. The protocol version is `VERSION` in
`protocol.py`. A page that offers another version is told to reload.

### From the page

| Message | Meaning |
| --- | --- |
| `create {v, name, pub, no_av1?, no_hevc?}` | Start a room. `pub` is the member's ECDH public key. `no_av1: true` and `no_hevc: true` say this browser can't decode that codec. They're only ever `true`, and they show in the member's roster entry. |
| `join {v, room, name, pub, auth?, resume?, replaces?, ticket?, …}` | Join a room. `auth` proves the password, `resume` takes a held place back, `replaces` names the place a reloaded page held, and `ticket` (never beside `resume`) brings a place back after a [restart](#after-a-server-restart). |
| `leave` | Leave for good. |
| `ping` | Keep-alive. |
| `rename {name}` | Take another display name. |
| `set_password {auth \| null}` | Owner only: set, change, or remove the password. |
| `set_owner {to}` | Owner only: make another present member the owner. |
| `kick {to}` | Owner only: kick another present member. |
| `key {to, box}`, `key_request` | An encrypted key box for one member, and a member asking the owner for one. |
| `chat {box}` | An encrypted [chat box](#chat-boxes) for the room: base64url, at most 32,768 characters. |
| `card {to, box}` | An encrypted [card or topic box](#cards-and-the-topic) for one member: base64url, at most 1024 characters. |
| `mark {box, to?}` | An encrypted [mark box](#marks) for everyone else present, or for one member: base64url, at most 2048 characters. |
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
| `try` | Sharer only | Asks a viewer on TURN to see whether it reaches the member in `friend` directly. |
| `reached` | Viewer, to the sharer only | Says it reaches the member in `friend` directly. |
| `behind` | Viewer, to the sharer only | Says the viewer's computer can't keep up and it's asking for H.264. Sent every 4 seconds while that lasts. |

### From the server

| Message | Meaning |
| --- | --- |
| `welcome` | The roster, the streams being shared, STUN servers, a TURN pass where there is one, a resume token, and flags for what this server supports (`replaces`, `set_owner`, `kick`, `marks`, `pictures`). It always has `boot`, `restored`, and `recovery` (milliseconds left of the recovery time, 0 outside it), and `ticket` where the server gives tickets. |
| `member_joined`, `member_left`, `member_away`, `member_renamed` | Roster changes. `member_joined` carries `back: true` for a reload. `member_left` carries `kicked: true` and `by` for a kick. `member_renamed` goes to the sender too. |
| `room` | The owner and whether the room is locked, with `given: true` when the owner handed the room on. |
| `stream` | Someone started or stopped sharing. |
| `chat` | A message, sent to everyone present including the sender, so every page shows the same order. One sent again after a resume has `again: true`. |
| `key`, `key_request`, `card` | Passed to one member, with who sent it. |
| `mark` | A box for marks, with who sent it. Never sent back to its sender, and never held for a resume. A `to` that names nobody present is dropped. |
| `error` | A refusal, with a code. A fatal one carries `boot`. |
| `ticket` | The member's new [ticket](#after-a-server-restart). |
| `stopping` | The server is about to restart. |

Refusals leave everything as it was:

| For | Codes |
| --- | --- |
| A join or create | `protocol_version`, `invalid_join`, `room_not_found`, `room_full`, `server_full`, `password_required`, `wrong_password`, `try_later`, `resume_expired`, `slow_down`, `not_back_yet`, `bad_ticket` |
| A rename | `invalid_name`, `too_many_renames` |
| A change of owner | `not_owner`, `owner_away`, `owner_too_often` |
| A kick | `not_owner`, `kick_away`, `kick_too_often` |
| A chat message or card | `chat_too_fast`, `invalid_message` |
| A mark | `marks_too_fast`, `invalid_message` |

A new refusal for a join or a rename needs its words in `ERROR_TEXT` on the page.

## Chat boxes

A `chat` box is sealed for the room. Its plaintext is one of these. The page takes a box over
8,192 characters (`MAX_TEXT_BOX_LENGTH`) only if it opens to a picture.

| Box | Holds |
| --- | --- |
| Message | `{id, text, note?, pad?}` |
| Poll | `{id, text, poll: {question, choices, others, ms?}}`. `text` is "Poll: " and the question, for a page from before polls. |
| Vote | `{id, vote: {poll, n, choice}, pad}` |
| Close | `{id, close: <poll id>}` |
| Picture | `[1][id, 12 bytes][type: 1 WebP, 2 JPEG][width u16 LE][height u16 LE][red][green][blue][file]` |

- A JSON box starts with `{`, so the first byte `1` can't be mistaken. An older page ignores
  a picture, and votes and closes, which have no `text`.
- `n` is 1 to 2147483647 and rises with each vote a person casts in a poll. The highest
  counts, and with equal ones the `choice` that sorts first. A vote sent again changes nothing.
- A poll sent again after a resume takes its own person's vote only as if it had started when
  the server was last heard.
- A page numbers every box as it arrives, before it opens it. Votes, added choices, and
  closes count by that number, whenever they open, since a box under a key the page lacks
  waits up to 15 seconds while later ones open. A poll closed while an earlier box waits says
  "Closing…", and its result once that box has opened or its wait is over.
- Every vote is one length (`pad.js`).
- A page walks a picture's bytes without decoding them, and takes only a WebP or JPEG of
  exactly one frame, whose every declared size is the header's, at most 800 pixels a side.
- The page keeps one picture's copies under 240,000 bytes, so that four fit `CHAT_BURST` at
  once and `CHAT_PER_SECOND` brings one back within a minute.
- The server takes the longer boxes where its welcome says `pictures`. With an older one, a
  pasted picture does nothing, and a replay is told by its time (`REPLAY_MS`).

## Catching up on polls

After a welcome, a page may have missed a vote or a close (`poll-sync.js`). It asks about its
newest three polls in `askPolls`, a list of ids, in the [cards](#cards-and-the-topic) it sends
everyone, and, for 10 seconds, in the cards it sends a member that hasn't answered, at most
every 3 seconds. A member that was away at the welcome is asked once when back.

An answer is a card box of its own, one for each poll: `{poll: {id, n, choice?, at?, closed},
pad}`, all one length. It holds the answerer's own vote, with that choice's place, and whether
the poll closed. A page answers a member every 2 seconds, and after three, once a minute.

- A page takes an answer only from a member it asked, about a poll it asked about, inside the
  10 seconds. The creator's word on `closed` counts alone; without it, anyone's does.
- Until the creator says a poll is open or the 10 seconds end, its votes aren't sent.
- In a room much larger than the default 16, a resume on a slow connection can pass the 256
  messages the server queues for one socket (`MAX_QUEUED_SIGNALS`), which then drops.

## Cards and the topic

What a page says about itself travels in [card boxes](security.md#identity-across-rooms)
between two members (`cards.js`). The server can't read them. A box is one of two kinds.

| Box | Holds |
| --- | --- |
| Card | `{pub, sig, want?, wantTopic?, askPolls?, status?, hand?, mark?, lower?, pad}` |
| Topic | `{status?, topic: {rev, by, name, text}, pad?}` |

A card with `pub` is its sender's whole state: a field that's absent is off.

- `status` is a code from `status.js`, or `custom:` and the person's own message.
- `hand: {n, ms}` says which raise this is and how long it's been up. A receiver keeps the
  first start it works out for a raise. `lower: n` is the owner lowering raise `n`, and only
  the owner's counts. A page that gets one for another raise answers with its card.
- `mark: [rev, by]` says which topic the sender holds. The higher `rev` wins, then the
  higher `by`, so every page agrees. A removed topic is one with empty `text`.
- A topic box repeats `status`, so a page from before the topic, which reads it as a card,
  keeps the status.

### Asking

A page sends its card to everyone when it joins or resumes, and to a member who joins or
comes back from away. A member whose card is missing, or whose box didn't open, is asked
with `want`, every 3 seconds, up to 3 times. A page that sees a newer `mark` than its own
waits a second, then asks one holder with `wantTopic`, then the next every 3 seconds, up to 3
times. A page answers one member at most once every 2 seconds.

### Padding and pacing

The server sees how long each box is, so `pad`, a run of zeros, makes every preset status
and hand state the same length (`pad.js`). A status of your own isn't padded. A page sends
at most 32 card and topic boxes a second, and at most one of each kind waits for each
member, sealed when it goes, so it says the newest state.

## Marks

Points and lines on shared screens travel in mark boxes, [sealed like chat](security.md#chat-cards-and-marks)
(`marks.js`). A box opens to `{n, top, k, ...}`: `n` rises with every box its sender sends, so
a replayed one is dropped, `top` is the highest member id the sender has known, so a box from
before you joined is dropped, and `k` is its kind. `s` is the sharer's id.

| `k` | Fields | Says |
| --- | --- | --- |
| `point` | `s, c, m, clears, u, v` | A point at `u`, `v`, shares of the picture from 0 to 65535. |
| `line` | `s, c, m, clears, keep, at, p, end` | Points of line `m` from index `at`: `p` is base64url of little-endian 16-bit pairs, and `end` is `open`, `done`, or `more` (the next line goes on from this one). |
| `clear` | `s, upto` | The sender removed its marks on that screen up to number `upto`. |
| `screen` | `on, clears` | The sharer's word on its own screen: whether marks are on, and how often all were cleared. |
| `ask` | | Asks for what others have. |
| `state` | `c, screens: [[s, cleared, drawing]]` | The sender's color, and what it cleared and is drawing. |

`c` is one of 16 colors. A screen takes marks once its sharer has said they're on, and a mark
counts only under the `clears` its screen has now.

**Sending** (`marks-send.js`). A page counts the server's charge itself and sends no more than
16 boxes, 5 of them lines and 5 points, a second. After a refusal it sends what it sent in the
last 2 seconds again. Clears and the screen's state go first, then new marks, then lines told
again. While a line waits to be told again, new ones take at most 3 of the 5.

**Catching up** (`marks-sync.js`). Nothing is stored on the server. A page that joins, or
resumes, asks, and others answer with their kept lines and the lines they're drawing. A page
that resumes also sends its own, and first asks the owner for the room's key, in case it
changed meanwhile. A box under a key the page doesn't hold waits for it, as chat does, and
makes the page ask for the key.

## Passwords

The password never leaves the browser. The page stretches it with PBKDF2-SHA256 (200,000
rounds, salted with the room code) and derives two independent values with HKDF:

- `auth`, a verifier. The server stores only its SHA-256 and compares it on each join.
  After ten wrong tries in a minute, the room refuses more tries until the minute is up.
- `kex`, which the server never sees. It salts the key exchange, so a server that doesn't
  know the password can't read the room's keys.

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
