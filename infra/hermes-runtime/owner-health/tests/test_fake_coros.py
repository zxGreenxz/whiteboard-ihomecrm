"""All HTTP runs through FakeCoros, including the MCP SDK transport test."""

import asyncio
import base64
import hashlib
from datetime import date
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx2 as httpx
import mcp
from mcp.client.streamable_http import streamable_http_client

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_coros import FakeCoros


ORIGIN = "https://mcpus.coros.com"
MCP = ORIGIN + "/mcp"
SESSION = "/api/v1/cli/login-sessions"
CALLBACK = "http://127.0.0.1:43123/offline/callback"
VERIFIER = "offline_" * 8
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode("ascii")).digest()).decode().rstrip("=")
SCOPE = "openid mcp.tools offline_access"
WHEN = {"startDate": "20261227", "endDate": "20261227"}
METRICS = {
    "steps": "Steps: 4200", "heartRate": "Average Heart Rate: 70 bpm",
    "stress": "Average Stress: 40", "weight": "Weight: 69.5 kg", "sleep": "Daily Sleep: 420 min",
}
DAILY = {
    "querySleepOverview": "Sleep Score: 84",
    "querySleepStages": "Deep Sleep: 80 min",
    "querySleepHrv": "Average HRV: 40 ms",
    "queryStressTimeSeries": "Average Stress: 40",
    "queryHeartRateTimeSeries": "Average Heart Rate: 70 bpm",
    "queryHealthCheckTimeSeries": "SpO2: 98%",
    "queryTrainingSchedule": "Scheduled Workouts: 2",
}
LAB = {
    "overview": "VO2 Max: 43 ml/kg/min",
    "recovery": "Recovery: 75%",
    "trainingLoad": "Training Load: 30",
}
CATALOG = set(DAILY) | {"querySportRecords", "queryDailyHealthData", "queryEvoLab", "saveWeight"}


