import '@/components/chat-zalo/chatZalo.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { TriangleAlert } from 'lucide-react';
import AccountSwitcher from '@/components/chat-zalo/AccountSwitcher';
import AutomationPanel from '@/components/chat-zalo/AutomationPanel';
import AutomationScreen from '@/components/chat-zalo/automation/AutomationScreen';
import AutomationSettingsDialog from '@/components/chat-zalo/automation/AutomationSettingsDialog';
import type { AutomationSection } from '@/components/chat-zalo/automation/sections';
import { chuanHoaBroadcast } from '@/components/chat-zalo/automationConfig';
import BroadcastDialog from '@/components/chat-zalo/BroadcastDialog';
import { createChatDrafts } from '@/components/chat-zalo/chatDrafts';
import ChatThread from '@/components/chat-zalo/ChatThread';
import ComposeNewDialog from '@/components/chat-zalo/ComposeNewDialog';
import ConnectZaloDialog from '@/components/chat-zalo/ConnectZaloDialog';
import ConversationList from '@/components/chat-zalo/ConversationList';
import type { ConversationActions } from '@/components/chat-zalo/ConversationMenu';
import { countZaloLabels, filterConversations, isUnread, zaloLabelKey } from '@/components/chat-zalo/conversationState';
import ForwardMediaDialog from '@/components/chat-zalo/ForwardMediaDialog';
import { ReadError } from '@/components/chat-zalo/infoCards';
import InfoPanel from '@/components/chat-zalo/InfoPanel';
import LinkCustomerDialog from '@/components/chat-zalo/LinkCustomerDialog';
import { messageJobs } from '@/components/chat-zalo/messageJobs';
import { withMessageSenders } from '@/components/chat-zalo/messageSenders';
import { nickSummary } from '@/components/chat-zalo/nickSummary';
import { buildingCodes, describeConversation, namePlate, withPlace } from '@/components/chat-zalo/roomTag';
import { SavedHistory } from '@/components/chat-zalo/SavedHistory';
import TemplateManagerDialog from '@/components/chat-zalo/TemplateManagerDialog';
import type { FilterKey, RightTab, ZaloConversation, ZaloMessage } from '@/components/chat-zalo/types';
import Ic from '@/components/chat-zalo/ui/Ic';
import { ConfirmSheet } from '@/components/chat-zalo/ui/Layer';
import { PlatesProvider, type ChatPlates } from '@/components/chat-zalo/ui/plates';
import ZaloWorkerBanner from '@/components/chat-zalo/ZaloWorkerBanner';
import { useEmbeddedLayout } from '@/components/layout/embeddedLayout';
import MainLayout from '@/components/layout/MainLayout';
import { useActiveConversation } from '@/hooks/chat-zalo/useActiveConversation';
import { useBackLevels } from '@/hooks/chat-zalo/backLevels';
import { useChatView } from '@/hooks/chat-zalo/useChatView';
import { useForwardZaloMedia } from '@/hooks/chat-zalo/useForwardZaloMedia';
import { useLiveStays } from '@/hooks/chat-zalo/useLiveStays';
import { useSetConversationFlags, useStartChatByPhone, useThreadPresence } from '@/hooks/chat-zalo/useZaloConversationActions';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import { useKeyboardFrame } from '@/hooks/useKeyboardFrame';
import { can, useMyPermissions } from '@/hooks/useMyPermissions';
import { useStableCallback } from '@/hooks/useStableCallback';
import {
  CONV_LIMIT, useBroadcast, useLoadHistory, useMarkConversationRead, useMarkSalePartner, useToggleAutomation, useZaloAutomationConfigs,
  useZaloAutomations, useZaloBroadcastBuildings, useZaloConversations, useZaloGroupDirectory, useZaloGroupMembers, useZaloLabels,
  useZaloMessages, useZaloOrgId, useZaloRealtime, useZaloTemplates,
} from '@/hooks/useZaloChat';
import { typedPhone } from '@/lib/vnPhone';
import { ZaloActionUnknownError } from '@/lib/zaloActionFeedback';
import { canhBaoKetNoi } from '@/lib/zaloContent';
import { useChatSender, useMessageWork } from './useMessageWork';
import { useNicks } from './useNicks';

const NO_CONVERSATIONS: ZaloConversation[] = [];
const NO_MESSAGES: ZaloMessage[] = [];
const AUTOMATIONS_OFF = { broadcastOn: false, autoReplyOn: false };

