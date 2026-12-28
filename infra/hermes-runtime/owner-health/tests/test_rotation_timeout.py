"""Offline timeout policy. The actual stalled TLS test is ops/probe_rotation_tls.py."""
import asyncio
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from ownerhealth import rotate
from ownerhealth.coros import endpoint_client, http, silence


class RotationTimeout(unittest.IsolatedAsyncioTestCase):
    async def test_connect_budget_is_local_to_rotation(self):
        silence()
        posts, limits, saved = [], [], []

        async def inspect(request):
            posts.append((request.method, request.url.path, request.extensions["timeout"]))
            raise http.ReadTimeout("synthetic", request=request)

        def deadline(seconds):
            limits.append(seconds)
            return asyncio.timeout(seconds)

        owner = SimpleNamespace(origin="https://loopback.invalid", endpoint="https://loopback.invalid/mcp",
                                active=lambda: None, transport=lambda: http.MockTransport(inspect))
        previous = SimpleNamespace(refresh_token="fixture", client=SimpleNamespace(client_id="fixture"))
        clock = SimpleNamespace(**(vars(asyncio) | {"timeout": deadline}))
        with patch.object(rotate, "asyncio", clock):
            result = await rotate.exchange(owner, previous, saved.append)
        self.assertEqual(result, "uncertain")
        self.assertEqual(limits, [12])
        self.assertEqual(posts, [("POST", "/oauth2/token", {"connect": 4, "read": 12, "write": 12, "pool": 12})])
        self.assertFalse(saved)
        async with endpoint_client(owner.transport, inspect) as other:
            self.assertEqual(other.timeout.as_dict(), {"connect": 12, "read": 12, "write": 12, "pool": 12})

    async def test_ambiguous_deadlines_never_become_retryable(self):
        silence()
        for failure in (http.WriteTimeout, http.ReadTimeout, TimeoutError):
            with self.subTest(failure=failure.__name__):
                posts, saved = [], []

                async def fail(request):
                    posts.append(request.method)
                    raise failure("synthetic")

                owner = SimpleNamespace(origin="https://loopback.invalid", endpoint="https://loopback.invalid/mcp",
                                        active=lambda: None, transport=lambda: http.MockTransport(fail))
                previous = SimpleNamespace(refresh_token="fixture", client=SimpleNamespace(client_id="fixture"))
                self.assertEqual(await rotate.exchange(owner, previous, saved.append), "uncertain")
                self.assertEqual(posts, ["POST"])
                self.assertFalse(saved)
