// Điều phối ô ghi nhanh trong Ví cá nhân: tin nhắn/ảnh ⇒ thẻ nháp ⇒ AI bổ sung ⇒ lưu.
//
//   Chữ  — bộ đọc máy dựng thẻ NGAY; thẻ nào còn mơ hồ mới gọi AI, mỗi thẻ một lượt bằng chính đoạn câu
//          của nó (thẻ gom theo toà/phòng nên không đắp được một kết quả AI cho cả tin). AI về muộn chỉ
//          điền ô người dùng chưa sửa. Thẻ công ty đủ tiền + toà, chỉ thiếu hạng mục ⇒ câu lệnh rút gọn
//          chỉ hỏi hạng mục (onlyCategoriesMissing).
//   Ảnh  — nén vừa ngân sách proxy ⇒ AI đọc ⇒ một thẻ. AI hỏng vẫn ra thẻ trống để nhập tay. Ảnh khoản
//          công ty giữ lại để tải lên làm chứng từ khi lưu; ảnh khoản cá nhân bỏ ngay.
//   Lưu  — tải ảnh MỘT lần (URL giữ trên thẻ), khoá chống trùng theo id thẻ, chặn bấm hai lần; ví cá
//          nhân nhớ số khoản đã ghi để gửi lại không ghi trùng.
//   AI tắt / không quyền / hết lượt (hoặc lỗi liên tục) ⇒ tắt AI cho phiên này; nhập tay luôn chạy.
//   Thẻ chưa lưu được giữ qua lần tải lại trang (feedStorage), theo người + công ty.

import { useCallback, useEffect, useRef, useState } from "react";
import { makeCopilotFetch, newTaskId } from "@/copilot/copilotConfig";
import { compressImage } from "@/lib/imageCompress";
import { resolvePersonalDraft } from '@/lib/quickEntry/personalRefs';
import type { AiResult } from "@/lib/quickEntry/aiSchema";
import { encodeWithinBudget } from "@/lib/quickEntry/billImage";
import type { CardStatus } from "@/lib/quickEntry/cardStatus";
import {
  applyAiCategories,
  applyPaymentSelection,
  draftsFromBill,
  splitDraftTypes,
  draftsFromText,
  enrichFromAi,
  LINES_EDITED,
  syncName,
  type ComposeContext,
  type DraftState,
} from "@/lib/quickEntry/compose";
import { composeWithSuggestions, noSuggestion } from "@/lib/quickEntry/sharedRules";
import { validateDraft, type DraftMode } from "@/lib/quickEntry/draft";
import { classifyAiError, type AiErrorView } from "@/lib/quickEntry/errors";
import { deserializeCards, draftsKey, otherUsersKeys, serializeCards } from "@/lib/quickEntry/feedStorage";
import { loadDraftPhoto, removeDraftPhoto, storeDraftPhoto } from "@/lib/quickEntry/draftPhotos";
import { DEPOSIT_ROOM_REQUIRED_MESSAGE, depositTypeIdSet, needsDepositRoom } from "@/lib/depositRoomRule";
import {
  buildCategoryOnlyMessages,
  buildQuickEntryMessages,
  MAX_CATEGORY_LINES,
  MAX_PROMPT_CATEGORIES,
  promptBuildingCodes,
  type PromptCategory,
} from "@/lib/quickEntry/prompt";
import { resolveBuildingRoom } from "@/lib/quickEntry/resolve";
import {
  readCategoriesWithAi,
  readWithAi,
  transcribeAudio,
  type AiCategories,
  type AiRead,
  type TranscribeResult,
} from "./quickEntryAi";
import { rememberAccount, type QuickEntryRefs } from "./useQuickEntryRefs";
import { useQuickEntrySave, type SaveOutcome } from "./useQuickEntrySave";
import type { RecordedAudio } from "./useVoiceRecorder";

const AI_TIMEOUT_MS = 60_000;
const STT_TIMEOUT_MS = 45_000;
/** Lỗi tạm thời liền nhau tới mức này thì thôi gọi AI trong phiên (tránh mỗi tin một lần chờ lỗi). */
const MAX_AI_FAILURES = 3;

const EMPTY_AI: AiResult = {
  items: [],
  total_vnd: null,
  date: null,
  vendor: null,
  building_mention: null,
  room_mention: null,
  customer_code: null,
  period_start: null,
  period_end: null,
};

const NOTHING_FOUND = "Chưa thấy khoản chi nào trong câu này. Thử: “sơn 300k” hoặc “102LVT bóng đèn 60k”.";
const BUILDING_HINT = "Câu có nhắc toà nhà. Nếu là chi của công ty, chuyển sang “Công ty” rồi gửi lại.";
const AI_STOPPED = "AI lỗi liên tục nên tạm nhập tay trong phiên này. Tải lại trang để thử AI lại.";
/** Ghi trên từng tin chữ (có nút riêng), nên câu phải còn đúng cả khi sau đó AI bật lại hoặc tắt hẳn. */
const AI_SKIPPED_TEXT = "AI vừa lỗi liên tục nên chưa đọc câu này. Thử lại hoặc nhập tay.";
/** Giữ lời nhắc chọn nhầm nơi ghi khi dòng ghi chú đổi theo kết quả AI. */
const keepHint = (previous: string | null, next: string | null): string | null =>
  [previous?.startsWith(BUILDING_HINT) ? BUILDING_HINT : null, next].filter(Boolean).join(" ") || null;

