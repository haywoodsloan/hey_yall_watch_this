# Room recovery

When the room server restarts, the pages that were in a room get it back by themselves, with
the same code, link, password, and owner. Today a restart ends every room.

Choices made here are marked **(choice)**. Everything else is the accepted design or the
owner's decision.

| Mockup | Shows |
| --- | --- |
| [Coming back](images/rr-1-getting-back.png) | The notice while the room comes back. |
| [Could not](images/rr-3-could-not.png) | The front page when it didn't. |

Match their layout and behavior, not their pixels. The real toolbar also has Quality, Stream
audio, and See my screen, which stay. Where a mockup differs from this text, follow this text.

## What happens today

Checked against `f65874f`.

| Claim in the design | In the code |
| --- | --- |
| `room_not_found` shuts the room down and stops captures. | True, but it's the second refusal. The page first asks for its place and gets `resume_expired`, then joins afresh and gets `room_not_found` (`signaling.js`). That also deletes the room's chat from the browser. |
| A page that joins as a new member shares its screen and mic again by itself. | True (`welcomed` in `room.js`). |
| The owner can hand the room on, so that must be restored. | True. The choice (`chosen`) is only in the server's memory. |
| A page reloads for a new version. | Only between rooms. In a room that can happen only when the server refuses its protocol version. |
| The room server keeps nothing on disk. | True. Its service can't write anywhere today, so it needs a folder of its own. |

Three more facts matter here:

- A page already gives up 2 minutes after it lost the server.
- Every failed return counts as a failed join, and an address gets 20 at once. A full room
  behind one address could use them up after a restart and be locked out.
- Retries run on a page timer, which a browser may slow to once a minute in a hidden tab.

## Words used here

- **Ticket:** a signed note the server gives each member's page. It lets that page bring back
  its room, or its place there, after a restart.
- **Change count:** a number for each open room that goes up when older tickets must stop
  counting.
- **Recovery time:** the first 2 minutes after the server starts, the only time it takes
  tickets. **(choice)**

## Behavior

### When it applies

1. Recovery is for a server restart only: a deployment, a crash, or a reboot. A dropped
   connection to a server that kept running works as today.
2. The server makes a new random ID at each start and tells every page. A page uses its
   ticket only when that ID differs from the one it knew.
3. Any one member can bring the room back, also alone. Nobody waits for the owner.

### Coming back

4. The first valid ticket opens the room again with its code, its password, and the owner's
   last choice of a new owner. Everyone else with a valid ticket joins that room.
5. Each person keeps their member number. So the usual rule names the right owner whatever
   order people return in: the chosen member while present, else the lowest number. Until the
   owner is back, someone stands in, as today. A chosen owner who isn't back when the recovery
   time ends is forgotten, as after a long drop today.
6. Nobody types the password again. The page still has its keys in memory, and the ticket
   stands for the password.
7. The room gets a new secret, so someone kicked just before the restart can't open what
   follows.
8. Sharing resumes by itself, screen and mic, without a new screen picker. A mic that was off
   stays off. Direct pictures and sound carry on while the server is down, as in any drop, and
   pause for a moment as the room comes back.
9. These stay as they were: chat on screen, unsent text, the topic, raised hands, status,
   volumes, mutes, and hidden screens. Marks on screens are cleared, since each share starts
   anew. **(choice)**
10. The people list shows who is back. Returning people make no join sound and no "joined"
    message, and those not back yet make no "left" message. **(choice)**
11. A page tries its ticket at least every 4 seconds, also in a hidden tab, until 2 minutes
    after it lost the server. **Leave** works throughout.

### The notice

12. "Server restarted, getting your room back…" shows at the top of the stage as soon as the
    page knows of the restart: the server said it was stopping, or it answers with a new ID.
    Until then the page says "Reconnecting…", as today.
13. It goes once the room is back, but stays at least 3 seconds so it can be read.
    **(choice)**

### When it doesn't work

14. After 2 minutes the front page opens with the name and code still there and the words "The
    server restarted and your room could not be brought back. Create a new room and send the
    new link." **Create a new room** is the highlighted button. This also holds if the front
    page first reloads to a newer version.
15. If the server never answered at all, the words are today's "The server could not be
    reached." The page can't know that it restarted. **(choice)**
16. A ticket with a wrong signature, as after the secret is lost, doesn't end this sooner. The
    page puts the ticket away and tries to join by code every 10 seconds until its 2 minutes
    are up. `slow_down` isn't final in that time. **(choice)**
