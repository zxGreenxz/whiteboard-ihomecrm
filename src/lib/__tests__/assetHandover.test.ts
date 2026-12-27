import { describe, expect, it } from 'vitest';
import {
  assetLinesError, assetLinesForPrint, assetLinesPayload, currentHandover, emptyAssetLine, latestCheckOut, parseAssetLines, receivedHandover, returnLines, suggestedAssetLines, suggestedCharges,
  type AssetHandoverRecord, type AssetLine,
} from '../assetHandover';

const line = (over: Partial<AssetLine> = {}): AssetLine => ({ ...emptyAssetLine(), asset_id: 'a1', name: 'Tủ lạnh', ...over });
const record = (over: Partial<AssetHandoverRecord>): AssetHandoverRecord => ({
  id: 'h', contract_id: 'c', room_id: 'r1', type: 'CHECK_IN', handover_date: '2026-12-01', created_at: '2026-12-01T03:00:00Z', room_name: null, building_name: null,
  customer_name: null, actor_name: null, notes: null, lines: [], photos: [], voided_at: null, void_reason: null, exit_case_id: null, ...over,
});

describe('parseAssetLines', () => {
  it('đọc bản chụp, chuỗi JSON của trợ lý và chữ gõ tay; phần không hiểu thì bỏ', () => {
    expect(parseAssetLines({ version: 1, items: [{ asset_id: 'a1', name: ' Giường ', quantity: 2, condition: 'FAIR', result: 'MISSING', affected_quantity: 1 }, null, { quantity: 1 }] }))
      .toEqual([{ asset_id: 'a1', name: 'Giường', quantity: 2, unit: 'cái', condition: 'FAIR', note: '', result: 'MISSING', affected_quantity: 1 }]);
    expect(parseAssetLines('{"items":["1 bàn","2 ghế"]}').map(l => l.name)).toEqual(['1 bàn', '2 ghế']);
    expect(parseAssetLines('tủ, giường').map(l => l.name)).toEqual(['tủ, giường']);
    for (const raw of [null, undefined, 5, {}, '', [], '{"a":1}']) expect(parseAssetLines(raw)).toEqual([]);
    expect(parseAssetLines([{ name: 'Bàn', quantity: -3, condition: 'LẠ', unit: '' }])[0]).toMatchObject({ quantity: 1, condition: 'GOOD', unit: 'cái' });
  });
});

describe('assetLinesError và payload', () => {
  it('danh sách trống gửi được; dòng sai báo đúng dòng', () => {
    expect(assetLinesError([])).toBeNull();
    expect(assetLinesError([line()])).toBeNull();
    expect(assetLinesError([line(), line({ asset_id: null, name: ' ' })])).toContain('dòng 2');
    for (const quantity of [0, 1.5, Number.NaN, 10_000]) expect(assetLinesError([line({ quantity })])).toContain('số lượng');
    expect(assetLinesError([line(), line()])).toContain('đã có ở dòng trên');
    expect(assetLinesError([line({ quantity: 2, result: 'MISSING', affected_quantity: 3 })])).toContain('mất phải từ 1 tới 2');
    expect(assetLinesError(Array.from({ length: 201 }, () => line({ asset_id: null })))).toContain('200');
  });

  it('chỉ biên bản trả phòng mới mang kết quả kiểm; dòng thêm rồi bỏ trống không gửi', () => {
    const lines = [line({ result: 'DAMAGED', affected_quantity: 1 }), emptyAssetLine()];
    expect(assetLinesPayload(lines, 'CHECK_IN')).toEqual([{ asset_id: 'a1', name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'GOOD', note: '' }]);
    expect(assetLinesPayload(lines, 'CHECK_OUT')).toEqual([{ asset_id: 'a1', name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'GOOD', note: '', result: 'DAMAGED', affected_quantity: 1 }]);
    expect(assetLinesPayload(returnLines([line()]), 'CHECK_OUT')).toEqual([expect.objectContaining({ result: 'OK', affected_quantity: 0 })]);
  });
});

