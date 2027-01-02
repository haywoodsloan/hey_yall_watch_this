# Security and privacy

The server is built to know as little as it can and to write down less. Everything shared
in a room is encrypted in the browser, the logs can't hold anyone's data, and each visitor
is held to an allowance so one address can't run up the bill.

## Encryption

Every picture, sound, and chat message is sealed with AES-256-GCM in the sender's browser
and opened only in the other members' browsers (`crypto/keys.js`, `room-keys.js`,
`engine/seal.js`). Forwarders, the relay, and the TURN server pass bytes they can't open.

A voice on [call audio](streaming.md#voices) is sealed packet by packet with the same
keys before the browser sends it. A packet that can't be sealed is dropped, never sent in
the clear. The browser's own DTLS-SRTP is a second layer under that, not the only one.

### Room keys

- **Secrets.** A room holds up to three 32-byte secrets, each with an id. The key for one
  stream is derived from a secret with HKDF and bound to that stream's kind and sharer, so
  bytes replayed onto another stream don't open.
- **Who hands them out.** The room's [owner](protocol.md#the-owner). It makes the first
  secret and sends each joiner a **key box**: the secrets sealed under a key from an ECDH
  exchange (P-256, with a fresh key pair per visit) between owner and joiner, salted with
  `kex` from the [password](protocol.md#passwords). `kex` is never inside a box or any
  other message.
- **When they change.** Whenever someone leaves or is kicked, the owner makes a new secret
  and sends it to everyone who remains. Someone who left can't open what's shared next.
- **A password set, changed, or removed** starts a new list of secrets under the new `kex`.
  Everyone else [types the password](protocol.md#passwords) before they get it.
- **Repair.** A viewer whose keys don't open a stream asks the owner again.

Word of a new key reaches the pages of a room at different moments, which is where the
subtle bugs were. Two rules cover it. A new list of secrets skips both: it's used at once,
and nothing from before it opens.

- **Sharing** switches to a new key 1.5 seconds after it arrives, never at once
  (`keyTurn`). That holds even for a share that starts within those 1.5 seconds: it uses
  the oldest key still in the list, not the newest, which may not have reached everyone.
- **Watching** keeps opening messages under a key that has left the list for 30 more
  seconds (`sealKit(LINGER_MS)`), in case a sharer that lost its connection hasn't heard.

When the owner makes someone else the owner, the secrets stay as they are and no stream
changes its key.

### Chat, cards, and marks

A chat message is sealed under a key derived from the room's current secret and bound to
the room and the sender's member id, so a message replayed under another member's id
doesn't open. It travels over the signaling socket.

A card, which says [who someone is across rooms](#identity-across-rooms), is sealed for
one member at a time. It also carries that member's [status](features.md#status), their
[raised hand](features.md#raised-hand), and which [topic](features.md#topic) they hold. The
topic itself goes in a box of the same kind, with its writer's name, so unlike chat both
reach people who join later. A status's chat note is a chat message, so it leaves a timed
record in each member's browser, which a status sign doesn't.
[Padding](protocol.md#padding-and-pacing) keeps a preset status, a hand, a report, and a
preset note from showing in a box's length.

A card sometimes carries a [report](features.md#reporting-someone): the card for the room's
owner says which member is reported and for which of two reasons, and the owner's card back
says it was heard. None of those fields is signed, as the box itself says who sent it. The
server can't read a report, and a card with one is as long as a card without. It still sees
that a card went to the owner alone and that one came back.

Text is cleaned on the page on the way out and on the way in (`cleanChat`), because the
server can't see it to check it.

A [mark](protocol.md#marks) is sealed like a chat message, under a key of its own derived from
the same secret, so neither opens as the other. Places, colors, and which screen are all
inside the box. Every number in it is checked after it opens.

A member who was away while the room's keys changed asks the owner for the current key when it
resumes, or when boxes don't open. The owner only answers with the keys it has; asking never
makes it change them.

### Polls and pictures

Polls, votes, closes, and pictures travel in [chat boxes](protocol.md#chat-boxes), and the
[catch-up answers](protocol.md#catching-up-on-polls) in card boxes.

| | On screen | In the browsers of people in the room | The server |
| --- | --- | --- | --- |
| The question, the choices, and the counts | Everyone | Yes | Can't read them |
| **Who voted for what** | **Nobody** | **Yes, until about a minute after the poll closes, or, for someone who left first, until the clean-up below** | Can't read it |
| Which member voted, when, and how often | Nobody | Yes, as above | **Can tell**, from each box's sender, time, and length |
| A picture | Whoever presses the cover | Yes, covered or not | Can't read it, but can tell it's a picture and its rough size |

- **Votes aren't shown, but they aren't anonymous.** Each page counts the votes itself, so it
  has to know whose they are. Someone who opens the browser's developer tools, or changes their
  page, can read them. In a small room, the counts alone may tell.
- Every vote is one length, whatever the choice, and so is every catch-up answer. The server
  can tell that someone asked, about how many polls, and who answered.
- The browser keeps polls with the room's messages: the text, the choices, when it started and
  ends, your own vote, and, while it's open there, who voted for what. About a minute after the
  poll closes, the page deletes the others' votes and keeps the counts.
- **If you leave before a poll closes, those votes stay in your browser.** Each time the site
  loads, it goes through every stored room, deletes the others' votes of each poll that closed,
  or whose time ran out, over a minute ago, and deletes rooms last written over seven days ago.
  A poll with no timer that was open when you left keeps its votes until you come back and
  learn that it closed, or until the first time the site opens seven days after you were last
  in the room. **Nothing is deleted while the site stays closed.**
- A covered picture has reached your computer already. The cover hides it from your eyes only.
  Anyone who got a picture can save it, and **Hide** and a reload don't take it back.
- A member with a changed page can vote more than once, or tell someone who returns that a
  poll is over when its creator isn't there to answer. It can't close a poll for anyone who
  stayed. Members are trusted.

### What the encryption promises

- **With a strong password,** the server can't read what's shared from the moment the
  password is set, even if it tampered with the public keys it passes along, because it
  doesn't know `kex`. That holds for everyone who has typed it. Send the password outside
  the room, not in its chat or out loud there.
- **A weak password can be guessed** from what the server sees. **Generate** makes one that
  can't.
- **The page itself is trusted.** A server that also served a changed page could read
  anything.
- **A link copied before the password was set** can't say that the room has one, so a
  server could hide the password from whoever opens it. Send a new invite link.
- **Someone with the password can help the server undo a key change.** With a changed page,
  and a server that held back an earlier key box, they can make the room use an old key again,
  which someone who has since left may still hold.
- **Without a password,** the exchange protects against a server that only watches. A
  server that actively swapped public keys could put itself in the middle and read
  everything. For rooms where that matters, set a password and share it some other way.
- **The server always knows** who is in a room, their names, who shares and when, and how
  much data flows through the relay. From the sizes and times of boxes it can also tell that
  something changed, and about how long a status of your own or a topic is. A topic box is
  unlike a card, so it can tell that a topic was set or passed on, and by whom. An owner's
  Lower makes a card of another length, so it can tell that the owner lowered a hand, and
  whose.
- **Another member can set things wrongly.** Anyone in the room can write any topic and
  name anyone as its writer, or claim their hand has been up longer. A changed page can
  also give its topic the highest revision and writer number there are, which stops others'
  edits for as long as someone holds it.
- **Members are trusted.** Anyone in the room holds its keys and can record what they see.
  The protection is against outsiders, not against the people you invited.

## Identity across rooms

A **person** is an ECDSA P-256 key pair the browser makes once and keeps in `localStorage`
(`crypto/person.js`). The **person ID** is a hash of the public key and is the same in
every room. The private key is worth an anonymous identity and nothing more.

A **card** is how a member proves who it is to another member: the public key and a
signature over the room code, the member id, and that membership's session key. Because
it's bound to all three, a card copied by someone else proves nothing for them.

Cards travel in **card boxes**, sealed between two members under a key from their ECDH
exchange and salted with `kex`, like key boxes (`cards.js`). The server passes them along
unread.

So the server can't follow anyone from room to room. It never receives a person ID, a
person's public key, or a signature in a form it can read. Other members do learn the ID,
and would recognize the same browser in another room. That's what lets their
[volume and mute choices](features.md#the-same-person-across-names-and-rooms) follow a
person.

## What the server knows

| | In memory | In the logs |
| --- | --- | --- |
| Pictures and sound | Never opened. Direct streams don't pass through at all. | Never |
| Chat messages | Never opened. The last ones are held encrypted for 40 seconds for a member that reconnects. | Never |
| Status, raised hand, and topic | Never opened. Passed on as sealed boxes. | Never |
| Marks on screens | Never opened. Passed on as sealed boxes, so only who sent one, when, and how long it is. | Never |
| A person's lasting ID | Never seen. | Never |
| A room's password | Never. Only a SHA-256 of its verifier, while the room exists. | Never |
| Network addresses | Never kept. Only a keyed hash of each, for the limits below. | Never |
| Names, room codes, key boxes, WebRTC descriptions | While the room exists. | Never |
| Feedback | While it's posted to GitHub, [where it's public](features.md#issues-and-feedback). | Never |
| How much is going on | Counts. | Counts |

### Addresses

`visitors.py` turns the address of each connection into a keyed hash at once (an IPv6
address by its /64), and only the hash is kept. The key is random, lives only in the
process's memory, and is new at every start, so a hash can't be turned back into an
address or matched to one later.

On the virtual machine, the firewall counts under a [hash of its own](#the-relay-allowance),
whose key is also random, kept in memory, and new each time the machine starts. The server
makes the same hash to match the two.

Behind a proxy, the visitor's address is the last entry of `X-Forwarded-For`, which the
proxy appends. Anything a client wrote before it is ignored (`HYWT_PROXY_HOPS`).

### Logs

`logs.py` gives the process one log handler that can't hold anyone's data:

- A message from this package is a fixed sentence with only numbers filled in.
- An error is logged as its type and the lines of code it passed through, never its text.
  An exception's message routinely quotes the value that caused it.
- A message from any other library is withheld and replaced by where it came from.
- At most 30 lines are written a minute, so nobody can fill the log by making the server
  complain.

A line looks like this:

```
ERROR: signaling message failed (KeyError at rooms.py:447 in _key < rooms.py:216 in receive)
```

`server/tests/test_privacy.py` enforces it. It runs the real server with every kind of
failure at once while people's data is in flight, and fails if any of it reaches the log.
It also reads the package's source: every log call must pass a literal sentence.

### The host

The rest of the virtual machine is set up to write nothing about a visitor
(`infra/azure-vm/host/setup.sh`). Caddy writes no request or error lines, coturn writes
nothing at all, and Azure collects no flow logs or diagnostics. A test keeps it that way.
See [what's logged](../infra/azure-vm/README.md#whats-logged).

### What the browser keeps

The page stores these in the browser and sends them to nobody:

| Key | Holds | Bound |
| --- | --- | --- |
| `hywt.settings.v1` (`localStorage`) | Settings. | |
| `hywt.theme` (`localStorage`) | The color theme. | One. |
| `hywt.ceiling` (`localStorage`) | The loudness ceiling's step. | One. |
| `hywt.mic-cleanup` (`localStorage`) | [Only send my voice](features.md#only-send-my-voice): on or off, and its strictness. | One. |
| `hywt.comfort` (`localStorage`) | [Sound comfort](features.md#sound-comfort)'s switches, steps, and which sounds they act on. | One. |
| `hywt.focus` (`localStorage`) | [Focus](features.md#focus)'s six switches, each on or off. | One. |
| `hywt.marks` (`localStorage`) | Whether marks are on for screens you share. | One. |
| `hywt.person.v1` (`localStorage`) | This browser's person key pair. | One. |
| `hywt.chat.v1.<CODE>` (`localStorage`) | Messages received in a room, status notes included, as plain text, and [polls](#polls-and-pictures) with your vote. No picture, only that there was one. | 200 messages and 100,000 characters a room, polls included, six rooms, seven days, cleaned as the site loads. |
| `hywt.people.v1` (`localStorage`) | Volume, mute, and hidden choices for other people, the [place](features.md#left-and-right-voices) you chose for a voice, a number from -100 to 100 in tens, a voice's own [cleanup switches](features.md#settings-for-one-friend), and who a TV blocked. | 200 people. A block is the last to go. |
| `hywt.rules.v1` (`localStorage`) | The number of the room rules the person agreed to, which say they must be 18 or older. | One. |
| `hywt.mic` (`sessionStorage`) | The room this tab's microphone is on in. | One. |
| `hywt.seat` (`sessionStorage`) | The place this tab held, for a reload. | One, for a minute. |
| `hywt.status` (`sessionStorage`) | This tab's status in its room, when it isn't Here: a preset, or up to 32 characters you typed. | One. |

The [self-check's](features.md#hear-what-friends-hear) recording is only ever in the page's
memory: it isn't stored or sent.

Anything new kept in the browser needs a bound and a row here.

## Per-visitor limits

The hosting bill grows with the bytes the server sends, so each visitor (everything from
one address) has an allowance for each thing the server does for it (`limits.py`). Someone
using the site normally never meets one. An allowance saves up to a burst and refills
steadily:

| What | Burst | Refill | Past it |
| --- | --- | --- | --- |
| Requests and WebSocket handshakes | 2,000 | 25 a second | `429` |
| The page's files (a `304` is free) | 128 MB | 32 KB a second | `429` |
| Signaling: a message's bytes plus every byte sent on because of it | 4 MB | 8 KB a second | Socket closed |
| Failed joins | 20 | One every 10 seconds | `slow_down` |
| Rooms created | 30 | One every 20 seconds | `slow_down` |
| Renames, owner changes, and kicks | 30 | One every 10 seconds | `too_many_renames`, `owner_too_often`, `kick_too_often` |
| Chat: a message's bytes times its recipients | 1 MB | 4 KB a second | `chat_too_fast` |
| Marks: a message's bytes plus every copy (counted in signaling too) | 1 MB | 1.5 KB a second | `marks_too_fast` |
| Notes of feedback | 5 | One every 12 minutes | `feedback_too_often` |
| Data received through TURN and the relay together | 15 GB | All of it, three days after the first byte | [Not relayed](#the-relay-allowance) |

Feedback also has one allowance for everyone together, 40 notes a day, because each becomes a
public issue that someone has to read.

A visitor also holds at most 6 rooms with people in them, 32 signaling sockets, and 128
relay sockets at once.

How the costs are assigned:

- **Signaling is charged to whoever caused it.** A message the server passes on or
  broadcasts costs its sender every copy, so a room's broadcasts can't be used to multiply
  what someone sends.
- **Relayed streams are charged to whoever receives.** Watching directly and sharing cost
  the server next to nothing and aren't held back.

A few more things worth knowing:

- **What one address can cost.** Spending every allowance around the clock for a month
  draws about 175 GB, roughly $15. Most of it is relayed streams.
- **No server-wide relay cap by default.** `HYWT_RELAY_SERVER_MB_PER_DAY` adds one. Without
  it, the hosting's budget alert is what gives notice of an attack from many addresses.
- **The host's own health check is always answered.** Refusing it would make the host
  restart the server and end every room.
- **This bounds cost, not availability.** A flood from many addresses can still keep one
  small server busy. Someone who keeps at it from one address can be
  [blocked at the network](../infra/azure-vm/README.md#blocking-an-address).
- **Every new thing a visitor can make the server do needs an allowance.**

### The relay allowance

A stream that can't go directly leaves the machine through TURN or through the WebSocket
relay. Both cost the same, so each address has one allowance for the two: 15 GB in three
days, about five hours of 1080p60. The three days start with the first byte, and when they
end the whole allowance is back.

Only the machine's firewall sees what both send, so it does the counting (`quota_rules` in
`infra/azure-vm/host/setup.sh`). It adds up every byte that coturn and Caddy send an address.
Caddy also carries the room's messages, which are a tiny part of it. Once an address is past
its allowance:

- **TURN stops at the firewall,** which drops what coturn sends that address. Only coturn's
  STUN answers still go through, at up to 10 a second, because browsers need them to find a
  direct route.
- **The WebSocket relay stops in the room server.** `hywt-spent.service` lists the addresses
  that are past it, as hashes, every 5 seconds, and the server closes their relayed streams
  and gives them no new ones (`spent.py`).
- **Everything else carries on.** The page keeps trying the direct route, and the person can
  still talk, chat, share, and watch whatever reaches them directly.

A server with no such firewall, such as one on your own computer, counts only what its own
relay sends. That allowance is as large and comes back steadily over three days, and a stream
starts again once 5% is back. The machine's server does the same if the list is ever more than
a minute old.

### TURN passes

TURN passes are an HMAC-SHA1 of the pass's name under the shared secret, which is the only
kind coturn checks. Code scanners flag SHA-1 as weak hashing, but its broken collision
resistance doesn't weaken an HMAC, so the alert is dismissed and not "fixed" into passes
coturn would reject.

## Content-Security-Policy

The server sends `script-src 'self' 'wasm-unsafe-eval'; style-src 'self'` (`static.py`),
and the Static Web App is given the same headers.

- No inline scripts or styles, and no `setAttribute('style')`. Set styles through
  `element.style`.
- Workers and worklets are real files.
- The only WebAssembly is the two noise suppressors and the robot voice, which are files of
  the site like any other. No JavaScript can be made from a string.
