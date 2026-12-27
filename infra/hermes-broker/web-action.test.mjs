import test from 'node:test';
import assert from 'node:assert/strict';
import { fullGrantBroker, FULL_GRANT_ACTION, FULL_GRANT_ORGANIZATION, fullGrantId } from './full-grant-broker.fixture.mjs';
import { createActionCatalog, previewFirst } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { ACTION_PAGE_CATALOGS, PRODUCTION_ACTIONS } from './action-page-catalogs.mjs';
import { WEB_PAGES } from './web-pages.mjs';
import { WEB_ACTIONS } from './web-action-contract.mjs';
import { fitsAuthorization } from './authorization-size.mjs';
import { webRequirements } from './web-access.mjs';
import { consentRequired } from './consent-guard.mjs';

const catalog = createActionCatalog([...PRODUCTION_ACTIONS, ...Object.values(ACTION_PAGE_CATALOGS).flat()]);
function fixture(t, opts = {}) {
  const calls = [];
  const service = {
    async prepareAction(_token, input) { calls.push(structuredClone(input)); return Object.freeze({}); },
    async finalizeAction() {
      const input = calls.at(-1);
      if (input.op.endsWith('.view')) return { organizationId: FULL_GRANT_ORGANIZATION, permission: input.op,
        items: input.op === 'templates.view' ? [] : input.op === 'settings.view'
          ? [{ stored: true, showExpiringContracts: true }] : [{ stored: false, soonDays: 30 }], ...opts.override };
      if (input.params.lookupField) return { kind: 'matches', items: [{ id: fullGrantId('b'), title: 'Tầng 1' }] };
      if (input.phase === 'preview') return { kind: 'preview', confirm: 'required', preview: { target: 'Kho phụ' },
        resolved: {}, basis: 'a'.repeat(64) };
      assert.equal(input.phase, 'apply');
      return { kind: 'applied', result: { id: fullGrantId('d') }, link: '/settings/categories/warehouses' };
    },
  };
  const { broker, token } = fullGrantBroker(t, undefined, { actions: createActionRuntime({ catalog, service }), ...opts });
  const call = async (name, params) => {
    const result = await broker.callTool(token, name, params);
    assert.equal(result.isError, false);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 65_536);
    return JSON.parse(result.content[0].text);
  };
  return { read: (page, search = '') => call('crm_action_list', { page, search }), list: page => call('crm_action_list', page ? { page } : {}), run: params => call('crm_action_run', params),
    tools: async () => (await broker.listTools(token)).tools.filter(tool => tool.name.startsWith('crm_action_')), calls };
}

test('web guide covers the permission pages, remains bounded, and preserves every live command', async t => {
  const f = fixture(t);
  const all = await f.list();
  assert.deepEqual(all.items.map(item => item.action).sort(), [...catalog.ids].sort());
  const index = await f.list('web');
  assert.equal(index.pages.length, WEB_PAGES.length);
  const covered = [];
  for (const entry of index.pages) {
    const result = await f.list(entry.page);
    assert.equal(result.features.length, entry.count);
    assert.equal(result.route, entry.route);
    covered.push(...result.actions.map(item => item.action));
  }
  for (const action of WEB_ACTIONS) {
    // Trang Khách hẹn đã gỡ khỏi web (22/12/2026): ba thao tác leads.* không còn trang để hướng dẫn, khoá tắt ở production từ 23/12/2026 (20261222225800_hermes_leads_disable_v1).
    assert.equal(covered.includes(action.id), !action.key.startsWith('leads.'), action.id);
    assert.ok(previewFirst(action) && consentRequired(action));
  }
  const bytes = Buffer.byteLength(JSON.stringify(await f.tools())) - 2;
  assert.ok(bytes <= 2_000, String(bytes));
  assert.deepEqual(f.calls, []);
});

test('read-only connections can browse the directory with no run/status and no phantom writer', async t => {
  const f = fixture(t, { withoutAction: FULL_GRANT_ACTION });
  assert.deepEqual((await f.tools()).map(t => t.name), ['crm_action_list']);
  assert.equal((await f.list('web')).pages.length, WEB_PAGES.length);
  assert.deepEqual((await f.list('web:customers')).actions, []);
  await assert.rejects(f.run({ action: 'web_warehouses.create', params: { name: 'Kho phụ' } }), { code: 'tool_not_available' });
  assert.deepEqual(f.calls, []);
});

