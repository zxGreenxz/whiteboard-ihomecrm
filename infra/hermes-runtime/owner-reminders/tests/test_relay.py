"""Offline transport contract. Every installation, credential and response is synthetic."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from mobile import relay


URL = "https://notify.example.invalid/mobile/v1"
KEY = "synthetic-test-key-" * 3
INSTALL = hashlib.sha256(KEY.encode()).hexdigest()
PREVIEW = b"x" * 32
REQUEST = "1" * 64
USER_AGENT = "hermes-mobile-app-connector/2.0.4"


class Response(io.BytesIO):
    def __init__(self, body=b'{"status":"sent","sent":2}', status=200, url=URL + "/notify"):
        super().__init__(body)
        self.status = status
        self.url = url

    def geturl(self):
        return self.url


class RelayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / ".hermes"
        self.home = self.root / "profiles" / "owner"
        self.pin = self.home / "plugins" / "ihome-owner-reminders" / "relay.json"
        self.pair_file = self.home / "plugin-data" / "hermes-mobile-push" / "pairing.json"
        self.key_file = self.root / "plugin-data" / "hermes-mobile-push" / "preview_key"
        self.policy = {"version": 1, "relay_url": URL, "install_id": INSTALL}
        self.stored = {"relay_url": URL, "install_key": KEY}
        self.write(self.pin, self.policy)
        self.write(self.pair_file, self.stored)
        self.lock_file = self.pair_file.with_name(self.pair_file.name + ".lock")
        self.write(self.lock_file, b"")
        self.write(self.key_file, base64.b64encode(PREVIEW))
        self.enterContext(patch.dict(os.environ, {"HERMES_HOME": str(self.home)}, clear=True))
        self.sockets = self.enterContext(patch("socket.create_connection", side_effect=AssertionError))
        self.dns = self.enterContext(patch("socket.getaddrinfo", side_effect=AssertionError))
        self.pair = Mock(RELAY_URL_ENV="HERMES_MOBILE_PUSH_RELAY_URL", INSTALL_KEY_ENV="HERMES_MOBILE_PUSH_INSTALL_KEY")
        self.pair.active_home.return_value = self.home
        self.pair.read_secret.return_value = ""
        self.pair.read_stored_pairing.side_effect = self.read_pair
        self.pair.install_key_valid.side_effect = lambda key: len(key) >= 32
        self.pair.install_id_for_key.side_effect = lambda key: hashlib.sha256(key.encode()).hexdigest()
        self.pair.relay_url_problem.return_value = None
        self.pair.open_relay_request.side_effect = lambda *a, **kw: Response()
        self.privacy = Mock()
        self.privacy.load_key.return_value = PREVIEW
        self.privacy.protect.side_effect = self.protect
        self.enterContext(patch.object(relay, "_modules", return_value=(self.pair, self.privacy)))
        self.client = relay.Relay(self.home)
        self.binding = hashlib.sha256(json.dumps([URL, INSTALL], separators=(",", ":")).encode()).hexdigest()
        self.allow = Mock(return_value=True)

    def tearDown(self):
        self.sockets.assert_not_called()
        self.dns.assert_not_called()

    @staticmethod
    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        path.chmod(0o600)

    def read_pair(self, *, home, strict):
        self.assertEqual(home, self.home)
        self.assertIs(strict, True)
        return json.loads(self.pair_file.read_bytes())

    @staticmethod
    def protect(payload, key):
        return {"title": "Hermes Agent", "body": "New activity. Open Hermes Agent to view.", "kind": "delivery",
                "thread_id": "e"*64, "hermes": {"session_id": payload["hermes"]["session_id"],
                "event_id": "a"*64, "sealed": {"v": 1, "data": base64.b64encode(b"z"*48).decode()}}}

    def send(self, request=REQUEST, binding=None):
        return self.client.send(request, self.binding if binding is None else binding, self.allow)

    def refused(self):
        with self.assertRaisesRegex(ValueError, "^invalid_relay$"):
            self.client.binding()
        self.assertEqual(self.send(), "not_attempted")
        self.allow.assert_not_called()
        self.pair.open_relay_request.assert_not_called()

    def test_pin_and_real_call_shape(self):
        self.assertEqual(self.client.binding(), self.binding)
        self.pair.read_stored_pairing.assert_called_once_with(home=self.home, strict=True)
        self.privacy.load_key.assert_called_once_with(home=self.home, create=False)
        order = []
        self.allow.side_effect = lambda: order.append("authorized") or True
        self.pair.open_relay_request.side_effect = lambda *a, **kw: order.append("post") or Response()
        self.assertEqual(self.send(), "relay_accepted")
        self.assertEqual(order, ["authorized", "post"])
        self.assertEqual(self.pair.open_relay_request.call_count, 1)
        args, kwargs = self.pair.open_relay_request.call_args
        self.assertEqual(kwargs, {"timeout": 15})
        req, = args
        self.assertEqual((req.full_url, req.get_method()), (URL + "/notify", "POST"))
        self.assertEqual(req.get_header("User-agent"), USER_AGENT)
        self.assertEqual(req.get_header("Content-type"), "application/json")
        self.assertEqual(req.get_header("Authorization"), "Bearer " + KEY)
        for forbidden in (KEY, INSTALL, REQUEST, self.binding, "CN-", "việc riêng"):
            self.assertNotIn(forbidden, req.data.decode())
        payload, key = self.privacy.protect.call_args.args
        self.assertEqual(key, KEY)
        self.assertEqual(payload["body"], "Có việc riêng đến hạn. Mở Hermes để xem.")
        self.assertEqual(payload["kind"], "delivery")
        self.assertRegex(payload["thread_id"], "^[a-f0-9]{64}$")
        self.assertNotIn(REQUEST, str(payload))
        self.assertEqual(payload["hermes"], {"session_id": payload["thread_id"], "kind": "delivery"})
        self.assertEqual(json.loads(req.data), self.protect(payload, key))

    def test_opaque_ids_are_stable_only_for_one_occurrence(self):
        for value in (REQUEST, REQUEST, "2"*64):
            self.assertEqual(self.send(value), "relay_accepted")
        ids = [c.args[0]["thread_id"] for c in self.privacy.protect.call_args_list]
        self.assertEqual(ids[0], ids[1])
        self.assertNotEqual(ids[1], ids[2])

    def test_missing_or_wrong_enrollment_and_unsafe_url(self):
        self.pin.unlink()
        self.refused()
        for data in (self.policy | {"version": True}, self.policy | {"extra": "x"}, {},
                     self.policy | {"install_id": "0"*64}, self.policy | {"install_id": INSTALL.upper()},
                     b'{"version":1,"version":1}', b"not json", b" " * 4097):
            self.write(self.pin, data)
            self.refused()
        for url in ("http://notify.invalid", "https://x.invalid/../api", "https://a@b.invalid",
                    "https://relay.invalid?key=x", "https://relay.invalid#id", "https://u.invalid\\path",
                    "https://127.0.0.1", "https://relay.invalid:443", "https://relay.invalid/%2fnotify"):
            self.write(self.pin, self.policy | {"relay_url": url})
            self.write(self.pair_file, self.stored | {"relay_url": url})
            self.refused()

    def test_transient_read_failure_does_not_mean_disabled(self):
        for failure in (PermissionError(KEY), BlockingIOError(KEY), OSError(KEY)):
            with patch.object(relay, "_read", side_effect=failure):
                with self.assertRaisesRegex(OSError, "^relay_read_failed$"):
                    self.client.binding()
                self.assertEqual(self.send(), "not_attempted")
        for failure in (FileNotFoundError(KEY), NotADirectoryError(KEY)):
            with patch.object(relay, "_read", side_effect=failure):
                self.refused()
        self.pair.open_relay_request.assert_not_called()

    def test_missing_writer_lock_never_recreated_by_consumer(self):
        self.lock_file.unlink()
        self.refused()
        self.assertFalse(self.lock_file.exists())
        self.pair.open_relay_request.assert_not_called()

    def test_pair_writer_busy_blocks_post_without_retry(self):
        with relay._pair_lock(self.pair_file):
            self.assertEqual(self.send(), "not_attempted")
        self.allow.assert_not_called()
        self.pair.open_relay_request.assert_not_called()
        self.assertEqual(self.send(), "relay_accepted")

    def test_pairing_must_match_and_be_complete(self):
        for value in (self.stored | {"extra": 2}, self.stored | {"relay_url": URL + "-other"},
                      self.stored | {"install_key": KEY+"changed"}, {"relay_url": URL},
                      self.stored | {"install_key": "short"}, [], b'{"install_key":"test"}'):
            self.write(self.pair_file, value)
            self.refused()
        self.pair_file.unlink()
        self.refused()

    def test_preview_key_is_required_and_never_generated(self):
        for key in (b"corrupt", base64.b64encode(b"x"*31), base64.b64encode(b"y"*32)):
            self.write(self.key_file, key)
            self.refused()
        self.key_file.unlink()
        self.refused()
        self.assertFalse(self.key_file.exists())
        self.assertTrue(all(c.kwargs["create"] is False for c in self.privacy.load_key.call_args_list))

    def test_wrong_home_or_any_operator_override(self):
        self.pair.active_home.return_value = self.root
        self.refused()
        self.pair.active_home.return_value = self.home
        for name in (self.pair.RELAY_URL_ENV, self.pair.INSTALL_KEY_ENV, "HERMES_MANAGED_DIR",
                     "HERMES_ENV_PATH", "HERMES_CONFIG_PATH", "HERMES_HOME"):
            with patch.dict(os.environ, {name: "other"}):
                self.refused()
        self.pair.read_secret.return_value = KEY
        self.refused()
        self.pair.read_secret.return_value = ""
        config = self.home / "config.yaml"
        self.write(config, {"plugins": {"enabled": []}})
        self.assertEqual(self.client.binding(), self.binding)
        for value in ({"platforms": {"push": {"relay_url": URL}}},
                      {"gateway": {"platforms": {"push": {"extra": {"install_key": KEY}}}}},
                      b'{"bad":', [], b'{"platforms":{},"platforms":{}}'):
            self.write(config, value)
            self.refused()

    def test_regular_files_only(self):
        for path in (self.pin, self.pair_file, self.key_file):
            link = path.with_suffix(".extra")
            try:
                os.link(path, link)
            except OSError:
                self.skipTest("hardlinks unavailable")
            self.refused()
            link.unlink()
            if os.name == "posix":
                path.chmod(0o640)
                self.refused()
                path.chmod(0o600)
                path.replace(link)
                path.symlink_to(link)
                self.refused()
                path.unlink()
                link.replace(path)

    def test_wrong_claim_and_revoked_permit(self):
        for request, binding in ((REQUEST, "f"*64), ("x", self.binding), (REQUEST, ""), ("", self.binding)):
            self.assertEqual(self.send(request, binding), "not_attempted")
        self.allow.assert_not_called()
        for value in (False, None, 1, "yes"):
            self.allow.return_value = value
            self.assertEqual(self.send(), "not_attempted")
        self.allow.side_effect = OSError(KEY)
        self.assertEqual(self.send(), "not_attempted")
        self.pair.open_relay_request.assert_not_called()

    def test_pairing_or_key_changed_during_sealing(self):
        def changed(payload, key):
            self.write(self.pair_file, self.stored | {"relay_url": URL + "-other"})
            return self.protect(payload, key)
        self.privacy.protect.side_effect = changed
        self.assertEqual(self.send(), "not_attempted")
        self.write(self.pair_file, self.stored)
        def rotated(payload, key):
            self.write(self.key_file, base64.b64encode(b"y"*32))
            self.privacy.load_key.return_value = b"y"*32
            return self.protect(payload, key)
        self.privacy.protect.side_effect = rotated
        self.assertEqual(self.send(), "not_attempted")
        self.allow.assert_not_called()
        self.pair.open_relay_request.assert_not_called()

    def test_no_generic_or_plaintext_fallback(self):
        for scenario in ("event_id", "sealed", "bad_version", "plaintext", "extra", "opaque"):
            def broken(payload, key):
                result = self.protect(payload, key)
                if scenario in ("event_id", "sealed"):
                    del result["hermes"][scenario]
                elif scenario == "bad_version":
                    result["hermes"]["sealed"]["v"] = True
                elif scenario == "plaintext":
                    result["body"] = payload["body"]
                elif scenario == "extra":
                    result["hermes"]["unexpected"] = KEY
                else:
                    result["hermes"]["session_id"] = REQUEST
                return result
            self.privacy.protect.side_effect = broken
            self.assertEqual(self.send(), "not_attempted")
        self.allow.assert_not_called()
        self.pair.open_relay_request.assert_not_called()

    def test_explicit_responses_and_malformed_responses(self):
        cases = [(Response(status=404), "no_device"), (Response(b'{"sent":1}'), "relay_accepted"),
                 (Response(b'{"sent":0}'), "suppressed"), (Response(b'{"status":"sent","sent":0}'), "suppressed")]
        for status in ("muted", "filtered", "skipped"):
            cases.append((Response(json.dumps({"status": status}).encode()), "suppressed"))
        for status in (401, 403):
            cases.append((Response(status=status), "relay_refused"))
            cases.append((Response(status=status, url=URL+"/other"), "unknown"))
        for status in (201, 204, 301, 400, 408, 429, 500, 503):
            cases.append((Response(status=status), "unknown"))
        for raw in (b'', b'{}', b'[]', b'{"status":"sent"}', b'{"sent":true}', b'{"sent":"2"}',
                    b'{"sent":0.5}', b'{"sent":-1}', b'{"sent":null}', b'{"sent":2,"sent":0}',
                    b'{"sent":1,"status":"muted"}', b'{"sent":0,"status":"failed"}',
                    b'{"sent":1,"error":"bad"}', b'x'*8200, b'\xff'):
            cases.append((Response(raw), "unknown"))
        cases.append((Response(url=URL+"/other"), "unknown"))
        for response, expected in cases:
            self.pair.open_relay_request.side_effect = [response]
            self.assertEqual(self.send(), expected)
            self.assertTrue(response.closed)
        self.assertEqual(self.pair.open_relay_request.call_count, len(cases))

    def test_preconnect_is_distinct_from_indeterminate_delivery(self):
        for exc, expected in ((socket.gaierror(), "unavailable"), (URLError(socket.gaierror()), "unavailable"),
                              (ConnectionRefusedError(), "unavailable"),
                              (URLError(ConnectionRefusedError()), "unavailable"),
                              (ConnectionResetError(), "unknown"), (TimeoutError(), "unknown"),
                              (URLError(TimeoutError()), "unknown"), (URLError("refused"), "unknown"),
                              (HTTPError(URL+"/notify", 404, KEY, {}, io.BytesIO()), "no_device"),
                              (HTTPError(URL+"/notify", 401, KEY, {}, io.BytesIO()), "relay_refused"),
                              (HTTPError(URL+"/notify", 403, KEY, {}, io.BytesIO()), "relay_refused"),
                              (HTTPError(URL+"/other", 403, KEY, {}, io.BytesIO()), "unknown"),
                              (HTTPError(URL, 502, KEY, {}, io.BytesIO()), "unknown")):
            self.pair.open_relay_request.reset_mock()
            self.pair.open_relay_request.side_effect = exc
            self.assertEqual(self.send(), expected)
            self.pair.open_relay_request.assert_called_once()
        response = Response()
        response.read = Mock(side_effect=ConnectionRefusedError())
        self.pair.open_relay_request.side_effect = [response]
        self.assertEqual(self.send(), "unknown")
        def redirected(req, **kw):
            req.redirect_dict = {"elsewhere": 1}
            raise URLError(socket.gaierror())
        self.pair.open_relay_request.side_effect = redirected
        self.assertEqual(self.send(), "unknown")

    def test_unpinned_code_never_runs(self):
        script = self.home / "pairing.py"
        self.write(script, b"raise AssertionError('executed unverified source')")
        with self.assertRaises(ValueError):
            relay._module(script, "pairing")
