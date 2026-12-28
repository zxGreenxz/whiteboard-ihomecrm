import { useLayoutEffect, useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { LoadingState } from '@/components/loading/LoadingState';
import {
  useSaveAutomation, useZaloAutomationConfigs, useZaloAutomationRuns, useZaloAutomations, useZaloBroadcastBuildings,
} from '@/hooks/useZaloChat';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { actionErrorMessage } from '@/lib/actionFeedback';
import SyncGroupsButton from '../SyncGroupsButton';
import { chuanHoaAutoReply, chuanHoaBroadcast } from '../automationConfig';
import type { CauHinhAutoReply, CauHinhBroadcast } from '../automationConfig';
import type { GroupSaleAction, ZaloAccount, ZaloConversation, ZaloLabel } from '../types';
import { Chip } from '../ui/bits';
import Ic from '../ui/Ic';
import { ChatScreen, ConfirmSheet } from '../ui/Layer';
import AntiSpamFields from './AntiSpamFields';
import AutoReplyFields from './AutoReplyFields';
import RecipientPicker from './RecipientPicker';
import RunLog from './RunLog';
import SchedulePlanner from './SchedulePlanner';
import TemplateBuilder from './TemplateBuilder';
import { broadcastPayload, freshDraft, isDirty, loadDraft, otherSender, recipientsByNick, type Draft } from './draft';
import { runsHint } from './nhanCheDo';
import { canReply } from './schedule';
import { SECTION_ORDER, SECTIONS, sectionHints, type AutomationSection } from './sections';
import { FieldError, LoadFailed, Warning, type Source } from './uiChung';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Các nick để chọn nơi nhận, bỏ trống khi chưa tải được. Lịch và nội dung là của cả công ty, riêng nơi nhận chia theo nick. */
  accounts: readonly ZaloAccount[] | undefined;
  /** Nick mở sẵn khi chưa nick nào có nơi nhận, ví dụ nick của cuộc chat đang xem. */
  preferredId?: string;
  /** Cuộc chat của mọi nick ở trên. */
  conversations: ZaloConversation[];
  /** Lượt tải cuộc chat: chưa xong hay bị lỗi thì mục «Người nhận» nói rõ, không nói là chưa có nơi nào. */
  loading?: Source & { isLoading: boolean; isError: boolean; dataUpdatedAt: number };
  /** Nhãn «Phân loại» đã gắn tên nick, để lọc nơi nhận. */
  labels?: ZaloLabel[];
  saleAction?: GroupSaleAction;
  /** Mục đang mở. Bỏ trống thì hộp tự giữ, bắt đầu ở Lịch gửi. */
  section?: AutomationSection;
  onSectionChange?: (section: AutomationSection) => void;
}

const NO_NICKS: readonly ZaloAccount[] = [];

