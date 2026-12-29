"""Single private exchange. This process receives the SSH credential through stdin.

The GUI has a separate address space. No PTY, agent, port forwarding, re-login,
credential files, transport debugging, callback URL or general command interface.
"""
import hashlib
import json
import logging
from pathlib import Path
import shlex
import sys
import threading
import time

BASE = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(BASE))
from ops import admin_stdio as wire


EXPECTED = "1f572f29645f0aa70364a26d9dc4b29477a5210ca2fda88dd06bc460b2d6067f"
_BOOT = """import hashlib,os,pathlib,stat,sys
p=pathlib.Path('/opt/hermes-owner-health/admin_stdio.py')
assert __debug__ and sys.flags.isolated and sys.dont_write_bytecode and os.geteuid()==0
assert p.resolve(strict=True)==p
for a in p.parents:
    s=a.lstat()
    assert s.st_uid==0 and s.st_gid==0 and stat.S_ISDIR(s.st_mode) and not s.st_mode&0o022
with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
    s=os.fstat(f.fileno())
    assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==s.st_gid==0
    assert stat.S_IMODE(s.st_mode) in (0o400,0o500) and 0<s.st_size<65536
    body=f.read(65536)
assert hashlib.sha256(body).hexdigest()=='@SHA@'
exec(compile(body,str(p),'exec'),{'__name__':'__main__','__file__':str(p)})
""".replace("@SHA@", EXPECTED)
REMOTE = "/usr/bin/python3 -I -B -c " + shlex.quote(_BOOT)


def exchange(client, request, emit, cancelled, *, clock=time.monotonic):
    """Return only a validated terminal response with a clean SSH exit."""
    deadline = clock() + (345 if request["op"] == "link" else 125)
    line = wire._encode(request, wire.INPUT)
    wire._command(line)
    if cancelled.is_set():
        raise InterruptedError
    _stdin, stdout, stderr = client.exec_command(REMOTE, get_pty=False, timeout=16)
    channel = stdout.channel
    qr_seen = False
    result = None
    data = bytearray()
    try:
        if cancelled.is_set():
            raise InterruptedError
        channel.sendall(line)  # no shutdown_write until we see the terminal response
        while not cancelled.is_set() and clock() < deadline:
            if channel.recv_stderr_ready():
                raise ValueError
            if channel.recv_ready():
                chunk = channel.recv(4096)
                wire._require(chunk and result is None)
                data.extend(chunk)
                while b"\n" in data:
                    raw, _, tail = data.partition(b"\n")
                    data = bytearray(tail)
                    reply = wire._decode(raw + b"\n", wire.OUTPUT)
                    if "event" in reply:
                        wire._require(not qr_seen and result is None)
                        wire._qr(request, reply)
                        qr_seen = True
                        emit(reply)
                    else:
                        wire._require(result is None and not data)
                        wire._terminal(request["op"], reply, keep=request.get("keep"))
                        wire._require(request["op"] != "link" or qr_seen or not reply["ok"])
                        result = reply
                wire._require(len(data) < wire.OUTPUT)
                continue
            if channel.exit_status_ready():
                # Exit status and trailing data can be published by separate threads.
                if channel.recv_ready():
                    continue
                wire._require(channel.recv_exit_status() == 0 and not data and result is not None)
                wire._require(not channel.recv_stderr_ready() and not cancelled.is_set())
                return result
            time.sleep(.04)
        raise InterruptedError
    finally:
        channel.close()


def _watch(stream, cancelled):
    try:
        stream.read(1)
    finally:
        cancelled.set()


def main():
    logging.disable(1000)
    threading.excepthook = lambda _: None
    if (sys.platform != "win32" or not sys.flags.isolated or not sys.dont_write_bytecode
            or len(sys.argv) != 1 or hashlib.sha256((BASE / "ops/admin_stdio.py").read_bytes()).hexdigest() != EXPECTED):
        return 1
    import paramiko
    # The trusted bridge adds one private header. Unbuffered so closing the
    # pipe during a slow link cancels the SSH channel without waiting for input.
    stream = sys.stdin.buffer.raw
    login = json.loads(stream.readline(4097))
    wire._require(type(login) is list and len(login) == 4)
    cmd = wire._command(stream.readline(wire.INPUT + 1))
    cancelled = threading.Event()
    threading.Thread(target=_watch, args=(stream, cancelled), daemon=True).start()

    def output(data):
        sys.stdout.buffer.write(wire._encode(data, wire.OUTPUT))
        sys.stdout.buffer.flush()

    with paramiko.SSHClient() as ssh:
        ssh.load_host_keys(str(Path.home() / ".ssh" / "known_hosts"))
        ssh.set_missing_host_key_policy(paramiko.RejectPolicy())
        # Paramiko 5 removed the GSS options. Earlier versions already default them to False.
        ssh.connect(login[0], port=login[1], username=login[2], password=login[3],
                    allow_agent=False, look_for_keys=False,
                    timeout=12, banner_timeout=15, auth_timeout=15)
        login.clear()
        output(exchange(ssh, cmd, output, cancelled))
    return 0


if __name__ == "__main__":
    rc = 1
    try:
        rc = main()
    except BaseException:
        pass
    raise SystemExit(rc)
