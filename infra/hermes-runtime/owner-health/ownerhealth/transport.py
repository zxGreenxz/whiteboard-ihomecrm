"""Local Linux transport for the isolated service. No listener at import time.

Each peer writes one UTF-8 JSON object followed by LF and keeps the connection
open until the final response. EOF or additional input cancels the operation.
The service must propagate cancellation. A client UID is a transport check,
never proof of a human question.
"""

import asyncio
from contextlib import ExitStack, asynccontextmanager, contextmanager, suppress
import json
import os
from pathlib import Path
import socket
import stat
import struct
import sys

from .common import Stop, need, strict_json


_CRED = struct.Struct("3i")
_ADMIN_BYTES, _CLIENT_BYTES = 2048, 4096
_ADMIN_LIMIT, _CLIENT_LIMIT = 2, 4
_ADMIN_TTL, _CLIENT_TTL = 330, 80
_READ_TTL, _WRITE_TTL = 4, 3
_RESPONSE_BYTES = 65536


def _peer(writer, uid):
    sock = writer.get_extra_info("socket")
    need(sock is not None and sock.family == socket.AF_UNIX, "denied")
    raw = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _CRED.size)
    # A PID can be invisible from a sibling PID namespace. Authorization is
    # by kernel-mapped UID, independently of directory and socket group DAC.
    _, actual, _ = _CRED.unpack(raw)
    need(actual == uid, "denied")


def _encode(obj):
    need(type(obj) is dict, "malformed")
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8") + b"\n"


async def _read(reader, limit):
    async with asyncio.timeout(_READ_TTL):
        line = await reader.readuntil(b"\n")
    need(len(line) <= limit, "malformed")
    text = line[:-1].removesuffix(b"\r").decode("utf-8")
    need("\r" not in text, "malformed")
    request = strict_json(text)
    # Also reject unpaired surrogate escapes and overflowing numeric literals.
    _encode(request)
    return request


async def _send(writer, result):
    data = _encode(result)
    need(len(data) <= _RESPONSE_BYTES and not writer.is_closing(), "unavailable")
    writer.write(data)
    try:
        async with asyncio.timeout(_WRITE_TTL):
            await writer.drain()
    except Exception:
        # The line may have reached the peer. Never append a second result.
        writer.close()
        raise


async def _exchange(reader, writer, service, admin):
    request = await _read(reader, _ADMIN_BYTES if admin else _CLIENT_BYTES)
    disconnected = asyncio.create_task(reader.read(1))
    running = {disconnected}

    async def emit(event):
        need(not disconnected.done() and not reader.at_eof(), "disconnected")
        await _send(writer, event)

    try:
        # Reject pre-buffered second lines and clients already gone before
        # any side effect. A later disconnect must cancel an in-flight link.
        await asyncio.sleep(0)
        if disconnected.done() or writer.is_closing():
            return
        task = asyncio.create_task(service.admin(request, emit) if admin else service.ask(request))
        running.add(task)
        done, _ = await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
        if disconnected not in done:
            await emit(task.result())
    finally:
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)


def _refuse(writer, reason):
    # A tiny fixed reply, no unbounded drain or extra task on overload.
    with suppress(Exception):
        if not writer.is_closing():
            writer.write(_encode({"ok": False, "error": reason}))
    with suppress(Exception):
        writer.close()


async def _serve(reader, writer, service, admin):
    try:
        async with asyncio.timeout(_ADMIN_TTL if admin else _CLIENT_TTL):
            await _exchange(reader, writer, service, admin)
    except TimeoutError:
        _refuse(writer, "timeout")
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, UnicodeError, ValueError, Stop):
        _refuse(writer, "malformed")
    except Exception:
        _refuse(writer, "unavailable")
    finally:
        with suppress(Exception):
            writer.close()
            async with asyncio.timeout(_WRITE_TTL):
                await writer.wait_closed()


class _Pool:
    """Keep admission independent so a busy client cannot starve revocation."""

    def __init__(self, service, uid):
        self.service = service
        self.uid = uid
        self.tasks = set()
        self.closed = False

    def accept(self, reader, writer):
        try:
            _peer(writer, self.uid)
        except Exception:
            return _refuse(writer, "denied")
        admin = self.uid == 0
        if self.closed or len(self.tasks) >= (_ADMIN_LIMIT if admin else _CLIENT_LIMIT):
            return _refuse(writer, "busy")
        task = asyncio.create_task(_serve(reader, writer, self.service, admin))
        self.tasks.add(task)

        def closed(finished):
            self.tasks.discard(finished)
            # A task cancelled before its first instruction has no finally.
            with suppress(Exception):
                if not writer.is_closing():
                    writer.close()

        task.add_done_callback(closed)

    async def stop(self):
        self.closed = True
        pending = list(self.tasks)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)


