# Room signals: implementation plan

Branch `room-signals`. Builds [spec.md](spec.md). The page only: nothing under `server/` or
`infra/` changes, no new message types, no new limits, and nothing to buy.

## Design

### Files

| File | Change |
| --- | --- |
| `web/js/net/protocol.js` | Split `cleanName` into `cleanText(text, most)` plus `cleanName`. Names behave as before. `cleanName` cuts at 32, so status and topic text can't use it. |
| `web/js/status.js` | Note words, `statusMessage(text)` (the five `/status` steps), and `noteText(status)`. |
| `web/js/status-note.js` (new) | The 3 second wait, with no timers. |
| `web/js/pad.js` (new) | Padding widths and the `pad` string. |
| `web/js/hand.js` (new) | Read `hand` and `lower`, order the queue, and decide the owner's toast. |
| `web/js/topic.js` (new) | Clean, read, and order topics. Hold one, and pick whom to ask. |
| `web/js/cards.js` | Carry hand, mark, lower, and the topic box. Pacing, owed answers, and stale members. |
| `web/js/chat.js`, `chat-store.js` | The `note` mark. |
| `web/js/room.js` | `setStatus(status, source)`, `raiseHand`, `lowerHand(id)`, `queue()`, `saveTopic`, `topic`, and ticks, `kex` changes, and toasts. |
| `web/js/settings.js` | `statusNotes`, default true. |
| `web/js/ui/commands.js` | New commands, `statusCommand(text)`, and one-Enter. |
| `web/js/ui/chat-view.js` | Run commands. Draw quiet notes. |
| `web/js/ui/settings-dialog.js` | The switch under **You**. |
| `web/js/ui/hand-queue.js` (new) | **Waiting to speak**, Lower links, and focus. |
| `web/js/ui/topic-bar.js` (new) | Bar, editor, conflict line, and announcement. |
| `web/js/ui/people.js` | ✋ on a row. |
| `web/js/ui/room-view.js` | Raise hand, the hand count, and Add a topic. |
| `web/index.html`, `web/css/app.css` | Markup, `i-plus`, styles, and narrow and full screen rules. |

### Status and notes

- `statusCommand(text)` returns `null` (send as a message), `{status}`, or `{error}`.
  Message-less commands match `text.trim().toLowerCase()` exactly. `/status` matches
  `/^\s*\/status(?=\s|$)/i`, so a leading space, or a line break, tab, or U+00A0 after it,
  never sends it as chat.
- Errors go in `#chat-error`, and the text stays in the box.
- `CommandList.key` returns false for Enter when the whole box is a message-less command, and
  hides the list. `chat-view` then submits. Tab and click still only write it.
- `StatusNote`: `change(from, to, now, post)` and `tick(now, ready)`. It keeps the status the
  run began at. Each change restarts the 3 seconds. Back at the start, or a pick with the
  setting off, cancels. It returns the status to post only when due and chat is `ready`.
  `room.tick` drives it.
- `Chat.send(text, {note: true})` seals `{id, text, note: true, pad}`. A refused note is
  dropped without `onRefused`.
- `Chat.refused` runs through `this.queue`. Now it can pick an item before an earlier
  message's echo is opened, so a refused note would swallow a typed message.
- A received note calls no `onHeard`, adds no unread, toast, or **New messages**, and is
  never read aloud. It's one text node in italics.
- `arrived()` and `submit()` in `chat-view.js` set `stuck = true` today, and `draw()` shows
  **New messages** for anything added. A command and a note leave `stuck` alone, and `draw()`
  ignores added notes for the button.
- At the 200 message cap the list is redrawn. When it's scrolled up, keep the first visible
  message where it was, so a note never moves it.

### Cards on the wire

| Box | Contents |
| --- | --- |
| Card | `{pub, sig, want?, wantTopic?, status?, hand?: {n, ms}, mark?: [rev, by], lower?, pad}` |
| Topic | `{status?, topic: {rev, by, name, text}, pad?}` |
| Note (chat) | `{id, text, note: true, pad}` |

Padding, counted as UTF-8 bytes of the JSON fields, `"pad":""` and commas included:

| Box | Fixed width |
| --- | --- |
| Card, preset status | `status` + `hand` + `pad` = 64 |
| Card, custom status | `hand` + `pad` = 47 |
| Topic, preset status | `status` + `pad` = 26 |
| Note, preset | `text` + `pad` as long as the longest preset needs |

64 fits only if `n` has at most 8 digits. So this page's `n` wraps from 99,999,999 to 1. It
still reads 1 to 2147483647. `ms` is whole, from 0 to 2147483647.

A topic box has `pad` only for a preset status. With a custom one there's no room, even for
`"pad":""`.

Worst cases, with four-byte characters: a card is about 660 characters and a topic box 1023,
under 1024. A topic box has no room for a new field.

