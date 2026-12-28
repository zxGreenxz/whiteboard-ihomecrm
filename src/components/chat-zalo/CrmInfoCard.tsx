import { Link } from 'react-router-dom';
import { useZaloCrmSummary, type ZaloCrmSummary } from '@/hooks/chat-zalo/useZaloCrmProfile';
import { formatISODateVN } from '@/lib/vnDate';
import { contractStay, STAY_TEXT } from './contractStay';
import { hasCrmLink } from './conversationState';
import { ReadError, Waiting } from './infoCards';
import type { ZaloConversation } from './types';

interface Props {
  conv: ZaloConversation;
  onLinkCrm?: (c: ZaloConversation) => void;
  /** Không có quyền xem hợp đồng thì đường dẫn sẽ bị đẩy về trang chủ, nên không hiện nút. */
  canOpenContract?: boolean;
}

const CUSTOMER_STATUS: Record<string, string> = { RENTING: STAY_TEXT.here, MOVED_OUT: STAY_TEXT.left, WALK_IN: STAY_TEXT.none };
const money = new Intl.NumberFormat('vi-VN');
const lastDigits = (phone: string) => phone.replace(/\D/g, '').slice(-9);

function roomText(room: NonNullable<ZaloCrmSummary['room']>): string {
  const { name, code, floor, building_name: building } = room;
  return [
    name || code, floor != null && `tầng ${floor}`, building && (/^(toà|tòa|nhà)\s/i.test(building) ? building : `toà ${building}`),
  ].filter(Boolean).join(', ');
}

/** Hồ sơ khách và hợp đồng đang gắn với cuộc chat, đọc thẳng từ CRM. Chưa gắn thì mời gắn. */
export default function CrmInfoCard({ conv, onLinkCrm, canOpenContract = true }: Props) {
  const linked = hasCrmLink(conv);
  const { data, isError, error, refetch } = useZaloCrmSummary(conv.id, linked);
  const retry = () => { void refetch(); };

  if (!linked) {
    return (
      <div className="khoi hd" style={{ borderColor: 'var(--camvien)', background: 'var(--camnhat)', color: 'var(--camdam)' }}>
        <b style={{ fontSize: 16 }}>Chưa có hồ sơ khách</b>
        {onLinkCrm && <>
          <p style={{ margin: '4px 0 14px' }}>Gắn hồ sơ để thấy phòng và hợp đồng ngay trong cuộc chat.</p>
          <button type="button" className="nut day" onClick={() => onLinkCrm(conv)}>Gắn hồ sơ</button>
        </>}
      </div>
    );
  }
  if (data === undefined) {
    return isError ? <ReadError what="hồ sơ khách" error={error} onRetry={retry} style={{ marginBottom: 14 }} />
      : <Waiting label="hồ sơ khách" onRetry={retry}><CardSkeleton /></Waiting>;
  }

  const { customer, contract, room } = data ?? {};
  const stay = contract && contractStay(contract);
  const pill = stay ? stay.label : customer?.status && CUSTOMER_STATUS[customer.status];
  const live = stay?.live ?? customer?.status === 'RENTING';
  const place = room && roomText(room);
  const otherPhone = customer?.phone && conv.phone && lastDigits(customer.phone) !== lastDigits(conv.phone) ? customer.phone : null;
  return (
    <>
      {isError && <ReadError stale what="hồ sơ khách" error={error} onRetry={retry} style={{ marginBottom: 10 }} />}
      <div className="khoi hd">
        <div className="dau-hd"><b>{contract ? 'Hợp đồng' : 'Hồ sơ khách'}</b>{pill && <span className="nhan-tt" style={live ? undefined : { background: 'var(--ke2)', color: 'var(--vua)' }}>{pill}</span>}</div>
        {contract?.start_date && contract.end_date && stay && <>
          <div className="moc-hd">
            <span className="so">{formatISODateVN(contract.start_date)}</span>
            {stay.middle && <b style={stay.late ? { color: 'var(--do)' } : undefined}>{stay.middle}</b>}
            <span className="so">{formatISODateVN(contract.end_date)}</span>
          </div>
          <div className="thanh-hd" aria-hidden="true"><i style={{ width: `${stay.percent}%` }} /></div>
        </>}
        <dl>
          {customer && <><dt>{contract ? 'Người thuê' : 'Họ tên'}</dt><dd>{customer.full_name}</dd></>}
          {customer?.customer_type === 'ORGANIZATION' && <><dt>Loại khách</dt><dd>Công ty</dd></>}
          {otherPhone && <><dt>Số trong hồ sơ</dt><dd className="so">{otherPhone}</dd></>}
          {place && <><dt>Phòng</dt><dd>{place}</dd></>}
          {stay?.moveIn && <><dt>Nhận phòng</dt><dd className="so">{stay.moveIn}</dd></>}
          {contract?.rent_price != null && <><dt>Giá thuê</dt><dd>{money.format(contract.rent_price)} đ/tháng</dd></>}
          {contract?.contract_number && <><dt>Số hợp đồng</dt><dd className="so">{contract.contract_number}</dd></>}
        </dl>
        {contract ? canOpenContract && <Link className="nut v2 day" to={`/contracts/${contract.id}`}>Mở hợp đồng</Link>
          : <p className="phu">{customer || room ? 'Chưa thấy hợp đồng đang ở, hoặc bạn chưa được xem toà đó.' : 'Hồ sơ đang gắn chưa có thông tin để xem.'}</p>}
      </div>
    </>
  );
}

const CardSkeleton = () => (
  <div className="khoi hd">
    <span className="xam" style={{ width: '40%' }} />
    <span className="xam" style={{ width: '100%', height: 8, margin: '20px 0 22px' }} />
    {[72, 58, 66, 80].map(width => <span key={width} className="xam" style={{ width: `${width}%`, marginTop: 12 }} />)}
  </div>
);
