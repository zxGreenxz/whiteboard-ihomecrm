import { validateInputDrafts } from "@/lib/inputDraftValidation";
import { focusFirstError } from '@/lib/formErrors';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { toast } from 'sonner';
import { saveJobAndMaterials, type JobSaveOutcome } from '@/lib/taskFeedback';
import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, ClipboardList, CheckCircle2, XCircle, Plus } from "lucide-react";
import { addDays, vnDateOf } from "@/lib/staffDay";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useBuildings } from "@/hooks/useBuildings";
import { useRooms } from "@/hooks/useRooms";
import { useJobTypes, useCreateJobType } from "@/hooks/useJobTypes";
import { selectableJobTypes } from "@/lib/jobTypeValidation";
import { useCreateJob, useProfiles } from "@/hooks/useJobs";
import { useAuth } from "@/hooks/useAuth";
import { useIsMobile } from "@/hooks/use-mobile";
import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import {
  parseJobQuickInput,
  parseGeneralJobInput,
  generalJobText,
  formatDeadlineLabel,
  type BuildingRef,
  type RoomRef,
  type JobTypeRef,
} from "@/lib/jobQuickInput";

export interface InlineJobDraft {
  value: string;
  onValue: (raw:string)=>void;
  assignee: string;
  generalDay: string;
  render: (draft: {
    valid:boolean; error:string; locked:boolean; pending:boolean; ready:boolean; hasFiles:boolean;
    photos:(render:(buttons:React.ReactNode)=>React.ReactNode)=>React.ReactNode;
    preview:string; submit:()=>Promise<void>; isJob:boolean; uncertain:boolean;
  })=>React.ReactNode;
}
interface TaskCreateDialogProps {
  inline?: InlineJobDraft;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  onCreated?: (deadline: string, assignee: string | null) => void;
}

const PLACEHOLDER = `Ví dụ:  201 1392qt sửa vòi nước
        201 1392qt sửa vòi nước 2     (sau 2 ngày)
        201 1392qt sửa vòi nước 17/5  (ngày cụ thể)
        tn  1392qt sửa bóng đèn hành lang chung  (toàn tòa nhà)`;

