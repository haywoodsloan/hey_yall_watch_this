# Hey Y'all Watch This

[![Tests](https://github.com/haywoodsloan/hey_yall_watch_this/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/haywoodsloan/hey_yall_watch_this/actions/workflows/tests.yml?query=branch%3Amain)

Share your screen with friends in a private room, straight from the browser. No accounts
and nothing to install: create a room, send the link, and everyone who opens it can watch,
talk, and share a screen of their own.

- **Rooms.** Create one or join by code or invite link. Whoever started the room owns it, and
  can set a password at any time, or have a strong one generated and copied; after that the link
  alone no longer gets anyone in. Browsers are not asked to remember room passwords. The owner
  can make someone else the owner instead, with the star beside their name, or kick someone
  from the room, with the button after it.
- **Settings.** Change your name in or out of a room, pick the microphone and speakers (with
  a test tone; Chrome, Edge, and Firefox), turn off the sounds for someone joining or starting
  to share a screen, and turn on the bandwidth saver, which keeps your
  page from passing streams on to other viewers or converting them for anyone. An invite link takes you straight into the room under the last name you
  used, unless you switch on "Always ask for my name before joining".
- **Many screens at once.** Several people can share, and the stage tiles every screen as
  large as the window allows. Hide any screen you do not want to look at.
- **Full screen.** One button leaves only the screens, edge to edge, so a single share
  looks like the sharer's own monitor. Move the pointer to the bottom edge for the controls
  or to the right side for the people; on a touch screen, tap.
- **Sound, separately.** A sharer chooses whether the sound of what they share goes out with
  the picture (before sharing or during, and it is remembered), and separately whether their
  microphone is on. Viewers can talk too. A
  microphone's icon fills with how loud it is, so you can see who is talking and that your
  own is being sent. **Mic** is red while it is off. Once you have turned it on in a room,
  turning it off keeps the microphone open but sends nothing, so the page can tell you when
  you talk with it off (at most once in a few minutes), and turning it on again is instant;
  it closes when you leave or reload. Reloading with it on turns it back on. **Noise cancelling**, beside the microphone, asks how hard to work when
  you turn it on. **Standard** takes out fans, typing and other background noise with
  RNNoise, the suppressor OBS and Jitsi Meet use. **Advanced** is DeepFilterNet 3, for loud
  places like a TV, a crowd or traffic: much stronger, at some cost to your voice and more
  CPU, and a 10 MB download the first time you choose it, which the browser keeps. One click
  turns it off, for music or an instrument. Both choices are remembered.
- **Your own mix.** Mute anyone, or set each screen's and each microphone's volume from 0% to
  500%. What you set for someone, and a screen you hid, stays set for that person when they
  change their name, leave and come back, or meet you in another room.
- **Chat.** Write to the room under People in the side panel. Messages are encrypted in the
  browser like the streams, so the server passes them without being able to read them.
  Someone who joins later does not see earlier messages. After a reload or a return to the
  same room, your browser shows again what you received before, with a line where you were
  away. Messages take basic markdown, typed or pasted: bold, italic, struck text, code and
  code blocks, links, lists, quotes, and headings. Addresses become links by themselves. A
  name always shows as the sender's current one, and with the panel away or in full screen a
  new message shows briefly at the bottom and is counted on the People button.
- **Sounds.** A short, soft sound plays when someone joins the room, and a different one when
  someone starts sharing a screen, also while the page is in the background. Your own join and
  screen, a microphone, and someone coming straight back make none. Someone who reloads the
  page goes straight back into the room as the same person: no join sound, and their old
  connection leaves the list at once.
- **Rooms wait for you.** A room stays open for 30 seconds after the last person leaves,
  password and all, so a reload or everyone stepping out at once does not lose it.
- **See your own screen, or don't.** A sharer chooses whether their own screen shows as a
  tile; the choice is remembered between rooms and visits.
- **Quality you can change.** Pick the resolution and frame rate, from 540p at 30 frames a
  second to 1440p at 60, before sharing or while a share is running. Each is marked with
  whether your graphics card (GPU) or your processor (CPU) would do the encoding.
  While everyone's connection has room, a game or video climbs to twice the data its quality is
  planned at, in every codec, for a sharper picture, and drops back within a second or two when
  a connection does not keep up.
- **Stronger compression.** A sharer can send the large picture in AV1 instead of H.264: about
  as sharp on half the data. Where the graphics card encodes HEVC and not AV1, games and video
  go out in HEVC instead, which saves as much. It is on by default where the GPU has an AV1 or
  HEVC encoder to do the work; elsewhere it is off, with a warning that the CPU would encode it
  at about three times the cost. It is tuned to whether the screen shows a desktop or a video,
  switches during a share, and the choice is remembered. Its switch is in Settings, under
  Streaming. A viewer whose browser cannot play the codec, or whose computer cannot keep up
  with it, gets the large picture converted for it by another viewer's graphics card where the
  room has one that can (never by anyone's processor), and everyone else keeps the stronger
  codec. With none, the large picture goes out in H.264 for everyone while that viewer watches
  large, and the person sharing is told who it is for. A computer that still cannot keep up
  steps down (half the frame rate, then the smaller picture) and says so.
- **Private.** Pictures, sound, and chat are encrypted in the browser. The server passes
  sealed bytes along and cannot watch, listen, or read. It never learns who someone is
  across names and rooms either: that passes sealed from member to member.

The streaming engine is taken from Untitled Friends Game, a private project, which shares
screens between players the same way. [How it works](docs/architecture.md) covers the design,
what came from the game and what changed.

## Run it on your computer

You need Python 3.12 or newer.

```sh
python -m venv .venv
.venv/bin/pip install -r server/requirements.txt     # Windows: .venv\Scripts\pip
cd server
../.venv/bin/python -m hywt --set HYWT_DEV=1         # Windows: ..\.venv\Scripts\python
```

Open <http://localhost:8080>. Open it in a second window to be your own audience.
`HYWT_DEV=1` reads the site's files on every request, so an edit shows on reload; the site
has no build step.

Browsers only allow screen and microphone capture on `localhost` or over HTTPS, so to try it
with someone on another computer, deploy it.

## Deploy it

The page goes on an Azure Static Web App, and the room server with a TURN server of its own
on one small Azure virtual machine. [infra/azure-vm](infra/azure-vm/README.md) has the
Terraform, the machine's setup and a one-command deploy:

```sh
python infra/azure-vm/deploy.py
```

GitHub Pages cannot host it by itself, because Pages only serves files and rooms need a
server; [the architecture notes](docs/architecture.md#hosting) explain the choice. The site
can also answer on [a domain name of your own](infra/azure-vm/README.md#a-custom-domain).

## Settings

The server reads these from the environment (or `--set NAME=value`):

| Setting | Default | What it does |
| --- | --- | --- |
| `HYWT_PORT` | `8080` | The port to listen on. |
| `HYWT_BIND_ADDRESS` | `0.0.0.0` | The address to listen on. |
| `HYWT_MAX_ROOMS` | `64` | How many rooms exist at once. |
| `HYWT_MAX_MEMBERS` | `16` | How many people one room holds (at most 64). |
| `HYWT_ALLOWED_ORIGINS` | any | Comma-separated origins whose pages may connect. |
| `HYWT_STUN_URLS` | Google's and Cloudflare's | STUN servers browsers use to find each other. |
| `HYWT_TURN_URLS` | none | A TURN server of your own (coturn with `use-auth-secret`), such as `turn:host:3478?transport=udp`. Each person gets a day's pass to it. |
| `HYWT_TURN_SECRET_FILE` | none | The file whose first line is the secret that TURN server shares. Needed with `HYWT_TURN_URLS`. |
| `HYWT_SITE` | `1` | `0` serves no files, for a page hosted somewhere else. |
| `HYWT_WEB_ROOT` | `web/` | Where the site's files are. |
| `HYWT_PROXY_HOPS` | `0` | How many proxies in front append to `X-Forwarded-For`: `1` behind Caddy, as on the virtual machine. It decides whose address a connection counts as. |
| `HYWT_RELAY_PERSON_MB_PER_DAY` | `5000` | The megabytes a day the relay sends one address, with three days saved up. `0` for no limit. |
| `HYWT_RELAY_SERVER_MB_PER_DAY` | `0` (no limit) | The megabytes a day the relay sends everyone together, with six days saved up. |
| `HYWT_LIMITS` | on | `0` turns every per-visitor limit off. |
| `HYWT_DEV` | off | Read the site's files on every request. |

The server holds each visitor to [allowances](docs/architecture.md#holding-one-visitor-back)
so one address cannot run up the bill, and its logs
[never hold](docs/architecture.md#privacy) an address, a name, a password or anything shared.

## Work on it

```sh
.venv/bin/pip install -r server/requirements-dev.txt
.venv/bin/python -m pytest          # the server, the protocol mirror and the deploy script
.venv/bin/ruff check server infra && .venv/bin/ruff format --check server infra

npm install                         # dev tooling only: ESLint and Playwright
npx playwright install chromium
npm run lint
npm run test:unit                   # key exchange, chat sealing, layout, quality and timing maths
npm run test:e2e                    # several browsers in one room, through the real server, chat included
sudo -E env "PATH=$PATH" npm run test:net   # real outages and slow uploads (Linux)
npm run test:browsers               # a friend on real Firefox, and a page hidden for two minutes
```

The browser tests start the server themselves and drive Chromium with fake capture devices,
so they need no screen, camera or microphone. Five of them need the TURN server the virtual
machine runs and fail without it: build it on Linux with
`bash infra/azure-vm/host/setup.sh turn-build <folder>` and set `HYWT_TURNSERVER` to
`<folder>/bin/turnserver`, or leave them out with `HYWT_NO_TURN=1`. The Firefox test needs
`npx playwright install firefox` and a sound device. Every page of every one of them is also
[watched](docs/architecture.md#what-every-page-is-held-to) for freezes, lost pieces, and errors.

GitHub runs [all of this on every push](docs/architecture.md#on-every-push), and a deployment
goes ahead only once it has passed.

| Folder | What is in it |
| --- | --- |
| `web/` | The site, exactly as served: `index.html`, `css/`, and ES modules under `js/`. |
| `web/js/engine/` | The streaming engine: encoding, playback, direct links, forwarding. |
| `server/hywt/` | The Python server: rooms, passwords, signaling, the media relay. |
| `tests/web/` | Unit tests (`unit/`), browser tests (`e2e/`), network tests (`net/`), and tests in real Firefox and a hidden page (`browsers/`) for the site. |
| `infra/azure-vm/` | Terraform, the machine's setup and the deploy script for an Azure virtual machine and Static Web App. |
| `docs/` | [How it works](docs/architecture.md). |

## Browsers

Built for and tested in Chrome and Edge on a computer, which do everything, including
sharing the sound of a tab or a screen. Sharing a screen is only available on Chrome, Edge
and other Chromium based browsers. Any other browser with WebCodecs, such as a current
Firefox or Safari, gets a notice on the front page and can join a room to watch, listen, and
talk through its microphone, with its screen sharing controls switched off; that has not
been tested in the real browsers. Firefox before 148 cannot use the microphone on a computer
whose sound does not run at 48 kHz, and says so. An Android phone with Chrome can watch and
talk. Every iPhone browser is Safari underneath, so an iPhone is treated as Safari is. No
mobile browser can share a screen. A browser that cannot decode AV1 is told on the front page
that the streams it watches come in H.264 instead, at about twice the bitrate. Edge on Windows plays HEVC only once Microsoft's HEVC Video
Extensions are installed, so the front page offers them there with a button that opens the
Microsoft Store, and a Chrome or Edge with graphics acceleration switched off is told where
to switch it on.
