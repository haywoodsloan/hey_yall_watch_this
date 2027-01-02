# Hosting on Azure

The page is served by an Azure Static Web App. One small virtual machine runs everything
else: the room server, the site's own TURN server, and Caddy in front for HTTPS.
The [architecture overview](../../docs/architecture.md#hosting) explains why it's split
this way.

## Deploy

A commit on `main` goes live [from GitHub](#from-github), by itself, once its tests have
passed. You run [`deploy.py`](#by-hand) to make the site in the first place, and again
whenever a Terraform file or setting changes.

### From GitHub

`.github/workflows/deploy.yml` starts when the tests of a commit on `main` pass. It runs
[release.py](release.py), which updates the machine and uploads the page, and then
[checks the site](#check-a-deployment). It takes about five minutes.

- **It waits for open rooms.** If the room server has to restart, the whole release waits
  until no room is open, for up to five hours. A release that leaves the server alone goes
  out at once.
- **It deploys the newest commit that passed,** one deployment at a time, so a slow test run
  never puts an older commit back.
- **It never runs Terraform.** If a `.tf` file changed since `deploy.py` last ran, the release
  still goes out, and then the run fails and says so. Run `deploy.py`, then run it again.
- **To go back,** revert the commit and push.
- **To deploy again,** select **Run workflow** on the workflow's page, or re-run a failed run.

GitHub holds no password for Azure. It vouches for each run, and Azure accepts that only from
`main` of the one repository you name. The access covers what a release needs (run a command
on the machine, upload the page) and can't create, resize, or delete anything
([github.tf](github.tf)). A command on the machine runs as root, though, so anyone who can
get a commit onto `main` controls the machine.

To set it up for a repository of your own:

1. Set `github_repository` in `terraform.tfvars` to the name GitHub gives the repository when
   it vouches for it, and run `deploy.py`. This prints the name:

   ```sh
   gh api repos/<owner>/<name> --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"'
   ```

2. Add two repository secrets, `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, from
   `terraform output github_client_id` and `terraform output github_tenant_id`.
3. Put your repository's name in the `if` of `deploy.yml`.

### Feedback

The server posts [feedback](../../docs/features.md#issues-and-feedback) as a GitHub App, which
may write issues in this one repository and nothing else. Until you set the app up, the form
sends people to GitHub's own. To set it up:

1. [Create the app](https://github.com/settings/apps/new?name=Hey+Yall+Watch+This+Feedback&description=Posts+feedback+from+the+site+as+issues&url=https%3A%2F%2Fgithub.com%2Fhaywoodsloan%2Fhey_yall_watch_this&public=false&webhook_active=false&issues=write).
   The link fills in the form. Select **Create GitHub App**.
2. On the app's page, note the **App ID**, and select **Generate a private key**, which
   downloads a `.pem` file.
3. Select **Install App**, and install it on this repository only.
4. Add two [repository secrets](https://github.com/haywoodsloan/hey_yall_watch_this/settings/secrets/actions):
   `FEEDBACK_APP_ID` with the App ID, and `FEEDBACK_APP_KEY` with everything in the `.pem`
   file. Then delete the file.

The next deployment puts the key on the machine (`/etc/hywt/feedback.key`), where only root and
the room server can read it. It restarts nothing. A key that isn't one is left out, and the
deployment says so (`Look at this: the feedback app's`). To replace the key, generate another
and update the secret. To stop all posting at once, suspend the app's installation on GitHub.

For a repository of your own, also change `FEEDBACK_REPO` in `protocol.py` and `protocol.js`,
and the two links in the form in `web/index.html`.

### By hand

You need the Azure CLI (signed in with `az login`), Terraform 1.6 or newer, and Node.js 18
or newer.

```sh
python infra/azure-vm/deploy.py          # shows Terraform's plan and asks first
python infra/azure-vm/deploy.py --yes    # doesn't ask
```

This creates resources that cost money. See [what it costs](#what-it-costs).

The script does these things in order:

1. **Checks the tests.** It asks GitHub whether every test passed for the commit being
   deployed, and waits for a run that's still going. It stops and says why if the tests
   failed, the commit wasn't pushed, or there are uncommitted changes. `--untested` skips
   the check, for a fork whose tests GitHub doesn't run.
2. **Mentions last night's tests.** If the [nightly tests](../../docs/testing.md#nightly-tests)
   went wrong, it says so and carries on. What they found may be on the site already.
3. **Runs Terraform.**
4. **Updates the machine.** It sends the server's code and `host/setup.sh` to the machine
   and runs the script there.
5. **Uploads the page,** with the server's address written into it.
6. **Waits until the server answers and the new page is served,** and prints its address.

The first run takes about ten minutes, because the machine installs its packages, builds
coturn, and gets its certificate. Later runs take two or three.

Things to know:

- **It ends open rooms if the server changed,** and doesn't wait for them as GitHub does.
  The machine compares the new release's server files with the ones it's running and keeps
  the running server when they match, so a change to the page alone restarts nothing. The
  last line from the machine says what happened (`server=`, `room_server_restarted=`,
  `rooms_ended=`).
- **Terraform's state stays in this folder.** `terraform.tfstate` is the only record of
  what was created, so every later deployment and `--destroy` must run from the same
  folder. Git ignores it and `terraform.tfvars`. Never commit them.
- **Settings** go in `terraform.tfvars`, or after `--` on the command line:
  `python infra/azure-vm/deploy.py -- -var vm_size=Standard_B2ats_v2`.
- **To remove everything:** `python infra/azure-vm/deploy.py --destroy`.

### Check a deployment

```sh
node tests/web/e2e/live.cjs https://<the page>
```

This opens two browser pages on the site from your own computer and shares a screen
between them three times: as any visitors would, with only relayed routes allowed (which
the TURN server has to carry), and with stronger compression on. It also sends a chat
message and shares a second screen the other way.

GitHub does this after each of its deployments.

## What gets created

| Resource | Purpose |
| --- | --- |
| Resource group `<name>-vm-rg` | Holds the rest. Deleting it removes the site. |
| Static Web App (Free) | Serves `web/`. Includes 100 GB of data a month and a certificate at no cost. |
| Virtual machine `Standard_B2als_v2` | Ubuntu 24.04, 2 vCPU, 4 GiB, and a 30 GB standard SSD. |
| Public address (Standard, static) | The machine's one address, with an Azure name: `<name>-xxxxxx.<region>.cloudapp.azure.com`. |
| Network and security group | Allows TCP 80 and 443 (HTTPS and its certificate) and UDP 3478 (TURN). Nothing else, and no SSH. |
| Budget `<name>-monthly` | Emails the resource group's owners as the cost nears $50 a month. |
| Identity `<name>-github` and role `<name>-release` | What [GitHub deploys with](#from-github). Made only when `github_repository` is set, at no cost. |

There's no registry, no container, and no log workspace. The machine is managed through
Azure's Run Command, which is how each deployment reaches it.

## What runs on the machine

[host/setup.sh](host/setup.sh) installs and configures all of it. Every deployment runs it
again, so everything it does is safe to repeat. It changes only what differs and restarts
only what changed.

| Part | Role |
| --- | --- |
| `hywt.service` | The room server from `server/hywt`, in a Python virtual environment, as its own user. It listens on `127.0.0.1:8080` with `HYWT_SITE=0`, so it serves no files. |
| Caddy | Gets and renews a Let's Encrypt certificate and passes `https://` and `wss://` to the room server. It appends the visitor's address to `X-Forwarded-For`, so the server runs with `HYWT_PROXY_HOPS=1`. |
| coturn | The TURN and STUN server, on UDP 3478. |
| `hywt-turn-quota.service` | The firewall rules that hold each address to its [allowance of relayed data](../../docs/security.md#the-relay-allowance). |
| `hywt-spent.service` | Tells the room server every 5 seconds who is past that allowance. |
| unattended-upgrades, `hywt-updates.timer` | Nightly security updates, with the restarts they need held until no room is open. |
| `hywt-turn-update.timer` | A nightly look for a [later coturn](#updating-coturn), which it builds and tries. |

## TURN

Two browsers that can't reach each other directly connect through coturn, over UDP. That
keeps a stream smooth where the WebSocket relay, which runs over TCP, would stall on a
lost packet. The WebSocket relay remains the last resort for networks that block UDP.

- **Passes.** The room server gives each person a TURN name and password with its welcome.
  They're good for a day and made from a secret only the machine holds
  (`/etc/hywt/turn.secret`, created on the machine at first setup, never in Terraform or
  the repository).
- **Only to itself.** coturn relays only to its own address, so it carries a stream only
  between two people who both hold a pass. It can't be used to reach anything else on the
  internet or inside Azure.
- **An allowance per address.** The firewall counts what TURN and the WebSocket relay send
  each address together, and past `relay_gb_per_person` in three days (15 GB by default)
  [neither relays to it](../../docs/security.md#the-relay-allowance). The rules keep a keyed
  hash of each address, never the address, and forget it after three days. A deployment that
  changes the rules starts everyone's count again.
- **UDP only.** There's no TURN over TCP or TLS.

### Updating coturn

Ubuntu 24.04's coturn package is 4.6.1 and gets no security fixes, so the machine builds
coturn's own release from its source and keeps it in
`/opt/hywt/coturn/<version>-<checksum>/`. Later releases install themselves, like Ubuntu's
[security updates](#security-updates):

1. **Look.** At 1 AM Eastern, `hywt-turn-update.timer` asks coturn's repository for its
   newest release.
2. **Wait.** A release has to be out for three nights. coturn often mends a bad release
   within days, and nobody checks one before it gets here. If a release's source changes
   meanwhile, its wait starts again.
3. **Build and try.** The machine builds the release as a user with no rights and runs it on
   a spare port with the real configuration. It must complain about no option, give relays
   only for a right pass, relay only to itself, stay off TCP, and write nothing. coturn
   drops options between releases and only warns about one it doesn't know, so without this
   an update could quietly undo what the configuration asks for.
4. **Switch.** `hywt-updates` restarts coturn as the new release while no room is open, or at
   3 AM the next night. If the new release doesn't answer, the old one is started again and
   that release isn't tried again before the next deployment.

A release that fails step 3 is tried again the next night. The running coturn is never
touched before step 4, and the build before it stays on the machine.

To see what happened, run `journalctl -u hywt-turn-update -u hywt-updates` on the machine.
The next deployment also says if the last update went wrong (`Look at this: coturn did not
update itself`), and its last line names the running version (`coturn=`). GitHub runs the
TURN tests against coturn's newest release
[every night](../../docs/testing.md#nightly-tests).

The settings are at the top of [host/setup.sh](host/setup.sh):

| Setting | Default | Meaning |
| --- | --- | --- |
| `COTURN_VERSION`, `COTURN_SHA256` | | The release a new machine starts with, and the oldest one any machine runs. |
| `HYWT_COTURN_WAIT_DAYS` | `3` | The nights a release has to be out. |
| `HYWT_COTURN_UPDATES` | `yes` | `no` stops the updates and holds the machine to `COTURN_VERSION`. |

- **To go back to an older release,** set `HYWT_COTURN_UPDATES` to `no`, put that release in
  `COTURN_VERSION` and `COTURN_SHA256`, and deploy.
- **To take a release at once,** put it in the same two lines and deploy.
  `bash infra/azure-vm/host/setup.sh turn-newest` prints both for the newest release.
  [Run the TURN tests](../../docs/testing.md#the-turn-tests) against it first, and keep the
  update in a commit of its own: a change under `server/` would restart the room server too
  and end its rooms.

A deployment that changes the release restarts coturn right away and nothing else
(`turn_restarted=yes`). Anyone on a TURN connection at that moment drops to the WebSocket
relay for a few seconds and comes back.

Ubuntu's package stays installed, but only for its systemd unit and its `turnserver` user,
which the allowance counts by, as it does by Caddy's. Its own program never runs. OpenSSL and libevent are Ubuntu's
and get Ubuntu's security updates.

## Security updates

Ubuntu installs its security updates by itself at about 06:00 UTC. Some need a restart to
take effect, and Ubuntu would do that by itself at any hour. But restarting the machine or
the room server ends every open room, and restarting coturn or Caddy drops what they
carry for a moment. So the machine makes these restarts only while no room is open:

- unattended-upgrades never restarts the machine (`Automatic-Reboot "false"`), and
  needrestart leaves the room server, coturn, and Caddy alone
  (`/etc/needrestart/conf.d/hywt.conf`). It still restarts Ubuntu's own services.
- `hywt-updates.timer` looks every quarter hour from 2 AM to 7:45 AM Eastern
  (`HYWT_UPDATE_HOURS`, `HYWT_UPDATE_ZONE`). If a restart is needed, or a later coturn is
  ready, and the room server reports no room and no socket, it restarts the machine or the
  services that need it.
- A restart that's still waiting the next night, because a room was open at every look,
  goes ahead at 3 AM Eastern with the room open (`HYWT_UPDATE_WAIT_DAYS`,
  `HYWT_UPDATE_LATE_TIME`). A room left open for days can't hold security fixes back.

While a restart waits, `/var/lib/hywt/restart-waiting` exists, and `journalctl -u
hywt-updates` says what each look did.

## What it costs

Check the Azure pricing calculator for your region. In East US 2 in late 2026, at list
price, the machine was about $27 a month, its address about $4, and its disk about $2. The
page is free. The site at rest uses a few percent of the machine.

**Outbound data,** at about $0.09 a GB, is the part that grows with use. Streams between
browsers never touch the machine. A stream through TURN or the WebSocket relay leaves it
once per relayed viewer, at about 2.8 GB an hour for 1080p60.

One address spending every allowance around the clock for a month would draw about 175 GB,
or some $15. The budget only warns. Azure stops nothing when it's passed.

| Setting ([variables.tf](variables.tf)) | Default | Meaning |
| --- | --- | --- |
| `vm_size` | `Standard_B2als_v2` | The machine. Changing it restarts the machine. |
| `relay_gb_per_person` | `15` | Data one address gets in three days through TURN and the WebSocket relay together. `0` removes the limit. |
| `relay_gb_per_day` | `0` (off) | A ceiling on the WebSocket relay for everyone together. |
| `budget`, `budget_emails` | `50`, none | The monthly amount to warn about, and who else to email. |
| `custom_domain` | none | [A name of your own](#a-custom-domain) for the page. |
| `extra_origins` | none | Other pages allowed to use this server. |
| `github_repository` | none | The repository that [deploys by itself](#from-github). |
| `blocked_addresses` | none | IPv4 ranges the network [refuses outright](#blocking-an-address). |

## What's logged

Nothing that names a visitor, anywhere.

- The room server writes [fixed sentences with counts](../../docs/security.md#logs) to the
  machine's journal, which is kept 30 days and at most 200 MB.
- Caddy writes no request, error, or proxy lines, since each would carry an address. It
  logs only its own starting, stopping, and certificate renewals.
- coturn writes nothing. Its log goes to `/dev/null`.
- Azure collects no logs from the machine or the network. There's no workspace, no flow
  log, and no diagnostic setting, and a test keeps it that way.

To read the journal:

```sh
az vm run-command invoke -g <name>-vm-rg -n <name>-vm --command-id RunShellScript \
    --scripts "journalctl -u hywt -n 50 --no-pager"
```

## A custom domain

The page can answer on a name of your own, with a free certificate that Azure renews. Set
`custom_domain = "watch.example.org"` in `terraform.tfvars` and deploy. Then, at your DNS
provider:

1. Add the TXT record Azure asks for at the name itself. Get its value with
   `terraform -chdir=infra/azure-vm output -raw domain_token`. Wait for Azure to check it,
   which takes minutes and sometimes an hour.
2. Point the name at the page: a CNAME to `terraform output -raw page_host`, or an A
   record to the Static Web App's stable address where the name can't hold a CNAME.

For a free [Dynu](https://www.dynu.com) name, [dynu.py](dynu.py) does both. Put your Dynu
API key in `infra/azure-vm/dynu.key`, which git ignores, then:

```sh
python infra/azure-vm/dynu.py yourname.mywire.org          # step 1: proves the name is yours
python infra/azure-vm/dynu.py yourname.mywire.org --move   # step 2: once Azure has checked it
```

The first command leaves the name's address alone, so a site already living there keeps
working until the second. The second refuses to run before Azure is ready.

## Blocking an address

Add the address or range to `blocked_addresses` and deploy. The network then refuses it on
every port before it reaches the machine.

The server never logs addresses, so the address has to come from somewhere else, such as
the person it belongs to.
