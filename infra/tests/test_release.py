"""What GitHub does with a commit on main whose tests passed: release.py's steps, the machine's side
of them (host/setup.sh), what Azure lets GitHub do (github.tf), and the workflow that runs it."""

from __future__ import annotations

import datetime
import io
import json
import os
import re
import subprocess
from pathlib import Path

import deploy
import pytest
import release
from hywt import feedback
from test_vm_deploy import BASH, FOLDER, functions, needs_bash

NOW = datetime.datetime(2026, 12, 28, 6, 7, 8, tzinfo=datetime.UTC)
WORKFLOWS = deploy.ROOT / ".github" / "workflows"
SERVER = "hywt-abc123.eastus2.cloudapp.azure.com"
IN_USE = {"rooms": 1, "signal_sockets": 2, "media_sockets": 0}
QUIET = {"rooms": 0, "signal_sockets": 0, "media_sockets": 0}


class Azure:
    """Stands in for `run`: remembers each command and answers as Azure and the machine would."""

    def __init__(self, *machine: str, applied: str | None = None, domain: str = "w.example.org"):
        self.commands: list[list[str]] = []
        self.environments: list[dict[str, str]] = []
        self.sent: list[str] = []
        self.words: list[str] = []
        self.machine = list(machine) or ["HYWT_OK tag=abc room_server_restarted=no"]
        self.answers = {
            "az group show": release.terraform_files() if applied is None else applied,
            "az network public-ip": SERVER,
            "az staticwebapp secrets": "page-token-do-not-print",
            "defaultHostname": "calm-sea-1.azurestaticapps.net",
            "customDomains[0]": domain,
            "git rev-parse --short=12": "0123456789ab",
        }

    def __call__(self, command, cwd=None, capture=False, env=None) -> str:
        command = list(command)
        self.commands.append(command)
        self.environments.append({**os.environ, **(env or {})})
        path = next((Path(word[1:]) for word in command if word.startswith("@/")), None)
        if command[:3] == ["az", "vm", "run-command"]:
            self.sent.append(path.read_text("utf-8"))
            return json.dumps({"value": [{"message": self.machine.pop(0)}]})
        if command[:2] == ["az", "login"]:
            self.words.append(path.read_text("utf-8"))
            return ""
        named = [answer for key, answer in self.answers.items() if key in " ".join(command)]
        return named[0] if named else ""

    def started(self) -> list[str]:
        return [" ".join(command[:3]) for command in self.commands]


@pytest.fixture(autouse=True)
def elsewhere(monkeypatch) -> list[str]:
    """Not on GitHub, with tests that passed and a site that serves what it is given. Returns what
    was asked of the tests and the site."""
    asked: list[str] = []
    for name in (*release.VOUCHERS, *release.FEEDBACK, "GITHUB_OUTPUT", "GITHUB_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(deploy, "tested", lambda run: asked.append("tests"))
    monkeypatch.setattr(deploy, "nightly", lambda run, now: "")
    monkeypatch.setattr(deploy, "answers", lambda server, page, built: asked.append(page))
    return asked


@pytest.fixture
def github(monkeypatch) -> list[str]:
    """On GitHub, whose word for the run is another one each time."""
    monkeypatch.setenv("ACTIONS_ID_TOKEN_REQUEST_URL", "https://vouch.example/token?v=1")
    monkeypatch.setenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "ask-with-this")
    monkeypatch.setenv("AZURE_CLIENT_ID", "client")
    monkeypatch.setenv("AZURE_TENANT_ID", "tenant")
    asked: list[str] = []

    def urlopen(request, timeout):
        assert request.get_header("Authorization") == "Bearer ask-with-this"
        asked.append(request.full_url)
        return io.BytesIO(json.dumps({"value": f"word-{len(asked)}"}).encode())

    monkeypatch.setattr(release.urllib.request, "urlopen", urlopen)
    return asked


def run_release(azure: Azure, looks=(), slept: list | None = None) -> str:
    left = iter(looks)

    def fetch(url: str) -> tuple[int, bytes]:
        assert url == f"https://{SERVER}/healthz"
        found = next(left)
        return found if isinstance(found, tuple) else (200, json.dumps(found).encode())

    return release.release("hywt", azure, NOW, fetch, ([] if slept is None else slept).append)


# The steps ------------------------------------------------------------------------------------


