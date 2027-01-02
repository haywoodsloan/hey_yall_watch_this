#!/usr/bin/env python3
"""Puts the commit checked out here on the site deploy.py made: the server's code, then the page.

GitHub runs it for each commit on main whose tests passed (.github/workflows/deploy.yml). It does
the last steps of deploy.py and no Terraform, so it needs neither Terraform's state nor the right
to change anything in Azure: the machine keeps the settings only Terraform knows (host/setup.sh),
and the rest is asked of Azure. When the Terraform files changed since they were last applied, it
says so and fails once the release is on the site, since only deploy.py can apply them.

Restarting the room server ends every open room. A release that needs it waits until no room is
open, for as long as a job on GitHub may last, and the page waits with it, so the two always go
together. A release that leaves the server alone goes out at once.

On GitHub it signs in to Azure as the identity github.tf makes, without a password: GitHub vouches
for the run (AZURE_CLIENT_ID and AZURE_TENANT_ID name who it is). Anywhere else it uses the
Azure CLI as it is signed in.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path

import deploy
from deploy import HERE, SETUP, Run, Stopped

# How long a release waits for open rooms to end, and how often it looks. A job on GitHub may
# last six hours, and the workflow stops this one a little before.
ROOMS_SECONDS = 5 * 3600
ROOMS_LOOK_SECONDS = 60
# What Azure wants to read in GitHub's word for a run.
AUDIENCE = "api://AzureADTokenExchange"
# What lets a program on GitHub's machine ask for that word.
VOUCHERS = ("ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN")
# The GitHub App that posts feedback, from the repository's secrets; empty until it is set up.
FEEDBACK = ("HYWT_FEEDBACK_APP", "HYWT_FEEDBACK_KEY")


def on_github() -> bool:
    return all(os.environ.get(name) for name in VOUCHERS)


def sign_in(run: Run) -> None:
    """Signs the Azure CLI in with GitHub's word for this run. That word is good for minutes and
    the sign-in for about an hour, so it is done again after each wait."""
    if not on_github():
        return
    url, token = (os.environ[name] for name in VOUCHERS)
    asked = urllib.request.Request(f"{url}&audience={AUDIENCE}")
    asked.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(asked, timeout=30) as answer:
        word = json.load(answer)["value"]
    with tempfile.TemporaryDirectory() as folder:
        # In a file, since the command line is printed.
        path = Path(folder) / "word"
        path.write_text(word, encoding="utf-8")
        run(
            ["az", "login", "--service-principal", "--username", os.environ["AZURE_CLIENT_ID"],
             "--tenant", os.environ["AZURE_TENANT_ID"], "--federated-token", f"@{path}",
             "--output", "none"]
        )  # fmt: skip


def sign_out(run: Run) -> None:
    """Leaves nothing that opens Azure to what runs next: the tool that uploads the page brings
    hundreds of packages, and needs only the page's own token."""
    if not on_github():
        return
    run(["az", "logout"])
    for name in VOUCHERS:
        del os.environ[name]


def terraform_files(folder: Path = HERE) -> str:
    """The Terraform files' digest, as main.tf puts it on the resource group."""
    files = sorted(folder.glob("*.tf"), key=lambda path: path.name)
    text = b"".join(path.read_bytes().replace(b"\r\n", b"\n") for path in files)
    return hashlib.sha256(text).hexdigest()[:12]


def wait_for_rooms(
    server: str,
    waited: float,
    fetch: Callable[[str], tuple[int, bytes]],
    sleep: Callable[[float], None],
) -> float:
    """Waits until the room server says no room is open; returns how long that makes in all."""
    while True:
        if waited >= ROOMS_SECONDS:
            raise Stopped(
                f"This release has to restart the room server, and for {ROOMS_SECONDS // 3600} "
                "hours a room was open or the server did not answer. Run this again later."
            )
        sleep(ROOMS_LOOK_SECONDS)
        waited += ROOMS_LOOK_SECONDS
        status, body = fetch(f"https://{server}/healthz")
        try:
            held = json.loads(body) if status == 200 else {}
            if held["rooms"] == held["signal_sockets"] == held["media_sockets"] == 0:
                return waited
        except (ValueError, KeyError, TypeError):
            pass  # A server that does not answer may hold rooms.


def release(
    name: str,
    run: Run,
    now: datetime.datetime,
    fetch: Callable[[str], tuple[int, bytes]] = deploy.fetch,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """Runs the steps and returns the page's address."""
    group, machine, page_name = f"{name}-vm-rg", f"{name}-vm", f"{name}-page"

    def azure(*words: str, query: str) -> str:
        where = ["--resource-group", group, "--query", query, "--output", "tsv"]
        return run(["az", *words, *where], capture=True)

    deploy.tested(run)
    if warning := deploy.nightly(run, now):
        print(f"::warning::{warning}" if on_github() else warning, flush=True)
    sign_in(run)
    applied = run(
        ["az", "group", "show", "--name", group, "--query", "tags.terraform", "--output", "tsv"],
        capture=True,
    )
    server = azure("network", "public-ip", "show", "--name", f"{name}-ip", query="dnsSettings.fqdn")
    page_host = azure("staticwebapp", "show", "--name", page_name, query="defaultHostname")
    domain = azure("staticwebapp", "show", "--name", page_name, query="customDomains[0]")
    settings = {"HYWT_KEEP_ROOMS": "yes"}
    settings |= {name: os.environ[name].strip() for name in FEEDBACK if os.environ.get(name)}
    tag, setup = deploy.release_tag(run, now), SETUP.read_text(encoding="utf-8")
    script = deploy.host_script(settings, tag, deploy.bundle(), setup)
    waited = 0.0
    while deploy.BUSY in deploy.send_to_machine(script, group, machine, run):
        print("Waiting until no room is open.", flush=True)
        waited = wait_for_rooms(server, waited, fetch, sleep)
        sign_in(run)
    token = azure("staticwebapp", "secrets", "list", "--name", page_name, query="properties.apiKey")
    if on_github():
        print(f"::add-mask::{token}", flush=True)
    sign_out(run)
    with tempfile.TemporaryDirectory() as folder:
        page = Path(folder) / "page"
        deploy.build_page(server, page)
        deploy.upload_page(page, token, run)
        deploy.answers(server, f"https://{page_host}/", page)
    if applied != terraform_files():
        raise Stopped(
            "The release is on the site, but the Terraform files changed since they were last "
            "applied, which only deploy.py does. Run it where Terraform's state is."
        )
    return f"https://{domain or page_host}"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Put this commit's server and page on a site that deploy.py made."
    )
    parser.add_argument("--name", default="hywt", help="Terraform's `name` (default: hywt)")
    args = parser.parse_args(argv)
    missing = [tool for tool in deploy.missing_tools() if tool != "terraform"]
    if missing:
        print(f"Install these first and try again: {', '.join(missing)}.", file=sys.stderr)
        return 2
    try:
        url = release(args.name, deploy.run, datetime.datetime.now(datetime.UTC))
    except subprocess.CalledProcessError as error:
        print(f"Stopped: `{' '.join(error.cmd[:4])} ...` failed.", file=sys.stderr)
        return error.returncode or 1
    except Stopped as stopped:
        print(f"Stopped: {stopped}", file=sys.stderr)
        return 1
    print(f"The site is at {url}")
    if told := os.environ.get("GITHUB_OUTPUT"):
        with open(told, "a", encoding="utf-8") as outputs:
            outputs.write(f"url={url}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
