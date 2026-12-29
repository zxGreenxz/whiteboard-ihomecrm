"""One owner query to a pinned local UNIX socket. No admin or fallback path."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import socket
import stat
import struct
import sys
import time
from typing import Callable


_CLIENT, _SERVICE = 10003, 13007
_FLAG, _SOCKET = "enabled", "health.sock"
_PEER = struct.Struct("3i")
_REQUEST, _RESPONSE = 4096, 65536
_TTL, _POLL = 84.0, 0.5  # H4 allows 80 s, then has a bounded write.
_HASH = re.compile(r"[a-f0-9]{64}")


def _need(value):
    if not value:
        raise ValueError("unavailable")


def _file(info, mode):
    _need((info.st_uid, info.st_gid) == (_SERVICE, _CLIENT))
    _need(info.st_mode == mode)
    if not stat.S_ISDIR(mode):
        _need(info.st_nlink == 1)


@contextmanager
def _endpoint(home):
    # Directory access is traverse-only for the client. Linux O_PATH keeps
    # the inode alive, including across unlink/recreation of a socket name.
    _need(sys.platform == "linux" and os.name == "posix" and hasattr(socket, "SO_PEERCRED"))
    _need(os.getuid() == os.geteuid() == _CLIENT)
    _need(isinstance(home, Path) and home.is_absolute() and home.parts[-3:] == (".hermes", "profiles", "owner"))
    _need(home.resolve(strict=True) == home)
    folder = home.parents[2] / ".owner-query"
    path = folder / _SOCKET
    _need(len(os.fsencode(path)) < 108)
    with ExitStack() as stack:
        def pin(name, flags, parent=None):
            fd = os.open(name, flags | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
            stack.callback(os.close, fd)
            return fd

        base = pin(folder, os.O_PATH | os.O_DIRECTORY)
        _file(os.fstat(base), stat.S_IFDIR | 0o710)
        before = os.stat(_FLAG, dir_fd=base, follow_symlinks=False)
        _file(before, stat.S_IFREG | 0o440)
        flag = pin(_FLAG, os.O_RDONLY | os.O_NONBLOCK, base)
        sock = pin(_SOCKET, os.O_PATH, base)

        def verify():
            _need(os.getuid() == os.geteuid() == _CLIENT)
            _need(os.pread(flag, 4, 0) == b"v1\n")
            for item, fd, mode in ((folder, base, stat.S_IFDIR | 0o710),
                                   (folder / _FLAG, flag, stat.S_IFREG | 0o440),
                                   (path, sock, stat.S_IFSOCK | 0o660)):
                current, held = item.lstat(), os.fstat(fd)
                _file(current, mode)
                _need(os.path.samestat(current, held))
                if fd == flag:
                    _need(os.path.samestat(held, before) and held.st_size == 3)
                    _need(held.st_ctime_ns == before.st_ctime_ns == current.st_ctime_ns)

        verify()
        yield path, verify


def available(home: Path) -> bool:
    """Local readiness only. Does not create a socket or identify the user."""
    try:
        with _endpoint(home):
            return True
    except Exception:
        return False


def _encode(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _payload(envelope):
    _need(type(envelope) is dict)
    data = envelope.copy()
    _need(set(data) == {"channel", "session", "event", "previous", "line", "at"})
    _need(all(type(k) is str for k in data))
    _need(type(data["channel"]) is str and data["channel"] in ("app", "zalo"))
    for key in ("session", "event", "previous"):
        value = data[key]
        if key != "previous" or value is not None:
            _need(type(value) is str and _HASH.fullmatch(value))
    line = data["line"]
    _need(type(line) is str and 1 <= len(line) <= 180 and line.strip() and line.splitlines() == [line])
    _need(not re.search(r"[\x00-\x1f\x7f]", line))
    _need(type(data["at"]) is int and -5 <= time.time() - data["at"] < 180)
    encoded = _encode(data) + b"\n"
    _need(len(encoded) <= _REQUEST)
    return encoded, data["at"]


def _unique(items):
    obj = dict(items)
    _need(len(obj) == len(items))
    return obj


def _decode(frame):
    _need(frame.endswith(b"\n") and b"\r" not in frame and frame.count(b"\n") == 1)
    result = json.loads(frame[:-1].decode("utf-8"), object_pairs_hook=_unique,
                        parse_constant=lambda _: _need(False))
    _need(type(result) is dict)
    # Also refuse escaped lone surrogates and floating-point overflow.
    _encode(result)
    return result


def _exchange(home, envelope, live):
    stop = time.monotonic() + _TTL
    payload, stamp = _payload(envelope)
    with _endpoint(home) as (path, verify), socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        def guard():
            _need(live() is None)
            verify()
            remaining = stop - time.monotonic()
            _need(remaining > 0)
            peer.settimeout(min(_POLL, remaining))

        guard()
        peer.connect(os.fspath(path))
        raw = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _PEER.size)
        _need(_PEER.unpack(raw)[1] == _SERVICE)
        guard()
        _need(-5 <= time.time() - stamp < 180)
        peer.sendall(payload)
        # Keep the write side open. H4 treats a half-close as cancellation.
        frame = bytearray()
        while True:
            guard()
            try:
                chunk = peer.recv(min(8192, _RESPONSE + 1 - len(frame)))
            except socket.timeout:
                continue  # Poll only this existing request. Never reconnect or resend.
            if not chunk:
                result = _decode(frame)
                guard()
                return result
            _need(len(frame) + len(chunk) <= _RESPONSE and not frame.endswith(b"\n"))
            _need(b"\n" not in chunk[:-1] and b"\r" not in chunk)
            frame.extend(chunk)


def request(home: Path, envelope: dict, live: Callable[[], None]) -> dict:
    """Return one decoded object. Caller still verifies its scope and contents."""
    try:
        return _exchange(home, envelope, live)
    except Exception:
        pass
    # Raise outside the handler so a parser or guard exception isn't chained.
    raise ValueError("unavailable")
