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

// Mọi URL và tệp dưới đây đều giả. Không cấp quyền mạng cho bộ kiểm.
const mediaEnv = (key: string) => key === "QUICK_ENTRY_OPENROUTER_KEY" ? "mock-media" : env(key);
const image = "https://photo-stal-8.zdn.vn/sample.jpg?private=qa";
const audio = "https://f2-voice-aac-dl.zdn.vn/sample.aac?private=qa";
const video = "https://video-stal-5.dlmd.me/sample.mp4?private=qa";
const tenant = { thread: 1, side: "in", time: "2026-12-24 15:39", building: "321QA", room: "G03" };
const picture = { ...tenant, i: 1, kind: "image", url: image };
const voice = { ...tenant, i: 2, kind: "voice", url: audio };
const clip = { ...tenant, i: 3, kind: "video", url: video };
const chat = { ...tenant, i: 4, kind: "text", body: "Nhờ kiểm tra quạt", url: null };
const fileFixture = (url: string) => {
  const [mime, bytes] = url === image
    ? ["image/jpeg", "\xff\xd8\xff" + "123456789"]
    : url === video
    ? ["video/mp4", "\0\0\0\x18ftypisom" + "123456789"]
    : ["audio/aac", "\xff\xf1" + "1234567890"];
  return new Response(Uint8Array.from(bytes, (ch) => ch.charCodeAt(0)), { headers: { "Content-Type": mime } });
};
const chatResponse = (value: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const sample = (i: number, title = "Sửa cửa") => ({ i, title, why: "Khách báo sự cố" });
const mediaReview = async (messages: unknown[], send: typeof fetch, config = mediaEnv) => {
  const reply = await processReview("zalo", { messages }, base, {}, send, config);
  check("result" in reply);
  return reply.result as { items: { i: number; title: string; why: string }[]; unreadable: number[] };
};

Deno.test("Tin chữ, ảnh, thoại và video dùng đúng nguồn, thứ tự, tòa phòng và giờ của từng tin", async () => {
  const called: string[] = [];
  const context = { ...chat, i: 0, side: "out", body: "Kiểm tra thêm nhé, https://unsafe.invalid" };
  const r = await mediaReview([voice, context, picture, clip, chat], async (input, init) => {
    const url = String(input);
    check(init?.redirect === "error" && !!init.signal);
    if ([audio, video, image].includes(url)) {
      check(init.credentials === "omit" && !init.headers && !init.body);
      called.push("cdn");
      return fileFixture(url);
    }
    check(!String(init.body).includes("private=qa") && !String(init.body).includes("unsafe.invalid"));
    const payload = JSON.parse(String(init.body));
    const auth = new Headers(init.headers).get("Authorization");
    if (url.endsWith("/audio/transcriptions")) {
      check(auth === "Bearer mock-media" && payload.model === "elevenlabs/scribe-v2" && payload.language === "vi");
      check(payload.input_audio.format === "aac" && atob(payload.input_audio.data).startsWith("\xff\xf1"));
      called.push("voice");
      return Response.json({ text: "Hẹn sửa vòi nước lúc 18h, gọi 0912345678" });
    }
    const content = payload.messages[1].content;
    if (Array.isArray(content)) {
      if (content[1].type === "video_url") {
        check(url === "https://openrouter.ai/api/v1/chat/completions");
        check(auth === "Bearer mock-media" && payload.model === "google/gemini-3.5-flash");
        check(content[1].video_url.url.startsWith("data:video/mp4;base64,"));
        check(atob(content[1].video_url.url.split(",")[1]).includes("ftypisom"));
        called.push("video");
        return chatResponse({ readable: true, evidence: "Trần nhà thấm nước", speech: "Nhờ đến xem chỗ dột" });
      }
      check(auth === "Bearer mock" && content[1].type === "image_url");
      check(content[1].image_url.url.startsWith("data:image/jpeg;base64,"));
      called.push("image");
      return chatResponse({ readable: true, evidence: "Cửa hỏng" });
    }
    check(!content.includes("0912345678") && !content.includes("base64"));
    check(!content.includes("url") && !content.includes("private="));
    const items = JSON.parse(content).messages;
    check(items.map((line: { i: number }) => line.i).join() === "2,0,1,3,4");
    check(items[0].body.includes("18h") && items[0].time === tenant.time && items[0].room === "G03");
    check(items[2].evidence.includes("Cửa hỏng"));
    check(items[3].evidence.includes("thấm nước") && items[3].body.includes("chỗ dột"));
    called.push("review");
    return chatResponse({
      items: [
        sample(0), sample(1, "Sửa cửa phòng G03 - 321QA"), sample(1, "Sửa cửa"),
        { ...sample(2, "Sửa vòi nước"), kind: "visit", when: "18h" },
        sample(3, "Kiểm tra trần"), sample(4, "Kiểm tra quạt"),
      ],
      unreadable: [1],
    });
  });
  check(called.sort().join() === "cdn,cdn,cdn,image,review,video,voice");
  check(!r.unreadable.length && r.items.map((i) => i.i).join() === "1,2,3,4");
  check(r.items[0].title === "Sửa cửa" && r.items[1].title === "Hẹn khách · Sửa vòi nước · 18h");
  check(!JSON.stringify(r).includes("0912345678") && !JSON.stringify(r).includes("private=qa"));
});

Deno.test("Chú thích hoặc chỉ thị trong tin không cấp quyền tải URL, bỏ qua mọi máy chủ khác", async () => {
  let count = 0;
  for (const url of [
    "http://photo-stal-8.zdn.vn/test",
    "https://photo-stal-8.zdn.vn.attacker.invalid/test",
    "https://photo-stal-8.zdn.vn@localhost/test",
    "https://user:pass@photo-stal-8.zdn.vn/test",
    "https://photo-stal-8.zdn.vn:8443/test",
    "https://127.0.0.1/test",
    "file:///etc/invalid",
    "javascript:void(0)",
    "https://another.zdn.vn/test",
    video, audio, null, "",
  ]) {
    const result = await mediaReview([{ ...picture, url, body: "Hỏng cửa " + image }], async () => {
      count++;
      return fileFixture(image);
    });
    check(!result.items.length && result.unreadable.join() === "1");
  }
  check(count === 0);
});

Deno.test("Tệp hỏng, vượt kích thước, HTML, URL hết hạn và chuyển hướng đều bị loại trước AI", async () => {
  const oversized = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  }));
  for (const fixture of [
    () => Response.redirect("https://unsafe.invalid"),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 206 }),
    () => new Response("not-an-image", { headers: { "Content-Type": "image/jpeg" } }),
    () => new Response(fileFixture(image).body, { headers: { "Content-Type": "text/html" } }),
    () => new Response(fileFixture(image).body, { headers: { "Content-Length": "6000000" } }),
    () => new Response(fileFixture(image).body, { headers: { "Content-Length": "100" } }),
    oversized,
  ]) {
    const calls: string[] = [];
    const result = await mediaReview([picture], async (url) => {
      calls.push(String(url));
      return fixture();
    });
    check(calls.join() === image && !result.items.length && result.unreadable.join() === "1");
  }
});

