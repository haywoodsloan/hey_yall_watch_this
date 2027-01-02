# Plan: a password that really keeps the server out

How to build [spec.md](spec.md). "Rule 5" and "test 17" below are the spec's numbers. This
plan only says how. Where it settles something the spec leaves open, the line is marked
**(plan)**.

## What the code does today

| Claim | Where |
| --- | --- |
| Every box carries `kex`, and a page takes it. | `payload()` and `received()` in `room-keys.js` |
| A set or change seals the new `kex` under the old secret (a rekey box). | `repassword()` |
| A welcome that isn't a resume resets the epoch, and takes `kex` from the roster's size. | `begin()`, `Room.welcomed` |
| A returning owner hears nothing about the password again. | `Room.welcomed` only defers `roster` by `HANDOVER_MS` |
| A key that left the list still opens for 30 seconds on watches and calls. | `sealKit(LINGER_MS)` in `watch.js` and `call.worker.js` |
| A sharer already seals with a new list at once. | `keyTurn` and `syncKeys` move at once when the key in use is gone |
| `cleanRoomCode('#-HYWT22')` is already `HYWT22`. | `net/protocol.js` |
| `room.js` imports under Node with a few `document` and `window` stubs. | checked by hand |

## Files

| File | Change |
| --- | --- |
| `web/js/room-keys.js` | Eras, per-sender epochs, waiting, typed password, no `kex` in boxes, no rekey boxes. |
| `web/js/crypto/keys.js` | `boxKind(text)`, and the header comment. `sealBox` keeps rekey boxes, which tests use to play an older page. |
| `web/js/cards.js` | `era` in the card, and proof. |
| `web/js/chat.js` | Send waiting messages again after a new list. |
| `web/js/engine/seal.js`, `index.js`, `call.js`, `call.worker.js` | Drop old keys at once on a new list. |
| `web/js/streams.js` | No watches while waiting, and `repairKeys(now, sharer)`. |
| `web/js/room.js` | Pause and restart shares, typed password, resend after a resume, automatic hand-over, notices, link. |
| `web/js/net/protocol.js` | `linkAsks(text)`. |
| `web/js/ui/password-question.js` (new) | The question, and its words as a pure function. |
| `web/js/ui/room-view.js`, `people.js`, `chat-view.js`, `lobby.js`, `tv-view.js` | Lock, tools, dialog words, owner's line, chat box, dash, TV arrows. |
| `web/js/main.js` | The address follows `room.link`'s hash. |
| `web/index.html`, `web/css/app.css` | Question markup, lobby note, footer words, `.button.needed`. |

`server/` doesn't change.

## Design

### `RoomKeys`

New state:

| Field | Meaning |
| --- | --- |
| `era` | `''`, or 16 random bytes in base64. |
| `left` | Set of eras left (rule 8). |
| `taken` | Sender's public key to the highest epoch taken from it (rule 9). |
| `earlier` | Earlier `kex` values of this visit. |
| `waiting` | `null`, or `{box, mark, removed, someoneLeft, owned}`. `owned` says this page owned the room when the wait began. `box` is `{from, pub, to, room, text}` or `null`. |
| `cut` | Counts new lists, so queued work, kits, and chat know to forget at once. It rises in `begin`, on a new list, and on entering a wait, not for a later box while waiting or for a rotation. |
| `returning` | `{me, until}`, the window after this page becomes owner. |
| `had` | Whether this page ever held secrets (the question's title). |

- `begin` sets `kex` only the first time (rule 10). A later one (a rejoin) empties
  `secrets` and keeps `kex`, `era`, `left`, `taken`, `epoch`, `earlier`, and `waiting`. The
  kept box stores its own `to` and `room`, since a rejoin changes `me`.
- `payload()` is `{epoch, current, keys, era}`. No `kex`, and no `era` field when it's `''`.
- `give(member)` only makes join boxes. The `salt` argument and the oldest-secret box go.
- `repassword(kex, members)` changes state **before** it queues anything, so nothing is
  sealed under an old secret once `set_password` is sent (rule 5). It does nothing when the
  page is ready, isn't waiting, and `kex` is the same (rule 7). A waiting owner always
  starts over. Otherwise: remember the old `kex`, clear the secrets, new era, `cut++`,
  rotate once, then queue the boxes.
- `roster`: a waiting page never rotates. It only notes that someone left. The first secret
  of a page that's alone starts an era. With others there, it keeps the era it has (`''` if
  it was never told one).

