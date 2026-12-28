"""Synthetic OAuth issuer only. No account, local server or credential files."""
import asyncio
import json
import socket
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs

from fake_coros import FakeCoros
from ownerhealth.coros import Owner, Stop, grant_info, http, silence
from test_link import day, show


class Rotation(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        silence()
        self.origin = "https://mcpus.coros.com"
        self.fake = FakeCoros(separate_revoke=True)
        self.saved = []
        self.posts = 0
        self.route = None

    def fresh(self):
        return Owner(self.origin, transport=self.fake.transport)

    async def linked(self, renewable=True):
        owner = self.fresh()
        sleep = asyncio.sleep

        async def skip_poll(delay, *args, **kwargs):
            return await sleep(0 if delay == 1 else delay, *args, **kwargs)

        # Never patch global asyncio.sleep: a lazily imported transport might
        # otherwise retain the fake sleep function for unrelated tests.
        local = SimpleNamespace(**(vars(asyncio) | {"sleep": skip_poll}))
        with patch("ownerhealth.coros.asyncio", local):
            await owner.link(show, accepted=True, renewable=renewable)
        await owner.catalog()
        return owner

    async def record(self):
        owner = await self.linked()
        record = owner.export()
        owner.forget()
        return record

    def monitored(self):
        async def intercept(req):
            if req.url.path == "/oauth2/revoke":
                self.assertTrue(str(req.url) == self.origin + "/oauth2/revoke")
                return self.fake._reply(req)
            self.posts += 1
            self.assertTrue(str(req.url) == self.origin + "/oauth2/token")
            self.assertEqual(req.method, "POST")
            self.assertNotIn("authorization", req.headers)
            self.assertNotIn("cookie", req.headers)
            form = parse_qs(req.content.decode("ascii"), strict_parsing=True, keep_blank_values=True)
            self.assertTrue(form == {"grant_type": ["refresh_token"], "resource": [self.origin + "/mcp"],
                                     "client_id": [self.fake._registration["client_id"]],
                                     "refresh_token": [self.fake._refresh]})
            if self.route:
                return self.route(req)
            return self.fake._reply(req)

        return Owner(self.origin, transport=lambda: http.MockTransport(intercept))

    async def test_link_sdk_access_only_restart_and_revoke(self):
        owner = await self.linked()
        self.assertEqual(self.fake._registration["grant_types"], ["authorization_code", "refresh_token"])
        self.assertEqual(set(self.fake._registration["scope"].split()), {"openid", "mcp.tools", "offline_access"})
        self.assertEqual(set(self.fake._scope.split()), set(self.fake._registration["scope"].split()))
        self.assertTrue(self.fake.refresh_alive)
        self.assertIsNone((await owner.auth.get_tokens()).refresh_token)
        record = owner.export()
        data = json.loads(record)
        self.assertTrue(data["refresh_token"] == self.fake._refresh)
        self.assertEqual(grant_info(self.origin, record),
                         (int(data["expires_at"]), int(data["issued_at"]) + 180 * 86400))
        owner.forget()
        restored = self.fresh()
        self.assertTrue(await restored.restore(record))
        self.assertIsNone((await restored.auth.get_tokens()).refresh_token)
        self.assertTrue(json.loads(restored.export()) == data)
        self.assertTrue(await restored.disconnect())
        self.assertFalse(self.fake.alive)
        self.assertEqual((self.fake.refreshes, self.fake.refresh_revokes, self.fake.access_revokes), (0, 1, 1))

    async def test_narrower_authorization_can_renew_without_echoing_offline_access(self):
        for scope in ("openid mcp.tools", "mcp.tools"):
            with self.subTest(scope=scope):
                self.fake = FakeCoros(separate_revoke=True)
                token = self.fake._token

                def short_response(params):
                    data = token(params).json()
                    return http.Response(200, json=data | {"scope": scope}, headers={"Cache-Control": "no-store"})

                with patch.object(self.fake, "_token", side_effect=short_response):
                    owner = await self.linked()
                    record = owner.export()
                    self.assertIsNotNone(grant_info(self.origin, record)[1])
                    self.assertEqual(set(json.loads(record)["scopes"]), set(scope.split()))
                    self.assertIsNone((await owner.auth.get_tokens()).refresh_token)
                    owner.forget()
                    self.saved.clear()
                    self.assertEqual(await self.monitored().rotate_once(record, self.saved.append), "ok")
                    restored = self.fresh()
                    self.assertTrue(await restored.restore(self.saved[0]))
                    self.assertIsNone((await restored.auth.get_tokens()).refresh_token)
                    self.assertTrue(await restored.disconnect())
                    self.assertEqual((self.fake.refreshes, self.fake.access_revokes, self.fake.refresh_revokes),
                                     (1, 1, 1))

    async def test_narrower_refresh_keeps_tools_and_cannot_expand_later(self):
        old = await self.record()
        for scope in ("openid mcp.tools", "mcp.tools"):
            self.route = lambda req: http.Response(200, json=self.fake._reply(req).json() | {"scope": scope})
            self.assertEqual(await self.monitored().rotate_once(old, self.saved.append), "ok")
            old = self.saved[-1]
            self.assertEqual(set(json.loads(old)["scopes"]), set(scope.split()))
            self.assertIsNotNone(grant_info(self.origin, old)[1])
        self.route = lambda req: http.Response(200, json=self.fake._reply(req).json() | {"scope": "mcp.tools openid"})
        with self.assertRaisesRegex(Stop, "^invalid_rotation$"):
            await self.monitored().rotate_once(old, self.saved.append)
        self.assertEqual(json.loads(self.saved[-1])["extra"], {"blocked": True})
        self.assertFalse(self.fake.alive)

    async def test_explicit_only_and_graceful_fallback(self):
        for requested, advertised, issued in ((False, True, True), (True, True, False), (True, False, False)):
            with self.subTest(requested=requested, advertised=advertised):
                self.fake = FakeCoros(offline_access=advertised)
                self.fake.issue_refresh = issued
                obj = await self.linked(renewable=requested)
                self.assertEqual("offline_access" in self.fake._scope.split(), requested and advertised)
                record = obj.export()
                self.assertIsNone(grant_info(self.origin, record)[1])
                self.assertIsNone(json.loads(record)["refresh_token"])
                self.assertIsNone((await obj.auth.get_tokens()).refresh_token)
                with self.assertRaises(Stop):
                    await self.monitored().rotate_once(record, self.saved.append)
                self.assertEqual(self.posts, 0)
                self.assertTrue(await obj.disconnect())
                self.assertEqual(self.fake.revokes, 1)

    async def test_each_ack_independent(self):
        for missing in ("access", "refresh"):
            self.fake = FakeCoros(separate_revoke=True)
            record = await self.record()
            obj = self.fresh()
            obj.stage_revoke(record)
            setattr(self.fake, "deny_" + missing + "_revoke", True)
            self.assertFalse(await obj.disconnect())
            self.assertFalse(await obj.disconnect())
            self.assertEqual(self.fake.revokes, 2)
            self.assertEqual(len(obj.pending_tokens), 1)
            setattr(self.fake, "deny_" + missing + "_revoke", False)
            self.assertTrue(await obj.disconnect(retry=True))
            self.assertEqual(self.fake.revokes, 3)
            self.assertEqual(self.fake.refresh_revokes, 1 + (missing == "refresh"))
            self.assertEqual(self.fake.access_revokes, 1 + (missing == "access"))
            self.assertFalse(self.fake.alive)

    async def test_unauthorized_resource_never_invokes_refresh(self):
        record = await self.record()
        owner = self.fresh()
        await owner.restore(record)
        self.fake.reject_once = True
        count = self.fake.requests.count("POST /oauth2/token")
        with self.assertRaises(Exception):
            await owner.read(["steps"], day(), approved=True, zone_confirmed=True)
        self.assertTrue(owner.unauthorized)
        self.assertEqual(self.fake.requests.count("POST /oauth2/token"), count)
        self.assertEqual((self.fake.refreshes, len(self.fake.calls)), (0, 0))
        self.assertTrue(await owner.disconnect())
        self.assertFalse(self.fake.alive)

    async def test_same_instance_rejects_racing_refresh(self):
        record = await self.record()
        entered, release = asyncio.Event(), asyncio.Event()

        async def pause(req):
            self.posts += 1
            entered.set()
            await release.wait()
            return self.fake._reply(req)

        obj = Owner(self.origin, transport=lambda: http.MockTransport(pause))
        async with asyncio.timeout(5):
            first = asyncio.create_task(obj.rotate_once(record, self.saved.append))
            try:
                await entered.wait()
                with self.assertRaises(Stop):
                    await obj.rotate_once(record, self.saved.append)
            finally:
                release.set()
            self.assertEqual(await first, "ok")
        self.assertEqual((self.posts, self.fake.refreshes, len(self.saved)), (1, 1, 1))

    async def test_one_post_immediate_save_then_restore(self):
        record = await self.record()
        old = json.loads(record)
        before = time.time()
        self.route = lambda req: http.Response(200, json=self.fake._reply(req).json() |
                                               {"id_token": "omit-me", "extra": {"note": "omit-me"}})
        obj = self.monitored()
        self.assertEqual(await obj.rotate_once(record, self.saved.append), "ok")
        self.assertEqual((self.posts, len(self.saved), self.fake.refreshes), (1, 1, 1))
        self.assertFalse("omit-me" in self.saved[0])
        new = json.loads(self.saved[0])
        self.assertTrue(new["access_token"] != old["access_token"] and new["refresh_token"] != old["refresh_token"])
        self.assertTrue(new["issued_at"] >= before)
        self.assertEqual(new["extra"], {})
        self.assertFalse(self.fake.calls)
        self.assertIsNone(await obj.auth.get_tokens())
        with self.assertRaises(Stop):
            await obj.rotate_once(record, self.saved.append)
        self.assertEqual(self.posts, 1)
        restarted = self.fresh()
        self.assertTrue(await restarted.restore(self.saved[0]))
        self.assertIsNone((await restarted.auth.get_tokens()).refresh_token)
        self.assertTrue(await restarted.disconnect())
        self.assertFalse(self.fake.alive)

    async def test_expired_access_and_unchanged_refresh(self):
        old = json.loads(await self.record())
        old["expires_at"] -= 31 * 86400
        old["issued_at"] -= 31 * 86400
        self.fake.rotate_refresh = False

        def no_scope(req):
            data = self.fake._reply(req).json()
            del data["scope"]
            return http.Response(200, json=data)

        self.route = no_scope
        self.assertEqual(await self.monitored().rotate_once(json.dumps(old), self.saved.append), "ok")
        new = json.loads(self.saved[0])
        self.assertTrue(new["refresh_token"] == old["refresh_token"] == self.fake._refresh)
        self.assertNotEqual(new["issued_at"], old["issued_at"])
        self.assertEqual(new["scopes"], old["scopes"])
        self.assertEqual(grant_info(self.origin, self.saved[0])[0], int(new["expires_at"]))

    async def test_invalid_records_no_calls(self):
        linked = await self.linked()
        record = linked.export()
        with self.assertRaises(Stop):
            await linked.rotate_once(record, self.saved.append)
        bad = json.loads(record)
        for key, value in (("token_endpoint", self.origin + "/oauth2/no"), ("issuer", "https://wrong.invalid"),
                           ("revocation_endpoint", self.origin + "/oauth2/token")):
            item = {**bad, "authorization_server": {**bad["authorization_server"], key: value}}
            with self.assertRaises(Stop):
                grant_info(self.origin, json.dumps(item))
            with self.assertRaises(Stop):
                await self.monitored().rotate_once(json.dumps(item), self.saved.append)
        for changes in ({"scopes": ["mcp.tools", "danger"]}, {"resource": self.origin + "/elsewhere"},
                        {"refresh_token": ""}, {"extra": {"id_token": "no"}},
                        {"client": {**bad["client"], "client_secret": "no"}}):
            with self.assertRaises(Stop):
                await self.monitored().rotate_once(json.dumps(bad | changes), self.saved.append)
        overdue = {**bad, "issued_at": bad["issued_at"] - 181 * 86400,
                   "expires_at": bad["expires_at"] - 181 * 86400}
        with self.assertRaises(Stop):
            await self.monitored().rotate_once(json.dumps(overdue), self.saved.append)
        self.assertEqual((self.posts, len(self.saved), self.fake.refreshes), (0, 0, 0))
        self.assertTrue(await linked.disconnect())

    async def test_non_success_never_replays(self):
        record = await self.record()
        for mode, expected in ((http.ConnectError, "not_sent"), (http.ConnectTimeout, "not_sent"),
                               (socket.gaierror, "not_sent"), (ConnectionRefusedError, "not_sent"),
                               (http.WriteTimeout, "uncertain"), (http.ReadError, "uncertain"),
                               (http.ReadTimeout, "uncertain"), (400, "uncertain"), (401, "uncertain"),
                               (429, "uncertain"), (503, "uncertain"), (500, "uncertain"),
                               (307, "uncertain"), (200, "uncertain")):
            with self.subTest(mode=mode):
                self.posts = 0

                def reply(req):
                    if type(mode) is int:
                        return http.Response(mode, headers={"Location": "https://wrong.invalid/path"},
                                             json={"error": "invalid_grant"})
                    if mode in (socket.gaierror, ConnectionRefusedError):
                        raise mode("simulated")
                    raise mode("synthetic", request=req)

                self.route = reply
                self.assertEqual(await self.monitored().rotate_once(record, self.saved.append), expected)
                self.assertEqual((self.posts, len(self.saved), self.fake.revokes), (1, 0, 0))
        self.assertTrue(self.fake.refresh_alive)

    async def test_malformed_json_and_response_lost_are_uncertain(self):
        record = await self.record()
        for body in (b"[]", b"{}", b'{"a":1,"a":1}', b'{"a":NaN}', b"x" * 65537):
            self.route = lambda req: http.Response(200, content=body, headers={"Content-Type": "application/json"})
            self.assertEqual(await self.monitored().rotate_once(record, self.saved.append), "uncertain")

        def lost(req):
            self.fake._reply(req)
            raise http.ReadTimeout("synthetic", request=req)

        self.route = lost
        self.assertEqual(await self.monitored().rotate_once(record, self.saved.append), "uncertain")
        self.assertEqual((self.posts, self.fake.refreshes, self.fake.revokes, len(self.saved)), (6, 1, 0, 0))

    async def test_save_failure_revokes_latest_from_ram(self):
        record = await self.record()
        obj = self.monitored()

        def full(item):
            self.saved.append(item)
            raise OSError("simulated")

        with self.assertRaisesRegex(Stop, "^invalid_rotation$"):
            await obj.rotate_once(record, full)
        self.assertEqual((self.posts, self.fake.refreshes, len(self.saved)), (1, 1, 1))
        self.assertTrue(obj.last_revocation)
        self.assertFalse(self.fake.alive)
        self.assertEqual((self.fake.refresh_revokes, self.fake.access_revokes), (1, 1))

    async def test_semantic_violation_saved_then_revoked_never_followed(self):
        for change in ({"scope": "openid mcp.tools offline_access other"}, {"scope": "openid"},
                       {"scope": "mcp.tools mcp.tools"}, {"scope": ""},
                       {"resource": self.origin + "/different"}, {"token_type": "other"},
                       {"expires_in": 0}, {"issuer": "https://other.invalid"},
                       {"iss": "https://other.invalid"}, {"client_id": "another"},
                       {"token_endpoint": "https://other.invalid/token"},
                       {"revocation_endpoint": "https://other.invalid/revoke"}):
            with self.subTest(field=next(iter(change))):
                self.fake = FakeCoros(separate_revoke=True)
                record = await self.record()
                self.route = lambda req: http.Response(200, json=self.fake._reply(req).json() | change)
                obj = self.monitored()
                saved = []

                def save(new):
                    self.assertTrue(self.fake.refresh_alive and self.fake.access_alive and self.fake.revokes == 0)
                    saved.append(new)

                with self.assertRaisesRegex(Stop, "^invalid_rotation$"):
                    await obj.rotate_once(record, save)
                self.assertTrue(obj.last_revocation)
                self.assertEqual((len(saved), self.fake.refresh_revokes, self.fake.access_revokes), (1, 1, 1))
                self.assertFalse(self.fake.alive)
                self.assertFalse("other.invalid" in saved[0])
                self.assertEqual(json.loads(saved[0])["extra"], {"blocked": True})
                with self.assertRaises(Stop):
                    grant_info(self.origin, saved[0])
                with self.assertRaises(Stop):
                    await self.fresh().restore(saved[0])

    async def test_recovery_sees_blocked_marker_during_save(self):
        # Snapshot the exact journal payload at the point where the process
        # could be lost, before the live exchange can finish its final checks.
        for fault in ("issuer", "missing_access"):
            self.fake = FakeCoros(separate_revoke=True)
            record = await self.record()
            snapshots = []

            def corrupt(req):
                body = self.fake._reply(req).json()
                if fault == "issuer":
                    body["issuer"] = "https://other.invalid"
                else:
                    body.pop("access_token")
                return http.Response(200, json=body)

            def save(payload):
                self.assertEqual(self.fake.revokes, 0)
                self.assertEqual(json.loads(payload)["extra"], {"blocked": True})
                self.assertTrue(json.loads(payload)["refresh_token"] == self.fake._refresh)
                with self.assertRaises(Stop):
                    grant_info(self.origin, payload)
                snapshots.append(payload)

            self.route = corrupt
            with self.assertRaisesRegex(Stop, "^invalid_rotation$"):
                await self.monitored().rotate_once(record, save)
            self.assertEqual((len(snapshots), self.fake.refresh_revokes), (1, 1))
            self.assertEqual(json.loads(snapshots[0])["extra"], {"blocked": True})
            prior = len(self.fake.requests)
            with self.assertRaises(Stop):
                await self.fresh().restore(snapshots[0])
            with self.assertRaises(Stop):
                await self.fresh().rotate_once(snapshots[0], self.saved.append)
            self.assertEqual((len(self.fake.requests), len(self.saved)), (prior, 0))
