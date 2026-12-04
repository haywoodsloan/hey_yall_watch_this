"""The Azure deploy script's steps, with every command recorded instead of run."""

from __future__ import annotations

import datetime
import importlib.util
import json
import re
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "azure" / "deploy.py"
spec = importlib.util.spec_from_file_location("hywt_deploy", SCRIPT)
assert spec is not None and spec.loader is not None
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)

NOW = datetime.datetime(2026, 12, 4, 5, 6, 7, tzinfo=datetime.UTC)


class Recorder:
    """Stands in for `run`: remembers each command and answers the ones that are read.
    `running` is the image tag of an app deployed earlier; without it nothing exists yet.
    `refuse` makes the apply that would make or move the app fail."""

    def __init__(
        self, dirty: str = "", git: bool = True, running: str = "", refuse: bool = False
    ) -> None:
        self.commands: list[list[str]] = []
        self.dirty = dirty
        self.git = git
        self.refuse = refuse
        self.outputs: dict[str, str] = {}
        self.tag = ""
        if running:
            self.apply(running)

    def apply(self, tag: str) -> None:
        self.tag = tag
        self.outputs = {
            "registry": "hywtabc123",
            "image_repository": "hywt",
            "resource_group": "hywt-rg",
            "app": "hywt",
            "url": "https://hywt.example.azurecontainerapps.io",
        }

    def __call__(self, command, cwd=None, capture=False) -> str:
        self.commands.append(list(command))
        if command[0] == "git" and not self.git:
            raise subprocess.CalledProcessError(128, command)
        if command[:2] == ["terraform", "apply"]:
            tag = next(part for part in command if part.startswith("image_tag=")).split("=")[1]
            if tag and self.refuse:
                raise subprocess.CalledProcessError(1, command)
            self.apply(tag)
        if command[:2] == ["terraform", "destroy"]:
            self.outputs, self.tag = {}, ""
        if command[:3] == ["terraform", "state", "list"]:
            resources = ["azurerm_container_registry.site"]
            return "\n".join(resources + (["azurerm_container_app.site[0]"] if self.tag else []))
        answers = {
            ("git", "rev-parse"): "0123456789ab",
            ("git", "status"): self.dirty,
            ("terraform", "output"): json.dumps(
                {name: {"value": value} for name, value in self.outputs.items()}
            ),
        }
        return answers.get((command[0], command[1]), "")

    def ran(self, *start: str) -> list[list[str]]:
        return [command for command in self.commands if command[: len(start)] == list(start)]


def test_a_deployment_makes_the_registry_builds_the_image_then_the_app() -> None:
    run = Recorder()
    url = deploy.deploy(deploy.parse([]), run, NOW)
    assert url == "https://hywt.example.azurecontainerapps.io"
    order = [command[:2] for command in run.commands if command[0] != "git"]
    assert order == [
        ["terraform", "init"],
        ["terraform", "output"],
        ["terraform", "apply"],
        ["terraform", "output"],
        ["az", "acr"],
        ["terraform", "state"],
        ["terraform", "apply"],
        ["terraform", "output"],
    ]
    first, second = run.ran("terraform", "apply")
    # The app is left out until its image exists, then made to run exactly that image.
    assert first[-2:] == ["-var", "image_tag="]
    assert second[-2:] == ["-var", "image_tag=0123456789ab"]
    (build,) = run.ran("az", "acr", "build")
    assert build[3:] == [
        "--registry",
        "hywtabc123",
        "--image",
        "hywt:0123456789ab",
        "--file",
        "server/Dockerfile",
        ".",
    ]
    assert "-auto-approve" not in first, "Terraform asks before changing anything by default"


def test_a_new_version_moves_the_running_app_without_taking_it_down() -> None:
    run = Recorder(running="0000aaaa1111")
    url = deploy.deploy(deploy.parse([]), run, NOW)
    assert url == "https://hywt.example.azurecontainerapps.io"
    # An apply with an empty tag would remove the app, so once it runs there is only the
    # apply that names the new image.
    (apply,) = run.ran("terraform", "apply")
    assert apply[-2:] == ["-var", "image_tag=0123456789ab"]
    assert run.tag == "0123456789ab"
    assert len(run.ran("az", "acr", "build")) == 1


def test_a_first_app_that_cannot_be_made_says_how_to_clear_what_it_left(capsys) -> None:
    with pytest.raises(subprocess.CalledProcessError):
        deploy.deploy(deploy.parse([]), Recorder(refuse=True), NOW)
    hint = capsys.readouterr().err
    assert "az containerapp delete --name hywt --resource-group hywt-rg --yes" in hint

    # An app that already runs is in Terraform's state, so there is nothing to clear.
    with pytest.raises(subprocess.CalledProcessError):
        deploy.deploy(deploy.parse([]), Recorder(running="0000aaaa1111", refuse=True), NOW)
    assert capsys.readouterr().err == ""