describe('chọn biên bản hiệu lực', () => {
  it('biên bản nhận thắng danh sách theo hợp đồng; bỏ bản đã huỷ, phòng khác, biên bản trả', () => {
    const agreed = record({ id: 'agreed', type: 'AGREED', handover_date: '2026-12-20' });
    const first = record({ id: 'first' });
    const redo = record({ id: 'redo', created_at: '2026-12-01T05:00:00Z' });
    const noise = [record({ id: 'other', room_id: 'r2', handover_date: '2026-12-24' }), record({ id: 'out', type: 'CHECK_OUT', handover_date: '2026-11-24' })];
    expect(currentHandover([agreed, ...noise], 'r1')?.id).toBe('agreed');
    expect(currentHandover([agreed, first, redo, ...noise], 'r1')?.id).toBe('redo');
    expect(currentHandover([first, { ...redo, voided_at: '2026-12-02' }], 'r1')?.id).toBe('first');
    expect(currentHandover(noise, 'r1')).toBeNull();
    expect(latestCheckOut([first, ...noise], 'r1')?.id).toBe('out');
  });
  it('trả phòng rồi thì khách không còn giữ danh sách, nhưng bản đã nhận vẫn tra được để in', () => {
    const received = record({ id: 'nhan', handover_date: '2026-12-01', created_at: '2026-12-01T01:00:00Z' });
    const out = record({ id: 'tra', type: 'CHECK_OUT', handover_date: '2026-12-01', created_at: '2026-12-01T02:00:00Z' });
    expect(currentHandover([received, out], 'r1')).toBeNull();
    expect(receivedHandover([received, out], 'r1')?.id).toBe('nhan');
    expect(currentHandover([received, { ...out, voided_at: '2026-12-02' }], 'r1')?.id).toBe('nhan');
    expect(currentHandover([received, out, record({ id: 'nhan-lai', handover_date: '2026-12-20', created_at: '2026-12-20T03:00:00Z' })], 'r1')?.id).toBe('nhan-lai');
  });
  it('trong một hợp đồng thì bản lập sau thắng, kể cả khi ghi ngày lùi', () => {
    const received = record({ id: 'nhan', handover_date: '2026-12-25', created_at: '2026-12-25T01:00:00Z' });
    const outBackdated = record({ id: 'tra', type: 'CHECK_OUT', handover_date: '2026-12-24', created_at: '2026-12-25T02:00:00Z' });
    expect(currentHandover([received, outBackdated], 'r1')).toBeNull();
    const fixedDate = record({ id: 'sua-ngay', handover_date: '2026-12-01', created_at: '2026-12-25T03:00:00Z' });
    expect(currentHandover([received, fixedDate], 'r1')?.id).toBe('sua-ngay');
    expect(receivedHandover([received, fixedDate], 'r1')?.id).toBe('sua-ngay');
  });
  it('giữa các khách của phòng thì theo ngày trả: bản lập bù cho khách cũ không đè lần trả sau nó', () => {
    const newer = record({ id: 'khach-sau', type: 'CHECK_OUT', handover_date: '2026-12-20', created_at: '2026-12-20T01:00:00Z' });
    const late = record({ id: 'lap-bu', type: 'CHECK_OUT', handover_date: '2026-12-01', created_at: '2026-12-25T01:00:00Z' });
    expect(latestCheckOut([late, newer], 'r1')?.id).toBe('khach-sau');
  });
});

describe('danh sách gợi ý theo phòng', () => {
  const assets = [
    { id: 'a1', name: 'Tủ lạnh', quantity: 1, condition: 'GOOD', updated_at: '2026-04-26T00:00:00Z' },
    { id: 'a2', name: 'Ghế', quantity: 4, condition: null, updated_at: '2026-04-26T00:00:00Z' },
    { id: 'a3', name: 'Rèm', quantity: 1, condition: 'FAIR', updated_at: '2026-04-26T00:00:00Z' },
  ];
  const out = record({ type: 'CHECK_OUT', lines: [line({ result: 'DAMAGED', affected_quantity: 1 }), line({ asset_id: 'a2', name: 'Ghế', quantity: 4, result: 'MISSING', affected_quantity: 1 }),
    line({ asset_id: 'a3', name: 'Rèm', result: 'MISSING', affected_quantity: 1 })] });

  it('chưa có lần trả nào thì theo kho; có thì món hư thành Hỏng, món mất trừ bớt', () => {
    expect(suggestedAssetLines(assets, null).lines.map(l => [l.name, l.quantity, l.condition])).toEqual([['Tủ lạnh', 1, 'GOOD'], ['Ghế', 4, 'GOOD'], ['Rèm', 1, 'FAIR']]);
    const next = suggestedAssetLines(assets, out);
    expect(next.lines.map(l => [l.name, l.quantity, l.condition])).toEqual([['Tủ lạnh', 1, 'BROKEN'], ['Ghế', 3, 'GOOD']]);
    expect(next.notes).toHaveLength(3);
    expect(next.lines.every(l => l.result === undefined)).toBe(true);
  });

  it('món đã sửa trong kho sau lần trả thì theo kho', () => {
    const fixed = [{ ...assets[0], updated_at: '2026-12-05T00:00:00+00:00' }];
    expect(suggestedAssetLines(fixed, out)).toEqual({ lines: [expect.objectContaining({ condition: 'GOOD' })], notes: [] });
  });
});

it('dòng đề xuất trừ cọc để 0 đồng, chỉ cho món hư hoặc mất', () => {
  expect(suggestedCharges([line({ result: 'OK' }), line({ result: 'DAMAGED', affected_quantity: 1 }), line({ name: 'Ghế', quantity: 4, result: 'MISSING', affected_quantity: 2 })]))
    .toEqual([{ name: 'Đền hư: Tủ lạnh (1 cái)', amount: 0 }, { name: 'Đền mất: Ghế (2 cái)', amount: 0 }]);
});

it('bản in dùng nhãn tiếng Việt kèm ghi chú', () => {
  expect(assetLinesForPrint([line({ condition: 'FAIR', note: 'trầy cửa' }), emptyAssetLine()])).toEqual([{ name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'Khá, trầy cửa' }]);
});
