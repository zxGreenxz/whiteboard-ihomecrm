// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowChip from '@/components/materials/flow/MaterialFlowChip';
import { datLaiMayChu, hien, mayChu } from '@/components/materials/flow/__tests__/mayChuKhoGia';
import { phieu, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import MaterialsPage from '../MaterialsPage';

vi.mock('@/lib/materials/flowApi', async () => (await import('@/components/materials/flow/__tests__/mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('@/components/materials/flow/__tests__/mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async original => ({
  ...(await original<typeof import('@/hooks/materials/useMaterialFlow')>()),
  useMaterialFlowAccess: (await import('@/components/materials/flow/__tests__/mayChuKhoGia')).quyenGia,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/materials/flow/MaterialFlowInbox', () => ({ default: () => null }));
vi.mock('@/components/materials/MaterialsListContent', () => ({ default: () => null }));
vi.mock('@/components/materials/MaterialPurchasesContent', () => ({ default: () => null }));
vi.mock('@/components/materials/MaterialUsagesContent', () => ({ default: () => null }));
vi.mock('@/components/materials/MaterialAdjustmentsContent', () => ({ default: () => null }));

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('MaterialsPage', () => {
  it('điện thoại có ba cột, năm tab cao từ 40 px và hiện đủ số 12', async () => {
    mayChu.phieu = Array.from({ length: 12 }, (_, i) => phieu({ id: `pc-${i}` }));
    hien(<MaterialsPage />, '/materials/inbox');
    expect((await screen.findByRole('tab', { name: 'Cần ghi 12' })).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tablist').classList.contains('max-md:grid-cols-3')).toBe(true);
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) {
      expect(tab.classList.contains('max-md:min-h-10')).toBe(true);
      expect(tab.querySelector('svg')?.classList.contains('max-md:hidden')).toBe(true);
    }
    expect(screen.getByText(/nhập.*phiếu chi.*xuất.*công việc/i).classList.contains('max-md:hidden')).toBe(true);
  });

  it('chip dẫn tới Cần ghi giữ một dòng và cùng chiều cao với nút Thợ khi hai số đều lớn', async () => {
    mayChu.phieu = Array.from({ length: 123 }, (_, i) => phieu({ id: `pc-${i}` }));
    mayChu.viec = Array.from({ length: 456 }, (_, i) => viec({ id: `cv-${i}` }));
    hien(<MaterialFlowChip />);
    const chip = await screen.findByRole('link', { name: 'Kho: 123 phiếu, 456 việc cần ghi' });
    expect(chip.getAttribute('href')).toBe('/materials/inbox');
    expect(chip.classList.contains('min-h-9')).toBe(true);
    expect(chip.classList.contains('whitespace-nowrap')).toBe(true);
  });
});