def test_yes_and_passed_options_reach_every_apply() -> None:
    run = Recorder()
    deploy.deploy(deploy.parse(["--yes", "--", "-var", "location=westeurope"]), run, NOW)
    for apply in run.ran("terraform", "apply"):
        assert apply[-1] == "-auto-approve"
        assert apply[-3:-1] == ["-var", "location=westeurope"]


def test_docker_builds_and_pushes_from_this_machine() -> None:
    run = Recorder()
    deploy.deploy(deploy.parse(["--builder", "docker", "--tag", "v1"]), run, NOW)
    image = "hywtabc123.azurecr.io/hywt:v1"
    assert run.ran("az", "acr", "login") == [["az", "acr", "login", "--name", "hywtabc123"]]
    assert run.ran("docker", "build") == [
        ["docker", "build", "-f", "server/Dockerfile", "-t", image, "."]
    ]
    assert run.ran("docker", "push") == [["docker", "push", image]]
    assert not run.ran("az", "acr", "build")
    assert not run.ran("git"), "a tag given by hand needs no commit"


def test_destroy_removes_everything_and_builds_nothing() -> None:
    run = Recorder()
    assert deploy.deploy(deploy.parse(["--destroy", "--yes"]), run, NOW) == ""
    assert [command[:2] for command in run.commands] == [
        ["terraform", "init"],
        ["terraform", "destroy"],
    ]
    assert run.commands[-1][-1] == "-auto-approve"


def test_the_tag_is_the_commit_or_tells_uncommitted_builds_apart() -> None:
    assert deploy.image_tag(Recorder(), NOW) == "0123456789ab"
    assert deploy.image_tag(Recorder(dirty=" M web/index.html"), NOW) == (
        "0123456789ab-20261204050607"
    )
    assert deploy.image_tag(Recorder(git=False), NOW) == "20261204050607"


def test_a_program_is_started_by_the_whole_name_the_path_gives_it(monkeypatch) -> None:
    # On Windows `az` is `az.cmd`, which starts only when it is named in full.
    found = {"az": r"C:\Azure\CLI2\wbin\az.cmd"}
    started: list[list[str]] = []

    def start(command, **options):
        started.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=" abc \n")

    monkeypatch.setattr(deploy.shutil, "which", found.get)
    monkeypatch.setattr(deploy.subprocess, "run", start)
    assert deploy.run(["az", "account", "show"], capture=True) == "abc"
    deploy.run(["terraform", "init"])
    assert started == [[found["az"], "account", "show"], ["terraform", "init"]]


def test_missing_tools_are_named_before_anything_runs() -> None:
    have = {"az": "/usr/bin/az"}
    assert deploy.missing_tools("acr", have.get) == ["terraform"]
    assert deploy.missing_tools("docker", have.get) == ["terraform", "docker"]
    assert deploy.missing_tools("acr", lambda tool: f"/bin/{tool}") == []


def test_the_dockerfile_the_script_names_exists_and_serves_the_site() -> None:
    dockerfile = deploy.ROOT / deploy.DOCKERFILE
    text = dockerfile.read_text()
    assert "COPY web ./web" in text
    assert "--require-hashes" in text
    # The app's port in Terraform is the port the image listens on.
    terraform = (deploy.HERE / "main.tf").read_text()
    assert "HYWT_PORT=8080" in text and "target_port                = 8080" in terraform
    # The script looks for the app in Terraform's state under this address.
    kind, name = deploy.APP.split(".")
    assert f'resource "{kind}" "{name}"' in terraform


def test_the_app_is_given_only_settings_the_server_reads_and_a_relay_held_back() -> None:
    from hywt.config import DEFAULTS

    terraform = (deploy.HERE / "main.tf").read_text()
    names = set(re.findall(r'name\s*=\s*"(HYWT_[A-Z_]+)"', terraform))
    assert {"HYWT_RELAY_FULL_QUALITY", "HYWT_RELAY_DAILY_MB"} <= names
    assert names <= set(DEFAULTS)
    # Relayed data is billed per GB, so the hosted site holds it back unless told otherwise.
    variables = (deploy.HERE / "variables.tf").read_text()

    def default(name: str) -> str:
        block = variables.split(f'variable "{name}"')[1].split("\nvariable ")[0]
        return re.search(r"default\s*=\s*(\S+)", block).group(1)

    assert default("relay_full_quality") == "false"
    assert float(default("relay_daily_gb")) > 0
    assert float(default("budget")) > 0
    # Thirty days of logs at the daily cap stay inside the 5 GB a month that is free.
    assert 0 < float(default("log_daily_gb")) * 31 <= 5


def test_the_provider_lock_is_committed_for_every_platform_people_deploy_from() -> None:
    # Without it `terraform init` writes one, the tree counts as changed, and the image tag
    # gains a timestamp instead of naming the commit alone.
    lock = (deploy.HERE / ".terraform.lock.hcl").read_text()
    for provider in ("hashicorp/azurerm", "hashicorp/random"):
        block = lock.split(f'provider "registry.terraform.io/{provider}"')[1].split("}")[0]
        # One h1 checksum per platform: Windows, Linux, and macOS on both kinds of chip.
        assert block.count('"h1:') == 4, provider
        assert '"zh:' in block, provider