def test_a_release_goes_to_the_machine_then_to_the_page_and_never_to_terraform(elsewhere) -> None:
    azure = Azure()
    assert run_release(azure) == "https://w.example.org"
    assert azure.started() == [
        "az group show",
        "az network public-ip",
        "az staticwebapp show",
        "az staticwebapp show",
        "git rev-parse --short=12",
        "git status --porcelain",
        "az vm run-command",
        "az staticwebapp secrets",
        f"npx --yes {deploy.PAGE_TOOL}",
    ]
    assert elsewhere == ["tests", "https://calm-sea-1.azurestaticapps.net/"]
    sent = azure.sent[0]
    assert "export HYWT_KEEP_ROOMS='yes'" in sent and "export HYWT_TAG='0123456789ab'" in sent
    # The machine keeps what only Terraform knows; nothing here makes it up.
    assert "export HYWT_HOST=" not in sent and "export HYWT_ORIGINS=" not in sent
    assert azure.environments[-1]["SWA_CLI_DEPLOYMENT_TOKEN"] == "page-token-do-not-print"
    assert "page-token-do-not-print" not in json.dumps(azure.commands)
    # Without a name of its own the site is at Azure's.
    assert run_release(Azure(domain="")) == "https://calm-sea-1.azurestaticapps.net"


def test_a_release_the_tests_did_not_pass_reaches_nothing(monkeypatch) -> None:
    def failed(run) -> None:
        raise deploy.Stopped("The tests did not pass.")

    monkeypatch.setattr(deploy, "tested", failed)
    azure = Azure()
    with pytest.raises(deploy.Stopped):
        run_release(azure)
    assert azure.commands == []


def test_a_release_that_would_end_a_room_waits_and_the_page_waits_with_it() -> None:
    busy = "HYWT_BUSY tag=abc waits"
    azure = Azure(busy, busy, "HYWT_OK tag=abc room_server_restarted=yes")
    slept: list[float] = []
    # A room, a server that does not answer, one that says less than it should, and a quiet
    # moment; then someone opened a room before the machine was asked again.
    looks = [IN_USE, (0, b""), {"rooms": 0}, (200, b"<html>"), QUIET, IN_USE, QUIET]
    run_release(azure, looks, slept)
    assert slept == [release.ROOMS_LOOK_SECONDS] * 7
    commands = azure.started()
    assert commands.count("az vm run-command") == 3
    assert commands.index("az staticwebapp secrets") > commands.index("az vm run-command") + 2
    assert len(set(azure.sent)) == 1


def test_a_release_gives_up_on_rooms_that_never_end_before_github_ends_the_job() -> None:
    azure = Azure("HYWT_BUSY tag=abc waits")
    slept: list[float] = []
    with pytest.raises(deploy.Stopped, match="a room was open"):
        run_release(azure, iter(lambda: IN_USE, None), slept)
    assert sum(slept) == release.ROOMS_SECONDS
    assert not any(command[0] == "npx" for command in azure.commands)
    # With half an hour to spare for the release itself.
    limit = re.search(r"timeout-minutes: (\d+)", (WORKFLOWS / "deploy.yml").read_text("utf-8"))
    assert release.ROOMS_SECONDS / 60 + 30 <= int(limit[1]) <= 360


def test_a_machine_that_does_not_finish_stops_the_release_before_the_page() -> None:
    azure = Azure("HYWT_FAILED the room server did not start")
    with pytest.raises(deploy.Stopped):
        run_release(azure)
    assert not any(command[0] == "npx" for command in azure.commands)


def test_terraform_files_not_yet_applied_are_said_once_the_release_is_out(elsewhere) -> None:
    for applied in ("", "0" * 12):
        azure = Azure(applied=applied)
        with pytest.raises(deploy.Stopped, match=r"release is on the site.*deploy\.py"):
            run_release(azure)
        assert azure.commands[-1][0] == "npx"


def test_the_terraform_files_digest_follows_their_text_and_not_the_checkouts_line_endings(
    tmp_path,
) -> None:
    (tmp_path / "b.tf").write_bytes(b"two\n")
    (tmp_path / "a.tf").write_bytes(b"one\n")
    (tmp_path / "terraform.tfvars").write_bytes(b"mine\n")
    digest = release.terraform_files(tmp_path)
    # What main.tf's own expression makes of the same files (`terraform console`).
    assert digest == "c3f9c8c283a2"
    (tmp_path / "a.tf").write_bytes(b"one\r\n")
    assert release.terraform_files(tmp_path) == digest
    (tmp_path / "a.tf").write_bytes(b"1\n")
    assert release.terraform_files(tmp_path) != digest
    assert "merge(local.tags, { terraform = local.applied })" in (FOLDER / "main.tf").read_text()


