import { useEffect, useState, useRef } from 'react';
import { confirmedRecordId, recordWriteMessage, repeatableWrite } from '@/lib/recordWriteOutcome';
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useUpdateBuilding } from "@/hooks/useBuildings";
import type { Database } from "@/integrations/supabase/types";
import { CommissionTiersField } from "./CommissionTiersField";
import { DEFAULT_COMMISSION_TIERS, type CommissionTier } from "@/types/building";
import { BuildingLegalOwnerFields } from './BuildingLegalOwnerFields';
import { useBuildingLegalOwnerForm } from '@/hooks/useBuildingLegalOwnerForm';
import { focusFirstError } from '@/lib/formErrors';
import { useBuildingSavePending } from '@/hooks/useBuildingSavePending';
import { useOrganization } from '@/contexts/OrganizationContext';
import type { BuildingLegalOwner } from '@/lib/buildingLegalOwner';
import { hasCommissionTierChange, isCommissionReasonValid } from '@/lib/commissionAudit';
import { CommissionReasonField } from '@/components/income-expenses/CommissionReasonField';
import { buildingDistrictSchema } from '@/lib/buildingDistrict';
import { BuildingDistrictField } from './BuildingDistrictField';

type Building = Database["public"]["Tables"]["buildings"]["Row"];

const commissionTierSchema = z.object({
  min_months: z.number().min(0),
  max_months: z.number().min(0),
  rate_percent: z.number().min(0).max(100),
}).refine((d) => d.min_months <= d.max_months, {
  message: "Tháng bắt đầu phải <= tháng kết thúc",
});

const buildingSchema = z.object({
  name: z.string().min(1, "Tên tòa nhà là bắt buộc"),
  code: z.string().optional(),
  type: z.enum(["APARTMENT", "DORMITORY", "HOUSE", "OFFICE", "SLEEPBOX", "HOMESTAY"]),
  status: z.enum(["ACTIVE", "INACTIVE", "MAINTENANCE"]),
  province: z.string().min(1, "Tỉnh/Thành phố là bắt buộc"),
  // «Khu vực (quận cũ)» bắt buộc — toà cũ đang trống (vd 65NTG) phải chọn được rồi mới lưu.
  district: buildingDistrictSchema,
  ward: z.string().min(1, "Phường/Xã là bắt buộc"),
  street_address: z.string().optional(),
  total_floors: z.string().optional(),
  description: z.string().optional(),
  commission_tiers: z.array(commissionTierSchema).default(DEFAULT_COMMISSION_TIERS),
});

type BuildingFormValues = z.infer<typeof buildingSchema>;

interface EditBuildingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  building: Building;
}

