"""Offline rollover for a verified owner's replacement Zalo channel.

Run only as the profile owner after stopping *both* consumers and withdrawing
all operator permits. The CLI never takes a destination from a chat or a flag.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from plugin.runtime import NAME, PERMITS, _config
from plugin.store import APP_ID, DB_NAME, VERSION, Store, StoreError, _check_file, _require


def _enrollment(path):
    data = _config(path, os.geteuid() if os.name == "posix" else 0)
    _require(set(data) == {"version", "profile", "zalo", "push"} and data["version"] == 1
             and data["profile"] == "owner" and isinstance(data["zalo"], str)
             and re.fullmatch(r"[a-f0-9]{64}", data["zalo"]), "invalid_enrollment")
    return data


def rotate(home, previous, now, *, apply=False, expect=None):
    _require(home.is_absolute() and home.parts[-3:] == (".hermes", "profiles", "owner"), "wrong_owner")
    _check_file(home, directory=True)
    _require(not any(os.path.lexists(PERMITS / (k + ".json")) for k in ("zalo", "push")), "armed")
    old = _enrollment(previous)["zalo"]
    current = _enrollment(home / "plugins" / NAME / "owner.json")
    _require(old != current["zalo"], "unchanged")
    base = home / "plugin-data" / NAME
    db_path = base / DB_NAME
    _check_file(base, directory=True)
    _check_file(db_path)
    with closing(sqlite3.connect(db_path.as_uri()+"?mode=ro", uri=True, timeout=2)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        _require(db.execute("PRAGMA user_version").fetchone()[0] == VERSION
                 and db.execute("PRAGMA application_id").fetchone()[0] == APP_ID, "unexpected_database")
        _require(not db.execute("SELECT 1 FROM health WHERE beat>? LIMIT 1", (now-120,)).fetchone(),
                 "recent_heartbeat")
        _require(not db.execute("SELECT 1 FROM outbox WHERE state='sending' LIMIT 1").fetchone(),
                 "delivery_pending")
        tasks = db.execute("""SELECT code,revision FROM tasks WHERE zalo_binding=?
                           AND status IN ('active','paused') ORDER BY code""", (old,)).fetchall()
    digest = hashlib.sha256(json.dumps([old, current, tasks], sort_keys=True).encode()).hexdigest()
    if not apply:
        return {"apply": False, "open": len(tasks), "expect": digest}
    _require(expect == digest, "stale_plan")
    store = Store(base, zalo_binding=current["zalo"], push_binding=current["push"], create=False)
    count = store.rebind(old, now=now, expected=tasks)
    return {"apply": True, "changed": count, "delivery": "off"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--previous-enrollment", type=Path, required=True)
    parser.add_argument("--expect")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        state = rotate(args.home, args.previous_enrollment, int(time.time()),
                       apply=args.apply, expect=args.expect)
        print(json.dumps(state))
    except StoreError as error:
        parser.exit(1, f"{error}\n")
    except (OSError, ValueError, sqlite3.Error):
        parser.exit(1, "Không thể kiểm tra liên kết. Giữ tắt đường gửi.\n")