def _identity(info):
    return info.st_dev, info.st_ino


def _directory(path, owner, group, admin):
    need(isinstance(path, Path) and path.anchor == "/" and path.name not in ("", ".", "..")
         and ".." not in path.parts and b"\0" not in os.fsencode(path)
         and len(os.fsencode(path)) < 108, "unsafe_socket")
    for parent in reversed(path.parents[1:]):
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, "unsafe_parent")
    info = path.parent.lstat()
    valid = (0o700,) if admin else (0o710, 0o750)
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == owner and info.st_gid == group
         and stat.S_IMODE(info.st_mode) in valid, "unsafe_parent")
    try:
        path.lstat()
    except FileNotFoundError:
        return _identity(info)
    # A stale name can still point at a live daemon or a different inode.
    raise Stop("socket_exists")


def _check_paths(admin_path, client_path, uid, gid):
    need(sys.platform == "linux" and hasattr(socket, "SO_PEERCRED"), "linux_required")
    owner, group = os.geteuid(), os.getegid()
    need(type(uid) is int and type(gid) is int and 0 < uid < 2**31 and 0 < gid < 2**31
         and owner not in (0, uid) and group not in (0, gid), "service_user")
    first = _directory(admin_path, owner, group, True)
    specs = [(admin_path, first, group, 0o600, 0, _ADMIN_BYTES)]
    if client_path is not None:
        need(gid in os.getgroups(), "service_group")
        second = _directory(client_path, owner, gid, False)
        need(first != second, "same_directory")
        specs.append((client_path, second, gid, 0o660, uid, _CLIENT_BYTES))
    return specs


@contextmanager
def _bound(path, parent, group, mode):
    # Bind first without asyncio's path-based removal of existing sockets.
    # Only the isolated service can write these directories. Hold an O_PATH
    # reference so a removed inode cannot be recycled before our cleanup.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.setblocking(False)
        need(_identity(path.parent.lstat()) == parent, "unsafe_parent")
        sock.bind(os.fspath(path))
        held = os.open(path, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            info = os.fstat(held)
            need(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1,
                 "unsafe_socket")
            try:
                os.chown(path, -1, group, follow_symlinks=False)
                os.chmod(path, mode, follow_symlinks=False)
                final = os.fstat(held)
                need(final.st_gid == group and stat.S_IMODE(final.st_mode) == mode
                     and _identity(path.lstat()) == _identity(info)
                     and _identity(path.parent.lstat()) == parent, "unsafe_socket")
                yield sock
            finally:
                with suppress(FileNotFoundError):
                    current = path.lstat()
                    if (_identity(current) == _identity(info) and stat.S_ISSOCK(current.st_mode)
                            and _identity(path.parent.lstat()) == parent):
                        path.unlink()
        finally:
            os.close(held)


@asynccontextmanager
async def start(admin_path: Path, client_path: Path | None, service, *, uid=10003, gid=10003):
    """Use two pre-provisioned protected directories. A None client leaves admin only."""
    servers, pools = [], []
    with ExitStack() as stack:
        try:
            try:
                specs = _check_paths(admin_path, client_path, uid, gid)
                for path, parent, group, mode, peer_uid, limit in specs:
                    sock = stack.enter_context(_bound(path, parent, group, mode))
                    pool = _Pool(service, peer_uid)
                    pools.append(pool)
                    options = {"cleanup_socket": False} if sys.version_info >= (3, 13) else {}
                    server = await asyncio.start_unix_server(
                        pool.accept, sock=sock, limit=limit, backlog=8, start_serving=False, **options)
                    servers.append(server)
                for server in servers:
                    await server.start_serving()
            except Stop:
                raise
            except Exception:
                raise Stop("listener_unavailable") from None
            yield
        finally:
            for server in servers:
                server.close()
            await asyncio.gather(*(pool.stop() for pool in pools))
            await asyncio.gather(*(server.wait_closed() for server in servers))
