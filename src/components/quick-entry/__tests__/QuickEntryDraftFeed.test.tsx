// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { classifyAiError, type AiErrorView } from "@/lib/quickEntry/errors";

vi.mock("@/hooks/quick-entry/useQuickEntryController", () => ({ useQuickEntryController: vi.fn() }));
vi.mock("@/hooks/personal-finance/usePersonalFinance", () => ({ usePersonalFinanceMutation: vi.fn() }));
vi.mock("../DraftCard", () => ({ DraftCard: () => null }));
vi.mock("../QuickEntryComposer", () => ({ QuickEntryComposer: () => null }));
vi.mock("../QuickEntryOrganizationPicker", () => ({ QuickEntryOrganizationPicker: () => null }));

import { QuickEntryDraftFeed } from "../EmbeddedQuickEntry";
import type { QuickEntryController } from "@/hooks/quick-entry/useQuickEntryController";

const retryAi = vi.fn(async () => undefined);
const view = (aiOff: AiErrorView | null) => {
  const message = { id: "m1", kind: "text", text: "sơn 300k", previewUrl: null, cardIds: [], reading: false, note: "AI chưa đọc được", aiRetry: true };
  const controller = { feed: { messages: [message], cards: {}, aiOff, retryAi } } as unknown as QuickEntryController;
  render(<QuickEntryDraftFeed controller={controller} />);
};
afterEach(() => { cleanup(); retryAi.mockClear(); });

describe("nút Thử AI lại", () => {
  it("AI đang ngắt vì lỗi tạm ⇒ nút còn và bấm là gọi", () => {
    view({ ...classifyAiError({ status: 503, code: "quick_entry_all_failed" }), retryable: true });
    fireEvent.click(screen.getByRole("button", { name: "Thử AI lại" }));
    expect(retryAi).toHaveBeenCalledWith("m1");
  });

  it("AI tắt hẳn (hết lượt) ⇒ không mời bấm", () => {
    view(classifyAiError({ status: 429, code: "quick_entry_daily_cap" }));
    expect(screen.queryByRole("button", { name: "Thử AI lại" })).toBeNull();
    expect(screen.getByText("AI chưa đọc được")).toBeTruthy();
  });
});
