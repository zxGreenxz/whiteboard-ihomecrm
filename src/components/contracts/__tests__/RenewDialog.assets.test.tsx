// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { RenewDialog } from '../RenewDialog';
import { handoverRecord, handoverState, resetHandoverState } from './assetHandoversFixture';

const permissions = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
const recordDialog = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useAssetHandovers', async () => (await import('./assetHandoversFixture')).assetHandoverHooks);
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => permissions }));
vi.mock('@/hooks/useContractOperations', () => ({ useRenewContract: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('@/components/assets/handover/RecordAssetHandoverDialog', () => ({ RecordAssetHandoverDialog: (props: unknown) => { recordDialog(props); return null; } }));

const contract = { id: 'hop-dong', room_id: 'phong', room: { name: '101', building_id: 'toa' }, start_date: '2026-01-01', end_date: '2026-12-31', rent_price: 4_000_000, total_deposit: 4_000_000,
  expected_move_out_date: null, updated_at: '2026-09-28T00:00:00+00:00' } as ContractWithRelations;
const show = (c = contract) => render(<RenewDialog open onOpenChange={vi.fn()} contract={c} />);
const note = 'Hợp đồng này chưa có danh sách tài sản.';
beforeEach(() => { resetHandoverState(); recordDialog.mockClear(); permissions.data = { __superadmin: true }; });
afterEach(cleanup);

it('chưa có danh sách tài sản: nhắc một dòng, mở được hộp khai, vẫn gia hạn được', () => {
  show();
  expect(screen.getByText(note)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Gia hạn' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Khai tài sản' }));
  expect(recordDialog).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, contractId: 'hop-dong', roomId: 'phong', type: 'CHECK_IN' }));
});

it('đã có danh sách, chưa tới ngày bắt đầu hoặc không có quyền lập thì không nhắc', () => {
  handoverState.records = [handoverRecord({ room_id: 'phong', type: 'AGREED' })];
  show();
  expect(screen.queryByText(note)).toBeNull();
  cleanup();
  handoverState.records = [];
  show({ ...contract, start_date: '2099-01-01' });
  expect(screen.queryByText(note)).toBeNull();
  cleanup();
  permissions.data = {};
  show();
  expect(screen.queryByText(note)).toBeNull();
});

it('đọc danh sách hỏng thì cho tải lại, không chặn gia hạn', () => {
  handoverState.failed = true;
  show();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Gia hạn' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  expect(handoverState.refetch).toHaveBeenCalledOnce();
});
