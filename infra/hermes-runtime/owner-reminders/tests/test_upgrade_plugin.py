"""Synthetic plugin roots. Exercise the Linux protocol even on Windows."""

from contextlib import ExitStack, contextmanager
from hashlib import sha256
import os
from pathlib import Path, PurePosixPath
import stat
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from ops import upgrade_plugin as upgrade


UID = 10003
DIRECTORY = PurePosixPath("/fixture/.hermes/profiles/owner/plugins/ihome-owner-reminders")
BASE = {name: ("before-" + name).encode() for name in (
    "__init__.py", "actions.py", "identity.py", "plugin.yaml", "receipts.py",
    "runtime.py", "store.py", "task_report.py", "times.py", "zalo.py",
)}
ADDED = ("health_intent.py", "health_socket.py", "health_question.py")
CHANGED = ("runtime.py", "identity.py", "__init__.py")
DELTA = {name: ("after-" + name).encode() for name in ADDED + CHANGED}
BACK = {name: BASE[name] for name in CHANGED}
PINS = {"owner.json": b"owner-fixture", "dashboard.json": b"dashboard-fixture"}
OLD = {k: sha256(v).hexdigest() for k, v in BASE.items()}
NEW = {k: sha256(v).hexdigest() for k, v in (BASE | DELTA).items()}


class Crash(BaseException):
    pass


class Node:
    def __init__(self, number, data=None, mode=None):
        self.kind = stat.S_IFDIR if data is None else stat.S_IFREG
        self.mode = mode if mode is not None else (0o700 if data is None else 0o600)
        self.children = {} if data is None else None
        self.data = data
        self.uid = self.gid = UID
        self.ino = number
        self.dev = 12
        self.nlink = 1
        self.ctime = self.mtime = 1

    def info(self):
        size = len(self.children) if self.children is not None else len(self.data)
        return SimpleNamespace(st_uid=self.uid, st_gid=self.gid, st_nlink=self.nlink, st_ino=self.ino,
                               st_dev=self.dev, st_mode=self.kind | self.mode, st_size=size,
                               st_ctime_ns=self.ctime, st_mtime_ns=self.mtime)


