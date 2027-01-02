# Chat extras

Two things to put in the chat besides text: a poll, and a pasted picture that stays covered
until you choose to see it.

Design source: [Chat extras decisions](https://claude.ai/artifact/S85LB62r7EAK6BdD3Hivzm). Its
decisions are fixed, and so are the owner's later answers on votes and colors. Where both were
silent or not yet agreed, the choice made here is marked **(choice)**.

| Mockup | Shows |
| --- | --- |
| [Poll form](images/cx-1-poll-form.png) | The question, the choices, **Let others add choices**, and the timer. |
| [Voting](images/cx-2-poll.png) | Counts, with a check on your own choice. |
| [Creator's view](images/cx-2b-poll-creator.png) | The time left and **Close poll**. |
| [Closed poll](images/cx-2c-poll-closed.png) | The final counts. |
| [Hidden picture](images/cx-3-picture-hidden.png) | The cover. |
| [Shown picture](images/cx-4-picture-shown.png) | The picture, with **Hide**. |

The mockups are simplified. Match their layout and behavior, not their pixels. Their toolbar
lacks **Quality**, **Stream audio**, and **See my screen**: keep them. Where a mockup and this
text differ, follow this text.

## Words used here

| Word | Means |
| --- | --- |
| Creator | The person who posted a poll. |
| Added choice | A choice someone wrote into a posted poll. |
| Cover | The flat block over a picture you haven't chosen to see. |
| Tray | The place above the chat box that holds a pasted picture until you send it. |
| Person ID | The lasting ID of a browser ([security](../../docs/security.md#identity-across-rooms)). |
| Present | In the room and not reconnecting, yourself included. |

## What the chat does today

- A message is sealed in the browser and sent as `chat {box}`, at most 8,192 characters. The
  server passes it to everyone present, the sender too, so all pages have the same order.
- A page that resumes gets the room's last messages again: those of the last 40 seconds, at most
  64 of them and 256 KB. Someone who joins fresh gets none.
- Each browser keeps the messages it received as plain text. A room's messages no longer show
  seven days after they were last written (`chat-store.js`).
- Messages count against the `CHAT` allowance by bytes times people present: 1 MB saved up, and
  4 KB a second back.
- `/` opens a list of commands (`ui/commands.js`).
- The box takes only text from a paste (`ui/plain-box.js`), and puts a fence around code
  (`ui/code-paste.js`). Pasting a picture does nothing.
- A picture written in Markdown is only ever a link. That stays.

## Polls

### Starting one

`/poll` is the only way in. There is no new button. It joins `COMMANDS` with the line "Ask the
room a question".

- `/poll` and Enter opens the form and empties the box. One Enter is enough with the list open,
  as for `/away`.
- `/poll What next?` opens the form with the question filled in. **(choice)** Otherwise it would
  go out as a message. If there's a draft, this replaces only its question.
- `/tts /poll` is an ordinary message.

The form is one of the page's dialogs (`.dialog`), so it also works in full screen. **(choice)**

| Part | Rules |
| --- | --- |
| **Question** | 1 to 200 characters. **(choice)** |
| Choices | 1 to 60 characters each, at most 10. **(choice)** There is always one empty box at the end, "Add a choice", until there are 10. |
| **Let others add choices** | A switch. Starts off. |
| **Timer** | **Off**, **1 min**, **5 min**, or **Custom**. Starts at **Off**. **(choice)** |
| Custom | Whole minutes, 1 to 120. **(choice)** |
| **Cancel** and **Post poll** | Escape is **Cancel**. |

- A poll needs two choices. With **Let others add choices** on, it needs none. **(choice)**
- Empty choice boxes are left out. Text that's too long is never cut while you write.
- The first problem shows in the form's error line and takes the focus: "Write a question.", "A
  question holds 200 characters.", "Write at least two choices.", "A choice holds 60
  characters.", "Two choices are the same.", or "Set the timer from 1 to 120 minutes."
- Two choices are the same when, once cleaned, they differ only in case (`sameChoice`):
  `toLowerCase()` of both, without a locale, is the same.
- In a text box, Enter moves to the next one and never posts. **(choice)**
- Cancel keeps what you wrote, and the next `/poll` shows it again. Posting, leaving the room,
  or a reload clears it. **(choice)**
- **Post poll** keeps the form open until the server passes the poll back. If it's refused, the
  form stays, with the reason. While chat can't send, the button is off. **(choice)**
- Meanwhile the form says "Posting…", its boxes are locked, and **Cancel** reads **Close**,
  because the poll may already be on its way. **Close** only closes the form. The poll still
  shows in the chat if it's passed on. If it's refused after that, the chat's error line says
  why, and the poll comes back as the draft, unless you've started another. **(choice)**
- If the connection drops meanwhile, the poll goes again after the next welcome under the same
  id, as a message does, so it's never posted twice.

Questions and choices are plain text on one line: no Markdown and no links. They're cleaned on
the way out and on the way in, as a topic is (`cleanTopic`), each to its own length. A choice is
also brought to one Unicode form (NFC) before it's cut (`cleanChoice`).

### Voting

- A poll is a message from its creator. Each choice is a button with its text, its count, and a
  bar. The bar's length is the choice's share of all votes.
- You have one vote. Pressing a choice votes for it, and pressing another moves your vote. Your
  choice has a check mark.
- Pressing your own choice again does nothing. A vote can be moved but not taken back.
  **(choice)**
- The check and the counts change when the server passes your vote back, as a message shows.
  Until then the pressed choice looks pressed, and the others can't be pressed.
- Everyone sees the counts from the start, before voting too. **(choice)**
- No name is ever shown beside a vote or an added choice, in a tooltip or to a screen reader
  either.
- The line under the choices says "5 votes · closes in 4:12", or only "5 votes" with no timer.
- While chat can't send, the choices can't be pressed. Nor can they on a poll the page is
  [catching up](#coming-back) on.
- A choice that can't be pressed is `aria-disabled`, never `disabled`, so it keeps the focus and
  can still be read.

### Adding a choice

With the switch on, **+ Add your own choice** shows under the choices. Pressing it opens a box
in its place, with **Add** and **Cancel**. Enter adds and Escape cancels.

- Adding a choice also votes for it. **(choice)**
- If it's the same as a choice that's there (`sameChoice`), you vote for that one.
- Each page applies `sameChoice` to what arrives too. So two people who add the same text at
  once, in any case, make one choice, spelled as the first to arrive.
- A poll holds 10 choices in all. Then the button goes. **(choice)** If someone else's choice
  took the last place first, or the poll already counts 200 people, the line under the poll says
  "This poll is full." and your vote stays where it was.
- A choice that's too long stays in its box, with "A choice holds 60 characters."
- Added choices come after the creator's, in the order they arrived. One that loses its votes
  stays, at 0.

### Closing

- Only the creator has **Close poll**. One press closes it for everyone, and it can't be opened
  again. **(choice)**
- The timer starts when the poll reaches each page, and each page closes it by itself. Nobody
  has to be there, and computer clocks don't need to match.
- When the time is up, the choices can't be pressed and the line says "Closing…". Votes that
  arrive in the next 5 seconds still count. Then the poll is closed. **(choice)** A page without
  a connection at that moment keeps saying "Closing…" until it's back and has [caught
  up](#coming-back).
- After a close from the creator, votes that come later in the server's order don't count, so
  every page that was there has the same result. See [order](#order).
- A closed poll shows "Closed · 5 votes", or "Closed · no votes". The bars and your check stay.

**If the creator leaves, the poll stays open.** **(choice)** People can still vote, and a timer
still ends it. The creator is known by person ID, so they can still close it after a reload or a
rejoin in the same browser. Nobody else can, not even the room's owner. A page that was away may
learn from others that a poll has closed, under the strict rules in [coming back](#coming-back).
A poll with no timer whose creator never comes back stays open, which harms nothing.

### One vote per browser

A vote belongs to a person ID, which a browser keeps across reloads, rejoins, renames, and tabs.

- A member whose card hasn't arrived yet is counted under the tag `chat.js` gives them. When the
  card comes, the two become one person with one vote. A **Close poll** from such a member waits
  for the card. When this page starts a new membership, it drops votes still under a tag, since
  their card can't come anymore. Their people's answers bring them back under the person ID.
- Votes by people who leave or are kicked still count. **(choice)**
- Two tabs of one browser share a vote, and both show it.
- Before a vote goes out, its `n` and choice are stored with the poll. If you reload before it
  comes back, the page sends it again under the same `n`, once it has caught up, if the poll is
  still open and its time isn't up. So your next vote always has a higher `n`. A vote that was
  refused, came too late, or came back is no longer waiting, so a reload doesn't send it. Its `n` stays used.
- Another browser, a private window, or a changed page can vote again. Nothing in the page can
  stop that without the server learning who people are.

### In the chat

- A new poll counts as a message: the chat sound, the unread count, **New messages**, and a
  toast, "Sam: Poll: What next?".
- A vote, an added choice, and a close are quiet: no sound, toast, unread count, or **New
  messages**, and they never move a list you've scrolled up. **(choice)**
- A poll's speaker button reads its question and choices, never the counts. A poll is never read
  by itself. **(choice)**
- Someone who joins later doesn't see an earlier poll, as with any message.

## Pasted pictures

### Before sending

- Pasting a picture in the chat box puts it in the tray, with a small preview and **Remove**.
  Send or Enter sends it. Nothing goes out on the paste itself, so a screenshot pasted by
  mistake can be taken back. **(choice)**
- If the clipboard holds text too, the text is pasted as today and the picture is ignored. Word
  processors and spreadsheets copy both. **(choice)** Code still gets its fence.
- The tray holds one picture. Another paste replaces it. From several files, the first picture
  counts. **(choice)**
- Text in the box goes as a message of its own, right after the picture. **(choice)** A command
  in the box only runs, and the picture stays in the tray.
- Leaving the room empties the tray.
- While the picture is being shrunk, the tray says "Getting the picture ready…" and Send is off.

PNG, JPEG, WebP, GIF, and BMP will do. **(choice)** Browsers paste a copied picture as PNG. An
animated one is sent as its first frame. The page reads the picture's size from the file before
it decodes anything. When it can't be sent, the chat's error line says why:

| Problem | Words |
| --- | --- |
| It's another type, SVG included, or can't be decoded | "That picture can't be read." |
| The file is over 50 MB, or the picture over 100 megapixels | "That picture is too large." |
| It can't be made small enough | "That picture can't be made small enough to send." |

### Shrinking

Your browser always draws the picture again and encodes the copy, even a small one. So where and
when a photo was taken, and anything else hidden in the file, is never sent.

- A photo is first turned the way its file says, and then measured, so it arrives upright.
- Some browsers can be set to put noise in what a page reads from a canvas. Before the first
  picture, the page draws a few known pixels and reads them back. If they differ, it sends no
  picture and says "That picture can't be read."
- The copy is WebP, or JPEG where the browser can't make WebP. Transparent parts become white.
  **(choice)**
- Its longest side is at most 800 pixels, and it's never made larger. **(choice)** The chat is
  300 pixels wide, and this stays sharp on a dense screen.
- The browser lowers the quality first and then the size until the copy fits, down to a longest
  side of 80 pixels. No side goes under 1 pixel.

What fits follows from the chat allowance. A picture may use 240,000 bytes of the saved-up
1,048,576, counting every copy, and a box holds at most 32,768 characters. **(choice)**

| People present | Picture |
| --- | --- |
| Up to 7 | About 24 KB |
| 16 | About 11 KB |
| 64 | Under 3 KB |

So with a full allowance, four pictures can go back to back from one address in any room, and
there's still room for messages, votes, and a close. After that, one fits about every minute. If
people joined since the paste, Send shrinks the picture again first.

### The cover

- Every picture arrives covered, your own too. **(choice)** The cover has the picture's shape
  and says "Picture · click to show".
- Pressing it shows the picture in the same place, with **Hide** under it. **Hide** covers it
  again. Nothing moves when the picture shows or hides, because the space for **Hide** is always
  kept.
- The cover is at least 180 pixels wide and 64 tall, whatever the picture's shape, so its words
  always fit. A smaller or thinner picture shows in the middle of that space, on `raised`.
  **(choice)**
- Showing and hiding is yours alone. Nobody is told.
- The cover is `raised` with 20% of the picture's most common color mixed in. **(choice)** So
  the base color comes from the theme, a bright picture never makes a bright block, and it fits
  light and dark themes alike. Its words are in `text`, with a contrast of at least 4.5 on any
  picture's color in all eleven themes. The mockup's stronger color wouldn't keep that.
- A picture is as wide as the chat allows and at most 320 pixels tall. It's never stretched past
  its own size.
- The picture isn't decoded until you press the cover. Its canvas is only as large as it shows.
  **Hide** lets the canvas go, and so does the message leaving the list. A shown picture that's
  scrolled out of sight lets go of it too, and is drawn again as it comes back. Its space stays.

### In the chat

- A picture counts as a message. Its toast says "Priya: Picture", and it has no speaker button.
- **Pictures aren't kept after a reload.** **(choice)** They stay in the page's memory only, at
  most 24 KB for each of the 200 messages it holds. For `trimMessages`, a picture counts as the
  7 characters of "Picture", which is all that's stored. After a reload, their place says
  "Picture, not kept after a reload."
- If a picture can't be opened, its place says "This picture can't be shown."

## How it travels

Polls, votes, closes, and pictures go in `chat` boxes, sealed like a message and bound to the
room and the sender. The order is the server's, as for messages. Catching up goes in `card`
boxes, sealed for one member, as the topic does. There is no new message type.

| Box | Holds |
| --- | --- |
| Poll | `{id, text, poll: {question, choices, others, ms?}}`. `text` is "Poll: " and the question, for a page from before polls. |
| Vote | `{id, vote: {poll, n, choice}, pad}`. `choice` is the text, so an added choice needs nothing more. |
| Close | `{id, close: <poll id>}` |
| Picture | The picture's bytes as they are, after a short header with its id, type, size in pixels, and main color. |

- `n` is a whole number from 1 to 2147483647 that rises with each vote a person casts in a poll.
  The highest counts, and with equal ones the cleaned `choice` that sorts first by plain code
  units (`<`), without a locale. So a vote sent again or replayed changes nothing.
- A vote with an unknown `choice` counts only if the poll lets others add choices and has room.
- Votes and closes have no `text`, and a picture isn't JSON, so an older page ignores them
  without an error.
- A page checks everything it opens: types, lengths, counts, and ranges. It ignores what doesn't
  fit, and votes for a poll it doesn't hold.
- When a picture arrives, the page walks through its bytes without decoding them. It takes only
  a WebP or a JPEG with exactly one frame. Every size the file declares must be the header's,
  and at most 800 pixels a side: in a WebP, the extended canvas and the frame, and in a JPEG,
  the one frame header. An animated file, one with a second frame header, or one cut short isn't
  taken. So a small file can't unpack into a huge picture.
- A picture is drawn on a canvas. The Content-Security-Policy doesn't change.

### Order

A box sealed under a key the page doesn't hold yet waits up to 15 seconds for it, while later
ones open (`Chat.open`). So boxes can open out of order. Polls don't depend on that:

- A page numbers every `chat` box as it arrives, before opening it, and notes the time.
- Votes, added choices, and closes count by that number, whenever they open. A vote with a lower
  number than the close counts, and one with a higher number doesn't. The timer goes by when a
  vote arrived. One the server [sends again](#server) after a resume counts whatever the timer
  says, since no page sends a vote after its time is up.
- A vote for an unknown poll waits while an earlier box does.
- A poll isn't finished while a box that arrived before its end still waits for a key, for 15
  seconds at most (`WAIT_MS`). Until then it says "Closing…" and keeps its votes.
- The server and the page can't tell a vote from a message before it opens, so they share one
  queue. The chat's queue gets a limit of its own, `MAX_WAITING_CHATS`: 128 boxes, with at most
  262,144 characters in all. The oldest goes first. `MAX_WAITING_BOXES` stays 32, because marks
  use it too (`marks.js`).

### Coming back

After a welcome, a page may have missed something. It asks about the newest three polls it holds
whose votes it hasn't [let go of](#letting-go-of-votes). **(choice)** It asks with `askPolls`, a
list of their ids, in the cards it already sends everyone after a welcome. A card it sends a
member in the next 10 seconds lists the polls that member hasn't answered yet, at most once
every 3 seconds, so a lost one is made good by the cards' own asking again (`Cards.tick`).

Until the creator answers that a poll is open, or the 10 seconds end, the asker can't vote on it, and
a vote still waiting isn't sent. A creator who is catching up on that poll answers once they
have, if that's within the asker's 10 seconds, and otherwise not at all.

A page that holds such a poll, open or closed, answers the asker alone, with one box for each
poll:

`{poll: {id, n, choice, at, closed}, pad}`

- It holds nothing but the poll and `pad`. Today `received` in `cards.js` reads a box without a
  `status` as Here, so it must read the poll and stop there. An answer never changes anyone's
  status, hand, or topic.
- Someone who hasn't voted answers with `n` 0 and no `choice` or `at`. Any other `n` outside 1
  to 2147483647 makes the whole answer ignored.
- It says the answerer's own vote as it counted, that choice's place in the list, and whether
  the poll has closed. Nobody says anyone else's vote.
- Every answer is the same length, at most 600 characters. That fits `MAX_CARD_BOX_LENGTH`
  (1,024).
- A page answers one member at most once every 2 seconds, and after 3 answers at most once a
  minute, until that member joins as a new one or comes back from away. An ask in between waits
  its turn. Answers go through `post` in `cards.js`, so its 32 boxes a second hold.

What the asker does with them:

- It takes answers only from members it asked, only about polls it asked about, and only for 10
  seconds after its welcome. Any other answer changes nothing. So a page that never left can't
  be told that a poll has closed.
- When the 10 seconds are over, it decides. If the creator answered, only their word on closing
  counts. If they didn't, one other member's word is enough. A creator who is reconnecting can't
  answer, so they count as absent.
- Votes in the answers count even if the poll's time is over, by the same `n` rule.
- It puts added choices at the places the answers give.
- Someone who was away at the welcome is asked when they come back, with 10 seconds of their
  own. Those don't hold up voting or closing.

The answers don't touch the chat allowance or what the room holds for a resume. With 16 people
and three polls, one return costs about 61 KB of signaling in all, spread over those who answer.

A poll that reaches a page late, after a resume, may have started up to 40 seconds before. That
page stops taking its own person's vote as if the poll had started when the connection dropped.
It counts others' votes until the full time has passed since the poll arrived, so it can close
up to 40 seconds after the others.

**Limits that stay,** on the page of someone who was away:

- The vote of someone who voted and left meanwhile is missing, so the count can be lower.
- An added choice that nobody votes for now can be missing. If someone votes for it later, it
  comes last. So the list can also take a choice that's an eleventh elsewhere.
- A vote whose person's card never came is missing after a new membership, unless they answer.
- Only the newest three polls are asked about.
- Someone who loads the page again over a minute after a poll's time ran out keeps the count
  that they had.
- In a room much larger than the default 16, a resume on a slow connection can pass the 256
  messages the server queues for one socket, and the socket drops.

### Letting go of votes

A page deletes the others' votes of a closed poll, and keeps the counts, once it has been
connected for a minute since the close and isn't catching up. Time offline or asleep doesn't
count. Until then, what it hears by catching up can still correct the counts, quietly. Afterward
nothing changes them.

### Refusals

`chat_too_fast` comes back for the oldest box still waiting, as today.

| Refused | What happens |
| --- | --- |
| A poll | The form stays open and says why. |
| A vote or an added choice | The line under the poll says "Your vote wasn't counted. Wait a moment and try again." The text of an added choice stays in its box. |
| A close | The same line says "The poll is still open. Wait a moment and try again." |
| A picture | It goes back to the tray if that's empty, and the chat's error line says why. |

The page never sends a refused picture again by itself: the server counts a refused message's
bytes against the signaling allowance, which closes the socket when it runs out.

## Server

| Change | Why |
| --- | --- |
| `MAX_CHAT_BOX_LENGTH` goes from 8,192 to 32,768 | A picture needs it. |
| `MAX_TEXT_BOX_LENGTH`, 8,192, is new and mirrored | The page's limit for any box but a picture. |
| `CHAT_HELD_MESSAGES` goes from 64 to 128 | A busy vote mustn't push messages out of what a resume gets. |
| A message the server sends again after a resume carries `again: true` | The page knows by it what makes no sound and isn't announced. Today that's any message within a second of the welcome (`REPLAY_MS`), too short for many pictures. |
| `CHAT_BURST` and `CHAT_PER_SECOND` move to `protocol.py`, unchanged, and are mirrored on the page | The page sizes pictures by them. |
| `pictures: true` in the welcome | The page offers pictures only then. |

- The allowances, the 256 KB a room holds, and the 64 KB limit on any message don't change. So
  the most that one visitor can cost the site, and the most memory a room takes, stay the same.
- `test_a_full_room_can_talk_and_chat_alone_never_closes_a_socket` in
  `server/tests/test_limits.py` wants seven of the longest boxes at once in a room of 16, which
  32,768 characters breaks. Its new rule is: seven of the longest text boxes
  (`MAX_TEXT_BOX_LENGTH`), or four pictures at the page's 240,000 bytes, and at least one box of
  `MAX_CHAT_BOX_LENGTH`. Its other checks stay.
- The comment on `chat` in `limits.py` says that the longest message costs about 130 KB in a
  full room. That stays true of text. It must add what a picture costs, and that a box of the
  full length costs about 525 KB there.
- A page still takes at most 8,192 characters for a box that isn't a picture, and 1,000
  characters of text.
- With an older server, pasting a picture does nothing, as today. Polls work, and `REPLAY_MS`
  still decides what makes no sound. An older page ignores `again`.
- No new service, port, header, setting, or log line.

An older page shows a poll as the message "Poll: What next?", with no way to vote. It shows no
pictures. `window.__hywtMediaNoExtras` makes a page one from before both, for the tests.

## What is secret, and what isn't

[security.md](../../docs/security.md) must say this plainly:

| | On screen | In the browsers of people in the room | The server |
| --- | --- | --- | --- |
| The question, the choices, and the counts | Everyone | Yes | Can't read them |
| **Who voted for what** | **Nobody** | **Yes, until about a minute after the poll closes, or, for someone who left first, until the clean-up below** | Can't read it |
| Which member voted, when, and how often | Nobody | Yes, as above | **Can tell**, from each box's sender, time, and length |
| A picture | Whoever presses the cover | Yes, covered or not | Can't read it, but can tell it's a picture and its rough size |

- **Votes aren't shown, but they aren't anonymous.** Each page counts the votes itself, so it
  has to know whose they are. Someone who opens the browser's developer tools, or changes their
  page, can read them. In a small room, the counts alone may tell.
- Every vote box is the same length, whatever the choice and whether it was added. A `pad` evens
  it out, as in cards (`pad.js`). An answer to someone who comes back is always one length too.
  The server can tell that they asked, about how many polls, and who answered.
- The browser keeps polls with the room's messages, for as long as it keeps those: the text, the
  choices, when it started and ends, your own vote and its `n`, and, while it's open there, who
  voted for what. That's how a reload keeps the count and one vote each. About a minute after
  the poll closes, the page [deletes the others' votes](#letting-go-of-votes) and keeps the
  counts.
- **If you leave before a poll closes, those votes stay in your browser.** Each time the site
  loads, it goes through every stored room, deletes the others' votes of each poll that closed,
  or whose time ran out, over a minute ago, and deletes rooms that were last written over seven
  days ago. A poll with no timer that was open when you left keeps its votes until you come back
  and learn that it closed, or until the first time the site opens seven days after you were
  last in the room.
- That clean-up keeps a room's stored `at`. `save` in `chat-store.js` sets it to now, which
  would start the seven days again. Today an old room is deleted only when another room is
  written. The guide must say that nothing is deleted while the site stays closed.
- A poll counts at most 200 people. A vote from someone new past that is ignored, and the 200
  can still move theirs. A poll's whole stored entry, votes included, counts toward the room's
  100,000 characters.
- A covered picture has reached your computer already. The cover hides it from your eyes only.
- Anyone who got a picture can save it. **Hide** and a reload don't take it back from others.
- A member with a changed page can vote more than once, or tell someone who returns that a poll
  is over when the creator isn't there to answer. It can't close a poll for anyone who stayed.
  Members are trusted, as now.
- In a room without a password, the [same
  limit](../../docs/security.md#what-the-encryption-promises) applies as to messages.

## Colors and contrast

- Every color comes from the theme's variables or a mix of them, in all eleven themes. The one
  exception is the 20% of a picture's own color in its cover, which is part of the picture. It's
  set through `element.style`, never as a literal in `app.css`.
- A choice is `raised` with the control border, its bar is `hover` with a line in the control
  border's color at its end, and its words and count are `text`. **Close poll** and the other
  links are `accent`.
- With `prefers-contrast: more`, a bar has an outline in that color.
- With forced colors, a choice has a visible edge, your own has a `Highlight` one, a bar has an
  outline, and the cover is `Canvas` with an edge and `CanvasText` words. The picture keeps its
  colors.
- No inline style or script, and no `setAttribute('style')`. New icons go in the icon sprite.

## Edge cases

| Case | What happens |
| --- | --- |
| The connection drops after a vote is pressed | It goes again once the page has caught up, if the poll is still open and its time isn't up. Otherwise your vote stays where it was, and the line under the poll says "Your vote wasn't counted." |
| A vote and the creator's close cross | The server's order decides, the same on every page. |
| The timer ends while the page is hidden | It closes on time. The upkeep tick does it, never a page timer. |
| The computer sleeps past the end, or is offline then | The poll says "Closing…" until the page is back and has caught up, and then closes. |
| You reload right after pressing a choice | Once the page has caught up, the vote is sent again if the poll is still open. |
| The creator reloads | They can still close the poll. Their vote stays. |
| You come back after the poll closed | It closes on your page about 10 seconds after you're back, if someone there knows. With nobody who does, a timed poll closes on time and another stays open. |
| A poll's message falls off the newest 200 | The poll goes from that page, and votes for it are ignored. |
| Someone is renamed | Nothing on a poll changes but its creator's name. |
| A close opens before an earlier vote whose key was late | The vote counts, since it arrived first. |
| A picture of 1 by 1 pixel, or 4 by 800 | It shows in the middle of a cover of the least size. |
| A card joins two votes of one person | The higher `n` stays. |
| A question or choice is one long word | It wraps. Nothing is cut. |
| The list is drawn again while a picture shows, or while someone types a choice | The picture still shows, and the text and the focus stay. |
| The room's keys change | Polls and pictures wait for the key as messages do. |
| Someone resumes after many pictures were sent | They get the newest 256 KB of messages. Older ones are missing, as today. |

## Neurodivergent accessibility

- **Calm.** No sound, flash, or jump for votes. Nothing animates: a bar takes its new length at
  once. Animated pictures arrive still.
- **You decide what you see.** A picture never appears by itself, and the cover is low in
  contrast.
- **No time pressure by default.** The timer starts off. The time left is plain text that never
  changes color or blinks. It counts by the second, and every 10 seconds with reduced motion.
- **Easy to undo.** A vote can be moved until the poll closes. A pasted picture can be removed.
- **Hard to do by accident.** Enter never posts a half-written poll, and a paste sends nothing.
- **Nothing lost.** A canceled or refused poll, and a refused picture, are still there, unless
  you've started another.
- **Predictable.** Choices never reorder by count. Every picture starts covered.
- **Not by color alone.** Your vote has a check mark, and every bar has its number.
- **Low effort.** One command, and the list shows it. Every error says what to do.
- **Motor.** Each choice, **Close poll**, **Hide**, and **Remove** is at least 24 pixels tall.

### Keyboard and screen readers

| Control | Accessible name |
| --- | --- |
| The form | "New poll" |
| Its question | "Question" |
| Its choice boxes | "Choice 1", "Choice 2", and so on |
| Its switch | "Let others add choices" |
| Its timer | A radio group, "Timer": "Off", "1 min", "5 min", and "Custom" |
| Custom's box | "Minutes" |
| The box for an added choice | "Your own choice" |
| A choice | "Loops, 3 votes", with `aria-pressed` |
| Add | "Add your own choice" |
| Close poll | "Close poll: What next?" |
| The cover | "Picture · click to show, from Priya" |
| Hide | "Hide Priya's picture" |
| Remove | "Remove the picture" |
| The shown picture | "Picture from Priya" |

- In the form, and in the box for an added choice, the box with the problem is `aria-invalid`
  and names the error line with `aria-describedby`. Both go once the text changes.
- Every control on a poll or a picture is a real button, and the choices are a group named by
  the question. The arrow keys don't vote.
- The chat list is a live log. A poll and a picture in it are `aria-live="off"`, so nothing that
  changes inside them is read: counts, the time left, an added choice, and a picture shown or
  hidden.
- One hidden polite region speaks for them, once each, and only for what happens live, never
  after a reload: "Sam's poll: What next? 3 choices: Loops, Functions, Classes", "Priya sent a
  picture", and "Poll closed: What next? Most votes: Loops, 3." A tie names each choice, and a
  poll with no votes says "No votes."
- The region also says, once and only to the person concerned, what a poll's line tells them
  ("Your vote wasn't counted. Wait a moment and try again.", "The poll is still open. Wait a
  moment and try again.", and "This poll is full.") and "Getting the picture ready…". The form
  has a polite status line of its own for "Posting…", because nothing outside an open dialog is
  read. Error lines are alerts, as the chat's is today.
- The focused choice's new name, with its count, can be read by the screen reader as the focus's
  own change. That's wanted after your own vote.
- After a vote, the focus stays on the choice. After **Add**, it's on the new choice. After
  **Cancel**, it's on **+ Add your own choice**.
- After showing a picture, the focus is on **Hide**, and after hiding it, on the cover. After
  **Remove**, and after the form closes, it's in the chat box.
- Apart from those moves, the focus moves only when a poll's control that has it goes away:
  **Close poll**, **+ Add your own choice**, or the box for an added choice. Then it moves to
  the poll, never to the page's body.
- A closed poll's choices stay in place as buttons that can be focused and read, and are
  `aria-disabled`. A focused one keeps the focus.
- If a poll closes while you're writing a choice, the box goes and its text is dropped. The line
  under the poll already says that it's closed.

## Docs

Update in the same change: [features](../../docs/features.md) (the command, polls, and pictures,
and that a picture in Markdown is still a link), [protocol](../../docs/protocol.md) (the boxes,
catching up, the longer limit, 128 held messages in place of 64, `again`, and the welcome's
flag), [security](../../docs/security.md) (the table above, and what the browser keeps),
[testing](../../docs/testing.md) (the hook), [architecture](../../docs/architecture.md) (the
code map), and `CLAUDE.md` (a short rule on both).

## Out of scope

- A button for polls, and a list of past polls.
- Voting for several choices, ranking, hiding counts until you vote, and votes that are secret
  from a changed page.
- Editing a poll, removing a choice, and opening a closed poll again.
- Showing a poll to people who join later.
- Opening a picture larger, or saving it with a button of ours.
- Choosing a picture from a file, dropping one, and several at once.
- Describing a picture in a field of its own. A message typed with it does that.
- Pictures that move, other files, and pictures loaded from links.
- A switch that shows every picture at once.
- Deleting a message, a poll, or a picture for everyone.

## Acceptance criteria

"Everyone" means every current page that was in the room when the poll or picture was posted.

### Poll form

1. Typing `/po` lists `/poll` with its line. With `/poll` typed in full, one Enter opens the
   form, empties the box, and sends nothing. There is no poll button on the page.
2. `/poll What next?` opens the form with "What next?" as the question.
3. The switch starts off and the timer at **Off**.
4. Each problem in the list under [Starting one](#starting-one) shows its words, focuses the box
   concerned, and posts nothing. With **Let others add choices** on, a poll without choices
   posts.
5. Enter in any text box of the form posts nothing.
6. Cancel and `/poll` again shows the same draft. `/poll Lunch?` then changes only its question.
   After posting, the form is empty.
7. With the poll refused (`chat_too_fast`), the form is still open with its text and the reason.
   Closed before the refusal, the poll comes back as the draft, and the chat's error line says
   why. A draft started meanwhile stays as it is. With the connection dropped after **Post
   poll**, the poll is posted exactly once after the resume.

### Votes

8. A posted poll shows for everyone with its question, choices, and counts at 0.
9. A vote shows the check only for the voter, and the count for everyone. A second vote moves
   it, and the total stays the same.
10. With five people voting, every page shows the same counts, the total is 5, and each bar's
    length is its share within 1 pixel.
11. No page's visible text, `title`, or accessibility tree names a voter or who added a choice.
12. Someone who votes, reloads, and votes again has one vote on every page, the new one. The
    same holds after losing their place and rejoining, and for two tabs of one browser. Someone
    who reloads before their vote comes back, and then votes for another choice, has that last
    vote on every page. A vote that was refused or came too late isn't sent again after a
    reload, and the next one counts.
13. A vote from a member whose card comes late, followed by the card, counts once.
14. An added choice shows for everyone with the adder's vote. With the switch off there is no
    way to add one, and a vote for an unknown choice changes nothing.
15. Two people adding "Café" and "café" at once, one with a composed é and one without, make one
    choice with two votes on every page. Adding "loops" when "Loops" is there votes for "Loops".
16. At 10 choices the add button goes, and an eleventh that arrives anyway is ignored, and its
    sender sees "This poll is full." So does a 201st voter.
17. Markup, links, and line breaks in a question or choice show as plain text on one line, also
    when another page sent them unclean.

### Closing

18. Only the creator sees **Close poll**. A close sent by anyone else, the room's owner too,
    changes nothing.
19. After a close, no choice can be pressed on any page, and a vote that the server passed on
    after the close isn't counted on any.
20. A 1-minute poll closes on every page within 6 seconds of its minute, with the creator gone,
    and on a hidden page too. A page that got it late, after a resume, is excepted: it closes
    within 46 seconds of that minute. So is one that's offline at the end: it closes once it has
    caught up.
21. A vote pressed half a second before the end counts on every page.
22. The creator leaves and the poll can still be voted on. The creator reloads, and closes it.
23. Someone reloads while a vote is cast and the poll is closed. Within 12 seconds of their
    welcome, their page shows it closed, with everyone else's counts. The same holds when the
    creator left before the reload, and for a second and a third reload right after. The
    statuses, hands, and topic of those who answered stay as they were on that page.
24. In a unit test with 16 members and three open polls, one return makes at most 45 answer
    boxes and 65,000 bytes of signaling more than without polls, counted in and out, and no
    `chat` message. In one with 64 members, every answer arrives within the 10 seconds. A member
    who asks every second for 5 minutes gets at most 7 answers from each page for a poll.

### Pictures

25. Pasting a picture shows it in the tray and sends nothing. **Remove** empties the tray. Enter
    sends it.
26. With both text and a picture on the clipboard, only the text goes in. Pasted code still gets
    its fence, and one undo still takes it off.
27. Text typed with a picture arrives as a message right after it. `/away` with a picture in the
    tray sets the status and leaves the picture.
28. A picture arrives covered for everyone, the sender too, and the page hasn't decoded it.
    Pressing the cover shows it on that page only, and **Hide** covers it.
29. Showing and hiding moves no other message by a pixel.
30. A 12-megapixel photo is sent in a room of 2, of 16, and (in a unit test) of 64, and its
    charge is at most 240,000 bytes each time. With a full allowance, four in a row from one
    address are all accepted, and so are a vote and a close right after them.
31. A photo with a location in its file is sent without any metadata: the bytes that arrive hold
    no EXIF, XMP, or comment block, for a small picture too. A photo that its file says to turn
    arrives upright, in its turned shape.
32. An SVG, a broken file, one over 50 MB, and a small file that declares 20,000 by 20,000
    pixels each show their words and send nothing. The last is never decoded.
33. Each of these shows "This picture can't be shown." and is never decoded: bytes that say a
    size over 800 pixels or other than the header's, an extended WebP whose canvas and frame
    differ, a JPEG with two frame headers, an animated WebP, another type, and a file cut short.
34. After a reload, the place says "Picture, not kept after a reload.", and no picture is in
    `localStorage` or `sessionStorage`.
35. A refused picture is back in the tray, and the page doesn't send it again by itself.

### Privacy and limits

36. No question, choice, vote, or picture appears in the clear in anything sent to the server,
    and `test_privacy.py` passes with both in flight.
37. Every vote box is the same length: for a 1-character choice, a 60-character one in four-byte
    characters, and an added one.
38. While a poll is open, its stored entry holds at most 200 votes, and a 201st person's changes
    nothing. Once it has been closed for a minute, on a page that stayed connected, the entry
    holds no person's vote but your own. After leaving before the end, and loading the front
    page over a minute past it, the stored entry holds none of the others' votes either. That
    clean-up leaves the room's `at` as it was, and loading the page seven days after it deletes
    the room, with an open poll that has no timer in it.
39. The server refuses a box over 32,768 characters with `invalid_message`. The `CHAT` allowance
    is what it was, and `test_protocol_drift.py` compares the new and changed constants. The
    test in `test_limits.py` holds the rule under [Server](#server).
40. With 128 short boxes in 30 seconds, someone who resumes gets all of them, and never more
    than 256 KB.
41. A vote, close, or answer the server sends twice, or moves to another sender, changes
    nothing.

### Quiet, and everywhere

42. A new poll and a new picture each add one unread, a toast with the words above, and the chat
    sound. A vote, an added choice, and a close add none and don't move a list scrolled up.
43. The poll form, a poll, the tray, and a picture all work by keyboard alone, with the names in
    the table and the focus as described. Focus never lands on the page's body, also when
    **Close poll** is pressed or the poll closes while someone writes a choice. A focused choice
    keeps the focus when its poll closes.
44. A change of counts or of the time left, an added choice, and showing a picture are announced
    by no live region. A new poll, a new picture, and a close are each announced once, and not
    again after a reload. A refused vote, a refused close, a full poll, "Posting…", and "Getting
    the picture ready…" are each announced once, and only to the person concerned. While chat
    can't send, a focused choice keeps the focus and is `aria-disabled`.
45. In all eleven themes, every new text has a contrast of at least 4.5, and the cover's words
    do for a white, black, pure red, green, blue, and yellow picture. `theme-css.test.mjs` finds
    no new literal color.
46. With `prefers-contrast: more` and with forced colors, your own choice differs from the
    others, and each control has a visible edge.
47. With reduced motion, the time left changes every 10 seconds. A bar never animates.
48. At 360 pixels wide, in full screen, and at 1440x900, nothing in the form, a poll, or a
    picture is clipped or scrolls sideways, with the longest question and choices.
49. With one page on `__hywtMediaNoExtras`, it shows a poll as "Poll: What next?", shows nothing
    for votes and pictures, and logs no error. The others' counts are right.
50. With a server that doesn't say `pictures: true`, pasting a picture does nothing, and a poll
    works.
51. No page logs a Content-Security-Policy error, `evening.test.cjs`'s moments include a poll, a
    vote, and a picture, and pictures work in the Firefox tests.
52. The guides under [Docs](#docs) describe the feature, and the lint, unit, server, and browser
    tests pass.
53. With the creator gone, and also right after the creator is kicked, an answer with `closed`
    that a page didn't ask for changes nothing on a page that never left. A page that did ask
    ignores one about another poll, one after its 10 seconds, and, if the creator answered that
    the poll is open, any other member's `closed`.
54. In a unit test, a vote arrives under a key the page lacks, then the close under one it has,
    then the key. The vote counts, and the result is that of a page that had both keys. With the
    key never coming, the poll finishes 15 seconds later. A vote that arrived after the close
    never counts. 100 votes waiting for one key all count once it comes.
55. Pictures of 1 by 1 and 4 by 800 pixels have a cover at least 180 by 64 pixels, with its
    words whole, and can be shown and hidden.
56. After **Hide**, after the picture's message leaves the list, and while a shown picture is
    out of sight, the page holds no canvas for it.
57. A page that's offline from 10 seconds before a timed poll's end to 10 seconds after it ends
    with the same counts as everyone else, also when a vote it had already counted was moved
    meanwhile. So does one whose connection drops for 2 minutes and that then rejoins. Neither
    shows "Closed" before it has caught up.
58. After a resume with 250 KB of pictures on a slow connection, the ones sent again make no
    sound and aren't announced, and a message sent after the resume is.
59. With a canvas that reads back changed pixels, pasting a picture shows "That picture can't be
    read." and sends nothing.

## Checks only a person can do

1. Compare the built page with the six mockups, in Dark and in Solarized Light.
2. Paste a real screenshot and a real photo in a room of two and a larger one. Are they clear
   enough to be useful at the chat's size?
3. Copy a picture from a browser, a screenshot tool, and a document. Does each paste do what you
   expect?
4. Run a poll in a real call of four or more. Is the form quick, and do polls help or distract?
5. Look at covers for a bright, a dark, and a colorful picture. Are they calm in a light and a
   dark theme?
6. With a screen reader, post a poll, vote, add a choice, close it, and show a picture. Is
   anything said twice, or too much?
7. Ask someone who is neurodivergent whether the countdown, the moving counts, and the covers
   feel calm.
8. Read the new part of the security guide as a newcomer. Is it clear that votes are hidden but
   not anonymous?