export default function TaskCreateDialog({
  open,
  onOpenChange,
  onSuccess,
  onCreated,
  inline,
}: TaskCreateDialogProps) {
  const { data: authUser } = useAuth();
  // Kèm toà ảo để giao được việc cho Kho Văn Phòng Chung (gõ mã "vp" hoặc "chung").
  const buildingsQuery = useBuildings({ includeVirtual: true });
  const { data: buildings = [] } = buildingsQuery;
  const roomsQuery = useRooms();
  const { data: allRooms = [] } = roomsQuery;
  const typesQuery = useJobTypes();
  const { data: allJobTypes = [] } = typesQuery;
  // Loại máy sinh chưa bật không vào ô chọn tay (công tắc đợt chưa bật thì danh sách y như trước).
  const jobTypes = useMemo(() => selectableJobTypes(allJobTypes), [allJobTypes]);
  const peopleQuery = useProfiles();
  const { data: profiles = [] } = peopleQuery;
  const createJob = useCreateJob({ silent: true });
  const createJobType = useCreateJobType();
  const isMobile = useIsMobile();

  const dialogRoot = useRef<HTMLDivElement>(null);
  const [uploading, setUploading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pickerKey, resetPicker] = useState(0);
  const submitting = useRef(false);
  const [saveOutcome, setSaveOutcome] = useState<JobSaveOutcome | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [localInput, setRawInput] = useState("");
  const [generalMode, setGeneralMode] = useState(false);
  const [generalText, setGeneralText] = useState("");
  const [generalDay, setGeneralDay] = useState("");
  const [generalType, setGeneralType] = useState("");
  const inlineGeneral = inline ? generalJobText(inline.value) : null;
  const general = inline ? inlineGeneral !== null : generalMode;
  const rawInput = inline ? (inlineGeneral ?? inline.value) : general ? generalText : localInput;
  const dueDate = inline?.generalDay ?? generalDay;
  const [attachments, setAttachments] = useState<string[]>([]);
  const [assigneeText, setAssigneeText] = useState("");
  const [creatingType, setCreatingType] = useState(false);
  const assigneeInitedRef = useRef(false);
  const assigneeClearedOnFocusRef = useRef(false);

  useEffect(() => {
    if (open) {
      setSaveOutcome(null);
      setUploading(false);
      setFailed(false);
      setRawInput("");
      setGeneralMode(false);
      setGeneralText("");
      setGeneralDay("");
      setGeneralType("");
      setSubmitted(false);
      setAttachments([]);
      setCreatingType(false);
      assigneeInitedRef.current = false;
      assigneeClearedOnFocusRef.current = false;
      setAssigneeText("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || assigneeInitedRef.current) return;
    if (!authUser?.id || profiles.length === 0) return;
    const current = profiles.find((p) => p.id === authUser.id);
    setAssigneeText(current?.full_name ?? "");
    assigneeInitedRef.current = true;
  }, [open, authUser?.id, profiles]);

  const handleAssigneeFocus = () => {
    if (assigneeClearedOnFocusRef.current) return;
    setAssigneeText("");
    assigneeClearedOnFocusRef.current = true;
  };

  const handleInput = (value: string) => {
    const content = generalJobText(value);
    if (general || content !== null) {
      if (!general) {
        setGeneralMode(true);
        setRawInput("");
        setSubmitted(false);
      }
      setGeneralText(content ?? value);
    } else {
      setRawInput(value);
    }
  };

  const buildingRefs = useMemo<BuildingRef[]>(
    () =>
      buildings.map((b) => ({
        id: b.id,
        name: b.name,
        code: b.code,
      })),
    [buildings],
  );

  const roomRefs = useMemo<RoomRef[]>(
    () =>
      allRooms.map((r) => ({
        id: r.id,
        name: r.name,
        code: r.code ?? null,
        building_id: r.building_id,
      })),
    [allRooms],
  );

  const jobTypeRefs = useMemo<JobTypeRef[]>(
    () => jobTypes.map((t) => ({ id: t.id, name: t.name })),
    [jobTypes],
  );

  const selectedType = jobTypeRefs.find(t => t.id === generalType);
  const parsed = useMemo(() => general
    ? parseGeneralJobInput(rawInput, new Date(), dueDate, selectedType)
    : parseJobQuickInput(rawInput, new Date(), buildingRefs, roomRefs, jobTypeRefs),
    [general, rawInput, dueDate, selectedType, buildingRefs, roomRefs, jobTypeRefs]);

  const hasInput = rawInput.trim().length > 0;
  const queries = general ? [typesQuery, peopleQuery] : [buildingsQuery, roomsQuery, typesQuery, peopleQuery];
  const canAttemptSubmit = !saveOutcome && !saving && !uploading && !failed && !createJob.isPending
    && !queries.some(query => query.isError || query.isLoading);
  const inputError = general ? parsed.errors.structure || (generalType && !selectedType ? "Chọn lại loại công việc." : "")
    : !hasInput ? 'Nhập phòng (hoặc tn), tòa nhà, loại và mô tả công việc theo cú pháp bên dưới.'
    : parsed.errors.structure || parsed.errors.buildingNotFound || parsed.errors.roomNotFound
      || parsed.errors.jobTypeNotFound || (!parsed.descriptionText.trim() ? 'Nhập phần mô tả công việc sau loại công việc.' : '');

  const handleCreateMissingType = async () => {
    if (!parsed.jobTypeToken) return;
    setCreatingType(true);
    try {
      await createJobType.mutateAsync({ name: parsed.jobTypeToken });
    } catch {
      // The mutation owns the message; keep the parsed draft open.
    } finally {
      setCreatingType(false);
    }
  };

  const resolveAssignee = (): {
    assignee_id: string | null;
    assignee_name: string | null;
  } => {
    if(inline) return {assignee_id:inline.assignee,assignee_name:null};
    const text = assigneeText.trim();
    if (!text) return { assignee_id: null, assignee_name: null };
    const match = profiles.find(
      (p) => p.full_name?.trim().toLowerCase() === text.toLowerCase(),
    );
    if (match) return { assignee_id: match.id, assignee_name: null };
    return { assignee_id: null, assignee_name: text };
  };

  const handleSubmit = async () => {
    if (!canAttemptSubmit || submitting.current || (!inline && !validateInputDrafts(dialogRoot.current))) return;
    setSubmitted(true);
    if (inputError) { void focusFirstError({rawInput:inputError}); return; }
    const matchedType = jobTypeRefs.find((t) => t.id === parsed.jobTypeId);
    const titleType = matchedType?.name ?? parsed.jobTypeToken;
    const title = `${titleType} ${parsed.descriptionText}`.trim();
    const { assignee_id, assignee_name } = resolveAssignee();
    submitting.current=true;
    setSaving(true);
    const result = await saveJobAndMaterials(
      () => createJob.mutateAsync({
        title,
        description: rawInput.trim(),
        building_id: parsed.buildingId,
        room_id: parsed.roomId,
        job_type_id: parsed.jobTypeId,
        priority: "NORMAL",
        assignee_id,
        assignee_name,
        deadline: parsed.deadline.toISOString(),
        visible_to_customer: false,
        attachments: attachments.length ? attachments : null,
        status: "IN_PROGRESS",
        started_at: new Date().toISOString(),
      }),
    );
    submitting.current=false;
    setSaving(false);
    if (result.status !== 'complete') {
      setSaveOutcome(result);
      return;
    }
    toast.success(`Đã tạo công việc “${title}”.`);
    setAttachments([]);
    resetPicker(k=>k+1);
    inline?.onValue("");
    onCreated?.(parsed.deadline.toISOString(), assignee_id);
    onOpenChange(false);
    onSuccess();
  };

  const deadlineLabel = useMemo(() => {
    const label = formatDeadlineLabel(parsed.deadline);
    if (parsed.deadlineSource === "default-tomorrow")
      return `${label} (mặc định: ngày mai)`;
    if (parsed.deadlineSource === "offset") return `${label} (theo số ngày)`;
    return label;
  }, [parsed.deadline, parsed.deadlineSource]);

  const photos=(renderPicker?:(buttons:React.ReactNode)=>React.ReactNode)=>(
    <AttachmentUpload key={pickerKey} jobPhotos renderPicker={renderPicker} attachments={attachments}
      onChange={setAttachments} onUploadingChange={setUploading} onFailuresChange={setFailed}
      disabled={saving||!!saveOutcome} userId={authUser?.id??""} bucket="job-attachments" />
  );
  if(inline) return <>{inline.render({
    valid:!inputError,error:inputError,locked:saving||uploading||!!saveOutcome,
    pending:uploading||failed,ready:canAttemptSubmit,hasFiles:attachments.length>0,
    photos,submit:handleSubmit,uncertain:!!saveOutcome,
    isJob: general || !!parsed.buildingId || /^(tn|[a-z]?\d+[\w.-]*)\s/i.test(rawInput.trim()),
    preview: general ? "Việc chung · " + deadlineLabel
      : [parsed.roomToken,parsed.buildingToken,parsed.jobTypeToken,deadlineLabel].filter(Boolean).join(" · ")
  })}</>;
  const formBody = (
    <>
    <div role="group" aria-label="Phạm vi công việc" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
      {[{ value: false, label: "Theo tòa", Icon: Building2 }, { value: true, label: "Việc chung", Icon: ClipboardList }].map(({ value, label, Icon }) => (
        <Button key={label} type="button" variant={general === value ? "secondary" : "ghost"}
          aria-pressed={general === value} disabled={saving || !!saveOutcome}
          className={general === value ? "gap-2 bg-background text-green-700 shadow-sm hover:bg-background" : "gap-2 text-muted-foreground"}
          onClick={() => { setGeneralMode(value); setSubmitted(false); }}>
          <Icon className="h-4 w-4" />{label}
        </Button>
      ))}
    </div>
    <QueryRegion label="danh mục tạo công việc" queries={queries} skeleton="detail" rows={5}>
      {saveOutcome && <div role="alert" tabIndex={-1} className="rounded border border-amber-500 p-3 text-sm">
        Chưa xác nhận được kết quả tạo công việc. Kiểm tra danh sách công việc trước khi gửi lại để tránh tạo trùng.
      </div>}
      {/* Mô tả nhanh */}
      <div className="space-y-1">
        <label htmlFor="task-quick-input" className="text-[13px] font-medium block">
          {general ? "Nội dung việc chung" : "Mô tả nhanh"} <span className="text-red-500">*</span>
        </label>
        <Textarea
          id="task-quick-input" name="rawInput" aria-invalid={submitted && !!inputError}
          aria-describedby={submitted && inputError ? "task-quick-error task-quick-help" : "task-quick-help"}
          autoFocus
          rows={3}
          placeholder={general ? "Ví dụ: Tạo tài khoản Zalo công việc" : PLACEHOLDER}
          value={rawInput}
          onChange={(e) => handleInput(e.target.value)}
          className={general ? undefined : "font-mono"}
        />
        {submitted && inputError && <p id="task-quick-error" role="alert" className="text-xs text-destructive">{inputError}</p>}
        {general ? <p id="task-quick-help" className="text-xs text-muted-foreground">
          Việc chung không gắn với tòa hay phòng nào.
        </p> : <p id="task-quick-help" className="text-[11px] text-muted-foreground leading-tight">
          Cú pháp: <code>(phòng) (tòa) (loại) (mô tả) [ngày]</code>. Ngày: số
          (0=hôm nay, 1=mai…) hoặc <code>17/5</code>. Bỏ trống → mai. Nhập{" "}
          <code>tn</code> ở chỗ phòng nếu là việc cho cả tòa nhà. Gõ <code>chung: </code>trước nội dung nếu không gắn tòa.
        </p>}
      </div>

      {general && <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-[13px] font-medium">
          <span>Hạn hoàn thành</span>
          <Input type="date" min={vnDateOf()} value={generalDay || addDays(vnDateOf(), 1)}
            onChange={e => setGeneralDay(e.target.value)} />
        </label>
        <label className="space-y-1 text-[13px] font-medium">
          <span>Loại công việc</span>
          <select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm font-normal"
            value={generalType} onChange={e => setGeneralType(e.target.value)}>
            <option value="">Không chọn loại</option>
            {jobTypeRefs.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      </div>}
      {/* Preview parse */}
      {!general && hasInput && (
        <div className="rounded-md border bg-muted/30 p-2.5 space-y-1.5 text-[13px]">
          {parsed.errors.structure ? (
            <div className="flex items-start gap-2 text-red-600">
              <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{parsed.errors.structure}</span>
            </div>
          ) : (
            <>
              <PreviewRow
                label="Phòng"
                ok={!!parsed.roomId || parsed.isBuildingWide}
                valueOk={
                  parsed.isBuildingWide
                    ? "Toàn tòa nhà (không phòng cụ thể)"
                    : parsed.roomToken
                }
                error={parsed.errors.roomNotFound}
              />
              <PreviewRow
                label="Tòa nhà"
                ok={!!parsed.buildingId}
                valueOk={parsed.buildingToken}
                error={parsed.errors.buildingNotFound}
              />
              <PreviewRow
                label="Loại công việc"
                ok={!!parsed.jobTypeId}
                valueOk={parsed.jobTypeToken}
                error={parsed.errors.jobTypeNotFound}
                action={
                  !parsed.jobTypeId && parsed.jobTypeToken ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 ml-2"
                      disabled={creatingType || createJobType.isPending}
                      onClick={handleCreateMissingType}
                    >
                      <Plus className="h-3 w-3 mr-1" />
                      Tạo "{parsed.jobTypeToken}"
                    </Button>
                  ) : null
                }
              />
              <PreviewRow
                label="Mô tả"
                ok={parsed.descriptionText.trim().length > 0}
                valueOk={parsed.descriptionText || "(chưa có)"}
                error={
                  parsed.descriptionText.trim().length === 0
                    ? "Thiếu phần mô tả công việc."
                    : undefined
                }
              />
              <PreviewRow label="Hạn hoàn thành" ok valueOk={deadlineLabel} />
            </>
          )}
        </div>
      )}

      {/* Người thực hiện */}
      <div className="space-y-1">
        <label className="text-[13px] font-medium block" htmlFor="assignee-input">
          Người thực hiện
        </label>
        <Input
          id="assignee-input"
          list="assignee-suggestions"
          placeholder="Chọn từ danh sách hoặc gõ tên tự do"
          value={assigneeText}
          onChange={(e) => setAssigneeText(e.target.value)}
          onFocus={handleAssigneeFocus}
          autoComplete="off"
        />
        <datalist id="assignee-suggestions">
          {profiles.map((p) => (
            <option key={p.id} value={p.full_name ?? ""} />
          ))}
        </datalist>
      </div>

      {photos()}
    </QueryRegion>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={o=>{if(!saving&&!uploading)onOpenChange(o)}}>
      <DialogContent
        ref={dialogRoot}
        className={
          isMobile
            ? "max-w-full w-full h-[100dvh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none flex flex-col p-0 gap-0 data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom"
            : "sm:max-w-[640px] max-h-[90vh] overflow-y-auto"
        }
      >
        {isMobile ? (
          <>
            <div className="shrink-0 pt-2 pb-1 flex justify-center">
              <div className="w-10 h-1 bg-zinc-300 rounded-full" />
            </div>
            <DialogHeader className="shrink-0 px-4 pb-2.5 border-b">
              <DialogTitle className="text-green-600 uppercase font-semibold text-base">
                Thêm công việc
              </DialogTitle>
          <DialogDescription>Chọn phạm vi và nhập thông tin công việc.</DialogDescription>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
              {formBody}
            </div>
            <DialogFooter className="shrink-0 px-4 py-3 border-t flex flex-col gap-2 bg-background">
              <Button
                type="button"
                className="bg-green-600 hover:bg-green-700 text-white w-full h-11"
                disabled={!canAttemptSubmit}
                onClick={handleSubmit}
              >
                {createJob.isPending ? "Đang lưu..." : "Lưu"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={saving||uploading} onClick={() => onOpenChange(false)}
                className="w-full h-11"
              >
                Huỷ
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-green-600 uppercase font-semibold">
                THÊM CÔNG VIỆC
              </DialogTitle>
              <DialogDescription>Chọn phạm vi và nhập thông tin công việc.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">{formBody}</div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving||uploading} onClick={() => onOpenChange(false)}
              >
                Huỷ
              </Button>
              <Button
                type="button"
                className="bg-green-600 hover:bg-green-700 text-white"
                disabled={!canAttemptSubmit}
                onClick={handleSubmit}
              >
                {createJob.isPending ? "Đang lưu..." : "Lưu"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PreviewRow({
  label,
  ok,
  valueOk,
  error,
  action,
}: {
  label: string;
  ok: boolean;
  valueOk: string;
  error?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      {ok ? (
        <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-green-600" />
      ) : (
        <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-red-500" />
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center flex-wrap">
          <span className="text-muted-foreground mr-2">{label}:</span>
          <span className={ok ? "font-medium" : "font-medium text-red-600"}>
            {valueOk}
          </span>
          {action}
        </div>
        {error && <p className="text-xs text-red-600 mt-0.5">{error}</p>}
      </div>
    </div>
  );
}
