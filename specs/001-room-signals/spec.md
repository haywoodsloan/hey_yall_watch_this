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
- **(choice)** A command without a message runs only when it's the whole message, apart from
  spaces. `/away for lunch` is an ordinary message, and so is `/tts /away`.
- `/status` takes the rest of the box as the message, cleaned as the picker's is
  (`customStatus`). Line breaks become spaces.
- `/status` with no message changes nothing and stays in the box. **(choice)**
- **(choice)** A message over `MAX_STATUS_TEXT` (32 characters) isn't cut. Nothing changes,
  the text stays in the box, and the chat's error line says "A status holds 32 characters."
- Choosing the status you already have changes nothing and posts nothing.

### Notes

- A note is a sealed chat message marked `note: true`, with the words above as its text. It
  shows in italics under the sender's name, as in the previews.
- A note is plain text: no Markdown, no links, and no read-aloud button. **(choice)**
- **(choice)** A note is quiet: no chat sound, no toast, and no unread count. A screen reader
  still hears it, because the chat list is a live log.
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
- The owner's Lower sends the person their card with `lower: n`. Their page obeys it only
  from the member the server names as owner, lowers that raise, and tells everyone. If that
  hand is already down, their page sends the owner its card again, which clears a stale
  entry.
- The owner's Lower is disabled for someone who is reconnecting, as Kick is. **(choice)**

### When people come and go

| Case | Result |
| --- | --- |
| Someone joins | They get the queue with the cards. |
| Someone leaves or is kicked | Their hand leaves the queue. |
| Their connection drops and resumes | The hand stays, in the same place. |
| They reload the page | The hand is down. **(choice)** |
| They lose their place and rejoin | Their page keeps the hand up, at its age. **(choice)** |

## Topic line

![Topic line](images/rs-5-topic-line.png)

- With no topic there is no bar, only an **+ Add a topic** button in the top bar.
- With a topic, a bar under the top bar shows **Topic**, the text, "written by Priya" (or
  "written by you"), and **Edit**. The button in the top bar is gone.
- Anyone can edit. The newest edit wins and shows who wrote it.
- The topic is one line of at most **100 characters**, cleaned as names are, and counted by
  code point. It is plain text: no Markdown and no links.
- **(choice)** Editing happens in the bar, with **Save** and **Cancel**. Enter saves and
  Escape cancels. Clicking away neither saves nor discards. The box stops at 100 characters,
  and a paste that is cut says "A topic holds 100 characters."
- **(choice)** Saving an empty box removes the topic, and the bar goes.
- Saving the same text changes nothing.
- If someone else saves while you're editing, your draft stays, and a line says "Jordan
  changed the topic: …". Save replaces theirs. Cancel shows theirs.
- The writer's name follows a rename. After they leave, the bar keeps their last name.
- **(choice)** The topic lives only in the pages in the room. It is gone once the last one
  leaves or reloads. It isn't written to browser storage, and it posts no chat note or toast.
- **(choice)** In full screen the bar is hidden, like the top bar.

### How it travels

The topic goes in a **card box of its own**, `{status, topic: {rev, by, name, text}}`, sent
to each member present when you save, and to a member who joins or comes back. Every page
that holds a topic passes it on, not only its writer. So it outlasts the writer.

- `rev` is one more than the highest the writer's page has seen. The higher `rev` wins. Two
  edits with the same `rev` go to the higher member id, so every page agrees. **(choice)**
- A removed topic travels as empty text, so an old copy can't bring it back.
- A page ignores a `rev` that isn't a whole number from 1 to 2147483647, and cleans the
  name and text on the way in.
- An edit saved before your page has heard a newer one loses. The bar then shows the winner.
- `status` is in the box because a page from before this feature reads a card without one as
  Here.

## Server and compatibility

**No server change is needed**, if the topic has its own box. The server passes `card` and
`chat` boxes unread. Measured worst case (four-byte characters everywhere):

| Card box | Characters | Limit |
| --- | --- | --- |
| Signature, status, hand, and lower | about 574 | 1024 |
| Status and topic | 1023 | 1024 |
| Everything in one box | 1362, so it would be dropped | 1024 |

The topic box has one character to spare. Any new field in it, or a longer cap, needs a
higher `MAX_CARD_BOX_LENGTH`, which is a server change. A test must hold the worst case.

A page from before this feature shows notes as ordinary messages, and shows no hands and no
topic. It breaks nothing. A new owner's Lower does nothing to it, since it can't raise a
hand.

