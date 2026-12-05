"""The Dynu script's requests, answered by a pretend Dynu instead of the real one."""

from __future__ import annotations

import importlib.util
import io
import json
import urllib.error
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "azure" / "dynu.py"
spec = importlib.util.spec_from_file_location("hywt_dynu", SCRIPT)
assert spec is not None and spec.loader is not None
dynu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dynu)

NAME = "watchthis.mywire.org"
ADDRESS = "203.0.113.7"
PROOF = "0123ABCD" * 8
SECRET = "not-a-real-key-5f2c"
OUTPUTS = {"ingress_ip": ADDRESS, "domain_verification_id": PROOF}


class Dynu:
    """Stands in for `call`: an account's names and their records, and every request made.
    `taken` are names someone else already has."""

    def __init__(self, taken: tuple[str, ...] = ()) -> None:
        self.domains: list[dict] = []
        self.records: dict[int, list[dict]] = {}
        self.taken = taken
        self.requests: list[tuple[str, str, dict | None]] = []

    def have(self, name: str, **fields) -> dict:
        domain = {"id": 100 + len(self.domains), "name": name, "ttl": 120, **fields}
        self.domains.append(domain)
        self.records[domain["id"]] = []
        return domain

    def __call__(self, method: str, path: str, body: dict | None = None) -> dict:
        self.requests.append((method, path, body))
        parts = path.strip("/").split("/")
        if (method, path) == ("GET", "/dns"):
            return {"statusCode": 200, "domains": [dict(domain) for domain in self.domains]}
        if (method, path) == ("POST", "/dns"):
            if body["name"] in self.taken:
                raise dynu.Refused("Dynu said no to POST /dns: Argument Exception, taken")
            self.have(**body)
            return {"statusCode": 200}
        domain = next(entry for entry in self.domains if entry["id"] == int(parts[1]))
        records = self.records[domain["id"]]
        if method == "GET" and parts[2:] == ["record"]:
            return {"statusCode": 200, "dnsRecords": [dict(record) for record in records]}
        if method == "POST" and len(parts) == 2:
            domain.update(body)
        elif method == "POST" and parts[2:] == ["record"]:
            records.append({"id": 900 + len(records), **body})
        elif method == "POST" and parts[2] == "record":
            next(record for record in records if record["id"] == int(parts[3])).update(body)
        else:
            raise AssertionError(f"an unexpected request: {method} {path}")
        return {"statusCode": 200}

    def wrote(self) -> list[tuple[str, str]]:
        return [(method, path) for method, path, _ in self.requests if method != "GET"]


def test_a_new_name_is_made_with_the_sites_address_and_azures_proof() -> None:
    account = Dynu()
    changed = dynu.point(NAME, ADDRESS, PROOF, account)
    assert changed == [
        f"Made {NAME}, pointing at {ADDRESS}.",
        f"Made the TXT record asuid.{NAME}.",
    ]
    (domain,) = account.domains
    assert (domain["name"], domain["ipv4Address"]) == (NAME, ADDRESS)
    # The site has no IPv6 address, so the name must not get one.
    assert domain["ipv4"] is True and domain["ipv6"] is False
    (record,) = account.records[domain["id"]]
    assert (record["nodeName"], record["recordType"], record["textData"]) == ("asuid", "TXT", PROOF)
    assert record["state"] is True


def test_running_it_again_changes_nothing() -> None:
    account = Dynu()
    dynu.point(NAME, ADDRESS, PROOF, account)
    account.requests.clear()
    assert dynu.point(NAME, ADDRESS, PROOF, account) == []
    assert account.wrote() == []


def test_a_name_left_pointing_elsewhere_is_corrected_and_keeps_its_other_settings() -> None:
    account = Dynu()
    account.have("other.mywire.org", ipv4Address="198.51.100.1", ipv4=True, ipv6=False)
    domain = account.have(
        NAME,
        group="home",
        ipv4Address="198.51.100.2",
        ipv6Address="2001:db8::2",
        ipv4=True,
        ipv6=True,
    )
    account.records[domain["id"]] += [
        {"id": 7, "nodeName": "", "recordType": "TXT", "textData": "v=spf1 -all", "state": True},
        {"id": 8, "nodeName": "asuid", "recordType": "TXT", "textData": "old", "state": True},
    ]
    changed = dynu.point(NAME, ADDRESS, PROOF, account)
    assert changed == [f"Pointed {NAME} at {ADDRESS}.", f"Corrected the TXT record asuid.{NAME}."]
    assert account.wrote() == [
        ("POST", f"/dns/{domain['id']}"),
        ("POST", f"/dns/{domain['id']}/record/8"),
    ]
    assert (domain["ipv4Address"], domain["ipv6"], domain["group"]) == (ADDRESS, False, "home")
    other, proof = account.records[domain["id"]]
    assert other["textData"] == "v=spf1 -all", "a record that is not Azure's proof is left alone"
    assert proof["textData"] == PROOF
    assert account.domains[0]["ipv4Address"] == "198.51.100.1", "another name is left alone"


