// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  listCustomerDossierFiles: vi.fn(),
  listBuildingOwnershipFiles: vi.fn(),
  uploadDossierFile: vi.fn(),
  removeDossierFile: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('@/lib/residenceDossierFiles', async original => ({
  ...await original<typeof import('@/lib/residenceDossierFiles')>(),
  listCustomerDossierFiles: boundary.listCustomerDossierFiles,
  listBuildingOwnershipFiles: boundary.listBuildingOwnershipFiles,
  uploadDossierFile: boundary.uploadDossierFile,
  removeDossierFile: boundary.removeDossierFile,
}));
vi.mock('sonner', () => ({ toast: { error: boundary.toastError, success: vi.fn() } }));

import { DossierFileError } from '@/lib/residenceDossierFiles';
import { useCustomerDossierFiles, useDossierFileMutations, residenceDossierKeys } from '../useResidenceDossierFiles';

function wrapper(client: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useResidenceDossierFiles', () => {
  beforeEach(() => {
    boundary.listCustomerDossierFiles.mockReset().mockResolvedValue([{ id: 'f1', kind: 'CT01' }]);
    boundary.uploadDossierFile.mockReset().mockResolvedValue({ id: 'f2' });
    boundary.removeDossierFile.mockReset().mockResolvedValue(undefined);
    boundary.toastError.mockReset();
  });

  it('liệt kê ảnh của khách và làm mới sau khi tải lên', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => ({
      list: useCustomerDossierFiles('c1'),
      mut: useDossierFileMutations({ customerId: 'c1', buildingId: 'b1' }),
    }), { wrapper: wrapper(client) });

    await waitFor(() => expect(result.current.list.data).toEqual([{ id: 'f1', kind: 'CT01' }]));
    expect(boundary.listCustomerDossierFiles).toHaveBeenCalledWith('c1');

    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    await act(async () => { await result.current.mut.upload.mutateAsync({ kind: 'CT01', contractId: 'ct1', file }); });
    expect(boundary.uploadDossierFile).toHaveBeenCalledWith({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', contractId: 'ct1', file });
    await waitFor(() => expect(boundary.listCustomerDossierFiles).toHaveBeenCalledTimes(2));
    expect(client.getQueryState(residenceDossierKeys.building('b1'))).toBeUndefined();
  });

  it('tải lỗi vẫn làm mới danh sách để người dùng thấy ảnh đã lưu hay chưa', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { result } = renderHook(() => ({
      list: useCustomerDossierFiles('c1'),
      mut: useDossierFileMutations({ customerId: 'c1', buildingId: 'b1' }),
    }), { wrapper: wrapper(client) });
    await waitFor(() => expect(boundary.listCustomerDossierFiles).toHaveBeenCalledTimes(1));
    boundary.uploadDossierFile.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => {
      await result.current.mut.upload.mutateAsync({ kind: 'LEASE', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }) }).catch(() => undefined);
    });
    await waitFor(() => expect(boundary.listCustomerDossierFiles).toHaveBeenCalledTimes(2));
    expect(boundary.toastError).toHaveBeenCalled();
  });

  it.each(['CT01', 'OWNERSHIP'] as const)('hiện ảnh %s đúng danh sách dù lần đọc lại bị treo', async (kind) => {
    const client = new QueryClient();
    const refresh = vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => {}));
    const row = { id: 'f2', kind, building_id: 'b1', customer_id: kind === 'CT01' ? 'c1' : null };
    const key = kind === 'CT01' ? residenceDossierKeys.customer('c1') : residenceDossierKeys.building('b1');
    client.setQueryData(key, [{ id: 'f1' }, { id: 'f2' }]);
    boundary.uploadDossierFile.mockResolvedValueOnce(row);
    const { result } = renderHook(() => useDossierFileMutations({ buildingId: 'b1', customerId: 'c1' }), { wrapper: wrapper(client) });
    await act(async () => {
      await expect(result.current.upload.mutateAsync({ kind, file: new File(['x'], 'g.png') })).resolves.toEqual(row);
    });
    expect(client.getQueryData(key)).toEqual([{ id: 'f1' }, row]);
    expect(refresh).toHaveBeenCalled();
  });

  // `upload.mutateAsync` đọc scope MỚI NHẤT của hook. Ô ảnh giữ `uploadPinned` suốt một lượt nhiều
  // ảnh: người dùng đổi phòng giữa lượt thì ảnh còn lại vẫn phải ghi đúng toà/khách lúc chọn ảnh.
  it('uploadPinned giữ toà và khách của lúc tạo dù hook đã sang phòng khác; mutateAsync trần thì theo scope mới nhất', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const lamMoi = vi.spyOn(client, 'invalidateQueries');
    const { result, rerender } = renderHook(
      (scope: { customerId: string; buildingId: string; buildingName: string }) => useDossierFileMutations(scope),
      { wrapper: wrapper(client), initialProps: { customerId: 'c1', buildingId: 'toa-x', buildingName: 'Toà X' } },
    );
    const cuaPhongA = result.current.uploadPinned;
    rerender({ customerId: 'c1', buildingId: 'toa-y', buildingName: 'Toà Y' });

    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    await act(async () => { await cuaPhongA({ kind: 'CT01', contractId: 'hd-a', file }); });
    expect(boundary.uploadDossierFile).toHaveBeenLastCalledWith(
      { kind: 'CT01', contractId: 'hd-a', file, buildingId: 'toa-x', buildingName: 'Toà X', customerId: 'c1' });
    // Làm mới đúng danh sách của toà đã ghim, không phải toà đang chọn.
    expect(lamMoi).toHaveBeenCalledWith({ queryKey: residenceDossierKeys.building('toa-x') });
    expect(lamMoi).not.toHaveBeenCalledWith({ queryKey: residenceDossierKeys.building('toa-y') });

    await act(async () => { await result.current.upload.mutateAsync({ kind: 'CT01', contractId: 'hd-b', file }); });
    expect(boundary.uploadDossierFile).toHaveBeenLastCalledWith(
      { kind: 'CT01', contractId: 'hd-b', file, buildingId: 'toa-y', buildingName: 'Toà Y', customerId: 'c1' });
  });

  it('xoá mềm rồi làm mới; lỗi được toast', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { result } = renderHook(() => useDossierFileMutations({ buildingId: 'b1' }), { wrapper: wrapper(client) });
    await act(async () => { await result.current.remove.mutateAsync('f1'); });
    expect(boundary.removeDossierFile).toHaveBeenCalledWith('f1');

    boundary.uploadDossierFile.mockRejectedValueOnce(new DossierFileError('Ảnh tối đa 10MB.'));
    await act(async () => {
      await result.current.upload.mutateAsync({ kind: 'OWNERSHIP', file: new File(['x'], 'g.png', { type: 'image/png' }) }).catch(() => undefined);
    });
    expect(boundary.toastError).toHaveBeenCalledWith('Ảnh tối đa 10MB.');
  });
});
