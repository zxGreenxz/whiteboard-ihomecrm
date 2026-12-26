// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  details, forSale, labels, objectId, pack, unpack, validate,
} from '../../supabase/functions/sale-deposit-inbox/deposit.ts';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const roomId = id(101);
const requestId = id(500);

describe('Phòng hiển thị trên link nộp hồ sơ', () => {
  it('chỉ công bố đúng trường và đúng tòa của phòng trống, sắp trống, pass', () => {
    const tier = { min_months: 6, max_months: 12, rate_percent: 25 };
    const room = (n, status_public, building_id = id(1)) => ({
      id: id(n), name: 'P' + n, building_id, status_public,
      sale_note: 'riêng', pass_contact_phone: 'riêng', rent_price: 1, images: ['riêng'], customer: 'riêng',
    });
    const payload = {
      contact: 'riêng', sale_policy: 'riêng',
      buildings: [
        { id: id(1), name: 'Tòa mẫu', code: 'TM', organization_id: id(9), public_contact_phone: 'riêng',
          image_terms: { water: 1, tiers: [{ ...tier, sale_bonus: 'riêng' }] } },
        { id: id(2), name: 'Tòa không có phòng hợp lệ' },
        { id: id(3), name: 'Tòa phụ' },
        { id: 'malformed', name: 'Sai mã tòa' },
      ],
      rooms: [
        { ...room(101, 'free'), code: 'A101' }, room(102, 'soon'), room(103, 'pass'),
        room(104, 'rented'), room(105, 'unknown'), room(106, 'locked'), room(107, null),
        room(201, 'rented', id(2)), room(301, 'free', id(3)), room(401, 'free', id(4)),
        room(501, 'free', 'malformed'), { ...room(502, 'free'), id: 'malformed' },
      ],
    };
    expect(forSale(payload)).toStrictEqual([
      { id: id(1), code: 'TM', name: 'Tòa mẫu', tiers: [tier], rooms: [
        { id: roomId, code: 'A101', status: 'free' },
        { id: id(102), code: 'P102', status: 'soon' },
        { id: id(103), code: 'P103', status: 'pass' },
      ] },
      { id: id(3), code: '', name: 'Tòa phụ', tiers: [], rooms: [
        { id: id(301), code: 'P301', status: 'free' },
      ] },
    ]);
  });

  it('phân biệt link không có quyền, dữ liệu lỗi và không còn phòng', () => {
    expect(() => forSale(null)).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => forSale({ buildings: [], rooms: null })).toThrow(expect.objectContaining({ status: 502 }));
    expect(forSale({ buildings: [], rooms: [] })).toEqual([]);
  });
});

const MB = 1024 * 1024;
const jpeg = new File([Uint8Array.of(255, 216, 255, 10, 0, 255, 217)], 'anh-rieng.jpg', { type: 'image/jpeg' });
const pdf = new File(['%PDF-1.4\nexample'], 'tep-rieng.pdf', { type: 'application/pdf' });
const fields = {
  customer: 'Khách mẫu', customerPhone: '+84 90 000 0000', identity: '000000000001',
  amount: '1500000',
  moveIn: '2028-02-29', bank: 'Ngân hàng mẫu', account: '00001234', holder: 'CHU TAI KHOAN MAU',
};

function form() {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  data.set('proofs', jpeg);
  return data;
}