class Offline(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        for target in ("socket.connect", "getaddrinfo", "create_connection"):
            self.enterContext(patch("socket." + target, side_effect=AssertionError("network disabled")))
        self.use_fake()

    def use_fake(self, **options):
        self.fake = FakeCoros(**options)
        self.client = self.enterContext(httpx.Client(
            transport=self.fake.transport(), base_url=ORIGIN, follow_redirects=False, trust_env=False))

    def pair(self, scope=SCOPE):
        registration = self.client.post("/connect/register", json={
            "client_name": "offline", "redirect_uris": [CALLBACK], "scope": scope,
            "grant_types": ["authorization_code", "refresh_token"], "token_endpoint_auth_method": "none",
        })
        self.assertEqual(registration.status_code, 201)
        self.client_id = registration.json()["client_id"]
        result = self.client.post(SESSION, json={"clientId": self.client_id}).json()
        self.assertEqual(urlsplit(result["loginUrl"]).hostname, "mcpus.coros.com")
        self.claim_path = f'{SESSION}/{result["sessionId"]}/claim'
        self.poll = {"X-Poll-Token": result["pollToken"]}
        return result

    def authorize(self, scope=SCOPE):
        self.pair(scope)
        data = self.client.post(self.claim_path, headers=self.poll).json()
        self.assertEqual(data["status"], "authorized")
        self.params = {
            "client_id": self.client_id, "redirect_uri": CALLBACK, "response_type": "code",
            "scope": scope, "state": "synthetic-state", "resource": MCP, "login_ticket": data["loginTicket"],
            "code_challenge_method": "S256", "code_challenge": CHALLENGE,
        }
        redirect = self.client.get("/oauth2/authorize", params=self.params)
        self.assertEqual(redirect.status_code, 302)
        self.assertEqual(redirect.headers["location"].partition("?")[0], CALLBACK)
        callback = parse_qs(urlsplit(redirect.headers["location"]).query)
        self.state = callback["state"][0]
        self.grant = {"code": callback["code"][0], "grant_type": "authorization_code", "resource": MCP,
                      "client_id": self.client_id, "redirect_uri": CALLBACK, "code_verifier": VERIFIER}

    def token(self, scope=SCOPE):
        self.authorize(scope)
        response = self.client.post("/oauth2/token", data=self.grant)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["scope"], scope)
        return response.json()

    def rpc(self, access, method="initialize", params=None):
        headers = {"Authorization": "Bearer " + access}
        body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not method.startswith("notifications/"):
            body["id"] = 1
        return self.client.post("/mcp", headers=headers, json=body)

    def test_metadata_401_and_no_foreign_host_fallthrough(self):
        self.assertIsInstance(self.fake.transport(), httpx.MockTransport)
        self.assertIsNot(self.fake.transport(), self.fake.transport())
        for host in ("https://mcp.coros.com", ORIGIN):
            denied = self.client.post(host + "/mcp", json={"method": "server/discover"})
            location = host + "/.well-known/oauth-protected-resource/mcp"
            self.assertEqual(denied.status_code, 401)
            self.assertIn(location, denied.headers["www-authenticate"])
            resource = self.client.get(location).json()
            self.assertEqual(resource["resource"], MCP)
            self.assertEqual(resource["authorization_servers"], [ORIGIN])
        metadata = "/.well-known/oauth-authorization-server"
        self.assertEqual(self.client.get(metadata).json()["code_challenge_methods_supported"], ["S256"])
        self.fake.bad_host = True
        self.assertNotEqual(self.client.get(metadata).json()["issuer"], ORIGIN)
        for url in ("https://bad.invalid/mcp", "http://mcpus.coros.com/mcp", ORIGIN + ":8443/mcp"):
            self.assertEqual(self.client.post(url).status_code, 400)

    def test_claim_header_only_and_single_use(self):
        pair = self.pair()
        self.assertEqual(self.client.post(self.claim_path, json={"pollToken": pair["pollToken"]}).status_code, 400)
        self.assertEqual(self.client.post(self.claim_path, headers={"X-Poll-Token": "bad"}).status_code, 400)
        self.assertEqual(self.client.post(self.claim_path, headers=self.poll).status_code, 200)
        self.assertNotEqual(self.client.post(self.claim_path, headers=self.poll).status_code, 200)
        self.assertFalse(any(pair["sessionId"] in path or pair["pollToken"] in path
                             for path in self.fake.requests))

    def test_callback_pkce_single_use_and_redacted_record(self):
        self.authorize()
        self.assertEqual(self.state, "synthetic-state")
        self.assertEqual(self.client.get("/oauth2/authorize", params=self.params).status_code, 400)
        for change in ({"code_verifier": "v" * 64}, {"redirect_uri": "https://bad.invalid"},
                       {"resource": "https://bad.invalid/mcp"}, {"client_id": "another-client"}):
            self.assertEqual(self.client.post("/oauth2/token", data={**self.grant, **change}).status_code, 400)
        self.assertEqual(self.client.post("/oauth2/token", data=self.grant).status_code, 200)
        self.assertEqual(self.client.post("/oauth2/token", data=self.grant).status_code, 400)
        self.assertIn("GET /oauth2/authorize", self.fake.requests)
        self.assertFalse(any("?" in req or "ticket" in req or "state" in req for req in self.fake.requests))
        self.fake.bad_state = True
        self.authorize()
        self.assertNotEqual(self.state, "synthetic-state")

    def test_transient_scope_has_no_refresh_and_bearer_required(self):
        tokens = self.token("openid mcp.tools")
        self.assertNotIn("refresh_token", tokens)
        self.assertEqual(self.rpc("unknown").status_code, 401)
        self.fake.reject_once = True
        self.assertEqual(self.client.post("/mcp").status_code, 401)
        self.assertEqual(self.rpc(tokens["access_token"]).status_code, 401)
        initialized = self.rpc(tokens["access_token"])
        self.assertEqual(initialized.json()["result"]["protocolVersion"], "2025-06-18")
        self.assertNotIn("mcp-session-id", initialized.headers)
        self.assertEqual(self.rpc(tokens["access_token"], "notifications/initialized").status_code, 202)
        self.fake.reject_all = True
        for _ in range(2):
            self.assertEqual(self.rpc(tokens["access_token"]).status_code, 401)
        self.assertEqual(self.fake.calls, [])

    def test_rotation_replay_and_revocation(self):
        self.assertFalse(self.fake.alive)
        first = self.token()
        self.assertTrue(self.fake.alive)
        refresh = {"client_id": self.client_id, "grant_type": "refresh_token", "resource": MCP,
                   "refresh_token": first["refresh_token"]}
        second = self.client.post("/oauth2/token", data=refresh).json()
        self.assertTrue(first["refresh_token"] != second["refresh_token"])
        self.assertTrue(first["access_token"] != second["access_token"])
        self.assertEqual(self.client.post("/oauth2/token", data=refresh).status_code, 400)
        self.assertEqual(self.fake.refreshes, 1)
        self.assertEqual(self.rpc(first["access_token"]).status_code, 401)
        revoke = {"client_id": self.client_id, "token": second["refresh_token"]}
        self.fake.deny_revoke = True
        self.assertGreaterEqual(self.client.post("/oauth2/revoke", data=revoke).status_code, 400)
        self.assertTrue(self.fake.alive)
        self.assertEqual(self.rpc(second["access_token"]).status_code, 200)
        self.fake.deny_revoke = False
        self.assertEqual(self.client.post("/oauth2/revoke", data=revoke).status_code, 200)
        self.assertFalse(self.fake.alive)
        self.assertEqual(self.fake.revokes, 2)
        self.assertEqual(self.rpc(second["access_token"]).status_code, 401)
        refresh["refresh_token"] = second["refresh_token"]
        self.assertEqual(self.client.post("/oauth2/token", data=refresh).status_code, 400)

    def test_no_offline_access_issuer(self):
        self.use_fake(offline_access=False)
        for path in ("/.well-known/oauth-protected-resource/mcp",
                     "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"):
            info = self.client.get(path).json()
            self.assertEqual(info["scopes_supported"], ["openid", "mcp.tools"])
        self.assertEqual(info["grant_types_supported"], ["authorization_code"])
        invalid = self.client.post("/connect/register", json={
            "redirect_uris": [CALLBACK], "scope": SCOPE, "token_endpoint_auth_method": "none",
        })
        self.assertEqual(invalid.status_code, 400)
        first = self.token("openid mcp.tools")
        self.assertNotIn("refresh_token", first)
        self.assertTrue(self.fake.access_alive)
        self.assertFalse(self.fake.refresh_alive)
        self.assertEqual(self.rpc(first["access_token"]).status_code, 200)
        self.assertEqual(self.client.post("/oauth2/revoke", data={
            "client_id": self.client_id, "token": first["access_token"]}).status_code, 200)
        self.assertFalse(self.fake.alive)
        self.assertEqual((self.fake.access_revokes, self.fake.refresh_revokes), (1, 0))

    def revoke(self, tokens, kind):
        return self.client.post("/oauth2/revoke", data={
            "client_id": self.client_id, "token": tokens[kind], "token_type_hint": kind,
        }).status_code

    def test_independent_revokes_in_either_order_with_selective_outage(self):
        for first in ("access_token", "refresh_token"):
            with self.subTest(first=first):
                self.use_fake(separate_revoke=True)
                tokens = self.token()
                access_first = first == "access_token"
                second = "refresh_token" if access_first else "access_token"
                self.fake.deny_refresh_revoke = access_first
                self.fake.deny_access_revoke = not access_first
                self.assertEqual(self.revoke(tokens, first), 200)
                self.assertEqual(self.revoke(tokens, second), 503)
                self.assertTrue(self.fake.alive)
                self.assertIs(self.fake.access_alive, not access_first)
                self.assertIs(self.fake.refresh_alive, access_first)
                self.assertEqual(self.rpc(tokens["access_token"]).status_code, 401 if access_first else 200)
                self.assertEqual((self.fake.revokes, self.fake.access_revokes, self.fake.refresh_revokes), (2, 1, 1))
                self.fake.deny_refresh_revoke = self.fake.deny_access_revoke = False
                self.assertEqual(self.revoke(tokens, second), 200)
                self.assertFalse(self.fake.alive)
                self.assertEqual(self.fake.revokes, 3)
                self.assertEqual(self.rpc(tokens["access_token"]).status_code, 401)
                self.assertEqual(self.client.post("/oauth2/token", data={
                    "client_id": self.client_id, "grant_type": "refresh_token",
                    "resource": MCP, "refresh_token": tokens["refresh_token"]}).status_code, 400)

    def test_independent_access_revocation_leaves_refresh_usable(self):
        self.fake.separate_revoke = True
        tokens = self.token()
        self.assertEqual(self.revoke(tokens, "access_token"), 200)
        self.assertEqual(self.rpc(tokens["access_token"]).status_code, 401)
        response = self.client.post("/oauth2/token", data={
            "client_id": self.client_id, "grant_type": "refresh_token",
            "resource": MCP, "refresh_token": tokens["refresh_token"]})
        self.assertEqual(response.status_code, 200)
        rotated = response.json()
        self.assertEqual(self.rpc(rotated["access_token"]).status_code, 200)
        self.assertEqual(self.revoke(tokens, "refresh_token"), 200)
        self.assertTrue(self.fake.refresh_alive)
        self.assertEqual(self.revoke(rotated, "refresh_token"), 200)
        self.assertFalse(self.fake.refresh_alive)
        self.assertEqual(self.rpc(rotated["access_token"]).status_code, 200)

    def test_tokens_from_a_separate_fake_owner_are_rejected(self):
        first = self.token()
        self.use_fake()
        second = self.token()
        self.assertEqual(self.rpc(second["access_token"]).status_code, 200)
        self.assertEqual(self.rpc(first["access_token"]).status_code, 401)
        refresh = {"client_id": self.client_id, "grant_type": "refresh_token", "resource": MCP,
                   "refresh_token": first["refresh_token"]}
        self.assertEqual(self.client.post("/oauth2/token", data=refresh).status_code, 400)
        self.assertEqual(self.fake.refreshes, 0)

    def test_bad_schema_write_and_bad_range_never_produce_success(self):
        access = self.token()["access_token"]
        self.fake.bad_schema = True
        tools = self.rpc(access, "tools/list").json()["result"]["tools"]
        sleep = next(item for item in tools if item["name"] == "querySleepOverview")
        self.assertNotEqual(sleep["inputSchema"]["properties"]["startDate"]["type"], "string")
        for name, args in (("saveWeight", {}), ("querySleepOverview", {**WHEN, "endDate": "20261228"}),
                           ("querySportRecords", {**WHEN, "limit": 21}), ("queryDailyHealthData", WHEN)):
            reply = self.rpc(access, "tools/call", {"name": name, "arguments": args})
            self.assertTrue(reply.json()["result"]["isError"])
        self.assertEqual(len(self.fake.calls), 4)

    def test_additional_metrics_day_and_live_sections(self):
        self.use_fake(today=date(2026, 12, 28))
        token = self.token()["access_token"]
        for modern in (False, True):
            self.fake.modern = modern
            cases = [(name, WHEN, row, "2026-12-27") for name, row in DAILY.items()]
            cases.extend(("queryDailyHealthData", {**WHEN, "metrics": metric}, row, "2026-12-27")
                         for metric, row in METRICS.items())
            for section, row in LAB.items():
                args = {"section": section}
                if section == "trainingLoad":
                    args["days"] = 7
                else:
                    cases.append(("queryEvoLab", {**args, **WHEN}, row, "2026-12-27"))
                cases.append(("queryEvoLab", args, row, "2026-12-28"))
            for name, args, row, day in cases:
                with self.subTest(tool=name, modern=modern):
                    call = self.rpc(token, "tools/call", {"name": name, "arguments": args})
                    result = call.json()["result"]
                    self.assertFalse(result["isError"])
                    self.assertEqual(len(result["content"]), 1)
                    self.assertTrue(day in result["content"][0]["text"])
                    self.assertTrue(row in result["content"][0]["text"])

    def test_no_extra_metrics_days_or_write_tools(self):
        token = self.token()["access_token"]
        for name, args in (
            ("queryDailyHealthData", {**WHEN, "metrics": "steps,weight"}),
            ("queryDailyHealthData", {**WHEN, "metrics": ["weight"]}),
            ("querySleepStages", {**WHEN, "days": 1}),
            ("querySleepHrv", {"startDate": "20260230", "endDate": "20260230"}),
            ("queryHeartRateTimeSeries", {**WHEN, "endDate": "20261228"}),
            ("querySportRecords", {**WHEN, "limit": 20.0}),
            ("queryEvoLab", {"section": "not_available"}),
            ("queryEvoLab", {"section": "recovery", "days": 7}),
            ("queryEvoLab", {"section": "overview", "startDate": "20261227"}),
            ("queryEvoLab", {"section": "trainingLoad"}),
            ("queryEvoLab", {"section": "trainingLoad", "days": 7.0}),
            ("queryEvoLab", {"section": "trainingLoad", **WHEN}),
            ("saveWeight", {"happenDay": "20261227", "weightKg": 60}),
            ("unlisted", WHEN),
        ):
            with self.subTest(tool=name):
                response = self.rpc(token, "tools/call", {"name": name, "arguments": args})
                self.assertTrue(response.json()["result"]["isError"])

    def test_handshake_modes_and_authorized_method_history(self):
        access = self.token()["access_token"]
        for modern in (False, True):
            self.fake.modern = modern
            self.fake.methods.clear()
            self.assertEqual(self.client.post("/mcp", json={"method": "server/discover"}).status_code, 401)
            self.assertEqual(self.rpc("unknown", "server/discover").status_code, 401)
            self.assertEqual(self.fake.methods, [])
            unsupported = "initialize" if modern else "server/discover"
            response = self.rpc(access, unsupported)
            self.assertEqual(response.json()["error"]["code"], -32601)
            self.assertEqual(self.fake.methods, [unsupported])

    async def test_sdk_auto_falls_back_only_when_legacy(self):
        token = self.token()["access_token"]
        for modern in (False, True):
            for nullable in (False, True):
                with self.subTest(modern=modern, nullable=nullable):
                    self.fake.modern = modern
                    self.fake.nullable = nullable
                    self.fake.methods.clear()
                    async with httpx.AsyncClient(transport=self.fake.transport(), trust_env=False,
                                                 headers={"Authorization": "Bearer " + token}) as client:
                        wire = streamable_http_client(MCP, http_client=client, terminate_on_close=False)
                        async with mcp.Client(wire, mode="auto", cache=None, validate_tool_results=False) as sdk:
                            self.assertEqual(sdk.protocol_version, "2026-07-28" if modern else "2025-06-18")
                            catalog = {t.name: t.input_schema["properties"] for t in (await sdk.list_tools()).tools}
                            self.assertEqual(set(catalog), CATALOG)
                            for name in CATALOG - {"saveWeight"}:
                                expected = ["string", "null"] if nullable else "string"
                                self.assertEqual(catalog[name]["startDate"]["type"], expected)
                                self.assertEqual(catalog[name]["endDate"]["type"], "string")
                                if name != "querySportRecords":
                                    self.assertEqual(catalog[name]["days"]["default"], 7)
                            self.assertEqual(catalog["queryEvoLab"]["section"]["type"], "string")
                            self.assertEqual(catalog["queryDailyHealthData"]["metrics"]["type"], "string")
                            answer = await sdk.call_tool("querySleepOverview", WHEN)
                            self.assertFalse(answer.is_error)
                            self.assertIn("2026-12-27", answer.content[0].text)
                    handshake = ["server/discover"] if modern else [
                        "server/discover", "initialize", "notifications/initialized"]
                    self.assertEqual(self.fake.methods, handshake + ["tools/list", "tools/call"])

    async def test_sync_and_async_timeout_cancellation(self):
        self.fake.delay = 1.0
        with self.assertRaises(httpx.ReadTimeout):
            self.client.get("/mcp", timeout=0.01)

        async def cancel():
            async with httpx.AsyncClient(transport=self.fake.transport(), trust_env=False) as client:
                with self.assertRaises(TimeoutError):
                    async with asyncio.timeout(0.01):
                        await client.get(MCP)
                with self.assertRaises(httpx.ReadTimeout):
                    await client.get(MCP, timeout=0.01)

        await cancel()
        self.assertEqual(self.fake.calls, [])

    async def test_actual_sdk_streamable_http_no_sse_or_session_id(self):
        token = self.token()["access_token"]
        expected = [("querySleepOverview", WHEN), ("querySportRecords", {**WHEN, "limit": 20}),
                    ("queryDailyHealthData", {**WHEN, "metrics": "steps"})]

        async def run():
            async with httpx.AsyncClient(transport=self.fake.transport(), trust_env=False,
                                         headers={"Authorization": "Bearer " + token}) as client:
                async with streamable_http_client(MCP, http_client=client, terminate_on_close=False) as streams:
                    async with mcp.ClientSession(*streams, validate_tool_results=False) as session:
                        init = await session.initialize()
                        self.assertEqual(init.protocol_version, "2025-06-18")
                        names = {tool.name for tool in (await session.list_tools()).tools}
                        self.assertEqual(names, CATALOG)
                        for name, args in expected:
                            result = await session.call_tool(name, args)
                            self.assertFalse(result.is_error)
                            self.assertEqual(len(result.content), 1)
                            text = result.content[0].text
                            self.assertTrue("2026-12-27" in text)

        await run()
        self.assertTrue(self.fake.calls == expected)
        self.assertNotIn("GET /mcp", self.fake.requests)


if __name__ == "__main__":
    unittest.main()
