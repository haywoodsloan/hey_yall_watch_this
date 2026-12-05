#!/usr/bin/env python3
"""Points a free Dynu name at the site, ready to be its `custom_domain`.

    python infra/azure/dynu.py watchthis.mywire.org

Dynu (dynu.com) gives out names under domains such as mywire.org. This makes the name in
your Dynu account if it is not there yet, and the two records Azure looks up before it
takes a custom domain: the name's address, and a TXT record showing the name is yours. Both
values come from the last deployment (`terraform output`), so deploy the site first. It is
safe to run again: it changes only what differs, such as the address after the site was
removed and deployed anew.

It needs a Dynu API key (dynu.com: Control Panel, API Credentials). Save it as the only
line of a file named `dynu.key` beside this script, which git ignores, or run the script in
a terminal with no such file and type the key when asked. It is sent to Dynu and nowhere
else, and is never printed. Python's standard library is enough to run it.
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
TIMEOUT = 30  # seconds for one answer from Dynu, and for Terraform to read its outputs
TTL = 120  # seconds a resolver may remember a record; short, so a new address is seen soon
PROOF_NODE = "asuid"  # Azure looks for its proof of ownership at asuid.<name>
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


def point(name: str, address: str, proof: str, call: Call) -> list[str]:
    """Makes `name` resolve to `address` and carry `proof`; returns what had to change."""
    changed = []
    domain = find(call, name)
    wanted = {"ipv4Address": address, "ipv4": True, "ipv6": False}
    if domain is None:
        call("POST", "/dns", {"name": name, "ttl": TTL, **wanted})
        domain = find(call, name)
        if domain is None:
            raise Refused(f"Dynu took {name} but does not list it in this account.")
        changed.append(f"Made {name}, pointing at {address}.")
    elif any(domain.get(field) != value for field, value in wanted.items()):
        # The site has no IPv6 address, so an old one would send some visitors elsewhere.
        kept = {field: domain[field] for field in KEPT if field in domain}
        call("POST", f"/dns/{domain['id']}", {**kept, **wanted})
        changed.append(f"Pointed {name} at {address}.")

    records = call("GET", f"/dns/{domain['id']}/record").get("dnsRecords", [])
    record = {
        "nodeName": PROOF_NODE,
        "recordType": "TXT",
        "ttl": TTL,
        "state": True,
        "group": "",
        "textData": proof,
    }
    held = [
        entry
        for entry in records
        if entry.get("recordType") == "TXT" and entry.get("nodeName") == PROOF_NODE
    ]
    if not held:
        call("POST", f"/dns/{domain['id']}/record", record)
        changed.append(f"Made the TXT record {PROOF_NODE}.{name}.")
    elif held[0].get("textData") != proof or not held[0].get("state"):
        call("POST", f"/dns/{domain['id']}/record/{held[0]['id']}", record)
        changed.append(f"Corrected the TXT record {PROOF_NODE}.{name}.")
    return changed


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


def deployed() -> dict[str, str]:
    """What the last deployment recorded: the site's address and Azure's proof value."""
    program = shutil.which("terraform") or "terraform"
    recorded = subprocess.run(
        [program, "output", "-json"],
        cwd=HERE,
        check=True,
        text=True,
        stdout=subprocess.PIPE,
        timeout=TIMEOUT,
    ).stdout
    return {name: str(entry["value"]) for name, entry in json.loads(recorded or "{}").items()}


def main(
    argv: Sequence[str] | None = None,
    outputs: Callable[[], dict[str, str]] = deployed,
    connect: Callable[[str], Call] = caller,
    secret: Callable[[], str] = saved_key,
) -> int:
    names = sys.argv[1:] if argv is None else list(argv)
    if len(names) != 1 or not NAME.match(names[0]):
        print("Give one name in lower case, such as watchthis.mywire.org.", file=sys.stderr)
        return 2
    try:
        made = outputs()
    except (OSError, subprocess.SubprocessError, ValueError):
        print("Terraform's outputs could not be read. Is Terraform installed?", file=sys.stderr)
        return 1
    address, proof = made.get("ingress_ip"), made.get("domain_verification_id")
    if not address or not proof:
        print("Deploy the site first: `python infra/azure/deploy.py`.", file=sys.stderr)
        return 1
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
        changed = point(names[0], address, proof, connect(key))
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 1
    for line in changed or [f"{names[0]} already points at the site: nothing to change."]:
        print(line)
    print(f'Now set custom_domain = "{names[0]}" in terraform.tfvars and deploy.')
    return 0


if __name__ == "__main__":
    sys.exit(main())
