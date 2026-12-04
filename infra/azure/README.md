# Hosting on Azure

One Azure Container App serves everything from a single address: the site's files, the
signaling WebSocket and the media relay. [Why Azure](../../docs/architecture.md#hosting).

## What gets made

| Resource | Why |
| --- | --- |
| Resource group `<name>-rg` | Holds the rest; deleting it removes the site. |
| Container registry (Basic) | Stores the site's image. |
| Managed identity with `AcrPull` | Lets the app pull that image without a password. |
| Log Analytics workspace | The app's logs, kept 30 days, at most 0.15 GB a day. |
| Budget `<name>-monthly` | Emails the resource group's owners as its cost nears $50 a month. |
| Container Apps environment | The consumption-plan environment the app runs in. |
| Container app `<name>` | The site: 0.5 vCPU, 1 GiB, HTTPS ingress to port 8080. |

The app runs **exactly one replica, always on**. Rooms live in the server's memory, so a
second replica would split a room's people between two servers, and scaling to zero would
end rooms whose only activity is WebSockets held open.

## What it costs, and what holds that down

Check the Azure pricing calculator for your region; these are the parts.

- **The container and the registry** cost about the same every month: one always-on
  container (`cpu`, `memory`) and a Basic registry.
- **Outbound data** is billed per GB (about $0.09 in East US 2 in late 2026) and is the part
  that grows with use. Streams between browsers never touch the server. A stream the server
  relays, for someone who cannot connect directly, is sent from it once per relayed viewer:
  about 0.6 GB an hour for the small picture and 2.8 GB an hour for 1080p60.
- **Logs** are free up to 5 GB a month.

So the relay is held back by default, and each limit is a setting in
[variables.tf](variables.tf):

| Setting | Default | What it does |
| --- | --- | --- |
| `relay_full_quality` | `false` | The relay sends only the small picture (up to 960x540 at 30 frames a second). Direct viewers still get full quality. |
| `relay_daily_gb` | `5` | The most the relay sends in one UTC day, about 8 hours of one relayed viewer. Past it, relayed viewers see "Relay limit reached" until the next day. At most about $13 a month. `0` removes the limit. |
| `log_daily_gb` | `0.15` | The most log data taken in a day, which keeps a month inside the free 5 GB. |
| `budget` | `50` | A monthly amount for this resource group. Its owners get an email at 50, 80 and 100 percent, and when the month is forecast to pass it. `0` leaves it out. |
| `budget_emails` | none | Other addresses for those emails. |

The budget only warns: Azure does not stop anything when it is passed. The daily relay
allowance is the one limit that acts by itself. It is counted in the server's memory, so a
restart or a new deployment starts the day's count again. The site's address followed by
`/healthz` shows today's count (`media_bytes_sent_today`) and whether the allowance is used
up (`media_spent`).

## Deploy

You need the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), signed in
with `az login`, and [Terraform](https://developer.hashicorp.com/terraform/install) 1.6 or
newer.

```sh
python infra/azure/deploy.py
```

It makes the registry, builds the image in Azure from `server/Dockerfile` (so Docker is not
needed locally), then makes the app and prints its address. Terraform shows its plan and
asks before each change; `--yes` skips the questions. Run the same command again to ship a
new version: the image is tagged with the git commit and the running app moves to it, with
no step that removes the app first.

| Option | What it does |
| --- | --- |
| `--yes` | Apply without asking. |
| `--builder docker` | Build and push with Docker on this machine instead of in Azure. |
| `--tag v1` | Name the image tag yourself. |
| `--destroy` | Remove everything. |
| `-- -var name=value` | Pass settings to Terraform. |

Settings (see [variables.tf](variables.tf)) can also go in a `terraform.tfvars` file in this
folder, which git ignores:

```hcl
name     = "hywt"          # names the resources and the app's address
location = "eastus2"       # a region near the people who will use it
```

A new deployment replaces the running container, which ends the rooms that are open:
everyone lands back on the front page and can create a room again.

Terraform's state stays in this folder (`terraform.tfstate`, ignored by git). Keep it, or
move it to a [remote backend](https://developer.hashicorp.com/terraform/language/backend/azurerm)
if more than one person deploys.

`.terraform.lock.hcl` pins the provider versions and their checksums for Windows, Linux and
macOS, so every deployment uses the same ones. To move to newer providers, run
`terraform init -upgrade`, then `terraform providers lock -platform=windows_amd64
-platform=linux_amd64 -platform=darwin_arm64 -platform=darwin_amd64`, and commit the file.

## If the first deployment stops while making the app

A registry's name can take several minutes to reach Container Apps. On the first deployment
the app was asked for about four minutes after the registry was made and Azure answered
`failed to resolve registry ... no such host`. The attempt also leaves an app in a `Failed`
state that Terraform does not know about, so the next run stops on "already exists". The
script prints the command that clears it:

```sh
az containerapp delete --name hywt --resource-group hywt-rg --yes
```

Wait a few minutes and run the script again. Later deployments are not affected.

## A custom domain

Add the domain to the container app in the Azure portal (Custom domains, with a free
managed certificate), then tell the server to accept pages from it:

```sh
python infra/azure/deploy.py -- -var 'extra_origins=["https://watch.example.com"]'
```

## Hosting the page somewhere else

The page can be served from any static host, GitHub Pages included, as long as the server
runs somewhere: add `<meta name="hywt-server" content="wss://your-app-address">` to
`web/index.html` and list the page's origin in `extra_origins`. Serving both from the
container, as above, needs neither step.
