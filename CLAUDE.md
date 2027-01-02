# CLAUDE.md

Hey Y'all Watch This is a browser screen-sharing site: a static page in `web/` (plain ES
modules except the theme script, no build step) and a small Python server in `server/hywt`
(rooms, passwords, signaling, and a media relay). On Azure the page is a Static Web App, and
the server runs on one virtual machine beside its own TURN server (`infra/azure-vm`).

## Where to read

Read the guide for an area before changing it, and update it in the same change.

| Guide | Covers |
| --- | --- |
| [README](README.md) | Setup, commands, and configuration. |
| [docs/architecture.md](docs/architecture.md) | The overview: parts, code map, design rules, and glossary. Start here. |
| [docs/protocol.md](docs/protocol.md) | Rooms, signaling messages, and the relay's wire format. |
| [docs/streaming.md](docs/streaming.md) | Encoding, playback, sync, connections, lanes, and recovery. |
| [docs/balancing.md](docs/balancing.md) | The viewer tree, upload measures, seats, and planned moves. |
| [docs/codecs.md](docs/codecs.md) | AV1, HEVC, viewer forms, and converters. |
| [docs/features.md](docs/features.md) | The page's features and UI behavior. |
| [docs/security.md](docs/security.md) | Encryption, privacy, logs, and per-visitor limits. |
| [docs/testing.md](docs/testing.md) | The test suites, hooks, and CI. |
| [infra/azure-vm/README.md](infra/azure-vm/README.md) | Hosting and deploying. |
| [tv/android/README.md](tv/android/README.md) | The TV app: installing, building, and signing. |
| [tv/roku/README.md](tv/roku/README.md) | The Roku app: installing, how it works, BrightScript traps, and what is unknown. |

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

GitHub runs all of them on each push and pull request (`.github/workflows/tests.yml`, about
six minutes). **A push to `main` goes live**: once its tests pass, `deploy.yml` puts it on the
site and shares a screen there. After a push to `main`, look at both runs. A red one is yours
to fix. `nightly.yml` plays 40 random evenings a night and runs the TURN tests on coturn's
newest release. When a deployment warns that the last night went wrong, find out why: replay
the evening it names, or see the coturn rules below.

## Writing docs

The docs are for people. Keep them short and current.

- Describe how things work now. History, dated anecdotes, and measurement diaries belong
  in commit messages. Keep a number only when it explains a decision.
- Each fact has one home. Link to it instead of repeating it.
- Update the existing section. Don't append a paragraph to the end of one, and delete
  what a change made untrue.
- Write plainly: short sentences, active voice, "you" for the reader, standard technical
  terms, and the names used in the code. Always use the Oxford comma.
- Use sentence-case headings, tables for reference material, and numbered lists only for
  steps.
- Rules for anyone changing the code go in this file. Explanations go in `docs/`.

## Rules

Each of these was learned from a bug or is the owner's decision. "Sloan" with a date
marks a decision that isn't yours to change.

### The page

- **CSP.** The server sends `script-src 'self' 'wasm-unsafe-eval'; style-src 'self'`. No
  inline scripts or styles, and no `setAttribute('style')`: set styles through
  `element.style`. Workers and worklets are real files.
- **The picture isn't an overlay.** `div.tile-view` is a child of `.tile-frame` like the
  badges and the bar. Every selector for "what lies over the picture" (`OVERLAY` in
  `rest.js` and `app.css`) excludes it, or the picture fades and the pointer on it never
  rests.
- **Popped-out screens.** A tile moves into its window and back (`ui/popouts.js`). What it
  uses of `document` or `window` comes from its own `ownerDocument`, and nothing in it may
  wait on a timer of the main page, which is often hidden then. Never read a moved canvas
  back with `getImageData` in a loop: it crashed Chrome's renderer.
- **Hidden tabs.** Room upkeep runs from `ticker.worker.js`, because a hidden page's own
  timers are throttled and the sharer is usually looking at another window. That includes
  the signaling keep-alive (`tick` in `net/signaling.js`): Chrome runs a repeating timer of
  a page hidden for a minute only once a minute, unless the page plays sound or holds a
  live track or an open data channel, and the server closes a socket that's silent for 10
  seconds. Anything that must keep running while hidden goes on the upkeep tick, never
  `setInterval`.
- **Colors and signs.** A color comes from the theme's palette or a mix of it (`app.css`),
  never a literal, except what stays the same in every theme (`theme-css.test.mjs` lists
  it). Mixes are declared on every element that sets a theme, not `:root` alone. A new emoji
  sign goes in a `span.sign-mark`, which backs it where a theme would swallow it, unless
  words beside it say the same. Never put `danger` text on `raised` or `hover`.
- **Focus.** A new sound, notice about other people, or motion goes through Focus
  (`focus.js`), and a problem never does. A notice about other people goes through `Room.news`,
  everything else through `onNotice`. Script asks `still(win)`, never the reduced-motion media
  query. A quiet check comes before `Chimes.due` starts its wait, and a message that names its
  reader (`Room.namesMe`) gets past.
- **Vendored builds.** `web/vendor/` holds other projects' code as they built it: RNNoise
  from Jitsi, and DeepFilterNet 3 from its own repository. Each folder's README says where
  it came from and how to replace it, and ESLint skips it. New DeepFilterNet files need
  their sizes and hashes in `FILES` (`web/js/engine/deepfilter.js`). Its program is the one
  file we changed (gzipped, and the page unpacks it), so it needs both its packed and
  unpacked figures (`unpacked`). The unit tests check them. Flite, the robot voice, is the
  one we compile, with a small wrapper of our own (`tools/flite/`, its source unchanged).
  Its file's size and hash are in its README, which the unit tests check.
- **Nothing to buy.** The site never points anyone at something that costs money (Sloan,
  2026-12-18). Edge's HEVC notice opens only Microsoft's free listing of the HEVC Video
  Extensions (`HEVC_STORE` in `browser.js`). Neither the page nor its scripts name the paid
  one, and `browser.test.mjs` reads them to make sure.
- **The page is on another origin.** It finds the server through `web/js/config.js`, and
  its headers come from `SECURITY_HEADERS` in `static.py`, which the deploy copies to the
  Static Web App. A new address or header goes through those two.

