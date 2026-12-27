import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { renderProfileConfig } from './fleet-plan.mjs';

const source = fileURLToPath(new URL('../hermes-zalo-native/', import.meta.url));
const read = name => yaml.load(readFileSync(new URL('./khuon/' + name, import.meta.url), 'utf8'));
const ai = read('ai-chung.yaml');

test('Khuôn dùng chung AI chỉ thay model, không nhận đăng nhập hay thông tin CRM', () => {
  const template = read('config.yaml');
  assert.deepEqual(Object.keys(ai).sort(), ['auxiliary', 'model', 'providers']);
  const route = { preserveOrigin: true, url: 'http://172.17.0.1:8740/mcp' };
  const merged = { ...template, ...ai, providers: { ...template.providers, ...ai.providers } };
  const config = yaml.load(renderProfileConfig(yaml.dump(merged), { route }));
  assert.equal(config.model.provider, 'ihome-ai');
  assert.equal(config.providers['ihome-ai'].key_env, 'IHOME_MODEL_KEY');
  assert.equal(config.auxiliary.vision.provider, config.model.provider);
  assert.equal(config.auxiliary.vision.model, config.model.default);
  assert.equal(config.providers['ihome-ai'].api_mode, 'codex_responses');
  assert.equal(config.mcp_servers.ihomecrm.url, route.url);
  assert.equal(config.mcp_servers.ihomecrm.headers, undefined);
  assert.deepEqual(config.agent, template.agent);
});

test('Nguồn AI xử lý từng lượt độc lập, từ chối lịch sử, URL ngoài và công cụ chạy tại máy chủ', () => {
  const exe = [process.env.HERMES_TEST_PYTHON, 'python3', 'python'].filter(Boolean).find(cmd =>
    spawnSync(cmd, ['-I', '-B', '-c', 'import sys; assert sys.version_info >= (3,10)']).status === 0);
  assert.ok(exe);
  const script = `
import sys
sys.path.insert(0, sys.argv[1])
import model_service as m
assert m.MODEL == sys.argv[2] and m.BASE == sys.argv[3]
assert m.valid_key('3'*64) and not m.valid_key('') and not m.valid_key('x'*64)
question = {"role":"user","content":"hello","id":"previous"}
body = {"model":m.MODEL,"input":[question],"store":True,"prompt_cache_key":"secret","metadata":{"uid":"a"}}
first = m.request_body(body)
assert first["store"] is False and first["stream"] is True
assert first["input"] == [{"role":"user","content":"hello"}]
assert not {"metadata","prompt_cache_key","conversation","previous_response_id"}.intersection(first)
def check_rejected(**kwargs):
    try: m.request_body(dict(body, **kwargs))
    except (ValueError, TypeError): return
    raise AssertionError(kwargs)
check_rejected(model="other")
check_rejected(input=[{"type":"item_reference","id":"other"}])
check_rejected(conversation="other")
check_rejected(previous_response_id="other")
for name in ("mcp", "file_search", "computer_use", "web_search", "image_generation"):
    check_rejected(tools=[{"type":name}])
for url in ("https://example.invalid/", "http://127.0.0.1/", "file:///secret", "data:text/html;base64,YQ=="):
    check_rejected(input=[{"role":"user","content":[{"type":"input_image","image_url":url}]}])
img = {"type":"input_image","image_url":"data:image/jpeg;base64,AA=="}
calls = [{"type":"function_call","name":"read","arguments":"{}","call_id":"test"},
         {"type":"function_call_output","call_id":"test","output":"synthetic"}]
allowed = m.request_body(dict(body,tools=[{"type":"function","name":"read"}],
             input=[{"role":"user","content":[img]},*calls]))
assert allowed["input"][0]["content"] == [img] and allowed["input"][1:] == calls
assert "secret" not in str(allowed)
from types import SimpleNamespace
from unittest.mock import patch
import base64
image = base64.b64encode(bytes.fromhex('ffd8ff1111ffd9')).decode()
with patch.object(m.importlib, "import_module") as provider:
    send = provider.return_value._post_image_request
    send.return_value = {"data":[{"b64_json":"iVBORw0KGgoAAA"}]}
    assert m.generate("ignore", "key", "origin", image) == "iVBORw0KGgoAAA"
    assert send.call_args.kwargs["input_images"] == [{"image_url":"data:image/jpeg;base64,"+image}]
    assert send.call_args.kwargs["size"] == "auto" and "ignore" != send.call_args.kwargs["prompt"]
    for bad in ("", "http://localhost/", "file:///tmp/1", "AAAA", "false"):
        try: m.generate("ignore", "key", "origin", bad)
        except ValueError: pass
        else: raise AssertionError("unexpected source")
    assert send.call_count == 1
    m.generate("Vẽ hoa", "key", "origin")
    assert "input_images" not in send.call_args.kwargs and send.call_args.kwargs["prompt"] == "Vẽ hoa"
url = "https://example.invalid/codex"
grants = iter([{"base_url":url,"api_key":"first"},{"base_url":url,"api_key":"second"},
               {"base_url":"https://unexpected.invalid","api_key":"third"}])
with patch.dict(sys.modules, {
        "hermes_cli":SimpleNamespace(),
        "hermes_cli.auth":SimpleNamespace(resolve_codex_runtime_credentials=lambda:next(grants)),
        "agent":SimpleNamespace(),
        "agent.codex_headers":SimpleNamespace(CODEX_AUX_BASE_URL=url)}):
    assert m.login() == ("first",url)
    assert m.login() == ("second",url)
    try: m.login()
    except ValueError: pass
    else: raise AssertionError("untrusted origin")
`;
  const result = spawnSync(exe, ['-I','-B','-c',script,source,ai.model.default,ai.providers['ihome-ai'].base_url], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
