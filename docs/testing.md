# Testing

The tests run at five levels, from pure functions to real browsers behind a simulated home
router. GitHub runs all of them on every push and pull request, and a deployment waits for
the push's run.

## Running the tests

Set up once:

```sh
python -m venv .venv
.venv/bin/pip install -r server/requirements.txt
.venv/bin/pip install -r server/requirements-dev.txt
npm install
npx playwright install chromium
```

Install the two requirements files separately. The first is hash-pinned and the second
isn't, and pip refuses to mix them.

| Suite | Command | Needs |
| --- | --- | --- |
| Server and deploy script | `.venv/bin/python -m pytest` | For one test, which is skipped without them: Linux, `nft`, `ip`, and root or `sudo` without a password |
| Python lint | `.venv/bin/ruff check server infra && .venv/bin/ruff format --check server infra` | |
| JavaScript lint | `npm run lint` | |
| Page unit tests | `npm run test:unit` | Node.js 22 |
| Browser tests | `npm run test:e2e` | Playwright's Chromium, and coturn for five of them |
| Network tests | `sudo -E env "PATH=$PATH" npm run test:net` | Linux, root, `ip`, `tc`, and `iptables` |
| Real browsers | `npm run test:browsers` | `npx playwright install firefox`, and a sound device |

The browser tests start the server themselves and drive Chromium with fake capture
devices, so they need no screen, camera, or microphone.

### The TURN tests

Five browser tests need the same coturn release the virtual machine runs, and fail
without it. Either build it (Linux only):

```sh
bash infra/azure-vm/host/setup.sh turn-build ~/.cache/hywt-coturn
export HYWT_TURNSERVER=~/.cache/hywt-coturn/bin/turnserver
```

or leave those tests out on purpose with `HYWT_NO_TURN=1 npm run test:e2e`. They fail and
don't skip, because a skipped test is one nobody looks at.

To test coturn's newest release, set this before both the build (in another folder) and the
tests:

```sh
export HYWT_COTURN="$(bash infra/azure-vm/host/setup.sh turn-newest)"
```

### One file, or one evening

```sh
node --test --test-concurrency=1 tests/web/e2e/chat.test.cjs
HYWT_EVENING=4 node --test tests/web/e2e/evening.test.cjs
```

### A live deployment

```sh
node tests/web/e2e/live.cjs https://<the page>
```

This opens two browser pages on the deployed site and shares a screen between them three
ways: as any visitors would, with only relayed routes allowed (which the TURN server has
to carry), and with stronger compression on. GitHub runs it after each deployment.

## What each suite covers

### Server (`server/tests`, `infra/tests`)

pytest drives rooms, chat, the relay, the limits, and the real listener. Two tests guard
contracts:

- `test_protocol_drift.py` fails when the page's copy of the protocol constants differs
  from the server's.
- `test_privacy.py` fails when anyone's data reaches the logs, or when a log call in the
  source passes anything but a literal sentence.

