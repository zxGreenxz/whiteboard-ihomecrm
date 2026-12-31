// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import MaterialFlowChip from '../MaterialFlowChip';

const state = vi.hoisted(() => ({
  access: { ready: true, canView: true, canCreate: false, canEdit: false, canDelete: false },
  counts: { isLoading: false, isError: false, data: { counts: { voucher_new: 1, voucher_waiting: 1, voucher_issue: 1, jobs: 2 } } },
}));

vi.mock('@/hooks/materials/useMaterialFlow', () => ({
  useMaterialFlowAccess: () => state.access,
  useMaterialFlowCounts: () => state.counts,
}));

afterEach(() => {
  cleanup();
  state.access = { ready: true, canView: true, canCreate: false, canEdit: false, canDelete: false };
  state.counts = { isLoading: false, isError: false, data: { counts: { voucher_new: 1, voucher_waiting: 1, voucher_issue: 1, jobs: 2 } } };
});

it('hiện chip có số đếm và dẫn đến kho', () => {
  render(<MemoryRouter><MaterialFlowChip /></MemoryRouter>);
  const link = screen.getByRole('link', { name: 'Kho: 2 phiếu, 2 việc cần ghi' });
  expect(link.getAttribute('href')).toBe('/materials/inbox');
});

it('ẩn chip khi không có quyền hoặc không còn việc', () => {
  state.access = { ...state.access, canView: false };
  const { rerender } = render(<MemoryRouter><MaterialFlowChip /></MemoryRouter>);
  expect(screen.queryByRole('link')).toBeNull();
  state.access = { ...state.access, canView: true };
  state.counts = { ...state.counts, data: { counts: { voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 } } };
  rerender(<MemoryRouter><MaterialFlowChip /></MemoryRouter>);
  expect(screen.queryByRole('link')).toBeNull();
});
