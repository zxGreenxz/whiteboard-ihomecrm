// @vitest-environment jsdom
// Khối kho vật tư gắn vào màn tiền: khối hỏng thì chỉ khối đó ẩn, màn đang xem còn nguyên.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialReceiptSlot, VoucherMaterialSlot } from '../MaterialFlowSlots';

const khoi = vi.hoisted(() => ({ hong: true, daVe: [] as string[] }));
vi.mock('../VoucherMaterialBlock', () => ({
  default: ({ voucherId }: { voucherId: string }) => {
    khoi.daVe.push(voucherId);
    if (khoi.hong) throw new Error('khối hỏng');
    return <p>Khối kho của {voucherId}</p>;
  },
}));
vi.mock('../MaterialReceiptHost', () => ({
  default: ({ formClosed }: { formClosed: boolean }) => {
    khoi.daVe.push(`khung ${formClosed}`);
    if (khoi.hong) throw new Error('khung hỏng');
    return <p>Khung tự mở</p>;
  },
}));

const man = () => (
  <main>
    <p>Chi tiết phiếu chi</p>
    <VoucherMaterialSlot voucherId="pc-1" typeIds={['loai-nuoc']} />
    <MaterialReceiptSlot formClosed />
  </main>
);

beforeEach(() => {
  khoi.hong = true;
  khoi.daVe = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('khối kho gắn vào màn tiền', () => {
  it('khối chạy được thì hiện, nhận đúng tham số', async () => {
    khoi.hong = false;
    render(man());
    await waitFor(() => expect(screen.getByText('Khối kho của pc-1')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Khung tự mở')).toBeTruthy());
    expect(khoi.daVe).toEqual(expect.arrayContaining(['pc-1', 'khung true']));
  });

  it('khối hỏng: màn chi tiết vẫn đọc được, không hiện thẻ lỗi', async () => {
    render(man());
    await waitFor(() => expect(khoi.daVe).toEqual(expect.arrayContaining(['pc-1', 'khung true'])));
    expect(screen.getByText('Chi tiết phiếu chi')).toBeTruthy();
    expect(document.body.textContent?.trim()).toBe('Chi tiết phiếu chi');
  });
});
