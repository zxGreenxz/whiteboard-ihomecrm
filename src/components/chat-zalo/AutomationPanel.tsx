// Màn tổng của Tự động hoá: đang bật hay tắt, lượt tới lúc nào, từng mục đang đặt ra sao, lượt gần nhất thế nào.
// Số nào trên màn này cũng đọc từ cài đặt thật hoặc nhật ký thật. Chưa đọc được thì nói «Chưa rõ», không lấp bằng số có
// sẵn: người dùng đọc «Lượt tới 08:30» là yên tâm đi làm việc khác.
import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { ChevronRight, MessageSquareText, OctagonX, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { CONV_LIMIT, useEmergencyStop, useZaloAutomationConfigs, useZaloAutomationRuns, useZaloAutomations } from '@/hooks/useZaloChat';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { vnTodayISO } from '@/lib/vnDate';
import { LoadFailed } from './automation/uiChung';
import { describeRun, runsHint, type RunView } from './automation/nhanCheDo';
import { canReply, DAY_MODES, dayLabel, replyStatus, sendingStatus, WEEK, weekDayOf, type Status } from './automation/schedule';
import { SECTIONS, sectionHints, sectionNotes, SENDING_SECTIONS, type AutomationSection } from './automation/sections';
import { chuanHoaAutoReply, chuanHoaBroadcast } from './automationConfig';
import type { LichNgay } from './automationConfig';
import type { ZaloAutomations, ZaloConversation } from './types';
import Ic from './ui/Ic';
import { Knob } from './ui/bits';
import { ConfirmSheet } from './ui/Layer';

interface Props {
  automations: ZaloAutomations;
  onToggle: (key: 'broadcastOn' | 'autoReplyOn') => void;
  /** Mọi cuộc trò chuyện của mọi nick: thiếu nick nào thì nơi nhận của nick đó bị báo nhầm là không còn nhận được tin. */
  conversations: ZaloConversation[];
  onOpenSection: (section: AutomationSection) => void;
  canManage?: boolean;
  /** Đọc được mọi nick của công ty. Người chỉ được giao vài nick thì nơi nhận của nick khác trông như đã mất, nên không đếm. */
  everyNick?: boolean;
  /** Số mẫu ở dòng «Mẫu tin». */
  templateCount?: number;
  /** Bỏ trống thì không có dòng «Mẫu tin». */
  onManageTemplates?: () => void;
}

const UNKNOWN = 'Chưa rõ';
const grayBar = (width: number, margin?: string) => <span className="xam" style={{ width, margin }} />;
const listed = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' và $1');

/** Vẽ lại mỗi phút, để «Lượt tới» không đứng yên khi trang mở cả ngày. */
function useMinuteTick() {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);
}