describe('Kiểm tra thông tin hồ sơ và tệp đính kèm', () => {
  it.each([...Object.keys(fields), 'proofs'])('bắt buộc có %s', async name => {
    const data = form();
    data.delete(name);
    await expect(validate(data)).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ['customer', '  '], ['customerPhone', '0900000'], ['identity', '00000000001'],
    ['amount', ''], ['amount', '0'], ['amount', '-10000'], ['amount', '10.25'], ['amount', '1234567890123456'],
    ['identity', '0000000000012'], ['identity', 'A00000000001'], ['account', '12 34'],
    ['account', '123'], ['account', '0'.repeat(31)], ['holder', 'Ai\u202ethế'],
    ['moveIn', '2027-02-29'], ['topup', '2028-02-30'], ['topup', '2028-2-29'], ['topup', '2028-13-01'],
    ['note', 'x'.repeat(501)], ['bank', jpeg],
  ])('từ chối trường %s sai định dạng (ca %#)', async (key, value) => {
    const data = form();
    data.set(key, value);
    await expect(validate(data)).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ['proofs', 'chữ thay tệp'], ['proofs', new Blob([], { type: 'image/jpeg' })],
    ['proofs', new Blob(['PDF'], { type: 'application/pdf' })],
    ['transfers', new Blob([Uint8Array.of(0, 216, 255, 255, 217)], { type: 'image/jpeg' })],
    ['proofs', new Blob([Uint8Array.of(255, 216, 255, 255, 0)], { type: 'image/jpeg' })],
    ['qr', pdf], ['qr', new Blob([jpeg], { type: 'image/png' })],
  ])('từ chối tệp %s sai loại hoặc chữ ký (ca %#)', async (key, value) => {
    const data = form();
    data.set(key, value);
    await expect(validate(data)).rejects.toMatchObject({ status: 400 });
  });

  it.each([['proofs', 4], ['transfers', 4], ['qr', 1]])('kiểm số tệp %s riêng từng nhóm', async (key, limit) => {
    const data = form();
    data.delete(key);
    for (let n = 0; n < limit; n++) data.append(key, jpeg);
    const saved = details(await (await validate(data)).arrayBuffer());
    expect(saved.getAll(key)).toHaveLength(limit);
    data.append(key, jpeg);
    await expect(validate(data)).rejects.toMatchObject({ status: 400 });
  });

  it('nhận đúng 10 MB mỗi tệp và 20 MB tổng cộng, từ chối khi vượt dù một byte', async () => {
    const ten = new Blob(['%PDF-', new Uint8Array(10 * MB - 5)], { type: 'application/pdf' });
    const data = form();
    data.set('proofs', ten);
    data.set('transfers', ten);
    expect((await validate(data)).size).toBeGreaterThan(20 * MB);
    data.set('qr', jpeg);
    await expect(validate(data)).rejects.toMatchObject({ status: 413 });
    const single = form();
    single.set('proofs', new Blob([ten, 'x'], { type: ten.type }));
    await expect(validate(single)).rejects.toMatchObject({ status: 413 });
  });
});

describe('Tên đối tượng và dữ liệu riêng của hồ sơ', () => {
  const key = objectId(roomId, requestId, 'Tòa thử / A', 'P.101');
  it('giữ nhãn tiếng Việt và chỉ chấp nhận mã chuẩn, không cho truyền đường dẫn', () => {
    expect(key).not.toMatch(/[/\\]/);
    expect(labels(key)).toEqual({ building: 'Tòa thử / A', room: 'P.101' });
    for (const invalid of ['../' + key, key + '/../../khac', key + '\\khac', key + '%2Fkhac',
      key + '.khac', key + '.', key.replace(roomId, 'a'), key.replace(requestId, 'a')]) {
      expect(() => labels(invalid)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  it('đọc lại trọn bộ theo đúng đường dẫn, giữ số 0 đầu và loại bỏ tên tệp gốc', async () => {
    const data = form();
    data.append('proofs', pdf);
    data.append('transfers', pdf);
    data.append('qr', jpeg);
    data.set('topup', '2028-02-28');
    data.set('note', '  Chờ duyệt  ');
    data.set('status', 'approved');
    const secret = randomBytes(32).toString('base64');
    const path = id(1) + '/' + key;
    const encrypted = await (await pack(await validate(data), path, secret)).arrayBuffer();
    expect(Buffer.from(encrypted).includes(Buffer.from(fields.holder))).toBe(false);
    await expect(unpack(encrypted, id(2) + '/' + key, secret)).rejects.toMatchObject({ name: 'OperationError' });
    const restored = details(await unpack(encrypted, path, secret));
    for (const [name, value] of Object.entries(fields)) expect(restored.get(name)).toBe(value);
    expect(restored.get('topup')).toBe('2028-02-28');
    expect(restored.get('amount')).toBe('1500000');
    expect(restored.get('note')).toBe('Chờ duyệt');
    expect(restored.has('status')).toBe(false);
    for (const name of ['proofs', 'transfers', 'qr']) {
      const originals = data.getAll(name);
      const files = restored.getAll(name);
      expect(files).toHaveLength(originals.length);
      for (const [index, file] of files.entries()) {
        expect(file.name).not.toBe(originals[index].name);
        expect(file.type).toBe(originals[index].type);
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(await originals[index].arrayBuffer()));
      }
    }
  });
});
