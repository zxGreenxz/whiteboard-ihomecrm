import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const files = {
  "useManagerSalary.ts": read("../useManagerSalary.ts"),
  "useSalaryFund.ts": read("../useSalaryFund.ts"),
  "useSalaryPayment.ts": read("../useSalaryPayment.ts"),
  "useThuChiTraLuong.ts": read("../thu-chi/useThuChiTraLuong.ts"),
};

// Trước 12/2026 trình duyệt tự ghép phiếu lương, dòng phiếu, phiếu thu tiền phòng và khoản thu của hoá đơn, nên phải tự gửi đúng
// công ty ở từng bảng. Nay trả lương là MỘT hàm máy chủ (thu_chi_tra_luong_v1): công ty của phiếu và của hoá đơn do máy chủ lấy.
// Test canh để không ai đưa đường ghi rời đó trở lại.
describe("trả lương: trình duyệt không tự ghi phiếu, công ty do máy chủ lấy", () => {
  it.each(Object.entries(files))("%s không tạo phiếu, dòng phiếu, hạng mục hay khoản thu hoá đơn", (_name, source) => {
    expect(source).not.toMatch(/from\(\s*["'](?:payments|income_expenses|income_expense_items|income_expense_types)["'][^;]*?\.(?:insert|upsert)\(/);
  });

  it("màn Lương trả tiền qua đúng một cửa", () => {
    expect(files["useSalaryPayment.ts"]).toMatch(/useThuChiTraLuong\(/);
    expect(files["useThuChiTraLuong.ts"]).toMatch(/goiTraLuong\(/);
    for (const source of Object.values(files)) expect(source).not.toMatch(/salary_payout_v1|room_rent_offset_v1/);
  });
});
