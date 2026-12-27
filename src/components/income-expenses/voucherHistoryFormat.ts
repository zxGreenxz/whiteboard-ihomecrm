// Dịch nhật ký thay đổi của phiếu thu/chi (app_private.income_expense_change_log,
// đọc qua public.get_voucher_change_log_v1) sang tiếng người.
//
// Người đọc màn này là kế toán / chủ nhà, không phải lập trình viên: họ cần
// thấy "Ghi chú: (trống) → MOI", "Số tiền: 500.000 đ → 600.000 đ", chứ không
// phải `{"notes": null}` hay tên cột `payer_name`. Module này CỐ Ý thuần tuý
// (không React, không supabase) để test chạy thẳng ở môi trường node.

import type { VoucherChangeLogEntry } from "@/hooks/income-expenses/flexMutations";

/** Nhãn tiếng Việt của cột. Cột KHÔNG có trong bảng này bị coi là kỹ thuật. */
const COLUMN_LABELS: Record<string, string> = {
  // income_expenses
  name: "Tên phiếu",
  code: "Mã phiếu",
  type: "Loại phiếu",
  total_amount: "Số tiền",
  voucher_date: "Ngày thu/chi",
  notes: "Ghi chú",
  payer_name: "Người nhận/trả",
  account_id: "Sổ quỹ",
  building_id: "Toà nhà",
  room_id: "Phòng",
  tenant_id: "Khách thuê",
  contract_id: "Hợp đồng",
  invoice_id: "Hoá đơn",
  handover_id: "Lần bàn giao",
  attachments: "Đính kèm",
  approval_status: "Trạng thái phiếu",
  approved_at: "Mốc ghi nhận",
  approved_by: "Người ghi nhận",
  posting_status: "Trạng thái ghi sổ",
  posting_mode: "Cách ghi sổ",
  review_state: "Trạng thái xem xét",
  cancellation_kind: "Kiểu huỷ",
  deleted_at: "Mốc xoá",
  verified_at: "Mốc đã kiểm",
  verified_by: "Người kiểm",
  verified_note: "Ghi chú kiểm",
  repeat_cycle: "Chu kỳ lặp",
  repeat_remaining: "Số kỳ còn lại",
  repeat_next_date: "Kỳ kế tiếp",
  // Đợt 1 sửa phiếu (25/09/2026): các cột phiếu Chưa chi, Chờ thu đổi được khi sửa.
  repeat_count: "Số lần lặp",
  repeat_infinity: "Lặp vô hạn",
  repeat_auto_approve: "Tự ghi nhận phiếu con",
  counts_in_business_result: "Tính vào lợi nhuận",
  verified_by_name: "Người kiểm",
  business_result_accounting: "Tính vào KQKD",
  kqkd_amount: "Phần tính KQKD",
  receive_bank_name: "Ngân hàng nhận",
  receive_bank_account: "Số tài khoản nhận",
  shareholder_id: "Cổ đông",
  system_source: "Nguồn hệ thống",
  has_restricted_item: "Có hạng mục hạn chế",
  // Vị trí lúc thu tiền: record_payment_gps ghi MỘT lần ngay sau khi lập phiếu thu.
  collect_geofence_status: "Vị trí lúc thu tiền",
  collect_distance_m: "Cách toà nhà",
  // collect_lng gộp vào dòng này (COLUMN_ALIAS) — không in toạ độ thô.
  collect_lat: "Toạ độ lúc thu",
  // income_expense_items
  income_expense_type_id: "Hạng mục",
  description: "Diễn giải",
  quantity: "Số lượng",
  unit_price: "Đơn giá",
  amount: "Thành tiền",
  start_date: "Từ ngày",
  end_date: "Đến ngày",
};

/** Cột tiền — in theo định dạng Việt Nam kèm "đ". */
const MONEY_COLUMNS = new Set([
  "total_amount",
  "amount",
  "unit_price",
  "kqkd_amount",
]);

/** Cột ngày thuần (không giờ). */
const DATE_COLUMNS = new Set([
  "voucher_date",
  "start_date",
  "end_date",
  "repeat_next_date",
]);

/** Cột mốc thời gian (có giờ). */
const TIMESTAMP_COLUMNS = new Set([
  "approved_at",
  "deleted_at",
  "verified_at",
  "created_at",
  "cancelled_at",
]);

