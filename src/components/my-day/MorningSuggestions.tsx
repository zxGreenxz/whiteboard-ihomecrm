import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { readWorkAI } from "@/lib/workAI";
import { useWorkAIAction, type WorkAIAct } from "@/hooks/useWorkAIAction";

const text = z.string();
export const suggestionSchema = z.object({
  id: text,
  title: text,
  reason: text,
  account: text,
  state: text,
  source_day: text,
  reported_at: text.nullish(),
  resolved_at: text.nullish(),
  contact_alias: text.nullish(),
  building_id: text.nullish(),
  room: text.nullish(),
  source_kind: text.nullish(),
  job: text.nullable(),
});
const previewSchema = z.object({
  buildings: z.array(z.object({ id: text, name: text })),
  suggestions: z.array(suggestionSchema),
});
type Preview = z.infer<typeof previewSchema>;
const card = "rounded-2xl border border-slate-200 bg-white p-4 shadow-sm";
const btn =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50";
const select = "min-h-11 min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-3 text-sm";

export function Suggestion({
  item,
  buildings,
  act,
}: {
  item: Preview["suggestions"][number];
  buildings: Preview["buildings"];
  act: WorkAIAct;
}) {
  const [building, setBuilding] = useState("");
  const [mode, setMode] = useState<"ignored" | "confirmed" | null>(null);
  const [reason, setReason] = useState("");
  if (item.state !== "new") return null;
  return (
    <article aria-label={item.title} className={card}>
      <div className="break-words text-xs font-semibold text-teal-700">
        {item.account} ·{" "}
        {item.source_kind === "image"
          ? "Ảnh"
          : item.source_kind === "video"
            ? "Video"
            : item.source_kind === "voice"
              ? "Tin thoại"
              : "Tin"}{" "}
        ngày {item.source_day.slice(8)}/{item.source_day.slice(5, 7)}
      </div>
      {item.contact_alias?.trim() && (
        <p className="mt-2 w-fit max-w-full rounded-lg bg-teal-50 px-2 py-1 text-sm font-semibold text-teal-900 [overflow-wrap:anywhere]">
          <span className="sr-only">Khách Zalo </span>
          {item.contact_alias}
        </p>
      )}
      <h3 className="mt-1 break-words font-bold">{item.title}</h3>
      <p className="mb-3 mt-1 break-words text-sm text-slate-600">{item.reason}</p>
      {mode === "confirmed" ? (
        <div className="space-y-2 rounded-xl bg-teal-50 p-3">
          <p className="text-sm">
            Bạn đã tự tạo việc này rồi? Xác nhận chỉ đưa gợi ý ra khỏi danh sách chờ. Việc bạn tạo vẫn giữ
            nguyên.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className={primary}
              onClick={() => act({ action: "confirmed", options: { id: item.id } })}
            >
              Đúng, tôi đã tạo
            </button>
            <button className={btn} onClick={() => setMode(null)}>
              Quay lại
            </button>
          </div>
        </div>
      ) : mode === "ignored" ? (
        <div className="space-y-2">
          <label className="grid gap-2 text-sm">
            Lý do bỏ qua
            <select className={select} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Chọn lý do</option>
              {["Trùng việc", "Không phải việc của tôi", "AI hiểu sai", "Chỉ là trao đổi"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              className={primary}
              disabled={!reason}
              onClick={() => act({ action: "ignored", options: { id: item.id, reason } })}
            >
              Xác nhận bỏ qua
            </button>
            <button className={btn} onClick={() => setMode(null)}>
              Huỷ
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="mb-2 text-xs leading-5 text-slate-600">
            Tạo nhanh sẽ giao cho bạn, hạn cuối hôm nay hoặc ngày làm việc kế tiếp nếu hôm nay nghỉ.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {item.building_id ? (
              <span className="flex-auto text-sm font-semibold text-teal-800">
                {buildings.find((b) => b.id === item.building_id)?.name ?? "Tòa theo gợi ý"} · Phòng{" "}
                {item.room}
              </span>
            ) : (
              buildings.length > 0 && (
                <select
                  className={select + " flex-auto sm:flex-initial"}
                  aria-label="Chọn toà nếu có"
                  value={building}
                  onChange={(e) => setBuilding(e.target.value)}
                >
                  <option value="">Việc chung</option>
                  {buildings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              )
            )}
            <button
              className={primary}
              onClick={() =>
                act({
                  action: "create",
                  options: {
                    id: item.id,
                    building: item.building_id || building || null,
                  },
                })
              }
            >
              Tạo nhanh
            </button>
            <button className={btn + " border-teal-300 text-teal-800"} onClick={() => setMode("confirmed")}>
              Xác nhận đã tạo
            </button>
          </div>
          <div className="mt-1 flex gap-4 text-sm text-slate-600">
            <button
              className="min-h-11 underline"
              onClick={() => act({ action: "resolved", options: { id: item.id } })}
            >
              Đã giải quyết
            </button>
            <button className="min-h-11 underline" onClick={() => setMode("ignored")}>
              Bỏ qua
            </button>
          </div>
        </>
      )}
    </article>
  );
}

// Chỉ tải nội dung khi có gợi ý. Bảng luôn trả cả gợi ý cũ chưa quyết định.
export function MorningSuggestions({ org, actor, count }: { org: string; actor: string; count: number }) {
  const query = useQuery({
    queryKey: ["work-ai", "morning", org, actor, count],
    queryFn: async () => {
      const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
      const { suggestions, buildings } = previewSchema.parse(await readWorkAI(org, day, 1));
      return {
        buildings,
        suggestions: suggestions.filter((s) => s.state === "new").slice(0, 3),
      };
    },
    staleTime: 0,
    refetchInterval: 300000,
    retry: false,
    gcTime: 0,
  });
  const mutation = useWorkAIAction(org);
  if (query.isError)
    return (
      <p className="mb-3 text-sm" role="alert">
        Chưa tải được gợi ý. Mở danh sách để thử lại.
      </p>
    );
  if (!query.data)
    return (
      <p className="mb-3 text-sm" role="status">
        Đang tải gợi ý…
      </p>
    );
  const { buildings, suggestions } = query.data;
  if (!suggestions.length) return null;
  return (
    <fieldset
      className="mb-3 min-w-0 space-y-2"
      aria-label="Gợi ý đang chờ"
      disabled={mutation.isPending || query.isFetching}
    >
      <p className="text-sm text-slate-600">
        Bạn cũng có thể tự nhập việc bên dưới rồi bấm Xác nhận đã tạo tại gợi ý tương ứng.
      </p>
      {suggestions.map((item) => (
        <Suggestion key={item.id} item={item} buildings={buildings} act={mutation.mutate} />
      ))}
    </fieldset>
  );
}