/** Phần tổng của Tự động hoá: cột phải trên máy tính, nằm trong AutomationScreen trên điện thoại. */
export default function AutomationPanel({ automations, onToggle, conversations, onOpenSection, canManage = false, everyNick = false, templateCount, onManageTemplates }: Props) {
  useMinuteTick();
  const now = new Date(), today = vnTodayISO(now);
  const switches = useZaloAutomations(), configs = useZaloAutomationConfigs(), runs = useZaloAutomationRuns();
  const { broadcastOn, autoReplyOn } = automations;
  // Chưa đọc được trạng thái thì `automations` chỉ là chữ «tắt» có sẵn của trang: khoá công tắc, đừng nói là đang tắt.
  const known = switches.data !== undefined;

  const sending = configs.data?.broadcast_vacant, replying = configs.data?.auto_reply;
  const broadcast = useMemo(() => chuanHoaBroadcast(sending?.config), [sending?.config]);
  const reply = useMemo(() => chuanHoaAutoReply(replying?.config), [replying?.config]);

  // Nơi đã chọn nhưng nay không phải nhóm hay môi giới nữa: chương trình gửi bỏ qua trong im lặng nên phải nói ra ở đây.
  const lost = useMemo(() => {
    // Danh sách chạm trần thì chỉ có phần mới nhất: nơi vắng mặt chưa chắc đã mất, đừng báo nhầm.
    if (!everyNick || !conversations.length || conversations.length >= CONV_LIMIT) return 0;
    const reachable = new Set(conversations.filter(conv => conv.isGroup || conv.isSalePartner).map(conv => conv.id));
    return broadcast.recipients.filter(id => !reachable.has(id)).length;
  }, [broadcast.recipients, conversations, everyNick]);

  const failing = [
    { name: 'trạng thái bật tắt', query: switches }, { name: 'cài đặt', query: configs }, { name: 'nhật ký', query: runs },
  ].filter(({ query }) => query.isError);
  const missing = failing.filter(({ query }) => query.data === undefined);

  const status = ({ tone, text }: Status) => <span className={clsx('tt', tone)}>{text}</span>;
  // Khối xám cộng lề cao bằng đúng dòng chữ, để lúc có số thật các dòng dưới không nhảy.
  const unknownStatus = switches.isLoading ? grayBar(128, '6px 0 3px') : <span className="tt">{UNKNOWN}</span>;
  const hints = sectionHints(broadcast, reply), notes = sectionNotes(broadcast, reply);
  const hint = (section: Exclude<AutomationSection, 'log'>) => {
    if (!configs.data) return configs.isLoading ? grayBar(72) : UNKNOWN;
    if (section === 'autoReply' ? replying : sending) return hints[section];
    return section === 'recipients' ? hints.recipients : 'Chưa đặt';
  };
  const row = (section: AutomationSection, value: ReactNode, note?: ReactNode, label = SECTIONS[section].label) => (
    <Row key={section} icon={SECTIONS[section].icon} label={label} value={value} note={note} onOpen={canManage ? () => onOpenSection(section) : undefined} />
  );
  const noteOf = (section: AutomationSection) => {
    if (section === 'recipients' && sending && lost > 0) return <small style={{ color: 'var(--cam)' }}>{lost} nơi không còn nhận được tin</small>;
    return !canManage && section === 'schedule' && sending && notes.schedule ? <small>{notes.schedule}</small> : undefined;
  };
  const latest = runs.data?.[0];

  return (
    <div className="tdh">
      <LoadFailed
        what={listed((missing.length ? missing : failing).map(({ name }) => name))} sources={failing.map(({ query }) => query)}
        loadedAt={missing.length ? 0 : Math.min(...failing.map(({ query }) => query.dataUpdatedAt))} style={{ marginBottom: 14 }}
      />

      <div className="khoi" style={{ overflow: 'hidden' }}>
        <MainSwitch
          label="Gửi phòng trống cho sale" on={broadcastOn}
          // Chưa đọc được cài đặt mới nhất thì chưa chắc có ai nhận tin, nên chỉ cho tắt chứ chưa cho bật.
          disabled={!known || !canManage || (!broadcastOn && (!configs.data || configs.isError))}
          status={known ? status(sendingStatus(broadcastOn, sending ? broadcast : null, { stats: sending?.stats ?? null, loadedAt: configs.dataUpdatedAt }, now)) : unknownStatus}
          onToggle={() => {
            if (!broadcastOn && !broadcast.recipients.length) onOpenSection('recipients');
            else if (!broadcastOn && !broadcast.template.blocks.length) onOpenSection('content');
            else onToggle('broadcastOn');
          }}
        />
        {(sending || configs.isLoading) && <Week days={sending ? broadcast.schedule.days : null} today={today} />}
        {SENDING_SECTIONS.map(section => row(section, hint(section), noteOf(section)))}
      </div>

      <div className="khoi" style={{ overflow: 'hidden' }}>
        <MainSwitch
          label="Trả lời khi sale hỏi phòng" on={autoReplyOn} disabled={!known || !canManage}
          status={known ? status(replyStatus(autoReplyOn, replying ? reply : null)) : unknownStatus}
          onToggle={() => {
            if (!autoReplyOn && replying && !canReply(reply)) onOpenSection('autoReply');
            else onToggle('autoReplyOn');
          }}
        />
        {row('autoReply', hint('autoReply'), !canManage && replying ? <small>{notes.autoReply}</small> : undefined, 'Từ khoá, lời chào')}
      </div>

      <div className="khoi" style={{ overflow: 'hidden' }}>
        {row('log', runs.data ? runsHint(runs.data, now) : runs.isLoading ? grayBar(88) : UNKNOWN)}
        {latest && <LatestRun run={describeRun(latest)} today={today} />}
        {onManageTemplates && <Row icon={MessageSquareText} label="Mẫu tin" value={templateCount !== undefined && `${templateCount} mẫu`} onOpen={onManageTemplates} />}
      </div>

      {canManage && <StopAll />}
    </div>
  );
}

