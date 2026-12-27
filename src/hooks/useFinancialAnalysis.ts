import {financialReadNumber,financialReadRows} from '@/lib/financialReadValidation';
/**
 * Lãi lỗ theo tháng × toà — Báo cáo Lợi Nhuận đọc fa_monthly_pnl(_accrual)
 * (migration 20260611140000_financial_analysis_rpcs.sql). Trang Phân tích tài
 * chính và 5 hook fa_* còn lại đã gỡ 22/12/2026.
 *
 * - Hai RPC này ĐỀU có trong generated types nên gọi typed, KHÔNG cast.
 *   (Comment cũ ở đây nói ngược lại và viện "convention hiện có" — sai từ lúc
 *   types.ts được regen; nó chỉ còn tác dụng hợp thức hoá việc né kiểm tra kiểu.)
 *   callFa nhận một thunk để mỗi supabase.rpc() giữ được tên hàm dạng literal —
 *   supabase-js phân giải overload bằng kiểu điều kiện trên tên, truyền tên qua
 *   biến `string` là mất sạch kiểu.
 * - numeric qua PostgREST có thể về string → Number() mọi field số.
 * - p_building_ids: [] (tất cả) chuẩn hoá thành undefined — xem normIds; sort để
 *   query key ổn định.
 */

import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { batBuoc } from "@/lib/queryGuard";
import { createTickLoader } from "@/lib/tickLoader";
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { FaMonthlyPnlRow } from "@/components/finance-analysis/types";

const FA = "financial-analysis";
const STALE_SLOW = 5 * 60 * 1000; // dữ liệu tháng lịch sử — đổi khi nhập phiếu lùi ngày

/**
 * Trả `undefined` chứ không phải `null` khi không lọc toà nào.
 *
 * Mọi `p_building_ids` của nhóm RPC `fa_*` đều khai `DEFAULT NULL::uuid[]`, nên
 * bỏ hẳn khoá khỏi payload cho ra đúng kết quả như truyền `null` — mà kiểu
 * `Args` sinh tự động lại khai `p_building_ids?: string[]`, tức `| undefined`.
 * Dùng trong `queryKey` cũng không đổi: `JSON.stringify` biến `undefined` trong
 * mảng thành `null`, nên khoá cache giữ nguyên hình dạng cũ.
 */
const normIds = (ids?: string[]): string[] | undefined =>
  ids && ids.length ? [...ids].sort() : undefined;

// `batBuoc` nay dùng chung ở `@/lib/queryGuard` — ba file cần nó thì ba bản chép
// sẽ lệch nhau, và bản lệch trong một phép kiểm bất biến là thứ khó thấy nhất.

/**
 * Nhận một THUNK thay vì (tên hàm, params).
 *
 * Chữ ký cũ khai `fn: string` + `params: Record<string, unknown>`, và chính hai
 * kiểu rộng đó là thứ buộc phải ép `(supabase.rpc as any)` ở trong: supabase-js
 * phân giải overload bằng kiểu điều kiện trên TÊN HÀM, nên tên phải còn ở dạng
 * literal ngay tại chỗ gọi `.rpc()`. Truyền qua một tham số `string` là mất sạch.
 *
 * Đổi sang thunk thì `Row` được suy ra TỪ CHÍNH kiểu trả về của RPC, nên hàm
 * `map` nhận hàng đã có kiểu — không còn `(r: any)`.
 */
async function callFa<Row, T>(
  run: () => PromiseLike<{ data: Row[] | null; error: PostgrestError | null }>,
  _errMsg: string,
  map: (r: Row) => T,
): Promise<T[]> {
  const { data, error } = await run();
  if (error) {
    throw error;
  }
  return financialReadRows(data).map(map);
}

