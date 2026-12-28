"""Owner enrollment allows reads. Dispatch requires a host permit and a matching counter.

The host grants a public generation ID per ledger. Never back up its separate
watermark or recreate it from the database. The counter detects restored sends
even when a copy is written over the same inode. It is not a secret.
"""
from __future__ import annotations

from functools import partial
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time

from .store import DB_NAME, Store, StoreError, _check_file

NAME = "ihome-owner-reminders"
PERMITS = Path("/etc/ihome-owner-reminders")
WATERMARK = "dispatch-watermark.json"


def typing_v6(home):
    """Separate, opt-in deployment marker. No authority to read health or dispatch."""
    if os.name != "posix":
        return False
    try:
        path = home.parents[2] / ".owner-typing-v6"
        info = path.lstat()
        if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o444
                or info.st_nlink != 1 or info.st_uid != 0 or info.st_gid != 0 or info.st_size != 3):
            return False
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            return os.path.samestat(info, os.fstat(fd)) and os.read(fd, 4) == b"v6\n"
        finally:
            os.close(fd)
    except (AttributeError, IndexError, OSError):
        return False


def _unique_keys(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise StoreError("invalid_policy")
    return data


def _config(path: Path, uid: int, *, permit=False, watermark=False):
    before = path.lstat()
    if os.name == "posix":
        # Only the host can write a permit. The gateway must be able to read it
        # without root capabilities. Enrollment stays private to the owner.
        if before.st_uid != uid or (permit and (before.st_gid != os.getegid()
                or stat.S_IMODE(before.st_mode) not in (0o440, 0o640))) or (not permit and before.st_mode & 0o077):
            raise StoreError("unsafe_policy")
        if watermark and stat.S_IMODE(before.st_mode) != 0o600:
            raise StoreError("unsafe_policy")
    if (not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or path.resolve() != path
            or before.st_size > 2048):
        raise StoreError("unsafe_policy")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as file:
        raw = file.read(2049)
        after = os.fstat(file.fileno())
        final = path.lstat()
        # Windows lstat and fstat can report different ctime values for one
        # unchanged file. Compare path metadata with the same API on both sides.
        if (not os.path.samestat(before, after) or not os.path.samestat(after, final)
                or len(raw) != before.st_size or before.st_ctime_ns != final.st_ctime_ns
                or before.st_mtime_ns != after.st_mtime_ns or before.st_mtime_ns != final.st_mtime_ns):
            raise StoreError("changed_policy")
        result = json.loads(raw, object_pairs_hook=_unique_keys)
    if not isinstance(result, dict):
        raise StoreError("invalid_policy")
    return result


def _permit(channel: str, binding: str, path: Path):
    if (os.name != "posix" or not os.geteuid() or not os.getegid() or not binding
            or channel not in ("zalo", "push")):
        raise StoreError("no_permit")
    parent = PERMITS.lstat()
    if (not stat.S_ISDIR(parent.st_mode) or parent.st_uid or parent.st_mode & 0o022
            or PERMITS.resolve() != PERMITS):
        raise StoreError("unsafe_permit")
    data = _config(PERMITS / (channel + ".json"), 0, permit=True)
    since, grant = data.get("enabled_since"), data.get("grant_id")
    if (type(since) is not int or not 0 < since <= int(time.time())
            or not isinstance(grant, str) or not re.fullmatch(r"[0-9a-f]{64}", grant)):
        raise StoreError("invalid_permit")
    _check_file(path)
    info = path.lstat()
    expected = {"version": 2, "channel": channel, "binding": binding, "enabled_since": since,
                "database": f"{info.st_dev}/{info.st_ino}", "grant_id": grant}
    if type(data.get("version")) is not int or data != expected:
        raise StoreError("invalid_permit")
    return expected


def _mark(permit, seq):
    if type(seq) is not int or seq < 0:
        raise StoreError("invalid_sequence")
    return {"version": 1, "database": permit["database"], "grant_id": permit["grant_id"], "seq": seq}


def _check_mark(base, permit, seq):
    uid = os.geteuid() if os.name == "posix" else 0
    actual = _config(base / WATERMARK, uid, watermark=True)
    if (type(actual.get("seq")) is not int or type(actual.get("version")) is not int
            or actual != _mark(permit, seq)):
        raise StoreError("stale_watermark")


def _sync_directory(base):
    if os.name == "posix":
        fd = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _advance_watermark(path, permit, next_seq):
    # The caller holds BEGIN IMMEDIATE. Persist first: a crash between this
    # replace and SQLite commit leaves a mismatch, never permission to resend.
    base = path.parent
    _check_file(base, directory=True)
    value = _mark(permit, next_seq)
    fd, name = tempfile.mkstemp(dir=base, prefix=".dispatch-watermark.")
    try:
        with os.fdopen(fd, "w", encoding="ascii") as temp:
            if os.name == "posix":
                os.fchmod(temp.fileno(), 0o600)
            json.dump(value, temp, sort_keys=True)
            temp.flush()
            os.fsync(temp.fileno())
        if _permit(permit["channel"], permit["binding"], path) != permit:
            raise StoreError("permit_changed")
        _check_mark(base, permit, next_seq - 1)
        os.replace(name, base / WATERMARK)
        _sync_directory(base)
    finally:
        Path(name).unlink(missing_ok=True)


def _arm(store, channel):
    # Missing permits are the normal, read-only path. Avoid taking a writer
    # lock until the host has actually issued a grant.
    try:
        permit = _permit(channel, store.bindings[channel], store.path)
        # begin_send publishes the marker before SQLite commits. Serialize
        # with that writer so we never compare the new mark with the old row.
        with store._transaction() as db:
            if _permit(channel, store.bindings[channel], store.path) != permit:
                raise StoreError("changed_policy")
            _check_mark(store.base, permit, store._sequence(db))
    except StoreError as exc:
        # Only a definite refusal should expire pending reminders. A policy
        # changed during the read must skip this tick, like a busy database
        # or a sharing violation. The watcher catches transient errors.
        if str(exc) not in {"no_permit", "unsafe_permit", "invalid_permit", "unsafe_policy",
                            "invalid_policy", "invalid_sequence", "stale_watermark",
                            "unsafe_permissions", "unsafe_path"}:
            raise
        return False
    except (FileNotFoundError, NotADirectoryError, json.JSONDecodeError, UnicodeDecodeError, RecursionError):
        return False
    store.enabled_since = permit["enabled_since"]
    store.grant_id = permit["grant_id"]
    store.guard_before_send = partial(_advance_watermark, store.path, permit)
    return True


def checked_home():
    from hermes_constants import get_hermes_home, profile_name_for_home

    path = Path(get_hermes_home())
    if (not path.is_absolute() or path.resolve() != path or path.parts[-3:] != (".hermes", "profiles", "owner")
            or profile_name_for_home(path) != "owner"):
        raise StoreError("wrong_profile")
    _check_file(path, directory=True)
    return path


def current(home, channel="zalo"):
    """Use the same fixed location for gateway, Dashboard, backup and restore."""
    if Path(home) != checked_home() or channel not in ("zalo", "push"):
        raise StoreError("wrong_profile")
    plugin = Path(home) / "plugins" / NAME
    uid = os.geteuid() if os.name == "posix" else 0
    config = _config(plugin / "owner.json", uid)
    if (set(config) != {"profile", "version", "zalo", "push"} or config["profile"] != "owner"
            or type(config["version"]) is not int or config["version"] != 1):
        raise StoreError("invalid_enrollment")
    for key in ("zalo", "push"):
        if not isinstance(config[key], str) or not (key == "push" and config[key] == ""
                                                     or re.fullmatch(r"[a-f0-9]{64}", config[key])):
            raise StoreError("invalid_enrollment")
    base = Path(home) / "plugin-data" / NAME
    _check_file(base, directory=True)
    # Only the offline provisioning step creates the database. Treat a missing
    # file as an incident, not as a request to create another empty ledger.
    _check_file(base / DB_NAME)
    store = Store(base, zalo_binding=config["zalo"], push_binding=config["push"], create=False)
    store.guard_channel = channel
    return store, _arm(store, channel)
