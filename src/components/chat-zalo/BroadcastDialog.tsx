// Gửi hàng loạt: chọn nơi nhận, soạn tin, xem lại rồi mới gửi. Điện thoại là hai màn nối nhau, máy tính là một hộp hai cột.
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Building2, Check, ChevronRight, Loader2, TriangleAlert, X } from 'lucide-react';
import clsx from 'clsx';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { focusFirstError } from '@/lib/formErrors';
import { typedPhone } from '@/lib/vnPhone';
import { contactMatches, conversationHasLabel, isTenantConversation } from './conversationState';
import LabelFilter from './LabelFilter';
import RecipientList, { Pager } from './RecipientList';
import {
  addPlaces, buildingName, countPlaces, dropPlaces, nickNames, pageOf, placeOf, reachable, sentTo, togglePlace, type Places, type SentBatch,
} from './recipients';
import SendResult from './SendResult';
import type { ZaloAccount, ZaloConversation, ZaloLabel } from './types';
import Ic from './ui/Ic';
import { ChatMenu, ChatScreen, CloseButton, Layer, LayerTitle, MenuRow } from './ui/Layer';
import { Chip, RoomTag, SearchBox, Tick } from './ui/bits';
import { menuUnder, type MenuAt } from './ui/menuAt';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  conversations: ZaloConversation[];
  labels: ZaloLabel[];
  accounts?: ZaloAccount[];
  sending?: boolean;
  onSend: (ids: string[], body: string) => Promise<number>;
  /** Mẫu tin đang dùng, để bấm là có sẵn nội dung. Bỏ trống thì không có hàng «Dùng mẫu tin». */
  templates?: { id: string; title: string; body: string }[];
  /** Mở một cuộc chat từ màn kết quả. Bỏ trống thì không có nút «Mở chat». */
  onOpenChat?: (id: string) => void;
  /** Danh sách tải chưa đủ thì câu báo cũng phải hiện ở đây, kẻo gửi cả toà mà sót người. */
  notice?: ReactNode;
}

type Filter = { by: 'all' | 'tenant' | 'sale' | 'chosen' } | { by: 'building'; building: string } | { by: 'label'; label: string };

const TITLE = 'Gửi hàng loạt';
/** Nhiều hơn số này thì «Xem» chỉ hiện bấy nhiêu người; xem đủ ở danh sách đã chọn, có ô tìm và lật trang. */
const PREVIEW = 30;
/** Số mẫu tin hiện sẵn, còn lại nằm sau nút «Xem thêm». */
const FIRST_TEMPLATES = 5;

// Đặt kết quả ngoài form để đóng/mở hộp hoặc đổi nick không làm mất cảnh báo gửi trùng.
export default function BroadcastDialog(props: Props) {
  const { open, onOpenChange, onSend, accounts, sending, onOpenChat } = props;
  const [batch, setBatch] = useState<SentBatch | null>(null);
  const submitting = useRef(false);
  const close = () => onOpenChange(false);
  const startOver = () => setBatch(null);
  const submit = async (request: SentBatch) => {
    if (submitting.current || batch || sending) return;
    submitting.current = true;
    setBatch(request);
    try {
      const queued = await onSend(request.recipients.map(to => to.id), request.body);
      if (queued === request.recipients.length) {
        close();
        setBatch(null);
      } else {
        setBatch({ ...request, queued });
      }
    } catch {
      setBatch({ ...request, queued: null });
    } finally {
      submitting.current = false;
    }
  };

  if (batch && batch.queued !== undefined) {
    return (
      <SendResult
        open={open} batch={{ ...batch, queued: batch.queued }} onClose={close}
        // Đóng bằng dấu X thì đợt vẫn khoá, mở lại vẫn thấy kết quả. Nói là đã xem hết mới được soạn đợt mới, và bắt đầu từ trang trắng.
        onDone={() => { startOver(); close(); }} onRestart={startOver} restart="Soạn lại từ đầu" onOpenChat={onOpenChat && (id => { close(); onOpenChat(id); })}
      />
    );
  }
  // Đang xếp hàng thì che hẳn phần soạn để không gửi chồng, kể cả khi đóng hộp rồi mở lại giữa chừng.
  if (batch || sending) {
    return (
      <ChatScreen open={open} onClose={close} title={TITLE} backLabel="Về danh sách">
        <p role="status" style={{ display: 'flex', gap: 10, padding: '12px 0' }}>
          <Ic icon={Loader2} size="sm" className="xoay" />
          <span>{batch ? `Đang xếp hàng gửi tới ${batch.recipients.length} nơi.` : 'Đang xếp hàng đợt gửi trước của bạn. Xong rồi mới soạn được đợt mới.'}</span>
        </p>
      </ChatScreen>
    );
  }
  return open ? (
    <Composer
      key={accounts?.map(a => JSON.stringify([a.id, a.zaloUid ?? null])).sort().join(',')}
      {...props} submit={submit}
    />
  ) : null;
}

