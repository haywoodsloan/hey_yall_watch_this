"""The virtual machine deployment: its script's steps with every command recorded instead of
run, what the machine's setup script generates, and what the Terraform does not do."""

from __future__ import annotations

import argparse
import base64
import datetime
import gzip
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest
from hywt.config import DEFAULTS, from_environment
from hywt.limits import Policy, relay_policy
from hywt.spent import Spent
from hywt.static import SECURITY_HEADERS
from hywt.visitors import mark

FOLDER = Path(__file__).resolve().parents[1] / "azure-vm"
SETUP = FOLDER / "host" / "setup.sh"


def load(name: str):
    spec = importlib.util.spec_from_file_location(f"hywt_vm_{name}", FOLDER / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


deploy = load("deploy")
# The check itself, for its own tests: the others deploy as if the tests had passed.
ask_github = deploy.tested
nightly = deploy.nightly
dynu = load("dynu")

NOW = datetime.datetime(2026, 12, 5, 6, 7, 8, tzinfo=datetime.UTC)
SETTINGS = {
    "HYWT_HOST": "hywt-abc123.eastus2.cloudapp.azure.com",
    "HYWT_ORIGINS": "https://a.example",
}
OUTPUTS = {
    "url": "https://watch.example.org",
    "page_host": "calm-sea-1.azurestaticapps.net",
    "page_token": "page-token-do-not-print",
    "server_host": SETTINGS["HYWT_HOST"],
    "resource_group": "hywt-vm-rg",
    "vm": "hywt-vm",
    "host_settings": SETTINGS,
}


class Recorder:
    """Stands in for `run`: remembers each command and answers the ones that are read."""

    def __init__(self, machine_says: str = "HYWT_OK tag=abc room_server_restarted=yes") -> None:
        self.commands: list[list[str]] = []
        self.environments: list[dict[str, str]] = []
        self.sent = ""
        self.page: dict[str, str] = {}
        self.machine_says = machine_says

    def __call__(self, command, cwd=None, capture=False, env=None) -> str:
        command = list(command)
        self.commands.append(command)
        self.environments.append(env or {})
        if command[:2] == ["git", "rev-parse"]:
            return "0123456789ab"
        if command[:2] == ["terraform", "output"]:
            return json.dumps({name: {"value": value} for name, value in OUTPUTS.items()})
        if command[:3] == ["az", "vm", "run-command"]:
            path = next(word for word in command if word.startswith("@"))[1:]
            self.sent = Path(path).read_bytes().decode()
            return json.dumps({"value": [{"message": self.machine_says}]})
        if command[0] == "npx":
            folder = Path(command[command.index("deploy") + 1])
            self.uploaded = (folder, Path(cwd))
            self.page = {
                path.relative_to(folder).as_posix(): path.read_text("utf-8")
                for path in folder.rglob("*")
                if path.suffix in (".html", ".json")
            }
        return ""

    def started(self) -> list[str]:
        return [" ".join(command[:3]) for command in self.commands]


def arguments(*words: str) -> argparse.Namespace:
    return deploy.parse(list(words))


@pytest.fixture(autouse=True)
def passed(monkeypatch) -> list[str]:
    """Stands in for asking GitHub about the tests, and remembers each time it was asked."""
    asked: list[str] = []
    monkeypatch.setattr(deploy, "tested", lambda run: asked.append("asked"))
    monkeypatch.setattr(deploy, "nightly", lambda run, now: "")
    return asked


@pytest.fixture
def answering(monkeypatch):
    monkeypatch.setattr(deploy, "answers", lambda server, page, built: None)


def unpacked(packed: bytes) -> dict[str, bytes]:
    with tarfile.open(fileobj=io.BytesIO(gzip.decompress(packed))) as archive:
        return {entry.name: archive.extractfile(entry).read() for entry in archive}


def test_a_deployment_makes_the_machine_sets_it_up_then_uploads_the_page(answering) -> None:
    run = Recorder()
    assert deploy.deploy(arguments("--yes"), run, NOW) == "https://watch.example.org"
    assert run.started() == [
        "terraform init -input=false",
        "terraform apply -auto-approve",
        "terraform output -json",
        "git rev-parse --short=12",
        "git status --porcelain",
        "az vm run-command",
        f"npx --yes {deploy.PAGE_TOOL}",
    ]
    machine = run.commands[5]
    assert machine[machine.index("--resource-group") + 1] == "hywt-vm-rg"
    assert machine[machine.index("--name") + 1] == "hywt-vm"
    # The page's upload token is in the environment, never on a command line.
    assert run.environments[6] == {"SWA_CLI_DEPLOYMENT_TOKEN": "page-token-do-not-print"}
    assert "page-token-do-not-print" not in json.dumps(run.commands)
    assert run.commands[6][-2:] == ["--env", "production"]


def test_the_page_is_uploaded_from_outside_its_own_folder(answering) -> None:
    """The upload tool stops when it is started from inside the folder it uploads."""
    run = Recorder()
    deploy.deploy(arguments("--yes"), run, NOW)
    folder, started_in = run.uploaded
    assert not started_in.is_relative_to(folder)
    # And from a folder of the deployment's own, where no setting of someone else's is found.
    assert started_in == folder.parent
    assert "index.html" in run.page


def test_the_machine_is_sent_its_settings_the_release_and_the_setup_script(answering) -> None:
    run = Recorder()
    deploy.deploy(arguments(), run, NOW)
    sent = run.sent
    assert "\r" not in sent
    assert "export HYWT_HOST='hywt-abc123.eastus2.cloudapp.azure.com'" in sent
    assert "export HYWT_TAG='0123456789ab'" in sent
    packed = deploy.bundle()
    assert f"export HYWT_BUNDLE_SHA256='{hashlib.sha256(packed).hexdigest()}'" in sent
    carried = sent.split("<<'HYWT_RELEASE'\n", 1)[1].split("\nHYWT_RELEASE\n", 1)
    assert base64.b64decode(carried[0]) == packed
    # The setup script follows, told to install, whatever line endings the checkout has.
    assert carried[1].startswith("set -- install\n#!/bin/bash\n")
    assert carried[1].rstrip().endswith("esac")


def test_a_release_is_the_server_alone_and_the_same_bytes_every_time() -> None:
    packed = deploy.bundle()
    assert packed == deploy.bundle()
    files = unpacked(packed)
    assert "server/requirements.txt" in files and "server/hywt/__main__.py" in files
    assert all(name.startswith("server/") for name in files)
    assert not any(name.startswith("server/tests") or "__pycache__" in name for name in files)
    assert all(b"\r\n" not in data for data in files.values())
    # Small enough to travel inside one Run Command.
    assert len(base64.b64encode(packed)) < 150_000


def test_a_machine_that_does_not_finish_stops_the_deployment_before_the_page() -> None:
    run = Recorder(machine_says="HYWT_FAILED the room server did not start")
    with pytest.raises(deploy.Stopped):
        deploy.deploy(arguments(), run, NOW)
    assert "npx" not in [command[0] for command in run.commands]


def test_the_page_is_told_where_its_server_is_and_held_to_the_servers_headers(answering) -> None:
    run = Recorder()
    source = (deploy.ROOT / "web" / "index.html").read_text("utf-8")
    deploy.deploy(arguments(), run, NOW)
    page = run.page["index.html"]
    assert f'<meta name="hywt-server" content="wss://{SETTINGS["HYWT_HOST"]}">' in page
    assert (
        page.replace(f'\n<meta name="hywt-server" content="wss://{SETTINGS["HYWT_HOST"]}">', "")
        == source
    )
    assert "hywt-server" not in source
    settings = json.loads(run.page["staticwebapp.config.json"])
    for name, value in SECURITY_HEADERS:
        assert settings["globalHeaders"][name] == value
    assert settings["globalHeaders"]["Cache-Control"] == "no-cache"
    assert settings["mimeTypes"][".js"] == "text/javascript; charset=utf-8"


def test_the_deployment_waits_until_the_site_serves_what_was_uploaded(tmp_path) -> None:
    for name, text in {"index.html": "new", "js/a.js": "a", "js/b.js": "b", "LICENSE": "x"}.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(text, "utf-8")
    server, page = "https://s.example/healthz", "https://p.example/"
    looks = {
        server: iter([(0, b""), (200, b'{"rooms":0}')]),
        page: iter([(200, b"old"), (200, b"new")]),
        page + "js/a.js": iter([(200, b"a")]),
        page + "js/b.js": iter([(404, b""), (200, b"old"), (200, b"b")]),
    }
    slept: list[float] = []
    deploy.answers("s.example", page, tmp_path, lambda url: next(looks[url]), slept.append)
    # One wait for the server and two for the page. A file seen as it should be is not asked for
    # again, and one the page never loads is not asked for at all.
    assert len(slept) == 3
    assert all(next(left, None) is None for left in looks.values())
    with pytest.raises(deploy.Stopped, match="healthz does not answer"):
        deploy.answers("s.example", page, tmp_path, lambda url: (502, b""), lambda s: None)

    def stale(url: str) -> tuple[int, bytes]:
        return 200, b'{"rooms":0}' if url == server else b"old"

    with pytest.raises(deploy.Stopped, match=r"does not serve the new page \(3 files differ\)"):
        deploy.answers("s.example", page, tmp_path, stale, lambda s: None)


def test_destroy_removes_everything_and_sends_nothing() -> None:
    run = Recorder()
    assert deploy.deploy(arguments("--destroy", "--yes"), run, NOW) == ""
    assert run.started() == ["terraform init -input=false", "terraform destroy -auto-approve"]


COMMIT = "0123456789abcdef0123456789abcdef01234567"
RUN_PAGE = "https://github.com/someone/watch/actions/runs/1"


class Checkout:
    """Stands in for `run` where only git is asked, about a clone of a GitHub repository."""

    def __init__(self, dirty: str = "", remote: str = "https://github.com/someone/watch") -> None:
        self.answers = {"rev-parse": COMMIT, "status": dirty, "remote": remote}

    def __call__(self, command, cwd=None, capture=False, env=None) -> str:
        assert command[0] == "git" and capture
        return self.answers[command[1]]


def listed(status: str, conclusion: str | None = None, event: str = "push") -> dict:
    return {"status": status, "conclusion": conclusion, "event": event, "html_url": RUN_PAGE}


def github(*looks):
    """A stand-in for GitHub: each look is the runs it lists, or a status it fails with. The
    last one repeats. Returns the fetch, the addresses asked, and the seconds slept."""
    asked: list[str] = []
    slept: list[float] = []

    def fetch(url: str) -> tuple[int, bytes]:
        look = looks[min(len(asked), len(looks) - 1)]
        asked.append(url)
        if isinstance(look, int):
            return look, b""
        return 200, json.dumps({"total_count": len(look), "workflow_runs": look}).encode()

    return fetch, asked, slept


def test_a_commit_whose_tests_passed_is_deployed_after_waiting_for_them() -> None:
    going, passed = listed("in_progress"), listed("completed", "success")
    fetch, asked, slept = github([], [listed("queued")], 0, [going], [passed])
    ask_github(Checkout(), fetch, slept.append)
    assert asked == [
        "https://api.github.com/repos/someone/watch/actions/workflows/tests.yml/runs"
        f"?head_sha={COMMIT}"
    ] * len(asked)
    assert (len(asked), len(slept)) == (5, 4)
    # A run made again, or the same commit on another branch: one that passed is enough, and is
    # not held up by one still going.
    for others in ([listed("completed", "failure")], [going]):
        fetch, asked, slept = github([*others, passed])
        ask_github(Checkout(), fetch, slept.append)
        assert (len(asked), slept) == (1, [])


@pytest.mark.parametrize(
    ("looks", "said"),
    [
        ([[listed("completed", "failure")]], "did not pass"),
        ([[listed("completed", "cancelled")]], "did not pass"),
        ([[listed("in_progress")], [listed("completed", "failure")]], "did not pass"),
        ([[]], "ran no tests"),
        # What a pull request's run tested is not this commit.
        ([[listed("completed", "success", "pull_request")]], "ran no tests"),
        ([[listed("in_progress")]], "still running"),
        ([[listed("in_progress")], 0], r"does not say .* \(0\)"),
        ([403], r"does not say whether the tests passed \(403\)"),
    ],
)
def test_a_commit_whose_tests_did_not_pass_is_not_deployed(looks, said) -> None:
    fetch, asked, slept = github(*looks)
    with pytest.raises(deploy.Stopped, match=said) as stopped:
        ask_github(Checkout(), fetch, slept.append)
    assert "--untested" in str(stopped.value)
    # Within what GitHub answers someone not signed in, 60 looks an hour.
    assert len(asked) <= 50 and sum(slept) <= deploy.TESTS_SECONDS


def test_what_no_test_saw_is_not_deployed_and_github_is_not_asked() -> None:
    fetch, asked, slept = github([listed("completed", "success")])
    with pytest.raises(deploy.Stopped, match="not committed"):
        ask_github(Checkout(dirty=" M web/index.html"), fetch, slept.append)
    with pytest.raises(deploy.Stopped, match="not a clone"):
        ask_github(Checkout(remote="https://git.example/someone/watch"), fetch, slept.append)

    def no_git(command, **more):
        raise FileNotFoundError(command[0])

    with pytest.raises(deploy.Stopped, match="not a clone"):
        ask_github(no_git, fetch, slept.append)
    assert asked == []


def test_the_repository_is_read_from_the_remote_however_it_is_written() -> None:
    for remote in (
        "https://github.com/some-one/watch.this",
        "https://github.com/some-one/watch.this.git",
        "https://token@github.com/some-one/watch.this.git",
        "git@github.com:some-one/watch.this.git",
        "ssh://git@github.com/some-one/watch.this",
    ):
        assert deploy.repository(remote) == "some-one/watch.this"
    for remote in ("", "https://github.com.example/a/b", "https://example.com/github.com/a/b"):
        assert deploy.repository(remote) == ""


def test_nothing_is_touched_before_the_tests_are_known(answering, passed, monkeypatch) -> None:
    deploy.deploy(arguments(), Recorder(), NOW)
    assert passed == ["asked"]
    # Unless told not to, and never to take the site down.
    deploy.deploy(arguments("--untested"), Recorder(), NOW)
    deploy.deploy(arguments("--destroy"), Recorder(), NOW)
    assert passed == ["asked"]

    def failed(run) -> None:
        raise deploy.Stopped("The tests did not pass.")

    monkeypatch.setattr(deploy, "tested", failed)
    run = Recorder()
    with pytest.raises(deploy.Stopped):
        deploy.deploy(arguments("--yes"), run, NOW)
    assert run.commands == []


def test_the_workflow_the_deployment_asks_about_runs_on_pushes_and_pull_requests() -> None:
    workflow = (deploy.ROOT / ".github" / "workflows" / deploy.TESTS).read_text("utf-8")
    assert "\n  push:\n    branches: ['**']\n  pull_request:\n" in workflow
    # That one would run a stranger's code with a token that can write here.
    assert "\n  pull_request_target:" not in workflow
    assert "\npermissions:\n  contents: read\n" in workflow
    for suite in ("pytest", "tests/web/unit/*.test.mjs", "tests/web/e2e/*.test.cjs"):
        assert suite in workflow
    for suite in ("tests/web/net/*.test.cjs", "tests/web/browsers/*.test.cjs"):
        assert suite in workflow
    # main's rules on GitHub ask a pull request for the last job by its name, so it has to speak
    # for every other job, and to run even when one of them failed.
    *others, last = re.split(r"\n  (?=\w+:\n)", workflow.split("\njobs:")[1])[1:]
    assert last.startswith("passed:") and "'Pull request tests passed'" in last
    assert "\n    if: ${{ always() }}\n" in last
    needs = re.search(r"\n    needs: \[(.+)\]\n", last)
    assert needs and needs[1].split(", ") == [job.split(":")[0] for job in others]
    nightly = (deploy.ROOT / ".github" / "workflows" / deploy.NIGHTLY).read_text("utf-8")
    assert "\n  schedule:\n" in nightly and "tests/web/e2e/evening.test.cjs" in nightly
    # The machine takes coturn's later releases by itself, so each is tested before it does.
    assert "setup.sh turn-newest" in nightly and "tests/web/e2e/turn_machine.test.cjs" in nightly


def night(conclusion: str, days: float = 0) -> dict:
    ended = NOW - datetime.timedelta(days=days)
    return {
        "conclusion": conclusion,
        "html_url": RUN_PAGE,
        "updated_at": ended.isoformat().replace("+00:00", "Z"),
    }


@pytest.mark.parametrize(
    ("look", "said"),
    [
        ([night("success", 0.5)], ""),
        ([night("failure")], f"Look at this: the last nightly tests did not pass: {RUN_PAGE}"),
        (
            [night("success", 4)],
            f"Look at this: no nightly tests since December 01: {RUN_PAGE}",
        ),
        # Nothing it cannot know holds a deployment up.
        ([], ""),
        ([{}], ""),
        (403, ""),
    ],
)
def test_a_night_that_went_wrong_is_said_and_stops_nothing(look, said) -> None:
    fetch, asked, _ = github(look)
    assert nightly(Checkout(), NOW, fetch) == said
    assert asked == [
        "https://api.github.com/repos/someone/watch/actions/workflows/nightly.yml/runs"
        "?branch=main&status=completed&per_page=1"
    ]


def test_the_deployment_says_what_the_night_found_and_goes_on(
    answering, monkeypatch, capsys
) -> None:
    monkeypatch.setattr(deploy, "nightly", lambda run, now: "Look at this")
    assert deploy.deploy(arguments(), Recorder(), NOW) == "https://watch.example.org"
    assert "Look at this" in capsys.readouterr().out


def test_missing_tools_are_named_before_anything_runs() -> None:
    assert deploy.missing_tools(lambda tool: None) == ["az", "terraform", "npx"]
    assert deploy.missing_tools(lambda tool: "/bin/" + tool) == []


# The machine's setup script -------------------------------------------------------------------

BASH = shutil.which("bash")
needs_bash = pytest.mark.skipif(BASH is None or os.name == "nt", reason="needs bash")
MACHINE = {
    "HYWT_HOST": "hywt-abc123.eastus2.cloudapp.azure.com",
    "HYWT_PUBLIC_IP": "203.0.113.20",
    "HYWT_PRIVATE_IP": "10.70.0.4",
    "HYWT_ORIGINS": "https://watch.example.org",
    "HYWT_TURN_SECRET": "ab" * 32,
    "HYWT_RELAY_PERSON_MB": "15000",
}


def generated(what: str, **changes: str) -> str:
    done = subprocess.run(
        [BASH, str(SETUP), what],
        env={"PATH": os.environ["PATH"], **MACHINE, **changes},
        text=True,
        capture_output=True,
        check=True,
    )
    return done.stdout


@needs_bash
def test_the_setup_script_is_valid_bash_with_unix_line_endings() -> None:
    assert b"\r" not in SETUP.read_bytes()
    subprocess.run([BASH, "-n", str(SETUP)], check=True)


def test_a_file_written_through_a_pipe_can_say_it_changed() -> None:
    """`config | write <path> ... <flag>` sets the flag in a copy of the shell unless the
    pipe's last command runs in the shell itself. The first machine never reloaded Caddy
    after writing its configuration, so HTTPS never answered."""
    lines = SETUP.read_text(encoding="utf-8").splitlines()
    piped = [
        number
        for number, line in enumerate(lines)
        if "| write " in line and not line.lstrip().startswith("#")
    ]
    assert piped
    assert lines.index("shopt -s lastpipe") < piped[0]


@needs_bash
def test_the_flag_a_piped_write_sets_is_still_set_after_the_pipe(tmp_path) -> None:
    script = SETUP.read_text(encoding="utf-8")
    start = script.index("\nwrite() {")
    write = script[start : script.index("\n}\n", start) + 3]
    path = tmp_path / "file"
    said = subprocess.run(
        [BASH, "-c", f'shopt -s lastpipe\n{write}\nnew=""\n'
         f'echo one | write "$1" 0644 "$(id -un):$(id -gn)" new; echo "first=$new"\nnew=""\n'
         f'echo one | write "$1" 0644 "$(id -un):$(id -gn)" new; echo "second=$new"\n',
         "bash", str(path)],
        text=True, capture_output=True, check=True,
    ).stdout  # fmt: skip
    assert said.split() == ["first=yes", "second="]


def chosen_release(root: Path, fresh: str) -> str:
    """The release the setup script would run, given the one it just unpacked."""
    script = SETUP.read_text(encoding="utf-8")
    start = script.index("\nchoose_release() {")
    choose = script[start : script.index("\n}\n", start) + 3]
    done = subprocess.run(
        [BASH, "-c", f'set -euo pipefail\nROOT="$1"\n{choose}\n'
         f'choose_release "$ROOT/releases/$2"; echo "$RELEASE"\n',
         "bash", str(root), fresh],
        text=True, capture_output=True, check=True,
    )  # fmt: skip
    return Path(done.stdout.strip()).name


def unpack_release(root: Path, name: str, files: dict[str, str]) -> Path:
    release = root / "releases" / name
    for path, text in files.items():
        (release / path).parent.mkdir(parents=True, exist_ok=True)
        (release / path).write_text(text, "utf-8")
    (release / ".ready").touch()
    return release


SERVER = {"server/requirements.txt": "aiohttp\n", "server/hywt/__main__.py": "print('rooms')\n"}


@needs_bash
def test_a_release_with_the_same_server_keeps_the_running_one_so_no_room_ends(tmp_path) -> None:
    """Releases are named for commits, and a restart of the room server ends every open
    room. A commit that changed only the page used to restart it all the same."""
    running = unpack_release(tmp_path, "aaa111", SERVER)
    (tmp_path / "current").symlink_to(running)
    fresh = unpack_release(tmp_path, "bbb222", SERVER)
    assert chosen_release(tmp_path, "bbb222") == "aaa111"
    assert running.is_dir() and not fresh.exists()
    # Deploying the commit that is running changes nothing either.
    assert chosen_release(tmp_path, "aaa111") == "aaa111"
    assert running.is_dir()


@needs_bash
@pytest.mark.parametrize(
    "change",
    [
        {"server/hywt/__main__.py": "print('new rooms')\n"},
        {"server/requirements.txt": "aiohttp\nwebsockets\n"},
        {"server/hywt/limits.py": "LIMIT = 1\n"},
    ],
)
def test_a_release_whose_server_changed_replaces_the_running_one(tmp_path, change) -> None:
    running = unpack_release(tmp_path, "aaa111", SERVER)
    (tmp_path / "current").symlink_to(running)
    fresh = unpack_release(tmp_path, "bbb222", {**SERVER, **change})
    assert chosen_release(tmp_path, "bbb222") == "bbb222"
    # The one before it stays, to go back to if the new one does not start.
    assert running.is_dir() and fresh.is_dir()


@needs_bash
def test_a_release_with_a_file_gone_replaces_the_running_one(tmp_path) -> None:
    running = unpack_release(tmp_path, "aaa111", {**SERVER, "server/hywt/old.py": "OLD = 1\n"})
    (tmp_path / "current").symlink_to(running)
    unpack_release(tmp_path, "bbb222", SERVER)
    assert chosen_release(tmp_path, "bbb222") == "bbb222"


@needs_bash
def test_the_first_release_and_one_after_a_broken_one_are_run_as_they_come(tmp_path) -> None:
    unpack_release(tmp_path, "bbb222", SERVER)
    assert chosen_release(tmp_path, "bbb222") == "bbb222"
    # A running release that never finished unpacking is not one to keep.
    half = unpack_release(tmp_path, "aaa111", SERVER)
    (half / ".ready").unlink()
    (tmp_path / "current").symlink_to(half)
    assert chosen_release(tmp_path, "bbb222") == "bbb222"
    assert (tmp_path / "releases" / "bbb222").is_dir()


def test_the_room_server_restarts_only_for_a_release_it_is_not_running() -> None:
    script = SETUP.read_text(encoding="utf-8")
    release = script.split("\nrelease() {", 1)[1].split("\n}\n", 1)[0]
    # The release is chosen before its packages are, and before the room server compares it
    # with the one that runs.
    assert release.index("choose_release ") < release.index("requirements.txt")
    order = script.split("\ninstall_everything() {", 1)[1].split("\n}\n", 1)[0]
    assert order.index("\trelease\n") < order.index("\troom_server\n")
    assert '[ "$(readlink "$ROOT/current" 2>/dev/null)" != "$RELEASE" ]' in script


@needs_bash
def test_the_turn_server_relays_only_to_itself_over_udp_and_logs_nothing() -> None:
    lines = generated("turn-config").splitlines()
    assert "external-ip=203.0.113.20/10.70.0.4" in lines
    assert "listening-ip=10.70.0.4" in lines and "relay-ip=10.70.0.4" in lines
    # Every peer is refused but the machine's own address, where only relays listen.
    assert [line for line in lines if line.startswith("denied-peer-ip=")] == [
        "denied-peer-ip=0.0.0.0-255.255.255.255"
    ]
    assert [line for line in lines if line.startswith("allowed-peer-ip=")] == [
        "allowed-peer-ip=10.70.0.4"
    ]
    # coturn's log lines name visitors' addresses, so it has no log at all, and is told so
    # before anything else: it reads the file from the top, and a line it did not like ahead
    # of these would be written to its output and to a file of its own choosing.
    assert lines[0].startswith("#")
    assert lines[1:4] == ["log-file=/dev/null", "simple-log", "no-stdout-log"]
    # The whole of it, by name: UDP only, one shared secret, and nothing that turns on what
    # coturn leaves off (dtls, cli, web-admin, prometheus, rfc5780, software-attribute,
    # syslog, a database).
    assert [line.split("=")[0] for line in lines[4:]] == [
        "listening-ip",
        "relay-ip",
        "external-ip",
        "listening-port",
        "realm",
        "server-name",
        "use-auth-secret",
        "static-auth-secret",
        "fingerprint",
        "no-tcp",
        "no-tls",
        "no-tcp-relay",
        "no-multicast-peers",
        "denied-peer-ip",
        "allowed-peer-ip",
        "min-port",
        "max-port",
        "user-quota",
        "total-quota",
        "stale-nonce",
    ]
    unit = generated("turn-unit")
    assert "StandardOutput=null" in unit and "StandardError=null" in unit


# The TURN server's own release ------------------------------------------------------------------


def functions(*names: str) -> str:
    """The setup script's functions of these names, as written."""
    script = SETUP.read_text(encoding="utf-8")
    found = []
    for name in names:
        start = script.index(f"\n{name}() {{")
        found.append(script[start : script.index("\n}\n", start) + 3])
    return "\n".join(found)


def pinned() -> tuple[str, str]:
    script = SETUP.read_text(encoding="utf-8")
    version = re.search(r"^COTURN_VERSION=(\d+(?:\.\d+){2,3})$", script, re.M)
    checksum = re.search(r"^COTURN_SHA256=([0-9a-f]{64})$", script, re.M)
    assert version and checksum, "coturn is pinned by a version and a SHA-256"
    return version.group(1), checksum.group(1)


@needs_bash
def test_the_turn_server_is_coturns_own_release_pinned_by_version_and_checksum() -> None:
    version, checksum = pinned()
    assert generated("turn-version").strip() == version
    unit = generated("turn-unit")
    # The unit Ubuntu's package brings is kept (its user is the one the allowance counts by),
    # and only the program it starts is replaced: the one built here, never the package's.
    program = "/opt/hywt/coturn-current/bin/turnserver"
    assert f"ExecStart=\nExecStart={program} -c /etc/turnserver.conf --pidfile=\n" in unit
    assert "/usr/bin/turnserver" not in unit
    assert "User=" not in unit and "Type=" not in unit
    assert "Requires=hywt-turn-quota.service" in unit
    assert 'turn="$(id -u turnserver)"' in generated("quota-rules")
    script = SETUP.read_text(encoding="utf-8")
    assert "coturn.git" in re.search(r"^COTURN_SOURCE=(\S+)$", script, re.M).group(1)
    # Ubuntu's package is still installed, for that unit and user.
    order = script.split("\ninstall_everything() {", 1)[1].split("\n}\n", 1)[0]
    assert "\tpackages caddy coturn nftables python3-venv curl\n" in order
    # The tests can take another release in the pin's place, for the nightly run.
    assert generated("turn-version", HYWT_COTURN=f"99.0.1 {checksum}").strip() == "99.0.1"


def test_only_another_release_or_a_changed_configuration_restarts_the_turn_server() -> None:
    """A deployment that leaves coturn alone restarts nothing."""
    server = functions("turn_server")
    assert (
        '[ "$(readlink "$ROOT/coturn-current" 2>/dev/null || true)" = "$COTURN_HOME" ] '
        "|| changed=yes" in server
    )
    assert 'turn_unit | write "$addition" 0644 root:root changed' in server
    assert "turn_config | write /etc/turnserver.conf 0640 root:turnserver changed" in server
    assert server.count("systemctl restart coturn.service") == 1
    assert 'if [ -n "$changed" ] || ! systemctl is-active --quiet coturn.service; then' in server


def test_the_turn_server_is_built_and_tried_before_the_running_one_is_touched() -> None:
    server = functions("turn_server")
    # Built first, as a user with no rights, and only when that build is not there yet.
    assert server.index("\tturn_release\n") < server.index("write ")
    release = functions("turn_release")
    assert release.index('[ -f "$COTURN_HOME/.ready" ] && return 0') < release.index("packages ")
    assert 'turn_build "$COTURN_HOME" nobody' in release
    assert functions("turn_build").index('[ -f "$home/.ready" ] && return 0') < functions(
        "turn_build"
    ).index("mktemp")
    # The source is checked against its checksum before any of it is unpacked or run.
    compile_ = functions("turn_compile")
    assert (
        compile_.index("sha256sum --check")
        < compile_.index("tar -xf")
        < compile_.index("./configure")
    )
    for unused in ("SQLITE", "PQ", "MYSQL", "MONGO", "HIREDIS", "PROMETHEUS", "SCTP"):
        assert f"TURN_NO_{unused}=1" in compile_
    # Then tried on a spare port, as coturn's user, before anything it runs from is changed.
    for changed in ('link "$COTURN_HOME"', 'write "$addition"', "write /etc/turnserver.conf"):
        assert server.index("turn_accepts ") < server.index(changed)
    assert '"$((HYWT_TURN_PORT + 1))" \\\n\t\t\tturnserver' in server
    # And asked whether it answers once it runs.
    assert server.index("systemctl restart coturn.service") < server.index("turn_up ||")
    assert 'turn_answers "$HYWT_PRIVATE_IP" "$HYWT_TURN_PORT"' in functions("turn_up")
    # What a refused configuration prints never holds a line's value, which may be the secret.
    assert "-e 's/=.*//'" in functions("turn_accepts")


def test_installing_the_build_tools_leaves_every_running_service_alone() -> None:
    packages = functions("packages")
    # coturn is masked only while it is itself being installed, never on a machine where it
    # runs: a mask left behind by a build that failed would keep it down after a restart.
    assert '*" coturn "*) systemctl mask coturn.service' in packages
    assert packages.count("systemctl mask") == 1
    # And apt's needrestart hook, which would restart the room server, does not run.
    assert "NEEDRESTART_SUSPEND=1" in packages
    assert packages.index("NEEDRESTART_SUSPEND=1") < packages.index(" install ")


GIT = shutil.which("git", path="/usr/bin:/bin")
MAKE = shutil.which("make", path="/usr/bin:/bin")
needs_build_tools = pytest.mark.skipif(
    BASH is None or os.name == "nt" or GIT is None or MAKE is None,
    reason="needs bash, git and make",
)


def stand_in_coturn(folder: Path, version: str) -> tuple[str, str]:
    """A repository tagged like coturn's whose build makes a `turnserver` that only says its
    version; returns where it is and the checksum of its source as the setup script takes it."""

    def git(*words: str) -> bytes:
        return subprocess.run(
            [GIT, "-c", "user.name=t", "-c", "user.email=t@example.org", *words],
            cwd=folder,
            check=True,
            capture_output=True,
            env={"PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "HOME": str(folder)},
        ).stdout

    folder.mkdir()
    (folder / "program").write_text(
        f'#!/bin/sh\n[ "$1" != --version ] || echo {version}\n', "utf-8", newline="\n"
    )
    (folder / "configure").write_text(
        "#!/bin/sh\nprintf 'bin/turnserver:\\n\\tinstall -D -m 0755 program $@\\n' > Makefile\n",
        "utf-8",
        newline="\n",
    )
    (folder / "configure").chmod(0o755)
    git("init", "-q", "-b", "master")
    git("add", "configure", "program")
    git("commit", "-q", "-m", "a release")
    git("tag", "-a", "-m", version, version)
    packed = git("archive", "--format=tar", f"--prefix=coturn-{version}/", f"refs/tags/{version}")
    return f"file://{folder}", hashlib.sha256(packed).hexdigest()


SAY = 'say() { printf \'%s\\n\' "$*"; }\nfail() { say "HYWT_FAILED $*"; exit 1; }\n'
BUILDING = ("turn_git", "turn_newest", "turn_fetch", "turn_checksum", "turn_compile",
            "turn_apart", "turn_build")  # fmt: skip


def build(home: Path, version: str, checksum: str, source: str) -> subprocess.CompletedProcess:
    script = (
        f"set -euo pipefail\n{SAY}"
        f"COTURN_VERSION={version}\nCOTURN_SHA256={checksum}\nCOTURN_SOURCE={source}\n"
        f'{functions(*BUILDING)}\nturn_build "$1"\n'
    )
    return subprocess.run(
        [BASH, "-c", script, "bash", str(home)],
        text=True,
        capture_output=True,
        env={"PATH": os.environ["PATH"], "TMPDIR": str(home.parent)},
    )


@needs_build_tools
def test_coturn_is_built_from_the_source_its_checksum_names_and_only_once(tmp_path) -> None:
    source, checksum = stand_in_coturn(tmp_path / "upstream", "9.9.9")
    home = tmp_path / "coturn" / "9.9.9"
    done = build(home, "9.9.9", checksum, source)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "building coturn 9.9.9" in done.stdout
    assert sorted(path.name for path in home.rglob("*")) == [".ready", "bin", "turnserver"]
    built = [home / "bin" / "turnserver", "--version"]
    assert subprocess.run(built, text=True, capture_output=True).stdout == "9.9.9\n"
    # A second deployment finds it ready and builds nothing: there is no source to fetch now.
    again = build(home, "9.9.9", checksum, "file:///nonexistent")
    assert again.returncode == 0 and again.stdout == "", again.stdout + again.stderr


@needs_build_tools
def test_source_that_is_not_what_the_checksum_names_is_never_built(tmp_path) -> None:
    source, checksum = stand_in_coturn(tmp_path / "upstream", "9.9.9")
    home = tmp_path / "coturn" / "9.9.9"
    wrong = checksum[::-1] if checksum[::-1] != checksum else "0" * 64
    done = build(home, "9.9.9", wrong, source)
    assert done.returncode == 1
    assert "HYWT_FAILED coturn's source does not match its checksum" in done.stdout
    assert not home.exists()
    # Nor a build that turns out to be another version than the one pinned.
    other, checksum = stand_in_coturn(tmp_path / "other", "9.9.8")
    subprocess.run([GIT, "tag", "9.9.9", "9.9.8"], cwd=tmp_path / "other", check=True)
    packed = subprocess.run(
        [GIT, "archive", "--format=tar", "--prefix=coturn-9.9.9/", "refs/tags/9.9.9"],
        cwd=tmp_path / "other", check=True, capture_output=True,
    ).stdout  # fmt: skip
    done = build(home, "9.9.9", hashlib.sha256(packed).hexdigest(), other)
    assert done.returncode == 1
    assert "HYWT_FAILED the coturn that was built is not 9.9.9" in done.stdout
    assert not home.exists()


# Later releases of coturn, which install themselves -------------------------------------------


@needs_bash
@pytest.mark.parametrize(
    ("running", "updates", "runs"),
    [
        # A release the machine has moved on to by itself is kept, whatever the pin says.
        ("5.10.0-aaaaaaaaaaaa", "yes", "5.10.0 5.10.0-aaaaaaaaaaaa"),
        # A later pin replaces it, and so does the pin once the machine is held to it.
        ("5.8.7-aaaaaaaaaaaa", "yes", "5.9.0 5.9.0-pin"),
        ("5.10.0-aaaaaaaaaaaa", "no", "5.9.0 5.9.0-pin"),
        # Another build of the pinned version, and a machine with none yet.
        ("5.9.0-aaaaaaaaaaaa", "yes", "5.9.0 5.9.0-pin"),
        ("", "yes", "5.9.0 5.9.0-pin"),
    ],
)
def test_a_deployment_never_takes_the_turn_server_back(tmp_path, running, updates, runs) -> None:
    if running:
        (tmp_path / "coturn" / running).mkdir(parents=True)
        (tmp_path / "coturn" / running / ".ready").touch()
        (tmp_path / "coturn-current").symlink_to(tmp_path / "coturn" / running)
    script = (
        f"set -euo pipefail\n{SAY}ROOT={tmp_path}\nCOTURN_VERSION=5.9.0\n"
        f"COTURN_HOME={tmp_path}/coturn/5.9.0-pin\nCOTURN_BUILD_PACKAGES=()\n"
        f"HYWT_COTURN_UPDATES={updates}\npackages() {{ :; }}\nturn_build() {{ :; }}\n"
        f"{functions('later', 'turn_release')}\nturn_release\n"
        'say "$COTURN_VERSION ${COTURN_HOME##*/}"\n'
    )
    said = subprocess.run([BASH, "-c", script], text=True, capture_output=True, check=True)
    assert said.stdout.strip() == runs


def release_of_coturn(folder: Path, version: str) -> str:
    """A release added to the stand-in repository, whose `turnserver` says its version and
    ends; returns where the machine would build it."""
    made = folder.parent / f"made-{version}"
    _, checksum = stand_in_coturn(made, version)
    subprocess.run(
        [GIT, "push", "-q", "--force", str(folder), f"refs/tags/{version}"],
        cwd=made, check=True, capture_output=True,
    )  # fmt: skip
    return f"{version}-{checksum[:12]}"


class TurnMachine:
    """The update script as generated, on a machine that runs coturn 4.19.2, with stand-ins
    for what needs root or a real coturn: systemctl writes down which release each restart
    starts, and python3, which asks a TURN server what it does, answers as told."""

    def __init__(self, folder: Path, **settings: str) -> None:
        self.root, self.state = folder / "opt", folder / "state"
        self.upstream = folder / "upstream.git"
        self.running = self.root / "coturn" / "4.19.2-aaaaaaaaaaaa"
        (self.running / "bin").mkdir(parents=True)
        (self.running / ".ready").touch()
        self.state.mkdir()
        self.current, self.next = self.root / "coturn-current", self.root / "coturn-next"
        self.current.symlink_to(self.running)
        subprocess.run([GIT, "init", "-q", "--bare", str(self.upstream)], check=True)
        config = folder / "turnserver.conf"
        config.write_text(generated("turn-config"), "utf-8")
        script = generated("turn-update-script", **settings)
        for old, new in (
            ("ROOT=/opt/hywt\n", f"ROOT={self.root}\n"),
            ("STATE=/var/lib/hywt\n", f"STATE={self.state}\n"),
            ("COTURN_SOURCE=https://github.com/coturn/coturn.git\n",
             f"COTURN_SOURCE=file://{self.upstream}\n"),
            ("< /etc/turnserver.conf", f"< {config}"),
        ):  # fmt: skip
            assert script.count(old) == 1, old
            script = script.replace(old, new)
        self.script = folder / "hywt-turn-update"
        self.script.write_text(script, "utf-8")
        bin_ = folder / "bin"
        bin_.mkdir()
        self.log = folder / "asked"
        for name, body in {
            "systemctl": f'echo "$* $(basename "$(readlink {self.current})")" >> {self.log}\n'
            'case "$*" in "restart coturn.service") '
            '[[ "$(tail -n 1 "$LOG")" != *" ${BREAKS:-nothing}-"* ]] ;; esac',
            # turn_answers gives it two words after the dash, and turn_relays three.
            "python3": 'cat > /dev/null\n[ "$#" -ne 4 ] || [ -z "${WRONG:-}" ] '
            '|| { echo "$WRONG"; exit 1; }\n[ -z "${SILENT:-}" ]',
            "runuser": 'shift 3\nexec "$@"',
            "chown": "exit 0",
            "dpkg-query": 'echo "install ok installed"',
            "sleep": "exit 0",
        }.items():
            (bin_ / name).write_text(f"#!/bin/bash\n{body}\n", "utf-8")
            (bin_ / name).chmod(0o755)
        self.path = f"{bin_}:{os.environ['PATH']}"

    def run(self, step: str, *, nights: float | None = None, **env: str) -> int:
        """One run of the script; `nights` is how long ago the newest release was first seen."""
        if nights is not None:
            seen = (self.state / "coturn-seen").stat().st_mtime
            seen = datetime.datetime.now(datetime.UTC).timestamp() - nights * 86400
            os.utime(self.state / "coturn-seen", (seen, seen))
        self.log.write_text("", "utf-8")
        done = subprocess.run(
            [BASH, str(self.script), step], text=True, capture_output=True,
            env={"PATH": self.path, "LOG": str(self.log), **env},
        )  # fmt: skip
        self.said = done.stdout + done.stderr
        self.asked = self.log.read_text("utf-8").splitlines()
        problem = self.state / "coturn-problem"
        self.problem = problem.read_text("utf-8").strip() if problem.exists() else ""
        return done.returncode

    @staticmethod
    def named(link: Path) -> str:
        return link.readlink().name if link.is_symlink() else ""


@needs_build_tools
def test_a_later_coturn_is_taken_once_it_has_been_out_three_nights(tmp_path) -> None:
    machine = TurnMachine(tmp_path)
    release_of_coturn(machine.upstream, "4.19.2")
    # Neither what runs already nor an older one, whatever order they came in, is news.
    release_of_coturn(machine.upstream, "4.9.0")
    assert machine.run("find") == 0, machine.said
    assert not (machine.state / "coturn-seen").exists() and not machine.next.is_symlink()
    # 4.20.0 is later than 4.19.2 and 4.9.0; the tags beside it are no releases.
    made = release_of_coturn(machine.upstream, "4.20.0")
    for other in ("docker/4.21.0-r0", "4.21.0-rc1", "v9", "upstream/9.0.0.1"):
        subprocess.run(
            [GIT, "update-ref", f"refs/tags/{other}", "refs/tags/4.20.0"],
            cwd=machine.upstream, check=True,
        )  # fmt: skip
    assert machine.run("find") == 0, machine.said
    assert "4.20.0 is out and waits 3 nights" in machine.said
    assert machine.run("find", nights=2.01) == 0
    assert not machine.next.is_symlink() and not (machine.root / "coturn" / made).exists()
    # The third night: the look comes a few minutes early or late.
    assert machine.run("find", nights=2.99) == 0, machine.said
    assert machine.named(machine.next) == made
    assert (machine.root / "coturn" / made / "bin" / "turnserver").exists()
    # What runs is not touched: hywt-updates makes the switch.
    assert machine.named(machine.current) == machine.running.name and machine.asked == []
    assert machine.run("find") == 0 and machine.named(machine.next) == made
    assert machine.run("switch") == 0, machine.said
    assert machine.asked == [f"restart coturn.service {made}"]
    assert machine.named(machine.current) == made and not machine.next.is_symlink()
    # The one before stays, to go back to.
    assert machine.running.exists() and machine.problem == ""
    assert machine.run("find") == 0 and not machine.next.is_symlink()


@needs_build_tools
def test_a_release_that_is_replaced_or_changed_starts_its_wait_again(tmp_path) -> None:
    machine = TurnMachine(tmp_path)
    release_of_coturn(machine.upstream, "4.20.0")
    assert machine.run("find") == 0, machine.said
    # The same version from other source: someone moved the tag.
    moved = tmp_path / "moved" / "upstream.git"
    moved.parent.mkdir()
    _, checksum = stand_in_coturn(moved.parent / "made", "4.20.0")
    (moved.parent / "made" / "more").write_text("something else", "utf-8")
    pushed = ("push", "-q", "--force", str(machine.upstream), "refs/tags/4.20.0")
    for words in (("add", "more"), ("commit", "-q", "-m", "more"), ("tag", "-f", "4.20.0"), pushed):
        subprocess.run(
            [GIT, "-c", "user.name=t", "-c", "user.email=t@example.org", *words],
            cwd=moved.parent / "made", check=True, capture_output=True,
        )  # fmt: skip
    assert machine.run("find", nights=3) == 0
    assert "waits 3 nights" in machine.said and not machine.next.is_symlink()
    assert checksum not in (machine.state / "coturn-seen").read_text("utf-8")
    # A mended release takes the place of one that was ready but not yet switched to.
    assert machine.run("find", nights=3) == 0 and machine.next.is_symlink()
    made = release_of_coturn(machine.upstream, "4.20.1")
    assert machine.run("find") == 0
    assert "4.20.1 is out and waits" in machine.said and not machine.next.is_symlink()
    assert machine.run("find", nights=3) == 0 and machine.named(machine.next) == made


@needs_build_tools
@pytest.mark.parametrize(
    ("env", "why"),
    [
        ({"WRONG": "it listens on TCP"}, "coturn 4.20.0 cannot be used: it listens on TCP"),
        (
            {"SILENT": "yes"},
            "coturn 4.20.0 cannot be used: it does not answer with this configuration",
        ),
    ],
)
def test_a_release_that_fails_its_trial_is_never_switched_to(tmp_path, env, why) -> None:
    machine = TurnMachine(tmp_path)
    made = release_of_coturn(machine.upstream, "4.20.0")
    machine.run("find")
    assert machine.run("find", nights=3, **env) == 1
    assert machine.problem == why and not machine.next.is_symlink()
    assert machine.named(machine.current) == machine.running.name and machine.asked == []
    # It is tried again the next night: an update of Ubuntu's may be what it was missing.
    assert machine.run("find") == 0
    assert machine.named(machine.next) == made and machine.problem == ""


@needs_build_tools
def test_a_release_that_does_not_build_is_said_and_what_runs_is_left_alone(tmp_path) -> None:
    machine = TurnMachine(tmp_path)
    # As coturn 4.19.1, whose program called itself 4.19.0.
    made = tmp_path / "made"
    stand_in_coturn(made, "4.20.0")
    for words in (("tag", "4.20.1", "4.20.0"),
                  ("push", "-q", str(machine.upstream), "refs/tags/4.20.1")):  # fmt: skip
        subprocess.run([GIT, *words], cwd=made, check=True, capture_output=True)
    machine.run("find")
    assert machine.run("find", nights=3) == 1
    assert machine.problem == "the coturn that was built is not 4.20.1"
    assert sorted(path.name for path in (machine.root / "coturn").iterdir()) == [
        machine.running.name
    ]
    assert not machine.next.is_symlink() and machine.asked == []
    # Nor does GitHub being out of reach change anything.
    shutil.rmtree(machine.upstream)
    assert machine.run("find") == 1
    assert machine.problem == "coturn's releases could not be read"


@needs_build_tools
def test_a_release_that_does_not_run_gives_way_to_the_one_before_it(tmp_path) -> None:
    machine = TurnMachine(tmp_path)
    made = release_of_coturn(machine.upstream, "4.20.0")
    machine.run("find")
    assert machine.run("find", nights=3) == 0
    assert machine.run("switch", BREAKS="4.20.0") == 1
    assert machine.asked == [
        f"restart coturn.service {made}",
        f"reset-failed coturn.service {machine.running.name}",
        f"restart coturn.service {machine.running.name}",
    ]
    assert machine.named(machine.current) == machine.running.name
    assert machine.problem == "coturn 4.20.0 did not run, and 4.19.2 was started again"
    # One that starts and says nothing is no better. Neither is tried again.
    assert machine.run("find") == 1 and not machine.next.is_symlink()
    assert "is not tried again" in machine.problem
    made = release_of_coturn(machine.upstream, "4.20.1")
    machine.run("find")
    assert machine.run("find", nights=3) == 0 and machine.named(machine.next) == made
    assert machine.run("switch", SILENT="yes") == 1
    assert machine.named(machine.current) == machine.running.name


@needs_bash
def test_the_nightly_look_for_coturn_comes_before_the_nights_restarts() -> None:
    subprocess.run([BASH, "-n", "-c", generated("turn-update-script")], check=True)
    timer, restarts = generated("turn-update-timer"), generated("updates-timer")
    assert "OnCalendar=*-*-* 01:00:00 America/Indiana/Indianapolis\n" in timer
    assert "OnCalendar=*-*-* 02..07:00/15:00 America/Indiana/Indianapolis\n" in restarts
    # A room may be open while it builds.
    assert "CPUWeight=idle\n" in generated("turn-update-unit")
    updates = functions("turn_updates")
    # What was ready was tried with the configuration from before the deployment.
    assert 'rm -f "$ROOT/coturn-next"' in updates
    assert 'if [ "$HYWT_COTURN_UPDATES" = "yes" ]; then' in updates
    assert "systemctl disable --now hywt-turn-update.timer" in updates
    # And what went wrong since the last deployment is said by this one.
    install = SETUP.read_text("utf-8").split("\ninstall_everything() {", 1)[1]
    assert "Look at this: coturn did not update itself: ${TURN_PROBLEM}" in install


@needs_bash
def test_the_proxy_writes_down_nothing_a_visitor_does() -> None:
    caddy = generated("caddy-config")
    assert re.search(r"log \{\s+exclude http\s+\}", caddy)
    assert "hywt-abc123.eastus2.cloudapp.azure.com {" in caddy
    assert "reverse_proxy 127.0.0.1:8080" in caddy
    # No site block asks for an access log.
    assert len(re.findall(r"\blog\b", re.sub(r"#.*", "", caddy))) == 1


@needs_bash
def test_the_firewall_counts_by_a_keyed_hash_and_never_by_address() -> None:
    rules = generated("quota-rules")
    # Once, for everything: one amount, in one set.
    assert re.findall(r"quota over (.+?) }", rules) == ["15000000000 bytes"]
    assert "timeout 3d" in rules
    assert "type mark" in rules and "ipv4_addr" not in rules
    assert "jhash ip daddr mod 4294967295 seed $seed" in rules
    assert "/dev/urandom" in rules
    # What passes between two relays on the machine never leaves it, so it is not counted.
    assert "ip daddr { 127.0.0.0/8, 10.70.0.4 } return" in rules
    smaller = generated("quota-rules", HYWT_RELAY_PERSON_MB="6000")
    assert "quota over 6000000000 bytes" in smaller
    # The server's own count, for a machine with no such firewall, is of the same allowance.
    assert Policy().relay == relay_policy(15_000, 0).relay
    assert DEFAULTS["HYWT_RELAY_PERSON_MB"] == "15000"


# Run as root in a network of its own, where this machine's firewall is out of reach: what one
# visitor is sent by the TURN server and by the proxy, under the machine's own rules.
ALLOWANCE = r"""
import json, os, socket, subprocess, sys

folder, ann, bo, here = sys.argv[1], "203.0.113.9", "203.0.113.10", "203.0.113.20"
TURN, PROXY = 901, 902


def run(*words):
    path = f"{folder}/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    subprocess.run(words, check=True, env={**os.environ, "PATH": path})


def as_user(user, work):
    reads, writes = os.pipe()
    if os.fork() == 0:
        os.setuid(user)
        os.write(writes, str(work()).encode())
        os._exit(0)
    os.wait()
    return int(os.read(reads, 20))


def turn(to, count, start=b"\x40\x00"):
    # How many of `count` packets of 1,000 bytes leave.
    def work():
        sent = 0
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as out:
            for _ in range(count):
                try:
                    sent += out.sendto(start + bytes(970), (to, 9)) > 0
                except PermissionError:
                    pass
        return sent
    return as_user(TURN, work)


def proxy(to, size):
    # How much of `size` a visitor that connected to the proxy gets.
    with socket.socket() as listening:
        listening.bind((here, 0))
        listening.listen()
        visitor = socket.socket()
        visitor.bind((to, 0))
        visitor.settimeout(5)
        visitor.connect(listening.getsockname())
        if os.fork() == 0:
            visitor.close()
            os.setuid(PROXY)
            taken = listening.accept()[0]
            taken.sendall(bytes(size))
            taken.shutdown(socket.SHUT_WR)
            taken.recv(1)
            os._exit(0)
        got = 0
        while heard := visitor.recv(65536):
            got += len(heard)
        visitor.close()
        os.wait()
        return got


def spent():
    run(f"{folder}/hywt-spent")
    with open(f"{folder}/run/spent", encoding="ascii") as told:
        return told.read().split()


run("ip", "link", "set", "lo", "up")
for address in (ann, bo, here):
    run("ip", "addr", "add", f"{address}/32", "dev", "lo")
run(f"{folder}/hywt-turn-quota")
saw = {"turn": turn(ann, 300), "half": spent()}
saw |= {"relay": proxy(ann, 900_000), "all": spent()}
saw |= {"turn after": turn(ann, 20), "relay after": proxy(ann, 5000)}
saw |= {"stun after": turn(ann, 20, b"\x01\x01"), "flood after": turn(ann, 500, b"\x01\x01")}
saw |= {"someone else": turn(bo, 300)}
# Loaded again, the rules forget what was spent and keep the seed the room server knows.
run(f"{folder}/hywt-turn-quota")
saw |= {"again": spent(), "turn again": turn(ann, 20), "relay alone": proxy(bo, 1_100_000)}
saw |= {"relay over": spent()}
print(json.dumps(saw))
"""


def rootly() -> list[str] | None:
    """What a command that needs root starts with here; None where there is no root."""
    if not all(shutil.which(tool) for tool in ("nft", "ip", "unshare")):
        return None
    if os.geteuid() == 0:
        return []
    asked = ["sudo", "-n"]
    may = shutil.which("sudo") and subprocess.run([*asked, "true"], capture_output=True)
    return asked if may and may.returncode == 0 else None


@needs_bash
def test_turn_and_the_relay_draw_on_one_allowance(tmp_path) -> None:
    root = rootly() if os.name != "nt" else None
    if root is None:
        pytest.skip("needs Linux, root, nft, and ip")
    for name in ("bin", "run"):
        (tmp_path / name).mkdir()
    small = {"HYWT_RELAY_PERSON_MB": "1"}
    once = generated("spent-script").replace("sleep 5", "exit 0")
    assert once != generated("spent-script")
    for name, script in (
        ("hywt-turn-quota", generated("quota-rules", **small)),
        ("hywt-spent", once),
        ("bin/id", '#!/bin/sh\n[ "$2" = turnserver ] && echo 901 || echo 902\n'),
    ):
        (tmp_path / name).write_text(script.replace("/run/hywt", f"{tmp_path}/run"), "utf-8")
        (tmp_path / name).chmod(0o755)
    done = subprocess.run(
        [*root, "unshare", "-n", sys.executable, "-c", ALLOWANCE, str(tmp_path)],
        text=True, capture_output=True, timeout=60,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    saw = json.loads(done.stdout)
    seed = Spent(tmp_path / "run", lambda: 0).seed
    assert seed is not None
    ann, bo = (mark(bytes([203, 0, 113, last]), seed).hex() for last in (9, 10))
    flood = saw.pop("flood after")
    assert saw == {
        "turn": 300, "half": [],
        # Neither alone has sent a megabyte, and together they have.
        "relay": 900_000, "all": [ann],
        # TURN stops there. The proxy's packets carry the room's messages too, so they go on,
        # and the room server, which reads the list, stops relaying.
        "turn after": 0, "relay after": 5000,
        # Finding a direct route costs next to nothing and goes on.
        "stun after": 20,
        "someone else": 300,
        "again": [], "turn again": 20,
        "relay alone": 1_100_000, "relay over": [bo],
    }  # fmt: skip
    assert flood < 200


@needs_bash
def test_the_room_server_is_told_who_has_had_their_allowance() -> None:
    unit, script = generated("spent-unit"), SETUP.read_text("utf-8")
    subprocess.run([BASH, "-n", "-c", generated("spent-script")], check=True)
    # It reads the firewall and can do nothing else as root.
    assert "CapabilityBoundingSet=CAP_NET_ADMIN\n" in unit
    assert "Group=hywt\n" in unit and "UMask=0027\n" in unit
    environment = script.split("room_environment() {", 1)[1].split("\n}\n", 1)[0]
    assert "HYWT_SPENT_DIR=/run/hywt\n" in environment
    assert "HYWT_RELAY_PERSON_MB=${HYWT_RELAY_PERSON_MB}\n" in environment
    # The seed is there when the room server starts.
    after = re.search(r"^After=(.+)$", generated("unit"), re.M)[1].split()
    assert "hywt-turn-quota.service" in after


@needs_bash
def test_the_room_server_runs_as_its_own_user_with_settings_it_reads() -> None:
    unit = generated("unit")
    assert "User=hywt" in unit and "NoNewPrivileges=yes" in unit and "ProtectSystem=strict" in unit
    script = SETUP.read_text("utf-8")
    block = script.split("room_environment() {", 1)[1].split("\n}\n", 1)[0]
    names = set(re.findall(r"^(HYWT_[A-Z_]+)=", block, re.MULTILINE))
    assert names <= set(DEFAULTS), names - set(DEFAULTS)
    assert {"HYWT_SITE", "HYWT_PROXY_HOPS", "HYWT_TURN_URLS", "HYWT_TURN_SECRET_FILE"} <= names
    assert "HYWT_BIND_ADDRESS=127.0.0.1" in block and "HYWT_PROXY_HOPS=1" in block


def test_the_room_server_accepts_what_the_machine_gives_it(tmp_path) -> None:
    secret = tmp_path / "turn.secret"
    secret.write_text("ab" * 32 + "\n", "ascii")
    host = MACHINE["HYWT_HOST"]
    config = from_environment(
        {
            "HYWT_SITE": "0",
            "HYWT_STUN_URLS": f"stun:{host}:3478",
            "HYWT_TURN_URLS": f"turn:{host}:3478?transport=udp",
            "HYWT_TURN_SECRET_FILE": str(secret),
            "HYWT_PROXY_HOPS": "1",
        }
    )
    assert config.error == ""
    assert config.turn_urls == (f"turn:{host}:3478?transport=udp",)


# Security updates and the restarts they need ---------------------------------------------------


@needs_bash
def test_updates_never_restart_the_machine_or_a_service_of_ours_by_themselves() -> None:
    """Ubuntu restarted the room server after updates to Expat and Python (Dec 8 and 17) and
    the machine at 09:00 UTC after libc (Dec 9), each time ending every open room."""
    settings = functions("machine_settings")
    assert 'Unattended-Upgrade::Automatic-Reboot "false";' in settings
    assert "Automatic-Reboot-Time" not in SETUP.read_text("utf-8")
    assert "restart_rules | write /etc/needrestart/conf.d/hywt.conf" in settings
    rules = generated("restart-rules")
    for service in ("hywt", "coturn", "caddy"):
        assert f"$nrconf{{override_rc}}{{qr(^{service}\\.service$)}} = 0;" in rules
    # Ubuntu still installs every night; only the restarts are left to hywt-updates.
    assert "apt-daily-upgrade.timer" not in SETUP.read_text("utf-8")
    assert "systemctl enable --now hywt-updates.timer" in settings
    # A restart unattended-upgrades already set for its hour is called off.
    assert "shutdown -c" in settings


PERL = shutil.which("perl")


@pytest.mark.skipif(PERL is None, reason="needs perl")
def test_needrestart_reads_the_rules_as_leaving_only_our_services_alone(tmp_path) -> None:
    """As needrestart 3.6 reads its conf.d and picks a service's restart in Ubuntu's mode."""
    (tmp_path / "hywt.conf").write_text(generated("restart-rules"), "utf-8")
    code = r"""
        our %nrconf = (override_rc => { qr(^dbus) => 0 });
        foreach my $fn (sort <$ARGV[0]/*.conf>) {
            my $cfg = do { local $/; open my $fh, $fn or die; <$fh> };
            eval $cfg; die $@ if $@;
        }
        foreach my $rc (@ARGV[1..$#ARGV]) {
            my $restart = 1;
            foreach my $re (keys %{$nrconf{override_rc}}) {
                next unless ($rc =~ /$re/);
                $restart = $nrconf{override_rc}->{$re};
                last;
            }
            print "$rc=$restart\n";
        }
    """
    services = ["hywt.service", "coturn.service", "caddy.service", "hywt-turn-quota.service",
                "hywt-updates.service", "dbus.service", "cron.service"]  # fmt: skip
    said = subprocess.run(
        [PERL, "-e", code, str(tmp_path), *services], text=True, capture_output=True, check=True
    ).stdout.split()
    assert said == [
        "hywt.service=0", "coturn.service=0", "caddy.service=0", "hywt-turn-quota.service=1",
        "hywt-updates.service=1", "dbus.service=0", "cron.service=1",
    ]  # fmt: skip


SYSTEMD_ANALYZE = shutil.which("systemd-analyze")


@pytest.mark.skipif(SYSTEMD_ANALYZE is None, reason="needs systemd-analyze")
def test_restarts_are_looked_for_each_quarter_hour_from_2_to_8_am_in_sloans_time() -> None:
    timer = generated("updates-timer")
    calendar = re.search(r"^OnCalendar=(.+)$", timer, re.M).group(1)

    def next_runs(base: str, count: int) -> list[str]:
        said = subprocess.run(
            [SYSTEMD_ANALYZE, "calendar", calendar, f"--base-time={base}",
             f"--iterations={count}"],
            text=True, capture_output=True, check=True, env={**os.environ, "TZ": "UTC"},
        ).stdout  # fmt: skip
        return re.findall(r"\d\d:\d\d:\d\d UTC", said)

    # 2 AM Eastern is 07:00 UTC in winter and 06:00 UTC in summer; the last look is at 7:45.
    assert next_runs("2026-12-22 00:00 UTC", 2) == ["07:00:00 UTC", "07:15:00 UTC"]
    assert next_runs("2027-07-01 00:00 UTC", 1) == ["06:00:00 UTC"]
    assert next_runs("2026-12-22 12:30 UTC", 1) == ["12:45:00 UTC"]
    assert next_runs("2026-12-22 12:45 UTC", 1) == ["07:00:00 UTC"]
    # And 3 AM, when a restart that has waited a night goes ahead, is one of them.
    assert "LATE_TIME=0300\n" in generated("updates-script")
    assert "WAIT_DAYS=1\n" in generated("updates-script")


def test_quiet_reads_the_counts_the_room_server_reports() -> None:
    stats = (FOLDER.parents[1] / "server" / "hywt" / "rooms.py").read_text("utf-8")
    script = generated("updates-script") if BASH else ""
    for key in ("rooms", "signal_sockets", "media_sockets"):
        assert f'"{key}":' in stats
        assert not script or f'held["{key}"]' in script


class Machine:
    """The restart script as generated, run with stand-ins for systemctl, curl, needrestart and
    date that answer as told and write down what they were asked to do."""

    def __init__(self, folder: Path, **settings: str) -> None:
        self.folder = folder
        self.waiting = folder / "restart-waiting"
        self.reboot_required = folder / "reboot-required"
        self.coturn_next = folder / "coturn-next"
        script = generated("updates-script", **settings)
        assert "COTURN_NEXT=/opt/hywt/coturn-next\n" in script
        script = script.replace("COTURN_NEXT=/opt/hywt", f"COTURN_NEXT={folder}")
        script = script.replace("WAITING=/var/lib/hywt/restart-waiting", f"WAITING={self.waiting}")
        script = script.replace(
            "REBOOT_REQUIRED=/run/reboot-required", f"REBOOT_REQUIRED={self.reboot_required}"
        )
        self.script = folder / "hywt-updates"
        self.script.write_text(script, "utf-8")
        bin_ = folder / "bin"
        bin_.mkdir()
        self.log = folder / "asked"
        stand_ins = {
            "systemctl": f"""echo "systemctl $*" >> {self.log}
case "$*" in
  "is-active --quiet hywt.service") [ -z "${{ROOM_SERVER_DOWN:-}}" ] ;;
  "is-active --quiet apt-daily-upgrade.service") [ -n "${{INSTALLING:-}}" ] ;;
  *) exit 0 ;;
esac""",
            "curl": '[ -n "${HEALTH_SAYS:-}" ] || exit 7\nprintf %s "$HEALTH_SAYS"',
            "needrestart": f'echo "needrestart $*" >> {self.log}\nprintf "%b" "${{STALE:-}}"',
            "hywt-turn-update": f'echo "hywt-turn-update $*" >> {self.log}\n'
            f"rm {self.coturn_next}\nexit ${{SWITCH_FAILS:-0}}",
            "date": 'case "$*" in "+%s") echo "$NOW" ;; "+%H%M") echo "$TZ $HOUR" >&2; '
            'echo "$HOUR" ;; *) exit 1 ;; esac',
        }
        for name, body in stand_ins.items():
            (bin_ / name).write_text(f"#!/bin/bash\n{body}\n", "utf-8")
            (bin_ / name).chmod(0o755)
        self.path = f"{bin_}:{os.environ['PATH']}"

    def run(
        self,
        *,
        rooms: int = 0,
        hour: str = "0300",
        waited_hours: float | None = None,
        stale: tuple[str, ...] = (),
        reboot: bool = False,
        **env: str,
    ) -> list[str]:
        # What the script touches has the real time: the stand-in for date answers with it.
        now = int(datetime.datetime.now(datetime.UTC).timestamp())
        if waited_hours is not None:
            self.waiting.touch()
            os.utime(self.waiting, (now - waited_hours * 3600,) * 2)
        if reboot:
            self.reboot_required.touch()
        health = {"rooms": rooms, "members": 2 * rooms, "signal_sockets": 2 * rooms,
                  "media_sockets": rooms, "media_bytes_sent": 5}  # fmt: skip
        self.log.write_text("", "utf-8")
        done = subprocess.run(
            [BASH, str(self.script)],
            env={"PATH": self.path, "NOW": str(now), "HOUR": hour,
                 "HEALTH_SAYS": json.dumps(health),
                 "STALE": "".join(f"NEEDRESTART-SVC: {name}\\n" for name in stale), **env},
            text=True, capture_output=True, check=True,
        )  # fmt: skip
        self.said = done.stdout
        self.zone = done.stderr
        return [
            line
            for line in self.log.read_text("utf-8").splitlines()
            if not line.startswith(("systemctl is-active", "needrestart -b"))
        ]


@needs_bash
def test_nothing_waiting_restarts_nothing(tmp_path) -> None:
    machine = Machine(tmp_path)
    assert machine.run(waited_hours=30) == []
    assert not machine.waiting.exists()
    # Services of the machine's own that needrestart defers are Ubuntu's to leave as they are.
    assert machine.run(stale=("networkd-dispatcher.service", "unattended-upgrades.service")) == []
    assert not machine.waiting.exists()


@needs_bash
def test_with_no_room_open_the_services_the_updates_need_restarted_are(tmp_path) -> None:
    machine = Machine(tmp_path)
    asked = machine.run(stale=("caddy.service", "hywt.service", "unattended-upgrades.service"))
    assert asked == ["systemctl restart caddy.service hywt.service"]
    assert not machine.waiting.exists()
    assert "2 services" in machine.said


@needs_bash
def test_with_no_room_open_a_machine_that_needs_a_restart_restarts(tmp_path) -> None:
    machine = Machine(tmp_path)
    assert machine.run(reboot=True, stale=("hywt.service",), hour="0215") == ["systemctl reboot"]
    assert not machine.waiting.exists()


@needs_bash
def test_while_a_room_is_open_the_restart_waits_and_its_wait_is_counted(tmp_path) -> None:
    machine = Machine(tmp_path)
    assert machine.run(rooms=1, reboot=True, hour="0200") == []
    assert machine.waiting.exists()
    assert "a room is open" in machine.said
    first = machine.waiting.stat().st_mtime
    # Later looks the same night keep the time it was first found waiting.
    assert machine.run(rooms=1, reboot=True, hour="0300") == []
    assert machine.waiting.stat().st_mtime == first
    # And it is made at the first look with no room open.
    assert machine.run(rooms=0, hour="0545") == ["systemctl reboot"]


@needs_bash
def test_a_restart_that_waited_since_the_night_before_goes_ahead_at_3_am(tmp_path) -> None:
    """Sloan, 2026-12-22: "After 1 day at 3 am"."""
    machine = Machine(tmp_path)
    assert machine.run(rooms=3, stale=("hywt.service",), waited_hours=24.5, hour="0245") == []
    assert machine.run(rooms=3, stale=("hywt.service",), waited_hours=24.75, hour="0300") == [
        "systemctl restart hywt.service"
    ]
    assert "America/Indiana/Indianapolis 0300" in machine.zone
    assert "waited 1 nights" in machine.said
    assert not machine.waiting.exists()
    # The night before's first look came as late as 7:45: the next night's 3 AM still counts.
    late = machine.run(rooms=1, reboot=True, waited_hours=19.25, hour="0300")
    assert late == ["systemctl reboot"]
    # Found waiting at 2 AM the same night is not a night of waiting.
    assert machine.run(rooms=1, reboot=True, waited_hours=1, hour="0300") == []
    assert machine.run(rooms=1, reboot=True, waited_hours=5, hour="0700") == []


@needs_bash
def test_with_no_wait_set_a_restart_waits_as_long_as_rooms_are_open(tmp_path) -> None:
    machine = Machine(tmp_path, HYWT_UPDATE_WAIT_DAYS="0")
    assert machine.run(rooms=1, reboot=True, waited_hours=24 * 30, hour="0300") == []


@needs_bash
def test_a_room_server_that_does_not_answer_may_hold_rooms_and_one_that_is_down_holds_none(
    tmp_path,
) -> None:
    machine = Machine(tmp_path)
    assert machine.run(stale=("coturn.service",), hour="0200", HEALTH_SAYS="") == []
    assert machine.run(stale=("coturn.service",), hour="0200", HEALTH_SAYS="{}") == []
    assert machine.run(stale=("coturn.service",), rooms=1, ROOM_SERVER_DOWN="yes") == [
        "systemctl restart coturn.service"
    ]


@needs_bash
def test_an_install_under_way_is_left_to_finish(tmp_path) -> None:
    machine = Machine(tmp_path)
    assert machine.run(reboot=True, stale=("hywt.service",), INSTALLING="yes") == []
    assert "needrestart" not in machine.log.read_text("utf-8")


@needs_bash
def test_a_later_coturn_that_is_ready_waits_for_the_rooms_as_any_restart_does(tmp_path) -> None:
    machine = Machine(tmp_path)
    machine.coturn_next.symlink_to("coturn/4.20.0-aaaaaaaaaaaa")
    assert machine.run(rooms=1, hour="0200") == [] and machine.waiting.exists()
    assert machine.run(rooms=1, waited_hours=25, hour="0245") == []
    assert machine.run(rooms=1, waited_hours=25, hour="0300") == ["hywt-turn-update switch"]
    assert not machine.waiting.exists()
    # It is the restart coturn needed, so there is no second one, whether it worked or not.
    for fails in ("0", "1"):
        machine.coturn_next.symlink_to("coturn/4.20.0-aaaaaaaaaaaa")
        assert machine.run(stale=("caddy.service", "coturn.service"), SWITCH_FAILS=fails) == [
            "hywt-turn-update switch",
            "systemctl restart caddy.service",
        ]
    machine.coturn_next.symlink_to("coturn/4.20.0-aaaaaaaaaaaa")
    assert machine.run(reboot=True) == ["hywt-turn-update switch", "systemctl reboot"]


@needs_bash
def test_the_restart_script_is_valid_bash() -> None:
    subprocess.run([BASH, "-n", "-c", generated("updates-script")], check=True)


# The Terraform --------------------------------------------------------------------------------


def terraform_code() -> str:
    return "\n".join(path.read_text("utf-8") for path in sorted(FOLDER.glob("*.tf")))


def test_nothing_in_azure_is_asked_to_log_visitors_or_hold_the_machines_logs() -> None:
    code = terraform_code()
    for unwanted in (
        "azurerm_monitor_diagnostic_setting",
        "azurerm_log_analytics_workspace",
        "azurerm_virtual_machine_extension",
        "azurerm_network_watcher_flow_log",
        "boot_diagnostics",
    ):
        assert unwanted not in code, unwanted


def test_the_internet_reaches_the_web_ports_and_the_turn_port_and_nothing_else() -> None:
    code = (FOLDER / "main.tf").read_text("utf-8")
    allowed = re.findall(
        r'access\s+=\s+"Allow"\s+protocol\s+=\s+"(\w+)"[^}]*?destination_port_ranges?\s+=\s+(\S.*)',
        code,
    )
    assert allowed == [("Tcp", '["80", "443"]'), ("Udp", '"3478"')]
    assert '"22"' not in code and "3389" not in code


def test_there_is_one_machine_the_free_page_plan_and_a_budget_that_warns() -> None:
    code = terraform_code()
    assert code.count('resource "azurerm_linux_virtual_machine"') == 1
    assert "scale_set" not in code and "autoscale" not in code
    assert 'sku_tier            = "Free"' in code
    assert 'resource "azurerm_consumption_budget_resource_group"' in code
    assert re.search(r'variable "vm_size" \{[^}]*default\s+= "Standard_B2als_v2"', code)
    # Nothing here belongs to, or reads from, another project's resources.
    assert not re.search(r'^\s*data "azurerm_', code, re.MULTILINE)


def test_the_provider_lock_is_committed() -> None:
    lock = (FOLDER / ".terraform.lock.hcl").read_text("utf-8")
    for provider in ("hashicorp/azurerm", "hashicorp/random"):
        assert f'provider "registry.terraform.io/{provider}"' in lock
    code = (FOLDER / "versions.tf").read_text("utf-8")
    assert sorted(re.findall(r'source\s+= "(.+)"', code)) == [
        "hashicorp/azurerm",
        "hashicorp/random",
    ]


# The domain script ----------------------------------------------------------------------------


class Dynu:
    """Stands in for Dynu's API with one account."""

    def __init__(self, domains: list[dict] | None = None, records: list[dict] | None = None):
        self.domains = domains or []
        self.records = records or []
        self.calls: list[tuple] = []

    def __call__(self, method: str, path: str, body: dict | None = None) -> dict:
        self.calls.append((method, path, body))
        if (method, path) == ("GET", "/dns"):
            return {"domains": self.domains}
        if (method, path) == ("POST", "/dns"):
            self.domains.append({"id": 7, **(body or {})})
        elif method == "POST" and path == "/dns/7":
            self.domains[0].update(body or {})
        elif method == "GET" and path == "/dns/7/record":
            return {"dnsRecords": self.records}
        elif method == "POST" and path == "/dns/7/record":
            self.records.append(dict(body or {}))
        return {}


LIVE = {"id": 7, "name": "watch.example.org", "ipv4Address": "198.51.100.5", "ipv4": True,
        "ipv6": False, "ttl": 120}  # fmt: skip


def test_proving_a_name_adds_the_txt_record_and_leaves_its_address_alone() -> None:
    account = Dynu([dict(LIVE)])
    changed = dynu.prove("watch.example.org", "token-1", "203.0.113.9", account)
    assert len(changed) == 1 and "TXT" in changed[0]
    assert account.records == [
        {
            "nodeName": "",
            "recordType": "TXT",
            "ttl": 120,
            "state": True,
            "group": "",
            "textData": "token-1",
        }
    ]
    assert account.domains[0]["ipv4Address"] == "198.51.100.5"
    assert dynu.prove("watch.example.org", "token-1", "203.0.113.9", account) == []


def test_moving_a_name_points_it_at_the_page_once() -> None:
    account = Dynu([dict(LIVE)])
    assert dynu.move("watch.example.org", "203.0.113.9", account) == [
        "Pointed watch.example.org at 203.0.113.9."
    ]
    assert account.domains[0]["ipv4Address"] == "203.0.113.9"
    assert dynu.move("watch.example.org", "203.0.113.9", account) == []


def test_a_name_is_not_moved_before_azure_has_checked_it(capsys) -> None:
    account = Dynu([dict(LIVE)])
    azure = {"proof": "token-1", "address": "203.0.113.9", "ready": ""}
    code = dynu.main(
        ["watch.example.org", "--move"], lambda: azure, lambda key: account, lambda: "k"
    )
    assert code == 3 and account.calls == []
    assert "not finished checking" in capsys.readouterr().err
    azure["ready"] = "watch.example.org"
    # Azure no longer gives the proof value for a name it has checked.
    azure["proof"] = ""
    assert (
        dynu.main(["watch.example.org", "--move"], lambda: azure, lambda key: account, lambda: "k")
        == 0
    )
    assert account.domains[0]["ipv4Address"] == "203.0.113.9"
