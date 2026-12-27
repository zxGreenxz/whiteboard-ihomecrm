import { Pause, Save, SlidersHorizontal } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import type { NetworkBuilding, NetworkSettings } from "@/lib/network-center/contracts";
import { allowsNetworkExecution, networkRolloutDisabledMessage, validateNetworkSettings } from "@/lib/network-center/model";
import { settingsFieldErrors, networkFeedback } from '@/lib/network-center/feedback';
import { focusFirstError } from '@/lib/formErrors';
import { ExecuteButton } from "../ExecuteGuard";

interface SettingsTabProps {
  site: NetworkBuilding;
  controller: NetworkCenterController;
}

export function SettingsTab({ site, controller }: SettingsTabProps) {
  return <SettingsEditor key={site.buildingId} site={site} controller={controller} />;
}

function SettingsEditor({ site, controller }: SettingsTabProps) {
  const executionAllowed = allowsNetworkExecution(controller.canExecute, site.rolloutState);
  const executionDisabledMessage = networkRolloutDisabledMessage(
    controller.canExecute,
    site.rolloutState,
    controller.executeDisabledMessage,
  );
  const storedSettings = site.settings;
  const version = site.settingsVersion;
  // Gắn bản nháp với phiên bản lúc bắt đầu sửa. Làm mới nền không được xóa
  // nội dung đang gõ, cũng không được nâng phiên bản để ghi đè thay đổi khác.
  const [edit, setEdit] = useState<{ draft: NetworkSettings; version: number } | null>(null);
  const draft = edit?.draft ?? storedSettings;
  const conflict = Boolean(edit && edit.version !== version);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const panelRef = useRef<HTMLElement>(null);
  const pending = useRef(false);
  const fieldError = (name: string) => fieldErrors[name] ? <p id={`settings-error-${name}`} className="nc-form-error" role="alert">{fieldErrors[name]}</p> : null;
  const fieldProps = (name: string) => ({ name, "aria-invalid": Boolean(fieldErrors[name]), "aria-describedby": fieldErrors[name] ? `settings-error-${name}` : undefined });
  const [saving, setSaving] = useState(false);
  const disabled = !executionAllowed || saving || conflict;
  const discard = () => {
    setEdit(null);
    setError("");
    setFieldErrors({});
    setSaved(false);
  };
  const change = <K extends keyof NetworkSettings>(name: K, value: NetworkSettings[K]) => {
    if (disabled || !draft || version === null) return;
    setEdit({ draft: { ...draft, [name]: value }, version: edit?.version ?? version });
    setSaved(false);
    setError("");
    if (fieldErrors[name]) setFieldErrors({ ...fieldErrors, [name]: "" });
  };
  const save = async () => {
    if (!draft || version === null || disabled || pending.current) return;
    const errors = settingsFieldErrors(draft);
    setFieldErrors(errors);
    if (Object.keys(errors).length) { void focusFirstError(errors, { root: panelRef.current }); return; }
    pending.current = true;
    setError("");
    setSaved(false);
    setSaving(true);
    try {
      const validated = validateNetworkSettings(draft);
      await controller.updateSettings(site.buildingId, validated, edit?.version ?? version);
      setEdit(null);
      setSaved(true);
    } catch (caught) {
      setError(networkFeedback(caught, `lưu cài đặt mạng của ${site.buildingName}`).description);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  // Toà chưa có dòng cài đặt trong hệ thống: đây là trạng thái RỖNG bình
  // thường, không phải lỗi. KHÔNG dựng giá trị mặc định giả để lấp ô nhập.
  if (!draft || !storedSettings || version === null) {
    return (
      <section ref={panelRef} className="nc-panel">
        <div className="nc-panel-heading">
          <div>
            <h3>Cài đặt</h3>
            <p className="nc-eyebrow">Chính sách theo toà nhà</p>
          </div>
        </div>
        <div className="nc-state-card">
          <SlidersHorizontal aria-hidden="true" />
          <h2>Chưa cấu hình Network Center</h2>
          <p>
            Toà nhà này chưa có bản ghi cài đặt nào trong hệ thống, nên chưa có
            chu kỳ kiểm tra, giờ sao lưu hay ngưỡng cảnh báo để hiển thị. Network Center
            không tự tạo dữ liệu thay thế.
          </p>
        </div>
      </section>
    );
  }
  return (
    <section ref={panelRef} className="nc-panel">
      <div className="nc-panel-heading"><div><h3>Cài đặt</h3><p className="nc-eyebrow">Chính sách theo toà nhà</p></div><ExecuteButton canExecute={controller.canExecute} rolloutState={site.rolloutState} disabledReason={controller.executeDisabledMessage} disabled={saving || conflict} onClick={() => void save()}><Save data-icon="inline-start" /> {saving ? "Đang lưu…" : "Lưu cài đặt"}</ExecuteButton></div>
      {conflict && !saving ? (
        <div role="alert" className="nc-form-error flex flex-wrap items-center justify-between gap-2">
          <span>Đã có cài đặt mới. Bản nháp bên dưới chưa được lưu.</span>
          <Button type="button" variant="outline" size="sm" onClick={discard}>Bỏ nháp và xem bản mới</Button>
        </div>
      ) : null}
      {saved && <p role="status" className="nc-footnote">Đã lưu cài đặt.</p>}
      <div className="nc-settings-grid">
        <div className="nc-field"><Label htmlFor="polling-seconds">Chu kỳ kiểm tra (giây)</Label><Input id="polling-seconds" {...fieldProps("pollingSeconds")} type="number" min={30} max={3600} value={draft.pollingSeconds} onChange={(event) => change("pollingSeconds", Number(event.target.value))} disabled={disabled} />{fieldError("pollingSeconds")}</div>
        <div className="nc-field"><Label htmlFor="backup-hour">Giờ sao lưu</Label><Input id="backup-hour" {...fieldProps("backupHour")} type="time" value={draft.backupHour} onChange={(event) => change("backupHour", event.target.value)} disabled={disabled} />{fieldError("backupHour")}</div>
        <div className="nc-field"><Label htmlFor="alert-sensitivity">Ngưỡng cảnh báo</Label><select id="alert-sensitivity" {...fieldProps("alertSensitivity")} value={draft.alertSensitivity} onChange={(event) => change("alertSensitivity", event.target.value as NetworkSettings["alertSensitivity"])} disabled={disabled}><option value="standard">Tiêu chuẩn</option><option value="strict">Nghiêm ngặt</option></select>{fieldError("alertSensitivity")}</div>
        <SettingSwitch label="Gom cảnh báo Aruba liên quan" checked={draft.dependencyGrouping} disabled={disabled} onChange={(checked) => change("dependencyGrouping", checked)} />
        <SettingSwitch label="Tạm dừng thay đổi" icon={<Pause />} checked={draft.changesPaused} disabled={disabled} onChange={(checked) => change("changesPaused", checked)} />
      </div>
      {error ? <p className="nc-form-error" role="alert">{error}</p> : null}
      {executionAllowed ? <p className="nc-footnote">{controller.isDemo
        ? "Nút lưu chỉ cập nhật bộ nhớ mô phỏng cục bộ, không ghi cấu hình lên thiết bị thật."
        : "Cài đặt được lưu cho tòa nhà; hệ thống áp dụng chu kỳ theo dõi và lựa chọn tạm dừng thay đổi vừa lưu."}</p> : null}
      {!executionAllowed ? <p className="nc-footnote">{executionDisabledMessage}</p> : null}
    </section>
  );
}

function SettingSwitch({ label, icon, checked, disabled, onChange }: { label: string; icon?: React.ReactNode; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <div className="nc-setting-switch"><span>{icon}{label}</span><Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label} /></div>;
}
