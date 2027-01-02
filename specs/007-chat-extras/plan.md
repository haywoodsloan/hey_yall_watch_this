# Chat extras: plan

Plan for [spec.md](spec.md). Read it first. "AC n" is its acceptance criterion n, and "P n"
its n-th check only a person can do.

## From the last plan review

These three override anything below that says otherwise.

1. A catch-up answer covers each poll asked about that this page still has in its messages:
   open, closed, or let go of. A page keeps its own vote for this after letting go.
   `poll-sync.test.mjs`: the answerer has let go, and the asker was away two minutes.
2. With a dialog open, a `#chat-said` line that no toast inside that dialog said is held, and
   spoken when the dialog closes. A poll's close has no toast, chat in view shows none, and
   some dialogs have no `.toasts` of their own. Test a close and an arrival with the chat in
   view.
3. The tray's preview is a canvas drawn from the shrunk copy, never a `blob:` URL: the
   Content-Security-Policy says `img-src 'self' data:`.

## Files

| File | Change |
| --- | --- |
| `server/hywt/protocol.py` | `MAX_CHAT_BOX_LENGTH = 32768`, `MAX_TEXT_BOX_LENGTH = 8192`, `CHAT_HELD_MESSAGES = 128`, `CHAT_BURST = 1048576`, `CHAT_PER_SECOND = 4096`. |
| `server/hywt/limits.py` | `Policy.chat` from those two, and the comment on `chat` (a full-length box costs about 525 KB in a full room, a picture at most 240,000 bytes). |
| `server/hywt/rooms.py` | `_resume` sends `{**held.message, "again": True}`, the welcome's `pictures: True`, and the docstring. |
| `web/js/net/protocol.js` | `MAX_CHAT_BOX_LENGTH`, `MAX_TEXT_BOX_LENGTH`, `CHAT_BURST`, `CHAT_PER_SECOND`. |
| `web/js/crypto/keys.js` | `sealChatBytes`, and `openChat` gives a `Uint8Array` for a picture. Marks and cards don't change. |
| `web/js/polls.js` | New, pure: cleaning, `sameChoice`, checking, counting votes, adding choices, closing, the timer, letting go, and the stored form. |
| `web/js/poll-sync.js` | New, pure: what to ask, whom to answer and how often, which answers count, which polls are held, and the decision. |
| `web/js/chat-picture-file.js` | New, pure: sizes from a file's first bytes, the header, the walk through a received WebP or JPEG, and the byte budget. |
| `web/js/chat-picture.js` | New: the canvas check, turning, shrinking, encoding, and the main color. |
| `web/js/chat.js` | Arrival numbers, the waiting queue's limits, polls, votes, closes, pictures, refusals by kind, `again`, and `noExtras()`. |
| `web/js/chat-store.js` | Keeps `poll` and `picture: true`, counts a poll's entry, never writes a picture's bytes, and `clean()`. |
| `web/js/cards.js` | `askPolls` in cards, answer boxes (`poll:<member>:<poll>` keys in `pending`, so one member can be owed three), and `received` stops at `poll`. |
| `web/js/pad.js` | `votePad` and `answerPad`. |
| `web/js/room.js` | The welcome's `pictures`, `again`, when the connection dropped, and wiring between `Cards`, `Chat`, and `PollSync`. |
| `web/js/main.js` | `new ChatStore().clean()` once as the site loads. |
| `web/js/ui/poll-form.js` | New: the dialog, the draft, and its errors. |
| `web/js/ui/poll-view.js` | New: one poll's nodes, updated in place. |
| `web/js/ui/chat-picture-view.js` | New: the tray, the cover, and the canvas. |
| `web/js/ui/chat-said.js` | New, pure: the words for the hidden live region. |
| `web/js/ui/chat-view.js` | `/poll`, the tray in `submit`, node reuse, focus, held scroll, and which arrivals are announced. |
| `web/js/ui/commands.js` | `/poll` with "Ask the room a question", `pollCommand`, and one Enter runs it. |
| `web/js/ui/plain-box.js` | `onPicture(file)` for a paste with no text. |
| `web/js/ui/room-view.js`, `toast.js` | The preview for a poll and a picture (no Markdown, and `aria-hidden` on the toast), and closing the form. |
| `web/index.html` | `#poll-dialog` (with `#poll-toasts` and its status line), the tray, and `#chat-said` outside the side panel, so a hidden panel doesn't silence it. |
| `web/css/app.css` | Below. |

