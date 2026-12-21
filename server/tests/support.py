"""Fakes the server's tests share."""

from __future__ import annotations

from typing import Any

from hywt import protocol
from hywt.media_relay import STATE_OPEN


class Clock:
    """A clock tests move by hand."""

    def __init__(self, now_ms: int = 0) -> None:
        self.now_ms = now_ms

    def __call__(self) -> int:
        return self.now_ms


class FakeSocket:
    """An in-memory stand-in for the transport's Peer."""

    def __init__(self, state: int = STATE_OPEN) -> None:
        self.state = state
        self.inbox: list[bytes] = []
        self.sent: list[bytes] = []
        self.closed = 0
        self.accept_sends = True
        # The close code this side closed with, and bytes sent but not yet on the network.
        self.sent_close_code: int | None = None
        self.pending = 0
        # The code the client closes with once `state` says closed: None for a socket lost.
        self.client_close_code: int | None = 1000

    def poll(self) -> None:
        pass

    def ready_state(self) -> int:
        return self.state

    def available_packet_count(self) -> int:
        return len(self.inbox)

    def get_packet(self) -> bytes:
        return self.inbox.pop(0) if self.inbox else b""

    def put_packet(self, data: bytes) -> bool:
        if not self.accept_sends:
            return False
        self.sent.append(data)
        return True

    def put_text(self, text: bytes) -> bool:
        return self.put_packet(text)

    def close(self, code: int = 1000) -> None:
        self.closed += 1
        self.state = 2
        self.sent_close_code = code

    def pending_bytes(self) -> int:
        return self.pending

    def close_code(self) -> int | None:
        return self.client_close_code if self.state != STATE_OPEN else None

    def messages(self) -> list[dict[str, Any]]:
        return [protocol.decode(data) for data in self.sent]

    def messages_of(self, type_name: str) -> list[dict[str, Any]]:
        return [message for message in self.messages() if message.get("type") == type_name]

    def last(self, type_name: str) -> dict[str, Any]:
        found = self.messages_of(type_name)
        return found[-1] if found else {}
