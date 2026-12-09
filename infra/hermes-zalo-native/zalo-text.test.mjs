// Đợt 5 lời thoại (09/12/2026): bộ lọc markdown TẤT ĐỊNH ở đường gửi ra của adapter (zalo_text.py). Chạy chính mô-đun Python (không cần
// Hermes): mô-đun không nhập gì ngoài thư viện chuẩn. Ca thật Hermes + bridge (adapter.send gửi chữ đã lọc) ở upstream-probe.py (CI).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { statementConfirmLine, statementPreviewText, statementResultText } from '../hermes-broker/expense-statement-receipt.mjs';
import { STATEMENT_REASONS, STATEMENT_SOFT_REASONS, statementPreviewLine } from '../../worker/lib/hermes-native-statement.js';
import { NATIVE_PHOTO_ERRORS } from '../../worker/lib/hermes-native-media.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
// Python ≥ 3.10 (ảnh Hermes ghim, ubuntu-24.04 của CI, máy Windows chỉ có `python`). Không có ⇒ ĐỎ, không bỏ qua: thiếu runtime không phải
// bằng chứng.
function python() {
  for (const exe of [process.env.HERMES_TEST_PYTHON, 'python3', 'python'].filter(Boolean)) {
    const probe = spawnSync(exe, ['-I', '-B', '-c', 'import sys; print(sys.version_info >= (3, 10))'], { encoding: 'utf8', windowsHide: true });
    if (probe.status === 0 && probe.stdout.trim() === 'True') return exe;
  }
  assert.fail('Cần Python ≥ 3.10 (python3 hoặc python) để chạy zalo_text.py');
}
const ascii = value => JSON.stringify(value).replace(/[\u007f-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
const RUNNER = 'import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom zalo_text import zalo_plain_text\n'
  + 'print(json.dumps([zalo_plain_text(text) for text in json.load(sys.stdin)], ensure_ascii=True))';
/** Lọc cả lô trong MỘT tiến trình Python (-I: không đọc biến môi trường / thư mục hiện hành; -B: không ghi __pycache__ vào repo). */
function filterAll(texts) {
  const run = spawnSync(python(), ['-I', '-B', '-c', RUNNER, HERE], { input: ascii(texts), encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.length, texts.length);
  return out;
}
function expectAll(cases) {
  const out = filterAll(cases.map(([input]) => input));
  cases.forEach(([input, want, label], index) => assert.equal(out[index], want, `${label ?? ''}\n${JSON.stringify(input)}`));
}

test('bỏ từng ký hiệu markdown: **, __, `, tiêu đề #, bảng |, khối ``` / ~~~, link [nhãn](url)', () => {
  expectAll([
    ['**Đã lập** 3 phiếu chi', 'Đã lập 3 phiếu chi', '**'],
    ['**Tổng:** 1.550.000 đ', 'Tổng: 1.550.000 đ', '** có dấu câu trong cặp'],
    ['__Lưu ý__: kiểm lại dòng 2', 'Lưu ý: kiểm lại dòng 2', '__'],
    ['Phiếu `PC-2612-0101` đã vào sổ', 'Phiếu PC-2612-0101 đã vào sổ', '` một cặp'],
    ['Mã ```XT-ACDE34``` còn hiệu lực', 'Mã XT-ACDE34 còn hiệu lực', '``` trên cùng một dòng là chữ, không phải khối'],
    ['```XT-ACDE34``` là mã xem trước', 'XT-ACDE34 là mã xem trước', '``` đầu dòng kèm chữ không mở khối'],
    ['lẻ ` một dấu', 'lẻ  một dấu', '` lẻ'],
    ['# Kết quả\n## Chi tiết ##\n###### Sáu\nnội dung', 'Kết quả\nChi tiết\nSáu\nnội dung', 'tiêu đề'],
    ['| Dòng | Số tiền |\n|---|---:|\n| 1 | 1.200.000 đ |\n| 2 | **350.000 đ** |\nHết.',
      'Dòng · Số tiền\n1 · 1.200.000 đ\n2 · 350.000 đ\nHết.', 'bảng có kẻ'],
    ['| Toà | Ghi chú |\n| :--- | --- |\n| A_1 | a \\| b |\n| B |  |', 'Toà · Ghi chú\nA_1 · a | b\nB', 'bảng: | thoát, ô rỗng'],
    ['Xem:\n```\n- Dòng 1: Sửa vòi · 350.000 đ\n**giữ nguyên trong khối**\n```\nHết', 'Xem:\n- Dòng 1: Sửa vòi · 350.000 đ\n**giữ nguyên trong khối**\nHết', 'khối ```'],
    ['```text\nabc\n```', 'abc', 'khối có tên ngôn ngữ'],
    ['~~~\nabc\n~~~~', 'abc', 'khối ~~~ (dòng đóng dài hơn)'],
    ['````\n```\nbên trong\n````', '```\nbên trong', 'rào 4 dấu: dòng ``` bên trong là chữ'],
    ['```\nchưa đóng **x**\n`y`', 'chưa đóng **x**\n`y`', 'khối không đóng: phần sau giữ nguyên'],
    ['Xem [phiếu PC_01](https://crm.example.test/p/PC_01?a=1&b=__x__) nhé', 'Xem phiếu PC_01: https://crm.example.test/p/PC_01?a=1&b=__x__ nhé', 'link markdown'],
    ['[https://crm.example.test/a](https://crm.example.test/a)', 'https://crm.example.test/a', 'nhãn trùng link'],
    ['**xem https://crm.example.test/x_y**', 'xem https://crm.example.test/x_y', '** bọc link'],
    ['**a**\r\n# b\r\nc', 'a\r\nb\r\nc', 'xuống dòng CRLF giữ nguyên'],
  ]);
});

test('không làm hỏng: số tiền, mã phiếu, XT-, gạch dưới trong tên, gạch đầu dòng, link, # dính chữ, xuống dòng', () => {
  const same = [
    'Trả lời "ok" vào tin này để lập 3 phiếu chi, tổng 1.550.000 đ, ngày lập 09/12/2026 · mã XT-ACDE34',
    'Tổng 1.200.000 đ; 1,5 m³; 2*3 = 6; giảm 10%',
    // Mã ảnh ghép lúc chạy (secret-scan quét mọi nhánh: không để chuỗi hex dài dạng literal).
    `Ảnh zimg_${'0123456789abcdef'.repeat(2)}, tên nguyen_van_a, tệp PC__01_A, biến a__b c__ d`,
    '- Dòng 1: Sửa vòi · 350.000 đ · Toà A / phòng 101 · hạng mục Sửa chữa · sổ Sổ TK\n- Dòng 2: Điện · 1.200.000 đ',
    '1. Bước một\n2. Bước hai',
    '#101 phòng trống, phòng #102 cũng trống',
    'Link: https://crm.example.test/__init__/a*b*c?x=1_2 xem nhé',
    'Phòng 101 | 102 | 103',
    '---\nHết\n\n\nDòng cách hai dòng trống\n',
    '  thụt lề giữ nguyên  ',
    'Xác nhận cọc 0A1B2C3D4E5F · Phòng 101',
    'INV-2026-01930, PT409, PC2611428',
  ];
  expectAll(same.map(text => [text, text]));
});

test('cố ý KHÔNG lọc (giữ nguyên): *nghiêng*, «* » đầu dòng, _nghiêng_, ~~gạch~~, > trích dẫn, \\ thoát, bảng không | đầu dòng', () => {
  const kept = ['*nghiêng*', '* mục một\n* mục hai', '_nghiêng_', '~~gạch~~', '> trích dẫn', '\\*không phải nghiêng\\*', 'a | b\nc | d'];
  expectAll(kept.map(text => [text, text]));
  // *** … ***: bỏ cặp ** bên trong, còn lại *…* (nghiêng không lọc).
  expectAll([['***đậm nghiêng***', '*đậm nghiêng*']]);
});

test('tin máy chủ dựng (tinXemTruoc, tinKetQua, dòng xác nhận) đi qua nguyên văn; bọc ``` / ** thì chỉ bỏ ký hiệu, worker vẫn nhận đúng dòng xác nhận', () => {
  const rows = [
    { sourceRow: 1, building: 'Toà Mẫu_A', room: '101', amount: 1200000, content: 'Sửa máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ TK' },
    { sourceRow: 2, building: 'Toà Mẫu_A', amount: 350000, content: 'Thay vòi #2', category: 'Sửa chữa', cashbook: 'Sổ TK' },
  ];
  const incomes = [{ sourceRow: 3, building: 'Toà Mẫu_A', amount: 200000, content: 'Bán máy cũ', category: 'Thu khác', cashbook: 'Sổ TK' }];
  const base = { voucherCount: 2, totals: { count: 2, expense: 1500000 }, voucherDate: '2026-12-09', rows,
    duplicates: [{ sourceRow: 2, code: 'PC-2612-0001', voucherDate: '2026-12-01' }], incomes, incomeTotal: 200000 };
  const texts = [];
  for (const incomeMode of ['create', 'skipped']) {
    const preview = { ...base, incomeMode };
    preview.line = statementConfirmLine(preview, '2026-12', 'XT-ACDE34');
    texts.push(statementPreviewText(preview, '2026-12'));
  }
  const voucher = (sourceRow, amount, approvalStatus, postingStatus) => ({ sourceRow, voucherId: `00000000-0000-4000-8000-00000000000${sourceRow}`,
    code: `PC-2612-010${sourceRow}`, amount, approvalStatus, postingStatus, photoCount: 2 });
  texts.push(statementResultText({ vouchers: [voucher(1, 1200000, 'APPROVED', 'POSTED'), voucher(2, 350000, 'PENDING', 'DRAFT')],
    incomeMode: 'create', incomeVouchers: [voucher(3, 200000, 'APPROVED', 'POSTED')], cashbooks: ['Sổ TK', 'Kho VP_Chung'], photoCount: 2, askedRows: [2] }));
  texts.push(statementResultText({ vouchers: [voucher(1, 1200000, 'APPROVED', 'POSTED')], incomeMode: 'skipped', incomesSkipped: 1, photoCount: 2 }));
  const line = texts[0].split('\n').at(-1);
  const wrapped = [`\`\`\`\n${texts[0]}\n\`\`\``, `**${line}**`, `Bản xem trước:\n\`${line}\``];
  const out = filterAll([...texts, ...wrapped]);
  texts.forEach((text, index) => assert.equal(out[index], text, `nguyên văn ${index}`));
  assert.equal(out[texts.length], texts[0]);
  assert.equal(out[texts.length + 1], line);
  assert.equal(out[texts.length + 2], `Bản xem trước:\n${line}`);
  // Worker nhận dòng xác nhận trên chữ adapter thật sự gửi (đã lọc).
  for (const sent of out.slice(texts.length)) assert.equal(statementPreviewLine(sent), line);
  assert.equal(statementPreviewLine(wrapped[1]), null, 'chưa lọc thì ** làm hỏng dòng xác nhận');
});

test('tất định; không ký hiệu thì trả nguyên; adapter móc bộ lọc vào đúng MỘT chỗ (send) và vẫn băm chữ gốc cho mã yêu cầu', () => {
  const inputs = ['**a** `b`\n| x | y |\n|---|---|', 'không có ký hiệu nào', ''];
  assert.deepEqual(filterAll(inputs), filterAll(inputs));
  assert.deepEqual(filterAll(inputs.slice(1)), inputs.slice(1));
  const adapter = readFileSync(new URL('./adapter.py', import.meta.url), 'utf8');
  assert.equal(adapter.match(/zalo_plain_text\(/g)?.length, 1);
  const send = adapter.slice(adapter.indexOf('    async def send('), adapter.indexOf('    def _send_retry_is_final('));
  assert.match(send, /text = zalo_plain_text\(content\)/);
  assert.match(send, /json\.dumps\(\[self\._generation, str\(reply_to\), content\]/);
  assert.match(send, /"requestId": request_id, "text": text\}/);
});

// Bảng câu theo mã lý do của adapter (adapter.py nhập Hermes nên không nạp được ở đây: đọc đúng các phép gán ở cấp mô-đun bằng ast rồi
// tính giá trị, không chạy phần còn lại của tệp). Ca Hermes thật (dòng lý do của từng mã, mã mềm) ở upstream-probe.py media-statement-after.
const TABLES = 'import ast, json, sys\nnames = {"_STATEMENT_PHOTO_COUNT", "_STATEMENT_REASONS", "_STATEMENT_SOFT_REASONS", "_MEDIA_ERRORS", '
  + '"_MEDIA_UNREADABLE", "_CRM_OFF"}\nfound = {}\nfor node in ast.parse(open(sys.argv[1], encoding="utf-8").read()).body:\n'
  + '    if isinstance(node, ast.Assign) and len(node.targets) == 1 and getattr(node.targets[0], "id", None) in names:\n'
  + '        found[node.targets[0].id] = eval(compile(ast.Expression(node.value), "adapter.py", "eval"), {"__builtins__": {}}, dict(found))\n'
  + 'print(json.dumps({key: sorted(value) if isinstance(value, set) else value for key, value in found.items()}, ensure_ascii=True))';
test('câu theo mã lý do: mỗi mã của worker đúng một câu «nguyên nhân; việc cần làm tiếp», không ký hiệu markdown, không thuật ngữ «kênh»', () => {
  const run = spawnSync(python(), ['-I', '-B', '-c', TABLES, fileURLToPath(new URL('./adapter.py', import.meta.url))],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  const tables = JSON.parse(run.stdout);
  // Không mã nào rơi câu mặc định: tập mã của adapter = tập của worker (adapter bỏ qua mã lạ, không có câu chung).
  assert.deepEqual(Object.keys(tables._STATEMENT_REASONS).sort(), [...STATEMENT_REASONS].sort());
  assert.deepEqual(tables._STATEMENT_SOFT_REASONS, [...STATEMENT_SOFT_REASONS].sort());
  assert.deepEqual(Object.keys(tables._MEDIA_ERRORS).sort(), [...NATIVE_PHOTO_ERRORS].sort());
  const texts = Object.values(tables._STATEMENT_REASONS);
  assert.equal(new Set(texts).size, texts.length, 'hai mã cùng một câu');
  for (const [code, text] of Object.entries(tables._STATEMENT_REASONS)) {
    const parts = text.split('; ');
    assert.equal(parts.length, 2, `${code}: một nguyên nhân rồi một việc cần làm tiếp`);
    assert(parts.every(part => part.trim().length >= 8), code);
    assert(!/[.`*#|_\n]|kênh|chưa kết nối được CRM/.test(text), `${code}: ${text}`);
  }
  // Ca thật 08/12: Trả lời tới khi kết nối Zalo vừa gắn lại cũng mang server_unavailable ⇒ câu không đổ lỗi cho CRM, chỉ cách gửi lại.
  assert.match(tables._STATEMENT_REASONS.server_unavailable, /gián đoạn.*chưa ghi gì; gửi lại/);
  for (const text of [...Object.values(tables._MEDIA_ERRORS), tables._MEDIA_UNREADABLE, tables._CRM_OFF])
    assert(text.length > 0 && !/[`*#|_\n[\]]/.test(text), text);
});
