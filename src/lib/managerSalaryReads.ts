// =============================================================================
// managerSalaryReads — các nguồn mà bảng lương của NHIỀU KỲ cùng cần, hỏi một lượt.
//
// Tab "Tổng quan kỳ" so ba tháng nên mở ba bản tính lương cùng lúc; trước 22/12/2026 mỗi bản tự hỏi lại cấu hình, tên
// nhân viên, bảng lương tháng, khoản nhập tay và bảng kê đã chốt. Các yêu cầu phát trong cùng một nhịp nay gộp thành một lệnh phủ cả khoảng,
// rồi mỗi kỳ lọc đúng phần của mình bằng CHÍNH điều kiện nó hỏi khi đứng một mình (xem tickLoader).
//
// Trả nguyên trạng thứ server trả (kể cả khi không phải mảng): nơi gọi tự kiểm và báo "chưa tải đủ".
// =============================================================================
import { supabase } from '@/integrations/supabase/client';
import { createTickLoader } from '@/lib/tickLoader';

type Row = Record<string, unknown>;

const ALL = () => 'all';
const minOf = (values: readonly string[]) => values.reduce((a, b) => (a < b ? a : b));
const maxOf = (values: readonly string[]) => values.reduce((a, b) => (a > b ? a : b));
const unionOf = (lists: readonly (readonly string[])[]) => [...new Set(lists.flat())];

/** Chia kết quả chung: mỗi yêu cầu nhận đúng các dòng khớp điều kiện của nó. Một yêu cầu thì server đã lọc xong. */
const share = <Req>(reqs: readonly Req[], data: unknown, matches: (req: Req, row: Row) => boolean): unknown[] =>
  reqs.map((req) => (reqs.length > 1 && Array.isArray(data) ? (data as Row[]).filter((row) => matches(req, row)) : data));

/** Cấu hình quản lý hưởng lương đang bật, hiệu lực từ ngày `start` trở về trước, cũ trước. */
export const readSalaryConfigs = createTickLoader<{ start: string }, unknown>(ALL, async (reqs) => {
  // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: cấu hình quản lý hiệu lực đầu tháng)
  const { data, error } = await supabase
    .from('manager_salary_config')
    .select('*')
    .eq('is_active', true)
    .lte('effective_from', maxOf(reqs.map((r) => r.start)))
    .order('created_at', { ascending: true });
  // hermes-parity:end w2c-salary-locked
  if (error) throw error;
  return share(reqs, data, ({ start }, row) => String(row.effective_from) <= start);
});

/** Tên nhân viên. */
export const readSalaryStaffNames = createTickLoader<{ staffIds: string[] }, unknown>(ALL, async (reqs) => {
  const { data, error } = await supabase.from('profiles').select('id, full_name').in('id', unionOf(reqs.map((r) => r.staffIds)));
  if (error) throw error;
  return share(reqs, data, ({ staffIds }, row) => staffIds.includes(String(row.id)));
});

/**
 * Bảng lương tháng (salary_monthly) của các nhân viên, từ tháng `from` tới tháng `to` ('YYYY-MM-01'), mỗi dòng kèm các
 * khoản thưởng/trừ nhập tay của nó ở `salary_adjustments`.
 */
export const readSalaryMonths = createTickLoader<{ staffIds: string[]; from: string; to: string }, unknown>(ALL, async (reqs) => {
  // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_month_v1: đọc salary_monthly của kỳ)
  const { data, error } = await supabase
    .from('salary_monthly')
    .select('*, salary_adjustments(*)')
    .in('staff_id', unionOf(reqs.map((r) => r.staffIds)))
    .gte('period_month', minOf(reqs.map((r) => r.from)))
    .lte('period_month', maxOf(reqs.map((r) => r.to)));
  // hermes-parity:end w2c-salary-locked
  if (error) throw error;
  return share(reqs, data, ({ staffIds, from, to }, row) =>
    staffIds.includes(String(row.staff_id)) && String(row.period_month) >= from && String(row.period_month) <= to);
});

/** Bảng kê công việc đã đóng băng lúc chốt, theo dòng lương tháng. Không có tháng nào chốt thì không hỏi. */
export const readSalarySnapshots = createTickLoader<{ monthlyIds: string[] }, unknown>(ALL, async (reqs) => {
  const ids = unionOf(reqs.map((r) => r.monthlyIds));
  if (!ids.length) return reqs.map(() => []);
  // hermes-parity:begin w2c-salary-locked — Hermes chép vùng này (public.salary_locked_lines_v1: bảng kê đã chốt)
  const { data, error, count } = await supabase.from('salary_work_ledger_snapshot').select('*', { count: 'exact' }).in('salary_monthly_id', ids);
  // hermes-parity:end w2c-salary-locked
  if (error) throw error;
  // Máy chủ trả tối đa 1.000 dòng mỗi lệnh: gộp mà không đủ thì mỗi kỳ hỏi riêng, không bao giờ để kỳ này lấn mất dòng kỳ kia.
  if (reqs.length > 1 && Array.isArray(data) && (count ?? 0) > data.length) return Promise.all(reqs.map(({ monthlyIds }) => readOwnSnapshots(monthlyIds)));
  return share(reqs, data, ({ monthlyIds }, row) => monthlyIds.includes(String(row.salary_monthly_id)));
});

async function readOwnSnapshots(monthlyIds: string[]): Promise<unknown> {
  if (!monthlyIds.length) return [];
  const { data, error } = await supabase.from('salary_work_ledger_snapshot').select('*').in('salary_monthly_id', monthlyIds);
  if (error) throw error;
  return data;
}