**Stale work.** Every queued step (`received`, `give`, `unlock`, and the diagnostic tries)
notes `cut` and `kex` as it starts. After any `await`, it drops its result if either changed,
other than by its own doing (a step that takes a box notes them again before it passes it
on). `begin` raises `cut`, so a rejoin drops what was in flight. `unlock` runs in the queue
after the derivation, and a dropped one tries again with the newest kept box. `Chat.seal` notes
the same two before `sealChat` and sends nothing if either changed. The new list seals the
message again. `Cards` reads `kex` and `era` together, after its last `await` before sealing,
and once for opening, so a proof records the pair that was used.

**A new list.** `onCut` runs synchronously wherever `cut` rises. `engine.dropKeys(cut)` hands
every share, watch, return probe, and call tag an empty list, so nothing is sealed or opened
until the new keys are derived.

`received`, in order. "Counts" is the spec's rule: the sender owned the room when the box
came, or this page did.

1. A rekey box is never opened (rule 3). From the owner, to a page that isn't waiting:
   send one `key_request`.
2. It opens with `this.kex`:
   - A waiting page takes it only if `kex` isn't `OPEN_KEX`. An `OPEN_KEX` page keeps it as
     the newest box, with `removed` true.
   - Ignore a left era (and answer an owner, see below), an epoch below `taken` for this
     sender, or one that isn't a safe integer above 0.
   - A box from someone who isn't the owner counts only for an owner, at a newer epoch than
     its own.
   - A waiting page needs an epoch **higher** than `taken`. Taking it ends the wait.
   - A new era that isn't `''` leaves the old one and does `cut++`. The page's own `epoch`
     becomes the larger of the two.
3. Else try `earlier` and `OPEN_KEX`, only to learn why:
   - A left era: ignore. If the sender owns the room and this page is ready, send them its
     box, at most once every 5 seconds.
   - No era, `kex` isn't `OPEN_KEX`, and the page is ready: ignore (an older page behind).
4. Else, if the sender owns the room, or this page is a returning owner inside its window,
   wait on this box.

Waiting: empty the secrets, `cut++`, keep the box, set `mark` to the highest member id now
(and raise it for each later box), set `removed` to whether the box opens with `OPEN_KEX`,
and call `onWaiting(true)`. `tick`, `repair`, and `requested` send no keys and ask for none.

- `wait(members)` is the spec's one wait on the server's word: a returning owner with no
  password, told the room is locked.
- `unlock(kex)` tries the kept box. It keeps step 2's left-era check and the `taken` check
  for the sender, and skips only the comparison with the page's own epoch. A kept `kex` that
  opens a box by itself goes through all of step 2. On success `unlock`
  takes the secrets, ends the wait, and, for an owner, rotates if someone left and sends
  everyone a box.
- `owned` is set as the wait begins: `owner` was this page when the box arrived, or
  `returning` was open for it, or the wait is the locked one.
- `requested(member)` while waiting and owner, and not `owned`: call `onHeir(member)` when `member.id > mark`
  and `!member.tv`.
- `returning` opens for `HANDOVER_MS + 5000` whenever the page becomes owner: in `roster`
  when `owner` changes to this page, and in `resumed(me)` for a resume whose welcome names
  it. The second is needed because `keys.owner` is stale until the delayed `roster`, so a
  stand-in's box would be dropped.
- `resend(members)` queues a box for each member, with no rotation.
- `repair(now, members, lacking = false)`: an owner does nothing when `lacking`, which is
  `cards.lacksProof(sharer)`.

### Kits

