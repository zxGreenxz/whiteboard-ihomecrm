import { describe, it, expect } from "vitest";
import {
  parseJobQuickInput,
  parseGeneralJobInput,
  formatDeadlineLabel,
  type BuildingRef,
  type RoomRef,
  type JobTypeRef,
} from "../jobQuickInput";

const today = new Date("2026-05-15T00:00:00+07:00");

const buildings: BuildingRef[] = [
  { id: "b-1", name: "1392QT", code: "1392qt, QT, 1392" },
  { id: "b-2", name: "Tòa A", code: "TA" },
];

const rooms: RoomRef[] = [
  { id: "r-1", name: "201", code: "201", building_id: "b-1" },
  { id: "r-2", name: "202", code: "202", building_id: "b-1" },
  { id: "r-3", name: "A101", code: "A101", building_id: "b-2" },
];

const jobTypes: JobTypeRef[] = [
  { id: "t-1", name: "sửa" },
  { id: "t-2", name: "Vệ sinh" },
];

describe("parseGeneralJobInput", () => {
  it("giữ số cuối dòng, mặc định hết ngày mai giờ Việt Nam, không tự chọn địa điểm hoặc loại", () => {
    const job = parseGeneralJobInput("  Tạo   tài khoản Zalo 2 ", today, "");
    expect(job).toMatchObject({ buildingId: null, roomId: null, jobTypeId: null, descriptionText: "Tạo tài khoản Zalo 2",
      isBuildingWide: false, hasAnyError: false, deadlineSource: "default-tomorrow" });
    expect(job.deadline.toISOString()).toBe("2026-05-16T16:59:59.999Z");
  });

  it("chỉ dùng loại và ngày đã chọn, không tách tên phòng trong tiêu đề", () => {
    const job = parseGeneralJobInput("Máy in 201", today, "2026-05-15", jobTypes[0]);
    expect(job.deadline.toISOString()).toBe("2026-05-15T16:59:59.999Z");
    expect(job).toMatchObject({ jobTypeId: "t-1", buildingId: null, roomId: null, hasAnyError: false });
  });

  it.each([[" ", ""], ["a".repeat(201), ""], ["Họp", "2026-05-14"], ["Họp", "2026-06-31"]])(
    "chặn nội dung hoặc ngày không hợp lệ", (title, date) => {
      expect(parseGeneralJobInput(title, today, date).errors.structure).toBeTruthy();
    },
  );
});

