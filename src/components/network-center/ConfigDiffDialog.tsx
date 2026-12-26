import { networkFeedback } from "@/lib/network-center/feedback";
import { FileDiff } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ConfigDiff, ConfigRevision } from "@/lib/network-center/contracts";
import { NetworkPage } from "./tabs/NetworkPage";

interface ConfigDiffDialogProps {
  siteId: string;
  revisions: ConfigRevision[];
  compare: (fromRevisionId: string, toRevisionId: string) => Promise<ConfigDiff>;
}

export function ConfigDiffDialog({ siteId, revisions, compare }: ConfigDiffDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" disabled={revisions.length < 2}><FileDiff data-icon="inline-start" aria-hidden="true" /> So sánh hai bản</Button>
      </DialogTrigger>
      <DialogContent className="network-center network-center-dialog nc-dialog nc-dialog-wide max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>So sánh cấu hình đã làm sạch</DialogTitle>
          <DialogDescription>
            Chọn hai bản cấu hình khác nhau. Thông tin xác thực và giá trị nhạy cảm luôn được thay bằng [ĐÃ ẨN].
          </DialogDescription>
        </DialogHeader>
        {open && <ComparisonForm key={siteId} revisions={revisions} compare={compare} />}
      </DialogContent>
    </Dialog>
  );
}

// Phiên so sánh chỉ tồn tại khi mở. Kết quả trả muộn của lần trước không thể
// hiện ở lần sau, còn một bản sao lưu mới không làm mất cặp đang đối chiếu.
function ComparisonForm({ revisions, compare }: Omit<ConfigDiffDialogProps, "siteId">) {
  const [fromId, setFromId] = useState(revisions[1]?.id ?? "");
  const [toId, setToId] = useState(revisions[0]?.id ?? "");
  const [diff, setDiff] = useState<ConfigDiff | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  const from = revisions.find((revision) => revision.id === fromId);
  const to = revisions.find((revision) => revision.id === toId);
  const invalid = !from || !to ? "Bản đã chọn không còn trong danh sách. Hãy chọn lại."
    : fromId === toId ? "Hãy chọn hai bản khác nhau." : "";

  const change = (setId: (id: string) => void, value: string) => {
    if (pending.current) return;
    setId(value);
    setDiff(null);
    setError("");
  };

  const showDiff = async () => {
    if (pending.current || invalid || !from || !to) return;
    pending.current = true;
    setLoading(true);
    setError("");
    setDiff(null);
    try {
      const result = await compare(fromId, toId);
      if (result.fromRevisionId !== fromId || result.toRevisionId !== toId) {
        setError("Kết quả không khớp hai bản đã chọn. Vui lòng tải lại danh sách.");
        return;
      }
      setDiff(result);
    } catch (caught) {
      setError(networkFeedback(caught, `so sánh ${from.label} và ${to.label}`).description);
    } finally {
      pending.current = false;
      setLoading(false);
    }
  };

  return (
    <>
      <div className="nc-diff-controls">
        <RevisionSelect label="Bản gốc" value={from?.id ?? ""} revisions={revisions} disabled={loading} onChange={(value) => change(setFromId, value)} />
        <RevisionSelect label="Bản so sánh" value={to?.id ?? ""} revisions={revisions} disabled={loading} onChange={(value) => change(setToId, value)} />
        <Button type="button" onClick={() => void showDiff()} disabled={loading || Boolean(invalid)}>
          {loading ? "Đang so sánh…" : "Hiện kết quả so sánh"}
        </Button>
      </div>
      {invalid || error ? <p className="nc-form-error" role="alert">{invalid || error}</p> : null}
      {diff && !invalid ? (
        <NetworkPage items={diff.lines} pageSize={100}>{(rows, offset) => (
          <div key={offset} className="nc-diff" aria-label="Kết quả so sánh cấu hình">
            <strong>{diff.changeCount} trường thay đổi</strong>
            {rows.map((line, index) => (
              <code className={`nc-diff-${line.kind}`} key={`${line.kind}-${index}`}>{line.text}</code>
            ))}
          </div>
        )}</NetworkPage>
      ) : !loading && !error && !invalid ? <p className="nc-empty-copy">Chưa có kết quả so sánh.</p> : null}
    </>
  );
}

function RevisionSelect({ label, value, revisions, onChange, disabled }: {
  disabled: boolean;
  label: string;
  value: string;
  revisions: ConfigRevision[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="nc-field">
      <span>{label}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent className="network-center nc-select-content">
          <SelectGroup>
            {revisions.map((revision) => (
              <SelectItem key={revision.id} value={revision.id}>{revision.label} · {revision.hash.slice(-8)}</SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
