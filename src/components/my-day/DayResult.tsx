import { useState } from "react";
import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { getPublicUrl, parseStorageRef } from "@/lib/storage";
import { type WorkRow, type WorkEvent, states } from "@/lib/dayWork";
import { shortDate, vnDateOf, vnTime } from "@/lib/staffDay";
import { primary, outline, input } from "./WorkForm";

const bucket = "job-attachments";
function Evidence({ url }: { url: string }) {
  const src = useSignedUrl(url);
  if (!src)
    return <span className="text-xs text-slate-500">Đang tải tệp…</span>;
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center rounded-lg text-xs font-medium text-blue-700"
    >
      {/\.pdf($|\?)/i.test(url) ? (
        "Mở PDF"
      ) : (
        <img
          className="h-16 w-20 rounded-lg object-cover"
          src={src}
          alt="Ảnh kết quả"
        />
      )}
    </a>
  );
}

const labels = {
  ...states,
  review: "Nhận xét",
  redo: "Yêu cầu xử lý tiếp",
  blocked: "Báo vướng",
  reported: "Đã hoàn thành",
};
function Entry({
  event,
  me,
  original,
}: {
  event: WorkEvent;
  me: string;
  original?: string[];
}) {
  const files =
    original ?? event.files.map((path) => getPublicUrl(bucket, path));
  return (
    <article className="space-y-1 rounded-xl bg-slate-50 px-3 py-2">
      <div className="flex flex-wrap justify-between gap-1 text-xs">
        <b
          className={
            event.state === "redo" ? "text-amber-800" : "text-emerald-800"
          }
        >
          {labels[event.state]}
        </b>
        <span className="text-slate-500">
          {event.actor === me
            ? "Tôi"
            : ["review", "redo", "approved", "cancelled"].includes(event.state)
              ? "Người giao"
              : "Người nhận"}{" "}
          · {vnTime(event.happened)} · {shortDate(vnDateOf(event.happened))}
        </span>
      </div>
      {event.note && (
        <p className="whitespace-pre-wrap break-words">{event.note}</p>
      )}
      {!!files.length && (
        <div className="flex flex-wrap gap-2">
          {files.map((url, i) => (
            <Evidence key={i} url={url} />
          ))}
        </div>
      )}
    </article>
  );
}

export function DayHistory({ row, me }: { row: WorkRow; me: string }) {
  const log = row.item?.history ?? [];
  const ticket = row.ticket;
  const original =
    ticket?.completion_time && ticket.assignee_id ? (
      <Entry
        me={me}
        event={{
          actor: ticket.assignee_id,
          state: "reported",
          note: ticket.completion_description ?? "",
          happened: ticket.completion_time,
          files: [],
        }}
        original={ticket.attachments ?? []}
      />
    ) : null;
  if (log.length === 0 && !original) {
    const i = row.item;
    return i?.happened ? (
      <p className="break-words rounded-xl bg-slate-50 p-3">
        {vnTime(i.happened)} · {shortDate(vnDateOf(i.happened))} {i.note}
      </p>
    ) : null;
  }
  const entries = log.map((event, i) => (
    <Entry key={i} me={me} event={event} />
  ));
  if (original) entries.push(<div key="ticket">{original}</div>);
  const latest = log.findIndex((e) => e.state !== "review");
  const count = latest < 0 ? entries.length : latest + 1;
  return (
    <div className="space-y-2">
      {entries.slice(0, count)}
      {entries.length > count && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-xs font-semibold text-slate-600">
            Lịch sử xử lý ({entries.length - count})
          </summary>
          {entries.slice(count)}
        </details>
      )}
    </div>
  );
}

export default function DayResult({
  me,
  busy,
  sender,
  save,
  uploading,
  onUploading,
}: {
  me: string;
  busy: boolean;
  sender: boolean;
  uploading: boolean;
  onUploading: (v: boolean) => void;
  save: (
    op: "reported" | "blocked" | "redo" | "review",
    note: string,
    files?: string[],
  ) => void;
}) {
  const [note, write] = useState("");
  const [urls, attach] = useState<string[]>([]);
  const [failed, error] = useState(false);
  const [blocked, block] = useState(false);
  const files = urls
    .map((url) => parseStorageRef(url))
    .filter((ref) => ref?.bucket === bucket && ref.path.startsWith(me + "/"))
    .map((ref) => ref!.path);
  const text = note.trim();
  const cannotSave = busy || uploading;
  const invalid = files.length !== urls.length;
  return (
    <>
      <label className="block text-sm font-semibold">
        {sender
          ? "Nhận xét hoặc yêu cầu bổ sung"
          : blocked
            ? "Lý do vướng và hẹn xử lý"
            : "Kết quả (không bắt buộc)"}
        <textarea
          className={input + " mt-1.5"}
          disabled={busy}
          rows={2}
          maxLength={500}
          value={note}
          onChange={(e) => write(e.target.value)}
          placeholder={
            sender
              ? "Ghi nhận xét hoặc nêu rõ phần cần làm lại"
              : blocked
                ? "Ghi rõ lý do"
                : "Thêm ghi chú nếu cần"
          }
        />
      </label>
      {!sender && !blocked && (
        <>
          <AttachmentUpload
            jobPhotos
            bucket={bucket}
            attachments={urls}
            userId={me}
            disabled={busy}
            onChange={attach}
            maxFiles={4}
            onUploadingChange={onUploading}
            onFailuresChange={error}
          />
          {invalid && (
            <p role="alert" className="text-xs text-amber-800">
              Chưa xác định được tệp đính kèm. Hãy gỡ và chọn lại.
            </p>
          )}
        </>
      )}
      {sender ? (
        <div className="grid grid-cols-2 gap-2">
          <button
            disabled={cannotSave || !text}
            className={outline}
            onClick={() => save("review", text)}
          >
            Lưu nhận xét
          </button>
          <button
            disabled={cannotSave || !text}
            className={primary}
            onClick={() => save("redo", text)}
          >
            Xử lý tiếp
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!urls.length && (
            <button
              disabled={cannotSave || failed}
              className={outline}
              onClick={() => block(!blocked)}
            >
              {blocked ? "Quay lại" : "Báo vướng"}
            </button>
          )}
          <button
            disabled={cannotSave || failed || invalid || (blocked && !text)}
            className={primary + " flex-1"}
            onClick={() => save(blocked ? "blocked" : "reported", text, files)}
          >
            {blocked ? "Lưu lý do" : "Đã hoàn thành"}
          </button>
        </div>
      )}
    </>
  );
}
