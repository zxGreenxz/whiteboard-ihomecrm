import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parseQuantity, quantityText, roundQuantity } from '@/lib/materials/quantity';

interface QuantityInputProps {
  id?: string;
  label: string;
  value: number | null;
  disabled?: boolean;
  invalid?: boolean;
  onChange: (value: number | null) => void;
}

/** Ô gõ số lượng. Giữ nguyên chữ đang gõ, nên «1,» không bị đổi thành «1» rồi gõ tiếp thành «15». */
export function QuantityInput({ id, label, value, disabled, invalid, onChange }: QuantityInputProps) {
  const [typing, setTyping] = useState<string | null>(null);
  // Số vừa bị đổi từ nơi khác (nút thêm bớt, giới hạn theo số mua) thì bỏ chữ đang gõ.
  const typed = typing !== null && (parseQuantity(typing) ?? 0) === (value ?? 0) ? typing : null;
  return (
    <Input
      id={id}
      aria-label={label}
      aria-invalid={invalid || undefined}
      inputMode="decimal"
      autoComplete="off"
      disabled={disabled}
      className="w-12 shrink-0 px-1 text-center tabular-nums"
      value={typed ?? quantityText(value)}
      onChange={(event) => {
        setTyping(event.target.value);
        onChange(parseQuantity(event.target.value));
      }}
      onBlur={() => setTyping(null)}
    />
  );
}

export interface QuantityStepperProps extends Omit<QuantityInputProps, 'label'> {
  /** Tên món, thêm vào nhãn nút khi trên màn có nhiều món cùng lúc. */
  name?: string;
  unit?: string;
  /** Bấm «Bớt 1» khi chỉ còn 1. Không truyền thì nút khoá ở 1. */
  onEmpty?: () => void;
}

/** Nút bớt, ô số, nút thêm, đơn vị. Dùng chung cho bảng «Nhập kho» và «Vật tư đã dùng». */
export default function QuantityStepper({ name, unit, onEmpty, ...input }: QuantityStepperProps) {
  const { value, disabled, onChange } = input;
  const label = (text: string) => (name ? `${text} ${name}` : text);
  const last = value === null || value <= 1;
  const less = () => (last ? onEmpty?.() : onChange(Math.max(1, roundQuantity(value - 1))));
  return (
    <div className="flex items-center gap-1">
      <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={label('Bớt 1')} disabled={disabled || (last && !onEmpty)} onClick={less}>
        <Minus />
      </Button>
      <QuantityInput {...input} label={label('Số lượng')} />
      <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={label('Thêm 1')} disabled={disabled} onClick={() => onChange(roundQuantity((value ?? 0) + 1))}>
        <Plus />
      </Button>
      {unit && <span className="ml-1 max-w-14 truncate text-sm text-muted-foreground">{unit}</span>}
    </div>
  );
}