`web/js/engine/` doesn't change. Polls and pictures never touch the media wire.

## Protocol

| Change | Rule |
| --- | --- |
| `chat {box}` | At most 32,768 characters. Else `invalid_message`. The charge is unchanged. |
| A held message, sent again | Gains `again: true`. The stored copy and its counted size don't change. |
| `welcome` | Gains `pictures: true`. |

No new message type. The page takes a box over 8,192 characters only if it opens to a picture.

| Box | Plaintext |
| --- | --- |
| Poll | `{id, text, poll: {question, choices, others, ms?}}` |
| Vote | `{id, vote: {poll, n, choice}, pad}` |
| Close | `{id, close}` |
| Picture | `[1][id, 12 bytes][type: 1 WebP, 2 JPEG][width u16 LE][height u16 LE][red][green][blue][file]` |
| Ask | A card with `askPolls: [id, ...]`, at most three. It stays well under `MAX_CARD_BOX_LENGTH`. |
| Answer | A card box `{poll: {id, n, choice?, at?, closed}, pad}` |

- A JSON box starts with `{`, so the first byte `1` can't be mistaken. An older page fails to
  parse it and ignores it.
- `pad.js` brings a vote's fields to 400 bytes, and an answer's too. The longest choice is 240
  bytes, and a changed page's ids are at most 32 characters. An answer box is then about 575
  characters, under the spec's 600.
- `at` is the choice's index, 0 to 9.

## Design

### Older pages and servers

- `noExtras()` reads `__hywtMediaNoExtras`. Such a page sends `/poll` as text, ignores pasted
  pictures, takes 8,192 characters, reads no `poll`, `vote`, or `close`, and neither asks nor
  answers.
- With no `pictures` in the welcome, a paste of a picture does nothing, and `REPLAY_MS` still
  marks a replay. With it, only `again` does.

### Polls

- A poll lives on its chat message as `message.poll`, so trimming and storing carry it.
  `polls.js` holds the rules as functions over it: `{question, choices, others, ms, ends, mine,
  pending, votes: {who: [n, index]}, closed, closedAt, final}`.
- `Chat.received` gives every box `seq` and `at` before it's queued. A vote counts if its `seq`
  is under the close's. A vote for an unknown poll waits while a box with a lower `seq` does.
- `seq` starts again after a reload, and is never stored. A poll loaded as closed takes no
  live votes, only catch-up answers.
- A live vote counts until 5 seconds past `ends`. A vote marked `again` counts whatever the
  timer says.
- A page is catching up for the 10 seconds after its own welcome. A later window for one
  member doesn't count.
- A poll finishes when its time plus 5 seconds has passed, the page is connected and not
  catching up, and no box that arrived before then still waits (`WAIT_MS` at most). `Chat.tick`
  does it, from `room.tick`. No page timers. Times are `Date.now`, which runs on through sleep.
- A poll marked `again` takes `ends` for this person's own vote from when the connection
  dropped, and for others' votes from when it arrived.
- A new membership of the same room code loads messages from the store, which has no picture
  bytes. `Chat.begin` carries them over by message id.
- `Chat.known` moves votes and a waiting close from a tag to the person, keeping the higher `n`.
  `Chat.begin` drops votes under a tag.
- `waiting` items get a `kind`. One refusal still takes the oldest sent item, and hands it to
  that kind's words.
