"""No real SSH or child processes. Exercise lost acknowledgements at both ends."""
import asyncio
import hashlib
import io
import os
from pathlib import Path
import shlex
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from desktop import relay, ssh_worker
import test_broker as fixtures
from test_admin_stdio import EMPTY, PAIRED, QR, line


class FakeSSH:
    def __init__(self, rows, *, status=0, stderr=False):
        self.frames = list(rows)
        self.ended = False
        self.sent = []
        self.status, self.stderr = status, stderr

    def exec_command(self, command, *, timeout, get_pty):
        if get_pty or command != ssh_worker.REMOTE or timeout != 16:
            raise AssertionError
        return None, SimpleNamespace(channel=self), None

    def sendall(self, payload):
        self.sent.append(payload)

    def recv_ready(self):
        return bool(self.frames)

    def recv_stderr_ready(self):
        return self.stderr

    def recv(self, limit):
        chunk = self.frames.pop(0)
        if len(chunk) > limit:
            self.frames.insert(0, chunk[limit:])
        return chunk[:limit]

    def exit_status_ready(self):
        return not self.frames

    def recv_exit_status(self):
        return self.status

    def close(self):
        self.ended = True


class BrokerDisconnects(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = fixtures.Broker.asyncSetUp
    asyncTearDown = fixtures.Broker.asyncTearDown
    new = fixtures.Broker.new
    link = fixtures.Broker.link
    line = fixtures.Broker.line
    emit = fixtures.Broker.emit
    admin = fixtures.Broker.admin

    def lost(self, req, *frames):
        client = FakeSSH(list(frames), status=255)
        shown = []
        with self.assertRaises(ValueError):
            ssh_worker.exchange(client, req, shown.append, threading.Event())
        self.assertTrue(client.ended)
        self.assertEqual(len(client.sent), 1)  # never replay a mutating operation
        self.assertEqual(len(shown), len(frames))

    async def status(self):
        data = await self.admin("status")
        client = FakeSSH([line(data)])
        return ssh_worker.exchange(client, {"op": "status"}, self.fail, threading.Event())

    async def test_drop_before_pair(self):
        client = FakeSSH([])
        with patch.object(client, "exec_command", side_effect=OSError):
            with self.assertRaises(OSError):
                ssh_worker.exchange(client, fixtures.LINK, self.fail, threading.Event())
        self.assertFalse(client.sent)
        self.assertFalse(self.fake.requests)
        self.assertIsNone((await self.status())["account"])

    async def test_drop_after_qr(self):
        shown = asyncio.Event()
        async def emit(row):
            self.lost(fixtures.LINK, line(row))
            shown.set()
        session = asyncio.create_task(self.service.admin(fixtures.LINK, emit))
        await asyncio.wait_for(shown.wait(), 5)
        session.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await session
        status = await self.status()
        self.assertFalse(status["linked"] or status["enabled"] or self.fake.alive)
        self.assertFalse(status["revoke_pending"])
        self.assertNotIn("POST /oauth2/token", self.fake.requests)
        self.assertIsNone(self.journal.notice)
        self.assertTrue((await self.admin(fixtures.LINK))["linked"])

    async def test_timeout_or_closed_window_before_scan_is_clean_and_retryable(self):
        for stop in ("timeout", "cancel"):
            async def cancel_or_expire(row):
                await self.emit(row)
                if stop == "cancel":
                    raise asyncio.CancelledError()
                # Stop just after rendering the QR without waiting five minutes.
                self.service.account.deadline = 0

            req = fixtures.LINK | {"keep": "access"}
            if stop == "cancel":
                with self.assertRaises(asyncio.CancelledError):
                    await self.service.admin(req, cancel_or_expire)
            else:
                self.assertFalse((await self.service.admin(req, cancel_or_expire))["ok"])
            status = await self.status()
            self.assertIsNone(status["account"])
            self.assertFalse(status["revoke_pending"] or self.fake.alive)
            self.assertIsNone(self.store.value)
            self.assertIsNone(self.journal.notice)
        self.assertNotIn("POST /oauth2/token", self.fake.requests)
        self.assertTrue((await self.admin(req))["linked"])

    async def test_token_response_lost_after_vendor_issued_cannot_be_assumed_clean(self):
        issue = self.fake._token
        def lose_response(params):
            issue(params)
            raise OSError("mock lost exchange")
        with patch.object(self.fake, "_token", side_effect=lose_response):
            result = await self.admin(fixtures.LINK)
        self.assertEqual(self.fake.requests.count("POST /oauth2/token"), 1)
        self.assertTrue(self.fake.alive)
        self.assertEqual(result["error"], "revoke_pending")
        self.assertTrue((await self.status())["revoke_pending"])
        self.assertFalse((await self.admin(fixtures.LINK))["ok"])

    async def test_drop_after_commit_before_terminal(self):
        req = fixtures.LINK | {"keep": "access"}
        frames = []
        async def receive(row):
            frames.append(line(row))
        terminal = await self.service.admin(req, receive)
        self.assertTrue(terminal["linked"])
        self.lost(req, *frames)
        status = await self.status()
        self.assertTrue(status["linked"] and status["stored"])
        self.assertFalse(status["enabled"])
        self.assertFalse(self.fake.calls)
        self.assertEqual(self.fake.requests.count("POST /oauth2/token"), 1)
        self.assertFalse((await self.admin(req))["ok"])

    async def interrupt(self, op):
        doing, finish = asyncio.Event(), asyncio.Event()
        original = self.service.account.disconnect
        async def delayed(*, retry):
            doing.set()
            await finish.wait()
            return await original(retry=retry)

        self.service.account.disconnect = delayed
        waiting = asyncio.create_task(self.admin(op))
        await asyncio.wait_for(doing.wait(), 3)
        self.lost({"op": op})
        waiting.cancel()
        await asyncio.sleep(0)
        finish.set()
        await asyncio.gather(waiting, return_exceptions=True)
        after = await self.status()
        self.assertFalse(after["enabled"] or after["linked"] or after["revoke_pending"])
        self.assertFalse(self.fake.alive or self.store.value)

    async def test_drop_during_disconnect(self):
        await self.link(save=True)
        await self.interrupt("disconnect")
        self.assertEqual(self.fake.revokes, 1)

    async def test_drop_during_retry(self):
        await self.link(save=True)
        self.fake.deny_revoke = True
        self.assertEqual((await self.admin("disconnect"))["error"], "revoke_pending")
        self.fake.deny_revoke = False
        await self.interrupt("retry")
        self.assertEqual(self.fake.revokes, 2)


class DesktopBoundary(unittest.TestCase):
    def test_remote_is_constant_and_self_contained(self):
        file = Path(__file__).resolve().parents[1] / "ops" / "admin_stdio.py"
        self.assertEqual(ssh_worker.EXPECTED, hashlib.sha256(file.read_bytes()).hexdigest())
        command = shlex.split(ssh_worker.REMOTE)
        self.assertEqual(command[:-1], ["/usr/bin/python3", "-I", "-B", "-c"])
        compile(command[-1], "remote", "exec")
        self.assertIn(ssh_worker.EXPECTED, command[-1])
        self.assertNotIn("mcpus", command[-1])

    def test_only_expected_frames(self):
        for bad in ([line(QR), line(QR)], [line(PAIRED)], [line(EMPTY)], [line({"ok": False})],
                    [line(QR | {"url": "https://wrong.invalid/"}), line(PAIRED)],
                    [line(QR), line(PAIRED), line(PAIRED)], [b"a" * 70000], [line(QR)[:-1]]):
            with self.assertRaises(ValueError):
                ssh_worker.exchange(FakeSSH(bad), fixtures.LINK, lambda row: None, threading.Event())
        with self.assertRaises(ValueError):
            ssh_worker.exchange(FakeSSH([line(EMPTY)], stderr=True), {"op": "status"},
                                lambda row: None, threading.Event())
        shown = []
        client = FakeSSH([line(QR)[:3], line(QR)[3:] + line(PAIRED)])
        self.assertEqual(ssh_worker.exchange(client, fixtures.LINK, shown.append, threading.Event()), PAIRED)
        self.assertEqual(shown, [QR])
        self.assertTrue(client.ended)

    def test_cancel_after_qr(self):
        signal = threading.Event()
        client = FakeSSH([line(QR), line(PAIRED)])
        with self.assertRaises(InterruptedError):
            ssh_worker.exchange(client, fixtures.LINK, lambda _: signal.set(), signal)
        self.assertTrue(client.ended)
        self.assertEqual(len(client.sent), 1)

    def test_gui_revalidates_and_closes_both_pipes(self):
        def child(body, status=0):
            return SimpleNamespace(stdin=io.BytesIO(), stdout=io.BytesIO(body),
                                   wait=lambda timeout: status, poll=lambda: status)
        call = relay.make_exchange(Path("fixtures"))
        for body, status, ok in ((line(EMPTY), 0, True), (line(EMPTY), 1, False),
                                 (line(EMPTY) + line(EMPTY), 0, False),
                                 (line({"ok": True, "token": "not-expected"}), 0, False)):
            process = child(body, status)
            with patch.object(relay, "_process", return_value=process):
                self.assertEqual(call({"op": "status"}, self.fail, threading.Event())["ok"], ok)
            self.assertTrue(process.stdin.closed and process.stdout.closed)
        with patch.object(relay, "_process") as launch:
            self.assertFalse(call({"op": "read"}, self.fail, threading.Event())["ok"])
            signal = threading.Event()
            signal.set()
            self.assertFalse(call(fixtures.LINK, self.fail, signal)["ok"])
            launch.assert_not_called()

    def test_no_inherited_tokens_or_runtime_injection(self):
        with patch.dict(os.environ, {"USERPROFILE": "fake", "SystemRoot": "system", "ProgramFiles": "program",
                                     "ProgramData": "shared system data", "GH_TOKEN": "secret",
                                     "NODE_OPTIONS": "--inspect", "OPENAI_API_KEY": "secret",
                                     "PYTHONPATH": "unknown", "PATH": "untrusted"}):
            child = relay._environment()
        self.assertFalse(set(child) & {"GH_TOKEN", "NODE_OPTIONS", "OPENAI_API_KEY", "PYTHONPATH"})
        self.assertNotIn("untrusted", child["PATH"])
        self.assertEqual(child["ProgramData"], "shared system data")