/** Cột gộp vào một dòng chung: kinh độ đi cùng vĩ độ thành "Toạ độ lúc thu". */
const COLUMN_ALIAS: Record<string, string> = { collect_lng: "collect_lat" };

/** Toạ độ người thu: chỉ nói đã ghi hay chưa, không đưa số thô lên màn kế toán. */
const COORDINATE_COLUMNS = new Set(["collect_lat", "collect_lng"]);
export const COORDINATE_RECORDED_TEXT = "Đã ghi";
export const RECORDED_CHANGED_TEXT = "Đã đổi";

/** Cột có nhãn nhưng ít giá trị đối soát — xếp sau các cột có nhãn khác. */
const LATE_COLUMNS = new Set(["collect_lat"]);

/**
 * "ok" của record_payment_gps có hai nghĩa: đã đo và nằm trong bán kính toà, HOẶC toà
 * chưa có toạ độ nên không đo được (khoảng cách trống). Nghĩa sau không được nói là
 * "Tại toà nhà".
 */
export const GEOFENCE_OK_UNMEASURED_TEXT = "Đã lấy vị trí — toà chưa có toạ độ để đối chiếu";

/** Giá trị enum → chữ hiển thị (khớp badge trạng thái đang dùng ở danh sách). */
const ENUM_LABELS: Record<string, Record<string, string>> = {
  type: { INCOME: "Phiếu thu", EXPENSE: "Phiếu chi" },
  approval_status: {
    UNAPPROVED: "Chưa ghi nhận",
    APPROVED: "Đã ghi nhận",
    CANCELLED: "Đã huỷ",
  },
  posting_status: {
    UNPOSTED: "Chưa ghi sổ",
    POSTED: "Đã ghi sổ",
    REVERSED: "Đã hoàn tác",
    NOT_APPLICABLE: "Không ghi sổ",
  },
  posting_mode: { CASHBOOK: "Ghi vào sổ quỹ", NON_CASH: "Bút toán không tiền" },
  review_state: {
    PENDING: "Chờ xem xét",
    CHANGES_REQUESTED: "Yêu cầu sửa lại",
    DISPUTED: "Đang tranh chấp",
    RESOLVED: "Đã xử lý xong",
  },
  cancellation_kind: {
    CANCELLED_UNPOSTED: "Huỷ khi chưa ghi sổ",
    CANCELLED_AFTER_POSTING: "Huỷ sau khi đã ghi sổ",
  },
  collect_geofence_status: {
    ok: "Tại toà nhà",
    out_of_range: "Ngoài phạm vi toà",
    gps_denied: "Máy không cho lấy vị trí",
  },
  repeat_cycle: {
    NONE: "Không lặp",
    WEEK: "Hàng tuần",
    MONTH: "Hàng tháng",
    QUARTER: "Hàng quý",
    YEAR: "Hàng năm",
  },
};

export const EMPTY_VALUE_TEXT = "(trống)";

/** Tên của các mã trong nhật ký: mã → tên (useVoucherLogNames). */
export type LogNames = Readonly<Record<string, string>>;

/** Cột chứa mã, và bảng giữ tên của mã đó. */
export const NAMED_COLUMNS = {
  income_expense_type_id: "income_expense_types",
  account_id: "accounts",
  building_id: "buildings",
  room_id: "rooms",
} as const;
export const UNKNOWN_NAME_TEXT = "Không rõ tên";
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * "2026-07-30" là ngày THUẦN — `new Date()` đọc nó là nửa đêm UTC, máy ở múi
 * giờ âm sẽ hiển thị lùi một ngày. Đảo chuỗi bằng tay, không đụng Date.
 */
const formatDateOnly = (value: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  return `${m[3]}/${m[2]}/${m[1]}`;
};

const formatTimestamp = (value: string): string => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** Mốc thời gian của một dòng nhật ký (public — dialog dùng lại). */
export const formatLogMoment = (value: string | null | undefined): string =>
  value ? formatTimestamp(value) : EMPTY_VALUE_TEXT;

export const formatMoney = (value: number): string =>
  `${value.toLocaleString("vi-VN")} đ`;

