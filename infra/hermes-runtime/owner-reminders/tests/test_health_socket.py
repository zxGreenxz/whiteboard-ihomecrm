"""Offline descriptors, filesystem identities, Unix peer and clock only."""
from copy import copy
import json
import os
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from plugin import health_socket as client


HOME = Path("C:/synthetic" if os.name == "nt" else "/home/hermes") / ".hermes" / "profiles" / "owner"
FOLDER = HOME.parents[2] / ".owner-query"
FLAG, SOCK = FOLDER / "enabled", FOLDER / "health.sock"
NOW = 1_800_000_000
ASK = dict(channel="app", session="1" * 64, event="2" * 64, previous=None,
           line="Nhịp tim hôm qua?", at=NOW)


def entry(inode, mode, size=0):
    return SimpleNamespace(st_ino=inode, st_dev=10, st_uid=13007, st_gid=10003, st_nlink=1,
                           st_mode=mode, st_size=size, st_ctime_ns=200)


class FakeFS:
    name = "posix"
    O_RDONLY, O_NONBLOCK, O_NOFOLLOW, O_CLOEXEC, O_DIRECTORY, O_PATH = 0, 1, 2, 4, 8, 16
    path = os.path
    fsencode = staticmethod(os.fsencode)
    fspath = staticmethod(os.fspath)
    uid = euid = 10003
    flag = b"v1\n"

    def __init__(self):
        self.entries = {FOLDER: entry(11, stat.S_IFDIR | 0o710),
                        FLAG: entry(12, stat.S_IFREG | 0o440, 3),
                        SOCK: entry(13, stat.S_IFSOCK | 0o660)}
        self.fds = {}

    def getuid(self):
        return self.uid

    def geteuid(self):
        return self.euid

    def stat(self, name, *, dir_fd, follow_symlinks):
        assert not follow_symlinks and self.fds[dir_fd][0] == FOLDER
        return copy(self.entries[FOLDER / name])

    def open(self, name, flags, *, dir_fd):
        assert flags & self.O_NOFOLLOW and flags & self.O_CLOEXEC
        if dir_fd is None:
            assert name == FOLDER and flags & self.O_PATH and flags & self.O_DIRECTORY
            path = name
        else:
            assert self.fds[dir_fd][0] == FOLDER
            path = FOLDER / name
            assert flags & (self.O_NONBLOCK if path == FLAG else self.O_PATH)
        fd = 10 + len(self.fds)
        self.fds[fd] = path, self.entries[path]
        return fd

    def fstat(self, fd):
        return copy(self.fds[fd][1])

    def pread(self, fd, count, offset):
        assert self.fds[fd][0] == FLAG and count == 4 and offset == 0
        return self.flag

    def close(self, fd):
        del self.fds[fd]


