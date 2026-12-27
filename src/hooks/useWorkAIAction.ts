import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { changeWorkAI } from "@/lib/workAI";

type Command = { action: string; options: Record<string, unknown> };
export type WorkAIAct = (command: Command, callbacks?: { onSuccess: () => void }) => void;

export function useWorkAIAction(org: string) {
  const qc = useQueryClient();
  const text = z.string();
  return useMutation({
    mutationFn: async ({ action, options }: Command) => {
      const data = await changeWorkAI(org, action, options);
      const receipt = z
        .object({
          ok: z.literal(true),
          confirmed: z.literal(true).optional(),
          added: z.number().optional(),
          job: text.nullable().optional(),
          revision: z.number().optional(),
        })
        .parse(data);
      if (
        (action === "confirmed" && !receipt.confirmed) ||
        ((action === "create" || action === "redo") && !receipt.job) ||
        ((action === "assign" || action === "settings") && receipt.revision === undefined)
      )
        throw Error("receipt");
      return receipt;
    },
    onSuccess: (r) =>
      toast.success(
        r.confirmed
          ? "Đã xác nhận bạn tự tạo việc."
          : r.added === 0
            ? "Không có dữ liệu mới cần đọc."
            : r.added
              ? "Đã thêm vào hàng chờ."
              : r.job
                ? "Đã ghi việc."
                : "Đã lưu.",
      ),
    onError: (e: unknown) => {
      const code = z.object({ code: text }).safeParse(e);
      toast.error(
        code.success && code.data.code === "42501"
          ? "Kiểm tra quyền và người được giao."
          : code.success && code.data.code === "PT409"
            ? "Thông tin đã thay đổi, hãy xem lại."
            : "Chưa xác nhận được. Hãy tải lại trước khi thử tiếp.",
      );
    },
    onSettled: async () => {
      await Promise.all(
        [
          "work-ai",
          "jobs",
          "day-work",
          "staff-day",
          "zalo",
          "work-book",
          "v5-my-missions",
          "v5-my-day-summary",
        ].map((name) => qc.invalidateQueries({ queryKey: [name] })),
      );
    },
  });
}