test('missing delegated dependencies block each web action, independently of the host catalog', async t => {
  const f = fixture(t, { withoutRead: ['customers.view'], withoutAction: ['rooms.edit', 'assets.create', 'deposits.reschedule'] });
  const ids = (await f.list()).items.map(item => item.action);
  for (const id of ['web_customers.edit', 'web_customers.delete', 'web_rooms.delete', 'web_assets.move', 'web_assets.maintain',
    'web_deposits.edit']) assert.ok(!ids.includes(id), id);
  for (const { id, key } of WEB_ACTIONS) {
    const needs = webRequirements(id);
    const full = { read: [...needs.read], action: [key, ...needs.action] };
    assert.ok(catalog.granted(full, id), id);
    for (const group of ['read', 'action']) for (const remove of full[group]) {
      assert.ok(!catalog.granted({ ...full, [group]: full[group].filter(k => k !== remove) }, id), id + '/' + remove);
    }
  }
});

test('lookup stays read-only, normal changes require a separate authenticated confirmation', async t => {
  const f = fixture(t);
  const action = 'web_categories.edit';
  const params = { lookupField: 'id', search: 'Tầng 1' };
  const matches = await f.run({ action, params });
  assert.equal(matches.applied, false);
  assert.equal(matches.items[0].id, fullGrantId('b'));
  assert.equal(f.calls[0].phase, 'preview');
  await assert.rejects(f.run({ action, params: { ...params, name: 'Tầng 2' } }));
  await assert.rejects(f.run({ action, params: { ...params, lookupField: 'userId' } }));
  assert.equal(f.calls.length, 1);
  const create = { action: 'web_warehouses.create', params: { name: 'Kho phụ' } };
  const preview = await f.run(create);
  assert.equal(f.calls.at(-1).phase, 'preview');
  assert.match(preview.confirmToken, /^cf_/);
  const confirmed = await f.run({ ...create, confirmToken: preview.confirmToken, consentText: 'ok' });
  assert.equal(confirmed.applied, true);
  assert.equal(f.calls.at(-1).requestId, preview.requestId);
  assert.equal(f.calls.at(-1).basis, 'a'.repeat(64));
  assert.equal(f.calls.filter(call => call.phase === 'apply').length, 1);
});

test('permissions budget accounts for valid repeated building scopes only', () => {
  const scope = { buildingIds: Array.from({ length: 256 }, (_, i) => '10000000-0000-4000-8000-' + String(i).padStart(12, '0')), cashbookIds: [] };
  const scopesByPermission = Object.fromEntries(FULL_GRANT_ACTION.map(key => [key, scope]));
  assert.equal(fitsAuthorization({ scopesByPermission }), true);
  assert.equal(fitsAuthorization({ scopesByPermission, padding: 'x'.repeat(131_073) }), false);
  assert.equal(fitsAuthorization({ scopesByPermission: { ...scopesByPermission, other: { buildingIds: ['wrong'] } } }), false);
});

test('web page reads require a fresh matching grant and accept only a bounded result for this company', async t => {
  const f = fixture(t, { withoutAction: FULL_GRANT_ACTION });
  for (const page of ['templates', 'settings', 'sale_phong']) {
    const search = page === 'templates' ? 'Hợp đồng' : '';
    const result = await f.read('web:' + page, search);
    assert.equal(result.permission, page + '.view');
    assert.deepEqual(f.calls.at(-1), { op: result.permission, search });
  }
  const restricted = fixture(t, { withoutRead: ['templates.view'] });
  await assert.rejects(restricted.read('web:templates'));
  assert.deepEqual(restricted.calls, []);
  for (const override of [{ organizationId: fullGrantId('c') }, { extra: true }, { items: [{ hidden: true }] }]) {
    const other = fixture(t, { override });
    await assert.rejects(other.read('web:templates'), { code: 'backend_unavailable' });
  }
});

test('web money and deletion need a plain confirmation without changes or cancellation', async t => {
  for (const create of [
    { action: 'web_personal_finance.create', params: { walletId: fullGrantId('b'), type: 'EXPENSE', categoryName: 'Đi lại', amount: 100000, date: '2026-12-18' } },
    { action: 'web_auto_debt.delete', params: { id: fullGrantId('b') } },
  ]) {
    const f = fixture(t);
    const preview = await f.run(create);
    assert.match(preview.confirmToken, /^cf_/);
    for (const consentText of ['ok, số tiền 250000', 'hủy đi', 'ok, nhưng đổi ngày sang mai', 'ok, xóa thêm cái khác']) {
      const reply = await f.run({ ...create, confirmToken: preview.confirmToken, consentText });
      assert.equal(reply.reason, 'consent_unclear');
      assert.equal(f.calls.length, 1);
    }
    const confirmed = await f.run({ ...create, confirmToken: preview.confirmToken, consentText: 'đồng ý' });
    assert.equal(confirmed.applied, true);
    assert.equal(f.calls.at(-1).phase, 'apply');
  }
});
