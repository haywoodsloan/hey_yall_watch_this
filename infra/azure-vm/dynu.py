#!/usr/bin/env python3
"""Gives the page a free Dynu name, in two steps.

    python infra/azure-vm/dynu.py watchthis.mywire.org           # 1. prove the name is yours
    python infra/azure-vm/dynu.py watchthis.mywire.org --move    # 2. move the name to the page

Dynu (dynu.com) gives out names under domains such as mywire.org. Set `custom_domain` in
terraform.tfvars and deploy first; Azure then waits for proof that the name is yours. Step 1
makes the name in your Dynu account if it is not there yet (pointing where it already
points, or at the page if it is new) and the TXT record that is the proof. Azure checks it
and issues the name's certificate, which takes some minutes. Step 2 points the name at the
page, and refuses until Azure says the name is ready, so a name that is in use somewhere
else keeps working until the moment it moves. Both steps are safe to run again.

It needs a Dynu API key (dynu.com: Control Panel, API Credentials). Save it as the only
line of a file named `dynu.key` beside this script, which git ignores, or run the script in
a terminal with no such file and type the key when asked. It is sent to Dynu and nowhere
else, and is never printed. It also needs the Azure CLI, signed in. Python's standard
library is enough to run it.
"""

from __future__ import annotations

import getpass
import json
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = "https://api.dynu.com/v2"
KEY_FILE = HERE / "dynu.key"  # named in .gitignore
TIMEOUT = 60  # seconds for one answer from Dynu, Terraform or the Azure CLI
TTL = 120  # seconds a resolver may remember a record; short, so a move is seen soon
NAME = re.compile(r"^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$")
# What a name's own entry holds that an update has to send back as it was.
KEPT = ("name", "group", "ttl", "ipv4WildcardAlias", "ipv6WildcardAlias", "allowZoneTransfer")

# Asks Dynu one thing, `call(method, path, body=None)`, and returns its answer.
Call = Callable[..., dict]


class Refused(Exception):
    """Dynu did not do what was asked; the text says why, in its words where it gave any."""


def caller(key: str, send: Callable[..., object] = urllib.request.urlopen) -> Call:
    def call(method: str, path: str, body: dict | None = None) -> dict:
        request = urllib.request.Request(
            API + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"API-Key": key, "Accept": "application/json"},
        )
        if body is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with send(request, timeout=TIMEOUT) as answer:
                text = answer.read()
        except urllib.error.HTTPError as error:
            text = error.read()
        except OSError as error:
            raise Refused(f"Dynu could not be reached ({type(error).__name__}).") from error
        try:
            reply = json.loads(text or b"{}")
        except ValueError as error:
            raise Refused("Dynu's answer was not JSON.") from error
        problem = reply.get("exception", reply)
        if problem.get("statusCode", 200) != 200:
            raise Refused(
                f"Dynu said no to {method} {path}: {problem.get('type', 'error')}, "
                f"{problem.get('message', 'no reason given')}"
            )
        return reply

    return call


def find(call: Call, name: str) -> dict | None:
    """The account's own entry for `name`, if the account has it."""
    for domain in call("GET", "/dns").get("domains", []):
        if domain.get("name") == name:
            return domain
    return None


def saved_key(
    path: Path = KEY_FILE,
    ask: Callable[[str], str] = getpass.getpass,
    at_a_terminal: Callable[[], bool] = lambda: sys.stdin.isatty(),
) -> str:
    """The Dynu API key: the first line of the key file, or typed unseen when there is no
    file and someone is there to ask. Empty when there is neither."""
    try:
        lines = path.read_text(encoding="utf-8-sig").split()
    except FileNotFoundError:
        return ask("Dynu API key (it will not show): ").strip() if at_a_terminal() else ""
    return lines[0] if lines else ""


def prove(name: str, proof: str, address: str, call: Call) -> list[str]:
    """Makes `name` carry `proof` in a TXT record of its own; returns what had to change. A
    name the account does not have yet is made, pointing at `address`."""
    changed = []
    domain = find(call, name)
    if domain is None:
        call("POST", "/dns", {"name": name, "ttl": TTL, "ipv4Address": address, "ipv4": True,
                              "ipv6": False})  # fmt: skip
        domain = find(call, name)
        if domain is None:
            raise Refused(f"Dynu took {name} but does not list it in this account.")
        changed.append(f"Made {name}, pointing at {address}.")
    records = call("GET", f"/dns/{domain['id']}/record").get("dnsRecords", [])
    record = {"nodeName": "", "recordType": "TXT", "ttl": TTL, "state": True, "group": "",
              "textData": proof}  # fmt: skip
    held = [
        entry for entry in records if entry.get("recordType") == "TXT" and not entry.get("nodeName")
    ]
    if any(entry.get("textData") == proof and entry.get("state") for entry in held):
        return changed
    call("POST", f"/dns/{domain['id']}/record", record)
    changed.append(f"Made the TXT record on {name} that shows Azure the name is yours.")
    return changed