class MemoryFS:
    O_RDONLY, O_NONBLOCK, O_NOFOLLOW, O_CLOEXEC, O_DIRECTORY = 0, 1, 2, 4, 8
    O_PATH, O_WRONLY, O_CREAT, O_EXCL = 16, 32, 64, 128

    def __init__(self, *, cache=True):
        self.ids = [UID] * 4
        self.count = 0
        self.fds, self.cursors = {}, {}
        self.moves, self.synced = [], []
        self.written = set()
        self.root = parent = self.node()
        self.parents = {"/": parent}
        for part in DIRECTORY.parts[1:]:
            child = self.node()
            self.parents[part] = parent.children[part] = child
            parent = child
        self.home = self.parents["owner"]
        self.plugin = parent
        self.plugin.children.update({k: self.node(v) for k, v in (BASE | PINS).items()})
        self.initial = self.plugin.children.copy()
        self.cache = self.node(mode=0o755)
        self.cache.children["identity.cpython-312.pyc"] = self.node(b"cache", mode=0o644)
        if cache:
            self.plugin.children["__pycache__"] = self.cache
        self.before = self.after = None

    def node(self, data=None, mode=None):
        self.count += 1
        return Node(self.count, data, mode)

    def getuid(self):
        return self.ids[0]

    def geteuid(self):
        return self.ids[1]

    def getgid(self):
        return self.ids[2]

    def getegid(self):
        return self.ids[3]

    def _children(self, fd):
        return self.fds[fd].children if fd is not None else {"/": self.root}

    def stat(self, name, *, dir_fd, follow_symlinks):
        assert not follow_symlinks
        try:
            return self._children(dir_fd)[name].info()
        except KeyError:
            raise FileNotFoundError from None

    def open(self, name, flags, mode=None, *, dir_fd):
        assert flags & self.O_NOFOLLOW and flags & self.O_CLOEXEC
        entries = self._children(dir_fd)
        if flags & self.O_CREAT:
            assert mode == 0o600 and flags & self.O_EXCL and flags & self.O_WRONLY
            assert name in DELTA and self.fds[dir_fd] not in self.parents.values()
            if name in entries:
                raise FileExistsError
            entries[name] = self.node(b"")
            self.written.add(entries[name])
        if name not in entries or entries[name].kind == stat.S_IFLNK:
            raise FileNotFoundError
        if name in PINS:
            assert flags & self.O_PATH
        node = entries[name]
        assert bool(flags & self.O_DIRECTORY) == (node.children is not None)
        fd = max(self.fds, default=0) + 1
        self.fds[fd], self.cursors[fd] = node, 0
        return fd

    def close(self, fd):
        del self.fds[fd], self.cursors[fd]

    def fstat(self, fd):
        return self.fds[fd].info()

    def listdir(self, fd):
        return list(self._children(fd))

    def fsync(self, fd):
        self.synced.append(self.fds[fd])

    def read(self, fd, size):
        node = self.fds[fd]
        assert node not in (self.initial[k] for k in PINS)
        start = self.cursors[fd]
        data = node.data[start:start + min(size, 11)]
        self.cursors[fd] += len(data)
        return data

    def mkdir(self, name, mode, *, dir_fd):
        assert self.fds[dir_fd] is self.home and mode == 0o700
        assert name.startswith(".ihome-upgrade-")
        if name in self.home.children:
            raise FileExistsError
        self.home.children[name] = self.node()

    def write(self, fd, data):
        node = self.fds[fd]
        assert node in self.written
        block = bytes(data[:7])
        node.data += block
        return len(block)

    def rename(self, source, name, destination, flags):
        left, right = self._children(source), self._children(destination)
        if self.before:
            self.before(name, left, right)
        assert name in (*DELTA, "__pycache__")
        if flags == 1:
            if name in right:
                raise ValueError("exchange_failed")
            right[name] = left.pop(name)
        else:
            assert flags == 2 and name in CHANGED and name in right
            right[name], left[name] = left[name], right[name]
            left[name].ctime += 1
        right[name].ctime += 1
        self.moves.append((name, flags))
        if self.after:
            self.after(name)

    @contextmanager
    def active(self):
        fcntl = SimpleNamespace(flock=Mock(), LOCK_EX=2, LOCK_NB=4)
        with ExitStack() as scope:
            scope.enter_context(patch.dict(sys.modules, {"fcntl": fcntl}))
            scope.enter_context(patch.object(upgrade, "sys", SimpleNamespace(platform="linux")))
            scope.enter_context(patch.object(upgrade, "os", self))
            scope.enter_context(patch.object(upgrade, "_rename", self.rename))
            yield fcntl
        assert not self.fds


def apply(rollback=False):
    return upgrade.apply(DIRECTORY, OLD, NEW, BACK if rollback else DELTA, rollback=rollback)


def inspect():
    return upgrade.inspect(DIRECTORY, OLD, NEW)


