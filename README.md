# Hey Y'all Watch This

[![Tests](https://github.com/haywoodsloan/hey_yall_watch_this/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/haywoodsloan/hey_yall_watch_this/actions/workflows/tests.yml?query=branch%3Amain)

Screen sharing for a group of friends, straight from the browser. Create a room, send the
link, and everyone who opens it can watch, talk, and share a screen of their own. There are
no accounts and nothing to install.

## Features

- **Rooms by link.** Share a link or a short code. The room's owner can set a password, hand
  the room to someone else, or kick someone out.
- **Many screens at once.** Anyone in the room can share. Screens tile as large as the
  window allows, and full screen hides everything but the pictures.
- **Voice and text chat.** Talk over your microphone with noise cancelling
  ([RNNoise](https://github.com/xiph/rnnoise), or
  [DeepFilterNet 3](https://github.com/Rikorose/DeepFilterNet) for loud rooms), and write to
  the room in Markdown.
- **Messages read aloud.** Start a message with `/tts` and everyone hears it, or press the
  speaker button on any message.
- **Status.** Show that you're away, eating, busy, and so on.
- **Your own mix.** Set each screen and each voice anywhere from 0% to 500%, mute it, or
  hide a screen you don't want to see. Your choices stick to that person, even when they
  change their name or you meet them in another room.
- **Up to 1440p at 60 fps.** Pick the quality before or during a share. The stream steps
  down by itself when a connection or a computer can't keep up, and climbs back when it can.
- **On a TV.** An app for Google TV and Android TV sticks shows a room's screens, for a
  remote.
- **AV1 and HEVC.** Where the sharer's graphics card can encode them, a stream takes about
  half the data H.264 would. Viewers that can't play the codec get H.264 instead.
- **Peer to peer.** Streams travel directly between browsers, and viewers pass them on to
  other viewers, so a room isn't limited by the sharer's upload. The server relays a stream
  only for someone who can't connect any other way.
- **Private.** Video, sound, and chat are encrypted in the browser before they leave it.
  The server passes along bytes it can't open, and its logs never hold an address, a name,
  or a room code. [What that does and doesn't promise](docs/security.md#what-the-encryption-promises).

[Features in detail](docs/features.md) covers each of these and the smaller ones.

## How it works

The site is a static page and one small server. The page (`web/`, plain ES modules except the
theme script, with no build step) captures, encodes, encrypts, and plays everything. The
server (`server/hywt`, Python) keeps the rooms, checks passwords, introduces browsers to each
other, and relays streams as a last resort.

Start with the [architecture overview](docs/architecture.md). It's short, and it links to a
guide for each area.

## Quick start

You need Python 3.12 or newer.

```sh
python -m venv .venv
.venv/bin/pip install -r server/requirements.txt
cd server
../.venv/bin/python -m hywt --set HYWT_DEV=1
```

On Windows, the commands are `.venv\Scripts\pip` and `..\.venv\Scripts\python`.

Open <http://localhost:8080>, create a room, and open its link in a second window to be
your own audience. With `HYWT_DEV=1` the server reads the page's files on every request, so
an edit shows up on reload.

Browsers allow screen and microphone capture only on `localhost` or over HTTPS. To try it
with someone on another computer, deploy it.

## Deploy

The site runs on Azure: the page on a free Static Web App, and the server on one small
virtual machine next to its own TURN server.

```sh
python infra/azure-vm/deploy.py
```

The script shows its plan and asks before it changes anything. It creates resources that
cost money, about $33 a month at rest. Once the site exists, GitHub can deploy each commit
on `main` that passes its tests. The [hosting guide](infra/azure-vm/README.md) covers
what gets created, what it costs, custom domains, and how updates work.

## Configuration

The server reads its settings from the environment, or from `--set NAME=value` on the
command line.

| Setting | Default | Meaning |
| --- | --- | --- |
| `HYWT_PORT` | `8080` | Port to listen on. |
| `HYWT_BIND_ADDRESS` | `0.0.0.0` | Address to listen on. |
| `HYWT_MAX_ROOMS` | `64` | Rooms that can exist at once. |
| `HYWT_MAX_MEMBERS` | `16` | People per room (64 at most). |
| `HYWT_ALLOWED_ORIGINS` | any | Comma-separated origins whose pages may connect. |
| `HYWT_STUN_URLS` | Google's and Cloudflare's | STUN servers that help browsers find each other. |
| `HYWT_TURN_URLS` | none | Your own TURN server (coturn with `use-auth-secret`), such as `turn:host:3478?transport=udp`. |
| `HYWT_TURN_SECRET_FILE` | none | File whose first line is the secret shared with that TURN server. Required with `HYWT_TURN_URLS`. |
| `HYWT_SITE` | `1` | Set to `0` to serve no files, for a page hosted somewhere else. |
| `HYWT_WEB_ROOT` | `web/` | Where the page's files are. |
| `HYWT_PROXY_HOPS` | `0` | Number of proxies in front that append to `X-Forwarded-For`. Use `1` behind Caddy, as on the virtual machine. |
| `HYWT_RELAY_PERSON_MB` | `15000` | Megabytes one address is relayed in three days. `0` removes the limit. |
| `HYWT_RELAY_SERVER_MB_PER_DAY` | `0` (no limit) | Megabytes a day the relay sends everyone together. |
| `HYWT_SPENT_DIR` | none | Folder where the virtual machine's firewall, which counts TURN too, says [who has had that much](docs/security.md#the-relay-allowance). Without it, the server counts only what its own relay sends. |
| `HYWT_FEEDBACK_KEY_FILE` | none | File with the id and the private key of the [GitHub App that posts feedback](infra/azure-vm/README.md#feedback). Without it, the feedback form offers GitHub's own. |
| `HYWT_LIMITS` | on | Set to `0` to turn off every per-visitor limit. |
| `HYWT_DEV` | off | Read the page's files on every request. |

The [per-visitor limits](docs/security.md#per-visitor-limits) keep one address from running
up the hosting bill.

## Development

```sh
.venv/bin/pip install -r server/requirements-dev.txt
.venv/bin/python -m pytest                     # server and deploy script
.venv/bin/ruff check server infra && .venv/bin/ruff format --check server infra

npm install                                    # ESLint and Playwright, nothing ships
npx playwright install chromium
npm run lint
npm run test:unit                              # the page's pure modules
HYWT_NO_TURN=1 npm run test:e2e                # real pages in Chromium, through the real server
```

GitHub runs every test on each push and pull request, and puts a commit on `main` on the live
site once they pass. The [testing guide](docs/testing.md) explains the other
suites (the TURN tests, real network outages, real Firefox) and what each one needs.

| Folder | Contents |
| --- | --- |
| `web/` | The page, exactly as served: `index.html`, `css/`, and ES modules under `js/`, except the theme script (`js/theme.js`). |
| `web/js/engine/` | The streaming engine: encoding, playback, peer connections, and the viewer tree. |
| `web/vendor/` | Prebuilt noise suppressors and the robot voice's engine, each with a README and its license. |
| `server/hywt/` | The server: rooms, signaling, and the relay. `server/Dockerfile` builds it and the page into one image. |
| `tests/web/` | The page's tests: `unit/`, `e2e/`, `net/`, and `browsers/`. |
| `tv/android/` | The app for Google TV and Android TV, which shows the page on a stick. |
| `tv/roku/` | The app for Roku, a room member of its own in BrightScript. Not released. |
| `infra/azure-vm/` | Terraform, the machine's setup script, and the deploy script. |
| `docs/` | Design and reference documentation. |

## Browser support

| Browser | Share a screen | Watch and listen | Talk |
| --- | --- | --- | --- |
| Chrome, Edge, and other Chromium browsers on a computer | Yes | Yes | Yes |
| Firefox on a computer | No | Yes | Yes |
| Safari | No | Yes, untested | Yes, untested |
| Chrome on Android | No | Yes | Yes |
| Google TV and Android TV, with [the app](tv/android/README.md) | No | Yes | No |
| iPhone and iPad (every browser there is Safari underneath) | No | Yes, untested | Yes, untested |

Screen sharing needs Chromium because it relies on capturing a tab's or a screen's sound and
on sharing from a hidden tab. Every other browser gets a notice on the front page, and its
sharing controls are switched off. A few details:

- Firefox before 148 can't use the microphone on a computer whose sound device doesn't run
  at 48 kHz. The room says so.
- A browser that can't decode AV1 gets H.264 instead, at about twice the data. The front
  page says so.
- Edge on Windows plays HEVC only with Microsoft's free HEVC Video Extensions installed, so
  the front page offers them there.

## Documentation

| Read | For |
| --- | --- |
| [Architecture](docs/architecture.md) | The design in one sitting: the parts, a map of the code, the rules it keeps, and a glossary. |
| [Features](docs/features.md) | What the page does and how each feature behaves. |
| [Server and protocol](docs/protocol.md) | Rooms, signaling messages, and the relay's wire format. |
| [Streaming](docs/streaming.md) | How a screen gets from one browser to another and stays in sync. |
| [Balancing](docs/balancing.md) | How viewers are arranged into a tree and when they move. |
| [Codecs](docs/codecs.md) | AV1, HEVC, the fallbacks for viewers, and viewers that convert a stream for others. |
| [Security and privacy](docs/security.md) | Encryption, what the server knows, logs, and per-visitor limits. |
| [Testing](docs/testing.md) | The test suites, what each covers, and how to run them. |
| [TV app](tv/android/README.md) | Putting the app on a TV, and building and signing it. |
| [Roku app](tv/roku/README.md) | Putting the app on a Roku, how it works, and what is still unknown. |
| [Hosting](infra/azure-vm/README.md) | The Azure deployment. |

## Acknowledgments

The streaming engine and the relay began as ports of the media code in Untitled Friends
Game, a private project of the same author's. Noise cancelling runs
[RNNoise](https://github.com/xiph/rnnoise) (in
[Jitsi's WebAssembly build](https://github.com/jitsi/rnnoise-wasm)) and
[DeepFilterNet 3](https://github.com/Rikorose/DeepFilterNet), unmodified. Their licenses are
in [`web/vendor`](web/vendor). The robot voice is [Flite](https://github.com/festvox/flite), compiled
with a small wrapper of our own (`tools/flite/`).
