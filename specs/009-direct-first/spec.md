# Direct first

A viewer who gets a screen through the site's TURN server is moved to a friend who can reach
them directly. The picture they have keeps playing while the friend's connection is tested.
After the move the red **Relayed** badge is gone, and a small note says **Via Jordan**.

Design source: [Direct first decisions](https://claude.ai/artifact/CvCs78TLC2L9T3bq49uQs8).
Its decisions are fixed. Where it was silent or not yet agreed, the choice made here is
marked **(choice)**. Two questions are open, under
[Owner decisions needed](#owner-decisions-needed).

| Mockup | Shows |
| --- | --- |
| [Before](images/dr-1-relayed.png) | **Relayed** on the screen and on the sharer's row. |
| [After](images/dr-2-through-friend.png) | **Via Jordan** on the screen, and no icon on the row. |

The mockups are simplified. Match their layout and behavior, not their pixels. The real
toolbar also has **Quality**, **Stream audio**, and **See my screen**. Keep them. Where a
mockup and this text differ, follow this text.

## What the site does today

| Thing | Today |
| --- | --- |
| A viewer on the WebSocket relay | `return.js` tries a direct route again after 10 seconds, then up to a minute apart. |
| A viewer on TURN | Nothing tries again. To the page it's an ordinary direct watch (`Watcher.relayed` only marks it), though the badge's note says "The page keeps trying to connect directly". |
| The TURN rule | `heard` in `direct.js` keeps such a viewer from being given viewers, except as the last thing before the relay. It never moves the viewer itself. |
| Who knows | The viewer sees its own route (`relayed` in `peers.js`). The sharer's page sees its direct viewers' routes, and hears of the rest through `TURNED` in their reports. |
| Two friends' route | Often known already: everyone who talks has a connection to everyone who listens. Otherwise it's unknown until tried. |
| A planned move | The sharer's `forward` moves a viewer at once. It keeps its picture, sound, and own viewers, and goes back if the new source doesn't answer. Nothing checks that the new route is direct. |
| The sharer's row | The icon shows for the sharer's screen or microphone, whichever is relayed. |
| A viewer served by a friend | Nothing on the page says so. Only the connection report does. |

## Who is moved, and to whom

The sharer's page plans this, as it plans every other move. It applies to screens. A voice
never goes through a friend.

**A viewer is on TURN** when its connection to whoever sends it the screen runs through the
TURN server. It's first tried once it has been there for 15 seconds. **(choice)** A page looks
at a route as it connects and every 10 seconds after, so by then a second look has said so
too, and a connection that was still settling isn't counted.

**A friend can help** when all of these hold:

- They watch the same screen and offer to take a viewer (`TAKES`), and not on a guess
  (`GUESS`).
- Their upload, as the planner measures it, holds one more copy within the usual 80%. If
  their branch would start to carry the full layer, the sharer's upload holds that too.
- While several screens are shared, one more copy doesn't take them past one upload over all
  of them (`crowds`).
- They aren't weak or late, or watching through someone who is.
- They aren't on TURN themselves, unless the sharer reaches everyone that way. This is today's
  TURN rule (see [Owner decisions needed](#owner-decisions-needed)).
- They don't watch through the viewer being moved, and the tree stays within five levels.
- The viewer keeps a codec it can play, and nobody loses theirs (`veto`).
- Where the viewer's GPU can convert, the friend and everyone above them get the screen in a
  codec they play. Otherwise a cover move would lift the viewer straight back.

So the move gives nobody a smaller layer, a lower frame rate, or a lesser codec. Of several friends,
the one that gives the shallowest tree comes first, then the least loaded. The tree may get a
level deeper, which can add delay for the room: a direct route is what the move buys.
**(choice)** The move only ever takes viewers off the sharer, so it never takes the sharer past
its seats (`MAX_DIRECT`).

If the sharer's own network is the strict one, everyone is on TURN. The same rules apply, and
friends who can reach each other gather under one of them. At least one person stays on TURN.
**(choice)**

## Trying a friend

The test and the move are apart. The test changes nothing. The move is an ordinary planned
move.

1. The sharer's page picks one viewer and one friend, and sends the viewer a new media signal,
   `try`, naming the friend. No place is held.
2. The viewer connects to the friend, or uses the connection they have. Its stream goes on
   untouched, and no second copy is sent. **(choice)** An idle connection is kept open at both
   ends for the length of the test.
   As a test starts, the viewer opens a short-lived channel with a label nothing takes, so the friend's idle connection stays.
   The viewer ignores a `try` that names itself, the sharer, or its source.
3. The viewer asks the connection for its route at once and then every second, and never goes by
   what it last saw. A route may start on TURN and then change, so the test runs for up to 8
   seconds. **(choice)**
   The test saves each route it finds (`seen` in `peers.js`), so the badge and the note after a move read it.
4. If the route is direct, the viewer tells the sharer with a second new signal, `reached`.
   Otherwise it says nothing.
5. The sharer's page checks again that the friend can help, and sends an ordinary `forward`.
   The viewer moves as it does today, with its own viewers.
   On `reached`, the viewer must also still be on TURN, have the same source, and not be in `moved`. Any move of that viewer ends its try.
   A `forward` that puts the viewer on a converter calls `begins`, and it runs `agreed` like any move that can wait.

A try with no `reached` within 10 seconds has failed. So has one whose `forward` couldn't be
sent in that time, because the friend can no longer help or other moves went first, and one
whose friend then didn't take the viewer. In that last case the viewer goes back as after any
planned move.

### How often

- One try at a time for each shared screen. **(choice)**
- Each viewer and friend have a wait of their own. After a failed try it's 1 minute, then 2,
  4, and 8, and it stays at 8 for as long as both are there. **(choice)**
- Someone new has no wait, so they're tried as soon as they can help. A reload counts as
  someone new. A dropped connection that resumes doesn't.
- A friend whose direct route is lost after a move has failed too, and waits the same.
- A viewer moved under a friend and found on TURN there counts as a failed try for the pair.
- A later planned move that takes the viewer off the friend is a failure of the pair too.
- If `reached` arrived but other moves used the time, the pair is tried again after the shortest wait, which doesn't double.
- The waits are forgotten when either person leaves or the share stops.

### Beside the other moves

- A try ranks after every move that fixes something wrong, and before those that only even the
  room out. It keeps the 5 seconds between moves. With several screens it gives way to another
  page's move (`agreed`). **(choice)**
- A needed move, such as a rescue, doesn't wait for a try. The sharer's page makes it and
  forgets the try, and ignores a `reached` that comes later.
- A try isn't a move, so it starts none of the rests that follow one. The `forward` does, and
  one that takes a viewer off a seat is noted as such (`kind`, `noted`).
- A layer move, promotion, swap, peak move, lift, or late cover move never puts a viewer that
  isn't on TURN now back on it: not on a seat that the sharer's page reaches through TURN, nor
  under a friend while that pair's wait runs, or after the two have failed. Otherwise the seat it left would call it straight
  back. Needed moves stay free. **(choice)**
- That veto isn't part of `light` or `sure`, which needed moves use, and `swapMove` vetoes the promoted forwarder too.
- In a room where nobody is on TURN, every choice stays exactly as it is now.

## When the direct route is lost

The viewer keeps its last picture and finds a source as today: the sharer, over TURN if that's
the only way, then other friends, then the relay. **Via Jordan** goes, and **Relayed** comes
back if the new route runs through the server. Tries then start again.

## On screen

### The badge and the icon

- Both go once the stream comes from the friend, and not during the test.
- Both stay for anyone still on TURN or the relay.
- The icon on the sharer's row, unlike the badge on the screen, also stands for the sharer's
  microphone. If that still comes through the server, the icon stays and its note names only
  the mic. See [Owner decisions needed](#owner-decisions-needed).
- For a screen, the last line of the badge's note becomes "The page keeps looking for a direct
  way, from Sam or through a friend, and this badge goes away when it finds one." **(choice)**
  In a browser without WebRTC, and for a mic alone, the note stays as it is.

### The note

- **Via Jordan** sits at the tile's top right, where **Relayed** was: light text on the dark
  backing that the tile's name has, in every theme, with no icon.
- It shows while a friend sends you the screen directly, if that screen has come to you
  through TURN at some time during this share. The watch remembers that until the share stops
  or you stop watching. Other viewers served by a friend see no note, as now. **(choice)**
- It never shows together with **Relayed**. The "H.264", "Half rate", or "720p" badge goes to
  its left.
- It's plain text: no button, focus stop, or opening note. **(choice)**
- It follows a rename. A long name is cut with an ellipsis, and the tile's own name keeps
  clear of it.
- It hides with the other labels when the pointer rests, and comes back with them.
  **(choice)**
- It shows in the room, in full screen, and in a pop-out. Nothing shows in the people list, and
  neither Jordan nor the sharer is told.

## Protocol

Two new media signals, each with one key of its own, `friend`, a member id:

| Signal | From | Meaning |
| --- | --- | --- |
| `try` | The sharer, to a viewer | See whether you reach this friend directly. |
| `reached` | The viewer, to the sharer only | I do. |

- The server passes each on only in that direction, and drops a `try` whose friend has left
  without a word, as it does for anyone who is gone. Neither lets the viewer signal the friend
  about the stream: the `forward` does that, as now.
- Both count against the pair's budget and the sender's signaling allowance, as every media
  signal does.
- An older page ignores `try`, so the try fails and the viewer stays as it is.
- An older server refuses `try` with an error the page ignores. Nobody is moved.
- An older friend needs nothing new: to them it's an ordinary connection, then an ordinary
  viewer asking.

## Security, privacy, and cost

- **Addresses.** A try connects two people in the same room, and a connection shows each
  one's browser the other's public network address. Today that happens between a talker and
  each listener, and between a viewer and whoever passes the screen on. With this, two people who
  only watch may learn each other's address too, even when the try fails. Nobody is asked first.
- The server sees which two members a try names, as with `forward`, and logs none of it.
- The friend passes on sealed messages, as every forwarder does.
- A failed try costs the signals of one handshake, and no stream. It may hold an unused TURN
  connection until the page closes it after 30 seconds, as now. Tries cost the server nothing
  new to run, and the feature exists to lower what TURN carries.
- There's no new setting, stored value, or log line.

## Edge cases

| Case | What happens |
| --- | --- |
| The friend leaves during a try | The try ends. The viewer stays on TURN. |
| The friend fills up, or falls behind, during a try | No `forward` is sent. The viewer stays on TURN. |
| The viewer leaves, or stops watching, during a try | The try is forgotten. |
| The sharer stops during a try | The watch ends, as now. |
| The room's connection drops during a try | The try fails. The stream goes on. |
| The pair already has a direct connection | The try succeeds at once. |
| The pair is already connected through TURN | The try fails, unless the route turns direct during the test. |
| The friend turns on the bandwidth saver after the move | They let the viewer go, who finds another source, as now. |
| The viewer has the bandwidth saver on | They can be moved. It costs them no upload. |
| The viewer is on TURN for two screens | Each sharer's page moves its own. |
| The viewer passes the screen on to others | They move along, if the tree stays within five levels. |
| A viewer on the WebSocket relay | `return.js` brings them back as now. If they land on TURN, tries start. |
| A hidden page | Tries run from the upkeep tick, so they work there too. |
| No TURN server | Nobody is on TURN, so nothing changes. |

## Neurodivergent accessibility

- **Nothing to do.** It works by itself. There's no question, setting, or time limit.
- **No surprise.** A failed try is never seen. A move changes one label, with no sound,
  toast, or animation beyond the labels' own fade.
- **Calmer, not busier.** A red warning gives way to a quiet note, and the note is never
  there for people who had no warning.
- **Steady.** The waits and the seat rule keep the label from flipping back and forth.
- **Plain words.** "Via Jordan" names a person, not a technique, and doesn't rely on color.
- **Screen readers.** The note is ordinary text in the tile, read when you go there and never
  announced. The name is whole there even where it's cut on screen.
- **Contrast.** The note passes 4.5:1 over any picture, in all eleven themes, with more
  contrast, and with forced colors. No inline style or script.

## Docs

Update in the same change: [balancing](../../docs/balancing.md) (planned moves, and viewers
reached through TURN), [streaming](../../docs/streaming.md#routes), [protocol](../../docs/protocol.md)
(`try` and `reached`), [security](../../docs/security.md) (who learns whose address),
[features](../../docs/features.md#badges) (the note), `CLAUDE.md` (the TURN rule),
and the worked rooms in `scenarios.test.mjs` if one changes. Change the simulator with the
page: it needs pairs of viewers that can or can't reach each other, and a viewer that answers a
`try`.

## Out of scope

- Moving a voice off TURN, or off the relay.
- Changing how a viewer comes back from the relay, or where a newcomer is first placed.
- Trying the sharer's own route again once it has settled on TURN.
- A friend who takes viewers only on a guess, or whom the TURN rule
  [leaves out](#owner-decisions-needed).
- A switch to turn this off, a way to pick or refuse a helper, or telling the friend that
  they're helping. The bandwidth saver already keeps a page from passing anything on.
- A note for every viewer that a friend serves.
- Changes to the TURN server, its allowances, or hosting.

## Owner decisions needed

Neither stops the build. The spec follows the recommendation for both.

1. **The icon while the sharer's mic is still on TURN.** You decided that the icon on the
   sharer's row goes away for a viewer who moves to a friend. That icon also stands for the
   sharer's voice, which always comes straight from them and so stays on TURN. With Sam's mic
   on, the icon would remain. *Recommended:* keep it for the mic, with a note that names only
   the mic. Hiding it would say something untrue.
2. **A friend who is on TURN too.** Two people in one office may both be on TURN and still
   reach each other directly. Your first decision would let one help the other. `CLAUDE.md`'s
   TURN rule says nobody is put under such a viewer except as the last thing before the relay,
   unless the sharer reaches everyone through TURN.
   *Recommended:* keep the rule. Both then stay on TURN. Allowing it would save one stream in
   that case, but it changes a rule that holds for the whole planner.

## Acceptance criteria

**[TURN]** marks a criterion that needs real coturn. **[net]** marks one that needs the
network tests' Linux namespaces and root. Both may run in a Linux Docker container. The rest
run anywhere.

### Planning (unit tests and the room simulator)

1. A viewer on TURN for 15 seconds, with a friend who can help, gets a `try` naming that
   friend. One on TURN for less, or not on TURN, gets none.
2. One rule test for each line under "A friend can help": with that line alone broken, the
   friend isn't tried.
3. Of two friends who can help, the one that gives the shallower tree is tried first, then the
   less loaded, whichever way round they're listed.
4. With a pair that can't reach each other, tries come after waits of 1, 2, 4, 8, and 8
   minutes, and never two at once for one screen.
5. Someone who joins during a wait, and can help, is tried without waiting for it. A member
   that resumes isn't.
6. Overload, rescue, surplus, and cover moves go ahead of a try. One that comes due during a try
   is made at once, and a `reached` that comes after it moves nobody.
7. After a move, no layer move, promotion, swap, peak move, lift, or late cover move brings the
   viewer back to a seat reached through TURN in 30 simulated minutes. None puts a viewer that
   isn't on TURN under a friend while that pair's wait runs, one that is on TURN may be put
   there, and a rescue may do either.
8. In a room whose sharer reaches everyone through TURN, and whose viewers all reach each
   other, at least one viewer stays with the sharer, there's no loop, and the tree stays within
   five levels.
9. Random rooms with nobody on TURN play move for move as before, with one screen and with
   several.
10. Over at least 200 random rooms from fixed seeds, with some viewers on TURN, new against
    old, with the upload check working: fewer streams cross the server (`crossing`), no move gives anyone a smaller layer or a
    lesser codec, the sharer never serves more than it did, no forwarder's measured upload is
    filled past 80%, and the total time spent behind grows by no more than 2%. Report the
    numbers, with the count of moves, the depth, and the room's delay. The 2% bar holds only
    with the upload check: without it time behind grows by 8.8%, and the forwarder and
    sharer bars fail too.
11. `simulator.test.cjs`, `scenarios.test.mjs`, and the `*-rules` tests pass.

### The try (unit tests)

12. A `try` leaves the watch's source, channel, and stats as they were, whatever it finds. A
    route seen on TURN and then direct within 8 seconds sends one `reached`, to the sharer.
13. One that stays on TURN, never forms, or whose friend leaves sends nothing. A direct route
    remembered from before, on a connection that now runs through TURN, sends nothing either. An
    idle connection isn't closed by either page during a test.
14. On `reached`, the sharer sends a `forward` if the friend can still help, and none if not.
    With no `reached` in 10 seconds, or one from a viewer or about a friend it isn't trying, it
    sends none.
15. A `forward` during a test moves the viewer at once and ends the test.

### The server

16. `try` passes only from the sharer of a stream being shared, and `reached` only from another
    member to that sharer. Each names exactly one member. A malformed one is refused. A `try`
    whose friend has left is dropped with no answer, and after a `try` alone the viewer and the
    friend still can't signal each other about the stream. Both spend the pair's budget and the
    signaling allowance.
17. The privacy, drift, and limits tests pass, and nothing about a try is logged.

### In the browser

18. **[TURN]** Sam shares. You reach Sam only through TURN and Jordan directly. Your screen
    shows **Relayed**, then **Via Jordan**, and the icon on Sam's row goes. The recorder's
    rules hold throughout: no freeze, no missing piece, no error.
19. **[TURN]** The same, except that you reach Jordan only through TURN: **Relayed** stays, your
    source never changes, and the recorder sees no break.
20. **[TURN]** Then Priya joins, whom you reach directly: you move to her without waiting out
    Jordan's wait.
21. **[TURN]** After a move, Jordan leaves: your picture comes back through TURN with
    **Relayed**, and **Via Jordan** is gone.
22. **[TURN]** You pass the screen on to Kim as you're moved: Kim stays under you, and the
    recorder sees no break for her.
23. **[TURN]** With Sam's mic on, and on TURN, the icon stays after the move and its note names
    only the mic.
24. **[TURN]** The five existing TURN tests pass. Any that this feature would now change keeps
    its point by leaving no friend able to help.
25. **[net]** The existing network tests pass. With a friend's network cut after a move, the
    viewer's picture comes back without a reload.
26. An ordinary viewer that a friend serves, with no TURN involved, sees no **Via** note.
27. With the note's state set by the test: it's at the top right, never beside **Relayed**, to
    the right of a "720p" badge, clear of the tile's name at 360 pixels wide with two
    32-character names, and follows a rename.
28. The note fades with the other labels after 2.5 seconds at rest and comes back with the
    pointer, in the room, full screen, and a pop-out. It's no focus stop.
29. It meets 4.5:1 over a white and a black picture in all eleven themes, with
    `prefers-contrast: more`, and with forced colors. No page logs a content security policy
    error.
30. The badge's note for a screen has the new last line, on the tile and on the row. The row
    icon's note for a mic alone, and either note without WebRTC, reads as before.

## Checks only a person can do

1. Compare the built note with the mockup, in Dark and one light theme.
2. With friends on real networks, have one person on a VPN or a phone's hotspot. Do they move
   to a friend, and does the switch go unnoticed?
3. Ask the friend who helps whether their own screen, game, or call got worse.
4. Ask someone who hasn't read this what **Via Jordan** means to them.
5. Listen for lip sync and a skip in the sound at the moment of the move.
