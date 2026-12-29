"""Local daemon startup and shutdown on a disposable Linux mount only."""
import json
import os
from pathlib import Path
import signal
import socket
import sys
import time
import subprocess

sys.path.insert(0, str(Path(__file__).resolve().parent))
from probe_unix import check, preflight, SERVICE, GROUP, child as fork_child, wait, drop

ADMIN = Path("/run/owner-admin")
SOCK = ADMIN / "health.sock"
STATE = Path("/var/lib/owner-health")


def directory(path):
    path.mkdir(mode=0o700)
    os.chmod(path, 0o700)
    os.chown(path, SERVICE, GROUP)


def request(command):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(4)
        client.connect(str(SOCK))
        client.sendall(json.dumps(command).encode("ascii") + b"\n")
        with client.makefile("rb") as stream:
            response = json.loads(stream.readline(2048))
            check(stream.read(1) == b"")
            return response


def stop_service(pid, signum):
    # The limited root harness has no CAP_KILL. Signal from the service UID,
    # targeting only our still-owned subprocess (never PID 1 or a process group).
    check(pid > 1)
    def send():
        drop(SERVICE, GROUP, [])
        try:
            os.kill(pid, signum)
        except ProcessLookupError:
            pass
    check(wait(fork_child(send, 3)))


def verify():
    preflight()
    check(any(row.split()[4] == "/var/lib" and " - tmpfs " in row
              for row in Path("/proc/self/mountinfo").read_text().splitlines()))
    directory(ADMIN)
    directory(STATE)
    try:
        with subprocess.Popen([sys.executable, "-I", "-B", "/app/run.py"],
                              user=SERVICE, group=GROUP, extra_groups=[], umask=0o077,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
            try:
                for _ in range(240):
                    if child.poll() is not None or SOCK.is_socket():
                        break
                    time.sleep(0.05)
                check(SOCK.is_socket() and child.poll() is None)
                expected = dict(ok=True, linked=False, pairing=False, stored=False, allow_store=False,
                                clients=False, enabled=False, revoke_pending=False, metrics=[],
                                today=dict(app=0, zalo=0), account=None, expires=None, expired=False,
                                can_forget=False, sign_in=False)
                check(request({"op": "status"}) == expected)
                check(request({"op": "resume", "accept_shared_uid": True}) == {"ok": False, "error": "consent"})
                check(request({"op": "ask"}) == {"ok": False, "error": "malformed"})
                check(request({"op": "status"}) == expected)
                check(not Path("/run/owner-query").exists())
                stop_service(child.pid, signal.SIGTERM)
                out, err = child.communicate(timeout=10)
                check(child.returncode == 0 and not out and not err)
            finally:
                if child.poll() is None:
                    stop_service(child.pid, signal.SIGKILL)
                    child.wait(timeout=5)
        check(not os.path.lexists(SOCK))
    finally:
        STATE.rmdir()
        ADMIN.rmdir()


if __name__ == "__main__":
    try:
        verify()
    except Exception:
        print('{"ok":false,"stage":"admin_fixture"}')
        raise SystemExit(1)
    print('{"ok":true,"admin_only":true,"clean_exit":true,"no_credentials":true}')