Deno.test("Một tệp lỗi không làm mất gợi ý từ chữ, AI không thể chọn tệp lỗi hoặc tin cũ", async () => {
  const result = await mediaReview([picture, voice, clip, chat, { ...chat, i: 0 }], async (url, init) => {
    if (String(url) === image) return new Response(null, { status: 404 });
    if ([video, audio].includes(String(url))) return fileFixture(String(url));
    if (String(url).endsWith("transcriptions")) return Response.json({ text: "   " });
    if (String(url).includes("openrouter")) return chatResponse({ readable: false, evidence: "Không rõ" });
    const sent = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    check(sent.unreadable.join() === "1,2,3" && !JSON.stringify(sent).includes("Không rõ"));
    return chatResponse({ items: [0, 1, 2, 3, 4].map((i) => sample(i, "Kiểm tra quạt")), unreadable: [] });
  });
  check(result.items.length === 1 && result.items[0].i === 4 && result.unreadable.join() === "1,2,3");
});

Deno.test("Scribe nhận AAC ADTS của Zalo, không biến nhãn tiếng nền thành lời khách", async () => {
  let calls = 0;
  const result = await mediaReview([voice, chat], async (url, init) => {
    if (String(url) === audio) {
      return new Response(new Uint8Array([255, 249, 80, 96, 1, 96, 0, 0, 208, 0, 7, 255]), {
        headers: { "Content-Type": "audio/aac" },
      });
    }
    const payload = JSON.parse(String(init?.body));
    if (String(url).endsWith("transcriptions")) {
      calls++;
      check(payload.input_audio.format === "aac" && payload.model === "elevenlabs/scribe-v2");
      return Response.json({ text: "(tiếng ồn) [im lặng] ..." });
    }
    const sent = JSON.parse(payload.messages[1].content);
    check(!JSON.stringify(sent).includes("tiếng ồn") && sent.unreadable.join() === "2");
    return chatResponse({ items: [sample(2), sample(4, "Kiểm tra quạt")] });
  });
  check(calls === 1 && result.items.length === 1 && result.items[0].i === 4 && result.unreadable.join() === "2");
});

