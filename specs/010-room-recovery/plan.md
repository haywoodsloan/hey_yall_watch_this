# Room recovery: implementation plan

Plan for [spec.md](spec.md), checked against `5cdefb9` on `room-recovery`. Groups A, B, and C are built.

## Before you start

This branch is behind `origin/main`, where `release.py` puts each green `main` on the site,
`setup.sh` is largely rewritten, and `hello` also takes `tv` and `no_1440`. Line numbers are
left out for that reason. This plan merges nothing.

## Where the spec is wrong, impossible, or silent

"Plan" is what the tasks below do.

| # | Spec | What the code says | Plan |
| --- | --- | --- | --- |
| 1 | AC33 and the goal: a deployment brings the room back | On `main`, a release waits until no room is open (`release.py`). Only `deploy.py` by hand restarts over open rooms. The spec's base has no `release.py`. | The wait stays. Recovery serves crashes, reboots, and `deploy.py`. |
| 2 | Limits: the refused resume before a ticket isn't a failed join | The server can't know that a ticket will follow a resume. | During the recovery time, no refused resume is counted or gated, for anyone. It tells nothing: `resume_expired` reads the same whether the room exists. Plain joins stay counted, or `not_back_yet` would let codes be guessed. |
| 3 | Ticket rule 3: a stop doesn't raise the count | Today it would. `Transport.close` closes every socket with 1001 before `Rooms.stop`, and 1001 is in `_GOODBYES`, so each member is removed as having left. | `Rooms.stopping()` runs first and turns removals off. |
| 4 | Notice: "the server said it was stopping" | It says nothing. A 1001 close is not proof: the proxy in front closes that way too when it restarts (Caddy's behavior, not checked here). | A new `stopping` message. |
| 5 | Limits | Nothing covers disk writes. A password or join and leave loop would force thousands of `fsync` calls. `CLAUDE.md` wants everything a visitor causes counted. | A `DISK` allowance per visitor. Every write and deletion is `fsync`ed, or a power cut could bring an old count back. When it's spent, the entry is deleted once, as after a failed write, and written again by the server, at most once in 5 seconds a room. So no outdated ticket works, a loop costs at most two disk changes a token besides, and no password change is refused: the page has already changed its keys by then. |
| 6 | Ticket rule 6: after a password change, holders need the new one. Behavior 17: captures stop after 2 minutes, not before | A page in the room has no place to type a password without 012, and retrying a stale `auth` would bring `try_later` on everyone. | An open room that answers the ticket join with `wrong_password`, `password_required`, or `try_later` ends the page at once with that reason. The spec now says so. |
| 7 | Old pages | An unknown refusal such as `not_back_yet` reads as "could not be reached". | Accept. Old pages end their room today too. |
| 8 | AC33: "the deploy's last line" | It's printed by `setup.sh` (`HYWT_OK ... rooms_ended=`), not `deploy.py`. | `/healthz` gets `recoverable`. `rooms_ended` is rooms minus that. The first deployment of this feature still ends rooms. |
| 9 | AC26: reload while the server is down | In the tests the room server serves the page, so it can't reload then. | The test serves `web/` itself, with `hywt-server` set and `HYWT_SITE=0`. |
| 10 | 2 minutes "after it lost the server" | A sleeping computer counts from when it notices. | As written: it joins by code if the room is back. |
| 11 | AC20 and AC21 "the server restarts" | On Windows `child.kill()` is a hard kill, so a graceful stop can't be tested there. | Graceful cases run in Linux. |
| 12 | Behavior 16: a wrong signature | Each try counts as a failed join, so several pages behind one address can spend the allowance without a word. | Accept. AC24 holds: `slow_down` isn't shown. |
| 13 | "With the new password rules" | 012 is not on this branch. | AC29 to AC32 are deferred. The spec holds the integration notes. |

## Design

### Server

New `server/hywt/tickets.py`, with no knowledge of sockets:

| Part | Does |
| --- | --- |
| `Store(folder)` | Reads `secret` (32 bytes) and one file per open room, named by its label and holding its count. Probes that it can write. Folder 0700, files 0600. Writes a temporary file, `fsync`, `os.replace`, then `fsync` of the folder (skipped on Windows). `write` and `drop` return False only when trying again may help, so never without a folder. `leftover` and `tidy` are for entries that couldn't be deleted. No folder, unreadable, or unwritable: tickets are off. |
| `sign` and `read` | A ticket is `base64url(payload).base64url(HMAC-SHA256)`. The payload is compact JSON of a fixed list: code, label, count, member number, chosen, public key, password check (or `""`). `read` re-encodes and compares, so one spelling is valid. Signatures are compared with `hmac.compare_digest`. |
| `check(label, auth_digest)` | `HMAC(secret, "pw" + label + auth_digest)`. The two HMAC uses have different prefixes. |

Changes in `rooms.py`:

| Item | Detail |
| --- | --- |
| New state | `boot` (random), `ends` (start + 120 s), `ended` (the end-of-recovery step has run), `at_start` (labels and counts read once), `taken[label]`, `wrong[label]`. `taken` gets every place given since the start, by ticket or by join. |
| Room | Adds `label`, `count`, and `check`. A restored room has `check` and no `auth_digest`: a password is tested with `check(label, sha256(auth))`. The first good one also fills `auth_digest`. |
| Restore | Checks in order: signature, the join's code equals the ticket's (else `bad_ticket`, counted), recovery time, label in `at_start`, count equal, place not taken, and, where the open room's password differs from the ticket's `check`, the failed-join gate and then a right `auth`. The room takes the ticket's code, label, count, `check`, and `chosen`. `next_id` is the largest of Unix seconds (a new injectable `wall` clock), the ticket's number plus 1, and the chosen owner's plus 1, and rises again for higher tickets. |
| Same code, other label | The ticket gives nothing. The join is a plain one, so the right password gets in under a new number. |
| Retake | Same number and same public key, while the place is held: closes the old socket and asks no password. |
| Other public key | Needs the password, gets a new number, and spends the old place. |
| Count | Raised once for each leave or kick (`_remove`), real password change (`_set_password`), and hand-over (`_set_owner`). It's written before anyone is told, and then `ticket` goes to everyone present. A kick goes: write the count, send `KICKED`, remove (which doesn't raise it again), then send the new tickets. |
| `stopping()` | Sends `stopping`. From then on `receive` ignores every message, and removals and count changes are off. |
| End of recovery, in `tick` | Restored rooms get count + 1 and new tickets. A `chosen` who is no longer a member is forgotten. Entries with no open room are dropped. Then `ended` is set. |
| Empty rooms | Kept until the later of `ends` and last leave + 30 s. `_end_an_empty_room` also drops the entry and takes the label out of `at_start`, so no ticket opens it again (a failed write doesn't). A room joined empty with no entry gets a new label before the welcome. |
| Restored room | Its creator is the first returner. It skips `max_rooms` per person and `NEW_ROOMS`. On a full server it ends an empty room, or refuses with `server_full` and the page tries again. |
| Failed write | Unlink that room's file, which works on a full disk, log one fixed sentence, retry from `tick` every few seconds, and send new tickets on success. |
| `needs_ticking` | Also true until `ended` is set, even with nobody connected, and while a write is waiting. |

Also: `config.py` reads `HYWT_ROOMS_DIR` (default empty, which turns tickets off). `app.py` builds
the `Store`. `transport.py` calls `rooms.stopping()` before `server.close`, and adds `recoverable`
to `/healthz`. With tickets off, an unknown code is `room_not_found`, never `not_back_yet`.

`limits.py` adds `DISK` (burst 60, 1 a second), one for each entry made or raised, counted
against the visitor who caused the change. `Member` keeps that visitor, for a removal made from
`tick`. Deleting an entry costs nothing, since making it did. What the server does by itself
isn't counted: the end of the recovery time, and writing an entry again.

### Page

| File | Change |
| --- | --- |
| `net/signaling.js` | Keeps `ticket` and `boot`. Sends `ticket` only when a refusal's `boot` differs from the one it knew, so it never sends the key to an old server. Past 35 s it never resumes: with a ticket it first sends a join of version 0, whose refusal says the `boot` and isn't counted. Any refusal from another `boot` ends `resuming`, and a hello never has both `resume` and `ticket`. After the first welcome, retry and connect timeouts run from `tick`: a lost connection is tried at least every 4 s, and a hanging one is dropped after 4 s. Before it they stay on `setTimeout`, since `main.js` ticks a room only once `join` resolves. Ends at 120 s after the loss, once a try under way then has ended. A computer that slept past that tries once more. |
| `net/signaling.js`, refusals | `bad_ticket`: put the ticket away and join by code every 10 s, as a page that has no ticket does. After a first welcome, and once a refusal's `boot` differs from it: `not_back_yet`, `room_not_found`, `server_full`, and `slow_down` (which may answer a ticket too, and is tried again after 10 s) are tried again until the 2 minutes are up. Before a first welcome, or with the same `boot`, they end it as today. `wrong_password`, `password_required`, `try_later` to a ticket join: stop with that reason. At 2 minutes the reason is `not_restored` if a refusal came with another `boot`, else `unreachable`. |
| `room.js` | A welcome with `restored: true` takes a third path: keep chat (no gap line), cards, keys, captures, and choices per person. Clear marks. Share the captures again. Keep the old members as `awaited`: not listed, no "left", no `memberLeft`, and no sound or "joined" when they return. Drop `awaited` when the recovery time ends (`welcome.recovery`). As a resume does, set `rosterAt` to `HANDOVER_MS` from now and put members it didn't know into `joinedPending`. Only then does the owner rotate the secret, once (`leftPending`). A page that isn't the owner sends `key_request` once `rosterAt` has passed, right after `syncKeys` has set the new owner, not at the welcome. Until the recovery time ends, every page also sends one whenever the owner changes: the owner may return just after a page asked the stand-in, whose answer then no longer counts. |
| `room-keys.js`, `room.js` | While the room has no password, join boxes also go under the last two passwords' `kex` a page knew, so a page back with its old one learns from a member, never from the server, that the password is gone. Until then it's in `doubt`: it asks the owner every 2 s, can't set a password, and leaves after 10 s with `password_gone`. |
| `streams.js` | Drop the old streams and keep each watcher's level, mute, and hidden choice. |
| `seat-memory.js`, `room.js` | `hywt.seat` also holds `ticket` and `boot`. The 60 s freshness stays. A `protocol_version` close calls `keepSeat` too, since no `leave` runs before that reload. |
| `ui/room-view.js`, `index.html`, `style.css` | A `role="status"` notice at the top of the stage, shown for at least 3 s. |
| `ui/lobby.js`, `main.js` | The failure words with **Create a new room** highlighted and focused. `hywt.notice` stores a reason code, so it survives a version reload. |
| `room.js`, for the screens | `room.restarting` is true from `stopping` or a new `boot` until the room is back. `netState` deletes the room's chat on `not_restored`, as on `room_not_found`. |
| `net/protocol.js` | `ERROR_TEXT` lines for `not_back_yet` and `bad_ticket`, and any mirrored constants. Group B adds them, since the drift test needs them with the server's. |

A reload joins plainly first, because it holds a `boot` but can't tell whether the server changed.
A refusal with another `boot` then makes it send the ticket. A room with no password that is
already back lets it in on the first try, and the old place lapses when the recovery time ends.

## Protocol

No `VERSION` change: every field is additive, and a page ignores a type it doesn't know.

| Direction | Change |
| --- | --- |
| Server to page | `welcome` adds `boot`, `ticket` (when tickets are on and the count is on the disk, so a page without one in its welcome waits for the `ticket` message), `restored` (true for a place brought back by ticket), and `recovery` (milliseconds left of the recovery time). |
| Server to page | Every fatal `error` adds `boot`. |
| Server to page | New `{"type": "ticket", "ticket": ...}` and `{"type": "stopping"}`. |
| Page to server | `join` takes an optional `ticket`, at most 1024 characters, beside `auth` and `replaces`, never beside `resume`. |
| Refusals | `not_back_yet`: no room under that code during the recovery time (counted, as `room_not_found` is). `bad_ticket`: wrong signature, or a server without tickets, which can't tell (counted). |

A join with a ticket:

| Ticket | Result |
| --- | --- |
| Good | The place, with `restored`. The others hear `member_joined` with `back`. |
| Good, from another page key | A new number, with the password if there is one. `restored` is false. |
| Genuine but outdated, late, place spent, or another label | A plain join with `auth` into the open room, through the failed-join gate where it reaches the password check. With no open room, `not_back_yet` or `room_not_found`, not counted. |
| Forged, changed, or sent with another code | `bad_ticket`, counted. The signature is checked before the failed-join gate. |

Add the new reasons to `JOIN_ERRORS`, and new constants shared with the page to `MIRRORED` in
`test_protocol_drift.py`.

## Privacy and limits

- The folder holds the secret and `{label: count}` only. Labels are random.
- Log lines are fixed sentences with numbers. No ticket, label, secret, or `boot`.
- The password check needs the secret, so a ticket can't be used to guess a password offline.
- Wrong passwords count per label, before and after the room is back.
- Not counted as failed joins: good tickets, and the `not_back_yet` or `room_not_found` that answers a genuine one. A wrong password always counts, ticket or not, and a join that reaches the password check passes the failed-join gate first. Each try still counts against requests and signaling.
- `ticket` messages are server output of at most 16 per count change. The change itself already
  counts against signaling.

## Hosting

In `setup.sh`, all safe to repeat:

- `unit()` adds `StateDirectory=hywt-rooms` and `StateDirectoryMode=0700`. systemd makes
  `/var/lib/hywt-rooms` for `hywt`, also with `ProtectSystem=strict`. `/var/lib/hywt` stays root's.
- `room_environment()` adds `HYWT_ROOMS_DIR=/var/lib/hywt-rooms`.
- `room_server` reads `recoverable` with `rooms` before the restart.
- The changed unit restarts the room server once. A rollback to an older release ignores both settings.
- `/healthz` has `recovering`, 1 while rooms may still come back. `quiet()` waits for it to be 0, and the release's wait for no open room stays (row 1).

`deploy.py` needs no change: `bundle()` already takes every `server/hywt/**/*.py`.

## Task groups

Build the groups in order, each with a fresh agent, one at a time. Each group commits its work,
updates `status.md`, and gets a review by a fresh Opus agent before the next one starts.

| Group | Model | Tasks | Done when |
| --- | --- | --- | --- |
| A: tickets and the secret on disk | Opus | 1, 2 | `test_tickets.py`, all of `pytest`, and `ruff` pass, also in Linux for the file modes. |
| B: server join, resume, and ownership | Opus | 3 to 7 | All of `pytest` and `ruff` pass, also in Linux (the infra tests skip on Windows). The existing browser tests still pass. |
| C: page resume and room keys | Opus | 8 to 10 | `npm run test:unit`, `npm run lint`, and the existing browser tests pass. |
| D: screens, browser tests, and docs | Sonnet | 11 to 13 | `restart.test.cjs`, `evening.test.cjs`, and every other suite pass. |

Group D doesn't change the code of groups A to C. A bug it finds there goes to a fresh Opus
agent. Criteria that need a browser (such as AC20 and AC21) are first proven in group D; until
then group C's unit tests cover them.

## Tasks

Each one: write the named tests, see them fail, make them pass, run `pytest`, `ruff`, and
`npm run lint`, and commit.

| # | Task | Files | Tests first (AC) |
| --- | --- | --- | --- |
| 1 | Sign and read tickets. | `tickets.py`, `server/tests/test_tickets.py` | 3, 19 |
| 2 | The folder store, secret life, and failures. | same, `config.py` | 13 (no folder), 14, 17 |
| 3 | `boot`, tickets on welcome and resume, labels, counts, `ticket` messages. | `rooms.py`, `app.py`, `protocol.py`, `test_rooms.py` | 4 (counts), 7 (same password), 11 |
| 4 | Restore: the first ticket opens the room, later ones join. The new refusals, their `ERROR_TEXT` lines, and any `MIRRORED` constants. | `rooms.py`, `protocol.py`, `web/js/net/protocol.js`, `test_rooms.py`, `test_protocol_drift.py` | 1, 2, 3, 5, 6, 15, and the drift test |
| 5 | Passwords, outdated tickets, and limits. | same, `limits.py` | 7, 8, 10, 12 |
| 6 | Stop, end of recovery, empty rooms, and failed writes. | `rooms.py`, `transport.py`, `test_transport.py` | 9, 13, 16 (through `Transport`, with nobody connected), 18 |
| 7 | Unit, environment, and `recoverable`. | `setup.sh`, `infra/tests/test_vm_deploy.py` | 33 (the text of the unit and line) |
| 8 | Signaling: tickets, refusals, and retries on the tick. | `signaling.js`, `tests/web/unit/signaling.test.mjs` | 11, 16, 22 (hidden), 23 |
| 9 | Seat memory with the ticket, also at a `protocol_version` close. | `seat-memory.js`, `room.js`, `seat-memory.test.mjs` | 26, and the protocol version edge case |
| 10 | The restored welcome, `room.restarting`, and the `not_restored` chat deletion. Unit cases: a stand-in back first, a newcomer joins, the owner returns last, and all three hold the same secret; a stand-in is back and has rotated, a second old member returns before the owner, holds the new secret after its handover wait, and still does once the owner is back; the owner returns just after a member asked the stand-in, whose answer is then dropped; `restarting`; the deletion, and that `unreachable` keeps the chat. | `room.js`, `streams.js`, new `tests/web/unit/restore.test.mjs` | 20, 21 |
| 11 | Draw the notice (from `room.restarting`) and the failure screen. | `ui/`, `main.js`, `index.html`, `style.css` | 27, 23 |
| 12 | Browser tests, with `restart()` and `kill()` in `helpers.cjs`. | new `tests/web/e2e/restart.test.cjs` | 20 to 27 |
| 13 | The evening moment, the docs, and `CLAUDE.md`. | `evening.test.cjs`, `docs/`, `CLAUDE.md` | 28 |

## Tests by acceptance criterion

| AC | Test | Runs on |
| --- | --- | --- |
| 1, 2, 4 to 8, 10 to 12, 15 | `test_rooms.py`, with a fake clock and one folder across two `Rooms` | Windows or Linux |
| 16 | `test_transport.py`, through `Transport` with nobody connected | either |
| 3, 19 | `test_tickets.py` | either |
| 9 (graceful stop) | `test_transport.py`, through `Transport.close` | either |
| 13 | `test_tickets.py`. The unreadable folder needs POSIX and not root. | Linux |
| 14 | `test_tickets.py`. The mode bits need POSIX. | Linux |
| 17 | `test_tickets.py` | either |
| 18 | `test_privacy.py`, with a failing disk | either |
| 20, 21 | `restart.test.cjs`, graceful stop | Linux |
| 22 | `restart.test.cjs`, killed, one page hidden | either |
| 23, 24 | `restart.test.cjs`, with the page's clock moved (`page.clock`) | either |
| 25, 27 | `restart.test.cjs` | either |
| 26 | `restart.test.cjs`, page served apart from the room server | either |
| 28 | `evening.test.cjs` | Linux (graceful) |
| 29 to 32 | Deferred: needs 012 | |
| 33 | `test_vm_deploy.py` checks the script's text. The real check is a manual deployment and reboot with a room open, only when the owner asks. | Linux (bash), then the VM |

CI (Ubuntu) fails on any skipped test, so the POSIX tests must run there. They skip only on
Windows, as `needs_bash` does.

### Run the Linux tests on this computer

Copy the repo into the container. The Windows `.venv` and `node_modules` don't work there.

```sh
# Server and infra tests, not as root
docker run --rm -v "$PWD:/src:ro" python:3.12 bash -c '
  useradd -m t && cp -r /src /home/t/app && rm -rf /home/t/app/.venv /home/t/app/node_modules &&
  chown -R t /home/t/app && su t -c "cd ~/app && python -m venv .venv &&
  .venv/bin/pip install -q -r server/requirements.txt && .venv/bin/pip install -q -r server/requirements-dev.txt && .venv/bin/python -m pytest"'

# Browser tests without TURN
docker run --rm --ipc=host -v "$PWD:/src:ro" mcr.microsoft.com/playwright:v1.65.2-noble bash -c '
  apt-get update -q && apt-get install -yq python3-venv && cp -r /src /app && cd /app &&
  rm -rf .venv node_modules && python3 -m venv .venv &&
  .venv/bin/pip install -q -r server/requirements.txt && .venv/bin/pip install -q -r server/requirements-dev.txt && npm ci && HYWT_NO_TURN=1 npm run test:e2e'
```

The image matches Playwright 1.65.2 in `package-lock.json`. The browser command is not yet tried. The
TURN tests run in CI.

## Docs

| File | Change |
| --- | --- |
| `docs/protocol.md` | "Staying connected": restart and tickets. "The owner": restored choice. "Reloading": the ticket. The message table. |
| `docs/security.md` | "What the server knows": the folder. "What the browser keeps": the `hywt.seat` row. "Per-visitor limits": refused resumes in the recovery time, and `DISK`. The threat table's lasting points. |
| `docs/architecture.md` | The restart sentence and the "One server, in memory" limit. `tickets.py` in the code map. |
| `docs/features.md` | "After a deployment": the notice, the failure screen. |
| `docs/testing.md` | `restart.test.cjs`. |
| `infra/azure-vm/README.md` | The folder, the secret and how to replace it, and what a deployment does to rooms. |
| `README.md` | `HYWT_ROOMS_DIR` in Configuration. |
| `CLAUDE.md` | The traps below. |

New rules for `CLAUDE.md`:

- Call `rooms.stopping()` before any socket closes, or every member counts as having left.
- A change count is on the disk before anyone is told of the change.
- `needs_ticking` stays true until the end-of-recovery step has run.
- One file per room, so an outdated entry can be removed from a full disk.
- A lost page retries from `tick`. Only the first join may use `setTimeout`.
