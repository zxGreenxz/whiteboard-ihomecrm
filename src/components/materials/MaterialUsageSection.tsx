import { useEffect, useState, useMemo, useRef } from 'react';
import { Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMaterialUsageByJob, useUpsertJobMaterialUsage } from '@/hooks/useMaterialUsages';
import { useMaterials } from '@/hooks/useMaterials';
import { todayISO } from '@/lib/collect';
import { validateMaterialUsageRows } from '@/lib/materialUsageValidation';
import { priceUsageItems, usageQuantities } from '@/lib/materials/usageCost';
import { focusFirstError } from '@/lib/formErrors';
import { materialVoucherFailureMessage } from '@/lib/materialVoucherOutcome';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { validateInputDrafts } from '@/lib/inputDraftValidation';
import MaterialUsageItemsEditor, {
  type UsageItemRow,
  newUsageItemRow,
} from '@/components/materials/MaterialUsageItemsEditor';

interface Props {
  jobId: string;
  className?: string;
  onState?: (state:"saved"|"draft"|"saving")=>void;
}

export default function MaterialUsageSection({ jobId, className, onState }: Props) {
  const root=useRef<HTMLDivElement|null>(null);
  const usageQuery = useMaterialUsageByJob(jobId);
  const usage = usageQuery.data;
  const materialsQuery = useMaterials({});
  const materials = materialsQuery.data ?? [];
  const upsert = useUpsertJobMaterialUsage();

  const [items, setItems] = useState<UsageItemRow[]>([newUsageItemRow()]);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState('');
  const [saving, setSaving] = useState(false);

  const loadFailed = usageQuery.isError || materialsQuery.isError;
  const unavailable = loadFailed || usageQuery.isPending || materialsQuery.isPending;
  // Mở lại hộp thì hiện ngay bản còn nhớ trong máy; chờ bản mới về rồi mới cho sửa, kẻo lưu đè lên số vừa cộng thêm.
  const refreshing = !dirty && usageQuery.isFetching && !usageQuery.isFetchedAfterMount;
  const disabled = saving || upsert.isPending || unavailable || refreshing;
  useEffect(() => {
    if (saving) onState?.('saving');
    else onState?.(dirty ? 'draft' : 'saved');
  }, [onState, saving, dirty]);

  // Đợt 8: lưu vật tư công việc ghi lặp lại được nên lỗi không khoá form. Sau một lần lưu hỏng, giữ nguyên các dòng đang
  // nhập để bấm «Lưu vật tư» lại. Đợt 10b: một hàm máy chủ thay cả bộ dòng trong một giao dịch (hoặc chưa ghi gì, hoặc đủ).
  const loaded = useRef('');
  useEffect(() => {
    if (dirty || rootError) return;
    const source = JSON.stringify([usage?.id, usage?.items.map(item => [item.material_id, item.quantity])]);
    if (source === loaded.current) return;
    loaded.current = source;
    if (usage && usage.items.length > 0) {
      setItems(
        usage.items.map((it) => ({
          key: it.id,
          material_id: it.material_id,
          quantity: String(it.quantity),
        })),
      );
    } else {
      setItems([newUsageItemRow()]);
    }
  }, [usage, dirty, rootError]);

  const existingMap = useMemo(() => usageQuantities(usage?.items ?? []), [usage?.items]);

  const savedCost = (usage?.items ?? []).reduce(
    (sum, it) => sum + Number(it.quantity) * Number(it.unit_cost_at_usage),
    0,
  );

  const onSave = async () => {
    if(!validateInputDrafts(root.current))return;
    if (saving || upsert.isPending) return;
    if (unavailable) {
      setRootError('Chưa tải được phiếu vật tư hoặc tồn kho. Tải lại trước khi lưu.');
      return;
    }
    const rowErrors = validateMaterialUsageRows(items, { optional: true });
    items.forEach((row, index) => {
      if (row.material_id && !materials.some(material => material.id === row.material_id)) {
        rowErrors[`materials.${index}.material_id`] = 'Chọn lại vật tư có trong danh sách.';
      }
    });
    if (Object.keys(rowErrors).length) {
      setErrors(rowErrors);
      void focusFirstError(rowErrors, { order: ['materials'] });
      return;
    }
    const untouched = items.every(row => !row.material_id && !row.quantity.trim());
    const next = untouched ? [] : items.map(row => ({ material_id: row.material_id!, quantity: Number(row.quantity) }));
    const clean = priceUsageItems(usage?.items ?? [], next, materials);
    setErrors({});
    setRootError('');
    setSaving(true);
    try {
      await upsert.mutateAsync({ job_id: jobId, usage_date: todayISO(), notes: null, items: clean });
      setDirty(false);
    } catch (error) {
      const ids = error instanceof FinancialWorkflowError ? error.completed.map(step => step.id) : [];
      setRootError(materialVoucherFailureMessage(error, 'lưu vật tư công việc') + (ids.length ? ` ID cần đối chiếu: ${ids.join(', ')}.` : ''));
    } finally { setSaving(false); }
  };
  return (
    <div ref={root} className={className}>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          <Package className="h-4 w-4" />
          Vật tư đã sử dụng
          {usage?.code && (
            <span className="font-mono text-xs text-muted-foreground">({usage.code})</span>
          )}
          {savedCost > 0 && !dirty && (
            <span className="text-xs text-muted-foreground font-normal">
              · Chi phí: <b className="font-mono text-foreground">{savedCost.toLocaleString('vi-VN')} đ</b>
            </span>
          )}
        </h3>
      </div>
      {rootError && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{rootError}</p>}
      {loadFailed && (
        <Button type="button" variant="outline" onClick={() => {
          void usageQuery.refetch();
          void materialsQuery.refetch();
        }}>Tải lại vật tư</Button>
      )}
      <fieldset disabled={disabled}>
      <MaterialUsageItemsEditor
        items={items} errors={errors}
        onItemsChange={(next) => {
          setItems(next);
          setDirty(true);
          setErrors({});
        }}
        existingQuantitiesByMaterial={existingMap}
      />
      </fieldset>
      {dirty && (
        <div className="flex justify-end mt-2">
          <Button type="button" size="sm" onClick={onSave} disabled={disabled}>
            {upsert.isPending ? 'Đang lưu…' : 'Lưu vật tư'}
          </Button>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground mt-1.5">
        Khi lưu, tồn kho sẽ tự động trừ. Giá vốn snapshot tại thời điểm xuất.
      </p>
    </div>
  );
}
