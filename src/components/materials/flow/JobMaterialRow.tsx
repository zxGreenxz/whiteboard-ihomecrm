import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import MaterialSearchPicker from './MaterialSearchPicker';
import QuantityStepper from './QuantityStepper';
import { voucherUse, type VoucherUse } from '@/lib/materials/jobAnswer';
import { formatQuantity } from '@/lib/materials/quantity';
import type { MatchMaterial } from '@/types/materialFlow';
import type { JobMaterialSuggestion } from '@/lib/materials/jobSuggest';
import type { JobMaterialRowState } from './useJobMaterialsAnswer';

interface JobMaterialRowProps {
  item: JobMaterialSuggestion;
  row: JobMaterialRowState;
  materials: readonly MatchMaterial[];
  pickerOpen: boolean;
  busy: boolean;
  disabled: boolean;
  onChange: (patch: Partial<JobMaterialRowState>) => void;
  onPick: (materialId: string) => void;
  onTogglePicker: () => void;
  onRemove: () => void;
  isExtra: boolean;
}

function rowView(item: JobMaterialSuggestion, row: JobMaterialRowState, materials: readonly MatchMaterial[]) {
  const selected = materials.find((material) => material.id === row.materialId);
  const use = row.checked ? voucherUse(item, row.quantity ?? 0, row.materialId) : null;
  // Món của phiếu chi chỉ đụng tới tồn kho ở phần dùng nhiều hơn số mua.
  const fromStock = use ? use.fromStock : row.quantity;
  const showStock = row.checked && row.materialId !== null && (!use || use.fromStock > 0);
  return {
    name: selected?.name ?? item.name,
    unit: selected?.unit ?? item.unit,
    use,
    fromStock,
    onHand: showStock ? selected?.on_hand ?? (row.materialId === item.material_id ? item.on_hand : null) : null,
  };
}

function VoucherUseMessage({ item, use }: { item: JobMaterialSuggestion; use: VoucherUse }) {
  if (use.refused) return <span role="alert" className="block text-xs text-destructive">{use.refused}</span>;
  const bought = item.bought?.quantity ?? 0;
  let text: string | null = null;
  if (use.fromStock > 0) text = `Phiếu mua ${formatQuantity(bought)}, lấy thêm ${formatQuantity(use.fromStock)} từ kho`;
  else if (use.bought > bought) text = `Nhập kho ${formatQuantity(use.bought)} theo số này`;
  return text && <span className="block text-xs font-medium">{text}</span>;
}

function StockMessage({ onHand, quantity }: { onHand: number; quantity: number | null }) {
  const missing = quantity !== null && quantity > onHand;
  return (
    <span className={`block text-xs font-medium ${missing ? 'text-amber-700' : 'text-muted-foreground'}`}>
      Kho còn {formatQuantity(onHand)}{missing && `, sẽ âm ${formatQuantity(quantity - onHand)}`}
    </span>
  );
}

export default function JobMaterialRow({
  item, row, materials, pickerOpen, busy, disabled, onChange, onPick, onTogglePicker, onRemove, isExtra,
}: JobMaterialRowProps) {
  const { name, unit, use, fromStock, onHand } = rowView(item, row, materials);
  const locked = busy || disabled;
  return (
    <div className="py-2">
      <div className="flex items-start gap-3">
        <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-start gap-3">
          <Checkbox
            aria-label={name}
            checked={row.checked}
            disabled={locked}
            onCheckedChange={(checked) => onChange({ checked: checked === true })}
            className="mt-2 size-6 shrink-0"
          />
          <span className="min-w-0 py-2">
            <span className="block break-words font-medium leading-snug">{name}</span>
            <span className="block text-xs text-muted-foreground">{unit} · {item.reason}</span>
            {use && <VoucherUseMessage item={item} use={use} />}
            {onHand !== null && <StockMessage onHand={onHand} quantity={fromStock} />}
            {row.checked && !((row.quantity ?? 0) > 0) && (
              <span role="alert" className="block text-xs text-destructive">Số lượng phải lớn hơn 0.</span>
            )}
          </span>
        </label>
        {row.checked && (
          <QuantityStepper
            name={name}
            value={row.quantity}
            disabled={locked}
            onChange={(quantity) => onChange({ checked: true, quantity })}
            onEmpty={() => onChange({ checked: false, quantity: 1 })}
          />
        )}
      </div>
      {row.checked && (
        <div className="-mt-2 flex flex-wrap gap-x-4 pl-9">
          <Button type="button" variant="link" className="h-10 p-0" disabled={locked} onClick={onTogglePicker}>Đổi món</Button>
          {isExtra && (
            <Button
              type="button"
              variant="link"
              className="h-auto min-h-10 min-w-0 whitespace-normal p-0 text-left"
              disabled={locked}
              onClick={onRemove}
            >Bỏ {name}</Button>
          )}
        </div>
      )}
      {pickerOpen && (
        <MaterialSearchPicker
          materials={materials}
          value={row.materialId}
          initialQuery={item.name}
          disabled={locked}
          onPick={onPick}
          onClose={onTogglePicker}
        />
      )}
    </div>
  );
}