def test_a_record_that_was_switched_off_is_switched_back_on() -> None:
    account = Dynu()
    dynu.point(NAME, ADDRESS, PROOF, account)
    (record,) = account.records[account.domains[0]["id"]]
    record["state"] = False
    assert dynu.point(NAME, ADDRESS, PROOF, account) == [f"Corrected the TXT record asuid.{NAME}."]
    assert record["state"] is True


def run_main(capsys, *argv: str, key: str = SECRET, outputs=OUTPUTS, account=None):
    status = dynu.main(list(argv), lambda: outputs, lambda _key: account or Dynu(), lambda: key)
    printed = capsys.readouterr()
    assert SECRET not in printed.out + printed.err
    return status, printed


def test_the_script_says_what_it_did_and_what_to_do_next(capsys) -> None:
    status, printed = run_main(capsys, NAME)
    assert status == 0
    assert f"Made {NAME}, pointing at {ADDRESS}." in printed.out
    assert f'custom_domain = "{NAME}"' in printed.out


def test_a_name_someone_else_has_is_reported_in_dynus_words(capsys) -> None:
    status, printed = run_main(capsys, NAME, account=Dynu(taken=(NAME,)))
    assert status == 1
    assert "Argument Exception, taken" in printed.err


def test_it_stops_before_asking_dynu_without_a_name_a_key_or_a_deployment(capsys) -> None:
    account = Dynu()
    for argv in ([], [NAME, "second.mywire.org"], ["https://watch.example.com"], ["Watch.Org"]):
        assert run_main(capsys, *argv, account=account)[0] == 2
    status, printed = run_main(capsys, NAME, key="", account=account)
    assert status == 2 and "dynu.key" in printed.err
    status, printed = run_main(capsys, NAME, outputs={"url": "https://x"}, account=account)
    assert status == 1 and "deploy.py" in printed.err
    assert account.requests == []


def test_the_key_is_the_saved_files_line_or_typed_unseen_when_someone_is_there(tmp_path) -> None:
    def never(prompt: str) -> str:
        raise AssertionError("a saved key needs no question")

    # Notepad may start the file with a byte-order mark and end it with a line break.
    saved = tmp_path / "dynu.key"
    saved.write_bytes(b"\xef\xbb\xbf" + SECRET.encode() + b"\r\n")
    assert dynu.saved_key(saved, never, lambda: True) == SECRET
    saved.write_bytes(b"\r\n")
    assert dynu.saved_key(saved, never, lambda: True) == ""

    asked = []

    def ask(prompt: str) -> str:
        asked.append(prompt)
        return f" {SECRET} "

    missing = tmp_path / "none.key"
    assert dynu.saved_key(missing, ask, lambda: True) == SECRET
    assert len(asked) == 1
    # With nobody at a terminal there is no one to ask, and the wait would never end.
    assert dynu.saved_key(missing, never, lambda: False) == ""


def test_the_key_file_is_one_git_ignores() -> None:
    assert dynu.KEY_FILE.parent == dynu.HERE
    ignored = (dynu.HERE.parents[1] / ".gitignore").read_text().split()
    assert dynu.KEY_FILE.name in ignored


class Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def test_the_key_goes_to_dynu_in_a_header_and_every_request_has_a_deadline() -> None:
    sent = []

    def send(request, timeout):
        sent.append((request, timeout))
        return Answer(b'{"statusCode": 200, "domains": []}')

    call = dynu.caller(SECRET, send)
    assert call("GET", "/dns") == {"statusCode": 200, "domains": []}
    call("POST", "/dns", {"name": NAME})
    (first, deadline), (second, _) = sent
    assert first.full_url == "https://api.dynu.com/v2/dns" and first.get_method() == "GET"
    assert first.get_header("Api-key") == SECRET
    assert SECRET not in first.full_url
    assert 0 < deadline <= 60
    assert second.get_method() == "POST" and json.loads(second.data) == {"name": NAME}


def test_a_refusal_carries_dynus_reason_and_never_the_key() -> None:
    def refuse(request, timeout):
        body = b'{"statusCode": 401, "type": "Authentication Exception", "message": "Failed."}'
        raise urllib.error.HTTPError(request.full_url, 401, "Unauthorized", {}, io.BytesIO(body))

    with pytest.raises(dynu.Refused) as refusal:
        dynu.caller(SECRET, refuse)("GET", "/dns")
    assert "Authentication Exception, Failed." in str(refusal.value)
    assert SECRET not in str(refusal.value)

    def nested(request, timeout):
        return Answer(b'{"exception": {"statusCode": 501, "type": "Argument", "message": "No"}}')

    with pytest.raises(dynu.Refused, match="Argument, No"):
        dynu.caller(SECRET, nested)("POST", "/dns", {})

    def unreachable(request, timeout):
        raise urllib.error.URLError("no route")

    with pytest.raises(dynu.Refused, match="could not be reached"):
        dynu.caller(SECRET, unreachable)("GET", "/dns")


def test_the_values_it_reads_are_outputs_terraform_gives() -> None:
    outputs = (dynu.HERE / "outputs.tf").read_text()
    for name in OUTPUTS:
        assert f'output "{name}"' in outputs
    # The record's name is where Azure looks: asuid.<the custom domain>.
    assert dynu.PROOF_NODE == "asuid"