# Signing in from GitHub -------------------------------------------------------------------------


def test_github_signs_in_without_a_password_and_again_after_a_wait(github, capsys) -> None:
    azure = Azure("HYWT_BUSY tag=abc waits", "HYWT_OK tag=abc")
    run_release(azure, [QUIET])
    assert github == ["https://vouch.example/token?v=1&audience=api://AzureADTokenExchange"] * 2
    assert azure.words == ["word-1", "word-2"]
    started = azure.started()
    assert started[0] == "az login --service-principal"
    assert started.index("az login --service-principal", 1) < len(started) - 1 - started[
        ::-1
    ].index("az vm run-command")
    # Its word is in no command, since commands are printed; nor is what Azure answers to it.
    assert "word-" not in json.dumps(azure.commands)
    assert azure.commands[0][-2:] == ["--output", "none"]
    assert "::add-mask::page-token-do-not-print" in capsys.readouterr().out


def test_the_upload_tool_gets_no_way_into_azure(github) -> None:
    azure = Azure()
    run_release(azure)
    started = azure.started()
    assert started.index("az logout") < started.index(f"npx --yes {deploy.PAGE_TOOL}")
    for name in release.VOUCHERS:
        assert name in azure.environments[0] and name not in azure.environments[-1]


def test_elsewhere_the_azure_cli_is_used_as_it_is_signed_in() -> None:
    azure = Azure()
    run_release(azure)
    assert not {"az login --service-principal", "az logout"} & set(azure.started())


def test_a_night_that_went_wrong_is_shown_on_the_run_and_stops_nothing(
    github, monkeypatch, capsys
) -> None:
    monkeypatch.setattr(deploy, "nightly", lambda run, now: "Look at this: it went wrong")
    assert run_release(Azure())
    assert "\n::warning::Look at this: it went wrong\n" in "\n" + capsys.readouterr().out


def test_the_workflow_is_told_the_sites_address(monkeypatch, tmp_path) -> None:
    told = tmp_path / "output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(told))
    monkeypatch.setattr(deploy, "missing_tools", lambda: ["terraform"])
    monkeypatch.setattr(release, "release", lambda name, run, now: f"https://{name}.example")
    assert release.main([]) == 0
    assert told.read_text("utf-8") == "url=https://hywt.example\n"


def test_github_is_asked_about_the_tests_as_whoever_the_run_is(monkeypatch) -> None:
    asked = []

    def urlopen(request, timeout):
        asked.append(request.get_header("Authorization"))
        raise OSError

    monkeypatch.setattr(deploy.urllib.request, "urlopen", urlopen)
    deploy.fetch("https://api.github.com/repos/a/b")
    monkeypatch.setenv("GITHUB_TOKEN", "read-only")
    deploy.fetch("https://api.github.com/repos/a/b")
    deploy.fetch(f"https://{SERVER}/healthz")
    assert asked == [None, "Bearer read-only", None]


# The machine's side -----------------------------------------------------------------------------

KEPT = {
    "HYWT_HOST": SERVER,
    "HYWT_PUBLIC_IP": "203.0.113.7",
    "HYWT_PRIVATE_IP": "10.70.0.4",
    "HYWT_ORIGINS": "https://a.example,https://b.example/$(id)' x",
    "HYWT_MAX_ROOMS": "9",
    "HYWT_MAX_MEMBERS": "8",
    "HYWT_RELAY_PERSON_MB": "7",
    "HYWT_RELAY_SERVER_MB_PER_DAY": "6",
}


def names_kept() -> list[str]:
    script = (FOLDER / "host" / "setup.sh").read_text("utf-8")
    return re.search(r"^KEPT_SETTINGS=\(([^)]+)\)$", script, re.M)[1].split()


def test_the_machine_keeps_every_setting_terraform_sends_it() -> None:
    outputs = (FOLDER / "outputs.tf").read_text("utf-8")
    sent = outputs.split('output "host_settings"', 1)[1]
    assert names_kept() == re.findall(r"^ +(HYWT_\w+) +=", sent, re.M) == list(KEPT)


