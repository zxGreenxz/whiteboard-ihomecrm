"""Single push delivery. No gateway, chat, device tools, transcript or retries."""
from __future__ import annotations

import base64
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import threading
from typing import Callable
from urllib.error import HTTPError, URLError
from urllib.request import Request


# NousResearch/hermes-official-plugins 104633dfa7e0f3a8e9fe20462ddc7dd3f16c0060.
# Load only these source bytes. Importing the package would also import its gateway hooks.
_PIN = {
    "pairing": "b9082ca0eef731387f5f92b7c85dda63ede1fd2063b1884f668f44565cef9575",
    "privacy": "081ebda6479464025e39a772d79dc4c80d884db3f5a0278cd5b801d31094839b",
}
_IMPORT_LOCK = threading.Lock()
_HEX = re.compile(r"[0-9a-f]{64}")
_BODY = "Có việc riêng đến hạn. Mở Hermes để xem."
_DATA = Path("plugin-data") / "hermes-mobile-push"


def _require(ok):
    if not ok:
        raise ValueError("invalid_relay")


def _hex(value):
    return isinstance(value, str) and _HEX.fullmatch(value) is not None


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _private(info):
    _require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    if os.name == "posix":
        _require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600)


def _present(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def _read(path, limit=4096, *, private=True):
    before = path.lstat()
    _require(path.resolve(strict=True) == path and stat.S_ISREG(before.st_mode) and before.st_size <= limit)
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
                 | getattr(os, "O_BINARY", 0))
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(fd)
        if not os.path.samestat(before, info):
            raise OSError("relay_changed")
        if private:
            _private(info)
        raw = file.read(limit + 1)
        final = path.lstat()
        if (not os.path.samestat(info, final) or len(raw) != before.st_size
                or before.st_mtime_ns != final.st_mtime_ns or before.st_ctime_ns != final.st_ctime_ns):
            raise OSError("relay_changed")
        return raw


def _module(path, name):
    raw = _read(path, 65536, private=False)
    _require(hashlib.sha256(raw).hexdigest() == _PIN[name])
    key = "_ihome_104633d_" + name
    spec = importlib.util.spec_from_file_location(key, path)
    module = importlib.util.module_from_spec(spec)
    # Dataclasses resolves annotations via sys.modules during import. Never pick up a pyc
    # or reopen the path after verification, even if a different file replaces it.
    with _IMPORT_LOCK:
        _require(key not in sys.modules)
        sys.modules[key] = module
        try:
            exec(compile(raw, str(path), "exec", dont_inherit=True), vars(module))
        finally:
            sys.modules.pop(key, None)
    return module


@lru_cache(maxsize=2)
def _modules(directory):
    return tuple(_module(directory / "push" / (name + ".py"), name) for name in ("pairing", "privacy"))


def _no_overrides(home, pairing):
    # The dedicated worker has no gateway or managed overlay. Never load a gateway to
    # inspect config. Reject other configuration sources instead of guessing precedence.
    _require(pairing.active_home() == home and Path(os.environ["HERMES_HOME"]) == home)
    for key in (pairing.RELAY_URL_ENV, pairing.INSTALL_KEY_ENV):
        _require(not os.environ.get(key) and not pairing.read_secret(key))
    for key in ("HERMES_MANAGED_DIR", "HERMES_CONFIG_PATH", "HERMES_ENV_PATH"):
        _require(not os.environ.get(key))
    for path in (home / "gateway.json", home / ".env", Path("/etc/hermes/config.yaml")):
        _require(not _present(path))
    path = home / "config.yaml"
    if _present(path):
        data = _read(path, 262144, private=False)
        try:
            config = json.loads(data, object_pairs_hook=_unique)
        except json.JSONDecodeError:
            from ruamel.yaml import YAML
            config = YAML(typ="safe").load(data)
        _require(isinstance(config, dict))
        for section in (config, config.get("gateway", {})):
            _require(isinstance(section, dict))
            platforms = section.get("platforms", {})
            _require(isinstance(platforms, dict) and "push" not in platforms)


def _url(value, pairing):
    _require(isinstance(value, str) and len(value) <= 1024 and not pairing.relay_url_problem(value))
    value = value.removesuffix("/")
    parsed = re.fullmatch(r"https://([a-z0-9.-]+)((?:/[A-Za-z0-9._~-]+)*)", value)
    _require(parsed and len(parsed[1]) <= 253 and not set(parsed[2].split("/")) & {".", ".."})
    labels = parsed[1].split(".")
    _require(len(labels) >= 2 and re.fullmatch(r"[a-z]{2,63}", labels[-1])
             and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in labels))
    return value


