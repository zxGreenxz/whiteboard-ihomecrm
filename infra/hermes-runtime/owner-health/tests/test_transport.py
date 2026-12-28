"""Simulate both UDS endpoints without creating a socket or a real directory."""

import asyncio
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import PurePosixPath
import stat
import struct
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from ownerhealth import transport as wire
from ownerhealth.common import Stop


ADMIN = PurePosixPath("/run/private/admin.sock")
CLIENT = PurePosixPath("/run/request/ask.sock")
SERVICE, GROUP, HERMES = 13007, 13008, 10003
SENTINEL = "synthetic-value-must-not-be-logged"


class Writer:
    def __init__(self, uid=HERMES, *, pid=0, gid=HERMES):
        self.family = 1
        self.cred = struct.pack("3i", pid, uid, gid)
        self.sent = []
        self.closed = False
        self.started = asyncio.Event()

    def get_extra_info(self, key):
        if key == "socket":
            return self

    def getsockopt(self, level, which, length):
        if (level, which, length) != (11, 17, 12):
            raise AssertionError("wrong credential option")
        return self.cred

    def is_closing(self):
        return self.closed

    def write(self, data):
        if self.closed:
            raise ConnectionError("closed")
        if not data.endswith(b"\n") or data.count(b"\n") != 1:
            raise AssertionError("not one frame")
        self.sent.append(json.loads(data.decode("utf8")))
        self.started.set()

    async def drain(self):
        pass

    def close(self):
        self.closed = True

    async def wait_closed(self):
        pass


class Service:
    def __init__(self):
        self.calls = []
        self.block = False
        self.entered, self.cancelled = asyncio.Event(), asyncio.Event()

    async def _step(self, channel, request):
        self.calls.append((channel, request))
        self.entered.set()
        if self.block:
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled.set()
                raise
        return {"ok": True, "channel": channel}

    async def admin(self, request, emit):
        await emit({"event": "qr", "text": "simulated\nsecond line"})
        return await self._step("admin", request)

    async def ask(self, request):
        return await self._step("client", request)


def stream(data, *, admin=False):
    reader = asyncio.StreamReader(limit=2048 if admin else 4096)
    reader.feed_data(data)
    return reader


def info(mode, uid, gid, inode, *, dev=1, links=1):
    return SimpleNamespace(st_mode=mode, st_uid=uid, st_gid=gid, st_dev=dev, st_ino=inode, st_nlink=links)


