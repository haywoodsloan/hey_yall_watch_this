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
cd server && ../.venv/bin/python -m hywt --set HYWT_DEV=1   # run locally on :8080
```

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
  timers are throttled, and the sharer is usually looking at another window.
- **Vendored builds.** `web/vendor/` holds other projects' code as they built it (RNNoise
  from Jitsi, DeepFilterNet 3 from its own repository); each folder's README says where it
  came from and how to replace it, and ESLint skips it. New DeepFilterNet files need their
  sizes and hashes in `FILES` (`web/js/engine/deepfilter.js`), which the unit tests check.
- **Stronger compression.** With it off (`strongOn` in `settings.js`: the person's
  `strongChoice`, or with none made, whether the GPU has an AV1 encoder) and no viewer asking
  for the full layer plain or stepped (requests 2 and 3), every `VideoEncoder` configuration and
  every byte a share sends must stay exactly as without the setting; only a strong plan carries
  a `contentHint` (H.264 given one ignores its bitrate). Only the full layer is ever AV1: the
  world layer stays H.264 for every browser, and a full layer that repeats it (`alias`) does
  too. AV1 is never layered (`scalabilityMode`): it overshoots its bitrate so. Never set
  `hardwareAcceleration` on an encoder: Chromium then uses the GPU's encoder where it has one
  and falls back to software by itself (`prefer-hardware` is only ever asked of
  `isConfigSupported`). H.264 High is only ever asked for where `prefer-hardware` says the
  GPU takes it, so a software encoder's configuration stays as it was. Use the GPU only for
  the sizes and rates the browser lists it for: no workaround that tells an encoder another
  frame rate to get the GPU (Sloan's decision, 2026-12-14).
- **Logs.** A log line is a fixed sentence with only numbers filled in, from
  `logging.getLogger("hywt")`: never an address, name, room code, password, message or an
  error's text (`logs.py`; `test_privacy.py` reads the source and a real run for it). Do not
  add a diagnostic setting, flow log or log workspace under `infra/`, and keep Caddy and
  coturn writing nothing (`infra/azure-vm/host/setup.sh`): each would record every
  visitor's address.
- **Limits.** Everything a visitor can make the server do is counted against that visitor's
  allowance in `limits.py`. A new request, message or socket needs one too, and a new join
  or rename refusal needs its words in `ERROR_TEXT`. The visitor is the last
  `X-Forwarded-For` entry (`HYWT_PROXY_HOPS=1` on Azure); the browser tests all come from one
  address, so a tighter default can fail them.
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
  changed (a restart of the room server ends open rooms).
- **Deploy only when asked.** `infra/azure-vm/deploy.py` creates billable Azure resources.
