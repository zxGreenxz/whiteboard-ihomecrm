import { useRef, useState } from 'react';
import { TriangleAlert, Unlink } from 'lucide-react';
import { RefreshBar } from '@/components/loading/LoadingState';
import {
  CUSTOMER_HITS, useLinkConversation, useSearchCustomers, useUnlinkConversation, useZaloCrmSummary, type CustomerHit,
} from '@/hooks/chat-zalo/useZaloCrmProfile';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useZaloOrgId } from '@/hooks/useZaloChat';
import { spacedPhone } from '@/lib/vnPhone';
import { isZaloActionUnconfirmed, zaloActionErrorMessage } from '@/lib/zaloActionFeedback';
import { STAY_TEXT } from './contractStay';
import { hasCustomerFile } from './conversationState';
import { ReadError, Waiting } from './infoCards';
import { placeTag } from './roomTag';
import type { ZaloConversation } from './types';
import { PersonName, SearchBox } from './ui/bits';
import Ic from './ui/Ic';
import { ChatScreen, ConfirmSheet } from './ui/Layer';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  conv: ZaloConversation | null;
}

/** Gắn, đổi hoặc tháo hồ sơ khách của một cuộc chat. */
export default function LinkCustomerDialog({ open, onOpenChange, conv }: Props) {
  const phone = usePhoneViewport();
  const { plate } = useChatPlates();
  const input = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  // Lần gắn hay tháo chưa rõ kết quả phải còn khoá khi đóng rồi mở lại, nên giữ ở đây theo từng cuộc chat.
  const [failures, setFailures] = useState<Record<string, unknown>>({});
  const link = useLinkConversation();
  const unlink = useUnlinkConversation();
  if (!conv) return null;

  const { id } = conv;
  const { name } = plate(conv);
  const linked = hasCustomerFile(conv);
  const failure = failures[id];
  const locked = link.isPending || unlink.isPending || isZaloActionUnconfirmed(failure);
  const close = () => { setAsking(false); onOpenChange(false); };
  const report = (error: unknown) => setFailures(previous => ({ ...previous, [id]: error }));
  const after = { onSuccess: close, onError: (error: unknown) => { setAsking(false); report(error); } };

  return (
    <ChatScreen
      open={open} onClose={close} title={linked ? 'Đổi hoặc tháo hồ sơ' : 'Gắn hồ sơ'} backLabel="Về cuộc chat" width={540}
      initialFocus={phone ? undefined : input}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 13, padding: phone ? '4px 0 14px' : '2px 0 14px' }}>
        <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={phone ? 48 : 40} fontSize={phone ? 16 : 14} />
        <span style={{ minWidth: 0 }}>
          <b style={{ display: 'block', fontSize: phone ? 17 : 15.5 }}>{name}</b>
          <span className="phu" style={{ display: 'block', fontSize: phone ? 14 : 13 }}>{spacedPhone(conv.phone) || 'Zalo không cho thấy số điện thoại'}</span>
        </span>
      </div>
      {failure != null && (
        <div role="alert" className="canh dai" style={{ marginBottom: 14 }}>
          <Ic icon={TriangleAlert} size="sm" /><span className="gi">{zaloActionErrorMessage(failure, 'thay đổi liên kết hồ sơ khách hàng')}</span>
        </div>
      )}
      {linked && (
        <div className="khoi" style={{ overflow: 'hidden' }}>
          <div className="dong">
            <span className="gi"><small>Đang gắn với</small><LinkedName conv={conv} /></span>
            <button type="button" className="link do" disabled={locked} onClick={() => setAsking(true)}><Ic icon={Unlink} size="sm" />Tháo</button>
          </div>
        </div>
      )}
      <CustomerSearch
        key={id} suggest={linked ? '' : conv.phone} inputRef={input} locked={locked} sendingId={link.isPending ? link.variables?.customerId : undefined}
        style={{ marginTop: phone ? 16 : 14 }}
        onPick={customerId => { report(null); link.mutate({ conversationId: id, customerId }, after); }}
      />
      <ConfirmSheet
        open={asking} title="Tháo hồ sơ khỏi cuộc chat?" body="Cuộc chat sẽ không còn thấy phòng và hợp đồng. Hồ sơ khách trong CRM vẫn còn nguyên."
        confirm={unlink.isPending ? 'Đang tháo' : 'Tháo hồ sơ'} busy={unlink.isPending} onClose={() => setAsking(false)}
        onConfirm={() => { report(null); unlink.mutate({ conversationId: id }, after); }}
      />
    </ChatScreen>
  );
}

