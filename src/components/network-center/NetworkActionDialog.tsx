import { Play, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { NetworkActionRequest, NetworkActionType, NetworkBuilding, NetworkJob, NetworkJobStatus } from "@/lib/network-center/contracts";
import type { NetworkActionIntent, NetworkIntentStatus } from "@/lib/network-center/intentRegistry";
import { allowsNetworkExecution, isAccessPort, NETWORK_ACTION_DEFINITIONS } from "@/lib/network-center/model";
import { actionFieldErrors, networkFeedback } from '@/lib/network-center/feedback';
import { focusFirstError } from '@/lib/formErrors';
import { ExecuteButton } from "./ExecuteGuard";
import { stageLabels } from "./tabs/networkDisplay";

interface NetworkActionDialogProps {
  site: NetworkBuilding;
  canExecute: boolean;
  disabledReason: string;
  isDemo?: boolean;
  persistedIntent?: NetworkActionIntent | null;
  onExecute: (request: NetworkActionRequest) => Promise<NetworkJob>;
}

const initialFieldsFor = (type: NetworkActionType): Record<string, string | number | boolean> => {
  const definition = NETWORK_ACTION_DEFINITIONS.find((candidate) => candidate.type === type)!;
  return Object.fromEntries(
    definition.fields
      .filter((field) => field.defaultValue !== undefined)
      .map((field) => [field.key, field.defaultValue!]),
  );
};

export function shouldPreserveActionDraft(input: {
  submitting: boolean;
  status: NetworkJobStatus | null;
  persistedStatus?: NetworkIntentStatus | null;
}): boolean {
  return Boolean(input.persistedStatus)
    || input.submitting || input.status === "queued" || input.status === "running"
    || input.status === "uncertain";
}

export function canRetryActionIntent(status?: NetworkIntentStatus | null): boolean {
  return status === "SUBMISSION_UNKNOWN";
}

export function NetworkActionDialog(props: NetworkActionDialogProps) {
  if (!allowsNetworkExecution(props.canExecute, props.site.rolloutState)) {
    return (
      <ExecuteButton canExecute={props.canExecute} rolloutState={props.site.rolloutState} disabledReason={props.disabledReason}>
        <Play data-icon="inline-start" aria-hidden="true" /> Thao tác MikroTik
      </ExecuteButton>
    );
  }
  return <ActionEditor key={`${props.site.buildingId}:${props.site.router.id}`} {...props} />;
}

function ActionEditor({
  site,
  isDemo = false,
  persistedIntent = null,
  onExecute,
}: NetworkActionDialogProps) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<NetworkActionType>("flush_dns_cache");
  const [reason, setReason] = useState("");
  const [fields, setFields] = useState<Record<string, string | number | boolean>>({});
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const pending = useRef(false);
  const fieldError = (name: string) => fieldErrors[name] ? <p id={`network-error-${name}`} className="nc-form-error" role="alert">{fieldErrors[name]}</p> : null;
  const fieldProps = (name: string) => ({ name, "data-field-name": name, "aria-invalid": Boolean(fieldErrors[name]), "aria-describedby": fieldErrors[name] ? `network-error-${name}` : undefined });
  const [result, setResult] = useState<NetworkJob | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const definition = useMemo(
    () => NETWORK_ACTION_DEFINITIONS.find((candidate) => candidate.type === type)!,
    [type],
  );
  const lanInterfaces = useMemo(() => open && type === "cycle_access_port"
    ? site.interfaces.filter((item) => isAccessPort(item) && item.status === "up")
    : [], [open, type, site.interfaces]);
  const intent = persistedIntent?.target.buildingId === site.buildingId ? persistedIntent : null;
  const sending = submitting || intent?.status === "SUBMITTING";
  const draftLocked = shouldPreserveActionDraft({
    submitting: sending,
    status: result?.status ?? null,
    persistedStatus: intent?.status ?? null,
  });
  const canRetryUnknown = canRetryActionIntent(intent?.status);
  const unavailable = intent && intent.target.deviceId !== site.router.id
    ? "Router của yêu cầu trước đã thay đổi. Kiểm tra lại ở mục Thay đổi."
    : !site.router.id || !["ONLINE", "OFFLINE"].includes(site.router.lifecycleStatus)
      ? "MikroTik chưa được kết nối để thực thi thao tác."
      : site.settings?.changesPaused ? "Tòa nhà đang tạm dừng thay đổi."
        : open && type === "cycle_access_port" && !draftLocked && lanInterfaces.length === 0
          ? "Chưa có cổng ACCESS đang kết nối và được phép tắt/bật." : "";

  const resetDraft = () => {
    setType("flush_dns_cache");
    setReason("");
    setFields(initialFieldsFor("flush_dns_cache"));
    setConfirmation("");
    setError("");
    setFieldErrors({});
    setResult(null);
    setSubmitting(false);
  };

  // Chỉ đóng một lần khi yêu cầu thật được đưa vào hàng đợi hoặc cần đối chiếu.
  // Các lượt làm mới danh sách sau đó không được ngắt nhập liệu hay đóng hộp theo dõi.
  const trackingId = !isDemo && (intent?.commandId || canRetryUnknown) ? intent?.id : null;
  useEffect(() => {
    if (trackingId) setOpen(false);
  }, [trackingId]);

  // Khi lệnh đã xong, bản sao của lệnh đó trong lịch sử không được ghi đè lần nhập kế tiếp.
  const commandId = intent ? intent.commandId : draftLocked ? result?.id : undefined;
  const authoritative = useMemo(() => {
    if (commandId) return site.jobs.find((job) => job.id === commandId);
    if (intent) return undefined;
    return site.jobs.find((job) => job.isStableIntent
      && shouldPreserveActionDraft({ submitting: false, status: job.status }));
  }, [commandId, intent, site.jobs]);
  useEffect(() => {
    if (intent) setConfirmation(intent.target.confirmation ?? "");
    if (authoritative) {
      setError("");
      setResult(authoritative);
      setType(authoritative.action);
      setReason(authoritative.reason);
      setFields({
        ...authoritative.parameters,
        ...(authoritative.target.interfaceId ? { interfaceId: authoritative.target.interfaceId } : {}),
      });
    } else if (intent) {
      setResult((previous) => previous?.id === intent.commandId ? previous : null);
      setType(intent.target.actionType);
      setReason(intent.target.reason);
      setFields(intent.target.parameters);
    }
  }, [authoritative, intent]);

  // Một lệnh đã nhận mã có thể kết thúc trước khi lần đọc đầu tiên trả về.
  // Chỉ giữ xác nhận cho chính lần gửi chưa rõ kết quả, không chuyển sang lệnh mới.
  const previousCommandId = useRef<string | null>(null);
  const finishedId = !draftLocked ? result?.id : undefined;
  useEffect(() => {
    const trackingEnded = previousCommandId.current !== null && !intent;
    previousCommandId.current = intent?.commandId ?? null;
    if (isDemo || (!trackingEnded && !finishedId)) return;
    setReason("");
    setConfirmation("");
    setFields(initialFieldsFor(type));
    setFieldErrors({});
  }, [finishedId, intent, isDemo, type]);

  const chooseType = (nextType: NetworkActionType) => {
    if (draftLocked) return;
    setType(nextType);
    setFields(initialFieldsFor(nextType));
    setConfirmation("");
    setResult(null);
    setError("");
    setFieldErrors({});
  };

  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!draftLocked && (!nextOpen || result)) resetDraft();
  };

  const editField = (key: string, value: string | number) => {
    setResult(null);
    setFields((current) => ({ ...current, [key]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (unavailable || pending.current || sending || (draftLocked && !canRetryUnknown)) return;
    const errors = actionFieldErrors(site, { type, reason, fields, confirmation });
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      void focusFirstError(errors, { root: formRef.current });
      return;
    }
    pending.current = true;
    setResult(null);
    setError("");
    setSubmitting(true);
    try {
      setResult(await onExecute({ type, reason, fields, confirmation }));
    } catch (caught) {
      setError(networkFeedback(caught, `${definition.label.toLocaleLowerCase()} cho ${site.router.identity}`).description);
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button><Play data-icon="inline-start" aria-hidden="true" /> Thao tác MikroTik</Button>
      </DialogTrigger>
      <DialogContent
        className="network-center network-center-dialog nc-dialog nc-dialog-wide"
        onEscapeKeyDown={(event) => {
          // Esc chỉ đóng kết quả. Giữ bản nháp và lượt gửi đang chờ phản hồi.
          if (!result || sending || pending.current) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{isDemo ? "Mô phỏng thao tác MikroTik cục bộ" : "Thao tác MikroTik"}</DialogTitle>
          <DialogDescription>
            {isDemo
              ? "Chỉ thay đổi bộ nhớ demo trong trình duyệt, không gọi router thật."
              : "Yêu cầu được kiểm tra, đưa vào hàng đợi xử lý và thực thi trực tiếp trên MikroTik mục tiêu."}
            {" "}Luồng: kiểm tra đầu vào → sao lưu → thực hiện → kiểm tra sau → hoàn tất.
          </DialogDescription>
        </DialogHeader>
        <form ref={formRef} noValidate className="nc-form" onSubmit={submit}>
          <div className="nc-field">
            <Label>Loại thao tác</Label>
            <Select value={type} disabled={draftLocked} onValueChange={(value) => chooseType(value as NetworkActionType)}>
              <SelectTrigger aria-label="Loại thao tác"><SelectValue /></SelectTrigger>
              <SelectContent className="network-center nc-select-content">
                <SelectGroup>
                  {NETWORK_ACTION_DEFINITIONS.map((action) => (
                    <SelectItem key={action.type} value={action.type}>{action.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          <section className="nc-action-preview" aria-label="Xem trước thao tác">
            <div><span>Mục tiêu</span><strong>{site.buildingName} · {site.router.identity}</strong></div>
            <div><span>Rủi ro</span><strong><ShieldAlert aria-hidden="true" /> {definition.risk}</strong></div>
            <div><span>Trước / Sau</span><strong>{definition.preview}</strong></div>
            <div><span>Sao lưu</span><strong>{definition.backupRule}</strong></div>
            <div><span>Kiểm tra sau</span><strong>{definition.postCheck}</strong></div>
          </section>

          {definition.fields.map((field) => field.type === "select" ? (
            <div className="nc-field" key={field.key}>
              <Label>{field.label}</Label>
              <Select
                value={String(fields[field.key] ?? "")}
                disabled={draftLocked}
                onValueChange={(value) => editField(field.key, value)}
              >
                <SelectTrigger {...fieldProps(`fields.${field.key}`)} aria-label={field.label}><SelectValue placeholder="Chọn cổng LAN đang hoạt động" /></SelectTrigger>
                <SelectContent className="network-center nc-select-content">
                  <SelectGroup>
                    {lanInterfaces.map((networkInterface) => (
                      <SelectItem key={networkInterface.id} value={networkInterface.id}>{networkInterface.name}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {fieldError(`fields.${field.key}`)}
            </div>
          ) : (
            <div className="nc-field" key={field.key}>
              <Label htmlFor={`action-${field.key}`}>{field.label}</Label>
              <Input
                id={`action-${field.key}`}
                {...fieldProps(`fields.${field.key}`)}
                type="number"
                min={field.min}
                max={field.max}
                value={String(fields[field.key] ?? field.defaultValue ?? "")}
                disabled={draftLocked}
                onChange={(event) => editField(field.key, Number(event.target.value))}
              />
              {fieldError(`fields.${field.key}`)}
            </div>
          ))}

          <div className="nc-field">
            <Label htmlFor="network-action-reason">Lý do thao tác</Label>
            <Textarea
              id="network-action-reason"
              {...fieldProps("reason")}
              value={reason}
              disabled={draftLocked}
              onChange={(event) => { setResult(null); setReason(event.target.value); }}
              placeholder="Nêu lý do vận hành cụ thể"
            />
            {fieldError("reason")}
          </div>

          {definition.requiresIdentity ? (
            <div className="nc-field">
              <Label htmlFor="router-confirmation">Gõ chính xác {site.router.identity} để xác nhận</Label>
              <Input
                id="router-confirmation"
                {...fieldProps("confirmation")}
                value={confirmation}
                disabled={draftLocked}
                onChange={(event) => { setResult(null); setConfirmation(event.target.value); }}
                autoComplete="off"
              />
              {fieldError("confirmation")}
            </div>
          ) : null}

          {unavailable ? <p className="nc-form-error" role="alert">{unavailable}</p> : null}
          {error ? <p className="nc-form-error" role="alert">{error}</p> : null}
          <div className="nc-job-result" aria-live="polite">
            {result ? (
              <>
                <strong>{result.result}</strong>
                <ol>{result.stages.map((stage) => <li key={stage.key}>{stage.label} · {stageLabels[stage.status]} · {stage.detail}</li>)}</ol>
              </>
            ) : intent?.commandId && !error
              ? "Đã có mã lệnh. Bấm Làm mới để kiểm tra trạng thái nếu chưa thấy kết quả."
              : isDemo ? "Kết quả mô phỏng cục bộ sẽ xuất hiện tại đây." : "Trạng thái hàng đợi sẽ xuất hiện tại đây."}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => changeOpen(false)}>Đóng</Button>
            <Button type="submit" disabled={Boolean(unavailable) || sending || (draftLocked && !canRetryUnknown)}>
              {sending
                ? "Đang gửi…"
                : canRetryUnknown
                  ? "Thử gửi lại an toàn"
                  : draftLocked
                    ? "Đang theo dõi yêu cầu hiện tại"
                    : isDemo
                      ? "Kiểm tra và mô phỏng cục bộ"
                      : "Kiểm tra và thực thi"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
