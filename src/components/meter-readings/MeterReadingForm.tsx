import { RecoveredPicker } from '@/components/PhotoRecovery';
import { useEffect, useState, useCallback, useRef } from 'react';
import {
  mapMeterToReading,
  getPreviousReadingFromList,
  getMeterNameFromList,
  formatSimpleMeterName,
  isLoadEnabled,
  previousReadingWhenEditing,
  meterNameWhenEditing,
  type UnrecordedMeter,
  type MeterReadingStart,
} from './meterReadingFormUtils';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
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
import { StorageImage } from '@/components/ui/storage-image';
import { NumberInput } from '@/components/ui/number-input';
import { DateInput } from '@/components/ui/date-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { uploadProgressText } from '@/lib/storage/resilientUpload';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  meterReadingFormSchema,
  newMeterReadingFormSchema,
  validateReadingValue,
  type MeterReadingFormValues,
} from '@/lib/meterReadingValidation';
import {
  useMeterReadingStats,
  useBulkCreateMeterReadings,
  useUpdateMeterReading,
  MeterReadingBatchPartialError,
  type MeterReadingDetailed,
} from '@/hooks/useMeterReadings';
import { useUnrecordedMeters } from '@/hooks/useMeters';
import { useBuildings } from '@/hooks/useBuildings';
import { useRooms } from '@/hooks/useRooms';
import { useAuth } from '@/hooks/useAuth';
import { uploadFile, sanitizeStorageFileName } from '@/lib/storage';
import { toast } from 'sonner';
import { ImagePlus, Loader2 } from 'lucide-react';
import { LoadingState } from '@/components/loading/LoadingState';
import { closingDayIn, vnTodayISO } from '@/lib/vnDate';
import { focusFirstError } from '@/lib/formErrors';
import {recordWriteMessage} from '@/lib/recordWriteOutcome';
import { MeterReadingsRejectedError, meterRejectedRowText } from '@/lib/meterReadingRpc';
import {validateInputDrafts} from '@/lib/inputDraftValidation';

// ============================================================================
// Types
// ============================================================================

interface MeterReadingFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reading: MeterReadingDetailed | null; // null = thêm mới, non-null = sửa
  /** Chọn sẵn khi thêm mới. */
  start?: MeterReadingStart;
}

// ============================================================================
// Constants
// ============================================================================

const METER_TYPE_OPTIONS = [
  { value: 'ELECTRICITY', label: 'Điện' },
  { value: 'WATER', label: 'Nước' },
] as const;

const DEFAULT_METER_TYPE: 'ELECTRICITY' = 'ELECTRICITY';

const STORAGE_BUCKET = 'meter-images';

// ============================================================================
// Component
// ============================================================================

/** Chỉ để đối chiếu. Công tơ đã chốt không nằm trong các dòng có thể nhập và gửi đi. */
function ClosedMeters({ buildingId, roomId, meterType, month }: {
  buildingId: string;
  roomId: string;
  meterType: MeterReadingFormValues['meter_type'];
  month: string;
}) {
  const query = useMeterReadingStats({
    building_id: buildingId, room_id: roomId || null, meter_type: meterType, month,
  });
  if (query.isError) return (
    <div role="alert" className="text-sm text-destructive">
      Không tải được công tơ đã chốt. <Button type="button" variant="link" onClick={() => void query.refetch()}>Tải lại công tơ đã chốt</Button>
    </div>
  );
  if (!query.data) return <LoadingState label="công tơ đã chốt" variant="lines" rows={2} />;
  const { closedMeters } = query.data;
  if (!closedMeters.length) return <p className="text-sm text-muted-foreground text-center">Không có công tơ đã chốt cho bộ lọc đã chọn.</p>;
  return (
    <section aria-label="Công tơ đã chốt" className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <p className="text-sm font-medium">Đã chốt trong tháng ({closedMeters.length}) · Chỉ xem</p>
      <ul className="grid grid-cols-2 gap-2 text-sm text-muted-foreground sm:grid-cols-4">
        {closedMeters.map(meter => <li key={meter.id}>{formatSimpleMeterName(meter.code)}</li>)}
      </ul>
    </section>
  );
}

