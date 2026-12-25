import { AssetLinesEditor } from '@/components/assets/handover/AssetLinesEditor';
import AttachmentUpload from '@/components/income-expenses/AttachmentUpload';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { MAX_ASSET_PHOTOS, withoutBlankLines } from '@/lib/assetHandover';
import { vnTodayISO } from '@/lib/vnDate';
import { flattenFieldErrors } from '@/lib/formErrors';

import type { ContractFormState } from './useContractFormState';

type AssetsSectionProps = Pick<
  ContractFormState,
  'form' | 'assets' | 'authUser' | 'selectedRoomId' | 'isDraftMode' | 'readonlySupportSchedule'
> & { onAttachmentPending?: (pending: boolean) => void };

/** Hợp đồng ký từ bản nháp chỉ ký được khi đã tới ngày nhận phòng, nên nháp luôn thành biên bản nhận phòng. */
function whatHappensNext(startDate: string | undefined, isDraftMode: boolean): string {
  if (!startDate) return 'Đồ giao cho khách, ghi kèm theo hợp đồng này.';
  if (isDraftMode || startDate <= vnTodayISO()) return 'Ký xong là lập biên bản nhận phòng với danh sách này. Kho của phòng đổi theo nếu bạn có quyền sửa tài sản.';
  return 'Ngày bắt đầu chưa tới nên chỉ ghi danh sách theo hợp đồng. Tới ngày nhận phòng, vào chi tiết hợp đồng để xác nhận.';
}

/** ===== Tài sản bàn giao ===== Chỉ hiện khi tạo mới hoặc soạn nháp. */
export function AssetsSection({ form, assets, authUser, selectedRoomId, isDraftMode, readonlySupportSchedule, onAttachmentPending }: AssetsSectionProps) {
  const locked = !!readonlySupportSchedule;
  const problem = flattenFieldErrors(form.formState.errors).assets;
  const { lines } = assets;
  const clearProblem = () => { if (problem) form.clearErrors('assets' as never); };

  return (
    <div className="space-y-4" data-field-name="assets">
      <div className="border-b pb-2">
        <h3 className="text-sm font-semibold text-foreground">Tài sản bàn giao</h3>
        <p className="mt-1 text-xs text-muted-foreground">{whatHappensNext(form.watch('start_date'), isDraftMode)}</p>
      </div>
      {problem && lines && <p role="alert" className="text-sm font-medium text-destructive">{problem}</p>}

      {!selectedRoomId && !lines && <p className="py-4 text-center text-sm text-muted-foreground">Chọn phòng để lấy danh sách đồ của phòng.</p>}
      {assets.missingInDraft && (
        <div className="space-y-2 text-sm">
          <p>Bản nháp này chưa có danh sách tài sản.{!locked && ' Lấy vào thì cần in lại bản nháp trước khi ký.'}</p>
          {!locked && <Button type="button" variant="outline" className="max-md:h-11 max-md:w-full" onClick={assets.takeFromRoom}>Lấy đồ của phòng</Button>}
        </div>
      )}
      {assets.loading && <p role="status" className="py-4 text-center text-sm text-muted-foreground">Đang tải tài sản của phòng... Lưu lúc này thì hợp đồng chưa có danh sách, khai sau ở chi tiết hợp đồng.</p>}
      {assets.loadError && (
        <div role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm">
          <p>{lines ? 'Chưa tải lại được tài sản của phòng, danh sách dưới đây có thể đã cũ.'
            : 'Chưa tải được tài sản của phòng. Vẫn lưu được hợp đồng, tài sản khai sau ở chi tiết hợp đồng.'}</p>
          <Button type="button" variant="outline" className="max-md:h-11 max-md:w-full" onClick={assets.retry}>Tải lại</Button>
        </div>
      )}

      {lines && <>
        {assets.notes.length > 0 && <p className="text-sm text-muted-foreground">{assets.notes.join('. ')}.</p>}
        <AssetLinesEditor
          key={assets.editorKey}
          mode="handover"
          lines={lines}
          disabled={locked}
          onChange={next => { clearProblem(); assets.setLines(next); }}
          emptyText={assets.roomIsEmpty
            ? 'Phòng này chưa có tài sản nào. Thêm món ở đây thì món đó vào kho của phòng khi khách nhận phòng, hoặc để trống.'
            : 'Danh sách đang trống. Thêm món nếu có bàn giao đồ.'}
        />
        {isDraftMode ? (
          <p className="text-xs text-muted-foreground">Bản nháp không giữ ảnh hiện trạng. Ký xong, vào chi tiết hợp đồng lập lại biên bản nhận phòng để kèm ảnh.</p>
        ) : authUser?.id && (
          <div className="space-y-2">
            <Label>Ảnh hiện trạng</Label>
            <p className="text-xs text-muted-foreground">Ảnh chỉ lưu khi xác nhận ký ngay. Lưu nháp thì ảnh không được giữ.</p>
            {assets.photos.length > 0 && withoutBlankLines(lines).length === 0 && (
              <p role="status" className="text-sm text-destructive">Danh sách đang trống nên ảnh sẽ không được lưu. Thêm ít nhất một món.</p>
            )}
            <AttachmentUpload key={selectedRoomId} attachments={assets.photos} onChange={assets.setPhotos} userId={authUser.id}
              maxFiles={MAX_ASSET_PHOTOS} onPendingChange={onAttachmentPending} />
          </div>
        )}
      </>}
    </div>
  );
}
