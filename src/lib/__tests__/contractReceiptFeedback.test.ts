import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { invoiceFailureMessage } from '../invoiceFeedback';

// Trang lập hoá đơn đã mở trước khi đổi web vẫn chỉ nhận code, hint và message của máy chủ.
const file = readdirSync('supabase/migrations').find(name => name.endsWith('_contract_receipt_foundation.sql'))!;
const sql = readFileSync('supabase/migrations/' + file, 'utf8');
const errors = [...sql.matchAll(/RAISE EXCEPTION '([^']+)'[^;]*?USING\s+ERRCODE\s*=\s*'([^']+)',\s*HINT\s*=\s*'([^']+)'/g)];

it.each([
  ['22023', 'invoice_deposit_due', 'HD-11', 'Hoá đơn HD-11 còn thiếu tiền cọc. Tải lại trang, bỏ nợ cũ của tờ đó rồi thu ở chính tờ đó.'],
  ['PT409', 'invoice_old_debt', '', 'Trang đang mở là bản cũ. Tải lại trang rồi lập lại hoá đơn.'],
  ['PT409', 'contract_balance_changed', '', 'Công nợ vừa đổi, tải lại.'],
  ['PT409', 'contract_payment_duplicate', '', 'Trùng hợp đồng, ngày và số tiền. Xác minh giao dịch khác trước khi thu.'],
  ['PT409', 'contract_receipt_order', 'PT-12', 'Huỷ lần thu mới hơn PT-12 trước.'],
  ['PT409', 'contract_receipt_method', '', 'Không đổi sổ riêng một phần. Kiểm tra và huỷ cả đợt nếu cần.'],
])('web nhận đúng nguyên câu từ SQL %s %s', (code, rule, number, expected) => {
  const hint = 'job_rule:' + rule;
  const match = errors.find(([, , state, name]) => state === code && name === hint);
  expect(match, hint).toBeDefined();
  const message = match![1].replace('%', number);
  expect(invoiceFailureMessage({ code, hint, message }, 'ghi hoá đơn')).toBe(expected);
});