def on_the_machine(folder: Path, body: str, **env: str) -> subprocess.CompletedProcess:
    """Runs functions of the setup script in `folder`, with the machine's own commands stood in."""
    named = functions(
        "fail", "write", "settings", "quiet", "feedback_key", "room_server_stale", "room_server"
    )
    script = f"""set -euo pipefail
shopt -s lastpipe
say() {{ printf '%s\\n' "$*"; }}
chown() {{ :; }}
systemctl() {{
	case "$1" in
		is-active) [ -z "${{DOWN:-}}" ] ;;
		restart) echo "restart $2" >> "{folder}/asked" ;;
	esac
}}
curl() {{ [ -n "${{SAYS:-}}" ] || return 7; printf %s "$SAYS"; }}
healthy() {{ echo '{{"rooms":3}}'; }}
unit() {{ echo "unit ${{UNIT:-}}"; }}
room_environment() {{ echo "env ${{HYWT_MAX_ROOMS:-}}"; }}
ROOT="{folder}" ETC="{folder}/etc" HEALTH=http://127.0.0.1/healthz HYWT_TAG=abc
HYWT_HOST="${{HYWT_HOST:-}}" HYWT_KEEP_ROOMS="${{HYWT_KEEP_ROOMS:-}}"
HYWT_FEEDBACK_APP="${{HYWT_FEEDBACK_APP:-}}" HYWT_FEEDBACK_KEY="${{HYWT_FEEDBACK_KEY:-}}"
ROOM_RESTARTED=no ROOMS_BEFORE=""
KEPT_SETTINGS=({" ".join(names_kept())})
{named.replace("/etc/systemd/system", str(folder))}
{body}
"""
    return subprocess.run(
        [BASH, "-c", script],
        env={"PATH": os.environ["PATH"], **env},
        text=True,
        capture_output=True,
    )


@needs_bash
def test_a_release_without_settings_runs_with_the_ones_the_machine_kept(tmp_path) -> None:
    show = 'settings\nfor name in "${KEPT_SETTINGS[@]}"; do echo "$name=${!name}"; done'
    never = on_the_machine(tmp_path, show)
    assert never.returncode == 1 and "run deploy.py once" in never.stdout
    want = [f"{name}={value}" for name, value in KEPT.items()]
    assert on_the_machine(tmp_path, show, **KEPT).stdout.splitlines() == want
    assert (tmp_path / "etc" / "settings").stat().st_mode & 0o777 == 0o600
    assert on_the_machine(tmp_path, show).stdout.splitlines() == want
    # What Terraform sends next replaces what was kept.
    on_the_machine(tmp_path, show, **{**KEPT, "HYWT_MAX_ROOMS": "10"})
    assert "HYWT_MAX_ROOMS=10" in on_the_machine(tmp_path, show).stdout


# The key that posts feedback ---------------------------------------------------------------------


def test_the_feedback_key_goes_from_the_repositorys_secrets_to_the_machine(monkeypatch) -> None:
    azure = Azure()
    run_release(azure)
    assert "export HYWT_FEEDBACK" not in azure.sent[0]
    monkeypatch.setenv("HYWT_FEEDBACK_APP", "123")
    monkeypatch.setenv("HYWT_FEEDBACK_KEY", "-----BEGIN\nabc'\n-----END\n")
    azure = Azure()
    run_release(azure)
    assert "export HYWT_FEEDBACK_APP='123'\n" in azure.sent[0]
    assert "export HYWT_FEEDBACK_KEY='-----BEGIN\nabc'\\''\n-----END'\n" in azure.sent[0]
    assert "BEGIN" not in json.dumps(azure.commands)
    step = (WORKFLOWS / "deploy.yml").read_text("utf-8").split("- name: Deploy\n", 1)[1]
    for name, secret in zip(release.FEEDBACK, ("FEEDBACK_APP_ID", "FEEDBACK_APP_KEY"), strict=True):
        assert f"{name}: ${{{{ secrets.{secret} }}}}\n" in step


