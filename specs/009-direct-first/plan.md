# Direct first: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## Where the spec is wrong or short

Checked against the code. The plan follows the right-hand column.

| Spec says | The code | Plan |
| --- | --- | --- |
| "They aren't on TURN themselves" is today's TURN rule. | `heard` (`direct.js`) drops `TAKES` only where the viewer is on TURN and its own source isn't. A TURN viewer under a TURN source keeps `TAKES`. | The friend's own route is checked (`onTurn`, below). |
| Waits are kept for a member who resumes, and forgotten when one leaves. | `link.here` leaves out members who are away (`room.js`), so it can't tell the two apart. | Waits are forgotten from `Streams.memberLeft`, never from `link.here`. |
| **[net]** tests run as the others do. | AC 25 needs a move, so it needs coturn. The network job in `tests.yml` doesn't build it, and `turnServer` fails without it. | The job builds coturn as the browser job does. |
| A friend whose direct route is lost after a move has failed. | The sharer can't tell a lost route from a friend that let the viewer go (bandwidth saver, short upload). | Any departure from the friend that the sharer didn't order counts. |
| "This badge goes away when it finds one." | With the sharer's mic also on TURN, the row's icon stays for the mic. | The line shows wherever `screen` is among the kinds, as written. The row's note is then slightly untrue. |
| A failed try costs one handshake and maybe an idle TURN connection. | A connection that never forms also blocks the pair for 15 to 60 seconds (`BLOCK_MS`, `peers.js`), voice included. | Accepted. The docs say it. |
| The move "only ever takes viewers off the sharer". | It also moves deeper viewers, whose source is a forwarder. | Read as "never puts a viewer on the sharer". |

AC 22 is hard to set up, since nobody is put under a TURN viewer except as a last resort.
Task 13 says how.

## Files

| File | Change |
| --- | --- |
| `server/hywt/protocol.py` | `try` and `reached` join `MEDIA_SIGNALS`. |
| `server/hywt/media_signal.py` | Their `friend` key and their direction rules. |
| `web/js/engine/friend.js` | New: the sharer's choice, waits, and veto, and the viewer's test. |
| `web/js/engine/direct.js` | Calls `friend.js` from `balance`, `issue`, `serve`, `reattach`, `orphan`, and `watchDirect`. |
| `web/js/engine/peers.js` | `route(id)`: a fresh look at one connection, saved in `seen`. |
| `web/js/engine/index.js` | `tryFriend(id, sharer, friend)` and `memberLeft(id, member)`. |
| `web/js/streams.js` | `try` to the watch, `friend` in payloads, `memberLeft`, `via`, and `relayed` during a move. |
| `web/js/room.js` | `signal` adds `friend`. |
| `web/js/ui/relay-help.js` | The screen's last line. |
| `web/js/ui/tiles.js`, `ui/room-view.js` | The **Via** note. |
| `web/css/app.css` | `.tile-via`, the name's width beside it, and its forced-colors border. |
| `.github/workflows/tests.yml` | coturn in the network job. |
| `tests/` | Below. |

## Design

`friend.js` and `direct.js` import each other, so each reads the other's exports only inside
functions, as `seats.js` does.

### Who is on TURN

`onTurn(node)`: a direct viewer by the sharer's own look (`relayed(node.id) === true`), a
deeper one by its report (`node.more & TURNED`).

`link.friends` holds:

| Field | Holds |
| --- | --- |
| `since` | By viewer: when it was first seen on TURN, and its source then. Reset when either changes. |
| `waits` | By `viewer:friend`: `{until, step}`. |
| `trying` | `null`, or `{viewer, friend, parent, at, reached, held}`. |
| `under` | By viewer: `{friend, at, tried}`, for each planned move that put it under someone. |

### Who can help

`able(room, node, friend)` is true when all of these hold. Each has a row in
`friend-rules.test.mjs`.

- `friend` isn't `node`, its source, or in `subtree(node, nodes).inside`.
- `friend.flags & TAKES`, and not `friend.more & GUESS`.
- `!friend.shaky`.
- `!(anyDirect() && onTurn(friend))`.
- `friend.children + pendingAt(…) < FAN_OUT`.
- `holds(friend.upload, (load + 1) * bits[carries])`, and where the branch starts carrying the
  full layer, `holds(uploadFor(link), sharer + bits[1] - bits[0])`, as in `rescueMove`.
