"""Offline owner plugin code exchange. No service or database operations.

The operator must quiesce both loaders and all other writers, fence restarts,
authenticate both full manifests and preserve a separate trusted rollback
payload. No same-UID adversary can be excluded by file permissions alone.
Interrupted transitions resume from the verified live prefix in either
direction. Never load or delete an archive as part of recovery.
"""

from contextlib import ExitStack, contextmanager
import ctypes
from hashlib import sha256
import os
from pathlib import PurePosixPath
import re
import secrets
import stat
import sys
from typing import NamedTuple


_PATH = (".hermes", "profiles", "owner", "plugins", "ihome-owner-reminders")
_BASE = frozenset({
    "__init__.py", "actions.py", "identity.py", "plugin.yaml", "receipts.py",
    "runtime.py", "store.py", "task_report.py", "times.py", "zalo.py",
})
_ADDED = ("health_intent.py", "health_socket.py", "health_question.py")
_REPLACE = ("runtime.py", "identity.py", "__init__.py")
_TARGET = _BASE.union(_ADDED)
_PINS = frozenset({"owner.json", "dashboard.json"})
_CACHE = "__pycache__"
_LIMIT = 1024 * 1024
_NOREPLACE, _EXCHANGE = 1, 2


def _need(condition, reason):
    if not condition:
        raise ValueError(reason)


def _manifest(value, names):
    _need(type(value) is dict, "invalid_manifest")
    result = value.copy()
    _need(set(result) == names and all(
        type(k) is str and type(v) is str and re.fullmatch("[a-f0-9]{64}", v)
        for k, v in result.items()), "invalid_manifest")
    return result


class _Plan:
    def __init__(self, old, new):
        self.old = _manifest(old, _BASE)
        self.new = _manifest(new, _TARGET)
        _need(all(self.old[k] == self.new[k] for k in _BASE.difference(_REPLACE)), "protected_code")
        # Load dependencies before the entry point. Rollback reverses exactly
        # this order, including when interrupted while already rolling back.
        self.order = _ADDED + tuple(k for k in _REPLACE if self.old[k] != self.new[k])

    def payload(self, raw, rollback):
        _need(type(rollback) is bool and type(raw) is dict, "invalid_payload")
        result = raw.copy()
        target = self.old if rollback else self.new
        _need(set(result) == set(self.order).intersection(target), "incomplete_delta")
        for name, data in result.items():
            _need(type(name) is str and type(data) is bytes and 0 < len(data) <= _LIMIT
                  and sha256(data).hexdigest() == target[name], "invalid_payload")
        return result

    def position(self, snapshot):
        actual = {k: v.digest for k, v in snapshot.items() if k not in _PINS and k != _CACHE}
        expected = self.old.copy()
        if actual == expected:
            return 0
        for position, name in enumerate(self.order, 1):
            expected[name] = self.new[name]
            if actual == expected:
                return position
        raise ValueError("unrecognized_package")

    def state(self, position):
        return "old" if position == 0 else "new" if position == len(self.order) else "partial"


class _Entry(NamedTuple):
    identity: tuple
    changed: int
    digest: str | tuple | None


def _entry(info, digest=None):
    identity = (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_uid,
                info.st_gid, info.st_size, info.st_mtime_ns)
    return _Entry(identity, info.st_ctime_ns, digest)


def _moved(before, after):
    # Linux updates ctime on rename. All other properties must still match.
    if before is None or after is None:
        return before is after
    return before.identity == after.identity and before.digest == after.digest


def _stat(parent, name):
    return os.stat(name, dir_fd=parent, follow_symlinks=False)


def _directory(info):
    _need(stat.S_ISDIR(info.st_mode), "not_directory")
    return info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid


def _rename(source, name, destination, flags):
    # Never use replacing rename or unlink, even as a compatibility fallback.
    function = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    _need(function is not None, "rename_unavailable")
    function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    function.restype = ctypes.c_int
    key = os.fsencode(name)
    _need(function(source, key, destination, key, flags) == 0, "exchange_failed")


