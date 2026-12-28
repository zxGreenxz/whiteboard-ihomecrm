// Quản lý mẫu tin dùng chung của cả công ty; trang chỉ mở hộp này cho người có quyền quản lý mẫu tin.
// Điện thoại: danh sách là một màn, sửa là màn chồng lên. Máy tính: một hộp hai cột.
import { useId, useState } from 'react';
import { ChevronRight, Loader2, Plus, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import { useSlowFlag } from '@/components/loading/LoadingState';
import { useDeleteTemplate, useSaveTemplate, useZaloTemplatesAdmin, type ZaloTemplateFull } from '@/hooks/chat-zalo/useZaloTemplatesAdmin';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { friendlyError } from '@/lib/friendlyError';
import Ic from './ui/Ic';
import { ChatScreen, ConfirmSheet } from './ui/Layer';
import { Knob } from './ui/bits';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

interface Draft { title: string; body: string; color: string; isActive: boolean }

const DEFAULT_COLOR = '#1f7a52';
const COLORS = [[DEFAULT_COLOR, 'Xanh lá'], ['#2f5f86', 'Xanh dương'], ['#7a4a86', 'Tím'], ['#b45309', 'Cam'], ['#b42318', 'Đỏ'], ['#6b6559', 'Xám']] as const;
const EMPTY: Draft = { title: '', body: '', color: DEFAULT_COLOR, isActive: true };
const draftOf = (template: ZaloTemplateFull | null): Draft => template
  ? { title: template.title, body: template.body, color: template.color || DEFAULT_COLOR, isActive: template.isActive } : EMPTY;

export default function TemplateManagerDialog({ open, onOpenChange }: Props) {
  const phone = usePhoneViewport();
  const field = useId();
  const query = useZaloTemplatesAdmin(open);
  const save = useSaveTemplate();
  const remove = useDeleteTemplate();
  const [editing, setEditing] = useState<{ template: ZaloTemplateFull | null; draft: Draft } | null>(null);
  const [saveError, setSaveError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  /** Việc đang chờ trả lời câu «Chưa lưu thay đổi»: đóng hộp, về danh sách hoặc mở mẫu khác. */
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const templates = query.data ?? [];
  const waiting = !query.data && !query.isError;
  const slow = useSlowFlag(open && waiting);
  const saving = save.isPending;
  const template = editing?.template ?? null, draft = editing?.draft ?? EMPTY;
  const dirty = !!editing && JSON.stringify(draft) !== JSON.stringify(draftOf(template));
  const complete = !!draft.title.trim() && !!draft.body.trim();
  const usualColor = COLORS.some(([color]) => color === draft.color.toLowerCase());

  const leave = (go: () => void) => { if (dirty) setLeaving({ go }); else go(); };
  const edit = (next: ZaloTemplateFull | null) => leave(() => { setSaveError(''); setEditing({ template: next, draft: draftOf(next) }); });
  const backToList = () => leave(() => setEditing(null));
  // Đang lưu dở mà đóng hộp thì giữ nguyên bài: lưu hỏng, mở lại vẫn còn chữ và lý do.
  const close = () => { if (saving) onOpenChange(false); else leave(() => { setEditing(null); onOpenChange(false); }); };
  const change = (part: Partial<Draft>) => { if (editing && !saving) setEditing({ template, draft: { ...draft, ...part } }); };
  const submit = () => {
    if (!editing || !complete || saving) return;
    setSaveError('');
    save.mutate({
      id: template?.id, title: draft.title.trim(), body: draft.body, color: draft.color, isActive: draft.isActive,
      // Máy chủ ghi đè cả dòng: không gửi lại thứ tự và phân loại cũ thì mẫu đang sửa nhảy lên đầu và mất phân loại.
      sortOrder: template ? template.sortOrder : templates.length, category: template?.category ?? undefined,
    }, {
      onSuccess: () => setEditing(null),
      onError: error => setSaveError(actionErrorMessage(error, 'Chưa lưu được mẫu tin')),
    });
  };
  const confirmDelete = () => {
    if (!template) return;
    setDeleteError('');
    remove.mutate(template.id, {
      onSuccess: () => { setDeleting(false); setEditing(null); },
      onError: error => setDeleteError(actionErrorMessage(error, 'Chưa xoá được mẫu tin')),
    });
  };

  const retry = <button type="button" className="link" onClick={() => void query.refetch()}>Thử lại</button>;
  const rows = (
    <>
      {query.isError && !!query.data && (
        <div role="alert" className="canh vang lien" style={{ borderTop: 0 }}><span className="gi">Chưa cập nhật được, đang hiện các mẫu tải lần trước.</span>{retry}</div>
      )}
      {waiting && (
        <div role="status" aria-label="Đang tải mẫu tin">
          {[58, 44, 66, 50].map(width => (
            <div key={width} className="mau-dong" aria-hidden="true">
              <i style={{ background: 'var(--ke2)' }} /><span className="gi"><span className="xam" style={{ width: `${width}%` }} /><span className="xam" style={{ width: '86%', marginTop: 8 }} /></span>
            </div>
          ))}
          {slow && <div className="canh vang lien"><span className="gi">Mạng đang chậm, vẫn đang tải.</span>{retry}</div>}
        </div>
      )}
      {!waiting && !query.data && <LoadFailed error={query.error} onRetry={() => void query.refetch()} />}
      {query.data?.length === 0 && <div className="trong-ds"><b>Chưa có mẫu tin nào</b><p>Viết sẵn câu hay dùng để lúc trả lời chỉ cần chọn.</p></div>}
      {templates.map(row => (
        <button
          key={row.id} type="button" className={clsx('mau-dong', !phone && template?.id === row.id && 'chon')} aria-pressed={phone ? undefined : template?.id === row.id}
          disabled={saving} onClick={() => edit(row)}
        >
          <i style={{ background: row.color || DEFAULT_COLOR }} />
          <span className="gi"><b>{row.title}</b><span className="cat">{row.body}</span></span>
          {!row.isActive && <span className="phu">Đang tắt</span>}
          <Ic icon={ChevronRight} size="sm" />
        </button>
      ))}
    </>
  );
  const addButton = (
    <button type="button" className={clsx('nut day', !phone && 'v2')} disabled={saving || !query.data} onClick={() => edit(null)}><Ic icon={Plus} size="sm" />Thêm mẫu tin</button>
  );
  const form = (
    <>
      {saveError && <div role="alert" className="canh dai" style={{ marginBottom: 14 }}><Ic icon={TriangleAlert} size="sm" /><span className="gi">{saveError}</span></div>}
      <label className="nhan" htmlFor={`${field}-ten`}>Tên mẫu</label>
      <input
        id={`${field}-ten`} className="truong" type="text" value={draft.title} readOnly={saving} autoComplete="off" placeholder="Ví dụ: Nhắc tiền phòng"
        onChange={event => change({ title: event.target.value })}
      />
      <label className="nhan" htmlFor={`${field}-chu`} style={{ marginTop: 16 }}>Nội dung</label>
      <textarea
        id={`${field}-chu`} className="truong cuon" rows={5} value={draft.body} readOnly={saving} placeholder="Viết sẵn câu hay dùng"
        onChange={event => change({ body: event.target.value })}
      />
      <div className="nhan" style={{ marginTop: 16 }}>Màu</div>
      <div className="mausacs" role="radiogroup" aria-label="Màu">
        {/* Mẫu cũ có màu ngoài bảng thì hiện thêm đúng màu đó, để lưu lại không bị đổi màu. */}
        {[...COLORS, ...(usualColor ? [] : [[draft.color, 'Màu đang dùng'] as const])].map(([color, name]) => {
          const on = color === draft.color.toLowerCase() || color === draft.color;
          return (
            <button key={color} type="button" className={clsx('mau-sac', on && 'chon')} role="radio" aria-checked={on} aria-label={name} title={name} onClick={() => change({ color })}>
              <i style={{ background: color }} />
            </button>
          );
        })}
      </div>
      <div className="khoi" style={{ marginTop: 16, overflow: 'hidden' }}>
        <button type="button" className="dong" role="switch" aria-checked={draft.isActive} onClick={() => change({ isActive: !draft.isActive })}>
          <span className="gi">Đang dùng<small>Tắt thì mẫu không hiện lúc soạn tin</small></span><Knob on={draft.isActive} />
        </button>
      </div>
    </>
  );
  const saveLabel = saving ? <><Ic icon={Loader2} size="sm" className="xoay" />Đang lưu</> : 'Lưu mẫu tin';
  const askDelete = () => { setDeleteError(''); setDeleting(true); };

  return (
    <>
      {phone ? (
        <>
          <ChatScreen open={open} onClose={close} title="Mẫu tin" backLabel="Về danh sách" footer={addButton}>
            <p className="phu" style={{ margin: '0 0 12px' }}>Cả công ty dùng chung các mẫu này.</p>
            <div className="khoi" style={{ overflow: 'hidden' }}>{rows}</div>
          </ChatScreen>
          <ChatScreen
            open={open && !!editing} onClose={saving ? close : backToList} title={template ? 'Sửa mẫu tin' : 'Thêm mẫu tin'} backLabel="Về các mẫu tin"
            actions={template && <button type="button" className="link do" style={{ padding: '0 12px' }} disabled={saving} onClick={askDelete}>Xoá</button>}
            footer={<button type="button" className="nut day" disabled={!complete || saving} onClick={submit}>{saveLabel}</button>}
          >
            {form}
          </ChatScreen>
        </>
      ) : (
        <ChatScreen open={open} onClose={close} title="Mẫu tin" subtitle="Cả công ty dùng chung các mẫu này" box="tam hop-lon" width={900} height={640} bare>
          <div className="cot2">
            <div className="trai" style={{ width: 400 }}>
              <div className="cuon" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>{rows}</div>
              <div className="chan-n">{addButton}</div>
            </div>
            <div className="phai">
              {editing ? (
                <>
                  <div className="cu-n cuon">{form}</div>
                  <div className="chan-n">
                    {template && <button type="button" className="nut chu" style={{ color: 'var(--do)' }} disabled={saving} onClick={askDelete}>Xoá mẫu</button>}
                    <button type="button" className="nut" style={{ marginLeft: 'auto' }} disabled={!complete || saving} onClick={submit}>{saveLabel}</button>
                  </div>
                </>
              ) : (
                <p className="phu" style={{ margin: 'auto', padding: 24, textAlign: 'center', textWrap: 'balance' }}>Chọn một mẫu bên trái để sửa, hoặc thêm mẫu mới.</p>
              )}
            </div>
          </div>
        </ChatScreen>
      )}
      <ConfirmSheet
        open={open && !!leaving} title="Chưa lưu thay đổi" body={template ? 'Bạn vừa sửa mẫu này mà chưa lưu.' : 'Bạn vừa viết mẫu mới mà chưa lưu.'} confirm="Bỏ thay đổi"
        onConfirm={() => { setLeaving(null); leaving?.go(); }} onClose={() => setLeaving(null)}
      />
      <ConfirmSheet
        open={open && deleting && !!template} title="Xoá mẫu tin này?" body={`Cả công ty sẽ không còn mẫu «${template?.title ?? ''}». Xoá rồi không lấy lại được.`}
        note={deleteError ? <span role="alert" style={{ color: 'var(--do)' }}>{deleteError}</span> : undefined}
        confirm="Xoá mẫu" busy={remove.isPending} onConfirm={confirmDelete} onClose={() => setDeleting(false)}
      />
    </>
  );
}

/** Không tải được thì nói rõ, không để trông như chưa có mẫu nào. */
function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const reason = friendlyError(error, 'Chưa tải được mẫu tin', { operation: 'xem mẫu tin' });
  return (
    <div role="alert" className="trong-ds">
      <b>Chưa tải được mẫu tin</b>
      <p>{reason.recovery === 'sign-in' || reason.recovery === 'contact-admin' ? reason.description : 'Kiểm tra mạng rồi bấm thử lại.'}</p>
      <button type="button" className="nut" onClick={onRetry}>Thử lại</button>
    </div>
  );
}