- `friend.level + height <= MAX_DEPTH`.
- Not `room.veto(node, friend)` (`cover.veto`), and not `crowds(room, friend)`.
- Where `node.able`, neither `friend` nor anyone above it is `open` (`cover.model`).

The viewer must be on TURN for `TURN_MS` (15,000), reported for `SETTLE_MS`, `movable`
(`DIRECT_MOVE` for a direct viewer, else `MOVABLE`), and not in `moved`.

Viewers are taken longest on TURN first, then by id. Friends are ranked by levels after the
move, then `(load + 1) / rated(upload)`, then the order last named.

### The try

1. `balance` takes `friendTry(room)` after `undoMove` and before `layerMove`, in the `waits`
   chain, so the 5-second gap and `agreed` cover it.
2. A chosen try isn't passed to `issue` or `noted`. It sets `trying` and sends
   `outgoing(link, viewer, 'try', {friend})`.
3. On the viewer, `Watcher.onSignal` handles `try` before its other branches. It ignores one
   for a voice, a watch that isn't direct and `settled()`, or a friend that is this page, the
   sharer, or `peer`. Otherwise it calls `engine.tryFriend`.
4. The engine also ignores a friend it serves, directly or below. It sets
   `link.test = {friend, sharer, at, asked}` and opens a channel labeled `hywt-try` with
   `peers.open`. Nothing takes that label (`Streams.attach` returns false), so the friend
   closes it at once, which restarts the idle timer at both ends. An older friend does the
   same.
5. `watchDirect` calls `testTick`: once at the start, then every second, `peers.route(friend)`.
   `false` sends `reached {friend}` to `test.sharer` and ends the test. `TEST_MS` (8,000) ends
   it too. Only the first call may create a connection, so a friend who left isn't dialed again.
6. `reattach` and `orphan` clear `link.test`.

A `reached` goes to the sharer even from a forwarded watch, whose `link.sharer` is the
forwarder. That's why the test keeps the sharer's id and `try` doesn't pass through
`direct.js`'s `inbound`.

### The move

- `serve` marks `trying.reached` for a `reached` from `trying.viewer` that names
  `trying.friend`. Any other is ignored.
- `friendMove(room)` sits just before `friendTry`. It returns a move while the try is reached,
  the viewer is on TURN with the same source and not in `moved`, and `able` holds.
- Its `kind` is `'seat'` for a direct viewer, so `noted` keeps it from being promoted back.
- For a viewer that doesn't take the share's codec, it finds the friend among
  `coverPlaces(room, node, sub)` and passes it as `place`, so `issue` calls `begins`.
- `issue` ends `trying` for the viewer it moves, and records `under` for every move with a
  target.

### Failures and waits

The first wait is 60 seconds, then doubles to 480.

| When | Result |
| --- | --- |
| `ANSWER_MS` (10,000) passes, not reached | The pair waits, doubling. |
| It passes, reached, and `able` last held | Only other moves were in the way: 60 seconds, no doubling. |
| It passes, reached, and `able` didn't hold | The pair waits, doubling. |
| `under`: on TURN beneath the friend, `ANSWER_MS` after the move | The pair waits, doubling. |
| `under` and `tried`: no longer beneath the friend, not moved by the sharer, after `ANSWER_MS` | The pair waits, doubling. |
| `under` and `tried`: a planned move takes it off the friend | The pair waits, doubling. |
| Either member leaves | Its waits, `trying`, and `under` go. |

A viewer missing from the reports is judged when it's back.

### Never back onto TURN

`keepOff(room)` is a veto: for a node not `onTurn`, a `null` target whose
`relayed(node.id) === true`, or a friend whose pair is waiting or has failed. `balance` adds it to the rooms
given to `layerMove`, `promoteMove`, `swapMove`, `peakMove`, and `liftMove`, and to the `bars`
and final check of `late`. It isn't part of `light` or `sure`. `swapMove` passes its room to
`rises`, so the promoted forwarder is vetoed too.

With nobody on TURN there are no waits and no `true` routes, so nothing changes (AC 9).

### On screen

- `Watcher.relayed` looks at `movedFrom`, not `peer`, while `moving`, so the badge stays until
  the friend's first message (`orphan` clears).
- `Watcher` sets `turned` when a direct screen watch's `relayed(peer) === true`, and `forget()`
  clears it.
- `Watcher.via` is `peer` when `turned`, forwarded, live, not moving, and
  `relayed(peer) === false`. Else 0.