17. Captures stop then, and not before. The room's chat is deleted from the browser as today
    when a room is gone, and kept when the server was only unreachable. One exception: when the
    room is open again and answers the page with `wrong_password`, `password_required`, or
    `try_later`, the page stops at once with those words.

18. If the server says the room has no password now and the page still has one's key, the page
    keeps its key until the room's owner, or whoever stood in for an owner who is back, says it's
    gone, in a box sealed under that key or under one of the last room secrets the page still
    holds. Until then it gives nobody any keys, also if it owns the room. If no such box comes
    within 10 seconds, the page leaves, and the front page says that the server calls the password
    gone and the owner, or whoever stood in, didn't confirm it. Others there may have known the
    password, but only the owner is asked. If the server says the room has a password after all,
    the page stays and asks for the keys again. **(choice)**

### Someone who wasn't in the room

19. They can't bring a room back. Once it's back, they join by link and password as usual.
20. Before that, during the recovery time, they read "The server just restarted, and no room
    with that code is back yet. Try again in a minute." **(choice)**

## Tickets

1. Each member gets a ticket on joining and on every resume, since they may have missed one.
   Everyone present gets a new one when the change count goes up.
2. A ticket names the room's code, the room's random label, the change count, the member's
   number, the chosen owner, and the page's public key. It carries a check for the room's
   password that can't be tested without the server's secret, so nobody can guess the password
   from a ticket.
3. The change count goes up when someone leaves for good or is kicked, when the password is
   set, changed, or removed, and when the owner hands the room on. It's on the disk before
   anyone is told of the change. It goes up once more for each restored room when the recovery
   time ends, so tickets from before the restart are then worthless. Two things don't change
   it: the server's own stop, and setting the password the room already has or removing one
   it doesn't have. Those also make no ticket outdated.
4. After a start, the server takes a ticket only with a right signature, a label on its disk,
   and the count that label had at the start. It takes each place once. Any place given since
   the start, by a ticket or a join, counts as taken, so a ticket from this start can't bring
   back someone who was kicked in it.
5. **If the welcome got lost,** the same ticket from the same page key takes its own place
   again while the room still holds it, and replaces the old socket. It needs no password, as
   a resume doesn't. Once that person has left or been kicked, the ticket is spent.
6. If the password changes during the recovery time, unused tickets no longer stand for
   it. Their holders need the new password. Other changes then don't shut out people who
   are still on their way back. The room as it is now wins over what their ticket says.
7. A page with an outdated ticket can still join by code and password once someone else has
   brought the room back. It keeps trying until its 2 minutes are up.
8. A ticket sent from another page key (a reload) doesn't stand for the password. The page is
   asked for it, as any reload is today, and joins under a new number. The old place is then
   spent.
9. In a restored room, new numbers start at the larger of the time in Unix seconds and one more
   than the highest number seen, the chosen owner's included. So a newcomer never gets the number of someone still on their
   way, and never comes before them as owner. That fits the largest number allowed until 2038.

### What's on the disk

| Kept | Until |
| --- | --- |
| One random secret of 32 bytes. It signs the tickets. | The server starts with no open room on its disk. It then makes a new one. **(choice)** |
| For each open room, a random label and its change count. | The room's last member goes. For a room emptied during the recovery time, until that time ends or 30 seconds after its last member left, whichever is later. An entry whose room nobody brought back goes when the recovery time ends. |

The server writes nothing else there: no code, name, address, password, password check, or
member. The system keeps each file's modified time, which says when the room's count last
changed. The label is random and not made from the code, because codes are short enough to
guess.

- Someone who joins an empty room whose entry is gone, as after a reload alone, gives it a new
  random label. That's on the disk before their welcome. Tickets with the old label are
  worthless.
- The folder is the server's own, such as `/var/lib/hywt-rooms`. It isn't `/var/lib/hywt`,
  where a script run by root keeps its notes.
- Only the server's own user can read the folder. The secret is never logged, committed, or
  part of a deployment.
- Without a folder set, as on your own computer, or with one it can't read, the server gives
  no tickets and a restart ends rooms as today. **(choice)**

## Security

