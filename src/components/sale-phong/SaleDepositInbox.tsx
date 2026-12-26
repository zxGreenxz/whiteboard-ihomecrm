import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOrganization } from '@/contexts/OrganizationContext';
import { listSaleDeposits, readSaleDeposit } from '@/lib/saleDepositApi';
import { formatISODateVN } from '@/lib/vnDate';

type Page = Awaited<ReturnType<typeof listSaleDeposits>>;
type Entry = Page['items'][number];
type Details = Awaited<ReturnType<typeof readSaleDeposit>>;
type Deny = (reason: string) => void;

const sentAt = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
});

function stamp(value: string) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? sentAt.format(ms) : 'Chưa rõ thời gian gửi';
}

function denied(error: unknown) {
  if (error && typeof error === 'object' && 'status' in error) {
    if (error.status === 401) return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    if (error.status === 403) return 'Bạn không có quyền xem giấy cọc của công ty này.';
  }
  return '';
}

function Retry({ message, retry }: { message: string; retry: () => void }) {
  return <div role="alert" className="space-y-2 p-3 text-sm">
    <p>{message}</p><Button type="button" variant="outline" onClick={retry}>Thử lại</Button>
  </div>;
}

function Evidence({ blob, label, qr }: { blob: Blob; label: string; qr?: boolean }) {
  const [url, setUrl] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  if (!url) return null;
  const pdf = blob.type === 'application/pdf';
  const ext = pdf ? 'pdf' : blob.type === 'image/png' ? 'png' : 'jpg';
  return <div className="min-w-0 rounded-lg border bg-white p-2 text-center">
    {!pdf && (broken ? <p role="alert">Không đọc được ảnh.</p> :
      <button type="button" className="w-full" aria-expanded={expanded}
        aria-label={(expanded ? 'Thu nhỏ ' : 'Phóng to ') + label} onClick={() => setExpanded(!expanded)}>
        <img src={url} alt={label} onError={() => setBroken(true)}
          className={expanded ? 'w-full' : qr ? 'mx-auto h-52 w-full object-contain' : 'h-40 w-full object-contain'} />
      </button>)}
    <a href={url} download={label + '.' + ext}
      className="inline-flex min-h-10 items-center text-sm font-medium text-emerald-800 underline underline-offset-2">
      Tải {label}{pdf ? ' (PDF)' : ''}
    </a>
  </div>;
}

function RecordFields({ rows }: { rows: [string, string][] }) {
  return <dl className="divide-y text-sm">
    {rows.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 py-2">
      <dt className="shrink-0 text-stone-600">{label}</dt>
      <dd className="min-w-0 select-text text-right font-medium [overflow-wrap:anywhere]">{value}</dd>
    </div>)}
  </dl>;
}

