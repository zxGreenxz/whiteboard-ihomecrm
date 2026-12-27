import { describe, expect, it } from "vitest";
import { LAUNCHER_SECTIONS, type LauncherTile } from "@/pages/home/launcherTiles";
import {
  DEFAULT_FAVORITE_IDS,
  HOME_FAVORITES_MAX,
  HOME_FAVORITES_STORED_MAX,
  addFavorite,
  keepHiddenFavorites,
  moveFavorite,
  readSavedFavoriteIds,
  removeFavorite,
  resolveFavoriteTiles,
} from "@/pages/home/favoriteTiles";

const Icon = () => null;
const tile = (id: string): LauncherTile => ({ id, title: id, href: `/${id}`, icon: Icon, accent: "#000" });
const tiles = (...ids: string[]) => ids.map(tile);
const idsOf = (list: LauncherTile[]) => list.map((t) => t.id);

describe("Mục hay dùng — đọc giá trị đã lưu", () => {
  it("không phải mảng = chưa từng chọn (null), KHÔNG phải «đã bỏ hết»", () => {
    for (const raw of [undefined, null, "my-day", 3, {}, { ids: ["my-day"] }]) {
      expect(readSavedFavoriteIds(raw)).toBeNull();
    }
  });

  it("mảng rỗng là lựa chọn hợp lệ: người dùng đã bỏ hết", () => {
    expect(readSavedFavoriteIds([])).toEqual([]);
  });

  it("bỏ phần tử không phải chuỗi, chuỗi rỗng và id lặp; giữ thứ tự lần đầu gặp", () => {
    expect(readSavedFavoriteIds(["b", 1, "", null, "a", "b", { id: "c" }])).toEqual(["b", "a"]);
  });
});

describe("Mục hay dùng — chọn ô hiện trên dải", () => {
  it("chưa từng chọn: lấy bộ mặc định theo thứ tự ưu tiên, chỉ những ô được xem", () => {
    const visible = tiles("rooms", "my-day", "account", "invoices");
    expect(idsOf(resolveFavoriteTiles(null, visible))).toEqual(["my-day", "invoices", "rooms"]);
  });

  it("không bao giờ quá 2 hàng × 4 ô, kể cả khi dữ liệu lưu dài hơn", () => {
    const many = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const out = resolveFavoriteTiles(many, tiles(...many));
    expect(HOME_FAVORITES_MAX).toBe(8);
    expect(idsOf(out)).toEqual(many.slice(0, 8));
  });

  it("đã chọn: giữ đúng thứ tự người dùng xếp; bỏ id lạ và ô không còn quyền xem", () => {
    const visible = tiles("my-day", "contracts", "rooms");
    expect(idsOf(resolveFavoriteTiles(["rooms", "ghost", "invoices", "my-day"], visible))).toEqual(["rooms", "my-day"]);
  });

  it("đã bỏ hết thì dải trống, KHÔNG quay về mặc định", () => {
    expect(resolveFavoriteTiles([], tiles("my-day", "rooms"))).toEqual([]);
  });

  it("mọi id mặc định đều có thật trong danh mục ô (đổi id ô mà quên chỗ này là mất mục mặc định)", () => {
    const catalog = new Set(LAUNCHER_SECTIONS.flatMap((s) => s.items.map((t) => t.id)));
    expect(DEFAULT_FAVORITE_IDS.filter((id) => !catalog.has(id))).toEqual([]);
    expect(new Set(DEFAULT_FAVORITE_IDS).size).toBe(DEFAULT_FAVORITE_IDS.length);
    expect(DEFAULT_FAVORITE_IDS.length).toBeGreaterThanOrEqual(HOME_FAVORITES_MAX);
  });

  it("không mở lại Bảng tin từ mục đã lưu và giữ đúng thứ tự các ô khác", () => {
    const catalog = LAUNCHER_SECTIONS.flatMap((section) => section.items);
    const saved = readSavedFavoriteIds(["rooms", "dashboard", "bang-chinh"]);
    expect(idsOf(resolveFavoriteTiles(saved, catalog))).toEqual(["rooms", "bang-chinh"]);
    expect(catalog.some((tile) => tile.href === "/dashboard")).toBe(false);
  });

  it("id ô đã là dữ liệu người dùng lưu: đổi tên hay gỡ một id là mất mục người ta đã chọn", () => {
    // Thêm ô mới KHÔNG cần sửa danh sách này. Muốn đổi/gỡ một id bên dưới thì
    // chuyển `home_favorites` đã lưu sang id mới trước, rồi mới sửa danh sách.
    // Không có `network-center`: ô đó bật/tắt theo cờ phát hành.
    // `chi-tieu` gỡ 22/12/2026 cùng trang Báo chi nhanh: lúc gỡ không ai có mục này trong lựa chọn đã lưu.
    // `leads` gỡ cùng ngày với trang Khách hẹn: không có ô thay thế; id còn lưu thì dải bỏ qua.
    const daPhatHanh = [
      "my-day", "personal-tasks", "bang-chinh", "map", "buildings", "rooms", "tasks",
      "door-access", "sale-phong", "customers", "deposits", "contracts", "vehicles", "thu-tien",
      "thanh-toan", "invoices", "meters", "cashbook", "funds", "salary", "reports",
      "profit-report", "personal-wallet", "bank-events", "settings", "account",
    ];
    const catalog = new Set(LAUNCHER_SECTIONS.flatMap((s) => s.items.map((t) => t.id)));
    // Ô Công việc đã gộp vào Hôm nay. Đọc cấu hình cũ chuyển id ngay cả khi người dùng chưa lưu lại.
    expect(readSavedFavoriteIds(["tasks", "rooms", "my-day"])).toEqual(["my-day", "rooms"]);
    expect(readSavedFavoriteIds(daPhatHanh)?.filter((id) => !catalog.has(id))).toEqual([]);
  });
});

