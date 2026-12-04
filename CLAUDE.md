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
- **One replica.** Rooms are in memory; do not add scaling rules to `infra/azure`.
- **Deploy only when asked.** `infra/azure/deploy.py` creates billable Azure resources.