| Threat | What holds |
| --- | --- |
| **Forged ticket** | Refused, and counted as a failed join. Knowing a code gives nothing. |
| **Changed ticket** (another number, code, or owner) | The same: the signature covers every field. |
| **Outdated ticket** | Refused. It can't open the room, take a place, or bring back an old password or owner. |
| **Replayed ticket** | Each place is taken once per start, and only its own page key can retake it while it's held. A ticket doesn't work outside the recovery time, for a room that has closed, or on a page that never lost the server. |
| **Stolen ticket** | It's worth what today's resume token is: its holder can take that one place during the recovery time. They can name that page's public key, but without its private key they can't open the keys sent to it. From another page key they need the password too. Tickets stay in the page's memory, and for a reload in `sessionStorage` for at most a minute. |
| **Guessing the password with a ticket** | Wrong tries count for the room's label, also before the room is back, and stay counted once it is. After ten in a minute the answer is `try_later`, as today. |
| **Kicked member** | Their ticket is outdated at once. They can join again by code and password, as today. The server keeps no list of kicked people. |
| **Two pages restoring at once** | The first opens the room and the second joins it. There's never a second room with that code. Both tickets have the same count, so both say the same password and owner. |
| **Someone takes the code first** | Only a ticket opens a room under a given code. New rooms get random codes. In the very unlikely case of the same one, the room that is open stays, and the old one can't come back. |
| **Restart in the middle of a change** | The disk is written first, so an old ticket never wins. If the server dies before the new tickets arrive, that room can't come back. Accepted. |
| **A tampered server** | It gains nothing new. It can already end rooms and name any owner. A page keeps its password key whatever the server says. Only a box sealed under that key, or under one of the last three room secrets the page holds, can tell it that there's none now. So only someone who knew the password, or was in the room recently, can, also if they have left or been kicked since. |

**If the secret leaks,** its reader already has the server's files. During a recovery time
they could open a room under a code they know, claim any place or owner, and get past the
password check. With a ticket in hand they could test password guesses. They still couldn't
open anything in a room with a strong password, past or future. In a room without one they
could pose as a member. The cure is to delete the secret and restart, which ends the rooms
open at the time.

**If a new count can't be written,** the server deletes the room's entry, so no ticket for it
works after a restart. It logs a fixed sentence, tries again every few seconds, and gives out
new tickets once it succeeds. Only if the deletion fails too could a restart accept an outdated
ticket. Accepted.

## Privacy

