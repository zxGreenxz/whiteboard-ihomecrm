"""Independent negative checks. Every request is routed to the SDK's mock transport."""
from pathlib import Path
import sys,asyncio,unittest,tempfile
sys.path.insert(0,str(Path(__file__).resolve().parent))
from fake_coros import FakeCoros
from ownerhealth.coros import Owner, resolve, silence, Stop, http, strict_json
from test_link import denies,show

class Checks(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        silence()
        self.fake=FakeCoros()
        self.origin=await resolve(self.fake.transport)
        self.bad_path=""
        self.logins=0
        self.foreign=0
        self.early=0

    def transport(self):
        async def handle(req):
            if req.url.host!="mcpus.coros.com":
                self.foreign+=1
                raise RuntimeError
            v=self.fake._reply(req)
            if req.url.path==self.bad_path:
                v=self.mutate(v)
            return v
        return http.MockTransport(handle)

    async def appeared(self,url):
        self.logins+=1

    async def test_regional(self):
        for path,field in (("/.well-known/oauth-authorization-server","token_endpoint"),
                           ("/.well-known/oauth-authorization-server","registration_endpoint"),
                           ("/.well-known/oauth-authorization-server","authorization_endpoint"),
                           ("/.well-known/oauth-authorization-server","revocation_endpoint"),
                           ("/.well-known/oauth-authorization-server","code_challenge_methods_supported")):
            self.bad_path=path
            def change(r):
                d=r.json()
                d[field]=["plain"] if field.startswith("code") else "https://foreign.invalid/oauth"
                return http.Response(200,json=d)
            self.mutate=change
            o=Owner(self.origin,transport=self.transport)
            with self.assertRaises(Exception):
                await o.link(self.appeared,accepted=True)
        self.assertEqual((self.logins,self.foreign),(0,0))
        self.assertNotIn("POST /connect/register",self.fake.requests)

    async def test_bad_link(self):
        self.bad_path="/api/v1/cli/login-sessions"
        for url in ("https://mcpus.coros.com.attacker.test/foo","http://mcpus.coros.com/a",
                    "https://mcpus.coros.com@evil.invalid/","https://mcpus.coros.com//evil.invalid/"):
            self.mutate=lambda r:http.Response(200,json=r.json()|{"loginUrl":url})
            o=Owner(self.origin,transport=self.transport)
            with self.assertRaises(Stop):
                await o.link(self.appeared,accepted=True)
        self.assertEqual(self.logins,0)
        self.assertNotIn("POST /oauth2/token",self.fake.requests)

    async def test_cancelled_in_window(self):
        o=Owner(self.origin,transport=self.transport)
        async def stop(url):
            o.stop()
        with self.assertRaises(Stop):
            await o.link(stop,accepted=True)
        self.assertNotIn("POST /oauth2/token",self.fake.requests)
        self.assertEqual(self.fake.calls,[])

    async def test_callback_mismatch(self):
        self.bad_path="/oauth2/authorize"
        self.mutate=lambda r:http.Response(302,headers={"Location":"http://127.0.0.1:43433/callback?code=bad"})
        o=Owner(self.origin,transport=self.transport)
        with self.assertRaises(Stop):
            await o.link(self.appeared,accepted=True)
        self.assertNotIn("POST /oauth2/token",self.fake.requests)
        self.assertEqual(self.fake.calls,[])

    async def test_extra_scope(self):
        self.bad_path="/oauth2/token"
        self.mutate=lambda r:http.Response(200,json=r.json()|{"scope":"openid mcp.tools offline_access"})
        o=Owner(self.origin,transport=self.transport)
        with self.assertRaises(Exception):
            await o.link(show,accepted=True)
        self.assertIsNone(await o.auth.get_tokens())
        self.assertEqual(self.fake.calls,[])

        self.assertFalse(self.fake.alive)
        self.assertEqual(self.fake.revokes,1)

    async def test_expired_cli(self):
        self.bad_path="/api/v1/cli/login-sessions"
        self.mutate=lambda v:http.Response(200,json=v.json()|{"expiresAt":"2002-01-01T00:00:00Z"})
        o=Owner(self.origin,transport=self.transport)
        with self.assertRaises(Stop):await o.link(self.appeared,accepted=True)
        self.assertFalse(self.fake.alive)
        self.assertEqual(self.logins,0)

    async def test_expiry_without_zone(self):
        self.bad_path="/api/v1/cli/login-sessions"
        self.mutate=lambda v:http.Response(200,json=v.json()|{"expiresAt":"2026-12-28T21:00:00"})
        o=Owner(self.origin,transport=self.transport)
        await o.link(self.appeared,accepted=True)
        self.assertEqual(self.logins,1)
        self.assertFalse(self.fake.calls)
        self.assertTrue(await o.disconnect())
        self.assertFalse(self.fake.alive)

    async def test_caps(self):
        async def send(req):
            if req.url.path.endswith("/claim") and not self.early:
                self.early=1
                return http.Response(200,json={"status":"PENDING"})
            v=self.fake._reply(req)
            if req.url.path.endswith("/claim"):
                return http.Response(200,json=v.json()|{"status":"AUTHORIZED"})
            if req.url.path.endswith("login-sessions"):
                return http.Response(200,json=v.json()|{"intervalSeconds":"1"})
            return v
        o=Owner(self.origin,transport=lambda:http.MockTransport(send))
        await o.link(self.appeared,accepted=True)
        self.assertEqual(self.logins,1)
        self.assertEqual(self.fake._registration.get("grant_types"),["authorization_code"])
        self.assertEqual(self.fake.calls,[])
        self.assertTrue(await o.disconnect())
        self.assertFalse(self.fake.alive)
        self.assertEqual(self.fake.revokes,1)

    async def test_bad_catalog(self):
        self.bad_path="/mcp"
        self.mutate=lambda r:http.Response(500,json={"error":"no_catalog"}) if self.fake.alive else r
        o=Owner(self.origin,transport=self.transport)
        await o.link(show,accepted=True)
        with self.assertRaises(Exception):
            await o.catalog()
        self.assertFalse(self.fake.alive)
        self.assertEqual(self.fake.revokes,1)
        self.assertFalse(self.fake.calls)
        self.assertEqual(self.foreign,0)

if __name__=="__main__":
    sys.addaudithook(denies)
    unittest.main()
