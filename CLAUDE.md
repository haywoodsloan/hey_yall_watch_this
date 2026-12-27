# CLAUDE.md

Hey Y'all Watch This: a browser screen-sharing site. A static page in `web/` (plain ES
modules, no build step) and a small Python server in `server/hywt` (rooms, passwords,
signaling, media relay). On Azure the page is a Static Web App and the server runs on one
virtual machine beside its own TURN server (`infra/azure-vm`).

Read [README](README.md) for setup and commands and [docs/architecture.md](docs/architecture.md)
before changing how streaming, keys or the protocol work; update them in the same change.

## Commands

```sh
.venv/bin/python -m pytest                      # server, protocol mirror, deploy script
.venv/bin/ruff check server infra && .venv/bin/ruff format --check server infra
npm run lint                                    # ESLint over web/ and tests/
npm run test:unit                               # node --test, pure modules
npm run test:e2e                                # Chromium pages through the real server
HYWT_NO_TURN=1 npm run test:e2e                 # the same without the 5 TURN tests, which need coturn
sudo -E env "PATH=$PATH" npm run test:net       # real outages and slow uploads (Linux, root)
npm run test:browsers                           # real Firefox (needs a sound device), a hidden page
HYWT_EVENING=4 node --test tests/web/e2e/evening.test.cjs   # one busy evening again, by its number
cd server && ../.venv/bin/python -m hywt --set HYWT_DEV=1   # run locally on :8080
```

GitHub runs all of them on each push (`.github/workflows/tests.yml`, about six minutes), and
`deploy.py` deploys a commit only once its run has passed. After a push to `main`, look at that
run; a red one is yours to fix. `nightly.yml` plays 40 random evenings a night: when `deploy.py`
says the last ones went wrong, play the evening it names again and find out why.

## Traps

- **CSP.** The server sends `script-src 'self'; style-src 'self'`: no inline scripts or
  styles, no `setAttribute('style')`. Workers and worklets are real files; set styles
  through `element.style`.
- **Protocol mirror.** `web/js/net/protocol.js` and `web/js/engine/state.js` copy constants
  from `server/hywt/protocol.py` and `media_relay.py`; `test_protocol_drift.py` compares
  them. Change both sides together.
- **Names.** What a name may hold is three lists of code points (`NAME_DROPPED`,
  `NAME_SPACES`, `NAME_UNSEEN`), mirrored like the rest: never a Unicode class
  (`isprintable`, `\p{...}`), which a browser and Python answer differently. The page's
  `cleanName` must only ever give a name `valid_name` takes; `tests/names.json` holds both
  to the same names. A name is the person's once the server says so (`member_renamed`).
- **Hidden tabs.** Room upkeep runs from `ticker.worker.js` because a hidden page's own
  timers are throttled, and the sharer is usually looking at another window. That includes
  the signaling socket's keep-alive (`tick` in `net/signaling.js`): Chrome runs a repeating
  timer of a page hidden for a minute once a minute unless it plays sound or holds a live
  track or open data channel, and the server closes a socket silent for 10 seconds. Anything
  that must keep running while hidden goes on the upkeep tick, never `setInterval`.
- **Vendored builds.** `web/vendor/` holds other projects' code as they built it (RNNoise
  from Jitsi, DeepFilterNet 3 from its own repository, its program only gzipped by us, which
  the page unpacks); each folder's README says where it came from and how to replace it, and
  ESLint skips it. New DeepFilterNet files need their sizes and hashes in `FILES`
  (`web/js/engine/deepfilter.js`), the program's both packed and unpacked (`unpacked`), which
  the unit tests check.
