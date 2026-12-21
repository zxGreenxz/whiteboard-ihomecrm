import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { isZaloActionUnconfirmed, zaloActionErrorMessage, ZaloActionUnknownError } from '@/lib/zaloActionFeedback';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { useMemo, useState, useCallback, useRef } from 'react';
import { withMessageSenders } from '@/components/chat-zalo/messageSenders';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import MainLayout from '@/components/layout/MainLayout';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import ConversationList from '@/components/chat-zalo/ConversationList';
import ChatThread from '@/components/chat-zalo/ChatThread';
import InfoPanel from '@/components/chat-zalo/InfoPanel';
import AccountSwitcher from '@/components/chat-zalo/AccountSwitcher';
import ZaloWorkerBanner from '@/components/chat-zalo/ZaloWorkerBanner';
import ConnectZaloDialog from '@/components/chat-zalo/ConnectZaloDialog';
import BroadcastDialog from '@/components/chat-zalo/BroadcastDialog';
import ForwardMediaDialog from '@/components/chat-zalo/ForwardMediaDialog';
import ComposeNewDialog from '@/components/chat-zalo/ComposeNewDialog';
import { Link } from 'react-router-dom';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import LinkCustomerDialog from '@/components/chat-zalo/LinkCustomerDialog';
import TemplateManagerDialog from '@/components/chat-zalo/TemplateManagerDialog';
import SyncGroupsButton from '@/components/chat-zalo/SyncGroupsButton';
import { HistoryStatus, SavedHistory } from '@/components/chat-zalo/SavedHistory';
import AutomationSettingsDialog from '@/components/chat-zalo/automation/AutomationSettingsDialog';
import type { FilterKey, RightTab, ZaloConversation, ZaloMessage } from '@/components/chat-zalo/types';
import {
  CONV_LIMIT, useZaloGroupDirectory, useZaloConversations, useZaloMessages, useZaloGroupMembers, useSendZaloMessage, useMarkConversationRead,
  useZaloAutomations, useToggleAutomation, useZaloTemplates, useZaloRealtime,
  useZaloAccounts, useRequestConnect, useDisconnectAccount, useZaloWorkerStatus,
  useReactMessage, useRecallMessage, useLoadHistory,
  useMarkSalePartner, useZaloLabels, useBroadcast, useZaloOrgId,
} from '@/hooks/useZaloChat';
import { useActiveConversation, useConversationReply } from '@/hooks/chat-zalo/useActiveConversation';
import { useSendZaloMedia, useSendZaloSticker, type StickerItem } from '@/hooks/chat-zalo/useZaloMedia';
import { useForwardZaloMedia } from '@/hooks/chat-zalo/useForwardZaloMedia';
import { useSetConversationFlags, useStartChatByPhone, useDeleteMessageForMe, useThreadPresence } from '@/hooks/chat-zalo/useZaloConversationActions';
import { useMyPermissions, can } from '@/hooks/useMyPermissions';
import { conversationHasLabel, isTenantConversation, selectedZaloAccounts, zaloLabelKey } from '@/components/chat-zalo/conversationState';

/**
 * Trang Chat Zalo — workspace 3 cột (danh sách · khung chat · panel thông tin).
 * Khu chat của CÔNG TY (org-scoped): dữ liệu từ Supabase bảng zalo_* + realtime,
 * gửi qua RPC; media/voice/sticker qua bucket zalo-media + worker.
 */
export default function ChatZaloPage() {
  const orgId = useZaloOrgId();
  return <ChatZaloWorkspace key={orgId} />;
}

