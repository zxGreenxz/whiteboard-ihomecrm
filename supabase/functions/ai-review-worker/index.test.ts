import { handle, photoKey, validate, criteria, clean, processReview } from "./index.ts";

function check(value: unknown, why = "assertion failed"): asserts value {
  if (!value) throw Error(why);
}
function rejects(fn: () => unknown) {
  try {
    fn();
  } catch {
    return;
  }
  throw Error("must reject");
}
const id = "cccc0000-0000-4000-8000-000000000001",
  base = "https://qa.invalid";
const input = {
  user: id,
  session: id,
  path:
    base + "/storage/v1/object/public/job-attachments/" + id + "/inspections/" + id + "/12-hanh_lang_1.webp",
};
const env = (name: string) =>
  (
    ({
      SUPABASE_URL: base,
      SUPABASE_SERVICE_ROLE_KEY: "mock",
      NINEROUTER_API_KEY: "mock",
      NINEROUTER_BASE_URL: "https://ai.invalid/v1",
    }) as Record<string, string>
  )[name];
Deno.test("Từ chối yêu cầu thiếu chứng cứ của lịch chạy", async () => {
  let calls = 0;
  const response = await handle(
    new Request(base, { method: "POST" }),
    async () => {
      calls++;
      return new Response();
    },
    env,
  );
  check(response.status === 403 && calls === 0);
  const none = await handle(
    new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
    async () => {
      calls++;
      return Response.json(null);
    },
    env,
  );
  check(none.status === 403);
});
Deno.test("Chỉ tải đúng ảnh của phiên, không truy cập URL trong tin nhắn", () => {
  check(photoKey(base, input).includes("/object/authenticated/"));
  rejects(() => photoKey(base, { ...input, path: input.path.replace(base, "https://other.invalid") }));
  rejects(() => photoKey(base, { ...input, user: crypto.randomUUID() }));
  rejects(() => photoKey(base, { ...input, path: input.path + "?other" }));
  rejects(() => photoKey(base, { ...input, path: input.path.replace("12-hanh_lang_1", "%2f..%2fabc") }));
  check(criteria("nha_xe") !== criteria("hanh_lang_2"));
});
Deno.test("Thiếu dữ liệu không kết luận nghỉ sai, không chấm điểm lương", () => {
  const r = validate(
    "day",
    { verdict: "attention", note: "Xem lại", score: 0 },
    { working: true, events: [] },
  );
  check(!("score" in r) && r.verdict === "insufficient");
  rejects(() => validate("photo", { verdict: "salary", note: "không có" }, {}));
});
Deno.test("Mỗi gợi ý cần tin nguồn thật, ẩn điện thoại, link và mã", () => {
  const suggestion = { items: [{ i: 2, title: "Kiểm tra ngay", why: "0912345678 báo hư" }] };
  rejects(() => validate("zalo", suggestion, { messages: [{ i: 1 }] }));
  check(!JSON.stringify(validate("zalo", suggestion, { messages: [{ i: 2 }] })).includes("0912345678"));
  check(!clean("OTP 123456 để vào https://qa.invalid").includes("123456"));
});
Deno.test("Lỗi nguồn đầu dùng dự phòng, ảnh không gửi kèm liên kết hoặc token", async () => {
  let tries = 0;
  const r = await processReview(
    "photo",
    { ...input, area: "nha_xe" },
    base,
    {},
    async (url, init) => {
      if (String(url).startsWith(base))
        return new Response(new Uint8Array(120), { headers: { "Content-Type": "image/jpeg" } });
      check(!String(init?.body).includes(base) && !String(init?.body).includes(id));
      if (!tries++) return new Response(null, { status: 503 });
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ verdict: "redo", note: "Lối đi bị chắn" }) } }],
      });
    },
    env,
  );
  check(tries === 2 && "result" in r);
});
Deno.test("Một vé nội bộ nhận đúng một việc, kết quả không gửi thẳng cho người dùng", async () => {
  const calls: string[] = [];
  const r = await handle(
    new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
    async (url, init) => {
      calls.push(String(url));
      if (String(url).includes("/rest/v1/rpc/")) {
        check(new Headers(init?.headers).get("Content-Profile") === "public", "RPC phải chỉ rõ public");
      }
      if (String(url).endsWith("claim_v1"))
        return Response.json({
          id,
          lease: id,
          kind: "zalo",
          input: { messages: [{ i: 1, body: "Khoá hỏng 0912345678" }] },
        });
      if (String(url).endsWith("finish_v1")) {
        check(JSON.parse(String(init?.body)).p_reply.result.items[0].title === "Sửa khoá");
        return Response.json(true);
      }
      check(!String(init?.body).includes("0912345678"));
      return Response.json({
        choices: [
          {
            message: { content: JSON.stringify({ items: [{ i: 1, title: "Sửa khoá", why: "Khoá hỏng" }] }) },
          },
        ],
      });
    },
    env,
  );
  check(calls.length === 3 && r.status === 204 && (await r.text()) === "");
});

Deno.test("Lý do dời giới hạn ba mức và không có trường quyết định hộ chủ", () => {
  for (const verdict of ["hop_ly", "can_xem", "khong_hop_ly"]) {
    const result=validate("reason",{verdict, note:"Cần ngày hẹn",owner_decision:"REJECTED"},{});
    check(result.verdict===verdict && !("owner_decision" in result));
  }
  rejects(()=>validate("reason",{verdict:"pass",note:"Không đúng loại"},{}));
});