`keysFor` entries gain `cut`. `engine.keys(link, current, list, since, cut)` passes it to
`link.kit.set(list, cut)` and, through `callKeys`, to the call worker's kits, which pass it
to `kit.set` before `turn.take`. `sealKit.set` remembers the last `cut`. When it changes,
every key that isn't in the list goes at once. `engine.dropKeys(cut)` is `keys` with an empty
list for every link, and `callKeys` with an empty list for every tag `call.js` holds, which
covers converters too. A sharer's `kit.seal` under a dropped key already returns nothing, and
every caller checks. `keyTurn` and `timing.js` need no change.

### Cards and proof

- `env.era` is the page's era, or `''` while it waits. Every current card names it. A card
  with no `era` field is an older page's.
- A member's `proof` is `{kex, named, held}`: the `kex` that opened the card, the era it
  named (`null` for an older page), and this page's era then.
- `proven(id)`: the signature passed, `proof.kex` is the present `kex`, and either this page
  has no era, or `named` is the present era, or `named` is `null` and `held` is the present
  era. A card that isn't valid never replaces a valid proof. A card can arrive before the
  box that starts its era, so proof is compared when read, not cleared.
- `eraChanged(now, want)`: send the card to everyone present, and restart `since` and
  `tries`. It runs on every new era: this page's own set, change, or removal, an era it
  starts alone or on starting over, one it takes, and a typed password. `tick` also asks a
  member whose proof is missing while proof is needed.