interface MainSwitchProps { label: string; on: boolean; disabled: boolean; status: ReactNode; onToggle: () => void }

function MainSwitch({ label, on, disabled, status, onToggle }: MainSwitchProps) {
  return (
    <button type="button" className="congtac" role="switch" aria-checked={on} disabled={disabled} onClick={onToggle}>
      <span className="gi"><b>{label}</b>{status}</span><Knob on={on} />
    </button>
  );
}

interface RowProps { icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode; onOpen?: () => void }

/** Một mục kèm giá trị đang đặt. Không có quyền sửa thì chỉ là dòng chữ, không bấm được. */
function Row({ icon, label, value, note, onOpen }: RowProps) {
  const content = <><Ic icon={icon} size="sm" /><span className="gi">{label}{note}</span><span className="phu">{value}</span></>;
  if (!onOpen) return <div className="dong">{content}</div>;
  return <button type="button" className="dong" onClick={onOpen}>{content}<Ic icon={ChevronRight} size="sm" /></button>;
}

/** Bảy ngày trong tuần, ngày nào gửi kiểu gì. `days` là null khi còn đang tải. */
function Week({ days, today }: { days: LichNgay | null; today: string }) {
  const todayKey = weekDayOf(today).key;
  const described = days && WEEK.map(({ key, name }) => `${name} ${DAY_MODES[days[key]].label}`).join(', ');
  return (
    <>
      <div className="tuan" role="img" aria-label={described ? `Lịch gửi trong tuần: ${described}` : 'Lịch gửi trong tuần'} aria-busy={!days}>
        {WEEK.map(({ key, name, short }) => (
          <span key={key} className={clsx('cot', days && DAY_MODES[days[key]].className, key === todayKey && 'nay')} title={days ? `${name}: ${DAY_MODES[days[key]].label}` : undefined}>
            {days ? <i /> : <span className="xam" style={{ width: '100%', height: 30, borderRadius: 8 }} />}{short}
          </span>
        ))}
      </div>
      <div className="chu-thich">
        {Object.values(DAY_MODES).map(({ label, className }) => <span key={className} className={className}><i />{label}</span>)}
      </div>
    </>
  );
}

function LatestRun({ run, today }: { run: RunView; today: string }) {
  const day = dayLabel(run.day, today, true).replace(/^Hôm/, 'hôm');
  return (
    <div className={clsx('nk', run.tone)}>
      <span className="gi">
        <b>Gần nhất, {day} {run.clock}</b><small>{run.title}{run.messages > 0 && `, ${run.messages} tin`}</small>
        <small className="ly-do ba-dong" title={run.reason}>{run.reason}</small>
      </span>
      <span className="kieu">{run.label}</span>
    </div>
  );
}

/** Phanh khẩn cấp. Luôn hiện, kể cả khi hai công tắc đã tắt: tắt công tắc chỉ chặn lượt sau, lô tin đang xếp hàng vẫn đi. */
function StopAll() {
  const phone = usePhoneViewport();
  const stop = useEmergencyStop();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState('');
  const confirm = () => {
    setProblem('');
    stop.mutate(undefined, {
      onSuccess: () => setAsking(false),
      onError: cause => setProblem(actionErrorMessage(cause, 'Chưa xác nhận được kết quả dừng lịch')),
    });
  };
  return (
    <>
      <button type="button" className="nut dov day" style={{ marginTop: phone ? 16 : 14 }} disabled={stop.isPending} onClick={() => { setProblem(''); setAsking(true); }}>
        <Ic icon={OctagonX} size="sm" />Dừng hết tin tự động
      </button>
      <ConfirmSheet
        open={asking} title="Dừng hết tin tự động?" confirm={stop.isPending ? 'Đang dừng' : 'Dừng ngay'} busy={stop.isPending}
        body="Tin đang chờ gửi sẽ bị huỷ, cả hai công tắc tắt đi. Tin bạn tự nhắn vẫn đi bình thường."
        note={(
          <>
            Dừng cho mọi nick của công ty. Tin nào đang gửi dở thì vẫn đi. Muốn gửi lại thì bật công tắc rồi chờ lượt sau.
            {problem && <span role="alert" style={{ display: 'block', marginTop: 8, fontWeight: 600, color: 'var(--do)' }}>{problem}</span>}
          </>
        )}
        onConfirm={confirm} onClose={() => setAsking(false)}
      />
    </>
  );
}