function ChatZaloWorkspace() {
  const { data: isWorkOwner } = useIsCompanyOwner();
  const changedIds = useRef<readonly string[] | null>(null);
  const convQuery = useZaloConversations(changedIds);
  const conversations = convQuery.data ?? [];
  const { data: automations = { broadcastOn: false, autoReplyOn: false } } = useZaloAutomations();
  const { data: templates = [] } = useZaloTemplates();
  const accountsQuery = useZaloAccounts();
  const { data: accounts = [] } = accountsQuery;
  // Nhịp tim worker: lỗi đọc (vd chưa áp migration) thì để undefined, không kết luận worker chết.
  const { data: workerStatus } = useZaloWorkerStatus();
  const { data: rawLabels = [] } = useZaloLabels();
  const labels = useMemo(() => rawLabels.map(label => ({ ...label, accountName: accounts.find(account => account.id === label.accountId)?.name })), [rawLabels, accounts]);
  const { data: perms } = useMyPermissions();
  const canSend = can(perms, 'chat_zalo', 'send');
  const canManageAutomation = can(perms, 'chat_zalo', 'manage_automation');
  const canManageTemplates = can(perms, 'chat_zalo', 'manage_templates');
  const markSale = useMarkSalePartner();
  const saleAction = canManageAutomation ? {
    toggle: (c: ZaloConversation) => markSale.mutate({ conversationId: c.id, isSale: !c.isSalePartner }),
    pending: markSale.isPending,
  } : undefined;
  const broadcastMut = useBroadcast();
  const forwardMediaMut = useForwardZaloMedia();
  const sendMut = useSendZaloMessage();
  const sendMediaMut = useSendZaloMedia();
  const sendStickerMut = useSendZaloSticker();
  const markRead = useMarkConversationRead();
  const toggleMut = useToggleAutomation();
  const requestConnect = useRequestConnect();
  const disconnect = useDisconnectAccount();
  const reactMut = useReactMessage();
  const recallMut = useRecallMessage();
  const loadHistoryMut = useLoadHistory();
  const flagsMut = useSetConversationFlags();
  const startChatMut = useStartChatByPhone();
  const deleteForMeMut = useDeleteMessageForMe();
  const { sendSeen, sendTyping } = useThreadPresence();

  // Chốt hội thoại mặc định + bỏ chọn khi đổi công ty (RT-OTHER-M2/7) — xem hook.
  const zaloOrgId = useZaloOrgId();

  const [rightTab, setRightTab] = useState<RightTab>('info');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [search, setSearch] = useState('');
  const [drafts,setDrafts] = useState<Record<string,string>>({});
  const [sendErrors,setSendErrors] = useState<Record<string,string>>({});
  const [mobileView, setMobileView] = useState<'list' | 'thread'>('list');
  const [infoOpen, setInfoOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);

  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [connectFailure,setConnectFailure] = useState<unknown>(null);
  const [recallNotices,setRecallNotices] = useState<Record<string,string>>({});
  const [recallBlocked,setRecallBlocked] = useState<Record<string,boolean>>({});
  const [connectOpen, setConnectOpen] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastInitial, setBroadcastInitial] = useState('');
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardMessages, setForwardMessages] = useState<ZaloMessage[]>([]);
  const [composeOpen, setComposeOpen] = useState(false);
  const [linkConv, setLinkConv] = useState<ZaloConversation | null>(null);
  const [templateManagerOpen, setTemplateManagerOpen] = useState(false);
  // Màn cài đặt tự động hoá — dialog cấp TRANG chứ không nằm trong InfoPanel:
  // InfoPanel được render hai lần (cột phải desktop + sheet mobile), để dialog
  // bên trong nó thì sẽ có hai bản cùng lúc, hai bộ state, hai lần nạp cấu hình.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  // Số tin chưa đọc CHỐT tại lúc mở thread — vẽ divider "Tin nhắn chưa đọc"
  const [unreadAtOpen, setUnreadAtOpen] = useState<Record<string, number>>({});

  const selectedAccounts = useMemo(() => selectedZaloAccounts(accounts, selectedIds), [accounts, selectedIds]);
  const selIds = useMemo(() => selectedAccounts.map(a => a.id), [selectedAccounts]);
  const needsDirectory = conversations.length >= CONV_LIMIT && selIds.length > 0;
  const directory = useZaloGroupDirectory(selIds, needsDirectory, selectedAccounts.length === 1);
  const accountConversations = useMemo(() => {
    const selected = new Set(selIds);
    const rows = conversations.filter(c => c.accountId ? selected.has(c.accountId) : selectedIds === null);
    // useQuery vẫn giữ data cũ khi bị tắt (ví dụ vừa thu hẹp quyền).
    if (!needsDirectory) return rows;
    const recentIds = new Set(rows.map(c => c.id));
    return rows.concat((directory.data ?? []).filter(c => c.accountId && selected.has(c.accountId) && !recentIds.has(c.id)));
  }, [conversations, selIds, selectedIds, needsDirectory, directory.data]);
  const sendableConversations = useMemo(() => accountConversations.filter(c => c.accountId && selectedAccounts.some(a => a.id === c.accountId)), [accountConversations, selectedAccounts]);
  const accountLabels = useMemo(() => labels.filter(l => selIds.includes(l.accountId)), [labels, selIds]);
  const [activeId, setActiveId] = useActiveConversation(accountConversations, zaloOrgId);
  const effectiveId = accountConversations.find(c => c.id === activeId)?.id ?? accountConversations[0]?.id ?? '';
  const { message: replyTarget, select: setReplyTarget, clearSent: clearSentReply } = useConversationReply(effectiveId);
  const draft = drafts[effectiveId] ?? '';
  const setDraft = (value:string) => setDrafts(previous=>({...previous,[effectiveId]:value}));
  const access = perms && accountsQuery.data ? JSON.stringify([
    perms.__superadmin, perms.chat_zalo, accounts.map(a => a.id).sort(),
  ]) : undefined;
  useZaloRealtime(effectiveId || undefined, changedIds, access);
  const msgQuery = useZaloMessages(effectiveId || undefined);
  const messages = msgQuery.data ?? [];

  const base = accountConversations.find(c => c.id === effectiveId);
  const recipientAccount = selectedAccounts.length === 1 ? selectedAccounts[0] : selectedAccounts.find(a => a.id === base?.accountId);
  const memberQuery = useZaloGroupMembers(base);
  const active = useMemo(() => base ? {
    ...base, messages: withMessageSenders(messages, base, conversations, accounts.find(account => account.id === base.accountId), memberQuery.data),
  } : undefined, [base, messages, conversations, accounts, memberQuery.data]);

  const activeLabel = labels.find(label => zaloLabelKey(label) === selectedLabel && selIds.includes(label.accountId));
  const labelKey = activeLabel ? zaloLabelKey(activeLabel) : null;
  const selectLabel = (key: string | null) => {
    const label = labels.find(item => zaloLabelKey(item) === key);
    if (label && !selIds.includes(label.accountId)) setSelectedIds([label.accountId]);
    setSelectedLabel(key);
  };

  // hermes-parity:begin zalo-conversations — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accountConversations.filter((c) => {
      if (!conversationHasLabel(c, labelKey)) return false;
      // Nhóm vừa đồng bộ hiện ở danh sách mặc định, kể cả khi chưa có tin.
      if (filter === 'contacts') { if (c.hasMessages || c.isGroup) return false; }
      else if (filter === 'saleGroups') { if (!c.isGroup || !c.isSalePartner) return false; }
      else if (!c.hasMessages && !(filter === 'all' && c.isGroup) && !q && !labelKey) return false;
      if (filter === 'unread' && c.unread <= 0 && !c.markedUnread) return false;
      if (filter === 'tenant' && !isTenantConversation(c)) return false;
      if (filter === 'lead' && !c.leadId) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.sub.toLowerCase().includes(q) ||
        (c.profile.room || '').toLowerCase().includes(q)
      );
    });
  }, [accountConversations, filter, search, labelKey]);
  // hermes-parity:end zalo-conversations

  const connectingAccount = connectingId ? accounts.find((a) => a.id === connectingId) || null : null;

  const onConnectNew = async () => {
    setConnectOpen(true);
    if (requestConnect.isPending || isZaloActionUnconfirmed(connectFailure)) return;
    setConnectingId(null); setConnectFailure(null);
    try { const acc = await requestConnect.mutateAsync({}); setConnectingId(acc.id); }
    catch(error) { setConnectFailure(error); }
  };
  const onReconnect = async (id: string) => {
    setConnectOpen(true);
    if (requestConnect.isPending || isZaloActionUnconfirmed(connectFailure)) return;
    setConnectingId(id); setConnectFailure(null);
    try { const acc = await requestConnect.mutateAsync({ accountId:id }); setConnectingId(acc.id); }
    catch(error) { setConnectFailure(error); }
  };

  const automationActive = (automations.broadcastOn ? 1 : 0) + (automations.autoReplyOn ? 1 : 0);

  const select = useCallback((id: string) => {
    const conv = accountConversations.find((c) => c.id === id);
    setUnreadAtOpen((prev) => ({ ...prev, [id]: conv?.unread || 0 }));
    setActiveId(id);
    setMobileView('thread');
    setReplyTarget(null);
    markRead.mutate(id);
    if (conv?.accountId) sendSeen(id); // báo "đã xem" sang Zalo (best-effort)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountConversations]);

  const send = () => {
    const text = draft.trim();
    if (!text || !active?.accountId || sendErrors[active.id] || !canSend) return;
    const reply = replyTarget && replyTarget.id
      ? {
          replyToMessageId: replyTarget.id,
          replyPreview: {
            name: replyTarget.dir === 'out' ? 'Bạn' : active.name,
            text: (replyTarget.text || replyTarget.label || '[Media]').slice(0, 120),
          },
        }
      : {};
    const conversationId=active.id;
    sendMut.mutate({ conversationId, body: text, ...reply }, {
      onSuccess: () => {
        setDrafts(previous => previous[conversationId]?.trim() === text ? {...previous,[conversationId]:''} : previous);
        clearSentReply();
      },
      onError: error => setSendErrors(previous=>({...previous,[conversationId]:actionErrorMessage(error,'Chưa xác nhận được kết quả tiếp nhận tin nhắn. Bản soạn được giữ; kiểm tra cuộc trò chuyện trước khi gửi thêm.')})),
    });
  };

  const sendMedia = async (kind: 'image' | 'file', files: File[], caption: string) => {
    if (!active?.accountId) throw new Error('Hội thoại chưa gắn tài khoản Zalo');
    return sendMediaMut.mutateAsync({
      conversationId: active.id,
      accountId: active.accountId,
      kind,
      attachments: files.map((f) => ({ file: f })),
      caption,
    });
  };

  const sendVoice = async (blob: Blob, durationMs: number, mime: string) => {
    if (!active?.accountId) throw new Error('Hội thoại chưa gắn tài khoản Zalo');
    const ext = mime.includes('mp4') ? 'm4a' : 'webm';
    const file = new File([blob], `voice_${Date.now()}.${ext}`, { type: mime });
    return sendMediaMut.mutateAsync({
      conversationId: active.id,
      accountId: active.accountId,
      kind: 'voice',
      attachments: [{ file, durationMs }],
    });
  };

  const sendSticker = (s: StickerItem) => {
    if (!active) return;
    sendStickerMut.mutate({ conversationId: active.id, sticker: s });
  };

  const toggleAutomation = (key: 'broadcastOn' | 'autoReplyOn') => {
    const kind = key === 'broadcastOn' ? 'broadcast_vacant' : 'auto_reply';
    const cur = key === 'broadcastOn' ? automations.broadcastOn : automations.autoReplyOn;
    toggleMut.mutate({ kind, enabled: !cur });
  };

  const errorBanner = (label: string, onRetry: () => void) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 14px', background: 'hsl(45 90% 95%)', borderBottom: '1px solid hsl(45 80% 85%)', fontSize: 12, color: 'hsl(30 60% 30%)' }}>
      <AlertTriangle size={13} />
      <span style={{ flex: 1 }}>{label}</span>
      <button onClick={onRetry} style={{ display: 'flex', alignItems: 'center', gap: 4, border: 'none', background: 'transparent', color: 'hsl(30 60% 30%)', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
        <RefreshCw size={12} />Thử lại
      </button>
    </div>
  );

  const switcher = (
    <QueryRegion
      label="tài khoản Zalo"
      queries={[accountsQuery]}
      // Khối xám đúng chỗ thanh chọn tài khoản (cùng lề/nền với AccountSwitcher).
      loading={<div style={{ padding: '10px 12px', borderBottom: '1px solid hsl(210 20% 93%)', background: 'hsl(152 35% 98%)' }}>
        <LoadingState label="tài khoản Zalo" variant="list" rows={1} className="py-0" onRetry={() => { void accountsQuery.refetch(); }} />
      </div>}
    >
    <AccountSwitcher
      accounts={accounts}
      selectedIds={selIds}
      onToggle={(id) => {
        if (activeLabel?.accountId === id && selIds.includes(id)) setSelectedLabel(null);
        setSelectedIds((prev) => {
          const base2 = prev ?? accounts.map((a) => a.id);
          return base2.includes(id) ? base2.filter((x) => x !== id) : [...base2, id];
        });
      }}
      onOnly={(id) => {
        if (activeLabel?.accountId !== id) setSelectedLabel(null);
        setSelectedIds([id]);
      }}
      onAll={() => setSelectedIds(null)}
      onConnectNew={onConnectNew}
      onReconnect={onReconnect}
      showAssignment={!!isWorkOwner}
      onDisconnect={canSend ? async (id) => {
        await disconnect.mutateAsync(id);
        const result = await accountsQuery.refetch();
        return !result.isError && result.data?.some(a => a.id === id && a.status === 'disconnected') === true;
      } : undefined}
      workerOffline={workerStatus ? !workerStatus.online : false}
    />
    {selectedAccounts.length === 1 && selectedAccounts[0] && (canSend || canManageAutomation) &&
      <div className="flex flex-wrap items-center justify-between px-3 pb-1">
        <SyncGroupsButton key={selectedAccounts[0].id} account={selectedAccounts[0]} showLabels />
        {!active && canManageAutomation && <button type="button" className="px-2 py-1 text-xs text-emerald-700" onClick={() => setSettingsOpen(true)}>Cài đặt chi tiết</button>}
      </div>}
    {selectedAccounts.length === 1 && <HistoryStatus account={selectedAccounts[0]} />}
    {isWorkOwner && <Link to="/my-day/ai?tab=settings" className="flex min-h-10 items-center px-3 text-xs font-semibold text-teal-800">Gán nick cho quản lý và cài AI →</Link>}
    <ZaloWorkerBanner status={workerStatus} accounts={selectedAccounts} onReconnect={(id) => { void onReconnect(id); }} />
    </QueryRegion>
  );

  return (
    <MainLayout fullBleed>
      <div className="flex h-full min-w-0">
        <ConversationList
          className={cn('w-full lg:w-[322px] lg:flex', mobileView === 'list' ? 'flex' : 'hidden')}
          conversations={filtered}
          totalCount={accountConversations.length}
          loading={convQuery.isLoading}
          activeId={effectiveId}
          filter={filter}
          search={search}
          automationActive={automationActive}
          onFilter={setFilter}
          onSearch={setSearch}
          onSelect={select}
          topSlot={switcher}
          labels={accountLabels}
          selectedLabel={labelKey}
          saleAction={saleAction}
          onSelectLabel={selectLabel}
          onBroadcast={canSend ? () => { setBroadcastInitial(''); setBroadcastOpen(true); } : undefined}
          onComposeNew={canSend ? () => setComposeOpen(true) : undefined}
          onTogglePin={(c) => flagsMut.mutate({ conversationId: c.id, pinned: !c.pinned })}
          onToggleMute={(c) => flagsMut.mutate({ conversationId: c.id, muted: !c.muted })}
          onToggleUnread={(c) => flagsMut.mutate({ conversationId: c.id, markedUnread: !c.markedUnread })}
          onLinkCrm={setLinkConv}
          errorBanner={convQuery.isError
            ? errorBanner(convQuery.data ? 'Mất kết nối — danh sách có thể cũ' : 'Không tải được hội thoại', () => convQuery.refetch())
            : needsDirectory && directory.isError ? errorBanner('Không tải được đầy đủ danh sách nhóm', () => directory.refetch()) : undefined}
        />

        {active && archiveId === active.id && <SavedHistory key={active.id} conv={active} contacts={accountConversations}
          account={recipientAccount} members={memberQuery.data} close={() => setArchiveId(null)} />}
        {active ? (
          <ChatThread
            className={cn('lg:flex', mobileView === 'thread' ? 'flex' : 'hidden')}
            conv={active}
            messagesQuery={msgQuery}
            canSend={canSend && !!active.accountId}
            draft={draft}
            templates={templates}
            onDraft={setDraft}
            onSend={send}
            sending={sendMut.isPending}
            sendBlocked={!!sendErrors[effectiveId]}
            sendError={sendErrors[effectiveId]}
            onClearUnconfirmed={() => { setSendErrors(previous=>({...previous,[effectiveId]:''}));setDraft('');setReplyTarget(null); }}
            onPickTemplate={(body) => setDraft(body)}
            onBack={() => setMobileView('list')}
            onOpenInfo={() => setInfoOpen(true)}
            canLoadHistory={active.isGroup && !!active.accountId}
            onHistory={active.accountId ? () => setArchiveId(active.id) : undefined}
            loadingHistory={loadHistoryMut.isPending}
            onLoadHistory={() => loadHistoryMut.mutate({ conversationId: active.id })}
            onReact={(id, emoji) => reactMut.mutate({ messageId: id, emoji, conversationId: active.id })}
            actionNotice={[recallNotices[active.id], active.isGroup && memberQuery.isError ? 'Chưa tải được thông tin thành viên nhóm. Hãy tải lại trang để thử lại.' : ''].filter(Boolean).join(' ')}
            onRecall={(id) => {
              if(recallMut.isPending || recallBlocked[id]) return;
              const conversationId=active.id;
              setRecallBlocked(previous=>({...previous,[id]:true}));
              recallMut.mutate({messageId:id,conversationId},{
                onSuccess:()=>setRecallNotices(previous=>({...previous,[conversationId]:'Đã tiếp nhận yêu cầu thu hồi tin nhắn. Chưa xác nhận kết quả thu hồi trên Zalo.'})),
                onError:error=>{setRecallNotices(previous=>({...previous,[conversationId]:zaloActionErrorMessage(error,'thu hồi tin nhắn')}));if(!isZaloActionUnconfirmed(error))setRecallBlocked(previous=>({...previous,[id]:false}));},
              });
            }}
            onShare={(m, album) => {
              if (m.type && ['image', 'video', 'voice', 'file'].includes(m.type)) {
                setForwardMessages(album?.length ? album : [m]);
                setForwardOpen(true);
                return;
              }
              const content = m.text && m.text.trim() ? m.text : (m.mediaUrl || m.label || '[Nội dung]');
              setBroadcastInitial(content);
              setBroadcastOpen(true);
            }}
            onReply={setReplyTarget}
            onDelete={(id) => deleteForMeMut.mutate({ messageId: id, conversationId: active.id })}
            replyTo={replyTarget ? {
              name: replyTarget.dir === 'out' ? 'Bạn' : active.name,
              text: (replyTarget.text || replyTarget.label || '[Media]').slice(0, 120),
            } : null}
            onCancelReply={() => setReplyTarget(null)}
            onSendMedia={sendMedia}
            mediaSending={sendMediaMut.isPending && sendMediaMut.variables?.conversationId === active.id}
            onSendVoice={sendVoice}
            voiceSending={sendMediaMut.isPending && sendMediaMut.variables?.conversationId === active.id}
            onSendSticker={sendSticker}
            unreadAtOpen={unreadAtOpen[active.id] || 0}
            onTyping={() => sendTyping(active.id)}
            onManageTemplates={canManageTemplates ? () => setTemplateManagerOpen(true) : undefined}
          />
        ) : (
          <section className="flex-1 min-w-0 hidden lg:flex items-center justify-center text-muted-foreground" style={{ background: 'hsl(160 20% 98.5%)' }}>
            {/* Đang tải: cột danh sách đã hiện khối xám, khung chat để trống — không chữ "Đang tải". */}
            {convQuery.isLoading ? null
              : convQuery.isError ? 'Không tải được hội thoại — kiểm tra kết nối rồi thử lại'
              : 'Chưa có hội thoại — kết nối Zalo để bắt đầu'}
          </section>
        )}

        {active && (
          <>
            <InfoPanel
              className="hidden lg:flex w-full lg:w-[330px]"
              conv={active}
              tab={rightTab}
              onTab={setRightTab}
              automations={automations}
              onToggle={toggleAutomation}
              templates={templates}
              conversations={conversations}
              onOpenSettings={() => setSettingsOpen(true)}
              onLinkCrm={setLinkConv}
              canManageAutomation={canManageAutomation}
              onManageTemplates={canManageTemplates ? () => setTemplateManagerOpen(true) : undefined}
            />
            <Sheet open={infoOpen} onOpenChange={setInfoOpen}>
              <SheetContent side="right" className="p-0 w-[330px] max-w-[90vw]" aria-describedby={undefined}>
                <SheetTitle className="sr-only">Thông tin và tự động hoá hội thoại</SheetTitle>
                <div className="h-full">
                  <InfoPanel
                    className="flex w-full h-full"
                    conv={active}
                    tab={rightTab}
                    onTab={setRightTab}
                    automations={automations}
                    onToggle={toggleAutomation}
                    templates={templates}
                    conversations={conversations}
                    // Đóng sheet TRƯỚC khi mở dialog: hai lớp modal lồng nhau
                    // (Sheet + Dialog của Radix) tranh nhau focus trap, và trên
                    // màn hẹp thì dialog rộng 880px nằm dưới sheet 330px là
                    // không đọc được.
                    onOpenSettings={() => { setInfoOpen(false); setSettingsOpen(true); }}
                    onLinkCrm={setLinkConv}
                    canManageAutomation={canManageAutomation}
                    onManageTemplates={canManageTemplates ? () => { setInfoOpen(false); setTemplateManagerOpen(true); } : undefined}
                  />
                </div>
              </SheetContent>
            </Sheet>
          </>
        )}
      </div>

      <ConnectZaloDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        account={connectingAccount}
        requestError={connectFailure} pending={requestConnect.isPending}
        onRefresh={() => void accountsQuery.refetch()}
        onRetry={() => connectingId ? void onReconnect(connectingId) : void onConnectNew()}
      />

      <ForwardMediaDialog
        open={forwardOpen && canSend}
        onOpenChange={setForwardOpen}
        messages={forwardMessages}
        conversations={sendableConversations}
        labels={accountLabels}
        accountNames={Object.fromEntries(accounts.map(account => [account.id, account.name]))}
        sending={forwardMediaMut.isPending}
        onSend={(ids, requestId) => forwardMediaMut.mutateAsync({
          conversationIds: ids,
          sourceMessageIds: forwardMessages.map(message => message.id ?? ''),
          requestId,
        })}
      />

      <BroadcastDialog
        open={broadcastOpen && canSend}
        onOpenChange={setBroadcastOpen}
        accounts={selectedAccounts}
        conversations={sendableConversations}
        labels={accountLabels}
        initialMessage={broadcastInitial}
        sending={broadcastMut.pendingInScope}
        onSend={(ids, body) => broadcastMut.mutateAsync({ conversationIds: ids, body })}
      />

      <ComposeNewDialog
        open={composeOpen}
        onOpenChange={setComposeOpen}
        accounts={selectedAccounts}
        conversations={sendableConversations}
        finding={startChatMut.isPending}
        error={startChatMut.error}
        onReadPending={startChatMut.error instanceof ZaloActionUnknownError && startChatMut.error.jobId ? () => {
          const jobId=(startChatMut.error as ZaloActionUnknownError).jobId;
          startChatMut.mutate({accountId:startChatMut.variables?.accountId??'',phone:startChatMut.variables?.phone??'',jobId},{onSuccess:conversationId=>{setComposeOpen(false);select(conversationId);}});
        } : undefined}
        onStart={(accountId, phone) => startChatMut.mutate({ accountId, phone }, {
          onSuccess: (conversationId) => { setComposeOpen(false); select(conversationId); },
        })}
        onOpenExisting={(id) => { setComposeOpen(false); select(id); }}
      />

      <LinkCustomerDialog open={!!linkConv} onOpenChange={(v) => !v && setLinkConv(null)} conv={linkConv} />

      {/* Cấu hình tự động hoá theo TỔ CHỨC — không phụ thuộc hội thoại đang mở,
          nên render ở cấp trang và không nằm trong nhánh `active &&`. */}
      <AutomationSettingsDialog
        key={zaloOrgId + ":" + (recipientAccount?.id ?? '')}
        account={recipientAccount}
        open={settingsOpen && canManageAutomation}
        saleAction={saleAction}
        onOpenChange={setSettingsOpen}
        conversations={sendableConversations}
        labels={accountLabels}
      />

      {canManageTemplates && (
        <TemplateManagerDialog open={templateManagerOpen} onOpenChange={setTemplateManagerOpen} />
      )}
    </MainLayout>
  );
}