class Exchange(unittest.TestCase):
    def assertContent(self, fs, *, new):
        expected = BASE | (DELTA if new else {}) | PINS
        self.assertEqual({k: v.data for k, v in fs.plugin.children.items()}, expected)
        for name in (BASE | PINS).keys() - set(CHANGED):
            self.assertIs(fs.plugin.children[name], fs.initial[name])
        self.assertEqual(fs.home.children["plugins"].children[DIRECTORY.name], fs.plugin)
        self.assertTrue(all(node.mode == 0o600 for node in fs.plugin.children.values()))

    def test_round_trip_and_replay_preserve_pins_and_archive_displaced_code(self):
        fs = MemoryFS()
        with fs.active() as lock:
            self.assertEqual(inspect(), "old")
            self.assertEqual(fs.moves, [])
            result = apply()
            self.assertEqual(result["state"], "new")
            self.assertEqual(inspect(), "new")
            self.assertEqual(result["changed"], 6)
            self.assertFalse(result["recovered"])
            self.assertContent(fs, new=True)
            self.assertEqual(fs.moves, [("__pycache__", 1)] + [(k, 1) for k in ADDED]
                             + [(k, 2) for k in CHANGED])
            archive = fs.home.children[result["archive"]]
            self.assertIs(archive.children["__pycache__"], fs.cache)
            for key in CHANGED:
                self.assertIs(archive.children[key], fs.initial[key])
            self.assertIn(archive, fs.synced)
            self.assertIn(fs.plugin, fs.synced)
            self.assertTrue(fs.written.issubset(set(fs.synced)))
            self.assertEqual(apply(), dict(state="new", changed=0, recovered=False, archive=None))
            previous = fs.plugin.children.copy()
            undo = apply(True)
            self.assertEqual(undo["state"], "old")
            self.assertEqual([k for k, _ in fs.moves[-6:]], [*reversed(DELTA)])
            for name in DELTA:
                self.assertIs(fs.home.children[undo["archive"]].children[name], previous[name])
            self.assertContent(fs, new=False)
            self.assertEqual(apply(True), dict(state="old", changed=0, recovered=False, archive=None))
            self.assertEqual(len(fs.moves), 13)
            self.assertTrue(all(call.args[1] == 6 for call in lock.flock.call_args_list))

    def test_stop_at_every_file_then_resume_or_reverse_without_reusing_archive(self):
        for first in (False, True):
            for finish in (False, True):
                for stop in range(1, 8):
                    with self.subTest(first=first, finish=finish, stop=stop):
                        fs = MemoryFS()
                        with fs.active():
                            if first:
                                apply()
                                fs.plugin.children["__pycache__"] = fs.cache
                                fs.moves.clear()

                            def abort(_):
                                if len(fs.moves) == stop:
                                    raise Crash

                            fs.after = abort
                            with self.assertRaises(Crash):
                                apply(first)
                            fs.after = None
                            self.assertFalse(fs.fds)
                            index = 7 - stop if first else stop - 1
                            self.assertEqual(inspect(), "old" if index == 0 else
                                             "new" if index == 6 else "partial")
                            recovered = apply(finish)
                            self.assertEqual(recovered["recovered"], 0 < index < 6)
                            self.assertEqual(recovered["changed"], index if finish else 6 - index)
                            self.assertContent(fs, new=not finish)
                            self.assertIsNone(apply(finish)["archive"])

    def test_unchanged_optional_module_is_never_replaced(self):
        fs = MemoryFS()
        name = "runtime.py"
        target = NEW | {name: OLD[name]}
        with fs.active():
            for payload, reverse, state in ((DELTA, False, "new"), (BACK, True, "old")):
                data = {k: v for k, v in payload.items() if k != name}
                result = upgrade.apply(DIRECTORY, OLD, target, data, rollback=reverse)
                self.assertEqual((result["state"], result["changed"]), (state, 5))
                self.assertIs(fs.plugin.children[name], fs.initial[name])

    def test_reject_manifest_or_payload_mismatch_before_touching_files(self):
        digest = sha256(b"other").hexdigest()
        for old, new, body in (
            (OLD, NEW, {}), (OLD, NEW, DELTA | PINS), (OLD, NEW | {"owner.json": digest}, DELTA),
            (OLD | {"../outside.py": digest}, NEW, DELTA),
            (OLD, NEW | {"store.py": digest}, DELTA), (OLD, NEW | {"zalo.py": digest}, DELTA),
            (OLD, NEW | {"plugin.yaml": digest}, DELTA), (OLD, NEW | {"actions.py": digest}, DELTA),
            (OLD, NEW | {"runtime.py": "aa"}, DELTA), (OLD, NEW, DELTA | {"runtime.py": b"bad"}),
            (OLD, NEW, DELTA | {"identity.py": bytearray(DELTA["identity.py"])}),
            (OLD, NEW, DELTA | {"__init__.py": b""}), (OLD, NEW, DELTA | {"../bad": b"bad"}),
            (OLD, NEW, BACK),
        ):
            with patch.object(upgrade, "_locked") as access, self.assertRaises(ValueError):
                try:
                    upgrade.apply(DIRECTORY, old, new, body)
                finally:
                    access.assert_not_called()
        with self.assertRaises(ValueError):
            upgrade.apply(DIRECTORY, OLD, NEW, DELTA, rollback=1)

    def test_unsafe_path_identity_permissions_members_or_unrecognized_mix(self):
        for path in ("", "plugins/ihome-owner-reminders", "/x/../" + str(DIRECTORY),
                     DIRECTORY.parent, DIRECTORY.parent / "other", str(DIRECTORY).replace("owner/", "guest/")):
            with self.assertRaisesRegex(ValueError, "wrong_directory"):
                upgrade.inspect(path, OLD, NEW)
        for mutation in (
            lambda f: f.ids.__setitem__(0, 0), lambda f: f.ids.__setitem__(1, 0),
            lambda f: f.ids.__setitem__(2, 1), lambda f: f.ids.__setitem__(3, 1),
            lambda f: setattr(f.parents["fixture"], "mode", 0o755),
            lambda f: setattr(f.parents["fixture"], "uid", 99),
            lambda f: setattr(f.parents[".hermes"], "mode", 0o777),
            lambda f: setattr(f.parents["profiles"], "kind", stat.S_IFLNK),
            lambda f: setattr(f.home, "mode", 0o755), lambda f: setattr(f.plugin, "mode", 0o750),
            lambda f: setattr(f.parents["plugins"], "mode", 0o777),
            lambda f: setattr(f.plugin, "uid", 0), lambda f: setattr(f.plugin, "dev", 722),
            lambda f: setattr(f.initial["owner.json"], "kind", stat.S_IFLNK),
            lambda f: setattr(f.initial["dashboard.json"], "mode", 0o644),
            lambda f: setattr(f.initial["identity.py"], "nlink", 2),
            lambda f: setattr(f.initial["runtime.py"], "kind", stat.S_IFIFO),
            lambda f: setattr(f.initial["zalo.py"], "data", b"different"),
            lambda f: setattr(f.initial["store.py"], "gid", 44),
            lambda f: f.plugin.children.pop("owner.json"),
            lambda f: f.plugin.children.pop("plugin.yaml"),
            lambda f: f.plugin.children.update({"extra": f.node(b"unrelated")}),
            lambda f: f.plugin.children.update({"identity.py": f.node(DELTA["identity.py"])}),
            lambda f: f.plugin.children.update({ADDED[1]: f.node(DELTA[ADDED[1]])}),
            lambda f: f.cache.children.update({"other.pyc": f.node(b"foreign")}),
            lambda f: setattr(f.cache, "kind", stat.S_IFLNK),
            lambda f: setattr(next(iter(f.cache.children.values())), "nlink", 2),
        ):
            fs = MemoryFS()
            mutation(fs)
            with fs.active():
                for attempt in (inspect, apply):
                    with self.assertRaises(ValueError):
                        attempt()
                self.assertFalse(fs.moves)
                self.assertFalse(fs.written)

    def test_lock_and_staging_failures_leave_live_files_intact(self):
        fs = MemoryFS(cache=False)
        with fs.active() as fcntl:
            fcntl.flock.side_effect = BlockingIOError
            with self.assertRaisesRegex(ValueError, "filesystem_unverified"):
                apply()
            fcntl.flock.side_effect = None
            with patch.object(fs, "write", return_value=0), self.assertRaisesRegex(ValueError, "short_write"):
                apply()
            with patch.object(fs, "fsync", side_effect=OSError), self.assertRaises(ValueError):
                apply()
            self.assertFalse(fs.moves)
            self.assertContent(fs, new=False)
            self.assertEqual(inspect(), "old")
            self.assertEqual(apply()["state"], "new")

    def test_late_destination_and_displaced_file_never_get_overwritten(self):
        fs = MemoryFS(cache=False)
        unexpected = fs.node(b"interloper")

        def create_late(name, _left, right):
            right[name] = unexpected

        fs.before = create_late
        with fs.active(), self.assertRaisesRegex(ValueError, "exchange_failed"):
            apply()
        self.assertIs(fs.plugin.children[ADDED[0]], unexpected)
        self.assertFalse(fs.moves)
        fs = MemoryFS(cache=False)

        def replace_late(name, _left, right):
            if name == "identity.py":
                right[name] = unexpected

        fs.before = replace_late
        with fs.active(), self.assertRaisesRegex(ValueError, "exchange_unverified"):
            apply()
        archives = [node for k, node in fs.home.children.items() if k.startswith(".ihome-upgrade-")]
        self.assertIs(archives[0].children["identity.py"], unexpected)
        self.assertEqual(unexpected.data, b"interloper")

    def test_after_exchange_stop_on_parent_pin_or_foreign_write(self):
        for mutate in (lambda f: f.parents["plugins"].children.update({DIRECTORY.name: f.node()}),
                       lambda f: f.plugin.children.update({"owner.json": f.node(PINS["owner.json"])}),
                       lambda f: setattr(f.initial["store.py"], "data", b"tampered"),
                       lambda f: setattr(f.initial["identity.py"], "ctime", 99)):
            fs = MemoryFS(cache=False)
            fs.after = lambda name: mutate(fs)
            with fs.active(), self.assertRaises(ValueError):
                apply()
            self.assertEqual(len(fs.moves), 1)


