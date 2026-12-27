import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { invoiceFailureMessage } from '../invoiceFeedback';

const file = readdirSync('supabase/migrations').find(name => name.endsWith('_ghi_nhan_tien_du_vao_doanh_thu.sql'))!;
const sql = readFileSync('supabase/migrations/' + file, 'utf8');
const errors = [...sql.matchAll(/RAISE EXCEPTION '([^']+)'[^;]*?USING\s+ERRCODE\s*=\s*'([^']+)',\s*HINT\s*=\s*'([^']+)'/g)];

it.each(['Huỷ hoá đơn thì phiếu tự huỷ.', 'Khôi phục hoá đơn thì phiếu tự có lại.'])('gỡ và khôi phục theo hoá đơn, %s', suffix => {
  const message = 'Phiếu này đi theo hoá đơn HD01. ' + suffix;
  const match = errors.find(([, text]) => text.replace('%', 'HD01') === message);
  expect(match?.slice(2)).toEqual(['P0001', 'job_rule:credit_voucher']);
  expect(invoiceFailureMessage({ code: match![2], hint: match![3], message }, 'sửa phiếu')).toBe(message);
});

it.each([
  ['credit_limit', '3.000.000', 'Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa 3.000.000đ.'],
  ['profit_month_closed', '12/2026', 'Lợi nhuận tháng 12/2026 đã chốt, chưa thể ghi nhận tiền dư.'],
  ['profit_month_closed', '01/2027', 'Lợi nhuận tháng 01/2027 đã chốt, chưa thể huỷ ghi nhận tiền dư.'],
  ['profit_month_closed', '27/12/2026,12/2026', 'Phiếu ghi nhận tiền dư lập ngày 27/12/2026. Lợi nhuận tháng 12/2026 đã chốt. Nhờ chủ mở khoá tháng đó rồi huỷ lại.'],
])('hiện đủ lời từ chối %s với %s', (reason, values, expected) => {
  const hint = 'job_rule:' + reason;
  const match = errors.find(([, format, code, name]) => {
    const args = values.split(',');
    return code === 'PT409' && name === hint && format.replace(/%/g, () => args.shift() ?? '') === expected;
  });
  expect(match, expected).toBeDefined();
  const error = { code: match![2], hint: match![3], message: expected };
  for (const operation of ['tạo hoá đơn', 'huỷ hoá đơn', 'huỷ các hoá đơn', 'khôi phục hoá đơn']) {
    expect(invoiceFailureMessage(error, operation)).toBe(expected);
  }
});