/** Một giá trị thô trong jsonb before/after → chuỗi đọc được. */
export const formatCellValue = (column: string, raw: unknown, names: LogNames = {}): string => {
  if (raw === null || raw === undefined) return EMPTY_VALUE_TEXT;

  if (Array.isArray(raw)) {
    if (raw.length === 0) return EMPTY_VALUE_TEXT;
    if (column === "attachments") return `${raw.length} tệp`;
    return raw.map((x) => formatCellValue(column, x, names)).join(", ");
  }

  if (typeof raw === "boolean") return raw ? "Có" : "Không";

  if (typeof raw === "object") return JSON.stringify(raw);

  if (COORDINATE_COLUMNS.has(column)) return COORDINATE_RECORDED_TEXT;

  const text = String(raw);
  if (text === "") return EMPTY_VALUE_TEXT;

  if (column in NAMED_COLUMNS) return names[text] ?? UNKNOWN_NAME_TEXT;
  // Cột khác cũng có thể chứa mã (người ghi nhận, hợp đồng, lần bàn giao…): có tên thì nói tên, không thì chỉ nói đã ghi.
  if (UUID_PATTERN.test(text)) return names[text] ?? COORDINATE_RECORDED_TEXT;

  const enumMap = ENUM_LABELS[column];
  if (enumMap && enumMap[text]) return enumMap[text];

  if (MONEY_COLUMNS.has(column)) {
    const n = Number(text);
    if (Number.isFinite(n)) return formatMoney(n);
  }
  if (column === "collect_distance_m") {
    const n = Number(text);
    if (Number.isFinite(n)) return `${n.toLocaleString("vi-VN")} m`;
  }
  if (DATE_COLUMNS.has(column)) return formatDateOnly(text);
  if (TIMESTAMP_COLUMNS.has(column)) return formatTimestamp(text);

  return text;
};

export interface FieldChange {
  column: string;
  label: string;
  before: string;
  after: string;
  /** Cột không có nhãn tiếng Việt — vẫn hiện (nhật ký không được giấu), nhưng xếp sau. */
  technical: boolean;
}

export interface HumanChangeEntry {
  at: string;
  atText: string;
  actorName: string;
  /** "Phiếu" hoặc "Hạng mục". */
  scopeLabel: string;
  /** Câu mô tả gọn: "DEMO Kế Toán sửa phiếu". */
  headline: string;
  changes: FieldChange[];
}

const SCOPE_LABELS: Record<string, string> = {
  VOUCHER: "Phiếu",
  ITEM: "Hạng mục",
};

const OP_VERBS: Record<string, string> = {
  INSERT: "thêm",
  UPDATE: "sửa",
  DELETE: "xoá",
};

const CREATED_MARKER = "*created*";
const DELETED_MARKER = "*deleted*";

const labelOf = (column: string) => COLUMN_LABELS[COLUMN_ALIAS[column] ?? column];

const rankOf = (c: FieldChange) => (c.technical ? 2 : LATE_COLUMNS.has(c.column) ? 1 : 0);

const sortChanges = (a: FieldChange, b: FieldChange) => {
  if (rankOf(a) !== rankOf(b)) return rankOf(a) - rankOf(b);
  return a.label.localeCompare(b.label, "vi");
};

/** Giá trị một vế (trước/sau) cần nhìn cả dòng: toạ độ gộp đôi, "ok" chưa đo khoảng cách. */
const formatSide = (
  column: string,
  row: Record<string, unknown> | null | undefined,
  names?: LogNames,
): string => {
  const value = row?.[column] ?? null;
  if (column === "collect_lat") {
    return value === null && (row?.collect_lng ?? null) === null
      ? EMPTY_VALUE_TEXT
      : COORDINATE_RECORDED_TEXT;
  }
  if (
    column === "collect_geofence_status" &&
    value === "ok" &&
    (row?.collect_distance_m ?? null) === null
  ) {
    return GEOFENCE_OK_UNMEASURED_TEXT;
  }
  return formatCellValue(column, value, names);
};

