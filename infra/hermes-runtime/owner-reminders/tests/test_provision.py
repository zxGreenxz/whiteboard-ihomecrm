from pathlib import Path
from unittest.mock import patch
import hashlib
import json
import os
import tempfile
import unittest

from ops.provision import derive, provision
from plugin.runtime import NAME, current
from plugin.store import DB_NAME, StoreError


CHANNEL = dict(accountId="12345678-1234-4123-8123-123456789abc", ownUid="111", pairedUid="222",
               mainUid="222", profile="owner", generation="abcdef12-1234-4123-8123-123456789abc")
PUBLIC = {"channel": CHANNEL, "basic_user": "fixture-owner"}


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        directory = Path(tmp.name).resolve()
        self.home = directory / ".hermes/profiles/owner"
        self.home.mkdir(mode=0o700, parents=True)
        self.package = self.home / "plugins" / NAME
        self.package.mkdir(parents=True, mode=0o700)
        for f in ("__init__.py", "plugin.yaml", "store.py", "identity.py", "runtime.py", "actions.py",
                  "receipts.py", "task_report.py", "times.py", "zalo.py"):
            (self.package / f).touch()
        self.base = self.home / "plugin-data" / NAME
        self.base.parent.mkdir(mode=0o700)
        self.permits = directory / "permits"
        self.permits.mkdir()
        self.enterContext(patch("ops.provision.PERMITS", self.permits))
        self.enterContext(patch("plugin.runtime.PERMITS", self.permits))
        self.enterContext(patch("plugin.runtime.checked_home", return_value=self.home))

    def test_validation_is_dry_and_initialized_application_reopens_without_send_permission(self):
        self.assertFalse(provision(self.home, PUBLIC)["initialized"])
        self.assertFalse(self.base.exists())
        self.assertFalse((self.package / "owner.json").exists())
        self.assertEqual(provision(self.home, PUBLIC, apply=True), {"ready": True, "initialized": True, "delivery": "off"})
        store, armed = current(self.home)
        self.assertFalse(armed)
        self.assertEqual(store.bindings["push"], "")
        principal = json.loads((self.package / "dashboard.json").read_text())["principal"]
        expected = hashlib.sha256(b"basic\0fixture-owner").hexdigest()[:32]
        self.assertEqual(principal, "principal:dashboard:" + expected)
        for path in [self.package / "owner.json", self.package / "dashboard.json", self.base / DB_NAME]:
            if path.suffix == ".json":
                self.assertNotIn(PUBLIC["basic_user"], path.read_text())
                self.assertNotIn(CHANNEL["accountId"], path.read_text())
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        if os.name == "posix":
            self.assertEqual(self.base.stat().st_mode & 0o777, 0o700)
        with self.assertRaisesRegex(StoreError, "already_provisioned"):
            provision(self.home, PUBLIC, apply=True)
        (self.base / DB_NAME).unlink()
        with self.assertRaisesRegex(StoreError, "already_provisioned"):
            provision(self.home, PUBLIC, apply=True)
        self.assertFalse((self.base / DB_NAME).exists())

    def test_only_validated_public_owner_fields_are_accepted(self):
        for fields in [PUBLIC | {"basic_user": " invalid"}, PUBLIC | {"basic_user": ""},
                       PUBLIC | {"password": "not-a-field"}, PUBLIC | {"basic_user": "a\nb"}]:
            with self.assertRaises(ValueError):
                derive(fields)
        for changes in [{"profile": "manager"}, {"mainUid": "333"}, {"pairedUid": "111"},
                        {"extra": "private"}, {"generation": "unknown"}]:
            with self.assertRaises(ValueError):
                derive(PUBLIC | {"channel": CHANNEL | changes})
        self.assertFalse(self.base.exists())

    def test_armed_or_partial_install_requires_manual_inspection(self):
        permit = self.permits / "push.json"
        permit.touch()
        with self.assertRaisesRegex(StoreError, "armed"):
            provision(self.home, PUBLIC, apply=True)
        permit.unlink()
        (self.package / "dashboard.json").touch()
        with self.assertRaisesRegex(StoreError, "already_provisioned"):
            provision(self.home, PUBLIC, apply=True)
        self.assertFalse(self.base.exists())
