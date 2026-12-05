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


def test_the_app_is_given_only_settings_the_server_reads() -> None:
    from hywt.config import DEFAULTS

    terraform = (deploy.HERE / "main.tf").read_text()
    names = set(re.findall(r'name\s*=\s*"(HYWT_[A-Z_]+)"', terraform))
    assert "HYWT_ALLOWED_ORIGINS" in names
    assert names <= set(DEFAULTS)


def test_the_server_is_told_about_the_proxy_so_each_visitor_has_its_own_limits() -> None:
    # Behind Container Apps every connection comes from its ingress; the visitor's address is
    # the last entry of X-Forwarded-For. Left at 0, everyone would share one allowance.
    terraform = (deploy.HERE / "main.tf").read_text()
    block = terraform.split('name  = "HYWT_PROXY_HOPS"')[1].split("}")[0]
    assert re.search(r'value\s*=\s*"1"', block)
    assert "HYWT_RELAY_PERSON_MB_PER_DAY" in terraform
    variables = (deploy.HERE / "variables.tf").read_text()
    person = variables.split('variable "relay_gb_per_person_day"')[1].split("\nvariable ")[0]
    everyone = variables.split('variable "relay_gb_per_day"')[1].split("\nvariable ")[0]
    assert float(re.search(r"default\s*=\s*(\S+)", person).group(1)) > 0
    # Per-person limits only, by the owner's choice: the server-wide one is off unless set.
    assert float(re.search(r"default\s*=\s*(\S+)", everyone).group(1)) == 0


def test_the_ingress_shuts_out_only_the_addresses_listed_and_none_by_default() -> None:
    # Azure takes rules of one kind: a single Allow rule would shut out everyone else.
    terraform = (deploy.HERE / "main.tf").read_text()
    rules = terraform.split('dynamic "ip_security_restriction"')[1].split("\n    }")[0]
    assert "for_each = var.blocked_addresses" in rules
    assert re.findall(r'action\s*=\s*"(\w+)"', terraform) == ["Deny"]
    variables = (deploy.HERE / "variables.tf").read_text()
    blocked = variables.split('variable "blocked_addresses"')[1].split("\nvariable ")[0]
    assert re.search(r"default\s*=\s*\[\]", blocked)


def test_a_custom_domain_is_off_by_default_and_its_pages_may_use_the_server() -> None:
    variables = (deploy.HERE / "variables.tf").read_text()
    domain = variables.split('variable "custom_domain"')[1].split("\nvariable ")[0]
    assert re.search(r'default\s*=\s*""', domain)
    terraform = (deploy.HERE / "main.tf").read_text()
    # The server refuses WebSockets from a page whose origin it was not told about.
    origins = re.search(r"\n  origins\s*=\s*(.+)", terraform).group(1)
    assert "local.origin" in origins and "local.domain_origin" in origins
    assert re.search(r'domain_origin\s*=.*"https://\$\{var\.custom_domain\}"', terraform)
    # The script prints the address people should use.
    outputs = (deploy.HERE / "outputs.tf").read_text()
    url = outputs.split('output "url"')[1].split("\noutput ")[0]
    assert "var.custom_domain" in url and "local.origin" in url


def test_a_custom_domain_gets_its_certificate_in_the_order_azure_allows() -> None:
    terraform = (deploy.HERE / "main.tf").read_text()

    def resource(kind: str, name: str) -> str:
        return terraform.split(f'resource "{kind}" "{name}"')[1].split("\nresource ")[0]

    name = resource("azurerm_container_app_custom_domain", "site")
    certificate = resource("azurerm_container_app_environment_managed_certificate", "site")
    binding = resource("terraform_data", "domain_binding")
    # None of it exists without a domain, or before the app does.
    for block in (name, certificate, binding):
        assert "count = local.domain_count" in block
    assert re.search(r'domain_count\s*=.*custom_domain != "".*image_tag != ""', terraform)
    # Azure issues a certificate only for a name an app already has, and binds it after.
    assert "depends_on = [azurerm_container_app_custom_domain.site]" in certificate
    create, destroy = binding.split('provisioner "local-exec"')[1:]
    assert "az containerapp hostname bind" in create and "when" not in create
    assert "azurerm_container_app_environment_managed_certificate.site[0].id" in binding
    # The binding is made outside the name's resource, which must not undo it.
    assert "ignore_changes = [certificate_binding_type" in name
    # Azure will not delete a bound certificate, and Terraform deletes it before the name.
    assert re.search(r"when\s*=\s*destroy", destroy)
    assert "az containerapp hostname delete" in destroy
    assert "var." not in destroy and "azurerm_" not in destroy, "destroy may only read self"


def test_nothing_in_azure_is_asked_to_log_visitors_requests() -> None:
    # Container Apps logs each request with its visitor's address (ContainerAppHTTPLogs)
    # only when a diagnostic setting asks for it. The site keeps no such record.
    for path in deploy.HERE.glob("*.tf"):
        code = "\n".join(
            line for line in path.read_text().splitlines() if not line.lstrip().startswith("#")
        )
        assert "azurerm_monitor_diagnostic_setting" not in code, path.name
        assert "ContainerAppHTTPLogs" not in code, path.name
        assert "azure-monitor" not in code, path.name


def test_the_site_warns_about_its_cost_and_keeps_logs_inside_the_free_allowance() -> None:
    terraform = (deploy.HERE / "main.tf").read_text()
    assert 'resource "azurerm_consumption_budget_resource_group" "site"' in terraform
    variables = (deploy.HERE / "variables.tf").read_text()

    def default(name: str) -> float:
        block = variables.split(f'variable "{name}"')[1].split("\nvariable ")[0]
        return float(re.search(r"default\s*=\s*(\S+)", block).group(1))

    assert default("budget") > 0
    # A month of logs at the daily cap stays inside the 5 GB that is free.
    assert 0 < default("log_daily_gb") * 31 <= 5


def test_the_provider_lock_is_committed_for_every_platform_people_deploy_from() -> None:
    # Without it `terraform init` writes one, the tree counts as changed, and the image tag
    # gains a timestamp instead of naming the commit alone.
    lock = (deploy.HERE / ".terraform.lock.hcl").read_text()
    for provider in ("hashicorp/azurerm", "hashicorp/random"):
        block = lock.split(f'provider "registry.terraform.io/{provider}"')[1].split("}")[0]
        # One h1 checksum per platform: Windows, Linux, and macOS on both kinds of chip.
        assert block.count('"h1:') == 4, provider
        assert '"zh:' in block, provider
