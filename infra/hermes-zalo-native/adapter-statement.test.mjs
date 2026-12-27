// Đợt 3b (09/12/2026): adapter Python với các module upstream GIẢ (không cần bản checkout Hermes): khoảng 1..6 ảnh của lệnh bảng kê, mã
// lý do photo_limit, dòng mã đợt (statementBatchCode) và lời nhắc huỷ đợt. Probe upstream thật (upstream.test.mjs, media-statement-after)
// vẫn là bằng chứng ghép với BasePlatformAdapter thật; tệp này chạy được ở mọi máy có Python 3.9+ để bắt đột biến ở adapter.
// Chỉ dữ liệu giả: không ảnh thật, không UID / số điện thoại thật.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATEMENT_PHOTO_MIN, STATEMENT_PHOTO_MAX, STATEMENT_REASONS, STATEMENT_SOFT_REASONS } from '../../worker/lib/hermes-native-statement.js';

const python = [process.env.HERMES_TEST_PYTHON, 'python3', 'python'].filter(Boolean).find(command => {
  const probe = spawnSync(command, ['-I', '-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return probe.status === 0 && probe.stdout.trim() === 'True';
});

// Chạy trong Python -I -B (không ghi __pycache__ vào thư mục plugin). argv[1] = thư mục plugin, argv[2] = thư mục tạm cho ảnh cache.
const HARNESS = String.raw`
import asyncio, importlib.util, json, os, re, sys, types
from pathlib import Path

plugin, scratch = Path(sys.argv[1]), Path(sys.argv[2])

def stub(name, **attrs):
    module = types.ModuleType(name)
    module.__dict__.update(attrs)
    sys.modules[name] = module

class BasePlatformAdapter:
    pass

class SendResult:
    def __init__(self, **values):
        self.__dict__.update(values)

class MessageType:
    TEXT, PHOTO = "text", "photo"

class MessageEvent:
    def __init__(self, **values):
        self.__dict__.update(values)
        self._gateway_accepted = True

class SessionSource:
    def __init__(self, **values):
        self.__dict__.update(values)

async def cache_image_from_bytes_async(data, ext):
    target = scratch / ("img_%d%s" % (len(list(scratch.iterdir())), ext))
    target.write_bytes(data)
    return str(target)

for name in ("gateway", "gateway.platforms", "hermes_cli"):
    stub(name, __path__=[])
stub("gateway.config", Platform=str)
stub("gateway.delivery_ledger", FLOOD_MARKER="[flood]", RECONNECTED_MARKER="[reconnected]", RECOVERED_MARKER="[recovered]")
stub("gateway.platforms._shared", get_scoped_secret=lambda key, default="": default)
stub("gateway.platforms.base", BasePlatformAdapter=BasePlatformAdapter, SendResult=SendResult,
     cache_image_from_bytes_async=cache_image_from_bytes_async, get_image_cache_dir=lambda: scratch)
stub("gateway.platforms.event", MessageEvent=MessageEvent, MessageType=MessageType)
stub("gateway.session", SessionSource=SessionSource)
stub("gateway.session_context", get_session_env=lambda key: None)
stub("hermes_cli.config", load_config_readonly=lambda: {})
stub("hermes_constants", get_hermes_home=lambda: scratch, profile_name_for_home=lambda home: "fixture")

spec = importlib.util.spec_from_file_location("ihome_native_stub", plugin / "__init__.py", submodule_search_locations=[str(plugin)])
package = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = package
spec.loader.exec_module(package)
adapter = sys.modules[spec.name + ".adapter"]

# Worker là nguồn của khoảng số ảnh và tập lý do (giống probe upstream).
assert (adapter._STATEMENT_PHOTO_MIN, adapter._STATEMENT_PHOTO_MAX) == (int(os.environ["STUB_PHOTO_MIN"]), int(os.environ["STUB_PHOTO_MAX"]))
assert set(adapter._STATEMENT_REASONS) == set(os.environ["STUB_REASONS"].split(","))
assert set(adapter._STATEMENT_SOFT_REASONS) == set(os.environ["STUB_SOFT_REASONS"].split(","))
assert not hasattr(adapter, "_STATEMENT_PHOTO_COUNT")

ORDER = "33333333-3333-4333-8333-333333333333"
rows = lambda n: [(index, "zimg_" + format(index + 1, "x") * 32, 200) for index in range(n)]
order_line = {n: adapter._statement_order_line({"statementOrderId": ORDER, "media": [{}] * n}, rows(n)) for n in range(0, 9)}
mismatched = adapter._statement_order_line({"statementOrderId": ORDER, "media": [{}] * 3}, rows(2))

class Cache:
    def issue(self, path, mime, size, sha256):
        return "zimg_" + sha256[:32]

adapter.connector_target = lambda config: "http://127.0.0.1:3000/mcp"
adapter._cache_for_dm = lambda *args: Cache()
JPEG = b"\xff\xd8\xff" + b"\x00" * 64
CHANNEL = {"accountId": "11111111-1111-4111-8111-111111111111", "ownUid": "100", "pairedUid": "200", "mainUid": "200",
           "profile": "fixture", "generation": "22222222-2222-4222-8222-222222222222"}

def instance():
    native = adapter.ZaloNativeAdapter.__new__(adapter.ZaloNativeAdapter)
    native._paired_uid, native._generation, native._profile, native._token = "200", CHANNEL["generation"], "fixture", "unused"
    native._channel, native.platform, native.events, native.acks = dict(CHANNEL), "zalo_personal", [], []
    async def request(route, body):
        native.acks.append(body)
        return {"status": body.get("status")}
    async def request_media(event_id, item):
        return JPEG
    async def handle_message(event):
        native.events.append(event)
    native._request, native._request_media, native.handle_message = request, request_media, handle_message
    return native

def media(n):
    return [{"index": index, "mime": "image/jpeg", "bytes": 67, "width": 640, "height": 480, "sha256": format(index + 1, "x") * 64}
            for index in range(n)]

def run(raw):
    native = instance()
    raw = {"id": "a" * 64, "messageId": "m1", "sentAt": 1765000000000, "senderUid": "200", **raw}
    asyncio.run(native._accept({"status": "message", **CHANNEL, "event": raw}))
    event = native.events[0]
    if raw.get("replyTo") is not None:
        return {"id": getattr(event, "reply_to_message_id", None), "quote": getattr(event, "reply_to_text", None),
                "own": getattr(event, "reply_to_is_own_message", False), "text": event.text, "control": event.allow_gateway_control,
                "prompt": event.channel_prompt}
    return {"text": event.text, "prompt": event.channel_prompt, "photos": len(event.media_urls), "ack": native.acks[-1]}

result = {"orderLine": {str(n): line for n, line in order_line.items()}, "mismatched": mismatched,
          "replies": [run({"text": "Viết ngắn lại giúp anh", "replyTo": v, "statementBatchStale": True})
                      for v in ({"messageId":"123", "text":"Bản A", "author":"assistant"},
                                {"messageId":"456", "text":"Bản B", "author":"user"},
                                {"unavailable":True}, {"messageId":"123","text":"Bản C","author":"third"})],
          "personal": [run({"text":q}) for q in ("Hôm nay ăn gì?", "Soạn giúp anh tin nhắc tiền phòng",
                        "Dịch câu hủy đợt này", "Tòa Vườn Lài còn phòng nào trống?", "Giá bao nhiêu?")],
          "constants": {"sale": adapter._PERSONAL_PROMPT, "cancel": adapter._CANCEL_PROMPT, "media": adapter._MEDIA_PROMPT, "unissued": adapter._STATEMENT_UNISSUED_PROMPT,
                        "order": adapter._STATEMENT_ORDER_PROMPT, "draft": adapter._STATEMENT_DRAFT_PROMPT,
                        "confirmed": adapter._STATEMENT_CONFIRMED_PROMPT, "body": adapter._STATEMENT_BODY,
                        "single": adapter._STATEMENT_SINGLE_RULE},
          "reasonLines": {code: adapter._statement_reason_line({"statementReason": code}) for code in adapter._STATEMENT_REASONS},
          "softLines": {code: adapter._statement_reason_line({"statementReason": code, "statementReasonSoft": True})
                        for code in adapter._STATEMENT_REASONS},
          "batchLines": {str(code): adapter._statement_batch_line({"statementBatchCode": code})
                         for code in ("BK-ACDEFH", "BK-34679Y", "BK-ACDEF0", "bk-ACDEFH", "BK-ACDEFHJ", "XT-ACDEFH", None, 7)},
          "batchOnPhoto": adapter._statement_batch_line({"statementBatchCode": "BK-ACDEFH", "media": [{}]}),
          "batchPrompt": adapter._STATEMENT_BATCH_PROMPT.format(code="BK-ACDEFH"),
          "stalePrompt": adapter._STATEMENT_STALE_PROMPT,
          "staleLines": {str(value): adapter._statement_stale_line({"statementBatchStale": value}) for value in (True, "true", 1, None)},
          "staleOnPhoto": adapter._statement_stale_line({"statementBatchStale": True, "media": [{}]}),
          "formatted": {"order": {str(n): adapter._STATEMENT_ORDER_PROMPT.format(order_id=ORDER, photos=n) for n in (1, 3, 6)},
                        "draft2": adapter._STATEMENT_DRAFT_PROMPT.format(order_id=ORDER, photos=2),
                        "confirmed": adapter._STATEMENT_CONFIRMED_PROMPT.format(order_id=ORDER)},
          "events": {
              "batch reply": run({"text": "huỷ đợt", "statementBatchCode": "BK-ACDEFH"}),
              "batch short": run({"text": "Hủy giúp anh", "statementBatchCode": "BK-ACDEFH"}),
              "batch summary": run({"text": "Tóm tắt đợt này", "statementBatchCode": "BK-ACDEFH"}),
              "batch code malformed": run({"text": "huỷ đợt", "statementBatchCode": "BK-ACDEF0"}),
              "plain": run({"text": "huỷ đợt"}),
              "stale reply": run({"text": "huỷ đợt", "statementBatchStale": True}),
              "stale and code": run({"text": "huỷ đợt", "statementBatchStale": True, "statementBatchCode": "BK-ACDEFH"}),
              "stale reply with typed code": run({"text": "BK-34679Y", "statementBatchStale": True}),
              "photos without statement intent": run({"parts": 3, "text": "chi 350k sửa vòi nước phòng 101 kèm ảnh hoá đơn", "media": media(2)}),
              **{f"order with {n} photos": run({"parts": n, "media": media(n), "statementOrderId": ORDER}) for n in (1, 3, 6, 7)},
              "draft with 2 photos": run({"parts": 3, "text": "lập phiếu chi theo bảng kê", "media": media(2),
                                          "statementOrderId": ORDER, "statementConfirm": True}),
              **{f"album of {n} photos": run({"parts": n, "media": media(n), "statementAlbum": True}) for n in (1, 6, 7)},
              "photo_limit": run({"parts": 7, "text": "lập phiếu chi theo bảng kê", "media": media(7), "statementReason": "photo_limit"}),
          },
          "restore": {str(n): adapter.ZaloNativeAdapter._restore_statement_album(instance(), {"statementOrderId": ORDER, "sentAt": 1765000000000,
                      "statementCachedPhotos": [{"photoRef": "zimg_" + "1" * 32, "sha256": "1" * 64, "mime": "image/jpeg", "bytes": 1}] * n})[2]
                      for n in (0, 7)}}
# ASCII JSON: -I bỏ qua PYTHONUTF8, stdout Windows có thể là cp1252.
print(json.dumps(result))
`;

test('Đợt 3b adapter: 1..6 photos per statement order, photo_limit, batch-code line and the cancel prompts (stubbed upstream modules)', {
  skip: python ? false : 'Requires Python 3.9+ (HERMES_TEST_PYTHON, python3 or python)',
}, () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-adapter-statement-'));
  try {
    const run = spawnSync(python, ['-I', '-B', '-', fileURLToPath(new URL('.', import.meta.url)), scratch], {
      input: HARNESS, encoding: 'utf8', windowsHide: true, timeout: 60000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        STUB_PHOTO_MIN: String(STATEMENT_PHOTO_MIN), STUB_PHOTO_MAX: String(STATEMENT_PHOTO_MAX),
        STUB_REASONS: STATEMENT_REASONS.join(','), STUB_SOFT_REASONS: STATEMENT_SOFT_REASONS.join(',') } });
    assert.equal(run.status, 0, `adapter harness failed: ${run.stderr}`);
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1));
    const order = '33333333-3333-4333-8333-333333333333';

    // _statement_order_line: 1..6 ảnh, mỗi ảnh đúng một mã; 0, 7, 8 ảnh hay số mã khác số ảnh ⇒ không có dòng lệnh.
    for (const [count, line] of Object.entries(result.orderLine))
      assert.equal(line, Number(count) >= 1 && Number(count) <= 6 ? `[Lệnh lập phiếu chi theo bảng kê: orderId=${order}]` : null, count);
    assert.equal(result.mismatched, null);

    // Sự kiện ảnh có mã lệnh: dòng lệnh + lời nhắc lệnh với SỐ ẢNH THẬT; 7 ảnh (worker lỗi / bị sửa) ⇒ không lệnh, lời nhắc chưa lập.
    const { events, constants } = result;
    for (const count of [1, 3, 6]) {
      const event = events[`order with ${count} photos`];
      assert.ok(event.text.endsWith(`[Lệnh lập phiếu chi theo bảng kê: orderId=${order}]`), count);
      assert.equal(event.photos, count);
      assert.equal(event.prompt, result.formatted.order[count], count);
      assert.ok(event.prompt.includes(`kèm ${count} ảnh`) && event.prompt.includes(`Đọc cả ${count} ảnh`)
        && event.prompt.includes(`đúng ${count} mã zimg_`), count);
    }
    const seven = events['order with 7 photos'];
    assert.ok(!seven.text.includes('[Lệnh lập phiếu chi') && seven.text.includes('[Lượt này chưa có lệnh bảng kê vì '), seven.text);
    assert.equal(seven.prompt, constants.unissued);
    assert.ok(events['draft with 2 photos'].text.endsWith(`[Lệnh lập phiếu chi theo bảng kê (lệnh lỏng): orderId=${order}]`));
    assert.equal(events['draft with 2 photos'].prompt, result.formatted.draft2);
    // tinKetQua chép nguyên văn, dòng mã đợt BK- vẫn là dòng cuối (worker chỉ đọc dòng cuối tin bot đã gửi).
    for (const prompt of [result.formatted.order[1], result.formatted.confirmed])
      assert.ok(prompt.includes('result.tinKetQua chép NGUYÊN VĂN, dòng cuối (mã đợt BK-) vẫn là dòng cuối'), prompt);
    assert.ok(result.formatted.confirmed.includes(`{"orderId": "${order}"}`));

    // Bằng chứng v3: adapter gửi mã ảnh trong ACK cho 1..6 ảnh, không bao giờ cho 7.
    for (const count of [1, 6]) assert.equal(events[`album of ${count} photos`].ack.statementPhotoRefs.length, count, count);
    assert.equal(events['album of 7 photos'].ack.statementPhotoRefs, undefined);
    assert.equal(events['album of 7 photos'].ack.status, 'accepted');

    // photo_limit: lý do cứng, một dòng «nguyên nhân; việc làm tiếp» nêu trần 6 ảnh (ảnh bảng kê và ảnh chuyển khoản); không mã nào mềm
    // ngoài no_photos.
    const limit = result.reasonLines.photo_limit;
    assert.equal(limit, '[Lượt này chưa có lệnh bảng kê vì lượt này có hơn 6 ảnh (một bảng kê nhận tối đa 6 ảnh, gồm ảnh bảng kê và ảnh ' +
      'chuyển khoản); gửi lại tối đa 6 ảnh trong một lần kèm câu lệnh. Không gọi expense.statement_create.]');
    assert.ok(events.photo_limit.text.endsWith(limit)); assert.equal(events.photo_limit.prompt, constants.unissued);
    for (const [code, line] of Object.entries(result.softLines)) assert.equal(line === null, code === 'no_photos', code);
    assert.ok(result.reasonLines.photo_count.includes('gửi lại 1 đến 6 ảnh'), result.reasonLines.photo_count);
    for (const [code, line] of Object.entries(result.reasonLines)) assert.doesNotMatch(line, /đúng 2 ảnh|hai ảnh/, code);
    // Khuôn Đợt 5 (#610): mỗi lý do = «nguyên nhân; việc làm tiếp» — đúng một dấu chấm phẩy, không dấu chấm trong câu.
    for (const [code, line] of Object.entries(result.reasonLines)) {
      const reason = line.slice('[Lượt này chưa có lệnh bảng kê vì '.length, -'. Không gọi expense.statement_create.]'.length);
      assert.equal(reason.split(';').length, 2, code); assert.ok(!reason.includes('.'), code);
    }

    // Mẫu lời nhắc: không còn hằng «2 ảnh»; totals.paid = tiền chuyển trên mọi ảnh chuyển khoản, null khi thiếu / không đọc được.
    for (const name of ['order', 'draft', 'confirmed', 'unissued']) assert.doesNotMatch(constants[name], /hai ảnh|đúng 2 ảnh|album/, name);
    assert.ok(!constants.confirmed.includes('{photos}'));
    assert.match(constants.body, /totals\.paid là tổng số tiền chuyển đọc được trên MỌI ảnh chuyển khoản/);
    assert.match(constants.body, /không lấy số thực trả \/ đã thanh toán in trên bảng kê/);
    assert.match(constants.body, /thì totals\.paid là null/);
    assert.ok(constants.unissued.includes('từ 1 đến 6 ảnh'));

    // Mã đợt: chỉ mã đúng khuôn trên tin chữ thuần; lời nhắc dùng đúng mã, không tự huỷ; câu nhắc chung «huỷ đợt» nằm trong lời nhắc thường.
    assert.deepEqual(result.batchLines, { 'BK-ACDEFH': '[Người gửi trả lời tin kết quả của đợt bảng kê mã BK-ACDEFH]',
      'BK-34679Y': '[Người gửi trả lời tin kết quả của đợt bảng kê mã BK-34679Y]', 'BK-ACDEF0': null, 'bk-ACDEFH': null, 'BK-ACDEFHJ': null,
      'XT-ACDEFH': null, None: null, 7: null });
    assert.equal(result.batchOnPhoto, null);
    assert.ok(result.batchPrompt.includes('"expense.statement_cancel"') && result.batchPrompt.includes('{"batchCode": "BK-ACDEFH"}'));
    assert.ok(result.batchPrompt.includes('KHÔNG tự huỷ') && result.batchPrompt.includes('confirmToken'));
    assert.equal(events['batch short'].prompt, constants.sale + ' ' + result.batchPrompt);
    assert.match(events['batch summary'].text, /BK-ACDEFH/);
    assert.doesNotMatch(events['batch summary'].prompt, /expense\.statement_cancel/);
    assert.deepEqual(events['batch reply'], { text: 'huỷ đợt\n[Người gửi trả lời tin kết quả của đợt bảng kê mã BK-ACDEFH]',
      prompt: constants.sale + ' ' + result.batchPrompt, photos: 0, ack: events['batch reply'].ack });
    assert.equal(events['batch reply'].ack.status, 'accepted');
    for (const name of ['batch code malformed', 'plain']) {
      assert.equal(events[name].text, 'huỷ đợt', name); assert.equal(events[name].prompt, constants.sale + ' ' + constants.cancel, name);
    }
    assert.ok(constants.cancel.includes('"expense.statement_cancel" với params {}') && constants.cancel.includes('{"batchCode": mã đã chọn}'));
    // Review #612 N3: Trả lời một tin bot không còn mã đợt ⇒ dòng + lời nhắc staleReply (không {} / không đoán mã); cờ chỉ nhận đúng true,
    // chỉ tin chữ thuần; có mã đợt thì dòng mã đợt thắng.
    const staleLine = '[Người gửi trả lời một tin của bot không còn mã đợt bảng kê]';
    assert.deepEqual(result.staleLines, { True: staleLine, true: null, 1: null, None: null });
    assert.equal(result.staleOnPhoto, null);
    assert.ok(result.stalePrompt.includes('{"staleReply": true}') && result.stalePrompt.includes('KHÔNG gọi với params {}'), result.stalePrompt);
    assert.deepEqual(events['stale reply'], { text: 'huỷ đợt\n' + staleLine, prompt: constants.sale + ' ' + result.stalePrompt, photos: 0,
      ack: events['stale reply'].ack });
    assert.deepEqual([events['stale and code'].text, events['stale and code'].prompt],
      ['huỷ đợt\n[Người gửi trả lời tin kết quả của đợt bảng kê mã BK-ACDEFH]', constants.sale + ' ' + result.batchPrompt]);
    // Review #612 lượt 2 Nit 1: Trả lời câu hỏi chọn đợt của bot (tin không mang mã ⇒ cờ tin cũ) bằng mã tự gõ ⇒ lời nhắc tin cũ cho gửi
    // batchCode = mã CHÍNH người gửi gõ; không có mã họ gõ ⇒ staleReply; không lấy mã từ tin của bot, không đoán.
    assert.ok(result.stalePrompt.includes('CHÍNH người gửi gõ một mã đợt BK-… trong tin này') &&
      result.stalePrompt.includes('với params {"batchCode": mã đó}; không có mã do chính họ gõ thì gọi với params {"staleReply": true}') &&
      result.stalePrompt.includes('không lấy mã từ tin của bot') && result.stalePrompt.includes('câu hỏi chọn đợt'), result.stalePrompt);
    assert.deepEqual([events['stale reply with typed code'].text, events['stale reply with typed code'].prompt],
      ['BK-34679Y\n' + staleLine, constants.sale + ' ' + result.stalePrompt]);
    // Việc chuyển từ review #611: ảnh kèm chữ không có ý bảng kê (worker không cấp lệnh, không lý do) ⇒ không dòng / lời nhắc bảng kê nào,
    // chỉ lời nhắc chung (luồng phiếu chi thường); không nhắc expense.statement_create.
    for (const event of result.personal) {
      assert.match(event.prompt, /trợ lý cá nhân/);
      assert.doesNotMatch(event.prompt, /crm_read_my_day|room_observe|statement_cancel|expense\.create/);
      assert.match(event.prompt, /câu hỏi nối tiếp/);
    }
    assert.deepEqual(result.replies.map(e => [e.id, e.quote, e.own, e.control]), [
      ['123', 'Bản A', true, false], ['456', 'Bản B', false, false], [null, null, false, false], [null, null, false, false],
    ]);
    for (const e of result.replies) {
      assert.equal(e.text, 'Viết ngắn lại giúp anh');
      assert.doesNotMatch(e.prompt, /staleReply|hủy đợt|bảng kê/);
      if (!e.id) assert.match(e.prompt, /Không xác minh được/);
    }
    const loose = events['photos without statement intent'];
    assert.equal(loose.photos, 2);
    assert.equal(loose.prompt, constants.sale + constants.media);
    assert.doesNotMatch(loose.text + loose.prompt, /chưa có lệnh bảng kê|statement_create|mã đợt/);

    // Review #612 lượt 2 (gộp #611): không lời nhắc nào gửi cho mô hình còn chỗ trống chưa điền kiểu {photos} / {order_id} / {code}
    // (ngoặc nhọn nguyên văn như params {} hay {"batchCode": …} là chữ thật). Lời nhắc «chưa có lệnh» không qua str.format.
    const PLACEHOLDER = /\{[A-Za-z_][A-Za-z0-9_]*\}/;
    assert.ok(!constants.unissued.includes('{photos}'), constants.unissued);
    // Câu chia luồng của #611 (một khoản ⇒ photos trong expense.create; nhiều khoản ⇒ lập trước rồi expense.attach_photos) + đuôi 1–6 ảnh
    // của 3b cùng nằm trong lời nhắc «chưa có lệnh» (probe media-statement-after kiểm lại trên upstream thật).
    const unissuedTail = constants.unissued.slice(constants.sale.length);
    assert.ok(constants.unissued.startsWith(constants.sale) && unissuedTail.includes('gửi photos ngay trong expense.create (phiếu và ảnh ghi cùng một lần)') &&
      unissuedTail.includes('nhiều khoản thì lập các phiếu trước rồi gắn ảnh theo mã phiếu bằng expense.attach_photos') &&
      unissuedTail.includes('gửi lại thì là từ 1 đến 6 ảnh (ảnh bảng kê, có thể kèm ảnh chuyển khoản)') && !unissuedTail.includes('sau khi ghi thì'),
    unissuedTail);
    for (const [name, event] of Object.entries(events)) assert.doesNotMatch(event.prompt ?? '', PLACEHOLDER, name);
    for (const [name, prompt] of Object.entries({ sale: constants.sale, unissued: constants.unissued, stale: result.stalePrompt,
      batch: result.batchPrompt, draft2: result.formatted.draft2, confirmed: result.formatted.confirmed, ...result.formatted.order }))
      assert.doesNotMatch(prompt, PLACEHOLDER, name);

    // Review #611 lượt 2: mọi lời nhắc có lệnh bảng kê (đúng mẫu / lỏng, 1..6 ảnh) dặn mô hình phân loại theo ảnh: MỘT hoá đơn / một
    // khoản ⇒ không gọi expense.statement_create, lập bằng expense.create kèm photos; bảng kê nhiều dòng ⇒ như 3a. Luật đứng TRƯỚC phần
    // đọc bảng kê, không nhắc expense.attach_photos (probe media-voucher), và chỉ nằm trong lời nhắc có lệnh.
    const single = constants.single;
    assert.ok(single.includes('MỘT khoản chi (không phải bảng kê nhiều dòng) thì KHÔNG gọi expense.statement_create') &&
      single.includes('lập MỘT phiếu chi bằng expense.create kèm photos') && single.includes('zalo_stage_voucher_photo'), single);
    assert.ok(!single.includes('expense.attach_photos') && !/[{}]/.test(single), single);
    for (const prompt of [...Object.values(result.formatted.order), result.formatted.draft2,
      ...[1, 3, 6].map(count => events[`order with ${count} photos`].prompt), events['draft with 2 photos'].prompt]) {
      assert.ok(prompt.includes(single), prompt);
      assert.ok(prompt.indexOf(single) < prompt.indexOf('Đọc cả '), prompt);
    }
    for (const name of ['sale', 'unissued', 'confirmed']) assert.ok(!constants[name].includes(single), name);
    assert.ok(!loose.prompt.includes(single) && !seven.prompt.includes(single));

    // Khôi phục bằng chứng: 0 hay 7 dòng ⇒ không xác minh được (không lệnh).
    for (const count of ['0', '7']) assert.deepEqual(result.restore[count], ['[Không xác minh được nhóm ảnh bảng kê.]'], count);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