/** Tên và phòng của khách trong hồ sơ đang gắn, có thể khác tên và thẻ trên Zalo. */
function LinkedName({ conv }: { conv: ZaloConversation }) {
  const { data, isError } = useZaloCrmSummary(conv);
  if (data === undefined && !isError) return <span className="xam" style={{ width: 140, margin: '4px 0' }} />;
  return <PersonName name={data?.customer?.full_name ?? 'Hồ sơ chưa xem được tên'} tag={data?.stay && placeTag(data.stay)} />;
}

interface SearchProps {
  /** Số điện thoại Zalo của người này: chưa gõ gì thì gợi ý khách trùng số. */
  suggest?: string;
  inputRef: React.RefObject<HTMLInputElement>;
  locked: boolean;
  sendingId?: string;
  style?: React.CSSProperties;
  onPick: (customerId: string) => void;
}

function CustomerSearch({ suggest = '', inputRef, locked, sendingId, style, onPick }: SearchProps) {
  const orgId = useZaloOrgId();
  const [term, setTerm] = useState('');
  const typed = term.trim().length >= 2;
  const suggested = !typed && suggest.replace(/\D/g, '').length >= 9 ? suggest : '';
  const { data, isError, isFetching, error, refetch } = useSearchCustomers(typed ? term : suggested, orgId);
  const retry = () => { void refetch(); };
  const found = typed || suggested ? data ?? [] : [];
  const hits = found.slice(0, CUSTOMER_HITS);
  const sameName = (hit: CustomerHit) => hits.some(other => other.id !== hit.id && other.full_name.trim().toLowerCase() === hit.full_name.trim().toLowerCase());

  return (
    <div style={style}>
      <div className="nhan">Người này là khách nào?</div>
      <SearchBox
        value={term} onChange={setTerm} inputRef={inputRef} label="Tìm khách theo tên, số điện thoại, số phòng" placeholder="Tên, số điện thoại, số phòng"
      />
      {isError && <ReadError stale={!!data} what="kết quả tìm khách" error={error} onRetry={retry} style={{ marginTop: 12 }} />}
      {typed && data === undefined && !isError && <Waiting label="kết quả tìm khách" onRetry={retry}><HitSkeleton /></Waiting>}
      {typed && data && !hits.length && !isFetching && <p className="phu" role="status" style={{ padding: '18px 4px' }}>Không thấy khách nào. Thử gõ số điện thoại hoặc số phòng.</p>}
      {!typed && !hits.length && !isError && <p className="phu" style={{ padding: '18px 4px' }}>Gõ từ 2 chữ để tìm khách trong CRM.</p>}
      {!!hits.length && (
        <div style={{ position: 'relative', marginTop: 8 }}>
          <RefreshBar active={isFetching} label="Đang tìm khách" />
          {suggested && <p className="phu" style={{ padding: '8px 0 6px' }}>Khách có cùng số điện thoại này:</p>}
          {hits.map(hit => {
            const code = sameName(hit) ? `Mã ${hit.id.slice(-8)}` : '';
            const tag = placeTag(hit);
            return (
              <div key={hit.id} className="chon-dong">
                <span className="gi">
                  <PersonName name={hit.full_name} tag={tag} />
                  <span className="phu">{[spacedPhone(hit.phone) || 'Chưa có số', hit.stay && STAY_TEXT[hit.stay]].filter(Boolean).join(', ')}{code && <>, <span title={hit.id}>{code}</span></>}</span>
                </span>
                <button
                  type="button" className="nut v2" style={{ minHeight: 44, padding: '0 18px' }} disabled={locked}
                  aria-label={['Gắn hồ sơ ' + hit.full_name, tag?.text, code].filter(Boolean).join(', ')} onClick={() => onPick(hit.id)}
                >{sendingId === hit.id ? 'Đang gắn' : 'Gắn'}</button>
              </div>
            );
          })}
          {found.length > hits.length && <p className="phu" style={{ padding: '12px 4px' }}>Còn khách khác khớp chữ này. Gõ thêm số phòng, mã toà hoặc tên để thấy đúng người.</p>}
        </div>
      )}
    </div>
  );
}

const HitSkeleton = () => <>{[46, 60, 38].map(width => (
  <div key={width} className="chon-dong"><span className="gi"><span className="xam" style={{ width: `${width}%` }} /><span className="xam" style={{ width: `${width + 18}%`, marginTop: 8 }} /></span></div>
))}</>;
