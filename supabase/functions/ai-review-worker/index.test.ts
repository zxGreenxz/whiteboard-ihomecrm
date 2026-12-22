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

function zaloItems(bodies: string[], items: unknown[]) {
  const messages = bodies.map((body, i) => ({ i: i + 1, thread: 1, side: "in", body }));
  return validate("zalo", { items }, { messages }).items as { i: number; title: string; why: string }[];
}

Deno.test("Lời hẹn Zalo cùng danh sách với việc thường, không gắn với hoá đơn", () => {
  const items = zaloItems([
    "Mai 18h anh ghé thu tiền phòng 201 nhé",
    "Hẹn xem phòng 102 lúc 9h ngày 21/12",
    "Phòng 302 bị dột",
  ], [
    { i: 1, kind: "payment_visit", when: "Mai 18h", title: "Phòng 201", why: "Khách hẹn ghé thu" },
    { i: 2, kind: "visit", when: "9h ngày 21/12", title: "Xem phòng 102", why: "Đã chốt lịch" },
    { i: 3, kind: "task", title: "Sửa dột phòng 302", why: "Mưa dột" },
  ]);
  check(items.length === 3);
  check(items[0].title === "Hẹn thu tiền · Phòng 201 · Mai 18h");
  check(items[1].title === "Hẹn khách · Xem phòng 102 · 9h ngày 21/12");
  check(items[2].title === "Sửa dột phòng 302");
  check(Object.keys(items[0]).sort().join() === "i,title,why");
});

Deno.test("Không suy lời hẹn từ hạn, công nợ, thông báo chuyển tiền hoặc tin khác", () => {
  const bodies = [
    "Hóa đơn tiền phòng đến hạn lúc 17h ngày 20/12.",
    "Nhắc thanh toán. Hạn đóng tiền phòng ngày 20/12",
    "Phòng 201 còn nợ tiền nhà",
    "Tôi đã chuyển tiền phòng rồi",
    "Hủy hẹn thu tiền 17h nhé",
    "Hẹn anh xem phòng lúc 16h",
  ];
  const items = bodies.map((_, i) => ({
    i: i + 1,
    kind: "payment_visit",
    when: i === 1 ? "ngày 20/12" : "17h",
    title: "Phòng 201",
    why: "Đến hạn",
  }));
  check(!zaloItems(bodies, items).length);
  for (const kind of ["task", "visit", undefined]) {
    check(
      !zaloItems(bodies, [{ i: 1, kind, when: "17h", title: "Thu tiền đến hạn phòng 201", why: "Đến hạn" }])
        .length,
    );
  }
  check(
    !zaloItems(bodies, [{ i: 6, kind: "visit", when: "17h", title: "Xem phòng", why: "Khách hẹn" }]).length,
  );
});

Deno.test("Khách hứa chuyển, nhân viên chốt giờ đến, hẹn chưa rõ giờ và đổi lịch", () => {
  for (
    const [body, when] of [
      ["Chiều mai em chuyển tiền nhà ạ", "Chiều mai"],
      ["Toi hen thu 6 dong tien phong", "thu 6"],
      ["Cho em khất tiền nhà đến 25/12 nha", "25/12"],
      ["Em hẹn đóng tiền phòng sau nhé", ""],
      ["Dời lịch thu tiền phòng 501 sang 19h", "19h"],
      ["Hóa đơn quá hạn rồi, mai em sẽ trả tiền", "mai"],
    ]
  ) {
    const got = zaloItems([body], [{
      i: 1,
      kind: "payment_visit",
      when,
      title: "Phòng 501",
      why: "Xác nhận với khách",
    }]);
    check(got.length === 1 && got[0].title.startsWith("Hẹn thu tiền · "), body);
    check(got[0].title.endsWith(when || "Cần chốt thời gian"));
  }
});

