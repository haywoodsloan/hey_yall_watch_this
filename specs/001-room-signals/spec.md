# Room signals

Branch `room-signals`. Three small ways to tell the room something without talking over it:
status commands with chat notes, a raised hand with a speaker queue, and a topic line.

The design source is the "Room signals decisions" artifact. Its decisions are fixed. Where it
was silent or only proposed something, the choice made here is marked **(choice)**.

The previews in `images/` are mockups. Match their layout and behavior, not their pixels.
Their toolbar is simplified: keep Quality, Stream audio, See my screen, and Noise cancelling.

## Status commands

![Status commands](images/rs-1-status-commands.png)
![Own status](images/rs-6-status-message.png)

| Command | Status | Note in chat |
| --- | --- | --- |
| `/away` | Away | is away |
| `/bathroom` | Bathroom | is in the bathroom |
| `/eating` | Eating | is eating |
| `/busy` | Busy | is busy |
| `/noisy` | Noisy room | is in a noisy room |
| `/status Back at 3` | Custom | set their status: Back at 3 |
| `/here` | Here (cleared) | is back |

- The commands join `COMMANDS` in `ui/commands.js`, so the existing list offers them, each
  with a short line such as "Set your status to Eating". **(choice)** Command names ignore
  case.
- A command isn't sent as a message. It sets the status, empties the box, and posts a note.
- **(choice)** When a command that takes no message is typed in full, one Enter runs it, though the
  list is open. Today `CommandList.key` spends the first Enter writing it in the box. Tab
  still only writes it.
- **(choice)** A command without a message runs only when it's the whole message, apart from
  spaces. `/away for lunch` is an ordinary message, and so is `/tts /away`.
- `/status` takes the rest of the box as the message, in this order: **(choice)**
  1. Turn line breaks and tabs into spaces. `cleanName` alone would drop them and join words.
  2. Clean it as a name is cleaned, without cutting it.
  3. If nothing visible is left, stop.
  4. If more than `MAX_STATUS_TEXT` (32) code points are left, stop.
  5. Set it (`customStatus`, which by itself would cut, and would give Here for invisible
     text).
- A refused `/status` changes nothing and stays in the box. The chat's error line says why:
  "Type a message after /status." when nothing visible follows it, or "A status holds 32
  characters."
- Choosing the status you already have changes nothing and posts nothing.

### Notes

- A note is a sealed chat message marked `note: true`, with the words above as its text. It
  shows in italics under the sender's name, as in the previews.
- A note is plain text: no Markdown, no links, and no read-aloud button. **(choice)**
- **(choice)** A note is quiet: no chat sound, no toast, no unread count, and no **New
  messages** button. It never moves a list you've scrolled up, your own note included. A list
  already at the newest message keeps following, so the note is seen. A screen reader still
  hears it, because the chat list is a live log.
- `chat-store.js` keeps the mark, so a note is still a note after a reload.
- A note is posted once the status has stayed for **3 seconds** **(choice)**. Only the last
  status of a quick run is posted, and a run that ends where it began posts nothing. The
  people list changes at once.
- The wait runs on the room's upkeep tick, never on a page timer, so a hidden page posts too.
- While chat can't send, the note waits. A note the server refuses (`chat_too_fast`) is
  dropped. It never lands in your box.
- A reload, a reconnect, or joining posts no note. Leaving before the 3 seconds posts none.

### Picking from the list

![Note setting](images/rs-2-note-setting.png)

- Picking a status in the people panel, Custom included, posts the same note.
- Settings, under **You**, has the switch **Post a chat note when I pick a status**, with the
  line "Typed commands always post one". It starts on and is kept in `settings.js`.
- With it off, a pick posts nothing and cancels any note still waiting.

## Raised hand and speaker queue

![Speaker queue](images/rs-3-speaker-queue.png)
![Panel hidden](images/rs-4-panel-hidden.png)

One difference from `rs-3` is deliberate: the People button shows the hand count with the
panel open too, because decision 7 says everyone sees it.

- The bottom toolbar has **Raise hand**, which reads **Lower hand** and is highlighted while
  your hand is up. It sits between the microphone group and Full screen.