export function EditBuildingDialog({
  open,
  onOpenChange,
  building,
}: EditBuildingDialogProps) {
  const [commissionChangeReason, setCommissionChangeReason] = useState('');
  const [commissionReasonError, setCommissionReasonError] = useState(false);
  useEffect(() => {setCommissionChangeReason('');setCommissionReasonError(false);}, [open, building.id]);
  const {selectedOrganizationId}=useOrganization();
  // Dấu «lưu tòa và chủ sở hữu» bản trước (nếu còn) chỉ còn là lời nhắc chỉ đọc: không chặn gì, gỡ sau lần lưu xong.
  const priorSave=useBuildingSavePending(`edit:${building.id}`,selectedOrganizationId,open,'building-owner-form-save');
  const savedOwner=useRef<BuildingLegalOwner|null>(null);
  const updateBuilding = useUpdateBuilding({ silentSuccess: true });
  const owner = useBuildingLegalOwnerForm(building.id, open);
  const [coreSaved, setCoreSaved] = useState(false);
  const [coreFailure, setCoreFailure] = useState<unknown>();
  const draftKey = useRef<string | null>(null);
  const [partialMessage, setPartialMessage] = useState<string | null>(null);
  useEffect(() => { setCoreSaved(false); setPartialMessage(null); }, [building.id]);

  const form = useForm<BuildingFormValues>({
    resolver: zodResolver(buildingSchema) as Resolver<BuildingFormValues>,
    defaultValues: {
      name: building.name,
      code: building.code || "",
      type: building.type,
      status: building.status,
      province: building.province,
      district: building.district,
      ward: building.ward,
      street_address: building.street_address || "",
      total_floors: building.total_floors?.toString() || "",
      description: building.description || "",
      commission_tiers:
        ((building as any).commission_tiers as CommissionTier[]) ?? DEFAULT_COMMISSION_TIERS,
    },
  });

  // Update form when building changes
  useEffect(() => {
    if (building) {
      if(draftKey.current === building.id && (coreFailure || coreSaved || form.formState.isDirty)) return;
      const editingId = building.id;
      draftKey.current = editingId; setCoreFailure(undefined);
      form.reset({
        name: building.name,
        code: building.code || "",
        type: building.type,
        status: building.status,
        province: building.province,
        district: building.district,
        ward: building.ward,
        street_address: building.street_address || "",
        total_floors: building.total_floors?.toString() || "",
        description: building.description || "",
        commission_tiers:
          ((building as any).commission_tiers as CommissionTier[]) ?? DEFAULT_COMMISSION_TIERS,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [building]);

  // Đợt 9 (luật 5): không còn dấu lồng «chờ đối chiếu». Sửa tòa là đặt giá trị theo mã (cách A; hoa hồng chỉ ghi lịch sử khi
  // giá trị thật sự đổi — `guard_commission_basis_v1` md5 f64219a6), chủ sở hữu upsert theo tòa: kết quả chưa rõ báo rõ, không
  // khoá, bấm Cập nhật lại gửi lại đúng thông tin. Lõi đã lưu thì lần bấm sau chỉ lưu tiếp chủ sở hữu.
  const onSubmit = async (data: BuildingFormValues) => {
    const tiersChanged = hasCommissionTierChange(building.commission_tiers, data.commission_tiers);
    if (!coreSaved && tiersChanged && !isCommissionReasonValid(commissionChangeReason)) {
      setCommissionReasonError(true);void focusFirstError({'edit-building-commission-reason':'Nhập lý do thay đổi cấu hình hoa hồng.'});return;
    }
    if (!await owner.validate()) return;
    form.clearErrors('root.server');
    setPartialMessage(null);
    // Như form tòa (review đợt 9): ô chủ sở hữu đã sửa thì gửi giá trị đang nhập; chưa sửa thì dùng ảnh chụp đã chốt, nếu có.
    const ownerEdited = owner.form.formState.isDirty;
    const ownerSnapshot = ownerEdited || !savedOwner.current ? owner.form.getValues() : savedOwner.current;
    let saved = coreSaved;
    try {
      if(!selectedOrganizationId)throw new Error('Chọn tổ chức trước khi lưu tòa.');
      const corePayload={name:data.name,code:data.code||null,type:data.type,status:data.status,province:data.province,district:data.district,ward:data.ward,street_address:data.street_address||null,total_floors:data.total_floors?Number(data.total_floors):null,description:data.description||null,commission_tiers:data.commission_tiers as any};
      const recovering = saved;
      if (!saved) {
        await repeatableWrite('cập nhật tòa nhà', async () => confirmedRecordId(
          await updateBuilding.mutateAsync({id:building.id,updates:corePayload,commissionChangeReason:tiersChanged?commissionChangeReason:undefined}),
          'cập nhật tòa nhà', building.id));
        saved = true; setCoreSaved(true); if (ownerEdited) savedOwner.current = ownerSnapshot;
      }
      await repeatableWrite('lưu chủ sở hữu của tòa', () => owner.save(building.id, ownerSnapshot, recovering));
      try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'building-owner-form-save', businessKey: `edit:${building.id}` }); }
      catch { /* Dấu bản trước không còn chặn gì; gỡ hỏng thì lần lưu sau gỡ lại. */ }
      savedOwner.current=null;
      setCoreSaved(false);
      draftKey.current = null;
      onOpenChange(false);
    } catch (error) {
      if (saved) setPartialMessage(`Tòa đã cập nhật (mã ${building.id}) nhưng chưa lưu xong chủ sở hữu: ${recordWriteMessage(error,'lưu chủ sở hữu của tòa')} Bấm Cập nhật để lưu tiếp chủ sở hữu cho đúng tòa này.`);
      else {
        setCoreFailure(error);
        form.setError('root.server', {type:'server',message:recordWriteMessage(error,'cập nhật tòa nhà')});
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={value => { if (!form.formState.isSubmitting && (value || !coreSaved)) onOpenChange(value); }}>
      <DialogContent className="sm:max-w-[600px] max-h-[90vh]">
        <DialogHeader>
          <DialogTitle>Chỉnh sửa Tòa nhà</DialogTitle>
          <DialogDescription>
            Cập nhật thông tin tòa nhà
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[calc(90vh-120px)] pr-4">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit, errors => { void focusFirstError(errors); })} className="space-y-4">
              {priorSave && <p role="alert" className="rounded border border-amber-500 p-3 text-sm">Một lần lưu tòa này ở phiên bản trước của ứng dụng chưa được xác nhận đầy đủ. Kiểm tra thông tin đang hiện rồi bấm Cập nhật để ghi lại đúng nội dung đang nhập; lần lưu này không bị chặn.</p>}
              {partialMessage && <p role="alert" className="rounded-md border border-amber-500 p-3 text-sm">{partialMessage}</p>}
              {form.formState.errors.root?.server?.message && <p role="alert" className="text-sm text-destructive">{form.formState.errors.root.server.message}</p>}
              <fieldset disabled={coreSaved || form.formState.isSubmitting}>
              {/* Basic Info */}
              <div className="space-y-4">
                <h3 className="font-semibold text-sm">Thông tin cơ bản</h3>

                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tên tòa nhà *</FormLabel>
                      <FormControl>
                        <Input placeholder="Ví dụ: Tòa A" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="code"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Mã tòa nhà</FormLabel>
                        <FormControl>
                          <Input placeholder="TN-A" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="type"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Loại hình *</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Chọn loại hình" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="APARTMENT">Chung cư</SelectItem>
                            <SelectItem value="DORMITORY">Ký túc xá</SelectItem>
                            <SelectItem value="HOUSE">Nhà riêng</SelectItem>
                            <SelectItem value="OFFICE">Văn phòng</SelectItem>
                            <SelectItem value="SLEEPBOX">Sleepbox</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="status"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Trạng thái *</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Chọn trạng thái" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="ACTIVE">Hoạt động</SelectItem>
                            <SelectItem value="INACTIVE">Không hoạt động</SelectItem>
                            <SelectItem value="MAINTENANCE">Bảo trì</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </div>

              {/* Address */}
              <div className="space-y-4 pt-4 border-t">
                <h3 className="font-semibold text-sm">Địa chỉ</h3>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="province"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Tỉnh/Thành phố *</FormLabel>
                        <FormControl>
                          <Input placeholder="Hồ Chí Minh" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Tỉnh ở đây là ô gõ tay (không có mã API): TP.HCM ⇒ danh sách quận cũ cố định; tỉnh khác ⇒ nhập tay. */}
                  <FormField
                    control={form.control}
                    name="district"
                    render={({ field, fieldState }) => (
                      <BuildingDistrictField
                        id="edit-building-district"
                        value={field.value ?? ''}
                        onChange={value => form.setValue('district', value, { shouldValidate: true, shouldDirty: true })}
                        province={form.watch('province')}
                        error={fieldState.error?.message}
                      />
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="ward"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Phường/Xã *</FormLabel>
                      <FormControl>
                        <Input placeholder="Phường Bến Nghé" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="street_address"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Số nhà, đường</FormLabel>
                      <FormControl>
                        <Input placeholder="123 Đường ABC" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Additional Info */}
              <div className="space-y-4 pt-4 border-t">
                <h3 className="font-semibold text-sm">Thông tin bổ sung</h3>
                
                <FormField
                  control={form.control}
                  name="total_floors"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Số tầng</FormLabel>
                      <FormControl>
                        <NumberInput
                          min={0}
                          value={field.value ? parseInt(field.value, 10) : null}
                          onChange={(v) => field.onChange(v ? String(v) : "")}
                          onBlur={field.onBlur}
                          name={field.name}
                          placeholder="10"
                        />
                      </FormControl>
                      <FormDescription>
                        Tổng số tầng của tòa nhà
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Mô tả</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Mô tả chi tiết về tòa nhà..."
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Hoa hồng môi giới */}
              <div className="space-y-4 pt-4 border-t">
                <FormField
                  control={form.control}
                  name="commission_tiers"
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <CommissionTiersField
                          value={(field.value as CommissionTier[]) ?? []}
                          onChange={field.onChange}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {hasCommissionTierChange(building.commission_tiers, form.watch('commission_tiers')) && <CommissionReasonField
                  id="edit-building-commission-reason" value={commissionChangeReason} error={commissionReasonError}
                  label="Lý do đổi cấu hình hoa hồng" onChange={value => {setCommissionChangeReason(value);setCommissionReasonError(false);}} />}
              </div>

              </fieldset>
              <BuildingLegalOwnerFields {...owner} />
              <div className="flex justify-end gap-3 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={form.formState.isSubmitting}
                >
                  {coreSaved ? 'Đóng để đối chiếu tòa đã lưu' : 'Hủy'}
                </Button>
                <Button type="submit" disabled={form.formState.isSubmitting || updateBuilding.isPending || owner.saving || owner.loading || !!owner.error}>
                  {form.formState.isSubmitting ? "Đang cập nhật..." : "Cập nhật"}
                </Button>
              </div>
            </form>
          </Form>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
