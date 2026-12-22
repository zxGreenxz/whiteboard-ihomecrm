// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { AiRead } from "../quickEntryAi";
import type { AiResult } from "@/lib/quickEntry/aiSchema";
import { classifyAiError } from "@/lib/quickEntry/errors";

const h = vi.hoisted(() => ({
  readWithAi: vi.fn(),
  readCategoriesWithAi: vi.fn(),
  transcribeAudio: vi.fn(),
  uploadPhoto: vi.fn(),
  saveCompany: vi.fn(),
  savePersonal: vi.fn(),
  pending: [] as Array<{ownerId:string;requestKey:string;payload:{action:string;rows:Array<{type:'EXPENSE';amount:number;txn_date:string;wallet_id:string;category_id:string;description:string}>}}>,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/copilot/copilotConfig", () => ({ makeCopilotFetch: () => vi.fn(), newTaskId: () => "qe-test", QUICK_ENTRY_BASE: "https://proxy.test" }));
vi.mock("@/lib/imageCompress", () => ({ compressImage: async (f: File) => f }));
vi.mock("../quickEntryAi", () => ({
  readWithAi: h.readWithAi,
  readCategoriesWithAi: h.readCategoriesWithAi,
  transcribeAudio: h.transcribeAudio,
}));
vi.mock("../useQuickEntrySave", () => ({
  useQuickEntrySave: () => ({ uploadPhoto: h.uploadPhoto, saveCompany: h.saveCompany, savePersonal: h.savePersonal, pendingPersonalRequests:h.pending }),
}));

import { needsAi, onlyCategoriesMissing, useQuickEntryFeed } from "../useQuickEntryFeed";
import type { QuickEntryRefs } from "../useQuickEntryRefs";
import { draftsKey } from "@/lib/quickEntry/feedStorage";
import * as draftPhotos from "@/lib/quickEntry/draftPhotos";
import { stubLoadSuggestions } from "@/lib/quickEntry/__tests__/sqlSuggestStub";

const ORG = "org-1";
const USER = "user-1";
// Gợi ý hạng mục = hàm SQL ie_category_suggest_v1 trên đúng danh sách hạng mục của refs (sqlSuggestStub).
const refs = (over: Partial<QuickEntryRefs> = {}): QuickEntryRefs => {
  const base = refsBase(over);
  return { ...base, suggestCategories: over.suggestCategories ?? stubLoadSuggestions(base.categories) };
};
const refsBase = (over: Partial<QuickEntryRefs>): Omit<QuickEntryRefs, "suggestCategories"> => ({
  orgId: ORG,
  loading: false,
  permissionsLoading:false, permissionsError:null, personalLoading:false, personalError:null, personalReady:true,
  personalPermissionsLoading:false,personalPermissionsError:null,companyPermissionsLoading:false,companyPermissionsError:null,
  personalWallets:[{id:'11111111-1111-4111-8111-111111111111',user_id:'user-1',version:1,name:'Tiền mặt',kind:'cash',icon:'wallet',hidden:false,is_default:true,opening_balance:0,balance:0}],
  personalCategories:[{id:'22222222-2222-4222-8222-222222222222',user_id:'user-1',version:1,name:'Ăn uống',type:'EXPENSE',hidden:false,icon:'utensils',color:'#123456',seed_key:null,legacy_name:null}],
  companyLoading:false,companyError:null,companyReady:true,
  companyWallets:[],
  canCompany: true,
  canPersonal: true,
  buildings: [{ id: "b102", name: "Toà 102", code: "102LVT", is_virtual: false, user_id: "u", managed: true }],
  rooms: [],
  categories: [
    { id: "t-vt", name: "Vật tư", category: "Bảo Trì", type: "expense", organization_id: ORG },
    { id: "t-an", name: "Ăn uống", category: "Khác", type: "expense", organization_id: ORG },
  ],
  cashbooks: [{ id: "acc1", label: "Quỹ 102" }],
  resolveRefs: { buildings: [{ id: "b102", name: "Toà 102", code: "102LVT" }], rooms: [], feeAccounts: [] },
  defaultAccountFor: (b) => (b ? "acc1" : null),
  ...over,
});

const ai = (over: Partial<AiResult> = {}): AiResult => ({
  items: [],
  total_vnd: null,
  date: null,
  vendor: null,
  building_mention: null,
  room_mention: null,
  customer_code: null,
  period_start: null,
  period_end: null,
  ...over,
});
const ok = (value: AiResult): AiRead => ({ ok: true, value, model: "9router:cx/gpt-6-luna(low)" });

const mount = (r: QuickEntryRefs = refs(), entrySource?:'personal_wallet') =>
  renderHook((p: { r: QuickEntryRefs }) => useQuickEntryFeed({ refs: p.r, userId: USER, today: "2026-10-01",entrySource }), {
    initialProps: { r },
  });
const cardsOf = (result: { current: ReturnType<typeof useQuickEntryFeed> }) => Object.values(result.current.cards);

describe('nguồn trang ví và thứ tự gợi ý',()=>{
  it('nháp mới đứng trên cùng và giữ thứ tự sau tải lại',async()=>{
    const first=mount();let oldId:string|null=null;let newId:string|null=null;
    act(()=>{oldId=first.result.current.addManual('company');});
    act(()=>{newId=first.result.current.addManual('company');});
    expect(first.result.current.messages.flatMap(m=>m.cardIds)).toEqual([newId,oldId]);
    await waitFor(()=>expect(localStorage.getItem(draftsKey(USER,ORG))).toContain(newId!));
    first.unmount();
    const restored=mount();
    expect(restored.result.current.messages.flatMap(m=>m.cardIds)).toEqual([newId,oldId]);
  });
  it('nháp ở trang ví không trộn với nguồn nhập nhanh thường',()=>{
    const normal=mount();act(()=>{normal.result.current.addManual('company');});normal.unmount();
    const wallet=mount(refs(),'personal_wallet');
    expect(wallet.result.current.messages).toHaveLength(0);
    let id:string|null=null;act(()=>{id=wallet.result.current.addManual('company');});
    expect(wallet.result.current.cards[id!].state.draft).toMatchObject({entrySource:'personal_wallet',companyOrganizationId:ORG,companyWalletId:null,accountId:null});
  });
  it('bill chuyển khoản có lời dùng thẻ chọn thẻ tín dụng đúng nhóm',async()=>{
    const bank={...refs().personalWallets[0],id:'33333333-3333-4333-8333-333333333333',kind:'bank' as const};
    const card={...bank,id:'44444444-4444-4444-8444-444444444444',kind:'credit_card' as const};
    h.readWithAi.mockResolvedValue(ok(ai({items:[{desc:'Ăn uống',amount_vnd:50000,category:'c1',confidence:.9}],total_vnd:50000,payment_method:'bank_transfer'})));
    const {result}=mount(refs({personalWallets:[bank,card]}),'personal_wallet');
    await act(async()=>result.current.submitPhoto(new File(['bill'],'bill.jpg',{type:'image/jpeg'}),'personal','dùng thẻ'));
    expect(cardsOf(result)[0].state.draft.personalWalletId).toBe(card.id);
  });
  it('không lấy ví mặc định khi chưa xác định được phương thức',async()=>{
    const {result}=mount(refs(),'personal_wallet');
    let id:string|null=null;act(()=>{id=result.current.addManual('personal');});
    await act(async()=>Promise.resolve());
    expect(result.current.cards[id!].state.draft.personalWalletId).toBeNull();
  });
});

describe("AI organization recovery", () => {
  it("missing company remains retryable after repeated attempts", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 400, code: "organization_required" }) });
    const { result } = mount();
    for (let i = 0; i < 4; i++) await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(h.readWithAi).toHaveBeenCalledTimes(4);
    expect(result.current.aiOff).toBeNull();
    expect(result.current.transcribe).not.toBeNull();
  });

  it("restores AI when switching to another authorized company", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 403, code: "not_permitted" }) });
    const { result, rerender } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(result.current.transcribe).toBeNull();
    rerender({ r: refs({ orgId: "org-2" }) });
    expect(result.current.aiOff).toBeNull();
    expect(result.current.transcribe).not.toBeNull();
    h.readWithAi.mockResolvedValue(ok(ai()));
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(h.readWithAi).toHaveBeenCalledTimes(2);
  });

  it("ignores an old company denial arriving after a switch", async () => {
    let finish!: (r: AiRead) => void;
    h.readWithAi.mockReturnValue(new Promise<AiRead>(r => { finish = r; }));
    const { result, rerender } = mount();
    let pending!: Promise<void>;
    act(() => { pending = result.current.submitText("102LVT sơn 300k", "company"); });
    rerender({ r: refs({ orgId: "org-2" }) });
    await act(async () => { finish({ ok: false, error: classifyAiError({ status: 403, code: "not_permitted" }) }); await pending; });
    expect(result.current.aiOff).toBeNull();
    expect(result.current.transcribe).not.toBeNull();
    expect(result.current.messages).toEqual([]);
  });
});