- **On a TV.** A TV only watches and listens (Sloan, 2027-01-01), with a remote: four arrows,
  OK, and Back. Whatever a TV shows must be reachable by those or left out (`ui/tv-view.js`,
  `.tv` in `app.css`). A new thing on the page that a person must click, such as a dialog, needs
  a look with `?tv`.
  - A TV never keeps a room it can't run: its hello says `tv`, and it hands the room on
    (`heir`). Anything new that only the owner can do needs a thought for a room whose other
    members are all TVs.
  - The app keeps the TV awake only while a screen shows (`wake` in `tv-view.js`), and stops
    when its page is gone. Google's rules for a TV app ask for that, so don't make it
    room-long, and keep the page from taking a screen lock of its own there (`inTvApp` in
    `awake.js`).
  - Never tell a held key by `event.repeat` alone: Android's WebView doesn't set it (`held`).
  - A remote can't scroll words. A page of the menu shows all of its words at once, under the
    longest names with and without spaces (`fits` in `tv.test.cjs`), so a button's words wrap
    and a page about a report is wider (`wide`), with the notices beside it.
  - What a TV leaves out (a hidden screen, a blocked person, a screen set aside, the voices) is
    one rule, `asideFor` in `tv-view.js`, and each watch is marked as it's made
    (`room.onWatcher`), not at the next tick: a blocked person's screen showed for a moment.
    While the TV has anyone blocked, a member's streams wait for their card (`unsure`), which
    comes after the first streams are asked for.
  - A block is the TV's alone, by person ID (`person-prefs.js`), and nothing of it is sent.
  - The app opens one thing outside itself: Google Play's page for the TV's WebView
    (`Store.java`), which is free. The page can ask for it (`update`) but can't say what opens,
    so keep it without arguments.
  - The app is also in store form. A change under `tv/android` needs a new signed app on the
    site and the same version as a bundle for the stores (`tv/android/README.md`).

### Protocol, server, and privacy

- **Protocol mirror.** `web/js/net/protocol.js` and `web/js/engine/state.js` copy
  constants from `server/hywt/protocol.py` and `media_relay.py`, and
  `test_protocol_drift.py` compares them. Change both sides together.
- **Names.** What a name may hold is three lists of code points (`NAME_DROPPED`,
  `NAME_SPACES`, `NAME_UNSEEN`), mirrored like the rest. Never use a Unicode class
  (`isprintable`, `\p{...}`): a browser and Python answer those differently. The page's
  `cleanName` must only ever produce a name that `valid_name` accepts, and
  `tests/names.json` holds both to the same names. A name is the person's once the server
  says so (`member_renamed`).
- **Logs.** A log line is a fixed sentence with only numbers filled in, from
  `logging.getLogger("hywt")`. Never an address, name, room code, password, message, or an
  error's text (`logs.py`; `test_privacy.py` reads the source and a real run to check).
  Don't add a diagnostic setting, flow log, or log workspace under `infra/`, and keep Caddy
  and coturn writing nothing (`infra/azure-vm/host/setup.sh`). Each would record every
  visitor's address.
- **Limits.** Everything a visitor can make the server do is counted against that
  visitor's allowance in `limits.py`. A new request, message, or socket needs one too, and
  a new join or rename refusal needs its words in `ERROR_TEXT`. The visitor is the last
  `X-Forwarded-For` entry (`HYWT_PROXY_HOPS=1` on Azure). In the browser tests each person
  comes from an address of their own (`person` in `helpers.cjs`), and a file whose server
  refused a page anything fails and says so. Open pages through `person`, or they share
  one visitor's allowances.
- **Relay allowance.** TURN and the WebSocket relay share one allowance, 15 GB in three days
  for each address (Sloan, 2027-01-01), and the machine's firewall is the only one that counts
  it (`quota_rules` in `setup.sh`). Never give either path a limit of its own again. What the
  firewall hashes an address to must stay what `mark` in `visitors.py` makes, or the relay never
  stops: `test_turn_and_the_relay_draw_on_one_allowance` holds both to a real kernel. Anything
  new that relays streams from the machine has to be counted there too, and has to stop.
- **Kicking someone.** The owner's kick ends a place through `_remove(by=)` in `rooms.py`,
  never `_refuse` or a bare close, which hold the place for a resume. The page stays out
  only because it's told a fatal error first (`KICKED`). A kicked person may join again as
  anyone may, and only a password keeps them out. Never add a block list of people who
  were kicked (Sloan, 2026-12-27).
- **Room keys.** Word of a new key reaches the pages of a room at different moments. What
  a page shares goes through `keyTurn`: never a new key at once, not even for a share that
  starts just then, and never a key that has left the list. What it watches goes through
  `sealKit(LINGER_MS)`: a key that has left the list still opens for a while. Each of
  those was a bug that only showed when people left, reloaded, or shared within a second
  or two of each other.
- **A password set, changed, or removed** is the one exception to `keyTurn` and the
  linger: it starts a new list of secrets, used at once, and nothing from before it opens.
  Never put `kex` in a message, never let any message or welcome take a page's password
  off (Sloan, 2027-01-01: after a removal everyone joins again), and never end a wait
  without a typed password.
