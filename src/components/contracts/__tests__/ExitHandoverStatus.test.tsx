// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractExitCase } from '@/lib/contractExitCases';
import { ExitHandoverStatus } from '../assets/ExitHandoverStatus';
import { assetLine, handoverRecord, handoverState, resetHandoverState } from './assetHandoversFixture';

const recordDialog = vi.hoisted(() => vi.fn());
vi.mock('@/components/assets/handover/RecordAssetHandoverDialog', () => ({ RecordAssetHandoverDialog: (props: unknown) => { recordDialog(props); return <div role="dialog" />; } }));
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));

const exitCase = { id: 'exit', room_at_handover_id: 'phong-cu', room_name: '101', customer_name: 'Khách A', actual_move_out_on: '2026-09-29', created_at: '2026-09-29T03:00:00Z' } as ContractExitCase;
const show = (canRecord = true) => render(<ExitHandoverStatus contractId="contract" exitCase={exitCase} canRecord={canRecord} />);
const checkOut = (over: Parameters<typeof handoverRecord>[0]) => handoverRecord({ type: 'CHECK_OUT', room_id: 'phong-cu', lines: [assetLine('Tủ lạnh', { result: 'MISSING', affected_quantity: 1 })], ...over });

beforeEach(() => { resetHandoverState(); recordDialog.mockClear(); });
afterEach(cleanup);

it('chưa có biên bản: mở được hộp lập, điền đúng phòng lúc trả và ngày khách đi', () => {
  // Biên bản lần chuyển khỏi chính phòng này trước đó, và biên bản mang mã hồ sơ khác, không phải của hồ sơ này.
  handoverState.records = [checkOut({ id: 'chuyen', created_at: '2026-05-01T03:00:00Z' }), checkOut({ id: 'khac', created_at: '2026-10-01T03:00:00Z', exit_case_id: 'ho-so-khac' })];
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Lập biên bản trả phòng' }));
  expect(recordDialog).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, contractId: 'contract', roomId: 'phong-cu', type: 'CHECK_OUT', defaultDate: '2026-09-29' }));
});

it('không được lập thì chỉ thấy tình trạng', () => {
  show(false);
  expect(screen.getByText(/chưa có biên bản kiểm đồ khách trả/)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([['mang mã hồ sơ, dù ghi sớm hơn', { exit_case_id: 'exit', created_at: '2026-09-29T02:00:00Z' }], ['không mang mã, ghi sau hồ sơ', { created_at: '2026-09-29T03:00:05Z' }]])(
  'đã có biên bản %s: hiện biên bản, không mời lập nữa', (_name, over) => {
    handoverState.records = [checkOut(over)];
    show();
    expect(screen.getByText(/1 món, 1 mất/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lập biên bản trả phòng' })).toBeNull();
  });

it('tải hỏng thì nói rõ và cho tải lại', () => {
  handoverState.failed = true;
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  expect(handoverState.refetch).toHaveBeenCalledOnce();
});
