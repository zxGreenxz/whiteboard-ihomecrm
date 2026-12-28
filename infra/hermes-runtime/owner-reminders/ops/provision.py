"""One-time, offline enrollment under the profile UID. Reads only public IDs via stdin."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import unicodedata

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from plugin.runtime import NAME, PERMITS, _config, _sync_directory, _unique_keys
from plugin.store import DB_NAME, Store, _check_file, _require
from plugin.zalo import _IDENTITY, binding_digest


def derive(public):
    _require(type(public) is dict and set(public) == {"channel", "basic_user"}, "invalid_identity")
    channel, user = public["channel"], public["basic_user"]
    _require(type(channel) is dict and set(channel) == set(_IDENTITY), "invalid_owner_channel")
    _require(type(user) is str and 0 < len(user) <= 512 and user == user.strip()
             and not any(unicodedata.category(c).startswith("C") for c in user), "invalid_principal")
    key = hashlib.sha256(("basic\0" + user).encode("utf-8")).hexdigest()[:32]
    owner = dict(version=1, profile="owner", zalo=binding_digest(channel), push="")
    return {"owner.json": owner, "dashboard.json": dict(version=1, principal="principal:dashboard:" + key)}


def _parent(path):
    info = path.lstat()
    _require(path.resolve() == path and stat.S_ISDIR(info.st_mode) and not getattr(info, "st_reparse_tag", 0)
             and (os.name != "posix" or info.st_uid == os.geteuid() and not info.st_mode & 0o022), "unsafe_parent")


def provision(home, public, *, apply=False):
    _require(home.is_absolute() and home.parts[-3:] == (".hermes", "profiles", "owner"), "wrong_owner")
    _check_file(home, directory=True)
    _require(not any(os.path.lexists(PERMITS / (k+".json")) for k in ("zalo", "push")), "armed")
    files = derive(public)
    package = home / "plugins" / NAME
    base = home / "plugin-data" / NAME
    for folder in (package.parent, package, base.parent):
        _parent(folder)
    for name in ("__init__.py", "plugin.yaml", "store.py", "runtime.py", "identity.py", "actions.py",
                 "receipts.py", "task_report.py", "times.py", "zalo.py"):
        entry = package / name
        _require(entry.resolve() == entry and entry.is_file(), "incomplete_package")
    # Any trace of an earlier install must go through restore or rebind.
    _require(not any(os.path.lexists(p) for p in [base, *(package / n for n in files)]), "already_provisioned")
    if apply:
        base.mkdir(mode=0o700)
        _check_file(base, directory=True)
        ledger = Store(base, zalo_binding=files["owner.json"]["zalo"])
        _check_file(base / DB_NAME)
        _require(not ledger.list_tasks(0, include_closed=True), "not_empty")
        for name, value in files.items():
            path = package / name
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
            with os.fdopen(fd, "wb") as out:
                out.write(json.dumps(value, sort_keys=True).encode())
                out.flush()
                os.fsync(out.fileno())
            _require(_config(path, os.geteuid() if os.name == "posix" else 0) == value, "changed_enrollment")
        if os.name == "posix":
            for folder in (base, base.parent, package):
                _sync_directory(folder)
    return {"ready": True, "initialized": bool(apply), "delivery": "off"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(4097)
        _require(len(raw) <= 4096, "invalid_identity")
        print(json.dumps(provision(args.home, json.loads(raw, object_pairs_hook=_unique_keys), apply=args.apply)))
    except (OSError, ValueError, sqlite3.Error, TypeError, RecursionError):
        parser.exit(1, "Không thể khởi tạo. Giữ tắt plugin, kiểm tra hồ sơ và dữ liệu hiện có.\n")
