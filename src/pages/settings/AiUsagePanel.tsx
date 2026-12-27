import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useAuth } from '@/hooks/useAuth';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { readAiUsage, type UsageCounts } from '@/lib/aiUsage';

const names = new Map([
  ['work_ai_photo', 'Đánh giá ảnh'], ['work_ai_day', 'Tổng kết ngày'],
  ['work_ai_reason', 'Lý do dời việc'], ['work_ai_zalo', 'Gợi ý từ Zalo'],
  ['quick_entry', 'Ghi nhanh'], ['chat', 'Trò chuyện'],
  ['bank_receipt', 'Đọc biên lai'], ['bank_rank', 'Đối soát chuyển khoản'],
]);
const time = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit',
});
const number = new Intl.NumberFormat('vi-VN');

function Counts({ stats }: { stats: UsageCounts }) {
  const last = stats.last;
  return <>
    <p className="tabular-nums">{number.format(stats.calls)} lượt · {number.format(stats.errors)} lỗi
      {stats.pending > 0 && ' · ' + number.format(stats.pending) + ' chưa có kết quả'}</p>
    <p>{stats.missing === stats.calls ? 'Chưa có số token' : number.format(stats.tokens) + ' token đã ghi nhận'}
      {stats.missing > 0 && ' · ' + number.format(stats.missing) + ' lượt thiếu số liệu'}</p>
    <p className="text-muted-foreground">{last ? 'Thành công gần nhất lúc ' + time.format(new Date(last.created_at))
      + (last.latency_ms == null ? '' : ' · ' + number.format(last.latency_ms) + ' ms') : 'Chưa ghi nhận lượt thành công'}</p>
  </>;
}

type Result = Awaited<ReturnType<typeof readAiUsage>>;

function UsagePanel({ org, name }: { org: string; name: string }) {
  const [state, setState] = useState<Result | 'loading' | 'failed'>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState('loading');
    try {
      const result = await readAiUsage(org, controller.signal);
      if (!controller.signal.aborted) setState(result);
    } catch {
      if (!controller.signal.aborted) setState('failed');
    } finally {
      request.current = null;
    }
  }

  const result = typeof state === 'object' && state.denied === false ? state : undefined;
  return <section aria-label="Nhật ký AI" className="space-y-3 rounded-lg border bg-card p-4 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-base font-semibold">Nhật ký AI · 24 giờ qua</h2>
        <p className="text-muted-foreground">{name}{result && ' · Đến ' + time.format(result.until) + ' (giờ Việt Nam)'}</p>
      </div>
      <Button variant="outline" disabled={state === 'loading'} onClick={() => void load()}>
        {!state ? 'Xem nhật ký' : state === 'loading' ? 'Đang tải…' : result ? 'Làm mới' : 'Thử lại'}
      </Button>
    </div>
    {state === 'loading' && <p role="status">Đang đọc nhật ký của công ty…</p>}
    {state === 'failed' && <p role="alert">Chưa đọc được nhật ký AI. Hãy thử lại.</p>}
    {typeof state === 'object' && state.denied && <p role="alert">Chưa có quyền đọc nhật ký AI. Kiểm tra phiên đăng nhập và quyền quản trị.</p>}
    {result && (result.lines === 0 ? <p role="status">Chưa ghi nhận lượt AI nào trong 24 giờ qua với quyền xem hiện tại.</p> : <>
      {result.limited && <p role="status" className="rounded-md bg-amber-50 p-2 text-amber-900">Chỉ thống kê {number.format(result.lines)} lượt mới nhất. Dữ liệu có thể chưa đủ 24 giờ.</p>}
      <div role="status" className="rounded-md bg-muted p-3">
        {result.totals.calls > 0 ? <><h3 className="font-semibold">Lượt xử lý qua nguồn AI</h3><Counts stats={result.totals} /></>
          : 'Chỉ có lượt xử lý tại chỗ. Chưa ghi nhận lượt xử lý qua nguồn AI.'}
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">{result.groups.map(group =>
        <li key={JSON.stringify([group.feature, group.provider])} className="min-w-0 rounded-md border p-3">
          <h3 className="font-semibold">{names.get(group.feature) ?? group.feature} · {group.local ? 'Quy tắc tại chỗ' : group.provider}</h3>
          <Counts stats={group} />
        </li>)}</ul>
      <p className="text-muted-foreground">Mỗi lượt là một dòng nhật ký, gồm cả lần thử lại và lỗi trước khi gửi đến model. Khi thiếu tổng token, hệ thống cộng đầu vào và đầu ra. Số liệu này chưa phản ánh toàn bộ chi phí.</p>
    </>)}
  </section>;
}

export default function AiUsagePanel() {
  const auth = useAuth();
  const permission = useIsSuperAdmin();
  const company = useOrganization();
  const org = company.selectedOrganizationId;
  if (auth.isError || auth.isLoading || auth.isPending || !auth.data?.id ||
      permission.isLoading || permission.isPending || permission.isError || permission.data !== true ||
      company.isLoading || company.isError || !org || company.organization?.id !== org) return null;
  // Đổi tài khoản hoặc công ty sẽ bỏ ngay cả kết quả cũ lẫn yêu cầu đang chờ.
  return <UsagePanel key={auth.data.id + ':' + org} org={org} name={company.organization.name} />;
}
