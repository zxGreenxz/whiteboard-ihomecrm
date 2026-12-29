import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Form,
  FormField,
  FormItem,
  FormLabel,
  FormControl,
} from '@/components/ui/form';
import { customerSchema } from '@/lib/customerValidation';
import type { CustomerFormData, CustomerType } from '@/types/customer';
import type { CCCDQrData } from '@/lib/cccdQrParser';
import { lookupAddressFromText } from '@/lib/cccdAddressLookup';
import ImageUploadZone from './ImageUploadZone';
import AddressCascadingDropdowns from './AddressCascadingDropdowns';
import CustomerAdministrativeAddress from './CustomerAdministrativeAddress';
import CustomerIndividualFields from './CustomerIndividualFields';
import CustomerOrganizationFields from './CustomerOrganizationFields';
import CustomerVehiclesSection from './CustomerVehiclesSection';
import CCCDQrUpload from './CCCDQrUpload';
import { useEffect, useRef, useState } from 'react';
import { applyFeedbackToForm, focusFirstError } from '@/lib/formErrors';
import { recordWriteBlocked, recordWriteMessage } from '@/lib/recordWriteOutcome';
import { FinancialWorkflowError } from '@/lib/financialWorkflow';
import { friendlyError } from '@/lib/friendlyError';
import { isCurrentCccdScan, mapCccdToCustomerFields } from '@/lib/cccdCustomerMapping';

interface CustomerFormProps {
  defaultValues?: Partial<CustomerFormData>;
  onSubmit: (data: CustomerFormData) => unknown | Promise<unknown>;
  isSubmitting: boolean;
  /** Khách đã tạo, còn phần khác phải đối chiếu: khoá form mà không nói «Đang lưu…». */
  locked?: boolean;
}

/**
 * CustomerForm
 * Main form with React Hook Form + Zod resolver.
 * Sections: Hình ảnh, Thông tin chung, Địa chỉ, Thông tin khác, Thông tin xe.
 */
