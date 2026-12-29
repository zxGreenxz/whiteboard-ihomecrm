"""The window owns only a validated request and the ephemeral reply stream."""
from contextlib import suppress
import os
from pathlib import Path
import queue
import subprocess
import threading
import time

from ops import admin_stdio as wire

HERE = Path(__file__).resolve().parent


def _environment():
    fields = ("APPDATA", "LOCALAPPDATA", "USERPROFILE", "SystemRoot", "HOMEDRIVE", "HOMEPATH",
              "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "TEMP", "TMP", "USERNAME",
              "COMSPEC", "PATHEXT", "WINDIR", "OS", "PROCESSOR_ARCHITECTURE")
    env = {name: os.environ[name] for name in fields if os.environ.get(name)}
    programs = Path(env["ProgramFiles"])
    system = Path(env["SystemRoot"]) / "System32"
    env["PATH"] = os.pathsep.join(map(str, (
        programs / "nodejs", system, system / "OpenSSH", programs / "Git/cmd", programs / "GitHub CLI")))
    return env


def _process(checkout):
    wire._require(os.name == "nt" and checkout.is_absolute() and checkout.resolve(strict=True) == checkout)
    env = _environment()
    node = Path(env["ProgramFiles"]) / "nodejs"
    args = [str(node / "node.exe"), str(node / "node_modules/npm/bin/npm-cli.js"),
            "run", "-s", "with-cred", "--", "node", str(HERE / "private_bridge.mjs")]
    return subprocess.Popen(args, cwd=checkout, env=env, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            shell=False, creationflags=subprocess.CREATE_NO_WINDOW)


def _lines(stream, result):
    try:
        for _ in range(3):  # QR (optional), terminal result, EOF
            line = stream.readline(wire.OUTPUT + 1)
            if not line:
                break
            result.put(line)
    finally:
        result.put(None)


def _read(process, command, emit, cancelled, *, clock=time.monotonic):
    end = clock() + (375 if command["op"] == "link" else 160)
    incoming = queue.Queue(maxsize=4)
    process.stdin.write(wire._encode(command, wire.INPUT))
    process.stdin.flush()
    threading.Thread(target=_lines, args=(process.stdout, incoming), daemon=True).start()
    seen = False
    reply = None
    while not cancelled.is_set() and clock() < end:
        try:
            line = incoming.get(timeout=.10)
        except queue.Empty:
            continue
        if line is None:
            wire._require(reply is not None and not cancelled.is_set() and process.wait(timeout=5) == 0)
            return reply
        wire._require(reply is None)
        data = wire._decode(line, wire.OUTPUT)
        if "event" in data:
            wire._require(not seen)
            wire._qr(command, data)
            emit(data)
            seen = True
        else:
            wire._terminal(command["op"], data, keep=command.get("keep"))
            wire._require(command["op"] != "link" or seen or data["ok"] is False)
            reply = data
    raise InterruptedError


def make_exchange(checkout):
    def exchange(request, emit, cancelled):
        process = None
        try:
            command = wire._command(wire._encode(request, wire.INPUT))
            wire._require(not cancelled.is_set())
            process = _process(checkout)
            return _read(process, command, emit, cancelled)
        except Exception:
            return {"ok": False, "error": "unavailable"}
        finally:
            if process:
                # EOF propagates through with-cred and the bridge to the worker.
                # The remote helper closes the socket. A disconnect or retry already
                # in progress continues at the service even when SSH goes away.
                with suppress(Exception):
                    process.stdin.close()
                with suppress(Exception):
                    process.wait(timeout=20)
                if process.poll() is None:
                    with suppress(Exception):
                        process.terminate()
                        process.wait(timeout=3)
                with suppress(Exception):
                    process.stdout.close()
    return exchange