- `lacksProof(id)`: proof is needed (`kex` isn't open, or this page removed the password),
  and not proven. `unproven(id, now)` is that, `ASK_MS` past `since`.

### Room

- `onWaiting(true)`: `streams.unshare` both kinds and keep the captures. `Watcher.update`
  treats `env.waiting()` like an unwanted stream, so `forget` keeps volume, mute, and hidden.
- `onWaiting(false)`: share the captures again and `cards.eraChanged(now, true)`.
- `shareCapture` does nothing while waiting. `startMic` and `startScreen` stop what they
  opened if the wait began meanwhile.
- `typePassword(text)`: derive with the kept box's room code, `keys.unlock`, then once more
  trimmed. On success set `net.hello.auth`, and send `set_password` if owner. Returns false
  otherwise.
- `setPassword`: after the derivation, return false unless `net.connected`. Then
  `keys.repassword` (which runs `onCut`), and only then send `set_password`.
- `netState('reconnecting')` records `ownedAtDrop`. It keeps the first value until the resume
  steps below finish, however often the socket drops meanwhile.
- A resumed welcome naming someone else owner: `rosterAt = 0`, `syncKeys` at once, then one
  `key_request`, waiting or not. The order matters: the box must find `keys.owner` current.
  A `room` message naming someone else also ends a pending delay.
- A resumed welcome naming this page owner: `keys.resumed(me)` and the `HANDOVER_MS` delay.
- At `HANDOVER_MS`, for an `ownedAtDrop` owner, inside `keys.queue` so boxes that already
  came are read first: if `locked`, no password, and no unanswered removal, `keys.wait`.
  Otherwise `keys.resend`.
- When the window ends, for the same page: unless waiting or no longer owner, send
  `set_password` again if it has a password or an unanswered removal.
  At most once every 5 seconds. A later one is put off, not dropped.
- `unanswered` is `{locked}` from each `set_password` sent. A `room` message that fits
  clears it. One that doesn't sends again, after 5 seconds and never inside the window.
  Waiting or losing the room clears it. These timers run from `Room.tick`, never from a page
  timer.
- `onHeir(member)`: `setOwner(member.id)`, which refuses while one is pending. The server's
  refusal clears that, so the next `key_request` tries again.
- A new owner whose `kex` isn't open, told `locked: false` once it holds secrets, sends
  `set_password` (after a removal and an old link). It waits for the window to end, and does
  nothing while waiting.
- `handedOver`: the neutral words when `!cards.proven(was)`.
- `link` is `#-CODE` when `kex` isn't open or the page waits, else `#CODE`. `main.js`
  replaces the address in `onChange` when it differs.

### The page

- The question is a `<form>` in `#stage`: title and text in one `aria-live="polite"` box
  that's always there, a `.secret` input with a label, an error with `role="alert"` tied by
  `aria-describedby` and `aria-invalid`, **Continue**, and **Set a new password** (owner,
  not on a TV). It never takes the focus. Tiles, the empty words, and the hidden chip go
  while it shows.
- With no kept box (the returning owner above), the field and **Continue** are hidden.
- **Mic** and **Share screen**: while waiting and off, `aria-disabled` with the tooltip.
  While on, they turn off as today.
- Chat box while waiting: switched off, placeholder "Type the room password to write".
  **(plan)** It has `tabindex="0"` only while waiting, or it loses the focus that test 27
  wants kept. When the box comes back, `ChatView` refocuses it only if the focus is on the
  body or the box, never out of the question's field.
- Lock: "Password on" or "Password protected" only with a `kex` and no wait. Otherwise
  "Password needed" in the warning color when `locked` or waiting. Whether the lock shows, its
  icon, **Copy invite link**'s toast, the dialog's words, and **Remove password** follow
  `kex || locked`, where `kex` means one that isn't open.
- Owner's row: a second `.person-note` with the spec's line, and the star hidden, while
  `unproven`. `TvView.handOn` skips unproven heirs and does nothing while waiting.
- TV: while the question shows, the arrows move inside it (`TvView.take` and `move`), and
  its input gets the lobby's `readOnly` handling.
- Lobby: `linkAsks` on the address and on the code field shows the password field and "This
  link is for a room with a password.", and stops `straight()`. On `wrong_password`, try
  the trimmed password once.

## Protocol

No new message, field in the clear, or server change, and `VERSION` stays.

| Sealed thing | Change |
| --- | --- |
| Key box | Always a join box. Payload loses `kex` and gains `era`. |
| Card | Gains `era`. |
| `key_request` | Also sent once by every resumed page that isn't owner, waiting or not. |
| `set_password`, `set_owner` | Also sent by the page itself, as above. |

## Privacy

- The password and `kex` stay in memory on the page. Nothing new is stored in the browser,
  so [what the browser keeps](../../docs/security.md#what-the-browser-keeps) gets no row.
- `era` is inside sealed boxes only. The server learns nothing new from it.
- The link's dash is after `#`, which is never sent.
- No log lines are added.

## Limits

No new kind of message or socket, so `limits.py` doesn't change.

- A waiting page's one `key_request` a resume gets one box, which is a few hundred bytes.
- Resends after a resume are at most once every 5 seconds: for 16 members, about 15 boxes of
  under 1 KB. With the server counting both directions, that's under the 8 KiB a second
  that `SIGNALING` gives back. Resume `key_request`s are a few bytes each.
- `set_owner` spends `RENAMES`, as today.
- A password with spaces at its ends that's wrong costs two failed joins.
- A box stays far under `MAX_KEY_BOX_LENGTH` (4096). A test builds a card with the longest
  status and checks it against `MAX_CARD_BOX_LENGTH` (1024).

## Tasks

Each task starts with its tests, sees them fail, and ends with `npm run lint` and
`npm run test:unit` green. Tasks 2 to 10 change behavior together, so push them to `main`
only as one merge.

| # | Task | Tests |
| --- | --- | --- |
| 1 | Write the server-in-the-middle harness and the reproducing test. Run it and see it fail on today's code. Commit it with task 2. | 1 |
| 2 | `RoomKeys`: no `kex` out or in, join boxes only, `repassword` starts a new list at once, and stale queued work is dropped. Change the "changing the password" test to expect Ben to wait. | 1, 2, 3, 5, 6, 12, and `openBox` held open across a set, a change, and a removal |
| 3 | `RoomKeys`: eras, per-sender epochs, `begin` on a rejoin. | 9, 10, part of 7 and 8 |
| 4 | `RoomKeys`: waiting, `unlock`, the kept `kex`, `removed`. | 4, 7, 8, 11, 14 |
| 5 | `sealKit.set(list, cut)`, `cut` through `keysFor`, the engine, and calls, and `engine.dropKeys`. | 15, nothing sealed or opened between the empty list and the derived keys, `call.test.mjs` |
| 6 | `Chat`: drop a seal that crossed a change, and send again after a new list. | 16, a change during `sealChat` |
| 7 | `Cards`: `era`, proof, `unproven`, and the `repair` gate. | 14, 20 |
| 8 | `Room`: waiting pauses and restarts, `typePassword`, rule 10 through welcomes. | 16, 18 |
| 9 | `RoomKeys` and `Room`: the window, resume, returning owner, resend, `unanswered`, the locked wait. | 13, 17, the missed second change, a resume under a new owner, a 2 s box then a joiner with the old password |
| 10 | `Room`: automatic hand-over (only for a wait that began before the room was the page's), neutral notice, `set_password` from a new owner. | 13, 19 |
| 11 | `linkAsks`, `room.link`, address, lobby field, trim. | 21, 24, 26 |
| 12 | The question, its words, tools, chat box, lock, dialog and toast words. | 22, 23, 25, 27, 28, 30 |
| 13 | Owner's line and star, TV heir and arrows. | 22, 29, 30 |
| 14 | Update the old browser tests, add the evening moments, run every suite. | 31 |
| 15 | Docs and `CLAUDE.md`. | — |

Old browser tests that expect a password to reach people by itself:

- `passing.test.cjs`: before Ana hands the room on, wait until Ben and Cy hold her card, or
  they get the neutral words. Ben sets a password with Ana and Cy there. Both now type it.
  Check the later scene that waits for "Password protected" too.
- `room.test.cjs`, `chat.test.cjs`, `settings.test.cjs`: new toast and dialog words, and
  anyone present at a set or removal.

## Tests by acceptance criterion

| Criteria | File |
| --- | --- |
| 1 to 12, 14, 19 | `tests/web/unit/room-keys.test.mjs` (the middle server lives there) |
| 13, 17 | `room-keys.test.mjs` for the boxes, `tests/web/unit/room-password.test.mjs` (new) for what `Room` sends |
| 15 | `key-turn.test.mjs`, `call.test.mjs` |
| 16 | `chat.test.mjs` |
| 18, and the `set_owner` and `set_password` parts of 19 | `room-password.test.mjs` |
| 20 | `cards.test.mjs` |
| 21, and the question's words | `protocol.test.mjs`, `password-question.test.mjs` (new) |
| 22 to 29, 30 by keyboard | `tests/web/e2e/password.test.cjs` (new) |
| 30 with a remote | `tv.test.cjs` |
| 31 | `evening.test.cjs`: the owner changes the password (everyone types it) or removes it (everyone leaves and joins by the new link) |

Prove each browser test by putting the old behavior back and seeing it fail. The recorder
needs `rough` only on pages whose streams stop on purpose, and only if a run shows it.

## Docs

The spec's [Docs to update](spec.md#docs-to-update) table holds. Write them in task 15, in
the same change as the code. The approved exception in `CLAUDE.md`, under **Room keys**:

> - **A password set, changed, or removed** is the one exception to `keyTurn` and the
>   linger: it starts a new list of secrets, used at once, and nothing from before it opens.
>   Never put `kex` in a message, never let any message or welcome take a page's password
>   off (Sloan, 2027-01-01: after a removal everyone joins again), and never end a wait
>   without a typed password.

Also add `password.test.cjs` to `docs/testing.md` only if it lists files.

## Risks

- A stand-in's box that arrives after the window is ignored, and the owner sends its old
  password. That takes a box more than 6 seconds late.
- A member can make a new owner wait by sending it a box it can't open inside the window. It
  can't take the room that way.
- A page that began waiting while it owned the room hands nothing on. While it sits idle,
  whoever joins waits. That includes a page that became owner while away and missed a
  change.
- An owner that's behind learns it only inside a window.
- `room.js` tests need stubs for the engine. If they grow past a page, move the resume and
  hand-over logic into a small class that takes `send` and a clock.
