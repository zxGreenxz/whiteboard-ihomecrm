"""Offline admission tests. Linux smoke uses the real 1.1.1 native flow and connector."""
import asyncio
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

from mobile import pairing_app as pair


ORIGIN = "https://private.invalid"
RELAY = "https://relay.invalid/push"
TOKEN = "fixture-access"
AUTH = (b"authorization", b"Bearer fixture-access")


def scope(**overrides):
    values = dict(scheme="https", path=pair.PAIR, raw_path=pair.PAIR.encode(),
                  headers=[(b"host", b"private.invalid"), AUTH], method="GET")
    return {**values, **overrides}


def fixture(**changes):
    fields = dict(user_id="owner", provider="nous", issuer="https://id.invalid",
                  org_id="one", access_token=TOKEN, expires_at=int(time.time()) + 120)
    return NS(**{**fields, **changes})


class Admission(unittest.TestCase):
    def refuse(self, status, **values):
        with self.assertRaises(pair._Reject) as error:
            pair._headers(scope(**values), ORIGIN)
        self.assertEqual(error.exception.status, status)

    def test_url_pins_are_unambiguous(self):
        self.assertEqual(pair._https(RELAY), "relay.invalid")
        self.assertEqual(pair._https(ORIGIN, origin=True), "private.invalid")
        for url in ("http://relay.invalid", "https://user@relay.invalid", "https://RELAY.invalid",
                    "https://a..invalid", "https://bad-.invalid", "https://-bad.invalid", "https://localhost",
                    "https://127.0.0.1", "https://[::1]", "https://relay.invalid:443", RELAY + "/",
                    RELAY + "/.", RELAY + "/../send", RELAY + "//api", RELAY + "/%2e", RELAY + "?k",
                    RELAY + "#z", RELAY + "\\path", RELAY + "\n", "https://" + ("a" * 64) + ".invalid"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                pair._https(url)
        with self.assertRaises(ValueError):
            pair._https(RELAY, origin=True)

    def test_profile_and_surface(self):
        self.assertEqual(pair._headers(scope(query_string=b"profile=owner"), ORIGIN), TOKEN)
        self.assertEqual(pair._headers(scope(method="DELETE"), ORIGIN), TOKEN)
        for query in (b"profile=default", b"profile=OWNER", b"profile=own%65r", b"profile=",
                      b"profile=owner&profile=owner", b"user=owner", b"token=client"):
            self.refuse(403, query_string=query)
        for path in ("/setup", "/", "/docs", "/openapi.json", "/api/terminal", "/api/history",
                     "/api/cron", "/api/plugins/hermes-mobile-push/install", "/api/plugins/install",
                     "/api/plugins/hermes-mobile-device-access/install", pair.PAIR + "/"):
            self.refuse(404, path=path)
        self.refuse(404, raw_path=pair.PAIR.replace("pair", "%70air").encode())
        self.refuse(404, root_path="/other")
        self.refuse(405, method="OPTIONS")
        self.refuse(405, method="PUT")
        self.refuse(403, scheme="http")

    def test_no_ambient_session_or_cross_origin(self):
        clean = scope()["headers"]
        self.refuse(401, headers=[clean[0], (b"x-owner", b"yes")])
        self.refuse(401, headers=[clean[0], (b"authorization", b"Basic fixture")])
        self.refuse(400, headers=clean + [(b"Authorization", b"Bearer ambiguous")])
        self.refuse(403, headers=[(b"host", b"other.invalid"), AUTH])
        for header in ((b"cookie", b"fixture=1"), (b"origin", b"null"), (b"origin", b"https://other.invalid"),
                       (b"x-hermes-session-token", b"fixture"), (b"sec-fetch-site", b"cross-site"),
                       (b"sec-fetch-site", b"same-site"), (b"content-encoding", b"gzip")):
            self.refuse(403, headers=clean + [header])
        accepted = clean + [(b"origin", ORIGIN.encode()), (b"sec-fetch-site", b"same-origin")]
        self.assertEqual(pair._headers(scope(headers=accepted), ORIGIN), TOKEN)

    def test_json_only(self):
        headers = scope()["headers"]
        self.refuse(415, method="POST")
        for value in (b"text/plain", b"application/x-www-form-urlencoded", b"application/json;charset=utf-16"):
            self.refuse(415, method="POST", headers=headers + [(b"content-type", value)])
        good = headers + [(b"content-type", b"application/json; charset=UTF-8")]
        self.assertEqual(pair._headers(scope(method="POST", headers=good), ORIGIN), TOKEN)

    def test_body_is_bounded_and_not_ambiguous(self):
        def read(raw, method="POST"):
            async def stream():
                yield raw[:3]
                yield raw[3:]
            return asyncio.run(pair._body(NS(method=method, stream=stream), RELAY))

        valid = json.dumps(dict(relay_url=RELAY, install_key="a" * 32)).encode()
        self.assertEqual(read(valid), valid)
        self.assertIsNone(read(b"", "GET"))
        for raw in (b"", b"[]", b"{}", b"\xff", b'{"relay_url":"https://other.invalid"}',
                    valid.replace(b"push", b"push/"), valid.replace(b"push", b"push?other"),
                    valid.replace(b"a" * 32, b"a" * 31), valid.replace(b"a" * 32, b"!" * 32),
                    valid[:-1] + b',"install_key":null}', valid[:-1] + b',"profile":"owner"}'):
            with self.assertRaises(pair._Reject) as exc:
                read(raw)
            self.assertEqual(exc.exception.status, 400)
        with self.assertRaises(pair._Reject) as exc:
            read(b" " * 4097)
        self.assertEqual(exc.exception.status, 413)
        for method in ("GET", "DELETE"):
            with self.assertRaises(pair._Reject):
                read(valid, method)

    def test_principal_requires_stable_nous_subject(self):
        owner = pair.principal_pin(fixture())
        self.assertEqual(owner, pair.principal_pin(fixture(access_token="rotated")))
        for fields in (dict(user_id="guest"), dict(org_id="other"), dict(issuer="https://other.invalid")):
            self.assertNotEqual(owner, pair.principal_pin(fixture(**fields)))
        for fields in (dict(user_id=""), dict(provider="basic"), dict(issuer=""), dict(user_id="owner\n"),
                       dict(org_id=None)):
            with self.assertRaises(ValueError):
                pair.principal_pin(fixture(**fields))

    def test_requires_live_hermes_native_grant_even_after_provider_io(self):
        owner = fixture()
        pin = pair.principal_pin(owner)
        live = Mock(return_value=True)
        verifier = Mock(return_value=owner)
        upstream = NS(applies=Mock(return_value=True), token_works_alone=live)
        fake = {"hermes_cli": NS(webapp_sign_in=upstream),
                "hermes_cli.dashboard_auth.base": NS(Session=NS),
                "hermes_cli.dashboard_auth.middleware": NS(verify_bearer=verifier)}
        request = NS(state=NS(user="owner", session=owner))
        with patch.dict(sys.modules, fake):
            pair._authorize(request, TOKEN, pin)
            verifier.assert_called_once_with(request, TOKEN)
            for session, code in ((fixture(user_id="guest"), 403), (fixture(provider="basic"), 403),
                                  (fixture(access_token="other"), 401), (fixture(expires_at=1), 401), (None, 401)):
                verifier.return_value = session
                with self.assertRaises(pair._Reject) as exc:
                    pair._authorize(request, TOKEN, pin)
                self.assertEqual(exc.exception.status, code)
            verifier.return_value = owner
            live.side_effect = [True, False]
            with self.assertRaises(pair._Reject):
                pair._authorize(request, TOKEN, pin)
            verifier.reset_mock()
            live.side_effect = [False]
            with self.assertRaises(pair._Reject):
                pair._authorize(request, TOKEN, pin)
            verifier.assert_not_called()

    def test_no_legacy_installs_or_environment_fallback(self):
        with tempfile.TemporaryDirectory() as work:
            user = Path(work).resolve()
            root = user / ".hermes"
            home = root / "profiles" / "owner"
            home.mkdir(parents=True)
            config = home / "config.yaml"
            config.write_text(json.dumps(pair._CONFIG), encoding="ascii")
            constants = NS(get_default_hermes_root=lambda: root, get_hermes_home=lambda: home,
                           profile_name_for_home=lambda value: "owner")
            env = dict(HERMES_HOME=str(home), HERMES_DISABLE_LAZY_INSTALLS="1")
            with (patch.dict(sys.modules, {"hermes_constants": constants}),
                  patch.dict(os.environ, env, clear=True), patch.object(Path, "home", return_value=user),
                  patch.object(pair, "_private")):
                pair._check_home(home)
                for key in ("HERMES_MOBILE_PUSH_RELAY_URL", "HERMES_MOBILE_PUSH_INSTALL_KEY",
                            "HERMES_MANAGED_DIR", "HERMES_DISABLE_LAZY_INSTALLS", "HERMES_HOME"):
                    with patch.dict(os.environ, {key: "fixture"}), self.assertRaises(ValueError):
                        pair._check_home(home)
                for base in (root, home):
                    for legacy in ("hermes-mobile-push", "hermes-mobile-device-access"):
                        plugin = base / "plugins" / legacy
                        plugin.mkdir(parents=True)
                        with self.assertRaises(ValueError):
                            pair._check_home(home)
                        plugin.rmdir()
                        plugin.parent.rmdir()
                for raw in ('{"security":{"allow_lazy_installs":true},"plugins":{"enabled":[]}}',
                            '{"security":{"allow_lazy_installs":0},"plugins":{"enabled":[]}}',
                            '{"security":{"allow_lazy_installs":false},"plugins":{"enabled":["test"]}}'):
                    config.write_text(raw, encoding="ascii")
                    with self.assertRaises(ValueError):
                        pair._check_home(home)

    def test_no_link_or_public_file(self):
        mock_file = Mock()
        mock_file.resolve.return_value = mock_file
        ok = dict(st_mode=stat.S_IFREG | 0o600, st_uid=10003, st_size=18, st_nlink=1)
        with patch.object(os, "geteuid", return_value=10003, create=True):
            mock_file.lstat.return_value = NS(**ok)
            pair._private(mock_file)
            for change in (dict(st_mode=stat.S_IFREG | 0o644), dict(st_mode=stat.S_IFLNK | 0o600),
                           dict(st_uid=10004), dict(st_size=4097), dict(st_nlink=2)):
                mock_file.lstat.return_value = NS(**{**ok, **change})
                with self.assertRaises(ValueError):
                    pair._private(mock_file)
        if os.name != "posix":
            return
        with tempfile.TemporaryDirectory() as work:
            base = Path(work).resolve()
            path = base / "fixture"
            path.write_bytes(b"fixture")
            path.chmod(0o600)
            pair._private(path)
            path.chmod(0o644)
            with self.assertRaises(ValueError):
                pair._private(path)
            path.chmod(0o600)
            alias = base / "alias"
            alias.symlink_to(path)
            with self.assertRaises(ValueError):
                pair._private(alias)
            alias.unlink()
            os.link(path, alias)
            with self.assertRaises(ValueError):
                pair._private(path)


if __name__ == "__main__":
    unittest.main()
