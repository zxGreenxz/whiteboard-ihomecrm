import { useState } from "react";
import { Check } from "lucide-react";
import type { WorkAIAct } from "@/hooks/useWorkAIAction";

type Props = {
  id: string;
  vote?: "agree" | "wrong" | null;
  note?: string | null;
  act: WorkAIAct;
};

const btn =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

export function ManagerPhotoFeedback({ id, vote, note, act }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft?.trim() ?? "";
  const removing = !!note && !text;

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btn + " aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-900"}
          aria-pressed={vote === "agree"}
          disabled={draft !== null}
          onClick={() => act({ action: "photo_feedback", options: { id, vote: "agree" } })}
        >
          {vote === "agree" && <Check aria-hidden size={16} />}
          Đồng ý
        </button>
        <button
          type="button"
          className={btn + " aria-pressed:border-rose-700 aria-pressed:bg-rose-50 aria-pressed:text-rose-900"}
          aria-pressed={vote === "wrong"}
          disabled={draft !== null}
          onClick={() => act({ action: "photo_feedback", options: { id, vote: "wrong" } })}
        >
          {vote === "wrong" && <Check aria-hidden size={16} />}
          AI sai
        </button>
        {draft === null && (
          <button type="button" className={btn} onClick={() => setDraft(note ?? "")}>
            {note ? "Sửa góp ý" : "Góp ý"}
          </button>
        )}
      </div>
      {draft === null ? (
        note && (
          <p className="whitespace-pre-wrap break-words text-sm text-slate-700">
            <strong>Góp ý của bạn</strong> · <span>{note}</span>
          </p>
        )
      ) : (
        <>
          <textarea
            aria-label="Góp ý của bạn"
            className="block w-full rounded-xl border border-slate-300 p-3 text-base"
            placeholder="Góp ý về nhận xét của AI để chủ xem lại"
            rows={3}
            maxLength={500}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={
                "min-h-11 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-50 " +
                (removing ? "bg-rose-700 hover:bg-rose-800" : "bg-teal-700 hover:bg-teal-800")
              }
              disabled={text === (note ?? "") || draft.length > 500}
              onClick={() =>
                act({ action: "photo_feedback", options: { id, note: text } }, { onSuccess: () => setDraft(null) })
              }
            >
              {removing ? "Xóa góp ý" : "Lưu góp ý"}
            </button>
            <button type="button" className={btn} onClick={() => setDraft(null)}>
              Hủy
            </button>
            <span className="ml-auto text-xs tabular-nums text-slate-500">{draft.length}/500</span>
          </div>
        </>
      )}
    </div>
  );
}
