"""Crash/restart exercise for an isolated, disposable Linux container.

Use probe_unix's restrictions, fresh /run and /var/lib tmpfs mounts, and
one read-only directory containing a synthetic Fernet key. No live profile.
"""
from contextlib import ExitStack, contextmanager
import errno
import fcntl
import json
import os
from pathlib import Path
import signal
import socket
import stat
import struct
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from probe_service import ADMIN, SOCK, STATE, directory, request, stop_service
from probe_unix import CLIENT, GROUP, SERVICE, check, child, drop, exchange, preflight, wait


KEYS = Path("/run/owner-health-key")
QUERY = Path("/run/owner-query/health.sock")
SOCKETS = ((SOCK, GROUP, 0o600), (QUERY, CLIENT, 0o660))
DIRS = ((ADMIN, GROUP, 0o700), (QUERY.parent, CLIENT, 0o710), (STATE, GROUP, 0o700))
PEER = struct.Struct("3i")


def secure(info, group, mode, kind):
    check(stat.S_IFMT(info.st_mode) == kind and stat.S_IMODE(info.st_mode) == mode)
    check((info.st_uid, info.st_gid) == (SERVICE, group))
    if kind != stat.S_IFDIR:
        check(info.st_nlink == 1)


def layout():
    preflight()
    mounts = Path("/proc/self/mountinfo").read_text().splitlines()
    check(any(row.split()[4] == "/var/lib" and " - tmpfs " in row for row in mounts))
    check(any(row.split()[4] == str(KEYS) and "ro" in row.split()[5].split(",") for row in mounts))
    check(os.statvfs(KEYS).f_flag & os.ST_RDONLY)
    secure(KEYS.lstat(), GROUP, 0o700, stat.S_IFDIR)
    check(os.listdir(KEYS) == ["key"])
    key = (KEYS / "key").lstat()
    secure(key, GROUP, 0o400, stat.S_IFREG)
    check(key.st_size == 44)
    check(not any(os.path.lexists(path) for path, _, _ in DIRS))
    directory(STATE)
    directory(ADMIN)
    QUERY.parent.mkdir(mode=0o700)
    os.chmod(QUERY.parent, 0o710)
    os.chown(QUERY.parent, SERVICE, CLIENT)


def pin(stack, path, flags):
    fd = os.open(path, flags | os.O_NOFOLLOW | os.O_CLOEXEC)
    stack.callback(os.close, fd)
    return fd


def verify_dirs(dirs):
    for path, group, mode in DIRS:
        info = path.lstat()
        secure(info, group, mode, stat.S_IFDIR)
        check(os.path.samestat(info, os.fstat(dirs[path])))
    check(not os.listdir(dirs[STATE]))


@contextmanager
def launch():
    command = [sys.executable, "-I", "-B", "/app/run.py", "--access-store", "--owner-queries"]
    with subprocess.Popen(command, user=SERVICE, group=GROUP, extra_groups=[CLIENT], umask=0o077,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            yield process
        finally:
            if process.poll() is None:
                stop_service(process.pid, signal.SIGKILL)
                process.wait(timeout=5)


def finished(process, expected):
    out, err = process.communicate(timeout=12)
    check(process.returncode == expected and not out and not err)


def listening(process):
    # Both names may appear before listen(). Check kernel peer identities too.
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        check(process.poll() is None)
        try:
            for path, _, _ in SOCKETS:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                    sock.settimeout(2)
                    sock.connect(str(path))
                    peer = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, PEER.size)
                    check(PEER.unpack(peer) == (process.pid, SERVICE, GROUP))
            return
        except (FileNotFoundError, ConnectionRefusedError):
            time.sleep(0.05)
    check(False)


def unlinked():
    response = request({"op": "status"})
    check(all(response.get(k) is True for k in ("ok", "allow_store", "clients")))
    check(all(response.get(k) is False for k in ("stored", "linked", "pairing", "enabled", "revoke_pending")))
    check(response.get("metrics") == [] and response.get("today") == {"app": 0, "zalo": 0})


