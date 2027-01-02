#!/usr/bin/env python3
"""Deploys Hey Y'all Watch This to Azure: a virtual machine and a Static Web App.

    python infra/azure-vm/deploy.py              # the first deployment, or a new version
    python infra/azure-vm/deploy.py --yes        # the same, without Terraform's questions
    python infra/azure-vm/deploy.py --untested   # without waiting for the tests on GitHub
    python infra/azure-vm/deploy.py --destroy    # removes everything this made

It needs the Azure CLI, signed in (`az login`), Terraform, and Node.js 18 or newer (for
`npx`, which runs Azure's own tool for uploading the page). Python's standard library is
enough to run it.

Nothing is touched until GitHub says that every test passed for the commit being deployed
(`.github/workflows/tests.yml` runs them on each push): a run still going is waited for, and a
failed one, a commit that was not pushed or a change not committed stops the deployment. The
tests GitHub runs each night (`nightly.yml`) stop nothing: a line says so when the last ones went
wrong, since they may show a problem that is on the site already.

Then four steps, each safe to run again:

1. Terraform makes or updates the machine, its network and the Static Web App.
2. The server's code goes to the machine with its setup script (`host/setup.sh`), through
   Azure's Run Command: no SSH, no registry. The machine installs what it lacks, and
   restarts only what changed.
3. The page (`web/`) is uploaded to the Static Web App, told where its server is.
4. Both are asked whether they answer, and the page's address is printed.

The last three steps are also what release.py does for each commit on main whose tests passed,
from GitHub. A change to the Terraform files or their settings is the one thing that needs this
script, run where Terraform's state is.

Settings go to Terraform as usual: a `terraform.tfvars` file in this folder, or `-var` options
after `--` (for example `-- -var location=westeurope`).
"""

from __future__ import annotations

import argparse
import base64
import datetime
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SETUP = HERE / "host" / "setup.sh"
# Azure's tool for uploading a Static Web App's files, run through npx at this version.
PAGE_TOOL = "@azure/static-web-apps-cli@2.1.0"
# What the setup script prints last when the machine runs the release, and what it prints when it
# was told to keep open rooms (release.py) and one kept it from restarting the room server.
DONE = "HYWT_OK"
BUSY = "HYWT_BUSY"
# The page's files that are compared with what the site serves once they are uploaded.
SERVED_AS_BUILT = (".html", ".js", ".css")
# How long a new machine's certificate may take before the server answers over HTTPS.
ANSWER_SECONDS = 420
# The workflow that runs every test on each push, how long its run is waited for, how long
# GitHub may go without naming a run (a commit just pushed, or no answer), and how often it is
# asked: it answers someone not signed in 60 times an hour.
TESTS = "tests.yml"
TESTS_SECONDS = 1800
TESTS_SILENT_SECONDS = 160
TESTS_LOOK_SECONDS = 40
# The workflow of the nightly tests, and how old its last run may be: GitHub stops a schedule by
# itself after 60 days without a push.
NIGHTLY = "nightly.yml"
NIGHTLY_DAYS = 3

sys.path.insert(0, str(ROOT / "server"))
from hywt.static import CONTENT_TYPES, SECURITY_HEADERS  # noqa: E402

# Runs one command and returns what it printed; raises CalledProcessError when it fails.
Run = Callable[..., str]


class Stopped(Exception):
    """The deployment cannot go on; the text says why."""


def run(
    command: Sequence[str],
    cwd: Path = ROOT,
    capture: bool = False,
    env: dict[str, str] | None = None,
) -> str:
    print("+ " + " ".join(command), flush=True)
    # Windows starts a script such as `az.cmd` only by its whole name, so look the program up.
    program = shutil.which(command[0]) or command[0]
    done = subprocess.run(
        [program, *command[1:]],
        cwd=cwd,
        check=True,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        env=None if env is None else {**os.environ, **env},
    )
    return (done.stdout or "").strip()


def release_tag(run: Run, now: datetime.datetime) -> str:
    """The commit being deployed, so a release can be traced to its source; a working tree
    with changes not yet committed gets the time too, so each build is its own."""
    stamp = now.strftime("%Y%m%d%H%M%S")
    try:
        commit = run(["git", "rev-parse", "--short=12", "HEAD"], capture=True)
        dirty = run(["git", "status", "--porcelain"], capture=True)
    except (OSError, subprocess.CalledProcessError):
        return stamp
    return f"{commit}-{stamp}" if dirty else commit