def move(name: str, address: str, call: Call) -> list[str]:
    """Points `name` at `address`; returns what had to change."""
    domain = find(call, name)
    if domain is None:
        raise Refused(f"This Dynu account has no {name}. Run this without --move first.")
    wanted = {"ipv4Address": address, "ipv4": True, "ipv6": False}
    if all(domain.get(field) == value for field, value in wanted.items()):
        return []
    # The page has no IPv6 address, so an old one would send some visitors elsewhere.
    kept = {field: domain[field] for field in KEPT if field in domain}
    call("POST", f"/dns/{domain['id']}", {**kept, **wanted})
    return [f"Pointed {name} at {address}."]


def tool(command: Sequence[str]) -> str:
    program = shutil.which(command[0]) or command[0]
    done = subprocess.run(
        [program, *command[1:]], cwd=HERE, check=True, text=True, stdout=subprocess.PIPE,
        timeout=TIMEOUT,
    )  # fmt: skip
    return done.stdout.strip()


def deployed(run: Callable[[Sequence[str]], str] = tool) -> dict[str, str]:
    """What Azure holds for the page: its proof value, its address, and whether the name is
    ready there."""
    recorded = json.loads(run(["terraform", "output", "-json"]) or "{}")
    made = {name: entry["value"] for name, entry in recorded.items()}
    if not made.get("page_id"):
        return {}
    page = json.loads(run(["az", "resource", "show", "--ids", made["page_id"], "--output", "json"]))
    names = json.loads(
        run(["az", "staticwebapp", "hostname", "list", "--name", page["name"],
             "--resource-group", made["resource_group"], "--output", "json"])
    )  # fmt: skip
    return {
        "proof": str(made.get("domain_token") or ""),
        "address": str(page.get("properties", {}).get("stableInboundIP") or ""),
        "ready": ",".join(
            str(entry.get("domainName") or entry.get("name"))
            for entry in names
            if entry.get("status") == "Ready"
        ),
    }


def main(
    argv: Sequence[str] | None = None,
    azure: Callable[[], dict[str, str]] = deployed,
    connect: Callable[[str], Call] = caller,
    secret: Callable[[], str] = saved_key,
) -> int:
    given = sys.argv[1:] if argv is None else list(argv)
    moving = "--move" in given
    names = [word for word in given if word != "--move"]
    if len(names) != 1 or not NAME.match(names[0]):
        print("Give one name in lower case, such as watchthis.mywire.org.", file=sys.stderr)
        return 2
    name = names[0]
    try:
        made = azure()
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        print("Azure could not be asked. Are Terraform and the Azure CLI set up?", file=sys.stderr)
        return 1
    ready = name in made.get("ready", "").split(",")
    # Azure forgets the proof value once it has checked the name, so a move goes without it.
    if not made.get("address") or not (made.get("proof") or (moving and ready)):
        print(
            f'Set custom_domain = "{name}" in terraform.tfvars and deploy first: '
            "`python infra/azure-vm/deploy.py`.",
            file=sys.stderr,
        )
        return 1
    if moving and not ready:
        print(
            f"Azure has not finished checking {name} yet, so it stays where it is. "
            "Try again in a few minutes.",
            file=sys.stderr,
        )
        return 3
    try:
        key = secret()
    except OSError:
        print(f"{KEY_FILE.name} could not be read.", file=sys.stderr)
        return 1
    if not key:
        print(
            f"Save your Dynu API key as the only line of {KEY_FILE.name} beside this script "
            "(git ignores it), or run this in a terminal to be asked for it.",
            file=sys.stderr,
        )
        return 2
    try:
        call = connect(key)
        if moving:
            changed = move(name, made["address"], call)
        else:
            changed = prove(name, made["proof"], made["address"], call)
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 1
    for line in changed or [f"{name} is already as it should be: nothing to change."]:
        print(line)
    if not moving:
        print(f"When Azure has checked the name, run this again with --move to point {name} here.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
