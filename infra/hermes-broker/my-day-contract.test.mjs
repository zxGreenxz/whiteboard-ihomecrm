import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMAIN_TOOLS, domainInput, domainResult, mayUseDomain, domainFamily } from './domain-contract.mjs';

const userId = '11111111-1111-4111-8111-111111111111';
const organizationId = '22222222-2222-4222-8222-222222222222';
const identity = { row: { userId, organizationId } };
const domain = 'my_day';
test('private day reads require tasks.view, fixed domain and closed dates, sections and targets', () => {
  assert.equal(domainFamily(domain).readRpc,'hermes_my_day_v1');
  assert.equal(mayUseDomain({ read: ['tasks.view'] }, domain),true);
  assert.equal(mayUseDomain({ action: ['tasks.create'] }, domain),false);
  const tool = DOMAIN_TOOLS.find(t => t.name === 'crm_read_my_day');
  assert.ok(tool.annotations.readOnlyHint);
  for (const section of tool.inputSchema.properties.section.enum) {
    if (section === 'task_period') assert.throws(() => domainInput(domain,{ section }));
    else assert.equal(domainInput(domain,{ section }).section, section);
  }
  assert.ok(tool.inputSchema.properties.section.enum.includes('task_period'));
  for (const invalid of [{ section: 'query' },{ role: 'OWNER' },{ userId: 'staff' },{ date:'2026-02-29' },
    { section: 'team',userId },{ organizationId },{ limit: 41 },{ offset: -1 },{ op: 'save' }])
    assert.throws(() => domainInput(domain,invalid));
});
test('a page cannot switch employee, company, source or carry undeclared data', () => {
  const input = domainInput(domain,{ section: 'journey', limit: 1, date: '2026-12-20' });
  const value = { userId, organizationId, domain, section: input.section, date: input.date, fetchedAt: '2026-12-20T02:30:00.000Z',
    offset: 0, total: 2, items: [{ kind: 'job_done', counted: true, title: 'Kiểm tra' }], nextOffset: 1 };
  assert.deepEqual(domainResult(domain,value,identity,input),value);
  for (const change of [{ userId: organizationId },{ organizationId: userId },{ items: [{ lat: 1 }] },{ items: [{ title: { path:'secret' } }] },
    { section: 'plan' },{ items: [] },{ total:0 },{ date:'2026-12-19' },{ nextOffset: null }])
    assert.throws(() => domainResult(domain,{ ...value, ...change },identity,input));
  assert.throws(() => domainResult(domain,{ ...value, digest:'1'.repeat(64) },identity,input));
});

const query = { section:'task_period', fromDate:'2020-11-30', date:'2020-12-06' };
test('bounded staff periods are independent of today and the caller cannot nominate an employee', () => {
  const base = { ...query, offset:0, limit:20 };
  assert.deepEqual(domainInput(domain,query),base);
  assert.deepEqual(domainInput(domain,base),base);
  assert.equal(domainInput(domain,{ ...query,date:query.fromDate }).fromDate,query.fromDate);
  assert.equal(domainInput(domain,{ ...query,fromDate:'2024-02-29',date:'2024-03-01' }).limit,20);
  for (const change of [{fromDate:'2020-11-29'},{date:'2020-12-07'},{date:'2020-11-29'},
    {fromDate:null},{date:null},{date:'2020-12-05T00:00:00Z'},{fromDate:'2020-11-31'},
    {date:'9999-12-31',fromDate:'9999-12-30'},{userId},{userId:null},{userId:undefined},
    {section:'jobs'},{section:'report'},{user_id:userId},{offset:1.5},{limit:41},{organizationId}])
    assert.throws(() => domainInput(domain,{ ...query,...change }));
});

test('task_period binds both dates, evidence, pagination, identity and only the approved metrics', () => {
  const input = domainInput(domain,{ ...query,limit:2 });
  const asOf = '2020-12-05T17:00:00.000Z';
  const period = {from:input.fromDate,to:input.date,measured_to:input.date,as_of:asOf};
  const row = { userId,name:'Nguyễn An',jobs_total:2,jobs_done_ontime:1 };
  const row2 = { ...row,userId:'33333333-3333-4333-8333-333333333333',jobs_total:0,jobs_done_ontime:0 };
  const value = { userId, organizationId, domain, section:input.section, date:input.date, fetchedAt:asOf,
    offset:0,total:3,items:[row,row2],nextOffset:2,period,digest:'f'.repeat(64) };
  assert.deepEqual(domainResult(domain,value,identity,input),value);
  const empty = { ...value,total:0,items:[],nextOffset:null };
  assert.deepEqual(domainResult(domain,empty,identity,input),empty);
  const { digest, ...missing } = empty;
  assert.throws(() => domainResult(domain,missing,identity,input));
  for (const change of [{userId:organizationId},{organizationId:userId},{section:'report'},{nextOffset:null},
    {period:null},{period:{...period,salary:1}},{digest:'bad'},{digest:null},{token:1},{items:[row,row]},
    {items:[row2,row]},{items:[row]},{date:input.fromDate},{offset:2},{fetchedAt:'2020-12-05T16:59:59.999Z'},
    {period:{...period,as_of:'2020-12-05T16:59:59.999Z'},fetchedAt:'2020-12-05T16:59:59.999Z'}])
    assert.throws(() => domainResult(domain,{ ...value,...change },identity,input));
  for (const field of Object.keys(period))
    assert.throws(() => domainResult(domain,{ ...value,period:{...period,[field]:'2020-11-01'} },identity,input));
  for (const change of [{userId:null},{name:'A'.repeat(201)},{name:{}},{jobs_total:-1},{jobs_total:null},
    {jobs_done_ontime:'1'},{jobs_done_ontime:-1},{jobs_done_ontime:3},{overdue:1},{salary:0}])
    assert.throws(() => domainResult(domain,{ ...value,items:[{...row,...change},row2] },identity,input));
});