@contextmanager
def _pair_lock(pair_file):
    """Serialize with the official pair/unpair writer. A busy lock skips this attempt."""
    path = pair_file.with_name(pair_file.name + ".lock")
    _require(path.resolve() == path)
    # The official /pair writer creates this file. The consumer needs only
    # read-only bind mounts for pairing and preview data (local Linux flock).
    access = os.O_RDONLY if os.name == "posix" else os.O_RDWR
    fd = os.open(path, access | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb" if os.name == "posix" else "r+b"):
        _private(os.fstat(fd))
        if os.name == "posix":
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        else:
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        _require(os.path.samestat(os.fstat(fd), path.lstat()))
        yield


@dataclass(frozen=True, repr=False)
class _Settings:
    binding: str
    url: str
    key: str
    preview: bytes


def _settings(home, pairing, privacy):
    _no_overrides(home, pairing)
    policy = json.loads(_read(home / "plugins" / "ihome-owner-reminders" / "relay.json"),
                        object_pairs_hook=_unique)
    _require(isinstance(policy, dict) and set(policy) == {"version", "relay_url", "install_id"}
             and type(policy["version"]) is int and policy["version"] == 1 and _hex(policy["install_id"]))
    url = _url(policy["relay_url"], pairing)
    path = home / _DATA / "pairing.json"
    lock = path.with_name(path.name + ".lock")
    _require(lock.resolve() == lock)
    _private(lock.lstat())
    stored = json.loads(_read(path), object_pairs_hook=_unique)
    _require(isinstance(stored, dict) and set(stored) == {"relay_url", "install_key"}
             and stored == pairing.read_stored_pairing(home=home, strict=True))
    key = stored["install_key"]
    _require(_url(stored["relay_url"], pairing) == url and pairing.install_key_valid(key)
             and pairing.install_id_for_key(key) == policy["install_id"])
    root = home.parent.parent if home.parent.name == "profiles" else home
    preview = _read(root / _DATA / "preview_key", 128).strip()
    decoded = base64.b64decode(preview, validate=True)
    _require(len(decoded) == 32 and base64.b64encode(decoded) == preview
             and privacy.load_key(home=home, create=False) == decoded)
    raw = json.dumps([url, policy["install_id"]], separators=(",", ":")).encode("ascii")
    return _Settings(hashlib.sha256(raw).hexdigest(), url, key, decoded)


def _request(settings, privacy, request_id):
    opaque = hashlib.sha256(("owner-reminder:" + request_id).encode("ascii")).hexdigest()
    payload = {"title": "Hermes", "body": _BODY, "kind": "delivery", "thread_id": opaque,
               "hermes": {"kind": "delivery", "session_id": opaque}}
    protected = privacy.protect(payload, settings.key)
    meta = protected["hermes"]
    sealed = meta["sealed"]
    # The connector normally permits a generic unencrypted fallback. Never accept it here.
    _require(set(protected) == {"title", "body", "kind", "thread_id", "hermes"}
             and protected["kind"] == "delivery" and protected["title"] == "Hermes Agent"
             and protected["body"] == "New activity. Open Hermes Agent to view."
             and _hex(protected["thread_id"]) and set(meta) == {"session_id", "sealed", "event_id"}
             and _hex(meta["event_id"]) and meta["session_id"] == opaque
             and set(sealed) == {"v", "data"} and type(sealed["v"]) is int and sealed["v"] == 1
             and 28 < len(base64.b64decode(sealed["data"], validate=True)) <= 2028)
    return Request(settings.url + "/notify", method="POST", data=json.dumps(protected).encode("ascii"),
                   headers={"Authorization": "Bearer " + settings.key, "Content-Type": "application/json",
                            "User-Agent": "hermes-mobile-app-connector/2.0.4"})


def _refusal(status):
    if status in (401, 403):
        return "relay_refused"
    return "no_device" if status == 404 else "unknown"


def _outcome(response):
    if response.status != 200:
        return _refusal(response.status)
    raw = response.read(8193)
    if len(raw) > 8192:
        return "unknown"
    result = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
    if not isinstance(result, dict) or result.get("error"):
        return "unknown"
    status = result.get("status", "sent")
    sent = result.get("sent", 0 if status in ("muted", "filtered", "skipped") else None)
    if type(sent) is not int or sent < 0:
        return "unknown"
    if status in ("muted", "filtered", "skipped"):
        return "unknown" if sent else "suppressed"
    if status != "sent":
        return "unknown"
    return "relay_accepted" if sent else "suppressed"


def _post(pairing, request):
    try:
        response = pairing.open_relay_request(request, timeout=15)
    except HTTPError as exc:
        exc.close()
        if getattr(request, "redirect_dict", None) or exc.geturl() != request.full_url:
            return "unknown"
        return _refusal(exc.code)
    except (URLError, ConnectionRefusedError, socket.gaierror) as exc:
        reason = exc.reason if isinstance(exc, URLError) else exc
        if not getattr(request, "redirect_dict", None) and isinstance(reason, (socket.gaierror, ConnectionRefusedError)):
            return "unavailable"
        return "unknown"
    # Never classify an error after headers as a connection failure, even for a
    # short read that happens to raise ConnectionRefusedError.
    with response:
        if getattr(request, "redirect_dict", None) or response.geturl() != request.full_url:
            return "unknown"
        return _outcome(response)


class Relay:
    def __init__(self, home: Path, *, connector_dir: Path = Path("/trial/connector")):
        self.home = Path(home)
        self._directory = Path(connector_dir)

    def binding(self) -> str:
        try:
            return _settings(self.home, *_modules(self._directory)).binding
        except (FileNotFoundError, NotADirectoryError):
            raise ValueError("invalid_relay") from None
        except OSError:
            # Skip a heartbeat on a transient filesystem error. A false disabled
            # heartbeat expires reminders that might still be deliverable.
            raise OSError("relay_read_failed") from None
        except Exception:
            raise ValueError("invalid_relay") from None

    def send(self, request_id: str, binding: str, authorized: Callable[[], bool]) -> str:
        attempted = False
        try:
            _require(_hex(request_id) and _hex(binding))
            pairing, privacy = _modules(self._directory)
            settings = _settings(self.home, pairing, privacy)
            _require(settings.binding == binding)
            request = _request(settings, privacy, request_id)
            with _pair_lock(self.home / _DATA / "pairing.json"):
                _require(_settings(self.home, pairing, privacy) == settings)
                if authorized() is not True:
                    return "not_attempted"
                attempted = True
                return _post(pairing, request)
        except Exception:
            return "unknown" if attempted else "not_attempted"
