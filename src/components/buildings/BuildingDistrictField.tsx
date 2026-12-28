import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  KHU_VUC_HINT,
  KHU_VUC_LABEL,
  buildingDistrictChoices,
  buildingsMissingDistrict,
} from '@/lib/buildingDistrict';

const NHAP_TAY = '__khu_vuc_nhap_tay__';

export interface BuildingDistrictFieldProps {
  id: string;
  /** Tên trường cho `focusFirstError` (khớp `name` / `data-field-name`). */
  name?: string;
  value: string;
  onChange: (value: string) => void;
  province?: string | null;
  /** Quận/huyện từ API địa chỉ cho tỉnh khác TP.HCM (nếu có). */
  apiDistricts?: readonly string[];
  apiLoading?: boolean;
  error?: string;
  disabled?: boolean;
}

/**
 * Ô «Khu vực (quận cũ)» bắt buộc của toà nhà (lưu vào `buildings.district`). Không gọi API: nơi dùng truyền sẵn danh sách quận
 * của tỉnh khác nếu có. TP.HCM dùng danh sách cố định trong `@/lib/buildingDistrict`.
 */
export function BuildingDistrictField({
  id,
  name = 'district',
  value,
  onChange,
  province,
  apiDistricts,
  apiLoading = false,
  error,
  disabled = false,
}: BuildingDistrictFieldProps) {
  const [manual, setManual] = useState(false);
  const choices = buildingDistrictChoices({ province, apiDistricts, current: value });
  const manualMode = choices.mode === 'manual' || (manual && choices.allowManual);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error ? `${hintId} ${errorId}` : hintId;

  return (
    <div className="space-y-2">
      <Label htmlFor={id} className={cn(error && 'text-destructive')}>
        {KHU_VUC_LABEL} <span className="text-red-500">*</span>
      </Label>
      {manualMode ? (
        <Input
          id={id}
          name={name}
          value={value}
          disabled={disabled}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          placeholder="Nhập quận/huyện cũ, VD: Quận Gò Vấp"
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <Select
          value={value}
          disabled={disabled || apiLoading}
          onValueChange={next => {
            if (next === NHAP_TAY) {
              setManual(true);
              return;
            }
            onChange(next);
          }}
        >
          <SelectTrigger
            id={id}
            data-field-name={name}
            aria-invalid={!!error}
            aria-describedby={describedBy}
          >
            <SelectValue placeholder={apiLoading ? 'Đang tải danh sách quận/huyện…' : 'Chọn khu vực (quận cũ)'} />
          </SelectTrigger>
          {/* Nhãn dài («Thành phố Thủ Đức (gồm …)») không được đẩy danh sách tràn khỏi màn 375 px: giới hạn rộng, cho xuống dòng. */}
          <SelectContent className="max-w-[min(26rem,calc(100vw-1.5rem))]">
            {choices.options.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
            {choices.allowManual && <SelectItem value={NHAP_TAY}>Khác — nhập tay</SelectItem>}
          </SelectContent>
        </Select>
      )}
      <p id={hintId} className="text-xs text-muted-foreground">
        {KHU_VUC_HINT}.
        {manualMode && choices.mode === 'select' && (
          <>
            {' '}
            <button type="button" className="underline" disabled={disabled} onClick={() => setManual(false)}>
              Chọn từ danh sách
            </button>
          </>
        )}
      </p>
      {error && (
        <p id={errorId} role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

interface MissingDistrictBuilding {
  id: string;
  name: string;
  district?: string | null;
  is_virtual?: boolean | null;
}

/**
 * Báo lại toà thật đang trống «Khu vực (quận cũ)» — toà tạo ngoài form (nhập dữ liệu ban đầu, ghi thẳng PostgREST) không qua
 * được ô bắt buộc nên phải hiện ra ở đây thay vì âm thầm rơi khỏi bộ lọc link phòng trống.
 */
export function BuildingsMissingDistrictNotice<T extends MissingDistrictBuilding>({
  buildings,
  onEdit,
  className,
}: {
  buildings: readonly T[];
  onEdit: (building: T) => void;
  className?: string;
}) {
  const missing = buildingsMissingDistrict(buildings);
  if (missing.length === 0) return null;
  return (
    <div role="status" className={cn('flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900', className)}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p>
          {missing.length} toà chưa chọn {KHU_VUC_LABEL} nên link phòng trống không lọc được theo quận. Bấm tên toà để chọn:
        </p>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
          {missing.map(building => (
            <button key={building.id} type="button" className="font-medium underline" onClick={() => onEdit(building)}>
              {building.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
