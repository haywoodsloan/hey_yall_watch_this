# Balancing

A sharer's upload can't carry a copy of the stream for everyone in a big room. So viewers
pass the stream on to other viewers, and the audience forms a tree under the sharer. This
guide covers how that tree is built and when it changes.

The sharer's page does the planning (`direct.js`, `joins.js`, `capacity.js`, `seats.js`,
`screens.js`). Nothing here involves the server, except as the route of last resort.
[Streaming](streaming.md) covers how a stream travels over one link, and
[codecs](codecs.md#converters) covers how codecs constrain the tree.

## The tree

- The sharer serves three viewers directly. Those places are its **seats**. A fourth
  exists as a last resort.
- A **forwarder** is a viewer that passes the stream on. It serves up to two viewers.
- The tree goes at most five levels deep.

A forwarder passes on the encrypted messages it receives, so it never decodes anything for
its viewers. Its viewers get whatever layer it gets, which means a forwarder asks its
source for the highest layer any of its viewers wants, and each branch ends up carrying
one layer.

Some viewers are always **leaves** and forward to nobody: a voice, a probe trying to
return from the relay, and any watch on a page with the bandwidth saver on.

Everyone plays at the delay the slowest viewer needs, so depth costs the whole room. The
planner prefers a shallow tree.

## Reports

Every second each viewer sends its source a report, and each forwarder passes its viewers'
reports up. The sharer's page reads the whole room from them: who watches through whom,
who offers to take a viewer (`TAKES`), who is weak or queueing (`WEAK`, `QUEUED`), each
page's upload, and what each can decode or convert.

A report arrives up to a second after the fact, and many of the rules below exist because
of that lag.

## Placing a newcomer

A viewer asks the sharer for the stream. The sharer answers (`route` in `joins.js`) with
the first of these that applies:

1. **One of its three seats**, if one is free and its upload can carry another copy. The
   sharer always takes its first viewer itself, however small its upload: the relay would
   carry the same copy over the same upload.
2. **A forwarder with room.** The sharer names up to four, best first.
3. **A short wait**, up to three seconds, if a place is about to open.
4. **Its fourth seat**, including as a [swap seat](#the-swap-seat).
5. **A forwarder reached only through TURN**, which [costs the server](#viewers-reached-through-turn).
6. **The relay.**

Forwarders are ranked by the tree each choice would make: the fewest levels first, then a
branch that already carries the viewer's layer, then the least loaded for its upload, then
whoever was named longest ago.

A viewer that can't connect to the sharer at all says so and is named forwarders only. The
relay is for someone who can reach nobody that has the stream.

When counting whether a seat fits, the sharer counts a newcomer at what it will soon take
(`soonSent`). A viewer asks for the small picture as it connects and the large one moments
later, and counting it at the small one handed out seats the upload couldn't pay for.

## Measuring uploads

Everything a page sends leaves by one uplink: its own screen and voice, and every stream
it passes on. So the upload is measured once per page, and every stream on the page shares
that budget (`capacity.js`).

### The upload check

A page finds out what its uplink carries before a picture depends on it
(`upload-check.js`), the way WebRTC probes a path with a burst of padding. It opens an
unordered channel to another member, sends a burst that doubles its rate every round trip
starting at 2 Mbit/s, and watches for arrivals to fall behind. The rate at which a queue
starts to build is what the uplink carries.

- A check takes about a third of a second and up to half a megabyte.
- An uplink that keeps up at 16 Mbit/s is called quick and stays **unmeasured**. That
  matters: a room where nobody is slow must plan exactly as it did before the check
  existed.
- A lost message with no queue behind it says nothing. The connection halves its own rate
  after a loss, so a slow reading from that would be false.
- An uplink that reads short is checked a second time, with another member where there is
  one, and the better reading counts.
- A page checks when the screen picker opens, so the answer is ready before there's a
  picture to send. A viewer checks once, with its source. A page never opens a connection
  just to check.
- While a figure comes from a check, what the page is seen to send never raises it. A
  burst handed to the connections still sits in the uplink's queue.

### Measuring by shortage

Where no check could be made, the upload is measured the hard way: as what all the page's
links sent together in a second when the viewers of one of them all fell behind. One slow
viewer beside others that keep up is that viewer's own trouble and measures nothing.

- A shortage counts only once it has lasted ten seconds (`CONFIRM_MS`). A still desktop
  sends far less than the uplink carries, and one hiccup isn't a measure.
- The exception is a shortage that starts within five seconds of taking a new viewer.
  That viewer's copy is clearly one too many, and it counts after three seconds.
- What a page sends is read from the browser's own statistics for bytes on the wire
  (`wireRate` in `peers.js`), never from what its data channels drain, which swings wildly
  on a full uplink.

### Using the measure

- A measured uplink is only ever filled to 80% (`SAFE`).
- An unmeasured uplink counts as 10 Mbit/s (`NOMINAL`) when uploads are compared. A
  measured uplink never ranks above an unmeasured one.
- Each stream is allowed what the page's other streams don't need, the page's own shares
  first. A forwarder takes no viewer it can't carry, and when it's over budget it lets go
  of one forwarded viewer at a time.
- A measure that nothing has confirmed for 30 seconds is looked at again, by a new check
  where possible. Otherwise it lifts by one more copy than the page has been seen to
  carry. If that fails, the next try waits four times as long, up to eight minutes.
- A forwarder that would take a viewer only on what a lift added says `GUESS` in its
  report. No calm move uses such a place. Only a viewer on the relay tries it, out of
  sight, and takes it once it has played for five seconds without queueing.

When a forwarder lets a viewer go, it says so on the sound and picture lanes as well
(`letGo`). The main channel can hold seconds of stream at that point, and closing it drops
what hasn't left.

## Weak and late viewers

A viewer is **behind** when a second and a half of its layer is waiting to be sent to it,
when its picture lane's oldest message has waited 800 ms, or when its channel has stalled.
A viewer is **weak** when its source sees it behind, or when it measures itself more than
300 ms late.

Nobody should watch through a weak viewer. It keeps watching, but no newcomer is sent to
it, no planned move puts anyone under it, and the sharer moves the viewers it already has
to a healthy place. That move is a **rescue**, and the planner makes at most one every five
seconds.

A viewer sent to the relay for falling behind is taken back after a minute.

## Seats

The sharer's seats go to viewers that pass the stream on, not to whoever asked first
(`seats.js`). A seat held by someone who forwards to nobody pushes everyone after them
deeper or onto the relay.

A direct viewer is **idle** when it serves nobody and doesn't offer to: its bandwidth saver
is on, its uplink is full, or it's weak. After ten seconds of that it's idle for its seat.

### The swap seat

When every seat is held, nobody in the tree offers to take a viewer, and some seat-holder
is idle, a newcomer that would otherwise go to the relay is taken as one viewer more. The
idea is that it becomes the forwarder the idle viewers move under.

With all four seats held, the swap seat is a fifth place, and that lasts 15 seconds at
most (`SWAP_MS`). If the swap hasn't resolved by then, the newest direct viewer goes to the
relay, and nobody is taken past the fourth seat for a minute after. Nothing else may ever
take the sharer past its fourth seat.

### Moves between seats

- **Idle first.** While the sharer serves more than three, an idle seat-holder moves under
  a forwarder before any other direct viewer does.
- **Promotion.** A seat that comes free is filled from below by the viewer that forwards
  and would save the most levels. It happens only where the tree gets a level shallower,
  and only on an upload measure that isn't a guess. Otherwise the seat is better kept for
  the next person to join.
- **The swap.** With three seats held and one idle, an idle seat-holder makes way for a
  viewer below that forwards, under the same shallower-tree condition. A viewer moved off
  a seat isn't promoted back for five minutes.

## Planned moves

Once a second the sharer's page plans at most one move (`balance` in `direct.js`), taking
the first that's due:

| Move | When |
| --- | --- |
| Cover | A viewer has no codec it can play. See [converters](codecs.md#placing-viewers). |
| Overload | The sharer has been over 80% of its upload for long enough. |
| Rescue | A viewer's source is weak. |
| Surplus | The sharer serves more than three. Idle seat-holders go first. |
| Relief | A leaf under a healthy source has been late for ten seconds. It moves once, to another forwarder. |
| Undo | A relief made the room worse. |
| Friend | A viewer on TURN has reached a friend directly. See [viewers reached through TURN](#viewers-reached-through-turn). |
| Layer | A viewer's layer changed, for example by going full screen, and another branch carries it. |
| Promotion, swap | A seat can go to someone who uses it better. |
| Peak | Someone sends more than 10 Mbit/s over all screens, or the same share of a measured upload. One of their viewers moves. |
| Lift | The deepest level can be emptied by moving everyone on it two levels up. |
| Late cover | A viewer gets a conversion it doesn't need, or a converter's GPU is busier than another's. |

The first seven fix something that's wrong. The last five wait while a full-screen choice is
still settling. A peak move, a lift, and a late cover move are **calm moves**: nothing is
wrong, and they only even the room out. Within five seconds of any move, only a surplus
move is made.

Rules that keep the planner from thrashing:

- **A move must buy something.** A promotion or swap must make the tree shallower. A lift
  must empty its level. A peak move must leave both people carrying clearly less than the
  one it relieves.
- **No ping-pong.** For five minutes, calm moves never put a viewer back under the source
  a planned move took it from.
- **Relief is undone only for the room's sake.** A relieved viewer that's still late isn't
  sent back for that reason alone, because the way back is a second interruption. It goes
  back only if the tree gets shallower or the room's delay improves by at least 50 ms.
- **Rests.** A relieved viewer isn't relieved again for five minutes. A viewer moved off a
  seat isn't promoted back for five minutes.
- **Codecs come first.** Every move is checked against the codec plan (`veto`) so that
  none leaves a viewer without a codec it can play.

A viewer that a planned move sent away and that comes straight back is taken by the sharer
again, even past what its measure allows. A move that didn't take shouldn't strand anyone
on the relay.

## Several screens

Each sharer's page plans its own screen, but the people who forward one screen forward the
others too, over the same upload. Two pages planning alone would both give the same person
two viewers, and both would react to the same shortage with a move each.

So the sharers' pages hold one plan between them (`screens.js`). Every pair opens a data
channel, and once a second each says what it has everyone sending for its screen and whom
its next move touches. There's no leader, and nothing is handed over when a sharer leaves.

What changes with more than one screen:

- A forwarder that one more viewer would push past 10 Mbit/s over all screens is ranked
  after everyone with room. It's ranked last, never refused: nobody is left on the relay
  for it.
- For four seconds, a viewer that another page just gave someone counts against that
  person's upload before the reports show it.
- A calm move is announced half a second before it's made and isn't made if another
  page's move touches the same people. Needed moves don't wait.
- The pages also share which GPUs they've put to work
  ([whose GPU converts](codecs.md#whose-gpu-converts)).

With one screen shared, or when the other sharer's page predates this, every choice is
exactly what it was without it. In simulated rooms, two screens took 11% fewer moves and
three took 16% fewer, at the cost of a tree 2 to 3% deeper.

## Viewers reached through TURN

A viewer whose stream arrives through the TURN server is costly to put anyone under: every
stream it forwarded would cross the server too. So the sharer's page treats such a viewer
as not offering places. It's named to a newcomer only as the last option before the relay,
and the viewers it already has stay where they are.

The viewer itself still says it takes viewers. Making it refuse left people on the relay
for good in rooms where everyone was behind TURN.

The rule applies only when the sharer reaches at least one member directly. If the sharer
reaches everyone through TURN, the strict network is the sharer's own, and the room plans
as it would without the rule.

### Moving to a friend

A viewer on TURN may reach another viewer directly. The sharer's page finds out
(`friend.js`) and moves it there:

1. A viewer is on TURN when its connection to whoever sends it the screen runs through the
   TURN server. After 15 seconds of that, the sharer's page picks a friend who could take
   it and sends it `try`. It runs one try at a time.
2. The viewer connects to the friend beside its stream. If the route is direct within 8
   seconds, it says `reached`.
3. The move is an ordinary planned move. The friend must still have a place, by its upload,
   the depth of the tree, and the codecs. A viewer whose GPU can convert isn't moved to a
   friend who, or anyone above whom, gets the screen in no codec they play.

The friend with the shallowest resulting tree comes first, then the least loaded. A pair
that fails waits a minute, then twice as long after each further failure, up to eight
minutes. A later planned move that takes the viewer off that friend is a failure too. A
move that can't wait ends the try under way. No calm move puts a viewer that left TURN
back on it, or under a friend the two failed with. Only a new try does that.

## The bandwidth saver

The bandwidth saver in Settings makes every watch on the page a leaf. Its reports never
offer a place, so the sharer names it to nobody. Turned on while the page is forwarding,
it lets every viewer go at once, and each finds another source and keeps its picture. A
leaf never converts either, so the saver is also how someone keeps their GPU out of it.

## Working on the planner

The planner's numbers come from simulation, and its rules interact in ways that are hard
to guess. Ideas that read well have made things worse. Before trying a change in a
browser:

1. Play it through the simulators, `tests/web/unit/room-sim.mjs` for one screen and
   `screens-sim.mjs` for several, over many random rooms, new against old. Watch the
   number of moves, the time viewers spend behind, and the tree depth.
2. Add a row for any new rule or tie-break to the matching `*-rules.test.mjs`. Rooms
   played second by second hardly ever reach the rarer rules, so each rule has a test in a
   room written down for one tick of the planner (`planned.mjs`).
3. Run `scenarios.test.mjs`, which holds worked examples of whole rooms.

The simulated viewers are held to real pages by `simulator.test.cjs`. If you change how a
page asks, waits, reports, or comes back, change the simulator with it.
[Testing](testing.md#the-planner) has more.
