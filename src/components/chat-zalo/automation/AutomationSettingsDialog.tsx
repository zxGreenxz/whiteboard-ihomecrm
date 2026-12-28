import { useLayoutEffect, useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { LoadingState } from '@/components/loading/LoadingState';
import {
  useSaveAutomation, useZaloAutomationConfigs, useZaloAutomationRuns, useZaloAutomations, useZaloBroadcastBuildings,
} from '@/hooks/useZaloChat';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { actionErrorMessage } from '@/lib/actionFeedback';
import type { GroupSaleAction } from '../GroupSaleButton';
import SyncGroupsButton from '../SyncGroupsButton';
import { chuanHoaAutoReply, chuanHoaBroadcast } from '../automationConfig';
import type { CauHinhAutoReply, CauHinhBroadcast } from '../automationConfig';
import type { ZaloAccount, ZaloConversation, ZaloLabel } from '../types';
import Ic from '../ui/Ic';
import { ChatScreen, ConfirmSheet } from '../ui/Layer';
import AntiSpamFields from './AntiSpamFields';
import AutoReplyFields from './AutoReplyFields';
import RecipientPicker from './RecipientPicker';
import RunLog from './RunLog';
import SchedulePlanner from './SchedulePlanner';
import TemplateBuilder from './TemplateBuilder';
import { broadcastPayload, freshDraft, isDirty, loadDraft, type Draft } from './draft';
import { runsHint } from './nhanCheDo';
import { canReply } from './schedule';
import { SECTION_ORDER, SECTIONS, sectionHints, type AutomationSection } from './sections';
import { FieldError, LoadFailed, Warning } from './uiChung';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Nick đang chọn nơi nhận. Lịch và nội dung là của cả công ty, riêng nơi nhận chia theo nick. */
  account?: ZaloAccount;
  conversations: ZaloConversation[];
  /** Nhãn «Phân loại» đã gắn tên nick, để lọc nơi nhận. */
  labels?: ZaloLabel[];
  saleAction?: GroupSaleAction;
  /** Mục đang mở. Bỏ trống thì hộp tự giữ, bắt đầu ở Lịch gửi. */
  section?: AutomationSection;
  onSectionChange?: (section: AutomationSection) => void;
}