@needs_bash
def test_the_machine_keeps_a_feedback_key_that_is_one_and_the_server_can_sign_with_it(
    tmp_path,
) -> None:
    made = ["openssl", "genrsa", "-traditional", "2048"]
    key = subprocess.run(made, capture_output=True, check=True, text=True).stdout.strip()
    (tmp_path / "etc").mkdir()
    kept = tmp_path / "etc" / "feedback.key"

    def send(app: str, key: str) -> str:
        sent = {"HYWT_FEEDBACK_APP": app, "HYWT_FEEDBACK_KEY": key}
        done = on_the_machine(tmp_path, "feedback_key", **sent)
        assert done.returncode == 0, done.stderr
        return done.stdout

    for app, text in (("", ""), ("123", ""), ("", key)):
        assert send(app, text) == "" and not kept.exists()
    for app, text in (("123", "nonsense"), ("1 23", key), ("12\n3", key)):
        said = send(app, text)
        assert said.startswith("Look at this: ") and not kept.exists()
        assert "nonsense" not in said
    # As GitHub keeps one that was pasted on Windows.
    assert send("123", key.replace("\n", "\r\n")) == ""
    assert kept.read_text("ascii") == f"123\n{key}\n"
    assert kept.stat().st_mode & 0o777 == 0o640
    assert feedback.app_word(kept, 0.0).count(".") == 2
    # A release that brings none leaves it.
    assert send("", "") == "" and kept.exists()
    setup = (FOLDER / "host" / "setup.sh").read_text("utf-8")
    assert "HYWT_FEEDBACK_KEY_FILE=${ETC}/feedback.key\n" in setup
    assert "\tfeedback_key\n\troom_server\n" in setup


