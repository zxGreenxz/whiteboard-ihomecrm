// @vitest-environment jsdom
// Hộp Chi/Hoàn tác/Huỷ gửi phiên bản phiếu nào: đủ mới để bấm liền hai lần không bị báo nhầm, đủ cũ để người khác sửa thì bị chặn.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { docDanhSachNut } from '@/lib/thuChi/hopDong';
import { usePhienBanCacPhieu, usePhienBanLucMo } from '../usePhienBanLucMo';

const dong = { id: 'v1', approval_version: 2, posting_version: 1, total_amount: 500_000 };
const traLoi = (approvalVersion: number, postingVersion: number, amount = 500_000) => docDanhSachNut([
  { voucherId: 'v1', state: 'DA_CHI', approvalVersion, postingVersion, amount, pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true } },
]);
const mo = (data?: ReturnType<typeof traLoi>, isFetching = false) =>
  renderHook((p: { data?: ReturnType<typeof traLoi>; isFetching: boolean }) => usePhienBanLucMo(dong, p), { initialProps: { data, isFetching } });
const gui = (a: number, p: number) => ({ expectedApprovalVersion: a, expectedPostingVersion: p });

describe('usePhienBanLucMo', () => {
  it('vừa chi xong, dòng chưa tải lại: gửi phiên bản máy chủ trả; đang tải lại câu cũ thì chờ câu mới', () => {
    const { result, rerender } = mo(traLoi(2, 1), true);
    rerender({ data: traLoi(3, 2), isFetching: false });
    expect(result.current.phienBan).toEqual(gui(3, 2));
  });

  it('hộp đang mở mà người khác hoàn tác rồi chi lại, hoặc sửa phiếu: vẫn gửi phiên bản lúc mở để bị từ chối', () => {
    const chiLai = mo(traLoi(2, 1));
    chiLai.rerender({ data: traLoi(4, 3), isFetching: false });
    expect(chiLai.result.current.phienBan).toEqual(gui(2, 1));
    // Sửa người nhận: chỉ phiên bản duyệt tăng.
    const sua = mo(traLoi(3, 1));
    expect(sua.result.current.phienBan).toEqual(gui(2, 1));
  });

  it('bị từ chối rồi thì lần bấm sau tính theo câu trả lời mới', () => {
    const { result, rerender } = mo(traLoi(2, 1));
    rerender({ data: traLoi(4, 3), isFetching: true });
    act(() => result.current.chotLai());
    expect(result.current.phienBan).toEqual(gui(2, 1));
    rerender({ data: traLoi(4, 3), isFetching: false });
    expect(result.current.phienBan).toEqual(gui(4, 3));
  });

  it('câu trả lời lúc mở đứng yên: ô nào khoá trong biểu mẫu Sửa không đổi giữa chừng', () => {
    const lucMo = traLoi(2, 1);
    const { result, rerender } = mo(lucMo);
    rerender({ data: traLoi(4, 3), isFetching: false });
    expect(result.current.nutLucMo).toBe(lucMo.v1);
  });

  it('không có phiếu đơn (chi nhiều phiếu): không gửi phiên bản', () => {
    expect(renderHook(() => usePhienBanLucMo(null, { data: traLoi(3, 2) })).result.current).toMatchObject({ phienBan: {}, nutLucMo: null });
  });
});

describe('usePhienBanCacPhieu', () => {
  it('chốt phiên bản mọi phiếu ở câu trả lời đầu; phiếu máy chủ chưa trả lời thì lấy của dòng; từ chối xong mới tính lại', () => {
    const khac = { id: 'v2', approval_version: 7, posting_version: 4, total_amount: 900 };
    const { result, rerender } = renderHook((p: { data?: ReturnType<typeof traLoi>; isFetching: boolean }) => usePhienBanCacPhieu([dong, khac], p), { initialProps: { data: traLoi(3, 2), isFetching: false } });
    const v2 = { voucherId: 'v2', ...gui(7, 4) };
    expect(result.current.phienBan).toEqual([{ voucherId: 'v1', ...gui(3, 2) }, v2]);
    rerender({ data: traLoi(5, 4), isFetching: false });
    expect(result.current.phienBan).toEqual([{ voucherId: 'v1', ...gui(3, 2) }, v2]);
    act(() => result.current.chotLai());
    expect(result.current.phienBan).toEqual([{ voucherId: 'v1', ...gui(5, 4) }, v2]);
  });
});
