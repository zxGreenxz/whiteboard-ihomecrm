"""Ca thử ĐỘNG cho ZaloNativeAdapter.send với Hermes GIẢ (không phải tệp plugin: fleet chỉ chép 5 tệp trong PLUGIN_FILES).

Dùng: python -I -B fake-hermes-harness.py <thư mục plugin>   (zalo-text.test.mjs gọi; in MỘT dòng JSON)
Nạp đúng gói plugin (__init__.py → adapter.py → voucher_photo.py, zalo_text.py) với vài mô-đun Hermes giả tối thiểu, rồi gửi qua một
bridge giả theo luật /v1/send của worker (hermes-native-bridge.js: chữ rỗng / quá 32 768 byte bị từ chối; cùng requestId khác chữ ⇒
request_id_conflict). Ca Hermes thật vẫn ở upstream-probe.py (CI hermes-runtime). Mẫu: review #610 lượt 1.
"""
import asyncio
import hashlib
import importlib.util
import json
import logging
import sys
import types
from pathlib import Path

plugin = Path(sys.argv[1])
records = []


class Capture(logging.Handler):
    def emit(self, record):
        records.append((record.levelno, record.getMessage()))


logging.getLogger().addHandler(Capture())
logging.getLogger().setLevel(logging.DEBUG)


def stub(name, **attrs):
    module = types.ModuleType(name)
    module.__dict__.update(attrs)
    sys.modules[name] = module


class SendResult:
    def __init__(self, success, message_id=None, error=None, retryable=False):
        self.success, self.message_id, self.error, self.retryable = success, message_id, error, retryable


class BasePlatformAdapter:
    def __init__(self, config=None, platform=None):
        self.config, self.platform = config, platform


for name in ("gateway", "gateway.platforms", "hermes_cli"):
    stub(name)
stub("gateway.config", Platform=str)
stub("gateway.delivery_ledger", FLOOD_MARKER="[flood]", RECONNECTED_MARKER="[reconnected]", RECOVERED_MARKER="[recovered]")
stub("gateway.platforms._shared", get_scoped_secret=lambda key, default="": default)
stub("gateway.platforms.base", BasePlatformAdapter=BasePlatformAdapter, SendResult=SendResult,
     cache_image_from_bytes_async=None, get_image_cache_dir=lambda: ".")
stub("gateway.platforms.event", MessageEvent=object, MessageType=object)
stub("gateway.session", SessionSource=object)
stub("gateway.session_context", get_session_env=lambda *args, **kwargs: None)
stub("hermes_cli.config", load_config_readonly=lambda: {})
stub("hermes_constants", get_hermes_home=lambda: ".", profile_name_for_home=lambda home: "p")

spec = importlib.util.spec_from_file_location("ihome_native_harness", plugin / "__init__.py", submodule_search_locations=[str(plugin)])
package = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = package
spec.loader.exec_module(package)
adapter_module = sys.modules["ihome_native_harness.adapter"]


class Bridge:
    def __init__(self):
        self.journal, self.provider, self.seen = {}, [], []

    async def request(self, route, body):
        assert route == "/v1/send", route
        self.seen.append(dict(body))
        text = body["text"]
        if not isinstance(text, str) or not text.strip() or "\0" in text or len(text.encode()) > 32768:
            raise RuntimeError("invalid_native_request")
        digest = hashlib.sha256(text.encode()).hexdigest()
        prior = self.journal.get(body["requestId"])
        if prior:
            if prior[0] != digest:
                raise RuntimeError("request_id_conflict")
            return {"status": "sent", "messageId": prior[1]}
        message_id = str(1000 + len(self.provider))
        self.provider.append(text)
        self.journal[body["requestId"]] = (digest, message_id)
        return {"status": "sent", "messageId": message_id}


async def main():
    bridge = Bridge()
    adapter = object.__new__(adapter_module.ZaloNativeAdapter)
    adapter._paired_uid, adapter._client, adapter._generation, adapter._request = "200", object(), "gen-1", bridge.request
    out = {"missing": adapter_module._ZALO_TEXT_MISSING}

    async def send(content, reply_to=None):
        before = len(bridge.seen)
        result = await adapter.send("200", content, reply_to=reply_to)
        body = bridge.seen[before] if len(bridge.seen) > before else {}
        return {"success": result.success, "text": body.get("text"), "requestId": body.get("requestId")}

    markdown = "**Đã lập** 2 phiếu `PC-2612-0101`\n| a | b |\n|---|---|\n| 1 | 2 |"
    first, again = await send(markdown, "m1"), await send(markdown, "m1")
    out["anchored"] = {"text": first["text"], "sameId": first["requestId"] == again["requestId"], "providerSends": len(bridge.provider),
                       "idIsRawHash": first["requestId"] == hashlib.sha256(json.dumps(["gen-1", "m1", markdown], ensure_ascii=False)
                                                                           .encode()).hexdigest()}
    out["unanchored"] = (await send("**Bài học** chờ duyệt"))["text"]
    out["symbolsOnly"] = [(await send(content, "s" + str(index)))["text"] for index, content in enumerate(["```", "|---|", "# "])]
    grows = "|a" * 16000 + "|"  # 32 001 byte; bảng nối « · » phình quá 32 768 byte
    out["grows"] = (await send(grows, "g"))["text"] == grows
    mid = "**Tổng** " + "y" * 5000  # lọc xong ~5 KB: dưới trần 32 KB ⇒ vẫn gửi chữ đã lọc
    out["mid"] = (await send(mid, "mid"))["text"] == "Tổng " + "y" * 5000
    out["placeholder"] = (await send("a 0 **b**", "pua"))["text"]
    original = adapter_module.zalo_plain_text

    def broken(text):
        raise ValueError("bộ lọc hỏng")

    adapter_module.zalo_plain_text = broken
    out["filterRaises"] = await send("**x** sau lỗi", "boom")
    adapter_module.zalo_plain_text = original
    out["errors"] = [message for level, message in records if level >= logging.ERROR]
    out["warnings"] = [message for level, message in records if level == logging.WARNING]
    print(json.dumps(out, ensure_ascii=True))


asyncio.run(main())
