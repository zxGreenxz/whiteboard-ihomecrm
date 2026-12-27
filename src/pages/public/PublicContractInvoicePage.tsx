import { DebtNotice } from '@/components/invoices/DebtNotice';
import { parsePublicInvoice, publicInvoiceOverdue, publicInvoiceTicket, type PublicPayload } from '@/lib/publicInvoicePayload';
import { PublicRequestError, publicFailure } from '@/lib/publicFeedback';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { LoadingState, SkeletonBar } from '@/components/loading/LoadingState';
import { Receipt, AlertCircle, CheckCircle, Building2, WifiOff } from 'lucide-react';
import { formatISODateVN } from '@/lib/vnDate';

const formatCurrency = (n: number | null | undefined) =>
  new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
  }).format(Number(n || 0));

const formatBillingMonth = (bm: string | null | undefined) => {
  if (!bm) return '';
  const [y, m] = bm.split('-');
  return m && y ? `${parseInt(m, 10)}/${y}` : bm;
};

/** Tách phần "(...)" cuối description thành note để hiển thị xuống dòng dưới
 *  (vd "Tiền điện (8794 → 9200)" → title "Tiền điện", note "8794 → 9200"). */
const splitDescription = (desc: string | null | undefined): { title: string; note: string } => {
  if (!desc) return { title: '', note: '' };
  const m = desc.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (m) return { title: m[1].trim(), note: m[2].trim() };
  return { title: desc, note: '' };
};

const statusLabel = (s: string) => {
  switch (s) {
    case 'PAID':
      return { label: 'Đã thanh toán', variant: 'default' as const };
    case 'PARTIAL_PAID':
      return { label: 'Trả 1 phần', variant: 'secondary' as const };
    case 'OVERDUE':
      return { label: 'Quá hạn', variant: 'destructive' as const };
    case 'APPROVED':
      return { label: 'Chờ thanh toán', variant: 'outline' as const };
    default:
      return { label: 'Đang cập nhật trạng thái', variant: 'outline' as const };
  }
};

/** Gọi RPC public bằng fetch thuần thay vì supabase-js: client supabase chờ
 *  navigator.locks của module auth trước MỌI request — trong webview in-app
 *  (Zalo/Messenger trên iOS) lock này có thể deadlock sau khi webview bị
 *  suspend/restore → request treo vĩnh viễn, khách kẹt ở "Đang tải hoá đơn...".
 *  Trang này không cần session nên bỏ hẳn tầng auth. */
class RateLimitedError extends Error {
  constructor() {
    super('rate_limited');
    this.name = 'RateLimitedError';
  }
}

