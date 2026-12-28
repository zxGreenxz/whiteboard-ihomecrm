"""Credential lifecycle with the real SDK, encrypted in memory, fake issuer only."""
import unittest
from cryptography.fernet import Fernet
from ownerhealth.common import Stop
from ownerhealth.credentials import Sealed
from ownerhealth.coros import Owner, silence
from fake_coros import FakeCoros
from test_link import day, show

ORIGIN = "https://mcpus.coros.com"


class CredentialTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        silence()
        self.fake = FakeCoros()
        self.vault = Sealed(Fernet.generate_key())

    def owner(self):
        return Owner(ORIGIN, transport=self.fake.transport)

    async def fixture(self):
        o = self.owner()
        with self.assertRaises(Stop):
            o.export()
        await o.link(show, accepted=True)
        with self.assertRaises(Stop):
            o.export()
        await o.catalog()
        value = self.vault.encode(o.origin, o.export())
        self.assertNotIn(o.issued[1].access_token.encode(), value)
        o.forget()
        self.assertTrue(self.fake.alive)
        self.assertFalse(self.fake.calls)
        return value

    async def test_reopen(self):
        value = await self.fixture()
        origin, record = self.vault.decode(value)
        self.assertEqual(origin, ORIGIN)
        o = self.owner()
        self.assertIn("steps", await o.restore(record))
        self.assertFalse(self.fake.calls)
        result = await o.read(["steps"], day(), approved=True, zone_confirmed=True)
        self.assertTrue(result["steps"])
        self.assertTrue(await o.disconnect())
        self.assertFalse(self.fake.alive)

    async def test_revoke_with_no_prior_discovery(self):
        _, record = self.vault.decode(await self.fixture())
        before = len(self.fake.requests)
        o = self.owner()
        o.stage_revoke(record)
        with self.assertRaises(Stop):
            await o.read(["steps"], day(), approved=True, zone_confirmed=True)
        self.fake.deny_revoke = True
        self.assertFalse(await o.disconnect())
        self.fake.deny_revoke = False
        self.assertTrue(await o.disconnect(retry=True))
        self.assertEqual(self.fake.requests[before:], ["POST /oauth2/revoke"] * 2)
        self.assertFalse(self.fake.alive)

    async def test_cross_region(self):
        _, record = self.vault.decode(await self.fixture())
        o = Owner("https://mcpeu.coros.com", transport=self.fake.transport)
        with self.assertRaises(Stop):
            o.stage_revoke(record)
        self.assertIsNone(o.issued)
        self.assertFalse(self.fake.calls)

    def test_only_recover_known_version_and_origin(self):
        good = self.vault.encode(ORIGIN, "fake")
        self.assertEqual(self.vault.decode(good), (ORIGIN, "fake"))
        for bad in (b"", good[:-10], good[2:], "str", None, b"x" * 100000,
                    Sealed(Fernet.generate_key()).encode(ORIGIN, "other")):
            with self.assertRaisesRegex(Stop, "^storage$"):
                self.vault.decode(bad)
        for host, record in (("https://unrelated.invalid", "bad"), (ORIGIN, ""), (ORIGIN, 5)):
            with self.assertRaisesRegex(Stop, "^storage$"):
                self.vault.encode(host, record)