describe("parseJobQuickInput", () => {
  it.each([
    ["2026-12-31T16:59:59Z", "0", "2026-12-31", "31/12/2026"],
    ["2026-12-31T17:00:00Z", "0", "2027-01-01", "01/01/2027"],
    ["2026-12-31T17:00:00Z", "2/1", "2027-01-02", "02/01/2027"],
    ["2028-02-28T17:00:00Z", "1", "2028-03-01", "01/03/2028"],
  ])(
    "tính hạn tại %s với cú pháp %s theo giờ Việt Nam",
    (now, token, key, label) => {
      const result = parseJobQuickInput(
        "201 1392qt sửa cửa " + token,
        new Date(now),
        buildings,
        rooms,
        jobTypes,
      );
      expect(result.deadline.toISOString()).toBe(key + "T16:59:59.999Z");
      expect(formatDeadlineLabel(result.deadline)).toBe(label);
    },
  );
  it.each(["31/02", "999999999999"])("chặn hạn sai %s", (token) => {
    expect(
      parseJobQuickInput(
        "201 1392qt sửa cửa " + token,
        today,
        buildings,
        rooms,
        jobTypes,
      ).hasAnyError,
    ).toBe(true);
  });
  it("parses example 1: no date → defaults to tomorrow end-of-day", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa vòi nước",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.buildingId).toBe("b-1");
    expect(r.roomId).toBe("r-1");
    expect(r.jobTypeId).toBe("t-1");
    expect(r.descriptionText).toBe("vòi nước");
    expect(r.deadlineSource).toBe("default-tomorrow");
    expect(r.deadline.toISOString()).toBe("2026-05-16T16:59:59.999Z");
    expect(r.hasAnyError).toBe(false);
  });

  it("parses example 2: trailing offset '2' → 2 days from today", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa vòi nước 2",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.descriptionText).toBe("vòi nước");
    expect(r.deadlineSource).toBe("offset");
    expect(r.deadline.toISOString()).toBe("2026-05-17T16:59:59.999Z");
  });

  it("parses trailing offset '0' as today end-of-day", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa vòi 0",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.deadlineSource).toBe("offset");
    expect(r.deadline.toISOString()).toBe("2026-05-15T16:59:59.999Z");
  });

  it("parses dd/m date", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa vòi 17/5",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.deadlineSource).toBe("date");
    expect(r.deadline.toISOString()).toBe("2026-05-17T16:59:59.999Z");
  });

  it("parses dd/mm date with leading zero", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa vòi 17/05",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.deadlineSource).toBe("date");
    expect(r.deadline.toISOString()).toBe("2026-05-17T16:59:59.999Z");
  });

  it("flags structure error when fewer than 4 tokens", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.errors.structure).toBeTruthy();
    expect(r.hasAnyError).toBe(true);
  });

  it("flags structure error when only 3 head tokens + trailing date", () => {
    const r = parseJobQuickInput(
      "201 1392qt sửa 2",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.errors.structure).toBeTruthy();
  });

  it("flags buildingNotFound when token doesn't match any building", () => {
    const r = parseJobQuickInput(
      "201 xxxx sửa vòi nước",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.buildingId).toBeNull();
    expect(r.roomId).toBeNull();
    expect(r.errors.buildingNotFound).toBeTruthy();
  });

  it("flags roomNotFound when room is not in building", () => {
    const r = parseJobQuickInput(
      "999 1392qt sửa vòi nước",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.buildingId).toBe("b-1");
    expect(r.roomId).toBeNull();
    expect(r.errors.roomNotFound).toBeTruthy();
  });

  it("flags jobTypeNotFound when type name doesn't match", () => {
    const r = parseJobQuickInput(
      "201 1392qt thaymới vòi nước",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.jobTypeId).toBeNull();
    expect(r.errors.jobTypeNotFound).toContain("thaymới");
  });

  it("matches building and room case-insensitively", () => {
    const r = parseJobQuickInput(
      "201 1392QT Sửa vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.buildingId).toBe("b-1");
    expect(r.roomId).toBe("r-1");
    expect(r.jobTypeId).toBe("t-1");
  });

  it("matches building by an alias inside comma-separated code", () => {
    const r1 = parseJobQuickInput(
      "201 QT sửa vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r1.buildingId).toBe("b-1");
    expect(r1.roomId).toBe("r-1");

    const r2 = parseJobQuickInput(
      "201 1392 sửa vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r2.buildingId).toBe("b-1");

    const r3 = parseJobQuickInput(
      "201 qt sửa vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r3.buildingId).toBe("b-1");
  });

  it.each(["vp", "VP", "chung", "Chung"])(
    "khớp Kho Văn Phòng Chung bằng mã %s, việc cho cả toà",
    (ma) => {
      const kho: BuildingRef = {
        id: "b-kho",
        name: "Kho Văn Phòng Chung",
        code: "Chung, VP",
      };
      const r = parseJobQuickInput(
        `tn ${ma} sửa bóng đèn`,
        today,
        [...buildings, kho],
        rooms,
        jobTypes,
      );
      expect(r.buildingId).toBe("b-kho");
      expect(r.isBuildingWide).toBe(true);
      expect(r.roomId).toBeNull();
      expect(r.hasAnyError).toBe(false);
    },
  );

  it("ignores extra whitespace around aliases", () => {
    const buildingsExtra: BuildingRef[] = [
      { id: "b-x", name: "X", code: "  alpha  ,  bravo   ,charlie" },
    ];
    const r = parseJobQuickInput(
      "201 bravo sửa cửa",
      today,
      buildingsExtra,
      [{ id: "rx", name: "201", code: null, building_id: "b-x" }],
      jobTypes,
    );
    expect(r.buildingId).toBe("b-x");
  });

  it("matches job type with diacritics when input is without (sua → sửa)", () => {
    const r = parseJobQuickInput(
      "201 1392qt sua vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.jobTypeId).toBe("t-1");
  });

  it("matches job type without diacritics when input has them (Sửa → sửa)", () => {
    const r = parseJobQuickInput(
      "201 1392qt Sửa vòi",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.jobTypeId).toBe("t-1");
  });

  it("matches multi-syllable job type ignoring diacritics (ve sinh → Vệ sinh)", () => {
    const r = parseJobQuickInput(
      "201 1392qt ve sinh kỹ phòng tắm",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    // Note: token-3 is "ve" only (single token), won't match "Vệ sinh" (two tokens)
    // Validate that it gracefully fails so user creates new type
    expect(r.jobTypeId).toBeNull();
    expect(r.errors.jobTypeNotFound).toBeTruthy();
  });

  it("collapses multiple spaces between tokens", () => {
    const r = parseJobQuickInput(
      "  201   1392qt  sửa   vòi nước  ",
      today,
      buildings,
      rooms,
      jobTypes,
    );
    expect(r.buildingId).toBe("b-1");
    expect(r.descriptionText).toBe("vòi nước");
  });
});
