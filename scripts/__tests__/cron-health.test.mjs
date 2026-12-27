import { describe, expect, it } from "vitest";

import { PHUT_TOI_DA, VIEC_BAT_BUOC, danhGia, gioToiDa } from "../check-cron-health.mjs";

const viec = (ten, them = {}) => ({ ten, lich: "*/15 * * * *", so_lan: 100, phut_dat: 10, hong_cuoi: 0, ...them });
const du = VIEC_BAT_BUOC.map((ten) => viec(ten));
const van = (them, phut = 10) => danhGia({ viec: [...du, ...them], phut }).van;

describe("gioToiDa", () => {
  it.each([
    ["*/5 * * * *", 3], ["7 * * * *", 3], ["30 seconds", 3], ["23 19 * * *", 26], ["*/10 1-10 * * *", 26],
    ["0 2 * * 1", null], ["0 2 1 * *", null], ["0 2 * 1 *", null],
  ])("%s ⇒ %s", (lich, ket) => expect(gioToiDa(lich)).toBe(ket));
});

describe("danhGia", () => {
  it("mọi việc chạy, có vài lượt hỏng lẻ ⇒ không báo", () => {
    expect(danhGia({ viec: [...du, viec("a", { hong_cuoi: 2 })], phut: PHUT_TOI_DA })).toEqual({ van: [], ghiChu: [] });
  });

  it("việc chạy dày đứng quá 3 giờ ⇒ báo dù trước đó đạt nhiều lượt", () => {
    expect(van([viec("day", { phut_dat: 180 })])).toEqual([]);
    expect(van([viec("day", { phut_dat: 181 })])).toEqual(["day: không lượt nào đạt trong 3 giờ (lịch */15 * * * *)."]);
  });

  it("việc hằng ngày hỏng ngay hôm nay ⇒ báo, không đợi đủ ba lượt", () => {
    const ngay = (them) => viec("ngay", { lich: "0 18 * * *", so_lan: 4, ...them });
    expect(van([ngay({ phut_dat: 1440 })])).toEqual([]);
    expect(van([ngay({ phut_dat: 1980, hong_cuoi: 1 })])).toEqual([expect.stringMatching(/^ngay: không lượt nào đạt trong 26 giờ/)]);
    expect(van([ngay({ phut_dat: null, hong_cuoi: 3 })])).toHaveLength(1);
  });

  it("việc chạy dày vừa hỏng ba lượt liền ⇒ báo", () => {
    expect(van([viec("day", { phut_dat: 50, hong_cuoi: 3 })])).toEqual(["day: 3 lượt gần nhất đều hỏng."]);
  });

  it("việc hằng tuần: không đòi đạt mỗi ngày, nhưng lượt duy nhất hỏng thì báo", () => {
    const tuan = (them) => viec("tuan", { lich: "0 2 * * 1", so_lan: 1, ...them });
    expect(van([tuan({ phut_dat: 5000 })])).toEqual([]);
    expect(van([tuan({ phut_dat: null, hong_cuoi: 1 })])).toEqual(["tuan: 1 lượt gần nhất đều hỏng."]);
  });

  it("việc mới thêm chưa tới giờ chỉ là ghi chú; việc bắt buộc mà chưa có lượt nào thì báo", () => {
    const chua = { so_lan: 0, phut_dat: null };
    expect(danhGia({ viec: [...du, viec("moi", chua)], phut: 1 })).toEqual({ van: [], ghiChu: [expect.stringMatching(/^moi: /)] });
    expect(danhGia({ viec: [viec(VIEC_BAT_BUOC[0], chua), ...du.slice(1)], phut: 1 }).van).toHaveLength(1);
  });

  it.each(VIEC_BAT_BUOC)("việc bắt buộc %s bị gỡ hoặc tắt ⇒ báo", (ten) => {
    expect(danhGia({ viec: du.filter((v) => v.ten !== ten), phut: 1 }).van).toEqual([`${ten}: không có trong lịch hoặc đã bị tắt.`]);
  });

  it("hàng đợi báo đẩy quá hạn hoặc chưa từng dọn ⇒ báo", () => {
    expect(van([], PHUT_TOI_DA + 1)).toHaveLength(1);
    expect(van([], null)).toEqual([expect.stringMatching(/chưa có lượt dọn nào đạt/)]);
  });
});