Deno.test("Không cho gợi ý thường giả nhãn, ghép giờ từ số phòng hoặc công khai số điện thoại", () => {
  const bodies = ["Hẹn khách xem phòng 1712. Số 0912345678", "18h em ghé lấy tiền phòng 502"];
  const item = { i: 1, kind: "visit", when: "1712", title: "Xem phòng 1712", why: "Đã hẹn" };
  for (const when of ["1712", "18h", "0912345678", "hẹn khách xem phòng 1712"]) {
    check(zaloItems(bodies, [{ ...item, when }]).length === 0, when);
  }
  check(!zaloItems(bodies, [{ ...item, kind: "task", title: "Hẹn thu tiền · 1712" }]).length);
  const good = {
    i: 2,
    kind: "payment_visit",
    when: "18h",
    title: "Phòng 502 " + "x".repeat(140),
    why: "Liên hệ 0912345678",
  };
  const list = zaloItems(bodies, [good, good]);
  check(list.length === 1 && list[0].title.length <= 160 && list[0].title.endsWith("18h"));
  check(!JSON.stringify(list).includes("0912345678"));
});

Deno.test("Chỉ trả gợi ý cho dịch vụ lưu, không gọi thao tác tạo việc hoặc thu tiền", async () => {
  const called: string[] = [];
  const res = await handle(
    new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      called.push(path);
      if (path.endsWith("claim_v1")) {
        return Response.json({
          id,
          lease: id,
          kind: "zalo",
          input: {
            messages: [
              { i: 1, thread: 1, side: "out", body: "Đã chốt 15h em qua thu tiền phòng 402" },
              { i: 2, thread: 2, side: "in", body: "Hoá đơn đến hạn 15h" },
            ],
            existing: [],
          },
        });
      }
      if (path.endsWith("finish_v1")) {
        const items = JSON.parse(String(init?.body)).p_reply.result.items;
        check(items.length === 1 && items[0].i === 1 && items[0].title === "Hẹn thu tiền · Phòng 402 · 15h");
        return Response.json(true);
      }
      const instruction = JSON.parse(String(init?.body)).messages[0].content;
      check(
        instruction.includes("payment_visit") && instruction.includes("hủy") &&
          instruction.includes("đến hạn"),
      );
      const items = [1, 2].map((i) => ({
        i,
        kind: "payment_visit",
        when: "15h",
        title: "Phòng 402",
        why: "Khách hẹn",
      }));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] });
    },
    env,
  );
  check(res.status === 204 && called.length === 3 && called[1].endsWith("chat/completions"));
});

Deno.test("Giờ hẹn phải đúng cụm thời gian ở tin nguồn, không chép dư nội dung", () => {
  const item = { i: 1, kind: "visit", title: "Xem phòng 201", why: "Khách hẹn gặp" };
  for (
    const [body, when] of [
      ["Hẹn 17h30", "17h"],
      ["Hẹn 17:30", "17:3"],
      ["Hẹn ngày 20/12", "ngày 20"],
      ["Hẹn 17h gặp anh Nam", "17h gặp anh Nam"],
      ["Hẹn thứ hai", "thứ ba"],
      ["Hẹn 17h", "7h"],
      ["Hẹn qua căn 302", "302"],
      ["Hẹn ngày 12/12", "2/12"],
    ]
  ) check(!zaloItems([body], [{ ...item, when }]).length, body);
  for (
    const when of [
      "17h30",
      "17:30",
      "thứ hai",
      "CN",
      "ngày 20",
      "ngày 20/12/2026",
      "tối mai",
      "9h sáng thứ bảy",
      "tuần tới",
    ]
  ) {
    check(zaloItems(["Hẹn xem phòng, " + when + "."], [{ ...item, when }]).length === 1, when);
  }
});

