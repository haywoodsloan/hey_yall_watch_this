"""Whose connection is whose: the anonymous key the limits are counted under."""

from __future__ import annotations

import unittest

from hywt.visitors import UNKNOWN, Visitors, mark, mark_of

PROXY = ("10.0.0.7", 44321)


class VisitorsTest(unittest.TestCase):
    def test_a_direct_connection_is_its_own_address_whatever_port_it_used(self) -> None:
        visitors = Visitors()
        home = visitors.of(("203.0.113.9", 50000))
        self.assertEqual(home, visitors.of(("203.0.113.9", 50001)))
        self.assertNotEqual(home, visitors.of(("203.0.113.10", 50000)))

    def test_without_a_proxy_the_forwarded_header_is_ignored(self) -> None:
        visitors = Visitors()
        self.assertEqual(
            visitors.of(("203.0.113.9", 1), ["198.51.100.1"]), visitors.of(("203.0.113.9", 2))
        )

    def test_behind_one_proxy_the_visitor_is_the_last_address_in_the_header(self) -> None:
        visitors = Visitors(proxy_hops=1)
        real = visitors.of(PROXY, ["198.51.100.77"])
        self.assertNotEqual(real, visitors.of(PROXY))
        self.assertEqual(real, visitors.of(("10.0.0.8", 1), ["198.51.100.77"]))
        # A client can write anything it likes to the left of what the proxy appended.
        self.assertEqual(real, visitors.of(PROXY, ["1.2.3.4, 5.6.7.8, 198.51.100.77"]))
        self.assertEqual(real, visitors.of(PROXY, ["1.2.3.4", "junk , 198.51.100.77 "]))
        self.assertNotEqual(real, visitors.of(PROXY, ["198.51.100.77, 1.2.3.4"]))

    def test_behind_two_proxies_the_visitor_is_the_second_from_the_end(self) -> None:
        visitors = Visitors(proxy_hops=2)
        real = visitors.of(PROXY, ["198.51.100.77, 10.1.1.1"])
        self.assertEqual(real, visitors.of(PROXY, ["9.9.9.9, 198.51.100.77, 10.2.2.2"]))
        # Fewer entries than proxies: the first is all there is to go by.
        self.assertEqual(real, visitors.of(PROXY, ["198.51.100.77"]))

    def test_a_header_that_names_no_address_falls_back_to_the_connection(self) -> None:
        visitors = Visitors(proxy_hops=1)
        for header in (["not-an-address"], [" , "], [""], []):
            self.assertEqual(visitors.of(PROXY, header), visitors.of(PROXY), header)

    def test_ports_brackets_and_mapped_addresses_are_the_same_visitor(self) -> None:
        visitors = Visitors(proxy_hops=1)
        real = visitors.of(PROXY, ["198.51.100.77"])
        for spelling in ("198.51.100.77:4433", "::ffff:198.51.100.77", "[::ffff:198.51.100.77]:9"):
            self.assertEqual(visitors.of(PROXY, [spelling]), real, spelling)

    def test_an_ipv6_visitor_is_its_slash_64(self) -> None:
        visitors = Visitors(proxy_hops=1)
        home = visitors.of(PROXY, ["2001:db8:1:2::1"])
        self.assertEqual(home, visitors.of(PROXY, ["2001:db8:1:2:ffff:ffff:ffff:ffff"]))
        self.assertEqual(home, visitors.of(PROXY, ["[2001:db8:1:2::9]:443"]))
        self.assertEqual(home, visitors.of(("2001:db8:1:2::5%eth0", 1, 0, 0)))
        self.assertNotEqual(home, visitors.of(PROXY, ["2001:db8:1:3::1"]))

    def test_a_connection_with_no_readable_address_is_unknown(self) -> None:
        visitors = Visitors()
        for peer in (None, "/run/hywt.sock", (), ("",), 7):
            self.assertEqual(visitors.of(peer), UNKNOWN, peer)

    def test_with_the_firewalls_seed_a_key_ends_in_the_firewalls_mark(self) -> None:
        visitors = Visitors(proxy_hops=1, seed=12345)
        ann = visitors.of(("127.0.0.1", 1), ["203.0.113.9"])
        self.assertEqual(mark_of(ann), mark(bytes([203, 0, 113, 9]), 12345))
        self.assertEqual(ann, visitors.of(("127.0.0.1", 2), ["203.0.113.9"]))
        # The firewall counts only IPv4, and without its seed there is nothing to match.
        self.assertEqual(mark_of(visitors.of(("127.0.0.1", 1), ["2001:db8::1"])), b"")
        self.assertEqual(mark_of(Visitors().of(("203.0.113.9", 1))), b"")
        self.assertEqual(mark_of(UNKNOWN), b"")

    def test_a_key_holds_no_address_and_differs_every_start(self) -> None:
        key = Visitors().of(("203.0.113.9", 1))
        self.assertEqual(len(key), 8)
        self.assertNotIn(b"203", key)
        self.assertNotIn(bytes((203, 0, 113, 9)), key)
        self.assertNotEqual(key, Visitors().of(("203.0.113.9", 1)))


if __name__ == "__main__":
    unittest.main()