- **Stronger compression.** With it off (`strongOn` in `settings.js`: the person's
  `strongChoice`, or with none made, whether the GPU has an AV1 or HEVC encoder) and no viewer
  asking for the full layer plain or stepped (requests 2 and 3), every `VideoEncoder`
  configuration and every byte a share sends must stay exactly as without the setting; only an
  AV1 plan carries a `contentHint` (H.264 given one ignores its bitrate, and an HEVC plan has
  none). Only the full layer is ever AV1 or HEVC: the world layer stays H.264 for every
  browser, and a full layer that repeats it (`alias`) does too. A strong plan is never layered
  (`scalabilityMode`): AV1 overshoots its bitrate so. Never set
  `hardwareAcceleration` on a share's encoder (`encoder.worker.js`): Chromium then uses the
  GPU's encoder where it has one and falls back to software by itself (there `prefer-hardware`
  is only ever asked of `isConfigSupported`). H.264 High is only ever asked for where `prefer-hardware` says the
  GPU takes it, so a software encoder's configuration stays as it was. Use the GPU only for
  the sizes and rates the browser lists it for: no workaround that tells an encoder another
  frame rate to get the GPU (Sloan's decision, 2026-12-14). A page hidden for `AWAY_MS`
  (`away` in `watch.js`) asks for the world layer and names no form, so it never holds a share
  to H.264; its report keeps `OWN_FULL`, or the planner would move people each time someone
  minimized.
- **HEVC.** A rung's strong plan is the first of AV1 on the GPU, HEVC on the GPU, AV1 on the
  CPU (`strongPick` in `encoder.worker.js`, mirrored by `strongPlace` in `engine/index.js`:
  change both). HEVC is only ever a GPU's and only for moving pictures: while the content look
  says desktop, that computer plans as without the setting, and not as `plain`. A watch is kept
  from a strong codec its page cannot decode by itself (`strongNo`), not the whole page
  (`plainOnly` is a page that decodes neither), and the sharer's words name the codec that was
  turned away (`plan.instead`, `Room.plainCodec`). A hello's `no_av1` and `no_hevc` are only
  ever `true`. The browser tests have no HEVC: they stand VP9 in for it (`hevcGpu`,
  `hevcPlays` in `compression.test.cjs`), so a real HEVC share is only ever checked on a GPU.
- **Converters.** A viewer whose GPU re-encodes a share for the viewers under it
  (`engine/convert.js`) always configures its encoder with `prefer-hardware`, the one encoder
  that is: it must fail rather than run on someone's CPU for another person's picture (Sloan,
  2026-12-17). `pickTarget` in `engine/codecs.js` is the one rule for what a converter makes;
  the converter's page follows it and the sharer's page plans by it (`cover.js`), so a change
  to it changes both. A conversion decodes the stream with a decoder of its own
  (`convertChunk`), never from the pictures its page shows: those wait for their time to play,
  and a hidden page shows none. The whole room in H.264 stays the fallback: `link.absorb` only
  ever keeps plain requests from the worker while `planCover` says every viewer is covered, or
  one that was covered within `SPARE_MS` waits on the world layer as the sharer's own direct
  viewer for a converter still in the room (`spared`, `link.here`); a covered viewer on the
  relay holds its own request for the same time (`link.spared`). A viewer that waits so is
  never put under one with only the share's codec to pass on: the second to lose a converter
  goes under the first (`waitJoin`, held a moment until that one has reported: `pairing`) or
  waits on the relay (`waits` in `route`), or the room
  turns. Never lengthen that wait without Sloan: it is the bound on a viewer's time at the
  small picture (2026-12-20). A planned move goes through `veto`. What a GPU has to do besides a
  conversion (its person's own screen, other conversions) is counted in pixels a second by
  `elsewhere` in `gpu.js` and said in the top four bits of the report's `codecs` byte (`ELSE` alone
  from an older page); of a page's two conversions only one may count the other, or both sharers'
  pages move theirs away. A new way to send a viewer to a converter calls `begins`, or two sharers
  pick the same GPU before the reports say so. A viewer that needs H.264 waits while someone may yet
  report that it converts (`awaits`, `WAIT_MS` at most), and a share starts `absorb`ed: placed at once
  it is moved twice and the room turns to H.264 for ten seconds. Reports and requests grew by bytes and bits only a
  page offering `CONVERTS` is sent, so an older page and the relay see what they always did. Play a
  change to the planning through `tests/web/unit/room-sim.mjs` (`cover.test.mjs`) before a
  browser, and through `scenarios.test.mjs`, which holds the rooms of the document "How stream
  balancing works": a change that fails one changes what the document says. The browser tests
  have no GPU and convert in software (`__hywtMediaConvert`).
- **Seats.** The sharer's seats go by merit (`engine/seats.js`). It may serve `MAX_DIRECT + 1`
  only while a swap seat resolves, and `bounce` ends that within `SWAP_MS` and keeps it from
  happening again for `SWAP_REST_MS`: nothing else may take a viewer past `MAX_DIRECT`. A
  planned move that takes a viewer off a seat (or relieves a late one, or undoes that relief)
  carries a `kind` and goes through `noted`, or it is promoted straight back (or moved again,
  or never undone). A relief is only ever undone where the room is better for it (`better` in
  `track`: a shallower tree, or less delay to need), never because the viewer is still late: a
  move back is a second interruption and must buy something (Sloan, 2026-12-19). A promotion
  reads `sureFor`, never a crept measure. A promotion or a swap is only made where the tree gets a
  level shallower, with one lift after it at most (`lifts`), and a peak move only from someone
  past `NOMINAL`: without those every freed seat was filled by moving someone for nothing (Sloan,
  2026-12-23: fewer unneeded moves). A direct viewer that waits so (`room.waiting`) is no surplus
  for `SPARE_MS`. The module and `direct.js` import each other, so it reads their exports only
  inside functions. Play any change through `tests/web/unit/room-sim.mjs`
  (`seats.test.mjs`) before a browser. A new planning rule or tie-break, here or for
  joiners, converters, or several screens, also gets a row in the matching `*-rules.test.mjs`
  (written with `planned.mjs`): the simulator's rooms hardly ever reach one.
- **Simulator.** The balancing's numbers come from `room-sim.mjs` and `screens-sim.mjs`, whose
  viewers are held to real pages by `simulator.test.cjs`: change how a page asks, waits, reports,
  or comes back, and the simulator changes with it. Viewers that lose a source together ask within
  milliseconds, all on the same reports: never settle the simulated room between two of them (it
  hid a converter coming back to no free seat, Dec 24). To hold a whole random room against real
  pages, use the kit in the project's files (`balancing/sim-vs-real/`) on a quiet machine: late
  pages make moves of their own.
- **Several screens.** The pages sharing screens hold one plan between them (`screens.js`), with no
  leader: each says once a second what it has everyone send and whom its next move touches, and
  decides for its own screen alone. With one screen, or an older page on the other, every choice
  must stay exactly as without it (`screens-rooms.test.mjs` checks both, move for move). A new
  planned move goes in `soon` (it cannot wait) or `waits` (through `agreed`, or two pages answer
  one shortage with a move each), and every way out of `balance` ends with `say`. Someone past
  `NOMINAL` over all screens is ranked last, never refused: a viewer is not left on the relay for
  it. Play a change through `screens-sim.mjs` with many rooms, new against old: ideas that read
  well (joins to the idlest first, ranking by the load over all screens) made more moves, not
  fewer (2026-12-22); only between two people both past `NOMINAL` does the less loaded come first
  (`crowding`). A change to whose GPU converts goes through `gpu-rooms.test.mjs`, and through
  random rooms with the uploads watched too: sending every conversion to the idlest GPU put them
  all on one friend's small upload, and viewers fell behind a fifth more (2026-12-23).
- **TURN.** A viewer whose stream reaches it through the TURN server from a source whose own
  does not is costly to put anyone under: the sharer's page keeps its report without `TAKES`
  (`heard` in `direct.js`) and names it only as the last thing before the relay (`forwarders`
  with `last`). Never make such a viewer refuse viewers itself (`accepting`): a room of
  TURN-only viewers then leaves people on the relay for good (measured, 2026-12-20). The
  sharer's own look counts only while it reaches someone directly (`anyDirect`).
- **Opening messages.** A source never sends on a viewer's channel inside the `datachannel`
  event: Chromium can drop those sends without a word. The viewer speaks first (`join`), and
  the source admits it on that word or, for an older page, from `upkeep` after `ADMIT_MS`,
  never from a page timer (a hidden page's are throttled). The hello must stay a message an
  older source takes for a request (`[WIRE, LAYER, 0, ASK_WORLD]`), or that source sends the
  viewer to the relay.
- **Keyframe asks.** A viewer that lost its place asks its source for a keyframe
  (`askKey`, `KEY_ASK`), and only a source whose ACCEPTED offered `KEYS`: a source sends a
  viewer that says anything it does not know to the relay, so an older page is never asked.
  The relay offers it too (`CAP_KEYS` in `media_relay.py`), passes an ask on to the sharer
  as `KIND_KEY_ASK`, and asks by itself where a viewer would wait for a keyframe (`_ask_key`):
  at most once a `KEY_ASK_MS` a layer there as well.
  Every hop asks at most once a `KEY_ASK_MS` a layer (`keyFor`), and the sharer's worker holds
  an ask within a second of the layer's last keyframe until the second is up (`askedKey`,
  `keyDue`), so a viewer that keeps failing cannot make every picture a keyframe. A still
  desktop makes a picture only on a change, so without the ask a viewer waited up to half a
  minute (Dec 21).
- **Cuts.** A network cut ends in a burst: everything a viewer sent meanwhile arrives at once.
  So a source lets reports, keyframe asks and pings past their rate go rather than sending the
  viewer to the relay (`fromViewer`, `heardBelow`; only `FLOOD` a second still does), and
  behind counts towards `SLOW_MS` only from when the pair has its route again (`steadySince`
  in `peers.js`) and, for a viewer that pings, from when it is heard again after `HUSH_MS` of
  silence (`backAt`). A sharer's relay socket lost without a goodbye (1000 or 1001) is held by
  the relay for `SHARE_HOLD_MS` for the page's next ticket (`relink`): a page that stops a share
  on purpose must close with one of those, or its viewers wait 15 seconds for nothing, and one
  that drops a socket it may have handed the relay closes it without one (4000). A relink's
  new socket (`next`) sends configurations to the relay alone (`resend(true)`): one sent to the
  direct viewers too makes every decoder anew. The old socket carries on until the new one is
  accepted. A decoder or encoder error makes it again in place (`BREAKS` within `BREAK_MS`,
  both in `watch.js` and the worker) before the watch or share fails. Play a change here
  through `interrupts.test.cjs` and `cut-asks.test.mjs`; real outages only through the kit in
  the project's files (`interrupts/`).
- **Sound lane.** A direct viewer of a source that offered `APART` takes its sound on a channel
  of its own (`lane.js`), unordered and never resent, as WebRTC sends sound. The source sends nothing on a
  lane before the viewer speaks on it, then that viewer's sound only there. A forwarder never
  puts a sound between two parts of a picture on a viewer's stream channel or in its cache
  (`sound` holds it for `flushSounds`): the viewer's `receive` would lose the picture. Sound
  from the lane is opened with `receiveWhole`, never `receive`, which would cut the stream
  channel's message in parts short. A source numbers its own sound; `lost` travels with a
  sound from the lane to `play`, which leaves the gap in place and covers it (`conceal`)
  rather than splicing the next sound on. Sound on the lane no longer waits behind the pictures,
  so each whole picture counts toward the lead or need (`pictureHeard`, `syncArrived`), raising
  it only, never reanchoring the sound. ACCEPTED's caps byte is full with `APART`: a new
  capability goes in its second byte (`caps2`), which an older page ignores. Play a change
  through `sound-lane.test.mjs` and `recovery.test.cjs`.
- **Picture lane.** A direct viewer of a source that offered `PICTURES` (ACCEPTED's second
  byte) takes its pictures on a channel of their own (`pictures.js`), unordered and given up
  after `LIFE_MS`, from the source's next keyframe on; it puts them back in turn by their numbers
  and gives a gap up after `HOLE_MS` (an ordered lane held a friend's pictures 20 s behind one
  resend, Dec 21). Keep it unordered. A configuration goes on both channels with the same number
  (`picsWay` 'both', `freshConfig`): never on the lane alone (it may be given up) nor on the
  channel alone (it may come after its keyframe). Once the lane carries pictures, pictures on the
  stream's channel are old and dropped, and the channel's half-built picture with them. A message
  given up costs the picture: `picsArrived` clears the layer, holds the viewers under it for a
  keyframe and asks for one. A lane that closes sends the pictures back to the channel only from
  the next keyframe (`letGo`). A source judges a lane behind by how long its oldest message
  waited (`picsWait`, `LANE_WAIT_MS`), never by its backlog alone, and skips whole pictures
  then: past `LIFE_MS` the connection gives up parts of every picture. A forwarder still passes
  on whole what it received. `__hywtMediaNoPics` and `__hywtMediaNoPicsOffer` make a page as one
  from before it. Play a change through `pictures.test.mjs` and `pictures.test.cjs`, and a
  narrow link through the queue kit in the project's files (`delay/`).
- **Delay.** A watch's report says `QUEUED` while its stream comes 150 ms later than its
  30-second best (`rise.js`); its source counts that viewer's full-layer pictures as lost and the
  upload as pressed (`queuedBelow`), so the sharer steps down before anything is lost. A
  forwarder whose own stream queues takes none of its viewers' word (the queue is on its way
  in). Every direct viewer weak at once is the page's own upload short: none is sent to the
  relay for it (`short` in `fanout`) nor counts as a weak branch (`survey`); the relay would
  carry the same bytes over the same upload. `__hywtMediaRise` adds to a watch's delay for the
  tests (`delay.test.cjs`, `rise.test.mjs`).