const readMonthlyPnl = (
  start: string | undefined,
  end: string | undefined,
  buildingIds: string[] | undefined,
  accrual: boolean,
): Promise<FaMonthlyPnlRow[]> =>
  callFa(
    // Hai lời gọi tên VIẾT THẲNG thay cho một ternary trên tên hàm. Ternary
    // giấu tên khỏi ba gate canh biên RPC (`check-rpc-surface`,
    // `check-rpc-arg-names`, `check-rpc-layer`) vì cả ba tìm chuỗi viết thẳng
    // trong văn bản — xem `scripts/check-rpc-name-literal.mjs`.
    () => {
      // fa_monthly_pnl_accrual đã tính tháng ghi nhận của khoản thu nợ kỳ đã chốt.
      // hermes-parity:begin monthly-pnl — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
      const args = {
        p_start_date: batBuoc(start, 'start'),
        p_end_date: batBuoc(end, 'end'),
        p_building_ids: normIds(buildingIds),
      };
      return accrual
        ? supabase.rpc("fa_monthly_pnl_accrual", args)
        : supabase.rpc("fa_monthly_pnl", args);
      // hermes-parity:end monthly-pnl
    },
    "Không thể tải P&L theo tháng",
    (r): FaMonthlyPnlRow => ({
      month: String(r.month),
      building_id: r.building_id,
      building_name: r.building_name,
      is_virtual: !!r.is_virtual,
      revenue: financialReadNumber(r.revenue),
      expense: financialReadNumber(r.expense),
      net: financialReadNumber(r.net),
    }),
  );

interface MonthlyPnlRange {
  start: string;
  end: string;
  ids: string[] | undefined;
}

const loadMonthlyPnlAccrual = createTickLoader<MonthlyPnlRange, FaMonthlyPnlRow[]>(
  ({ ids }) => JSON.stringify(ids ?? null),
  (reqs) => {
    const running = new Map<string, Promise<FaMonthlyPnlRow[]>>();
    return Promise.all(reqs.map(async (req) => {
      const wide = reqs.reduce((best, r) => (r.start <= best.start && r.end >= best.end ? r : best), req);
      const key = `${wide.start}|${wide.end}`;
      const pending = running.get(key) ?? readMonthlyPnl(wide.start, wide.end, wide.ids, true);
      running.set(key, pending);
      const rows = await pending;
      const [from, to] = [req.start.slice(0, 7), req.end.slice(0, 7)];
      return rows.filter((r) => r.month.slice(0, 7) >= from && r.month.slice(0, 7) <= to);
    }));
  },
);

/**
 * Engine dồn tích theo tháng × toà. Báo cáo Lợi Nhuận hỏi engine này hai lần cùng lúc: tháng đang xem (thanh kiểm
 * chứng) và sáu tháng (cột trên hero). Hàm gộp theo từng tháng × toà nên dòng của một tháng KHÔNG phụ thuộc khoảng
 * ngày truyền vào ⇒ hai yêu cầu cùng toà trong một nhịp mà khoảng này nằm trọn trong khoảng kia thì chỉ gọi khoảng
 * rộng rồi cắt. Yêu cầu đứng một mình vẫn gọi đúng khoảng của mình.
 */
export const readMonthlyPnlAccrual = (start: string, end: string, buildingIds?: string[]): Promise<FaMonthlyPnlRow[]> =>
  loadMonthlyPnlAccrual({ start, end, ids: normIds(buildingIds) });

export const useFaMonthlyPnl = (
  start?: string,
  end?: string,
  buildingIds?: string[],
  accrual = false,
) =>
  useQuery({
    meta:{errorDisplay:"inline",label:"lãi lỗ theo tháng"},
    queryKey: [FA, "monthly-pnl", accrual ? "accrual" : "cash", start, end, normIds(buildingIds)],
    enabled: !!start && !!end,
    staleTime: STALE_SLOW,
    placeholderData: keepPreviousData,
    queryFn: () => accrual
      ? readMonthlyPnlAccrual(batBuoc(start, 'start'), batBuoc(end, 'end'), buildingIds)
      : readMonthlyPnl(start, end, buildingIds, false),
  });