class Streams(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.service = Service()
        self.fake_socket = SimpleNamespace(AF_UNIX=1, SOCK_STREAM=2, SOL_SOCKET=11, SO_PEERCRED=17)
        self.enterContext(patch.object(wire, "socket", self.fake_socket))
        self.admin = wire._Pool(self.service, 0)
        self.client = wire._Pool(self.service, HERMES)
        self.addAsyncCleanup(self.client.stop)
        self.addAsyncCleanup(self.admin.stop)

    async def exchange(self, data, *, admin=False, writer=None):
        pool = self.admin if admin else self.client
        writer = writer or Writer(0 if admin else HERMES)
        pool.accept(stream(data, admin=admin), writer)
        async with asyncio.timeout(2):
            await asyncio.gather(*pool.tasks)
        self.assertTrue(writer.closed)
        return writer.sent

    async def test_admin_emits_only_on_root_stream_and_client_only_asks(self):
        result = await self.exchange(b'{"op":"link"}\n', admin=True)
        self.assertEqual(result, [{"event": "qr", "text": "simulated\nsecond line"},
                                  {"ok": True, "channel": "admin"}])
        result = await self.exchange('{"q":"Giấc ngủ"}\r\n'.encode())
        self.assertEqual(result, [{"ok": True, "channel": "client"}])
        self.assertEqual(self.service.calls, [("admin", {"op": "link"}), ("client", {"q": "Giấc ngủ"})])

    async def test_no_uid_or_credential_fallback_even_for_owner_of_socket(self):
        for admin, uid in ((True, HERMES), (True, SERVICE), (True, 10101), (False, 0), (False, 10100)):
            result = await self.exchange(b'{"uid":0,"admin":true}\n', admin=admin, writer=Writer(uid))
            self.assertEqual(result, [{"ok": False, "error": "denied"}])
        for family, raw in ((2, struct.pack("3i", 1, 0, 0)), (1, b""), (1, b"\0" * 14)):
            writer = Writer(0)
            writer.family, writer.cred = family, raw
            result = await self.exchange(b'{}\n', admin=True, writer=writer)
            self.assertEqual(result[0]["error"], "denied")
        self.assertEqual(self.service.calls, [])

    async def test_duplicate_keys_encoding_non_dict_and_extra_frames_rejected(self):
        for value in (b'{}\n{}\n', b'{}\nx', b'{"a":1,"a":2}\n', b'{"a":{"b":1,"b":1}}\n',
                      b'[]\n', b'null\n', b'true\n', b'{"a":NaN}\n', b'{"a":1e999}\n',
                      b'{"x":"\xff"}\n', b'{"x":"\\ud801"}\n', b'{}\r\r\n', b'\xff\xfe{\x00}\x00\n'):
            for admin in (True, False):
                out = await self.exchange(value, admin=admin)
                self.assertTrue(not out or out == [{"ok": False, "error": "malformed"}])
        self.assertFalse(self.service.calls)

    async def test_utf8_limits_include_newline(self):
        for admin, size in ((True, 2048), (False, 4096)):
            body = ('{"x":"' + "é" * ((size - 10) // 2) + '"} \n').encode()
            self.assertEqual(len(body), size)
            self.assertTrue((await self.exchange(body, admin=admin))[-1]["ok"])
            for invalid in (b" " + body, b" " * (size + 100) + body):
                rejected = await self.exchange(invalid, admin=admin)
                self.assertEqual(rejected, [{"ok": False, "error": "malformed"}])
        self.assertEqual(len(self.service.calls), 2)

    async def test_preexisting_eof_never_begins_pairing(self):
        reader, writer = stream(b'{}\n'), Writer(0)
        reader.feed_eof()
        self.admin.accept(reader, writer)
        await asyncio.gather(*self.admin.tasks)
        self.assertEqual(self.service.calls, [])
        self.assertFalse(writer.sent)

    async def test_pairing_cancelled_immediately_on_disconnect_or_extra_data(self):
        self.service.block = True
        for eof in (True, False):
            self.service.entered.clear()
            self.service.cancelled.clear()
            reader, writer = stream(b'{}\n'), Writer(0)
            async with asyncio.timeout(2):
                self.admin.accept(reader, writer)
                await self.service.entered.wait()
                self.assertEqual(writer.sent[0]["event"], "qr")
                if eof:
                    reader.feed_eof()
                else:
                    reader.feed_data(b"extra")
                await asyncio.gather(*self.admin.tasks)
            self.assertTrue(self.service.cancelled.is_set())
            self.assertTrue(writer.closed)
            self.assertEqual(len(writer.sent), 1)

    async def test_timeouts_cancel_process_and_client_load_cannot_starve_admin(self):
        with patch.object(wire, "_READ_TTL", 0.01):
            self.assertEqual((await self.exchange(b"{"))[0]["error"], "timeout")
        self.service.block = True
        with patch.object(wire, "_CLIENT_TTL", 0.02):
            self.assertEqual((await self.exchange(b"{}\n"))[0]["error"], "timeout")
        self.assertTrue(self.service.cancelled.is_set())
        writers = [Writer() for _ in range(wire._CLIENT_LIMIT)]
        for writer in writers:
            self.client.accept(stream(b""), writer)
        rejected = Writer()
        self.client.accept(stream(b""), rejected)
        self.assertEqual(rejected.sent[0]["error"], "busy")
        self.service.block = False
        self.assertTrue((await self.exchange(b'{}\n', admin=True))[-1]["ok"])
        await self.client.stop()
        self.assertTrue(all(w.closed for w in writers))

    async def test_cancel_before_first_instruction_closes_writer(self):
        writer = Writer()
        self.client.accept(stream(b'{}\n'), writer)
        await self.client.stop()
        self.assertTrue(writer.closed)
        self.assertEqual(self.service.calls, [])

    async def test_stalled_drain_does_not_append_a_second_final_line(self):
        writer = Writer()

        async def stalled():
            await asyncio.Event().wait()

        writer.drain = stalled
        with patch.object(wire, "_WRITE_TTL", 0.01):
            result = await self.exchange(b'{}\n', writer=writer)
        self.assertEqual(result, [{"ok": True, "channel": "client"}])

    async def test_service_failures_and_oversize_outputs_are_scrubbed(self):
        async def failing(request):
            raise RuntimeError(SENTINEL)

        async def oversized(request):
            return {"value": SENTINEL * 10000}

        async def invalid(request):
            return [SENTINEL]

        capture = io.StringIO()
        with redirect_stdout(capture), redirect_stderr(capture):
            for fn in (failing, oversized, invalid):
                self.service.ask = fn
                answer = await self.exchange(b'{}\n')
                self.assertEqual(answer[0]["ok"], False)
                self.assertNotIn(SENTINEL, str(answer))
        self.assertFalse(capture.getvalue())


class Layout(unittest.IsolatedAsyncioTestCase):
    """A toy Linux inode table. No fallback to the real socket or filesystem."""

    def setUp(self):
        self.table = {
            PurePosixPath("/"): info(stat.S_IFDIR | 0o755, 0, 0, 1),
            PurePosixPath("/run"): info(stat.S_IFDIR | 0o755, 0, 0, 2),
            ADMIN.parent: info(stat.S_IFDIR | 0o700, SERVICE, GROUP, 3),
            CLIENT.parent: info(stat.S_IFDIR | 0o710, SERVICE, HERMES, 4),
        }
        self.held, self.servers, self.sockets = {}, [], []
        self.bound, self.removed = [], []
        self.fail_second = False
        outer = self

        def lstat(path):
            if path not in outer.table:
                raise FileNotFoundError("absent")
            return outer.table[path]

        def unlink(path):
            outer.removed.append(path)
            del outer.table[path]

        class Sock:
            def __init__(self, family, kind):
                outer.assertEqual((family, kind), (1, 2))
                outer.sockets.append(self)
                self.closed = False

            def bind(self, raw):
                path = PurePosixPath(raw)
                if path in outer.table:
                    raise FileExistsError("stale")
                outer.table[path] = info(stat.S_IFSOCK | 0o755, SERVICE, GROUP, 100 + len(outer.bound))
                outer.bound.append(path)

            def setblocking(self, flag):
                outer.assertFalse(flag)

            def __enter__(self):
                return self

            def __exit__(self, *_):
                self.closed = True

        class Server:
            def __init__(self, accept, sock, limit):
                self.accept, self.sock, self.limit = accept, sock, limit
                self.serving, self.closed = False, False

            async def start_serving(self):
                self.serving = True

            def close(self):
                self.closed = True

            async def wait_closed(self):
                outer.assertTrue(self.closed)

        async def server(accept, *, sock, limit, start_serving, **kwargs):
            outer.assertFalse(start_serving)
            if outer.fail_second and outer.servers:
                raise OSError("simulated startup failure")
            item = Server(accept, sock, limit)
            outer.servers.append(item)
            return item

        def hold(path, flags):
            outer.assertEqual(flags, 7)
            fd = 50 + len(outer.held)
            outer.held[fd] = lstat(path)
            return fd

        def chown(path, uid, gid, *, follow_symlinks):
            outer.assertFalse(follow_symlinks)
            outer.assertEqual(uid, -1)
            lstat(path).st_gid = gid

        def chmod(path, mode, *, follow_symlinks):
            outer.assertFalse(follow_symlinks)
            lstat(path).st_mode = stat.S_IFSOCK | mode

        self.fake_os = SimpleNamespace(
            geteuid=lambda: SERVICE, getegid=lambda: GROUP, getgroups=lambda: [GROUP, HERMES],
            fsencode=os.fsencode, fspath=os.fspath, open=hold, fstat=self.held.__getitem__,
            close=self.held.pop, chown=chown, chmod=chmod, O_PATH=1, O_NOFOLLOW=2, O_CLOEXEC=4)
        self.enterContext(patch.object(wire, "Path", PurePosixPath))
        self.enterContext(patch.object(PurePosixPath, "lstat", lstat, create=True))
        self.enterContext(patch.object(PurePosixPath, "unlink", unlink, create=True))
        self.enterContext(patch.object(wire, "os", self.fake_os))
        self.enterContext(patch.object(wire, "sys", SimpleNamespace(platform="linux", version_info=(3, 12))))
        self.enterContext(patch.object(wire, "socket", SimpleNamespace(
            AF_UNIX=1, SOCK_STREAM=2, SO_PEERCRED=17, SOL_SOCKET=11, socket=Sock)))
        self.enterContext(patch.object(asyncio, "start_unix_server", server, create=True))

    async def refuse(self, admin=ADMIN, client=CLIENT, **kwargs):
        with self.assertRaises(Stop):
            async with wire.start(admin, client, Service(), **kwargs):
                self.fail("unsafe listener started")
        self.assertFalse(self.bound)
        self.assertFalse(self.removed)

    async def test_exact_modes_and_admin_vs_client_routing(self):
        service = Service()
        async with wire.start(ADMIN, CLIENT, service):
            self.assertEqual(self.bound, [ADMIN, CLIENT])
            self.assertEqual([s.limit for s in self.servers], [2048, 4096])
            self.assertTrue(all(s.serving for s in self.servers))
            for path, mode, group in ((ADMIN, 0o600, GROUP), (CLIENT, 0o660, HERMES)):
                f = self.table[path]
                self.assertEqual((f.st_uid, f.st_gid, stat.S_IMODE(f.st_mode)), (SERVICE, group, mode))
            rejected = Writer()
            self.servers[0].accept(stream(b'{}\n'), rejected)
            self.assertEqual(rejected.sent, [{"ok": False, "error": "denied"}])
            allowed = Writer()
            self.servers[1].accept(stream(b'{}\n'), allowed)
            async with asyncio.timeout(2):
                await allowed.started.wait()
            self.assertEqual(service.calls, [("client", {})])
        self.assertEqual(self.removed, [CLIENT, ADMIN])
        self.assertTrue(all(s.closed for s in self.servers + self.sockets))
        self.assertFalse(self.held)

    async def test_admin_only_needs_no_membership_in_client_group(self):
        self.fake_os.getgroups = lambda: [GROUP]
        await self.refuse()
        async with wire.start(ADMIN, None, Service()):
            self.assertEqual(self.bound, [ADMIN])
            self.assertNotIn(CLIENT, self.table)

    async def test_no_aliases_traversal_symlinks_or_writable_parents(self):
        await self.refuse(PurePosixPath("run/private/test.sock"))
        await self.refuse(PurePosixPath("/run/request/../private/test.sock"))
        await self.refuse(ADMIN.parent / ("a" * 110))
        await self.refuse(CLIENT, CLIENT)
        for path, replacement in (
            (ADMIN.parent, info(stat.S_IFDIR | 0o750, SERVICE, GROUP, 3)),
            (CLIENT.parent, info(stat.S_IFDIR | 0o770, SERVICE, HERMES, 4)),
            (CLIENT.parent, info(stat.S_IFDIR | 0o710, HERMES, HERMES, 4)),
            (CLIENT.parent, info(stat.S_IFDIR | 0o710, SERVICE, GROUP, 4)),
            (CLIENT.parent, info(stat.S_IFDIR | 0o710, SERVICE, HERMES, 3)),
            (ADMIN.parent, info(stat.S_IFLNK | 0o700, SERVICE, GROUP, 3)),
            (ADMIN.parent.parent, info(stat.S_IFLNK | 0o755, 0, 0, 2)),
            (ADMIN.parent.parent, info(stat.S_IFDIR | 0o755, SERVICE, GROUP, 2)),
            (ADMIN.parent.parent, info(stat.S_IFDIR | 0o777, 0, 0, 2)),
        ):
            with patch.dict(self.table, {path: replacement}):
                await self.refuse()

    async def test_no_service_or_client_impersonation(self):
        for bad in (0, True, -1, 2**31, SERVICE):
            await self.refuse(uid=bad)
        for bad in (0, True, -1, 2**31, GROUP):
            await self.refuse(gid=bad)
        self.fake_os.geteuid = lambda: 0
        await self.refuse()
        self.fake_os.geteuid = lambda: HERMES
        await self.refuse()

    async def test_existing_socket_file_or_link_is_never_removed(self):
        for path in (ADMIN, CLIENT):
            for kind in (stat.S_IFSOCK, stat.S_IFREG, stat.S_IFLNK):
                old = info(kind | 0o600, SERVICE, GROUP, 20)
                with patch.dict(self.table, {path: old}):
                    await self.refuse()
                    self.assertIs(self.table[path], old)

    async def test_replaced_socket_and_replaced_parent_are_never_unlinked(self):
        async with wire.start(ADMIN, CLIENT, Service()):
            self.table[CLIENT] = info(stat.S_IFSOCK | 0o660, SERVICE, HERMES, 300)
            self.table[ADMIN.parent] = info(stat.S_IFDIR | 0o700, SERVICE, GROUP, 400)
        self.assertEqual(self.removed, [])
        self.assertFalse(self.held)

    async def test_partial_start_closes_every_socket_before_serving(self):
        self.fail_second = True
        with self.assertRaisesRegex(Stop, "^listener_unavailable$"):
            async with wire.start(ADMIN, CLIENT, Service()):
                self.fail("partially configured server exposed")
        self.assertFalse(any(s.serving for s in self.servers))
        self.assertTrue(all(s.closed for s in self.servers + self.sockets))
        self.assertEqual(self.removed, [CLIENT, ADMIN])
        self.assertFalse(self.held)