- **Chat and cards.** A message and a card are sealed in the browser (`crypto/keys.js`),
  and the server only ever passes the boxes. Never add a field that would carry text or a
  person's ID in the clear. Text is cleaned on the page on the way out and on the way in
  (`cleanChat`). Markdown is drawn with `createElement` and text nodes from
  `ui/markdown.js`'s tree, as a fixed list of elements (`ui/chat-view.js`), never
  `innerHTML`. A link only ever goes to http or https, through the `URL` parser. A new
  thing kept in the browser has a cap and a row in
  [what the browser keeps](docs/security.md#what-the-browser-keeps). The CHAT allowance
  counts a message's bytes times its recipients.
- **Card boxes.** The hand, the topic, and each status go in sealed boxes the server can
  only measure ([protocol](docs/protocol.md#cards-and-the-topic)).
  - A new field keeps every preset state the same length (`CARD_WIDTH`, `HAND_WIDTH`, and
    `TOPIC_WIDTH` in `pad.js`, `signals-cards.test.mjs`). A full topic box is 1023
    characters of the 1024 the server takes, so it has no room for anything more.
  - Every box goes through `post` in `cards.js`, which holds a page to `MOST_A_SECOND`, and
    anything asked or sent again runs from `tick`, never a timer. `signals-cost.test.mjs`
    holds what that costs.
  - A report and its answer each ride in a card of their own (`tell`), padded like a hand
    (`cardPad`), so the server can't pick out a card that carries one by its length.
- **Feedback.** What the form sends becomes a public issue, posted by a bot for anyone at all
  (`feedback.py`).
  - Everything a person or a page wrote stays in a fenced block in the issue, or a note could
    mention people, link, or show pictures in the project's name.
  - The connection report goes along, so it never holds a name, a room code, or an address.
    Anything new in `report.js` has to be fit for strangers to read.
  - Its key may write issues in this one repository. Never give the app another permission.
- **Room rules and reports.** An app store asks an app that shows what other people share for
  rules a person agrees to, an age check, and a way to report someone. Sloan asked for the age
  confirmation and reporting on a TV and on a computer (2027-01-02).
  - The words speak for Sloan, so a change to them is his to approve: the rules
    (`#rules-words` in `index.html`, and the line after them for a computer and for a TV), their
    label, the button that agrees, and everything a report says (`report-words.js`). The age is
    in the rules, the button says Agree, and the label is Rules (Sloan, 2027-01-02). Raise
    `RULES` (`rules.js`) with a change people should agree to anew.
  - Nothing joins a room before `Lobby.gate` says yes: not a link that joins by itself, and
    not a new way in. The ask starts on its heading, so a second Enter doesn't agree.
  - A report goes to the room's owner, who can kick the person (Sloan, 2027-01-02: "reports go
    to the room owner so they can kick them if they want to"). It is a field of a card sealed
    for the owner alone (`reports.js`). Never send one to the server, to the room, to the
    feedback form (its issues are public), or to the person reported, and never keep one.
  - Say a report arrived only once the owner's page answered (`heard`), and say no more than
    that: not that the owner read it or will act. A card can be lost, and an older page never
    answers.
  - Nobody stands over the owner, so the page says there is no one to report them to. Don't
    offer a Report that does nothing.
  - A report for child abuse material also says how to reach the authorities, and that is all
    the page does about the room's owner (Sloan, 2027-01-02: "the report page can help
    them submit it to NCMEC too as well as the rooms owner, they should be able to report the
    room owner too in that case"). The site never captures, keeps, or sends what was shared, not
    even to report it. The address and the number are NCMEC's own (`TIPLINE`): check them there
    before changing them. A TV shows them as words.
  - The reason's name is "Child abuse material" (Sloan, 2027-01-02: "let's say child abuse
    material instead of just child sexual abuse material"). NCMEC's line takes sexual abuse
    alone, so the help never sends all of it there: other abuse is for the police.
  - A TV's buttons that make a report say what is reported, "Report rule break" and "Report
    child abuse material" (Sloan, 2027-01-02), never whom. The page's heading says that.
  - That help (`HELP`) was checked against the law and the tip lines' own advice (Sloan,
    2027-01-02: "legal text review"). It says the emergency number first, and that telling the
    owner tells no authority. It never asks anyone to look again, to keep, send, or delete
    anything, or promises what the owner or anyone else will do. The owner's notice carries
    the same help, and says what was reported, never that it happened.
- **Chat box.** `#chat-input` is an editable element, not a textarea (`ui/plain-box.js`),
  so its last line can wrap around Send. Read and set its text through `value`
  (`plainOf`), never `textContent` or `innerText`: a browser keeps a line break as a line
  feed, a `<br>`, or a `<div>`. A test reads it with `$eval`, because Playwright's
  `inputValue` takes fields only.
- **Marks.** Points and lines on screens travel only as sealed `mark` boxes and never touch a
  stream or an encoder. Every one goes through `marks-send.js`, which counts the allowance.
  Replay and catching up live in `marks-sync.js`, and a missed key is only ever asked for,
  never repaired. Marks code starts no timers: waits, holds, and fades are times checked by a
  window's frames and the upkeep tick. `.tile-marks` is left out wherever `.tile-view` is left
  out of the overlay and rest rules.
- **Polls and pictures.** Both go in `chat` boxes (answers in card boxes): never add a
  message type. Votes and closes count by the order their boxes arrived (`seq`), not by when
  they open. No page timers: `Chat.tick` and `PollSync.tick`, by `Date.now`. Catching up lives
  in `poll-sync.js`. Every vote and every answer is one length (`pad.js`). A page walks a
  received picture's bytes before drawing (`sound` in `chat-picture-file.js`), never decodes
  one before a press, and never writes its bytes to storage. A new thing a dialog could hide
  goes through `say`, which waits for it to close.
- **One server.** Rooms are in memory. Don't add a second machine or scaling rules.

### Sharing and codecs

- **Stronger compression.**
  - With it off (`strongOn` in `settings.js`: the person's `strongChoice` or, with none
    made, whether the GPU has an AV1 or HEVC encoder) and no viewer asking for the full
    layer plain or stepped (requests 2 and 3), every `VideoEncoder` configuration and
    every byte a share sends must stay exactly as without the setting.
  - Only an AV1 plan carries a `contentHint`. H.264 given one ignores its bitrate, and an
    HEVC plan has none.
  - Only the full layer is ever AV1 or HEVC. The world layer stays H.264 for every
    browser, and so does a full layer that repeats it (`alias`).
  - A strong plan is never layered (`scalabilityMode`): AV1 overshoots its bitrate then.
  - Never set `hardwareAcceleration` on a share's encoder (`encoder.worker.js`). Chromium
    uses the GPU's encoder where it has one and falls back to software by itself. There,
    `prefer-hardware` is only ever passed to `isConfigSupported`.
  - H.264 High is only asked for where `prefer-hardware` says the GPU takes it, so a
    software encoder's configuration stays as it was.
  - Use the GPU only for the sizes and rates the browser lists it for. No workaround that
    tells an encoder another frame rate to get the GPU (Sloan, 2026-12-14).
  - A screen whose window (the page, or its pop-out) is hidden for `AWAY_MS` (`away` in
    `watch.js`) asks for the world layer and names no form, so it never holds a share to
    H.264. Its report keeps `OWN_FULL`, or the planner would move people each time someone
    minimized.
- **HEVC.**
  - A rung's strong plan is the first of AV1 on the GPU, HEVC on the GPU, and AV1 on the
    CPU (`strongPick` in `encoder.worker.js`, mirrored by `strongPlace` in
    `engine/index.js`). Change both.
  - HEVC is only ever a GPU's and only for moving pictures. While the content look says
    desktop, that computer plans as without the setting, and not as `plain`.
  - A watch is kept from a strong codec its page can't decode individually (`strongNo`),
    not page-wide. `plainOnly` is a page that decodes neither. The sharer's words name the
    codec that was turned away (`plan.instead`, `Room.plainCodec`).
  - A hello's `no_av1` and `no_hevc` are only ever `true`.
  - The browser tests have no HEVC. They stand VP9 in for it (`hevcGpu`, `hevcPlays` in
    `compression.test.cjs`), so a real HEVC share is only ever checked on a GPU.
- **Bits past the plan.** The full layer's encoder is given up to twice its rung's bits
  (`boost.js`; Sloan, 2026-12-27: lean toward quality in every codec), but the room is
  planned by the rung's own (`plan.bitrate`, the configuration's `bitrate`).
  - Never raise the ladder instead, or viewers go further down the tree and small uploads
    drop to lower rungs.
  - Never go past the plan while anyone is on the relay or a TURN route (paid by the byte,
    and counted against that visitor), and return to the plan at the first sign of
    trouble.
  - A new sign that a viewer's picture suffers joins `troubled`. A new way to add a viewer
    calls `unboost` before its copy goes.
  - Anything that weighs a place by what a stream takes now uses `comesIn` or `pastPlan`,
    never `inBits` alone.
  - The encoder's bitrate changes in place (`reboost`): no new encoder and no keyframe.
  - Weigh what an encoder uses by the picture (`usedOf`), never by the second. A source
    that draws 30 a second at a 60 rung uses half its rate.
  - Play a change through `boost.test.mjs`, `boost.test.cjs`, and a narrow upload in the
    router kit (`quality-dec27/` in the project's files).
- **Loudness ceiling.** Every sound the page plays enters at `output(ctx)`, `screens(ctx)`,
  or a watch's `outlet`, so it goes through the ceiling (`audio.js`). Nothing else may reach
  a clock's `destination` or play in an element (`sound-paths.test.mjs` lists the ones
  allowed).
- **Streaming sticks.** A stick gets the most its chip plays: the same size and rate in another
  codec, by a converter or a switch of the whole room, and 30 fps only as the fallback (Sloan,
  2027-01-01). What it plays is the chip's answer (`engine/reach.js`), never the browser's, which
  counts its processor. `no_1440` may only ever be said by a stick whose chip answered: with no
  converter it lowers the picture for the whole room.
  - A converter makes a 1440p picture smaller for the stick alone (Sloan, 2027-01-01). The
    planner counts that as a codec: compare forms (`formOf`, `formsOf` in `codecs.js`) where a
    size matters, and families (`formFamily`) where only the codec does.
  - With no stick in the room, every choice must stay exactly as it was. Play a change through
    `size.test.mjs`, and random rooms without sticks, new against old.
  - The room's picture only grows once every stick has sat under a converter for `SETTLE_MS`
    (`planSize` in `size.js`). Grown first, the stick loses its picture until it's moved.
- **Sound clock.** A stream is stamped and played on the page's `AudioContext`, and
  Chromium runs a context that has been silent for 30 seconds from a timer, which on
  Windows can be a third slow. While any share or watch exists the page keeps an analyser
  with nothing after it, which stops that (`steady` in `audio.js`, from `create` to `drop`
  in `state.js`). Take a link out of `links` only through `drop`, and never connect that
  analyser to anything.
- **Awake speakers.** The same holders play a sound nobody hears (`hum` in `audio.js`), or a
  wireless headset dozes off between words and misses the start of the next one. Keep it under
  -72 dBFS after the limiter, or Chromium marks the tab as playing sound, and well over one
  16-bit step, or the device gets zeros. A sound that must be heard whole outside a room waits
  for `wakingFor`.
- **Advanced's stages.** DeepFilterNet's own limits skip a stage on clear speech, which then
  comes out 12 dB too quiet. `openStages` (`deepfilter-stages.js`) opens them before the first
  frame. Check a change to Advanced with speech (`said` in `deepfilter.test.mjs`): made-up
  vowels hardly show it.
- **Decoder queues.** A long `decodeQueueSize` isn't a slow decoder while the page holds
  decoded pictures (`HELD_FREE` in `watch.js`). A GPU's decoder lends out a few pictures
  and stops until the page closes one, and the page keeps them for the room's delay. Every
  decoded `VideoFrame` must be closed, or that decoder stops for good. The browser tests
  have no GPU, so `pooled` in `tests/web/e2e/helpers.cjs` stands in for one.

- **Captured pictures.** Close every captured `VideoFrame` as soon as its bitmaps and its copy
  are made, and never keep one or a clone of one (`last-picture.js`). Chromium gives a page two
  pictures of a shared screen or window at a time, over all its readers, and sometimes loses one
  itself. A share that kept the other got no new picture and repeated its last one twice a second,
  which looks alive to `live`, `stats.frames`, and the recorder. A test that a share moves counts
  its pictures over time (`losesPicture` in `room.test.cjs`).

### Connections

- **Opening messages.** A source never sends on a viewer's channel inside the
  `datachannel` event: Chromium can drop those sends without a word. The viewer speaks
  first (`join`), and the source admits it on that word or, for an older page, from
  `upkeep` after `ADMIT_MS`, never from a page timer (a hidden page's are throttled). The
  hello must stay a message an older source takes for a request
  (`[WIRE, LAYER, 0, ASK_WORLD]`), or that source sends the viewer to the relay.
- **Keyframe asks.** A viewer that lost its place asks its source for a keyframe
  (`askKey`, `KEY_ASK`), and only a source whose ACCEPTED offered `KEYS`. A source sends a
  viewer that says anything it doesn't know to the relay, so an older page is never asked.
  - The relay offers it too (`CAP_KEYS` in `media_relay.py`), passes an ask on to the
    sharer as `KIND_KEY_ASK`, and asks by itself where a viewer would wait for a keyframe
    (`_ask_key`), at most once a `KEY_ASK_MS` a layer.
  - Every hop asks at most once a `KEY_ASK_MS` a layer (`keyFor`), and the sharer's worker
    holds an ask within a second of the layer's last keyframe until the second is up
    (`askedKey`, `keyDue`). A viewer that keeps failing can't make every picture a
    keyframe.
  - A still desktop makes a picture only on a change, so without the ask a viewer waited
    up to half a minute.
- **Cuts.** A network cut ends in a burst: everything a viewer sent meanwhile arrives at
  once.
  - A source lets reports, keyframe asks, and pings past their rate go and doesn't send
    the viewer to the relay for them (`fromViewer`, `heardBelow`). Only `FLOOD` a second
    still does.
  - Behind counts towards `SLOW_MS` only from when the pair has its route again
    (`steadySince` in `peers.js`) and, for a viewer that pings, from when it's heard again
    after `HUSH_MS` of silence (`backAt`).
  - A sharer's relay socket lost without a goodbye (1000 or 1001) is held by the relay for
    `SHARE_HOLD_MS` for the page's next ticket (`relink`). A page that stops a share on
    purpose must close with one of those, or its viewers wait 15 seconds for nothing. A
    page that drops a socket it may have handed the relay closes it without one (4000).
  - A relink's new socket (`next`) sends configurations to the relay alone
    (`resend(true)`). Sent to the direct viewers too, they'd make every decoder anew. The
    old socket carries on until the new one is accepted.
  - A decoder or encoder error makes it again in place (`BREAKS` within `BREAK_MS`, both
    in `watch.js` and the worker) before the watch or share fails.
  - Play a change through `interrupts.test.cjs` and `cut-asks.test.mjs`. Real outages go
    only through the kit in the project's files (`interrupts/`).
- **Sound lane.** A direct viewer of a source that offered `APART` takes its sound on a
  channel of its own (`lane.js`), unordered and never resent, as WebRTC sends sound.
  - The source sends nothing on a lane before the viewer speaks on it, then that viewer's
    sound only there.
  - A forwarder never puts a sound between two parts of a picture on a viewer's stream
    channel or in its cache (`sound` holds it for `flushSounds`). The viewer's `receive`
    would lose the picture.
  - Sound from the lane is opened with `receiveWhole`, never `receive`, which would cut
    short a message in parts on the stream channel.
  - A source numbers its own sound. `lost` travels with a sound from the lane to `play`,
    which leaves the gap in place and covers it (`conceal`), and doesn't splice the next
    sound on.
  - Sound on the lane no longer waits behind the pictures, so each whole picture counts
    toward the lead or need (`pictureHeard`, `syncArrived`), only ever raising it and
    never reanchoring the sound.
  - ACCEPTED's caps byte is full with `APART`. A new capability goes in its second byte
    (`caps2`), which an older page ignores.
  - Play a change through `sound-lane.test.mjs` and `recovery.test.cjs`.
- **Picture lane.** A direct viewer of a source that offered `PICTURES` (ACCEPTED's second
  byte) takes its pictures on a channel of their own (`pictures.js`), unordered and given
  up after `LIFE_MS`, from the source's next keyframe on. It puts them back in order by
  their numbers and gives a gap up after `HOLE_MS`.
  - Keep it unordered. An ordered lane held a friend's pictures 20 s behind one resend.
  - A configuration goes on both channels with the same number (`picsWay` 'both',
    `freshConfig`). Never on the lane alone (it may be given up) nor on the channel alone
    (it may come after its keyframe).
  - Once the lane carries pictures, pictures on the stream's channel are old and dropped,
    and the channel's half-built picture with them.
  - A message given up costs the picture: `picsArrived` clears the layer, holds the
    viewers under it for a keyframe, and asks for one.
  - A lane that closes sends the pictures back to the channel only from the next keyframe
    (`letGo`).
  - A source judges a lane behind by how long its oldest message waited (`picsWait`,
    `LANE_WAIT_MS`), never by its backlog alone, and skips whole pictures then. Past
    `LIFE_MS` the connection gives up parts of every picture.
  - A forwarder still passes on whole what it received.
  - `__hywtMediaNoPics` and `__hywtMediaNoPicsOffer` make a page as one from before it.
  - Play a change through `pictures.test.mjs` and `pictures.test.cjs`, and a narrow link
    through the queue kit in the project's files (`delay/`).
- **Delay.** A watch's report says `QUEUED` while its stream comes 150 ms later than its
  30-second best (`rise.js`). Its source counts that viewer's full-layer pictures as lost
  and the upload as pressed (`queuedBelow`), so the sharer steps down before anything is
  lost.
  - A forwarder whose own stream queues takes none of its viewers' word: the queue is on
    its way in.
  - Every direct viewer weak at once means the page's own upload is short. None is sent to
    the relay for it (`short` in `fanout`), and none counts as a weak branch (`survey`):
    the relay would carry the same bytes over the same upload.
  - `__hywtMediaRise` adds to a watch's delay for the tests (`delay.test.cjs`,
    `rise.test.mjs`).
- **Call audio.** Between two current pages a voice rides the pair connection's RTP audio
  (`call.js`), not a channel.
  - The offerer's first offer carries one sendrecv audio transceiver (`offerVoice` in
    `make`), and the answerer takes it up between applying the offer and answering
    (`answerVoice`). A pair is `callable` only where both did, so a page from before it
    answers receive-only and nothing changes for it.
  - There's no renegotiation. Never add a track or transceiver later. Put the sound on
    with `speak` (`replaceTrack`) and take it off with `quiet`, which leaves a newer
    share's track alone.
  - Every packet is sealed in `call.worker.js` before it's sent and opened before it's
    played. A packet with no key is dropped, never sent in the clear, so keep both
    transforms set before the description is applied.
  - A source says `[WIRE, CALL, 0, 1]` only to a listener on a callable pair, before the
    cached sound, and then sends it no sound on its channel or lane. The listener drops
    what still comes there and plays the receiver through a muted `<audio>` (Chromium's
    Web Audio hears a remote track only that way) into `outlet`, never twice: `hear` hangs
    up an older watch of the same voice.
  - A call that opens nothing within `CALL_WAIT_MS` goes back to the stream
    (`[WIRE, CALL, 0, 0]`), which a source takes only from a listener it called. Anyone
    else saying it is sent to the relay, as for anything unknown.
  - A call that comes before the page's sound clock runs waits for it (`callWaiting`) and
    is never turned down for it. That would put every voice already talking when someone
    joins from a link, or in Firefox, on the stream for good.
  - A screen's sound never goes on call audio.
  - `__hywtMediaNoCall` makes a page as one from before it. Play a change through
    `call.test.mjs` and `call.test.cjs`.