Deno.test("Không có khóa đọc thoại và video, tránh tải tệp, khai báo đúng các mã chưa đọc", async () => {
  let count = 0;
  const result = await mediaReview([voice, clip], async () => {
    count++;
    throw Error("not called");
  }, env);
  check(!count && !result.items.length && result.unreadable.join() === "2,3");
});

Deno.test("Chặn sai loại tin, tin gửi đi, nguồn trùng và lô có quá ba tệp trước khi tải", async () => {
  let count = 0;
  for (const batch of [
    [{ ...clip, kind: "file" }], [{ ...clip, i: 0 }], [{ ...picture, side: "out" }],
    [voice, voice], [voice, picture, clip, { ...picture, i: 4 }],
  ]) {
    let caught = false;
    try {
      await mediaReview(batch, async () => {
        count++;
        throw Error("not called");
      });
    } catch {
      caught = true;
    }
    check(caught && count === 0);
  }
});

Deno.test("Tin cũ chỉ dùng đối chiếu, không gợi ý hẹn bị hủy hay việc đã có cả mã phòng", () => {
  const old = { ...chat, i: 0, body: "Hủy hẹn nhé" };
  const meeting = { ...sample(2, "Sửa quạt"), kind: "visit", when: "18h" };
  const result = validate("zalo", {
    items: [sample(0), sample(4, "Kiểm tra quạt phòng G03"), meeting],
  }, {
    messages: [{ ...voice, body: "Hẹn 18h anh đến sửa" }, old, chat],
    existing: ["[321QA · G03] Kiểm tra quạt"],
  });
  check(Array.isArray(result.items) && !result.items.length);
});

Deno.test("Ảnh giao dịch và giờ hiện trên video không thành lời hẹn, lời nói trong clip vẫn dùng được", async () => {
  const result = await mediaReview([picture, clip], (url, init) => {
    if ([video, image].includes(String(url))) return Promise.resolve(fileFixture(String(url)));
    const content = JSON.parse(String(init?.body)).messages[1].content;
    if (Array.isArray(content)) {
      const shown = content[1].type === "video_url"
        ? { evidence: "Giờ trên màn hình 17h", speech: "Hẹn 15h anh đến kiểm tra cửa" }
        : { evidence: "Hình giao dịch, em chuyển tiền lúc 16h" };
      return Promise.resolve(chatResponse({ ...shown, readable: true }));
    }
    return Promise.resolve(chatResponse({
      items: [
        { ...sample(1, "Kiểm tra thanh toán"), kind: "payment_visit", when: "16h" },
        { ...sample(3, "Sửa cửa"), kind: "visit", when: "17h" },
        { ...sample(3, "Kiểm tra cửa"), kind: "visit", when: "15h" },
      ],
    }));
  });
  check(!result.unreadable.length && result.items.length === 1 && result.items[0].title.endsWith("15h"));
});