beforeEach(() => {
  localStorage.clear();
  for (const f of Object.values(h)) if(typeof f==='function')f.mockReset();
  h.pending=[];
  // Câu lệnh rút gọn (thẻ đủ tiền + toà, chỉ thiếu hạng mục) đi qua CÙNG bản giả readWithAi: các bài dưới
  // đặt kết quả/lỗi một chỗ, đếm lượt gọi một chỗ. Bài riêng của đường rút gọn tự đặt lại.
  h.readCategoriesWithAi.mockImplementation(async (opts: { lineCount: number }) => {
    const r = (await h.readWithAi(opts)) as AiRead;
    if ("error" in r) return r;
    return { ok: true, value: Array.from({ length: opts.lineCount }, (_, i) => r.value.items[i]?.category ?? null), model: r.model };
  });
});
afterEach(() => vi.useRealTimers());

it("manual company draft stays in company review and does not save on creation", async () => {
  const { result } = mount();
  let id: string | null = null;
  act(() => {
    id = result.current.addManual("company");
  });
  const card = cardsOf(result)[0];
  expect(card.id).toBe(id);
  expect(card.state.draft.mode).toBe("company");
  expect(card.state.draft.lines).toHaveLength(1);
  expect(h.saveCompany).not.toHaveBeenCalled();
  expect(h.savePersonal).not.toHaveBeenCalled();
  act(() =>
    result.current.changeCard(card.id, {
      ...card.state,
      draft: {
        ...card.state.draft,
        buildingId: "b102",
        accountId: "acc1",
        lines: [
          {
            ...card.state.draft.lines[0],
            amount: 300000,
            categoryId: "t-vt",
            description: "Vật tư",
          },
        ],
      },
    }),
  );
  h.saveCompany.mockResolvedValue({ kind: "saved", message: "Đã lưu" });
  await act(async () => {
    await result.current.saveCard(card.id);
  });
  expect(h.saveCompany).toHaveBeenCalled();
  expect(h.savePersonal).not.toHaveBeenCalled();
});
it("rejects manual company drafts when company create permission is unavailable", () => {
  const { result } = mount(refs({ canCompany: false }));
  act(() => {
    expect(result.current.addManual("company")).toBeNull();
  });
  expect(cardsOf(result)).toHaveLength(0);
});

it('new personal cards keep the default wallet even when hidden on home',async()=>{
 const r=refs();r.personalWallets[0].hidden=true;
 h.readWithAi.mockResolvedValue(ok(ai()));
 const {result}=mount(r);
 await act(async()=>{await result.current.submitText('cà phê 25k','personal');});
 expect(cardsOf(result)[0].state.draft.personalWalletId).toBe(r.personalWallets[0].id);
});

