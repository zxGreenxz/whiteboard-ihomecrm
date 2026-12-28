"""Owner-only credentials. No shared paths, account attributes or health results.

The provisioning operator supplies the Fernet key separately, in a read-only
credential mount. The service runs as an unprivileged Linux user. No secrets are
passed through environment variables, command lines, logs or the agent API.
"""
from contextlib import contextmanager
import json
import os
import secrets
import stat
from pathlib import Path

from cryptography.fernet import Fernet

from .common import need, strict_json, ORIGINS, Stop


MAXIMUM = 96 * 1024


@contextmanager
def _directory(base):
    path = Path(base)
    need(os.name == "posix" and path.is_absolute() and path.resolve(strict=True) == path, "storage")
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        entry = os.fstat(fd)
        need(entry.st_uid == os.geteuid() and stat.S_IMODE(entry.st_mode) == 0o700, "storage")
        yield fd
    finally:
        os.close(fd)


def _read(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        meta = os.fstat(fd)
        need(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_uid == os.geteuid()
             and stat.S_IMODE(meta.st_mode) in (0o400, 0o600) and 0 < meta.st_size <= MAXIMUM, "storage")
        raw = os.read(fd, MAXIMUM + 1)
        need(len(raw) == meta.st_size, "storage")
        return raw
    finally:
        os.close(fd)


class Sealed:
    def __init__(self, key):
        self._cipher = Fernet(key)

    def encode(self, origin, record):
        need(origin in ORIGINS and type(record) is str and 0 < len(record) < MAXIMUM // 2, "storage")
        data = {"v": 1, "origin": origin, "record": record}
        value = self._cipher.encrypt(json.dumps(data, ensure_ascii=False).encode("utf-8"))
        need(len(value) <= MAXIMUM, "storage")
        return value

    def decode(self, value):
        try:
            need(type(value) is bytes and 0 < len(value) <= MAXIMUM, "storage")
            data = strict_json(self._cipher.decrypt(value))
            need(set(data) == {"v", "origin", "record"} and type(data["v"]) is int and data["v"] == 1
                 and data["origin"] in ORIGINS and type(data["record"]) is str, "storage")
            return data["origin"], data["record"]
        except Exception:
            raise Stop("storage") from None


def write_private(directory, name, value, *, replace):
    # The daemon holds an exclusive flock on directory for its entire lifetime.
    # A crash leaves either a complete account file or only the uncommitted file.
    need(type(value) is bytes and 0 < len(value) <= MAXIMUM, "storage")
    with _directory(directory) as parent:
        if not replace:
            try:
                os.stat(name, dir_fd=parent, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise Stop("storage")
        tmp = ".pending-" + secrets.token_hex(12)
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        try:
            with os.fdopen(fd, "wb") as file:
                file.write(value)
                file.flush()
                os.fsync(file.fileno())
            os.replace(tmp, name, src_dir_fd=parent, dst_dir_fd=parent)
            os.fsync(parent)
        finally:
            try:
                os.unlink(tmp, dir_fd=parent)
            except FileNotFoundError:
                pass


@contextmanager
def writer_lock(directory):
    import fcntl
    import re
    with _directory(directory) as parent:
        fcntl.flock(parent, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for name in os.listdir(parent):
            if re.fullmatch(r"\.pending-[0-9a-f]{24}", name):
                entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
                need(stat.S_ISREG(entry.st_mode) and entry.st_uid == os.geteuid()
                     and entry.st_nlink == 1 and stat.S_IMODE(entry.st_mode) == 0o600, "storage")
                os.unlink(name, dir_fd=parent)
        yield


class CredentialStore:
    NAME = "account.bin"
    REVOKING = "revoking.bin"

    def __init__(self, directory, key_dir):
        self.directory = directory
        with _directory(key_dir) as parent:
            self.seal = Sealed(_read(parent, "key"))

    def blocked(self):
        with _directory(self.directory) as parent:
            try:
                _read(parent, self.REVOKING)
            except FileNotFoundError:
                return False
            try:
                _read(parent, self.NAME)
            except FileNotFoundError:
                return True
            raise Stop("storage")

    def load(self):
        name = self.REVOKING if self.blocked() else self.NAME
        with _directory(self.directory) as parent:
            try:
                value = _read(parent, name)
            except FileNotFoundError:
                return None
            return self.seal.decode(value)

    def save(self, origin, record):
        need(not self.blocked(), "revoke_pending")
        write_private(self.directory, self.NAME, self.seal.encode(origin, record), replace=False)

    @contextmanager
    def prepare_rotation(self, expected):
        """Actually reserve and sync a full encrypted slot before exchanging a single-use grant.

        The caller holds writer_lock and the broker's serial lock through the
        entire exchange. A crash can leave a .pending file, never a partial
        account. The journal determines whether its grant may be used again.
        """
        need(not self.blocked() and self.load() == expected, "storage")
        with _directory(self.directory) as parent:
            name = ".pending-" + secrets.token_hex(12)
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            committed = False
            try:
                with os.fdopen(fd, "wb") as file:
                    need(file.write(bytes(MAXIMUM)) == MAXIMUM, "storage")
                    file.flush()
                    os.fsync(file.fileno())
                    os.fsync(parent)

                    def save(origin, record):
                        nonlocal committed
                        need(not committed and origin == expected[0] and not self.blocked()
                             and self.load() == expected, "storage")
                        committed = True
                        data = self.seal.encode(origin, record)
                        file.seek(0)
                        need(file.write(data) == len(data), "storage")
                        file.truncate()
                        file.flush()
                        os.fsync(file.fileno())
                        os.replace(name, self.NAME, src_dir_fd=parent, dst_dir_fd=parent)
                        os.fsync(parent)

                    yield save
            finally:
                try:
                    os.unlink(name, dir_fd=parent)
                except FileNotFoundError:
                    pass

    def block(self):
        if not self.blocked():
            with _directory(self.directory) as parent:
                _read(parent, self.NAME)
                os.rename(self.NAME, self.REVOKING, src_dir_fd=parent, dst_dir_fd=parent)
                os.fsync(parent)

    def clear(self):
        with _directory(self.directory) as parent:
            if not self.blocked():
                need(self.load() is None, "storage")
                return
            os.unlink(self.REVOKING, dir_fd=parent)
            os.fsync(parent)