- A hand is separate from status. You can be Eating with your hand up. Speaking doesn't lower
  it. **(choice)**
- Raising or lowering posts no chat note and makes no sound.
- While any hand is up, the panel shows **Waiting to speak** above People: a numbered list,
  longest wait first. With no hands up there is no section. **(choice)** A long queue
  scrolls, so it never pushes the chat off the panel.
- Each raised hand also shows a ✋ on that person's row, beside their status sign.
- You have a **Lower** link on your own entry. The room owner has one on every entry, and the
  line "You own this room, so you can lower any hand."
- **(choice)** When the owner lowers your hand, you get the toast "Priya lowered your hand."
- When the window is narrow, the bars show icons only (`app.css`):

  | Control | 860 pixels and under | 520 pixels and under |
  | --- | --- | --- |
  | People button | Icon, ✋ count, and unread count. The count is never hidden. | The same. |
  | Add a topic | A plus icon. | The same. |
  | Raise hand | Icon and words. | A hand icon, highlighted while up. |

  Each keeps its accessible name (an `aria-label`, since hidden text names nothing) and a
  `title`.
- The People button shows ✋ and the number of hands up, for everyone, whether the panel is
  out or not **(choice)**, beside the unread count.
- The owner also gets a brief toast: "✋ Priya raised a hand · only the owner sees this". It
  shows whether or not the panel is out. **(choice)** There is none for your own hand, none
  for a hand already up when you joined or became the owner, and at most one per person every
  10 seconds.

### Order

- A page says how long its hand has been up, in milliseconds, not when it went up. Each
  viewer works out the start time on its own clock, so computer clocks don't need to match.
- A viewer keeps the first start time it works out for a raise, so a resent card never
  reorders the queue. Lowering and raising again goes to the back.
- Hands raised within about a second of each other may show in a different order on
  different pages. Ties go to the lower member id. **(choice)**

### How it travels

- The hand rides in your card as `hand: {n, ms}`: which raise this is, and its age.
- A card with `pub` is its sender's whole state. **With no `hand`, the hand is down.** A box
  with `topic` has no `pub` and says nothing about the hand.
- The owner's Lower sends the person their card with `lower: n`. Their page obeys it only
  from the member the server names as owner, lowers that raise, and tells everyone. If that
  hand is already down, their page sends the owner its card again, which clears a stale
  entry.
- `n` and `lower` are whole numbers from 1 to 2147483647, and `ms` from 0 to 2147483647. A
  `hand` with a bad value counts as no hand. A bad `lower` is ignored.
- **(choice)** As with Kick, the owner's Lower on others' entries is hidden for someone who
  is reconnecting, and all of them are hidden while the owner's own connection isn't open.
  Your own stays. A focused one that is hidden passes focus on as one that disappears does.

### When people come and go

| Case | Result |
| --- | --- |
| Someone joins | They get the queue with the cards. |
| Someone leaves or is kicked | Their hand leaves the queue. |
| Their connection drops and resumes | The hand stays, in the same place. The owner's Lower for it is hidden meanwhile. Their page [catches up](#catching-up). |
| They reload the page | The hand is down. **(choice)** |
| They lose their place and rejoin | Their page keeps the hand up, at its age. **(choice)** |

## Topic line

![Topic line](images/rs-5-topic-line.png)

- With no topic there is no bar, only an **+ Add a topic** button in the top bar.
- With a topic, a bar under the top bar shows **Topic**, the text, "written by Priya" (or
  "written by you"), and **Edit**. The button in the top bar is gone.
- Anyone can edit. The newest edit wins and shows who wrote it.
- The topic is one line of at most **100 characters**, counted by code point. It is plain
  text: no Markdown and no links. On the way out and on the way in, line breaks and tabs turn
  into spaces, and then it's cleaned as a name is.
- **(choice)** Editing happens in the bar, with **Save** and **Cancel**. Enter saves and
  Escape cancels. Clicking away neither saves nor discards. The box stops at 100 characters,
  and a paste that is cut says "A topic holds 100 characters."
- **(choice)** Saving an empty box removes the topic, and the bar goes.
- Opening the editor puts focus in the box. Closing it, by Save or Cancel, puts focus on
  **Edit**, or on **Add a topic** when there is no topic.