const MeterReadingForm = ({ open, onOpenChange, reading, start }: MeterReadingFormProps) => {
  const formRef = useRef<HTMLFormElement>(null);
  const busy=useRef(false);
  const draftKey=useRef<string|null>(null);
  const loadedFilter=useRef<string|null>(null);
  const [submitFailure,setSubmitFailure]=useState('');
  const isEditing = !!reading;
  const bulkCreate = useBulkCreateMeterReadings();
  const updateReading = useUpdateMeterReading();

  // Người đang đăng nhập — dùng làm thư mục gốc khi upload ảnh chỉ số.
  const { data: currentUser } = useAuth();

  // Building & Room selects
  const buildingsQuery=useBuildings();const {data:buildings}=buildingsQuery;
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('');
  const roomsQuery=useRooms(selectedBuildingId || undefined);const {data:rooms}=roomsQuery;
  const sourceBlocked=buildingsQuery.isLoading || buildingsQuery.isError || roomsQuery.isLoading || roomsQuery.isError;

  // UI state
  const [showUnrecordedOnly, setShowUnrecordedOnly] = useState(true);
  const [showMetersTable, setShowMetersTable] = useState(false);
  const upload = useRef<AbortController | null>(null);
  const [uploadStatus, setUploadStatus] = useState('');
  useEffect(() => () => { upload.current?.abort(); }, [open, reading?.id]);
  const [uploadingIndex, setUploadingIndex] = useState<number | null>(null);
  const [validationErrors, setValidationErrors] = useState<Record<number, string>>({});
  const [imageErrors, setImageErrors] = useState<Record<number, string>>({});

  const today = vnTodayISO();
  const currentMonth = today.slice(0, 7);

  // Form setup with Zod validation
  const form = useForm<MeterReadingFormValues>({
    resolver: isEditing ? zodResolver(meterReadingFormSchema) : zodResolver(newMeterReadingFormSchema),
    defaultValues: {
      building_id: '',
      room_id: '',
      meter_type: DEFAULT_METER_TYPE,
      settlement_month: currentMonth,
      reading_date: today,
      readings: [],
    },
  });

  const { fields, replace } = useFieldArray({
    control: form.control,
    name: 'readings',
  });

  const watchBuildingId = form.watch('building_id');
  const watchRoomId = form.watch('room_id');
  const watchMeterType = form.watch('meter_type');
  const watchMonth = form.watch('settlement_month');
  const filterKey = [watchBuildingId, watchRoomId, watchMeterType, watchMonth].join(':');

  // Query unrecorded meters based on filter selections
  const unrecordedQuery = useUnrecordedMeters({
    buildingId: watchBuildingId || undefined,
    roomId: watchRoomId || undefined,
    meterType: watchMeterType || undefined,
    month: watchMonth,
    enabled: open && !isEditing && !!watchBuildingId,
  });
  const { data: unrecordedMeters, isLoading: isLoadingMeters } = unrecordedQuery;

  // --------------------------------------------------------------------------
  // Populate form when editing
  // --------------------------------------------------------------------------
  useEffect(() => {
    if(!open)return;
    const key=reading?.id ?? 'new';
    if(draftKey.current===key && (form.formState.isDirty || submitFailure || Object.keys(imageErrors).length))return;
    draftKey.current=key;setSubmitFailure('');loadedFilter.current=null;
    if (reading && open) {
      setSelectedBuildingId(reading.building_id || '');
      form.reset({
        building_id: reading.building_id || '',
        room_id: reading.room_id || '',
        meter_type: reading.meter_type as 'ELECTRICITY' | 'WATER' | 'GAS' | null,
        settlement_month: reading.settlement_month || currentMonth,
        reading_date: reading.reading_date || today,
        readings: [
          {
            meter_id: reading.meter_id,
            current_reading: reading.current_reading ?? 0,
            notes: reading.notes || '',
            meter_image_url: reading.meter_image_url || '',
          },
        ],
      });
      setShowMetersTable(true);
    } else if (!reading && open) {
      const month = start?.month ?? currentMonth;
      form.reset({
        building_id: start?.buildingId ?? '',
        room_id: '',
        meter_type: start?.type ?? DEFAULT_METER_TYPE,
        settlement_month: month,
        reading_date: start?.day ?? closingDayIn(month, today),
        readings: [],
      });
      setSelectedBuildingId(start?.buildingId ?? '');
      setShowMetersTable(false);
      setShowUnrecordedOnly(true);
      setValidationErrors({});
    }
  }, [reading, open, form, currentMonth, today, start]);

  const metersList: UnrecordedMeter[] = unrecordedMeters ?? [];

  // --------------------------------------------------------------------------
  // Load meters into form readings array
  // --------------------------------------------------------------------------
  const loadMetersIntoForm = useCallback(() => {
    if (unrecordedQuery.isError || !unrecordedQuery.data) return;
    if (metersList.length === 0) {
      if (
        isLoadEnabled({ buildingId: watchBuildingId, month: watchMonth || '' }) &&
        !isLoadingMeters
      ) {
        toast.info('Không có công tơ chưa chốt cho bộ lọc đã chọn');
      }
      replace([]);
      setShowMetersTable(true);
      setValidationErrors({});
      return;
    }
    const readingsData = metersList.map(mapMeterToReading);
    replace(readingsData);
    setShowMetersTable(true);
    setValidationErrors({});
  }, [metersList, replace, watchBuildingId, watchMonth, isLoadingMeters, unrecordedQuery.isError, unrecordedQuery.data]);

  // Auto-load meters when filters change (add mode only)
  useEffect(() => {
    if (isEditing || !open) return;
    // Giữ bản nháp khi tải lại cùng bộ lọc. Đổi phòng/kỳ phải nạp đúng lô mới, kể cả sau lỗi lưu.
    if (loadedFilter.current === filterKey && (submitFailure || form.formState.dirtyFields.readings)) {
      setShowMetersTable(true);
      return;
    }
    if (isLoadingMeters || unrecordedQuery.isError || !unrecordedQuery.data) return;
    if (isLoadEnabled({ buildingId: watchBuildingId, month: watchMonth || '' })) {
      if (loadedFilter.current !== filterKey) {
        setSubmitFailure('');
        setImageErrors({});
        setUploadStatus('');
      }
      loadedFilter.current = filterKey;
      loadMetersIntoForm();
    } else {
      if (showMetersTable) {
        replace([]);
        setShowMetersTable(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEditing, filterKey, metersList, isLoadingMeters, unrecordedQuery.isError]);

  // --------------------------------------------------------------------------
  // Image upload
  // --------------------------------------------------------------------------
  const handleImageUpload = async (index: number, file: File) => {
    if (upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploadStatus('Đang chuẩn bị ảnh…');
    try {
      const meterId = form.getValues(`readings.${index}.meter_id`);
      setUploadingIndex(index);
      // Thư mục gốc PHẢI là uid của chính người upload — policy RESTRICTIVE
      // storage_pii_org_isolation_insert chặn ghi vào thư mục người/tổ chức khác.
      if (!currentUser?.id) {
        toast.error('Phiên đăng nhập đã hết hạn, hãy đăng nhập lại');
        return;
      }
      const path = `${currentUser.id}/readings/${Date.now()}-${crypto.randomUUID()}_${sanitizeStorageFileName(file.name)}`;
      const url = await uploadFile(STORAGE_BUCKET, path, file, {
        field: 'reading:' + meterId + ':' + form.getValues('settlement_month'),
        resilient: { signal: controller.signal, onProgress: progress => setUploadStatus(uploadProgressText(progress)) },
      });
      if (controller.signal.aborted) return;
      if (!meterId || form.getValues(`readings.${index}.meter_id`) !== meterId) {
        toast.error('Danh sách công tơ đã thay đổi. Hãy chọn đúng công tơ rồi tải lại ảnh.');
        return;
      }
      form.setValue(`readings.${index}.meter_image_url`, url);
      setImageErrors(previous => { const next = { ...previous }; delete next[index]; return next; });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Image upload error:', error);
      setImageErrors(previous => ({ ...previous, [index]: 'Không tải được ảnh công tơ. Chọn lại ảnh trước khi lưu.' }));
      toast.error('Không thể tải lên ảnh công tơ');
      void focusFirstError({ [`readings.${index}.meter_image_url`]: 'Không tải được ảnh' }, { root: formRef.current });
    } finally {
      upload.current = null;
      setUploadStatus('');
      setUploadingIndex(null);
    }
  };

  // --------------------------------------------------------------------------
  // Helpers: previous reading & meter name
  // --------------------------------------------------------------------------
  const getPreviousReading = (meterId: string): number => {
    if (isEditing && reading) {
      return previousReadingWhenEditing(reading);
    }
    return getPreviousReadingFromList(meterId, metersList);
  };

  const getMeterName = (meterId: string): string => {
    if (isEditing && reading) {
      return meterNameWhenEditing(reading);
    }
    return getMeterNameFromList(meterId, metersList);
  };

  // --------------------------------------------------------------------------
  // Validation: reading values >= previous
  // --------------------------------------------------------------------------
  const validateReadings = (): boolean => {
    const errors: Record<number, string> = {};
    const readings = form.getValues('readings');
    let valid = true;

    readings.forEach((r, index) => {
      // Dòng để trống (giá trị mặc định 0) không nằm trong lô ghi mới.
      if (!isEditing && r.current_reading === 0) return;
      const previousReading = getPreviousReading(r.meter_id);
      const error = validateReadingValue(r.current_reading, previousReading);
      if (error) {
        errors[index] = error;
        valid = false;
      }
    });

    setValidationErrors(errors);
    if (!valid) void focusFirstError(Object.fromEntries(Object.entries(errors).map(([index, message]) => [`readings.${index}.current_reading`, message])), { root: formRef.current });
    return valid;
  };

  // --------------------------------------------------------------------------
  // Submit handler
  // --------------------------------------------------------------------------
  const onSubmit = async (data: MeterReadingFormValues) => {
    if (busy.current || uploadingIndex !== null || bulkCreate.isPending || updateReading.isPending || sourceBlocked || (!isEditing && (unrecordedQuery.isLoading || unrecordedQuery.isError || !unrecordedQuery.data)) || !validateInputDrafts(formRef.current)) return;
    if (!isEditing && (!showMetersTable || loadedFilter.current !== filterKey)) return;
    if (!validateReadings()) return;

    busy.current=true;setSubmitFailure('');
    // Vị trí trong form của từng dòng gửi lên (dòng chỉ số 0 không gửi): hàm ghi đánh số dòng lỗi theo thứ tự gửi.
    let sentIndexes: number[] = [];
    try {
      if (isEditing && reading) {
        // Update single reading
        const readingData = data.readings[0];
        await updateReading.mutateAsync({
          id: reading.id,
          current_reading: readingData.current_reading,
          reading_date: data.reading_date,
          notes: readingData.notes || undefined,
          meter_image_url: readingData.meter_image_url || undefined,
        });
      } else {
        // Bulk create readings (only rows with current_reading > 0)
        sentIndexes = data.readings.flatMap((r, index) => (r.current_reading > 0 ? [index] : []));
        const readingsToCreate = data.readings
          .filter((r) => r.current_reading > 0)
          .map((r) => ({
            building_id: data.building_id,
            meter_id: r.meter_id,
            reading_date: data.reading_date,
            current_reading: r.current_reading,
            notes: r.notes || undefined,
            meter_image_url: r.meter_image_url || undefined,
          }));

        if (readingsToCreate.length === 0) {
          toast.error('Vui lòng nhập ít nhất 1 chỉ số');
          return;
        }

        await bulkCreate.mutateAsync(readingsToCreate);
      }
      draftKey.current=null;loadedFilter.current=null;form.reset();onOpenChange(false);
    } catch (error) {
      setSubmitFailure(recordWriteMessage(error,'lưu chỉ số'));
      // Đợt 8: sửa một chỉ số là đặt giá trị theo mã, lặp lại được ⇒ báo rõ, giữ bản nháp, không khoá. Đợt 9: đường TẠO
      // hàng loạt cũng không khoá nữa: lần bấm sau gửi lại cùng mã chống trùng, hàm ghi v2 không ghi hai lần.
      // Từ chối cả lô (vd tháng này đã có chỉ số): đánh dấu đúng dòng, chưa ghi dòng nào.
      if(error instanceof MeterReadingsRejectedError){
        const rowErrors=Object.fromEntries(error.rows.flatMap(row=>row.n && sentIndexes[row.n-1]!==undefined?[[sentIndexes[row.n-1],meterRejectedRowText(row)]]:[]));
        setValidationErrors(rowErrors);
        void focusFirstError(Object.fromEntries(Object.entries(rowErrors).map(([index,text])=>[`readings.${index}.current_reading`,text])),{root:formRef.current});
      }
    } finally {busy.current=false;}
  };

  const isPending = bulkCreate.isPending || updateReading.isPending;

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------
  return (
    <Dialog open={open} onOpenChange={next=>{if(!busy.current && !isPending && uploadingIndex===null)onOpenChange(next);}}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-[900px] max-h-[90vh]">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? 'Cập nhật chỉ số' : 'Thêm chỉ số'}
          </DialogTitle>
        </DialogHeader>

        <div className="min-w-0 max-h-[calc(90dvh-120px)] overflow-y-auto sm:pr-4">
          <Form {...form}>
            <form ref={formRef} onSubmit={form.handleSubmit(onSubmit, errors => { void focusFirstError(errors, { root: formRef.current }); })} className="space-y-4">
              {submitFailure && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{submitFailure}</p>}
              {!isEditing && unrecordedQuery.isError && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">Không tải được công tơ chưa chốt. Dữ liệu đã nhập được giữ nguyên. <Button type="button" variant="link" onClick={() => void unrecordedQuery.refetch()}>Tải lại công tơ</Button></p>}
              {sourceBlocked && <div role="alert" className="text-destructive">Chưa tải đủ toà nhà hoặc phòng. <Button type="button" variant="outline" onClick={()=>{void buildingsQuery.refetch();void roomsQuery.refetch();}}>Tải lại dữ liệu</Button></div>}
              <fieldset disabled={isPending || sourceBlocked || uploadingIndex !== null} className="min-w-0 space-y-4">
              {/* Row 1: Tòa nhà + Phòng */}
              <div className="grid grid-cols-2 gap-4">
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
                          setShowMetersTable(false);
                        }}
                        value={field.value}
                        disabled={isEditing}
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

                <FormField
                  control={form.control}
                  name="room_id"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Phòng</FormLabel>
                      <Select
                        onValueChange={(val) => {
                          field.onChange(val === '__all__' ? '' : val);
                          setShowMetersTable(false);
                        }}
                        value={field.value || '__all__'}
                        disabled={isEditing}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Tất cả phòng" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="__all__">Tất cả phòng</SelectItem>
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
              </div>

              {/* Row 2: Loại công tơ + Tháng chốt + Ngày chốt */}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="meter_type"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Loại công tơ *</FormLabel>
                      <Select
                        onValueChange={(val) => {
                          field.onChange(val);
                          setShowMetersTable(false);
                        }}
                        value={field.value ?? DEFAULT_METER_TYPE}
                        disabled={isEditing}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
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

                <FormField
                  control={form.control}
                  name="settlement_month"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tháng chốt *</FormLabel>
                      <FormControl>
                        <Input
                          type="month"
                          {...field}
                          onChange={(e) => {
                            field.onChange(e.target.value);
                            if (!form.getValues('reading_date').startsWith(e.target.value)) {
                              form.setValue('reading_date', closingDayIn(e.target.value, vnTodayISO()), { shouldValidate: true });
                            }
                            setShowMetersTable(false);
                          }}
                          disabled={isEditing}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="reading_date"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Ngày chốt *</FormLabel>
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

              {/* Checkbox: Công tơ chưa chốt trong tháng */}
              {!isEditing && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="show-unrecorded"
                    checked={showUnrecordedOnly}
                    onCheckedChange={(checked) =>
                      setShowUnrecordedOnly(checked === true)
                    }
                  />
                  <label
                    htmlFor="show-unrecorded"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                  >
                    Công tơ chưa chốt trong tháng
                  </label>
                </div>
              )}

              {/* Đang nạp công tơ: khối xám dạng dòng bảng (chủ chốt 02/10/2026). */}
              {isLoadingMeters && !isEditing && (
                <LoadingState label="danh sách công tơ" variant="table" rows={3} />
              )}

              {/* Meters table */}
              {showMetersTable && fields.length > 0 && (
                <div className="border rounded-lg">
                  <Table className="max-sm:table-fixed max-sm:[&_th]:px-1 max-sm:[&_td]:px-1 max-sm:[&_td]:break-words">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Tên công tơ</TableHead>
                        <TableHead className="text-right">Chỉ số đầu</TableHead>
                        <TableHead className="text-right max-sm:w-24">Chỉ số mới</TableHead>
                        <TableHead className="hidden sm:table-cell">Ghi chú</TableHead>
                        <TableHead className="max-sm:w-14">Hình ảnh</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {fields.map((field, index) => {
                        const previousReading = getPreviousReading(field.meter_id);
                        const error = validationErrors[index];

                        return (
                          <TableRow key={field.id}>
                            {/* Tên công tơ */}
                            <TableCell className="font-medium">
                              {getMeterName(field.meter_id)}
                            </TableCell>

                            {/* Chỉ số đầu (auto from last_reading) */}
                            <TableCell className="text-right text-muted-foreground">
                              {previousReading.toFixed(2)}
                            </TableCell>

                            {/* Chỉ số mới (input) */}
                            <TableCell>
                              <div className="flex flex-col items-end">
                                <FormField
                                  control={form.control}
                                  name={`readings.${index}.current_reading`}
                                  render={({ field: inputField }) => (
                                    <FormItem className="w-full sm:w-32">
                                      <FormControl>
                                        <NumberInput
                                          aria-label={`Chỉ số mới ${getMeterName(field.meter_id)}`}
                                          allowDecimal
                                          min={0}
                                          className={`text-right ${error ? 'border-red-500' : ''}`}
                                          value={inputField.value}
                                          onBlur={inputField.onBlur}
                                          name={inputField.name}
                                          aria-invalid={Boolean(error)}
                                          onChange={(val) => {
                                            inputField.onChange(val);
                                            if (validationErrors[index]) {
                                              setValidationErrors((prev) => {
                                                const next = { ...prev };
                                                delete next[index];
                                                return next;
                                              });
                                            }
                                          }}
                                        />
                                      </FormControl>
                                      {error && (
                                        <p className="text-xs text-red-500 mt-1">
                                          {error}
                                        </p>
                                      )}
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />
                              </div>
                            </TableCell>

                            {/* Ghi chú (ẩn trên mobile) */}
                            <TableCell className="hidden sm:table-cell">
                              <FormField
                                control={form.control}
                                name={`readings.${index}.notes`}
                                render={({ field: notesField }) => (
                                  <FormItem className="w-36">
                                    <FormControl>
                                      <Input
                                        placeholder="Ghi chú"
                                        {...notesField}
                                      />
                                    </FormControl>
                                  </FormItem>
                                )}
                              />
                            </TableCell>

                            {/* Hình ảnh (upload) */}
                            <TableCell>
                              <div className="flex flex-col gap-1">
                              <div className="flex flex-col items-center gap-1 sm:flex-row sm:gap-2">
                                {form.watch(
                                  `readings.${index}.meter_image_url`
                                ) ? (
                                  <StorageImage
                                    value={form.watch(
                                      `readings.${index}.meter_image_url`
                                    )}
                                    alt="Công tơ"
                                    className="h-10 w-10 rounded object-cover"
                                  />
                                ) : null}
                                <label className={`flex h-11 w-11 cursor-pointer items-center justify-center rounded border border-dashed focus-within:ring-2 focus-within:ring-ring ${imageErrors[index] ? 'rounded ring-2 ring-destructive' : ''}`}>
                                  <input
                                    type="file"
                                    data-field-name={`readings.${index}.meter_image_url`}
                                    aria-invalid={Boolean(imageErrors[index])}
                                    aria-label={`Chọn ảnh công tơ ${getMeterName(field.meter_id)}`}
                                    accept="image/*"
                                    className="sr-only"
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      e.currentTarget.value = '';
                                      if (file) handleImageUpload(index, file);
                                    }}
                                    disabled={uploadingIndex !== null}
                                  />
                                  {uploadingIndex === index ? (
                                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                                  ) : (
                                    <ImagePlus className="h-5 w-5 text-muted-foreground hover:text-foreground" />
                                  )}
                                </label>
                              </div>
                              {uploadingIndex === null && <RecoveredPicker onBusyChange={next => setUploadingIndex(next ? index : null)} bucket={STORAGE_BUCKET} field={'reading:' + field.meter_id + ':' + watchMonth}
                                onUse={url => {
                                  if (form.getValues(`readings.${index}.meter_id`) !== field.meter_id || form.getValues('settlement_month') !== watchMonth) return;
                                  form.setValue(`readings.${index}.meter_image_url`, url, { shouldDirty: true });
                                  setImageErrors(previous => { const next = { ...previous }; delete next[index]; return next; });
                                }} />}
                              {imageErrors[index] && <p role="alert" className="text-xs text-destructive">{imageErrors[index]}</p>}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}

              {/* Empty state */}
              {showMetersTable && fields.length === 0 && !isEditing && (
                <p className="text-sm text-muted-foreground text-center py-4">
                  Không có công tơ chưa chốt cho bộ lọc đã chọn
                </p>
              )}

              {!isEditing && !showUnrecordedOnly && watchBuildingId && watchMonth && (
                <ClosedMeters buildingId={watchBuildingId} roomId={watchRoomId} meterType={watchMeterType} month={watchMonth} />
              )}
              </fieldset>
              {/* Actions */}
              {uploadStatus && <p role="status" className="text-sm text-muted-foreground">{uploadStatus}</p>}
              <div className="flex justify-end gap-3 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Hủy
                </Button>
                <Button
                  type="submit"
                  disabled={isPending || sourceBlocked || uploadingIndex!==null || fields.length === 0 || (!isEditing && (!showMetersTable || unrecordedQuery.isError || !unrecordedQuery.data))}
                >
                  {isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Đang lưu...
                    </>
                  ) : (
                    'Lưu'
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default MeterReadingForm;
