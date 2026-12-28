"""Scripted pipes and a mocked UNIX peer. No real socket, descriptor or process."""
from datetime import datetime, timedelta
import json
from pathlib import Path
import re
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from ops import admin_stdio as admin
from ownerhealth import broker, catalog, journal, projection, shape
from ownerhealth.budget import Budget


def line(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"


REGION = {"ok": True, "region": "us"}
LINK = {"op": "link", "accepted": True, "region": "us", "keep": "access", "zone": "Asia/Ho_Chi_Minh"}
QR = {"event": "qr", "url": "https://mcpus.coros.com/cli/login?sessionId=synthetic"}
EMPTY = dict(ok=True, linked=False, pairing=False, stored=False, allow_store=True, clients=True,
             enabled=False, revoke_pending=False, account=None, expires=None, expired=False,
             can_forget=False, sign_in=False, metrics=[], today={"app": 0, "zalo": 0})
PAIRED = EMPTY | {"linked": True, "stored": True, "protocol": "server/discover", "metrics": ["sleep"],
                  "account": {"region": "us", "since": 1700000000}, "expires": "2027-01-02"}
ERR = {"ok": False, "error": "busy"}
ITEM = {"channel": "admin", "at": 1700000000, "metrics": ["steps"], "code": "shape"}
FORGET = {"op": "forget", "accepted": True, "statement": "đã tự rút trong ứng dụng COROS"}


def shape_command(metric="sleep"):
    return {"op": "shape", "metric": metric, "accepted": True, "day": datetime.now(admin.VN).date().isoformat()}


class Wire:
    """An empty in-memory input queue represents an open, idle SSH channel."""
    def __init__(self, inputs, server, *, cancel_at=None, timeout=False, uid=13007, pid=0):
        self.inputs = list(inputs)
        self.server = list(server)
        self.output = b""
        self.cancel_at, self.timeout = cancel_at, timeout
        self.received = 0
        self.peer = MagicMock()
        self.peer.__enter__.return_value = self.peer
        self.peer.getsockopt.return_value = admin.PEER.pack(pid, uid, 13008)
        self.peer.recv.side_effect = self.recv
        self.fs = {}
        for i, path in enumerate((*admin.SOCK.parents, admin.SOCK)):
            sock, parent = path == admin.SOCK, path == admin.SOCK.parent
            self.fs[path] = SimpleNamespace(
                st_mode=(stat.S_IFSOCK | 0o600) if sock else (stat.S_IFDIR | (0o700 if parent else 0o755)),
                st_uid=13007 if sock or parent else 0, st_gid=13008 if sock or parent else 0,
                st_dev=1, st_ino=i + 1, st_nlink=1)

    def recv(self, n):
        self.received += 1
        chunk = self.server.pop(0) if self.server else b""
        if len(chunk) > n:
            self.server.insert(0, chunk[n:])
        return chunk[:n]

    def select(self, readers, writers, errors, timeout):
        if writers or errors or timeout > 330 or 0 not in readers:
            raise AssertionError("bad_select")
        if self.timeout and len(readers) > 1:
            return [], [], []
        ready = [0] if self.inputs or self.cancel_at == self.received else []
        return ready + readers[1:], [], []

    def write(self, fd, data):
        if fd != 1:
            raise AssertionError("unexpected_output")
        self.output += data[:17]
        return min(len(data), 17)

    def run(self, test):
        def read(fd, size):
            test.assertEqual(fd, 0)
            part = self.inputs.pop(0)
            if len(part) > size:
                self.inputs.insert(0, part[size:])
            return part[:size]

        io = SimpleNamespace(getuid=lambda: 0, geteuid=lambda: 0, read=read, write=self.write)
        runtime = SimpleNamespace(platform="linux", argv=["admin_stdio.py"],
                                  flags=SimpleNamespace(isolated=1, dont_write_bytecode=1))
        signals = SimpleNamespace(SIGALRM=14, signal=MagicMock(), alarm=MagicMock())
        net = SimpleNamespace(AF_UNIX=1, SOCK_STREAM=1, SOL_SOCKET=1, SO_PEERCRED=17,
                              socket=MagicMock(return_value=self.peer))
        with patch.object(Path, "lstat", lambda path: self.fs[path]), patch.multiple(
                admin, socket=net, os=io, select=SimpleNamespace(select=self.select),
                sys=runtime, signal=signals):
            code = admin.main()
        signals.alarm.assert_any_call(330)
        if net.socket.called:
            self.peer.__exit__.assert_called_once()
        return code


class AdminStdio(unittest.TestCase):
    def accepted(self, command, result):
        wire = Wire([line(command)], [line(result)])
        self.assertEqual(wire.run(self), 0)
        self.assertEqual(wire.output, line(result))
        wire.peer.sendall.assert_called_once_with(line(command))

    def rejected(self, wire, *, before=False, emitted=b""):
        self.assertEqual(wire.run(self), 1)
        self.assertTrue(wire.output == emitted)
        if before:
            wire.peer.sendall.assert_not_called()

    def test_catalog_and_protocol_aligned(self):
        self.assertEqual(admin.METRICS, set(catalog.METRICS))
        self.assertEqual(admin._CODES, journal._CODES)
        self.assertTrue(broker._PUBLIC <= admin._ERRORS)
        self.assertEqual(set(admin.REGIONS), set(broker.REGION))
        self.assertEqual((admin.INPUT, admin.OUTPUT, admin.TTL), (2048, 65536, 330))
        self.assertEqual(admin.SOCK.as_posix(), "/run/hermes-owner-health/admin/health.sock")
        for names in projection._HEADERS.values():
            for title in names:
                admin._masked(title)
        for labels in [*projection._FIELDS.values(), shape._SLEEP]:
            for label in labels:
                admin._masked(re.sub("[0-9]", "0", label) + ": chữ")

    def test_operations_and_terminal_failures(self):
        for op in ("status", "pause", "disconnect", "retry"):
            self.accepted({"op": op}, EMPTY)
        self.accepted({"op": "region"}, REGION)
        self.accepted({"op": "resume", "accept_shared_uid": True}, {"ok": False, "error": "not_linked"})
        self.accepted({"op": "history"}, {"ok": True, "history": [ITEM] * 50})
        self.accepted({"op": "status"}, EMPTY | {"today": {"admin": 1, "app": 1, "zalo": 0}})
        for statement in (FORGET["statement"], "đã hết hạn"):
            self.accepted(FORGET | {"statement": statement}, EMPTY | {"local_only": True})
        self.accepted(LINK, ERR)
        for metric in catalog.METRICS:
            self.accepted(shape_command(metric), {"ok": False, "error": "unsupported"})
        self.accepted(shape_command(), {"ok": True, "mask": [
            "Sleep Overview", "0000-00-00", "awake time: 00 min", "deep sleep ratio: 00%", "chữ"]})
        self.accepted(shape_command("sports"), {"ok": True, "mask": [
            "Sport Records — 0000-00-00 to 0000-00-00 (0 records)",
            "Duration: 0:00:00 | Distance: 00.00 km", "Average Pace: 0:00 /km"]})

    def test_renew_is_a_separate_opt_in_with_four_closed_states(self):
        cmd = LINK | {"keep": "renew"}
        self.accepted(cmd, {"ok": False, "error": "consent"})
        for state in ("ready", "uncertain", "degraded", "blocked"):
            item = dict(state=state, access_expires="2028-02-29")
            result = PAIRED | {"renewal": item, "expires": None if state == "degraded" else "2028-07-17"}
            if state == "blocked":
                result.update(stored=False, linked=False, revoke_pending=True, can_forget=True)
            raw = line(QR) + line(result)
            wire = Wire([line(cmd)], [raw[:18], raw[18:-6], raw[-6:]])
            self.assertEqual(wire.run(self), 0)
            self.assertEqual(wire.output, raw)
            wire.peer.sendall.assert_called_once_with(line(cmd))
            result.pop("protocol")
            self.accepted({"op": "status"}, result)
            self.accepted({"op": "pause"}, result)

    def test_never_accept_unrequested_or_missing_renewal(self):
        new = PAIRED | {"renewal": {"state": "ready", "access_expires": "2027-01-01"}}
        for keep, result in (("session", new), ("access", new), ("renew", PAIRED)):
            self.rejected(Wire([line(LINK | {"keep": keep})], [line(QR), line(result)]),
                          emitted=line(QR))
        for keep in (None, "renew ", "auto", 1, True, [], {"state": "ready"}):
            self.rejected(Wire([line(LINK | {"keep": keep})], []), before=True)
        self.rejected(Wire([line(LINK | {"keep": "renew", "accepted": False})], []), before=True)

    def test_renewal_never_introduces_an_open_data_channel(self):
        base = {k: v for k, v in PAIRED.items() if k != "protocol"}
        item = {"state": "ready", "access_expires": "2027-01-01"}
        for malformed in (None, [], 12, True, {}, {"state": "ready"}, {"access_expires": "2027-01-01"},
                          item | {"account": "private"}, item | {"state": "private"},
                          item | {"state": 1}, item | {"state": []}, item | {"access_expires": None},
                          item | {"access_expires": "2027-02-29"}, item | {"access_expires": "20270101"}):
            self.rejected(Wire([line({"op": "status"})], [line(base | {"renewal": malformed})]))
        self.rejected(Wire([line({"op": "status"})], [line(EMPTY | {"renewal": item})]))
        self.rejected(Wire([line({"op": "status"})], [line(base | {"renewal": item, "extra": 1})]))
        self.rejected(Wire([line(FORGET)], [line(base | {"local_only": True, "renewal": item})]))
        duplicate = line(base | {"renewal": item}).replace(b'"state":', b'"state":"blocked","state":')
        self.rejected(Wire([line({"op": "status"})], [duplicate]))

    def test_health_aliases_and_range_survive_mask_and_admin_wire(self):
        day = datetime.now(admin.VN).date()
        for labels in [*projection._FIELDS.values(), shape._SLEEP]:
            for label in labels:
                admin._masked(re.sub("[0-9]", "0", label) + ": 00")
        for metric, titles in projection._HEADERS.items():
            if metric in ("sports", "training_schedule"):
                continue
            for title in titles:
                source = (f"{title} — {day} to {day} (12 records)\n"
                          "Avg HR: 62 bpm\nMin HR: 48 bpm\nAverage Heart Rate: 62\n"
                          "HR Zone 2: 22 unknown\nLevel: Moderate\nHRV/SDNN: 30 ms")
                rows = shape.mask(metric, day, source)
                self.assertEqual(rows, [title + " — 0000-00-00 to 0000-00-00 (00 records)",
                                        "avg hr: 00 bpm", "min hr: 00 bpm", "average heart rate: 00",
                                        "hr zone 0: 00 chữ", "level: moderate", "hrv/sdnn: 00 ms"])
                self.accepted(shape_command(metric), {"ok": True, "mask": rows})

    def test_shape_failures_from_real_broker_are_exclusive_to_shape(self):
        for reason in ("unsupported", "no_data", "format", "error"):
            with self.subTest(reason=reason):
                command = shape_command("sleep")
                service = broker.Service(Budget(None))

                async def simulated_read(metrics, day, *, masked, reasons, **_):
                    self.assertTrue(masked)
                    self.assertEqual(metrics, ["sleep"])
                    reasons["sleep"] = reason
                    return {}

                service.account = SimpleNamespace(
                    ready=lambda: True, exposed=[] if reason == "unsupported" else ["sleep"],
                    read=simulated_read, unauthorized=False)
                # Uncontended lock and synchronous fake. No event loop or socket pair.
                call = service._inspect_shape(command)
                try:
                    with self.assertRaises(StopIteration) as returned:
                        call.send(None)
                finally:
                    call.close()
                reply = returned.exception.value
                self.assertEqual(reply, {"ok": False, "error": reason})
                self.accepted(command, reply)
                self.accepted({"op": "status"}, service.status())
                self.accepted({"op": "history"}, {"ok": True, "history": service.journal.history()})
                self.rejected(Wire([line({"op": "pause"})], [line(reply)]))

    def test_qr_once_then_one_terminal_fragmented_io(self):
        for shard in ("us", "cn", "eu"):
            command = line(LINK | {"region": shard})
            qr = line(QR | {"url": QR["url"].replace("mcpus", "mcp" + shard)})
            terminal = line(PAIRED | {"account": {"region": shard, "since": 1700000000}})
            wire = Wire([command[:3], command[3:]], [qr[:1], qr[1:] + terminal[:5], terminal[5:]], pid=4)
            self.assertEqual(wire.run(self), 0)
            self.assertTrue(wire.output == qr + terminal)
            wire.peer.sendall.assert_called_once_with(command)
        wire = Wire([line(LINK)], [line(QR), line(ERR)])
        self.assertEqual(wire.run(self), 0)
        self.assertTrue(wire.output == line(QR) + line(ERR))

    def test_never_forward_malformed_or_unapproved_input(self):
        commands = [{"op": "ask"}, {"op": "pair"}, {"op": "region", "host": "invalid"},
                    {"op": "resume", "accept_shared_uid": 1}, {"op": "status", "day": None},
                    LINK | {"accepted": 1}, LINK | {"region": "de"}, LINK | {"zone": "UTC"},
                    LINK | {"keep": "refresh"}, FORGET | {"statement": "ok"}, FORGET | {"accepted": False},
                    shape_command("querySleepOverview"), shape_command() | {"accepted": 1},
                    shape_command() | {"day": "2000-12-99"},
                    shape_command() | {"day": (datetime.now(admin.VN).date() - timedelta(days=7)).isoformat()}]
        for raw in [line(c) for c in commands] + [
            b'{"op":"status","op":"region"}\n', b'{"op":"status"}\n ', b'{"op":"status"}\r \n',
            b'{"op":"\xff"}\n', b'{"op":NaN}\n', b'{"op":"\\ud800"}\n', b'[]\n',
            b'\n', b'{"op":"status"}\n\n', b' ' * 2048 + line({"op": "status"})]:
            self.rejected(Wire([raw], [line(REGION)]), before=True)

    def test_line_limits_and_malformed_response(self):
        cmd = line({"op": "region"})
        full_cmd = cmd.rjust(2048, b" ")
        full_reply = line(REGION).rjust(65536, b" ")
        wire = Wire([full_cmd], [full_reply])
        self.assertEqual(wire.run(self), 0)
        self.assertEqual(wire.output, line(REGION))
        wire.peer.sendall.assert_called_once_with(cmd)
        for reply in ([], [b"\xff\n"], [b'{"ok":true,"region":"us","region":"us"}\n'],
                      [line(REGION), b"!"], [line(REGION) * 2], [b" " + full_reply],
                      [line(REGION)[:-1]], [b" " * 65536], [line(REGION), line(QR)]):
            self.rejected(Wire([cmd], reply))

    def test_ssh_eof_extra_input_or_timeout_closes_peer(self):
        for inputs in ([b""], [b"{", b""], [line(LINK), b""], [line(LINK), b"!"]):
            self.rejected(Wire(inputs, []), before=True)
        self.rejected(Wire([line(LINK)], [], timeout=True))
        # Cancellation wins even if the final response is readable concurrently.
        wire = Wire([line(LINK)], [line(QR), line(PAIRED)], cancel_at=1)
        self.rejected(wire)
        self.assertEqual(wire.received, 1)
        wire = Wire([line(LINK)], [line(QR), b"{", b"}\n"], cancel_at=2)
        self.rejected(wire, emitted=line(QR))
        self.assertEqual(wire.received, 2)
        wire = Wire([line(LINK)], [line(QR), line(PAIRED)], cancel_at=3)
        self.rejected(wire, emitted=line(QR))

    def test_reject_invalid_or_repeated_qr_and_extra_stdout(self):
        for url in ("https://mcpeu.coros.com/cli/login", "https://mcpus.coros.com.invalid/cli",
                    "https://mcpus.coros.com@bad.invalid/", "http://mcpus.coros.com/x",
                    "https://mcpus.coros.com//other", QR["url"] + "#fragment", QR["url"] + "\n"):
            self.rejected(Wire([line(LINK)], [line(QR | {"url": url}), line(PAIRED)]))
        self.rejected(Wire([line(LINK)], [line(PAIRED)]))
        self.rejected(Wire([line({"op": "status"})], [line(QR), line(EMPTY)]))
        self.rejected(Wire([line(LINK)], [line(QR) * 2]), emitted=line(QR))
        self.rejected(Wire([line(LINK)], [line(QR)]), emitted=line(QR))

    def test_closed_output_shapes_drop_untrusted_content(self):
        for cmd, data in [
            ({"op": "status"}, EMPTY | {"token": "synthetic"}),
            ({"op": "status"}, EMPTY | {"enabled": 1}),
            ({"op": "status"}, EMPTY | {"account": {"region": "eu", "since": True}}),
            ({"op": "status"}, EMPTY | {"metrics": ["unapproved"]}),
            ({"op": "region"}, REGION | {"region": "unknown"}),
            ({"op": "history"}, {"ok": True, "history": [ITEM | {"note": "synthetic"}]}),
            ({"op": "history"}, {"ok": True, "history": [ITEM] * 51}),
            ({"op": "status"}, {"ok": False, "error": "synthetic"}),
            ({"op": "status"}, ERR | {"message": "synthetic"}),
            (shape_command(), {"ok": True, "mask": ["sleep score: 84"]}),
            (shape_command(), {"ok": True, "mask": ["private text"]}),
            (shape_command(), {"ok": True, "mask": ["john smith: 00"]}),
            (shape_command(), {"ok": True, "mask": ["hr_account: 00 bpm"]}),
            (shape_command(), {"ok": True, "mask": ["avg hr: 00 unknown"]}),
            (shape_command(), {"ok": True, "mask": ["avg hr: 19 bpm"]}),
            (shape_command(), {"ok": True, "mask": ["avg hr: 00 bpm\n"]}),
            (shape_command(), {"ok": True, "mask": ["Heart Rate — 0000-00-00 to 2000-01-01 (0 records)"]}),
            (shape_command(), {"ok": True, "mask": ["Heart Rate — 0000-00-00 to 0000-00-00 (0 john)"]}),
            (shape_command(), {"ok": True, "mask": ["Sport Records — 0000-00-00 to 0000-00-00 (0 samples)"]}),
            (shape_command(), {"ok": True, "mask": ["scheduled workouts: 00 bpm"]}),
            (shape_command(), {"ok": True, "mask": ["chữ"] * 13}),
        ]:
            self.rejected(Wire([line(cmd)], [line(data)]))

    def test_uid_and_path_policy_before_any_send(self):
        request = line({"op": "region"})
        self.rejected(Wire([request], [], uid=0), before=True)
        for path in (admin.SOCK, *admin.SOCK.parents):
            for field, value in (("st_mode", stat.S_IFLNK | 0o700), ("st_uid", 9001), ("st_mode", stat.S_IFDIR | 0o777)):
                wire = Wire([request], [line(REGION)])
                setattr(wire.fs[path], field, value)
                self.rejected(wire, before=True)
        for path in (admin.SOCK, admin.SOCK.parent):
            wire = Wire([request], [line(REGION)])
            wire.fs[path].st_gid = 10003
            self.rejected(wire, before=True)
        wire = Wire([request], [line(REGION)])
        wire.fs[admin.SOCK].st_nlink = 2
        self.rejected(wire, before=True)
        wire = Wire([request], [line(REGION)])
        wire.peer.connect.side_effect = lambda _: setattr(wire.fs[admin.SOCK], "st_ino", 100)
        self.rejected(wire, before=True)