### The viewer tree

- **Seats.** The sharer's seats go by merit (`engine/seats.js`).
  - The sharer may serve `MAX_DIRECT + 1` only while a swap seat resolves. `bounce` ends
    that within `SWAP_MS` and keeps it from happening again for `SWAP_REST_MS`. Nothing
    else may take a viewer past `MAX_DIRECT`.
  - A planned move that takes a viewer off a seat, relieves a late one, or undoes that
    relief carries a `kind` and goes through `noted`. Otherwise the viewer is promoted
    straight back, moved again, or never undone.
  - A relief is only ever undone where the room is better for it (`better` in `track`: a
    shallower tree, or less delay to need), never because the viewer is still late. A move
    back is a second interruption and must buy something (Sloan, 2026-12-19).
  - A promotion reads `sureFor`, never a measure a lift raised.
  - A promotion or a swap is only made where the tree gets a level shallower, with one
    lift after it at most (`lifts`), and a peak move only from someone past `NOMINAL`.
    Without those, every freed seat was filled by moving someone for nothing (Sloan,
    2026-12-23: fewer unneeded moves).
  - A direct viewer that waits for a converter (`room.waiting`) is no surplus for
    `SPARE_MS`.
  - The module and `direct.js` import each other, so it reads their exports only inside
    functions.
  - Play any change through `tests/web/unit/room-sim.mjs` (`seats.test.mjs`) before a
    browser. A new planning rule or tie-break, here or for joiners, converters, or several
    screens, also gets a row in the matching `*-rules.test.mjs` (written with
    `planned.mjs`): the simulator's rooms hardly ever reach one.