class HealthSocket(unittest.TestCase):
    def setUp(self):
        self.fs = fs = FakeFS()
        self.wall = NOW
        self.elapsed = 0.0
        self.live = MagicMock(return_value=None)
        self.peer = MagicMock()
        self.peer.__enter__.return_value = self.peer
        self.peer.getsockopt.return_value = client._PEER.pack(0, 13007, 13008)
        self.peer.recv.side_effect = [b'{"ok":true}\n', b""]
        self.net = SimpleNamespace(AF_UNIX=1, SOCK_STREAM=1, SOL_SOCKET=1, SO_PEERCRED=17,
                                   timeout=TimeoutError, socket=MagicMock(return_value=self.peer))
        self.platform = SimpleNamespace(platform="linux")
        clock = SimpleNamespace(time=lambda: self.wall, monotonic=lambda: self.elapsed)
        self.enterContext(patch.multiple(client, os=fs, socket=self.net, sys=self.platform, time=clock))
        self.enterContext(patch.object(Path, "resolve", lambda path, strict: path))
        self.enterContext(patch.object(Path, "lstat", lambda path: copy(fs.entries[path])))

    def tearDown(self):
        self.assertFalse(self.fs.fds)
        self.assertEqual(self.net.socket.call_count, self.peer.__exit__.call_count)
        self.peer.shutdown.assert_not_called()

    def refused(self, envelope=ASK):
        with self.assertRaises(ValueError) as caught:
            client.request(HOME, envelope, self.live)
        self.assertEqual(caught.exception.args, ("unavailable",))
        self.assertIsNone(caught.exception.__context__)
        self.assertIsNone(caught.exception.__cause__)

    def test_local_readiness_never_connects(self):
        self.assertIs(client.available(HOME), True)
        self.assertFalse(client.available(HOME.parent / "other"))
        self.assertFalse(client.available(Path(".hermes/profiles/owner")))
        with patch.object(Path, "resolve", return_value=HOME.parent):
            self.assertFalse(client.available(HOME))
        for target, key, changed in ((self.platform, "platform", "win32"), (self.fs, "name", "nt"),
                                     (self.fs, "uid", 0), (self.fs, "euid", 13007)):
            with patch.object(target, key, changed):
                self.assertFalse(client.available(HOME))
                self.refused()
        del self.net.SO_PEERCRED
        self.assertFalse(client.available(HOME))
        self.net.socket.assert_not_called()

    def test_missing_and_unsafe_paths_never_connect(self):
        for path in (FOLDER, FLAG, SOCK):
            info = self.fs.entries.pop(path)
            self.assertFalse(client.available(HOME))
            self.refused()
            self.fs.entries[path] = info
            changes = [("st_uid", 10003), ("st_gid", 13008), ("st_mode", stat.S_IFLNK | 0o777),
                       ("st_mode", info.st_mode | 0o002), ("st_mode", info.st_mode | stat.S_ISUID)]
            if path != FOLDER:
                changes.append(("st_nlink", 2))
            if path == FLAG:
                changes.extend([("st_size", 4), ("st_mode", stat.S_IFIFO | 0o440)])
            for attr, value in changes:
                with self.subTest(item=path.name, attr=attr), patch.object(info, attr, value):
                    self.assertFalse(client.available(HOME))
                    self.refused()
        for value in (b"", b"v1", b"v1\nx", b"v2\n", b"v1 "):
            self.fs.flag = value
            self.assertFalse(client.available(HOME))
            self.refused()
        self.net.socket.assert_not_called()

    def test_exact_request_single_split_result_and_eof(self):
        expected = {"ok": True, "results": {"sleep": ["Thử nghiệm"]}}
        frame = json.dumps(expected, ensure_ascii=False).encode() + b"\n"
        cut = frame.index("ử".encode()) + 1
        self.peer.recv.side_effect = [frame[:cut], frame[cut:-1], b"\n", b""]
        envelope = ASK | {"channel": "zalo", "previous": "3" * 64}
        self.assertEqual(client.request(HOME, envelope, self.live), expected)
        self.net.socket.assert_called_once_with(self.net.AF_UNIX, self.net.SOCK_STREAM)
        self.peer.connect.assert_called_once_with(os.fspath(SOCK))
        self.peer.getsockopt.assert_called_once_with(self.net.SOL_SOCKET, self.net.SO_PEERCRED, 12)
        self.peer.sendall.assert_called_once_with(
            json.dumps(envelope, ensure_ascii=False, separators=(",", ":")).encode() + b"\n")
        self.assertEqual(self.peer.recv.call_count, 4)
        self.assertGreaterEqual(self.live.call_count, 4)

    def test_no_admin_or_noncanonical_envelope(self):
        bad = [None, [], {"op": "status"}, ASK | {"op": "link"}, ASK | {"channel": "admin"},
               ASK | {"previous": False}, ASK | {"event": "A" * 64}, ASK | {"session": "b" * 63},
               ASK | {"at": True}, ASK | {"at": NOW + 6}, ASK | {"at": NOW - 180},
               ASK | {"line": ""}, ASK | {"line": "x" * 181}, ASK | {"line": "a\nb"},
               ASK | {"line": "a\u2028b"}, ASK | {"line": "\ud800"}]
        bad.extend({k: v for k, v in ASK.items() if k != key} for key in ASK)
        for value in bad:
            self.refused(value)
        self.net.socket.assert_not_called()

    def test_kernel_peer_uid_required_and_pid_may_be_zero(self):
        for peer in (client._PEER.pack(0, 0, 0), client._PEER.pack(12, 10003, 13008), b""):
            self.peer.getsockopt.return_value = peer
            self.refused()
        self.peer.sendall.assert_not_called()
        self.peer.getsockopt.return_value = client._PEER.pack(0, 13007, 13008)
        self.assertEqual(client.request(HOME, ASK, self.live), {"ok": True})

    def test_no_dispatch_if_age_or_inode_changes_on_connect(self):
        for path in (FOLDER, FLAG, SOCK):
            def change(_):
                previous = self.fs.entries[path]
                self.fs.entries[path] = copy(previous)
                self.fs.entries[path].st_ino += 1
            self.peer.connect.side_effect = change
            self.refused()
        self.peer.connect.side_effect = lambda _: setattr(self, "wall", NOW + 180)
        self.refused()
        self.peer.sendall.assert_not_called()

    def test_close_if_flag_changes_while_waiting_or_just_before_return(self):
        def revoke_while_waiting(_):
            self.fs.flag = b"v0\n"
            raise TimeoutError

        self.peer.recv.side_effect = revoke_while_waiting
        self.refused()
        self.assertEqual(self.peer.recv.call_count, 1)
        self.fs.flag = b"v1\n"

        def replace_at_eof(_):
            self.fs.entries[FLAG].st_ctime_ns += 1
            return b""

        reply = iter([b"{}\n", None])
        self.peer.recv.side_effect = lambda n: next(reply) or replace_at_eof(n)
        self.refused()
        self.assertEqual(self.peer.sendall.call_count, 2)

    def test_live_is_mandatory_before_connect_send_poll_and_return(self):
        for n in (1, 2, 3, 4, 5):
            self.live.side_effect = [None] * (n - 1) + [RuntimeError("synthetic-private-detail")]
            self.peer.recv.side_effect = [b"{}\n", b""]
            self.peer.reset_mock()
            self.net.socket.reset_mock()
            self.refused()
            self.assertEqual(self.peer.connect.call_count, int(n > 1))
            self.assertEqual(self.peer.sendall.call_count, int(n > 2))
            self.peer.__exit__.assert_called_once()
        self.live.side_effect = None
        self.live.return_value = False
        self.refused()

    def test_malformed_and_unbounded_replies_are_not_forwarded(self):
        cases = [[b""], [b"{}", b""], [b" []\n", b""], [b"{}\r\n", b""],
                 [b"{}\n{}\n"], [b"{}\n", b" "], [b"{}\n", b"{}\n"],
                 [b'{"x":{"a":1,"a":2}}\n', b""], [b'{"a":1,"\\u0061":2}\n', b""],
                 [b'{"v":NaN}\n', b""], [b'{"v":Infinity}\n', b""], [b'{"v":-1e999}\n', b""],
                 [b'{"v":"\\ud800"}\n', b""], [b'{"v":"\xff"}\n', b""], [b" " * 8192] * 8 + [b"\n"]]
        for chunks in cases:
            self.peer.recv.side_effect = chunks
            self.refused()
        self.peer.recv.side_effect = [b" " * 8192] * 7 + [b"{}\n".rjust(8192, b" "), b""]
        self.assertEqual(client.request(HOME, ASK, self.live), {})

    def test_polling_deadline_never_resends(self):
        def wait_for_timeout(_):
            current = self.peer.settimeout.call_args.args[0]
            self.assertTrue(0 < current <= 1)
            self.elapsed += current
            raise TimeoutError

        self.peer.recv.side_effect = wait_for_timeout
        self.refused()
        self.assertEqual(self.elapsed, client._TTL)
        self.assertGreaterEqual(self.live.call_count, self.elapsed)
        self.net.socket.assert_called_once()
        self.peer.sendall.assert_called_once()

    def test_connect_send_and_read_errors_never_replayed(self):
        self.peer.connect.side_effect = ConnectionRefusedError("synthetic")
        self.refused()
        self.assertEqual(self.peer.connect.call_count, 1)
        self.peer.sendall.assert_not_called()
        self.peer.connect.side_effect = None
        self.peer.sendall.side_effect = TimeoutError
        self.refused()
        self.assertEqual(self.peer.sendall.call_count, 1)
        self.peer.sendall.side_effect = None
        self.peer.recv.side_effect = OSError("synthetic")
        self.refused()
        self.assertEqual(self.peer.sendall.call_count, 2)
        self.assertEqual(self.net.socket.call_count, 3)
