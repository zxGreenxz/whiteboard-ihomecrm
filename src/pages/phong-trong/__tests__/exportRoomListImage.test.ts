// @vitest-environment jsdom
// Chạy THẬT đường vẽ ảnh (jsdom không có canvas 2D nên dùng context ghi lại lệnh vẽ).
// Có từ 10/10/2026: một lần thay chữ hàng loạt biến colW thành tự gọi chính nó — test bảng
// (roomListTable) vẫn xanh, còn nút "Tải ảnh" trên production chết vì tràn ngăn xếp.
import { drawRoomList } from "../../../../worker/lib/room-list-layout.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawRoomListImage, PHONE_MAX_PIXELS } from "../exportRoomListImage";
import { buildRoomListTable } from "../roomListTable";
import type { Building, Room } from "../sampleData";

interface Drawn { text: string; fill: string; font: string }

function stubCanvas(): Drawn[] {
  const drawn: Drawn[] = [];
  const ctx = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "", textBaseline: "",
    measureText: (t: string) => ({ width: t.length * 8 }),
    fillText(this: { fillStyle: string; font: string }, text: string) { drawn.push({ text, fill: this.fillStyle, font: this.font }); },
    scale() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    closePath() {}, arcTo() {}, save() {}, restore() {},
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  return drawn;
}

const room = (over: Partial<Room>): Room => ({
  id: "r1", no: 502, code: "502", buildingId: "b1", buildingName: "", buildingArea: "", buildingAddr: "",
  floor: 5, type: "", price: 4, area: 20, status: "free", amenities: [], availDate: null, imgCount: 0, phClass: "",
  x: 0, y: 0, w: 0, h: 0, ...over,
});
const building = (over: Partial<Building>): Building => ({
  id: "b1", code: "", name: "102LVT", area: "", district: "", manager: "admin ihome+", phone: "0923 889 880",
  hotline: "0923 889 880", salePolicy: "Nước 100k/người\nXe free",
  address: "102/30 Lê Văn Thọ, khu phố 6, Phường Thông Tây Hội, Thành phố Hồ Chí Minh", liftLabel: "Thang máy",
  elecRate: 3500, lift: true, policy: "", floors: [], freeCount: 1, total: 1,
  rooms: [room({ saleNote: "Ký 1 năm giảm 200k suốt HĐ" })], ...over,
});

afterEach(() => vi.restoreAllMocks());

describe("drawRoomListImage", () => {
  it("vẽ được bảng đủ cột, đúng màu, không chữ admin", () => {
    const drawn = stubCanvas();
    const table = buildRoomListTable([
      building({}),
      building({ id: "b2", name: "403PVB", address: "403PVB, Phường 15, Quận Tân Bình, Hồ Chí Minh", phone: "0708 882 357",
        liftLabel: "Thang bộ", rooms: [room({ id: "r2", code: "401", buildingId: "b2" })] }),
    ]);
    const canvas = drawRoomListImage(table);
    expect(canvas.width).toBe(1534 * 2);
    const texts = drawn.map((d) => d.text);
    for (const h of ["TÒA NHÀ", "PHÒNG", "GIÁ", "CHÍNH SÁCH SALE", "LOẠI PHÒNG", "NỘI THẤT", "TÌNH TRẠNG"]) expect(texts).toContain(h);
    expect(texts).toEqual(expect.arrayContaining(["0923 889 880", "Nước 100k/người", "Xe free", "Thang máy", "Thang bộ", "0708 882 357"]));
    expect(drawn.filter(d => d.fill === "#a1361b").map(d => d.text).join(" ")).toContain("Ký 1 năm giảm 200k suốt HĐ");
    // Toàn bộ chữ ô địa chỉ cùng một màu mực.
    expect(new Set(drawn.filter((d) => /Lê Văn Thọ|Thông Tây Hội|Tân Bình/.test(d.text)).map((d) => d.fill))).toEqual(new Set(["#101f29"]));
    expect(texts.join(" ")).not.toMatch(/admin ihome|Thành phố|Hồ Chí Minh/i);
    // Khối đầu chỉ in chữ chủ gõ — không tự sinh "Điện 3.500đ/số" từ giá điện tòa.
    expect(texts.some((t) => /đ\/số/.test(t))).toBe(false);
  });

  it("ô rỗng/ít dữ liệu vẫn vẽ được (không địa chỉ, không thang, không hotline)", () => {
    stubCanvas();
    const table = buildRoomListTable([building({ address: "", liftLabel: null, phone: "", hotline: "", salePolicy: "", elecRate: null })]);
    expect(() => drawRoomListImage(table)).not.toThrow();
  });

  it("bảng dài quá khung vẽ của iPhone thì thu nhỏ cả bảng, không mất hàng nào", () => {
    const drawn = stubCanvas();
    const rooms = Array.from({ length: 90 }, (_, index) => room({ id: `r${index}`, code: String(100 + index) }));
    const table = buildRoomListTable([building({ rooms })]);
    const full = drawRoomListImage(table);
    const words = drawn.splice(0).map((d) => d.text);
    const small = drawRoomListImage(table, PHONE_MAX_PIXELS);
    expect(full.width * full.height).toBeGreaterThan(PHONE_MAX_PIXELS);
    expect(small.width * small.height).toBeLessThanOrEqual(PHONE_MAX_PIXELS);
    expect(small.width / small.height).toBeCloseTo(full.width / full.height, 2);
    expect(drawn.map((d) => d.text)).toEqual(words);
  });
});