class _Tree:
    def __init__(self, path, uid, stack):
        import fcntl

        _need(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == uid, "wrong_owner")
        self.uid = uid
        self.stack = stack
        self.chain = []
        self.archive = None
        self.stage = None
        self.flags = os.O_CLOEXEC | os.O_NOFOLLOW
        self.folders = self.flags | os.O_DIRECTORY
        parent = None
        for i, name in enumerate(path.parts):
            left = len(path.parts) - i
            fd = self._pin(parent, name, traverse=left > 3)
            if left == 6:
                root = os.fstat(fd)
                _need(root.st_uid == root.st_gid == uid and stat.S_IMODE(root.st_mode) == 0o700,
                      "unsafe_home_mount")
            elif left in (4, 5):
                middle = os.fstat(fd)
                _need(middle.st_uid in (0, uid) and not middle.st_mode & 0o022, "unsafe_parent")
            elif left == 3:
                self.home = fd
            parent = fd
        self.live = parent
        _need(os.fstat(self.home).st_dev == os.fstat(self.live).st_dev, "cross_device")
        fcntl.flock(self.live, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.verify()

    def _pin(self, parent, name, *, traverse=False):
        fd = os.open(name, self.folders | (os.O_PATH if traverse else os.O_RDONLY), dir_fd=parent)
        self.stack.callback(os.close, fd)
        info = os.fstat(fd)
        stamp = _directory(info)
        _need(stamp == _directory(_stat(parent, name)), "parent_changed")
        if not traverse:
            mode = stat.S_IMODE(info.st_mode)
            _need(info.st_uid == info.st_gid == self.uid and
                  (mode == 0o700 or name == "plugins" and mode in (0o750, 0o755)), "unsafe_directory")
        self.chain.append((parent, name, fd, stamp))
        return fd

    def verify(self):
        for parent, name, fd, stamp in self.chain:
            _need(_directory(_stat(parent, name)) == stamp == _directory(os.fstat(fd)), "parent_changed")

    def _file(self, parent, name, *, cache=False):
        info = _stat(parent, name)
        modes = (0o600, 0o640, 0o644) if cache else (0o600,)
        _need(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) in modes
              and info.st_uid == info.st_gid == self.uid and info.st_nlink == 1
              and info.st_dev == os.fstat(parent).st_dev and 0 < info.st_size <= _LIMIT, "unsafe_file")
        stamp = _entry(info)
        # Only inspect identity metadata for the enrollment records.
        pin = name in _PINS
        flags = os.O_PATH if pin else os.O_RDONLY | os.O_NONBLOCK
        fd = os.open(name, self.flags | flags, dir_fd=parent)
        try:
            _need(_entry(os.fstat(fd)) == stamp, "file_changed")
            if not pin:
                h = sha256()
                remaining = info.st_size
                while remaining:
                    block = os.read(fd, min(65536, remaining))
                    _need(block, "short_read")
                    h.update(block)
                    remaining -= len(block)
                _need(not os.read(fd, 1), "file_changed")
            _need(_entry(_stat(parent, name)) == stamp == _entry(os.fstat(fd)), "file_changed")
            return stamp if pin else stamp._replace(digest=h.hexdigest())
        finally:
            os.close(fd)

    def _cache(self, parent):
        info = _stat(parent, _CACHE)
        _need(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == self.uid
              and info.st_dev == os.fstat(parent).st_dev and stat.S_IMODE(info.st_mode) in
              (0o700, 0o750, 0o755), "unsafe_cache")
        expected = _entry(info)
        fd = os.open(_CACHE, self.folders | os.O_RDONLY, dir_fd=parent)
        try:
            _need(_entry(os.fstat(fd)) == expected, "cache_changed")
            contents = []
            names = sorted(os.listdir(fd))
            _need(len(names) <= 3 * len(_TARGET), "unsafe_cache")
            for name in names:
                match = re.fullmatch(r"([a-z_][a-z_0-9]*)\.cpython-[0-9]{2,3}(?:\.opt-[12])?\.pyc", name)
                _need(match and match[1] + ".py" in _TARGET, "unsafe_cache")
                contents.append((name, self._file(fd, name, cache=True)))
            _need(_entry(_stat(parent, _CACHE)) == expected == _entry(os.fstat(fd))
                  and names == sorted(os.listdir(fd)), "cache_changed")
            return expected._replace(digest=tuple(contents))
        finally:
            os.close(fd)

    def scan(self, *, staging=False):
        self.verify()
        parent = self.stage if staging else self.live
        stamp = _entry(os.fstat(parent))
        names = set(os.listdir(parent))
        _need(names <= _TARGET | _PINS | {_CACHE}, "unexpected_member")
        if staging:
            _need(not names.intersection(_PINS), "unexpected_member")
        else:
            _need(_BASE | _PINS <= names, "missing_member")
        result = {name: self._cache(parent) if name == _CACHE else self._file(parent, name)
                  for name in names}
        self.verify()
        _need(_entry(os.fstat(parent)) == stamp and names == set(os.listdir(parent)), "directory_changed")
        return result

    def prepare(self, entries):
        self.verify()
        self.archive = ".ihome-upgrade-" + secrets.token_hex(16)
        os.mkdir(self.archive, 0o700, dir_fd=self.home)
        self.stage = self._pin(self.home, self.archive)
        os.fsync(self.home)
        _need(not os.listdir(self.stage), "unsafe_stage")
        result = {}
        for name, body in entries.items():
            self.verify()
            fd = os.open(name, self.flags | os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                         0o600, dir_fd=self.stage)
            try:
                rest = memoryview(body)
                while rest:
                    n = os.write(fd, rest)
                    _need(n > 0, "short_write")
                    rest = rest[n:]
                os.fsync(fd)
                meta = _entry(os.fstat(fd), sha256(body).hexdigest())
            finally:
                os.close(fd)
            result[name] = meta
        os.fsync(self.stage)
        _need(self.scan(staging=True) == result, "stage_drift")
        return result

    def swap(self, name, have, incoming):
        # Keep both inode references alive across the syscall. A competing
        # rename can change a name, but cannot recycle a held inode.
        with ExitStack() as stack:
            held = []
            flags = self.flags | os.O_PATH | (os.O_DIRECTORY if name == _CACHE else 0)
            for parent, expected, target in ((self.live, have, self.stage),
                                             (self.stage, incoming, self.live)):
                if expected is None:
                    continue  # RENAME_NOREPLACE enforces absence at the syscall.
                fd = os.open(name, flags, dir_fd=parent)
                stack.callback(os.close, fd)
                _need(_entry(_stat(parent, name)) == expected._replace(digest=None)
                      == _entry(os.fstat(fd)), "concurrent_change")
                held.append((fd, expected.identity, target))
            self.verify()
            if have and incoming:
                _rename(self.stage, name, self.live, _EXCHANGE)
            elif have:
                _rename(self.live, name, self.stage, _NOREPLACE)
            else:
                _need(incoming, "missing_delta")
                _rename(self.stage, name, self.live, _NOREPLACE)
            os.fsync(self.live)
            os.fsync(self.stage)
            self.verify()
            for fd, identity, target in held:
                _need(_entry(os.fstat(fd)).identity == identity == _entry(_stat(target, name)).identity,
                      "exchange_unverified")