- A poll asked about at a welcome is held until the creator answers that it's open, or the 10
  seconds end. With nobody to ask, nothing is held. Held, its choices and **Add** are `aria-disabled`, and a waiting or `pending` vote
  isn't sent. So a vote can't land on a poll that closed unseen. Then it goes, under the same
  `n`, if the poll isn't closed and `ends` hasn't passed. Otherwise it's cleared, its `n`
  stays used, and a vote waiting since a dropped connection says "Your vote wasn't counted."
- `pending` is stored before a vote goes. A reload sends it the same way.
- Letting go: `Chat.tick` adds up connected, caught-up time since the close, at most a second a
  tick. At 60 seconds, `final` takes the counts and `votes` keeps only your own.
- `ChatStore.clean()` does the same for every stored room whose poll ended over a minute ago,
  deletes rooms past seven days, and writes each back with its old `at`.

### Catching up

`poll-sync.js` holds no keys or sockets, like `marks-sync.js`. Each welcome records who was
away then. Nobody else ever gets a later window, so a page that never left asks no one.

| In | Out |
| --- | --- |
| A welcome | The newest three polls not let go of, with or without votes, and a 10-second window for each member present. |
| A card to a member in a window | `askPolls`: the polls that member hasn't answered in this window, and none within 3 seconds of the last ask to them. |
| A member back from away | Their answer count starts over. Only if they were away at this page's last welcome, a window of their own, once. |
| A card with `askPolls` | One answer for each held poll, now or at the next turn: 2 seconds apart, and a minute apart after three. A creator still catching up on that poll answers once its own window ends, if that's within 9 seconds of the ask, and otherwise not at all. |
| An answer | Taken only from a member asked, about a poll asked about, inside its window. Votes apply at once. |
| The window ends | The creator's word on `closed` if they answered, else any one member's. |

`Cards.received` handles a `poll` box before it reads `status`, and returns.

### Pictures

- `Chat` holds `{type, width, height, color, bytes}` on the message, with the text "Picture".
  `ChatStore.save` writes `picture: true` only. Loaded from storage, it shows "Picture, not
  kept after a reload."
- Present is `members()` without those away. The box may be at most
  `min(32768, floor(240000 / present) - 48)` characters, where 48 covers the envelope around
  the box. The plaintext is `floor(characters * 3 / 4) - 32` bytes.
- `chat-picture.js` reads the size from the file, checks the canvas, decodes with
  `imageOrientation: 'from-image'`, and draws on white. It tries lower qualities, then smaller
  sizes, down to a longest side of 80. A browser that returns PNG for WebP gets JPEG. It runs
  the receiver's walk on its own output before sending.
- For GIF, take the larger of the screen size and the first frame's, since a frame can be
  bigger than the screen.
- The walk wants a file that ends where it says: a JPEG's `EOI`, one frame header, and no
  `DNL` or `DHP`, or a WebP's `RIFF` length, one frame, and no `ANIM` or `ANMF`.
- The tray keeps the pasted file, so Send can shrink again for a bigger room, and a refused
  picture can return. Text typed with it is sent after the picture is sealed.

### The page

- `chat-view.js` keeps a poll's or a picture's nodes by message, so a redraw reuses them. It
  notes `activeElement` before `replaceChildren` and gives the focus back.
- `draw` updates polls in place, between `places()` and `holdPlace()` when scrolled up. The
  countdown's text joins what `render` compares. With reduced motion it changes every 10
  seconds.
- A poll's and a picture's own node has `aria-live="off"`. Name lines group as today.
- `#chat-said` speaks for live arrivals only, never for `again`. The toast for a poll or a
  picture is `aria-hidden`, so each is said once. With a dialog open, the toast goes inside
  it and `#chat-said` can't be heard, so that toast stays readable and `#chat-said` is
  skipped. An `again` poll or picture shows no toast. It still counts as unread.
- A picture's canvas exists only while it's shown and in sight (`IntersectionObserver` on the
  list), at the shown size times `devicePixelRatio`. Nothing calls `createImageBitmap` on
  received bytes before a press.

### CSS and color