describe("Mục hay dùng — giá trị ghi lên máy chủ", () => {
  const dangThay = (...ids: string[]) => new Set(ids);

  it("mục đã lưu nhưng đang bị ẩn được giữ lại sau bản nháp; mục đang thấy mà vừa bỏ thì bỏ thật", () => {
    const saved = ["contracts", "invoices", "my-day"];
    expect(keepHiddenFavorites(["contracts"], saved, dangThay("contracts", "my-day"))).toEqual(["contracts", "invoices"]);
  });

  it("id lạ cũng giữ: máy còn chạy bản web cũ không được xoá ô mới chọn ở máy khác", () => {
    expect(keepHiddenFavorites([], ["o-ban-moi"], dangThay("my-day"))).toEqual(["o-ban-moi"]);
  });

  it("chưa từng lưu thì chỉ ghi đúng bản nháp", () => {
    expect(keepHiddenFavorites(["a", "b"], null, dangThay("a", "b"))).toEqual(["a", "b"]);
  });

  it("không lặp mục và không vượt trần số id được lưu", () => {
    const an = Array.from({ length: HOME_FAVORITES_STORED_MAX + 20 }, (_, i) => `an${i}`);
    const out = keepHiddenFavorites(["a"], ["a", ...an], dangThay("a"));
    expect(out).toHaveLength(HOME_FAVORITES_STORED_MAX);
    expect(out[0]).toBe("a");
    expect(new Set(out).size).toBe(out.length);
  });
});

describe("Mục hay dùng — sửa bản nháp", () => {
  it("thêm vào cuối; đã có hoặc đã đủ 8 thì giữ nguyên", () => {
    expect(addFavorite(["a"], "b")).toEqual(["a", "b"]);
    expect(addFavorite(["a", "b"], "a")).toEqual(["a", "b"]);
    const full = Array.from({ length: HOME_FAVORITES_MAX }, (_, i) => `t${i}`);
    expect(addFavorite(full, "moi")).toEqual(full);
  });

  it("bỏ đúng một mục, mục còn lại giữ thứ tự", () => {
    expect(removeFavorite(["a", "b", "c"], "b")).toEqual(["a", "c"]);
    expect(removeFavorite(["a"], "khong-co")).toEqual(["a"]);
  });

  it("đổi chỗ với mục liền kề; ở mép hoặc id lạ thì giữ nguyên", () => {
    expect(moveFavorite(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveFavorite(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveFavorite(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveFavorite(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    expect(moveFavorite(["a", "b"], "x", 1)).toEqual(["a", "b"]);
  });

  it("không sửa mảng đầu vào", () => {
    const src = ["a", "b", "c"];
    moveFavorite(src, "a", 1);
    addFavorite(src, "d");
    removeFavorite(src, "a");
    expect(src).toEqual(["a", "b", "c"]);
  });
});
