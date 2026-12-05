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
| Managed certificate | Only with [a custom domain](#a-custom-domain): free, renewed by Azure. |

The app runs **exactly one replica, always on**. Rooms live in the server's memory, so a
second replica would split a room's people between two servers, and scaling to zero would
end rooms whose only activity is WebSockets held open.

## What it costs

Check the Azure pricing calculator for your region; these are the parts.

- **The container and the registry** cost about the same every month: one always-on
  container (`cpu`, `memory`) and a Basic registry.
- **Outbound data** is billed per GB (about $0.09 in East US 2 in late 2026) and is the part
  that grows with use. Streams between browsers never touch the server. A stream the server
  relays, for someone who cannot connect directly, is sent from it once per relayed viewer:
  about 2.8 GB an hour at 1080p60.
- **Logs** are free up to 5 GB a month, and the workspace takes no more than that.

These settings in [variables.tf](variables.tf) hold the cost down and watch it:

| Setting | Default | What it does |
| --- | --- | --- |
| `relay_gb_per_person_day` | `5` | The stream data the relay sends one address in a day. Three days' worth is saved up, so one sitting can run about five hours at 1080p60. Past it that address is not relayed until some is back; direct viewers are never limited. `0` removes the limit. |
| `relay_gb_per_day` | `0` (off) | The same for everyone together, with six days saved up: a hard ceiling on what many addresses can draw. |
| `budget` | `50` | A monthly amount for this resource group. Its owners get an email at 50, 80 and 100 percent, and when the month is forecast to pass it. `0` leaves it out. |
| `budget_emails` | none | Other addresses for those emails. |
| `log_daily_gb` | `0.15` | The most log data taken in a day, which keeps a month inside the free 5 GB. |
| `blocked_addresses` | none | IPv4 ranges the ingress refuses outright ([shutting someone out](#shutting-someone-out)). |

The server also holds every address to allowances of requests, page files, signaling, rooms
and sockets, which are not settings
([the list](../../docs/architecture.md#holding-one-visitor-back)). One address spending all
of them around the clock for a month draws about 240 GB, some $21. Nothing but
`relay_gb_per_day` bounds what many addresses together can cost, and the budget only warns:
Azure does not stop anything when it is passed.

The app is told it sits behind one proxy (`HYWT_PROXY_HOPS=1`): Container Apps' ingress
appends each visitor's address to `X-Forwarded-For`, and that is how the server tells
visitors apart. `/healthz` on the site's address shows `visitors` (addresses connected now)
and a `refused_...` count for each limit.

## What is logged

The workspace gets what the server prints and Azure's own notices about the app. The server
[logs no address, name, room code, password or stream](../../docs/architecture.md#privacy):
its lines are fixed sentences with counts, and errors name only their type and place in the
code.

Container Apps can also record every request with its visitor's address, in a table named
`ContainerAppHTTPLogs`. That happens only if the environment's logs are switched to Azure
Monitor and a diagnostic setting asks for it. Nothing here does, and it should stay that way
unless you decide to keep that record.

## Shutting someone out

The limits keep one address from running up the bill, not from being a nuisance. If one keeps
hammering the site, the ingress can refuse it before it reaches the server. List it in
`terraform.tfvars` (IPv4 only, a single address as `/32`; this one is a placeholder) and
deploy:

```hcl
blocked_addresses = ["203.0.113.9/32"]
```

To do it at once, without the restart a deployment brings, set the same rule by hand. A
later deployment keeps only what `blocked_addresses` lists:

```sh
az containerapp ingress access-restriction set --name hywt --resource-group hywt-rg \
  --rule-name blocked-0 --action Deny --ip-address 203.0.113.9/32
```

The server cannot tell you which address that is, by design, and Azure's metrics do not
split requests by visitor. Finding it means turning on the request record described above
for a while.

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

The site can answer on a name of your own as well as its Azure address, over HTTPS with a
free certificate that Azure issues and renews. Deploy the site once first, then:

1. **Point the name at the site.** Azure looks up two DNS records before it takes a name.
   Both values come from `terraform output` in this folder:

   | Record | Name | Value |
   | --- | --- | --- |
   | A | `watch.example.com` | `ingress_ip` |
   | TXT | `asuid.watch.example.com` | `domain_verification_id` |

   For a free name from [Dynu](https://www.dynu.com), such as `watchthis.mywire.org`, a
   script makes the name and both records, and changes only what differs if run again:

   ```sh
   python infra/azure/dynu.py watchthis.mywire.org
   ```

   It needs an API key from Dynu's control panel. Run in a terminal, it asks for the key
   without showing it and keeps it nowhere. To have it not ask, save the key as the only
   line of a file named `dynu.key` in this folder, which git ignores.

2. **Name it** in `terraform.tfvars`:

   ```hcl
   custom_domain = "watchthis.mywire.org"
   ```

3. **Deploy.** `python infra/azure/deploy.py` adds the name to the app, has Azure issue its
   certificate, binds the two, and tells the server to accept pages from the new address.
   The certificate took about five minutes the first time. The script then prints the new
   address. The Azure address keeps working.

The certificate is renewed by Azure for as long as the A record points at the site. That
address belongs to the Container Apps environment and stays the same across deployments; it
changes only if the site is removed and made again, and then step 1 has to be repeated.

To give the name up, take the line out of `terraform.tfvars` and deploy. Terraform unbinds
the certificate first, because Azure will not delete one that is in use.

## Hosting the page somewhere else

The page can be served from any static host, GitHub Pages included, as long as the server
runs somewhere: add `<meta name="hywt-server" content="wss://your-app-address">` to
`web/index.html` and list the page's origin in `extra_origins`. Serving both from the
container, as above, needs neither step.