export interface FeedMessage {
  id: string;
  kind: "text" | "photo" | "restored";
  text: string | null;
  previewUrl: string | null;
  cardIds: string[];
  reading: boolean;
  note: string | null;
  /** Lần đọc AI gần nhất của tin chữ hỏng vì lỗi tạm thời ⇒ hiện nút "Thử AI lại". */
  aiRetry: boolean;
}

export interface FeedCard {
  needsPhoto?: boolean;
  id: string;
  state: DraftState;
  status: CardStatus;
  /** Mô hình AI đã đọc thẻ (null = chỉ bộ đọc máy). */
  aiModel: string | null;
  /** Ảnh khoản công ty, tải lên khi lưu. Khoản cá nhân luôn null. */
  photo: File | null;
  previewUrl: string | null;
  personalDone: number;
}

interface Feed {
  scope: string | null;
  messages: FeedMessage[];
  cards: Record<string, FeedCard>;
}

/**
 * Thẻ còn chỗ cho AI giúp: thiếu tiền; công ty thiếu toà hoặc hạng mục chưa chắc; cá nhân thiếu danh
 * mục. Hạng mục "chắc" = khoá theo cụm phí/mã khách hàng (`locked`) hoặc người dùng tự chọn (`touched`).
 */
export function needsAi(s: DraftState): boolean {
  // Đã bỏ dòng ⇒ câu gốc không còn khớp các dòng, AI không ghép vào thẻ nữa (enrichFromAi) — đừng gọi.
  if (s.touched.includes(LINES_EDITED)) return false;
  const d = s.draft;
  if(d.entrySource === 'personal_wallet' && !d.paymentKind) return true;
  if (d.lines.some((l) => !(l.amount > 0))) return true;
  if (d.mode === "company") {
    const settled = (i: number) => s.locked.includes(`lines.${i}.categoryId`) || s.touched.includes(`lines.${i}.categoryId`);
    return !d.buildingId || d.lines.some((l, i) => !l.categoryId || !settled(i));
  }
  return d.lines.some((l) => !l.personalCategoryId);
}

/**
 * Thẻ công ty đã đủ tiền + toà, chỉ còn hạng mục chưa chắc ⇒ hỏi AI bằng câu lệnh RÚT GỌN (chỉ hạng
 * mục — đo 02/10/2026: nhanh hơn câu lệnh đầy đủ ~0,7 giây, không kém chính xác).
 */
export function onlyCategoriesMissing(s: DraftState): boolean {
  const d = s.draft;
  // Câu lệnh rút gọn chỉ gửi tối đa MAX_CATEGORY_LINES dòng — thẻ dài hơn thì AI trả thiếu phần tử, luôn
  // sai khuôn ⇒ dùng câu lệnh đầy đủ.
  return (
    d.mode === "company" &&
    (d.entrySource !== 'personal_wallet' || !!d.paymentKind) &&
    !!d.buildingId &&
    d.lines.length > 0 &&
    d.lines.length <= MAX_CATEGORY_LINES &&
    d.lines.every((l) => l.amount > 0) &&
    needsAi(s)
  );
}

const editable = (c: FeedCard) => c.status.kind === "draft" || c.status.kind === "rejected";

export interface ManualPersonalValues {
  amount: number;
  date: string;
  type: 'INCOME' | 'EXPENSE';
  walletId: string;
  categoryId: string;
  description: string;
}

function statusOf(out: SaveOutcome): CardStatus {
  if (out.kind === "saved") return { kind: "saved", code: out.code, approvalStatus: out.approvalStatus, message: out.message };
  return { kind: out.kind, message: out.message };
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const timeout = (ms: number): AbortSignal | undefined =>
  typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Không đọc được ảnh."));
    reader.readAsDataURL(blob);
  });
}

function objectUrl(file: File): string | null {
  let url: string | null = null;
  try {
    url = URL.createObjectURL(file);
  } catch {
    // Môi trường không tạo được URL xem trước ⇒ thẻ chỉ thiếu ảnh nhỏ; ảnh vẫn gửi AI đọc và vẫn
    // tải lên làm chứng từ khi lưu (đi bằng File, không bằng URL này).
  }
  return url;
}