### Cards logic

- `give(id, flags)` merges `{want, wantTopic, lower}` into one pending card for that member,
  and queues a step in the shared queue. The step seals the newest state. So a card still
  leaves before a later chat message, unless pacing holds it.
- Pacing: keep the send times of the last second. At 32, leave the rest pending for `tick`.
  Send nothing while offline. `begin` drops what's pending.
- Hand changes go through the same `STATUS_GAP_MS` throttle as status. A Lower doesn't.
- Answering `want`: within `ANSWER_MS`, set `owed` and send it from `tick`. Topic answers
  keep their own stamp, so a card answer doesn't delay a first topic box.
- Stale: `welcomed(members, resumed)` marks present members stale on a resume. A box that
  doesn't open marks its sender. A first mark sets `since = now` and `tries = 0` together, as
  `away()` does, so nothing is asked before `ASK_MS`. One already marked keeps both. A card
  with `pub` clears it (note that it was stale first: the topic ask needs that). `tick` asks
  stale members as it asks missing ones.
- `kexChanged()` sends `want` to each stale member and sets its `since = now` and `tries = 0`.
  `room.js` calls it from `keys.onChange` only when the `kex` bytes differ.

### Hand

- Own hand: `{n, at}` on this page's clock. It survives `begin` (a rejoin) and isn't stored,
  so a reload drops it.
- A member's hand: keep `at` while `n` is the same, else `at = now - ms`. A card with `pub`
  and no good `hand` means down.
- Queue: by `at`, then member id. Key entries by member id and `n`. A quick lower and raise
  can reach others as one card with a new `n`, and that entry goes to the back.
- `lower`: obey only from `env.owner`. If it names the raised `n`, lower, tell everyone, and
  toast "<name> lowered your hand." Otherwise send the owner this page's card again, through
  the same `owed` and `ANSWER_MS` path as an answer to `want`.
- Owner toast: a new `n` from a member whose card this page already held, with `at` after
  this page joined or became owner, and none for that person in the last 10 seconds.

### Topic

- Winner: higher `rev`, then higher `by`. A save uses the highest `rev` seen (marks too) plus
  1, capped at 2147483647.
- Removed is `text: ''`, and it still has a mark.
- Ask: on a newer mark, wait 1 s (not at all if its card is from a stale member), then send `want` and `wantTopic` to the lowest present id
  with the newest mark. Every `ASK_MS` try the next, wrapping, up to `ASK_TRIES`. A newer
  mark starts over. Asks that ran out also start over on any welcome, when a holder comes back
  from away, and when a stale member's card arrives with a mark still newer than the topic
  held. Test: use up the tries, resume, and the topic arrives with an unchanged mark. After a resume this shows the topic at about `ASK_MS` (3 s), inside
  criterion 41's 5 seconds.
- Writer name: the roster's while `by` is here, else the last one held. "you" only when
  `by` is this member id.
- `begin` keeps the topic. A `Room` only ever joins one room code, so there's no other case.

### UI

- `.room` has three grid rows. Wrap the top bar and topic bar in one element, so a hidden
  bar doesn't shift rows. Full screen has one row, so hide the wrapper itself, not only the
  bars in it.
- The `role="status"` line sits outside that wrapper. Hidden with it, it would be silent in
  full screen.
- The topic input has no `maxLength` (it counts UTF-16 units). Cut by code point. Handle
  paste yourself: an input joins lines before any event, so turn breaks into spaces first,
  and insert with `execCommand` so undo works.
- Enter saves and Escape cancels (stop propagation). Both are ignored while
  `event.isComposing`. Cut to 100 only after composition ends (`compositionend`). Blur does
  nothing.
- Only a hidden `role="status"` line announces topic changes. The visible conflict line
  isn't live, so nothing is said twice.
- Queue: never move an existing entry, since moving drops focus. A new `n` is a new entry:
  remove the old one and add one at its place. Before removing or hiding a focused Lower,
  focus the next one, or Raise hand.
- In full screen, moving focus to Raise hand also shows the toolbar (a new `Immersive` method
  holds it out). Otherwise Space or Enter would raise your hand unseen.
- Lower and Raise hand ignore a repeated key (`event.repeat`), so a held Enter acts once.
- The queue section has its own max-height and its list scrolls. Give the chat a minimum
  height, and let the queue and People shrink, so messages stay in sight in a short window.
- The People button gets an `aria-label` when hands are up, when unread and the panel is
  away, or at 860 pixels and under. At wide widths with neither, it has none, as now.
- Raise hand: an emoji sign plus words. At 520 pixels and under the sign must stay, though
  `.tool span` is hidden. Highlight with a class, not `aria-pressed`.
- At 520 pixels and under, tighten top bar gaps and padding, and let it wrap. At 360 it may
  not fit on one line with a count of hands, unread messages, and **Reconnecting…**.
