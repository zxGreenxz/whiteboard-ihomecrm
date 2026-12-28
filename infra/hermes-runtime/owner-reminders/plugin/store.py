"""A private, single-owner task ledger. Wall times are UTC epoch seconds.

Only an unattempted claim can be reclaimed. The transition to 'sending' is
durable *before* the provider call; no database lock crosses that call.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import time
import unicodedata

from .times import in_quiet, next_due, normalize_rule, previous_due, show

APP_ID = 0x49484F52
VERSION = 2
TTL = 600
LEASE = 15
PUSH_LEASE = 45
RECEIPT_TIMEOUT = 120
HEARTBEAT_TIMEOUT = 90
CHANNELS = ("zalo", "push")
DB_NAME = "owner.sqlite3"
_SCHEMA = """
CREATE TABLE guard(seq INTEGER NOT NULL, preview_seq INTEGER NOT NULL DEFAULT 0);
INSERT INTO guard(seq) VALUES(0);
CREATE TABLE tasks (
 id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
 zone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh', anchor INTEGER NOT NULL,
 rule TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','paused','done','cancelled','ended')),
 revision INTEGER NOT NULL, current_id TEXT NOT NULL,
 policy TEXT NOT NULL CHECK(policy IN ('zalo','push','both','fallback')),
 quiet TEXT NOT NULL, urgent INTEGER NOT NULL, private INTEGER NOT NULL,
 zalo_binding TEXT NOT NULL, push_binding TEXT NOT NULL, created INTEGER NOT NULL,
 needs_rebind INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE occurrences (
 id TEXT PRIMARY KEY, code TEXT NOT NULL REFERENCES tasks(code),
 nominal INTEGER NOT NULL, due INTEGER NOT NULL, next_at INTEGER, schedule_rev INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('open','done','skipped','cancelled','elapsed','paused','moved'))
);
CREATE INDEX upcoming ON occurrences(next_at) WHERE state='open';
CREATE TABLE outbox (
 id INTEGER PRIMARY KEY, occurrence TEXT NOT NULL REFERENCES occurrences(id),
 schedule_rev INTEGER NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('zalo','push')),
 stage TEXT NOT NULL, binding TEXT NOT NULL, anchor TEXT NOT NULL, body TEXT NOT NULL,
 due INTEGER NOT NULL, expires INTEGER NOT NULL, available INTEGER NOT NULL,
 token TEXT, lease INTEGER, state TEXT NOT NULL CHECK(state IN
 ('waiting','held','claimed','sending','unknown','accepted','relay_accepted',
  'cancelled','expired','blocked','quiet','reconciled_yes','reconciled_no','suppressed','no_device')),
 request_id TEXT, receipt TEXT, reason TEXT, touched INTEGER NOT NULL,
 UNIQUE(occurrence,schedule_rev,channel,stage)
);
CREATE INDEX queue ON outbox(channel,state,available);
CREATE INDEX lease_idx ON outbox(state,lease);
CREATE INDEX deadline ON outbox(state,expires);
CREATE UNIQUE INDEX receipt_idx ON outbox(channel,binding,receipt) WHERE receipt IS NOT NULL;
CREATE TABLE commands (
 id TEXT PRIMARY KEY, digest TEXT NOT NULL, code TEXT NOT NULL REFERENCES tasks(code),
 action TEXT NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL,
 approval TEXT UNIQUE, selection TEXT
);
CREATE TABLE health(channel TEXT PRIMARY KEY, beat INTEGER NOT NULL, enabled INTEGER NOT NULL,
 binding TEXT NOT NULL, owner_binding TEXT NOT NULL);
