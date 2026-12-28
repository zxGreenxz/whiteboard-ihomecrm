import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionCheck';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { DateInput } from '@/components/ui/date-input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { meterFormSchema, type MeterFormValues } from '@/lib/meterReadingValidation';
import { useCreateMeter, useMeters, useUpdateMeter, type MeterWithRoom } from '@/hooks/useMeters';
import { useBuildings } from '@/hooks/useBuildings';
import { useRooms } from '@/hooks/useRooms';
import { focusFirstError } from '@/lib/formErrors';
import { isDuplicateMeterCode } from '@/lib/meterFeedback';
import {recordWriteBlocked,recordWriteMessage} from '@/lib/recordWriteOutcome';

interface MeterFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meter?: MeterWithRoom | null;
}

const METER_TYPE_OPTIONS = [
  { value: 'ELECTRICITY', label: 'Điện' },
  { value: 'WATER', label: 'Nước' },
  { value: 'GAS', label: 'Gas' },
] as const;

const MeterForm = ({ open, onOpenChange, meter }: MeterFormProps) => {
  const formRef = useRef<HTMLFormElement>(null);
  const isEditing = !!meter;
  const [failure,setFailure]=useState<unknown>();
  const [blocked,setBlocked]=useState(false);
  const draftKey=useRef<string|null>(null);
  const createMeter = useCreateMeter();
  const updateMeter = useUpdateMeter();

  const buildingsQuery=useBuildings();
  const {data:buildings}=buildingsQuery;
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('');
  const roomsQuery=useRooms(selectedBuildingId||undefined);
  const {data:rooms}=roomsQuery;
  const sources=[buildingsQuery,roomsQuery];
  const sourceBlocked=sources.some(query=>query.isError||query.isLoading);

  const form = useForm<MeterFormValues>({
    resolver: zodResolver(meterFormSchema) as Resolver<MeterFormValues>,
    defaultValues: {
      building_id: '',
      room_id: '',
      meter_type: undefined,
      code: '',
      initial_reading: 0,
      installation_date: '',
      location_note: '',
    },
  });

  // Populate form when editing, reset when adding
  useEffect(() => {
    const key=meter?.id??'create';
    if(draftKey.current===key && (failure || form.formState.isDirty))return;
    draftKey.current=key;setFailure(undefined);setBlocked(false);
    if (meter && open) {
      const values: MeterFormValues = {
        building_id: meter.building_id || '',
        room_id: meter.room_id || '',
        meter_type: meter.meter_type as 'ELECTRICITY' | 'WATER' | 'GAS',
        code: meter.code || '',
        initial_reading: meter.initial_reading ?? 0,
        installation_date: meter.installation_date || '',
        location_note: meter.location_note || '',
      };
      setSelectedBuildingId(meter.building_id || '');
      form.reset(values);
    } else if (!meter && open) {
      form.reset({
        building_id: '',
        room_id: '',
        meter_type: undefined,
        code: '',
        initial_reading: 0,
        installation_date: '',
        location_note: '',
      });
      setSelectedBuildingId('');
    }
  }, [meter, open, form]);

  const onSubmit = async (data: MeterFormValues) => {
    if(blocked||sourceBlocked)return;form.clearErrors('root.server');
    try {
      if (isEditing) {
        await updateMeter.mutateAsync({
          id: meter.id,
          updates: {
            building_id: data.building_id,
            room_id: data.room_id,
            meter_type: data.meter_type,
            code: data.code,
            initial_reading: data.initial_reading,
            installation_date: data.installation_date || null,
            location_note: data.location_note || null,
          },
        });
      } else {
        await createMeter.mutateAsync({
          building_id: data.building_id,
          room_id: data.room_id,
          meter_type: data.meter_type,
          code: data.code,
          initial_reading: data.initial_reading,
          installation_date: data.installation_date || null,
          location_note: data.location_note || null,
        });
      }
      draftKey.current=null;
      onOpenChange(false);
      form.reset();
    } catch (error: unknown) {
      // Đợt 9 (luật 5): đường TẠO không bao giờ khoá form (hook gửi lại đúng mã công tơ cũ). Đường sửa giữ như trước.
      setFailure(error);setBlocked(isEditing && recordWriteBlocked(error));
      form.setError('root.server',{type:'server',message:recordWriteMessage(error,'lưu công tơ')});
      if (isDuplicateMeterCode(error)) {
        form.setError('code', { message: 'Mã công tơ đã tồn tại' });
        await focusFirstError({ code: 'Mã công tơ đã tồn tại' }, { root: formRef.current });
      }
    }
  };

  const isPending = createMeter.isPending || updateMeter.isPending;

  return (
    <Dialog open={open} onOpenChange={value=>{if(!form.formState.isSubmitting&&!isPending)onOpenChange(value);}}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-[600px] max-h-[90vh]">
        <DialogHeader>
          <DialogTitle>{isEditing ? 'Sửa công tơ' : 'Thêm công tơ'}</DialogTitle>
        </DialogHeader>

        <ScrollArea className="max-h-[calc(90vh-120px)] pr-4">
          <Form {...form}>
            <form ref={formRef} onSubmit={form.handleSubmit(onSubmit, errors => { void focusFirstError(errors, { root: formRef.current }); })} className="space-y-4">
              {form.formState.errors.root?.server?.message && <p role="alert" className="text-sm text-destructive">{form.formState.errors.root.server.message}</p>}
              {sourceBlocked && <div role="alert" className="rounded border border-destructive p-3 text-sm">Chưa tải đủ tòa hoặc phòng. Tải lại trước khi lưu.<Button type="button" variant="outline" onClick={()=>{for(const query of sources)void query.refetch();}}>Tải lại dữ liệu</Button></div>}
              <fieldset disabled={blocked || sourceBlocked || isPending || form.formState.isSubmitting} className="space-y-4">
              {/* Tòa nhà (*) */}
              <FormField
                control={form.control}
                name="building_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Tòa nhà *</FormLabel>
                    <Select
                      onValueChange={(val) => {
                        field.onChange(val);
                        setSelectedBuildingId(val);
                        form.setValue('room_id', '');
                      }}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Chọn tòa nhà" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {buildings?.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Phòng (*) - phụ thuộc Tòa nhà */}
              <FormField
                control={form.control}
                name="room_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Phòng *</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Chọn phòng" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {rooms?.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-2 gap-4">
                {/* Loại công tơ (*) */}
                <FormField
                  control={form.control}
                  name="meter_type"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Loại công tơ *</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Chọn loại" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {METER_TYPE_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Mã công tơ (*) */}
                <FormField
                  control={form.control}
                  name="code"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Mã công tơ *</FormLabel>
                      <FormControl>
                        <Input placeholder="VD: CTD-201" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Thông tin bổ sung */}
              <div className="space-y-4 pt-4 border-t">
                <div className="grid grid-cols-2 gap-4">
                  {/* Chỉ số ban đầu */}
                  <FormField
                    control={form.control}
                    name="initial_reading"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Chỉ số ban đầu</FormLabel>
                        <FormControl>
                          <NumberInput
                            allowDecimal
                            value={field.value}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            name={field.name}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Ngày lắp đặt */}
                  <FormField
                    control={form.control}
                    name="installation_date"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Ngày lắp đặt</FormLabel>
                        <FormControl>
                          <DateInput
                            value={field.value || ''}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            name={field.name}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Ghi chú vị trí */}
                <FormField
                  control={form.control}
                  name="location_note"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Ghi chú vị trí</FormLabel>
                      <FormControl>
                        <Textarea placeholder="VD: Tầng 2, hành lang" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              </fieldset>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Hủy
                </Button>
                <Button type="submit" disabled={blocked || sourceBlocked || isPending || form.formState.isSubmitting}>
                  {isPending ? 'Đang lưu...' : 'Lưu'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
};

