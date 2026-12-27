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
  for (const section of tool.inputSchema.properties.section.enum)
    assert.equal(domainInput(domain,{ section }).section, section);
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
});