- `ScreenTile.update(name, via)` takes the friend's name from `room.nameOf`, so a rename
  follows.
- The note is a `<span class="tile-via" data-theme="dark">` after the Relayed badge in
  `.tile-badges`: no `tabIndex`, no `tip`. It fades with the other labels by the existing
  `.idle` rules.
- It uses `--backing` and white text, cuts with an ellipsis, and `.tile-frame.via .tile-name`
  leaves it room, also with `.zoomed` and `.lowered`.

## Protocol

| Signal | Shape | The server passes it when |
| --- | --- | --- |
| `try` | `{sharer, kind, to, friend}` | The sender is `sharer`, and `friend` is a present member other than `sharer` and `to`. |
| `reached` | `{sharer, kind, to, friend}` | `to` is `sharer`, the sender isn't, and `friend` is a present member other than both. |

- `friend` is one member id (`valid_integer`). A missing, extra, or malformed key is
  `invalid_media_signal`.
- A wrong direction or an absent friend is dropped without an answer. Neither signal may pass
  by the forwarder branch (`_linked`), and `try` adds nothing to `_forwarders`.
- Both spend the pair's budget in the existing `sharer in (sender, to)` branch.
- An older server answers `invalid_media_signal`, which `room.js` ignores. An older viewer's
  `inbound` ignores `try`.

## Privacy and limits

- A try can show two watchers each other's public address. The upload check and the tree
  already can. `docs/security.md` says so.
- Nothing is logged or stored.
- No new allowance: `try` and `reached` are media signals, and the connection's handshake is
  peer signals. Both have a per-pair budget and count against the visitor's signaling.
- A sharer has one try at a time for each screen.

## Tasks

Each starts with its test, seen to fail.