Deno.test("Tách lời hẹn thanh toán khỏi nhắc nợ, giữ yêu cầu xử lý sai hoá đơn", () => {
  const item = { i: 1, kind: "payment_visit", when: "mai", title: "Phòng 201", why: "Hẹn khách" };
  for (
    const body of [
      "Hẹn xem phòng mai",
      "Hoá đơn tiền phòng 201 mai",
      "Mai đến hạn đóng tiền",
      "Ngày mai anh chuyển tiền được không?",
      "Mai có tiền phòng chưa?",
      "Mai anh nhớ đóng tiền phòng nhé",
    ]
  ) {
    check(!zaloItems([body], [item]).length, body);
  }
  for (
    const body of [
      "Mai em CK nhé",
      "Mai em chuyển khoản",
      "Chiều mai tôi đưa tiền",
      "Mai anh qua lấy tiền",
      "Mai đóng tiền phòng nhé, em hứa",
      "Mai em chuyển tiền cọc",
    ]
  ) {
    check(zaloItems([body], [item]).length === 1, body);
  }
  const body = "Hoá đơn tiền phòng sai số điện";
  for (const title of ["Đối soát thu tiền phòng", "Kiểm tra sai hoá đơn", "Gửi biên nhận thu tiền"]) {
    check(zaloItems([body], [{ ...item, kind: "task", title }]).length === 1, title);
  }
  for (
    const title of [
      "Nhắc khách thanh toán",
      "Thu tiền đến hạn phòng 102",
      "Liên hệ thu tiền",
      "Theo dõi công nợ phòng 101",
    ]
  ) {
    check(!zaloItems(["Tiền nhà đến hạn"], [{ ...item, kind: "task", title }]).length, title);
  }
});

Deno.test("Hẹn qua nhiều tin chỉ ghép cùng cuộc trò chuyện, bỏ hẹn cũ, đã hủy hoặc trả xong", () => {
  const item = { i: 2, kind: "payment_visit", when: "Mai 9h", title: "Phòng 502", why: "Hai bên chốt giờ" };
  const messages = [
    { i: 1, thread: 1, side: "out", body: "Anh qua thu tiền lúc nào tiện?" },
    { i: 2, thread: 1, side: "in", body: "Mai 9h nhé" },
  ];
  const list = (lines: unknown[]) =>
    (validate("zalo", { items: [item] }, { messages: lines }).items as unknown[]).length;
  check(list(messages) === 1);
  check(list([messages[0], { ...messages[1], thread: 2 }]) === 0);
  for (const body of ["Hủy hẹn nhé", "Đã chuyển xong rồi", "Dời lịch sang 10h nhé"]) {
    check(!list([...messages, { i: 3, thread: 1, body }]), body);
    check(list([...messages, { i: 3, thread: 2, body }]) === 1, body);
  }
});

Deno.test("Không gợi ý lại lời hẹn đã có trong danh sách công việc của nhân viên", () => {
  const messages = [{ i: 1, body: "Mai anh qua thu tiền phòng 201" }];
  const existing = ["Hẹn thu tiền · Phòng 201 · Mai"];
  const items = [{ i: 1, kind: "payment_visit", when: "mai", title: "Phòng 201", why: "Khách hẹn" }];
  check((validate("zalo", { items }, { messages, existing }).items as unknown[]).length === 0);
});

// Giờ chờ thật dài cả phút: ghi lại mức worker xin rồi cho hết giờ ngay, để test chạy nhanh mà vẫn
// đi đúng đường huỷ kết nối thật.
async function withFastTimeout<T>(run: (aiWaits: number[]) => Promise<T>) {
  const real = AbortSignal.timeout;
  const aiWaits: number[] = [];
  AbortSignal.timeout = (ms) => {
    if (ms > 9000) aiWaits.push(ms); // Tải ảnh 8 giây và RPC 9 giây không phải giờ chờ AI.
    return real.call(AbortSignal, Math.min(ms, 20));
  };
  try {
    return await run(aiWaits);
  } finally {
    AbortSignal.timeout = real;
  }
}
const hang = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    const signal = init!.signal!;
    signal.addEventListener("abort", () => reject(signal.reason));
  });