def bundle(root: Path = ROOT) -> bytes:
    """The server as a .tar.gz: its package and the list of what it needs. The same files
    always make the same bytes, so a release's checksum names its contents."""
    files = [root / "server" / "requirements.txt"]
    files += sorted((root / "server" / "hywt").rglob("*.py"))
    packed = io.BytesIO()
    with (
        gzip.GzipFile(fileobj=packed, mode="wb", mtime=0) as zipped,
        tarfile.open(fileobj=zipped, mode="w", format=tarfile.PAX_FORMAT) as archive,
    ):
        for path in files:
            entry = tarfile.TarInfo(path.relative_to(root).as_posix())
            # As text with Unix line endings, whatever the checkout made of them.
            data = path.read_bytes().replace(b"\r\n", b"\n")
            entry.size = len(data)
            entry.mode = 0o644
            archive.addfile(entry, io.BytesIO(data))
    return packed.getvalue()


def quoted(value: str) -> str:
    return "'" + value.replace("'", "'\\''") + "'"


def host_script(settings: dict[str, str], tag: str, packed: bytes, setup: str) -> str:
    """What the machine runs: the settings, the release, then the setup script itself."""
    place = "/run/hywt-release.b64"
    values = {
        **settings,
        "HYWT_TAG": tag,
        "HYWT_BUNDLE": place,
        "HYWT_BUNDLE_SHA256": hashlib.sha256(packed).hexdigest(),
    }
    lines = ["#!/bin/bash", "set -euo pipefail"]
    lines += [f"export {name}={quoted(value)}" for name, value in sorted(values.items())]
    lines += [f"cat > {place} <<'HYWT_RELEASE'"]
    lines += base64.encodebytes(packed).decode("ascii").split()
    lines += ["HYWT_RELEASE", "set -- install", setup.replace("\r\n", "\n")]
    return "\n".join(lines) + "\n"


def send_to_machine(script: str, group: str, machine: str, run: Run) -> str:
    """Runs `script` on the machine and returns what it printed; stops unless it finished or
    said that an open room keeps the release waiting."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "setup.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        answer = run(
            ["az", "vm", "run-command", "invoke", "--resource-group", group, "--name", machine,
             "--command-id", "RunShellScript", "--scripts", f"@{path}", "--output", "json"],
            capture=True,
        )  # fmt: skip
    try:
        said = "\n".join(entry.get("message", "") for entry in json.loads(answer)["value"])
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise Stopped("Azure's answer from the machine could not be read.") from error
    print(said, flush=True)
    if DONE not in said and BUSY not in said:
        raise Stopped("The machine did not finish setting up; what it said is above.")
    return said


def page_settings() -> dict:
    """The Static Web App's configuration: the headers the room server sends with the page
    when it serves it, so the page is held to the same rules on either host."""
    return {
        "globalHeaders": {"Cache-Control": "no-cache", **dict(SECURITY_HEADERS)},
        "mimeTypes": dict(CONTENT_TYPES),
    }


def build_page(server: str, target: Path, source: Path = ROOT / "web") -> None:
    """Copies the site to `target`, tells it where its server is, and adds the host's
    configuration. The files in `web/` themselves are not changed."""
    shutil.copytree(source, target, dirs_exist_ok=True)
    index = target / "index.html"
    page = index.read_text(encoding="utf-8")
    mark = '<meta charset="utf-8">'
    if mark not in page:
        raise Stopped("web/index.html has no <meta charset> to put the server's address after.")
    named = f'{mark}\n<meta name="hywt-server" content="wss://{server}">'
    index.write_text(page.replace(mark, named, 1), encoding="utf-8", newline="\n")
    settings = json.dumps(page_settings(), indent="\t") + "\n"
    (target / "staticwebapp.config.json").write_text(settings, encoding="utf-8", newline="\n")


def upload_page(folder: Path, token: str, run: Run) -> None:
    # The token goes in the environment, where the command line does not show it. The tool
    # refuses to start from inside the folder it uploads, so it starts from the one above.
    run(
        ["npx", "--yes", PAGE_TOOL, "deploy", str(folder), "--env", "production"],
        cwd=folder.parent,
        env={"SWA_CLI_DEPLOYMENT_TOKEN": token},
    )


def fetch(url: str) -> tuple[int, bytes]:
    asked = urllib.request.Request(url)
    # GitHub's own machines share addresses, and someone not signed in is soon refused there.
    if url.startswith("https://api.github.com/") and (token := os.environ.get("GITHUB_TOKEN")):
        asked.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(asked, timeout=10) as answer:
            return answer.status, answer.read()
    except urllib.error.HTTPError as error:
        return error.code, b""
    except OSError:
        return 0, b""


def answers(
    server: str,
    page: str,
    built: Path,
    fetch: Callable[[str], tuple[int, bytes]] = fetch,
    sleep: Callable[[float], None] = time.sleep,
    patience: float = ANSWER_SECONDS,
) -> None:
    """Waits until the room server answers over HTTPS, and until every page, script, and style
    in the folder `built` is served as it is there: the upload's own word is not enough."""
    waited = 0.0
    while True:
        status, body = fetch(f"https://{server}/healthz")
        if status == 200 and b'"rooms"' in body:
            break
        if waited >= patience:
            raise Stopped(f"https://{server}/healthz does not answer (last status {status}).")
        sleep(10)
        waited += 10
    left = {
        path.relative_to(built).as_posix(): path.read_bytes()
        for path in sorted(built.rglob("*"))
        if path.suffix in SERVED_AS_BUILT
    }
    left[""] = left.pop("index.html")  # Asked for as a visitor does.
    while left := {name: data for name, data in left.items() if fetch(page + name) != (200, data)}:
        if waited >= patience:
            raise Stopped(f"{page} does not serve the new page ({len(left)} files differ).")
        sleep(10)
        waited += 10