| # | Test first | Then | AC |
| --- | --- | --- | --- |
| 1 | `test_rooms.py`: each rule under [Protocol](#protocol), and both budgets. | `protocol.py`, `media_signal.py`. | 16, 17 |
| 2 | `peers.test.mjs`: `route` reads fresh, saves, and makes no connection. | `peers.route`. | 13 |
| 3 | New `friend-try.test.mjs`: the viewer's side over a stand-in for `peers`. | `testTick`, `tryFriend`, and the clears. | 12, 13, 15 |
| 4 | `room-sim.mjs`: pairs that can't reach each other (`apart`, by name, and `'sharer'`), `try` answered a second later, `memberLeft`. The existing tests pass unchanged. | The simulator. | 11 |
| 5 | New `friend-rules.test.mjs` with `planned.mjs`: one row per condition, and the ranking both ways round. | `onTurn`, `able`, `friendTry`, and `balance`'s chain. | 1, 2, 3 |
| 6 | New `friend.test.mjs` on `room-sim.mjs`: the waits, a newcomer, a resume. | Failures, waits, `memberLeft`. | 4, 5 |
| 7 | `friend.test.mjs`: `reached` good, late, wrong, and beside a rescue. A converter's `begins`. | `serve`, `friendMove`, `issue`. | 6, 14 |
| 8 | `friend.test.mjs`: 30 minutes per calm move, and the strict sharer. | `keepOff`. | 7, 8 |
| 9 | New `friend-rooms.test.mjs`: 200 seeds of `screens-sim.mjs`, on against off (`__hywtMediaNoFriend`), one screen. With nobody on TURN, move for move, also with several screens. It prints crossings, moves, depth, delay, and time behind. | The hook, and fixes. | 9, 10 |
| 10 | `relay-help.test.mjs`: screen, mic, both, and no WebRTC. | `relay-help.js`. | 30 |
| 11 | New `via.test.cjs`: state set by overriding `via` on the watcher. Position, 360 pixels, rename, fade, focus, and contrast. | `streams.js`, `room.js`, tiles, CSS. | 26 to 29 |
| 12 | Add `streams.js` cases to `friend-try.test.mjs`: ignored `try`s, and `relayed` while moving. | `onSignal`, payloads, getters. | 12 |
| 13 | New `friend.test.cjs` with its own coturn (port 34781), set up as `turn.test.cjs`. | Fixes. | 18 to 23 |
| 14 | `net/friend.test.cjs`: Jordan in the home, Sam and you outside and TURN-only to each other. `house.cut()` after the move. | The `tests.yml` step. | 25 |
| 15 | The whole suite, `turn*.test.cjs` unchanged. | [Docs](#docs). | 11, 17, 24 |

For AC 22: set `__hywtMediaDirectLimit` to 2. You join (TURN to Sam). Jordan joins with the
bandwidth saver on. Kim joins at once and is put under you, the last resort. Do this inside
`SEAT_MS`, or Kim gets the swap seat. Then turn Jordan's saver off.

## Tests

| AC | Where | Needs |
| --- | --- | --- |
| 1 to 3 | `friend-rules.test.mjs` | Node |
| 4 to 8, 14 | `friend.test.mjs` | Node |
| 9, 10 | `friend-rooms.test.mjs` | Node |
| 11 | Existing suites, `simulator.test.cjs` | Node, Chromium |
| 12, 13, 15 | `friend-try.test.mjs`, `peers.test.mjs` | Node |
| 16, 17 | `server/tests` | Python |
| 18 to 23 | `friend.test.cjs` | **coturn** |
| 24 | `turn.test.cjs`, `turn_machine.test.cjs` | **coturn** |
| 25 | `tests/web/net` | **Linux, root, coturn** |
| 26 to 29 | `via.test.cjs` | Chromium |
| 30 | `relay-help.test.mjs` | Node |

P 1 to P 5 are Sloan's.

### In Docker

Checked on this PC on 2027-01-01 with Docker Desktop 29.10.2: at commit `5323df3`, the 5 TURN
tests (26 s) and the 5 network tests (2 min) passed in the local image `hywt-test:latest`
(Ubuntu 24.04, Node 22.24.0, Python 3.12.3, coturn 4.19.2, Chromium from Playwright 1.65.2).
No Windows coturn is needed.

From Git Bash at the repository's root, with the working tree as it is:

```sh
in=$(mktemp -d)
git ls-files -co --exclude-standard -z | tar --null -T - -cf "$in/src.tar"
MSYS_NO_PATHCONV=1 docker run --rm --privileged -v "$(cygpath -m "$in"):/in:ro" hywt-test bash -c '
  mkdir /tmp/w && cd /tmp/w && tar -xf /in/src.tar
  cp -r /opt/deps/node_modules . && ln -s /opt/venv .venv
  export HYWT_TURNSERVER=/opt/coturn/bin/turnserver
  timeout 600 node --test --test-concurrency=1 tests/web/e2e/turn*.test.cjs tests/web/e2e/friend.test.cjs
  timeout 900 node --test --test-concurrency=1 "tests/web/net/*.test.cjs"'
```

Only the network tests need `--privileged`.

The image isn't built by anything in the repository. If it's gone, or `package-lock.json`,
`server/requirements*.txt`, or `COTURN_VERSION` changed, build it again. This file is read
from the image's history and wasn't built here. It needs `node:22` (local) and
`ubuntu:24.04` (pulled).

```dockerfile
FROM node:22 AS node
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY --from=node /usr/local/ /usr/local/
RUN apt-get update -q && apt-get install -y -q --no-install-recommends python3 python3-venv \
    git make gcc libc6-dev pkg-config ca-certificates libssl-dev libevent-dev libsystemd-dev \
    perl systemd iproute2 iptables procps sudo pulseaudio pulseaudio-utils
WORKDIR /opt/deps
COPY server/requirements.txt server/requirements-dev.txt ./
COPY package.json package-lock.json ./
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install -q -r requirements.txt \
    && /opt/venv/bin/pip install -q -r requirements-dev.txt && npm ci --no-audit --no-fund \
    && npx playwright install --with-deps chromium firefox
COPY infra/azure-vm/host/setup.sh /opt/setup.sh
RUN bash /opt/setup.sh turn-build /opt/coturn
```

The repository's `.dockerignore` is for the server's image and hides these files, so build
from a folder that holds copies of them.

## Docs

| File | Change |
| --- | --- |
| `docs/balancing.md` | The **Friend** row in planned moves, and moving off TURN under [viewers reached through TURN](../../docs/balancing.md#viewers-reached-through-turn). |
| `docs/streaming.md` | Routes: a TURN viewer moves to a friend. |
| `docs/protocol.md` | `try` and `reached`. |
| `docs/security.md` | Who learns whose address. |
| `docs/features.md` | The **Via** note. |
| `docs/architecture.md` | `friend.js` in the code map. |
| `docs/testing.md` | `__hywtMediaNoFriend`, and coturn for the network tests. |
| `CLAUDE.md` | The TURN rule: the friend's own route, and no calm move back onto TURN. |
