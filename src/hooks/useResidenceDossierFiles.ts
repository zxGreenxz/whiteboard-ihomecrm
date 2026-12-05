// Hook dữ liệu cho ảnh hồ sơ tạm trú: danh sách theo khách / theo toà và
// mutation tải lên / xoá mềm. Lỗi đã là tiếng Việt (DossierFileError) → toast thẳng.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  listBuildingOwnershipFiles, listCustomerDossierFiles, luuHanHopDong, removeDossierFile, uploadDossierFile,
  DossierFileError, type DossierKind, type ResidenceDossierFile,
} from '@/lib/residenceDossierFiles';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { recordWriteMessage } from '@/lib/recordWriteOutcome';
import { friendlyError } from '@/lib/friendlyError';
import type { UploadProgress } from '@/lib/storage/resilientUpload';

const dossierError = (error: unknown, operation: string) => error instanceof FinancialWorkflowError ? recordWriteMessage(error, operation) : error instanceof DossierFileError
  ? error.message
  : friendlyError(error, `Chưa ${operation}`, { operation }).description;

export const residenceDossierKeys = {
  customer: (customerId: string) => ['residence-dossier-files', 'customer', customerId] as const,
  building: (buildingId: string) => ['residence-dossier-files', 'building', buildingId] as const,
};

export function useCustomerDossierFiles(customerId: string | undefined) {
  return useQuery<ResidenceDossierFile[], Error>({
    queryKey: residenceDossierKeys.customer(customerId ?? ''),
    queryFn: () => listCustomerDossierFiles(customerId as string),
    enabled: !!customerId,
  });
}

export function useBuildingOwnershipFiles(buildingId: string | undefined) {
  return useQuery<ResidenceDossierFile[], Error>({
    queryKey: residenceDossierKeys.building(buildingId ?? ''),
    queryFn: () => listBuildingOwnershipFiles(buildingId as string),
    enabled: !!buildingId,
  });
}

export interface DossierUploadInput { kind: DossierKind; contractId?: string; file: File; onProgress?: (progress: UploadProgress) => void }

/** Ảnh thuộc về đâu: toà, và khách (với ảnh giấy tờ của khách). */
export interface DossierScope { customerId?: string; buildingId: string; buildingName?: string; customerName?: string }

/** `pinned` = phạm vi chốt lúc bắt đầu lượt gửi (xem `uploadPinned`); thiếu thì theo scope hiện tại của hook. */
type DossierUploadVariables = DossierUploadInput & { pinned?: DossierScope };

export function useDossierFileMutations(scope: DossierScope) {
  const queryClient = useQueryClient();
  const invalidateFor = async (target: DossierScope) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: residenceDossierKeys.building(target.buildingId) }),
      target.customerId
        ? queryClient.invalidateQueries({ queryKey: residenceDossierKeys.customer(target.customerId) })
        : Promise.resolve(),
    ]);
  };
  const invalidate = () => invalidateFor(scope);
  const upload = useMutation<ResidenceDossierFile, Error, DossierUploadVariables>({
    mutationFn: ({ pinned, ...input }) => {
      const target = pinned ?? scope;
      return uploadDossierFile({
        ...input, buildingId: target.buildingId, customerId: target.customerId,
        buildingName: target.buildingName, customerName: target.customerName,
      });
    },
    onSuccess: (saved) => {
      const key = saved.kind === 'OWNERSHIP'
        ? residenceDossierKeys.building(saved.building_id)
        : saved.customer_id && residenceDossierKeys.customer(saved.customer_id);
      if (key) queryClient.setQueryData<ResidenceDossierFile[]>(key, (files = []) =>
        [...files.filter(file => file.id !== saved.id), saved]);
    },
    // Ảnh có biên nhận hiện ngay; truy vấn nền đối chiếu lại toàn bộ danh sách cả khi ghi lỗi.
    onSettled: (_saved, _error, input) => { void invalidateFor(input.pinned ?? scope); },
    onError: (error) => toast.error(dossierError(error, 'tải ảnh hồ sơ tạm trú')),
  });
  // `upload.mutateAsync` luôn đọc scope MỚI NHẤT của hook. Hàm này ghim toà và khách của lần
  // render tạo ra nó. Ô ảnh giữ nó suốt một lượt nhiều ảnh, nên người dùng đổi «Phòng kê khai»
  // giữa lượt thì các ảnh còn lại vẫn ghi đúng toà lúc chọn ảnh — không ra dòng hồ sơ mang toà
  // của phòng mới với hợp đồng của phòng cũ, kể cả khi ô ảnh đã bị khung chờ dỡ khỏi màn hình.
  const uploadPinned = (input: DossierUploadInput) => upload.mutateAsync({ ...input, pinned: scope });
  const remove = useMutation<void, Error, string>({
    mutationFn: (id) => removeDossierFile(id),
    onSettled: invalidate,
    onError: (error) => toast.error(dossierError(error, 'xóa ảnh hồ sơ tạm trú')),
  });
  const luuHan = useMutation<void, Error, { id: string; from: string; to: string; nguon?: 'ocr' | 'manual' }>({
    mutationFn: ({ id, from, to, nguon }) => luuHanHopDong(id, from, to, nguon),
    onSuccess: invalidate,
    onError: (error) => toast.error(dossierError(error, 'lưu thời hạn hợp đồng')),
  });
  return { upload, uploadPinned, remove, luuHan };
}