- Saving the same text changes nothing.
- If someone else saves while you're editing, your draft stays, and a line says "Jordan
  changed the topic: …". Save replaces theirs. Cancel shows theirs. If they removed it, the
  line says "Jordan removed the topic.", and the editor stays open.
- The writer is known by member id, which the server never reuses. The name follows a rename
  while that id is in the room. Once it's gone (they left, reloaded, or lost their place and
  rejoined), the bar keeps the last name, even if the same person is back, and never says
  "written by you" for it.
- **(choice)** The topic lives only in the pages in the room. It is gone once the last one
  leaves or reloads. It isn't written to browser storage, and it posts no chat note or toast.
- **(choice)** In full screen the bar is hidden, like the top bar.

### How it travels

The topic goes in a **card box of its own**, `{status, topic: {rev, by, name, text}}`. Every
page that holds a topic can pass it on, not only its writer, so it outlasts the writer. A
topic box is sent only:

- to each member present, when its person saves, and
- to one member whose card asks for it (`wantTopic`).

Each card says which topic its sender holds, as `mark: [rev, by]`. No `mark` means none.

- A page that sees a newer mark than its own asks for that topic. After 1 second, it sends a
  card with `want` and `wantTopic` to the lowest present member id that has the newest mark.
  A mark from a [stale](#catching-up) member doesn't wait the second.
- With no answer in `ASK_MS` (3 seconds), it asks the next one that has that mark, up to
  `ASK_TRIES` times.
- So a newcomer, or a page that missed a save, gets one topic box, not one from every member.

The order:

- `rev` is one more than the highest the writer's page has seen. The higher `rev` wins. Two
  edits with the same `rev` go to the higher `by`, so every page agrees. **(choice)** "Newer"
  means the one that wins.
- A removed topic travels as empty text, so an old copy can't bring it back.
- A topic saved while reconnecting goes out too: the resumed page's card has the new mark,
  and the others ask for it.
- An edit saved before your page has heard a newer one loses. The bar then shows the winner.
- A page that rejoins the same room keeps the topic it holds.

On the way in, `rev` and `by` (in a topic or a `mark`) must be whole numbers from 1 to
2147483647, and `text` a string, or the whole topic or mark is ignored. `text` is cut at 100,
and `name` is cleaned as a name, with "Someone" for none. `status` is in the box because a
page from before this feature reads a card without one as Here.

### Catching up

A box can be lost: the server sends nothing to a member it can't reach, and a box sealed
under another `kex` doesn't open. A page asks only for what it may have missed, with the
existing card `want`:

| What happened | What the page does |
| --- | --- |
| A resumed welcome | Marks every present member stale. A card from one clears it. Those still stale after `ASK_MS` get a card with `want`. |
| A box from a member doesn't open | Marks that member stale. |
| This page's `kex` changes | Sends a card with `want` at once to each stale member, and starts their tries over. |

A stale member is asked as a member with a missing card is today (`Cards.tick`): every
`ASK_MS`, up to `ASK_TRIES` times. `RoomKeys.onChange` also fires when `kex` stays the same,
so compare it.

- The server resends cards only for a member it had marked away. A socket that drops and
  resumes before the server notices gets none (`Rooms._resume` in `rooms.py`), which the
  first row covers. When the member was marked away, the others' cards arrive by themselves
  and nothing extra is sent.
- A password change sends nothing extra unless a box failed to open.
- A card that says `want` is answered with a card, at most once every `ANSWER_MS`
  (2 seconds) for one member. An answer that limit blocks is remembered and sent when the
  2 seconds are up, not dropped. With `wantTopic`, the topic box goes with it.
- The topic box has its own 2 second limit for each member. A card answered without a topic
  doesn't delay the first topic box.

A page that was away for a password change is a limit that exists today and stays. The key
boxes it can be sent later are sealed with a `kex` or a secret it doesn't hold
(`room-keys.js`), so it gets no new keys, and no new signals, until it reloads and joins
with the password.

### Pacing and cost

The server closes a socket that sends more than 128 messages in a second, or whose address
has spent its signaling allowance: 4 MB (4,194,304 bytes) saved up, and 8 KB a second back.
The allowance counts what a page sends and what the server passes on.

- A page sends at most **32** card and topic boxes in any second, after a welcome too. The
  rest wait for later upkeep ticks. Rooms of 16 never wait.
- At most one card waits for each member, and it's sealed when sent, so it says the newest
  state.
- Chat isn't paced, so in a large room a message can overtake its sender's card. The card
  then renames it, as now.

A card costs about 820 bytes of the allowance (today about 650), and a topic box about 2,100.
For one whole room, in thousands of bytes:

| | 16 members | 64 members |
| --- | --- | --- |
| Everyone joins | 196 (today 157) | 3,300 (today 2,640) |
| One status or hand change | 12 | 52 |
| Saving a topic | 32 | 133 |
| Password change, nothing lost | 0 | 0 |
| Password change, every card lost (the worst) | 400 | 6,700 |
| One resume the server didn't notice | 25 | 105 |

- **16 members at one address** can change the password with every card lost ten times back
  to back, and then once every 49 seconds. With nothing lost, changes cost no cards.
- **32 members at one address** is the most (`signal_sockets`). Even in a room of 64, their
  share is about 1,650 when everyone joins and 3,350 for the worst password change, both
  within the allowance. The default room holds 16 (`HYWT_MAX_MEMBERS`).

## Padding

Boxes are exactly as long as what's in them, so without padding the server could tell Bathroom
from Away by the note (130 characters against 115). `pad` is a run of `0`s that evens out only
what the server mustn't tell apart:

| Box | What `pad` evens out |
| --- | --- |
| Card | The `status`, `hand`, and `pad` fields together take the same number of bytes (64) for every preset status, Here too, with a hand up or down. |
| Topic | The `status` and `pad` fields together, for every preset status. |
| Status note | The text and `pad` together, for every preset note. |

A custom status and its note aren't padded, so their length shows, as a typed message's does.
A card with a custom status still pads the hand's share: `hand` and `pad` together take the
same number of bytes, with a hand up or down. Older pages ignore `pad`: they read named fields only (`readCard`, `Chat.accept`, and
`chat-store.js`).

## Server and compatibility

**No server change is needed**, if the topic has its own box. The server passes `card` and
`chat` boxes unread. The worst cases, with four-byte characters everywhere:

| Card box | Characters | Limit |
| --- | --- | --- |
| Signature, status, hand, mark, lower, and `want` | about 650 | 1024 |
| Status and topic | 1023 | 1024 |
| Everything in one box | about 1360, so it would be dropped | 1024 |

The topic box has one character to spare. Any new field in it, or a longer cap, needs a
higher `MAX_CARD_BOX_LENGTH`, which is a server change. A test must hold the worst case.

A page from before this feature shows notes as ordinary messages, and shows no hands and no
topic. It breaks nothing. A new owner's Lower does nothing to it, since it can't raise a
hand. `window.__hywtMediaNoSignals` makes a page as one from before it, for the tests, like
the other `__hywtMediaNo…` hooks.

Card changes share the existing `STATUS_GAP_MS` throttle. [Pacing and cost](#pacing-and-cost)
covers the server's limits.

## Privacy

Update [security.md](../../docs/security.md) to say this plainly:

| | Who can read it | Kept |
| --- | --- | --- |
| Status, hand, and topic | Members. Sealed in cards, so the server can't. | Only while in the room. Your status also survives a reload, as now. |
| Status notes | Members. Sealed like any message. | **As chat: in each member's browser for up to seven days.** |

- Padding means a box's length doesn't say which preset status you set, or whether a card
  carries a hand. A custom status's length does show. The server can still tell when boxes went by and to whom, a note from most
  messages by its length, and so roughly that someone changed their status or did something
  else.
- An owner's Lower makes a longer card, so the server can tell by its length that the owner
  lowered a hand, and whose. `security.md` says so.
- A topic box has its own length, so the server can tell that a topic is set or passed on,
  and by which member.
- Unlike chat, the topic and its writer's name reach people who join later.
- A note leaves a timed record, such as "is in the bathroom", that a status sign alone
  doesn't.
- A chat message is bound to its sender. A topic passed on by others isn't: a member with a
  modified page could put another person's name under a topic, or have a huge `rev` block
  later edits. Members are trusted, as now.
- The rules for rooms without a password are unchanged.

Also update `features.md` (status, commands, hand, and topic), `protocol.md` (what a card
holds), `testing.md` (the new hook in its list), and `architecture.md`'s code map if files
are added.

## Neurodivergent accessibility

- **Say it once, quietly.** No sounds, no flashing, and no notes that count as unread.
- **No time pressure.** The queue holds your turn, so you needn't watch for a gap. A raised
  hand stays until you or the owner lowers it.
- **Predictable.** Controls keep their place. A toggle's label says what pressing it does.
  Nothing reorders except hands going up and down.
- **Words, not only signs or color.** The queue has numbers and names. Every ✋ and status
  sign has a text label for screen readers and pointers.
- **Nothing lost.** A refused command or an unfinished topic stays in its box. The whole
  topic wraps and is never truncated.
- **Low effort.** A status is one short command, and the list shows them, so there's nothing
  to remember.
- **Keyboard and screen reader.** Every control is a real button in tab order. Each Lower is
  named for its person. The People button's name includes the hand count. A topic change is
  announced politely, in full screen too. A held key acts once on Lower and Raise hand.
  When a focused Lower disappears or is hidden, focus moves to the next
  one, or to Raise hand.
- **Motion.** New elements honor `prefers-reduced-motion`.

| Control | Accessible name |
| --- | --- |
| Toolbar button | "Raise hand", or "Lower hand" while up. No `aria-pressed`, since the name changes. |
| Lower on an entry | "Lower Jordan's hand", or "Lower your hand" |
| Top bar button | "Add a topic" |
| Edit | "Edit the topic" |
| Save | "Save the topic" |
| Cancel | "Cancel editing the topic" |
| Topic box | "Room topic" |

## Out of scope

- Detecting a status, or clearing one by timer.
- Reordering the queue, calling on someone, or lowering all hands.
- A sound or desktop notification for hands or topics, and a keyboard shortcut.
- Topic history, Markdown in topics, or an owner-only topic.
- Keeping a topic for an empty room.
- Any server, protocol-constant, or hosting change.

## Acceptance criteria

Unless a line says otherwise, "everyone" means every page of this version in the room.

### Status

1. Typing `/ea` lists `/eating` with its line. Picking it and pressing Enter sets Eating for
   everyone, empties the box, and sends no message reading `/eating`.
2. With `/away` typed in full and the list open, one Enter sets Away. So for every command
   without a message.
3. Each command in the table sets its status and, after 3 seconds, posts its note, in
   italics, under the sender's name, on every page.
4. `/status Back at 3` shows "Back at 3" in the people list and posts "set their status: Back
   at 3". `/status Back`, a line break, and `at 3` does the same.
5. `/status` alone, or with only invisible characters, changes nothing, posts nothing, stays
   in the box, and shows "Type a message after /status." A 33-character message does the same
   with "A status holds 32 characters."
6. `/away for lunch` and `/tts /away` are sent as messages and change no status.
7. Five status changes within 3 seconds post at most one note. Away and back to Here within 3
   seconds posts none.
8. A hidden page posts its note.
9. A pick from the list posts a note. With the setting off it doesn't, and a typed command
   still does.
10. A pick with the setting off, made while a note waits, cancels that note.
11. The setting starts on and survives a reload.
12. A note adds no unread count, toast, chat sound, or New messages button. A list scrolled
    up doesn't move, for your own note too. A list at the newest message follows it.
13. A note stays italic after a reload, and a custom status with Markdown or a link shows as
    typed.
14. A refused note doesn't appear in the sender's box.
15. Reloading with a status set posts no new note.

### Hand and queue

16. Raise hand adds you to Waiting to speak on every page, and the button reads Lower hand.
    No note and no sound.
17. Three hands show as 1, 2, 3 in the order raised, when raised 2 seconds apart, even with
    one page's clock set an hour off.
18. Someone who joins later sees the same queue in the same order.
19. A non-owner sees Lower only on their own entry. The owner sees it on every entry, except
    that of someone reconnecting. While the owner's connection isn't open, the owner sees it
    only on their own entry.
20. The owner's Lower removes the hand everywhere and tells that person. A `lower` from
    anyone else changes nothing.
21. A held Enter on Lower lowers one hand. In full screen, the toolbar shows when focus moves
    to Raise hand. When a focused Lower is used, disappears, or is hidden, focus moves to the next Lower, or
    to Raise hand.
22. Status and hand change independently.
23. The People button shows the hand count on every page, with the panel out and hidden. At
    zero it shows nothing.
24. Only the owner gets the toast, at most one per person every 10 seconds, and never for
    their own hand or one already up when they joined or became the owner.
25. A hand survives a dropped and resumed connection in place, and a rejoin after a lost place
    at its age. It's gone after that person leaves, is kicked, or reloads.
26. With a hand up, its person saves a topic and someone joins. The hand and its place stay
    on every page, the newcomer's too.
27. A `hand` or `lower` out of range changes nothing but what "How it travels" says.

### Topic

28. With no topic there is no bar, and there is an Add a topic button.
29. A saved topic shows on every page with its writer, the button is gone, and the change is
    announced politely.
30. Anyone can edit it. After two edits at once, every page shows the same one.
31. A topic saved while the page is reconnecting, with another saved by someone else
    meanwhile, ends with every page showing the same one.
32. A newcomer sees the topic, also after its writer has left.
33. The writer's name follows a rename. After they leave or rejoin, the last name stays.
34. Saving an empty topic removes it everywhere, and a newcomer doesn't get the old one back.
35. A draft survives someone else's save, and the line says who changed it. After a removal it
    says "Jordan removed the topic."
36. Opening the editor focuses the box. Save or Cancel moves focus to Edit, or to Add a topic
    when there is no topic.
37. A topic with markup shows as plain text, and it holds at most 100 characters.
38. A card box with the longest status, name, and topic in four-byte characters is at most
    1024 characters, and it arrives.
39. A topic with a line break or tab shows a space there, also when another page sent it
    unclean.

### Catching up and limits

40. A status, hand, or topic changed just before one page gets a new password's keys reaches
    that page: the test delays its key box past the change.
41. A viewer's socket drops and resumes before the server marks it away. Meanwhile someone
    raises a hand and saves the room's first topic. Within 5 seconds of the resume, the viewer
    shows both.
42. An answer blocked by `ANSWER_MS` is sent once 2 seconds have passed.
43. In a unit test with 16 members and a counted `send`: a password change with nothing lost
    sends no card or topic boxes. With every card lost, the room sends at most 480 cards and
    450,000 bytes, counted in and out, and every page ends up current.
44. In a unit test with 64 members: no page sends more than 32 card and topic boxes in any
    second, after a welcome or a status change. A newcomer gets one topic box. A resume the
    server marked away sends no card with `want`, and one it didn't sends at most 63.

### Privacy

45. Cards that differ only in preset status, Here too, or in whether a hand is up, are the
    same length. So are topic boxes that differ only in preset status, and the notes for every
    preset.
46. No status, note, hand, or topic text appears in the clear in anything sent to the server.

### Compatibility and quality

47. Nothing under `server/` or `infra/` changes.
48. In a browser test with one page on `__hywtMediaNoSignals`, that page keeps showing a
    person's status after they save a topic, and shows notes as messages with no errors.
49. Every new control works by keyboard alone and has the accessible name in the table above.
50. At 360 pixels wide, the top bar, the toolbar, the topic bar, and the queue fit without
    sideways scrolling. The hand count shows, and each icon-only button keeps its accessible
    name.
51. `docs/features.md`, `docs/protocol.md`, and `docs/security.md` describe the feature,
    `docs/testing.md` lists `__hywtMediaNoSignals`, `docs/architecture.md` lists any new file,
    and the lint, unit, server, and browser tests pass.

## Checks only a person can do

1. Compare the built page with `rs-1` to `rs-6`.
2. With a screen reader, raise a hand, lower someone's, edit the topic, and hear a note.
   Is anything said twice, or too much?
3. On a real phone and in full screen, can you find the queue and the hand count?
4. In a real call of four or more, do the owner's toasts and the chat notes help, or
   distract?
5. Ask someone who is neurodivergent whether the queue, the notes, and the topic bar feel
   calm and clear.
