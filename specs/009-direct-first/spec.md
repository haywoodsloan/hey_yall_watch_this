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
TURN server. It's first tried once it has been there for 10 seconds, so a connection still
settling on its route isn't counted. **(choice)**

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

So nobody's picture gets smaller, slower, or a lesser codec for the move. Of several friends,
the one that gives the shallowest tree comes first, then the least loaded. The tree may get a
level deeper: a direct route is what the move buys. **(choice)**

If the sharer's own network is the strict one, everyone is on TURN. The same rules apply, and
friends who can reach each other gather under one of them. At least one person stays on TURN.
**(choice)**

## Trying a friend

1. The sharer's page picks one viewer and one friend, holds the friend's place, and sends the
   viewer a new media signal, `try`, naming the friend. It changes nothing by itself.
2. The viewer connects to the friend, or uses the connection they have. Its stream goes on
   untouched. No second copy of the stream is sent. **(choice)**
3. The connection is **proven** when its own statistics say its route is direct. The viewer
   looks every second, for up to 8 seconds. A route may start on TURN and then change, so one
   look that says TURN isn't the end. **(choice)**
4. Once it's proven, the viewer moves as in any planned move, and takes its own viewers along.
5. If it isn't proven in time, the viewer stays where it is and nothing on the page changes.

If the friend turns the viewer away, or sends nothing within 3 seconds, the viewer goes back
to the source it left. The sharer takes it back even if its seats or upload would say no to a
newcomer, as it does now for a move that didn't take.

The sharer learns how a try went from the viewer's reports. There's no other answer.

### How often

- One try at a time for each shared screen. **(choice)**
- Each viewer and friend have a wait of their own. After a failed try it's 1 minute, then 2,
  4, and 8, and it stays at 8 for as long as both are there. **(choice)**
- Someone new has no wait, so they're tried as soon as they can help. A reload counts as
  someone new. A dropped connection that resumes doesn't.
- A friend whose direct route is lost after a move has failed too, and waits the same.
- The waits are forgotten when either person leaves or the share stops.

### Beside the other moves

- A try ranks after every move that fixes something wrong, and before those that only even the
  room out. It keeps the 5 seconds between moves. With several screens it gives way to another
  page's move (`agreed`). **(choice)**
- A needed move, such as a rescue, doesn't wait for a try. It ends the try.
- A failed try isn't a move, so it starts none of the rests that follow one.
- A promotion, swap, layer move, peak move, lift, or late cover move never puts a viewer on a
  seat that the sharer's page reaches only through TURN, if that viewer isn't on TURN now.
  Otherwise the seat it left would call it straight back. **(choice)**
- In a room where nobody is on TURN, every choice stays exactly as it is now.

## When the direct route is lost

The viewer keeps its last picture and finds a source as today: the sharer, over TURN if that's
the only way, then other friends, then the relay. **Via Jordan** goes, and **Relayed** comes
back if the new route runs through the server. Tries then start again.

## On screen

### The badge and the icon