export function useQuickEntryFeed(opts: {
  refs: QuickEntryRefs;
  userId: string | null;
  today: string;
  entrySource?: 'personal_wallet';
}) {
  const { refs, userId, today } = opts;
  const orgId = refs.orgId;
  const scope = userId ? draftsKey(userId, `${orgId??'personal'}${opts.entrySource === 'personal_wallet' ? ':wallet' : ''}`) : null;
  const scopeRef=useRef(scope);scopeRef.current=scope;
  const aiScope = useRef({ scope, epoch: 0 });
  if (aiScope.current.scope !== scope) aiScope.current = { scope, epoch: aiScope.current.epoch + 1 };
  const aiEpoch = aiScope.current.epoch;
  const save = useQuickEntrySave(orgId);

  const [feed, setFeed] = useState<Feed>({ scope: null, messages: [], cards: {} });
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const [aiOff, setAiOff] = useState<AiErrorView | null>(null);
  const aiOffRef = useRef<AiErrorView | null>(null);
  const [voiceOff, setVoiceOff] = useState<AiErrorView | null>(null);
  const failures = useRef({ read: 0, voice: 0 });
  const inflight = useRef(new Set<string>());
  const urls = useRef(new Set<string>());
  const [storageError, setStorageError] = useState<string | null>(null);
  const batchScope = useRef<string | null>(null);
  const [savingBatch, setSavingBatch] = useState<string | null>(null);
  useEffect(() => {
    scopeRef.current = scope;
    return () => { scopeRef.current = null; };
  }, [scope]);

  // Mở trang / đổi công ty: dọn nháp của người khác trên máy, nạp nháp của chính mình.
  useEffect(() => {
    aiOffRef.current = null;
    setAiOff(null);
    setVoiceOff(null);
    failures.current = { read: 0, voice: 0 };
    setStorageError(null);
    if (!scope || !userId) {setFeed({scope:null,messages:[],cards:{}});return;}
    let restored: ReturnType<typeof deserializeCards> = [];
    try {
      for (const k of otherUsersKeys(Object.keys(localStorage), userId)) {
        localStorage.removeItem(k);
        if (k.endsWith(':wallet')) void removeDraftPhoto(k);
      }
      restored = deserializeCards(localStorage.getItem(scope), Date.now());
    } catch {
      // trình duyệt chặn lưu trữ ⇒ bắt đầu trống
    }
    const cards: Record<string, FeedCard> = {};
    for (const c of restored) {
      cards[c.state.draft.id] = {
        needsPhoto: c.needsPhoto,
        id: c.state.draft.id,
        state: c.state,
        status: c.status,
        aiModel: null,
        photo: null,
        previewUrl: null,
        personalDone: c.personalDone,
      };
    }
    const messages: FeedMessage[] = restored.length
      ? [
          {
            id: crypto.randomUUID(),
            kind: "restored",
            text: null,
            previewUrl: null,
            cardIds: Object.keys(cards),
            reading: false,
            note: "Các thẻ chưa lưu từ lần trước.",
            aiRetry: false,
          },
        ]
      : [];
    setFeed({ scope, messages, cards });
    let active = true;
    for (const card of Object.values(cards)) {
      if (!card.needsPhoto || card.state.draft.attachmentUrls.length) continue;
      void loadDraftPhoto(scope, card.id).then(file => {
        if (!active || !file) return;
        const previewUrl = objectUrl(file);
        if (previewUrl) urls.current.add(previewUrl);
        setFeed(f => f.scope === scope && f.cards[card.id]
          ? { ...f, cards: { ...f.cards, [card.id]: { ...f.cards[card.id], photo: file, previewUrl } } } : f);
      }).catch(() => { /* saveCard retries the read before submitting. */ });
    }
    return () => { active = false; };
  }, [scope, userId]);

  useEffect(()=>{
    if(!refs.personalReady)return;
    setFeed(f=>{
      if(f.scope!==scope)return f;
      let changed=false;const cards={...f.cards};
      for(const [id,c] of Object.entries(cards)){
        if(!editable(c))continue;
        const draft=resolvePersonalDraft(c.state.draft,refs.personalWallets,refs.personalCategories);
        if(JSON.stringify(draft)===JSON.stringify(c.state.draft))continue;
        changed=true;cards[id]={...c,state:{...c.state,draft}};
      }
      return changed?{...f,cards}:f;
    });
  },[scope,refs.personalReady,refs.personalWallets,refs.personalCategories]);

  // Restored drafts are resolved against the currently loaded configuration; manual choices stay locked.
  useEffect(()=>{
    if(opts.entrySource !== 'personal_wallet')return;
    setFeed(f=>{
      if(f.scope!==scope)return f;
      let changed=false;const cards={...f.cards};
      for(const [id,card] of Object.entries(cards)){
        if(!editable(card)||(card.state.draft.mode==='personal'?!refs.personalReady:!refs.companyReady))continue;
        const state=applyPaymentSelection(card.state,ctxFor(card.state.draft.mode));
        if(JSON.stringify(state)===JSON.stringify(card.state))continue;
        changed=true;cards[id]={...card,state};
      }
      return changed?{...f,cards}:f;
    });
  },[scope,opts.entrySource,refs.personalReady,refs.companyReady,refs.personalWallets,refs.companyWallets,refs.cashbooks]);

  // Storage of the request precedes the network call. A reload may happen before React persists
  // the card's saving status: recover the exact pending rows and lock that card as well.
  const pendingPersonal=save.pendingPersonalRequests;
  useEffect(()=>{
    if(!pendingPersonal?.length)return;
    setFeed(f=>{
      if(f.scope!==scope)return f;
      let changed=false;const cards={...f.cards};
      for(const [id,c] of Object.entries(cards)){
        if(c.state.draft.mode!=='personal'||!editable(c))continue;
        const request=pendingPersonal.find(p=>p.ownerId===userId&&p.requestKey===(c.state.draft.personalRequestKey??id));
        // The manual editor has already registered this exact operation for replay.
        // If a reload interrupted removal of its draft, only the pending request should remain.
        if (request?.payload.action === "transaction.create") {
          delete cards[id];
          changed = true;
          continue;
        }
        const rows=request?.payload.action==='transaction.batch'?request.payload.rows:undefined;
        if(!rows?.length)continue;
        changed=true;cards[id]={...c,status:{kind:'unknown',message:'Yêu cầu đang chờ xác nhận. Chỉ gửi lại nguyên nội dung đã gửi.'},state:{...c.state,draft:{...c.state.draft,personalProtocol:1,personalRequestKey:request!.requestKey,date:rows[0].txn_date,personalWalletId:rows[0].wallet_id,transactionType:rows[0].type,lines:rows.map(row=>({description:row.description??'',amount:row.amount,transactionType:row.type,personalCategoryId:row.category_id,personalCategory:null,categoryId:null,periodStart:null,periodEnd:null}))}}};
      }
      if (!changed) return f;
      const messages = f.messages.flatMap(m => {
        if (m.cardIds.every(id => cards[id])) return [m];
        const cardIds = m.cardIds.filter(id => cards[id]);
        return cardIds.length ? [{ ...m, cardIds }] : [];
      });
      return { ...f, cards, messages };
    });
  },[scope,userId,pendingPersonal]);

  // Ghi nháp sau mỗi thay đổi (chỉ khi nháp đang hiện đúng là của người + công ty hiện tại).
  useEffect(() => {
    if (!feed.scope || feed.scope !== scope) return;
    const list = feed.messages.flatMap(m => m.cardIds).map(id => feed.cards[id]).filter((c): c is FeedCard => !!c)
      .map((c) => ({ state: c.state, status: c.status, personalDone: c.personalDone, needsPhoto: c.needsPhoto }));
    try {
      const raw = serializeCards(list, Date.now());
      if (raw) localStorage.setItem(feed.scope, raw);
      else localStorage.removeItem(feed.scope);
      setStorageError(null);
    } catch {
      setStorageError("Chưa giữ được nháp trên thiết bị. Giữ trang mở đến khi lưu xong.");
    }
  }, [feed, scope]);

  useEffect(() => {
    const created = urls.current;
    return () => {
      for (const u of created) URL.revokeObjectURL(u);
    };
  }, []);

  const patchCard = useCallback((id: string, fn: (c: FeedCard) => FeedCard) => {
    setFeed((f) => (f.scope===scope && f.cards[id] ? { ...f, cards: { ...f.cards, [id]: fn(f.cards[id]) } } : f));
  }, [scope]);
  const patchMessage = useCallback((id: string, fn: (m: FeedMessage) => FeedMessage) => {
    setFeed((f) => f.scope!==scope?f:({ ...f, messages: f.messages.map((m) => (m.id === id ? fn(m) : m)) }));
  }, [scope]);
  const addEntry = useCallback((message: FeedMessage, cards: FeedCard[]) => {
    setFeed((f) => f.scope!==scope?f:({
      ...f,
      messages: [message, ...f.messages],
      cards: { ...f.cards, ...Object.fromEntries(cards.map((c) => [c.id, c])) },
    }));
  }, [scope]);

  /** An empty company form uses the same permission guard, persistence and writer as reviewed drafts. */
  const addManual = (mode: DraftMode, personalValues?: ManualPersonalValues, id: string = crypto.randomUUID()): string | null => {
    if (
      !userId ||
      scopeRef.current !== scope ||
      (mode === "company"
        ? !refs.canCompany || !refs.companyReady
        : !refs.canPersonal || !refs.personalReady)
    )
      return null;
    const state: DraftState = {
      draft: {
        id,
        mode,
        createdAt: Date.now(),
        ...(opts.entrySource ? {entrySource:opts.entrySource, ...(mode === 'company' ? {companyOrganizationId:orgId ?? undefined, companyWalletId:null} : {})} : {}),
        date: today,
        name: "",
        vendor: null,
        buildingId: null,
        roomId: null,
        accountId: null,
        attachmentUrls: [],
        transactionType: "EXPENSE",
        ...(mode === "personal"
          ? {
              personalWalletId:
                opts.entrySource === 'personal_wallet' ? null : refs.personalWallets.find((w) => w.is_default)?.id ??
                refs.personalWallets[0]?.id ??
                null,
              personalProtocol: 1 as const,
              personalRequestKey: id,
            }
          : {}),
        lines: [
          {
            description: "",
            amount: 0,
            categoryId: null,
            personalCategory: null,
            periodStart: null,
            periodEnd: null,
          },
        ],
      },
      touched: [],
      locked: [],
      flags: [],
      buildingCandidates: [],
      source: "text",
      sourceText: "",
    };
    if (mode === "personal" && personalValues) {
      const v = personalValues;
      Object.assign(state.draft, { date: v.date, name: v.description, transactionType: v.type, personalWalletId: v.walletId || null });
      Object.assign(state.draft.lines[0], { description: v.description, amount: v.amount, transactionType: v.type, personalCategoryId: v.categoryId || null });
      state.touched = ["personalWalletId", "transactionType", "lines.0.personalCategoryId"];
    }
    const message: FeedMessage = {
      id, kind: "restored", text: null, previewUrl: null, cardIds: [id],
      reading: false, note: null, aiRetry: false,
    };
    const card: FeedCard = {
      id, state, status: { kind: "draft" }, aiModel: null, photo: null, previewUrl: null, personalDone: 0,
    };
    setFeed(f => {
      if (f.scope !== scope) return f;
      const previous = f.cards[id];
      if (previous && !editable(previous)) return f;
      const next = previous ? { ...card, state: { ...state, draft: { ...state.draft, createdAt: previous.state.draft.createdAt } } } : card;
      return { ...f, messages: previous ? f.messages : [message, ...f.messages], cards: { ...f.cards, [id]: next } };
    });
    return id;
  };

  // Hai đường AI chạy trên hai nhà cung cấp (đọc: 9router; giọng: OpenRouter) nên tắt RIÊNG: một bên
  // hỏng không kéo bên kia. Chỉ "không có quyền" và "hết lượt" tắt cả hai — máy chủ xét chung.
  const offRead = useCallback((e: AiErrorView) => {
    aiOffRef.current = e;
    setAiOff(e);
  }, []);
  const offVoice = useCallback((e: AiErrorView) => setVoiceOff(e), []);
  const noteAiError = useCallback(
    (e: AiErrorView, channel: "read" | "voice") => {
      // Missing context is recoverable; a response from an earlier login/company cannot disable this one.
      if (aiScope.current.epoch !== aiEpoch || e.kind === "organization_required") return;
      const both = e.kind === "not_permitted" || e.kind === "daily_cap";
      if (both || e.kind === "disabled") {
        if (both || channel === "read") offRead(e);
        if (both || channel === "voice") offVoice(e);
        return;
      }
      // Đã tắt hẳn (hết lượt…) thì lỗi tạm về muộn không được đổi thành "ngắt tạm".
      if (channel === "read" && aiOffRef.current?.retryable === false) return;
      failures.current[channel] += 1;
      if (failures.current[channel] >= MAX_AI_FAILURES) {
        // retryable: tự ngắt vì lỗi tạm thời ⇒ người dùng bấm "Thử AI lại" vẫn được gọi (xem retryAi).
        const off: AiErrorView = { ...e, message: AI_STOPPED, retryable: true };
        if (channel === "read") offRead(off);
        else offVoice(off);
      }
    },
    [offRead, offVoice, aiEpoch],
  );

  /** AI vừa đọc được ⇒ đếm lại từ đầu và bật lại nếu đang ngắt vì lỗi tạm (kể cả khi thẻ khác lỗi trước nó). */
  const noteAiRead = () => {
    if (aiScope.current.epoch !== aiEpoch) return;
    failures.current.read = 0;
    if (aiOffRef.current?.retryable) {
      aiOffRef.current = null;
      setAiOff(null);
    }
  };

  const fetchImpl = useCallback(
    (input: string, init: RequestInit) => makeCopilotFetch("quick_entry", newTaskId("qe"), orgId)(input, init),
    [orgId],
  );

  const ctxFor = (mode: DraftMode): ComposeContext => ({
    today,
    mode,
    entrySource:opts.entrySource,
    companyOrganizationId:orgId ?? undefined,
    createdAt:Date.now(),
    paymentWallets: mode === 'company'
      ? (refs.companyWallets ?? []).filter(w => w.can_use && refs.cashbooks.some(c => c.id === w.account_id))
          .map(w => ({id:w.id,kind:w.kind,accountId:w.account_id,hidden:w.hidden,isPreferred:w.is_preferred}))
      : refs.personalWallets.map(w => ({id:w.id,kind:w.kind,hidden:w.hidden,isPreferred:w.is_preferred})),
    refs: refs.resolveRefs,
    categories: refs.categories,
    personalCategoryRefs:(refs.personalCategories??[]).filter(c=>!c.hidden),
    personalWalletId:(refs.personalWallets??[]).find(w=>w.is_default)?.id??null,
    newId: () => crypto.randomUUID(),
    defaultAccountFor: refs.defaultAccountFor,
    // Gợi ý hạng mục chỉ có trong composeShared (một lần gọi hàm SQL cho cả lô); AI bổ sung không gợi ý lại.
    suggestCategory: noSuggestion,
  });

  /** Ghép thẻ với gợi ý hạng mục của ie_category_suggest_v1 (dùng chung với Hermes). RPC lỗi (ném ngay hay trả lỗi) ⇒ ghép
   *  không gợi ý (AI / người dùng chọn hạng mục), không chặn tin. */
  const composeShared = <T>(ctx: ComposeContext, run: (c: ComposeContext) => T): Promise<T> =>
    composeWithSuggestions(
      (suggest) => run({ ...ctx, suggestCategory: suggest }),
      (requests) => Promise.resolve().then(() => refs.suggestCategories(requests)).catch(() => new Map()),
    );

  const promptCategories = (ctx: ComposeContext): PromptCategory[] =>
    ctx.categories.map((c) => ({ name: c.name, type:c.type==='income'?'INCOME':'EXPENSE', group: c.category, note: c.description, keywords: c.keywords }));

  const askAi = async (ctx: ComposeContext, input: { text?: string; imageDataUrl?: string }): Promise<AiRead> => {
    const company = ctx.mode === "company";
    const categories = company ? promptCategories(ctx) : (ctx.personalCategoryRefs ?? []).map(c => ({name:c.name,type:c.type}));
    const messages = buildQuickEntryMessages({
      today: ctx.today,
      mode: ctx.mode,
      categories,
      buildingCodes: company ? promptBuildingCodes(ctx.refs.buildings) : [],
      text: input.text ?? null,
      imageDataUrl: input.imageDataUrl ?? null,
    });
    try {
      const r = await readWithAi({
        application: company ? undefined : "wallet_read",
        messages,
        categoryCount: categories.length,
        fetchImpl,
        signal: timeout(AI_TIMEOUT_MS),
      });
      // Thu hẹp bằng `in`: tsconfig.app.json không bật strictNullChecks nên `r.ok` không thu hẹp được.
      if ("error" in r) noteAiError(r.error, "read");
      else noteAiRead();
      return r;
    } catch {
      const error = classifyAiError({ status: 0, code: null });
      noteAiError(error, "read");
      return { ok: false, error };
    }
  };

  /** Câu lệnh rút gọn: chỉ hạng mục cho từng dòng của một thẻ công ty. */
  const askCategories = async (ctx: ComposeContext, lines: string[]): Promise<AiCategories> => {
    const categories = promptCategories(ctx);
    try {
      const r = await readCategoriesWithAi({
        messages: buildCategoryOnlyMessages({ categories, lines }),
        categoryCount: Math.min(categories.length, MAX_PROMPT_CATEGORIES),
        lineCount: lines.length,
        fetchImpl,
        signal: timeout(AI_TIMEOUT_MS),
      });
      if ("error" in r) noteAiError(r.error, "read");
      else noteAiRead();
      return r;
    } catch {
      const error = classifyAiError({ status: 0, code: null });
      noteAiError(error, "read");
      return { ok: false, error };
    }
  };

  const submitText = async (text: string, mode: DraftMode): Promise<void> => {
    if(!userId||scopeRef.current!==scope||mode==='company'&&!refs.canCompany||mode==='personal'&&!refs.canPersonal)return;
    const ctx = {...ctxFor(mode),sourceText:text};
    const states = await composeShared(ctx, (c) => draftsFromText(text, c));
    if (scopeRef.current !== scope) return;
    const messageId = crypto.randomUUID();
    const mentionsBuilding =
      mode === "personal" && refs.canCompany && resolveBuildingRoom(text, refs.resolveRefs).building !== null;
    const cards: FeedCard[] = states.map((s) => ({
      id: s.draft.id,
      state: s,
      status: { kind: "draft" },
      aiModel: null,
      photo: null,
      previewUrl: null,
      personalDone: 0,
    }));
    const wanted = states.filter(needsAi);
    const off = aiOffRef.current;
    const targets = off ? [] : wanted;
    // AI đang ngắt mà câu này cần AI ⇒ nói rõ, đừng để người dùng tưởng AI đã đọc.
    const offNote = off && wanted.length > 0 ? (off.retryable ? AI_SKIPPED_TEXT : off.message) : null;
    addEntry(
      {
        id: messageId,
        kind: "text",
        text,
        previewUrl: null,
        cardIds: cards.map((c) => c.id),
        reading: targets.length > 0,
        note: states.length === 0 ? NOTHING_FOUND : keepHint(mentionsBuilding ? BUILDING_HINT : null, offNote),
        aiRetry: !!offNote && off?.retryable === true,
      },
      cards,
    );
    if (targets.length > 0) await enrichCards(messageId, ctx, targets);
  };

  /** AI bổ sung cho các thẻ của một tin chữ — mỗi thẻ một lượt bằng đoạn câu của nó. */
  const enrichCards = async (messageId: string, ctx: ComposeContext, targets: DraftState[]): Promise<void> => {
    const outcome: { error: AiErrorView | null } = { error: null };
    await Promise.all(
      targets.map(async (s) => {
        if (onlyCategoriesMissing(s)) {
          const lineCount = s.draft.lines.length;
          const r = await askCategories(ctx, s.draft.lines.map((l) => l.description));
          if ("error" in r) {
            outcome.error = r.error;
            return;
          }
          const model = r.model ?? "AI";
          patchCard(s.draft.id, (c) => {
            if (!editable(c) || c.state.draft.lines.length !== lineCount) return c;
            const next = applyAiCategories(c.state, r.value, ctx);
            return next === c.state ? c : { ...c, state: next, aiModel: model };
          });
          return;
        }
        const r = await askAi(ctx, { text: s.sourceText });
        if ("error" in r) {
          outcome.error = r.error;
          return;
        }
        const model = r.model ?? "AI";
        patchCard(s.draft.id, (c) => {
          if (!editable(c)) return c;
          // AI không đổi được gì (vd thẻ đã bỏ/thêm dòng trong lúc đọc) ⇒ không gắn nhãn "AI đọc".
          const next = syncName(enrichFromAi(c.state, r.value, ctx));
          return next === c.state ? c : { ...c, state: next, aiModel: model };
        });
      }),
    );
    const error = outcome.error;
    setFeed(f=>{
      if(f.scope!==scope)return f;
      const cards={...f.cards};const replacements=new Map<string,string[]>();
      for(const target of targets){const card=cards[target.draft.id];if(!card||!editable(card))continue;const states=splitDraftTypes(card.state,()=>crypto.randomUUID());if(states.length===1)continue;
       replacements.set(card.id,states.map(s=>s.draft.id));for(const state of states)cards[state.draft.id]={...card,id:state.draft.id,state};}
      return {...f,cards,messages:f.messages.map(m=>m.id===messageId?{...m,cardIds:m.cardIds.flatMap(id=>replacements.get(id)??[id])}:m)};
    });
    patchMessage(messageId, (m) => ({
      ...m,
      reading: false,
      note: error ? keepHint(m.note, error.message) : m.note,
      aiRetry: !!error && error.retryable,
    }));
  };

  /** Nút "Thử AI lại" của tin chữ: chỉ đọc lại thẻ còn sửa được và còn chỗ cho AI giúp. */
  const retryAi = async (messageId: string): Promise<void> => {
    const message = feedRef.current.messages.find((m) => m.id === messageId);
    // Tắt hẳn (hết lượt, không quyền, máy chủ tắt) thì gọi lại cũng vô ích.
    if (!message || message.kind !== "text" || message.reading || aiOffRef.current?.retryable === false) return;
    const targets = message.cardIds
      .map((id) => feedRef.current.cards[id])
      .filter((c): c is FeedCard => !!c && editable(c) && needsAi(c.state))
      .map((c) => c.state);
    patchMessage(messageId, (m) => ({ ...m, note: keepHint(m.note, null), aiRetry: false, reading: targets.length > 0 }));
    if (targets.length === 0) return;
    // Mở lại cho lượt này nhưng giữ số lần lỗi: đọc được thì đếm về 0, lỗi thêm một lần là ngắt lại ngay.
    aiOffRef.current = null;
    setAiOff(null);
    await enrichCards(messageId, ctxFor(targets[0].draft.mode), targets);
  };

  const submitPhoto = async (file: File, mode: DraftMode, text = ""): Promise<void> => {
    if(!userId||scopeRef.current!==scope||mode==='company'&&!refs.canCompany||mode==='personal'&&!refs.canPersonal)return;
    const ctx = {...ctxFor(mode),sourceText:text};
    const caption = text.trim();
    const messageId = crypto.randomUUID();
    const previewUrl = objectUrl(file);
    if (previewUrl) urls.current.add(previewUrl);
    addEntry({ id: messageId, kind: "photo", text: caption || null, previewUrl, cardIds: [], reading: true, note: null, aiRetry: false }, []);

    let result = EMPTY_AI;
    let model: string | null = null;
    let note: string | null = aiOffRef.current?.message ?? null;
    if (!aiOffRef.current) {
      const encoded = await encodeWithinBudget((step) => compressImage(file, { maxEdge: step.maxEdge, quality: step.quality }));
      if (!encoded) {
        note = classifyAiError({ status: 413, code: "payload_too_large" }).message;
      } else {
        let dataUrl: string | null = null;
        try {
          dataUrl = await blobToDataUrl(encoded.blob);
        } catch {
          note = classifyAiError({ status: 0, code: null }).message;
        }
        if (dataUrl) {
          const r = await askAi(ctx, { imageDataUrl: dataUrl, text: caption });
          if ("error" in r) {
            note = r.error.message;
          } else {
            result = r.value;
            model = r.model ?? "AI";
          }
        }
      }
    }

    const newCards: FeedCard[] = (await composeShared(ctx, (c) => draftsFromBill(result, c))).map(state=>({
      id: state.draft.id,
      state,
      status: { kind: "draft" },
      aiModel: model,
      photo: mode === "company" ? file : null,
      previewUrl,
      personalDone: 0,
    }));
    if (scope && scopeRef.current === scope && opts.entrySource === "personal_wallet" && mode === "company") {
      for (const card of newCards) {
        card.needsPhoto = true;
        try { await storeDraftPhoto(scope, card.id, file); }
        catch { note = "Chưa giữ được ảnh trên thiết bị. Hãy lưu phiếu trước khi đóng trang."; }
      }
      if (scopeRef.current !== scope) {
        for (const card of newCards) void removeDraftPhoto(scope, card.id);
        return;
      }
    }
    setFeed((f) => f.scope!==scope?f:({
      ...f,
      cards: { ...f.cards, ...Object.fromEntries(newCards.map(c=>[c.id,c])) },
      messages: f.messages.map((m) => (m.id === messageId ? { ...m, reading: false, note, cardIds: newCards.map(c=>c.id) } : m)),
    }));
  };

  const saveCard = async (id: string, draftOnly = false) => {
    if(scopeRef.current!==scope||feedRef.current.scope!==scope)return;
    if (inflight.current.has(id)) return;
    const card = feedRef.current.cards[id];
    if (!card) return;
    if (draftOnly && (!editable(card) || feedRef.current.messages.some(m => m.reading && m.cardIds.includes(id)))) return;
    const personal=card.state.draft.mode==='personal';
    if(personal&&!refs.canPersonal||!personal&&!refs.canCompany)return;
    const draftScope = card.state.draft;
    if (!personal && draftScope.entrySource === 'personal_wallet' && (
      draftScope.companyOrganizationId !== orgId ||
      !(refs.companyWallets ?? []).some(w => w.id === draftScope.companyWalletId && w.account_id === draftScope.accountId && w.can_use)
    )) {
      if(editable(card))patchCard(id,c=>({...c,status:{kind:'rejected',message:'Ví Công ty không còn hợp lệ trong công ty đang chọn. Kiểm tra lại cài đặt ví.'}}));
      return;
    }
    if(personal&&(!refs.personalReady||refs.personalError)||!personal&&(!refs.companyReady||refs.companyError)){
      if(editable(card))patchCard(id,c=>({...c,status:{kind:'rejected',message:'Chưa tải được dữ liệu để xác nhận khoản này. Thử lại khi kết nối sẵn sàng.'}}));return;
    }
    const kind = card.status.kind;
    if (kind !== "draft" && kind !== "rejected" && kind !== "unknown") return;
    if (kind !== "unknown") {
      const validation = validateDraft(draftScope);
      const issue = "issues" in validation ? Object.values(validation.issues)[0]
        : !personal && needsDepositRoom(draftScope.lines.map(l => l.categoryId), draftScope.roomId, depositTypeIdSet(refs.categories)) ? DEPOSIT_ROOM_REQUIRED_MESSAGE : null;
      if (issue) {
        if (draftOnly) patchCard(id, c => ({ ...c, status: { kind: 'rejected', message: issue } }));
        return;
      }
    }
    inflight.current.add(id);
    try {
      patchCard(id, (c) => ({ ...c, status: { kind: "saving" } }));
      let draft = card.state.draft;
      if (draft.mode === "company" && (card.photo || card.needsPhoto) && draft.attachmentUrls.length === 0) {
        try {
          const photo = card.photo ?? (scope && await loadDraftPhoto(scope, id));
          if (!photo) throw new Error("Thiếu ảnh chứng từ gốc trên thiết bị. Hãy nhập lại phiếu với ảnh gốc.");
          if (scopeRef.current !== scope) return;
          const url = await save.uploadPhoto(photo, draft.id);
          draft = { ...draft, attachmentUrls: [url] };
          const uploaded = draft;
          patchCard(id, (c) => ({ ...c, state: { ...c.state, draft: uploaded } }));
        } catch (e) {
          patchCard(id, (c) => ({ ...c, status: { kind: "rejected", message: messageOf(e, "Chưa tải được ảnh chứng từ. Thử lại.") } }));
          return;
        }
      }
      if (scopeRef.current !== scope) return;
      // Atomic personal batch: progress is published only after the complete receipt is confirmed.
      const progress = (done: number) => patchCard(id, (c) => ({ ...c, personalDone: done }));
      const out =
        draft.mode === "company" ? await save.saveCompany(draft) : await save.savePersonal(draft, card.personalDone, progress);
      patchCard(id, (c) => ({ ...c, status: statusOf(out), personalDone: draft.mode === "personal" ? out.done : c.personalDone }));
      if (out.kind === "saved" && draft.mode === "company") rememberAccount(orgId, draft.accountId);
      if (out.kind === "saved" && card.needsPhoto && scope) void removeDraftPhoto(scope, id);
      return out.kind === "saved";
    } catch {
      patchCard(id, c => ({ ...c, status: { kind: "unknown", message: "Chưa xác nhận kết quả lưu. Kiểm tra phiếu trước khi gửi lại." } }));
      return false;
    } finally {
      inflight.current.delete(id);
    }
  };

  const changeCard = useCallback(
    (id: string, next: DraftState) => {
      patchCard(id, (c) => (editable(c) ? { ...c, state: next, status: c.status.kind === "rejected" ? { kind: "draft" } : c.status } : c));
    },
    [patchCard],
  );

  const discardCards = (ids: readonly string[], draftOnly: boolean) => {
    if (!scope || scopeRef.current !== scope || feedRef.current.scope !== scope) return;
    const removable = new Set(ids.filter(id => {
      const card = feedRef.current.cards[id];
      return card && !inflight.current.has(id) && (!draftOnly || editable(card));
    }));
    for (const id of removable) {
      if (feedRef.current.cards[id].needsPhoto) void removeDraftPhoto(scope, id);
    }
    setFeed((f) => {
      if (f.scope !== scope || !removable.size) return f;
      const cards = { ...f.cards };
      for (const id of removable) if (cards[id] && (!draftOnly || editable(cards[id]))) delete cards[id];
      const messages = f.messages
        .map((m) => ({ ...m, cardIds: m.cardIds.filter(id => !!cards[id]) }))
        .filter((m) => m.cardIds.length > 0 || m.reading || (m.kind === "text" && m.note === NOTHING_FOUND));
      return { ...f, cards, messages };
    });
  };

  const latestSave = useRef(saveCard);
  latestSave.current = saveCard;
  const saveDrafts = async (ids: readonly string[]) => {
    if (!scope || batchScope.current) return 0;
    batchScope.current = scope;
    setSavingBatch(scope);
    let saved = 0;
    try {
      for (const id of new Set(ids)) {
        if (scopeRef.current !== scope) break;
        if (await latestSave.current(id, true)) saved++;
      }
      return saved;
    } finally {
      batchScope.current = null;
      setSavingBatch(null);
    }
  };

  const transcribe = async (audio: RecordedAudio): Promise<TranscribeResult> => {
    const r = await transcribeAudio({ audio, fetchImpl, signal: timeout(STT_TIMEOUT_MS) });
    if ("error" in r) noteAiError(r.error, "voice");
    else if (aiScope.current.epoch === aiEpoch) failures.current.voice = 0;
    return r;
  };

  return {
    messages: feed.scope===scope?feed.messages:[],
    cards: feed.scope===scope?feed.cards:{},
    /** AI ĐỌC (9router) đã tắt cho phiên — thẻ chỉ còn bộ đọc máy + nhập tay. */
    aiOff,
    voiceOff,
    submitText,
    addManual,
    submitPhoto,
    saveCard: async (id: string) => { await saveCard(id); },
    changeCard,
    discardCard: (id: string) => discardCards([id], false),
    discardDrafts: (ids: readonly string[]) => discardCards(ids, true),
    saveDrafts,
    savingDrafts: !!savingBatch && savingBatch === scope,
    storageError,
    retryAi,
    /** null ⇒ CHÉP GIỌNG (OpenRouter) đã tắt cho phiên — mic gợi ý dùng mic trên bàn phím. */
    transcribe: voiceOff ? null : transcribe,
  };
}
