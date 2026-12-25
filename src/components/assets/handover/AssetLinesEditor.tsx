import { useId, useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NumberInput } from '@/components/ui/number-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  ASSET_CONDITION_LABEL, ASSET_CONDITIONS, ASSET_RESULT_LABEL, ASSET_RESULTS, emptyAssetLine, MAX_ASSET_LINES, type AssetCondition, type AssetLine, type AssetResult,
} from '@/lib/assetHandover';
import { cn } from '@/lib/utils';

interface AssetLinesEditorProps {
  lines: AssetLine[];
  onChange: (lines: AssetLine[]) => void;
  /** «handover»: đồ giao cho khách. «return»: kiểm đồ khách trả, đánh dấu đủ, hư hoặc mất. */
  mode: 'handover' | 'return';
  disabled?: boolean;
  /** Dòng chữ khi chưa có món nào. */
  emptyText?: string;
}

/** Bảng nhập danh sách tài sản. Khổ hẹp mỗi món thành một khối xếp chồng, khổ rộng thành một hàng. */
export function AssetLinesEditor({ lines, onChange, mode, disabled, emptyText = 'Chưa có tài sản nào.' }: AssetLinesEditorProps) {
  const baseId = useId();
  const patch = (index: number, change: Partial<AssetLine>) => onChange(lines.map((line, i) => i === index ? { ...line, ...change } : line));
  const setResult = (index: number, line: AssetLine, result: AssetResult) =>
    patch(index, { result, affected_quantity: result === 'OK' ? 0 : line.affected_quantity || line.quantity });
  const returning = mode === 'return';
  // Khoá riêng cho từng dòng: ô số lượng tự giữ chữ đang gõ và câu lỗi, xoá một dòng giữa không được đẩy lỗi sang dòng dưới.
  // Nơi gọi thay cả danh sách (đổi phòng) thì đặt `key` mới cho component này.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  while (keys.current.length < lines.length) keys.current.push(nextKey.current++);
  keys.current.length = lines.length;
  const remove = (index: number) => { keys.current.splice(index, 1); onChange(lines.filter((_, i) => i !== index)); };

  return (
    <div className="space-y-2">
      {lines.length === 0 && <p className="text-sm text-muted-foreground">{emptyText}</p>}
      {lines.map((line, index) => {
        const label = line.name.trim() || `tài sản ${index + 1}`;
        const field = (name: string) => `${baseId}-${index}-${name}`;
        const broken = returning && line.result && line.result !== 'OK';
        return (
          <div key={keys.current[index]} data-asset-line className={cn('rounded-md border p-3 md:p-2', broken && 'border-destructive/50 bg-destructive/5')}>
            <div className={cn('grid grid-cols-2 gap-2 md:items-end', returning ? 'md:grid-cols-[minmax(0,1fr)_5rem_11rem_5rem]' : 'md:grid-cols-[minmax(0,1fr)_5rem_5rem_7.5rem_minmax(0,1fr)_2.75rem]')}>
              <div className="col-span-2 min-w-0 md:col-span-1">
                <Label htmlFor={field('name')} className="text-xs text-muted-foreground">Tài sản</Label>
                <Input id={field('name')} value={line.name} disabled={disabled} maxLength={200} placeholder="Ví dụ: Tủ lạnh" onChange={e => patch(index, { name: e.target.value })} />
              </div>
              <div>
                <Label htmlFor={field('quantity')} className="text-xs text-muted-foreground">Số lượng</Label>
                <NumberInput id={field('quantity')} value={line.quantity} disabled={disabled} min={1} max={9999} onChange={quantity => patch(index, { quantity })} />
              </div>
              {!returning && <div>
                <Label htmlFor={field('unit')} className="text-xs text-muted-foreground">Đơn vị</Label>
                <Input id={field('unit')} value={line.unit} disabled={disabled} maxLength={30} onChange={e => patch(index, { unit: e.target.value })} />
              </div>}
              {!returning && <div>
                <Label htmlFor={field('condition')} className="text-xs text-muted-foreground">Tình trạng</Label>
                <Select value={line.condition} disabled={disabled} onValueChange={value => patch(index, { condition: value as AssetCondition })}>
                  <SelectTrigger id={field('condition')} aria-label={`Tình trạng ${label}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{ASSET_CONDITIONS.map(c => <SelectItem key={c} value={c}>{ASSET_CONDITION_LABEL[c]}</SelectItem>)}</SelectContent>
                </Select>
              </div>}
              {returning && <div>
                <span className="text-xs text-muted-foreground">Khi trả</span>
                <div role="radiogroup" aria-label={`Kết quả kiểm ${label}`} className="grid h-10 grid-cols-3 overflow-hidden rounded-md border">
                  {ASSET_RESULTS.map(result => {
                    const on = (line.result ?? 'OK') === result;
                    return <button key={result} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => setResult(index, line, result)}
                      className={cn('text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50',
                        on ? result === 'OK' ? 'bg-primary text-primary-foreground' : 'bg-destructive text-destructive-foreground' : 'hover:bg-muted')}>{ASSET_RESULT_LABEL[result]}</button>;
                  })}
                </div>
              </div>}
              {broken && <div>
                <Label htmlFor={field('affected')} className="text-xs text-muted-foreground">SL {line.result === 'MISSING' ? 'mất' : 'hư'}</Label>
                <NumberInput id={field('affected')} value={line.affected_quantity ?? line.quantity} disabled={disabled} min={1} max={line.quantity} onChange={affected_quantity => patch(index, { affected_quantity })} />
              </div>}
              {(!returning || broken) && <div className={cn('min-w-0', returning ? 'col-span-2 md:col-span-4' : 'col-span-1')}>
                <Label htmlFor={field('note')} className="text-xs text-muted-foreground">Ghi chú</Label>
                <Input id={field('note')} value={line.note} disabled={disabled} maxLength={500} placeholder={returning ? 'Hư thế nào, có đền không' : 'Vết trầy, số máy'} onChange={e => patch(index, { note: e.target.value })} />
              </div>}
              {!returning && <div className="col-span-2 flex justify-end md:col-span-1">
                <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Bỏ ${label} khỏi danh sách`} className="text-destructive hover:text-destructive"
                  onClick={() => remove(index)}><Trash2 className="h-4 w-4" /></Button>
              </div>}
            </div>
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" disabled={disabled || lines.length >= MAX_ASSET_LINES} onClick={() => onChange([...lines, returning ? { ...emptyAssetLine(), result: 'OK', affected_quantity: 0 } : emptyAssetLine()])}>
        <Plus className="mr-1 h-4 w-4" />Thêm món
      </Button>
    </div>
  );
}
