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
- A page that resumes gets the room's last messages again: those of the last 40 seconds, at
  most 64 of them and 256 KB. Someone who joins fresh gets none.
- Each browser keeps the messages it received as plain text, for up to seven days
  (`chat-store.js`).
- Messages count against the `CHAT` allowance by bytes times people present: 1 MB saved up,
  and 4 KB a second back.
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
  go out as a message.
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
- Empty choice boxes are left out.
- The first problem shows in the form's error line and takes the focus: "Write a question.",
  "Write at least two choices.", "Two choices are the same.", or "Set the timer from 1 to 120
  minutes."
- Two choices are the same when they differ only in case.
- In a text box, Enter moves to the next one and never posts. **(choice)**
- Cancel keeps what you wrote, and the next `/poll` shows it again. Posting, leaving the room,
  or a reload clears it. **(choice)**
- **Post poll** keeps the form open until the server passes the poll back. If it's refused, the
  form stays, with the reason. While chat can't send, the button is off. **(choice)**

Questions and choices are plain text on one line: no Markdown and no links. They're cleaned on
the way out and on the way in, as a topic is (`cleanTopic`), each to its own length.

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
- While chat can't send, the choices can't be pressed.

### Adding a choice

With the switch on, **+ Add your own choice** shows under the choices. Pressing it opens a box
in its place, with **Add** and **Cancel**. Enter adds and Escape cancels.

- Adding a choice also votes for it. **(choice)**
- If the text matches a choice that's there, apart from case, you vote for that one.
- Two people who add exactly the same text at once make one choice.
- A poll holds 10 choices in all. Then the button goes. **(choice)**
- Added choices come after the creator's, in the order they arrived. One that loses its votes
  stays, at 0.

### Closing

- Only the creator has **Close poll**. One press closes it for everyone, and it can't be opened
  again. **(choice)**
- The timer starts when the poll reaches each page, and each page closes it by itself. Nobody
  has to be there, and computer clocks don't need to match.
- When the time is up, the choices can't be pressed and the line says "Closing…". Votes already
  on their way count for 5 more seconds. Then the poll is closed. **(choice)**
- After a close from the creator, votes that come later in the server's order don't count, so
  every page has the same result.
- A closed poll shows "Closed · 5 votes", or "Closed · no votes". The bars and your check stay.

**If the creator leaves, the poll stays open.** **(choice)** People can still vote, and a timer
still ends it. The creator is known by person ID, so they can still close it after a reload or a
rejoin in the same browser. Nobody else can, not even the room's owner. A poll with no timer
whose creator never comes back stays open, which harms nothing.

### One vote per browser

A vote belongs to a person ID, which a browser keeps across reloads, rejoins, renames, and tabs.

- A member whose card hasn't arrived yet is counted under the tag `chat.js` gives them. When the
  card comes, the two become one person with one vote. A **Close poll** from such a member waits
  for the card.
- Votes by people who leave or are kicked still count. **(choice)**
- Two tabs of one browser share a vote, and both show it.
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

Any still picture the browser can decode will do, except SVG. An animated one is sent as its
first frame. When it can't be sent, the chat's error line says why:

| Problem | Words |
| --- | --- |
| The browser can't decode it, or it's an SVG | "That picture can't be read." |
| The file is over 50 MB | "That picture is too large." |
| It can't be made small enough | "That picture can't be made small enough to send." |

### Shrinking

Your browser always draws the picture again and encodes the copy, even a small one. So where and
when a photo was taken, and anything else hidden in the file, is never sent.

- The copy is WebP, or JPEG where the browser can't make WebP. Transparent parts become white.
  **(choice)**
- Its longest side is at most 800 pixels, and it's never made larger. **(choice)** The chat is
  300 pixels wide, and this stays sharp on a dense screen.
- The browser lowers the quality first and then the size until the copy fits, down to a longest
  side of 160 pixels.

What fits follows from the chat allowance. A picture may use a quarter of the saved-up 1 MB,
counting every copy, and a box holds at most 32,768 characters. **(choice)**

| People present | Picture |
| --- | --- |
| Up to 8 | About 24 KB |
| 16 | About 12 KB |
| 64 | About 3 KB |

So four pictures can go back to back from one address in any room, and then at least one about
every minute. If people joined since the paste, Send shrinks the picture again first.

### The cover

- Every picture arrives covered, your own too. **(choice)** The cover has the picture's shape
  and says "Picture · click to show".
- Pressing it shows the picture in the same place, with **Hide** under it. **Hide** covers it
  again. Nothing moves when the picture shows or hides, because the space for **Hide** is always
  kept.