export default MeterForm;

interface QuickElectricMeterProps {
  buildingId: string;
  buildingName?: string;
  buildingOrganizationId: string | null | undefined;
  roomId: string;
  roomName: string;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCreated: (meter: { id: string; initial_reading: number }) => void;
}

const quickMeterSchema = z.object({
  code: z.string().trim().min(1, 'Vui lòng nhập mã công tơ.'),
  reading: z.string().trim().min(1, 'Vui lòng nhập chỉ số đầu, kể cả khi bằng 0.')
    .regex(/^\d{1,8}([.,]\d{1,2})?$/, 'Nhập số từ 0 đến 99.999.999,99 kWh, tối đa 2 chữ số thập phân.'),
});

/** Chỉ nạp danh sách công tơ của phòng đang mở, không truy vấn theo từng dòng Excel. */
export function QuickElectricMeter(props: QuickElectricMeterProps) {
  const { buildingId, roomId, roomName, disabled, onOpenChange } = props;
  const permissions = useMyPermissions();
  const { selectedOrganizationId } = useOrganization();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const allowed = !!buildingId && !!roomId && !!selectedOrganizationId
    && props.buildingOrganizationId === selectedOrganizationId && !permissions.isError && !permissions.isLoading
    && canUse(permissions.data, 'meters', 'create', buildingId);
  // Khi chuyển bố cục điện thoại/máy tính, khôi phục trạng thái của màn hóa đơn.
  useEffect(() => {
    if (!open) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);

  if (!allowed && !open) return <span title="Chưa có công tơ điện">—</span>;
  return (
    <>
      <Button ref={trigger} type="button" size="sm" variant="outline"
        className="h-11 w-full border-dashed border-primary/50 bg-primary/5 px-1 font-semibold text-primary hover:bg-primary/10 hover:text-primary md:h-7 md:text-xs"
        aria-label={`Tạo công tơ điện phòng ${roomName}`} disabled={disabled || !allowed}
        onClick={() => setOpen(true)}>
        Tạo
      </Button>
      {open && <QuickMeterDialog key={roomId} {...props} disabled={disabled || !allowed} onClose={() => setOpen(false)} returnFocus={() => trigger.current?.focus()} />}
    </>
  );
}

function QuickMeterDialog({
  roomName, roomId, buildingId, buildingName, buildingOrganizationId, disabled, onClose, onCreated, returnFocus,
}: QuickElectricMeterProps & { onClose: () => void; returnFocus: () => void }) {
  const existing = useMeters(roomId, 'ELECTRICITY');
  const createMeter = useCreateMeter();
  const form = useForm<z.infer<typeof quickMeterSchema>>({
    resolver: zodResolver(quickMeterSchema),
    defaultValues: { reading: '', code: ['CTD', buildingName, roomName].filter(Boolean).join('-').replace(/\s+/g, '-') },
  });
  const sending = useRef(false);
  const canSave = useRef(false);
  useEffect(() => {
    canSave.current = !disabled;
    return () => { canSave.current = false; };
  }, [disabled]);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const pending = form.formState.isSubmitting || createMeter.isPending;
  const hasMeter = !!existing.data?.length;
  const blocked = unconfirmed || disabled || existing.isLoading || existing.isError || hasMeter;

  const save = form.handleSubmit(async ({ code, reading }) => {
    if (sending.current || blocked) return;
    sending.current = true;
    try {
      // Kiểm tra lại vì có thể người khác vừa tạo công tơ cho phòng này.
      const check = await existing.refetch();
      if (!canSave.current) return;
      if (check.isError || !check.data) {
        form.setError('root.server', { message: 'Chưa kiểm tra được công tơ của phòng. Vui lòng thử lại.' });
        return;
      }
      if (check.data.length) {
        form.setError('root.server', { message: 'Phòng đã có công tơ điện. Vui lòng tải lại dữ liệu hóa đơn.' });
        return;
      }
      const initialReading = Number(reading.replace(',', '.'));
      const meter = await createMeter.mutateAsync({
        building_id: buildingId, room_id: roomId, meter_type: 'ELECTRICITY',
        code, initial_reading: initialReading,
      });
      if (!meter.id || meter.organization_id !== buildingOrganizationId || meter.room_id !== roomId || meter.building_id !== buildingId ||
          meter.meter_type !== 'ELECTRICITY' || meter.initial_reading !== initialReading) {
        setUnconfirmed(true);
        form.setError('root.server', { message: 'Chưa xác nhận được công tơ và chỉ số đầu. Hãy tải lại dữ liệu để đối chiếu.' });
        return;
      }
      onClose();
      onCreated({ id: meter.id, initial_reading: meter.initial_reading });
    } catch (error) {
      if (isDuplicateMeterCode(error)) {
        form.setError('code', { message: 'Mã công tơ đã tồn tại. Vui lòng chọn mã khác.' }, { shouldFocus: true });
      } else {
        setUnconfirmed(recordWriteBlocked(error));
        form.setError('root.server', { message: recordWriteMessage(error, 'tạo công tơ điện') });
      }
    } finally {
      sending.current = false;
    }
  });

  return (
    <Dialog open onOpenChange={value => { if (!value && !pending && !sending.current) onClose(); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-lg"
        hideClose={pending}
        onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}
        onOpenAutoFocus={event => { event.preventDefault(); form.setFocus('reading'); }}>
        <DialogHeader>
          <DialogTitle>Tạo công tơ điện</DialogTitle>
          <DialogDescription>{buildingName && `${buildingName} · `}Phòng {roomName}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="space-y-4" onKeyDown={event => event.stopPropagation()}
            onSubmit={event => { event.stopPropagation(); void save(event); }}>
            <fieldset className="space-y-3" disabled={pending || disabled || hasMeter || unconfirmed}>
              <FormField control={form.control} name="reading" render={({ field }) => (
                <FormItem>
                  <FormLabel>Chỉ số đầu (kWh)</FormLabel>
                  <FormControl><Input {...field} inputMode="decimal" placeholder="Nhập chỉ số đầu" autoComplete="off" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="code" render={({ field }) => (
                <FormItem>
                  <FormLabel>Mã công tơ</FormLabel>
                  <FormControl><Input {...field} autoComplete="off" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </fieldset>
            {disabled ? <p role="alert" className="text-sm text-destructive">Không thể thêm công tơ tại phòng này. Hãy kiểm tra lại phòng và quyền tạo công tơ.</p>
              : existing.isError ? <p role="alert" className="text-sm text-destructive">Chưa tải được công tơ của phòng. <Button type="button" variant="link" onClick={() => void existing.refetch()}>Tải lại</Button></p>
              : hasMeter ? <p role="alert" className="text-sm">Phòng đã có công tơ điện. Vui lòng tải lại dữ liệu hóa đơn.</p>
              : form.formState.errors.root?.server?.message && <p role="alert" className="text-sm text-destructive">{form.formState.errors.root.server.message}</p>}
            <p className="text-xs text-muted-foreground">Công tơ được lưu ngay, kể cả khi bạn hủy hóa đơn sau đó.</p>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Hủy</Button>
              <Button type="submit" disabled={pending || blocked}>{pending ? 'Đang tạo…' : existing.isLoading ? 'Đang kiểm tra…' : 'Tạo công tơ'}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