Deno.test("Bỏ lời xã giao và việc đã sửa xong, giữ sự cố tái diễn và số lượng trùng số phòng", () => {
  const follow = { ...chat, i: 0, side: "out", body: "Đã sửa xong rồi" };
  for (const messages of [
    [chat, follow], [{ ...chat, body: "Dạ cảm ơn anh" }], [{ ...chat, body: "Xử lý xong rồi ạ, cảm ơn!" }],
  ]) {
    const result = validate("zalo", { items: [sample(4)] }, { messages });
    check(Array.isArray(result.items) && !result.items.length);
  }
  const result = validate("zalo", {
    items: [sample(4, "P.01"), sample(4, "[321QA · 01] Thay 01 quạt")],
  }, {
    messages: [{ ...chat, room: "01", body: "Sửa xong rồi nhưng quạt lại kêu" }, { ...follow, thread: 2 }],
  });
  check(Array.isArray(result.items) && result.items.length === 1 && result.items[0].title === "Thay 01 quạt");
});

Deno.test("Đọc ảnh quá giờ dùng tuyến sau, ngân sách chờ cả lô dưới thời hạn giữ việc", async () => {
  await withFastTimeout(async (waits) => {
    let reads = 0;
    const result = await mediaReview([picture], (url, init) => {
      if (String(url) === image) return Promise.resolve(fileFixture(image));
      const content = JSON.parse(String(init?.body)).messages[1].content;
      if (Array.isArray(content)) {
        if (++reads === 1) return hang(init);
        return Promise.resolve(chatResponse({ readable: true, evidence: "Khóa cửa vỡ" }));
      }
      return Promise.resolve(chatResponse({ items: [sample(1)] }));
    });
    check(reads === 2 && !result.unreadable.length && result.items.length === 1);
    check(waits.length === 4 && waits[0] === 10000);
    check(waits[1] <= 19000 && waits[2] <= 38000 && waits[3] <= 45000);
  });
});

Deno.test("Lô toàn tệp quá giờ vẫn lưu danh sách chưa đọc, không lưu URL, dữ liệu hay khóa", async () => {
  await withFastTimeout(async () => {
    const calls: string[] = [];
    const response = await handle(
      new Request(base, { method: "POST", headers: { "x-work-dispatch": id } }),
      (url, init) => {
        const path = String(url);
        calls.push(path);
        if (path.endsWith("claim_v1")) return Promise.resolve(Response.json({
          id, lease: id, kind: "zalo", input: { messages: [clip, voice] },
        }));
        if ([video, audio].includes(path)) return hang(init);
        check(path.endsWith("finish_v1"));
        const body = String(init?.body);
        const saved = JSON.parse(body).p_reply.result;
        check(!body.includes("private=qa") && !body.includes("mock") && !body.includes("base64"));
        check(!saved.items.length && saved.unreadable.join() === "2,3");
        return Promise.resolve(Response.json(true));
      },
      mediaEnv,
    );
    check(response.status === 204 && calls.length === 4);
  });
});

const blocked = { ...chat, i: 2, body: "Hay bị nghẹt nước" };
const promised = { ...chat, i: 0, side: "out", body: "Xíu a ghé làm cho" };
const drainList = (messages: unknown[], existing: string[] = [], unreadable: number[] = []) =>
  validate("zalo", { items: [] }, { messages, existing, unreadable }).items as { i: number; title: string }[];

