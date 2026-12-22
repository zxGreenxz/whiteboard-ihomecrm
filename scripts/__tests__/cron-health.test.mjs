import { describe, expect, it } from "vitest";

import { PHUT_TOI_DA, VIEC_BAT_BUOC, chayMoiNgay, danhGia } from "../check-cron-health.mjs";

const viec = (ten, them = {}) => ({ ten, lich: "*/15 * * * *", so_lan: 100, dat_26h: 90, hong_3_cuoi: 0, ...them });
const du = VIEC_BAT_BUOC.map((ten) => viec(ten));
const van = (them, phut = 10) => danhGia({ viec: [...du, ...them], phut }).van;

describe("chayMoiNgay", () => {
  it.each([
    ["*/5 * * * *", true], ["23 19 * * *", true], ["30 seconds", true],
    ["0 2 * * 1", false], ["0 2 1 * *", false], ["0 2 * 1 *", false],
  ])("%s ⇒ %s", (lich, ket) => expect(chayMoiNgay(lich)).toBe(ket));
});

describe("danhGia", () => {
  it("mọi việc chạy, có vài lượt hỏng lẻ ⇒ không báo", () => {
    expect(danhGia({ viec: [...du, viec("a", { hong_3_cuoi: 2 })], phut: PHUT_TOI_DA })).toEqual({ van: [], ghiChu: [] });
  });

  it("việc hằng ngày hỏng ngay hôm nay ⇒ báo, không đợi đủ ba lượt", () => {
    expect(van([viec("ngay", { lich: "0 18 * * *", so_lan: 3, dat_26h: 0, hong_3_cuoi: 1 })])).toEqual([expect.stringMatching(/^ngay: không lượt nào đạt/)]);
  });

  it("việc chạy dày vừa đứng: ba lượt cuối đều hỏng ⇒ báo dù trước đó còn đạt", () => {
    expect(van([viec("day", { hong_3_cuoi: 3 })])).toEqual(["day: ba lượt gần nhất đều hỏng."]);
  });

  it("việc hằng tuần không bị đòi đạt mỗi 26 giờ", () => {
    expect(van([viec("tuan", { lich: "0 2 * * 1", so_lan: 1, dat_26h: 0 })])).toEqual([]);
  });

  it("việc mới thêm chưa tới giờ chỉ là ghi chú; việc bắt buộc mà chưa có lượt nào thì báo", () => {
    expect(danhGia({ viec: [...du, viec("moi", { so_lan: 0, dat_26h: 0 })], phut: 1 })).toEqual({ van: [], ghiChu: [expect.stringMatching(/^moi: /)] });
    expect(danhGia({ viec: [viec(VIEC_BAT_BUOC[0], { so_lan: 0, dat_26h: 0 }), du[1]], phut: 1 }).van).toHaveLength(1);
  });

  it("việc bắt buộc bị gỡ hoặc tắt ⇒ báo", () => {
    expect(danhGia({ viec: [du[0]], phut: 1 }).van).toEqual([`${VIEC_BAT_BUOC[1]}: không có trong lịch hoặc đã bị tắt.`]);
  });

  it("hàng đợi báo đẩy quá hạn hoặc chưa từng dọn ⇒ báo", () => {
    expect(van([], PHUT_TOI_DA + 1)).toHaveLength(1);
    expect(van([], null)).toEqual([expect.stringMatching(/chưa có lượt dọn nào đạt/)]);
  });
});