/**
 * Chat Zalo của công ty. Điện thoại là ba màn nối nhau (danh sách, cuộc chat, hồ sơ); máy tính là ba cột cùng hiện.
 * Đổi công ty thì dựng lại từ đầu, nên cuộc chat và bản nháp của công ty trước không còn sót lại.
 */
export default function ChatZaloPage() {
  const orgId = useZaloOrgId();
  return <ChatZaloWorkspace key={orgId} orgId={orgId} />;
}

function ChatZaloWorkspace({ orgId }: { orgId: string | null }) {
  const phone = usePhoneViewport();
  const embedded = useEmbeddedLayout();
  const keyboard = useKeyboardFrame();
  const navigate = useNavigate();
  useBackLevels(!embedded);
  const nav = useChatView(phone);

  const { data: perms } = useMyPermissions();
  const { data: isOwner } = useIsCompanyOwner();
  const canSend = can(perms, 'chat_zalo', 'send');
  const canManageAutomation = can(perms, 'chat_zalo', 'manage_automation');
  const canManageTemplates = can(perms, 'chat_zalo', 'manage_templates');

  const changedIds = useRef<readonly string[] | null>(null);
  const nicks = useNicks();
  const { accounts, selected: selectedAccounts, selectedIds } = nicks;
  const convQuery = useZaloConversations(changedIds);
  const conversations = convQuery.data ?? NO_CONVERSATIONS;
  const { data: automations = AUTOMATIONS_OFF } = useZaloAutomations();
  const { data: templates } = useZaloTemplates();
  const labelsQuery = useZaloLabels();

  const [filter, setFilter] = useState<FilterKey>('all');
  const [typed, setTyped] = useState('');
  const search = typedPhone(typed);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [tab, setTab] = useState<RightTab>('info');
  const [searching, setSearching] = useState(false);
  const [drafts] = useState(createChatDrafts);
  useEffect(() => drafts.dispose, [drafts]);
  /** Số tin chưa đọc chốt lúc mở từng cuộc chat, để vẽ vạch «tin chưa đọc». */
  const [unreadAtOpen, setUnreadAtOpen] = useState<Record<string, number>>({});

  const [nicksOpen, setNicksOpen] = useState(false);
  const [composing, setComposing] = useState<{ open: boolean; phone?: string }>({ open: false });
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [sharing, setSharing] = useState<{ open: boolean; messages: ZaloMessage[]; text?: string; from?: string }>({ open: false, messages: NO_MESSAGES });
  const [linkConv, setLinkConv] = useState<ZaloConversation | null>(null);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [settings, setSettings] = useState<{ open: boolean; section: AutomationSection }>({ open: false, section: 'schedule' });

  // Danh sách quá dài thì `conversations` chỉ có phần mới nhất, phải đọc thêm danh bạ và nhóm của các nick đang xem.
  const needsDirectory = conversations.length >= CONV_LIMIT && selectedIds.length > 0;
  const directory = useZaloGroupDirectory(selectedIds, needsDirectory, true);
  const everyone = useMemo(() => {
    // useQuery vẫn giữ data cũ khi bị tắt (ví dụ vừa thu hẹp quyền).
    if (!needsDirectory || !directory.data) return conversations;
    const recent = new Set(conversations.map(conv => conv.id));
    return conversations.concat(directory.data.filter(conv => !recent.has(conv.id)));
  }, [conversations, needsDirectory, directory.data]);
  const { stays, query: staysQuery } = useLiveStays(everyone, orgId);
  const { data: buildings } = useZaloBroadcastBuildings(true);
  const codes = useMemo(() => buildings && buildingCodes(buildings), [buildings]);
  const searchable = useMemo(() => everyone.map(conv => withPlace(conv, conv.customerId ? stays.get(conv.customerId) : undefined, codes)), [everyone, stays, codes]);
  const accountConversations = useMemo(() => {
    const shown = new Set(selectedIds);
    // Cuộc chat không còn nick chỉ hiện khi đang xem mọi nick.
    const all = accounts.every(account => shown.has(account.id));
    return searchable.filter(conv => conv.accountId ? shown.has(conv.accountId) : all);
  }, [searchable, accounts, selectedIds]);
  const sendable = useMemo(() => accountConversations.filter(conv => conv.accountId), [accountConversations]);
  const loading = nicks.query.isPending || convQuery.isPending || (needsDirectory && directory.isPending);
  const complete = !loading && !convQuery.isError && !(needsDirectory && directory.isError);

  const plates = useMemo<ChatPlates>(() => {
    const nickNames = new Map(accounts.map(account => [account.id, account.name]));
    return {
      plate: conv => namePlate(conv, codes),
      describe: conv => describeConversation(conv, conv.accountId ? nickNames.get(conv.accountId) : undefined),
    };
  }, [accounts, codes]);

  const { data: rawLabels } = labelsQuery;
  const allLabels = useMemo(() => (rawLabels ?? [])
    .map(label => ({ ...label, accountName: accounts.find(account => account.id === label.accountId)?.name })), [rawLabels, accounts]);
  const labels = useMemo(() => allLabels.filter(label => selectedIds.includes(label.accountId)), [allLabels, selectedIds]);
  const countedLabels = useMemo(() => complete ? countZaloLabels(labels, accountConversations) : labels, [complete, labels, accountConversations]);
  // Nhãn vừa bị gỡ hoặc thuộc nick không còn xem thì coi như không lọc theo nhãn.
  const labelKey = labels.some(label => zaloLabelKey(label) === selectedLabel) ? selectedLabel : null;
  /** Mỗi lúc chỉ một cách lọc: đổi cách này thì bỏ cách kia và chữ đang tìm. */
  const narrow = (next: { filter?: FilterKey; label?: string | null }) => {
    setFilter(next.filter ?? 'all');
    setSelectedLabel(next.label ?? null);
    setTyped('');
  };

  // hermes-parity:begin zalo-conversations — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
  const filtered = useMemo(() => filterConversations(accountConversations, filter, search, labelKey),
    [accountConversations, filter, search, labelKey]);
  // hermes-parity:end zalo-conversations
  const counts = useMemo(() => ({
    unread: accountConversations.filter(isUnread).length,
    leads: accountConversations.filter(conv => conv.leadId).length,
  }), [accountConversations]);

  // Điện thoại chỉ đọc và theo dõi tin khi đã mở một cuộc chat; máy tính luôn mở sẵn cuộc chat đầu danh sách.
  const [activeId, setActiveId] = useActiveConversation(accountConversations, orgId);
  const opened = (id?: string) => id ? accountConversations.find(conv => conv.id === id) : undefined;
  const base = opened(nav.id) ?? (phone ? undefined : opened(activeId) ?? accountConversations[0]);
  const threadId = base?.id ?? '';
  const view = phone && !base ? 'list' : nav.view;
  const access = perms && nicks.query.data
    ? JSON.stringify([perms.__superadmin, perms.chat_zalo, accounts.map(account => account.id).sort()]) : undefined;
  useZaloRealtime(threadId || undefined, changedIds, access);
  const messagesQuery = useZaloMessages(threadId || undefined);
  const members = useZaloGroupMembers(base);
  const messages = messagesQuery.data ?? NO_MESSAGES;
  const ownAccount = accounts.find(account => account.id === base?.accountId);
  const active = useMemo(() => base && { ...base, messages: withMessageSenders(messages, base, accountConversations, ownAccount, members.data) },
    [base, messages, accountConversations, ownAccount, members.data]);

  const { mutate: markRead } = useMarkConversationRead();
  const { mutate: setFlags } = useSetConversationFlags();
  const { mutate: markSale, isPending: markingSale } = useMarkSalePartner();
  const { mutate: toggleAutomation } = useToggleAutomation();
  const { mutate: loadOlder, isPending: loadingOlder } = useLoadHistory();
  const { mutateAsync: forward, isPending: forwarding } = useForwardZaloMedia();
  const { mutateAsync: broadcast, pendingInScope: broadcasting } = useBroadcast();
  const startChat = useStartChatByPhone();
  const { sendSeen } = useThreadPresence();

  const openChat = useStableCallback((id: string) => {
    if (!nav.openChat(id)) return;
    const conv = opened(id);
    // Bấm lại đúng cuộc đang xem, tin vừa được tính là đã đọc: giữ nguyên vạch «tin chưa đọc».
    if (id !== threadId || conv?.unread) setUnreadAtOpen(now => ({ ...now, [id]: conv?.unread ?? 0 }));
    setActiveId(id);
    setSearching(false);
    markRead(id);
    if (conv?.accountId) sendSeen(id); // báo «đã xem» sang Zalo, không được cũng không sao
  });
  const actions = useMemo<ConversationActions>(() => ({
    onTogglePin: conv => setFlags({ conversationId: conv.id, pinned: !conv.pinned }),
    onToggleMute: conv => setFlags({ conversationId: conv.id, muted: !conv.muted }),
    onToggleUnread: conv => isUnread(conv) ? markRead(conv.id) : setFlags({ conversationId: conv.id, markedUnread: true }),
    onLinkCrm: canSend ? setLinkConv : undefined,
    saleAction: canManageAutomation ? {
      toggle: conv => markSale({ conversationId: conv.id, isSale: !conv.isSalePartner }), pending: markingSale,
    } : undefined,
  }), [setFlags, markRead, canSend, canManageAutomation, markSale, markingSale]);

  const sender = useChatSender(canSend);
  const share = useStableCallback((picked: ZaloMessage[]) => {
    if (!active) return;
    const text = picked[0]?.type ? undefined : messageJobs(picked, {})?.copy;
    // Ảnh trong nhóm thì ghi tên người gửi, lấy sẵn từ tin; còn lại ghi tên cuộc chat.
    setSharing({ open: true, messages: text ? NO_MESSAGES : picked, text, from: active.isGroup && !text ? undefined : plates.plate(active).name });
  });
  const composeTo = useStableCallback((number?: string) => {
    // Lần tìm trước bị lỗi thì không để câu báo cũ nằm lại bên một số khác.
    if (number && !startChat.isPending) startChat.reset();
    setComposing({ open: true, phone: number });
  });
  const { handlers, doubt } = useMessageWork(threadId, { onShare: share, onMessagePhone: composeTo });

  // Tìm xong mà hộp đã đóng thì thôi, không kéo người dùng khỏi chỗ đang làm. Cuộc chat đó đã có trong danh bạ.
  const openStarted = useStableCallback((id: string) => {
    if (!composing.open) return;
    setComposing({ open: false });
    openChat(id);
  });
  const { error: startError, variables: started } = startChat;
  const pendingJob = startError instanceof ZaloActionUnknownError ? startError.jobId : undefined;

  const isSale = !!base && (base.isSalePartner || base.profile.kind === 'broker');
  const { data: automationConfigs } = useZaloAutomationConfigs(isSale);
  const vacantLink = isSale ? chuanHoaBroadcast(automationConfigs?.broadcast_vacant?.config).template.shareUrl : '';
  /** Rời hồ sơ về cuộc chat; máy tính màn rộng thì hai bên vẫn cùng hiện. */
  const leaveProfile = () => { if (nav.view === 'profile') nav.back(); };
  const writeVacantRooms = () => {
    drafts.update(threadId, ({ text }) => ({ text: [text.trimEnd(), `Dạ em gửi phòng trống mới nhất bên iHome ạ: ${vacantLink}`].filter(Boolean).join('\n') }));
    leaveProfile();
  };

  const manageTemplates = canManageTemplates ? () => setTemplatesOpen(true) : undefined;
  const reconnect = (id: string) => { void nicks.connect(id); };
  const automationProps = {
    automations, canManage: canManageAutomation, everyNick: !!isOwner,
    // Nơi nhận có thể thuộc nick đang không xem, nên đưa đủ mọi nick.
    conversations: searchable,
    onToggle: (key: 'broadcastOn' | 'autoReplyOn') => toggleAutomation({ kind: key === 'broadcastOn' ? 'broadcast_vacant' : 'auto_reply', enabled: !automations[key] }),
    onOpenSection: (section: AutomationSection) => setSettings({ open: true, section }),
  };

  const banner = (from: typeof accounts, inline: boolean) => (
    <ZaloWorkerBanner status={nicks.worker} accounts={from} inline={inline} onOpenNicks={() => setNicksOpen(true)} onReconnect={reconnect} />
  );
  const problem = [
    { what: 'nick Zalo', query: nicks.query, needed: true },
    { what: 'danh sách trò chuyện', query: convQuery, needed: true },
    { what: 'đủ danh bạ và nhóm', query: directory, needed: needsDirectory },
    { what: 'phân loại Zalo', query: labelsQuery, needed: true },
    { what: 'phòng của khách đã gắn hồ sơ', query: staysQuery, needed: true },
  ].find(({ query, needed }) => needed && query.isError);
  const notice = problem && <ReadError what={problem.what} error={problem.query.error} stale={!!problem.query.data} onRetry={() => void problem.query.refetch()} />;
  const failed = [nicks.query, convQuery].some(query => query.isError && !query.data);
  const warning = ownAccount && canhBaoKetNoi(nicks.worker, [ownAccount]) ? banner([ownAccount], true)
    : base?.isGroup && members.isError ? (
      <div role="alert" className="canh vang lien">
        <Ic icon={TriangleAlert} size="sm" /><span className="gi">Chưa tải được tên người trong nhóm, có tin chưa hiện đúng tên.</span>
        <button type="button" className="link" onClick={() => void members.refetch()}>Thử lại</button>
      </div>
    ) : undefined;

  // iPhone không co trang khi mở bàn phím mà đẩy cả trang lên, nên tự đặt khung vào đúng phần còn nhìn thấy.
  const typing = phone ? keyboard : null;
  const frame: CSSProperties | undefined = typing
    ? { position: 'fixed', top: typing.top, bottom: typing.bottom, left: 0, right: 0, width: 'auto', height: 'auto', ...{ '--day': '0px' } } : undefined;
  // Câu báo nhỏ của web nằm ngoài khung này, phải nói cho nó biết bàn phím đang che tới đâu.
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    if (typing) style.setProperty('--cz-phim', `${typing.bottom}px`);
    return () => { style.removeProperty('--cz-phim'); };
  }, [typing]);

  return (
    <MainLayout fullBleed hideMobileHeader={phone}>
      <PlatesProvider value={plates}>
        <div className={clsx('cz', phone ? 'dt' : 'mt', typing && 'go-phim')} style={frame}>
          <ConversationList
            conversations={filtered} totalCount={accountConversations.length} loading={loading} failed={failed} covered={view !== 'list'}
            unreadCount={counts.unread} leadCount={complete ? counts.leads : undefined} activeId={threadId}
            filter={filter} search={typed} onFilter={key => narrow({ filter: key })} onSearch={setTyped} onSelect={openChat}
            labels={countedLabels} selectedLabel={labelKey} onSelectLabel={key => narrow({ label: key })}
            nicks={nicks.query.data && nickSummary(accounts, selectedIds, nicks.workerOffline)} onOpenNicks={() => setNicksOpen(true)}
            onLeave={embedded ? undefined : () => navigate('/')}
            onComposeNew={canSend ? () => composeTo() : undefined} onBroadcast={canSend ? () => setBroadcastOpen(true) : undefined}
            onOpenAutomation={() => setAutomationOpen(true)} automationActive={Number(automations.broadcastOn) + Number(automations.autoReplyOn)}
            onManageTemplates={manageTemplates} templateCount={templates?.length} actions={actions}
            notices={<>
              {banner(selectedAccounts, false)}
              {notice}
            </>}
          />

          {active ? (
            <ChatThread
              conv={active} messagesQuery={messagesQuery} selfUid={ownAccount?.zaloUid} members={members.data} unreadAtOpen={unreadAtOpen[threadId] ?? 0}
              drafts={drafts} templates={templates} onManageTemplates={manageTemplates} sender={sender} handlers={handlers} warning={warning}
              // Điện thoại: đánh dấu chưa đọc là để dành xem sau, nên rời luôn cuộc chat.
              actions={phone ? { ...actions, onToggleUnread: conv => { if (!isUnread(conv)) nav.back(); actions.onToggleUnread?.(conv); } } : actions}
              covered={phone ? view === 'profile' : view === 'list'} onBack={nav.back} onProfile={nav.openProfile} profileOpen={view === 'profile'}
              onHistory={active.accountId ? () => setArchiveId(threadId) : undefined}
              older={active.isGroup && active.accountId ? { busy: loadingOlder, onLoad: () => loadOlder({ conversationId: threadId }) } : undefined}
              searching={searching} onSearching={setSearching}
            />
          ) : !phone && (
            <section className="cot-chat" aria-label="Cuộc chat">
              {banner(selectedAccounts, true)}
              {!loading && !failed && <p className="phu" style={{ margin: 'auto', padding: 24, textAlign: 'center' }}>Cuộc chat sẽ hiện ở đây.</p>}
            </section>
          )}

          {(!phone || view === 'profile') && (
            <InfoPanel
              conv={active} accountName={ownAccount?.name} labels={labels} tab={tab} onTab={setTab} open={view === 'profile'} onBack={nav.back}
              automation={<AutomationPanel {...automationProps} templateCount={templates?.length} onManageTemplates={manageTemplates} />}
              onSearch={() => { setSearching(true); leaveProfile(); }} onHistory={active?.accountId ? () => setArchiveId(threadId) : undefined}
              onTogglePin={active && (() => actions.onTogglePin?.(active))} onToggleMute={active && (() => actions.onToggleMute?.(active))}
              saleAction={actions.saleAction} onLinkCrm={actions.onLinkCrm} onSendVacantRooms={canSend && active?.accountId && vacantLink ? writeVacantRooms : undefined}
            />
          )}
        </div>

        {active && archiveId === threadId && (
          <SavedHistory key={threadId} conv={active} account={ownAccount} members={members.data} contacts={accountConversations} close={() => setArchiveId(null)} />
        )}
        <AccountSwitcher
          open={nicksOpen} onClose={() => setNicksOpen(false)} accounts={accounts} selectedIds={selectedIds} workerOffline={nicks.workerOffline}
          onToggle={id => { narrow({}); nicks.toggle(id); }} onOnly={id => { narrow({}); nicks.only(id); }} onAll={() => { narrow({}); nicks.all(); }}
          onConnectNew={() => void nicks.connect()} onReconnect={reconnect} onDisconnect={canSend ? nicks.disconnect : undefined}
          showAssignment={!!isOwner} canSync={canSend || canManageAutomation}
          loading={nicks.query.isPending} error={nicks.query.error} onRetry={() => void nicks.query.refetch()}
        />
        <ConnectZaloDialog
          open={nicks.connecting.open} onOpenChange={nicks.connecting.setOpen} account={nicks.connecting.account} requestError={nicks.connecting.failure}
          pending={nicks.connecting.pending} onRetry={nicks.connecting.retry} onRefresh={() => void nicks.connecting.readAgain()}
        />

        <ComposeNewDialog
          open={composing.open} initialPhone={composing.phone} onOpenChange={open => setComposing({ open })} accounts={selectedAccounts} conversations={sendable}
          finding={startChat.isPending} error={startError}
          onReadPending={pendingJob && started ? () => startChat.mutate({ ...started, jobId: pendingJob }, { onSuccess: openStarted }) : undefined}
          onStart={(accountId, number) => startChat.mutate({ accountId, phone: number }, { onSuccess: openStarted })} onOpenExisting={openStarted}
        />
        <LinkCustomerDialog open={!!linkConv} onOpenChange={open => { if (!open) setLinkConv(null); }} conv={linkConv} />
        <ForwardMediaDialog
          open={sharing.open && canSend} onOpenChange={open => setSharing(now => ({ ...now, open }))} messages={sharing.messages} text={sharing.text} from={sharing.from}
          conversations={sendable} labels={countedLabels} accounts={accounts}
          sending={forwarding || broadcasting} onOpenChat={openChat}
          onSend={(conversationIds, requestId) => forward({ conversationIds, sourceMessageIds: sharing.messages.map(message => message.id ?? ''), requestId })}
          onSendText={(conversationIds, body) => broadcast({ conversationIds, body })}
        />
        <BroadcastDialog
          open={broadcastOpen && canSend} onOpenChange={setBroadcastOpen} accounts={selectedAccounts} conversations={sendable} labels={countedLabels} notice={notice}
          templates={templates} sending={broadcasting} onSend={(conversationIds, body) => broadcast({ conversationIds, body })} onOpenChat={openChat}
        />
        <ConfirmSheet
          open={doubt.open} title="Tin này có thể đã tới khách" busy={doubt.busy} confirm="Gửi lại" safe onConfirm={doubt.confirm} onClose={doubt.dismiss}
          body="Zalo chưa báo lại là đã nhận hay chưa. Mở Zalo xem cuộc chat này trước, nếu chưa thấy tin thì hãy gửi lại."
        />

        {phone && <AutomationScreen open={automationOpen} onClose={() => setAutomationOpen(false)} {...automationProps} />}
        <AutomationSettingsDialog
          open={settings.open && canManageAutomation} onOpenChange={open => setSettings(now => ({ ...now, open }))}
          section={settings.section} onSectionChange={section => setSettings({ open: true, section })}
          // Danh sách quá dài thì chỉ nick đang xem mới có đủ danh bạ và nhóm để chọn.
          accounts={nicks.query.data && (needsDirectory ? selectedAccounts : accounts)} preferredId={ownAccount?.id ?? accountConversations[0]?.accountId ?? undefined}
          conversations={searchable} loading={convQuery} labels={allLabels} saleAction={actions.saleAction}
        />
        {canManageTemplates && <TemplateManagerDialog open={templatesOpen} onOpenChange={setTemplatesOpen} />}
      </PlatesProvider>
    </MainLayout>
  );
}
