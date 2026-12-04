# CLAUDE.md

Hey Y'all Watch This: a browser screen-sharing site. A static page in `web/` (plain ES
modules, no build step) and a small Python server in `server/hywt` (rooms, passwords,
signaling, media relay), hosted as one container on Azure Container Apps.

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
- **Hidden tabs.** Room upkeep runs from `ticker.worker.js` because a hidden page's own
  timers are throttled, and the sharer is usually looking at another window.
- **Logs.** A log line is a fixed sentence with only numbers filled in, from
  `logging.getLogger("hywt")`: never an address, name, room code, password, message or an
  error's text (`logs.py`; `test_privacy.py` reads the source and a real run for it). Do not
  add a diagnostic setting in `infra/azure`: it would record every visitor's address.
- **Limits.** Everything a visitor can make the server do is counted against that visitor's
  allowance in `limits.py`. A new request, message or socket needs one too, and a new join
  refusal needs its words in `ERROR_TEXT`. The visitor is the last `X-Forwarded-For` entry
  (`HYWT_PROXY_HOPS=1` on Azure); the browser tests all come from one address, so a tighter
  default can fail them.
- **One replica.** Rooms are in memory; do not add scaling rules to `infra/azure`.
- **Deploy only when asked.** `infra/azure/deploy.py` creates billable Azure resources.