/** Dịch một dòng nhật ký thô thành cấu trúc để render. */
export const humanizeChangeEntry = (
  entry: VoucherChangeLogEntry,
  names?: LogNames,
): HumanChangeEntry => {
  const scopeLabel = SCOPE_LABELS[entry.scope] ?? entry.scope;
  const verb = OP_VERBS[entry.op] ?? entry.op.toLowerCase();
  const actorName = entry.actor_name?.trim() || "Hệ thống";

  const cols = entry.cols ?? [];
  const isCreate = entry.op === "INSERT" || cols.includes(CREATED_MARKER);
  const isDelete = entry.op === "DELETE" || cols.includes(DELETED_MARKER);

  // INSERT/DELETE ghi NGUYÊN dòng: liệt kê hết là một bức tường cột kỹ thuật.
  // Chỉ nêu những cột có nhãn và có giá trị — đủ để hiểu "đã thêm/xoá cái gì".
  const source = isCreate ? entry.after : isDelete ? entry.before : null;
  const rawColumns =
    source !== null
      ? Object.keys(source).filter(
          (c) => labelOf(c) !== undefined && source[c] !== null && source[c] !== "",
        )
      : cols.filter((c) => c !== CREATED_MARKER && c !== DELETED_MARKER);
  const columns = [...new Set(rawColumns.map((c) => COLUMN_ALIAS[c] ?? c))];

  const changes: FieldChange[] = columns.map((column) => {
    const label = labelOf(column);
    const before = isCreate ? EMPTY_VALUE_TEXT : formatSide(column, entry.before, names);
    const after = isDelete ? EMPTY_VALUE_TEXT : formatSide(column, entry.after, names);
    return {
      column,
      label: label ?? column,
      before,
      // Đổi từ mã này sang mã khác mà cả hai không có tên: «Đã ghi → Đã ghi» đọc như không đổi gì.
      after: before === COORDINATE_RECORDED_TEXT && after === before ? RECORDED_CHANGED_TEXT : after,
      technical: label === undefined,
    };
  });
  changes.sort(sortChanges);

  return {
    at: entry.at,
    atText: formatLogMoment(entry.at),
    actorName,
    scopeLabel,
    headline: `${actorName} ${verb} ${scopeLabel.toLowerCase()}`,
    changes,
  };
};

type LogRow = Record<string, unknown>;
/** Các dòng nhật ký của một lần lưu, ít nhất một dòng. */
type SaveGroup = [VoucherChangeLogEntry, ...VoucherChangeLogEntry[]];

/** Các cột người dùng nhập trên một dòng hạng mục, theo thứ tự hiện. */
const ITEM_COLUMNS = ["income_expense_type_id", "description", "quantity", "unit_price", "amount", "start_date", "end_date"];
const sameCell = (a: LogRow, b: LogRow, column: string) => String(a[column] ?? "") === String(b[column] ?? "");
const sameItem = (a: LogRow, b: LogRow) => ITEM_COLUMNS.every((column) => sameCell(a, b, column));

const itemText = (row: LogRow, names?: LogNames): string => {
  const note = String(row.description ?? "").trim();
  return `${formatCellValue("income_expense_type_id", row.income_expense_type_id, names)}${note ? ` (${note})` : ""} · ${formatCellValue("amount", row.amount)}`;
};

/** Hạng mục trước → sau. Lưu phiếu là chép lại cả danh sách, nên dòng cũ phải ghép với dòng mới để thấy đúng ô đã đổi. */
const itemChanges = (removed: LogRow[], added: LogRow[], names?: LogNames): FieldChange[] => {
  const cu = [...removed], moi = [...added], cap: [LogRow, LogRow][] = [];
  const ghep = (hop: (a: LogRow, b: LogRow) => boolean) => {
    for (const a of [...cu]) {
      const b = moi.find((x) => hop(a, x));
      if (!b) continue;
      cap.push([a, b]);
      moi.splice(moi.indexOf(b), 1);
      cu.splice(cu.indexOf(a), 1);
    }
  };
  ghep(sameItem);
  ghep((a, b) => sameCell(a, b, "income_expense_type_id"));
  ghep(() => true);
  const changes: FieldChange[] = cap
    .map(([a, b]) => ({ a, b, dong: added.indexOf(b) + 1 }))
    .sort((x, y) => x.dong - y.dong)
    .flatMap(({ a, b, dong }) => ITEM_COLUMNS.filter((column) => !sameCell(a, b, column)).map((column) => ({
      column: `item.${dong}.${column}`,
      label: `${added.length > 1 ? `Dòng ${dong} · ` : ""}${COLUMN_LABELS[column]}`,
      before: formatCellValue(column, a[column], names),
      after: formatCellValue(column, b[column], names),
      technical: false,
    })));
  moi.forEach((row, i) => changes.push({ column: `item.them.${i}`, label: "Thêm hạng mục", before: EMPTY_VALUE_TEXT, after: itemText(row, names), technical: false }));
  cu.forEach((row, i) => changes.push({ column: `item.bo.${i}`, label: "Bỏ hạng mục", before: itemText(row, names), after: EMPTY_VALUE_TEXT, technical: false }));
  return changes;
};