describe("mô hình người dùng chọn trên trang", () => {
  it("ảnh và nội dung bổ sung đi cùng một lượt AI và một thẻ nháp", async () => {
    h.readWithAi.mockResolvedValue(ok(ai({ items: [{ desc: "Sửa điện", amount_vnd: 300_000, category: "c1", confidence: 0.9 }], building_mention: "102LVT" })));
    const { result } = mount();
    const file = new File(["image"], "bill.jpg", { type: "image/jpeg" });
    await act(async () => result.current.submitPhoto(file, "company", "  102LVT sửa điện  "));
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
    const userMessage = h.readWithAi.mock.calls[0][0].messages.find((m: { role: string }) => m.role === "user");
    expect(userMessage.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: expect.stringContaining("102LVT sửa điện") }),
      expect.objectContaining({ type: "image_url" }),
    ]));
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0]).toMatchObject({ kind: "photo", text: "102LVT sửa điện", reading: false });
    expect(cardsOf(result)).toHaveLength(1);
    expect(cardsOf(result)[0].photo).toBe(file);
    expect(h.saveCompany).not.toHaveBeenCalled();
  });
});

describe("needsAi — chỉ gọi AI khi thẻ còn chỗ mơ hồ", () => {
  it("công ty: thiếu toà, thiếu tiền, hạng mục đoán yếu ⇒ cần; đủ và hạng mục chắc ⇒ không", async () => {
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sửa ống nước 200k", "company"));
    const [c] = cardsOf(result);
    const strong = { ...c.state, locked: ["lines.0.categoryId"], draft: { ...c.state.draft, lines: [{ ...c.state.draft.lines[0], categoryId: "t-vt" }] } };
    expect(needsAi(strong)).toBe(false);
    expect(needsAi({ ...strong, locked: [] })).toBe(true);
    expect(needsAi({ ...strong, locked: [], touched: ["lines.0.categoryId"] })).toBe(false);
    expect(needsAi({ ...strong, draft: { ...strong.draft, buildingId: null } })).toBe(true);
    expect(needsAi({ ...strong, draft: { ...strong.draft, lines: [{ ...strong.draft.lines[0], amount: 0 }] } })).toBe(true);
  });

  it("thẻ đã bỏ dòng (dấu 'lines') ⇒ không gọi AI nữa — câu gốc không còn khớp các dòng", async () => {
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT mua sơn", "company"));
    const [c] = cardsOf(result);
    expect(needsAi(c.state)).toBe(true);
    expect(needsAi({ ...c.state, touched: [...c.state.touched, "lines"] })).toBe(false);
  });

  it("câu lệnh rút gọn chỉ cho thẻ đủ tiền + toà và không quá 20 dòng", async () => {
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    const [c] = cardsOf(result);
    expect(onlyCategoriesMissing(c.state)).toBe(true);
    const line = c.state.draft.lines[0];
    const many = { ...c.state, draft: { ...c.state.draft, lines: Array.from({ length: 21 }, () => ({ ...line })) } };
    expect(onlyCategoriesMissing(many)).toBe(false);
    expect(onlyCategoriesMissing({ ...c.state, draft: { ...c.state.draft, buildingId: null } })).toBe(false);
  });
});