if sys.platform == "linux" and os.getuid() == os.getgid() == UID:
    class LinuxExchange(unittest.TestCase):
        def setUp(self):
            self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
            self.path = self.root.joinpath(*DIRECTORY.parts[2:])
            self.path.mkdir(parents=True, mode=0o700)
            self.path.parent.chmod(0o755)
            self.path.parent.parent.chmod(0o700)
            for name, data in (BASE | PINS).items():
                item = self.path / name
                item.write_bytes(data)
                item.chmod(0o600)

        def test_real_exchange_and_reverse_with_non_root_uid(self):
            cache = self.path / "__pycache__"
            cache.mkdir(mode=0o700)
            pyc = cache / "identity.cpython-312.pyc"
            pyc.write_bytes(b"offline")
            pyc.chmod(0o600)
            pins = {k: (self.path / k).stat().st_ino for k in PINS}
            for payload, rollback, final in ((DELTA, False, "new"), (BACK, True, "old")):
                result = upgrade.apply(self.path, OLD, NEW, payload, rollback=rollback)
                self.assertEqual(result["state"], final)
                self.assertEqual(upgrade.inspect(self.path, OLD, NEW), final)
                self.assertEqual({k: (self.path / k).stat().st_ino for k in PINS}, pins)
                self.assertEqual({p.name: p.read_bytes() for p in self.path.iterdir()},
                                 BASE | PINS | ({} if rollback else DELTA))

        def test_actual_interruption_and_safe_reversal(self):
            move = upgrade._rename

            def fail_after_exchange(source, name, target, flags):
                move(source, name, target, flags)
                if name == "identity.py":
                    raise Crash

            with patch.object(upgrade, "_rename", fail_after_exchange), self.assertRaises(Crash):
                upgrade.apply(self.path, OLD, NEW, DELTA)
            self.assertEqual(upgrade.inspect(self.path, OLD, NEW), "partial")
            result = upgrade.apply(self.path, OLD, NEW, BACK, rollback=True)
            self.assertTrue(result["recovered"])
            self.assertEqual(result["state"], "old")
            self.assertEqual({p.name: p.read_bytes() for p in self.path.iterdir()}, BASE | PINS)

        def test_real_hardlink_and_symlink_rejected(self):
            original = self.path / "identity.py"
            other = self.root / "other"
            os.link(original, other)
            with self.assertRaises(ValueError):
                upgrade.apply(self.path, OLD, NEW, DELTA)
            original.unlink()
            original.symlink_to(other)
            with self.assertRaises(ValueError):
                upgrade.apply(self.path, OLD, NEW, DELTA)
            self.assertEqual(other.read_bytes(), BASE["identity.py"])