/**
 * Các dòng nhật ký của MỘT lần lưu có đụng hạng mục. Máy chủ thêm dòng mới trước rồi mới bỏ dòng cũ nên tổng tiền đi qua
 * những số chưa từng có ngoài lần lưu đó; ở đây chỉ còn trước → sau của cả lần.
 */
const humanizeOneSave = (group: SaveGroup, names?: LogNames): HumanChangeEntry[] => {
  const cuToiMoi = [...group].reverse();
  const dongPhieu = cuToiMoi.filter((e) => e.scope === "VOUCHER" && e.op === "UPDATE");
  const dongHang = cuToiMoi.filter((e) => e.scope === "ITEM" && (e.op === "INSERT" || e.op === "DELETE"));
  const rieng = group.filter((e) => !dongPhieu.includes(e) && !dongHang.includes(e)).map((e) => humanizeChangeEntry(e, names));

  const before: LogRow = {}, after: LogRow = {};
  for (const e of dongPhieu) {
    for (const column of e.cols ?? []) {
      if (!(column in before)) before[column] = e.before?.[column] ?? null;
      after[column] = e.after?.[column] ?? null;
    }
  }
  const cols = Object.keys(after).filter((column) => JSON.stringify(before[column]) !== JSON.stringify(after[column]));
  const phieu = humanizeChangeEntry({ ...group[0], scope: "VOUCHER", op: "UPDATE", cols, before, after }, names);

  const them = dongHang.flatMap((e) => (e.op === "INSERT" && e.after ? [e.after] : []));
  const bo = dongHang.flatMap((e) => (e.op === "DELETE" && e.before ? [e.before] : []))
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  // Dòng vừa thêm vừa bỏ trong cùng lần lưu thì coi như chưa từng có.
  const coTrong = (rows: LogRow[], row: LogRow) => row.id != null && rows.some((x) => x.id === row.id);
  const hang = itemChanges(bo.filter((row) => !coTrong(them, row)), them.filter((row) => !coTrong(bo, row)), names);

  const changes = [...phieu.changes.filter((c) => !c.technical), ...hang, ...phieu.changes.filter((c) => c.technical)];
  if (changes.length === 0) return rieng;
  const headline = them.length > 0 && bo.length === 0 ? `${phieu.actorName} thêm hạng mục` : phieu.headline;
  return [{ ...phieu, headline, changes }, ...rieng];
};

/** Nhật ký từ mới tới cũ. Mốc `at` là giờ của giao dịch, nên các dòng của một lần lưu có cùng `at` và cùng người. */
export const humanizeChangeLog = (
  entries: VoucherChangeLogEntry[] | null | undefined,
  tenTheoMa?: LogNames,
): HumanChangeEntry[] => {
  // Người ghi nhận, người kiểm thường cũng là người thao tác, nên tên có sẵn trong chính nhật ký.
  const names: LogNames = {
    ...Object.fromEntries((entries ?? []).flatMap((e) => (e.actor_id && e.actor_name ? [[e.actor_id, e.actor_name]] : []))),
    ...tenTheoMa,
  };
  const groups: SaveGroup[] = [];
  for (const entry of entries ?? []) {
    const cuoi = groups[groups.length - 1];
    if (cuoi && cuoi[0].at === entry.at && cuoi[0].actor_id === entry.actor_id) cuoi.push(entry);
    else groups.push([entry]);
  }
  return groups.flatMap((group) => group.length > 1 && group.some((e) => e.scope === "ITEM")
    ? humanizeOneSave(group, names)
    : group.map((entry) => humanizeChangeEntry(entry, names)));
};

/** Giải thích kiểu huỷ cho người không rành kế toán. */
export const CANCELLATION_KIND_TEXT: Record<
  string,
  { label: string; hint: string }
> = {
  CANCELLED_UNPOSTED: {
    label: "Huỷ khi chưa ghi sổ",
    hint: "Phiếu chưa từng đụng tồn quỹ nên huỷ không làm thay đổi số dư sổ nào.",
  },
  CANCELLED_AFTER_POSTING: {
    label: "Huỷ sau khi đã ghi sổ",
    hint: "Tiền đã trừ thẳng khỏi tồn quỹ ngay lúc huỷ; bút toán gốc vẫn nằm trong lịch sử sổ.",
  },
};

export const cancellationKindText = (kind: string | null | undefined) =>
  (kind && CANCELLATION_KIND_TEXT[kind]) || null;
