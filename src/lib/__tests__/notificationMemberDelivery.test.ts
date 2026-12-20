import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ID, docMigration, maLoi, taoDbThongBao, trichHam, voiVai } from "./fixtures/notificationPipelineDb";

const sql = docMigration("supabase/migrations/20261219082946_thong_bao_theo_thanh_vien.sql");
const { org, orgKhac, chu, nhanVien, nguoiNgoai } = ID;
let db: PGlite;
const list = (actor: string, company = org) => voiVai(db, "authenticated", actor, () =>
  db.query<{ result: { members: { user_id: string; preferences: Record<string, { updated_at: string | null }> }[] } }>(
    "SELECT public.list_notification_members_v1($1) result", [company]));
const save = (actor: string, target: string, patch: unknown, expected: unknown) => voiVai(db, "authenticated", actor, () =>
  db.query("SELECT public.set_member_notification_preferences_v1($1,$2,$3,$4)", [org, target, patch, expected]));
const insert = (metadata: object, type = "CUSTOM", push: string | null = null) =>
  db.query<{ status: string; push_state: string | null }>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_state)
    VALUES ($1,$2,$3,'IN_APP','test',$4,$5) RETURNING status,push_state`, [org, nhanVien, type, metadata, push]);

beforeAll(async () => {
  db = await taoDbThongBao();
  await db.exec(`
    ALTER FUNCTION app_private.org_timezone_v1(uuid) SET search_path TO pg_catalog, public;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text);
    CREATE TABLE app_private.hermes_schedule_incidents(id uuid);
    CREATE TABLE app_private.hermes_schedule_grants(id uuid);
    CREATE TABLE app_private.camera_alert_settings(organization_id uuid, push_enabled boolean);
    INSERT INTO public.test_permissions VALUES ('${chu}','${org}',null,'settings.view',true),
      ('${chu}','${org}',null,'settings.edit',true), ('${nhanVien}','${org}',null,'settings.view',true);
    INSERT INTO public.organization_memberships(organization_id,user_id,status) VALUES ('${orgKhac}','${nguoiNgoai}','ACTIVE');
  `);
  for (const [file, name] of [
    ["20261015110000_hermes_task_follow_v1","app_private.hermes_task_follow_notify_v1"],
    ["20261021171252_sua_producer_v5_thong_bao_v1","public.v5_run_digest"],
    ["20261124171943_network_center_camera_alerts_v2","app_private.camera_alert_send_bell_v1"],
    ["20261015100000_hermes_schedule_health_v1","app_private.hermes_schedule_notify_v1"],
    ["20261015185559_hermes_notify_retry_digest_v1","app_private.hermes_schedule_notify_v2"],
    ["20261009171352_zalo_canh_gac_worker","app_private.zalo_canh_gac_bao_v1"],
  ]) await db.exec(trichHam("supabase/migrations/" + file + ".sql", name));
  const quiet = docMigration("supabase/migrations/20261021171253_hoan_push_gio_yen_lane_thang_v1.sql");
  await db.exec(quiet.slice(quiet.indexOf("DO $va_hermes_task$"), quiet.indexOf("END $va_lane_thang$;") + "END $va_lane_thang$;".length));
  await db.exec(sql);
  await db.exec(sql);
  const batch = docMigration("supabase/migrations/20261219105635_thong_bao_hang_loat_va_khung_gio.sql");
  await db.exec(batch);
  await db.exec(batch);
  const receipts = docMigration("supabase/migrations/20261220021839_thong_bao_thiet_bi_va_bien_nhan.sql");
  await db.exec(receipts);
  await db.exec(receipts);
}, 45000);
afterAll(async () => { await db?.close(); });

describe("Thiết bị và biên nhận", () => {
  // Mỗi ca chạy trong giao dịch riêng để không thay đổi dữ liệu của các ca cũ.
  async function isolated(run: () => Promise<void>) {
    await db.exec("BEGIN");
    try { await run(); } finally { await db.exec("ROLLBACK"); }
  }
  const health = () => voiVai(db, "authenticated", chu, () =>
    db.query<{ value: { lifecycle: {last_success_at: string | null; last_scan_at: string | null} } }>(
      "SELECT public.get_notification_delivery_health_v1($1) value", [org]).then(r => r.rows[0].value.lifecycle));
  it("chỉ đếm thiết bị hoạt động của đúng người, không lộ endpoint", () => isolated(async () => {
    await db.query("INSERT INTO public.push_subscriptions(user_id,endpoint,is_active) VALUES ($1,'secret',true),($1,'old',false),($2,'other',true)", [nhanVien,chu]);
    const result = (await list(chu)).rows[0].result;
    expect(result.members).toMatchObject([{ user_id: nhanVien, active_devices: 1 }]);
    expect(JSON.stringify(result)).not.toContain("secret");
    await db.query("UPDATE public.push_subscriptions SET is_active=false WHERE user_id=$1", [nhanVien]);
    expect((await list(chu)).rows[0].result.members).toMatchObject([{active_devices:0}]);
  }));
  it("tách giờ quét thành công và lần gửi có biên nhận của đúng công ty", () => isolated(async () => {
    await db.query("INSERT INTO app_private.lifecycle_reminder_runs(organization_id,status,finished_at) VALUES ($1,'OK',now())",[org]);
    expect((await health()).last_success_at).toBeNull();
    await db.query(`INSERT INTO app_private.lifecycle_reminder_deliveries(organization_id,user_id,source_family,reminder_day,push_status,delivered_at)
      VALUES ($1,$2,'NOTICE',current_date,'SENT',now()-interval '6 hours'), ($3,$2,'NOTICE',current_date,'SENT',now())`,[org,chu,orgKhac]);
    const value=await health();
    expect(Date.parse(value.last_scan_at!) - Date.parse(value.last_success_at!)).toBe(6*3600_000);
  }));
  it("nhắc đã đọc bị bỏ cả trước và sau khi lấy lô, vẫn gửi khi chỉ bật đẩy", () => isolated(async () => {
    await db.exec(`
      INSERT INTO app_private.notification_org_config(organization_id,quiet_start,quiet_end) VALUES ('${org}',0,0);
      UPDATE test_clock SET local_now=date_trunc('day',now()) + interval '9 hours';
      INSERT INTO public.test_permissions VALUES ('${chu}','${org}','${ID.toa}','buildings.view',true),
        ('${chu}','${org}','${ID.toa}','invoices.view',true), ('${chu}','${org}','${ID.toa}','contracts.view',true);
      INSERT INTO public.push_subscriptions(user_id,endpoint) VALUES ('${chu}','ep');
      INSERT INTO public.invoices(id,organization_id,building_id,room_id,status,due_date,total_amount,paid_amount) VALUES
        (gen_random_uuid(),'${org}','${ID.toa}','${ID.phong}','OVERDUE',(SELECT local_now::date FROM test_clock)-5,100,0);
      INSERT INTO public.contracts(id,organization_id,room_id,status,end_date,deposit_remaining,deposit_debt_mode) VALUES
        (gen_random_uuid(),'${org}','${ID.phong}','ACTIVE',(SELECT local_now::date FROM test_clock)+10,0,null),
        (gen_random_uuid(),'${org}','${ID.phong}','ACTIVE',(SELECT local_now::date FROM test_clock)+200,50000,null);
      INSERT INTO public.notification_preferences(user_id,organization_id,event_key,in_app,push) VALUES ('${chu}','${org}','DEPOSIT',false,true);
      SELECT public.lifecycle_reminder_sweep_v1('${org}');
    `);
    await db.query("UPDATE public.notifications SET status='READ' WHERE metadata->>'event'='BILLING'");
    const claimed=(await db.query<{batch: {id:string;lease:string;notification_ids:string[]}[]}>(
      "SELECT public.lifecycle_reminder_claim_v1(25) batch")).rows[0].batch;
    expect(claimed).toHaveLength(2);
    await db.query("UPDATE public.notifications SET status='READ' WHERE metadata->>'event'='CONTRACT_EXPIRY'");
    const validate=async (withBell:boolean) => {
      const task=claimed.find(r=>!!r.notification_ids.length===withBell)!;
      return (await db.query("SELECT public.lifecycle_reminder_validate_v1($1,$2) value",[task.id,task.lease])).rows[0];
    };
    expect(await validate(true)).toEqual({value:null});
    expect(await validate(false)).toMatchObject({value:{user_id:chu}});
    expect((await db.query("SELECT source_family FROM app_private.lifecycle_reminder_deliveries WHERE push_status='SKIPPED' ORDER BY 1")).rows)
      .toEqual([{source_family:"CONTRACT_EXPIRING"},{source_family:"INVOICE_OVERDUE"}]);
  }));
  it("khôi phục biên nhận đến muộn khi tin đã đọc và chưa đến hạn thử lại", () => isolated(async () => {
    const {id}=(await db.query<{id:string}>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,status)
      VALUES ($1,$2,'CUSTOM','IN_APP','late','READ') RETURNING id`,[org,nhanVien])).rows[0];
    await db.query(`INSERT INTO app_private.lifecycle_reminder_deliveries
      (organization_id,user_id,source_family,reminder_day,notification_id,push_status,next_attempt_at,idempotency_key)
      VALUES ($1,$2,'NOTICE',current_date,$3,'PENDING',now()+interval '5 minutes','late')`,[org,nhanVien,id]);
    await db.query("INSERT INTO public.push_subscriptions(user_id,endpoint) VALUES ($1,'late')",[nhanVien]);
    const status=async () => {
      await db.query("SELECT public.lifecycle_reminder_claim_v1(25)");
      return (await db.query("SELECT push_status FROM app_private.lifecycle_reminder_deliveries WHERE idempotency_key='late'")).rows[0];
    };
    expect(await status()).toEqual({push_status:"PENDING"});
    await db.query("INSERT INTO public.push_send_log VALUES ('late',$1,'SENT',1,now())",[nhanVien]);
    await db.query("UPDATE app_private.lifecycle_reminder_deliveries SET next_attempt_at=now() WHERE idempotency_key='late'");
    expect(await status()).toEqual({push_status:"SENT"});
  }));
  it("thưởng mới có biên nhận và kiểm lại tuỳ chọn lúc đẩy dù không có bonus_kind", () => isolated(async () => {
    expect((await insert({}, "SALARY_BONUS")).rows[0].push_state).toBe("QUEUED");
    await save(chu,nhanVien,{BONUS:{push:false}},{BONUS:null});
    await db.query("SELECT * FROM app_private.notify_claim_push_batch_v2(100)");
    expect((await db.query("SELECT push_state,metadata->>'url' url FROM public.notifications WHERE type='SALARY_BONUS'")).rows)
      .toEqual([{push_state:"SKIPPED",url:"/finance/salary"}]);
  }));
  it("đối chiếu tuyến, Zalo theo đúng khoá và người, không đoán biên nhận tin cũ", () => isolated(async () => {
    await db.query("INSERT INTO app_private.notification_org_config(organization_id,quiet_start,quiet_end) VALUES ($1,0,0)",[org]);
    await db.query(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_idem_key,created_at)
      VALUES ($1,$2,'CUSTOM','IN_APP','private','{"v5":"digest"}',null,now()-interval '2 hours'),
      ($1,$2,'CUSTOM','IN_APP','private','{"v5":"zalo_canh_gac"}','zalo-canh-gac:incident',now()-interval '2 hours'),
      ($1,$2,'CUSTOM','IN_APP','private','{"v5":"zalo_canh_gac"}',null,now()-interval '2 hours')`,[org,nhanVien]);
    await db.exec("UPDATE public.notifications SET metadata=metadata||jsonb_build_object('date',to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD')) WHERE metadata->>'v5'='digest'");
    await db.exec(`INSERT INTO public.push_send_log(idempotency_key,user_id,outcome,sent)
      SELECT 'v5-digest:'||(metadata->>'date')||':'||user_id::text,user_id,'NO_DEVICE',0 FROM public.notifications WHERE metadata->>'v5'='digest'`);
    await db.query("INSERT INTO public.push_send_log VALUES ('zalo-canh-gac:incident',$1,'SENT',1,now())",[chu]);
    const items=async (filter:string)=>(await history(chu,filter)).rows[0].r.items;
    expect(await items("no_device")).toMatchObject([{event:"ROUTE",push:"NO_DEVICE"}]);
    expect(await items("unconfirmed")).toHaveLength(2);
    await db.query("UPDATE public.push_send_log SET user_id=$1,outcome='PARTIAL' WHERE idempotency_key='zalo-canh-gac:incident'",[nhanVien]);
    expect(await items("sent")).toMatchObject([{event:"ZALO",push:"PARTIAL"}]);
    await db.exec("UPDATE public.push_send_log SET outcome='ALL_FAILED',sent=0 WHERE idempotency_key='zalo-canh-gac:incident'");
    expect(await items("failed")).toMatchObject([{event:"ZALO",push:"FAILED"}]);
    expect(await items("unconfirmed")).toHaveLength(1);
  }));
});

describe("Cài thông báo theo thành viên", () => {
  it("chỉ xem thành viên cùng công ty, không cho vai chỉ xem ghi hoặc ghi sang công ty khác", async () => {
    expect((await list(chu)).rows[0].result.members.map(m => m.user_id)).toEqual([nhanVien]);
    expect(await maLoi(list(nhanVien, orgKhac))).toBe("42501");
    expect(await maLoi(voiVai(db, "anon", null, () => db.query("select public.list_notification_members_v1($1)", [org])))).toBe("42501");
    expect(await maLoi(save(nhanVien, chu, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    expect(await maLoi(save(chu, nguoiNgoai, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    await db.query("UPDATE public.organization_memberships SET revoked_at=now() WHERE user_id=$1", [nhanVien]);
    expect((await list(chu)).rows[0].result.members).toHaveLength(0);
    expect(await maLoi(save(chu, nhanVien, { LEAVE: { in_app: false } }, { LEAVE: null }))).toBe("42501");
    await db.query("UPDATE public.organization_memberships SET revoked_at=null WHERE user_id=$1", [nhanVien]);
  });

  it("chỉ ghi trường được gửi, xung đột một dòng hoàn tác cả nhóm", async () => {
    const read = async () => (await list(chu)).rows[0].result.members[0].preferences;
    expect(Object.keys(await read())).toHaveLength(21);
    expect(await maLoi(save(chu, nhanVien, { E2: { bad: false } }, { E2: null }))).toBe("22023");
    await save(chu, nhanVien, { E2: { push: false } }, { E2: null });
    expect(await maLoi(save(chu, nhanVien, { E1: { in_app: false }, E2: { push: true } }, { E1: null, E2: null }))).toBe("PT409");
    const first = await read();
    expect(first.E1.updated_at).toBeNull();
    expect(first.E2).toMatchObject({ push: false, in_app: true });
    await save(chu, nhanVien, { E2: { in_app: false } }, { E2: first.E2.updated_at });
    expect((await read()).E2).toMatchObject({ push: false, in_app: false });
    expect(await maLoi(save(chu, nhanVien, { E2: { push: true } }, { E2: first.E2.updated_at }))).toBe("PT409");
  });

  it("lọc nguồn ngoài E1–E6, không đụng dữ liệu thưởng và không gửi nhầm kênh", async () => {
    const keys = ["JOB_BLOCKED","CHECK","DEVICE","LEAVE","ATTENDANCE","BONUS","EXIT_HOLD","ROUTE","CAMERA","HERMES_SCHEDULE","ZALO"];
    await save(chu, nhanVien, Object.fromEntries(keys.map(k => [k, { in_app: false }])), Object.fromEntries(keys.map(k => [k, null])));
    for (const v5 of ["pending_check","device_issue","device_issue_result","leave_result","leave_request","flagged","appeal","verdict","digest","camera_alert","hermes_schedule","zalo_canh_gac"])
      expect((await insert({ v5 })).rows, v5).toHaveLength(0);
    for (const event of ["JOB_BLOCKED","EXIT_HOLD_EXPIRED"]) expect((await insert({ event })).rows).toHaveLength(0);
    expect((await insert({}, "SALARY_BONUS")).rows[0]).toEqual({ status: "CANCELLED", push_state: "SKIPPED" });
    expect((await insert({ v5: "other" })).rows[0].status).toBe("PENDING");
    await db.query("UPDATE public.notification_preferences SET in_app=true,push=false WHERE user_id=$1", [nhanVien]);
    for (const v5 of ["digest","camera_alert","hermes_schedule","zalo_canh_gac"])
      expect((await insert({ v5 }, "CUSTOM", "QUEUED")).rows[0]).toEqual({ status: "PENDING", push_state: "SKIPPED" });
    await db.query("INSERT INTO app_private.notification_org_config(organization_id,events) VALUES ($1,$2)", [org, { LEAVE: { enabled: false } }]);
    expect((await insert({ v5: "leave_result" })).rows).toHaveLength(0);
    expect((await list(chu)).rows[0].result.members[0].preferences.LEAVE).toMatchObject({ company_enabled: false, in_app: true });
  });

  it("hoãn thưởng trong giờ yên và kiểm tra lại công tắc lúc lấy hàng", async () => {
    await db.query("UPDATE public.notification_preferences SET push=true WHERE user_id=$1 AND event_key='BONUS'", [nhanVien]);
    await db.query("UPDATE app_private.notification_org_config SET quiet_start=extract(hour from clock_timestamp() at time zone 'UTC')::int, quiet_end=(extract(hour from clock_timestamp() at time zone 'UTC')::int+2)%24 WHERE organization_id=$1", [org]);
    const metadata = { bonus_kind: "JOB" };
    expect((await insert(metadata, "SALARY_BONUS")).rows[0]).toEqual({ status: "PENDING", push_state: "QUEUED" });
    expect((await db.query("SELECT app_private.notify_push_family_v1($1) family", [metadata])).rows[0]).toEqual({ family: "BONUS" });
  });

  it("kiểm lại khi đẩy cả bản tin sáng, phân biệt luồng được phép đẩy độc lập", async () => {
    await db.query("INSERT INTO public.notification_preferences(user_id,organization_id,event_key,in_app) VALUES ($1,$2,'E4',false),($1,$2,'BILLING',false)", [nhanVien, org]);
    for (const event of ["WORK_DAY","MORNING_JOBS","HERMES_TASK"]) {
      const result = await db.query("SELECT * FROM app_private.notify_gate_v1($1,$2,app_private.notify_push_family_v1($3),null)", [nhanVien, org, { event }]);
      expect(result.rows[0]).toEqual({ g_in_app: false, g_push: false });
    }
    expect((await db.query("SELECT * FROM app_private.notify_gate_v1($1,$2,'BILLING',null)", [nhanVien, org])).rows[0]).toEqual({ g_in_app: false, g_push: true });
  });
});

const windowPatch = { work: { start_min: 22 * 60, end_min: 6 * 60, expected: null } };
const change = (user_id: string, windows: object = windowPatch) => ({ user_id, prefs: {}, expected: {}, windows });
const batch = (user: string, changes: unknown[]) => voiVai(db, "authenticated", user, () =>
  db.query("SELECT public.set_notification_batch_v1($1,$2::jsonb)", [org, JSON.stringify(changes)]));
const send = (user: string, target: string) => voiVai(db, "authenticated", user, () =>
  db.query<{ r: { id: string; push_state: string } }>("SELECT public.send_member_test_notification_v1($1,$2) r", [org,target]));
const history = (user: string, filter = "all", target: string | null = null, before: object | null = null) =>
  voiVai(db, "authenticated", user, () => db.query<{ r: { items: { id: string; created_at: string; inbox: string; push: string }[]; has_more: boolean } }>(
    "SELECT public.notification_member_history_v1($1,$2,$3,$4) r", [org,target,filter,before]));

describe("Thông báo hàng loạt và giờ đẩy theo nhóm", () => {
  it("cấm sửa ngoài công ty, vai chỉ xem, bản ghi trùng và sửa kênh của mình qua batch", async () => {
    expect(await maLoi(batch(chu,[change(nhanVien), change(nguoiNgoai)]))).toBe("42501");
    expect(await maLoi(batch(nhanVien,[change(chu)]))).toBe("42501");
    expect(await maLoi(batch(chu,[change(nhanVien),change(nhanVien)]))).toBe("22023");
    expect(await maLoi(batch(chu,[{ ...change(chu), prefs: { E1: { push: false } } }]))).toBe("42501");
    expect(await maLoi(voiVai(db, "authenticated", chu, () => db.query("select * from app_private.notification_group_windows")))).toBe("42501");
    expect((await db.query("SELECT * FROM app_private.notification_group_windows")).rows).toHaveLength(0);
  });
  it("lưu ca đêm theo đúng múi giờ, nhận đầu ca, loại cuối ca và không ảnh hưởng nhóm khác", async () => {
    await batch(nhanVien,[change(nhanVien)]);
    const result = await db.query(`SELECT app_private.notification_window_open_v1($1,$2,key,('2026-11-05 '||t)::timestamp at time zone app_private.org_timezone_v1($2)) ok
      FROM (values ('E4','21:59'),('E4','22:00'),('ROUTE','05:59'),('E4','06:00'),('E5','13:10')) s(key,t)`,[nhanVien,org]);
    expect(result.rows.map(x => (x as {ok: boolean}).ok)).toEqual([false,true,true,false,true]);
    expect(await maLoi(batch(chu,[change(nhanVien)]))).toBe("PT409");
    expect(await maLoi(batch(chu,[change(nhanVien,{ cash: { start_min: 1, end_min: 1, expected: null } })]))).toBe("23514");
    expect(await maLoi(batch(chu,[change(nhanVien,{ cash: { start_min: 1439, end_min: 13, expected: null } })]))).toBe("23514");
    await batch(chu,[change(nhanVien,{ cash: { start_min: 1439, end_min: 14, expected: null } })]);
  });
  it("xung đột giờ của người sau hoàn tác cả thay đổi kênh của người trước", async () => {
    await db.query("INSERT INTO public.organization_memberships(organization_id,user_id,status) VALUES ($1,$2,'ACTIVE')",[org,nguoiNgoai]);
    await batch(chu,[change(nguoiNgoai)]);
    const first={ ...change(nhanVien,{}), prefs: { E3: {push:false} }, expected: {E3:null} };
    expect(await maLoi(batch(chu,[first,change(nguoiNgoai)]))).toBe("PT409");
    expect((await db.query("SELECT * FROM public.notification_preferences WHERE user_id=$1 AND event_key='E3'",[nhanVien])).rows).toHaveLength(0);
    await batch(chu,[first,{...first,user_id:nguoiNgoai}]);
    expect((await db.query("SELECT * FROM public.notification_preferences WHERE organization_id=$1 AND event_key='E3' AND NOT push",[org])).rows).toHaveLength(2);
    await db.query("DELETE FROM public.organization_memberships WHERE organization_id=$1 AND user_id=$2",[org,nguoiNgoai]);
  });
  it("không lấy khỏi hàng đợi trước giờ và vẫn ghi chuông", async () => {
    await db.query("UPDATE app_private.notification_org_config SET quiet_start=0,quiet_end=0 WHERE organization_id=$1",[org]);
    await db.query("INSERT INTO public.push_subscriptions(user_id,organization_id) VALUES ($1,$2)",[nhanVien,org]);
    await db.query(`UPDATE app_private.notification_group_windows SET start_min=(m+30)%1440,end_min=(m+60)%1440
      FROM (select extract(hour from t)::int*60+extract(minute from t)::int m from
        (select now() at time zone app_private.org_timezone_v1($1) t) a) x WHERE user_id=$2 AND group_key='work'`,[org,nhanVien]);
    await db.query("UPDATE public.notification_preferences SET in_app=true,push=true WHERE organization_id=$1 AND user_id=$2 AND event_key='E4'",[org,nhanVien]);
    const result=await db.query<{id:string}>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_state)
      VALUES ($1,$2,'CUSTOM','IN_APP','job','{"event":"E4"}','QUEUED') RETURNING id`,[org,nhanVien]);
    const id=result.rows[0].id;
    const claim=()=>db.query("SELECT * FROM app_private.notify_claim_push_batch_v2(100) WHERE $1=ANY(notification_ids)",[id]);
    expect((await claim()).rows).toHaveLength(0);
    expect((await db.query("select status,push_state from public.notifications where id=$1",[id])).rows[0]).toEqual({status:"PENDING",push_state:"QUEUED"});
    const row=(await db.query<{stamp:string}>("select updated_at::text stamp from app_private.notification_group_windows where user_id=$1 and group_key='work'",[nhanVien])).rows[0];
    await batch(chu,[change(nhanVien,{work:{ start_min:null,end_min:null,expected:row.stamp }})]);
    expect((await claim()).rows).toHaveLength(1);
  });
  it("chỉ người có quyền gửi thử được, hạn chế lặp, không lộ nội dung và phân biệt đọc với đẩy", async () => {
    expect(await maLoi(send(nhanVien,chu))).toBe("42501");
    expect(await maLoi(send(chu,nguoiNgoai))).toBe("42501");
    expect(await maLoi(history(chu,"all",nguoiNgoai))).toBe("42501");
    const {id,push_state}= (await send(chu,nhanVien)).rows[0].r;
    expect(push_state).toBe("QUEUED");
    expect(await maLoi(send(chu,nhanVien))).toBe("PT429");
    const item=(await history(chu,"test")).rows[0].r.items[0];
    expect(item).toMatchObject({id,inbox:"PENDING",push:"QUEUED",event:"ADMIN_TEST"});
    expect(Object.keys(item).sort()).toEqual(["created_at","event","id","inbox","push","user_id"]);
    await db.query("UPDATE public.notifications SET status='READ' WHERE id=$1",[id]);
    expect((await history(chu,"read")).rows[0].r.items[0]).toMatchObject({id,inbox:"READ",push:"SKIPPED"});
    await db.query("INSERT INTO public.notifications(organization_id,user_id,type,channel,content,push_state) SELECT $1,$2,'CUSTOM','IN_APP','private','FAILED' FROM generate_series(1,52)",[org,nhanVien]);
    await db.query("UPDATE public.notifications SET status='CANCELLED' WHERE id=$1",[id]);
    await db.query("INSERT INTO app_private.lifecycle_reminder_deliveries(organization_id,user_id,source_family,reminder_day,notification_id,push_status) VALUES ($1,$2,'NOTICE',current_date,$3,'SENT')",[org,nhanVien,id]);
    expect((await history(chu,"sent")).rows[0].r.items[0]).toMatchObject({event:"LIFECYCLE",inbox:null,push:"SENT"});
    const page=(await history(chu,"failed")).rows[0].r;
    expect(page.items).toHaveLength(50);
    expect(page.has_more).toBe(true);
    const more=(await history(chu,"failed",nhanVien,page.items[49])).rows[0].r.items;
    expect(more).toHaveLength(2);
    expect(new Set([...page.items,...more].map(x=>x.id)).size).toBe(52);
  });
  it("bỏ tin thử quá một ngày dù tài khoản còn hiệu lực", async () => {
    const result=await db.query<{id:string}>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_state,created_at)
      VALUES ($1,$2,'CUSTOM','IN_APP','test','{"event":"ADMIN_TEST"}','QUEUED',now()-interval '25 hours') RETURNING id`,[org,nhanVien]);
    await db.query("SELECT * FROM app_private.notify_claim_push_batch_v2(100)");
    expect((await db.query("SELECT push_state FROM public.notifications WHERE id=$1",[result.rows[0].id])).rows[0]).toEqual({push_state:"SKIPPED"});
  });
  it("thu hồi thành viên thì đóng cả lượt đẩy đang đợi", async () => {
    const result=await db.query<{id:string}>(`INSERT INTO public.notifications(organization_id,user_id,type,channel,content,metadata,push_state)
      VALUES ($1,$2,'CUSTOM','IN_APP','test','{"event":"ADMIN_TEST"}','QUEUED') RETURNING id`,[org,nhanVien]);
    await db.query("UPDATE public.organization_memberships SET revoked_at=now() WHERE user_id=$1",[nhanVien]);
    await db.query("SELECT * FROM app_private.notify_claim_push_batch_v2(100)");
    expect((await db.query("SELECT push_state FROM public.notifications WHERE id=$1",[result.rows[0].id])).rows[0]).toEqual({push_state:"SKIPPED"});
    await db.query("UPDATE public.organization_memberships SET revoked_at=NULL WHERE user_id=$1",[nhanVien]);
  });
});
