"""Record one operator decision for a previously unknown delivery.

Stop both consumers and withdraw both permits. Verify the exact attempt
independently, then repeat the dry run with --apply and its --expect digest.
This command cannot send a reminder or manufacture a provider receipt.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from plugin.runtime import NAME, PERMITS, _config
from plugin.store import APP_ID, CHANNELS, DB_NAME, VERSION, Store, StoreError, _check_file, _require, _time


_RESULTS = {"delivered": "reconciled_yes", "not_delivered": "reconciled_no"}


def _offline(home, path):
    _check_file(home, directory=True)
    _check_file(path.parent, directory=True)
    _check_file(path)
    for channel in CHANNELS:
        try:
            (PERMITS / (channel + ".json")).lstat()
        except FileNotFoundError:
            continue
        raise StoreError("armed")
    owner = _config(home / "plugins" / NAME / "owner.json", os.geteuid() if os.name == "posix" else 0)
    _require(set(owner) == {"version", "profile", "zalo", "push"} and type(owner["version"]) is int
             and owner["version"] == 1 and owner["profile"] == "owner"
             and all(isinstance(owner[k], str) and re.fullmatch("[a-f0-9]{64}", owner[k])
                     for k in CHANNELS if k != "push" or owner[k] != ""), "invalid_enrollment")
    info = path.lstat()
    return owner, info.st_dev, info.st_ino


def _target(db, now, code, request_id, channel):
    _require(db.execute("PRAGMA application_id").fetchone()[0] == APP_ID
             and db.execute("PRAGMA user_version").fetchone()[0] == VERSION, "unexpected_database")
    _require(not db.execute("SELECT 1 FROM health WHERE beat>? LIMIT 1", (now - 120,)).fetchone(),
             "recent_heartbeat")
    _require(not db.execute("SELECT 1 FROM outbox WHERE state='sending' LIMIT 1").fetchone(),
             "delivery_pending")
    # Resolve the ID across the entire ledger, before narrowing by task or channel.
    # A reused ID must never select one of several plausible deliveries.
    rows = db.execute("""SELECT b.*,o.code,t.revision AS task_revision FROM outbox b
                       LEFT JOIN occurrences o ON o.id=b.occurrence
                       LEFT JOIN tasks t ON t.code=o.code WHERE b.request_id=? LIMIT 2""",
                      (request_id,)).fetchall()
    _require(len(rows) == 1, "ambiguous_or_missing_request")
    row = rows[0]
    _require(row["code"] == code and row["channel"] == channel and row["task_revision"] is not None,
             "wrong_target")
    _require(row["state"] == "unknown" and row["receipt"] is None, "not_unknown")
    return row


def reconcile(home: Path, code: str, request_id: str, channel: str, outcome: str, now: int,
              *, apply=False, expect=None):
    _time(now)
    _require(home.is_absolute() and home.parts[-3:] == (".hermes", "profiles", "owner"), "wrong_owner")
    _require(isinstance(code, str) and re.fullmatch(r"CN-[0-9A-F]{8}", code), "invalid_code")
    _require(isinstance(request_id, str) and re.fullmatch(r"[0-9a-f]{64}", request_id), "invalid_request")
    _require(channel in CHANNELS and isinstance(outcome, str) and outcome in _RESULTS, "invalid_decision")
    _require(type(apply) is bool and ((not apply and expect is None) or
             (apply and isinstance(expect, str) and re.fullmatch("[0-9a-f]{64}", expect))), "invalid_plan")
    path = home / "plugin-data" / NAME / DB_NAME
    owner = _offline(home, path)
    for suffix in ("-wal", "-shm", "-journal"):
        try:
            _check_file(path.with_name(path.name + suffix), transient=True)
        except FileNotFoundError:
            pass
    uri = path.as_uri() + ("?mode=rw" if apply else "?mode=ro")
    with closing(sqlite3.connect(uri, uri=True, isolation_level=None, timeout=3)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA synchronous=FULL" if apply else "PRAGMA query_only=ON")
        db.execute("BEGIN IMMEDIATE" if apply else "BEGIN")
        _require(_offline(home, path) == owner, "changed_owner")
        row = _target(db, now, code, request_id, channel)
        snapshot = ["owner-reconcile-v1", owner, Store._sequence(db), dict(row), outcome]
        digest = hashlib.sha256(json.dumps(snapshot, sort_keys=True, allow_nan=False).encode()).hexdigest()
        if not apply:
            return {"apply": False, "expect": digest, "channel": channel, "outcome": outcome}
        _require(expect == digest, "stale_plan")
        state = _RESULTS[outcome]
        changed = db.execute("""UPDATE outbox SET state=?,reason='operator',touched=?,token=NULL,lease=NULL
                              WHERE id=? AND state='unknown' AND receipt IS NULL AND request_id=? AND channel=?""",
                             (state, now, row["id"], request_id, channel)).rowcount
        _require(changed == 1 and db.total_changes == 1, "stale_plan")
        _require(_offline(home, path) == owner, "changed_owner")
        db.commit()
        return {"apply": True, "changed": changed, "state": state, "delivery": "off"}


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's normal diagnostic can repeat a path or a mistyped private argument.
        self.exit(2, "Tham số đối soát không hợp lệ.\n")


def main(argv=None):
    parser = _Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--code", required=True)
    parser.add_argument("--request-id", required=True)
    parser.add_argument("--channel", choices=CHANNELS, required=True)
    parser.add_argument("--outcome", choices=tuple(_RESULTS), required=True)
    parser.add_argument("--expect")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    try:
        result = reconcile(args.home, args.code, args.request_id, args.channel, args.outcome,
                           int(time.time()), apply=args.apply, expect=args.expect)
        print(json.dumps(result))
    except StoreError as exc:
        parser.exit(1, f"{exc}\n")
    except (OSError, ValueError, TypeError, sqlite3.Error):
        parser.exit(1, "Không thể đối soát. Giữ tắt đường gửi.\n")


if __name__ == "__main__":
    main()