def repository(remote: str) -> str:
    """The `owner/name` a GitHub remote's address names; nothing for any other host."""
    found = re.fullmatch(
        r"(?:https://(?:[^@/]+@)?|ssh://git@|git@)github\.com[/:]([\w.-]+/[\w.-]+?)(?:\.git)?/?",
        remote.strip(),
    )
    return found.group(1) if found else ""


def tested(
    run: Run,
    fetch: Callable[[str], tuple[int, bytes]] = fetch,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Returns once every test has passed on GitHub for the commit being deployed, waiting for
    a run that is still going; stops the deployment when they did not, or nothing says so."""
    anyway = "Deploy with --untested to go ahead without the tests."
    try:
        commit = run(["git", "rev-parse", "HEAD"], capture=True)
        dirty = run(["git", "status", "--porcelain"], capture=True)
        place = repository(run(["git", "remote", "get-url", "origin"], capture=True))
    except (OSError, subprocess.CalledProcessError):
        commit = dirty = place = ""
    if not commit or not place:
        raise Stopped(f"This is not a clone of a GitHub repository whose tests ran. {anyway}")
    if dirty:
        raise Stopped(f"Some changes are not committed, so no test has seen them. {anyway}")
    asked = f"https://api.github.com/repos/{place}/actions/workflows/{TESTS}/runs?head_sha={commit}"
    waited = silent = 0.0
    told = False
    while True:
        status, body = fetch(asked)
        try:
            found = json.loads(body)["workflow_runs"] if status == 200 else []
            # A pull request's run tests its merge, not the commit itself.
            runs = [each for each in found if each["event"] != "pull_request"]
            over = [each for each in runs if each["status"] == "completed"]
            passed = any(each["conclusion"] == "success" for each in over)
            page = runs[0]["html_url"] if runs else ""
        except (ValueError, KeyError, TypeError) as error:
            raise Stopped(f"GitHub's answer about the tests could not be read. {anyway}") from error
        if passed:
            print(f"Every test passed for {commit[:12]}.", flush=True)
            return
        if runs and len(over) == len(runs):
            raise Stopped(f"The tests did not pass for {commit[:12]}: {page} . {anyway}")
        silent = 0.0 if runs else silent
        if silent >= TESTS_SILENT_SECONDS:
            if status == 200:
                raise Stopped(f"GitHub ran no tests for {commit[:12]}. Is it pushed? {anyway}")
            raise Stopped(f"GitHub does not say whether the tests passed ({status}). {anyway}")
        if waited >= TESTS_SECONDS:
            raise Stopped(f"The tests are still running for {commit[:12]}: {page} . {anyway}")
        if runs and not told:
            print(f"Waiting for the tests of {commit[:12]}: {page}", flush=True)
            told = True
        sleep(TESTS_LOOK_SECONDS)
        waited += TESTS_LOOK_SECONDS
        silent += TESTS_LOOK_SECONDS


def nightly(
    run: Run, now: datetime.datetime, fetch: Callable[[str], tuple[int, bytes]] = fetch
) -> str:
    """What to say about the last nightly tests: nothing when they went well, or when
    GitHub does not say."""
    try:
        place = repository(run(["git", "remote", "get-url", "origin"], capture=True))
        status, body = fetch(
            f"https://api.github.com/repos/{place}/actions/workflows/{NIGHTLY}/runs"
            "?branch=main&status=completed&per_page=1"
        )
        last = json.loads(body)["workflow_runs"][0] if status == 200 else None
        if not last:
            return ""
        page, ended = last["html_url"], datetime.datetime.fromisoformat(last["updated_at"])
        if last["conclusion"] != "success":
            return f"Look at this: the last nightly tests did not pass: {page}"
        if now - ended > datetime.timedelta(days=NIGHTLY_DAYS):
            return f"Look at this: no nightly tests since {ended:%B %d}: {page}"
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, IndexError, TypeError):
        pass
    return ""


def terraform(action: str, args: argparse.Namespace, *more: str) -> list[str]:
    command = ["terraform", action, *more, *args.terraform]
    if args.yes:
        command.append("-auto-approve")
    return command


def outputs(run: Run) -> dict:
    """What the last apply recorded; nothing before the first one."""
    recorded = run(["terraform", "output", "-json"], cwd=HERE, capture=True)
    return {name: entry["value"] for name, entry in json.loads(recorded or "{}").items()}


def deploy(args: argparse.Namespace, run: Run, now: datetime.datetime) -> str:
    """Runs the steps and returns the page's address."""
    if not args.destroy and not args.untested:
        tested(run)
        if warning := nightly(run, now):
            print(warning, flush=True)
    run(["terraform", "init", "-input=false"], cwd=HERE)
    if args.destroy:
        run(terraform("destroy", args), cwd=HERE)
        return ""
    run(terraform("apply", args), cwd=HERE)
    made = outputs(run)
    tag = args.tag or release_tag(run, now)
    script = host_script(made["host_settings"], tag, bundle(), SETUP.read_text(encoding="utf-8"))
    send_to_machine(script, made["resource_group"], made["vm"], run)
    with tempfile.TemporaryDirectory() as folder:
        page = Path(folder) / "page"
        build_page(made["server_host"], page)
        upload_page(page, made["page_token"], run)
        # The Azure address always serves the page; a domain's own address may not be moved yet.
        answers(made["server_host"], f"https://{made['page_host']}/", page)
    return made["url"]


def parse(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Deploy Hey Y'all Watch This to an Azure virtual machine and Static Web App.",
        epilog="Options after -- go to terraform apply, for example: -- -var location=westeurope",
    )
    parser.add_argument("--yes", action="store_true", help="do not ask before applying")
    parser.add_argument(
        "--untested", action="store_true", help="do not ask GitHub whether the tests passed"
    )
    parser.add_argument("--destroy", action="store_true", help="remove everything deployed")
    parser.add_argument("--tag", default="", help="the release's name (default: the git commit)")
    own = list(argv)
    passed: list[str] = []
    if "--" in own:
        split = own.index("--")
        own, passed = own[:split], own[split + 1 :]
    args = parser.parse_args(own)
    args.terraform = passed
    return args


def missing_tools(which: Callable[[str], str | None] = shutil.which) -> list[str]:
    return [tool for tool in ("az", "terraform", "npx") if which(tool) is None]


def main(argv: Sequence[str] | None = None) -> int:
    args = parse(sys.argv[1:] if argv is None else argv)
    missing = missing_tools()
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
        print(f"Stopped: `{' '.join(error.cmd[:6])} ...` failed.", file=sys.stderr)
        return error.returncode or 1
    except Stopped as stopped:
        print(f"Stopped: {stopped}", file=sys.stderr)
        return 1
    print("Everything was removed." if args.destroy else f"The site is at {url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
