"""Integration with the installed SDK + the simulated issuer and resource. Socket access is not allowed."""
from pathlib import Path
import sys, asyncio, unittest, tempfile, datetime as dt, logging, contextlib,io,os, time
from unittest import mock
sys.path.insert(0,str(Path(__file__).resolve().parent))
from ownerhealth.coros import Owner, Stop, resolve, silence, http, need, today, url_parts, reject_redirect, decode_answer, types, METRICS, build
from fake_coros import FakeCoros

async def show(url):
    need(url.startswith("https://mcpus.coros.com/cli/login?") and "pollToken" not in url)

def denies(name,args):
    # Windows implements the asyncio wake-up pipe via socket.socketpair on loopback.
    if name in ("socket.bind","socket.connect") and args[1][0]=="127.0.0.1" and sys._getframe(1).f_code.co_name in ("socketpair","_fallback_socketpair"):
        return
    if name in ("socket.connect","socket.getaddrinfo","socket.gethostbyname","socket.bind","subprocess.Popen",
                "os.system","os.startfile"):
        raise RuntimeError("offline_only")

def day():
    return (today()-dt.timedelta(days=1)).isoformat()

class Integration(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.set_debug=False
        asyncio.get_running_loop().set_debug(False)
        silence()
        self.fake=FakeCoros()
        self.origin=await resolve(self.fake.transport)

    def new(self):
        return Owner(self.origin,transport=self.fake.transport)

    async def joined(self):
        obj=self.new()
        await obj.link(show,accepted=True)
        self.assertEqual(len(self.fake.calls),0)
        self.assertIsNotNone(await obj.auth.get_tokens())
        return obj

    async def refused(self,fn):
        with self.assertRaises(Exception):
            await fn

    async def test_issued(self):
        o=self.new()
        self.assertEqual(await o.probe(),self.origin)
        await self.refused(o.link(show))
        await self.refused(o.catalog())
        self.assertEqual(self.fake.calls,[])
        self.assertNotIn("POST /connect/register",self.fake.requests)

    async def test_restrict(self):
        o=await self.joined()
        await self.refused(o.read(["sleep"],day(),approved=True,zone_confirmed=True))
        self.assertEqual(set(await o.catalog()),set(METRICS))
        self.assertFalse(self.fake.calls)
        for m in ([], ["saveWeight"], ["weightKg"], ["heartRate"], ["stressScores"], ["steps","sports","sleep","steps"],
                  ["querySportRecords"], ["locationKeyword"], ["sleep","SLEEP"], [{"tool":"saveWeight"}],
                  ["queryActivityFitFileDownloadUrls"],["deleteSchedule"],["all"]):
            await self.refused(o.read(m,day(),approved=True,zone_confirmed=True))
        await self.refused(o.read(["sleep"],day(),approved=1,zone_confirmed=True))
        await self.refused(o.read(["sleep"],day(),approved=True))
        await self.refused(o.read(["sleep"],(today()+dt.timedelta(days=1)).isoformat(),approved=True,zone_confirmed=True))
        self.assertFalse(self.fake.calls)
        data=await o.read(["sleep","sports","steps"],day(),approved=True,zone_confirmed=True)
        self.assertTrue(data["sleep"] and data["sports"])
        self.assertTrue(data["steps"])
        self.assertFalse(data["steps"]["verified"])
        self.assertEqual(self.fake.calls,[build(m,dt.date.fromisoformat(day()),today()) for m in ("sleep","sports","steps")])
        self.assertTrue(await o.disconnect())
        self.assertEqual(self.fake.revokes,1)
        await self.refused(o.catalog())
        await self.refused(o.read(["sleep"],day(),approved=True,zone_confirmed=True))

    async def test_registration_issuer(self):
        for u in ("https://mcpus.coros.com.invalid","http://mcpus.coros.com","https://x@mcpus.coros.com",
                  "https://mcpus.coros.com:444","https://mcpus.coros.com/","https://mcpus.coros.com/#"):
            with self.assertRaises(Stop):
                Owner(u)
        self.fake.bad_host=True
        # This fixture changes the issuer in AS metadata only. Global resource discovery
        # remains valid and the subsequent SDK registration must never occur.
        self.assertEqual(await resolve(self.fake.transport), self.origin)
        await self.refused(self.new().link(show,accepted=True))
        async def tamper(req):
            return http.Response(200,json={"resource":"https://wrong.invalid/mcp",
                "authorization_servers":["https://wrong.invalid"],"scopes_supported":["mcp.tools"]})
        await self.refused(resolve(lambda: http.MockTransport(tamper)))
        self.assertNotIn("POST /connect/register",self.fake.requests)

    async def test_transport_pins(self):
        o=self.new()
        for url in (self.origin+"/oauth2/token",self.origin+"/oauth2/authorize",
                    self.origin+"/oauth2/revoke", self.origin+"/connect/register",
                    "https://wrong.invalid/.well-known/oauth-authorization-server"):
            await self.refused(o.auth_guard(http.Request("POST",url)))
        with self.assertRaises(Stop):
            await reject_redirect(http.Response(302,headers={"location":"https://wrong.invalid/"}))
        for bad in ("https://wrong.invalid/abc","file:///abc","http://mcpus.coros.com/",
                    self.origin+"/path#inject",self.origin+"@wrong.invalid/"):
            with self.assertRaises(Stop):
                url_parts(bad,self.origin)

    async def test_replayed_callback(self):
        o=self.new()
        seen=[]
        async def on_link(url):
            seen.append(url)
        await o.link(on_link,accepted=True)
        self.assertEqual(len(seen),1)
        await self.refused(o.link(on_link,accepted=True))
        self.assertEqual(self.fake.requests.count("POST /oauth2/token"),1)
        await o.disconnect()

    async def test_wrong_callback(self):
        self.fake.bad_state=True
        o=self.new()
        await self.refused(o.link(show,accepted=True))
        self.assertNotIn("POST /oauth2/token",self.fake.requests)

    async def test_read_catalog_drift(self):
        o=await self.joined()
        await o.catalog()
        self.fake.bad_schema=True
        await self.refused(o.read(["sleep"],day(),approved=True,zone_confirmed=True))
        self.assertNotIn("sleep",o.exposed)
        self.assertFalse(self.fake.calls)
        self.assertTrue(await o.disconnect())

    async def test_timeout(self):
        self.fake.delay=.2
        o=self.new()
        await self.refused(o.link(show,accepted=True,duration=.05))
        self.assertFalse(o.linking)
        self.assertNotIn("POST /oauth2/token",self.fake.requests)
        self.assertFalse(self.fake.calls)

    async def test_no_persistent_auth(self):
        with self.assertRaises(TypeError):
            Owner(self.origin,remember=True,transport=self.fake.transport)
        o=await self.joined()
        self.assertNotIn("offline_access",self.fake._scope)
        self.assertIsNone(self.fake._refresh)
        self.assertTrue(await o.disconnect())
        self.assertFalse(self.fake.alive)

    async def test_deny_revoke(self):
        o=await self.joined()
        await o.catalog()
        self.fake.deny_revoke=True
        self.assertFalse(await o.disconnect())
        self.assertTrue(o.stopped)
        self.assertFalse(self.fake.calls)

    async def test_dead_session(self):
        o=await self.joined()
        self.fake.reject_all=True
        await self.refused(o.catalog())
        self.assertEqual(self.fake.refreshes,0)
        self.assertFalse(self.fake.calls)
        self.assertFalse(self.fake.alive)
        self.assertEqual(self.fake.revokes,1)
        self.assertTrue(await o.disconnect())

    async def test_deny_no_renewal(self):
        o=await self.joined()
        self.fake.reject_once=True
        await self.refused(o.catalog())
        self.assertEqual(self.fake.refreshes,0)
        self.assertFalse(self.fake.calls)
        await o.disconnect()

    async def test_stopped_during_read(self):
        o=await self.joined()
        await o.catalog()
        self.fake.delay=.07
        reading=asyncio.create_task(o.read(["sleep"],day(),zone_confirmed=True,approved=True))
        await asyncio.sleep(.03)
        self.assertTrue(await o.disconnect())
        await self.refused(reading)
        self.assertFalse(self.fake.calls)

    async def test_no_disclosure(self):
        stream=io.StringIO()
        logger=logging.getLogger()
        handler=logging.StreamHandler(stream)
        logger.addHandler(handler)
        try:
            with contextlib.redirect_stdout(stream),contextlib.redirect_stderr(stream):
                o=await self.joined()
                await o.catalog()
                r=await o.read(["sleep","sports"],day(),zone_confirmed=True,approved=True)
                self.assertTrue(r['sleep'])
                await o.disconnect()
        finally:
            logger.removeHandler(handler)
        self.assertTrue(stream.getvalue()=="")

    async def test_wire(self):
        o=self.new()
        name,args=build("steps",dt.date.fromisoformat(day()),today())
        o.allow=(name,args.copy(),today(),time.monotonic()+10,lambda:True)
        make=lambda name, args: http.Request("POST",o.endpoint,headers={"Authorization":"Bearer test"},
                json={"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":args}})
        await o.mcp_guard(make(name,args))
        await self.refused(o.mcp_guard(make(name,args)))
        o.allow=(name,args.copy(),today(),time.monotonic()+10,lambda:True)
        for bad in [args|{"metrics":"all"},args|{"weight":42},args|{"endDate":"20990101"},
                    args|{"locationKeyword":"town"},args|{"token":"anything"}]:
            await self.refused(o.mcp_guard(make(name,bad)))
        await self.refused(o.mcp_guard(make("saveWeight",args)))
        o.allow=(name,args.copy(),today(),time.monotonic()-1,lambda:True)
        await self.refused(o.mcp_guard(make(name,args)))
        self.assertEqual(self.fake.calls,[])

if __name__=="__main__":
    sys.addaudithook(denies)
    unittest.main()