- Only theme variables and `color-mix` of them. The cover is set with
  `element.style.background`: `color-mix(in srgb, var(--raised) 80%, rgb(r g b))`.
- A trial calculation gives `text` on that mix at least 4.6 for the worst of the six test
  colors in the themes it read. `theme-css.test.mjs` checks all eleven.
- The bar is set with `element.style.width`. It has no transition.
- `prefers-contrast: more` outlines the bar. The forced-colors block goes at the end of
  `app.css`.
- No new literal color, inline style, or script. The Content-Security-Policy doesn't change.

## Privacy and limits

- The server sees what the [spec's table](spec.md#what-is-secret-and-what-isnt) says. Nothing
  new is sent in the clear, and there's no new log line, setting, port, or cost.
- The `CHAT` and signaling allowances, `CHAT_HELD_BYTES`, and the 64 KB message limit don't
  change.
- A page checks every opened box before use, and draws text with `textContent` only.
- Limits on the page: 10 choices, 200 voters, 3 polls asked, 128 waiting boxes and 262,144
  characters, 240,000 bytes a picture, and 24 KB a picture in memory.
- Known limit: a signaling socket fails past 256 unsent messages (`MAX_QUEUED_SIGNALS`, which
  doesn't change). At the default 16 members, a resume queues at most 128 held messages, 45
  answers, and 15 cards, so it can't be reached. In a much larger room, a slow connection
  could reach it.
- One narrow race stays. If you reload between sending a vote and its echo, and the poll has
  closed or run out once you've caught up, the page doesn't send it again. If the first copy
  arrived, your count is one lower than everyone else's.

## Tasks

Each starts with its tests where the code is pure, ends with lint, unit, and server tests
passing, and is a commit.

1. Server and mirror: constants, `again`, `pictures`, and `chat.js` moved to
   `MAX_TEXT_BOX_LENGTH`. Tests first: `test_rooms.py`, `test_limits.py`, drift. Two
   `HeldChatTest` cases compare exact dicts and break with `again`:
   `test_a_resume_is_sent_what_was_passed_on_after_its_welcome_in_order` and
   `test_a_resume_on_a_socket_not_yet_noticed_dead_is_sent_the_recent_ones`. Update them, and
   assert that the live copy has no `again`.
2. `chat.js` plumbing: `seq` and `at`, the queue limits, `again`, `noExtras()`, and in
   `room.js` the welcome's `pictures` and each message's `again`. `Chat` gets
   `env.catchingUp`, which is false until task 6.
3. `polls.js` with `polls.test.mjs`.
4. Polls through `Chat` and `ChatStore`: send, vote, add, close, timer, tags, pending votes,
   refusals, and `votePad`. `poll-chat.test.mjs`.
5. Letting go and `clean()`, called from `main.js`. `chat-store.test.mjs`.
6. `poll-sync.js`, `cards.js`, `answerPad`, and `room.js`, with the held polls.
   `poll-sync.test.mjs`, and the cost cases in `signals-cost.test.mjs`. Include a page that stayed: a member goes away and comes
   back with an unasked `closed`. The page sends no `askPolls` and changes nothing (AC 53).
   Also: a vote pressed, and a `pending` one resent, inside the window on a closed poll count
   nowhere; a poll with no votes is asked about; a fresh join to a room with a topic, and a
   resume the others didn't notice, stay within 45 answers; a creator catching up doesn't
   answer "open"; and a later window doesn't delay closing.
7. `/poll` and the form. `commands.test.mjs`, then `polls.test.cjs`.
8. The poll in the chat: view, focus, scroll, announcements, toast, and speaker button.
   `chat-view.test.mjs`, `polls.test.cjs`, `polls-room.test.cjs`.
9. `chat-picture-file.js` and picture boxes in `keys.js`, with their tests.
10. Paste, tray, shrinking, and sending. `plain-box.test.mjs`, `chat.test.mjs`,
    `chat-pictures.test.cjs`.
11. The cover, showing, releasing the canvas, and the reload line. `chat-pictures.test.cjs`.
12. Themes, forced colors, narrow and full screen, and keyboard. `extras-ui.test.cjs`,
    `theme-css.test.mjs`.
13. Mixed pages, `evening.test.cjs` (poll, vote, and picture moments with dice of their own,
    seeded `number + 3`, so earlier evenings don't change), and `firefox.test.cjs`.
14. Docs, then every suite.

## Tests

Windows, with no coturn:

```powershell
.venv\Scripts\python -m pytest
.venv\Scripts\ruff check server infra; .venv\Scripts\ruff format --check server infra
npm run lint; npm run test:unit
$env:HYWT_NO_TURN = '1'; npm run test:e2e
npm run test:browsers
```

The existing `pictures.test.*` files are about the picture lane. The new ones are named
`chat-picture*`.

Browser tests paste with a synthetic `ClipboardEvent` holding a `DataTransfer`. They drop,
delay, and inject messages with `routeWebSocket`, as the marks tests do, and count decodes by
wrapping `createImageBitmap`. To reach a timed poll's end, don't use
Playwright's clock: it fakes `performance.now` and drops signaling. In an init script for
`person`, wrap only `Date.now` with an offset the test moves. Put each fixed bug back once to see its test fail.

| Test | Acceptance criteria |
| --- | --- |
| `test_rooms.py` | 39, 40, 50 (the welcome) |
| `test_limits.py`, `test_protocol_drift.py` | 39 |
| `test_privacy.py` | 36 |
| `polls.test.mjs` | 4, 14-17, 21, 37, 38, 41 |
| `poll-chat.test.mjs` | 7, 12, 13, 18, 19, 38, 41, 54 |
| `chat-store.test.mjs` | 34, 38 |
| `poll-sync.test.mjs` | 19, 20, 23, 53, 57 |
| `signals-cost.test.mjs` | 24, also a fresh join with a topic and an unnoticed resume |
| `commands.test.mjs` | 1, 2 |
| `chat-picture-file.test.mjs` | 30 (64 members), 31, 32, 33 |
| `chat.test.mjs`, `plain-box.test.mjs` | 26, 30, 35, 41, 58, and picture bytes kept over a new membership |
| `theme-css.test.mjs` | 45 |
| `polls.test.cjs` | 1-11, 14, 16, 17, 42, 43 |
| `polls-room.test.cjs` | 7, 12, 18-23, 36, 49, 57, and a press and a resent vote inside the window on a closed poll |
| `chat-pictures.test.cjs` | 25-36, 42, 49, 50, 55, 56, 58, 59 |
| `extras-ui.test.cjs` | 43-48 (44 also with a dialog open), and 51 (no CSP error) |
| `evening.test.cjs`, `firefox.test.cjs` | 51 |
| Every suite, and the docs | 52 |

P 1-8 are the spec's person checks. Add them to the run's `for-you.md`.

## Docs

| File | What |
| --- | --- |
| `docs/features.md` | `/poll`, polls, pictures, and that a picture in Markdown is still a link. |
| `docs/protocol.md` | The boxes, catching up, 32,768 and 8,192, 128 held messages, `again`, `pictures`, and the 256-message limit in much larger rooms. |
| `docs/security.md` | The spec's table and bullets, that nothing is deleted while the site stays closed, and the `hywt.chat.v1` row. |
| `docs/testing.md` | `__hywtMediaNoExtras`. |
| `docs/architecture.md` | The new modules. |
| `CLAUDE.md` | Polls and pictures: no new message type; order is by arrival number; no page timers; catching up lives in `poll-sync.js`; never write a picture's bytes to storage; never decode one before a press; walk the bytes before drawing; every vote and answer is one length. |

## Expected merge conflicts

A note only: this branch doesn't merge `main`. When it's merged later, expect conflicts in
`CLAUDE.md`, `docs/`, `web/css/app.css`, and `web/js/main.js`, among others.
