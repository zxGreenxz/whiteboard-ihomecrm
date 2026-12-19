import { useEffect, useState, useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MaterialPicker } from '@/components/materials/MaterialPicker';
import {
  useCreateMaterialPurchase,
  useUpdateMaterialPurchase,
  type MaterialPurchaseWithItems,
} from '@/hooks/useMaterialPurchases';
import { supabase } from '@/integrations/supabase/client';
import { useQuery } from '@tanstack/react-query';
import { todayISO } from '@/lib/collect';
import { validateMaterialUsageRows } from '@/lib/materialUsageValidation';
import { focusFirstError } from '@/lib/formErrors';
import { materialVoucherFailureMessage } from '@/lib/materialVoucherOutcome';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { validateInputDrafts } from '@/lib/inputDraftValidation';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: MaterialPurchaseWithItems | null;
}

interface ItemRow {
  key: string;
  material_id: string | null;
  quantity: string;
  unit_price: string;
}

const newRow = (): ItemRow => ({
  key: crypto.randomUUID(),
  material_id: null,
  quantity: '',
  unit_price: '',
});

const NONE = '__none__';
const NEW_DRAFT = '__new__';

function useSuppliersList() {
  return useQuery({
    queryKey: ['suppliers', 'simple'],
    queryFn: async (): Promise<{ id: string; name: string }[]> => {
      // hermes-parity:begin w2d-suppliers — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
      const { data, error } = await supabase
        .from('suppliers' as any)
        .select('id,name')
        .is('deleted_at', null)
        .order('name');
      // hermes-parity:end w2d-suppliers
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Chưa xác nhận được danh sách nhà cung cấp. Tải lại để kiểm tra.');
      return (data ?? []) as unknown as { id: string; name: string }[];
    },
  });
}

