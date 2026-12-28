import { useState, useEffect } from 'react';
import { Control, UseFormSetValue, UseFormWatch } from 'react-hook-form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import {
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
} from '@/components/ui/form';
import { useProvinces, useDistricts, useWards } from '@/hooks/useAddressData';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import type { BuildingFormData } from '@/types/building';
import { hasBuildingDistrict, isHoChiMinhCity, sameProvinceName } from '@/lib/buildingDistrict';
import { BuildingDistrictField } from './BuildingDistrictField';

/** Phường đang lưu nhưng không có trong danh sách phường cũ của API (vd phường mới sau 07/2025): giữ nguyên, không xoá. */
const CURRENT_WARD = '__phuong_dang_luu__';

interface BuildingAddressSectionProps {
  control: Control<BuildingFormData>;
  setValue: UseFormSetValue<BuildingFormData>;
  watch: UseFormWatch<BuildingFormData>;
}

/**
 * BuildingAddressSection
 * Tỉnh/Thành phố → «Khu vực (quận cũ)» (bắt buộc, lưu `district`; TP.HCM chọn từ danh sách quận cũ cố định, tỉnh khác lấy
 * quận từ API hoặc nhập tay) → Xã/Phường, cộng ô Địa chỉ chi tiết. Khu vực độc lập với địa chỉ hành chính: đổi khu vực không
 * xoá phường đã nhập. (Cụm quản lý — bảng areas — gán ở dialog "Quản lý khu vực", không ở form toà.)
 *
 * The address API uses codes for cascading but the form stores NAMEs.
 * Local state tracks selected province/district codes for fetching children.
 *
 * Requirements: 2.3, 13.1, 13.2, 13.3, 13.4, 13.5
 */
export default function BuildingAddressSection({
  control,
  setValue,
  watch,
}: BuildingAddressSectionProps) {
  // Local state for cascading codes
  const [provinceCode, setProvinceCode] = useState<string | undefined>();
  const [districtCode, setDistrictCode] = useState<string | undefined>();

  // Address data hooks
  const { provinces, isLoading: loadingProvinces } = useProvinces();
  const { districts, isLoading: loadingDistricts } = useDistricts(provinceCode);
  const { wards, isLoading: loadingWards } = useWards(districtCode);

  // Watch form values for edit mode initialization
  const provinceName = watch('province');
  const districtName = watch('district');
  const wardName = watch('ward');

  // On edit mode: resolve name → code when provinces load («Hồ Chí Minh» cũ khớp «Thành phố Hồ Chí Minh» của API)
  useEffect(() => {
    if (provinceName && provinces.length > 0 && !provinceCode) {
      const found =
        provinces.find((p) => p.name === provinceName) ??
        provinces.find((p) => sameProvinceName(p.name, provinceName));
      if (found) setProvinceCode(String(found.code));
    }
  }, [provinceName, provinces, provinceCode]);

  // On edit mode: resolve district name → code when districts load
  useEffect(() => {
    if (districtName && districts.length > 0 && !districtCode) {
      const found = districts.find((d) => d.name === districtName);
      if (found) setDistrictCode(String(found.code));
    }
  }, [districtName, districts, districtCode]);

  const handleProvinceChange = (code: string) => {
    const province = provinces.find((p) => String(p.code) === code);
    if (province) {
      setValue('province', province.name, { shouldValidate: true });
      setProvinceCode(code);
      // Reset district + ward
      setValue('district', '', { shouldValidate: false });
      setValue('ward', '', { shouldValidate: false });
      setDistrictCode(undefined);
    }
  };

  // Khu vực độc lập với địa chỉ hành chính: KHÔNG xoá phường đã nhập. Tên khớp quận của API (TP.HCM: tên quận cũ trùng
  // API v1) thì vẫn nạp danh sách phường cũ để chọn; không khớp (nhập tay) thì ô phường cho nhập tay.
  const handleDistrictChange = (name: string) => {
    setValue('district', name, { shouldValidate: true, shouldDirty: true });
    const match = districts.find((d) => d.name === name.trim());
    setDistrictCode(match ? String(match.code) : undefined);
  };

  const handleWardChange = (code: string) => {
    if (code === CURRENT_WARD) return;
    const ward = wards.find((w) => String(w.code) === code);
    if (ward) {
      setValue('ward', ward.name, { shouldValidate: true });
    }
  };

  // Find current selected codes from names for Select value binding
  const currentProvinceCode = provinceCode || '';
  const wardFound = wards.find((w) => w.name === wardName);
  const currentWardCode = wardFound ? String(wardFound.code) : wardName ? CURRENT_WARD : '';
  const isHcm = isHoChiMinhCity(provinceName);
  // Không có danh sách phường để chọn (khu vực nhập tay / API trả rỗng) ⇒ nhập tay, thay vì khoá một ô bắt buộc.
  const wardManual =
    (!districtCode &&
      hasBuildingDistrict(districtName) &&
      !loadingDistricts &&
      !districts.some((d) => d.name === districtName.trim())) ||
    (!!districtCode && !loadingWards && wards.length === 0);

  return (
    <div className="space-y-4">
      {/* Row 1: Tỉnh/Thành phố | Khu vực (quận cũ) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormField
          control={control}
          name="province"
          render={() => (
            <FormItem>
              <FormLabel>
                Tỉnh/Thành phố <span className="text-red-500">*</span>
              </FormLabel>
              <Select value={currentProvinceCode} onValueChange={handleProvinceChange}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={loadingProvinces ? <InlineSkeleton label="danh sách tỉnh/thành phố" width="6rem" /> : 'Chọn Tỉnh/TP'} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {provinces.map((p) => (
                    <SelectItem key={p.code} value={String(p.code)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={control}
          name="district"
          render={({ field, fieldState }) => (
            <BuildingDistrictField
              id="building-district"
              value={field.value ?? ''}
              onChange={handleDistrictChange}
              province={provinceName}
              apiDistricts={isHcm ? undefined : districts.map((d) => d.name)}
              apiLoading={!isHcm && loadingDistricts}
              error={fieldState.error?.message}
            />
          )}
        />
      </div>

      {/* Row 2: Xã/Phường */}
      <div className="grid grid-cols-1 gap-4">
        <FormField
          control={control}
          name="ward"
          render={() => (
            <FormItem>
              <FormLabel>
                Xã/Phường <span className="text-red-500">*</span>
              </FormLabel>
              {wardManual ? (
                <FormControl>
                  <Input
                    placeholder="Nhập Xã/Phường"
                    value={wardName ?? ''}
                    onChange={(event) => setValue('ward', event.target.value, { shouldValidate: true, shouldDirty: true })}
                  />
                </FormControl>
              ) : (
                <Select
                  value={currentWardCode}
                  onValueChange={handleWardChange}
                  disabled={!districtCode}
                >
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder={loadingWards ? <InlineSkeleton label="danh sách xã/phường" width="6rem" /> : 'Chọn Xã/Phường'} />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {currentWardCode === CURRENT_WARD && (
                      <SelectItem value={CURRENT_WARD}>{wardName} (giá trị hiện tại)</SelectItem>
                    )}
                    {wards.map((w) => (
                      <SelectItem key={w.code} value={String(w.code)}>
                        {w.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

      </div>

      {/* Row 3: Địa chỉ chi tiết */}
      <FormField
        control={control}
        name="street_address"
        render={({ field }) => (
          <FormItem>
            <FormLabel>
              Địa chỉ chi tiết <span className="text-red-500">*</span>
            </FormLabel>
            <FormControl>
              <Input placeholder="Nhập địa chỉ chi tiết" {...field} value={field.value ?? ''} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}
