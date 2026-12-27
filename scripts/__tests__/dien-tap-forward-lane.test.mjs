// Sổ cho scripts/dien-tap-forward-lane.mjs.
//
// Luật đắt nhất ở đây là ĐỐI CHIẾU HAI CHIỀU với sổ kỳ vọng: một file
// dung-vi-du-lieu mà chạy SẠCH trên database rỗng cũng đỏ y như một file lỗi
// không khai — chiều thứ hai là thứ bắt được "môi trường diễn tập dễ hơn thực
// tế" (ai đó seed dữ liệu, hay shim cấp thừa quyền), và là chiều dễ bị cắt
// nhất khi ai đó "đơn giản hoá" phép so về "có lỗi / không có lỗi".
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { publicInvoiceFixture, lifecycleFixture, workAIFixture, zaloRoomFixture, zaloReminderFixture, TOI_THIEU_FILE, chonFileForwardLane, doiChieuKyVong, thamSoGiaoDich } from "../dien-tap-forward-lane.mjs";

const CUTOFF = "20260805120000";

describe("bọc giao dịch giống forward lane", () => {
  const than = "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $f$\nBEGIN\n  NULL;\nEND\n$f$;";
  it("file mới không tự mở giao dịch thì chạy trong một giao dịch", () => {
    expect(thamSoGiaoDich("20261226132500_a.sql", than)).toEqual(["--single-transaction"]);
  });
  it("file tự mở giao dịch và file cũ giữ cách chạy đã đo", () => {
    expect(thamSoGiaoDich("20261226132500_a.sql", "BEGIN;\n" + than + "\nCOMMIT;")).toEqual([]);
    expect(thamSoGiaoDich("20261225120516_a.sql", than)).toEqual([]);
  });
});

describe("current lifecycle scheduler environment expectation", () => {
  const name = "20260928042301_lifecycle_reminder_cron.sql";
  const ledger = JSON.parse(readFileSync(new URL("../../supabase/baseline/forward-lane-expectations.json", import.meta.url), "utf8"));
  const expected = { [name]: ledger.expectations[name] };

  it("recognizes the measured missing pg_cron platform failure on the plain PostgreSQL drill", () => {
    const result = doiChieuKyVong([{ ten: name, ok: false, stderr: 'psql:<stdin>:3: ERROR: extension "pg_cron" is not available' }], expected);
    expect(result.dat).toBe(true);
    expect(result.dong[0].trangThai).toBe("dung-dung-ky-vong");
  });

  it("does not hide a different scheduler schema failure behind the platform exception", () => {
    const result = doiChieuKyVong([{ ten: name, ok: false, stderr: 'ERROR: column "unexpected" does not exist' }], expected);
    expect(result.dat).toBe(false);
    expect(result.dong[0].trangThai).toBe("LECH");
  });

  it("rejects unexpected clean scheduler replay rather than retaining a stale environment exception", () => {
    const result = doiChieuKyVong([{ ten: name, ok: true, stderr: "" }], expected);
    expect(result.dat).toBe(false);
    expect(result.dong[0].trangThai).toBe("LECH");
  });
});