/** Cài đặt tự động hoá: hộp lớn có cột mục trên máy tính, mỗi mục là một màn trọn trên điện thoại. */
export default function AutomationSettingsDialog({
  open, onOpenChange, account, conversations, labels, saleAction, section, onSectionChange,
}: Props) {
  const phone = usePhoneViewport();
  const configs = useZaloAutomationConfigs(open), { data, dataUpdatedAt } = configs;
  const runs = useZaloAutomationRuns(open);
  const buildings = useZaloBroadcastBuildings(open && !!account);
  const switches = useZaloAutomations().data;
  const save = useSaveAutomation(), saving = save.isPending;

  const [ownSection, setOwnSection] = useState<AutomationSection>('schedule');
  const current = section ?? ownSection;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState('');
  const [leaving, setLeaving] = useState<AutomationSection | 'close' | null>(null);
  // Tăng sau mỗi lần lưu hay bỏ thay đổi, để ô thêm giờ đang mở dở đóng lại.
  const [round, setRound] = useState(0);

  // Dựng xong trước khi vẽ: dữ liệu có sẵn thì hộp mở ra là thấy ngay, không chớp qua khối xám.
  useLayoutEffect(() => {
    if (open) { if (data) setDraft(now => freshDraft(now, data, dataUpdatedAt)); return; }
    setDraft(null); setProblem(''); setLeaving(null);
  }, [open, data, dataUpdatedAt]);

  const mine = useMemo(() => conversations.filter(conv => account && conv.accountId === account.id), [account, conversations]);
  const myLabels = useMemo(() => labels?.filter(label => label.accountId === account?.id), [account, labels]);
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
    : { ...now, broadcast: chuanHoaBroadcast(now.raw), reply: now.savedReply }));

  const goTo = (target: AutomationSection | 'close') => {
    if (target === 'close') { onOpenChange(false); return; }
    setOwnSection(target);
    onSectionChange?.(target);
  };
  const leave = (target: AutomationSection | 'close') => {
    if (target === current || saving) return;
    if (dirty) setLeaving(target); else goTo(target);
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
      // Công tắc nằm ở phần tổng, nhưng máy chủ ghi đè cả bật tắt mỗi lần lưu nên phải gửi đúng trạng thái đang chạy.
      const enabled = switches?.autoReplyOn ?? data?.auto_reply?.enabled ?? false;
      if (enabled && !canReply(draft.reply)) {
        setProblem('Đang bật trả lời tự động thì phải có ít nhất một từ ở «Thấy từ này thì trả lời».');
        return;
      }
      const reply = chuanHoaAutoReply(draft.reply);
      save.mutate({ kind: 'auto_reply', enabled, config: reply }, {
        onError: onError('Chưa lưu được cài đặt trả lời tự động'),
        onSuccess: () => settle(now => ({ ...now, savedReply: reply, reply, loadedAt: Date.now() })),
      });
      return;
    }
    if (!account) return;
    if (current === 'content' && switches?.broadcastOn && !draft.broadcast.template.blocks.length) {
      setProblem('Đang bật gửi phòng trống thì phải chọn ít nhất một phần ở «Mỗi lượt gửi gì».');
      return;
    }
    save.mutate(broadcastPayload(draft, account.id, mine), {
      onError: onError('Chưa lưu được lịch gửi'),
      onSuccess: saved => { if (saved) settle(now => ({ ...now, raw: saved.config, broadcast: chuanHoaBroadcast(saved.config), loadedAt: Date.now() })); },
    });
  };

  const recipients = (broadcast: CauHinhBroadcast) => {
    if (!account) return null;
    const total = broadcast.recipients.length, chosen = broadcast.recipients.filter(id => myIds.has(id));
    const note = `Mỗi nick Zalo chọn riêng.${total === chosen.length ? '' : ` Cả công ty đang có ${total} nơi nhận.`}`;
    return (
      <>
        {phone ? <p className="phu" style={{ marginBottom: 12 }}>{note}</p>
          : <div className="nhom-ten" style={{ marginBottom: 12 }}>Người nhận · {account.name}<small>{note}</small></div>}
        {switches?.broadcastOn && !total && <Warning style={{ marginBottom: 12 }}>Đang bật mà chưa chọn ai nên không gửi cho nơi nào.</Warning>}
        <LoadFailed what="danh sách toà" sources={buildings.isError ? [buildings] : []} loadedAt={buildings.dataUpdatedAt} style={{ marginBottom: 12 }} />
        <RecipientPicker
          conversations={mine} labels={myLabels} saleAction={saleAction}
          value={chosen} onChange={ids => setBroadcast(now => ({ recipients: [...now.recipients.filter(id => !myIds.has(id)), ...ids] }))}
          buildings={buildings.data} buildingDisabled={!buildings.data} groupBuildings={broadcast.groupBuildings}
          onBuildingChange={(thread, building) => setBroadcast(now => {
            const groupBuildings = { ...now.groupBuildings, [thread]: building };
            if (!building) delete groupBuildings[thread];
            return { groupBuildings };
          })}
        />
        <SyncGroupsButton account={account} />
        {account.status !== 'connected' && <p className="phu" style={{ marginTop: 6, textAlign: 'center' }}>Nick này đang mất kết nối nên chưa đồng bộ được.</p>}
      </>
    );
  };

  const form = ({ broadcast, reply }: Draft) => {
    switch (current) {
      case 'schedule': return (
        <SchedulePlanner
          key={round} value={broadcast.schedule} onChange={schedule => setBroadcast(() => ({ schedule }))}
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
      {needsNick && <Warning style={{ marginBottom: 14 }}>Chưa rõ đang làm với nick Zalo nào nên chưa lưu được. Chọn một nick, hoặc mở một cuộc trò chuyện của nick đó, rồi quay lại đây.</Warning>}
      {form(draft)}
    </>
  ) : configs.isLoading ? <LoadingState label="cài đặt" variant="detail" rows={6} onRetry={() => void configs.refetch()} />
    : <LoadFailed what="cài đặt" sources={[configs]} />;

  // Đang lưu thì khoá phần sửa mà không đổi màu cả màn: lưu xong form nạp lại bản máy chủ trả về, gõ thêm lúc này là mất.
  const content = <div className="tdh" aria-busy={saving} {...(saving && { inert: '' })}>{body}</div>;
  const { label } = SECTIONS[current];
  const close = () => leave('close');
  const confirm = (
    <ConfirmSheet
      open={open && leaving !== null} title="Chưa lưu thay đổi" body="Bạn vừa sửa phần này mà chưa lưu." confirm="Bỏ thay đổi"
      onClose={() => setLeaving(null)} onConfirm={() => { discard(); setLeaving(null); if (leaving) goTo(leaving); }}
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
              <button key={id} type="button" className={id === current ? 'chon' : undefined} aria-pressed={id === current} disabled={saving} onClick={() => leave(id)}>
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
