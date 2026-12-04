# Hosting on Azure

One Azure Container App serves everything from a single address: the site's files, the
signaling WebSocket and the media relay. [Why Azure](../../docs/architecture.md#hosting).

## What gets made

| Resource | Why |
| --- | --- |
| Resource group `<name>-rg` | Holds the rest; deleting it removes the site. |
| Container registry (Basic) | Stores the site's image. |
| Managed identity with `AcrPull` | Lets the app pull that image without a password. |
| Log Analytics workspace | The app's logs, kept 30 days. |
| Container Apps environment | The consumption-plan environment the app runs in. |
| Container app `<name>` | The site: 0.5 vCPU, 1 GiB, HTTPS ingress to port 8080. |

The app runs **exactly one replica, always on**. Rooms live in the server's memory, so a
second replica would split a room's people between two servers, and scaling to zero would
end rooms whose only activity is WebSockets held open. That makes the cost a small always-on
container plus the Basic registry; check the Azure pricing calculator for your region.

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