describe("useQuickEntryFeed — tin chữ", () => {
  it("dựng thẻ ngay; AI bổ sung tiền + hạng mục bằng ĐOẠN CÂU của thẻ; gắn nhãn AI", async () => {
    h.readWithAi.mockResolvedValue(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT mua sơn", "company"));
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(h.readWithAi.mock.calls[0][0].messages);
    expect(sent).toContain("102LVT mua sơn");
    const [c] = cardsOf(result);
    expect(c.state.draft.lines[0]).toMatchObject({ amount: 300_000, categoryId: "t-vt" });
    expect(c.aiModel).toBe("9router:cx/gpt-6-luna(low)");
    expect(result.current.messages[0]).toMatchObject({ kind: "text", text: "102LVT mua sơn", reading: false });
  });

  it("thẻ đủ tiền + toà, chỉ thiếu hạng mục ⇒ câu lệnh RÚT GỌN theo mô tả từng dòng, kèm 'dùng cho'", async () => {
    h.readCategoriesWithAi.mockReset();
    h.readCategoriesWithAi.mockResolvedValue({ ok: true, value: ["c1"], model: "9router:cx/gpt-6.1-terra(low)" });
    const r = refs({
      categories: [
        { id: "t-vt", name: "Vật tư", category: "Bảo Trì", type: "expense", organization_id: ORG, description: "sơn, keo, ốc vít", keywords: ["sơn"] },
        { id: "t-an", name: "Ăn uống", category: "Khác", type: "expense", organization_id: ORG },
      ],
    });
    const { result } = renderHook(() =>
      useQuickEntryFeed({ refs: r, userId: USER, today: "2026-10-01" }),
    );
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(h.readWithAi).not.toHaveBeenCalled();
    const call = h.readCategoriesWithAi.mock.calls[0][0];
    expect(call).toMatchObject({ lineCount: 1, categoryCount: 2 });
    const sent = JSON.stringify(call.messages);
    expect(sent).toContain("1. 102LVT sơn");
    expect(sent).toContain("dùng cho: sơn, keo, ốc vít");
    const [c] = cardsOf(result);
    expect(c.state.draft.lines[0]).toMatchObject({ amount: 300_000, categoryId: "t-vt" });
    expect(c.aiModel).toBe("9router:cx/gpt-6.1-terra(low)");
  });

  it("câu lệnh rút gọn về sau khi người dùng đã thêm dòng ⇒ bỏ kết quả", async () => {
    let resolve!: (v: unknown) => void;
    h.readCategoriesWithAi.mockReset();
    h.readCategoriesWithAi.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { result } = mount();
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.submitText("102LVT sơn 300k", "company");
    });
    await waitFor(() => expect(cardsOf(result)).toHaveLength(1));
    const c = cardsOf(result)[0];
    const s = c.state;
    act(() =>
      result.current.changeCard(c.id, {
        ...s,
        draft: { ...s.draft, lines: [...s.draft.lines, { ...s.draft.lines[0], description: "keo", categoryId: null }] },
      }),
    );
    await act(async () => {
      resolve({ ok: true, value: ["c2"], model: "m" });
      await pending;
    });
    expect(cardsOf(result)[0].state.draft.lines.map((l) => l.categoryId)).toEqual([null, null]);
    expect(cardsOf(result)[0].aiModel).toBeNull();
  });

  it("AI về mà không đổi được gì trên thẻ (đã bỏ dòng trong lúc đọc) ⇒ KHÔNG gắn nhãn 'AI đọc'", async () => {
    let resolve!: (r: AiRead) => void;
    h.readWithAi.mockImplementationOnce(() => new Promise<AiRead>((r) => (resolve = r)));
    const { result } = mount();
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.submitText("102LVT mua sơn", "company");
    });
    await waitFor(() => expect(cardsOf(result)).toHaveLength(1));
    const c = cardsOf(result)[0];
    act(() => result.current.changeCard(c.id, { ...c.state, touched: [...c.state.touched, "lines"] }));
    await act(async () => {
      resolve(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
      await pending;
    });
    expect(cardsOf(result)[0].aiModel).toBeNull();
    expect(cardsOf(result)[0].state.draft.lines[0].amount).toBe(0);
  });

  it("người dùng sửa ô trong lúc AI đang đọc ⇒ AI không đè ô đó", async () => {
    let resolve!: (r: AiRead) => void;
    h.readWithAi.mockReturnValue(new Promise<AiRead>((r) => (resolve = r)));
    const { result } = mount();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submitText("102LVT sơn 300k", "company");
    });
    // Thẻ hiện sau một lượt gọi hàm SQL gợi ý hạng mục (composeShared), trước khi AI trả.
    await waitFor(() => expect(cardsOf(result)).toHaveLength(1));
    const [c] = cardsOf(result);
    act(() =>
      result.current.changeCard(c.id, {
        ...c.state,
        touched: ["lines.0.categoryId"],
        draft: { ...c.state.draft, lines: [{ ...c.state.draft.lines[0], categoryId: "t-an" }] },
      }),
    );
    await act(async () => {
      resolve(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
      await pending;
    });
    expect(cardsOf(result)[0].state.draft.lines[0].categoryId).toBe("t-an");
  });

  it("AI ĐỌC báo tắt (9router) ⇒ phiên này không gọi AI đọc nữa; GIỌNG NÓI (OpenRouter) vẫn dùng được", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 403, code: "quick_entry_disabled" }) });
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(result.current.aiOff?.kind).toBe("disabled");
    expect(result.current.transcribe).not.toBeNull();
    await act(async () => result.current.submitText("102LVT keo 20k", "company"));
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
    expect(cardsOf(result)).toHaveLength(2);
  });

  it("CHÉP GIỌNG báo tắt (thiếu khoá OpenRouter) ⇒ chỉ giọng nói tắt; AI đọc vẫn chạy", async () => {
    h.transcribeAudio.mockResolvedValue({ ok: false, error: classifyAiError({ status: 403, code: "quick_entry_disabled" }) });
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result } = mount();
    await act(async () => {
      await result.current.transcribe?.({ blob: new Blob(["a"]), mimeType: "audio/webm", format: "webm", seconds: 2 });
    });
    expect(result.current.transcribe).toBeNull();
    expect(result.current.aiOff).toBeNull();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
  });

  it("chép giọng lỗi tạm ba lần liền ⇒ chỉ giọng nói tạm tắt, không đụng AI đọc", async () => {
    h.transcribeAudio.mockResolvedValue({ ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) });
    const { result } = mount();
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await result.current.transcribe?.({ blob: new Blob(["a"]), mimeType: "audio/webm", format: "webm", seconds: 2 });
      });
    }
    expect(result.current.transcribe).toBeNull();
    expect(result.current.aiOff).toBeNull();
  });

  it("lỗi tạm thời ba lần liền ⇒ tạm tắt AI cho phiên", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) });
    const { result } = mount();
    for (const t of ["102LVT a 10k", "102LVT b 10k"]) await act(async () => result.current.submitText(t, "company"));
    expect(result.current.aiOff).toBeNull();
    await act(async () => result.current.submitText("102LVT c 10k", "company"));
    expect(result.current.aiOff).not.toBeNull();
  });

  it("lỗi tạm thời xen giữa lần thành công ⇒ đếm lại từ đầu, không tắt AI", async () => {
    const fail = { ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) };
    h.readWithAi
      .mockResolvedValueOnce(fail)
      .mockResolvedValueOnce(fail)
      .mockResolvedValueOnce(ok(ai()))
      .mockResolvedValueOnce(fail)
      .mockResolvedValueOnce(fail);
    const { result } = mount();
    for (const t of ["102LVT a 10k", "102LVT b 10k", "102LVT c 10k", "102LVT d 10k", "102LVT e 10k"]) {
      await act(async () => result.current.submitText(t, "company"));
    }
    expect(result.current.aiOff).toBeNull();
  });

  it("lỗi tạm của đường đọc và đường giọng KHÔNG cộng dồn (2 + 1 ⇒ chưa tắt đường nào)", async () => {
    const fail = { ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) };
    h.readWithAi.mockResolvedValue(fail);
    h.transcribeAudio.mockResolvedValue(fail);
    const { result } = mount();
    for (const t of ["102LVT a 10k", "102LVT b 10k"]) await act(async () => result.current.submitText(t, "company"));
    await act(async () => {
      await result.current.transcribe?.({ blob: new Blob(["a"]), mimeType: "audio/webm", format: "webm", seconds: 2 });
    });
    expect(result.current.aiOff).toBeNull();
    expect(result.current.transcribe).not.toBeNull();
  });

  it("nhận giọng báo hết lượt ⇒ tắt CẢ HAI đường (máy chủ đếm lượt chung)", async () => {
    h.transcribeAudio.mockResolvedValue({ ok: false, error: classifyAiError({ status: 429, code: "quick_entry_daily_cap" }) });
    const { result } = mount();
    await act(async () => {
      await result.current.transcribe?.({ blob: new Blob(["a"]), mimeType: "audio/webm", format: "webm", seconds: 2 });
    });
    expect(result.current.aiOff?.kind).toBe("daily_cap");
    expect(result.current.transcribe).toBeNull();
  });

  it("AI lỗi tạm thời ⇒ tin mời thử lại; thử lại thành công ⇒ điền hạng mục và hết lời mời", async () => {
    h.readWithAi
      .mockResolvedValueOnce({ ok: false, error: classifyAiError({ status: 0, code: null }) })
      .mockResolvedValueOnce(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    const msg = result.current.messages[0];
    expect(msg).toMatchObject({ aiRetry: true });
    expect(msg.note).toMatch(/Mất kết nối/);
    await act(async () => result.current.retryAi(msg.id));
    expect(h.readWithAi).toHaveBeenCalledTimes(2);
    // Thẻ đủ tiền + toà ⇒ câu lệnh rút gọn gửi mô tả dòng (câu đã bỏ số tiền).
    expect(JSON.stringify(h.readWithAi.mock.calls[1][0].messages)).toContain("1. 102LVT sơn");
    expect(cardsOf(result)[0].state.draft.lines[0].categoryId).toBe("t-vt");
    expect(result.current.messages[0]).toMatchObject({ aiRetry: false, note: null, reading: false });
  });

  describe("AI tự ngắt sau ba lần lỗi tạm", () => {
    const fail = { ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) };
    const stopped = async (over: Partial<QuickEntryRefs> = {}) => {
      h.readWithAi.mockResolvedValue(fail);
      const view = mount(refs(over));
      for (const t of ["102LVT a 10k", "102LVT b 10k", "102LVT c 10k"]) {
        await act(async () => view.result.current.submitText(t, "company"));
      }
      expect(view.result.current.aiOff).toMatchObject({ retryable: true });
      expect(h.readWithAi).toHaveBeenCalledTimes(3);
      return view;
    };

    it("bấm thử lại ⇒ gọi AI thật; AI đọc được ⇒ bật lại cho các câu sau", async () => {
      const { result } = await stopped();
      h.readWithAi.mockResolvedValue(ok(ai({ items: [{ desc: "c", amount_vnd: 10_000, category: "c1", confidence: 0.9 }] })));
      const newest = result.current.messages[0];
      expect(newest).toMatchObject({ text: "102LVT c 10k", aiRetry: true });
      await act(async () => result.current.retryAi(newest.id));
      expect(h.readWithAi).toHaveBeenCalledTimes(4);
      expect(result.current.aiOff).toBeNull();
      expect(result.current.cards[newest.cardIds[0]].state.draft.lines[0].categoryId).toBe("t-vt");
      await act(async () => result.current.submitText("102LVT d 10k", "company"));
      expect(h.readWithAi).toHaveBeenCalledTimes(5);
    });

    it("bấm thử lại mà vẫn lỗi ⇒ ngắt lại ngay, nút còn để bấm tiếp", async () => {
      const { result } = await stopped();
      const id = result.current.messages[0].id;
      await act(async () => result.current.retryAi(id));
      expect(h.readWithAi).toHaveBeenCalledTimes(4);
      expect(result.current.aiOff).toMatchObject({ retryable: true });
      expect(result.current.messages[0]).toMatchObject({ aiRetry: true, reading: false });
      await act(async () => result.current.submitText("102LVT d 10k", "company"));
      expect(h.readWithAi).toHaveBeenCalledTimes(4);
    });

    it("gửi câu mới lúc đang ngắt ⇒ không gọi AI, nhưng nói rõ và cho thử lại", async () => {
      const { result } = await stopped();
      await act(async () => result.current.submitText("102LVT d 10k", "company"));
      expect(h.readWithAi).toHaveBeenCalledTimes(3);
      expect(result.current.messages[0]).toMatchObject({ text: "102LVT d 10k", aiRetry: true, reading: false });
      expect(result.current.messages[0].note).toMatch(/chưa đọc câu này/);
    });

    it("thử lại tin hai thẻ, thẻ lỗi về trước rồi thẻ đọc được về sau ⇒ AI bật lại", async () => {
      const buildings = [
        { id: "b102", name: "Toà 102", code: "102LVT" },
        { id: "b405", name: "Toà 405", code: "405PVB" },
      ];
      const { result } = await stopped({ resolveRefs: { buildings, rooms: [], feeAccounts: [] } });
      await act(async () => result.current.submitText("102LVT sơn 30k; 405PVB keo 20k", "company"));
      const two = result.current.messages[0];
      expect(two.cardIds).toHaveLength(2);
      const pendingReads: Array<(r: AiRead) => void> = [];
      h.readWithAi.mockImplementation(() => new Promise<AiRead>((resolve) => pendingReads.push(resolve)));
      let done: Promise<void> = Promise.resolve();
      await act(async () => { done = result.current.retryAi(two.id); });
      expect(pendingReads).toHaveLength(2);
      await act(async () => { pendingReads[0](fail as AiRead); });
      expect(result.current.aiOff).not.toBeNull();
      await act(async () => { pendingReads[1](ok(ai())); await done; });
      expect(result.current.aiOff).toBeNull();
    });

    it("câu cá nhân nhắc toà lúc AI ngắt ⇒ còn lời nhắc chuyển Công ty lẫn lời báo AI; thử lại không làm mất lời nhắc", async () => {
      const { result } = await stopped();
      await act(async () => result.current.submitText("102LVT sơn 30k", "personal"));
      expect(result.current.messages[0].note).toMatch(/chuyển sang “Công ty”.*chưa đọc câu này/);
      h.readWithAi.mockResolvedValue(ok(ai()));
      await act(async () => result.current.retryAi(result.current.messages[0].id));
      expect(result.current.messages[0].note).toMatch(/chuyển sang “Công ty”/);
      expect(result.current.messages[0].note).not.toMatch(/chưa đọc câu này/);
    });

    it("thử lại gặp hết lượt ⇒ tắt hẳn, bấm nữa cũng không gọi", async () => {
      const { result } = await stopped();
      h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 429, code: "quick_entry_daily_cap" }) });
      const [newest, older] = result.current.messages;
      await act(async () => result.current.retryAi(newest.id));
      expect(result.current.aiOff).toMatchObject({ kind: "daily_cap", retryable: false });
      await act(async () => result.current.retryAi(older.id));
      expect(h.readWithAi).toHaveBeenCalledTimes(4);
      await act(async () => result.current.submitText("102LVT d 10k", "company"));
      expect(result.current.messages[0]).toMatchObject({ aiRetry: false });
      expect(result.current.messages[0].note).toMatch(/hết lượt AI/);
    });
  });

  it("AI bị tắt (không phải lỗi tạm thời) ⇒ không mời thử lại", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 403, code: "quick_entry_disabled" }) });
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(result.current.messages[0].aiRetry).toBe(false);
  });

  it("người dùng đã tự chọn hạng mục trước khi thử lại ⇒ không gọi AI nữa", async () => {
    h.readWithAi.mockResolvedValueOnce({ ok: false, error: classifyAiError({ status: 0, code: null }) });
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    const c = cardsOf(result)[0];
    act(() =>
      result.current.changeCard(c.id, {
        ...c.state,
        touched: [...c.state.touched, "lines.0.categoryId"],
        draft: { ...c.state.draft, lines: [{ ...c.state.draft.lines[0], categoryId: "t-vt" }] },
      }),
    );
    await act(async () => result.current.retryAi(result.current.messages[0].id));
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
  });

  it("câu không có khoản nào ⇒ chỉ có lời nhắc, không thẻ, không gọi AI", async () => {
    const { result } = mount();
    await act(async () => result.current.submitText("   ", "company"));
    expect(cardsOf(result)).toHaveLength(0);
    expect(h.readWithAi).not.toHaveBeenCalled();
  });
});

