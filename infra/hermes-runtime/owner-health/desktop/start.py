"""Launch the isolated administrator window. Never accept command-line operations."""
import hashlib
import json
import logging
import os
from pathlib import Path
import stat
import sys
import threading

PACKAGE = frozenset(("desktop/start.py", "desktop/relay.py", "desktop/window.py", "desktop/ssh_worker.py",
                     "desktop/private_bridge.mjs", "ops/admin_stdio.py"))
WRAPPERS = frozenset(("scripts/with-cred.mjs", "scripts/lib/vault.mjs"))


def _require(value):
    if not value:
        raise ValueError("unverified_install")


def _file(directory, name):
    path = directory / name
    info = path.lstat()
    _require(path.resolve(strict=True) == path and info.st_nlink == 1 and stat.S_ISREG(info.st_mode)
             and 0 < info.st_size < 1024 * 1024)
    return path.read_bytes()


def checked(base):
    _require(base.is_absolute() and base.resolve(strict=True) == base)
    record = json.loads(_file(base, "install.json"))
    _require(set(record) == {"checkout", "files", "wrappers"} and set(record["files"]) == PACKAGE
             and set(record["wrappers"]) == WRAPPERS)
    # No extra modules in either import directory.
    _require({p.relative_to(base).as_posix() for p in base.rglob("*")} ==
             PACKAGE | {"desktop", "ops", "install.json"})
    root = Path(record["checkout"])
    _require(root.is_absolute() and root.resolve(strict=True) == root)
    for directory, group in ((base, "files"), (root, "wrappers")):
        for name, digest in record[group].items():
            _require(hashlib.sha256(_file(directory, name)).hexdigest() == digest)
    scripts = json.loads(_file(root, "package.json"))["scripts"]
    _require(scripts.get("with-cred") == "node scripts/with-cred.mjs"
             and "prewith-cred" not in scripts and "postwith-cred" not in scripts)
    return root


def main():
    _require(os.name == "nt" and sys.flags.isolated and sys.dont_write_bytecode and len(sys.argv) == 1)
    local = Path(os.environ["LOCALAPPDATA"]) / "HermesOwnerHealth"
    base = local / "server"
    _require(Path(__file__).resolve(strict=True) == base / "desktop" / "start.py"
             and Path(sys.executable).resolve(strict=True) == local / "env" / "Scripts" / "pythonw.exe")
    checkout = checked(base)
    sys.path.insert(0, str(base))
    from desktop import window, relay

    def exchange(request, emit, cancelled):
        _require(checked(base) == checkout)
        return relay.make_exchange(checkout)(request, emit, cancelled)

    window.run(exchange)


if __name__ == "__main__":
    logging.disable(1000)
    threading.excepthook = lambda _: None
    try:
        main()
    except Exception:
        if os.name == "nt":
            import ctypes
            ctypes.windll.user32.MessageBoxW(
                None, "Chưa xác minh được bộ kết nối riêng. Hãy kiểm tra bản cài trước khi thử lại. "
                      "Cần ngắt gấp thì rút quyền trong ứng dụng COROS.",
                "Hermes · COROS", 0x10)
        raise SystemExit(1)
