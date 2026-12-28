"""Post-approval Linux container probe using only disposable UDS fixtures.

Requires /app read-only, /run tmpfs mode=0755, network=none, root, and
CHOWN, DAC_OVERRIDE, SETGID and SETUID only. No real profile or account.
"""

import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import signal
import socket
import stat
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ownerhealth import transport


SERVICE, GROUP, CLIENT, OTHER = 13007, 13008, 10003, 10101
_ASK = {"q": "Giấc ngủ hôm qua?"}


class ProbeFailed(Exception):
    pass


def check(value, stage=None):
    if not value:
        raise ProbeFailed(stage)


def preflight():
    check(sys.platform == "linux" and os.geteuid() == os.getuid() == 0)
    check(Path("/.dockerenv").is_file() or Path("/run/.containerenv").is_file())
    check(Path(__file__).resolve() == Path("/app/ops/probe_unix.py"))
    check(os.statvfs("/app").f_flag & os.ST_RDONLY, "readonly")
    check(set(os.listdir("/sys/class/net")) == {"lo"})
    check(any(line.split()[4] == "/run" and " - tmpfs " in line
              for line in Path("/proc/self/mountinfo").read_text().splitlines()))
    run = Path("/run").lstat()
    check(stat.S_ISDIR(run.st_mode) and run.st_uid == 0 and not run.st_mode & 0o022, "tmpfs_permissions")
    caps = {k: int(v, 16) for line in Path("/proc/self/status").read_text().splitlines()
            if line.startswith(("CapEff:", "CapBnd:")) for k, v in [line.split(":")]}
    check(caps == {"CapEff": 0xC3, "CapBnd": 0xC3}, "capabilities")


def drop(uid, gid, groups):
    os.setgroups(groups)
    os.setgid(gid)
    os.setuid(uid)
    check(os.getresuid() == (uid,) * 3 and os.getresgid() == (gid,) * 3)
    check(sorted(os.getgroups()) == sorted(groups))


def child(fn, seconds):
    pid = os.fork()
    if pid == 0:
        try:
            signal.signal(signal.SIGALRM, signal.SIG_DFL)
            signal.alarm(seconds)
            fn()
        except BaseException:
            os._exit(1)
        os._exit(0)
    return pid


def wait(pid):
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 0


class SyntheticService:
    def __init__(self):
        self.queries = self.pairings = 0
        self.cancelled = asyncio.Event()

    async def ask(self, request):
        self.queries += 1
        return {"ok": request == _ASK, "fixture": "client"}

    async def admin(self, request, emit):
        if request == {"op": "pair"}:
            self.pairings += 1
            try:
                await emit({"event": "simulated_qr"})
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled.set()
                raise
        check(request == {"op": "verify"})
        await asyncio.wait_for(self.cancelled.wait(), timeout=2)
        return {"ok": self.queries == self.pairings == 1, "fixture": "cancelled"}


async def daemon(admin, client, control):
    control.setblocking(False)
    loop = asyncio.get_running_loop()
    async with transport.start(admin, client, SyntheticService(), uid=CLIENT, gid=CLIENT):
        await loop.sock_sendall(control, b"R")
        check(await loop.sock_recv(control, 1) == b"Q")


def exchange(path, request=None):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(3)
        sock.connect(os.fspath(path))
        if request is not None:
            sock.sendall(json.dumps(request, ensure_ascii=False).encode() + b"\n")
        with sock.makefile("rb") as stream:
            result = stream.readline(4096)
            check(result.endswith(b"\n"))
            return json.loads(result)


def inaccessible(path):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(2)
            sock.connect(os.fspath(path))
    except PermissionError:
        return
    raise RuntimeError("unexpected_access")


def verify(admin, client, control):
    check(control.recv(1) == b"R", "listener")
    for path, mode, gid in ((admin, 0o600, GROUP), (client, 0o660, CLIENT)):
        item = path.lstat()
        check(stat.S_ISSOCK(item.st_mode) and stat.S_IMODE(item.st_mode) == mode, "mode")
        check(item.st_uid == SERVICE and item.st_gid == gid and item.st_nlink == 1, "ownership")
    denied = {"ok": False, "error": "denied"}
    # Root bypasses DAC but cannot use the client channel.
    check(exchange(client) == denied, "root_as_client")

    def peer(uid, gid, groups):
        control.close()
        drop(uid, gid, groups)
        if uid == CLIENT:
            inaccessible(admin)
            check(exchange(client, _ASK) == {"ok": True, "fixture": "client"})
        elif uid == SERVICE:
            # Even the socket owner is not authorized as an admin.
            check(exchange(admin) == denied and exchange(client) == denied)
        elif groups:
            # A different peer with directory access must fail SO_PEERCRED.
            check(exchange(client) == denied)
        else:
            inaccessible(admin)
            inaccessible(client)

    for name, who in (("client", (CLIENT, CLIENT, [])), ("service", (SERVICE, GROUP, [CLIENT])),
                      ("unrelated", (OTHER, OTHER, [])), ("group_peer", (OTHER, OTHER, [CLIENT]))):
        check(wait(child(lambda: peer(*who), 8)), name)
    # The first admin closes its connection immediately after the event.
    # A second root connection observes cancellation, never a replay.
    check(exchange(admin, {"op": "pair"}) == {"event": "simulated_qr"}, "emit")
    check(exchange(admin, {"op": "verify"}) == {"ok": True, "fixture": "cancelled"}, "cancel")


def exercise(base):
    admin, client = base / "admin" / "private.sock", base / "client" / "ask.sock"
    for path, mode, group in ((admin, 0o700, GROUP), (client, 0o710, CLIENT)):
        path.parent.mkdir(mode=0o700)
        # Set mode while still owner. This probe has no CAP_FOWNER.
        os.chmod(path.parent, mode)
        os.chown(path.parent, SERVICE, group)
    parent, server = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
    with parent, server:
        def serve():
            parent.close()
            drop(SERVICE, GROUP, [CLIENT])
            os.umask(0o077)
            asyncio.run(daemon(admin, client, server))

        pid = child(serve, 40)
        server.close()
        parent.settimeout(5)
        try:
            verify(admin, client, parent)
        finally:
            with suppress(OSError):
                parent.sendall(b"Q")
            parent.close()
            clean = wait(pid)
        check(clean and not os.path.lexists(admin) and not os.path.lexists(client), "cleanup")


def main():
    phase = "preflight"
    try:
        preflight()
        phase = "layout"
        base = Path(tempfile.mkdtemp(dir="/run", prefix="ownerhealth-probe-"))
        try:
            os.chmod(base, 0o711)
            phase = "probe"
            exercise(base)
        finally:
            # Only remove these empty directories, never any socket or file.
            for directory in (base / "admin", base / "client", base):
                with suppress(FileNotFoundError):
                    directory.rmdir()
    except Exception as exc:
        if isinstance(exc, ProbeFailed) and exc.args[0]:
            phase = exc.args[0]
        print(json.dumps({"ok": False, "stage": phase}))
        return 1
    print(json.dumps({"ok": True, "synthetic": True, "peercred": True, "permissions": True,
                      "wrong_peer_refused": True, "disconnect_cancelled": True, "socket_cleanup": True}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