function Composer({ conversations, accounts, labels, templates, notice, onOpenChange, submit }: Props & { submit: (batch: SentBatch) => void }) {
  const phone = usePhoneViewport();
  const { plate } = useChatPlates();
  const field = useId();
  const listBox = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Places>(() => new Map());
  const [filter, setFilter] = useState<Filter>({ by: 'all' });
  const [buildingAt, setBuildingAt] = useState<MenuAt | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [writing, setWriting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [allTemplates, setAllTemplates] = useState(false);
  const [message, setMessage] = useState('');
  const [checked, setChecked] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const total = selected.size;
  const close = () => onOpenChange(false);

  const { rows, lost } = useMemo(() => reachable(conversations, accounts), [conversations, accounts]);
  const byId = useMemo(() => new Map(rows.map(c => [c.id, c])), [rows]);
  // Toà ghi trên thẻ, để người dùng thấy ai mang chữ «32PVC» thì đúng người đó nằm trong toà 32PVC.
  const buildings = useMemo(() => new Map(rows.map(c => [c.id, plate(c).tag?.building])), [rows, plate]);
  const nicks = useMemo(() => nickNames(labels, accounts), [accounts, labels]);
  const chosen = useMemo(() => [...selected.values()].map(c => byId.get(c.id) ?? c), [selected, byId]);
  const stale = [...selected.values()].filter(c => !byId.has(c.id) || c.accountId !== byId.get(c.id)?.accountId);
  const source = filter.by === 'chosen' ? chosen : rows;
  const filtered = useMemo(() => {
    const matches = contactMatches(typedPhone(search));
    return source.filter(c => {
      if (filter.by === 'tenant' && !isTenantConversation(c)) return false;
      if (filter.by === 'sale' && !(c.isGroup && c.isSalePartner)) return false;
      if (filter.by === 'building' && buildings.get(c.id) !== filter.building) return false;
      if (filter.by === 'label' && !conversationHasLabel(c, filter.label)) return false;
      if (!search.trim()) return true;
      const { name, tag } = plate(c);
      return matches(c, [c.id, nicks.get(c.accountId ?? ''), name, tag?.text].join(' '));
    });
  }, [source, filter, search, buildings, nicks, plate]);
  const { last, current, visible } = useMemo(() => pageOf(filtered, page), [filtered, page]);
  const places = useMemo(() => countPlaces(filtered), [filtered]);
  const outside = total - visible.filter(c => selected.get(placeOf(c))?.id === c.id).length;
  const allOn = filtered.length > 0 && filtered.every(c => selected.has(placeOf(c)));
  // Đang tìm trong nơi đã chọn thì chỉ thấy một phần người nhận, nên chưa thể coi là đã xem lại hết.
  const partial = filter.by === 'chosen' && !!search.trim();
  const ready = checked && total > 0 && !!message.trim() && !stale.length && !partial;

  useLayoutEffect(() => { if (listBox.current) listBox.current.scrollTop = 0; }, [filter, search, current]);

  const choose = useCallback((next: Places) => {
    setSelected(next);
    setChecked(false);
    setErrors({});
    if (!next.size) setFilter(now => (now.by === 'chosen' ? { by: 'all' } : now));
  }, []);
  const toggle = useCallback((c: ZaloConversation) => choose(togglePlace(selected, c)), [selected, choose]);
  const add = (some: ZaloConversation[]) => choose(addPlaces(selected, some));
  const drop = (some: ZaloConversation[]) => choose(dropPlaces(selected, some));
  const show = (next: Filter) => { setFilter(next); setSearch(''); setPage(0); };
  const backToPick = () => { setWriting(false); setChecked(false); };
  const write = (value: string) => {
    setMessage(value);
    setChecked(false);
    setErrors({});
  };
  /** Ô còn trống hoặc đang là đúng một mẫu thì thay bằng mẫu mới. Đã viết thêm gì thì nối xuống dưới, không đè mất chữ. */
  const fillIn = (body: string) => {
    const now = message.trim();
    write(!now || templates?.some(template => template.body.trim() === now) ? body : `${message.trimEnd()}\n${body}`);
  };
  const confirm = () => {
    if (checked) return setChecked(false);
    const missing: Record<string, string> = {};
    if (!total) missing.conversations = 'Chọn ít nhất một nơi nhận.';
    if (!message.trim()) missing.message = 'Viết nội dung tin trước đã.';
    setErrors(missing);
    if (Object.keys(missing).length) void focusFirstError(missing, { order: ['conversations', 'message'] });
    else setChecked(true);
  };
  const send = () => {
    if (!ready) return;
    submit({
      code: crypto.randomUUID(),
      body: message.trim(),
      recipients: chosen.map(c => sentTo(c, plate(c), nicks.get(c.accountId ?? ''))),
    });
  };

  const byBuilding = new Map<string, Set<string>>();
  for (const c of rows) {
    const building = buildings.get(c.id);
    if (building) byBuilding.set(building, (byBuilding.get(building) ?? new Set<string>()).add(placeOf(c)));
  }
  const byNick = new Map<string, number>();
  for (const { accountId } of chosen) byNick.set(accountId ?? '', (byNick.get(accountId ?? '') ?? 0) + 1);

  const searchBox = (
    <SearchBox
      value={search} onChange={value => { setSearch(value); setPage(0); }}
      label={filter.by === 'chosen' ? 'Tìm trong nơi đã chọn' : 'Tìm người nhận'}
      placeholder={filter.by === 'chosen' ? 'Tìm trong nơi đã chọn' : 'Tên, số phòng, toà'}
      style={phone ? { margin: '4px 16px 0' } : undefined}
    />
  );
  const filters = (
    <div className="locs cuon" role="group" aria-label="Lọc người nhận" style={phone ? undefined : { padding: '6px 18px' }}>
      <Chip on={filter.by === 'all'} onClick={() => show({ by: 'all' })}>Tất cả</Chip>
      <Chip on={filter.by === 'building'} menu onClick={event => setBuildingAt(menuUnder(event.currentTarget))}>
        {filter.by === 'building' ? buildingName(filter.building) : 'Theo toà'}
      </Chip>
      <Chip on={filter.by === 'tenant'} onClick={() => show({ by: 'tenant' })}>Khách trọ</Chip>
      <Chip on={filter.by === 'sale'} onClick={() => show({ by: 'sale' })}>Nhóm sale</Chip>
      <LabelFilter
        labels={labels} selectedLabel={filter.by === 'label' ? filter.label : null}
        onSelect={label => show(label ? { by: 'label', label } : { by: 'all' })}
      />
      {total > 0 && <Chip on={filter.by === 'chosen'} onClick={() => show({ by: 'chosen' })}>Đã chọn {total}</Chip>}
      <ChatMenu open={!!buildingAt} at={buildingAt} onClose={() => setBuildingAt(null)} label="Chọn toà">
        <p className="phu loi-menu">{byBuilding.size ? 'Chỉ tính những người có thẻ ghi số phòng hoặc tên toà.' : 'Chưa có cuộc chat nào ghi số phòng hay toà.'}</p>
        {[...byBuilding].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0], 'vi', { numeric: true })).map(([building, { size }]) => (
          <MenuRow
            key={building} icon={filter.by === 'building' && filter.building === building ? Check : Building2}
            label={buildingName(building)} hint={`${size} nơi`} onSelect={() => show({ by: 'building', building })}
          />
        ))}
      </ChatMenu>
    </div>
  );
  const list = (
    <>
      <div ref={listBox} className={clsx('gui-ds cuon', phone && 'ds')} role="group" aria-label="Nơi nhận" data-field-name="conversations" tabIndex={-1}>
        {filter.by !== 'chosen' && <>{notice}{lost && <p className="phu gui-mat">{lost}</p>}</>}
        {(filtered.length > 0 || outside > 0) && (
          <div className="gui-dau">
            <span className="phu" aria-live="polite">{outside > 0 ? `${outside} nơi đã chọn ngoài danh sách này` : ''}</span>
            {allOn && <button type="button" className="link" onClick={() => drop(filtered)}>Bỏ chọn cả {places}</button>}
            {!allOn && last > 0 && <button type="button" className="link" onClick={() => add(visible)}>Chọn {countPlaces(visible)} đang hiện</button>}
            {!allOn && filtered.length > 0 && <button type="button" className="link" onClick={() => add(filtered)}>Chọn cả {places}</button>}
          </div>
        )}
        <RecipientList rows={visible} chosen={selected} labels={labels} onToggle={toggle} avatar={phone ? 40 : 36} />
        {!filtered.length && <p className="phu gui-trong">Không có ai trong phần lọc này.</p>}
      </div>
      <Pager page={current} last={last} onPage={setPage} />
    </>
  );

  const compose = (
    <>
      {stale.length > 0 && (
        <div role="alert" className="canh vang" style={{ marginBottom: 14 }}>
          <Ic icon={TriangleAlert} size="sm" /><span className="gi">{stale.length} nơi đã chọn không còn nhắn được nữa.</span>
          <button type="button" className="link" onClick={() => drop(stale)}>Bỏ {stale.length} nơi này</button>
        </div>
      )}
      <div className="khoi" style={{ padding: '14px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <b style={{ flex: 1, fontSize: 16 }} aria-live="polite">{total ? `Gửi tới ${total} nơi` : 'Chưa chọn ai'}</b>
          {total > 0 && <button type="button" className="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Thu gọn' : 'Xem'}</button>}
        </div>
        {total > 0 && !expanded && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
            {chosen.slice(0, 5).map(c => <ZaloAvatar key={c.id} url={c.avatarUrl} initials={c.initials} tone={c.tone} size={36} fontSize={13} />)}
            {total > 5 && <b className="phu">+{total - 5}</b>}
          </div>
        )}
        {total > 0 && expanded && (
          <div className="tu" style={{ marginTop: 6 }}>
            {chosen.slice(0, PREVIEW).map(c => {
              const { name, tag } = plate(c);
              return (
                <span key={c.id} style={{ gap: 6, maxWidth: '100%', paddingLeft: 6 }}>
                  <ZaloAvatar url={c.avatarUrl} initials={c.initials} tone={c.tone} size={28} fontSize={11} /><span className="cat">{name}</span><RoomTag tag={tag} />
                  <button type="button" className="nb" aria-label={`Bỏ ${name}`} onClick={() => drop([c])}><Ic icon={X} size="xs" /></button>
                </span>
              );
            })}
            {total > PREVIEW && <button type="button" className="link" onClick={() => { backToPick(); show({ by: 'chosen' }); }}>Xem đủ {total} nơi</button>}
          </div>
        )}
        {total > 0 && (
          <div style={{ marginTop: 10, fontSize: 14, color: 'var(--vua)' }}>
            {[...byNick].map(([id, count]) => <div key={id}>Gửi bằng nick <b>{nicks.get(id) ?? 'chưa rõ tên'}</b>, {count} nơi</div>)}
          </div>
        )}
      </div>
      {errors.conversations && <p role="alert" className="gui-loi">{errors.conversations}</p>}
      <label className="nhan" htmlFor={field} style={{ marginTop: 18, fontSize: 15.5 }}>Nội dung tin</label>
      <textarea
        id={field} name="message" className="truong cuon" rows={5} value={message} aria-invalid={!!errors.message}
        placeholder="Viết tin gửi cho mọi người đã chọn" onChange={event => write(event.target.value)}
      />
      {errors.message && <p role="alert" className="gui-loi">{errors.message}</p>}
      {chosen.some(c => c.isGroup) && <p className="phu" style={{ marginTop: 6, fontSize: 13.5 }}>Gõ @all để nhắc cả nhóm.</p>}
      {!!templates?.length && (
        <>
          <div className="nhan" style={{ marginTop: 16 }}>Dùng mẫu tin</div>
          <div className="bien" style={{ marginTop: 0 }}>
            {(allTemplates ? templates : templates.slice(0, FIRST_TEMPLATES)).map(template => (
              <button key={template.id} type="button" onClick={() => fillIn(template.body)}>
                <span style={{ borderStyle: 'solid', borderColor: 'var(--vien)' }}>{template.title}</span>
              </button>
            ))}
          </div>
          {!allTemplates && templates.length > FIRST_TEMPLATES && (
            <button type="button" className="link" onClick={() => setAllTemplates(true)}>Xem thêm {templates.length - FIRST_TEMPLATES} mẫu</button>
          )}
        </>
      )}
    </>
  );
  const finish = (
    <>
      {partial ? (
        <button type="button" className="link" style={{ marginBottom: 10 }} onClick={() => setSearch('')}>Xoá chữ tìm để xem lại đủ {total} nơi</button>
      ) : (
        <button type="button" role="checkbox" aria-checked={checked} className="gui-tick" disabled={!!stale.length} onClick={confirm}>
          <Tick on={checked} /><span style={{ flex: 1 }}>Tôi đã xem lại nội dung và {total} nơi nhận</span>
        </button>
      )}
      <button type="button" className="nut day" disabled={!ready} onClick={send}>Gửi tới {total} nơi</button>
    </>
  );

  if (phone) {
    const [first] = chosen;
    return (
      <>
        <ChatScreen
          open onClose={close} title={TITLE} subtitle="Bước 1: chọn người nhận" backLabel="Về danh sách" bare top={<>{searchBox}{filters}</>}
          footer={
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                type="button" disabled={!total} style={{ flex: 1, minWidth: 0, minHeight: 44 }} title={total ? 'Xem lại những nơi đã chọn' : undefined}
                onClick={() => show({ by: filter.by === 'chosen' ? 'all' : 'chosen' })}
              >
                <b style={{ display: 'block', fontSize: 16 }}>{total ? `Đã chọn ${total} nơi` : 'Chưa chọn ai'}</b>
                <span className="phu cat" style={{ display: 'block', fontSize: 13 }}>
                  {first ? `${plate(first).name}${total > 1 ? ` và ${total - 1} nơi nữa` : ''}` : 'Bấm vào từng dòng'}
                </span>
              </button>
              <button type="button" className="nut" disabled={!total} onClick={() => { if (partial) setSearch(''); setWriting(true); }}>
                Soạn tin<Ic icon={ChevronRight} size="sm" />
              </button>
            </div>
          }
        >
          {list}
        </ChatScreen>
        <ChatScreen open={writing} onClose={backToPick} title={TITLE} subtitle="Bước 2: soạn tin" backLabel="Về chọn người nhận" footer={finish}>
          {compose}
        </ChatScreen>
      </>
    );
  }
  return (
    // Đã chọn người hay viết chữ rồi thì chạm ra ngoài hoặc phím Esc không làm mất bài; muốn bỏ thì bấm dấu X.
    <Layer open onClose={close} className="tam hop-lon" locked={total > 0 || !!message.trim()}>
      <div className="td"><LayerTitle className="t gi">{TITLE}</LayerTitle><CloseButton onClose={close} /></div>
      <div className="cot2">
        <div className="trai">
          <div style={{ flex: 'none', padding: '14px 18px 0' }}>{searchBox}</div>
          {filters}
          {list}
        </div>
        <div className="phai">
          <div className="cu-n cuon">{compose}</div>
          <div className="chan-n" style={{ display: 'block' }}>{finish}</div>
        </div>
      </div>
    </Layer>
  );
}