def check_channels():
    unlinked()
    check(request({"op": "resume", "accept_shared_uid": True}) == {"ok": False, "error": "not_linked"})

    def ask():
        drop(CLIENT, CLIENT, [])
        for channel, event in (("app", "a"), ("zalo", "b")):
            sample = {"channel": channel, "session": "c" * 64, "event": event * 64,
                      "previous": None, "at": int(time.time()), "line": "Giấc ngủ hôm qua?"}
            check(exchange(QUERY, sample) == {"ok": False, "error": "disabled"})

    check(wait(child(ask, 8)))
    unlinked()


def verify_socket(path, group, mode, dirs, fd):
    current = os.stat(path.name, dir_fd=dirs[path.parent], follow_symlinks=False)
    secure(current, group, mode, stat.S_IFSOCK)
    check(os.path.samestat(current, os.fstat(fd)))


def clean_stale(dirs, held, killed, refused):
    # Both Popen children have been reaped. No competing writer is allowed
    # during this disposable fixture. Keep the old socket inodes pinned.
    check(killed.returncode == -signal.SIGKILL and refused.returncode == 1)
    verify_dirs(dirs)
    state = dirs[STATE]
    fcntl.flock(state, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        for path, group, mode in SOCKETS:
            verify_socket(path, group, mode, dirs, held[path])
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.settimeout(2)
                check(sock.connect_ex(str(path)) == errno.ECONNREFUSED)
        for path, group, mode in SOCKETS:
            verify_dirs(dirs)
            verify_socket(path, group, mode, dirs, held[path])
            os.unlink(path.name, dir_fd=dirs[path.parent])
            check(os.fstat(held[path]).st_nlink == 0)
    finally:
        fcntl.flock(state, fcntl.LOCK_UN)


def exercise(stage):
    layout()
    with ExitStack() as stack:
        dirs = {p: pin(stack, p, os.O_RDONLY | os.O_DIRECTORY) for p, _, _ in DIRS}
        verify_dirs(dirs)
        stage["stage"] = "first_start"
        with launch() as first:
            listening(first)
            held = {p: pin(stack, p, os.O_PATH) for p, _, _ in SOCKETS}
            for spec in SOCKETS:
                verify_socket(*spec, dirs, held[spec[0]])
            stage["stage"] = "first_channels"
            check_channels()
            stage["stage"] = "kill"
            check(first.poll() is None)
            stop_service(first.pid, signal.SIGKILL)
            finished(first, -signal.SIGKILL)
        stage["stage"] = "stale_start"
        with launch() as stale:
            finished(stale, 1)
        stage["stage"] = "stale_cleanup"
        clean_stale(dirs, held, first, stale)
        stage["stage"] = "restart"
        with launch() as second:
            listening(second)
            verify_dirs(dirs)
            for path, group, mode in SOCKETS:
                info = path.lstat()
                secure(info, group, mode, stat.S_IFSOCK)
                check(not os.path.samestat(info, os.fstat(held[path])))
            stage["stage"] = "restart_channels"
            check_channels()
            stage["stage"] = "terminate"
            check(second.poll() is None)
            stop_service(second.pid, signal.SIGTERM)
            finished(second, 0)
        verify_dirs(dirs)
        check(all(not os.listdir(fd) for fd in dirs.values()))


if __name__ == "__main__":
    outcome = {"ok": False, "stage": "layout"}
    try:
        exercise(outcome)
    except Exception:
        print(json.dumps(outcome))
        raise SystemExit(1)
    print(json.dumps({"ok": True, "synthetic": True, "not_linked": True, "queries_disabled": True,
                      "sigkill": True, "stale_refused": True, "exact_cleanup": True,
                      "restarted": True, "clean_exit": True}))