describe("useQuickEntryFeed — ảnh bill", () => {
  const bill = ai({ items: [{ desc: "Bóng LED", amount_vnd: 90_000, category: "c1", confidence: 0.9 }], total_vnd: 90_000, vendor: "Minh Phát", building_mention: "102LVT" });

  it("restores the original company bill before a deferred save and never submits without it", async () => {
    const r = refs();
    r.companyWallets = [{ id: "company-wallet", user_id: USER, organization_id: ORG, account_id: "acc1", name: "Ví ngân hàng", icon: "🏦", kind: "bank", is_preferred: false, hidden: false, version: 1, account_name: "Quỹ 102", balance: 0, balance_visible: true, can_use: true }];
    const scope = draftsKey(USER, ORG + ":wallet");
    const file = new File(["img"], "bill.jpg", { type: "image/jpeg" });
    const store = vi.spyOn(draftPhotos, "storeDraftPhoto").mockResolvedValue("stored");
    const load = vi.spyOn(draftPhotos, "loadDraftPhoto").mockResolvedValue(undefined);
    const remove = vi.spyOn(draftPhotos, "removeDraftPhoto").mockResolvedValue();
    try {
      h.readWithAi.mockResolvedValue(ok({ ...bill, payment_method: "bank_transfer" }));
      const first = mount(r, "personal_wallet");
      await act(async () => first.result.current.submitPhoto(file, "company"));
      const id = cardsOf(first.result)[0].id;
      expect(store).toHaveBeenCalledWith(scope, id, file);
      first.unmount();
      const restored = mount(r, "personal_wallet");
      await act(async () => { expect(await restored.result.current.saveDrafts([id])).toBe(0); });
      expect(restored.result.current.cards[id].status.message).toContain("Thiếu ảnh");
      expect(h.saveCompany).not.toHaveBeenCalled();
      load.mockResolvedValue(file);
      h.uploadPhoto.mockResolvedValue("https://cdn.test/bill.jpg");
      h.saveCompany.mockResolvedValue({ kind: "saved", ids: ["v1"], done: 1 });
      await act(async () => { expect(await restored.result.current.saveDrafts([id])).toBe(1); });
      expect(h.uploadPhoto).toHaveBeenCalledWith(file, id);
      expect(h.saveCompany).toHaveBeenCalledWith(expect.objectContaining({ id, accountId: "acc1", attachmentUrls: ["https://cdn.test/bill.jpg"] }));
      expect(remove).toHaveBeenCalledWith(scope, id);
    } finally { store.mockRestore(); load.mockRestore(); remove.mockRestore(); }
  });

  it("công ty: AI đọc ảnh ⇒ một thẻ, GIỮ ảnh để tải lên làm chứng từ khi lưu", async () => {
    h.readWithAi.mockResolvedValue(ok(bill));
    const file = new File(["img"], "bill.jpg", { type: "image/jpeg" });
    const { result } = mount();
    await act(async () => result.current.submitPhoto(file, "company"));
    const sent = JSON.stringify(h.readWithAi.mock.calls[0][0].messages);
    expect(sent).toContain("data:image/jpeg;base64,");
    const [c] = cardsOf(result);
    expect(c.state.draft).toMatchObject({ buildingId: "b102", vendor: "Minh Phát" });
    expect(c.photo).toBe(file);
  });

  it("cá nhân: ảnh chỉ để AI đọc — KHÔNG giữ file", async () => {
    h.readWithAi.mockResolvedValue(ok(bill));
    const { result } = mount();
    await act(async () => result.current.submitPhoto(new File(["img"], "bill.jpg", { type: "image/jpeg" }), "personal"));
    expect(cardsOf(result)[0].photo).toBeNull();
  });

  it("AI lỗi ⇒ vẫn có thẻ trống để nhập tay, kèm lời báo", async () => {
    h.readWithAi.mockResolvedValue({ ok: false, error: classifyAiError({ status: 0, code: null }) });
    const { result } = mount();
    await act(async () => result.current.submitPhoto(new File(["img"], "bill.jpg", { type: "image/jpeg" }), "company"));
    expect(cardsOf(result)).toHaveLength(1);
    expect(result.current.messages[0].note).toMatch(/Mất kết nối/);
  });
});