export default function CustomerForm({ defaultValues, onSubmit, isSubmitting, locked = false }: CustomerFormProps) {
  const queryClient = useQueryClient();
  // Mặt trước và mặt sau có thể đang tải đồng thời.
  const [pendingImages, setPendingImages] = useState(0);
  const trackImage = (active: boolean) => setPendingImages(n => n + (active ? 1 : -1));
  const [saving, setSaving] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const submitting = useRef(false);
  const form = useForm<CustomerFormData>({
    resolver: zodResolver(customerSchema) as Resolver<CustomerFormData>,
    defaultValues: {
      customer_type: 'INDIVIDUAL',
      full_name: '',
      phone: '',
      email: '',
      is_foreign: false,
      vehicles: [],
      ...defaultValues,
    },
  });

  const submit = async (data: CustomerFormData) => {
    if (submitting.current || blocked || locked || isSubmitting || pendingImages > 0) return;
    submitting.current = true; setSaving(true); form.clearErrors('root.server');
    try { await onSubmit(data); }
    catch (error) {
      setBlocked(recordWriteBlocked(error));
      if (error instanceof FinancialWorkflowError) form.setError('root.server',{type:'server',message:recordWriteMessage(error,'lưu khách hàng')});
      else await applyFeedbackToForm(form,friendlyError(error,'Chưa lưu được khách hàng',{operation:'lưu khách hàng'}));
    } finally {submitting.current=false;setSaving(false);}
  };
  const customerType = form.watch('customer_type');
  const isOrganization = customerType === 'ORGANIZATION';
  const scanContextRef = useRef({ customerType, active: true, generation: 0, taskId: 0 });
  if (scanContextRef.current.customerType !== customerType) {
    scanContextRef.current = {
      customerType,
      active: true,
      generation: scanContextRef.current.generation + 1,
      taskId: 0,
    };
  }
  const scannerGeneration = scanContextRef.current.generation;
  useEffect(() => () => {
    scanContextRef.current.active = false;
    scanContextRef.current.generation += 1;
  }, []);

  const handleTypeChange = (type: CustomerType) => {
    scanContextRef.current = {
      customerType: type,
      active: true,
      generation: scanContextRef.current.generation + 1,
      taskId: 0,
    };
    form.setValue('customer_type', type);
    // Reset type-specific fields
    if (type === 'ORGANIZATION') {
      form.setValue('full_name', form.getValues('full_name') || '');
    }
  };

  const isCurrentTask = (generation: number, taskId: number) => {
    const current = scanContextRef.current;
    return current.taskId === taskId
      && isCurrentCccdScan(generation, current.generation, current.active, current.customerType);
  };

  const handleCccdParsed = async (data: CCCDQrData, generation: number, taskId: number) => {
    const current = scanContextRef.current;
    if (current.taskId !== taskId
      || !isCurrentCccdScan(generation, current.generation, current.active, current.customerType)) return;
    const fields = mapCccdToCustomerFields(data, 'display');
    for (const [name, value] of Object.entries(fields)) {
      form.setValue(name as keyof CustomerFormData, value, { shouldDirty: true });
    }
    if (data.permanentAddress) {
      if (data.source === 'ocr') return;
      const beforeLookup = form.getValues([
        'province',
        'district',
        'ward',
      ]);
      try {
        const res = await lookupAddressFromText(data.permanentAddress);
        if (!isCurrentTask(generation, taskId)) return;
        // Seed React Query cache trước để useDistricts/useWards có data ngay sau re-render.
        if (res.provinceCode && res.districts) {
          queryClient.setQueryData(['address', 'districts', res.provinceCode], res.districts);
        }
        if (res.districtCode && res.wards) {
          queryClient.setQueryData(['address', 'wards', res.districtCode], res.wards);
        }
        // Lookup chỉ điền mã hành chính; giữ nguyên địa chỉ đầy đủ đã đọc từ CCCD.
        // Set tỉnh trước, chờ Radix Select mount SelectItem cho cấp dưới rồi mới set
        // (Radix reset value về '' nếu không khớp SelectItem nào đang mount).
        // setTimeout(0) không đủ trên iOS Safari thật — chờ 2 animation frame để chắc
        // React đã commit + paint xong trước khi set cấp tiếp theo.
        const waitFrame = () =>
          new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r()))
          );
        if (res.provinceCode) {
          if (form.getValues('province') === beforeLookup[0]) {
            form.setValue('province', res.provinceCode, { shouldDirty: true });
          }
        }
        if (res.districtCode) {
          await waitFrame();
          if (!isCurrentTask(generation, taskId)) return;
          if (form.getValues('district') === beforeLookup[1]) {
            form.setValue('district', res.districtCode, { shouldDirty: true });
          }
        }
        if (res.wardCode) {
          await waitFrame();
          if (!isCurrentTask(generation, taskId)) return;
          if (form.getValues('ward') === beforeLookup[2]) {
            form.setValue('ward', res.wardCode, { shouldDirty: true });
          }
        }
      } catch (e) {
        console.error('Address lookup failed:', e);
      }
    }
  };
  const handleScannerTaskStart = (taskId: number) => {
    const current = scanContextRef.current;
    if (isCurrentCccdScan(scannerGeneration, current.generation, current.active, current.customerType)) {
      current.taskId = taskId;
    }
  };
  const scannerCallback = (data: CCCDQrData, taskId: number) =>
    handleCccdParsed(data, scannerGeneration, taskId);

  return (
    <Form {...form}>
            <form onSubmit={form.handleSubmit(submit, errors => {void focusFirstError(errors);})} className="space-y-6">
        {form.formState.errors.root?.server?.message && <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{form.formState.errors.root.server.message}</p>}
        <fieldset disabled={isSubmitting || saving || blocked || locked} className="space-y-3 md:space-y-6 max-md:min-w-0">
        {/* Toggle Cá nhân / Tổ chức */}
        <div className="bg-white rounded-lg border p-3 md:p-4">
          <div className="flex gap-2 max-md:[&>button]:flex-1 max-md:[&>button]:min-h-11">
            <Button
              type="button"
              variant={!isOrganization ? 'default' : 'outline'}
              onClick={() => handleTypeChange('INDIVIDUAL')}
              className={!isOrganization ? 'bg-green-600 hover:bg-green-700' : ''}
            >
              Cá nhân
            </Button>
            <Button
              type="button"
              variant={isOrganization ? 'default' : 'outline'}
              onClick={() => handleTypeChange('ORGANIZATION')}
              className={isOrganization ? 'bg-green-600 hover:bg-green-700' : ''}
            >
              Tổ chức
            </Button>
          </div>
        </div>

        {/* QR CCCD scan — chỉ áp dụng cho khách cá nhân */}
        {!isOrganization && (
          <div className="bg-white rounded-lg border p-3 md:p-4">
            <CCCDQrUpload
              key={scannerGeneration}
              onParsed={scannerCallback}
              onTaskStart={handleScannerTaskStart}
            />
          </div>
        )}

        {/* Image Upload Section */}
        <div className="bg-white rounded-lg border p-3 md:p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-700">Hình ảnh</h3>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-4 max-md:[&_[data-clipboard-image-paste-target=upload]]:h-14">
            <ImageUploadZone
              key={customerType}
              onUploadingChange={trackImage}
              label={isOrganization ? 'Đăng ký kinh doanh' : 'CCCD mặt trước'}
              value={form.watch('id_images')?.front}
              onChange={(url) => {
                const current = form.getValues('id_images') || {};
                form.setValue('id_images', { ...current, front: url });
              }}
              bucket="customer-images"
              imagePolicy={isOrganization ? undefined : 'identity-original'}
            />
            {!isOrganization && (
              <>
                <ImageUploadZone
                  onUploadingChange={trackImage}
                  label="CCCD mặt sau"
                  value={form.watch('id_images')?.back}
                  onChange={(url) => {
                    const current = form.getValues('id_images') || {};
                    form.setValue('id_images', { ...current, back: url });
                  }}
                  bucket="customer-images"
                  imagePolicy="identity-original"
                />
                <ImageUploadZone
                  onUploadingChange={trackImage}
                  label="Hộ chiếu"
                  value={form.watch('id_images')?.passport}
                  onChange={(url) => {
                    const current = form.getValues('id_images') || {};
                    form.setValue('id_images', { ...current, passport: url });
                  }}
                  bucket="customer-images"
                />
              </>
            )}
          </div>
        </div>

        {/* Thông tin chung */}
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-700">Thông tin chung</h3>
          {isOrganization ? <CustomerOrganizationFields /> : <CustomerIndividualFields />}
        </div>

        {/* Địa chỉ */}
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-700">Địa chỉ</h3>
          <AddressCascadingDropdowns
            provinceValue={form.watch('province')}
            districtValue={form.watch('district')}
            wardValue={form.watch('ward')}
            onProvinceChange={(v) => form.setValue('province', v)}
            onDistrictChange={(v) => form.setValue('district', v)}
            onWardChange={(v) => form.setValue('ward', v)}
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              control={form.control}
              name="detailed_address"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Địa chỉ chi tiết</FormLabel>
                  <FormControl>
                    <Input placeholder="Nhập địa chỉ chi tiết" {...field} value={field.value ?? ''} />
                  </FormControl>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="current_residence"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Chỗ ở hiện tại</FormLabel>
                  <FormControl>
                    <Input placeholder="Nhập chỗ ở hiện tại" {...field} value={field.value ?? ''} />
                  </FormControl>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="permanent_address"
              render={({ field }) => (
                <FormItem className="md:col-span-2">
                  <FormLabel>Địa chỉ thường trú</FormLabel>
                  <FormControl>
                    <Input placeholder="Nhập địa chỉ thường trú" {...field} value={field.value ?? ''} />
                  </FormControl>
                </FormItem>
              )}
            />
          </div>
        </div>

        <div className="bg-white rounded-lg border p-3 md:p-4">
          <CustomerAdministrativeAddress
            province={form.watch('province')}
            district={form.watch('district')}
            ward={form.watch('ward')}
            detailedAddress={form.watch('detailed_address')}
            permanentAddress={form.watch('permanent_address')}
          />
        </div>

        {/* Thông tin khác */}
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-700">Thông tin khác</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {!isOrganization && (
              <FormField
                control={form.control}
                name="occupation"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Nghề nghiệp</FormLabel>
                    <FormControl>
                      <Input placeholder="Nhập nghề nghiệp" {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />
            )}
            <FormField
              control={form.control}
              name="fingerprint_code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Mã vân tay cửa ra vào</FormLabel>
                  <FormControl>
                    <Input placeholder="Nhập mã vân tay" {...field} value={field.value ?? ''} />
                  </FormControl>
                </FormItem>
              )}
            />
          </div>
        </div>

        {/* Thông tin xe */}
        <div className="bg-white rounded-lg border p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-700">Thông tin xe</h3>
          <CustomerVehiclesSection />
        </div>

        {/* Submit */}
        <div className="flex justify-end gap-3">
          <Button type="submit" disabled={isSubmitting || saving || blocked || locked || pendingImages > 0} className="bg-green-600 hover:bg-green-700">
            {isSubmitting ? 'Đang lưu...' : 'Lưu'}
          </Button>
        </div>
        </fieldset>
      </form>
    </Form>
  );
}
