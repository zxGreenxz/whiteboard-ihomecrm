import assert from 'node:assert/strict';
import test from 'node:test';
import { migration, SCOPE, OUTSIDER } from './task-action-fixture.mjs';
import { createActionCatalog } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { TASK_ACTIONS } from './task-actions-contract.mjs';
import { testTaskSqlMutations } from './task-sql-mutation-cases.mjs';
import { setupNghiemThu, ORG, USER, MANAGER, BUILDING, TYPE_SUA } from './task-nghiem-thu-fixture.mjs';

// Cùng chuỗi hàm thực tế như lượt 16. Thêm nhánh quyền không gắn toà của jobs và một người nhận giả lập.
async function setup(t) {
  const f = await setupNghiemThu(t);
  const { db } = f;
  const read = migration('hermes_domain_tasks_assignee_v1')
    .match(/CREATE OR REPLACE FUNCTION public\.hermes_domain_read_v1\([\s\S]*?\$fn\$;/)[0];
  for (const sql of [migration('hermes_task_nghiem_thu_2_v1'), migration('hermes_task_self_assign_guard_v1'),
    read, migration('hermes_task_given_per_room_v1'), migration('hermes_task_room_by_job_v1')]) await db.exec(sql);
  await db.exec(`
    UPDATE public.profiles SET full_name='Người Thử Lyra' WHERE id='${MANAGER}';
    UPDATE public.fixture_acl SET org_wide=true WHERE permission IN ('tasks.create','tasks.view');
    CREATE OR REPLACE FUNCTION public.can_access_org_entity(text,text) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
      SELECT auth.uid()='${USER}' AND EXISTS(SELECT FROM public.fixture_acl a WHERE a.permission=$1||'.'||$2 AND a.allowed)
        AND NOT ($2='create' AND (SELECT deny_insert FROM public.fixture_rls)) $f$;
    CREATE POLICY jobs_select_own_assignee ON public.jobs FOR SELECT TO authenticated USING (assignee_id=auth.uid());
  `);
  const sql = migration('hermes_cong_viec_chung');
  await db.exec(sql);
  await db.exec(sql);
  return f;
}

const params = { generalTask: true, content: 'Chuẩn bị tài khoản làm việc', assigneeName: 'Lyra' };
const create = (f, n, input = params, preview) => f.run('task.create', preview ? 'apply' : 'auto', n, input, preview);

test('connector → RPC → xác nhận cùng yêu cầu, giữ nội dung và người nhận sau câu hỏi tòa', { timeout: 180000 }, async t => {
  const f = await setup(t);
  const requests = new WeakMap();
  const service = {
    async prepareAction(_token, request) {
      const receipt = Object.freeze({});
      requests.set(receipt, request);
      return receipt;
    },
    async finalizeAction(_token, receipt) {
      const { phase, requestId, params, resolved, basis } = requests.get(receipt);
      return f.action(phase, requestId, params, { resolved, basis });
    },
  };
  const runtime = createActionRuntime({ catalog: createActionCatalog(TASK_ACTIONS), service });
  const identity = { row: { id: '00000000-0000-4000-8000-000000000001', organizationId: ORG },
    effective: { read: [], action: ['tasks.create'] } };
  const call = async args => {
    const plan = runtime.begin(runtime.route('crm_action_run'), { action: 'task.create', ...args });
    const handle = await runtime.handle(plan, 'fixture', identity);
    const response = await runtime.finish(plan, 'fixture', handle, identity);
    assert.equal(response.isError, false);
    return JSON.parse(response.content[0].text);
  };
  const ask = await call({ params: { content: params.content, assigneeName: params.assigneeName } });
  assert.match(ask.detail, /việc chung/);
  const preview = await call({ params });
  assert.equal(preview.outcome, 'confirmation_required');
  assert.match(preview.preview.text, /việc chung.*Lyra/);
  assert.equal((await f.jobs()).length, 0);
  const done = await call({ params, requestId: preview.requestId, confirmToken: preview.confirmToken, consentText: 'Đúng rồi' });
  assert.equal(done.outcome, 'applied');
  assert.equal(done.requestId, preview.requestId);
  assert.equal(done.result.job.code, (await f.jobs())[0].code);
  assert.equal(done.result.job.generalTask, true);
});

test('việc chung qua Zalo: xem trước, xác nhận, mã việc, đúng người và phát lại an toàn', { timeout: 180000 }, async t => {
  const f = await setup(t);
  const preview = await create(f, 1);
  assert.equal(preview.kind, 'preview');
  assert.match(preview.preview.text, /việc chung.*Lyra/i);
  assert.doesNotMatch(preview.preview.text + preview.warnings.join(' '), /cả toà|chưa nêu phòng|quản lý toà/i);
  assert.equal(preview.preview.wholeBuilding, false);
  assert.equal(preview.preview.generalTask, true);
  assert.equal(preview.preview.deadlineDefaulted, true);
  assert.equal(preview.preview.duplicates, 0);
  assert.deepEqual(await f.jobs(), []);
  assert.deepEqual(await f.receipts(), []);
  const result = await create(f, 1, params, preview);
  assert.equal(result.kind, 'applied');
  assert.ok(result.result.job.code);
  assert.equal(result.result.job.wholeBuilding, false);
  assert.equal(result.result.job.generalTask, true);
  assert.match(result.result.text, /việc chung.*Lyra/i);
  assert.doesNotMatch(result.result.text, /cả toà|toà null/i);
  assert.equal(result.link, '/tasks?job=' + result.result.job.jobId);
  assert.deepEqual(await create(f, 1, params, preview), result);
  const jobs = await f.jobs();
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.deepEqual([job.id, job.title, job.assignee_id, job.user_id, job.building_id, job.room_id, job.job_type_id],
    [result.result.job.jobId, params.content, MANAGER, USER, null, null, null]);
  assert.equal((await f.ledger()).length, 1);
  assert.equal((await f.receipts()).length, 1);
  const canSee = actor => f.call('SELECT EXISTS(SELECT 1 FROM public.jobs WHERE id=$1) result', [job.id], { actor });
  assert.equal(await canSee(MANAGER), true, 'người nhận xem được việc của mình');
  assert.equal(await canSee(OUTSIDER), false, 'người không thuộc công ty không thấy việc');
  assert.equal((await create(f, 2)).preview.duplicates, 1);
  await f.rollbackCase(async () => {
    await f.db.exec("UPDATE public.fixture_acl SET allowed=false WHERE permission='tasks.view'");
    assert.equal((await create(f, 2)).preview.duplicates, 0, 'không tiết lộ mã việc cũ khi mất quyền xem');
  });
  assert.equal((await create(f, 3, { ...params, content: 'Viết hướng dẫn' })).preview.duplicates, 0);
  const typed = { ...params, jobType: 'sửa', content: 'Sửa máy in', priority: 'URGENT' };
  const other = await create(f, 4, typed);
  assert.equal(other.resolved.jobTypeId, TYPE_SUA);
  assert.equal((await create(f, 4, typed, other)).kind, 'applied');
  assert.equal((await f.jobs()).find(j => j.priority === 'URGENT').job_type_id, TYPE_SUA);
});

test('phạm vi chung phải rõ, không đoán tòa, loại hoặc người nhận', { timeout: 180000 }, async t => {
  const f = await setup(t);
  const ask = await create(f, 1, { content: params.content, assigneeName: 'Lyra' });
  assert.deepEqual([ask.kind, ask.field, ask.why], ['needs_input', 'building', 'unspecified']);
  for (const conflict of [{ buildingName: 'Toà A' }, { roomName: '201' }, { roomName: 'cả toà' }, { generalTask: 'true' }]) {
    const result = await create(f, 2, { ...params, ...conflict });
    assert.deepEqual([result.kind, result.reason], ['needs_input', 'invalid_params']);
  }
  for (const assigneeName of [undefined, 'Người Ngoài', 'anh', 'Tú']) {
    const r = await create(f, 3, { ...params, assigneeName });
    assert.deepEqual([r.kind, r.field], ['needs_input', 'person']);
  }
  assert.equal((await create(f, 4, { ...params, assigneeName: 'tôi' })).kind, 'preview');
  assert.equal((await create(f, 5, { ...params, jobType: 'bảo trì cũ' })).field, 'jobType');
  assert.equal((await create(f, 6, { ...params, content: 'Mua máy in' })).resolved.jobTypeId, null);
  const whole = { content: 'Sửa đèn', buildingName: 'Toà A', roomName: 'cả toà', assigneeName: 'Lyra' };
  const normal = await create(f, 7, whole);
  assert.equal(normal.kind, 'preview');
  assert.equal(normal.resolved.buildingId, BUILDING);
  assert.equal(normal.preview.wholeBuilding, true);
  assert.equal((await create(f, 7, whole, normal)).kind, 'applied');
  assert.equal((await f.jobs())[0].building_id, BUILDING);
});

test('kiểm lại quyền CRM, phạm vi kết nối, công ty, người nhận, RLS và bản đã xem trước', { timeout: 180000 }, async t => {
  const f = await setup(t);
  const p = await create(f, 1);
  assert.equal(p.kind, 'preview');
  const sql = (await f.db.query("SELECT pg_get_functiondef('app_private.hermes_task_action_prepare_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,jsonb)'::regprocedure) body")).rows[0].body;
  await testTaskSqlMutations(t, f, [
    ['bỏ điều kiện toàn công ty phải bị phát hiện', sql.replace('s WHERE s.org_wide)', 's WHERE true)'), async fixture => {
      await fixture.db.exec("UPDATE public.fixture_acl SET org_wide=false WHERE permission='tasks.create'");
      return (await create(fixture, 9)).reason === 'not_allowed';
    }],
  ]);
  for (const change of [
    "UPDATE public.fixture_acl SET org_wide=false WHERE permission='tasks.create'",
    `UPDATE app_private.hermes_connections SET scope_ids=ARRAY['${SCOPE}'::uuid]`,
    "UPDATE public.authorization_scopes SET organization_id=gen_random_uuid() WHERE scope_type='ORGANIZATION'",
    `UPDATE public.organization_memberships SET revoked_at=now() WHERE organization_id='${ORG}' AND user_id='${MANAGER}'`,
  ]) await f.rollbackCase(async () => {
    await f.db.exec(change);
    const result = await create(f, 1, params, p);
    assert.deepEqual([result.kind, result.reason], ['rejected', 'not_allowed'], change);
    assert.deepEqual(await f.receipts(), []);
  });
  await f.rollbackCase(async () => {
    // Khi công ty thu hẹp phạm vi bên dưới kết nối, guard chung từ chối ngay từ bước kiểm phiên.
    await f.db.exec(`UPDATE app_private.hermes_org_policies SET scope_ids=ARRAY['${SCOPE}'::uuid]`);
    await assert.rejects(create(f, 1, params, p), { code: '42501', message: 'hermes_command_denied' });
    assert.deepEqual(await f.receipts(), []);
  });
  for (const override of [{ buildingId: BUILDING }, { roomId: BUILDING }, { assigneeId: OUTSIDER }, { title: 'Đã đổi' }]) {
    const result = await create(f, 1, params, { ...p, resolved: { ...p.resolved, ...override } });
    assert.equal(result.kind, 'rejected');
  }
  assert.deepEqual(await f.receipts(), []);
  await f.db.exec('UPDATE public.fixture_rls SET deny_insert=true');
  const rejected = await create(f, 1, params, p);
  assert.deepEqual([rejected.kind, rejected.reason], ['rejected', 'not_allowed']);
  assert.deepEqual(await f.jobs(), []);
  assert.deepEqual(await f.ledger(), []);
});