- The row's ✋ is `this.raised` and `.person-raised`: `this.hand` and `.person-hand` are
  already the **Make owner** button.
- `__hywtMediaNoSignals`: send and read no `hand`, `mark`, `lower`, `topic`, `note`, or
  `pad`, hide Raise hand, the queue, and Add a topic, and neither list nor run the new slash
  commands.

## Privacy

- All new text is sealed. No new field travels in the clear, and nothing new is logged.
- Status, hand, and topic live only in memory, except status in `sessionStorage`, as now.
- Notes are chat: each member's browser keeps them up to seven days.
- The server can still tell: a custom status's length, that a topic is set or passed on and
  by whom, a note from most messages, an owner's Lower, and when boxes went by.
- A modified page can put another name under a topic, or block edits with a huge `rev`.

## Limits

| Limit | Value |
| --- | --- |
| Status text | 32 code points (`MAX_STATUS_TEXT`) |
| Topic | 100 code points (`MAX_TOPIC_LENGTH`, page only) |
| Card box | 1024 characters (`MAX_CARD_BOX_LENGTH`, unchanged) |
| Card and topic boxes | 32 a second a page |
| Note wait | 3 seconds |
| Owner toast | One a person every 10 seconds |

The server's `SIGNALING` and `CHAT` allowances already count everything sent.

## Tasks

In order. For tasks 1 to 13, write the test, see it fail, then build. Each ends with
`npm run lint` and `npm run test:unit` passing. Commit only when asked, with no attribution
trailer.

0. **Set up** (PowerShell, in the worktree). Then run lint, unit, pytest, and e2e, and note
   what already fails.

   ```powershell
   py -3.13 -m venv .venv
   .venv\Scripts\pip install -r server/requirements.txt
   .venv\Scripts\pip install -r server/requirements-dev.txt
   npm ci
   npx playwright install chromium
   .venv\Scripts\python -m pytest
   npm run lint; npm run test:unit
   $env:HYWT_NO_TURN = '1'; npm run test:e2e
   ```

   Install the two requirements files separately. There's no coturn here, so five TURN tests
   are left out. `npm run test:net` runs only on Linux (GitHub).

1. **Text rules and commands, no UI.** `cleanText`, `statusMessage`, `noteText`,
   `statusCommand`, and the `COMMANDS` entries. `status.test.mjs`, `commands.test.mjs`
   (`/status` after a space, and before a line break, tab, or U+00A0). New commands go after
   `/tts` and `/code-aloud`. Update the full list the slash test expects in
   `tests/web/e2e/chat-text.test.cjs` (about line 753). In `commands.test.mjs`, the loop that
   strips each listed command with `ttsCommand` covers only `/tts` and `/code-aloud`.
2. **Padding and the hook.** `pad.js` in cards. Move `hub` from `cards.test.mjs` to
   `hub.mjs`, with a clock offset per page. Change the test that wants the longest status
   card under half the limit: padding passes that, so assert at most 1024.
3. **Pacing and owed answers.** `signals-cards.test.mjs`.
4. **Catching up.** Stale members and `kexChanged`. Same file.
5. **Note wait.** `status-note.test.mjs`.
6. **Chat notes.** `chat.js` and `chat-store.js`. Their tests.
7. **Status UI.** Commands, note drawing, the setting, and `room.setStatus`.
   `signals-status.test.cjs`.
8. **Hand core.** `hand.js`, then cards. `hand.test.mjs`.
9. **Hand UI.** Button, queue, row sign, count, and toasts. `signals-hand.test.cjs`.
10. **Topic core.** `topic.js`, then cards. `topic.test.mjs`.
11. **Topic UI.** `signals-topic.test.cjs`.
12. **Cost.** 16 and 64 members with a counted `send`. `signals-cost.test.mjs`. If it's over
    budget, fix the logic, not the numbers.
13. **Narrow, keyboard, old page, privacy, and catching up, end to end.**
    `signals-mixed.test.cjs`.
14. **Docs** (below).
15. **Finish.** Run task 0's commands again, `ruff`,
    `git diff --stat (git merge-base main HEAD) -- server infra`, and
    `git status --short server infra` (both must be empty). For each new test, put the bug
    back once and see it fail. Then the person checks.

Run one e2e file with `node --test --test-concurrency=1 tests/web/e2e/<file>`. Open every
page through `person`, and keep `recorder.cjs`'s rules on.

## Tests

Unit files are in `tests/web/unit/`, browser files in `tests/web/e2e/`.

| Key | File |
| --- | --- |
| U-cmd, U-status, U-note | `commands.test.mjs`, `status.test.mjs`, `status-note.test.mjs` |
| U-chat | `chat.test.mjs`, `chat-store.test.mjs` |
| U-cards, U-hand, U-topic, U-cost | `signals-cards`, `hand`, `topic`, `signals-cost` (`.test.mjs`) |
| E-status, E-hand, E-topic, E-mixed | `signals-status`, `signals-hand`, `signals-topic`, `signals-mixed` (`.test.cjs`) |

