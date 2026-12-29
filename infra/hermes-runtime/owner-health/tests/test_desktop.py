"""An installation is checked without touching a credential, window or real checkout."""
from hashlib import sha256
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from desktop import relay, ssh_worker, start
from ops import admin_stdio as wire


class Installation(unittest.TestCase):
    def test_worker_uses_the_shared_paramiko_connect_signature(self):
        # A permissive **kwargs mock hid a TypeError before any network call on Paramiko 5.
        class AtConnect(Exception):
            pass

        def connect(hostname, *, port, username, password, allow_agent, look_for_keys,
                    timeout, banner_timeout, auth_timeout):
            self.assertEqual([hostname, port, username, password], login)
            self.assertIs(allow_agent, False)
            self.assertIs(look_for_keys, False)
            self.assertEqual((timeout, banner_timeout, auth_timeout), (12, 15, 15))
            raise AtConnect

        login = ["offline.invalid", 2222, "fixture", "unused"]
        stream = io.BytesIO(json.dumps(login).encode() + b'\n{"op":"status"}\n')
        runtime = SimpleNamespace(platform="win32", flags=SimpleNamespace(isolated=1),
                                  dont_write_bytecode=True, argv=["worker"],
                                  stdin=SimpleNamespace(buffer=SimpleNamespace(raw=stream)))
        library = MagicMock()
        client = library.SSHClient.return_value.__enter__.return_value
        client.connect.side_effect = connect
        with (patch.dict(sys.modules, paramiko=library), patch.object(ssh_worker, "sys", runtime),
              patch.object(ssh_worker, "logging"), patch.object(ssh_worker, "threading"),
              self.assertRaises(AtConnect)):
            ssh_worker.main()
        client.connect.assert_called_once()
        client.load_host_keys.assert_called_once()
        client.set_missing_host_key_policy.assert_called_once_with(library.RejectPolicy.return_value)
        client.exec_command.assert_not_called()

    def test_helper_is_bound_to_the_final_wire_bytes(self):
        helper = Path(__file__).resolve().parents[1] / "ops/admin_stdio.py"
        self.assertEqual(sha256(helper.read_bytes()).hexdigest(), ssh_worker.EXPECTED)
        self.assertIn(ssh_worker.EXPECTED, ssh_worker.REMOTE)

    def test_both_processes_require_the_requested_renewal_mode(self):
        command = dict(op="link", accepted=True, zone="Asia/Ho_Chi_Minh", region="us")
        qr = dict(event="qr", url="https://mcpus.coros.com/login/fixture")
        base = dict(ok=True, linked=True, pairing=False, stored=True, allow_store=True, clients=True,
                    enabled=False, revoke_pending=False, account=dict(region="us", since=1704067200),
                    expires="2028-04-10", expired=False, can_forget=False, sign_in=False,
                    metrics=[], today=dict(app=0, zalo=0), protocol="initialize")
        renewed = base | {"renewal": dict(state="ready", access_expires="2028-01-01")}
        for mode, result, valid in (
            ("access", base, True), ("renew", renewed, True), ("session", renewed, False),
            ("access", renewed, False), ("renew", base, False),
            ("renew", renewed | {"renewal": {"state": "unknown"}}, False),
        ):
            with self.subTest(mode=mode, valid=valid):
                req = command | {"keep": mode}
                frame = wire._encode(qr, wire.OUTPUT) + wire._encode(result, wire.OUTPUT)
                client, channel = MagicMock(), MagicMock()
                client.exec_command.return_value = None, SimpleNamespace(channel=channel), None
                channel.recv_stderr_ready.return_value = False
                channel.recv_ready.side_effect = (True, False, False)
                channel.recv.return_value = frame
                channel.exit_status_ready.return_value = True
                channel.recv_exit_status.return_value = 0
                seen = []
                if valid:
                    reply = ssh_worker.exchange(client, req, seen.append, threading.Event())
                    self.assertEqual(reply, result)
                else:
                    with self.assertRaises(ValueError):
                        ssh_worker.exchange(client, req, seen.append, threading.Event())
                self.assertEqual(seen, [qr])
                channel.close.assert_called_once()
                channel.sendall.assert_called_once_with(wire._encode(req, wire.INPUT))
                process = SimpleNamespace(stdin=io.BytesIO(), stdout=io.BytesIO(frame),
                                          wait=lambda timeout: 0, poll=lambda: 0)
                seen.clear()
                with patch.object(relay, "_process", return_value=process):
                    exchange = relay.make_exchange(Path("fixture"))
                    reply = exchange(req, seen.append, threading.Event())
                self.assertEqual(reply, result if valid else {"ok": False, "error": "unavailable"})
                self.assertEqual(seen, [qr])
                self.assertTrue(process.stdin.closed and process.stdout.closed)

    def test_wrappers_and_app_are_bound(self):
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            app = root / "server"
            record = {"checkout": str(root), "files": {}, "wrappers": {}}
            for files, base, name in ((start.PACKAGE, app, "files"), (start.WRAPPERS, root, "wrappers")):
                for i, path in enumerate(files):
                    body = f"fixture-{i}".encode()
                    target = base / path
                    target.parent.mkdir(exist_ok=True, parents=True)
                    target.write_bytes(body)
                    record[name][path] = sha256(body).hexdigest()
            (app / "install.json").write_text(json.dumps(record))
            scripts = {"with-cred": "node scripts/with-cred.mjs"}
            config = root / "package.json"
            config.write_text(json.dumps({"scripts": scripts}))
            self.assertEqual(start.checked(app), root)
            shadow = app / "ops" / "__init__.py"
            shadow.write_text("wrong module")
            with self.assertRaises(ValueError):
                start.checked(app)
            shadow.unlink()
            config.write_text(json.dumps({"scripts": scripts | {"prewith-cred": "bad"}}))
            with self.assertRaises(ValueError):
                start.checked(app)
            config.write_text(json.dumps({"scripts": scripts}))
            (root / "scripts/with-cred.mjs").write_text("changed")
            with self.assertRaises(ValueError):
                start.checked(app)