function DepositDetails({ org, entry, deny }: { org: string; entry: Entry; deny: Deny }) {
  const [record, setRecord] = useState<Details>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    readSaleDeposit(org, entry.id).then(data => {
      if (active) setRecord(data);
    }).catch(error => {
      if (!active) return;
      const reason = denied(error);
      if (reason) deny(reason);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [org, entry.id, attempt, deny]);

  if (failed) return <Retry message="Chưa tải được hồ sơ giấy cọc." retry={() => {
    setFailed(false);
    setAttempt(value => value + 1);
  }} />;
  if (!record) return <p className="py-3 text-sm" role="status">Đang tải hồ sơ…</p>;
  const copyAccount = async () => {
    try {
      await navigator.clipboard.writeText(record.account);
      setNotice('Đã sao chép số tài khoản.');
    } catch {
      setNotice('Chưa sao chép được. Hãy chọn số tài khoản và sao chép thủ công.');
    }
  };

  return <div className="space-y-4 pt-3">
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <section>
        <h3 className="font-semibold">Khách đặt cọc</h3>
        <RecordFields rows={[
          ['Họ tên', record.customer], ['Điện thoại', record.customerPhone], ['CCCD', record.identity],
          ['Số tiền đã cọc', /^\d+$/.test(record.amount) ? BigInt(record.amount).toLocaleString('vi-VN') + ' đ' : 'Chưa xác định'],
          ['Bổ sung cọc', formatISODateVN(record.topup)], ['Ngày vào ở', formatISODateVN(record.moveIn)],
        ]} />
        {record.note && <div className="mt-2 rounded-lg bg-stone-50 p-3 text-sm">
          <h4 className="font-semibold">Ghi chú</h4>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{record.note}</p>
        </div>}
      </section>
      <section className="min-w-0 rounded-xl bg-emerald-50 p-3">
        <h3 className="font-semibold">Tài khoản nhận hoa hồng</h3>
        <RecordFields rows={[
          ['Ngân hàng', record.bank], ['Số tài khoản', record.account], ['Chủ tài khoản', record.holder],
        ]} />
        <Button type="button" variant="outline" className="my-2 w-full" onClick={copyAccount}>Sao chép số tài khoản</Button>
        {notice && <p role="status" className="mb-2 text-sm">{notice}</p>}
        {record.qr && <Evidence blob={record.qr} label="Mã QR nhận tiền" qr />}
        <p className="mt-2 text-xs leading-5 text-emerald-950">Kiểm tra chứng từ, số tài khoản và tên người nhận trên ứng dụng ngân hàng trước khi tự chuyển tiền.</p>
      </section>
    </div>
    <section className="space-y-2">
      <h3 className="font-semibold">Giấy cọc</h3>
      {record.proofs.map((file, i) => <Evidence key={i} blob={file} label={'giấy cọc ' + (i + 1)} />)}
    </section>
    <section className="space-y-2">
      <h3 className="font-semibold">Biên nhận chuyển khoản</h3>
      {!record.transfers.length && <p className="text-sm text-stone-600">Sale không đính kèm biên nhận.</p>}
      {record.transfers.map((file, i) => <Evidence key={i} blob={file} label={'biên nhận ' + (i + 1)} />)}
    </section>
  </div>;
}

function Inbox({ org, deny }: { org: string; deny: Deny }) {
  const [page, setPage] = useState<Page & { next: number }>({ items: [], more: false, next: 0 });
  const [request, setRequest] = useState({ offset: 0 });
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selected, setSelected] = useState<Entry>();

  useEffect(() => {
    let active = true;
    listSaleDeposits(org, request.offset).then(result => {
      if (!active) return;
      setPage(current => {
        // Hồ sơ mới có thể đẩy cuối trang trước sang đầu trang sau.
        const entries = new Map(current.items.map(item => [item.id, item]));
        for (const item of result.items) entries.set(item.id, item);
        return { items: [...entries.values()], more: result.more, next: result.nextOffset ?? request.offset + result.items.length };
      });
      setState('ready');
    }).catch(error => {
      if (!active) return;
      const reason = denied(error);
      if (reason) deny(reason);
      else setState('error');
    });
    return () => { active = false; };
  }, [org, request, deny]);

  function load(offset: number) {
    if (!offset) {
      setSelected(undefined);
      setPage({ items: [], more: false, next: 0 });
    }
    setState('loading');
    setRequest({ offset });
  }

  return <div className="grid items-start gap-4 text-stone-900 md:grid-cols-[minmax(15rem,20rem)_minmax(0,1fr)]">
    <section className={`min-w-0 overflow-hidden rounded-xl border bg-white ${selected ? 'hidden md:block' : ''}`}>
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <h2 className="font-semibold">Hồ sơ đã gửi</h2>
        <Button type="button" variant="ghost" size="sm" disabled={state === 'loading'} onClick={() => load(0)}>Làm mới</Button>
      </div>
      <div className="divide-y md:max-h-[60dvh] md:overflow-auto">
        {page.items.map(entry => <button type="button" key={entry.id} aria-pressed={entry.id === selected?.id}
          onClick={() => setSelected(entry)}
          className="block min-h-16 w-full px-3 py-3 text-left text-sm hover:bg-stone-50 aria-pressed:bg-emerald-50 aria-pressed:text-emerald-900">
          <span className="block font-semibold [overflow-wrap:anywhere]">Phòng {entry.room} · {entry.building}</span>
          <time className="text-xs text-stone-600" dateTime={entry.createdAt}>{stamp(entry.createdAt)}</time>
        </button>)}
        {state === 'loading' && <p role="status" className="p-3 text-sm">Đang tải danh sách…</p>}
        {state === 'error' && <Retry message="Chưa tải được danh sách giấy cọc." retry={() => load(request.offset)} />}
        {state === 'ready' && !page.items.length && <p className="p-3 text-sm">Chưa có giấy cọc nào.</p>}
        {state === 'ready' && page.more && <Button type="button" className="w-full" variant="ghost"
          onClick={() => load(page.next)}>Xem thêm</Button>}
      </div>
    </section>
    {selected ? <article key={selected.id} className="min-w-0 rounded-xl border bg-white p-3 md:p-5">
      <div className="flex items-start justify-between gap-2 border-b pb-3">
        <div className="min-w-0">
          <h2 className="font-semibold [overflow-wrap:anywhere]">Phòng {selected.room} · {selected.building}</h2>
          <time className="text-xs text-stone-600" dateTime={selected.createdAt}>{stamp(selected.createdAt)}</time>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setSelected(undefined)}>Đóng</Button>
      </div>
      <DepositDetails org={org} entry={selected} deny={deny} />
    </article> : page.items.length > 0 && <p className="hidden rounded-xl border border-dashed p-8 text-center text-sm text-stone-600 md:block">
      Chọn một hồ sơ để kiểm tra giấy cọc và tài khoản nhận hoa hồng.
    </p>}
  </div>;
}

function CompanyInbox({ org }: { org: string }) {
  const [reason, setReason] = useState('');
  return reason ? <Retry message={reason} retry={() => setReason('')} /> : <Inbox org={org} deny={setReason} />;
}

export default function SaleDepositInbox() {
  const company = useOrganization();
  if (company.isLoading) return <p role="status">Đang tải công ty…</p>;
  if (company.isError) return <Retry message="Chưa tải được công ty." retry={() => void company.refetchOrganizations()} />;
  if (!company.selectedOrganizationId) return <p>Chọn công ty để xem giấy cọc.</p>;
  // Không chia sẻ cache giữa công ty hoặc giữa các hồ sơ có thông tin cá nhân.
  return <CompanyInbox key={company.selectedOrganizationId} org={company.selectedOrganizationId} />;
}