describe("useQuickEntryFeed — lưu", () => {
  const filledText = async (result: { current: ReturnType<typeof useQuickEntryFeed> }) => {
    h.readWithAi.mockResolvedValue(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    return cardsOf(result)[0];
  };

  it("công ty có ảnh: tải ảnh MỘT lần; rớt mạng rồi gửi lại ⇒ không tải lại, cùng id thẻ (cùng khoá chống trùng)", async () => {
    h.readWithAi.mockResolvedValue(
      ok(ai({ items: [{ desc: "Bóng LED", amount_vnd: 90_000, category: "c1", confidence: 0.9 }], total_vnd: 90_000, building_mention: "102LVT" })),
    );
    h.uploadPhoto.mockResolvedValue("https://cdn.test/u/a.jpg");
    h.saveCompany
      .mockResolvedValueOnce({ kind: "unknown", ids: [], done: 0, message: "Chưa rõ" })
      .mockResolvedValueOnce({ kind: "saved", code: "PC2610001", approvalStatus: "UNAPPROVED", ids: ["v1"], done: 1, message: "ok" });
    const { result } = mount();
    await act(async () => result.current.submitPhoto(new File(["img"], "bill.jpg", { type: "image/jpeg" }), "company"));
    const id = cardsOf(result)[0].id;
    await act(async () => result.current.saveCard(id));
    expect(result.current.cards[id].status.kind).toBe("unknown");
    await act(async () => result.current.saveCard(id));
    expect(h.uploadPhoto).toHaveBeenCalledTimes(1);
    expect(h.saveCompany).toHaveBeenCalledTimes(2);
    expect(h.saveCompany.mock.calls[1][0]).toEqual(h.saveCompany.mock.calls[0][0]);
    expect(h.saveCompany.mock.calls[0][0]).toMatchObject({ id, attachmentUrls: ["https://cdn.test/u/a.jpg"] });
    expect(result.current.cards[id].status).toMatchObject({ kind: "saved", code: "PC2610001", approvalStatus: "UNAPPROVED" });
  });

  it("bấm Lưu hai lần liền ⇒ chỉ gửi một lần", async () => {
    let resolve!: (v: unknown) => void;
    h.saveCompany.mockReturnValue(new Promise((r) => (resolve = r)));
    const { result } = mount();
    const c = await filledText(result);
    await act(async () => {
      const a = result.current.saveCard(c.id);
      const b = result.current.saveCard(c.id);
      resolve({ kind: "saved", code: "PC1", approvalStatus: "APPROVED", ids: [], done: 1, message: "" });
      await Promise.all([a, b]);
    });
    expect(h.saveCompany).toHaveBeenCalledTimes(1);
  });

  it("đã lưu ⇒ nhớ sổ vừa dùng cho lần sau", async () => {
    h.saveCompany.mockResolvedValue({ kind: "saved", code: "PC1", approvalStatus: "APPROVED", ids: ["v1"], done: 1, message: "" });
    const { result } = mount();
    const c = await filledText(result);
    await act(async () => result.current.saveCard(c.id));
    expect(localStorage.getItem(`ihome:quick-entry:last-account:${ORG}`)).toBe("acc1");
  });

  it("cá nhân: batch chưa xác nhận ⇒ retry nguyên thẻ, không có tiến độ lẻ", async () => {
    h.readWithAi.mockResolvedValue(
      ok(ai({ items: [{ desc: "bún", amount_vnd: 50_000, category: "c1", confidence: 0.9 }, { desc: "xăng", amount_vnd: 100_000, category: "c1", confidence: 0.9 }] })),
    );
    h.savePersonal
      .mockResolvedValueOnce({ kind: "unknown", ids: [], done: 0, message: "Chưa rõ" })
      .mockResolvedValueOnce({ kind: "saved", code: null, approvalStatus: null, ids: ["p2"], done: 2, message: "" });
    const { result } = mount();
    await act(async () => result.current.submitText("bún 50k, xăng 100k", "personal"));
    const id = cardsOf(result)[0].id;
    await act(async () => result.current.saveCard(id));
    await act(async () => result.current.saveCard(id));
    expect(h.savePersonal.mock.calls[0][1]).toBe(0);
    expect(h.savePersonal.mock.calls[1][1]).toBe(0);
  });

  it("cá nhân: nháp đang gửi được lưu máy; chỉ cập nhật done sau biên nhận atomic", async () => {
    h.readWithAi.mockResolvedValue(
      ok(ai({ items: [{ desc: "bún", amount_vnd: 50_000, category: "c1", confidence: 0.9 }, { desc: "xăng", amount_vnd: 100_000, category: "c1", confidence: 0.9 }] })),
    );
    let release: (v: unknown) => void = () => {};
    h.savePersonal.mockImplementationOnce(async (_draft: unknown, _done: number, onProgress?: (n: number) => void) => {

      return new Promise((r) => {
        release = r;
      });
    });
    const { result } = mount();
    await act(async () => result.current.submitText("bún 50k, xăng 100k", "personal"));
    const id = cardsOf(result)[0].id;
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.saveCard(id);
    });
    await waitFor(() => expect(result.current.cards[id].personalDone).toBe(0));
    expect(result.current.cards[id].status.kind).toBe("saving");
    await waitFor(() => expect(localStorage.getItem(draftsKey(USER, ORG)) ?? "").toContain('"personalDone":0'));
    await act(async () => {
      release({ kind: "saved", code: null, approvalStatus: null, ids: ["p1", "p2"], done: 2, message: "" });
      await pending;
    });
    expect(result.current.cards[id].personalDone).toBe(2);
  });

  it("thẻ chưa hợp lệ (thiếu hạng mục) ⇒ không gửi máy chủ", async () => {
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result } = mount();
    await act(async () => result.current.submitText("102LVT linh tinh 50k", "company"));
    const c = cardsOf(result)[0];
    expect(c.state.draft.lines[0].categoryId).toBeNull();
    await act(async () => result.current.saveCard(c.id));
    expect(h.saveCompany).not.toHaveBeenCalled();
    expect(result.current.cards[c.id].status.kind).toBe("draft");
  });

  it("bỏ thẻ ⇒ thẻ và tin chỉ còn thẻ đó biến mất", async () => {
    const { result } = mount();
    h.readWithAi.mockResolvedValue(ok(ai()));
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    const id = cardsOf(result)[0].id;
    act(() => result.current.discardCard(id));
    expect(cardsOf(result)).toHaveLength(0);
    expect(result.current.messages).toHaveLength(0);
  });

  it("tải ảnh hỏng ⇒ thẻ bị từ chối (sửa/lưu lại được), KHÔNG gọi lưu phiếu", async () => {
    h.readWithAi.mockResolvedValue(
      ok(ai({ items: [{ desc: "Bóng LED", amount_vnd: 90_000, category: "c1", confidence: 0.9 }], total_vnd: 90_000, building_mention: "102LVT" })),
    );
    h.uploadPhoto.mockRejectedValue(new Error("Máy chủ đã từ chối tải tệp."));
    const { result } = mount();
    await act(async () => result.current.submitPhoto(new File(["img"], "bill.jpg", { type: "image/jpeg" }), "company"));
    const id = cardsOf(result)[0].id;
    await act(async () => result.current.saveCard(id));
    expect(result.current.cards[id].status).toMatchObject({ kind: "rejected", message: "Máy chủ đã từ chối tải tệp." });
    expect(h.saveCompany).not.toHaveBeenCalled();
    const c = result.current.cards[id];
    act(() => result.current.changeCard(id, { ...c.state, draft: { ...c.state.draft, vendor: "Minh Phát" } }));
    expect(result.current.cards[id].status).toEqual({ kind: "draft" });
  });
});

