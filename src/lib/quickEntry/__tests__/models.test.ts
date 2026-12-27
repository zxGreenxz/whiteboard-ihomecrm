import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { READ_EFFORTS, READ_MODELS, STT_OPTIONS, modelLabel } from "../models";

const server = readFileSync(new URL("../../../../supabase/functions/quick-entry/index.ts", import.meta.url), "utf8");
const serverList = (name: string): string[] => {
  const m = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\];`).exec(server);
  if (!m) throw new Error(`không thấy ${name} trong mã máy chủ`);
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
};

describe("danh sách tên mô hình khớp danh sách cho phép của hàm máy chủ quick-entry", () => {
  it("giọng nói, mô hình đọc, mức suy nghĩ — y hệt", () => {
    expect(STT_OPTIONS.map((o) => o.id)).toEqual(serverList("STT_CHOICES"));
    expect(READ_MODELS.map((o) => o.id)).toEqual(serverList("READ_MODEL_CHOICES"));
    expect(READ_EFFORTS.map((o) => o.id)).toEqual(serverList("READ_EFFORTS"));
  });
});

describe("modelLabel — tên dễ đọc cho mô hình máy chủ báo đã trả lời", () => {
  it("giọng nói, đọc + mức, id có tiền tố nhà cung cấp, id lạ", () => {
    expect(modelLabel("google/chirp-3")).toBe("Google Chirp 3");
    expect(modelLabel("cx/gpt-6-luna(low)")).toBe("GPT-6 Luna · thấp");
    expect(modelLabel("cx/gpt-6.1-sol")).toBe("GPT-6.1 Sol · tự động");
    expect(modelLabel("9router:cx/gpt-6-luna(low)")).toBe("GPT-6 Luna · thấp");
    expect(modelLabel("x/y")).toBe("x/y");
    expect(modelLabel(null)).toBe("");
  });
});
