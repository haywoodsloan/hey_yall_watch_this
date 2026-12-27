# Hosting on Azure: a virtual machine and a Static Web App

The page is served by an Azure Static Web App. One small virtual machine runs everything
else: the room server (signaling and the WebSocket relay), a TURN server of the site's own,
and Caddy in front for HTTPS. [Why](../../docs/architecture.md#hosting).

## What gets made

| Resource | Why |
| --- | --- |
| Resource group `<name>-vm-rg` | Holds the rest; deleting it removes the site. |
| Static Web App (Free) | Serves `web/`. 100 GB of data a month and a certificate at no cost. |
| Virtual machine `Standard_B2als_v2` | Ubuntu 24.04, 2 vCPU, 4 GiB, a 30 GB standard SSD. |
| Public address (Standard, static) | The machine's one address, with an Azure name `<name>-xxxxxx.<region>.cloudapp.azure.com`. |
| Network and security group | Lets in TCP 80 and 443 (HTTPS and its certificate) and UDP 3478 (TURN). Nothing else: no SSH. |
| Budget `<name>-monthly` | Emails the resource group's owners as its cost nears $50 a month. |

There is no registry, no container and no log workspace. The machine is managed through
Azure's Run Command, which is how each deployment reaches it.

## What runs on the machine

[host/setup.sh](host/setup.sh) installs and configures all of it, and every deployment runs
it again; it changes only what differs and restarts only what changed.

| Part | What it does |
| --- | --- |
| `hywt.service` | The room server from `server/hywt`, in a Python virtual environment, as its own user, listening on `127.0.0.1:8080` with `HYWT_SITE=0` (it serves no files). |
| Caddy | Gets and renews a Let's Encrypt certificate for the machine's name and passes `https://` and `wss://` to the room server. It appends the visitor's address to `X-Forwarded-For`, so the server runs with `HYWT_PROXY_HOPS=1`. |
| coturn | The TURN and STUN server, on UDP 3478: [coturn's own release](#the-turn-servers-release), built on the machine. |
| `hywt-turn-quota.service` | A firewall rule that holds each address to its TURN allowance. |
| unattended-upgrades, `hywt-updates.timer` | Security updates install themselves every night; the restarts they need wait for no room to be open ([security updates](#security-updates)). |

### TURN

Two browsers that cannot reach each other directly connect through coturn instead, over
UDP, which keeps a stream smooth where the WebSocket relay (TCP) would stall on a lost
packet. The WebSocket relay stays as the last resort, for networks that block UDP.

- **Passes.** The room server gives each person a TURN name and password with its welcome,
  good for a day, made from a secret only the machine holds (`/etc/hywt/turn.secret`, made
  on the machine at first setup, never in Terraform or the repository).
- **Only to itself.** coturn relays only to its own address, so it carries a stream only
  between two people who both hold a pass. It cannot be used to reach anything else on the
  internet or inside Azure, and its relay ports need not be open to the outside.
- **An allowance per address.** A firewall rule counts what coturn sends each address and
  drops the rest once that passes three days of `relay_gb_per_person_day` (15 GB) within
  three days. The page then falls back to the WebSocket relay, which has
  [its own allowance](../../docs/architecture.md#holding-one-visitor-back). The rule keeps a
  keyed hash of each address, never the address, and forgets it after three days.
- **UDP only.** No TURN over TCP or TLS: a network that blocks UDP uses the WebSocket relay.

#### The TURN server's release

Ubuntu 24.04's coturn package is 4.6.1 and has had no security fix since 24.04 came out, so
the machine runs coturn's own release instead, named at the top of
[host/setup.sh](host/setup.sh) by its version and a checksum of its source
(`COTURN_VERSION`, `COTURN_SHA256`). The machine fetches that release from coturn's
repository, refuses it unless it matches the checksum, builds the server alone (no
database, no Prometheus, as a user with no rights) and keeps it in
`/opt/hywt/coturn/<version>-<checksum>/`. Ubuntu's package stays installed for its systemd
unit and its `turnserver` user, which is the user the allowance counts by; its own program
never runs. OpenSSL and libevent are Ubuntu's, and get Ubuntu's security updates.

Nothing updates coturn by itself. To move to a later release:

1. In a clone of <https://github.com/coturn/coturn>, take the checksum of the release's
   source: `git archive --format=tar --prefix=coturn-<version>/ refs/tags/<version> | sha256sum`.
2. Put the version and that checksum in `COTURN_VERSION` and `COTURN_SHA256`.
3. Build it and run the TURN tests against it. They also start it with the machine's
   configuration and fail if it complains about a line: coturn drops options between
   releases, and only warns about one it does not know. The build needs gcc, make,
   pkg-config, git, libssl-dev, libevent-dev and libsystemd-dev.

   ```sh
   bash infra/azure-vm/host/setup.sh turn-build ~/.cache/hywt-coturn
   HYWT_TURNSERVER=~/.cache/hywt-coturn/bin/turnserver node --test --test-concurrency=1 \
       tests/web/e2e/turn_machine.test.cjs tests/web/e2e/turn.test.cjs
   ```

4. Deploy. The machine builds the new release (a minute or two), tries it on a spare port
   with the configuration, and only then restarts coturn, and nothing else. Anyone on a
   TURN connection at that moment drops to the WebSocket relay for a few seconds and comes
   back. The script's last line says `turn_restarted=yes coturn=<version>`; a deployment
   that leaves the two lines alone builds nothing and restarts nothing.

A build or a trial that fails stops the deployment with the old coturn still running. The
build before the current one is kept on the machine, so going back is the same two lines.

### Security updates

Ubuntu installs its security updates by itself at about 06:00 UTC (unattended-upgrades).
Some need a restart to take effect: a new kernel or C library needs the machine restarted,
and a service still running a library an update replaced needs that service restarted.
Ubuntu would make both by itself, at any hour. Restarting the machine or the room server
ends every open room (the room server keeps its rooms in memory), and restarting the TURN
server or Caddy drops what it carries for a moment, so the machine makes these restarts
only while no room is open:

- unattended-upgrades never restarts the machine (`Automatic-Reboot "false"`), and
  needrestart, which apt runs after each install, leaves the room server, coturn and Caddy
  alone (`/etc/needrestart/conf.d/hywt.conf`). It still restarts Ubuntu's own services.
- `hywt-updates.timer` looks every quarter hour from 2 AM to 7:45 AM Eastern
  (`HYWT_UPDATE_HOURS`, `HYWT_UPDATE_ZONE`). Once an install has finished, if
  `/run/reboot-required` is there or needrestart lists one of those three services, and the
  room server reports no room and no socket, it restarts the machine or those services.
- A restart that is still waiting the next night, because a room was open at every look,
  goes ahead at 3 AM Eastern with the room open (`HYWT_UPDATE_WAIT_DAYS`,
  `HYWT_UPDATE_LATE_TIME`), so a room left open for days cannot hold security fixes back.

While a restart waits, `/var/lib/hywt/restart-waiting` is there, dated when it was first
found, and `journalctl -u hywt-updates` says what each look did about it.

## What it costs

Check the Azure pricing calculator for your region. In East US 2 in late 2026, at list
price: the machine about $27 a month, its address about $4, its disk about $2, the page
nothing. `vm_size` picks a smaller or larger machine; the site at rest uses a few percent of
this one.

**Outbound data** (about $0.09 a GB) is the part that grows with use. Streams between
browsers never touch the machine. A stream through TURN or the WebSocket relay leaves it
once per relayed viewer: about 2.8 GB an hour at 1080p60.

| Setting ([variables.tf](variables.tf)) | Default | What it does |
| --- | --- | --- |
| `vm_size` | `Standard_B2als_v2` | The machine. Changing it restarts the machine. |
| `relay_gb_per_person_day` | `5` | The stream data one address gets a day through the WebSocket relay, and, times three, through TURN in three days. `0` removes both limits. |
| `relay_gb_per_day` | `0` (off) | A ceiling on the WebSocket relay for everyone together. |
| `budget`, `budget_emails` | `50`, none | The monthly amount to warn about, and who else to email. |
| `custom_domain` | none | [A name of your own](#a-custom-domain) for the page. |
| `extra_origins` | none | Other pages allowed to use this server. |
| `blocked_addresses` | none | IPv4 ranges the network refuses outright, on every port. |

One address spending every allowance around the clock for a month draws about 390 GB, some
$34. The budget only warns: Azure stops nothing when it is passed.

## What is logged

Nothing that names a visitor, anywhere.

- The room server writes [fixed sentences with counts](../../docs/architecture.md#privacy)
  to the machine's journal, kept 30 days and at most 200 MB.
- Caddy writes no request, error or proxy lines (each would carry an address): only its own
  starting, stopping and certificate renewals.
- coturn writes nothing: its log goes to `/dev/null` and its output is discarded.
- Azure collects no logs from the machine or the network: there is no workspace, no flow
  log and no diagnostic setting, and a test keeps it that way. The Static Web App keeps no
  request log you can read.

To read the journal: `az vm run-command invoke -g <name>-vm-rg -n <name>-vm --command-id
RunShellScript --scripts "journalctl -u hywt -n 50 --no-pager"`.

## Deploy

You need the Azure CLI (signed in with `az login`), Terraform 1.6 or newer, and Node.js 18
or newer.

```sh
python infra/azure-vm/deploy.py          # asks before it changes anything
python infra/azure-vm/deploy.py --yes
```

It first asks GitHub whether every test passed for the commit being deployed (they run on each
push, [about six minutes](../../docs/architecture.md#on-every-push)) and waits for a run still
going. It changes nothing and says why if they failed, if the commit was not pushed, or if there
are changes not committed. `--untested` skips that, for a copy whose tests GitHub does not run:
in a fork, switch them on under its Actions tab.

Then it says so if the last night's
[random evenings](../../docs/architecture.md#busy-evenings) went wrong, and goes on: what they
find may be on the site already.

After that it runs Terraform, sends the server's code and `host/setup.sh` to the machine, uploads the
page (with the server's address written into it), waits until both answer, and prints the
page's address. The first run takes about ten minutes, because the machine installs its
packages, builds coturn and Caddy gets its certificate; later runs take two or three.

- **A deployment ends open rooms** only when the server's code or settings changed. A
  change to the page alone restarts nothing: the machine compares the new release's server
  files with those of the one it runs and, when they are the same, keeps running that one.
  The script's last line says which (`server=`) and whether it restarted
  (`room_server_restarted=`, `rooms_ended=`).
- **State.** Terraform keeps `terraform.tfstate` in this folder. It is the only record of
  what was made, so every later deployment and `--destroy` runs from the same folder. It
  and `terraform.tfvars` are ignored by git; never commit them.
- **Settings** go in `terraform.tfvars` here, or after `--`:
  `python infra/azure-vm/deploy.py -- -var vm_size=Standard_B2ats_v2`.
- **Remove everything:** `python infra/azure-vm/deploy.py --destroy`.

To check a deployment from your own computer, `node tests/web/e2e/live.cjs https://<the page>`
opens two browser pages on it and shares a screen between them: once as any visitors would,
once with only relayed routes allowed, which the TURN server has to carry, and once with
Stronger compression switched on, which has to arrive in AV1 (or in HEVC, from a computer whose
GPU encodes that and not AV1). The first two also send a chat message, which has to arrive
formatted and be kept by the browser that got it, and then share a second screen the other way,
which has to arrive and be planned together with the first.

## A custom domain

The page can answer on a name of your own, with a free certificate Azure renews. Set
`custom_domain = "watch.example.org"` in `terraform.tfvars` and deploy. Then, at your DNS
provider:

1. Add the TXT record Azure asks for (`terraform -chdir=infra/azure-vm output -raw
   domain_token`) at the name itself, and wait for Azure to check it (minutes, sometimes
   an hour).
2. Point the name at the page: a CNAME to `terraform output -raw page_host`, or, where the
   name cannot hold a CNAME, an A record to the Static Web App's stable address.

For a free [Dynu](https://www.dynu.com) name, [dynu.py](dynu.py) does both. Put your Dynu
API key in `infra/azure-vm/dynu.key` (ignored by git), then:

```sh
python infra/azure-vm/dynu.py watchthis.mywire.org          # step 1: proves the name is yours
python infra/azure-vm/dynu.py watchthis.mywire.org --move   # step 2: once Azure has checked it
```

The first leaves the name's address alone, so a site already living on it keeps working
until the second, which refuses to run before Azure is ready.

## Shutting someone out

Add the address or range to `blocked_addresses` and deploy: the network refuses it on every
port before it reaches the machine. The server never logs addresses, so the address has to
come from somewhere else, such as the person it belongs to.