- The server never learns a password, as today.
- The disk shows how many rooms were open, how often each changed, and when it last did (the
  files' own modified times), and nothing about whose.
- The server's ID is random and says only that it restarted.
- Log lines stay fixed sentences with numbers. No ticket, label, secret, or ID is logged.
- The saved ticket gets a place in the `hywt.seat` row of "What the browser keeps".

## Limits

- A good ticket isn't a failed join, and nor is the refusal that answers a genuine ticket when
  no room is open under its code yet. So a full room behind one address gets back in. During
  the recovery time, a refused resume isn't counted either. **(choice)**
- After that time a refused resume is counted, so a page away for more than 35 seconds doesn't
  ask for its place, which is gone by then. With a ticket it first asks which start of the
  server this is, by a join of version 0, which the server refuses without counting it. Then it
  joins with its ticket if the server restarted, and by code if not. **(choice)**
- A wrong password is always a failed join, with a ticket or without, and a join that reaches
  the password check is held to the same limit as today. A forged or changed ticket, or one
  sent for another code, is a failed join too. Each try still counts against requests and
  signaling.
- A restored room counts as a room of the first person back. A valid ticket is never refused
  for that person's number of rooms or new rooms. **(choice)**
- If the server is full, an empty room makes space as today. Otherwise the page keeps trying.
- No seat is held for people on their way back. If newcomers fill the room, they read "That
  room is full." **(choice)**
- A room emptied during the recovery time stays open until that time ends or 30 seconds after
  its last member left, whichever is later. It keeps its password and the places taken, so a
  latecomer doesn't bring back an older state. A full server may still end it to make space,
  and its entry then goes too.
- Every change on the disk is there before anyone is told, also through a power cut. So each
  one counts against an allowance of the visitor who caused it. Past it nothing is refused:
  the room's entry goes, as when a count can't be written, and comes back with new tickets
  within seconds. The server pays for that, once every few seconds a room at most, so one
  visitor can't leave the others without tickets. **(choice)**

## Edge cases

| Case | What happens |
| --- | --- |
| One person was in the room | They get it back alone. |
| Connection was down when the server stopped | Their ticket works unless the count went up meanwhile. |
| The server restarts again during recovery | It works again the same way. People who returned have tickets, and those on their way keep theirs unless the count went up. |
| The room was empty at the restart | It's gone. |
| The first one back leaves before the others return | The room waits for them until the recovery time ends, and never less than today's 30 seconds. |
| The welcome is lost on the way | The page sends the same ticket again and gets the same place. |
| Pressing **Leave** or closing the tab while the server is down | They don't come back, and nobody is told. |
| Reload while the server is down | The new page can bring the room back within a minute, with the password if there is one. The screen has to be shared again by hand, since the browser ended the capture. The mic follows today's reload rule. |
| The new server refuses the page's protocol version | The page reloads to the new version, and then it's the row above. The person presses **Join room**. |
| A page from before this feature | It has no ticket, so its room ends as today unless it finds the room already back. |
| Rolled back to a server without this feature | Rooms end as today. |
| The machine is replaced, or its disk is lost | Rooms can't come back. Pages say so after their 2 minutes. |
| The stand-in kicks someone or hands the room on before the owner is back | It counts, as for a stand-in today. |
| A computer wakes after the recovery time | It joins by code and password if the room is back, else the front page. |

## Neurodivergent accessibility

- **No surprise.** No sound, flash, or movement. Nothing takes the focus, and a half-written
  message stays.
- **Nothing to do.** The notice asks for nothing and covers no controls.
- **No countdown.** It doesn't show the 2 minutes running out.
- **No flood.** One notice, not one message for each person who returns.
- **One next step.** The failure names what happened and the one thing to do. That button is
  highlighted and has the focus, and the words stay until the person acts.
- **Literal words.** No "session", "ticket", or "token", and no blame.
- **Not by color alone.** Both states have words. The notice is read out once, politely
  (`role="status"`), and the failure is an alert.
- Both work with the keyboard and at 200% zoom, in every color theme, with WCAG 2.2 AA
  contrast.

## With the new password rules

`origin/password-kex` ([012](https://github.com/haywoodsloan/hey_yall_watch_this/blob/password-kex/specs/012-password-kex/spec.md))
changes only the page's keys, not what the server checks. It isn't merged here, so this section
and AC29 to AC32 are **deferred: needs 012**. Whichever merges second makes these true:

1. **A recovered page keeps its key pair, `kex`, era, epochs, and whether it's waiting.** 012
   already says that no later welcome changes them. Being the first one back isn't starting a
   room: the page makes a new secret in the same era, or the returning owner's boxes would be
   ignored.
2. **Recovery counts as a resume** for 012's steps after one. Other pages ask for the keys,
   and an owner who is back sends everyone their boxes and the password again. That also
   repairs a password change that the restart cut off. Where the password is the same, it
   makes nobody's ticket outdated.
3. **Someone who hasn't typed a new password is still waiting when they're back.** Their
   ticket gives them their place and never the keys. If they're first, the room comes back
   with the new password.
4. **A waiting stand-in doesn't hand the room on by itself during the recovery time,** or a
   newcomer would own the room before its owner is back. Newcomers wait for their keys until
   then.
5. **After a removal** the ticket says there's no password. Pages that had one still wait and
   join again with a new link, as 012 says.
6. **Links with a dash** (`#-HYWT22`) keep it through recovery and on the front page.

Notes for whoever integrates them:

- A restore doesn't call `keys.begin`, so `kex`, era, and epochs stay. The secret is made in the
  same era.
- An owner who is back runs `ownerBack()` (`room.js`).
- `onHeir` isn't called before the recovery time ends (`welcome.recovery`).
- A waiting page that the open room answers with `password_required` waits, as 012 says, and
  isn't ended by Behavior 17's exception.

Without 012, the page keeps the `kex` it has, which today may have come from the owner's box.

## Out of scope

- Long connection drops, and saving rooms for later.
- Moving rooms between machines, or a second server.
- Restoring the server's copy of recent chat, or anyone's used-up allowances.
- Restarting for updates while rooms are open. `hywt-updates` keeps its rule.
- Protecting a room without a password from a tampered server.

## Owner decisions needed

None. The change count is read here as kept on the disk, under a random label, since a count in
memory would be lost in the restart it's for.

## Acceptance criteria

### Server tests

1. Three people, a password, and a chosen owner. After a restart with the same folder, any one
   ticket brings back the code, the password, and the choice. In all six orders of return, the
   chosen owner owns the room at the end and everyone has their old number. The same with a
   ticket got on a resume, after the count went up while that person was away.
2. A newcomer then needs the right password. Their number is at least the clock's Unix seconds,
   and with the clock set back to 0, one more than the highest number seen.
3. Refused, with no room opened: a ticket with any one field changed or any one character
   replaced, one signed with another secret, one for a closed room, and one after the recovery
   time. A ticket has one valid spelling: another that decodes to the same bytes is refused.
4. After each of a kick, a leave, a password set, changed, or removed, and a hand-over, a
   ticket from before it is refused after a restart, also when it's the first to arrive. The
   new ones work.
5. A kicked member with an old ticket can't open the room or take a place. Once it's back, they
   can join with the password.
6. The same ticket twice from the same page key gives one place with the same number, and the
   first socket closes. After that person leaves or is kicked, it's refused. So is a ticket
   given out in this start. Two tickets at the same moment give one room with both people.
7. After a password change during recovery, an unused ticket doesn't get in without the new
   password. After someone leaves or is kicked then, an unused ticket still works. So does one
   after the owner sets the same password again, or removes one where there is none, and
   neither raises the count.
8. A ticket from another page key gets `password_required` in a room with a password. Ten wrong
   passwords sent with it before the room is back give `try_later`, also once it is.
9. Stopping the server with people in a room leaves the counts as they were. Two restarts in a
   row bring the room back. When the recovery time ends, a restored room's count is one higher,
   everyone present has a new ticket, and after another restart only those work.
10. A full room of 16 from one address returns, each page after a refused resume, and nobody is
    told `slow_down`. Forged tickets from one address are, after 20.
11. A dropped connection with the server still running never uses a ticket.
12. The first one back leaves, and 40 seconds later another ticket gets the same room. With a
    password changed in between, it needs the new one. If the last member leaves 2 seconds
    before the recovery time ends and joins again 5 seconds later, it's the same room with the
    same password.
13. A kick whose count can't be written leaves no entry for the room, and the kicked member's
    ticket is refused after a restart. With no folder, an unreadable one, or one that can't be
    written, the server starts and rooms work.
14. The secret is readable only by the server's user. It's the same after a restart with open
    rooms, and new after one without.
15. A room's only member reloads, and then the server restarts. The ticket from after the reload
    brings the room back, and the one from before it is refused.
16. The server restarts, nobody returns, and the recovery time ends. The folder then has no
    entry for the room, and after another restart its old tickets are refused.

### Privacy tests

17. After a run with names, codes, passwords, and addresses in flight, the folder holds only the
    secret, labels, and counts, and none of those strings. The same code opened twice under the
    same secret gets two different labels.
18. `test_privacy.py` finds no ticket, label, secret, or server ID in the log, also when the
    disk fails.
19. Two servers that differ only in their secret give different password checks for the same
    room, label, and password. A ticket holds neither `auth` nor its SHA-256.

### Browser tests

20. Three people, one sharing a screen and one talking, in a room with a password. The server
    restarts on the same port. All see the notice, then picture and sound are back with no
    click, no password, the same address, and no join sound or "joined" message. A new chat
    message reaches everyone, and someone new joins by the link and password.
21. The topic, a raised hand, a status, a volume, and a half-written message with its focus are
    as they were. A mic that was off is off.
22. The same with the server killed instead of stopped, and with a page whose tab is hidden.
23. The server comes back with an empty folder: 2 minutes after the loss, and not sooner, the
    front page opens with the words, the code, and **Create a new room** highlighted and
    focused. That button makes a room. The same after the page reloads to a newer version.
24. Someone alone with an outdated ticket gets the same. Both tests move the clock, and neither
    page ever shows `slow_down`'s words, also with four pages at one address.
25. A link opened before the room is back shows the "not back yet" words, and works after.
26. A reload while the server is down brings the room back, with the password typed again.
27. The notice shows for at least 3 seconds, is a polite status, and doesn't move the focus.
28. `evening.test.cjs` gets a server restart as a moment.

**Deferred: needs 012.**

29. The first one back is a stand-in and the owner returns last: both hold the same secret, and
    nobody is asked for a password.
30. Someone waiting is still waiting after a restart, holds no secret, and sends nothing. As the
    first one back, they don't hand the room to a newcomer before the recovery time ends.
31. The owner changes the password and the server dies before it hears: once the owner is back,
    the server has the new password.
32. The owner is back and sends the same password again as 012 asks. Someone who returns after
    that with an unused ticket gets in with their old number and no password.

### On the host

33. A deployment that restarts the server, with a room open, brings the room back. So does a
    reboot that takes less than the page's 2 minutes. The deploy's last line no longer calls
    such rooms ended.

## Docs to update with the code

`docs/protocol.md` (staying connected, the owner), `docs/security.md` (what the server knows,
what the browser keeps, limits), `docs/architecture.md` (a restart ends rooms),
`docs/features.md` (after a deployment), and `infra/azure-vm/README.md` (the folder, the secret,
and what a deployment does to rooms).
