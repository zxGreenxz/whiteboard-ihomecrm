"""Offline operator inspection. No request to a provider and no outgoing path."""
import argparse
import json
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from plugin.store import APP_ID, DB_NAME, VERSION, _check_file


def inspect(base: Path, code=None):
    base = base.absolute()
    path = base / DB_NAME
    _check_file(base, directory=True)
    _check_file(path)
    if code and not re.fullmatch(r"CN-[0-9A-F]{8}", code):
        raise ValueError("invalid_code")
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=2)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        if (db.execute("PRAGMA application_id").fetchone()[0] != APP_ID
                or db.execute("PRAGMA user_version").fetchone()[0] != VERSION):
            raise ValueError("unexpected_database")
        result = {"counts": dict(db.execute("SELECT state,count(*) FROM outbox GROUP BY state"))}
        if code:
            db.row_factory = sqlite3.Row
            # Only show one task and the irreversible bridge ID required for a
            # human reconciliation. No title, message ID or channel identity.
            result["attempts"] = [dict(row) for row in db.execute(
                """SELECT b.channel,b.due,b.state,b.reason,b.request_id FROM outbox b
                JOIN occurrences o ON o.id=b.occurrence WHERE o.code=? ORDER BY b.id DESC LIMIT 20""", (code,))]
        return result


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("--code")
    args = cli.parse_args()
    try:
        print(json.dumps(inspect(args.directory, args.code), ensure_ascii=False))
    except (OSError, ValueError, sqlite3.Error):
        cli.exit(1, "Không thể kiểm tra sổ việc. Giữ nguyên dữ liệu để đối soát.\n")