describe("khôi phục nhắc việc sau khi có công thức nợ", () => {
  const name = "20261021171251_nhac_viec_server_lifecycle_v1.sql";
  const invoice = "20261021183549_invoice_effective_outstanding_v1.sql";
  const read = file => readFileSync(new URL("../../supabase/" + file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const source = read("migrations/" + name);
  const formula = read("migrations/" + invoice);
  const ledger = JSON.parse(read("baseline/forward-lane-expectations.json")).expectations;
  const stop = { ten: name, ok: false, stderr: "ERROR: nhac_viec_server_lifecycle_v1: cần công thức nợ chung 20261021183549_invoice_effective_outstanding_v1" };
  const applied = { ten: invoice, ok: true, stderr: "" };
  const results = [stop, applied];

  it("giữ nguyên lần dừng, chạy lại nguyên SQL và xác nhận đúng hàm nhận thông báo", () => {
    const input = lifecycleFixture(source.replaceAll("\n", "\r\n"), formula, results, ledger);
    expect(input.startsWith(source)).toBe(true);
    expect(input.slice(source.length)).toContain("55f995dbbcb3adcc9d0bbea92289bf49");
    expect(input.slice(source.length)).toContain("app_private.lifecycle_family_event_v1(text)");
    expect(doiChieuKyVong(results, { [name]: ledger[name] }).dat).toBe(true);
  });

  it("chặn khi một trong hai nguồn đã đổi hoặc sổ sai thông điệp", () => {
    expect(() => lifecycleFixture(source + " ", formula, results, ledger)).toThrow(/nguồn/);
    expect(() => lifecycleFixture(source, formula + " ", results, ledger)).toThrow(/nguồn/);
    expect(() => lifecycleFixture(source, formula, results, {})).toThrow(/điểm dừng/);
    const modified = { [name]: { ...ledger[name], thongDiep: "ERROR" } };
    expect(() => lifecycleFixture(source, formula, results, modified)).toThrow(/điểm dừng/);
  });

  it.each([
    ["thiếu lần dừng", [applied]],
    ["chạy sạch bất ngờ", [{ ...stop, ok: true }, applied]],
    ["dừng sai lỗi", [{ ...stop, stderr: "ERROR: thiếu bảng" }, applied]],
    ["thiếu công thức", [stop]],
    ["sai thứ tự", [applied, stop]],
    ["công thức thất bại", [stop, { ...applied, ok: false }]],
  ])("chặn khi %s", (_, measured) => {
    expect(() => lifecycleFixture(source, formula, measured, ledger)).toThrow(/điểm dừng/);
  });
});

describe("work AI scheduler on plain PostgreSQL", () => {
  const name = "20261218163344_hom_nay_ai_va_phan_cong_zalo.sql";
  const ledger = JSON.parse(readFileSync(new URL("../../supabase/baseline/forward-lane-expectations.json", import.meta.url), "utf8"));
  const expected = { [name]: ledger.expectations[name] };
  const measured = 'psql:<stdin>:332: ERROR:  schema "cron" does not exist';
  const check = (ok, stderr) => doiChieuKyVong([{ ten: name, ok, stderr }], expected);

  it("matches only the measured platform stop at the immutable scheduling block", () => {
    const source = readFileSync(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    expect(createHash("sha256").update(source).digest("hex")).toBe("947b918813caa07193867f9152449bcb455f98c7398661b4387e8ab8de1a8901");
    expect(source.split("\n")[331]).toBe("END $cron$;");
    const stop = {ten:name,ok:false,stderr:measured};
    expect(workAIFixture(source,stop,expected)).toContain(source);
    expect(() => workAIFixture(source + " ",stop,expected)).toThrow();
    expect(() => workAIFixture(source,{ ...stop, ok:true },expected)).toThrow();
    expect(() => workAIFixture(source,{ ...stop, stderr:measured.replace("332","333") },expected)).toThrow();
    expect(check(false, measured).dat).toBe(true);
  });

  it("rejects another statement, a different schema, missing function or a stale expectation", () => {
    expect(check(false, measured.replace("332", "316")).dat).toBe(false);
    expect(check(false, measured.replace("cron", "app_private")).dat).toBe(false);
    expect(check(false, "psql:<stdin>:332: ERROR:  function cron.schedule does not exist").dat).toBe(false);
    expect(check(true, "").dat).toBe(false);
  });
});

describe("khôi phục điều kiện cho gợi ý phòng Zalo", () => {
  const org = "20260813100000_zalo_khu_rieng_theo_cong_ty.sql";
  const media = "20260813110000_zalo_gui_media_va_idempotency.sql";
  const read = file => readFileSync(new URL("../../supabase/" + file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const ledger = JSON.parse(read("baseline/forward-lane-expectations.json")).expectations;
  const source = read("migrations/" + media);
  const stops = [org, media].map(ten => ({ ten, ok: false, stderr: "ERROR: " + ledger[ten].thongDiep }));
  const sql = zaloRoomFixture(source, stops, ledger);

  it("chỉ dựng khóa chống gửi trùng sau lỗi chứng cứ và chặn tin trùng trong cùng hội thoại", { timeout: 30_000 }, async () => {
    const ten = "20261226132613_work_evidence_and_salary_owner.sql";
    const evidence = { ten, ok: false, stderr: "ERROR: column z.client_dedup_key does not exist" };
    const history = [...stops, evidence];
    const input = zaloReminderFixture(source, history, ledger);
    expect(input).not.toMatch(/CREATE (?:OR REPLACE )?(?:FUNCTION|POLICY)|INSERT INTO|GRANT |cron\./i);
    expect(() => zaloReminderFixture(source + " ", history, ledger)).toThrow(/nguồn/);
    for (const bad of [stops, [...history, evidence], [...stops, { ...evidence, ok: true }],
      [...stops, { ...evidence, stderr: "ERROR: other" }], [evidence]]) {
      expect(() => zaloReminderFixture(source, bad, ledger)).toThrow(/điểm dừng/);
    }
    expect(() => zaloReminderFixture(source, history, { ...ledger, [ten]: { ...ledger[ten], tu: org } })).toThrow(/điểm dừng/);
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE public.zalo_messages(conversation_id int)");
      for (const altered of [input.replace("CREATE UNIQUE INDEX", "CREATE INDEX"),
        input.replace("conversation_id, client_dedup_key", "client_dedup_key, conversation_id"),
        input.replace("WHERE client_dedup_key IS NOT NULL", "WHERE client_dedup_key IS NULL")]) {
        await expect(db.exec(altered)).rejects.toThrow(/sau phục hồi/);
        await db.exec("ROLLBACK");
      }
      await db.exec(input);
      await expect(db.exec(input)).rejects.toThrow(/trước phục hồi/);
      await db.exec("ROLLBACK");
      const result = await db.query(`INSERT INTO public.zalo_messages(conversation_id,client_dedup_key)
        VALUES (1,'ngay'), (1,'ngay'), (2,'ngay'), (1,NULL), (1,NULL)
        ON CONFLICT (conversation_id,client_dedup_key) WHERE client_dedup_key IS NOT NULL DO NOTHING RETURNING *`);
      expect(result.rows).toHaveLength(4);
    } finally { await db.close(); }
  });

  it("chỉ trích DDL gốc đã ghim và không dựng dữ liệu hoặc helper phân quyền", () => {
    expect(zaloRoomFixture(source.replaceAll("\n", "\r\n"), stops, ledger)).toBe(sql);
    expect(() => zaloRoomFixture(source + " ", stops, ledger)).toThrow(/nguồn/);
    expect(sql.match(/ALTER TABLE /g)).toHaveLength(3);
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS marked_unread boolean NOT NULL DEFAULT false");
    expect(sql).not.toMatch(/CREATE (?:OR REPLACE )?(?:FUNCTION|POLICY)|INSERT INTO|GRANT |client_dedup_key/i);
  });

  it("chặn khi thiếu, trùng, sai thứ tự, sai lỗi, chạy sạch bất ngờ hoặc nới sổ", () => {
    for (const file of [org, media]) {
      for (const bad of [
        stops.filter(r => r.ten !== file),
        [...stops, stops.find(r => r.ten === file)],
        [...stops].reverse(),
        stops.map(r => r.ten === file ? { ...r, ok: true } : r),
        stops.map(r => r.ten === file ? { ...r, stderr: "ERROR: missing column" } : r),
      ]) expect(() => zaloRoomFixture(source, bad, ledger)).toThrow(/điểm dừng/);
      const changed = { ...ledger, [file]: { ...ledger[file], thongDiep: "ERROR" } };
      expect(() => zaloRoomFixture(source, stops, changed)).toThrow(/điểm dừng/);
    }
    expect(() => zaloRoomFixture(source, stops, {})).toThrow(/điểm dừng/);
    expect(() => zaloRoomFixture(source, stops, { ...ledger, [media]: { ...ledger[media], tu: "other.sql" } })).toThrow(/điểm dừng/);
  });

  it("kiểm catalog trước/sau, nhận voice, giữ CHECK và hoàn tác nếu lệch", { timeout: 30_000 }, async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE TABLE public.zalo_conversations(is_sale_partner boolean NOT NULL DEFAULT false);
        CREATE TABLE public.zalo_messages(hidden_at timestamptz, msg_type text NOT NULL
          CHECK (msg_type IN ('text','image','file','sticker','sys','video')));`);
      const voice = "INSERT INTO public.zalo_messages(msg_type) VALUES ('voice')";
      await expect(db.exec(voice)).rejects.toThrow(/zalo_messages_msg_type_check/);
      for (const [mutation, error] of [
        ["ALTER TABLE public.zalo_messages DROP CONSTRAINT zalo_messages_msg_type_check", /trước phục hồi/],
        ["INSERT INTO public.zalo_conversations DEFAULT VALUES", /trước phục hồi/],
        ["ALTER TABLE public.zalo_messages DROP COLUMN hidden_at", /sau phục hồi/],
        ["ALTER TABLE public.zalo_conversations ALTER COLUMN is_sale_partner SET DEFAULT true", /sau phục hồi/],
      ]) {
        await expect(db.exec(sql.replace("BEGIN;", "BEGIN; " + mutation + ";"))).rejects.toThrow(error);
        await db.exec("ROLLBACK");
      }
      await db.exec(sql);
      await expect(db.exec(sql)).rejects.toThrow(/trước phục hồi/);
      await db.exec("ROLLBACK");
      await db.exec(voice);
      await expect(db.exec(voice.replace("'voice'", "'unknown'"))).rejects.toThrow(/zalo_messages_msg_type_check/);
      const { rows } = await db.query("INSERT INTO public.zalo_conversations DEFAULT VALUES RETURNING marked_unread");
      expect(rows).toEqual([{ marked_unread: false }]);
    } finally { await db.close(); }
  });
});

describe("chonFileForwardLane", () => {
  it("chỉ lấy .sql có version 14 chữ số SAU cutoff, theo thứ tự apply", () => {
    const ra = chonFileForwardLane(
      [
        "20260805120000_dung_moc.sql", // bằng cutoff — legacy, KHÔNG lấy
        "20260806090000_a.sql",
        "20260101010101_legacy.sql",
        "20260808010000_gd3.sql.tables.json", // file kèm, không phải migration
        "016_legacy_khong_timestamp.sql",
        "20260813040000_z.sql",
      ],
      CUTOFF,
    );
    expect(ra).toEqual(["20260806090000_a.sql", "20260813040000_z.sql"]);
  });

  it("sàn chống rỗng phải đủ thấp hơn lane thật (39 file lúc viết) nhưng > 0", () => {
    expect(TOI_THIEU_FILE).toBeGreaterThan(0);
    expect(TOI_THIEU_FILE).toBeLessThanOrEqual(39);
  });
});

describe("doiChieuKyVong", () => {
  const kyVong = {
    "b.sql": { kyVong: "dung-vi-du-lieu", thongDiep: "Không có người dùng thường" },
    "c.sql": { kyVong: "cascade", tu: "b.sql", thongDiep: "does not exist" },
  };

  it("file không entry chạy sạch → đạt; có entry dừng đúng thông điệp → đạt", () => {
    const { dat, dong } = doiChieuKyVong(
      [
        { ten: "a.sql", ok: true, stderr: "" },
        { ten: "b.sql", ok: false, stderr: "ERROR:  Không có người dùng thường nào để nghiệm thu. DỪNG." },
        { ten: "c.sql", ok: false, stderr: 'ERROR:  relation "x" does not exist' },
      ],
      kyVong,
    );
    expect(dat).toBe(true);
    expect(dong.map((d) => d.trangThai)).toEqual(["chay-sach", "dung-dung-ky-vong", "dung-dung-ky-vong"]);
  });

  it("LỖI mà không có entry → LECH (lỗi schema thật hoặc khẳng định mới chưa phân loại)", () => {
    const { dat, dong } = doiChieuKyVong([{ ten: "a.sql", ok: false, stderr: "ERROR: boom" }], {});
    expect(dat).toBe(false);
    expect(dong[0].trangThai).toBe("LECH");
    expect(dong[0].chiTiet).toContain("không có trong sổ kỳ vọng");
  });

  it("CHIỀU NGƯỢC: entry nói phải DỪNG mà chạy sạch → LECH", () => {
    // Đây chính là ca "môi trường dễ hơn thực tế": 20260808080000 xoá dữ liệu
    // mà chạy êm trên database rỗng nghĩa là chốt đo của nó đã chết.
    const { dat, dong } = doiChieuKyVong([{ ten: "b.sql", ok: true, stderr: "" }], kyVong);
    expect(dat).toBe(false);
    const b = dong.find((d) => d.ten === "b.sql");
    expect(b.trangThai).toBe("LECH");
    expect(b.chiTiet).toContain("dễ hơn thực tế");
  });

  it("dừng nhưng SAI thông điệp → LECH — entry cũ không được che lỗi mới", () => {
    // b.sql vốn dừng vì thiếu người dùng; nay chết vì một lỗi schema khác.
    // So kiểu "có lỗi là được" sẽ nuốt mất lỗi mới — phải khớp thông điệp.
    const { dat, dong } = doiChieuKyVong(
      [{ ten: "b.sql", ok: false, stderr: 'ERROR:  column "x" does not exist' }],
      kyVong,
    );
    expect(dat).toBe(false);
    expect(dong[0].chiTiet).toContain("SAI thông điệp");
  });

  it("entry mồ côi (không khớp file nào trên đĩa) → LECH", () => {
    const { dat, dong } = doiChieuKyVong([{ ten: "a.sql", ok: true, stderr: "" }], kyVong);
    expect(dat).toBe(false);
    const moCoi = dong.filter((d) => d.trangThai === "LECH").map((d) => d.ten).sort();
    expect(moCoi).toEqual(["b.sql", "c.sql"]);
  });

  it("stderr nhiều dòng: chỉ cần CHỨA thông điệp, số dòng psql không làm hỏng phép so", () => {
    const { dat } = doiChieuKyVong(
      [{
        ten: "b.sql",
        ok: false,
        stderr: "psql:<stdin>:113: ERROR:  Không có người dùng thường nào để nghiệm thu. DỪNG.\nCONTEXT: PL/pgSQL",
      }],
      // Chỉ entry b.sql — đưa cả sổ mẫu vào đây thì c.sql thành mồ côi và ca
      // này đo nhầm sang chiều khác (bản đầu của test dính đúng lỗi đó).
      { "b.sql": kyVong["b.sql"] },
    );
    expect(dat).toBe(true);
  });
});

describe("doiChieuKyVong — phamVi scoped theo diff (28/08/2026)", () => {
  // Restore drill kich hoat boi paths supabase/migrations/**: migration cua
  // phien A thieu entry ky vong lam PR cua phien B do. Replay van tuan tu toan
  // bo (tinh dung phu thuoc chuoi), nhung doi chieu CUNG chi ap cho file thuoc
  // diff cua push nay; file ngoai diff xuong canh bao LECH-NGOAI-PHAM-VI.
  const kyVong = { "b.sql": { kyVong: "dung-vi-du-lieu", thongDiep: "DUNG" } };

  it("phamVi null giu nguyen hanh vi cu: moi lech deu CUNG", () => {
    const kq = doiChieuKyVong([{ ten: "a.sql", ok: false, stderr: "ERROR x" }], {});
    expect(kq.dat).toBe(false);
  });

  it("loi o file NGOAI diff -> LECH-NGOAI-PHAM-VI, van dat", () => {
    const kq = doiChieuKyVong([{ ten: "a.sql", ok: false, stderr: "ERROR x" }], {}, new Set(["khac.sql"]));
    expect(kq.dat).toBe(true);
    expect(kq.dong[0].trangThai).toBe("LECH-NGOAI-PHAM-VI");
    expect(kq.dong[0].chiTiet).toBeTruthy();
  });

  it("loi o file TRONG diff -> LECH cung nhu cu", () => {
    const kq = doiChieuKyVong([{ ten: "a.sql", ok: false, stderr: "ERROR x" }], {}, new Set(["a.sql"]));
    expect(kq.dat).toBe(false);
  });

  it("entry mo coi: trong diff -> LECH cung; ngoai diff -> canh bao", () => {
    const trong = doiChieuKyVong([], kyVong, new Set(["b.sql"]));
    expect(trong.dat).toBe(false);
    const ngoai = doiChieuKyVong([], kyVong, new Set(["khac.sql"]));
    expect(ngoai.dat).toBe(true);
    expect(ngoai.dong[0].trangThai).toBe("LECH-NGOAI-PHAM-VI");
  });

  it("file trong diff chay dung ky vong van la dung-dung-ky-vong", () => {
    const kq = doiChieuKyVong([{ ten: "b.sql", ok: false, stderr: "ERROR: DUNG vi thieu du lieu" }], kyVong, new Set(["b.sql"]));
    expect(kq.dat).toBe(true);
    expect(kq.dong[0].trangThai).toBe("dung-dung-ky-vong");
  });
});

describe("Diễn tập hóa đơn công khai trước migration ngày hạn", () => {
  const ten = "20260808100000_bo_sdt_khoi_payload_cong_khai.sql";
  const source = readFileSync(new URL("../../supabase/migrations/" + ten, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const ledger = JSON.parse(readFileSync(new URL("../../supabase/baseline/forward-lane-expectations.json", import.meta.url), "utf8")).expectations;
  const stop = { ten, ok: false, stderr: "ERROR: Không payload nào có full_name — phép nghiệm thu đang MÙ chứ không phải sạch. DỪNG." };

  it("giữ DDL, kiểm cả tên và điện thoại rồi bỏ dữ liệu mẫu trước khi commit", () => {
    const replay = publicInvoiceFixture(source.replaceAll("\n", "\r\n"), stop, ledger);
    const start = source.indexOf("DO $nghiem_thu$");
    const finish = source.indexOf("\nCOMMIT;");
    expect(replay.startsWith(source.slice(0, start) + "SAVEPOINT sample_public_invoice;")).toBe(true);
    expect(replay).toContain("payload #>> '{customer,full_name}' IS DISTINCT FROM 'Drill'");
    expect(replay).toContain("payload->'customer' ? 'phone'");
    expect(replay).toContain(source.slice(start, finish) + "\nROLLBACK TO SAVEPOINT sample_public_invoice;");
    expect(replay.indexOf("ROLLBACK TO SAVEPOINT")).toBeLessThan(replay.indexOf("\nCOMMIT;"));
    expect(replay).toContain("0f8fbd20bcceb7c7464cc487f69ea092");
  });

  it("dừng nếu nguồn, lỗi đo hoặc sổ kỳ vọng thay đổi", () => {
    const wrong = { ...ledger, [ten]: { ...ledger[ten], thongDiep: "payload" } };
    expect(() => publicInvoiceFixture(source + " ", stop, ledger)).toThrow();
    expect(() => publicInvoiceFixture(source, { ...stop, ten: "other.sql" }, ledger)).toThrow();
    expect(() => publicInvoiceFixture(source, { ...stop, ok: true }, ledger)).toThrow();
    expect(() => publicInvoiceFixture(source, { ...stop, stderr: "ERROR: thiếu cột" }, ledger)).toThrow();
    expect(() => publicInvoiceFixture(source, stop, {})).toThrow();
    expect(() => publicInvoiceFixture(source, stop, wrong)).toThrow();
  });
});
