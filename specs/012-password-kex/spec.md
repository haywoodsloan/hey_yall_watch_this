# A password that really keeps the server out

Setting a password in a room people are already in doesn't shut out a tampered room server
that is already in the middle: the page hands it the new password's key. This spec closes
that. The password's key never travels again, so everyone in the room types a new password
themselves, and until they do their page sends and opens nothing.

Choices made here are marked **(choice)**. What only Sloan should decide is under
[Owner decisions needed](#owner-decisions-needed). The rest of the spec assumes the
recommended options.

| Mockup | Shows |
| --- | --- |
| [Type it](images/pk-1-type-it.png) | What someone already in the room sees after the password changes, here after a wrong try. |
| [Owner](images/pk-2-owner.png) | The dialog's new words, and who hasn't typed it yet. |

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

## Required behavior

### Keys

1. **`kex` never leaves the browser.** No box of any kind carries it. A `kex` in a box from
   an older page is ignored.
2. **Every key box is a join box,** salted with the sender's `kex` and never with a room
   secret alone. **(choice)** This drops the rekey box, which protected nothing more: a
   server could always get a join box by sending a `key_request`. An older page opens join
   boxes already.
3. **A rekey box from an older owner is never opened.** The page sends `key_request`
   instead, and the answer is a join box.
4. **A password set, changed, or removed starts a new list of secrets.** The owner's page
   forgets every earlier one. From the moment it sends `set_password`, it seals nothing more
   under an earlier secret, and no later box carries one. Streams change key at once, without
   the 1.5-second wait, since nobody else can hold the new key yet.
5. **What is sealed under an earlier secret no longer opens** on a page that has moved on,
   without the 30-second linger. **(choice)** Otherwise a server that held it could pass off
   its own sound or messages as a friend's. Every other key change keeps both waits.
6. **Only the owner's authentic word takes a password off.** To remove one, the owner sends
   each member a box under the old `kex` that says `open: true`, and then one with no
   password. A page drops its `kex` only for the first. It never does so because the server
   says `locked: false`, or because a box with no password arrives.
7. **Old boxes can't be replayed.** A page refuses a key box whose epoch is lower than the
   highest it has taken from that sender in this membership. A page's own epoch never goes
   down, even when it takes secrets from an owner who started over. Without this, a recorded
   removal could be played again after the same password is set again.

### Someone who hasn't typed it

A page is **waiting** when a join box from the room's owner doesn't open with the `kex` it
has. This comes from the box itself, never only from the server's `locked`.

While it waits:

- It drops its secrets and sends nothing sealed under them: no microphone, screen, call
  audio, chat, card, or forwarded stream. Shares are ended, not left running on the key they
  had. What was captured stays open, as a microphone that is off does.
- It keeps the newest box that didn't open, to test a typed password against.
- It doesn't start the room over, even if the server names it the owner.

When the person types a password:

1. The page derives `kex` and `auth` as the lobby does, and tries the box it kept. With no
   box, it sends `key_request` and waits up to 5 seconds.
2. **It opens:** the page takes the secrets, keeps `auth` for a rejoin, and sends everyone
   its card, asking for theirs. What was shared starts again, and messages that were waiting
   go out under the same ids.
3. **It doesn't:** the page says so and stays as it was. The tries cost the server nothing
   and aren't counted.

If a server really is in the middle, the right password doesn't open the room either. That's
the intended result: nobody is let in through it.

### What the owner sees

- A person whose card hasn't opened under the present `kex` has the line "Hasn't typed the
  password yet" in their row. **(choice)** The card is the proof, so this needs no new
  message, and a server can hide someone's proof but not fake it.
- While that line shows, the star that makes them the owner is hidden. A TV hands the room
  only to someone without that line.
- A stream that doesn't open from someone with that line never makes the owner start the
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
  without one. The address keeps the dash while the room has a password, so a reload asks
  too.
- A code typed by hand can't say so. The page then still relies on the server to ask.

## Edge cases

| Case | What happens |
| --- | --- |
| **Password added** | Everyone else waits until they type it. Someone still without it is heard by nobody. |
| **Password changed** | The same, also for those who typed the last one. |
| **The same password set again** | Nothing to type: the new box opens with the `kex` a page already has. |
| **The server hides the change from someone** | Their page sees no question and stays in the old room, which the server can read. Nobody with the new password hears them, and the owner sees that they haven't typed it. They open a new invite link. |
| **Password removed** | Those who had typed it carry on. Someone waiting whose own `kex` is open carries on too. Someone waiting with an older password leaves and joins again. |
| **A link copied before a removal** | It still asks for a password. The lobby says to ask for a new link. |
| **Away during a change** | The server sends an away member nothing, and a resume doesn't check the password. So every resumed page that isn't the owner asks for the keys at once (`key_request`), and waits if the box doesn't open. |
| **Lost place, joined again** | The page joins with the last `auth` that worked. If the password changed since, the lobby asks, as today. |
| **Reload** | A new page with no password. It asks, as today. |
| **Owner returns after a stand-in changed the password** | For as long as it waits for the secrets on return, and for 5 seconds after, a box it can't open from a member makes it wait like anyone else. Later ones are ignored, so a member can't silence the owner. |
| **Owner leaves while others wait** | The server may name someone who is waiting. They type the password, which their kept box proves, and take the room on. They then make a new secret if anyone left meanwhile. Or they set a new password, which starts the room over. Those who have the keys carry on with them until then. |
| **Room handed on** | The secrets and `kex` stay as they are. Nobody types anything. |
| **Two changes close together** | Only the newest box counts. |
| **Someone kicked or leaving** | A new secret, as today, with no typing. |
| **Chat crossing the change** | The sender's page sends it again under the same id once it has the new keys. Nothing shows twice. |
| **Older page, member** | It can't open the new box and can't ask, so it goes silent until reloaded. Its row says it hasn't typed the password. |
| **Older page, owner** | It still sends `kex` the old way. The promise holds only once the owner's page is current. Newer pages never take `kex` from it. |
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
| Wrong | "That password didn't open the room. Check it with the room owner, outside this room." |
| Wrong again | The same, and "If it's right, leave the room. Its connection may not be safe." |
| Chat box | "Type the room password to write" |
| Owner's dialog, no password | "Right now anyone with the link can join. Set a password and only people who know it can get in. Everyone already here types it too. Send it outside this room, not in its chat or out loud here." |
| Owner's dialog, with one | "This room has a password. Enter a new one to change it, and everyone here types the new one to stay connected. Send it outside this room, not in its chat or out loud here. Or remove it so the link alone lets people in." |
| Lobby, link that says so | "This link is for a room with a password." If there's no password any more: "Ask for a new invite link." |

### Neurodivergent accessibility

- **No rush.** No countdown, no time limit, no limit on tries from the page, and nothing
  that goes away by itself.
- **No surprise.** No sound, flash, or movement. The focus isn't taken from where the person
  is: someone typing a message keeps their place and their unsent text.
- **One thing to do.** One field and one button, with the next step in the first sentence.
  What is paused, and what brings it back, is on the screen, so nobody has to remember it.
- **Literal words.** No "session", "key", "encryption", or "authentication", and no blame.
- **Easy to enter.** Pasting works, and a wrong try keeps what was typed. A password that
  doesn't open the room is tried once more without the spaces at its ends, which a paste
  often brings along.
- **Not by color alone.** Every state has words. An error is tied to its field
  (`aria-describedby`, `aria-invalid`).
- **Screen readers** hear the title and text once, politely. An error uses `role="alert"`.
- **Keyboard and zoom.** Everything works with Tab and Enter and at 200% zoom, and the
  text meets WCAG 2.2 AA contrast.

## Owner decisions needed

### 1. Does everyone already here have to type a new password?

| Option | Cost | Closes it? |
| --- | --- | --- |
| **A. Yes, for every set and change (recommended)** | Everyone else's sound and picture stop until they type it. | Yes. |
| B. Yes when first set, but a change is passed along under the last password | No interruption on a change. A server that learned the old password gets the new one too, so a change can't repair a leak. | Partly. |
| C. No, and only correct the docs | None. | No. |

**Why A:** there's no way to send the key through a server in the middle that the server
can't read. B keeps the same hole for the case where a change matters most.

### 2. Pages opened before the deployment

| Option | Cost |
| --- | --- |
| **A. Leave them (recommended)** | In a room already open, an older page goes silent at a password change until reloaded, and an older owner's page still leaks as today. This passes as pages reload. |
| B. Raise the protocol `VERSION` | Every page must reload, and the server restart ends open rooms. |

**Why A:** it needs no server change, and it's no worse than today for anyone. Deploy while
no room is open and the difference nearly vanishes.

### 3. Should invite links say that there's a password?

| Option | Cost |
| --- | --- |
| **A. Yes, `#-HYWT22` (recommended)** | The link looks slightly different. A link copied before the password was removed keeps asking, so the owner sends a new one. |
| B. No | A server can still hide the password from someone joining and read what they say. |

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
5. No box sent in any test of the file holds `kex`, and every one is a join box.
6. Box payloads after a set, change, or removal hold no earlier secret. What was sealed under
   the password doesn't open with what an open joiner gets after its removal.
7. `locked: false`, a box with no password, and a replayed removal (with the same password
   set again since) each leave a page's `kex` as it was. The owner's real removal clears it.
8. An older epoch from the same sender is refused. An owner who started over is still
   followed, and so is an earlier owner who gets the room back from them.
9. A rekey box from an older owner leads to one `key_request` and no change of keys.
10. Each row of [Edge cases](#edge-cases) about resuming, the owner's return, an owner who
    is waiting, and handing the room on.
11. With someone waiting and still sending, the owner's secrets don't change in 30 seconds.
12. After a password change `keyTurn` seals with the new key at once, and `sealKit` opens
    nothing under the old one. After someone leaves, both waits are as today.
13. `cleanRoomCode('#-HYWT22')` is `HYWT22`, and the page knows that link has a password.

### Browser tests

14. Three people, one sharing a screen and one talking. The owner sets a password: the
    others see the question, nothing of theirs is sent, and the owner sees the line on both
    rows. Each types it, and picture, sound, and chat come back without a reload.
15. A wrong password says so and keeps the text. The right one then works.
16. Someone away while the password changes is asked as soon as they're back.
17. A link that says so asks before any socket opens, also when the server answers as an
    open room.
18. A message half typed when the password changes is still there, still focused, and can be
    sent afterwards.
19. The question works by keyboard alone and with a TV's remote, and its markup has the
    label, the error's tie to the field, and the polite announcement.
20. `evening.test.cjs` gets a moment in which the owner changes the password. The recorder's
    rules hold, apart from the pause this causes on purpose.

The existing suites pass. Where `room-keys.test.mjs` expects Ben to get a new password by
himself, the test changes to expect him to wait. `server/` needs no change.

## Docs to update

Update these in the same change as the code, not before.

| File | Change |
| --- | --- |
| `docs/security.md` | **What the encryption promises:** what a password protects, from when, and for whom; that the page itself and the way the password was sent are trusted; that a weak one can be guessed. **Room keys:** `kex` never travels, a password starts a new list of secrets, and the two waits don't apply to it. |
| `docs/protocol.md` | **Passwords** (what people present do), **Staying connected** (a resumed page asks for the keys), the older rekey box, and the link's dash. |
| `docs/features.md` | **Joining a room** and **Owner controls:** the question, the owner's line, and the link. |
| `CLAUDE.md` | **Room keys:** a password change is the one exception to `keyTurn` and the linger. Add: never put `kex` in a message, and never drop it on the server's word. |
| `web/js/room-keys.js`, `web/js/crypto/keys.js` | The comments at the top, which describe today's boxes. |
| `web/index.html` | The lobby's "The server passes them along without being able to watch." It's true of an honest server only. **(choice)** Make it "Streams are encrypted in your browser. Set a password to keep even a tampered server out." |