CREATE TABLE proposals (
 token TEXT PRIMARY KEY, scope TEXT NOT NULL, source TEXT NOT NULL, intent TEXT NOT NULL UNIQUE,
 number INTEGER NOT NULL UNIQUE CHECK(typeof(number)='integer' AND number>0),
 action TEXT NOT NULL, fields TEXT NOT NULL, expected TEXT NOT NULL, expires INTEGER NOT NULL,
 resolved_by TEXT, outcome TEXT CHECK(outcome IN ('saved','discarded')), code TEXT REFERENCES tasks(code)
);
CREATE INDEX proposal_ttl ON proposals(expires);
"""
_DDL = frozenset(sql.strip() for sql in _SCHEMA.split(";") if sql.strip().startswith("CREATE "))


class StoreError(ValueError):
    """Safe, finite error codes. Do not pass provider text through this exception."""


@dataclass(frozen=True)
class Claim:
    id: int
    token: str
    channel: str
    binding: str
    anchor: str
    body: str
    expires_at: int
    schedule_rev: int
    occurrence_id: str
    stage: str


def _json(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _digest(value):
    return sha256(value.encode("utf-8")).hexdigest()


def _require(ok, code="invalid_input"):
    if not ok:
        raise StoreError(code)


# Titles also appear in chat and notification text. Reject attachment
# directives and rich links before a title can enter a preview or the ledger.
_RICH_TITLE = re.compile(
    r"media\s*:|\[\[|!\[|\]\(|\]\[|^\[[^]]+\]:\s*(?:[a-z]+:|/)|"
    r"<\s*(?:img|audio|video|source|iframe|object|embed|a)\b|(?:file|sandbox):/", re.I)
_EMOJI = r"[\u2600-\u27bf\U0001f000-\U0001faff]"
_EMOJI_JOIN = re.compile(rf"(?<={_EMOJI})\ufe0f?\u200d(?={_EMOJI})")


def _title(value):
    _require(isinstance(value, str))
    value = unicodedata.normalize("NFC", value).strip()
    _require(0 < len(value) <= 180, "invalid_title")
    # Permit the joiner inside emoji sequences, not as an invisible
    # separator in text. U+2028/2029 can otherwise spoof a second card.
    visible = _EMOJI_JOIN.sub("", value)
    _require(not any(unicodedata.category(c).startswith("C") or c in "\u2028\u2029" for c in visible)
             and not _RICH_TITLE.search(unicodedata.normalize("NFKC", visible)), "invalid_title")
    return value


def _time(value):
    _require(type(value) is int and 0 <= value < 4102444800, "invalid_time")
    return value


def _check_file(path: Path, *, directory=False, transient=False):
    for _ in range(3):
        s = path.lstat()
        # SQLite can unlink a WAL, SHM or journal during lstat itself. A regular
        # sidecar with no remaining links is already gone. Check the new name
        # from scratch before opening SQLite. Never retry an actual command.
        _require(not stat.S_ISLNK(s.st_mode) and not getattr(s, "st_reparse_tag", 0)
                 and (transient or path.resolve() == path), "unsafe_path")
        _require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode), "unsafe_path")
        if not directory:
            _require(s.st_nlink == 1 or transient and s.st_nlink == 0, "unsafe_path")
        if os.name == "posix":
            _require(s.st_uid == os.geteuid() and not s.st_mode & 0o077, "unsafe_permissions")
        if directory or s.st_nlink == 1:
            return
    raise StoreError("busy")


class Store:
    def __init__(self, base: Path, *, zalo_binding: str, push_binding: str = "", create=True):
        for value in (zalo_binding, push_binding):
            _require(isinstance(value, str) and (not value or re.fullmatch(r"[a-f0-9]{64}", value)),
                     "invalid_binding")
        _require(zalo_binding, "missing_owner")
        self.bindings = dict(zalo=zalo_binding, push=push_binding)
        path = Path(base).absolute()
        # The Windows temp root may contain an 8.3 name. Resolve its spelling
        # without accepting a redirected ledger directory.
        if os.name == "nt":
            _require(not path.is_symlink() and not path.is_junction(), "unsafe_path")
            path = path.parent.resolve() / path.name
        self.base = path
        _require(self.base.resolve() == self.base, "unsafe_path")
        if create:
            self.base.mkdir(parents=True, exist_ok=True, mode=0o700)
        _check_file(self.base, directory=True)
        self.path = self.base / DB_NAME
        self.enabled_since = 0
        self.grant_id = ""
        self.guard_before_send = None
        self.guard_channel = None
        if create:
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
            except FileExistsError:
                pass
            else:
                os.close(fd)
        # Only initialization can need an exclusive WAL-mode transition. Readers
        # and writers never repeat a business command after a transient error.
        for attempt in range(5):
            try:
                with self._transaction(initialize=create, read=not create):
                    pass
                break
            except sqlite3.OperationalError as ex:
                if (not create or attempt == 4
                        or (getattr(ex, "sqlite_errorcode", 0) & 255) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED)):
                    raise
                time.sleep(0.025 * (2**attempt))

    @contextmanager
    def _transaction(self, *, initialize=False, read=False):
        _check_file(self.base, directory=True)
        _check_file(self.path)
        for suffix in ("-wal", "-shm", "-journal"):
            try:
                _check_file(self.base / (DB_NAME + suffix), transient=True)
            except FileNotFoundError:
                pass
        db = sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True, isolation_level=None, timeout=3)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN" if read else "BEGIN IMMEDIATE")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if initialize and version == 0:
                _require(not db.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
                         and not db.execute("PRAGMA application_id").fetchone()[0], "unexpected_database")
                for sql in _SCHEMA.split(";"):
                    if sql.strip():
                        db.execute(sql)
                db.execute(f"PRAGMA application_id={APP_ID}")
                db.execute(f"PRAGMA user_version={VERSION}")
            else:
                _require(version == VERSION and db.execute("PRAGMA application_id").fetchone()[0] == APP_ID,
                         "unexpected_database")
                # This is a new install, not a live upgrade. A version stamp
                # alone does not prove that numbers and approvals are unique.
                ddl = db.execute("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL")
                _require(frozenset(row[0] for row in ddl) == _DDL, "unexpected_database")
            yield db
            db.commit()
            if initialize:
                _require(db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal", "wal_unavailable")
        finally:
            db.close()  # Roll back on all exceptions, including cancellation.

    @staticmethod
    def _sequence(db):
        rows = db.execute("SELECT seq FROM guard LIMIT 2").fetchall()
        _require(len(rows) == 1 and type(rows[0][0]) is int and 0 <= rows[0][0] < (1 << 63) - 1,
                 "invalid_sequence")
        return rows[0][0]

    def sequence(self):
        with self._transaction(read=True) as db:
            return self._sequence(db)

    @staticmethod
    def _next_preview_number(db):
        # The caller holds BEGIN IMMEDIATE. Rows expire, but their numbers
        # must never be reissued. Dispatch has an independent watermark.
        rows = db.execute("SELECT preview_seq FROM guard LIMIT 2").fetchall()
        _require(len(rows) == 1 and type(rows[0][0]) is int and 0 <= rows[0][0] < (1 << 63) - 1,
                 "invalid_sequence")
        number = rows[0][0] + 1
        _require(not db.execute("SELECT 1 FROM proposals WHERE number>=? LIMIT 1", (number,)).fetchone(),
                 "invalid_sequence")
        db.execute("UPDATE guard SET preview_seq=?", (number,))
        return number

    @staticmethod
    def _task(db, code):
        row = db.execute("""SELECT t.*,o.nominal,o.due AS due_at,o.schedule_rev,o.state AS occurrence_state
            FROM tasks t JOIN occurrences o ON o.id=t.current_id AND o.code=t.code WHERE t.code=?""",
                         (code,)).fetchone()
        _require(row, "not_found")
        return dict(row)

    def _view(self, row):
        return {k: row[k] for k in ("code", "title", "zone", "status", "revision", "due_at",
                                     "policy", "quiet", "urgent", "private", "occurrence_state")} | {
            "rule": json.loads(row["rule"]),
            "needs_rebind": row["status"] in ("active", "paused") and bool(
                row["needs_rebind"] or row["zalo_binding"] != self.bindings["zalo"]
                or row["policy"] != "zalo" and row["push_binding"] != self.bindings["push"])}

    def get(self, code):
        with self._transaction(read=True) as db:
            return self._view(self._task(db, code))

    def list_tasks(self, now: int, include_closed=False):
        _time(now)
        with self._transaction(read=True) as db:
            where = "" if include_closed else "WHERE t.status IN ('active','paused')"
            rows = db.execute(f"""SELECT t.*,o.due AS due_at,o.state AS occurrence_state FROM tasks t
                               JOIN occurrences o ON o.id=t.current_id AND o.code=t.code {where}
                               ORDER BY o.due,t.code""")
            return [self._view(row) for row in rows]

    def _by_reply(self, db, message_id):
        hit = db.execute("""SELECT o.code FROM outbox b JOIN occurrences o ON b.occurrence=o.id
            JOIN tasks t ON t.current_id=o.id AND t.code=o.code WHERE b.receipt=? AND b.channel='zalo'
            AND b.state='accepted' AND b.binding=? AND b.schedule_rev=o.schedule_rev
            AND t.zalo_binding=b.binding AND t.needs_rebind=0
            AND o.state='open' AND t.status='active'""", (message_id, self.bindings["zalo"])).fetchone()
        return self._view(self._task(db, hit["code"])) if hit else None

    def by_reply(self, message_id):
        with self._transaction(read=True) as db:
            return self._by_reply(db, message_id)

    @staticmethod
    def _cancel(db, oid, now):
        db.execute("""UPDATE outbox SET state='cancelled',touched=? WHERE occurrence=?
                   AND state IN ('waiting','claimed','held')""", (now, oid))

    def _enqueue(self, db, code, now):
        row = self._task(db, code)
        at, oid, rev = row["due_at"], row["current_id"], row["schedule_rev"]
        quiet = row["quiet"] and not row["urgent"] and in_quiet(at, row["quiet"])
        anchor = f"owner-reminder:{oid}:{rev}:due"
        for channel in CHANNELS:
            if row["policy"] not in {channel, "both", "fallback"}:
                continue
            held = channel == "push" and row["policy"] == "fallback"
            state = "quiet" if quiet else ("held" if held else "waiting")
            if not quiet and at + TTL <= now:
                state = "expired"
            if (row["needs_rebind"] or row["zalo_binding"] != self.bindings["zalo"]
                    or channel == "push" and row["push_binding"] != self.bindings["push"]):
                state = "blocked"
            # Keep the last line machine-rendered. The Zalo bridge interprets
            # some last-line patterns as statement or batch confirmation codes.
            body = f"Hermes • {code} • {show(at)}"
            if channel == "zalo" and not row["private"]:
                body = "Việc riêng • " + row["title"] + "\n" + body
            else:
                body += "\nMở Hermes để xem việc riêng."
            db.execute("""INSERT INTO outbox (occurrence,schedule_rev,channel,stage,binding,anchor,body,due,
                       expires,available,state,touched,reason) VALUES (?,?,?,'due',?,?,?,?,?,?,?,?,?)""",
                       (oid, rev, channel, row[channel+"_binding"], anchor, body, at, at+TTL, at, state, now,
                        {"expired": "deadline", "blocked": "stale_binding"}.get(state)))

    def _start(self, db, code, at, now):
        oid = secrets.token_hex(12)
        # Avoid re-parsing every exception date on every heartbeat.
        anchor, rule = db.execute("SELECT anchor,rule FROM tasks WHERE code=?", (code,)).fetchone()
        following = next_due(anchor, json.loads(rule), at) if rule != "{}" else None
        db.execute("INSERT INTO occurrences VALUES (?,?,?,?,?,1,'open')", (oid, code, at, at, following))
        db.execute("UPDATE tasks SET current_id=?,status='active' WHERE code=?", (oid, code))
        self._enqueue(db, code, now)

    def _create(self, db, now, *, title, due_at, rule=None, quiet="", private=True, urgent=False, policy="zalo"):
        _require(_time(due_at) > now, "past_due")
        _require(isinstance(quiet, str) and type(urgent) is bool and type(private) is bool)
        if quiet:
            in_quiet(due_at, quiet)
        _require(policy in ("zalo", "push", "both", "fallback"))
        _require(policy == "zalo" or self.bindings["push"], "push_unpaired")
        rule = normalize_rule(rule, due_at)
        # Random, permanent codes remain distinct even when two copies of an old backup exist.
        code = "CN-" + secrets.token_hex(4).upper()
        db.execute("""INSERT INTO tasks(code,title,anchor,rule,status,revision,current_id,policy,quiet,
                   urgent,private,zalo_binding,push_binding,created) VALUES(?,?,?,?,'active',1,'',?,?,?,?,?,?,?)""",
                   (code, _title(title), due_at, _json(rule), policy, quiet, urgent, private,
                    self.bindings["zalo"], self.bindings["push"], now))
        self._start(db, code, due_at, now)
        return code

    def _edit(self, db, action, now, *, code, revision, **fields):
        _require(isinstance(code, str) and type(revision) is int)
        row = self._task(db, code)
        _require(revision == row["revision"], "stale_revision")
        _require(row["status"] == ("paused" if action == "resume" else "active")
                 or (row["status"] == "paused" and action in {"cancel", "reschedule", "channel"}), "inactive")
        stale = row["needs_rebind"] or row["zalo_binding"] != self.bindings["zalo"]
        if stale:
            _require(action in {"done", "cancel", "rename", "pause", "skip"}, "stale_binding")
            db.execute("UPDATE tasks SET needs_rebind=1 WHERE code=?", (code,))
            db.execute("""UPDATE outbox SET state='blocked',reason='stale_binding',touched=?
                       WHERE occurrence=? AND state IN ('waiting','claimed','held')""", (now, row["current_id"]))
        # A replaced phone does not change ownership of the schedule. _enqueue
        # blocks that phone's rows until a separate channel edit pins the new one.
        allowed = {"rename": {"title"}, "snooze": {"minutes"}, "move": {"due_at"}, "channel": {"policy"},
                   "reschedule": {"due_at", "rule"}}
        _require(action in {*allowed, "skip", "done", "cancel", "pause", "resume"}, "invalid_action")
        _require(fields.keys() == allowed.get(action, set()))
        db.execute("UPDATE tasks SET revision=revision+1 WHERE code=?", (code,))
        oid, anchor = row["current_id"], row["anchor"]
        rule = json.loads(row["rule"])
        if action == "rename":
            # Rendering is immutable even for a provider returning 'busy'. Only
            # the unclaimed, never-attempted notification can reflect a rename.
            title = _title(fields["title"])
            db.execute("UPDATE tasks SET title=? WHERE code=?", (title, code))
            if not row["private"]:
                body = f"Việc riêng • {title}\nHermes • {code} • {show(row['due_at'])}"
                db.execute("""UPDATE outbox SET body=? WHERE occurrence=? AND schedule_rev=?
                           AND channel='zalo' AND state='waiting' AND request_id IS NULL""",
                           (body, oid, row["schedule_rev"]))
            return code

        if action == "channel":
            policy = fields["policy"]
            _require(policy in ("zalo", "push", "both", "fallback"))
            _require(policy == "zalo" or self.bindings["push"], "push_unpaired")
            _require(policy != row["policy"] or policy != "zalo" and row["push_binding"] != self.bindings["push"],
                     "unchanged_channel")
            if row["status"] == "paused":
                db.execute("UPDATE tasks SET policy=?,push_binding=? WHERE code=?",
                           (policy, self.bindings["push"], code))
                return code  # Resume/reschedule creates the first eligible delivery.
            # Never turn a channel change into a replay, including after a clock reversal.
            # Snoozing an already due recurring slot must not unlock it either.
            _require(row["due_at"] > now and (not rule or row["nominal"] > now) and not db.execute(
                """SELECT 1 FROM outbox WHERE occurrence=? AND schedule_rev=?
                   AND (request_id IS NOT NULL OR state IN ('sending','claimed')) LIMIT 1""",
                (oid, row["schedule_rev"])).fetchone(), "channel_change_locked")
            self._cancel(db, oid, now)
            db.execute("UPDATE tasks SET policy=?,push_binding=? WHERE code=?",
                       (policy, self.bindings["push"], code))
            db.execute("UPDATE occurrences SET schedule_rev=schedule_rev+1 WHERE id=?", (oid,))
            self._enqueue(db, code, now)
            return code

        self._cancel(db, oid, now)
        if action in {"move", "snooze"}:
            if action == "snooze":
                minutes = fields["minutes"]
                _require(type(minutes) is int and 1 <= minutes <= 10080, "invalid_snooze")
                at = _time(max(row["due_at"], now) + minutes*60)
            else:
                at = _time(fields["due_at"])
            _require(at > now and at != row["due_at"], "invalid_time")
            following = next_due(anchor, rule, row["nominal"])
            _require(following is None or at < following, "overlaps_next")
            db.execute("UPDATE occurrences SET due=?,schedule_rev=schedule_rev+1 WHERE id=?", (at, oid))
            self._enqueue(db, code, now)
            return code

        if action == "reschedule":
            at = _time(fields["due_at"])
            _require(at > now, "past_due")
            new_rule = normalize_rule(fields["rule"], at)
            db.execute("UPDATE occurrences SET state='moved' WHERE id=?", (oid,))
            db.execute("UPDATE tasks SET anchor=?,rule=? WHERE code=?", (at, _json(new_rule), code))
            self._start(db, code, at, now)
            return code

        if action == "resume":
            at = row["due_at"] if row["due_at"] > now else next_due(anchor, rule, now)
            _require(at is not None, "no_future_date")
            if row["due_at"] > now:
                db.execute("UPDATE tasks SET status='active' WHERE code=?", (code,))
                db.execute("UPDATE occurrences SET state='open',schedule_rev=schedule_rev+1 WHERE id=?", (oid,))
                self._enqueue(db, code, now)
            else:
                self._start(db, code, at, now)
            return code

        state = {"pause": "paused", "cancel": "cancelled", "done": "done", "skip": "skipped"}[action]
        db.execute("UPDATE occurrences SET state=? WHERE id=?", (state, oid))
        if action in {"done", "skip"}:
            _require(action != "skip" or rule, "not_recurring")
            at = next_due(anchor, rule, max(now, row["nominal"]))
            if at is not None:
                self._start(db, code, at, now)
                return code
            if rule:
                state = "ended"
        db.execute("UPDATE tasks SET status=? WHERE code=?", (state, code))
        return code

    def command(self, key: str, action: str, *, now: int, **fields):
        """Key originates in the host (turn/message plus normalized command)."""
        _time(now)
        _require(isinstance(key, str) and 0 < len(key) <= 512 and isinstance(action, str))
        # Commit rollover independently. An old phone's stale revision must
        # never roll back a new occurrence or complete that occurrence.
        self.refresh(now)
        with self._transaction() as db:
            return self._apply(db, _digest(key), action, now, fields)

    def _apply(self, db, key_id, action, now, fields):
        """Run in the caller's transaction, including confirmation of a proposal."""
        digest = _digest(_json([action, fields]))
        existing = db.execute("SELECT code,digest FROM commands WHERE id=?", (key_id,)).fetchone()
        if existing:
            _require(digest == existing["digest"], "key_conflict")
            return self._view(self._task(db, existing["code"])) | {"replayed": True}
        try:
            if action == "create":
                code = self._create(db, now, **fields)
            else:
                code = self._edit(db, action, now, **fields)
        except TypeError as ex:
            raise StoreError("invalid_input") from ex
        view = self._view(self._task(db, code))
        db.execute("INSERT INTO commands(id,digest,code,action,revision,created) VALUES (?,?,?,?,?,?)",
                   (key_id, digest, code, action, view["revision"], now))
        return view

    def refresh(self, now):
        _time(now)
        with self._transaction() as db:
            self._sweep(db, now)
            self._advance(db, now)

    def rebind(self, old_binding: str, *, now: int, expected=None) -> int:
        """Offline only, after a human has verified both channel identities."""
        _time(now)
        _require(isinstance(old_binding, str) and re.fullmatch(r"[a-f0-9]{64}", old_binding)
                 and old_binding != self.bindings["zalo"], "invalid_binding")
        with self._transaction() as db:
            _require(not db.execute("SELECT 1 FROM outbox WHERE state='sending' LIMIT 1").fetchone(),
                     "delivery_pending")
            if expected is not None:
                current = db.execute("""SELECT code,revision FROM tasks WHERE zalo_binding=?
                                     AND status IN ('active','paused') ORDER BY code""", (old_binding,))
                _require([tuple(row) for row in current] == expected, "stale_plan")
                _require(not db.execute("SELECT 1 FROM health WHERE beat>? LIMIT 1", (now-120,)).fetchone(),
                         "recent_heartbeat")
            self._sweep(db, now)
            self._advance(db, now)
            rows = db.execute("""SELECT t.code,t.current_id,t.status,o.due,o.schedule_rev FROM tasks t
                    JOIN occurrences o ON o.id=t.current_id WHERE t.zalo_binding=?
                    AND t.status IN ('active','paused')""", (old_binding,)).fetchall()
            for r in rows:
                oid = r["current_id"]
                self._cancel(db, oid, now)
                db.execute("""UPDATE tasks SET revision=revision+1,zalo_binding=?,needs_rebind=0
                           WHERE code=?""", (self.bindings["zalo"], r["code"]))
                if r["status"] != "active" or r["due"] <= now:
                    continue
                # A clock reversal must not replay a previously attempted slot.
                if db.execute("""SELECT 1 FROM outbox WHERE occurrence=? AND schedule_rev=?
                              AND state IN ('accepted','relay_accepted','unknown','suppressed','no_device',
                                            'reconciled_yes','reconciled_no') LIMIT 1""",
                              (oid, r["schedule_rev"])).fetchone():
                    continue
                db.execute("UPDATE occurrences SET schedule_rev=schedule_rev+1 WHERE id=?", (oid,))
                self._enqueue(db, r["code"], now)
            return len(rows)

    def _advance(self, db, now):
        # Keep today's reminder actionable until the next scheduled occurrence.
        # Skip directly to the current period after long downtime.
        for row in db.execute("""SELECT t.code,t.anchor,t.rule,t.current_id,o.nominal
                FROM tasks t JOIN occurrences o ON o.id=t.current_id
                WHERE t.status='active' AND o.state='open' AND o.next_at<=? AND o.due<=?""", (now, now)).fetchall():
            latest = previous_due(row["anchor"], json.loads(row["rule"]), now)
            if latest is not None and latest > row["nominal"]:
                self._cancel(db, row["current_id"], now)
                db.execute("UPDATE occurrences SET state='elapsed' WHERE id=?", (row["current_id"],))
                db.execute("UPDATE tasks SET revision=revision+1 WHERE code=?", (row["code"],))
                self._start(db, row["code"], latest, now)

    @staticmethod
    def _sweep(db, now):
        db.execute("DELETE FROM proposals WHERE expires<=?", (now,))
        db.execute("""UPDATE outbox SET state='unknown',reason='no_receipt',touched=?
                   WHERE state='sending' AND touched<=?""", (now, now - RECEIPT_TIMEOUT))
        db.execute("""UPDATE outbox SET state='expired',reason='deadline',touched=?
                   WHERE state IN ('waiting','claimed','held') AND expires<=?""", (now, now))
        db.execute("""UPDATE outbox SET state='waiting',token=NULL,lease=NULL,touched=?
                   WHERE state='claimed' AND lease<=?""", (now, now))

    def pulse(self, channel, now, *, enabled, enabled_since=0):
        _time(now)
        _time(enabled_since)
        _require(channel in CHANNELS and type(enabled) is bool)
        _require(self.guard_channel in (None, channel), "wrong_channel")
        with self._transaction() as db:
            self._sweep(db, now)
            self._advance(db, now)
            prev = db.execute("SELECT enabled FROM health WHERE channel=?", (channel,)).fetchone()
            cutoff = now + 1 if not enabled else max(enabled_since, now if prev and not prev[0] else 0)
            if cutoff:
                db.execute("""UPDATE outbox SET state='expired',reason='disabled',touched=? WHERE channel=?
                            AND state IN ('waiting','claimed','held') AND due<?""", (now, channel, cutoff))
            db.execute("""INSERT INTO health VALUES(?,?,?,?,?) ON CONFLICT(channel) DO UPDATE
                       SET beat=excluded.beat,enabled=excluded.enabled,binding=excluded.binding,
                       owner_binding=excluded.owner_binding""",
                       (channel, now, int(enabled), self.bindings[channel], self.bindings["zalo"]))

    def status(self, now: int):
        _time(now)
        with self._transaction(read=True) as db:
            totals = dict(db.execute("""SELECT state,count(*) FROM outbox
                       WHERE state IN ('expired','blocked','unknown','quiet','sending','suppressed','no_device')
                       GROUP BY state"""))
            health = {row["channel"]: {"enabled": self._active_beat(row, row["channel"]),
                                      "alive": 0 <= now-row["beat"] <= HEARTBEAT_TIMEOUT}
                      for row in db.execute("SELECT * FROM health")}
            return {k: totals.get(k, 0) for k in ("unknown", "expired", "blocked", "quiet", "sending",
                                                  "suppressed", "no_device")} | {
                "channels": health}

    def attention(self, limit=20):
        _require(type(limit) is int and 1 <= limit <= 100)
        with self._transaction(read=True) as db:
            return [dict(r) for r in db.execute("""SELECT o.code,b.channel,b.due,b.state,b.reason
                   FROM outbox b JOIN occurrences o ON o.id=b.occurrence
                   WHERE b.state IN ('expired','blocked','unknown','quiet','suppressed','no_device')
                   ORDER BY (b.state='unknown') DESC,b.touched DESC,b.id DESC LIMIT ?""", (limit,))]

    def _active_beat(self, row, channel):
        return bool(row and row["enabled"] == 1 and self.bindings.get(channel)
                    and row["binding"] == self.bindings[channel] and row["owner_binding"] == self.bindings["zalo"])

    def _enabled(self, db, channel, now):
        row = db.execute("SELECT * FROM health WHERE channel=?", (channel,)).fetchone()
        return self._active_beat(row, channel) and 0 <= now-row["beat"] <= HEARTBEAT_TIMEOUT

    def _takeover_granted(self, db, now, due, *, require_stale=False):
        primary = db.execute("SELECT * FROM health WHERE channel='zalo'").fetchone()
        if (not self._active_beat(primary, "zalo") or primary["beat"] > now
                or require_stale and now - primary["beat"] <= HEARTBEAT_TIMEOUT):
            return False
        if self.guard_channel is None:  # Bare ledger, no host dispatch integration.
            return True
        if self.guard_channel != "push" or not self.guard_before_send or not self.grant_id:
            return False
        # The primary may have died *before* observing a stop. Only the host
        # can vouch for both permits. A new grant cannot revive an older slot.
        from . import runtime
        try:
            zalo = runtime._permit("zalo", self.bindings["zalo"], self.path)
            push = runtime._permit("push", self.bindings["push"], self.path)
            if (zalo["grant_id"] != self.grant_id or push["grant_id"] != self.grant_id
                    or zalo["enabled_since"] > min(primary["beat"], due)
                    or push["enabled_since"] != self.enabled_since or self.enabled_since > due):
                return False
            runtime._check_mark(self.base, push, self._sequence(db))
        except (ValueError, OSError, RecursionError):
            return False
        return True

    def _takeover(self, db, now):
        # Called only with a live push heartbeat inside claim's BEGIN IMMEDIATE.
        # No transfer of a lease or an attempted send, even if the gateway dies.
        item = db.execute("""SELECT z.id AS original,p.id AS standby,p.due FROM outbox p
               JOIN outbox z ON z.occurrence=p.occurrence AND z.schedule_rev=p.schedule_rev AND z.stage=p.stage
               JOIN occurrences o ON o.id=p.occurrence AND o.schedule_rev=p.schedule_rev
               JOIN tasks t ON t.current_id=o.id AND t.code=o.code
               WHERE p.channel='push' AND p.state='held' AND p.binding=? AND p.binding=t.push_binding
               AND p.due<=? AND p.available<=? AND p.expires>? AND p.request_id IS NULL
               AND z.channel='zalo' AND z.state='waiting' AND z.binding=? AND z.binding=t.zalo_binding
               AND z.due=p.due AND z.available<=? AND z.expires>? AND z.request_id IS NULL
               AND (z.reason IS NULL OR z.reason='offline') AND o.state='open'
               AND t.status='active' AND t.policy='fallback' AND t.needs_rebind=0
               ORDER BY p.expires,p.id LIMIT 1""",
                          (self.bindings["push"], now, now, now, self.bindings["zalo"], now, now)).fetchone()
        if item and self._takeover_granted(db, now, item["due"], require_stale=True):
            db.execute("""UPDATE outbox SET state='cancelled',reason='takeover',touched=? WHERE id=?""",
                       (now, item["original"]))
            db.execute("UPDATE outbox SET state='waiting',touched=? WHERE id=?", (now, item["standby"]))

    def _takeover_current(self, db, row, now):
        # Keep the source marker on the cancelled row. Retries of the standby
        # may overwrite its own reason, but must never lose this permission check.
        return (row["channel"] != "push" or not db.execute(
            """SELECT 1 FROM outbox WHERE occurrence=? AND schedule_rev=? AND stage=?
               AND channel='zalo' AND state='cancelled' AND reason='takeover'""",
            (row["occurrence"], row["schedule_rev"], row["stage"])).fetchone()
            or self._takeover_granted(db, now, row["due"]))

    def claim(self, channel: str, now: int):
        _require(channel in CHANNELS)
        _time(now)
        if self.guard_channel not in (None, channel):
            return None
        with self._transaction() as db:
            self._sweep(db, now)
            if not self.bindings[channel] or not self._enabled(db, channel, now):
                return None
            db.execute("""UPDATE outbox SET state='blocked',reason='stale_binding',touched=? WHERE
                       state IN ('waiting','held') AND channel=? AND binding<>?""",
                       (now, channel, self.bindings[channel]))
            if channel == "push":
                self._takeover(db, now)
            row = db.execute("""SELECT b.* FROM outbox b JOIN occurrences o ON b.occurrence=o.id
                     JOIN tasks t ON t.current_id=o.id AND t.code=o.code
                     WHERE b.channel=? AND b.state='waiting' AND b.due<=? AND b.available<=?
                     AND b.expires>? AND b.schedule_rev=o.schedule_rev AND o.state='open'
                     AND t.status='active' AND t.zalo_binding=? AND t.needs_rebind=0
                     ORDER BY b.expires,b.id LIMIT 1""",
                             (channel, now, now, now, self.bindings["zalo"])).fetchone()
            if not row:
                return None
            token = secrets.token_hex(16)
            db.execute("UPDATE outbox SET state='claimed',token=?,lease=?,touched=? WHERE id=?",
                       (token, now+(PUSH_LEASE if channel == "push" else LEASE), now, row["id"]))
            return Claim(row["id"], token, channel, row["binding"], row["anchor"], row["body"], row["expires"],
                         row["schedule_rev"], row["occurrence"], row["stage"])

    @staticmethod
    def _matches(claim, row):
        return (row and claim.token == row["token"] and claim.channel == row["channel"]
                and claim.binding == row["binding"] and claim.anchor == row["anchor"]
                and claim.body == row["body"] and claim.expires_at == row["expires"]
                and claim.occurrence_id == row["occurrence"] and claim.stage == row["stage"]
                and claim.schedule_rev == row["schedule_rev"])

    def begin_send(self, claim, now, binding, request_id):
        _time(now)
        _require(isinstance(request_id, str) and re.fullmatch(r"[0-9a-f]{64}", request_id), "invalid_request")
        if self.guard_channel is not None and (
                claim.channel != self.guard_channel or self.guard_before_send is None):
            return False
        with self._transaction() as db:
            row = db.execute("""SELECT b.* FROM outbox b JOIN occurrences o ON b.occurrence=o.id
                    JOIN tasks t ON t.current_id=o.id AND t.code=o.code
                    WHERE b.id=? AND b.state='claimed' AND b.schedule_rev=o.schedule_rev
                    AND o.state='open' AND t.status='active'""", (claim.id,)).fetchone()
            if not self._matches(claim, row):
                return False
            if (row["binding"] != binding or not binding or self.bindings[claim.channel] != binding
                    or row["request_id"] not in (None, request_id)):
                db.execute("UPDATE outbox SET state='blocked',reason='stale_binding',touched=? WHERE id=?",
                           (now, claim.id))
                return False
            if not (row["due"] <= now < min(row["lease"], row["expires"])
                    and self._enabled(db, claim.channel, now) and self._takeover_current(db, row, now)):
                self._sweep(db, now)
                return False
            quiet, urgent = db.execute("""SELECT quiet,urgent FROM tasks
                                        WHERE current_id=?""", (row["occurrence"],)).fetchone()
            if quiet and not urgent and in_quiet(now, quiet):
                db.execute("UPDATE outbox SET state='quiet',touched=? WHERE id=?", (now, claim.id))
                return False
            seq = self._sequence(db) + 1
            if self.guard_before_send is not None:
                # Move the external marker first. If a crash rolls back SQLite,
                # the higher marker holds delivery off for reconciliation.
                self.guard_before_send(seq)
            db.execute("UPDATE guard SET seq=?", (seq,))
            db.execute("UPDATE outbox SET state='sending',request_id=?,touched=?,reason=NULL WHERE id=?",
                       (request_id, now, claim.id))
            return True

    def authorized(self, claim, now, request_id):
        """Recheck a committed intent immediately before opening the network."""
        _time(now)
        if self.guard_channel not in (None, claim.channel) or claim.binding != self.bindings[claim.channel]:
            return False
        with self._transaction(read=True) as db:
            row = db.execute("""SELECT b.*,t.quiet,t.urgent FROM outbox b JOIN occurrences o ON b.occurrence=o.id
                      JOIN tasks t ON t.current_id=o.id AND t.code=o.code
                      WHERE b.id=? AND b.state='sending' AND b.request_id=?
                      AND b.schedule_rev=o.schedule_rev AND o.state='open' AND t.status='active'
                      AND t.zalo_binding=? AND t.needs_rebind=0""",
                             (claim.id, request_id, self.bindings["zalo"])).fetchone()
            return bool(self._matches(claim, row) and row["due"] <= now < row["expires"]
                        and self._enabled(db, claim.channel, now)
                        and self._takeover_current(db, row, now)
                        and not (row["quiet"] and not row["urgent"] and in_quiet(now, row["quiet"])))

    def _fallback(self, db, row, now):
        if (row["channel"] != "zalo" or not row["due"] <= now < row["expires"]
                or row["binding"] != self.bindings["zalo"] or not self._enabled(db, "zalo", now)
                or not self._enabled(db, "push", now)):
            return False
        # The original and standby rows change in the SAME write transaction.
        # Never promote a standby for a replaced device, owner or revision.
        return bool(db.execute("""UPDATE outbox SET state='waiting',touched=?
                  WHERE channel='push' AND occurrence=? AND schedule_rev=? AND stage=?
                  AND state='held' AND binding=? AND due<=? AND expires>?
                  AND EXISTS (SELECT 1 FROM occurrences o JOIN tasks t ON t.current_id=o.id AND t.code=o.code
                    WHERE o.id=outbox.occurrence AND o.schedule_rev=outbox.schedule_rev
                    AND o.state='open' AND t.status='active' AND t.policy='fallback' AND t.needs_rebind=0
                    AND t.zalo_binding=? AND t.push_binding=outbox.binding)""",
                               (now, row["occurrence"], row["schedule_rev"], row["stage"], self.bindings["push"],
                                now, now, self.bindings["zalo"])).rowcount)

    def release(self, claim, now, reason):
        _time(now)
        _require(reason in ("offline", "stale_binding", "disabled", "not_ready"))
        if self.guard_channel not in (None, claim.channel):
            return False
        state = "blocked" if reason == "stale_binding" else "waiting"
        with self._transaction() as db:
            row = db.execute("SELECT * FROM outbox WHERE id=? AND state='claimed'", (claim.id,)).fetchone()
            if not self._matches(claim, row) or now >= row["lease"]:
                return False
            if reason == "offline" and self._fallback(db, row, now):
                state, reason = "cancelled", "fallback"
            db.execute("""UPDATE outbox SET state=?,reason=?,available=?,touched=?,token=NULL,lease=NULL
                          WHERE id=?""", (state, reason, now+10, now, claim.id))
            return True

    def finish(self, claim, now, outcome, receipt=""):
        _time(now)
        if self.guard_channel not in (None, claim.channel):
            return False
        _require(outcome in ("accepted", "relay_accepted", "unknown", "busy", "unavailable", "not_attempted",
                             "suppressed", "no_device", "relay_refused"))
        if outcome == "accepted":
            _require(claim.channel == "zalo" and isinstance(receipt, str) and 0 < len(receipt) <= 128,
                     "invalid_receipt")
        else:
            _require(not receipt)
        if outcome in ("relay_accepted", "suppressed", "no_device", "relay_refused"):
            _require(claim.channel == "push")
        with self._transaction() as db:
            row = db.execute("SELECT * FROM outbox WHERE id=?", (claim.id,)).fetchone()
            if not self._matches(claim, row):
                return False
            # The watchdog may have marked an in-flight write unknown while the
            # caller still holds a real receipt. Only the original token can
            # settle it, and a late failure must never reopen the send.
            late = (row["state"] == "unknown" and row["reason"] == "no_receipt"
                    and outcome in ("accepted", "relay_accepted"))
            if row["state"] != "sending" and not late:
                return False
            # Even a delivery superseded while in flight retains its true receipt.
            state, reason = outcome, None
            if outcome == "relay_refused":
                state, reason = "blocked", outcome
            retry = outcome in ("busy", "unavailable", "not_attempted")
            if retry:
                reason = outcome
                task = db.execute("""SELECT t.status,t.policy,t.current_id,o.id,o.schedule_rev
                         FROM occurrences o JOIN tasks t ON t.code=o.code WHERE o.id=?""",
                                  (row["occurrence"],)).fetchone()
                if (task["status"] != "active" or task["current_id"] != task["id"]
                        or row["schedule_rev"] != task["schedule_rev"]):
                    state = "cancelled"
                elif now >= row["expires"]:
                    state = "expired"
                elif outcome != "not_attempted" and self._fallback(db, row, now):
                    state, reason = "cancelled", "fallback"
                else:
                    state = "waiting"
            if claim.channel == "zalo" and state != "waiting":
                db.execute("""UPDATE outbox SET state='cancelled',touched=? WHERE channel='push' AND
                          occurrence=? AND schedule_rev=? AND stage=? AND state='held'""",
                           (now, row["occurrence"], row["schedule_rev"], row["stage"]))
            db.execute("""UPDATE outbox SET state=?,reason=?,receipt=?,touched=?,available=?,token=NULL,lease=NULL
                       WHERE id=?""", (state, reason, receipt or None, now, now+15, claim.id))
            return True