/** Cài đặt tự động hoá: hộp lớn có cột mục trên máy tính, mỗi mục là một màn trọn trên điện thoại. */
export default function AutomationSettingsDialog({
  open, onOpenChange, accounts: known, preferredId, conversations, loading, labels, saleAction, section, onSectionChange,
}: Props) {
  const accounts = known ?? NO_NICKS;
  const phone = usePhoneViewport();
  const configs = useZaloAutomationConfigs(open), { data, dataUpdatedAt } = configs;
  const runs = useZaloAutomationRuns(open);
  const buildings = useZaloBroadcastBuildings(open && accounts.length > 0);
  const switches = useZaloAutomations();
  // Công tắc có ở hai nơi đọc: bản nhẹ của màn tổng và bản kèm cài đặt. Tin bản mới hơn.
  const running = switches.data && switches.dataUpdatedAt >= dataUpdatedAt ? switches.data
    : { broadcastOn: !!data?.broadcast_vacant?.enabled, autoReplyOn: !!data?.auto_reply?.enabled };
  const save = useSaveAutomation(), saving = save.isPending;

  const [ownSection, setOwnSection] = useState<AutomationSection>('schedule');
  const current = section ?? ownSection;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState('');
  /** Việc đang chờ người dùng quyết có bỏ phần chưa lưu hay không: sang mục khác, đổi nick hoặc đóng. */
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  // Tăng sau mỗi lần lưu hay bỏ thay đổi, để ô thêm giờ đang mở dở đóng lại.
  const [round, setRound] = useState(0);

  // Dựng xong trước khi vẽ: dữ liệu có sẵn thì hộp mở ra là thấy ngay, không chớp qua khối xám.
  useLayoutEffect(() => {
    if (open) { if (data) setDraft(now => freshDraft(now, data, dataUpdatedAt)); return; }
    setDraft(null); setProblem(''); setLeaving(null);
  }, [open, data, dataUpdatedAt]);

  // Mở vào là nick đang có nhiều nơi nhận nhất, rồi giữ nguyên: danh sách cuộc chat đổi thứ tự liên tục, đừng để nick nhảy theo.
  const [nickId, setNickId] = useState<string>();
  const fallback = accounts.find(item => item.id === preferredId) ?? accounts.find(item => item.status === 'connected') ?? accounts[0];
  const account = accounts.find(item => item.id === nickId) ?? fallback, accountId = account?.id, fallbackId = fallback?.id;
  useLayoutEffect(() => {
    if (!open) { setNickId(undefined); return; }
    if (!data || !conversations.length) return;
    setNickId(now => {
      if (now) return now;
      const counts = recipientsByNick(loadDraft(data, 0).broadcast.recipients, conversations);
      const [busiest] = accounts.filter(item => counts.has(item.id)).sort((a, b) => counts.get(b.id)! - counts.get(a.id)!);
      return busiest?.id ?? fallbackId;
    });
  }, [open, data, conversations, accounts, fallbackId]);

  const mine = useMemo(() => conversations.filter(conv => accountId && conv.accountId === accountId), [accountId, conversations]);
  const myLabels = useMemo(() => labels?.filter(label => label.accountId === accountId), [accountId, labels]);
  const myIds = useMemo(() => new Set(mine.map(conv => conv.id)), [mine]);

  const dirty = !!draft && isDirty(draft);
  const needsNick = !account && current !== 'autoReply' && current !== 'log';
  const locked = saving || configs.isError || needsNick;
  const edit = (change: (now: Draft) => Draft) => {
    setDraft(now => now && change(now));
    // Sửa tiếp rồi thì câu báo lỗi của lần lưu trước không còn đúng.
    setProblem('');
  };
  const setBroadcast = (change: (now: CauHinhBroadcast) => Partial<CauHinhBroadcast>) =>
    edit(now => ({ ...now, broadcast: { ...now.broadcast, ...change(now.broadcast) } }));
  const setReply = (reply: CauHinhAutoReply) => edit(now => ({ ...now, reply }));

  const settle = (next: (now: Draft) => Draft) => {
    edit(next);
    setRound(count => count + 1);
  };
  const discard = () => settle(now => (data && dataUpdatedAt > now.loadedAt ? loadDraft(data, dataUpdatedAt)
    : { ...now, broadcast: chuanHoaBroadcast(now.raw), newTime: null, reply: now.savedReply }));

  const leave = (go: () => void) => {
    if (saving) return;
    if (dirty) setLeaving({ go }); else go();
  };
  const goTo = (target: AutomationSection) => {
    if (target === current) return;
    leave(() => { setOwnSection(target); onSectionChange?.(target); });
  };

  const submit = () => {
    if (!draft || locked) return;
    setProblem('');
    const onError = (title: string) => (error: unknown) => {
      setProblem(actionErrorMessage(error, title));
      // Hay gặp nhất là người khác vừa sửa: tải sẵn bản mới để «Bỏ thay đổi» đưa về đúng bản đó.
      void configs.refetch();
    };
    if (current === 'autoReply') {
      if (running.autoReplyOn && !canReply(draft.reply)) {
        setProblem('Đang bật trả lời tự động thì phải có ít nhất một từ ở «Thấy từ này thì trả lời».');
        return;
      }
      const reply = chuanHoaAutoReply(draft.reply);
      save.mutate({ kind: 'auto_reply', config: reply }, {
        onError: onError('Chưa lưu được cài đặt trả lời tự động'),
        onSuccess: () => settle(now => ({ ...now, savedReply: reply, reply, loadedAt: Date.now() })),
      });
      return;
    }
    if (!account) return;
    if (current === 'content' && running.broadcastOn && !draft.broadcast.template.blocks.length) {
      setProblem('Đang bật gửi phòng trống thì phải chọn ít nhất một phần ở «Mỗi lượt gửi gì».');
      return;
    }
    save.mutate(broadcastPayload(draft, account.id, mine), {
      onError: onError('Chưa lưu được lịch gửi'),
      onSuccess: saved => { if (saved) settle(now => ({ ...now, raw: saved.config, broadcast: chuanHoaBroadcast(saved.config), newTime: null, loadedAt: Date.now() })); },
    });
  };

  const recipients = (broadcast: CauHinhBroadcast) => {
    if (!account) return null;
    const total = broadcast.recipients.length, chosen = broadcast.recipients.filter(id => myIds.has(id));
    // Nick mất kết nối vẫn hiện khi còn giữ nơi nhận, để gỡ ra được.
    const counts = recipientsByNick(broadcast.recipients, conversations);
    const nicks = accounts.filter(item => item.id === accountId || item.status === 'connected' || counts.has(item.id));
    const senderOf = otherSender(broadcast.recipients, conversations, accountId);
    // Nút của từng nick đã ghi số nơi; chỉ có một nút mà vẫn thiếu thì nói tổng, kẻo tưởng mất.
    const note = nicks.length > 1 ? 'Mỗi nick Zalo chọn riêng.' : total > chosen.length ? `Cả công ty đang có ${total} nơi nhận.` : '';
    return (
      <>
        {!phone ? <div className="nhom-ten" style={{ marginBottom: 12 }}>Người nhận · {account.name}{note && <small>{note}</small>}</div>
          : note && <p className="phu" style={{ marginBottom: 6 }}>{note}</p>}
        {nicks.length > 1 && (
          <div role="radiogroup" aria-label="Gửi bằng nick" style={{ display: 'flex', flexWrap: 'wrap', columnGap: 8, marginBottom: 12 }}>
            {nicks.map(({ id, name }) => (
              <Chip key={id} radio on={id === accountId} count={counts.get(id)} onClick={() => { if (id !== accountId) leave(() => setNickId(id)); }}>{name}</Chip>
            ))}
          </div>
        )}
        {running.broadcastOn && !total && <Warning style={{ marginBottom: 12 }}>Đang bật mà chưa chọn ai nên không gửi cho nơi nào.</Warning>}
        <LoadFailed what="danh sách toà" sources={buildings.isError ? [buildings] : []} loadedAt={buildings.dataUpdatedAt} style={{ marginBottom: 12 }} />
        <LoadFailed what="danh sách trò chuyện" sources={loading?.isError ? [loading] : []} loadedAt={loading?.dataUpdatedAt} style={{ marginBottom: 12 }} />
        {!conversations.length && loading?.isLoading && <LoadingState label="danh sách trò chuyện" variant="table" rows={5} />}
        {(conversations.length > 0 || !(loading?.isLoading || loading?.isError)) && (
          <RecipientPicker
            key={accountId} conversations={mine} labels={myLabels} saleAction={saleAction}
            takenBy={conv => { const id = senderOf(conv); return id && (accounts.find(item => item.id === id)?.name ?? 'khác'); }}
            value={chosen} onChange={ids => setBroadcast(now => ({ recipients: [...now.recipients.filter(id => !myIds.has(id)), ...ids] }))}
            buildings={buildings.data} buildingDisabled={!buildings.data} groupBuildings={broadcast.groupBuildings}
            onBuildingChange={(thread, building) => setBroadcast(now => {
              const groupBuildings = { ...now.groupBuildings, [thread]: building };
              if (!building) delete groupBuildings[thread];
              return { groupBuildings };
            })}
          />
        )}
        {/* Mỗi nick một nút riêng, để lượt đồng bộ đang chạy của nick này không hiện sang nick kia. Khoá phải khác khoá của danh sách ở trên. */}
        <SyncGroupsButton key={`dong-bo-${account.id}`} account={account} />
        {account.status !== 'connected' && <p className="phu" style={{ marginTop: 6, textAlign: 'center' }}>Nick này đang mất kết nối nên chưa đồng bộ được.</p>}
      </>
    );
  };

  const form = ({ broadcast, newTime, reply }: Draft) => {
    switch (current) {
      case 'schedule': return (
        <SchedulePlanner
          key={round} value={broadcast.schedule} onChange={schedule => setBroadcast(() => ({ schedule }))}
          newTime={newTime} onNewTime={time => edit(now => ({ ...now, newTime: time }))}
          eventDriven={broadcast.eventDriven} onEventDrivenChange={eventDriven => setBroadcast(() => ({ eventDriven }))}
        />
      );
      case 'recipients': return recipients(broadcast);
      case 'content': return <TemplateBuilder value={broadcast.template} onChange={template => setBroadcast(() => ({ template }))} />;
      case 'safety': return (
        <div style={{ maxWidth: phone ? undefined : 520 }}><AntiSpamFields value={broadcast.antiSpam} onChange={antiSpam => setBroadcast(() => ({ antiSpam }))} /></div>
      );
      case 'autoReply': return <AutoReplyFields value={reply} onChange={setReply} />;
      case 'log': return null;
    }
  };

  const body = current === 'log' ? (
    runs.data ? (
      <>
        <LoadFailed what="nhật ký" sources={runs.isError ? [runs] : []} loadedAt={runs.dataUpdatedAt} style={{ marginBottom: 14 }} />
        <RunLog runs={runs.data} />
      </>
    ) : runs.isLoading ? <LoadingState label="nhật ký" variant="table" rows={5} onRetry={() => void runs.refetch()} />
      : <LoadFailed what="nhật ký" sources={[runs]} />
  ) : draft ? (
    <>
      <LoadFailed what="cài đặt" sources={configs.isError ? [configs] : []} loadedAt={dataUpdatedAt} style={{ marginBottom: 14 }} />
      {needsNick && (
        <Warning style={{ marginBottom: 14 }}>
          {known ? 'Chưa có nick Zalo nào nên chưa lưu được. Nối nick trước rồi quay lại đây.' : 'Chưa tải xong danh sách nick Zalo nên chưa lưu được.'}
        </Warning>
      )}
      {form(draft)}
    </>
  ) : configs.isLoading ? <LoadingState label="cài đặt" variant="detail" rows={6} onRetry={() => void configs.refetch()} />
    : <LoadFailed what="cài đặt" sources={[configs]} />;

  // Đang lưu thì khoá phần sửa mà không đổi màu cả màn: lưu xong form nạp lại bản máy chủ trả về, gõ thêm lúc này là mất.
  const content = <div className="tdh" aria-busy={saving} {...(saving && { inert: '' })}>{body}</div>;
  const { label } = SECTIONS[current];
  const close = () => leave(() => onOpenChange(false));
  const confirm = (
    <ConfirmSheet
      open={open && leaving !== null} title="Chưa lưu thay đổi" body="Bạn vừa sửa phần này mà chưa lưu." confirm="Bỏ thay đổi"
      onClose={() => setLeaving(null)} onConfirm={() => { discard(); setLeaving(null); leaving?.go(); }}
    />
  );

  if (phone) {
    return (
      <>
        <ChatScreen
          open={open} onClose={close} title={label} backLabel="Về Tự động hoá" locked={saving}
          subtitle={current === 'recipients' ? account?.name : current === 'log' ? undefined : 'Chung cho cả công ty'}
          footer={dirty && (
            <>
              {problem && <FieldError>{problem}</FieldError>}
              <button type="button" className="nut day" disabled={locked} onClick={submit}>{saving ? 'Đang lưu' : 'Lưu thay đổi'}</button>
            </>
          )}
        >
          {content}
        </ChatScreen>
        {confirm}
      </>
    );
  }

  const hints = draft && sectionHints(draft.broadcast, draft.reply);
  const hint = (id: AutomationSection) => {
    const text = id === 'log' ? runs.data && runsHint(runs.data, new Date()) : hints?.[id];
    if (text) return text;
    return (id === 'log' ? runs : configs).isLoading ? <span className="xam" style={{ width: 84, marginTop: 3 }} /> : 'Chưa rõ';
  };
  return (
    <>
      <ChatScreen
        open={open} onClose={close} title="Tự động hoá" subtitle="Chung cho cả công ty, riêng người nhận chọn theo từng nick" box="tam hop-lon" bare locked={saving}
      >
        <div className="cot2">
          <nav className="muc-td" aria-label="Các phần cài đặt">
            {SECTION_ORDER.map(id => (
              <button key={id} type="button" className={id === current ? 'chon' : undefined} aria-pressed={id === current} disabled={saving} onClick={() => goTo(id)}>
                <Ic icon={SECTIONS[id].icon} /><span className="gi">{SECTIONS[id].label}<small>{hint(id)}</small></span>
              </button>
            ))}
          </nav>
          <div className="phai">
            <div key={current} className="cu-n cuon">{content}</div>
            {dirty && problem && <div role="alert" className="canh lien"><Ic icon={TriangleAlert} /><span className="gi">{problem}</span></div>}
            {dirty && (
              <div className="chan-n">
                <span style={{ flex: 1, fontWeight: 600, color: 'var(--vua)' }}>Có thay đổi chưa lưu</span>
                <button type="button" className="nut chu" style={{ color: 'var(--vua)' }} disabled={saving} onClick={discard}>Bỏ thay đổi</button>
                <button type="button" className="nut" disabled={locked} onClick={submit}>{saving ? 'Đang lưu' : 'Lưu'}</button>
              </div>
            )}
          </div>
        </div>
      </ChatScreen>
      {confirm}
    </>
  );
}
