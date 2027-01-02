# A password that really keeps the server out

Setting a password in a room people are already in doesn't shut out a tampered room server
that is already in the middle: the page hands it the new password's key. This spec closes
that. The password's key never travels again, so everyone in the room types a new password
themselves, and until they do their page sends and opens nothing. After a password is
removed, everyone else leaves and joins again with a new link.

Choices made here are marked **(choice)**. What was the owner's to decide is under
[Owner decisions](#owner-decisions).

| Mockup | Shows |
| --- | --- |
| [Type it](images/pk-1-type-it.png) | What someone already in the room sees after the password changes, here after a wrong try. |
| [Removed](images/pk-3-removed.png) | What they see once it's removed. |
| [Owner](images/pk-2-owner.png) | The dialog where there's already a password, and who hasn't typed it yet. |

The mockups are drawn from the page's own markup and styles. Where one differs from this
text, follow this text.

## The weakness, checked

Checked on 2027-01-01 against `5eb1863` with a throwaway script that ran the real
`room-keys.js` and `crypto/keys.js` through a pretend server that swaps public keys.

### True

| Finding | Why |
| --- | --- |
| A server in the middle of an open room stays there after a password is set. It read the new `kex`, the new secret, and a chat message sent afterwards. | `repassword()` seals the box for everyone present under the old secret, which that server holds, and `payload()` puts `kex` in it. |
| It then reads people who join later and type the password, and it gets the key of every later password too. | It holds `kex`, so it can sit in the middle of their join boxes as well. |
| A member the server invents while the room is open is sent `kex` too. | Everyone present when a password is set is sent it. An invented member does show in the people list. |
| A server can hide that a room needs a password from someone joining. It gave the joiner a secret of its own and read what they wrote. | The page asks for a password only after the server answers `password_required`. |
| After a password is **removed**, the server can read what was sealed under it. | `payload()` carries the last three secrets, and the next join box is sealed with no password. |
| A weak password can be guessed. | The server is sent `auth` and can test guesses against it on its own computers, as fast as it can run PBKDF2. |

### Not true, or narrower than reported

- **A password set before anyone else is in the room holds** where the people joining are
  asked for it. The server couldn't open the join box, and the joiner got no keys.
- **A server that only watches gets nothing,** with or without a password. The attack needs
  a server that swaps public keys.
- **Hiding the password doesn't open the real room.** The joiner lands in a fake one. What
  they say and share there is exposed, but what the others share isn't.
- **Someone who typed the password can't be fooled that way.** Their page refused the
  server's box.

So "With a password, the server can't read the keys" in `docs/security.md` is too strong. It
holds only for a strong password, set while the owner was alone, that everyone was asked
for.

## Threat model

**The attacker** controls the room server. It can read, change, drop, delay, replay, and
invent any signaling message, swap public keys, invent members, name any owner, lie about
whether the room is locked, and record everything sealed.

**What we promise afterwards.** Once the owner sets a strong password, a server that doesn't
know it can't read anything shared, said, or written from then on by anyone who has typed
it. Joining before or after makes no difference.

**What stays trusted:**

- The page's own code. On the hosted site it comes from another origin than the room server.
  Where one server gives out both (your own computer), a tampered server can change the
  page, and no password helps.
- The people who know the password, and their browsers.
- The way the password was sent. One sent through the room itself, in chat or out loud, may
  be read by a server already in the middle.

Without a password nothing changes: an active server can still put itself in the middle.

**What a server can still do** is hold back news. Someone who never hears of a change stays
in the room as it was. It can also tell two people that each of them owns the room, and then
each side follows its own owner. The owner sees that they
[haven't typed the password](#what-the-owner-sees).

**An accepted limit.** A page [counts on from no epoch](#keys) above 2^51. Near that number, a
server working with a changed page of someone who has the password can replay a held-back key
box and bring back an old secret. A possible fix is for `take` to learn whether the box is the
owner's (`take(pub, read, fromOwner)`), count an owner's epoch well past that bound, and count a
member's only a little past the page's own.

## Required behavior

### Keys

1. **`kex` never leaves the browser.** No box of any kind carries it. A `kex` in a box from
   an older page is ignored.
2. **Every key box is salted with the sender's `kex`,** never with a room secret alone.
   **(choice)** This drops the rekey box, which protected nothing more: a server could
   always get a join box by sending a `key_request`. An older page opens join boxes already.
3. **A rekey box from an older owner is never opened.** The page sends `key_request`
   instead, and the answer is a join box.
4. **No message takes a password off a page.** Once a page has a password it never takes
   secrets from a box that needs none, whatever the server or the owner says. Only
   its own person does that, by leaving and joining again, or as the owner who removes it.
5. **A password set, changed, or removed starts a new list of secrets.** From the moment the
   owner's page sends `set_password`, it forgets every earlier secret and seals nothing more
   under one. Whoever takes a box from after it does the same. Streams change key at once,
   without the 1.5-second wait, since nobody else can hold the new key yet. Every share,
   watch, and call drops its old keys before `set_password` goes out, and nothing is sealed or
   opened until the new ones are ready. Work begun under the old list is thrown away.
6. **What is sealed under a secret from before no longer opens** on a page that has moved on,
   without the 30-second linger. **(choice)** Otherwise a server that held it could pass off
   its own sound or messages as a friend's.
7. **Saving the password the room already has changes nothing.** Nobody types anything.
8. **Each of those changes starts an `era`,** a random id of 16 bytes that every key box
   carries inside what is sealed. So does making a room's first secret while alone in it. It
   tells a returning owner whether a stand-in [missed a change](#a-box-that-doesnt-open). A
   page remembers the eras it left. Someone who starts the room over with others there, and
   was never told the era, sends none, and whoever takes that box keeps the era they have.
   A page leaves an era only by taking a box of another or by starting one. Starting to wait
   leaves none.
9. **A page refuses old boxes.** For each sender's public key it remembers the highest epoch
   it has taken, and refuses a lower one, so a server can't bring back a secret that someone
   who was kicked still has. One sender's epochs are never refused for another's. Each box
   also carries `seen`, the highest epoch its sender has taken from its receiver. A page's
   own epoch never goes down. An owner takes a stand-in's box only if it saw the owner's
   present epoch, or if its epoch is newer than both the owner's own and any taken from that
   sender. A page from before `seen` gets only the second way. A page counts on from no epoch
   above 2^51, and an owner takes none above 2^52 from anyone else. An epoch that isn't a safe
   integer above 0 is refused.
10. **Of all welcomes, only the page's first sets its `kex`.** No later one changes the
    `kex`, the eras, the epochs, or whether the page is waiting, whatever id, room code,
    roster, or `resumed` it carries. They last as long as the page's key pair. Today a
    welcome that isn't a resume sets the epoch back to 0, and one that follows an empty
    roster turns the page's `kex` into an open room's.

### A box that doesn't open

When a join box that counts doesn't open with a page's `kex`, the page also tries each
`kex` it had earlier in this visit, and no password. This is only to tell why. It **takes
nothing** from a box that opens that way.

- **It opens, and names an era the page left:** the sender missed a change. The page ignores
  the box. If the sender owns the room, the page sends them its own box, at most once every 5
  seconds, so that an owner who is behind learns of it and waits.
- **It opens, names no era, and this page has a password and holds secrets:** it's from an
  older page that is behind. The page ignores it. A page with no secrets yet, as one that
  just joined, waits instead.
- **Anything else:** the page starts [waiting](#someone-who-hasnt-typed-it).

A box of an era the page left is ignored the same way where it opens with the present `kex`.
Which boxes count doesn't change: the owner's, and for an owner those of a stand-in.

### Removing a password

It works like a change. The owner's page sends `set_password` with none, starts a new list of
secrets, and hands everyone a join box that needs no password. Pages that had the password
don't take it, and neither do those that were waiting. They wait, and the question tells them
to [ask for a new link](#the-question-and-its-words). Once they've left and joined again with
it, they're in.

### Someone who hasn't typed it

A page is **waiting** once a join box from the room's owner doesn't open with the `kex` it
has. This comes from the box itself and not from the server's `locked`, with [one
exception](#when-the-owners-connection-drops) for an owner who comes back.

**Only a typed password that opens a join box ends the wait.** An open room's `kex` never
does, or a server could end the wait with a box of its own that needs no password. Nor does
any welcome or other word from the server, and a page that joins again after losing its place
is still waiting.

While a page waits:

- It drops its secrets and sends nothing sealed under them: no microphone, screen, call
  audio, chat, card, or forwarded stream. Shares are ended, not left running on the key they
  had. What was captured stays open, as a microphone that is off does.
- Its watches end, and it doesn't ask for streams it couldn't open. Volumes, mutes, and
  hidden screens are kept for when they return.
- **Mic** and **Share screen** can be turned off but not on, and their tooltips say "Type the
  room password first".
- It keeps the newest join box that didn't open, with its sender's id and public key, to test
  a typed password against.
- It keeps the last password's `kex` and tries it on each newer join box too. One that opens,
  with a higher epoch than any the page has taken from that sender, ends the wait. So someone
  who typed the right password while the stand-in was behind gets in when the owner is back.
- It sends no `key_request`, except one after each resume, since the password may have
  changed again while it was away.
- It doesn't start the room over, even if the server names it the owner.

When the person types a password:

1. The page derives `kex` and `auth` as the lobby does, and tries the box it kept.
   A typed password skips one check: an owner needn't find the box's epoch newer than its
   own. The box must still name no era the page left, and be no older than any the page took
   from that sender. A box that the kept `kex` opens by itself gets every check.
2. **It opens:** the page takes the secrets, keeps `auth` for a rejoin, and sends everyone
   its card, asking for theirs. If it owns the room, it also sends `set_password`, so the
   server asks for the same one. What was shared starts again. Every message the server
   hasn't passed back in a form the page could open goes again under the same id, also one
   already sent.
3. **It doesn't:** the page tries once more without the spaces at either end, if there are
   any. Then it says so and goes on waiting. The tries cost the server nothing and aren't
   counted.

If a server really is in the middle, the right password doesn't open the room either. That's
the intended result: nobody is let in through it.

**If the server names a waiting person the owner,** the question offers two ways on. They
type the password, which their kept box proves, and take the room on, with a new secret if
anyone left meanwhile. Or they set a new password, which starts the room over. With no kept
box there's nothing to test a password against, so only the second is offered.

**A waiting owner mustn't keep others out,** where the wait began before the room was theirs.
They have no secrets to hand to someone who
joins. So the waiting owner's page keeps a mark: the highest id in the room when the wait
began, raised the same way at each new box that doesn't open. When a `key_request` comes from
a person whose id is higher than the mark, the page sends `set_owner` to that person by
itself. The new owner starts the room over with the password they joined with.

- A page that already owned the room when its wait began never does this, or a member could
  make an owner wait with a box it can't open and so pass the room on. That owner types the
  password or sets a new one.
- Only newer people count, because the server checked the password as they joined. Someone
  who was there before may ask after a resume, which checks nothing.
- A TV is passed over, since it can't run a room. It gets its keys once someone else is the
  owner.
- If the server refuses (`owner_away`, `owner_too_often`), the next `key_request`, 2 seconds
  later, tries again.
- A dishonest server gains nothing. It names the owner as it likes already, and a waiting
  page has no secret to give away. Whoever is named hands out boxes under their own `kex`,
  which a page takes only if it has the same one.
- If the new owner typed a password and the server says the room has none, as after a removal
  and an old link, their page sends `set_password`. The room then has that password again,
  and the server and the owner agree. The page does this only once the
  [window](#when-the-owners-connection-drops) has ended, and not while it waits.
- Nobody pressed anything, so the notice doesn't say someone did: "You're the room owner
  now." to the new owner, and "Cy is the room owner now." to others. A page uses these words
  whenever the one who handed the room on has given it no
  [proof](#what-the-owner-sees).

### When the owner's connection drops

**Whenever a page becomes the owner,** by a welcome or a `room` message, a window opens.
It lasts while the page waits for the secrets to be handed back (`HANDOVER_MS`) and 5 seconds
after. A join box from a member that it can't open in that time makes it wait.

**After a resume,** a page the server names someone else the owner follows that at once and
sends `key_request`. Only an owner holds back for `HANDOVER_MS`.

What an owner sent just before their connection dropped may never have arrived. So after
every resume, a page that is still the owner and isn't waiting does two things. "Still the
owner" means it was the owner when its connection dropped, and the server names it the owner
now. A page that only became the owner while it was away does neither.

1. At `HANDOVER_MS`, it **sends everyone their boxes again,** with the secrets, era, and
   epoch it has.
2. When the window ends, it **sends `set_password` again** if it has a password and hasn't
   started to wait. If it has none, it does so only for a removal the server hasn't answered.

It does this at most once every 5 seconds, however many welcomes come.

If the server says the room is locked, and this page has no password and no unanswered
removal, someone set one meanwhile. The page then sends neither and starts waiting. That's
the one time it waits on the server's word, and it can only make the page say less.

An answer is a `room` message whose `locked` fits what was sent. One that doesn't fit, while
the page is still the owner and isn't waiting, means sending again, at most once every 5
seconds and never before the window ends. A page that starts waiting or stops being the owner forgets what was unanswered.

### What the owner sees

- While the room has a password, a person without proof has the line "Hasn't typed the
  password yet" in their row. After a removal, on the page that made it, the line is "Hasn't
  joined again yet". **(choice)**
- The proof is a card that opens under the present `kex`, passes its signature check, and
  names the present era, which cards now carry. An older page's card names none and counts
  without one. Where the owner's page has no era, any card that opens and passes counts.
- Every set, change, or removal clears it, and a page sends its card again whenever its era
  changes. This needs no new message, and with a password, a server can hide someone's proof
  but not fake it.
- The line shows only once the card is `ASK_MS` (3 seconds) late, so nobody who just joined
  is named for it.
- Until there's proof, the star that makes them the owner is hidden, and a TV doesn't hand
  them the room.
- A stream that doesn't open from someone without that proof never makes the owner start the
  room over (`repair`). Otherwise one person waiting would change everyone's keys every 6
  seconds.

### Whether a room has a password

- **The lock in the top bar follows the page's own `kex`,** not the server's word. It says
  "Password protected" only where this page is using one. Where the server says the room is
  locked and the page has no password, it says "Password needed", in the warning color and
  not the green of a room that's locked.
- **An invite link copied from a room with a password says so** in the part after `#`, which
  browsers never send to a server: `#-HYWT22` instead of `#HYWT22`. **(choice)** An older
  page drops the dash and works as before.
- A page opened on such a link asks for the password before it connects, and never joins
  without one. Pasting the link into the lobby's code field does the same. The address has
  the dash while the page uses a password or waits for one, so a reload asks too.
- A code typed by hand, and a link copied before the password was set, can't say so. The
  page then still relies on the server to ask. So setting a password tells the owner to send
  a new invite link.
- The lobby too tries a password once more without the spaces at its ends, where there are
  any and the server answers `wrong_password`.

## Edge cases

| Case | What happens |
| --- | --- |
| **Password added** | Everyone else waits until they type it. |
| **Password changed** | The same, also for those who typed the last one. |
| **Same password saved again** | Nothing changes. |
| **Same password set after a removal** | Whoever joined again meanwhile types it. Someone who never left still has it, so the new box opens by itself. |
| **Password removed** | Everyone but the owner waits, leaves, and joins again with a new link. |
| **Link copied before a password was set** | It has no dash, so a server could hide the password from whoever opens it. The owner sends a new one. |
| **Link copied before a removal** | It still asks for a password. Whoever types one is let in by the server, but their page waits and says to ask for a new link. |
| **The server hides a change from someone** | Their page sees no question and stays in the old room, which the server can read. Nobody with the new password hears them, and the owner sees that they haven't typed it. They open a new invite link. |
| **Away during a change or removal** | The server sends an away member nothing, and a resume doesn't check the password. So every resumed page that isn't the owner sends one `key_request` at once, waiting or not. A box that doesn't open makes it wait, and a page that waits already keeps the newest one. |
| **Joining with the password as it's removed** | The same as an old link. |
| **Lost place, joined again** | The page joins with the last `auth` that worked. If the password changed since, the lobby asks, as today. |
| **Reload** | A new page with no password. It asks, as today. |
| **Owner returns after a stand-in changed or removed the password** | For as long as it waits for the secrets on return, and for 5 seconds after, a join box it can't open from a member makes it wait like anyone else. Later ones are ignored, so a member can't silence the owner. It doesn't hand the room on by itself. |
| **Becomes the owner while away, having missed a change** | A box it can't open in the window makes it wait, as for a returning owner. It sends no password of its own, and doesn't hand the room on by itself. |
| **Owner returns, and the stand-in missed the last change** | The owner ignores the stand-in's boxes and sends theirs, and the password, to everyone again. The stand-in then waits like anyone who hasn't typed it. |
| **Someone joins while a stand-in is behind** | They typed the new password, but the stand-in's box is under the last one, so they wait. When the owner is back, their box opens by itself. |
| **Owner restores an earlier password after a stand-in changed it** | The owner, who is waiting, sets it with **Set a new password**. Whoever still waits with it gets in by itself, and whoever typed the stand-in's types it again. |
| **Owner leaves while others wait** | If the server names someone who was waiting already, [they type it or set a new one](#someone-who-hasnt-typed-it), or the room passes to the next person who joins. Those who have the keys carry on with them until then. |
| **Room handed on** | The secrets and `kex` stay as they are. Nobody types anything. |
| **Two changes close together** | Only the newest box counts. |
| **Someone kicked or leaving** | A new secret, as today, with no typing. |
| **Older page, member** | After a set or change it can't open the box and can't ask. It hears nobody and nobody current hears it, but it **goes on sending its microphone and screen under the old secret**, which a server in the middle can read. A removal silences it too. A reload cures both. |
| **Older page, owner** | It still sends `kex` the old way, so the promise holds only once the owner's page is current. Newer pages never take `kex` from it. If it loses its place and joins again, its epoch starts at 0 and newer pages refuse its boxes until it reloads. If it removes a password, newer pages ignore its boxes and hear nobody until they join again. |
| **TV** | The same question, usable with the remote's arrows and OK. |

## The question, and its words

It takes the place of the stage's empty message, since no screen can show while the page
waits. **(choice)** It isn't a dialog: it covers nothing and can't be lost by pressing
Escape.

| Where | Words |
| --- | --- |
| Title | "This room has a new password", or for someone who has just joined, "This room has a password" |
| Text | "Type it to keep watching and talking. Your mic and screen are paused until you do." |
| Field and button | "Room password", "Ask the room owner", "Continue" |
| While checking | The button says "Checking…" |
| A waiting person who is now the owner | "You're the room owner now", "Type the room password to carry on, or set a new one.", and a second button, "Set a new password", which opens the owner's dialog. These words win over the next row's |
| Instead of title and text, while the newest box opens with no password | "The password may have been removed", "Ask the room owner for a new invite link, outside this room. Then leave and open it." The field stays. The page takes nothing from that box. |
| Wrong | "That password didn't open the room. Check it with the room owner, outside this room." |
| Wrong again | The same, and "If it's right, leave the room. Its connection may not be safe." |
| Chat box | "Type the room password to write" |
| Owner's dialog, no password | "Right now anyone with the link can join. Set a password and only people who know it can get in. Everyone already here types it too. Send it outside this room, not in its chat or out loud here." |
| Owner's dialog, under the field | "A short or common password can be guessed. Generate makes a strong one." |
| Toast after saving | "Password set. Send people a new invite link, and the password separately." With a generated one: "Password set. It's on your clipboard, so send it before you copy a new invite link." |
| Owner's dialog, with one | "This room has a password. Enter a new one to change it, and everyone here types the new one to stay connected. Send it outside this room, not in its chat or out loud here. If you remove it, everyone here has to leave and join again with a new invite link." |
| Toast after removing | "Password removed. Send everyone a new invite link, so they can leave and join again." |
| Lobby, link that says so | "This link is for a room with a password." |

### Neurodivergent accessibility

- **No rush.** No countdown, no time limit, no limit on tries from the page, and nothing
  that goes away by itself.
- **No surprise.** No sound, flash, or movement. The focus isn't taken from where the person
  is: someone typing a message keeps their place and their unsent text.
- **One thing to do.** One field and one button, with the next step in the first sentence.
  What is paused, and what brings it back, is on the screen, so nobody has to remember it.
- **Literal words.** No "session", "key", "encryption", or "authentication", and no blame.
- **Easy to enter.** Pasting works, a wrong try keeps what was typed, and spaces that a
  paste brought along don't count against anyone.
- **Not by color alone.** Every state has words. An error is tied to its field
  (`aria-describedby`, `aria-invalid`).
- **Screen readers** hear the title and text once, politely. An error uses `role="alert"`.
- **Keyboard and zoom.** Everything works with Tab and Enter and at 200% zoom, and the
  text meets WCAG 2.2 AA contrast.

## Owner decisions

Decided by Sloan on 2027-01-01.

| Question | Decision | Why |
| --- | --- | --- |
| Does everyone already here have to type a new password? | **Yes, for every set and change.** Their sound and picture stop until they do. | Nothing sent through a server in the middle can be kept from it. Passing a change along under the last password would give it to a server that had learned that one. |
| What about pages opened before the deployment? | **Leave them.** `VERSION` stays as it is. | Raising it would end open rooms, and an older page is no worse off against the server than today. It does go silent at a set, change, or removal until it's reloaded. |
| What happens when a password is removed? | **Everyone else leaves and joins again with a new link.** | No page ever gives up its password because of a message, so nothing a server sends or replays can open one up. |
| Should invite links say that there's a password? | **Yes, `#-HYWT22`.** | Without it a server can hide the password from someone joining. A link copied before a removal keeps asking, so the owner sends a new one. |

## Out of scope

- Protecting rooms without a password from an active server. That needs people to compare a
  code out loud.
- Guessing a weak password from `auth`. That needs another kind of password check (a PAKE)
  and a server change. The docs say it, and **Generate** makes one that can't be guessed.
- Recording who knew an earlier password, or any list of kicked people.
- A tampered page, hidden metadata, and a server that simply refuses to work.
- A button that shows the password as it's typed. The lobby and the owner's dialog have none
  either.

## Acceptance criteria

Write the first test before any fix, and see it fail on today's code.

### The reproducing test

1. In `tests/web/unit/room-keys.test.mjs`, a server in the middle that swaps every public
   key, tries every key it has learned on each box, and passes boxes on re-sealed. Ana and
   Ben are in an open room through it, and Ana sets a password. **Fails today:** the server
   must hold neither `kex` nor Ana's new secret, and must not open a chat message she sends
   afterwards.

### Unit tests

2. The same server can't read someone who joins later with the password, nor a second
   password.
3. A member the server invented learns nothing after a password is set.
4. Through that server, Ben typing the right password stays waiting. Through an honest one,
   he gets Ana's secret.
5. No box a current page sends in any test of the file holds `kex`, and each is a join box.
   Test 10 makes its rekey box by hand, as an older page would.
6. After a set, change, or removal, no box holds an earlier secret. What was sealed under the
   password doesn't open with what someone who joins after its removal gets.
7. **Replay to someone waiting.** Ben waits, having come from an open room. The server sends
   a box of its own with no password, then replays Ana's box from before the change, then a
   new welcome that isn't a resume followed by both again. He waits through all of it, holds
   no secret, and sends nothing. The same for someone who waits with an earlier password.
8. **Nothing opens a page that has a password.** Each of these leaves it with its `kex`, and
   ready or waiting, never with a secret from a box that needs no password: the owner's real
   removal, `locked: false`, a box of the server's own, and Cy, who missed that the password
   was set again after a removal, named the owner. Leaving and joining with the new link gets
   Ana's secret.
9. An older epoch from the same public key is refused. So are 0, -1, 1.5, 2^53, and a string.
   An owner who started over is still followed, and so is an earlier owner who gets the room
   back from them.
10. A rekey box from an older owner leads to one `key_request` and no change of keys. A box
    with no era that opens only with an earlier `kex`, or with none, is ignored by a page with
    a password that holds secrets.
11. The words for a removed password show while the newest box opens with none, and go once a
    newer one doesn't.
12. Saving the same password again sends no new secret, and nobody waits.
13. Each other row of [Edge cases](#edge-cases) about resuming, the owner's return, a
    stand-in who is behind, an owner who is waiting, and handing the room on.
    Also: Ben waits, goes away, the owner changes the password again, and Ben is back: he gets
    the new box, and the second password lets him in. A page resumed under a new owner takes
    that owner's box. A box that opens while a set, change, or removal is made takes no
    effect, and nothing is sealed or opened between the change and the new keys. A returning
    owner that gets a stand-in's box 2 seconds after its welcome sends no `set_password`, and
    someone who then joins with the old password doesn't get the room.
14. With someone waiting and an older page still sending, and the same after a removal, the
    owner's secrets don't change in
    30 seconds.
15. After a set, change, or removal, `keyTurn` seals with the new key at once and `sealKit`
    opens nothing under the old one. After someone leaves, both waits are as today.
16. A chat message sent, and passed back only after the sender's page began to wait, goes
    again under the same id once the password is typed. Everyone shows it once.
17. **Lost with the socket,** each with Ben as the stand-in: Ana's set, her change, her
    removal, and her key boxes alone with the `set_password` having arrived. When she's back
    she isn't asked for anything, the server has her password or none as she left it, and Ben
    gets her boxes. If Ben changed or removed the password meanwhile, she waits and sends
    nothing. Also both at once, Ana's change lost and Ben's made meanwhile: she waits, sends
    no `set_password`, the server keeps Ben's, and typing Ben's password lets her in although
    her own epoch is no lower than his box's. If he changed it and left, and only Cy has typed it, Cy's box makes her wait too,
    and typing it brings all of them back together.
18. **Welcomes, through `Room`.** A page with a password, and one that is waiting, each get a
    second welcome that isn't a resume: with the same roster, with an empty one and then
    another, with another id, and with another room code. Each keeps its `kex` or goes on
    waiting, and takes no box with no password.
19. **An idle owner who is waiting.** Ana sets a password and leaves, and Ben, who hasn't
    typed it, owns the room. Cy joins with it and asks for the keys: Ben's page sends one
    `set_owner` to Cy, Cy starts the room over, and Dee, who joins next, gets in. Ben's page
    sends none for a TV, for someone who was there before he began to wait, or for a page that
    is waiting, and none where his wait began while he owned the room. After a refusal it tries again at the next ask. Someone in the room who still
    has the earlier secrets takes Cy's. The same after a removal, with Cy joining by the
    new link. With Cy joining by an old one, the server ends up with Cy's password.
    After the removal and the hand-over to Cy, Dee joins by an old link with the old password,
    waits, and sees the words for a removed password. Through the swapping server of test 1,
    which invents the person asking, it still holds no secret and no `kex`.
20. The proof in the owner's row: a card that opens but fails its signature check doesn't
    count, nor does one replayed from an earlier era of the same password. Where the owner
    has no era, one that opens and passes does.
21. `cleanRoomCode('#-HYWT22')` is `HYWT22`, and the page knows that link has a password.

### Browser tests

22. Three people, one sharing a screen and one talking. The owner sets a password: the
    others see the question, nothing of theirs is sent, and the owner sees the line on both
    rows. Each types it, and picture, sound, and chat come back without a reload.
23. The owner removes the password. The others see that it may have been removed, and nothing
    of theirs is sent. They leave, open the new link, and picture, sound, and chat are back.
    A link from before the removal asks for a password, and then says to ask for a new one.
24. A wrong password says so and keeps the text. The right one then works, also with a space
    after it, here and in the lobby.
25. Someone away while the password changes is asked as soon as they're back.
26. A link with the dash, opened or pasted into the lobby, asks before any socket opens, also
    when the server would answer as an open room.
27. A message half typed when the password changes is still there, still focused, and can be
    sent afterwards.
28. While waiting, **Mic** and **Share screen** can't be turned on, and a microphone that is
    on can be turned off and then stays off.
29. Someone who joins a room with a password never shows "Hasn't typed the password yet", and
    nobody does in a room without one.
30. The question works by keyboard alone and with a TV's remote, and its markup has the
    label, the error's tie to the field, and the polite announcement.
31. `evening.test.cjs` gets moments in which the owner changes and removes the password. The
    recorder's rules hold, apart from the pause each causes on purpose.

The existing suites pass. Where `room-keys.test.mjs` expects Ben to get a new password by
himself, the test changes to expect him to wait. `server/` needs no
change: `set_owner` already takes any present member from the owner.

## Docs to update

Update these in the same change as the code, not before.

| File | Change |
| --- | --- |
| `docs/security.md` | **What the encryption promises:** what a strong password protects, from when, and for whom; that the page itself and the way the password was sent are trusted; that a weak one can be guessed; and that an invite link copied before the password can't warn anyone, so send a new one. **Room keys:** `kex` never travels, and a set, change, or removal starts a new list of secrets without the two waits. |
| `docs/protocol.md` | **Passwords** (what people present do at a set, change, or removal), **The owner** (a waiting owner hands the room to whoever joins next, if it was waiting before the room became its own), **Staying connected** (a resumed page asks for the keys, and a returning owner sends the password and everyone's boxes again), the older rekey box, and the link's dash. |
| `docs/features.md` | **Joining a room** and **Owner controls:** the question, joining again after a removal, the owner's line, and the link. |
| `CLAUDE.md` | **Room keys:** a password set, changed, or removed is the one exception to `keyTurn` and the linger. Add: never put `kex` in a message, never let any message or welcome take a page's password off (Sloan, 2027-01-01: after a removal everyone joins again), and never end a wait without a typed password. |
| `web/js/room-keys.js`, `web/js/crypto/keys.js` | The comments at the top, which describe today's boxes. |
| `web/index.html` | The lobby's "The server passes them along without being able to watch." It's true of an honest server only. **(choice)** Make it "Streams are encrypted in your browser. With a strong password, the server can't watch them." |
