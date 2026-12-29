"""Standalone regression probe, run in a disposable container with --network none.

The only listener binds an ephemeral IPv4 loopback port. It never sends a
ServerHello, so the real transport cannot reach HTTP or send a form.
"""
import asyncio
from pathlib import Path
import socket
import sys
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ownerhealth.coros import HTTP_LIMIT, new_transport, silence
from ownerhealth.rotate import exchange


def check(condition):
    if not condition:
        raise RuntimeError("probe_failed")


def client_hello_only(data):
    # Only TLS handshake records, carrying exactly one ClientHello. Reject
    # application data (including early data), HTTP and trailing bytes.
    messages = bytearray()
    while data:
        check(len(data) >= 5 and data[0] == 22 and data[1:3] in (b"\x03\x01", b"\x03\x03"))
        length = int.from_bytes(data[3:5], "big")
        check(0 < length <= 16384 and len(data) >= length + 5)
        messages.extend(data[5:length + 5])
        data = data[length + 5:]
    check(len(messages) > 40 and messages[0] == 1
          and int.from_bytes(messages[1:4], "big") == len(messages) - 4)


async def probe():
    silence()
    check(HTTP_LIMIT == 12)
    loop = asyncio.get_running_loop()
    wire = bytearray()
    peers = []
    done = asyncio.Event()
    closed = []
    commits = []
    attempted = []

    async def receive(reader, writer):
        peers.append(writer.get_extra_info("peername")[0])
        try:
            while len(wire) <= 32768:
                try:
                    chunk = await reader.read(4096)
                except ConnectionResetError:
                    chunk = b""
                if not chunk:
                    closed.append(True)
                    break
                wire.extend(chunk)
        finally:
            writer.close()
            done.set()

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        local = "127.0.0.1"
        listener.bind((local, 0))
        endpoint = listener.getsockname()
        check(endpoint[0] == local and endpoint[1] > 0)

        def restrict(event, args):
            if event == "socket.connect":
                check(args[1] == endpoint)
            elif event == "socket.getaddrinfo":
                check(args[0] in (local, local.encode("ascii")))
            elif event in ("socket.bind", "socket.gethostbyname", "socket.gethostbyaddr",
                           "socket.sendto", "socket.sendmsg", "subprocess.Popen", "os.system"):
                raise RuntimeError("loopback_only")

        sys.addaudithook(restrict)
        origin = f"https://{local}:{endpoint[1]}"
        owner = SimpleNamespace(origin=origin, endpoint=origin + "/mcp",
                                active=lambda: attempted.append(True), transport=new_transport)
        sample = SimpleNamespace(refresh_token="synthetic-marker-only",
                                 client=SimpleNamespace(client_id="isolated-loopback-probe"))
        async with await asyncio.start_server(receive, sock=listener):
            async with asyncio.timeout(HTTP_LIMIT + 5):
                start = loop.time()
                result = await exchange(owner, sample, commits.append)
                elapsed = loop.time() - start
                await done.wait()
    check(peers == [local] and attempted == [True] and closed == [True] and not commits)
    client_hello_only(wire)
    check(b"POST " not in wire and b"synthetic-marker-only" not in wire)
    check(result in ("not_sent", "uncertain"))
    print(f"rotation_tls {result} connections=1 client_hello=1 http=0 saves=0 seconds={elapsed:.2f}")
    check(result == "not_sent" and 3 <= elapsed < 9)


if __name__ == "__main__":
    try:
        # Selectors use the same socket.connect audit point on Windows and Linux.
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(probe())
    except Exception as exc:
        print("rotation_tls_failed", type(exc).__name__)
        raise SystemExit(1) from None