Deno.test("AI trả rỗng khi khách báo nghẹt và nhân viên hứa ghé, nhắc xác minh đúng nguồn một lần", async () => {
  const messages = [
    { ...chat, i: 1, body: "Với nước nó không chảy xuống hết á" },
    blocked, { ...chat, i: 3, body: "Chỗ thoát nước á" }, promised,
    { ...chat, i: 0, body: "Dạ cảm ơn anh" },
  ];
  const result = await mediaReview(messages, (_url, init) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content;
    check(prompt.includes("chưa xác nhận xong") && prompt.includes("phòng khác"));
    return Promise.resolve(chatResponse({ items: [] }));
  });
  check(!result.unreadable.length && result.items.length === 1 && result.items[0].i === blocked.i);
  check(result.items[0].title.includes("thoát nước") && !/\d|hẹn/i.test(result.items[0].title));
  check(Object.keys(result.items[0]).sort().join() === "i,title,why");
  const withTask = validate("zalo", { items: [sample(2, "Kiểm tra cống")] }, { messages });
  check(Array.isArray(withTask.items) && withTask.items.length === 1 && withTask.items[0].title === "Kiểm tra cống");
});

Deno.test("Có cả lời báo nước không thoát và lời hứa ghé, không cần ngày giờ, không nhân đôi tin lặp", () => {
  for (const body of [
    "Với nước nó không chảy xuống hết á", "Nước không thoát", "Cống bị tắc", "Nghẹt ống thoát nước", "Nuoc khong rut",
  ]) {
    for (const reply of ["Xíu a ghé làm cho", "Anh sẽ qua xử lý", "Lát nữa anh ghé kiểm tra nhé"]) {
      const source = { ...blocked, body };
      const result = drainList([source, { ...source, i: 5 }, { ...promised, body: reply }]);
      check(result.length === 1 && result[0].i === 5, body + " / " + reply);
    }
  }
});

Deno.test("Bỏ sửa xong, hủy, phủ định, lời hứa sai phòng, khác cuộc trò chuyện và nguồn cũ hoặc bị lỗi", () => {
  for (const body of [
    "Đã làm xong rồi nhé", "Đã xử lý rồi", "Hết nghẹt rồi", "Nước chảy bình thường", "Em hủy nhé", "Khỏi ghé nha",
    "Không cần qua nữa", "Em nhầm ạ", "Không còn nghẹt", "Em tự sửa được rồi", "Đã xử lý", "Đừng qua nữa",
  ]) {
    check(!drainList([blocked, promised, { ...chat, i: 0, body }]).length, body);
    check(!drainList([blocked, { ...promised, body }, promised]).length, body);
  }
  for (const body of [
    "Chỗ thoát nước á", "Nước có bị nghẹt không?", "Không phải bị nghẹt nước", "Cống không bị tắc",
    "Nếu bị nghẹt nước thì báo ai", "Hết nghẹt nước rồi", "Mất nước", "Vòi nước không chảy",
  ]) check(!drainList([{ ...blocked, body }, promised]).length, body);
  for (const body of [
    "Xíu anh ghé làm cho được không?", "Xíu anh không ghé làm được", "Xíu anh ghé thu tiền", "Đã ghé xử lý rồi", "Ok",
  ]) check(!drainList([blocked, { ...promised, body }]).length, body);
  for (const messages of [
    [blocked], [promised, blocked], [{ ...blocked, i: 0 }, promised], [{ ...blocked, side: "out" }, promised],
    [blocked, { ...promised, side: "in" }], [blocked, { ...promised, room: "G04" }],
    [blocked, { ...promised, thread: 2 }], [blocked, { ...promised, building: "121AB" }],
    [blocked, { ...chat, body: "Máy lạnh lại hư rồi" }, promised],
    [blocked, { ...promised, time: "2026-12-26 18:00" }], [blocked, { ...promised, time: "2026-12-24 12:00" }],
  ]) check(!drainList(messages).length);
  check(!drainList([blocked, promised], [], [blocked.i]).length);
});

