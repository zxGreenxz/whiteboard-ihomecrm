import { JobMaterials } from "./JobMaterials";
import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { focusFirstError } from '@/lib/formErrors';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBuildings } from "@/hooks/useBuildings";
import { useRooms } from "@/hooks/useRooms";
import { useJobTypes } from "@/hooks/useJobTypes";
import { selectableJobTypes } from "@/lib/jobTypeValidation";
import { useProfiles, useUpdateJob } from "@/hooks/useJobs";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAuth } from "@/hooks/useAuth";
import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import { PostponeSheet } from "@/components/my-day/PostponeSheet";
import OwnerDeadlineForm from "@/components/tasks/OwnerDeadlineForm";
import { useJobFacts, useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { useStaffViewer } from "@/hooks/staff-day/useStaffViewer";
import { JOB_PRIORITIES, PRIORITY_LABELS, type JobWithRelations, type JobPriority } from "@/types/jobs";

const DANH_MUC_LABEL = "Danh mục tòa nhà, phòng, loại việc và người nhận";

interface TaskEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: JobWithRelations | null;
  onSuccess: () => void;
}

function toDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function TaskEditDialog({
  open,
  onOpenChange,
  job,
  onSuccess,
}: TaskEditDialogProps) {
  const { data: authUser } = useAuth();
  // Kèm toà ảo: việc ở Kho Văn Phòng Chung phải hiện đúng tên toà khi sửa.
  const buildingsQuery = useBuildings({ includeVirtual: true });
  const {data: buildings = []} = buildingsQuery;
  const jobTypesQuery = useJobTypes();
  const {data: allJobTypes = []} = jobTypesQuery;
  // Loại máy sinh chưa bật không vào ô chọn tay; việc đang sửa mang loại đó thì vẫn giữ để ô hiện đúng tên.
  const jobTypes = selectableJobTypes(allJobTypes, job?.job_type_id);
  const profilesQuery = useProfiles();
  const {data: profiles = []} = profilesQuery;
  const updateJob = useUpdateJob();
  const isMobile = useIsMobile();

  const [title, setTitle] = useState("");
  const [titleError,setTitleError] = useState("");
  const [serverError,setServerError] = useState("");
  const [description, setDescription] = useState("");
  const [buildingId, setBuildingId] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [jobTypeId, setJobTypeId] = useState<string | null>(null);
  const [priority, setPriority] = useState<JobPriority>("NORMAL");
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [deadlineLocal, setDeadlineLocal] = useState<string>("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [failedUpload,setFailedUpload]=useState(false);
  const isBusy = isUploading || updateJob.isPending;
  // Đợt 2a (công tắc bật): hạn chỉ đổi bằng nút Dời (người nhận) hoặc Đổi hạn có lý do (chủ công ty); ô hạn chỉ đọc.
  const switches = useWorkSwitches();
  const viewer = useStaffViewer();
  const deadlineLocked = switches.postpone;
  const facts = useJobFacts(job?.id, open && switches.postpone);
  const assignmentLocked = switches.postpone && (!facts?.data || ["OWNER", "SYSTEM"].includes(facts.data.source_kind ?? ""));
  const typeLocked = assignmentLocked || (switches.postpone && !!facts?.data?.job_type?.steps?.length);
  const [postponeOpen, setPostponeOpen] = useState(false);
  const [ownerDeadlineOpen, setOwnerDeadlineOpen] = useState(false);

  const roomsForBuildingQuery = useRooms(buildingId ?? undefined);
  const {data: roomsForBuilding = []} = roomsForBuildingQuery;
  const danhMucQueries = [buildingsQuery, jobTypesQuery, profilesQuery, roomsForBuildingQuery];
  const taiLaiDanhMuc = () => { danhMucQueries.forEach(query => { void query.refetch(); }); };

  useEffect(() => {
    if (open && job) {
      setTitle(job.title);setTitleError("");setServerError("");
      setDescription(job.description ?? "");
      setBuildingId(job.building_id);
      setRoomId(job.room_id);
      setJobTypeId(job.job_type_id);
      setPriority(job.priority);
      setAssigneeId(job.assignee_id);
      setDeadlineLocal(toDatetimeLocal(job.deadline));
      setAttachments(job.attachments ?? []);
    }
  }, [open, job]);

  if (!job) return null;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isBusy) onOpenChange(nextOpen);
  };

  const handleBuildingChange = (v: string) => {
    const next = v === "__none__" ? null : v;
    setBuildingId(next);
    if (next !== buildingId) setRoomId(null);
  };

  const handleSubmit = async () => {
    if (isBusy||failedUpload) return;
    if (!title.trim()) {setTitleError("Nhập tiêu đề công việc.");void focusFirstError({title:"Nhập tiêu đề công việc."});return;}
    setTitleError("");setServerError("");
    const originalAttachments = job.attachments ?? [];
    const attachmentsChanged =
      attachments.length !== originalAttachments.length ||
      attachments.some((url, index) => url !== originalAttachments[index]);
    try {
      await updateJob.mutateAsync({
        id: job.id,
        patch: {
          title: title.trim(),
          description: description.trim() || null,
          building_id: buildingId,
          room_id: roomId,
          ...(typeLocked ? {} : { job_type_id: jobTypeId }),
          ...(assignmentLocked ? {} : { priority }),
          assignee_id: assigneeId,
          ...(deadlineLocked || deadlineLocal === toDatetimeLocal(job.deadline) ? {} : { deadline: deadlineLocal ? new Date(deadlineLocal).toISOString() : null }),
          ...(attachmentsChanged
            ? { attachments: attachments.length ? attachments : null }
            : {}),
        },
      });
      onOpenChange(false);
      onSuccess();
    } catch (error) {setServerError(actionErrorMessage(error,`Chưa xác nhận được kết quả lưu công việc ${job.code}`));}
  };

  const formBody = (
    <>
      <div className="space-y-1">
        <label className="text-[13px] font-medium block">
          Tiêu đề <span className="text-red-500">*</span>
        </label>
        <Input name="title" aria-invalid={!!titleError} aria-describedby={titleError ? "task-title-error" : undefined} value={title} onChange={(e) => setTitle(e.target.value)} />
        {titleError && <p id="task-title-error" role="alert" className="text-sm text-destructive">{titleError}</p>}
      </div>

      <div className="space-y-1">
        <label className="text-[13px] font-medium block">Mô tả</label>
        <Textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-[13px] font-medium block">Tòa nhà</label>
          <Select
            value={buildingId ?? "__none__"}
            onValueChange={handleBuildingChange}
          >
            <SelectTrigger>
              <SelectValue placeholder="-- Chọn --" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">Việc chung</SelectItem>
              {buildings.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-[13px] font-medium block">Phòng</label>
          <Select
            value={roomId ?? "__none__"}
            onValueChange={(v) => setRoomId(v === "__none__" ? null : v)}
            disabled={!buildingId}
          >
            <SelectTrigger>
              <SelectValue placeholder={buildingId ? "Toàn tòa nhà" : "Không gắn phòng"} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{buildingId ? "Toàn tòa nhà" : "Không gắn phòng"}</SelectItem>
              {roomsForBuilding.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-[13px] font-medium block">Loại công việc</label>
          <Select
            disabled={typeLocked}
            value={jobTypeId ?? "__none__"}
            onValueChange={(v) => setJobTypeId(v === "__none__" ? null : v)}
          >
            <SelectTrigger>
              <SelectValue placeholder="-- Chọn --" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">-- Chọn --</SelectItem>
              {jobTypes.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-[13px] font-medium block">Mức độ ưu tiên</label>
          <Select
            disabled={assignmentLocked}
            value={priority}
            onValueChange={(v) => setPriority(v as JobPriority)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JOB_PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-[13px] font-medium block">Người thực hiện</label>
          <Select
            value={assigneeId ?? "__none__"}
            onValueChange={(v) => setAssigneeId(v === "__none__" ? null : v)}
          >
            <SelectTrigger>
              <SelectValue placeholder="-- Chọn --" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">-- Chọn --</SelectItem>
              {profiles.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.full_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-[13px] font-medium block" htmlFor={"han-" + job.id}>Hạn hoàn thành</label>
          {deadlineLocked ? (
            <>
              <div className="flex items-center gap-2">
                <output
                  id={"han-" + job.id}
                  className="flex min-h-11 min-w-0 flex-1 items-center rounded-md border bg-muted/40 px-3 text-sm"
                >
                  {job.deadline
                    ? new Date(job.deadline).toLocaleString("vi-VN", {
                        timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric",
                      })
                    : "Chưa có hạn"}
                </output>
                {job.status === "IN_PROGRESS" && authUser?.id && job.assignee_id === authUser.id && (
                  <Button type="button" variant="outline" className="h-11 shrink-0" onClick={() => setPostponeOpen(true)}>
                    Dời
                  </Button>
                )}
                {job.status === "IN_PROGRESS" && viewer.isOwner && (
                  <Button type="button" variant="outline" className="h-11 shrink-0" onClick={() => setOwnerDeadlineOpen(true)}>
                    Đổi hạn
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">Hạn việc chỉ đổi bằng nút Dời, kèm lý do.</p>
              {ownerDeadlineOpen && (
                <OwnerDeadlineForm
                  jobId={job.id}
                  deadline={job.deadline}
                  onCancel={() => setOwnerDeadlineOpen(false)}
                  onSaved={() => {
                    setOwnerDeadlineOpen(false);
                    onOpenChange(false);
                    onSuccess();
                  }}
                />
              )}
            </>
          ) : (
            <Input
              id={"han-" + job.id}
              type="datetime-local"
              value={deadlineLocal}
              onChange={(e) => setDeadlineLocal(e.target.value)}
            />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-[13px] font-medium">Ảnh đính kèm</h3>
        <AttachmentUpload
          jobPhotos={isMobile}
          onFailuresChange={setFailedUpload}
          key={job.id}
          attachments={attachments}
          onChange={setAttachments}
          userId={authUser?.id ?? ""}
          bucket="job-attachments"
          deleteOnRemove={false}
          disabled={updateJob.isPending || !authUser?.id}
          onUploadingChange={setIsUploading}
        />
      </div>
      <JobMaterials id={job.id} disabled={isBusy}/>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className={
          isMobile
            ? "max-w-full w-full h-[100dvh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none flex flex-col p-0 gap-0 data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom"
            : "sm:max-w-[640px] max-h-[90vh] overflow-y-auto"
        }
      >
        {/* Tiêu đề hộp hiện ngay; thân form + nút Lưu chờ danh mục (khối xám) như trước —
            Lưu vẫn chỉ bấm được khi danh mục đã về. Chủ chốt 02/10/2026. */}
        {serverError && <p role="alert" className="text-sm text-destructive">{serverError}</p>}
        {isMobile ? (
          <>
            <div className="shrink-0 pt-2 pb-1 flex justify-center">
              <div className="w-10 h-1 bg-zinc-300 rounded-full" />
            </div>
            <DialogHeader className="shrink-0 px-4 pb-2.5 border-b">
              <DialogTitle className="text-blue-600 uppercase font-semibold text-base">
                Sửa công việc
              </DialogTitle>
              <p className="text-xs text-muted-foreground">{job.code}</p>
            </DialogHeader>
            <QueryRegion
              label={DANH_MUC_LABEL}
              queries={danhMucQueries}
              loading={<div className="flex-1 px-4 py-3">
                <LoadingState label={DANH_MUC_LABEL} variant="detail" rows={6} onRetry={taiLaiDanhMuc} />
              </div>}
            >
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
              {formBody}
            </div>
            <DialogFooter className="shrink-0 px-4 py-3 border-t flex flex-col gap-2 bg-background">
              <Button
                className="bg-blue-600 hover:bg-blue-700 text-white w-full h-11"
                disabled={failedUpload || isBusy || buildingsQuery.isError || jobTypesQuery.isError || profilesQuery.isError || roomsForBuildingQuery.isError}
                onClick={handleSubmit}
              >
                {isUploading ? "Đang tải ảnh..." : updateJob.isPending ? "Đang lưu..." : "Lưu"}
              </Button>
              <Button
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={isBusy}
                className="w-full h-11"
              >
                Huỷ
              </Button>
            </DialogFooter>
            </QueryRegion>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-blue-600 uppercase font-semibold">
                SỬA CÔNG VIỆC - {job.code}
              </DialogTitle>
            </DialogHeader>
            <QueryRegion label={DANH_MUC_LABEL} queries={danhMucQueries} skeleton="detail" rows={6}>
            <div className="space-y-4">{formBody}</div>
            <DialogFooter>
              <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={isBusy}>
                Huỷ
              </Button>
              <Button
                className="bg-blue-600 hover:bg-blue-700 text-white"
                disabled={failedUpload || isBusy || buildingsQuery.isError || jobTypesQuery.isError || profilesQuery.isError || roomsForBuildingQuery.isError}
                onClick={handleSubmit}
              >
                {isUploading ? "Đang tải ảnh..." : updateJob.isPending ? "Đang lưu..." : "Lưu"}
              </Button>
            </DialogFooter>
            </QueryRegion>
          </>
        )}
        {deadlineLocked && postponeOpen && (
          <PostponeSheet
            jobId={job.id}
            title={job.title}
            open
            onClose={() => setPostponeOpen(false)}
            onChanged={() => {
              onOpenChange(false);
              onSuccess();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