@contextmanager
def _locked(directory, uid):
    _need(type(uid) is int and 0 < uid < 2**31, "wrong_owner")
    _need(isinstance(directory, (str, PurePosixPath)), "wrong_directory")
    path = PurePosixPath(directory)
    _need(path.anchor == "/" and ".." not in path.parts and path.parts[-5:] == _PATH
          and "\x00" not in str(path), "wrong_directory")
    _need(sys.platform == "linux" and hasattr(os, "O_PATH"), "linux_required")
    try:
        with ExitStack() as stack:
            yield _Tree(path, uid, stack)
    except OSError:
        raise ValueError("filesystem_unverified") from None


def _same_except(before, after, name, incoming):
    _need(_moved(incoming, after.get(name)), "exchange_unverified")
    rest = before.copy()
    rest.pop(name, None)
    _need(rest == {k: v for k, v in after.items() if k != name}, "concurrent_change")


def inspect(directory, old, new, *, uid=10003):
    """Read-only. Return old, new, or a recoverable prefix. Refuse any other mix."""
    plan = _Plan(old, new)
    with _locked(directory, uid) as tree:
        before = tree.scan()
        position = plan.position(before)
        _need(before == tree.scan(), "concurrent_change")
        return plan.state(position)


def apply(directory, old, new, payload, *, rollback=False, uid=10003):
    """Move toward one full manifest. Never execute, remove, or restore data.

    Supply the entire target delta even when retrying. On any exception keep
    loaders stopped. Recheck the operator's original identity witnesses and
    the entire live manifest before resuming or rolling back. The archive is
    relative to the profile root. Only the operator decides its retention.
    """
    plan = _Plan(old, new)
    payload = plan.payload(payload, rollback)
    with _locked(directory, uid) as tree:
        live = tree.scan()
        start = plan.position(live)
        pending = plan.order[:start][::-1] if rollback else plan.order[start:]
        sequence = ((_CACHE,) if _CACHE in live else ()) + pending
        staged = tree.prepare({k: payload[k] for k in pending if k in payload}) if sequence else {}
        for name in sequence:
            _need(tree.scan() == live and tree.scan(staging=True) == staged, "concurrent_change")
            tree.swap(name, live.get(name), staged.get(name))
            current, retained = tree.scan(), tree.scan(staging=True)
            _same_except(live, current, name, staged.get(name))
            _same_except(staged, retained, name, live.get(name))
            live, staged = current, retained
        _need(live == tree.scan() and _CACHE not in live, "concurrent_change")
        state = plan.state(plan.position(live))
        _need(state == ("old" if rollback else "new"), "incomplete_exchange")
        return {"state": state, "changed": len(pending), "recovered": plan.state(start) == "partial",
                "archive": tree.archive}