- **Converters.** A viewer whose GPU re-encodes a share for the viewers under it
  (`engine/convert.js`).
  - It always configures its encoder with `prefer-hardware`, the one encoder that does. It
    must fail rather than run on someone's CPU for another person's picture (Sloan,
    2026-12-17).
  - `pickTarget` in `engine/codecs.js` is the one rule for what a converter makes. The
    converter's page follows it and the sharer's page plans by it (`cover.js`), so a
    change to it changes both.
  - A conversion decodes the stream with a decoder of its own (`convertChunk`), never from
    the pictures its page shows. Those wait for their time to play, and a hidden page
    shows none.
  - The whole room in H.264 stays the fallback. `link.absorb` only ever keeps plain
    requests from the worker while `planCover` says every viewer is covered, or while one
    that was covered within `SPARE_MS` waits on the world layer as the sharer's own direct
    viewer for a converter still in the room (`spared`, `link.here`). A covered viewer on
    the relay holds its own request for the same time (`link.spared`).
  - A viewer that waits so is never put under one with only the share's codec to pass on.
    The second to lose a converter goes under the first (`waitJoin`, held a moment until
    that one has reported: `pairing`) or waits on the relay (`waits` in `route`), or the
    room turns to H.264.
  - Never lengthen that wait without Sloan. It's the bound on a viewer's time at the small
    picture (2026-12-20).
  - A planned move goes through `veto`.
  - What a GPU has to do besides a conversion (its person's own screen, other conversions)
    is counted in pixels a second by `elsewhere` in `gpu.js` and said in the top four bits
    of the report's `codecs` byte (`ELSE` alone from an older page). Of a page's two
    conversions only one may count the other, or both sharers' pages move theirs away.
  - A new way to send a viewer to a converter calls `begins`, or two sharers pick the same
    GPU before the reports say so.
  - A viewer that needs H.264 waits while someone may yet report that it converts
    (`awaits`, `WAIT_MS` at most), and a share starts `absorb`ed. Placed at once, the
    viewer is moved twice and the room turns to H.264 for ten seconds.
  - Reports and requests grew by bytes and bits that only a page offering `CONVERTS` is
    sent, so an older page and the relay see what they always did.
  - Play a change to the planning through `tests/web/unit/room-sim.mjs` (`cover.test.mjs`)
    before a browser, and through `scenarios.test.mjs`, which holds the rooms of the
    document "How stream balancing works". A change that fails one changes what the
    document says.
  - The browser tests have no GPU and convert in software (`__hywtMediaConvert`).
- **Several screens.** The pages sharing screens hold one plan between them
  (`screens.js`), with no leader. Each says once a second what it has everyone send and
  whom its next move touches, and decides for its own screen alone.
  - With one screen, or an older page on the other, every choice must stay exactly as
    without it (`screens-rooms.test.mjs` checks both, move for move).
  - A new planned move goes in `soon` (it can't wait) or `waits` (through `agreed`, or two
    pages answer one shortage with a move each), and every way out of `balance` ends with
    `say`.
  - Someone past `NOMINAL` over all screens is ranked last, never refused. A viewer isn't
    left on the relay for it.
  - Play a change through `screens-sim.mjs` with many rooms, new against old. Ideas that
    read well (joins to the idlest first, ranking by the load over all screens) made more
    moves, not fewer. Only between two people both past `NOMINAL` does the less loaded
    come first (`crowding`).
  - A change to whose GPU converts goes through `gpu-rooms.test.mjs`, and through random
    rooms with the uploads watched too. Sending every conversion to the idlest GPU put
    them all on one friend's small upload, and viewers fell behind a fifth more.
- **TURN.** A viewer whose stream reaches it through the TURN server, from a source whose
  own doesn't, is costly to put anyone under. The sharer's page keeps its report without
  `TAKES` (`heard` in `direct.js`) and names it only as the last thing before the relay
  (`forwarders` with `last`). Never make such a viewer refuse viewers itself
  (`accepting`): a room of TURN-only viewers then leaves people on the relay for good. The
  sharer's own look counts only while it reaches someone directly (`anyDirect`).
- **Upload measure.**
  - What a page sends is read off the wire (`wireRate` in `peers.js`), never off what its
    channels drain, which swings from a third to one and a half times of it on a full
    uplink. The channels are only the stand-in for a browser without the count.
  - A shortage right after a viewer came counts within seconds (`fresh` in `capacity.js`),
    any other only once it lasted `CONFIRM_MS`. A still desktop's hiccup must stay no
    measure.
  - A measured sharer drops straight to a rung that fits (`within` in `auto-quality.js`).
  - A forwarder that takes a viewer only on what a lift added says `GUESS`, and no calm
    move uses such a place. Only a viewer on the relay tries it, and its probe takes over
    after `PROVE_MS` without a queue (`TRIAL`). The report's last flags byte is full with
    `GUESS`.
  - Let a viewer go with `letGo`, never a bare LEAVE on the stream's channel. Seconds of
    stream wait there, and closing it drops what hasn't left.
  - A viewer asks for the small picture as it connects and the large one a moment later,
    so a seat is weighed at what it will soon take (`soonSent` in `joins.js`), never at
    what it asks for now.
  - `auto-quality.js` picks a rung by what one copy needs. Taking a viewer off is the
    plan's (`overloaded`), whose time over adds up across the steps down (`overFor`) while
    no one else shares.
  - Play a change through `capacity.test.mjs`, `return.test.mjs`, `leave.test.mjs`, the
    room simulator, and the queue kit in the project's files (`delay/`, its `rig.sh`). The
    limit must sit on a router of its own: one on the sharer's own computer holds the
    browser back and drops nothing.
- **Upload check.** A page finds out what its uplink carries before a picture depends on
  it (`upload-check.js`), so a shortage is only the measure of last resort.
  - A quick uplink must stay unmeasured (`Infinity` in `checked`), or every room with
    nobody slow plans otherwise than it did.
  - A lost message with no queue says nothing (`spoiled`). The connection halves its own
    rate, and a slow answer read off that is false.
  - An uplink called short is checked twice, and `inFlight` bounds the queue it builds,
    which everyone the page serves would hear.
  - While a figure is a check's (`page.told`), what the page sends never raises it. A
    burst handed to the connections still waits in the uplink's queue.
  - A page never opens a connection only to check while no screen is shared.
  - A page from before it closes the channel. `__hywtMediaNoCheck` makes a page one.
  - Compare a change in alternating, repeated runs of the queue kit
    (`delay/upload-check/`). Single runs differ by seconds.
- **Simulator.** The balancing's numbers come from `room-sim.mjs` and `screens-sim.mjs`,
  whose viewers are held to real pages by `simulator.test.cjs`. Change how a page asks,
  waits, reports, or comes back, and the simulator changes with it. Viewers that lose a
  source together ask within milliseconds, all on the same reports: never settle the
  simulated room between two of them (that hid a converter coming back to no free seat).
  To hold a whole random room against real pages, use the kit in the project's files
  (`balancing/sim-vs-real/`) on a quiet machine. Late pages make moves of their own.

### Playback

- **Sound chain.** Every sound this page plays, but the speaker test and the ceiling's test,
  enters a chain in `engine/comfort.js`, which leads to the rest in this order: cleanup, meter,
  presets, volume, place, duck bus, limiter, ceiling. A new sound goes in through `chain` or
  `roomHead`, and a chain is stopped with its sound. With everything off a chain is a gain of 1.

### The room

- **Mic path.** Noise cancelling, then the stages of `mic-chain.js`, then `source`, which is all
  the share, call, level icon, and self-check ever read. Nothing new may tap the microphone
  ahead of them, and a new microphone is never shared before the stages that are on are in
  (`chain.ready`).
- **Mic off.** A microphone turned off stays open and sends nothing (`room.heldMic`), so
  the page can say when its person talks into it (`muted-talk.js`). That applies only to
  one the person turned on in this room, never one opened by itself on joining (Sloan,
  2026-12-20). `room.mic` is the one open, on or off. Anything that acts on the microphone
  (Settings, noise cancelling) acts on that, and every way out of a room closes it
  (`shutdown`). A reload into the same room turns a microphone that was on back on
  (`mic-memory.js`, `sessionStorage`), and never reopens one that was off: a reload is how
  a person closes it (Sloan, 2026-12-20).
- **Staying awake.** In a room the computer and its screen stay awake until the person
  leaves (Sloan, 2026-12-18; `awake.js`, from `main.js`'s join to `onClosed`).
  - A popped-out screen's window holds a wake lock of its own (`windowLock`).
  - The screen is a wake lock, which a browser gives only to a showing page and takes back
    when it hides. Ask again on `visibilitychange`, and never assume it's held.
  - The computer is that same silent sound source, held for the room too
    (`steady(on, 'room')`), because a hidden page gets no lock. A new way out of a room
    must go through `onClosed`, or the computer never sleeps again.
  - Leaving also stops the sound clock (`rest` in `audio.js`), since a running one keeps
    the sound device in use. Anything that needs the clock outside a room starts it first
    (`resumeAudio`, as the speaker test does).

### The Roku app

`tv/roku/app` is the site's second client, in BrightScript. It can't run the page's code, so
whatever a page and a Roku must agree on is written twice. These rules aren't Sloan's.

- **A change to the page can break it.** The app speaks the hello, the welcome, key boxes,
  peer and media signals, and a stream's wire form. To a source it's a viewer from before
  lanes, reports, and call audio. GitHub's "Roku app" run plays it against any change under
  `web/` or `server/`. A red one is yours to fix, as the site's tests are.
- **It only watches**, like any TV ([on a TV](#the-page)). Its hello says `tv`, `no_av1`,
  `no_hevc`, and `no_1440`, so it only ever gets H.264 at up to 1080p.
- **The simulator isn't a Roku.** Its player plays nothing and its speed isn't a Roku's. Never
  write that the app plays or keeps up on a Roku because a test passed.
  `tv/roku/README.md` lists what only a device answers.
- **Work by the packet.** The app keeps up on a small Roku only because its BrightScript does
  a fixed amount for each packet, picture, and turn of its loop
  ([the estimate](tv/roku/README.md#how-fast-a-roku-has-to-be)). Never loop over the bytes of
  a packet or a picture: hand them whole to Roku's own components (`roByteArray`,
  `roEVPCipher`, a string search). Write to a socket in pieces (`PIECE` in `serve.brs`): one
  handed a whole first picture may take none of it.
- **Connections.**
  - Every connection shares one UDP socket (`net.brs`), so one STUN answer and one relay
    address serve them all.
  - An answer keeps the offer's audio section, as `inactive`. Chromium can't apply an
    answer that turns down a bundle's first section.
  - Every SCTP packet starts with COOKIE_ACK until the other end is known to be up.
    Without it Chromium showed the page a channel that opened twice.
  - The site's TURN server passes only between two of its own relay addresses. Bind a
    channel only to an address the other end named `typ relay`.
  - Leaving a room rests the relay address (`Rest`) and never releases it. coturn refuses a
    second address on the same socket until the first lapses.
  - While a stream is on the relay, the Roku keeps checking the direct ways. Chromium gives
    its own checks up after about 20 seconds, and the relay counts against the allowance.
- **The server's socket.** `room.brs` opens it again as `web/js/net/signaling.js` does: the
  same waits, the resume token, and a fresh join once the place is gone. Change both.
- **What it prints** never holds a room code, a name, or a password, like the server's logs.
- **BrightScript** has traps the syntax checker misses
  ([the list](tv/roku/README.md#brightscript-traps)). `brs-lint.test.cjs` catches three of
  them, and a new one goes there.
- **The package.** Raise `build_version` in the manifest for each package handed out: a Roku
  refuses one identical to what it has.
- **Tests.** Play a change through the Roku tests that hold it
  ([testing](docs/testing.md#the-roku-app-testsroku)). Routers and TURN go through the
  two-homes rig (`tests/roku/net`), which needs root.

### Tests

- **Recorder.** Every page of every browser test is held to `recorder.cjs`'s rules (a
  freeze, a late start, a piece that couldn't be opened, an error, a missing file), so a
  test can fail for something it never asserted. That's a finding. Look for the cause
  first, as each of them so far had one. Only a test that does that harm on purpose takes
  the rule off, for that one page (`rough: ['freeze']`), and a limit changes only on
  figures from many runs (`HYWT_SEEN_OUT`). A new way to share, watch, or join also goes
  into `evening.test.cjs`'s moments. Prove a new test by putting the bug back and seeing
  it fail.
- **Browser test waits.** `page.waitForFunction` takes a returned promise for a yes, so
  its function must not be `async`. Load what it needs in a `page.evaluate` first. The
  headless browser gives every page load new device ids, so a test of remembered devices
  runs Chromium on a profile folder (`settings-plumbing.test.cjs`).

### Hosting

- **The machine is set up by one script.** `infra/azure-vm/host/setup.sh` runs again on
  every deploy, so anything it does must be safe to repeat, and it restarts only what
  changed (a restart of the room server ends open rooms). The restarts security updates
  need (the machine, the room server, coturn, Caddy) are made only by `hywt-updates`,
  while no room is open, or at 3 AM Eastern once one has waited a night (Sloan,
  2026-12-22). Never let needrestart restart those services or unattended-upgrades restart
  the machine.
- **coturn.** The machine runs coturn's own release, built there, and takes later ones by
  itself as the OS does (Sloan, 2026-12-28; `hywt-turn-update`). The pin at the top of
  `setup.sh` (`COTURN_VERSION` and `COTURN_SHA256`, changed together) is only the oldest it
  runs, and a deployment never takes it back to that. Ubuntu's package (4.6.1, never
  patched) is installed only for its unit and its `turnserver` user, which the allowance
  counts by.
  - The trial (`turn_accepts`, `turn_relays`) is all that stands between a new release and
    the site. Anything the site comes to need from coturn, or needs it never to do, goes in
    the trial and in `turn_machine.test.cjs`'s list of what fails it.
  - coturn only warns about an option it doesn't know and runs without it, and it drops
    options between releases. After changing the pin or `turn_config`, build it
    (`setup.sh turn-build <folder>`) and run `turn_machine.test.cjs` against it
    (`HYWT_TURNSERVER`), which fails on any complaint. Do the same with the newest release
    (`HYWT_COTURN`), which the machine may already run.
  - `hywt-turn-update` is made of `setup.sh`'s own functions (`declare -f` in
    `turn_update_script`). A function they come to call has to be named there too.
  - The log lines stay first in `turn_config`: coturn reads from the top and writes a
    complaint about an earlier line to a file.
  - A pin later than the running release restarts coturn alone. A change under `server/` in
    the same commit would restart the room server too and end its rooms.
- **GitHub deploys `main`** (Sloan, 2026-12-28; `deploy.yml` runs `release.py`). Push to
  `main` only what may go live.
  - It never runs Terraform. After a change to a `.tf` file, `deploy.py` has to run where
    Terraform's state is, and the deployment stays red until it has.
  - A release that restarts the room server waits until no room is open. The machine decides
    that (`HYWT_KEEP_ROOMS`, `room_server_stale`), before it changes anything of the running
    server. Anything new that needs the restart goes in `room_server_stale`.
  - A new name in `host_settings` (`outputs.tf`) goes in `KEPT_SETTINGS` (`setup.sh`) too, or
    a release from GitHub runs without it.
  - `deploy.yml` can run anything on the machine, as root. It only ever runs code that's on
    `main`: never start it for a pull request, and never give another workflow
    `id-token: write`. What Azure lets it do (`github.tf`) stays as narrow as it is.
- **Run `deploy.py` only when asked.** It creates billable Azure resources.