- **Bits past the plan.** The full layer's encoder is given up to twice its rung's bits
  (`boost.js`; Sloan, 2026-12-27: lean toward quality in every codec), but the room is planned by
  the rung's own (`plan.bitrate`, the configuration's `bitrate`): never raise the ladder instead,
  or viewers go further down the tree and small uploads to lower rungs. Never past the plan while
  anyone is on the relay or a TURN route (paid by the byte, and counted against that visitor), and
  back to it at the first sign of trouble. A new sign that a viewer's picture suffers joins
  `troubled`; a new way to add a viewer calls `unboost` before its copy goes; anything that weighs
  a place by what a stream takes now uses `comesIn` or `pastPlan`, never `inBits` alone. The
  encoder's bitrate changes in place (`reboost`): no new encoder and no keyframe. Weigh what an
  encoder uses by the picture (`usedOf`), never by the second: a source that draws 30 a second at
  a 60 rung uses half its rate. Play a change through `boost.test.mjs`, `boost.test.cjs`, and a
  narrow upload in the router kit (`quality-dec27/` in the project's files).
- **Upload measure.** What a page sends is read off the wire (`wireRate` in `peers.js`), never off
  what its channels drain, which swings from a third to one and a half times of it on a full uplink;
  the channels are only the stand-in for a browser without the count. A shortage right after a
  viewer came counts within seconds (`fresh` in `capacity.js`), any other only once it lasted
  `CONFIRM_MS`: a still desktop's hiccup must stay no measure. A measured sharer drops straight to a
  rung that fits (`within` in `auto-quality.js`). A forwarder that takes a viewer only on what a
  lift added says `GUESS`, and no calm move uses such a place; only a viewer on the relay tries it,
  and its probe takes over after `PROVE_MS` without a queue (`TRIAL`). The report's last flags byte
  is full with `GUESS`. Let a viewer go with `letGo`, never a bare LEAVE on the stream's channel:
  seconds of stream wait there, and closing it drops what has not left. A viewer asks for the small
  picture as it connects and the large one a moment later, so a seat is weighed at what it will soon
  take (`soonSent` in `joins.js`), never at what it asks for now. `auto-quality.js` picks a rung by
  what one copy needs; taking a viewer off is the plan's (`overloaded`), whose time over adds up
  across the steps down (`overFor`) while no one else shares. Play a change through
  `capacity.test.mjs`, `return.test.mjs`, `leave.test.mjs`, the room simulator, and the queue kit in
  the project's files (`delay/`, its `rig.sh`: the limit must sit on a router of its own, since one
  on the sharer's own computer holds the browser back and drops nothing).
- **Upload check.** A page finds out what its uplink carries before a picture depends on it
  (`upload-check.js`), so a shortage is only the measure of last resort. A quick uplink must stay
  unmeasured (`Infinity` in `checked`), or every room with nobody slow plans otherwise than it
  did. A lost message with no queue says nothing (`spoiled`): the connection halves its own rate,
  and a slow answer read off that is false. An uplink called short is checked twice, and
  `inFlight` bounds the queue it builds, which everyone the page serves would hear. While a
  figure is a check's (`page.told`), what the page sends never raises it: a burst handed to the
  connections still waits in the uplink's queue (3.3 Mbit/s read on a 2 Mbit/s uplink). A page
  never opens a connection only to check while no screen is shared. A page from before it closes
  the channel; `__hywtMediaNoCheck` makes a page one. Compare a change in alternating, repeated
  runs of the queue kit (`delay/upload-check/`): single runs differ by seconds.
- **Call audio.** Between two current pages a voice rides the pair connection's RTP audio
  (`call.js`), not a channel: the offerer's first offer carries one sendrecv audio transceiver
  (`offerVoice` in `make`) and the answerer takes it up between applying the offer and
  answering (`answerVoice`); a pair is `callable` only where both did, so a page from before it
  answers receive-only and nothing changes for it. There is no renegotiation: never add a track
  or transceiver later, put the sound on with `speak` (`replaceTrack`) and take it off with
  `quiet`, which leaves a newer share's track alone. Every packet is sealed in
  `call.worker.js` before it is sent and opened before it is played: a packet with no key is
  dropped, never sent in the clear, so keep both transforms set before the description is
  applied. A source says `[WIRE, CALL, 0, 1]` only to a listener on a callable pair, before
  the cached sound, and then sends it no sound on its channel or lane; the listener drops what
  still comes there and plays the receiver through a muted `<audio>` (Chromium's Web Audio
  hears a remote track only so) into `outlet`, never twice (`hear` hangs up an older watch of
  the same voice). A call that opens nothing within `CALL_WAIT_MS` goes back to the stream
  (`[WIRE, CALL, 0, 0]`), which a source takes only from a listener it called; anyone else saying
  it is sent to the relay as for anything unknown. A call that comes before the page's sound clock
  runs waits for it (`callWaiting`) and is never turned down for it: that would put every voice
  already talking when someone joins from a link, or in Firefox, on the stream for good. A
  screen's sound never goes on call audio.
  `__hywtMediaNoCall` makes a page as one from before it. Play a change through
  `call.test.mjs` and `call.test.cjs`.
- **Decoder queues.** A long `decodeQueueSize` is not a slow decoder while the page holds
  decoded pictures (`HELD_FREE` in `watch.js`): a GPU's decoder lends out a few pictures and
  stops until the page closes one, and the page keeps them for the room's delay. Every
  decoded `VideoFrame` must be closed, or that decoder stops for good. The browser tests have
  no GPU: `pooled` in `tests/web/e2e/helpers.cjs` stands in for one.
- **Sound clock.** A stream is stamped and played on the page's `AudioContext`, and Chromium
  runs a context that has been silent for 30 seconds from a timer, which on Windows can be a
  third slow. While any share or watch exists the page keeps an analyser with nothing after
  it, which stops that (`steady` in `audio.js`, from `create` to `drop` in `state.js`): take a
  link out of `links` only through `drop`, and never connect that analyser to anything.
- **Mic off.** A microphone turned off stays open and sends nothing (`room.heldMic`), so the
  page can say when its person talks into it (`muted-talk.js`): only one the person turned on
  in this room, never one opened by itself on joining (Sloan, 2026-12-20). `room.mic` is the
  one open, on or off; anything that acts on the microphone (Settings, noise cancelling) acts
  on that, and every way out of a room closes it (`shutdown`). A reload into the same room
  turns a microphone that was on back on (`mic-memory.js`, `sessionStorage`), and never
  reopens one that was off: a reload is how a person closes it (Sloan, 2026-12-20).
- **Staying awake.** In a room the computer and its screen stay awake until the person leaves
  (Sloan, 2026-12-18; `awake.js`, from `main.js`'s join to `onClosed`). The screen is a wake
  lock, which a browser gives only to a showing page and takes back when it hides: ask again
  on `visibilitychange`, never assume it is held. The computer is that same silent sound
  source, held for the room too (`steady(on, 'room')`), because a hidden page gets no lock:
  a new way out of a room must go through `onClosed`, or the computer never sleeps again.
  Leaving also stops the sound clock (`rest` in `audio.js`), since a running one keeps the
  sound device in use: anything that needs the clock outside a room starts it first
  (`resumeAudio`, as the speaker test does).
- **Logs.** A log line is a fixed sentence with only numbers filled in, from
  `logging.getLogger("hywt")`: never an address, name, room code, password, message or an
  error's text (`logs.py`; `test_privacy.py` reads the source and a real run for it). Do not
  add a diagnostic setting, flow log or log workspace under `infra/`, and keep Caddy and
  coturn writing nothing (`infra/azure-vm/host/setup.sh`): each would record every
  visitor's address.
- **Kicking someone.** The owner's kick ends a place through `_remove(by=)` in `rooms.py`, never
  `_refuse` or a bare close, which hold the place for a resume. The page stays out only because it
  is told a fatal error first (`KICKED`). They may join again as anyone may, and only a password
  keeps them out: never add a block of people who were kicked (Sloan, 2026-12-27).
- **Limits.** Everything a visitor can make the server do is counted against that visitor's
  allowance in `limits.py`. A new request, message or socket needs one too, and a new join
  or rename refusal needs its words in `ERROR_TEXT`. The visitor is the last
  `X-Forwarded-For` entry (`HYWT_PROXY_HOPS=1` on Azure). In the browser tests each person comes
  from an address of their own (`person` in `helpers.cjs`), and a file whose server refused a page
  anything fails and says so: open pages through `person`, or they share one visitor's allowances.
- **Nothing to buy.** The site never points anyone at something that costs money (Sloan,
  2026-12-18). Edge's HEVC notice opens only Microsoft's free listing of the HEVC Video
  Extensions (`HEVC_STORE` in `browser.js`); neither the page nor its scripts name the paid
  one, and `browser.test.mjs` reads them for it.
- **Chat and cards.** A message and a card are sealed in the browser (`crypto/keys.js`), and
  the server only ever passes the boxes: never add a field that would carry text or a
  person's ID in the clear. Text is cleaned on the page on the way out and on the way in
  (`cleanChat`). Its markdown is drawn with `createElement` and text nodes from
  `ui/markdown.js`'s tree, as a fixed list of elements (`ui/chat-view.js`), never `innerHTML`,
  and a link only ever goes to http or https through the `URL` parser. A new thing kept in the
  browser has a cap and a row in the Privacy section. The CHAT allowance counts a message's
  bytes times its recipients.
- **Chat box.** `#chat-input` is an editable element, not a textarea (`ui/plain-box.js`), so
  its last line can wrap around Send: read and set its text through `value` (`plainOf`),
  never `textContent` or `innerText` (a browser keeps a line break as a line feed, a `<br>`,
  or a `<div>`), and a test reads it with `$eval`: Playwright's `inputValue` takes fields only.
- **Recorder.** Every page of every browser test is held to `recorder.cjs`'s rules (a freeze, a
  late start, a piece that could not be opened, an error, a missing file), so a test can fail for
  something it never asserted. That is a finding: look for the cause first, as each of them was so
  far. Only a test that does that harm on purpose takes the rule off, for that one page
  (`rough: ['freeze']`), and a limit changes only on figures from many runs (`HYWT_SEEN_OUT`).
  A new way to share, watch, or join also goes into `evening.test.cjs`'s moments. Prove a new
  test by putting the bug back and seeing it fail.
- **Room keys.** Word of a new key reaches the pages of a room at different moments. What a page
  shares goes through `keyTurn` (never a new key at once, not even for a share that starts just
  then, and never one that left the list), and what it watches through `sealKit(LINGER_MS)` (a key
  that left the list still opens for a while). Each of those was a bug that only showed when people
  left, reloaded, or shared within a second or two of each other.
- **Browser test waits.** `page.waitForFunction` takes a returned promise for a yes, so its
  function must not be `async`: load what it needs in a `page.evaluate` first. The headless
  browser gives every page load new device ids; a test of remembered devices runs Chromium on
  a profile folder (`settings-plumbing.test.cjs`).
- **One server.** Rooms are in memory; do not add a second machine or scaling rules.
- **The page is on another origin.** It finds the server through `web/js/config.js`, and its
  headers come from `SECURITY_HEADERS` in `static.py`, which the deploy copies to the Static
  Web App. A new address or header goes through those two.
- **The machine is set up by one script.** `infra/azure-vm/host/setup.sh` runs again on
  every deploy, so anything it does must be safe to repeat, and it restarts only what
  changed (a restart of the room server ends open rooms). The restarts security updates need
  (the machine, the room server, coturn, Caddy) are made only by `hywt-updates`, while no room
  is open, or at 3 AM Eastern once one has waited a night (Sloan, 2026-12-22): never let
  needrestart restart those services or unattended-upgrades restart the machine.
- **coturn.** The machine runs coturn's own release, pinned at the top of `setup.sh`
  (`COTURN_VERSION` and `COTURN_SHA256`, changed together) and built there once per pin;
  Ubuntu's package (4.6.1, never patched) is installed only for its unit and its `turnserver`
  user, which the allowance counts by. coturn only warns about an option it does not know and
  runs without it, and drops options between releases: after changing the pin or
  `turn_config`, build it (`setup.sh turn-build <folder>`) and run `turn_machine.test.cjs`
  against it (`HYWT_TURNSERVER`), which fails on any complaint. The log lines stay first in
  `turn_config`: coturn reads from the top and writes a complaint about an earlier line to a
  file. Changing the pin restarts coturn alone; a change under `server/` in the same commit
  would restart the room server too and end its rooms.
- **Deploy only when asked.** `infra/azure-vm/deploy.py` creates billable Azure resources.
