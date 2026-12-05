// Ảnh giấy tờ chứng minh chỗ ở hợp pháp của toà (sổ hồng, hợp đồng thuê nhà nguyên căn...).
// Tải một lần, tool đính kèm cho mọi hồ sơ tạm trú của toà. Chỉ hiện khi toà đã có id.
import { QueryRegion } from '@/components/errors/QueryRegion';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { useBuildingOwnershipFiles, useDossierFileMutations } from '@/hooks/useResidenceDossierFiles';
import DossierImageUploader from './DossierImageUploader';

export interface BuildingOwnershipDocsProps { buildingId: string; buildingName?: string }

export default function BuildingOwnershipDocs({ buildingId, buildingName }: BuildingOwnershipDocsProps) {
  const { data: permissions } = useMyPermissions();
  const canEdit = canUse(permissions, 'buildings', 'edit');
  const canView = canEdit || canUse(permissions, 'customers', 'print');
  // Không có quyền thì đừng gọi: RLS vẫn chặn, nhưng request thừa và lỗi thừa.
  const files = useBuildingOwnershipFiles(canView ? buildingId : undefined);
  const { uploadPinned, remove } = useDossierFileMutations({ buildingId, buildingName });

  if (!canView) return null;

  return (
    <section className="space-y-2 rounded-md border p-3" aria-label="Giấy tờ chứng minh chỗ ở hợp pháp">
      <QueryRegion label="giấy tờ chỗ ở hợp pháp" queries={[files]} skeleton="lines" rows={2}>
      {/* key theo toà: ảnh chờ «Thử lại» của toà này không được theo sang toà khác. */}
      <DossierImageUploader key={buildingId} kind="OWNERSHIP" files={files.data ?? []} canEdit={canEdit}
        onUpload={uploadPinned} onRemove={remove.mutateAsync}
        hint="Dùng cho hồ sơ Đăng ký tạm trú trên Cổng DVC: tải một lần, đính kèm cho mọi khách của toà." />
      </QueryRegion>
    </section>
  );
}