async function callInvoiceRpc(codeOrTicket: string, signal: AbortSignal): Promise<unknown> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/get_public_latest_invoice_by_code`;
  const apikey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
      apikey,
      Authorization: `Bearer ${apikey}`,
    },
    body: JSON.stringify({ p_code: codeOrTicket }),
    signal,
  });
  // 429 = bị giới hạn tốc độ (20260808130000/140000: quá 60 mã SAI trong 10
  // phút từ cùng một IP). Phải phân biệt với lỗi mạng: thử lại KHÔNG giúp gì,
  // và màn "mất kết nối" báo sai chuyện đang xảy ra. Nhiều khách chung một
  // NAT/4G có thể dính chung hạn mức nên thông điệp phải nói rõ "thử lại sau".
  if (res.status === 429) throw new RateLimitedError();
  if (!res.ok) throw new PublicRequestError(res.status);
  return res.json();
}

/** Hai lượt gọi có chủ đích: gửi mã lấy vé, rồi gửi vé lấy hoá đơn. Trả thẳng kết quả ở lượt đầu thì người dò mã
 *  huỷ được bản ghi lần sai mà vẫn đọc được câu trả lời. */
async function fetchPublicInvoice(code: string): Promise<PublicPayload | null> {
  // AbortSignal.timeout chưa có trên iOS cũ → tự dựng bằng AbortController.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const first = await callInvoiceRpc(code, controller.signal);
    const ticket = publicInvoiceTicket(first);
    return parsePublicInvoice(ticket ? await callInvoiceRpc(ticket, controller.signal) : first);
  } finally {
    clearTimeout(timer);
  }
}

export default function PublicContractInvoicePage() {
  const { code } = useParams<{ code: string }>();

  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ['public-contract-invoice', code],
    meta: { errorDisplay: 'inline', label: 'hóa đơn công khai' },
    enabled: !!code,
    // Thử lại khi bị giới hạn tốc độ chỉ làm khách chờ lâu hơn — hạn mức tính
    // theo cửa sổ 10 phút, ba lần gọi cách nhau vài giây không thể qua được.
    retry: (soLan, err) => !(err instanceof RateLimitedError) && soLan < 2,
    queryFn: () => fetchPublicInvoice(code!),
  });
  const biGioiHan = error instanceof RateLimitedError;

  // Đang tải: khung trang hoá đơn với khối xám (hiện sau 0,3 s), không chữ "Đang tải" —
  // chủ chốt 02/10/2026. Quá 8 giây LoadingState tự báo mạng chậm + Thử lại.
  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 py-4 px-3 sm:py-8 sm:px-4">
        <div className="max-w-2xl mx-auto space-y-4">
          <div className="flex items-center gap-2 text-emerald-700">
            <Receipt className="h-6 w-6" />
            <span className="ld-appear flex-1" aria-hidden="true">
              <SkeletonBar className="h-5" style={{ width: '14rem', maxWidth: '100%' }} />
            </span>
          </div>
          <LoadingState label="hoá đơn" variant="detail" rows={6} onRetry={() => void refetch()} />
        </div>
      </div>
    );
  }

  // Bị giới hạn tốc độ ≠ lỗi mạng. Hiện màn riêng, KHÔNG có nút thử lại: hạn
  // mức tính theo cửa sổ 10 phút nên bấm thêm chỉ làm khách tưởng máy hỏng.
  if (biGioiHan) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center space-y-3">
            <WifiOff className="h-10 w-10 text-amber-500 mx-auto" />
            <div className="font-medium">Tạm thời chưa xem được</div>
            <p className="text-sm text-gray-600">
              Đường truyền của bạn vừa có quá nhiều lượt tra cứu bằng mã không
              đúng. Đây là biện pháp bảo vệ thông tin khách thuê. Vui lòng chờ
              khoảng 10 phút rồi mở lại liên kết, hoặc dùng mạng khác (4G thay
              vì Wi-Fi) nếu cần xem ngay.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Lỗi mạng/timeout ≠ mã sai: hiện màn riêng có nút thử lại, đừng báo nhầm
  // "hợp đồng đã thanh lý" cho khách đang kẹt mạng/webview.
  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center space-y-3">
            <WifiOff className="h-10 w-10 text-orange-500 mx-auto" />
            <div className="font-medium">Không tải được hoá đơn</div>
            <p className="text-sm text-gray-600">
              {publicFailure(error, "tải hóa đơn")}
            </p>
            <Button onClick={() => refetch()} disabled={isRefetching}>
              {isRefetching ? 'Đang thử lại…' : 'Thử lại'}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // RPC trả NULL khi hợp đồng không tồn tại / bị xoá / đã thanh lý.
  if (!data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center space-y-2">
            <AlertCircle className="h-10 w-10 text-red-500 mx-auto" />
            <div className="font-medium">Mã QR không khả dụng</div>
            <p className="text-sm text-gray-600">
              Hợp đồng đã thanh lý hoặc không còn tồn tại.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { invoice, room, building, customer } = data;

  const apartmentLabel = [building?.name, room?.name]
    .filter((s) => s && s.trim())
    .join(' - ');

  if (!invoice) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-gray-500" />
              <CardTitle className="text-lg">
                {apartmentLabel || 'Phòng'}
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="text-center space-y-2">
            <p className="text-sm text-gray-600">
              Phòng này chưa có hoá đơn nào được phát hành.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const billingLabel = formatBillingMonth(invoice.billing_month);
  const isOverdue = publicInvoiceOverdue(invoice);
  // Không hiện hai thông tin trái ngược khi đợt quét quá hạn chưa chạy hoặc hạn vừa thay đổi.
  const stat = statusLabel(invoice.status === 'PARTIAL_PAID' ? invoice.status : isOverdue
    ? 'OVERDUE' : invoice.status === 'OVERDUE' ? 'APPROVED' : invoice.status);
  const outstanding =
    (invoice.total_amount || 0) - (invoice.paid_amount || 0);

  // Các dòng điều chỉnh hiện giữa "khoản thu" và "Tổng cộng" để tổng cộng
  // luôn cộng khớp (đặc biệt là "Nợ cũ kỳ trước").
  const adjustments: { label: string; amount: number; sign: string; cls: string }[] = [];
  if (invoice.discount_amount && invoice.discount_amount > 0)
    adjustments.push({ label: 'Giảm trừ', amount: invoice.discount_amount, sign: '−', cls: 'text-green-600' });
  if (invoice.previous_debt && invoice.previous_debt > 0)
    adjustments.push({ label: 'Nợ cũ kỳ trước', amount: invoice.previous_debt, sign: '', cls: 'text-orange-700' });

  return (
    <div className="min-h-screen bg-gray-50 py-4 px-3 sm:py-8 sm:px-4">
      <div className="max-w-2xl mx-auto space-y-4">
        {/* Header */}
        <div className="flex items-center gap-2 text-emerald-700">
          <Receipt className="h-6 w-6" />
          <h1 className="text-xl font-bold">
            {apartmentLabel} - {billingLabel}
          </h1>
        </div>
        {/* Invoice info */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Thông tin hoá đơn</CardTitle>
              <Badge variant={stat.variant}>{invoice.status === 'PAID' && data.prior_debts?.length ? 'Đã trả tháng này' : stat.label}</Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 text-sm">
              {customer?.full_name && (
                <div>
                  <div className="text-gray-500 text-xs">Khách hàng</div>
                  <div className="font-medium">{customer.full_name}</div>
                </div>
              )}
              <div>
                <div className="text-pink-600 text-xs">Căn hộ</div>
                <div className="font-medium">{apartmentLabel || 'N/A'}</div>
              </div>
              <div>
                <div className="text-blue-600 text-xs">Kỳ thanh toán</div>
                <div className="font-medium">{billingLabel || 'N/A'}</div>
              </div>
              {invoice.due_date && <div>
                <div className="text-gray-500 text-xs">Hạn thanh toán</div>
                <div className="font-medium">{formatISODateVN(invoice.due_date)}</div>
              </div>}
            </div>
          </CardContent>
        </Card>

        {/* Items */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Chi tiết các khoản thu</CardTitle>
          </CardHeader>
          <CardContent className="px-0 sm:px-6">
            {/* Desktop header */}
            <div className="hidden sm:grid grid-cols-12 text-xs font-medium text-gray-500 px-4 pb-2 border-b">
              <div className="col-span-5">Mô tả</div>
              <div className="col-span-2 text-right">Số lượng</div>
              <div className="col-span-2 text-right">Đơn giá</div>
              <div className="col-span-3 text-right">Thành tiền</div>
            </div>
            <div className="divide-y">
              {invoice.items.length === 0 && (
                <div className="px-4 py-6 text-center text-sm text-gray-500">
                  Không có khoản thu nào
                </div>
              )}
              {invoice.items.map((it) => {
                const qty = Number(it.quantity || 0);
                const unitPrice = Number(it.unit_price || 0);
                const parsed = splitDescription(it.description);
                // Item type=RENT luôn hiển thị "Tiền phòng" — số phòng đã có ở
                // header, "(MM/YYYY)" đã trở thành note.
                const title = it.type === 'RENT' ? 'Tiền phòng' : parsed.title;
                const note = parsed.note;
                return (
                  <div key={it.id} className="px-4 py-3 text-sm">
                    {/* Mobile: 2 cột — [Mô tả] [Thành tiền]. Bỏ chú thích SL×Đơn giá. */}
                    <div className="sm:hidden flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium leading-snug break-words">
                          {title}
                        </div>
                        {note && (
                          <div className="text-xs text-gray-500 mt-0.5 break-words">
                            {note}
                          </div>
                        )}
                      </div>
                      <div className="text-right font-semibold tabular-nums whitespace-nowrap">
                        {formatCurrency(it.amount)}
                      </div>
                    </div>

                    {/* Desktop: 4 cột grid */}
                    <div className="hidden sm:grid grid-cols-12 gap-2 items-start">
                      <div className="col-span-5">
                        <div className="font-medium leading-snug">{title}</div>
                        {note && (
                          <div className="text-xs text-gray-500 mt-0.5">
                            {note}
                          </div>
                        )}
                      </div>
                      <div className="col-span-2 text-right tabular-nums">
                        {qty}
                      </div>
                      <div className="col-span-2 text-right tabular-nums">
                        {formatCurrency(unitPrice)}
                      </div>
                      <div className="col-span-3 text-right font-medium tabular-nums">
                        {formatCurrency(it.amount)}
                      </div>
                    </div>
                  </div>
                );
              })}
              {adjustments.map((adj) => (
                <div key={adj.label} className="px-4 py-3 text-sm">
                  {/* Mobile */}
                  <div className="sm:hidden flex items-center justify-between gap-3">
                    <div className={`font-medium ${adj.cls}`}>{adj.label}</div>
                    <div className={`text-right font-semibold tabular-nums whitespace-nowrap ${adj.cls}`}>
                      {adj.sign}
                      {formatCurrency(adj.amount)}
                    </div>
                  </div>
                  {/* Desktop */}
                  <div className="hidden sm:grid grid-cols-12 gap-2 items-start">
                    <div className={`col-span-9 font-medium ${adj.cls}`}>{adj.label}</div>
                    <div className={`col-span-3 text-right font-medium tabular-nums ${adj.cls}`}>
                      {adj.sign}
                      {formatCurrency(adj.amount)}
                    </div>
                  </div>
                </div>
              ))}
              <div className="px-4 py-3 bg-gray-50 font-bold text-sm">
                {/* Mobile: label + amount canh 2 đầu */}
                <div className="sm:hidden flex items-center justify-between gap-3">
                  <div>Tổng cộng</div>
                  <div className="text-right tabular-nums">
                    {formatCurrency(invoice.total_amount)}
                  </div>
                </div>
                {/* Desktop: grid */}
                <div className="hidden sm:grid grid-cols-12 gap-2">
                  <div className="col-span-9 text-right">Tổng cộng</div>
                  <div className="col-span-3 text-right tabular-nums">
                    {formatCurrency(invoice.total_amount)}
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Summary */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Tóm tắt thanh toán</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-600">Tổng tiền hoá đơn:</span>
              <span className="font-bold tabular-nums">
                {formatCurrency(invoice.total_amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Đã thanh toán:</span>
              <span className="font-medium text-green-700 tabular-nums">
                {formatCurrency(invoice.paid_amount)}
              </span>
            </div>
            <div className="flex justify-between border-t pt-2">
              <span className="text-gray-900 font-medium">Còn lại:</span>
              <span
                className={`font-bold text-lg tabular-nums ${
                  outstanding > 0 ? 'text-orange-600' : 'text-gray-500'
                }`}
              >
                {formatCurrency(outstanding)}
              </span>
            </div>

            <DebtNotice rows={data.prior_debts ?? []} current={Math.max(0, outstanding)} />
            {invoice.status === 'PAID' && !data.prior_debts?.length && (
              <Alert className="bg-green-50 border-green-200 mt-2">
                <CheckCircle className="h-4 w-4 text-green-600" />
                <AlertDescription className="text-green-800 text-sm">
                  Hoá đơn đã thanh toán đầy đủ
                </AlertDescription>
              </Alert>
            )}

            {isOverdue && outstanding > 0 && (
              <Alert className="bg-red-50 border-red-200 mt-2">
                <AlertCircle className="h-4 w-4 text-red-600" />
                <AlertDescription className="text-red-800 text-sm">
                  Hoá đơn đã quá hạn thanh toán
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

      </div>
    </div>
  );
}
