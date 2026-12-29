"""Production entry point. No network-facing listener, health data or credentials in logs."""
import asyncio
import os
from pathlib import Path
import resource
import signal
import sys

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
from ownerhealth.broker import Service
from ownerhealth.budget import Budget
from ownerhealth.common import need
from ownerhealth.coros import silence
from ownerhealth.credentials import CredentialStore, writer_lock
from ownerhealth.transport import start

STATE = Path("/var/lib/owner-health")
KEYS = Path("/run/owner-health-key")
ADMIN = Path("/run/owner-admin/health.sock")
CLIENT = Path("/run/owner-query/health.sock")


async def main(args):
    silence()
    need(len(args) == len(set(args)) and set(args) <= {"--access-store", "--owner-queries"})
    clients = "--owner-queries" in args
    persist = "--access-store" in args
    need(BASE == Path("/app") and sys.platform == "linux" and sys.flags.isolated
         and sys.flags.dont_write_bytecode and os.statvfs(BASE).f_flag & os.ST_RDONLY)
    need(os.getuid() == os.geteuid() == 13007 and os.getgid() == os.getegid() == 13008)
    need(set(os.getgroups()) <= ({10003, 13008} if clients else {13008}))
    if persist:
        need(os.statvfs(KEYS).f_flag & os.ST_RDONLY)
    else:
        need(not KEYS.exists() and not any((STATE / name).exists() for name in
                                          (CredentialStore.NAME, CredentialStore.REVOKING)))
    need(clients or not CLIENT.parent.exists())
    loop = asyncio.get_running_loop()
    done = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, done.set)
    with writer_lock(STATE):
        store = CredentialStore(STATE, KEYS) if persist else None
        service = Service(Budget(STATE), store=store, clients=clients)
        try:
            async with start(ADMIN, CLIENT if clients else None, service):
                await done.wait()
        finally:
            await service.close()
        return 2 if service.pending else 0


if __name__ == "__main__":
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    code = 1
    try:
        code = asyncio.run(main(sys.argv[1:]), debug=False)
    except BaseException:
        # Only a fixed exit status is visible to the service manager.
        pass
    raise SystemExit(code)