const reasonReply = () =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ verdict: "can_xem", note: "Cần ngày hẹn" }) } }],
  });

Deno.test("Nguồn thiếu khoá không chiếm giờ: nguồn duy nhất dùng được chờ trọn lượt", async () => {
  // Đúng tuyến production ngày 22/12/2026: nguồn đầu không có khoá trong worker.
  const routes = [
    { provider: "nous", model: "openai/gpt-6-luna" },
    { provider: "9router", model: "cx/gpt-6-luna" },
  ];
  await withFastTimeout(async (aiWaits) => {
    const called: string[] = [];
    const r = await processReview("reason", { reason: "Chờ thợ" }, base, {}, async (url) => {
      if (String(url).includes("ai_application_routes")) return Response.json([{ routes }]);
      called.push(String(url));
      return reasonReply();
    }, (name) => name === "AI_ROUTING_ENABLED" ? "true" : env(name));
    check("result" in r && r.model === "cx/gpt-6-luna" && called.length === 1);
    check(aiWaits.length === 1 && aiWaits[0] > 85000 && aiWaits[0] <= 90000, String(aiWaits));
  });
});

Deno.test("Nguồn đầu treo hết phần giờ của nó, nguồn sau vẫn trả được kết quả", async () => {
  await withFastTimeout(async (aiWaits) => {
    const models: string[] = [];
    const r = await processReview("reason", { reason: "Chờ thợ" }, base, {}, async (_url, init) => {
      models.push(JSON.parse(String(init?.body)).model);
      return models.length === 1 ? await hang(init) : reasonReply();
    }, env);
    check("result" in r && models.length === 2 && r.model === models[1]);
    check(aiWaits[0] > 40000 && aiWaits[0] <= 45000 && aiWaits[1] > 45000, String(aiWaits));
  });
});

Deno.test("Mọi nguồn quá giờ thì trả việc về hàng đợi, nhật ký không có nội dung", async () => {
  const logs: string[] = [];
  const realError = console.error;
  console.error = (...line) => logs.push(line.join(" "));
  try {
    await withFastTimeout(async (aiWaits) => {
      let reply: Record<string, unknown> | undefined;
      const res = await handle(
        new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
        async (url, init) => {
          if (String(url).endsWith("claim_v1")) {
            return Response.json({ id, lease: id, kind: "reason", input: { reason: "Khách hẹn lại" } });
          }
          if (String(url).endsWith("finish_v1")) {
            reply = JSON.parse(String(init?.body)).p_reply;
            return Response.json(false);
          }
          return await hang(init);
        },
        env,
      );
      check(res.status === 503 && aiWaits.length === 2);
      check(reply && !("result" in reply) && reply.model && Number(reply.ms) >= 30, JSON.stringify(reply));
    });
  } finally {
    console.error = realError;
  }
  check(logs.length === 1 && logs[0].includes(id) && !logs[0].includes("Khách"), logs.join());
});

Deno.test("Trên Edge trả lời ngay khi nhận vé, AI trả lời muộn vẫn được ghi", async () => {
  const runtime = globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } };
  let background: Promise<unknown> | undefined;
  let answer = (_: Response) => {};
  const late = new Promise<Response>((resolve) => (answer = resolve));
  const saved: string[] = [];
  runtime.EdgeRuntime = { waitUntil: (p) => void (background = p) };
  try {
    const res = await handle(
      new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
      async (url, init) => {
        if (String(url).endsWith("claim_v1")) {
          return Response.json({ id, lease: id, kind: "reason", input: { reason: "Chờ thợ" } });
        }
        if (String(url).endsWith("finish_v1")) {
          saved.push(JSON.parse(String(init?.body)).p_reply.result.verdict);
          return Response.json(true);
        }
        return await late;
      },
      env,
    );
    check(res.status === 202 && background && !saved.length);
    answer(reasonReply());
    await background;
    check(saved.join() === "can_xem");
  } finally {
    delete runtime.EdgeRuntime;
  }
});