`infra/tests` covers the deploy scripts and the machine's setup. One test loads the machine's
firewall rules in a network namespace of its own and sends real packets past the
[relay allowance](security.md#the-relay-allowance), which leaves your own firewall alone.

### Page unit tests (`tests/web/unit`)

`node --test` over the pure modules: cryptography, key exchange, chat, Markdown, the
layout, the quality ladder, playback timing, the upload measure, and every part of the
engine that can run against a stand-in for WebRTC, the `AudioContext`, or an encoder. Test
files are named after the module or behavior they cover.

### The planner

[Balancing](balancing.md) decisions are tested in three ways, because rooms played second
by second rarely reach the rarer rules:

| Files | What they do |
| --- | --- |
| `room-sim.mjs`, `screens-sim.mjs` | Simulators. They run the real planning code over made-up viewers that join, leave, fall behind, and come back, and count moves, codec changes, and time spent behind. |
| `seats.test.mjs`, `cover.test.mjs`, `size.test.mjs`, `screens-rooms.test.mjs`, `gpu-rooms.test.mjs`, `scenarios.test.mjs` | Whole rooms played through the simulators. |
| `*-rules.test.mjs`, built with `planned.mjs` | One rule each, in a room written down for a single tick of the planner. A ranking is tried with the viewers listed both ways round, and a limit at the last moment before it holds and the first after. |

`simulator.test.cjs` holds the simulator to real pages: it plays the same rooms both ways,
and everyone must end up watching through the same person in the same codec. If you change
how a page asks, waits, reports, or comes back, change the simulator too.

A new planning rule or tie-break gets a row in the matching `*-rules.test.mjs`.

### Browser tests (`tests/web/e2e`)

Several Chromium pages in one room, through the real server. They cover the features end
to end: direct, forwarded, and relayed watching, TURN, passwords, key changes, chat,
settings, noise cancelling, full screen, zoom, popped-out windows, overlays at rest, marks,
stronger compression, converters, Focus mode, and recovery from failures. Each file is named for what it covers.
`cleaner.test.cjs` covers Only send my voice and the self-check. Its speech tests render phrases
of the page's robot voice through the microphone's own stages in an `OfflineAudioContext`.

`tools/cough/` holds a cough detector that isn't on the page, since it missed
[its bar](../specs/006-cleaner-mic/detector-results.md). `cough-eval.test.mjs` checks the terms
its evaluation counts in.

Each test file starts a server of its own with the limits the real site runs under, and
each person comes from an address of their own (`person` in `helpers.cjs`). Open pages
through `person`. Pages that share one address share one visitor's allowances, and a long
file used to run out and fail for no real reason. A file whose server refused a page
anything now fails and says what was refused.

Everyone `person` opens a page for has agreed to the [room rules](features.md#room-rules) on
an earlier visit, so a join goes straight to its room. `{fresh: true}` is a new browser, which
is asked first (`rules.test.cjs`, and every third newcomer of an evening).

### Network tests (`tests/web/net`)

These put one person's browser in a home of its own: a Linux network namespace behind
another that acts as the router (`net.cjs`). A test can take the network away, lose a
share of the packets, or give the router's uplink a queue that drops what doesn't fit, as
a slow upload does.

- `cuts.test.cjs` cuts a sharer's network for 8 seconds and a viewer's for 14, and loses
  three packets in ten of a talker's.
- `narrow.test.cjs` shares a game over uploads of 3 and 8 Mbit/s.

The limit has to sit on a separate router. Limiting the sharer's own computer holds the
browser back and drops nothing, which isn't what a home connection does.

### Real browsers (`tests/web/browsers`)

What Playwright's Chromium can't show:

- `firefox.test.cjs` has a friend in real Firefox join a room where someone is already
  talking and sharing, hear and see them, talk back, and chat. It also renders the
  [loudness ceiling](features.md#loudness-ceiling) there, and, offline,
  [sound comfort](features.md#sound-comfort)'s gate, evening out, and noise cancelling, and the
  gate on your own microphone.
- `hidden.test.cjs` leaves a page behind another tab for over two minutes, in a browser
  started without Playwright's switches (which would keep its timers running). Someone who
  only sits in the room must never be marked away, and a share must keep its pace.

### The TV app (`tests/tv`)

`app.test.cjs` installs the Android TV app on an emulated TV and uses it with key presses
alone: it types the code on the TV's keyboard, agrees to the room rules, watches a screen
shared from Chromium, opens People, reports someone to the room's owner, leaves with Home and
comes back, and leaves with Back. It
also ends the page's process, as Android does to one that takes too much memory, opens a site
whose certificate the TV doesn't trust, leaves for Google Play's page of the TV's WebView from
the page and from the app's own screen, and installs the signed app and the app a store makes
from the bundle. The emulated TV has Google Play, with nobody signed in. The rest of the TV view
is in the browser tests (`tv.test.cjs`). An emulator has no video chip, so how fast a stick
plays is only ever checked on a real one: its menu says the size, rate, and codec.

### The Roku app (`tests/roku`)

`npm run test:roku` runs the [Roku app](../tv/roku/README.md)'s BrightScript in a simulator with
real sockets (`npm ci --prefix tv/roku` installs it), against Chromium pages in rooms on the
real server. The whole run takes over ten minutes. GitHub runs it
[apart from the site's tests](#the-roku-apps-run).

| Files | What they hold |
| --- | --- |
| `connect`, `stream` | The Node stand-in of the app's network code: a data channel with a page, and a room's share taken direct or through a forwarder. |
| `p256`, `keys` | The curve, key derivation, and AES-GCM in BrightScript, against OpenSSL and the page's own seals. |
| `brs-connect`, `brs-stream` | The same connection and room tests as the stand-in's, run by the BrightScript. |
| `brs-return` | The server cut off by a door between it and the Roku (`door` in `helpers.cjs`): the picture goes on, the Roku takes its place back, asks for the keys, joins afresh once the place is gone, and gives up in the end. |
| `media`, `brs-play` | The stream the app serves its player, read by ffmpeg: every picture decodes, a share is read as fast as it happens, and a picture larger than a socket takes at once arrives whole. |
| `app` | The packed app, worked by remote key presses: the code grid, a password, two screens, a share that ends, a kick, a server out of reach, a server that checks `Origin`, and **Test this Roku**. |
| `brs-lint` | A variable that hides a function, a key named twice, a whole number long enough to turn floating-point, and the syntax checker over the app. |

`npm run test:roku:net` (Linux, root, coturn) puts a page in one home and the Roku in another
(`tests/roku/net/homes.cjs`): each a computer behind a router that translates addresses and
lets in only answers, with the room server between them.

| File | What it holds |
| --- | --- |
| `routers` | Ordinary routers and a STUN server. The Roku takes a share, and gets nothing when it never asks its address from outside. |
| `turn` | A router that gives every destination another port, and coturn with [the machine's settings](../infra/azure-vm/README.md). The Roku takes a share through its relay address, gets nothing without one, keeps the address from one room to the next, goes directly where it can, and moves off the relay when a direct way opens. |

The TURN tests take whichever coturn is installed (`HYWT_TURNSERVER`, or `turnserver`), not only
the machine's release: what they hold is the Roku's side.

The simulator's player plays nothing and its speed isn't a Roku's, so the player and the speed
are only ever checked on a real one, with **Test this Roku**. Until then, the speed is
[estimated from timings of real Rokus](../tv/roku/README.md#how-fast-a-roku-has-to-be).

## What every page is held to

A test asserts what its author thought of, and most of what went wrong for real people
was beside it: a picture that froze or a voice with holes, on a page nobody was asking
about. So `recorder.cjs` watches every page of every browser test, and the test fails,
whatever it was about, when a person would have noticed something:

| Rule | A page fails when |
| --- | --- |
| `start` | A screen or voice took more than 3.5 seconds from when it was wanted to its first picture or sound. |
| `freeze` | A moving picture stood still for more than 3 seconds. |
| `unopened` | Any piece of a stream that had begun couldn't be decrypted. |
| `errors` | The page or a worker logged an error, threw one, or crashed. |
| `files` | The server answered a file request with 400 or more. |

A failure here is a finding. Look for the cause first: so far, each one was real.

A test that does harm on purpose takes a rule off for that one page:
`person(browser, url, {rough: ['freeze']})`. Where the harm lasts only while something
changes, as when a room's password does, the test says so for those moments with
`changing(pages, ['freeze'])`, and `changing(pages, [])` once it's over. The limits come
from many runs on GitHub's machines. Change one only on figures from many runs, which `HYWT_SEEN_OUT=<file>` collects.

## Busy evenings

`evening.test.cjs` plays what friends actually do, not one thing at a time. Up to six
people in a room join, leave, close the tab, reload, share, talk, chat, and hand the room
over, often two or three of them within 300 ms, all through the page's own buttons. They
also change the sound settings. Each
page hears from the server 10 to 150 ms late, so word of a change reaches them at
different moments.

After each such moment everyone still there must see everyone, get every screen and voice
again, and have read every message.

Some evenings, number 7 among them, also set, change, and remove the room's password, and
everyone types it or joins again.

What happens comes from the evening's number. Every push plays the same five, and
`nightly.yml` plays 40 new ones each night. A failure names the evening, and
`HYWT_EVENING=<number>` plays it again. An evening that finds a problem joins the ones
every push plays.

A new way to share, watch, or join should be added to the evening's moments.

## Standing in for hardware

The test machines have no GPU, no HEVC, and no real sound device, so the tests fake the
parts they need:

| Missing | Stand-in |
| --- | --- |
| A GPU's decoder | `pooled` in `helpers.cjs` gives a page a decoder that lends out a few pictures and stops until one is closed. |
| A GPU's encoder for converting | `__hywtMediaConvert = true` lets a page convert with the software coders. |
| HEVC | VP9 under HEVC's name (`hevcGpu` and `hevcPlays` in `compression.test.cjs`). |
| Firefox's way with speakers | `firefoxSpeakers` in `helpers.cjs` gives Chromium Firefox's shape. |
| A wake lock | The headless browser refuses every one, so `room.test.cjs` gives the page a stand-in. |

What still takes a real computer, and is only ever checked by hand: a GPU's encoder and
decoder (so HEVC, and a conversion on a GPU), Windows' slow sound clock, a system actually
staying awake, a screen capture's own frame rate, and Safari.

## Test hooks

The page reads these globals. They exist only for the tests.

| Global | Effect |
| --- | --- |
| `__hywtTest` | The page exposes its room. |
| `__hywtMediaDirectLimit`, `__hywtMediaForwardLimit` | Lower the fan-out, so a small room exercises forwarding. |
| `__hywtMediaNoRoute` | Members this page's connections find no route to. |
| `__hywtMediaTurnOnly` | Members reached only through the TURN servers it names. |
| `__hywtMediaConvert` | `true` converts in software. `false` never offers to convert. |
| `__hywtMediaUplink` | What the page's upload checks find, in bits a second. |
| `__hywtMediaRise` | Adds to a watch's measured delay. |
| `__hywtMediaDecodeQueue` | Makes a decoder look busier than it is. |
| `__hywtMediaLaneDrop`, `__hywtMediaPicsDrop` | Lose a share of the sound lane's or picture lane's messages. |
| `__hywtMediaNoSignals` | Makes a page one from before the raised hand, the topic, chat notes, and padding. |
| `__hywtMediaNoMarks` | Makes a page one from before marks. |
| `__hywtMediaNoExtras` | Makes a page one from before polls and pictures. |
| `__hywtMediaNoCheck`, `__hywtMediaNoCall`, `__hywtMediaNoLane`, `__hywtMediaNoApart`, `__hywtMediaNoPics`, `__hywtMediaNoPicsOffer`, `__hywtMediaNoScreens` | Make a page behave like one from before that feature, to test mixed rooms. |

## Continuous integration

`.github/workflows/tests.yml` runs on every push to any branch and on every pull request,
and takes about six minutes:

- Lint, the server's tests, and the page's unit tests on one machine.
- The browser tests split by file across five machines, each with the machine's coturn
  built for the TURN tests. They time things, so they need a machine to themselves.
- The network tests on another.
- Real Firefox and the hidden page on one more.

A run with a skipped test fails. On `main` every commit is tested to the end, since any of
them may be deployed.

A pull request's run tests the change merged with `main`, so it doesn't start while the two
conflict. It runs again on each push to the pull request, but not when `main` moves on.
Someone's first pull request from a fork waits until you've read it and selected **Approve
workflows to run**. A fork's run gets a read-only token and no secrets.

A pull request can merge only once its **Pull request tests passed** check has. That check
is the workflow's last job (`passed`), which passes only when every other job did. A ruleset
on `main` asks for it by name, so if you rename the job, change the ruleset too. Repository
admins can bypass the rule, which is how they push straight to `main`.

Once a run on `main` passes, `.github/workflows/deploy.yml`
[puts that commit on the site](../infra/azure-vm/README.md#from-github). `deploy.py`, run by
hand, asks GitHub for the run of its commit too, and stops unless it passed.

After a push to `main`, look at both runs. A red one is yours to fix.

### The TV app's run

`.github/workflows/tv.yml` builds the [TV app](../tv/android/README.md) and runs its tests when
the app, or the page's side of it, changes. It's apart from the other tests, so a deployment
never waits for an emulator. The run keeps pictures of the TV's screen (`shots`), and prints
them in its log for a computer that can't fetch a run's files.

### The Roku app's run

`.github/workflows/roku.yml` runs the [Roku app's tests](#the-roku-app-testsroku) when the app
changes, and when the page or the server does: the app speaks their protocol, so a change
there can leave it behind. The simulator's tests are split by file across three machines, and
the tests between two homes run on a fourth, with the machine's coturn built for them. It's
apart from the other tests, so a deployment never waits for it. After a change to the page or
the server, look at this run too.

### Nightly tests

`.github/workflows/nightly.yml` runs once a night:

- 40 random [busy evenings](#busy-evenings).
- The TURN tests against coturn's newest release. The virtual machine
  [updates coturn by itself](../infra/azure-vm/README.md#updating-coturn) once a release has
  been out for three nights, so you have that long to act on a failure:
  set `HYWT_COTURN_UPDATES` to `no` and push.

Each deployment says when the last run went wrong (on GitHub, as a warning on its run). That
stops nothing: what the run found may be on the site already.

## Writing tests

- **Prove a new test** by putting the bug back and watching it fail.
- **`page.waitForFunction` takes a returned promise as a yes**, so its function must not be
  `async`. Load what it needs in a `page.evaluate` first.
- **Read the chat box with `$eval`.** It's an editable element, and Playwright's
  `inputValue` only reads form fields.
- **Device ids change on every page load** in the headless browser. A test of remembered
  devices runs Chromium on a profile folder (`settings-plumbing.test.cjs`).
- **Playwright's pages always report themselves visible and focused.** A test hides a page
  by overriding `document.hidden` and takes its focus by dispatching `blur` on the window.