- Both go once the stream comes from the friend, and not while a try is under way.
- Both stay for anyone still on TURN or the relay.
- The icon on the sharer's row also stands for the sharer's microphone. If that still comes
  through the server, the icon stays and its note names only the mic. See
  [Owner decisions needed](#owner-decisions-needed).
- For a screen, the last line of the badge's note becomes "The page keeps looking for a direct
  way, from Sam or through a friend, and this badge goes away when it finds one." **(choice)**
  In a browser without WebRTC, and for a mic alone, the note stays as it is.

### The note

- **Via Jordan** sits at the tile's top right, where **Relayed** was: light text on the dark
  backing that the tile's name has, in every theme, with no icon.
- It shows while a friend sends you the screen directly and your own connection to the sharer
  was last seen on TURN. Other viewers served by a friend see no note, as now. **(choice)**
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

`try {via}` is a seventh media signal. It has the shape and limits of `forward`, and only the
sharer may send it. `via` names the friend and then the viewer's current source, if that isn't
the sharer, so that the server lets the viewer signal both.

- It counts against the pair's budget and the sender's signaling allowance, as every media
  signal does.
- An older page ignores it. To the sharer that's a failed try, and the viewer stays as it is.
- An older server refuses it with an error the page ignores. Nobody is moved.
- An older friend needs nothing new: to them it's an ordinary viewer asking.

## Security, privacy, and cost

- A try connects two people in the same room, so their browsers learn each other's network
  addresses. That's so today for anyone who talks or passes a screen on. The server
  sees only which member a viewer was pointed to, as with `forward`, and logs none of it.
- The friend passes on sealed messages, as every forwarder does.
- A failed try costs the signals of one handshake, and no stream. It may hold an unused TURN
  connection until the page closes it after 30 seconds, as now. Tries cost the server nothing
  new to run, and the feature exists to lower what TURN carries.
- There's no new setting, stored value, or log line.

## Edge cases

| Case | What happens |
| --- | --- |
| The friend leaves during a try | The try ends. The viewer stays on TURN. |
| The friend fills up, or falls behind, during a try | They turn the viewer away, who goes back. |
| The viewer leaves, or stops watching, during a try | The friend's place is free again. |
| The sharer stops during a try | The watch ends, as now. |
| The room's connection drops during a try | The try fails. The stream goes on. |
| The pair already has a direct connection | The try succeeds at once. |
| The pair is already connected through TURN | The try fails after its 8 seconds. |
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
(`try`), [features](../../docs/features.md#badges) (the note), `CLAUDE.md` (the TURN rule),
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

1. A viewer on TURN for 10 seconds, with a friend who can help, gets a `try` naming that
   friend. One on TURN for less, or not on TURN, gets none.
2. One rule test for each line under "A friend can help": with that line alone broken, the
   friend isn't tried.
3. Of two friends who can help, the one that gives the shallower tree is tried first, then the
   less loaded, whichever way round they're listed.
4. With a pair that can't reach each other, tries come after waits of 1, 2, 4, 8, and 8
   minutes, and never two at once for one screen.
5. Someone who joins during a wait, and can help, is tried without waiting for it. A member
   that resumes isn't.
6. Overload, rescue, surplus, and cover moves go ahead of a try, and one that comes due during
   a try is made without waiting for it.
7. After a move, no promotion, swap, layer move, peak move, lift, or late cover move brings the
   viewer back to a seat reached through TURN in 30 simulated minutes.
8. In a room whose sharer reaches everyone through TURN, and whose viewers all reach each
   other, at least one viewer stays with the sharer, there's no loop, and the tree stays within
   five levels.
9. Random rooms with nobody on TURN play move for move as before, with one screen and with
   several.
10. Over many random rooms with some viewers on TURN, new against old: fewer streams cross the
    server (`crossing`), nobody gets a smaller layer or a codec they don't take because of a
    move, no forwarder's measured upload is filled past 80%, and time spent behind doesn't
    grow. Report the numbers, with the count of moves and the depth.
11. `simulator.test.cjs`, `scenarios.test.mjs`, and the `*-rules` tests pass.

### The try (unit tests)

12. A `try` leaves the watch's source, channel, and stats as they were until the route is seen
    to be direct. A route seen on TURN and then direct within 8 seconds counts.
13. One that stays on TURN, never forms, or whose friend leaves ends with the watch untouched.
14. A friend that refuses or stays silent sends the viewer back to the source it left, and the
    sharer takes it with all its seats held, even 8 seconds after the `try`.
15. A `forward` still moves a viewer at once, during a try too.

### The server

16. `try` reaches the viewer only from the sharer of a stream being shared, with its `via` cut
    to present members. From anyone else it's dropped, and a malformed one is refused. It
    spends the pair's budget and the signaling allowance. The viewer and the named friend may
    then signal each other.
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
30. The badge's note for a screen has the new last line. For a mic alone, and without WebRTC,
    it reads as before.

## Checks only a person can do

1. Compare the built note with the mockup, in Dark and one light theme.
2. With friends on real networks, have one person on a VPN or a phone's hotspot. Do they move
   to a friend, and does the switch go unnoticed?
3. Ask the friend who helps whether their own screen, game, or call got worse.
4. Ask someone who hasn't read this what **Via Jordan** means to them.
5. Listen for lip sync and a skip in the sound at the moment of the move.