describe("useQuickEntryFeed — giữ thẻ qua lần tải lại", () => {
  it("batch saves the valid drafts once and bulk removal preserves an unconfirmed receipt", async () => {
    const r = refs();
    const { result } = mount(r, "personal_wallet");
    const input = { amount: 50000, date: "2026-10-01", type: "EXPENSE" as const, description: "Ăn trưa", walletId: r.personalWallets[0].id, categoryId: r.personalCategories[0].id };
    const ids: string[] = [];
    act(() => {
      for (const amount of [0, 50000, 70000]) ids.push(result.current.addManual("personal", { ...input, amount })!);
    });
    h.savePersonal.mockResolvedValueOnce({ kind: "unknown", message: "Mất kết nối", done: 0 })
      .mockResolvedValue({ kind: "saved", message: "Đã lưu", done: 1 });
    await act(async () => { expect(await result.current.saveDrafts(ids)).toBe(1); });
    expect(ids.map(id => result.current.cards[id].status.kind)).toEqual(["rejected", "unknown", "saved"]);
    await act(async () => { expect(await result.current.saveDrafts(ids)).toBe(0); });
    expect(h.savePersonal).toHaveBeenCalledTimes(2);
    act(() => result.current.discardDrafts(ids));
    expect(Object.keys(result.current.cards)).toEqual(ids.slice(1));
    expect(localStorage.getItem(draftsKey(USER, ORG + ":wallet"))).toContain(ids[1]);
  });
  it("thẻ chưa lưu được ghi lại và hiện lại khi mở trang; khoá của người khác bị dọn", async () => {
    localStorage.setItem(draftsKey("nguoi-khac", ORG), "x");
    h.readWithAi.mockResolvedValue(ok(ai({ items: [{ desc: "sơn", amount_vnd: 300_000, category: "c1", confidence: 0.9 }] })));
    const first = mount();
    await act(async () => first.result.current.submitText("102LVT sơn 300k", "company"));
    first.unmount();
    expect(localStorage.getItem(draftsKey("nguoi-khac", ORG))).toBeNull();
    const second = mount();
    await waitFor(() => expect(cardsOf(second.result)).toHaveLength(1));
    expect(second.result.current.messages[0].kind).toBe("restored");
    expect(h.readWithAi).toHaveBeenCalledTimes(1);
  });

  it("đổi công ty ⇒ thẻ của công ty cũ không còn trên trang", async () => {
    h.readWithAi.mockResolvedValue(ok(ai()));
    const { result, rerender } = mount();
    await act(async () => result.current.submitText("102LVT sơn 300k", "company"));
    expect(cardsOf(result)).toHaveLength(1);
    rerender({ r: refs({ orgId: "org-2" }) });
    await waitFor(() => expect(cardsOf(result)).toHaveLength(0));
  });
});

it('reload locks editable-looking card from persisted pending payload instead of changed draft',async()=>{
 const r=refs();h.readWithAi.mockResolvedValue(ok(ai({items:[{desc:'bún',amount_vnd:50000,category:'c1',confidence:1}]})));
 const first=mount(r);await act(async()=>first.result.current.submitText('bún 50k','personal'));
 const card=cardsOf(first.result)[0];
 h.pending=[{ownerId:USER,requestKey:card.id,payload:{action:'transaction.batch',rows:[{type:'EXPENSE',amount:70000,txn_date:'2026-09-01',wallet_id:r.personalWallets[0].id,category_id:r.personalCategories[0].id,description:'Đã gửi'}]}}];
 first.unmount();const restored=mount(r);
 await waitFor(()=>expect(restored.result.current.cards[card.id]?.status.kind).toBe('unknown'));
 expect(restored.result.current.cards[card.id].state.draft.lines[0]).toMatchObject({amount:70000,description:'Đã gửi'});
});