- Showing and hiding is yours alone. Nobody is told.
- The cover is `raised` with 20% of the picture's most common color mixed in. **(choice)** So
  the base color comes from the theme, a bright picture never makes a bright block, and it fits
  light and dark themes alike. Its words are in `text`, with a contrast of at least 4.5 on any
  picture's color in all eleven themes. The mockup's stronger color wouldn't keep that.
- A picture is as wide as the chat allows and at most 320 pixels tall. It's never stretched past
  its own size.
- The picture isn't decoded until you press the cover.

### In the chat

- A picture counts as a message. Its toast says "Priya: Picture", and it has no speaker button.
- **Pictures aren't kept after a reload.** **(choice)** They stay in the page's memory only.
  After a reload, their place says "Picture, not kept after a reload."
- If a picture can't be opened, its place says "This picture can't be shown."

## How it travels

Everything goes in `chat` boxes, sealed like a message and bound to the room and the sender. The
order is the server's, as for messages. There is no new message type.

| Box | Holds |
| --- | --- |
| Poll | `{id, text, poll: {question, choices, others, ms?}}`. `text` is "Poll: " and the question, for a page from before polls. |
| Vote | `{id, vote: {poll, n, choice}, pad}`. `choice` is the text, so an added choice needs nothing more. |
| Close | `{id, close: <poll id>}` |
| Again | `{id, again: [{poll, n, choice, closed}], ask, pad}`. See [coming back](#coming-back). |
| Picture | The picture's bytes as they are, after a short header with its id, type, size in pixels, and main color. |

- `n` is a whole number that rises with each vote a person casts in a poll. The highest counts,
  and with equal ones the `choice` that sorts first. So a vote sent again or replayed changes
  nothing.
- A vote with an unknown `choice` counts only if the poll lets others add choices and has room.
- Votes, closes, and Again boxes have no `text`, and a picture isn't JSON, so an older page
  ignores them without an error.
- A page checks everything it opens: types, lengths, counts, and ranges. It ignores what doesn't
  fit, and votes for a poll it doesn't hold.
- From the picture's own bytes, a page first reads the type and the size. It decodes only one
  still WebP or JPEG, at most 800 pixels a side, that matches the header. So a small file can't
  unpack into a huge picture.
- A picture is drawn on a canvas. The Content-Security-Policy doesn't change.

### Coming back

After any welcome, a page that holds open polls sends one Again box: its own vote in each of the
newest three, and an ask for the others'. **(choice)**

- A page that holds one of those polls, open or closed, answers with an Again box of its own,
  and says whether the poll has closed. It answers at most once every 30 seconds, and one answer
  serves everyone. An ask inside that time waits for it.
- A page believes that a poll has closed from its creator, or from anyone while the creator
  isn't in the room. It counts answers for 10 more seconds and then closes the poll.
- A vote told again counts only on a page where the poll is still open.
- A poll that reaches a page late, after a resume, may have started up to 40 seconds before.
  That page stops taking its own person's vote as if the poll had started when the connection
  dropped, and counts others' votes until the full time is over.

**A limit that stays:** if someone voted and left while you were reloading, your page never
hears of that vote, so your count can be lower than everyone else's.

### Refusals

`chat_too_fast` comes back for the oldest box still waiting, as today.

| Refused | What happens |
| --- | --- |
| A poll | The form stays open and says why. |
| A vote or an added choice | The line under the poll says "Your vote wasn't counted. Wait a moment and try again." The text of an added choice stays in its box. |
| A close | The same line says "The poll is still open. Wait a moment and try again." |
| A picture | It goes back to the tray if that's empty, and the chat's error line says why. |
| An Again box | It's sent once more after 30 seconds. |

The page never sends a refused picture again by itself: the server counts a refused message's
bytes against the signaling allowance, which closes the socket when it runs out.

## Server

| Change | Why |
| --- | --- |
| `MAX_CHAT_BOX_LENGTH` goes from 8,192 to 32,768 | A picture needs it. |
| `CHAT_HELD_MESSAGES` goes from 64 to 128 | A busy vote mustn't push messages out of what a resume gets. |
| `CHAT_BURST` and `CHAT_PER_SECOND` move to `protocol.py`, unchanged, and are mirrored on the page | The page sizes pictures by them. |
| `pictures: true` in the welcome | The page offers pictures only then. |

- The allowances, the 256 KB a room holds, and the 64 KB limit on any message don't change. So
  the most that one visitor can cost the site, and the most memory a room takes, stay the same.
- A page still takes at most 8,192 characters for a box that isn't a picture, and 1,000
  characters of text.
- With an older server, pasting a picture does nothing, as today. Polls work.
- No new service, port, header, setting, or log line.

An older page shows a poll as the message "Poll: What next?", with no way to vote. It shows no
pictures. `window.__hywtMediaNoExtras` makes a page one from before both, for the tests.

## What is secret, and what isn't

[security.md](../../docs/security.md) must say this plainly:

| | On screen | In the browsers of people in the room | The server |
| --- | --- | --- | --- |
| The question, the choices, and the counts | Everyone | Yes | Can't read them |
| **Who voted for what** | **Nobody** | **Yes, while the poll is open** | Can't read it |
| That someone voted | Nobody | Yes | Can tell, from a box's length and time |
| A picture | Whoever presses the cover | Yes, covered or not | Can't read it, but can tell it's a picture and its rough size |

- **Votes aren't shown, but they aren't anonymous.** Each page counts the votes itself, so it
  has to know whose they are. Someone who opens the browser's developer tools, or changes their
  page, can read them. In a small room, the counts alone may tell.
- Every vote box is the same length, whatever the choice and whether it was added. A `pad` evens
  it out, as in cards (`pad.js`). An Again box's length tells only how many polls it's about.
- The browser keeps polls with the room's messages, for up to seven days. While a poll is open,
  that includes who voted for what, so that a reload keeps the count. When it closes, the page
  deletes that and keeps only the counts and your own choice.
- At most 200 votes are kept for a poll, and a poll counts toward the room's 100,000 characters.
- A covered picture has reached your computer already. The cover hides it from your eyes only.
- Anyone who got a picture can save it. **Hide** and a reload don't take it back from others.
- A member with a changed page can vote more than once, or, once the creator has left, tell
  someone who returns that a poll is over. Members are trusted, as now.
- In a room without a password, the [same
  limit](../../docs/security.md#what-the-encryption-promises) applies as to messages.

## Colors and contrast

- Every color comes from the theme's variables or a mix of them, in all eleven themes. The one
  exception is the 20% of a picture's own color in its cover, which is part of the picture. It's
  set through `element.style`, never as a literal in `app.css`.
- A choice is `raised` with the control border, its bar is `hover`, and its words and count are
  `text`. **Close poll** and the other links are `accent`.
- With forced colors, a choice has a visible edge, your own has a `Highlight` one, a bar has an
  outline, and the cover is `Canvas` with an edge and `CanvasText` words. The picture keeps its
  colors.
- No inline style or script, and no `setAttribute('style')`. New icons go in the icon sprite.

## Edge cases

| Case | What happens |
| --- | --- |
| The connection drops after a vote is pressed | It goes again after the resume, as a message does. |
| A vote and the creator's close cross | The server's order decides, the same on every page. |
| The timer ends while the page is hidden | It closes on time. The upkeep tick does it, never a page timer. |
| The computer sleeps past the end | The poll closes when it wakes. |
| The creator reloads | They can still close the poll. Their vote stays. |
| You come back after the poll closed | It closes on your page once someone answers. With nobody there who knows, a timed poll closes on time and another stays open. |
| A poll's message falls off the newest 200 | The poll goes from that page, and votes for it are ignored. |
| Someone is renamed | Nothing on a poll changes but its creator's name. |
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
- **Nothing lost.** A canceled or refused poll, and a refused picture, are still there.
- **Predictable.** Choices never reorder by count. Every picture starts covered.
- **Not by color alone.** Your vote has a check mark, and every bar has its number.
- **Low effort.** One command, and the list shows it. Every error says what to do.
- **Motor.** Each choice, **Close poll**, **Hide**, and **Remove** is at least 24 pixels tall.

### Keyboard and screen readers

| Control | Accessible name |
| --- | --- |
| A choice | "Loops, 3 votes", with `aria-pressed` |
| Add | "Add your own choice" |
| Close poll | "Close the poll: What next?" |
| The cover | "Show Priya's picture" |
| Hide | "Hide Priya's picture" |
| Remove | "Remove the picture" |
| The shown picture | "Picture from Priya" |

- Every control is a real button, and the choices are a group named by the question. The arrow
  keys don't vote.
- The chat list is a live log, so a new poll or picture is read once. Counts and the time left
  are kept out of it. A close is read politely once: "Poll closed: What next? Most votes: Loops,
  3." A tie names each choice, and a poll with no votes says "No votes."
- After a vote, the focus stays on the choice. After **Add**, it's on the new choice. After
  **Cancel**, it's on **+ Add your own choice**.
- After showing a picture, the focus is on **Hide**, and after hiding it, on the cover. After
  **Remove**, and after the form closes, it's in the chat box.
- When a poll closes or changes while one of its controls has the focus, the focus moves to the
  poll, never to the page's body.

## Docs

Update in the same change: [features](../../docs/features.md) (the command, polls, and pictures,
and that a picture in Markdown is still a link), [protocol](../../docs/protocol.md) (the boxes,
the longer limit, and the welcome's flag), [security](../../docs/security.md) (the table above,
and what the browser keeps), [testing](../../docs/testing.md) (the hook),
[architecture](../../docs/architecture.md) (the code map), and `CLAUDE.md` (a short rule on
both).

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
6. Cancel and `/poll` again shows the same draft. After posting, the form is empty.
7. With the poll refused (`chat_too_fast`), the form is still open with its text and the reason.

### Votes

8. A posted poll shows for everyone with its question, choices, and counts at 0.
9. A vote shows the check only for the voter, and the count for everyone. A second vote moves
   it, and the total stays the same.
10. With five people voting, every page shows the same counts, the total is 5, and each bar's
    length is its share within 1 pixel.
11. No page's visible text, `title`, or accessibility tree names a voter or who added a choice.
12. Someone who votes, reloads, and votes again has one vote on every page. The same holds after
    losing their place and rejoining, and for two tabs of one browser.
13. A vote from a member whose card comes late, followed by the card, counts once.
14. An added choice shows for everyone with the adder's vote. With the switch off there is no
    way to add one, and a vote for an unknown choice changes nothing.
15. Two people adding the same text at once make one choice with two votes. Adding "loops" when
    "Loops" is there votes for "Loops".
16. At 10 choices the add button goes, and an eleventh that arrives anyway is ignored.
17. Markup, links, and line breaks in a question or choice show as plain text on one line, also
    when another page sent them unclean.

### Closing

18. Only the creator sees **Close poll**. A close sent by anyone else, the room's owner too,
    changes nothing.
19. After a close, no choice can be pressed on any page, and a vote that the server passed on
    after the close isn't counted on any.
20. A 1-minute poll closes on every page within 6 seconds of its minute, with the creator gone,
    and on a hidden page too.
21. A vote pressed half a second before the end counts on every page.
22. The creator leaves and the poll can still be voted on. The creator reloads, and closes it.
23. Someone reloads while a vote is cast and the poll is closed. Within 12 seconds their page
    shows it closed, with everyone else's counts. The same holds when the creator left before
    the reload.
24. In a unit test with 16 members and three open polls, one reload makes each page send at most
    one Again box, and five reloads within 30 seconds make it send at most two.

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
    charge is at most 262,144 bytes each time. Four in a row from one address are all accepted.
31. A photo with a location in its file is sent without any metadata: the bytes that arrive hold
    no EXIF, XMP, or comment block, for a small picture too.
32. An SVG, a broken file, and one over 50 MB each show their words and send nothing.
33. A picture whose bytes say a size over 800 pixels or other than its header, one of another
    type, and one that's animated all show "This picture can't be shown.", and none is decoded.
34. After a reload, the place says "Picture, not kept after a reload.", and no picture is in
    `localStorage` or `sessionStorage`.
35. A refused picture is back in the tray, and the page doesn't send it again by itself.

### Privacy and limits

36. No question, choice, vote, or picture appears in the clear in anything sent to the server,
    and `test_privacy.py` passes with both in flight.
37. Every vote box is the same length: for a 1-character choice, a 60-character one in four-byte
    characters, and an added one.
38. While a poll is open, its stored entry holds at most 200 votes. Once it's closed, the entry
    holds no person's vote but your own.
39. The server refuses a box over 32,768 characters with `invalid_message`. The `CHAT` allowance
    is what it was, and `test_protocol_drift.py` compares the new and changed constants.
40. With 128 short boxes in 30 seconds, someone who resumes gets all of them, and never more
    than 256 KB.
41. A vote, close, or Again box the server sends twice, or moves to another sender, changes
    nothing.

### Quiet, and everywhere

42. A new poll and a new picture each add one unread, a toast with the words above, and the chat
    sound. A vote, an added choice, and a close add none and don't move a list scrolled up.
43. The poll form, a poll, the tray, and a picture all work by keyboard alone, with the names in
    the table and the focus as described. Focus never lands on the page's body.
44. A change of counts or of the time left is announced by no live region. A close is announced
    once.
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