class RoomServer:
    """A machine whose room server runs release `one`; `send` puts another there."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        (folder / "etc").mkdir()
        assert self.send("one") == ["restart hywt.service"]

    def send(self, name: str, health: dict | None = QUIET, keep: bool = False, **env: str) -> list:
        asked = self.folder / "asked"
        asked.unlink(missing_ok=True)
        body = f'RELEASE="{self.folder}/{name}" VENV="{self.folder}/venv-1"\nroom_server\n'
        done = on_the_machine(
            self.folder,
            body + 'echo "DONE restarted=$ROOM_RESTARTED"',
            SAYS="" if health is None else json.dumps(health),
            HYWT_KEEP_ROOMS="yes" if keep else "",
            **env,
        )
        assert done.returncode == 0, done.stderr
        self.said = done.stdout
        return asked.read_text("utf-8").splitlines() if asked.exists() else []

    def running(self) -> str:
        return Path(os.readlink(self.folder / "current")).name


@needs_bash
def test_a_release_told_to_keep_rooms_touches_nothing_while_one_is_open(tmp_path) -> None:
    machine = RoomServer(tmp_path)
    # A server that does not answer may hold rooms.
    for health in (IN_USE, {**QUIET, "media_sockets": 1}, None):
        # Twice: the first try must not make the second one think there is nothing to restart.
        for _ in range(2):
            assert machine.send("two", health, keep=True) == []
            assert deploy.BUSY in machine.said and "DONE" not in machine.said
            assert machine.running() == "one"
    assert machine.send("two", keep=True) == ["restart hywt.service"]
    assert machine.running() == "two" and "DONE restarted=yes" in machine.said


@needs_bash
def test_a_release_that_leaves_the_server_alone_goes_ahead_with_rooms_open(tmp_path) -> None:
    machine = RoomServer(tmp_path)
    assert machine.send("one", IN_USE, keep=True) == []
    assert "DONE restarted=no" in machine.said


@needs_bash
@pytest.mark.parametrize("change", [{"UNIT": "new"}, {"HYWT_MAX_ROOMS": "5"}])
def test_new_settings_restart_the_server_too_so_they_wait_as_well(tmp_path, change) -> None:
    machine = RoomServer(tmp_path)
    assert machine.send("one", IN_USE, keep=True, **change) == []
    assert deploy.BUSY in machine.said
    assert machine.send("one", keep=True, **change) == ["restart hywt.service"]
    assert machine.send("one", IN_USE, keep=True, **change) == []
    assert "DONE restarted=no" in machine.said


@needs_bash
def test_a_server_that_is_down_holds_no_room_and_deploy_py_does_not_wait(tmp_path) -> None:
    machine = RoomServer(tmp_path)
    assert machine.send("one", None, keep=True, DOWN="yes") == ["restart hywt.service"]
    assert machine.send("two", IN_USE) == ["restart hywt.service"]


# What GitHub may do -----------------------------------------------------------------------------


def test_azure_believes_only_main_and_lets_it_do_only_what_a_release_needs() -> None:
    code = (FOLDER / "github.tf").read_text("utf-8")
    assert re.findall(r"subject += (.+)", code) == [
        '"repo:${var.github_repository}:ref:refs/heads/main"'
    ]
    assert re.findall(r'"(Microsoft\.[^"]+)"', code) == [
        "Microsoft.Resources/subscriptions/resourceGroups/read",
        "Microsoft.Compute/virtualMachines/read",
        "Microsoft.Compute/virtualMachines/runCommand/action",
        "Microsoft.Network/publicIPAddresses/read",
        "Microsoft.Web/staticSites/read",
        "Microsoft.Web/staticSites/listSecrets/action",
    ]
    assert "role_definition_name" not in code
    assert re.findall(r"^ +scope += (\S+)", code, re.M) == ["azurerm_resource_group.site.id"] * 2
    # Nothing of it is made for someone who did not ask.
    assert code.count('\nresource "') == code.count('var.github_repository == "" ? 0 : 1')
    variables = (FOLDER / "variables.tf").read_text("utf-8")
    asked = variables.split('variable "github_repository"', 1)[1].split("\n}\n", 1)[0]
    assert re.search(r'default += ""', asked)


def test_the_workflow_deploys_main_after_its_tests_one_at_a_time() -> None:
    workflow = (WORKFLOWS / "deploy.yml").read_text("utf-8")
    tests = re.search(r"^name: (.+)$", (WORKFLOWS / deploy.TESTS).read_text("utf-8"), re.M)[1]
    assert f"workflows: [{tests}]\n    types: [completed]\n    branches: [main]\n" in workflow
    assert "pull_request" not in workflow
    # A pull request's branch may be called main as well: only a push that passed counts, for
    # the deployment and for its place in the line.
    passed = (
        "(github.event_name == 'workflow_dispatch' || (github.event.workflow_run.event == 'push' "
        "&& github.event.workflow_run.conclusion == 'success'))"
    )
    assert f"group: deploy-${{{{ {passed} && 'main' || github.run_id }}}}\n" in workflow
    assert "cancel-in-progress: false" in workflow
    head, first, second = re.split(r"\n  (?=(?:deploy|check):\n)", workflow)
    assert f"&& {passed} }}}}\n" in first
    # Only the job that needs it can have GitHub vouch for it, and none can write to GitHub.
    assert "id-token: write" in first and "id-token" not in head + second
    assert set(re.findall(r"[\w-]+: write", workflow)) == {"id-token: write"}
    assert "run: python3 -u infra/azure-vm/release.py\n" in first
    assert "tests/web/e2e/live.cjs" in second


@needs_bash
def test_the_newest_commit_that_passed_is_the_one_deployed(tmp_path) -> None:
    """Two commits are tested side by side, and the older one's tests may end last."""
    workflow = (WORKFLOWS / "deploy.yml").read_text("utf-8")
    step = workflow.split("- name: Pick the newest", 1)[1]
    script = re.search(r"run: \|\n((?: {10}.*\n)+)", step)[1].replace("\n          ", "\n").strip()
    repository = tmp_path / "repository"
    repository.mkdir()

    def git(*words: str, said: str = "") -> str:
        return subprocess.run(
            ["git", *words], cwd=repository, input=said, text=True, capture_output=True, check=True
        ).stdout.strip()

    git("init", "-q", "-b", "main")
    # More commits than a pipe holds the names of: the step once failed on whether `git rev-list`
    # was still writing when the answer was found.
    each = "commit refs/heads/main\ncommitter A <a@b.c> 0 +0000\ndata 1\nx\n"
    git("fast-import", "--quiet", said=each * 2000)
    commits = git("rev-list", "--reverse", "main").split()
    (tmp_path / "gh").write_text('#!/bin/sh\nprintf %s "$PASSED"\n', "utf-8")
    (tmp_path / "gh").chmod(0o755)

    def picked(came_for: str, *passed: str) -> str | None:
        git("checkout", "-q", "main")
        told = tmp_path / "told"
        told.write_text("", "utf-8")
        done = subprocess.run(
            [BASH, "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
            cwd=repository,
            env={**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "PASSED":
                 "\n".join(passed), "CAME_FOR": came_for, "GITHUB_OUTPUT": str(told),
                 "GITHUB_REPOSITORY": "someone/watch"},
            capture_output=True,
        )  # fmt: skip
        if done.returncode:
            return None
        assert told.read_text("utf-8") == f"commit={git('rev-parse', 'HEAD')}\n"
        return git("rev-parse", "HEAD")

    *_, older, newer, last = commits
    assert picked(older, older, newer) == newer
    assert picked(newer, older) == newer  # GitHub's list may not name the run that just ended.
    assert picked("", older, newer) == newer  # Started by hand.
    assert picked("", commits[0]) == commits[0]
    assert picked(last, "f" * 40) == last
    # None of main's commits passed, or what passed is not main's.
    assert picked("") is None and picked("", "f" * 40) is None
