// @vitest-environment jsdom
// Ca review 04/12/2026: khách có hai phòng ở HAI TOÀ. Đang gửi một lượt 2 ảnh ở phòng A thì đổi
// «Phòng kê khai» sang phòng B. Ảnh chỗ ở hợp pháp của toà B tải lần đầu ⇒ QueryRegion hiện khung
// chờ và DỠ ô ảnh khỏi màn hình, nhưng vòng gửi cũ vẫn chạy. Hook đọc scope mới nhất, nên trước
// khi ghim phạm vi (`uploadPinned`) ảnh thứ hai bị ghi với toà của B và hợp đồng của A.
//
// Chạy thật: khối hồ sơ, QueryRegion, ô ảnh, hook và TanStack Query. Chỉ thay tầng đọc/ghi.
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  uploadDossierFile: vi.fn(),
  listCustomerDossierFiles: vi.fn(),
  listBuildingOwnershipFiles: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));
vi.mock('@/lib/residenceDossierFiles', async original => ({
  ...await original<typeof import('@/lib/residenceDossierFiles')>(),
  uploadDossierFile: io.uploadDossierFile,
  listCustomerDossierFiles: io.listCustomerDossierFiles,
  listBuildingOwnershipFiles: io.listBuildingOwnershipFiles,
}));
vi.mock('@/lib/ct01DownloadService', () => ({
  loadCT01Tenancies: async () => [
    { roomId: 'r-a', roomNumber: '101', contractId: 'hd-a', building: { id: 'toa-x', name: 'Toà X', organization_id: 'o1' } },
    { roomId: 'r-b', roomNumber: '205', contractId: 'hd-b', building: { id: 'toa-y', name: 'Toà Y', organization_id: 'o1' } },
  ],
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: () => true }));
vi.mock('@/hooks/useLeaseTermOcr', () => ({ useLeaseTermOcr: () => ({ han: null, trangThai: 'khong-doc-duoc', docLai: vi.fn() }) }));
vi.mock('@/hooks/useResidenceRegistrations', () => ({
  useCustomerRegistrations: () => ({ data: [], status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: () => undefined }),
  useGhiHoSoTamTru: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));
vi.mock('@/components/customers/CT01DownloadButton', () => ({ default: () => null }));
vi.mock('../TamTruDvcButton', () => ({ default: () => null }));
vi.mock('../LeaseTermBadge', () => ({ default: () => null }));
vi.mock('../RegistrationManualEntry', () => ({ default: () => null }));
vi.mock('../RegistrationHistory', () => ({ default: () => null }));
vi.mock('../ResidenceDeregistrationSection', () => ({ default: () => null }));

import ResidenceDossierSection from '../ResidenceDossierSection';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('đổi sang phòng ở toà khác giữa lượt (ô ảnh bị khung chờ dỡ đi): ảnh còn lại vẫn ghi đúng toà và hợp đồng của phòng lúc chọn ảnh', async () => {
  io.listCustomerDossierFiles.mockResolvedValue([]);
  // Toà X đã có dữ liệu; toà Y còn đang tải lần đầu.
  io.listBuildingOwnershipFiles.mockImplementation((buildingId: string) =>
    buildingId === 'toa-y' ? new Promise(() => {}) : Promise.resolve([]));
  let xong: (row: unknown) => void = () => {};
  io.uploadDossierFile
    .mockImplementationOnce(() => new Promise((resolve) => { xong = resolve; }))
    .mockResolvedValue({ id: 'f2', kind: 'CT01', building_id: 'toa-x', customer_id: 'u1' });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ResidenceDossierSection customer={{ id: 'u1', full_name: 'Khách Hai Phòng' } as never} />
    </QueryClientProvider>,
  );

  const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
  const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
  fireEvent.change(await screen.findByLabelText(/chọn tệp tờ khai/i), { target: { files: [a, b] } });
  await waitFor(() => expect(io.uploadDossierFile).toHaveBeenCalledTimes(1));
  expect(io.uploadDossierFile.mock.calls[0][0]).toMatchObject({ kind: 'CT01', file: a, contractId: 'hd-a', buildingId: 'toa-x', customerId: 'u1' });

  fireEvent.change(screen.getByLabelText('Phòng kê khai tạm trú'), { target: { value: 'r-b' } });
  // Đúng ca cần kiểm: khung chờ thay cả khối, ô ảnh đang gửi không còn trên màn hình.
  await waitFor(() => expect(screen.queryByLabelText(/chọn tệp tờ khai/i)).toBeNull());
  expect(io.listBuildingOwnershipFiles).toHaveBeenCalledWith('toa-y');

  xong({ id: 'f1', kind: 'CT01', building_id: 'toa-x', customer_id: 'u1' });
  await waitFor(() => expect(io.uploadDossierFile).toHaveBeenCalledTimes(2));
  expect(io.uploadDossierFile.mock.calls[1][0]).toMatchObject({
    kind: 'CT01', file: b, contractId: 'hd-a', buildingId: 'toa-x', buildingName: 'Toà X', customerId: 'u1',
  });
});