| # | Test |
| --- | --- |
| 1 | U-cmd (list); E-status (pick, Enter, no `/eating` message) |
| 2 | U-cmd; E-status (one Enter for each command without a message) |
| 3 | E-status: all seven, status and italic note on both pages |
| 4 | U-status (line break); U-cmd (leading space, line break, tab, U+00A0); E-status |
| 5 | U-status (empty, invisible, 33); E-status (box and error words) |
| 6 | U-cmd; E-status |
| 7 | U-note |
| 8 | U-note (ticks only); E-status with `document.hidden` overridden and the page's `setTimeout` stubbed |
| 9 | U-note; E-status |
| 10 | U-note |
| 11 | E-status: starts on, off survives a reload |
| 12 | U-chat (`onHeard`, `refused`); E-status: count, toast, button, scroll position (also at 200 messages), and following |
| 13 | U-chat (stored mark); E-status (reload, Markdown and link as typed) |
| 14 | U-chat (also: a note refused right after an earlier message's echo arrives keeps that message); E-status (send `chat_too_fast`) |
| 15 | E-status |
| 16 | E-hand |
| 17 | U-hand with offset clocks; E-hand with one page's `Date.now` an hour off |
| 18 | E-hand, and lower then raise at once (no "down" card): that hand goes to the back |
| 19 | E-hand (member, owner, someone away, owner offline) |
| 20 | U-cards (`lower` from a non-owner); E-hand |
| 21 | E-hand: used, disappeared, and hidden. In full screen the toolbar shows when focus lands on Raise hand. A held Enter on Lower (two `keyboard.down`) lowers one hand. A queue of many hands in a short window leaves the chat in sight |
| 22 | E-hand |
| 23 | E-hand: panel out, hidden, and zero |
| 24 | U-hand (10 seconds, own, already up, new owner); E-hand |
| 25 | U-cards; E-hand: resume, forged resume token (rejoin), leave, kick, reload |
| 26 | E-topic |
| 27 | U-hand |
| 28 | E-topic |
| 29 | E-topic (writer, button gone, live region, also in full screen) |
| 30 | U-topic (tie on `rev`); E-topic |
| 31 | U-cards; E-topic with the socket held down |
| 32 | E-topic |
| 33 | U-topic; E-topic (rename, leave, rejoin) |
| 34 | U-topic; E-topic |
| 35 | E-topic (change and removal) |
| 36 | E-topic |
| 37 | U-topic (100 code points, emoji); E-topic (markup, typing, paste, composition) |
| 38 | U-cards (worst card and topic box lengths, custom status with no `pad`); E-mixed (the worst one arrives) |
| 39 | U-topic (unclean box); E-topic |
| 40 | E-mixed: `routeWebSocket` holds one page's `key` message while status, hand, and topic change |
| 41 | E-mixed: `routeWebSocket` closes only the page's side and refuses new sockets for 2 seconds |
| 42 | U-cards |
| 43 | U-cost |
| 44 | U-cost |
| 45 | U-cards: equal lengths for every preset, hand up and down, topic boxes, and notes |
| 46 | E-mixed: record every frame sent, and search it for each text |
| 47 | Task 15's `git diff` |
| 48 | E-mixed with `__hywtMediaNoSignals` |
| 49 | E-mixed: keyboard only, `getByRole` by each name in the spec's table |
| 50 | E-mixed at 360 wide: no sideways overflow, with hands, unread, a long topic, and full screen |
| 51 | Task 14 review, and task 15's runs. GitHub runs TURN and network tests after a push. |

| Person check | What to do |
| --- | --- |
| P1 | Compare with `rs-1` to `rs-6`. |
| P2 | Screen reader: raise, lower, edit the topic, and hear a note. Anything twice? |
| P3 | A real phone and full screen: find the queue and the count. |
| P4 | A real call of four or more: do toasts and notes help or distract? |
| P5 | Ask someone neurodivergent whether it feels calm and clear. |

## Docs

| File | Change |
| --- | --- |
| `docs/features.md` | Commands, notes and the setting, hand and queue, topic. Fix "Enter never sends while the list is open". |
| `docs/protocol.md` | What a card and a topic box hold, padding, marks, asking, and pacing. Update the `card` row. |
| `docs/security.md` | The spec's privacy table and notes, what the server can still tell, and the note row under what the browser keeps. |
| `docs/testing.md` | `__hywtMediaNoSignals`. |
| `docs/architecture.md` | New files in the code map. |
| `CLAUDE.md` | One rule: the padding widths, the full topic box, pacing, and ticks, not timers. |