describe("Mẫu chung cho Zalo và web", () => {
  it("hiển thị đúng mốc, tiền lẻ, nội quy và số mở cửa từ nguồn", () => {
    const drawn = stubCanvas();
    const table = buildRoomListTable([building({
      hotline: "0999 111 111", phone: "0999 111 111", liftLabel: null, elecRate: 3800,
      imageTerms: { elevator: false, water: 100000, service: 150000, tiers: [
        { min_months: 6, max_months: 9, rate_percent: 50 }, { min_months: 10, max_months: 13, rate_percent: 65 },
      ] },
      salePolicy: "Điện: 3800k/kw với nhà thang máy.\nTòa khác điện 3900/kw\n3500k/kw với nhà thang bộ.\nNước: 100k/người, Phí dịch vụ: 150k/phòng\nXe Free , Wifi Free, Có máy giặt chung, Sân phơi\nTối đa 3 người, 2 xe, KHÔNG NHẬN XE ĐIỆN, Chỉ nhận nuôi mèo với phòng ban công",
    })]);
    drawRoomListImage(table);
    const words = drawn.map(d => d.text.trim());
    expect(words).toEqual(expect.arrayContaining(["Thang bộ", "Điện 3k8, Nước 100k, PDV 150k", "6–9 tháng", "10–13 tháng", "50%", "65%", "Gửi xe và Wi-Fi miễn phí"]));
    expect(words.join(" ")).not.toMatch(/3900|3500|3800|tháng hợp đồng/);
    expect(drawn.find(d => d.text === "0999 111 111")).toMatchObject({ fill: "#cf1026", font: expect.stringContaining("900 36px") });
    expect(drawn.find(d => d.text === "KHÔNG NHẬN XE ĐIỆN")).toMatchObject({ fill: "#ae2718", font: expect.stringContaining("800 20px") });
    const web = drawn.splice(0);
    drawRoomList(table, () => document.createElement("canvas"));
    expect(drawn).toEqual(web);
  });

  it("không gán giá hay hoa hồng mẫu cho tòa thiếu cấu hình, giữ chính sách tự nhập", () => {
    const drawn = stubCanvas();
    const table = buildRoomListTable([building({ elecRate: null, liftLabel: null, salePolicy:"Nhận khách theo lịch hẹn", imageTerms:null })]);
    drawRoomListImage(table);
    const words = drawn.map(d=>d.text).join(" ");
    expect(words).toContain("Nhận khách theo lịch hẹn");
    expect(words).not.toMatch(/Thang máy|Thang bộ|PDV|Hoa hồng|Điện/);
  });
});