Card changes share the existing `STATUS_GAP_MS` throttle, and the existing signaling and chat
limits count them.

## Privacy

Update [security.md](../../docs/security.md) to say this plainly:

| | Who can read it | Kept |
| --- | --- | --- |
| Status, hand, and topic | Members. Sealed in cards, so the server can't. | Only while in the room. Your status also survives a reload, as now. |
| Status notes | Members. Sealed like any message. | **As chat: in each member's browser for up to seven days.** |

- The server can tell that a box went by, when, and roughly how long it was.
- A note leaves a timed record, such as "is in the bathroom", that a status sign alone
  doesn't.
- A chat message is bound to its sender. A topic passed on by others isn't: a member with a
  modified page could put another person's name under a topic, or have a huge `rev` block
  later edits. Members are trusted, as now.
- The rules for rooms without a password are unchanged.

Also update `features.md` (status, commands, hand, and topic), `protocol.md` (what a card
holds), and `architecture.md`'s code map if files are added.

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
  named for its person ("Lower Jordan's hand"). The People button's name includes the hand
  count. A topic change is announced politely. When a focused Lower disappears, focus moves
  to the next one, or to Raise hand.
- **Motion.** New elements honor `prefers-reduced-motion`.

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
2. Each command in the table sets its status and, after 3 seconds, posts its note, in
   italics, under the sender's name, on every page.
3. `/status Back at 3` shows "Back at 3" in the people list and posts "set their status: Back
   at 3".
4. `/status` alone changes nothing and posts nothing. A 33-character message changes
   nothing, stays in the box, and shows the error.
5. `/away for lunch` is sent as an ordinary message and changes no status.
6. Five status changes within 3 seconds post at most one note. Away and back to Here within 3
   seconds posts none.
7. A hidden page posts its note.
8. A pick from the list posts a note. With the setting off it doesn't, and a typed command
   still does.
9. The setting starts on and survives a reload.
10. A note adds no unread count, toast, or chat sound. It stays italic after a reload, and a
    custom status with Markdown or a link shows as typed.
11. A refused note doesn't appear in the sender's box.
12. Reloading with a status set posts no new note.

### Hand and queue

13. Raise hand adds you to Waiting to speak on every page, and the button reads Lower hand.
    No note and no sound.
14. Three hands show as 1, 2, 3 in the order raised, when raised 2 seconds apart, even with
    one page's clock set an hour off.
15. Someone who joins later sees the same queue in the same order.
16. A non-owner sees Lower only on their own entry. The owner sees it on every entry.
17. The owner's Lower removes the hand everywhere and tells that person. A `lower` from
    anyone else changes nothing.
18. Status and hand change independently.
19. The People button shows the hand count on every page, with the panel out and hidden. At
    zero it shows nothing.
20. Only the owner gets the toast, once per raise, never for their own hand or one raised
    before they joined.
21. A hand survives a dropped and resumed connection in place. It's gone after that person
    leaves, is kicked, or reloads.

### Topic

22. With no topic there is no bar, and there is an Add a topic button.
23. A saved topic shows on every page with its writer, and the button is gone.
24. Anyone can edit it. After two edits at once, every page shows the same one.
25. A newcomer sees the topic, also after its writer has left.
26. Saving an empty topic removes it everywhere, and a newcomer doesn't get the old one back.
27. A draft survives someone else's save, and the line says who changed it.
28. A topic with markup shows as plain text, and it holds at most 100 characters.
29. A card box with the longest status, name, and topic in four-byte characters is at most
    1024 characters, and it arrives.

### Compatibility and quality

30. Nothing under `server/` or `infra/` changes.
31. With a page from before this feature in the room, its status still shows right after a
    topic is saved, and it shows notes as messages with no errors.
32. No status, note, hand, or topic text appears in the clear in anything sent to the server.
33. Every new control works by keyboard alone and has the accessible name given above.
34. At 360 pixels wide, the toolbar, the topic bar, and the queue fit without sideways
    scrolling.
35. `docs/features.md`, `docs/protocol.md`, and `docs/security.md` describe the feature, and
    the lint, unit, server, and browser tests pass.

## Checks only a person can do

1. Compare the built page with `rs-1` to `rs-6`.
2. With a screen reader, raise a hand, lower someone's, edit the topic, and hear a note.
   Is anything said twice, or too much?
3. On a real phone and in full screen, can you find the queue and the hand count?
4. In a real call of four or more, do the owner's toasts and the chat notes help, or
   distract?
5. Ask someone who is neurodivergent whether the queue, the notes, and the topic bar feel
   calm and clear.
