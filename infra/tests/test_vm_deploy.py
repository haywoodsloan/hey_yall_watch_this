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
import tarfile
from pathlib import Path

import pytest
from hywt.config import DEFAULTS, from_environment
from hywt.static import SECURITY_HEADERS

FOLDER = Path(__file__).resolve().parents[1] / "azure-vm"
SETUP = FOLDER / "host" / "setup.sh"


def load(name: str):
    spec = importlib.util.spec_from_file_location(f"hywt_vm_{name}", FOLDER / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


deploy = load("deploy")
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


@pytest.fixture
def answering(monkeypatch):
    monkeypatch.setattr(deploy, "answers", lambda server, page: None)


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


def test_the_deployment_waits_for_the_server_and_the_page_to_answer() -> None:
    asked: list[str] = []
    replies = iter([(0, b""), (200, b'{"rooms":0}'), (200, b"old page"), (200, b"wss://s.example")])

    def fetch(url: str) -> tuple[int, bytes]:
        asked.append(url)
        return next(replies)

    deploy.answers("s.example", "https://p.example/", fetch, lambda seconds: None)
    assert asked == ["https://s.example/healthz"] * 2 + ["https://p.example/"] * 2
    with pytest.raises(deploy.Stopped):
        deploy.answers("s.example", "https://p.example/", lambda url: (502, b""), lambda s: None)


def test_destroy_removes_everything_and_sends_nothing() -> None:
    run = Recorder()
    assert deploy.deploy(arguments("--destroy", "--yes"), run, NOW) == ""
    assert run.started() == ["terraform init -input=false", "terraform destroy -auto-approve"]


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
    "HYWT_TURN_MB": "15000",
    "HYWT_TURN_DAYS": "3",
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
    assert '[ "$before" = "$RELEASE" ] || changed=yes' in script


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
    program = f"/opt/hywt/coturn/{version}-{checksum[:12]}/bin/turnserver"
    assert f"ExecStart=\nExecStart={program} -c /etc/turnserver.conf --pidfile=\n" in unit
    assert "/usr/bin/turnserver" not in unit
    assert "User=" not in unit and "Type=" not in unit
    assert "Requires=hywt-turn-quota.service" in unit
    assert "meta skuid != $user return" in generated("quota-rules")
    script = SETUP.read_text(encoding="utf-8")
    assert "coturn.git" in re.search(r"^COTURN_SOURCE=(\S+)$", script, re.M).group(1)
    # Ubuntu's package is still installed, for that unit and user.
    order = script.split("\ninstall_everything() {", 1)[1].split("\n}\n", 1)[0]
    assert "\tpackages caddy coturn nftables python3-venv curl\n" in order


@needs_bash
def test_a_new_pin_is_what_restarts_the_turn_server_and_nothing_else_does(tmp_path) -> None:
    """The unit names the build's folder, and a changed unit file is what restarts coturn:
    the same pin writes the same file, so a deployment that leaves it alone restarts nothing."""
    version, checksum = pinned()
    assert generated("turn-unit") == generated("turn-unit")
    later = tmp_path / "setup.sh"
    for change in (
        (f"COTURN_VERSION={version}", "COTURN_VERSION=99.0.0"),
        (f"COTURN_SHA256={checksum}", f"COTURN_SHA256={'0' * 64}"),
    ):
        later.write_text(SETUP.read_text("utf-8").replace(*change), "utf-8", newline="\n")
        other = subprocess.run(
            [BASH, str(later), "turn-unit"], text=True, capture_output=True, check=True
        ).stdout
        assert other != generated("turn-unit")
    script = SETUP.read_text(encoding="utf-8")
    server = functions("turn_server")
    assert 'turn_unit | write "$addition" 0644 root:root changed' in server
    assert "turn_config | write /etc/turnserver.conf 0640 root:turnserver changed" in server
    assert script.count("systemctl restart coturn.service") == 1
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
    # The source is checked against the pin before any of it is unpacked or run.
    compile_ = functions("turn_compile")
    assert (
        compile_.index("sha256sum --check")
        < compile_.index("tar -xf")
        < compile_.index("./configure")
    )
    for unused in ("SQLITE", "PQ", "MYSQL", "MONGO", "HIREDIS", "PROMETHEUS", "SCTP"):
        assert f"TURN_NO_{unused}=1" in compile_
    # Then tried on a spare port, as coturn's user, before either file it reads is written.
    assert server.index("turn_accepts ") < server.index('write "$addition"')
    assert server.index("turn_accepts ") < server.index("write /etc/turnserver.conf")
    assert '"$((HYWT_TURN_PORT + 1))" turnserver' in server
    # And asked whether it answers once it runs.
    assert server.index("systemctl restart coturn.service") < server.index(
        'turn_answers "$HYWT_PRIVATE_IP" "$HYWT_TURN_PORT"'
    )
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
    (folder / "configure").write_text(
        "#!/bin/sh\n"
        "printf 'bin/turnserver:\\n\\tmkdir -p bin\\n"
        f'\\tprintf "#!/bin/sh\\\\necho {version}\\\\n" > $@\\n\\tchmod +x $@\\n\' > Makefile\n',
        "utf-8",
        newline="\n",
    )
    (folder / "configure").chmod(0o755)
    git("init", "-q", "-b", "master")
    git("add", "configure")
    git("commit", "-q", "-m", "a release")
    git("tag", "-a", "-m", version, version)
    packed = git("archive", "--format=tar", f"--prefix=coturn-{version}/", f"refs/tags/{version}")
    return f"file://{folder}", hashlib.sha256(packed).hexdigest()


def build(home: Path, version: str, checksum: str, source: str) -> subprocess.CompletedProcess:
    script = (
        "set -euo pipefail\n"
        'say() { printf \'%s\\n\' "$*"; }\nfail() { say "HYWT_FAILED $*"; exit 1; }\n'
        f"COTURN_VERSION={version}\nCOTURN_SHA256={checksum}\nCOTURN_SOURCE={source}\n"
        f'{functions("turn_compile", "turn_build")}\nturn_build "$1"\n'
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


@needs_bash
def test_the_proxy_writes_down_nothing_a_visitor_does() -> None:
    caddy = generated("caddy-config")
    assert re.search(r"log \{\s+exclude http\s+\}", caddy)
    assert "hywt-abc123.eastus2.cloudapp.azure.com {" in caddy
    assert "reverse_proxy 127.0.0.1:8080" in caddy
    # No site block asks for an access log.
    assert len(re.findall(r"\blog\b", re.sub(r"#.*", "", caddy))) == 1


@needs_bash
def test_the_firewall_counts_turn_data_by_a_keyed_hash_and_never_by_address() -> None:
    rules = generated("quota-rules")
    assert "quota over 15000 mbytes" in rules and "timeout 3d" in rules
    assert "type mark" in rules and "ipv4_addr" not in rules
    assert "jhash ip daddr mod 4294967295 seed $seed" in rules
    assert "/dev/urandom" in rules
    # What passes between two relays on the machine never leaves it, so it is not counted.
    assert "ip daddr { 127.0.0.0/8, 10.70.0.4 } return" in rules
    assert "quota over 6000 mbytes" in generated("quota-rules", HYWT_TURN_MB="6000")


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
