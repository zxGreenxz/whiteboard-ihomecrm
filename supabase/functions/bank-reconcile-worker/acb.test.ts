import assert from 'node:assert/strict';
import { sha256 } from '../_shared/bank-events.ts';
import { normalize } from './normalize.ts';

const template = [
  'Kính gửi Quý khách hàng.',
  'ACB trân trọng thông báo tài khoản *12345678* của Quý khách đã thay đổi số ',
  'dư như sau:',
  'Số dư mới của tài khoản trên là: *1,900,000.00 VND* tính đến *09/10/2026*.',
  'Giao dịch mới nhất:Ghi có *+350,000.00 VND*.',
  'Nội dung giao dịch: *NGUYEN VAN A CHUYEN ',
  'TIEN PHONG 101.CT TU 99887766 TOI 12345678 TAI ACB GD 123456*.',
  'Cảm ơn Quý khách.',
  'Dear Customers,',
  'ACB respectfully updates your *12345678* account balance, as follows:',
  'Updated account balance: *1,900,000.00 VND* up to *09/10/2026*.',
  'Latest transaction: Credit *+350,000.00 VND*.',
  'Content: *NGUYEN VAN A CHUYEN TIEN PHONG 101*.',
  '18001234 (Miễn phí - Dành cho KH ưu tiên)',
].join('\n');
function email(body: string, from = 'ACB <mailalert@acb.com.vn>') {
  return { event: 'email.received', subject: 'ACB-Dich vu bao so du tu dong', from, body };
}

Deno.test('ACB Gmail · hai ngôn ngữ cho cùng một báo có, chỉ lấy tài khoản nhận và không đoán giờ', async () => {
  for (const body of [template, template.replaceAll('\n', '\r\n')]) {
    const result = await normalize(email(body));
    assert.deepEqual(result, {
      observation: {
        channel: 'email', senderRule: 'acb.com.vn', bankCode: 'ACB', tail4: '5678',
        accountTag: await sha256('ACB:12345678'), direction: 'in', amount: '350000',
        bankAt: null, precision: 'device', payerName: 'NGUYEN VAN A', roomCode: '101',
        balanceLabel: 'so_du_moi', refType: null, refCode: null,
      },
      balance: 1900000,
    });
    assert.doesNotMatch(JSON.stringify(result), /12345678|99887766|Dear Customers/);
  }
});

Deno.test('ACB Gmail · tin tiền ra và email không đúng địa chỉ không được dùng để gắn sổ', async () => {
  const debit = template.replace('Ghi có', 'Ghi nợ').replace('Credit', 'Debit').replaceAll('*+', '*-');
  assert.deepEqual(await normalize(email(debit)), { reason: 'out' });
  for (const from of ['acb@acb.com.vn', 'mailalert@acb.com.vn.invalid', 'ACB <mailalert@example.invalid>']) {
    assert('reason' in await normalize(email(template, from)));
  }
});

Deno.test('ACB Gmail · loại giao dịch thiếu căn cứ, hai phần không khớp hoặc có cảnh báo ngoài mẫu', async () => {
  for (const bad of [
    template.replace('Ghi có', 'Ghi nợ'),
    template.replace('Credit', 'Debit'),
    template.replace('Credit *+350', 'Credit *+450'),
    template.replace('your *12345678', 'your *92345678'),
    template.replace('up to *09', 'up to *10'),
    template.replace('balance: *1,900', 'balance: *2,900'),
    template.replace('tài khoản *12345678*', 'tài khoản *xxxx5678*'),
    template.split('Giao dịch mới nhất:')[0],
    template + '\nGiao dịch mới nhất:Ghi có *+300,000.00 VND*.',
    template + '\nLatest transaction: Credit *+350,000.00 VND*.',
    template + '\nGiao dịch mới nhất: Đang xử lý.',
    template + '\nGiao dịch thất bại',
    template + '\nXác nhận giao dịch bằng OTP 000000',
    template + '\nƯu đãi hoàn tiền 100.000 VND',
    template + '\nMiễn phí chuyển khoản',
    template + '\nGhi có +400,000 VND',
    template + '\nGhi nợ -300,000 VND',
    template + '\nDebit *-400,000.00 VND*',
    template + '\nPending',
    template + '\n' + 'x'.repeat(3100) + '\nGiao dịch thất bại',
    template + '\n' + 'x'.repeat(3100) + '\nGhi nợ -350,000 VND',
  ]) {
    assert('reason' in await normalize(email(bad)), 'unexpected decision for ' + bad.slice(-47));
  }
});
