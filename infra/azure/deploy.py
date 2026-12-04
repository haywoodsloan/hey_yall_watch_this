#!/usr/bin/env python3
"""Deploys Hey Y'all Watch This to Azure Container Apps.

    python infra/azure/deploy.py              # the first deployment, or a new version
    python infra/azure/deploy.py --yes        # the same, without Terraform's questions
    python infra/azure/deploy.py --destroy    # removes everything this made

It needs the Azure CLI, signed in (`az login`), and Terraform on the PATH; Python's standard
library is enough to run it. Three steps, each safe to run again:

1. The first time only, Terraform makes everything but the app (the registry above all), so
   there is somewhere to put the image.
2. The image is built from `server/Dockerfile` and pushed: in Azure by default (`az acr
   build`, nothing needed locally), or with `--builder docker` on this machine.
3. Terraform makes the app, or moves the running one to that image, and the site's address
   is printed.

Settings go to Terraform as usual: a `terraform.tfvars` file in this folder, or `-var` options
after `--` (for example `-- -var location=westeurope`).
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable, Sequence
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DOCKERFILE = "server/Dockerfile"
APP = "azurerm_container_app.site"  # the app's address in main.tf

# Seen on the first deployment: Container Apps could not yet look up a registry made a few
# minutes before, and the app it failed to make stayed in Azure, outside Terraform's state,
# where it blocks the next try.
FIRST_APP_FAILED = """\
The app could not be made. A registry made minutes ago may not have a name Azure can look up
yet, and a failed first try stays behind in Azure where Terraform cannot see it. Remove it,
wait a few minutes, and run this again:
    az containerapp delete --name {app} --resource-group {group} --yes"""

# Runs one command and returns what it printed; raises CalledProcessError when it fails.
Run = Callable[..., str]


def run(command: Sequence[str], cwd: Path = ROOT, capture: bool = False) -> str:
    print("+ " + " ".join(command), flush=True)
    # Windows starts a script such as `az.cmd` only by its whole name, so look the program up.
    program = shutil.which(command[0]) or command[0]
    done = subprocess.run(
        [program, *command[1:]],
        cwd=cwd,
        check=True,
        text=True,
        stdout=subprocess.PIPE if capture else None,
    )
    return (done.stdout or "").strip()


def image_tag(run: Run, now: datetime.datetime) -> str:
    """The commit being deployed, so an image can be traced to its source; a working tree
    with changes not yet committed gets the time too, so each build is its own tag."""
    stamp = now.strftime("%Y%m%d%H%M%S")
    try:
        commit = run(["git", "rev-parse", "--short=12", "HEAD"], capture=True)
        dirty = run(["git", "status", "--porcelain"], capture=True)
    except (OSError, subprocess.CalledProcessError):
        return stamp
    return f"{commit}-{stamp}" if dirty else commit


def terraform(action: str, args: argparse.Namespace, *more: str) -> list[str]:
    command = ["terraform", action, *more, *args.terraform]
    if args.yes:
        command.append("-auto-approve")
    return command


def outputs(run: Run) -> dict[str, str]:
    """What the last apply recorded; nothing before the first one."""
    recorded = run(["terraform", "output", "-json"], cwd=HERE, capture=True)
    return {name: str(entry["value"]) for name, entry in json.loads(recorded or "{}").items()}


def deploy(args: argparse.Namespace, run: Run, now: datetime.datetime) -> str:
    """Runs the three steps and returns the site's address."""
    run(["terraform", "init", "-input=false"], cwd=HERE)
    if args.destroy:
        run(terraform("destroy", args), cwd=HERE)
        return ""
    made = outputs(run)
    if not made.get("registry"):
        # Everything but the app: an empty tag leaves the app out. Only while there is no
        # registry, because once the app runs an empty tag would take the site down.
        run(terraform("apply", args, "-var", "image_tag="), cwd=HERE)
        made = outputs(run)
    registry, repository = made["registry"], made["image_repository"]
    tag = args.tag or image_tag(run, now)
    image = f"{repository}:{tag}"
    if args.builder == "docker":
        server = f"{registry}.azurecr.io"
        run(["az", "acr", "login", "--name", registry])
        run(["docker", "build", "-f", DOCKERFILE, "-t", f"{server}/{image}", "."])
        run(["docker", "push", f"{server}/{image}"])
    else:
        run(["az", "acr", "build", "--registry", registry, "--image", image, "--file",
             DOCKERFILE, "."])  # fmt: skip
    known = APP in run(["terraform", "state", "list"], cwd=HERE, capture=True)
    try:
        run(terraform("apply", args, "-var", f"image_tag={tag}"), cwd=HERE)
    except subprocess.CalledProcessError:
        if not known:
            hint = FIRST_APP_FAILED.format(
                app=made.get("app", "<app>"), group=made.get("resource_group", "<group>")
            )
            print(hint, file=sys.stderr)
        raise
    return outputs(run)["url"]


def parse(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Deploy Hey Y'all Watch This to Azure Container Apps.",
        epilog="Options after -- go to terraform apply, for example: -- -var location=westeurope",
    )
    parser.add_argument("--yes", action="store_true", help="do not ask before applying")
    parser.add_argument("--destroy", action="store_true", help="remove everything deployed")
    parser.add_argument(
        "--builder",
        choices=("acr", "docker"),
        default="acr",
        help="build the image in Azure (default) or with Docker on this machine",
    )
    parser.add_argument("--tag", default="", help="the image tag (default: the git commit)")
    own = list(argv)
    passed: list[str] = []
    if "--" in own:
        split = own.index("--")
        own, passed = own[:split], own[split + 1 :]
    args = parser.parse_args(own)
    args.terraform = passed
    return args


def missing_tools(builder: str, which: Callable[[str], str | None] = shutil.which) -> list[str]:
    tools = ["az", "terraform"] + (["docker"] if builder == "docker" else [])
    return [tool for tool in tools if which(tool) is None]


def main(argv: Sequence[str] | None = None) -> int:
    args = parse(sys.argv[1:] if argv is None else argv)
    missing = missing_tools(args.builder)
    if missing:
        print(f"Install these first and try again: {', '.join(missing)}.", file=sys.stderr)
        return 2
    try:
        if not os.environ.get("ARM_SUBSCRIPTION_ID"):
            # Terraform's Azure provider wants the subscription named; use the one az is on.
            os.environ["ARM_SUBSCRIPTION_ID"] = run(
                ["az", "account", "show", "--query", "id", "--output", "tsv"], capture=True
            )
        url = deploy(args, run, datetime.datetime.now(datetime.UTC))
    except subprocess.CalledProcessError as error:
        print(f"Stopped: `{' '.join(error.cmd)}` failed.", file=sys.stderr)
        return error.returncode or 1
    print("Everything was removed." if args.destroy else f"The site is at {url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