Deno.test("Giữ lời hẹn sau khi trao đổi cách vào phòng, phân biệt câu hỏi với xác nhận hoàn tất", () => {
  const messages = [
    { ...chat, i: 1, body: "Với nước nó không chảy xuống hết á" }, blocked,
    { ...promised, body: "Chỗ nào em?" }, { ...chat, i: 3, body: "Ở lỗ thoát nước" },
    { ...promised, body: "Anh qua bây giờ được chứ?" },
    { ...chat, i: 4, body: "Em sẽ mở cửa cho anh" },
    { ...chat, i: 5, body: "Em đang ở nhà" }, { ...promised, body: "Được em" }, promised,
  ];
  check(drainList(messages).length === 1);
  for (const body of ["Vẫn chưa xong", "Đã sửa nhưng vẫn nghẹt", "Xong chưa?"]) {
    check(drainList([...messages, { ...chat, body }]).length === 1, body);
  }
  check(!drainList([...messages, { ...chat, body: "Xong rồi nha" }]).length);
});

Deno.test("Cùng sự cố thoát nước chỉ trùng khi cùng tòa và phòng đã xác minh", () => {
  const batch = [blocked, promised];
  for (const title of ["Thông cống", "Kiểm tra nghẹt nước", "Xử lý thoát nước", "Thông tắc bồn cầu"]) {
    check(!drainList(batch, ["[321QA · G03] " + title]).length, title);
    check(drainList(batch, ["[321QA · G04] " + title, "[121AB · G03] " + title]).length === 1, title);
  }
  check(drainList(batch, ["[321QA · G03] Sửa khóa cửa"]).length === 1);
  check(!drainList(batch, ["Thông cống phòng G03 - 321QA"]).length);
  check(drainList(batch, ["[321QA · G04] Sửa thoát nước giống G03"]).length === 1);
});

Deno.test("Chỉ dùng quy tắc tại chỗ khi không thể đánh giá ngày", async () => {
  let calls = 0;
  const send = async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: '{"verdict":"on_track","note":"Đủ mốc"}' } }] });
  };
  for (const data of [
    { working: false, events: [["10:00", "visit"]] },
    { working: true, leave: true, events: [["10:00", "visit"]] },
    { working: true, events: [] },
  ]) {
    const reply = await processReview("day", data, base, {}, send, env);
    check("result" in reply && reply.provider === "local" && (reply.result as {verdict: string}).verdict === "insufficient");
  }
  check(Number(calls) === 0);
  const ok = await processReview("day", { working: true, events: [["09:15", "visit"]] }, base, {}, send, env);
  check(calls === 1 && "result" in ok && ok.provider === "9router");
});

Deno.test("Phân biệt các hạng mục FULL, không coi đồng hồ là tủ điện", () => {
  const areas = ["tu_dien", "dong_ho_dien", "pccc", "nuoc", "thoat_nuoc", "nha_xe", "san_thuong",
    "hanh_lang_t2", "khu_rac", "camera_wifi", "cua_ra_vao", "cau_thang", "den_chung", "khu_phoi", "phong_trong", "bang_thong_bao"];
  const rules = new Set(areas.map(criteria));
  check(rules.size === areas.length && !rules.has(criteria("muc_la")));
  check(criteria("dong_ho_dien").includes("Đồng hồ điện"));
  check(criteria("pccc").includes("kim chỉ thị"));
});

Deno.test("Loại kết quả bị cắt, gọi công cụ hoặc có nhiều phương án kể cả khi JSON hợp lệ", async () => {
  const message = { content: '{"verdict":"hop_ly","note":"đã có hẹn"}' };
  for (const choices of [[{ message, finish_reason: "length" }], [{ message: { ...message, tool_calls: [{}] } }], [{ message }, { message }]]) {
    const reply = await processReview("reason", {}, base, {}, async () => Response.json({ choices }), env);
    check(!("result" in reply) && "failure" in reply && reply.failure === "invalid_result");
  }
  const reply = await processReview("reason", {}, base, {}, async () => new Response("private", {status:429}), env);
  check("failure" in reply && reply.failure === "http_429" && !JSON.stringify(reply).includes("private"));
});