export default function MaterialPurchaseFormDialog({ open, onOpenChange, editing }: Props) {
  const root=useRef<HTMLDivElement|null>(null);
  const createMut = useCreateMaterialPurchase();
  const updateMut = useUpdateMaterialPurchase();
  const suppliersQuery = useSuppliersList();
  const suppliers = suppliersQuery.data ?? [];

  const [purchaseDate, setPurchaseDate] = useState(() => todayISO());
  const [supplierId, setSupplierId] = useState<string>(NONE);
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<ItemRow[]>([newRow()]);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState('');
  // Đợt 8 (sửa) và đợt 9 (tạo): kết quả chưa rõ không khoá form. Tạo phiếu dùng mã do trình duyệt sinh; `createDraft`
  // cho hook biết các lần bấm của cùng bản nháp là cùng một phiếu (bấm lại sau khi sửa dòng vẫn không tạo phiếu thứ hai).
  const [saving, setSaving] = useState(false);
  const isEditing = !!editing;
  // Bản nháp thuộc về đúng phiếu đang mở (NEW_DRAFT khi tạo). Sau một lần lưu hỏng, đóng / mở lại ĐÚNG phiếu đó thì giữ
  // bản nháp để bấm lưu lại (dòng cũ có thể đã bị xoá trên máy chủ); mở phiếu khác thì nạp phiếu đó, không mang bản nháp
  // và lời báo của phiếu trước sang (hộp này luôn gắn sẵn, chỉ `editing` đổi).
  const draftOf = useRef<string | null>(null);
  const createDraft = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (!open) return;
    const target = editing ? editing.id : NEW_DRAFT;
    if (rootError && draftOf.current === target) return;
    draftOf.current = target;
    if (!editing) createDraft.current = crypto.randomUUID();
    setRootError(''); setErrors({});
    if (editing) {
      setPurchaseDate(editing.purchase_date);
      setSupplierId(editing.supplier_id ?? NONE);
      setNotes(editing.notes ?? '');
      // Phiếu đang không còn dòng nào (lần sửa trước xoá dòng cũ rồi chèn hỏng) vẫn mở với một dòng trống để nhập lại.
      setItems(editing.items.length ? editing.items.map((it) => ({
        key: it.id,
        material_id: it.material_id,
        quantity: String(it.quantity),
        unit_price: String(it.unit_price),
      })) : [newRow()]);
    } else {
      setPurchaseDate(todayISO());
      setSupplierId(NONE);
      setNotes('');
      setItems([newRow()]);
    }
  }, [open, editing]);

  const total = items.reduce((sum, r) => {
    const q = Number(r.quantity) || 0;
    const p = Number(r.unit_price) || 0;
    return sum + q * p;
  }, 0);

  const updateItem = (key: string, patch: Partial<ItemRow>) => {
    setItems((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const removeItem = (key: string) => {
    setItems((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  };
  const addItem = () => setItems((prev) => [...prev, newRow()]);

  const onSubmit = async () => {
    if(!validateInputDrafts(root.current))return;
    if (saving || createMut.isPending || updateMut.isPending) return;
    const rowErrors = validateMaterialUsageRows(items);
    items.forEach((row, index) => {
      if (!Number.isFinite(Number(row.unit_price)) || Number(row.unit_price) < 0) rowErrors[`materials.${index}.unit_price`] = 'Nhập đơn giá không âm.';
    });
    if (!purchaseDate) rowErrors.purchase_date = 'Chọn ngày nhập kho.';
    if (Object.keys(rowErrors).length) {
      setErrors(rowErrors);
      void focusFirstError(rowErrors, { root: document.querySelector<HTMLElement>('[role="dialog"]'), order: ['purchase_date', 'materials'] });
      return;
    }
    if (suppliersQuery.isPending || suppliersQuery.isError) { setRootError('Chưa tải được nhà cung cấp. Tải lại trước khi lưu phiếu nhập.'); return; }
    setErrors({}); setRootError(''); setSaving(true);
    const payload = { purchase_date: purchaseDate, supplier_id: supplierId === NONE ? null : supplierId, notes: notes.trim() || null,
      items: items.map(row => ({ material_id: row.material_id!, quantity: Number(row.quantity), unit_price: Number(row.unit_price) })) };
    try {
      if (editing) await updateMut.mutateAsync({ id: editing.id, input: payload });
      else await createMut.mutateAsync({ ...payload, draft: createDraft.current });
      onOpenChange(false);
    } catch (error) {
      const ids = error instanceof FinancialWorkflowError ? error.completed.map(step => step.id) : [];
      setRootError(materialVoucherFailureMessage(error, editing ? 'cập nhật phiếu nhập' : 'tạo phiếu nhập') + (ids.length ? ` ID cần đối chiếu: ${ids.join(', ')}.` : ''));
    } finally { setSaving(false); }
  };
  const isSubmitting = saving || createMut.isPending || updateMut.isPending;
  return (
    <Dialog open={open} onOpenChange={next => { if (!isSubmitting) onOpenChange(next); }}>
      <DialogContent ref={root} aria-describedby={undefined} className="sm:max-w-[760px] max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? `Sửa phiếu nhập ${editing?.code}` : 'Thêm phiếu nhập kho'}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {rootError && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{rootError}</p>}
          {suppliersQuery.isError && <Button type="button" variant="outline" onClick={() => void suppliersQuery.refetch()}>Tải lại nhà cung cấp</Button>}
          <fieldset disabled={isSubmitting} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Ngày nhập *</Label>
              <Input data-field-name="purchase_date" aria-invalid={!!errors.purchase_date} type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Nhà cung cấp</Label>
              <Select value={supplierId} onValueChange={setSupplierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Không chọn" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>— Không chọn —</SelectItem>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {errors.purchase_date && <p role="alert" className="text-xs text-destructive">{errors.purchase_date}</p>}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Vật tư nhập</Label>
              <Button type="button" size="sm" variant="outline" onClick={addItem} className="gap-1">
                <Plus className="h-3.5 w-3.5" /> Thêm dòng
              </Button>
            </div>

            <div className="border rounded-md divide-y">
              <div className="hidden md:grid grid-cols-12 gap-2 px-3 py-2 bg-muted/40 text-xs font-medium text-muted-foreground">
                <div className="col-span-5">Vật tư</div>
                <div className="col-span-2 text-right">Số lượng</div>
                <div className="col-span-2 text-right">Đơn giá</div>
                <div className="col-span-2 text-right">Thành tiền</div>
                <div className="col-span-1" />
              </div>
              {items.map((r, index) => {
                const lineTotal = (Number(r.quantity) || 0) * (Number(r.unit_price) || 0);
                return (
                  <div key={r.key} className="grid grid-cols-12 gap-2 px-3 py-2 items-center">
                    <div className="col-span-12 min-w-0 md:col-span-5" data-field-name={`materials.${index}.material_id`} aria-invalid={!!errors[`materials.${index}.material_id`]}>
                      <MaterialPicker
                        value={r.material_id}
                        onChange={(id) => updateItem(r.key, { material_id: id })}
                        invalid={!!errors[`materials.${index}.material_id`]}
                        showStock
                      />
                      {errors[`materials.${index}.material_id`] && <p role="alert" className="text-xs text-destructive">{errors[`materials.${index}.material_id`]}</p>}
                    </div>
                    <div className="col-span-6 min-w-0 md:col-span-2">
                      <span className="mb-1 block text-xs text-muted-foreground md:hidden">Số lượng</span>
                      <Input
                        aria-label="Số lượng"
                        type="number"
                        min={0}
                        step="any"
                        data-field-name={`materials.${index}.quantity`} aria-invalid={!!errors[`materials.${index}.quantity`]} value={r.quantity}
                        onChange={(e) => updateItem(r.key, { quantity: e.target.value })}
                        className="text-right"
                      />
                      {errors[`materials.${index}.quantity`] && <p role="alert" className="text-xs text-destructive">{errors[`materials.${index}.quantity`]}</p>}
                    </div>
                    <div className="col-span-6 min-w-0 md:col-span-2">
                      <span className="mb-1 block text-xs text-muted-foreground md:hidden">Đơn giá</span>
                      <Input
                        aria-label="Đơn giá"
                        type="number"
                        min={0}
                        step="any"
                        data-field-name={`materials.${index}.unit_price`} aria-invalid={!!errors[`materials.${index}.unit_price`]} value={r.unit_price}
                        onChange={(e) => updateItem(r.key, { unit_price: e.target.value })}
                        className="text-right"
                      />
                      {errors[`materials.${index}.unit_price`] && <p role="alert" className="text-xs text-destructive">{errors[`materials.${index}.unit_price`]}</p>}
                    </div>
                    <div className="col-span-9 md:col-span-2 text-right font-mono text-sm">
                      <span className="mr-2 font-sans text-muted-foreground md:hidden">Thành tiền</span>
                      {lineTotal.toLocaleString('vi-VN')}
                    </div>
                    <div className="col-span-3 md:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 max-md:h-10 max-md:w-10 text-red-600 hover:text-red-700"
                        disabled={items.length === 1}
                        aria-label={`Xóa vật tư dòng ${index + 1}`}
                        onClick={() => removeItem(r.key)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
              <div className="px-3 py-2 flex items-center justify-end gap-2 bg-muted/20 text-sm">
                <span className="text-muted-foreground">Tổng:</span>
                <span className="font-mono font-semibold">{total.toLocaleString('vi-VN')} đ</span>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <Label>Ghi chú</Label>
            <Textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Tuỳ chọn — ghi chú phiếu nhập"
            />
          </div>
          </fieldset>
        </div>

        <DialogFooter className="pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Huỷ
          </Button>
          <Button type="button" onClick={onSubmit} disabled={isSubmitting || suppliersQuery.isPending || suppliersQuery.isError}>
            {isSubmitting ? 'Đang lưu…' : isEditing ? 'Cập nhật' : 'Tạo phiếu nhập'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
