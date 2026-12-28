"""Rotate an opted-in grant once, inside the broker's single-writer lock.

An encrypted account slot and the existing private notice form a two-step
commit. Only a confirmed pre-connect failure may retry the old refresh grant.
"""
from datetime import datetime
import json

from .common import VN, Stop, need, strict_json


EARLY = 7 * 86400
LIFETIME = 180 * 86400
_UNCERTAIN = ("rotating", "uncertain", "blocked")


def _date(at):
    return datetime.fromtimestamp(at, VN).date().isoformat()


def summary(journal, pending):
    n = journal.notice
    if n and (r := n.get("renewal")):
        state = "blocked" if pending or n["phase"] != "access" else r["state"]
        if state == "rotating":
            state = "ready"
        return {"renewal": {"state": state, "access_expires": _date(r["access"])}}
    return {}


def _pack(token, generation, retained=None):
    # No refresh credential is ever copied into journal metadata.
    return json.dumps(dict(v=2, generation=generation, token=token, retained=retained),
                      ensure_ascii=False, separators=(",", ":"))


def _unpack(raw):
    data = strict_json(raw)
    need(set(data) == {"v", "generation", "token", "retained"} and data["v"] == 2
         and type(data["generation"]) is int and 0 <= data["generation"] < 2**40
         and type(data["token"]) is str and 0 < len(data["token"]) < 49152
         and (data["retained"] is None or type(data["retained"]) is int
              and 0 < data["retained"] < 2**35), "storage")
    return data["token"], data["generation"], data["retained"]


def account(record):
    origin, raw = record
    if "v" in strict_json(raw) and strict_json(raw)["v"] == 2:
        raw = _unpack(raw)[0]
    return origin, raw


def _verify(origin, raw):
    from .coros import grant_info

    token, gen, retained = _unpack(raw)
    access, until = grant_info(origin, token)
    if retained is not None:
        need(until is not None and 0 < retained <= until, "storage")
        until = retained
    return {"n": gen, "access": access, "state": "ready" if until else "degraded"}, until or access


def initial(journal, store, origin, record):
    raw = _pack(record, 0)
    r, until = _verify(origin, raw)
    journal.mark("pairing", expires=until, renewal=r)
    store.save(origin, raw)
    journal.mark("access")


def ambiguous(journal):
    n = journal.notice
    return bool(n and n.get("renewal", {}).get("state") in _UNCERTAIN)


def _unknown(journal, before):
    # A remote grant may have changed even when we lost its reply. Never
    # consider local access expiry a sufficient reason to forget that grant.
    journal.mark("access", renewal=before | {"state": "uncertain"},
                 expires=max(journal.notice["expires"], int(journal.clock()) + LIFETIME + 1))


def _block(journal, store, before):
    try:
        journal.mark("blocked", renewal=before | {"state": "blocked"},
                     expires=max(journal.notice["expires"], int(journal.clock()) + LIFETIME + 1))
    finally:
        store.block()


def recover(journal, store):
    """Reconcile a completed disk swap without a second request to the issuer."""
    n = journal.notice
    if not n or n["phase"] != "access" or store.blocked():
        return
    raw = store.load()
    if "renewal" not in n:
        # A renewable record must never be used as a legacy short-lived token.
        need(strict_json(raw[1]).get("v") != 2, "storage")
        return
    before = n["renewal"]
    try:
        current, until = _verify(*raw)
    except Exception:
        _block(journal, store, before)
        return
    if before["state"] == "rotating":
        if current["n"] == before["n"] + 1 and current["state"] == "ready":
            journal.mark("access", expires=until, renewal=current)
            return
        if current == before | {"state": "ready"} and until == n["expires"]:
            _unknown(journal, before)
            return
    elif (current["n"] == before["n"] and current["access"] == before["access"]
          and (current == before and until == n["expires"]
               or (before["state"] == "uncertain" and current["state"] == "ready" and n["expires"] >= until))):
        return
    _block(journal, store, before)


async def rotate(journal, store, factory):
    """Return True only after a newly verified pair is durable on disk."""
    n = journal.notice
    before = n["renewal"]
    expected = store.load()
    origin, raw = expected
    actual, until = _verify(origin, raw)
    need(n["phase"] == "access" and actual == before and before["state"] == "ready"
         and until == n["expires"] and not journal.expired, "storage")
    old, gen, _ = _unpack(raw)
    actor = factory(origin)
    written = False
    try:
        with store.prepare_rotation(expected) as commit:
            journal.mark("access", renewal=before | {"state": "rotating"})

            def save(token):
                nonlocal written
                need(not written, "storage")
                # When the issuer did not replace the refresh token, it
                # retains its original lifetime. Never extend that clock.
                same = strict_json(token).get("refresh_token") == strict_json(old).get("refresh_token")
                commit(origin, _pack(token, gen + 1, until if same else None))
                written = True

            try:
                outcome = await actor.rotate_once(old, save)
            except Stop as exc:
                if exc.args == ("invalid_rotation",):
                    _block(journal, store, before)
                    raise
                outcome = "uncertain"
            except Exception:
                outcome = "uncertain"
            if outcome == "not_sent" and not written:
                journal.mark("access", renewal=before)
                return False
            if outcome == "uncertain" and not written:
                _unknown(journal, before)
                return False
            if written and outcome == "ok":
                new_origin, sealed = store.load()
                current, expiry = _verify(new_origin, sealed)
                if (new_origin == origin and current["n"] == gen + 1 and current["state"] == "ready"
                        and current["access"] > journal.clock() and expiry > journal.clock()):
                    journal.mark("access", expires=expiry, renewal=current)
                    return True
            _block(journal, store, before)
            raise Stop("invalid_rotation")
    finally:
        actor.forget()
