// Kết quả một lượt gửi chữ khi máy chủ chưa xếp đủ nơi, hoặc không trả lời. Dùng cho «Gửi hàng loạt» và «Gửi cho người khác».
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { Pager } from './RecipientList';
import { pageOf, type SentBatch, type SentTo } from './recipients';
import Ic from './ui/Ic';
import { CloseButton, Layer, LayerTitle } from './ui/Layer';
import { PersonName } from './ui/bits';
import ZaloAvatar from './ZaloAvatar';

/** Một nơi nhận trong màn kết quả. */
export function SentRow({ to, children, onOpenChat }: { to: SentTo; children: ReactNode; onOpenChat?: (id: string) => void }) {
  return (
    <li className="chon-dong">
      <ZaloAvatar url={to.avatarUrl} initials={to.initials} tone={to.tone} size={40} fontSize={14} />
      <span className="gi"><PersonName name={to.name} tag={to.tag} /><span className="phu">{children}</span></span>
      {onOpenChat && (
        <button type="button" className="link" style={{ padding: '0 10px' }} aria-label={`Mở chat với ${to.name}`} onClick={() => onOpenChat(to.id)}>Mở chat</button>
      )}
    </li>
  );
}

function wording(queued: number | null, total: number) {
  if (queued === 0) {
    return {
      title: 'Chưa nơi nào được xếp hàng gửi',
      text: 'Tin chưa đi tới ai. Có thể bạn chưa được giao quyền gửi bằng nick này, hoặc cuộc chat không còn nữa.',
      heading: 'Những nơi chưa gửi', status: 'Chưa gửi',
    };
  }
  return {
    title: queued === null ? 'Chưa rõ tin đã đi hay chưa' : `Mới xếp được ${queued} trong ${total} nơi`,
    text: `${queued === null ? 'Không nhận được trả lời lúc gửi nên có thể vài nơi đã nhận tin.' : 'Chưa rõ nơi nào còn thiếu.'} Đừng gửi lại cả danh sách, khách sẽ nhận trùng tin.`,
    heading: 'Mở từng cuộc chat để xem', hint: 'Nơi nào chưa thấy tin thì nhắn riêng nơi đó.', status: 'Chưa rõ',
  };
}

interface Props {
  open: boolean;
  batch: SentBatch & { queued: number | null };
  /** Chỉ đóng màn: lượt gửi vẫn khoá, mở lại thấy đúng kết quả này. */
  onClose: () => void;
  /** Bấm «Tôi đã xem hết, đóng lại»: hết khoá, lần sau mở ra là lượt mới. */
  onDone: () => void;
  /** Máy chủ nói chắc chưa nơi nào được xếp hàng, nên làm lại ngay được. */
  onRestart: () => void;
  restart: string;
  onOpenChat?: (id: string) => void;
}

export default function SendResult({ open, batch, onClose, onDone, onRestart, restart, onOpenChat }: Props) {
  const phone = usePhoneViewport();
  const field = useId();
  const { queued, recipients, body, code } = batch;
  const { title, text, heading, hint, status } = wording(queued, recipients.length);
  const scroller = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const { last, current, visible } = pageOf(recipients, page);
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [current]);
  return (
    // Máy tính: chạm ra ngoài hay phím Esc không làm mất kết quả. Điện thoại không khoá, để nút quay lại của máy vẫn đóng được màn.
    <Layer open={open} onClose={onClose} locked={!phone} className={phone ? 'man' : 'tam'} backdrop={phone ? 'none' : 'dim'} style={phone ? undefined : { width: 560 }}>
      {phone
        ? <div className="tieude"><CloseButton onClose={onClose} /><LayerTitle asChild><h1>Kết quả gửi</h1></LayerTitle></div>
        : <div className="td"><LayerTitle className="t gi">Kết quả gửi</LayerTitle><CloseButton onClose={onClose} /></div>}
      <div ref={scroller} className={phone ? 'than cuon' : 'nd cuon'}>
        <div role="alert" className="canh vang dai" style={{ padding: 16, borderRadius: 20, fontSize: 14.5 }}>
          <Ic icon={TriangleAlert} />
          <span className="gi"><b style={{ display: 'block', marginBottom: 4, fontSize: 16.5 }}>{title}</b>{text}</span>
        </div>
        <div className="nhom-ten" style={{ marginTop: 20 }}>{heading}{hint && <small>{hint}</small>}</div>
        <ul className="khoi" style={{ padding: '0 6px 0 14px' }}>
          {visible.map(to => <SentRow key={to.id} to={to} onOpenChat={onOpenChat}>{to.nick ? `${status}, qua ${to.nick}` : status}</SentRow>)}
        </ul>
        <Pager page={current} last={last} onPage={setPage} />
        <label className="nhan" htmlFor={field} style={{ marginTop: 18 }}>Nội dung tin</label>
        <textarea id={field} className="truong cuon" rows={3} disabled value={body} />
        <p className="phu" style={{ marginTop: 10, fontSize: 12.5, overflowWrap: 'anywhere' }}>Mã lượt gửi trên máy này: {code}</p>
      </div>
      <div className={phone ? 'day-man' : 'cn'}>
        {queued === 0
          ? <button type="button" className="nut day" onClick={onRestart}>{restart}</button>
          : <button type="button" className="nut day" onClick={onDone}>Tôi đã xem hết, đóng lại</button>}
      </div>
    </Layer>
  );
}
