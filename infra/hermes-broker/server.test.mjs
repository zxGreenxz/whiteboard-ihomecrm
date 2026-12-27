import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createHermesBackend } from './server.mjs';
import { createActionCatalog } from './action-catalog.mjs';
import { EXPENSE_ACTIONS } from './expense-actions-contract.mjs';
import { TASK_ACTIONS } from './task-actions-contract.mjs';
import { INVOICE_ACTIONS } from './invoice-actions-contract.mjs';
import { CONTRACT_ACTIONS } from './contract-action-contract.mjs';
import { LEARNING_ACTIONS, LEARNING_REVIEW_KEY } from './learning-action-contract.mjs';
import { formatLearningDigest } from './learning-digest.mjs';
import { SALE_ACTIONS } from './sale-action-contract.mjs';
import { SALE_RETIRED_OPERATIONS } from './sale-tool-contract.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { W2, W2_TOOL_NAMES } from './wave2-registry.mjs';
import { CACHED_READ_OPERATIONS, DOMAIN_FAMILIES, DOMAIN_READS, DOMAIN_SUMMARIES, FAST_READ_OPERATIONS, summarizeRows } from './domain-contract.mjs';

const HOST = 'broker.example:8443', ORIGIN = 'https://crm.example', NOW = 1_800_000_000_000;
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const I = { org: id(1), user: id(2), browser: id(3), assistantSession: id(4), assistant: id(5), connection: id(6), member: id(7), building: id(8), scope: id(9) };
const limits = () => ({ read: ['assistant.context.read'], action: [] });
const jwt = (sessionId, expiresAt = NOW + 3_600_000) => `header.${Buffer.from(JSON.stringify({ sub: I.user, role: 'authenticated', session_id: sessionId, exp: expiresAt / 1000 })).toString('base64url')}.signature`;
const browserJwt = jwt(I.browser), assistantJwt = jwt(I.assistantSession);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(done => setImmediate(done));
const metadata = value => Object.fromEntries(['id', 'assistantId', 'organizationId', 'userId', 'state', 'epoch', 'restrictions', 'scopeIds']
  .map(key => [key, structuredClone(value[key])]));
function fakeBackend() {
  const calls = [], sql = [], audits = [], releases = [], key = randomBytes(32), privateOperations = new Map(), providerOperations = {};
  const acceptedAssistantTokens = new Set([assistantJwt]);
  let joined, poolEnds = 0, prepareCount = 0, signInCount = 0, clock = NOW;
  const permissionVersion = () => joined?.membership.authorizationVersion ?? 1; // organizations.authorization_version
  const principal = { role: 'hermes_store_test', session_role: 'hermes_store_test', scoped: true, privileged_member: false,
    rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false };
  const pool = { async end() { poolEnds++; }, async connect() {
    let count = 0;
    return { async query(query) {
      sql.push(structuredClone(query));
      if (++count === 1) return { rows: [principal] };
      const operation = /^SELECT app_private\.hermes_store_(\w+)_v1\(\$1::jsonb\) AS result$/.exec(query.text)?.[1];
      assert(operation, 'fixed private store statement only'); assert.equal(query.queryMode, 'extended');
      const input = JSON.parse(query.values[0]); let result;
      if (operation === 'activate') {
        const connection = { id: I.connection, assistantId: I.assistant, organizationId: I.org, userId: I.user,
          state: 'active', epoch: 2, restrictions: limits(), scopeIds: [], tokenDigest: input.tokenDigest,
          credentialRef: input.credentialRef, expiresAt: input.tokenExpiresAt };
        joined = { status: 'active', connection, session: { credentialRef: input.credentialRef, revision: 1,
          envelope: input.sessionEnvelope, expiresAt: input.sessionExpiresAt,
          binding: { assistantId: I.assistant, organizationId: I.org, userId: I.user, sessionId: input.providerSessionId } },
        membership: { membershipId: I.member, authorizationVersion: 1, isSuperadmin: false }, policy: { version: 1, ...limits(), scopeIds: [] } };
        result = { ok: true, status: 'activated', connection: metadata(connection), credentialRef: input.credentialRef };
      } else if (operation === 'read_connection') {
        result = joined?.connection.state === 'active' && joined.connection.tokenDigest === input.tokenDigest ? joined : { status: 'unavailable' };
      } else if (operation === 'restrict_connection') {
        assert.equal(input.expectedEpoch, joined.connection.epoch); joined.connection.epoch++;
        joined.connection.restrictions = { read: input.read, action: input.action }; joined.connection.scopeIds = input.scopeIds;
        result = { ok: true, connection: metadata(joined.connection) };
      } else if (operation === 'revoke_connection') {
        assert.equal(input.expectedEpoch, joined.connection.epoch); joined.connection.epoch++; joined.connection.state = 'revoked';
        result = { ok: true, status: 'revoked' };
      } else if (operation === 'renew_connection') {
        assert.equal(input.expectedEpoch, joined.connection.epoch);
        assert.equal(input.expectedExpiresAt, joined.connection.expiresAt);
        assert.equal(input.expectedRevision, joined.session.revision);
        assert.equal(input.tokenDigest, joined.connection.tokenDigest);
        joined.connection.expiresAt = providerOperations.renewExpiry?.(input) ?? joined.connection.expiresAt + 1000;
        result = { ok: true, status: 'renewed', expiresAt: joined.connection.expiresAt };
      } else if (privateOperations.has(operation)) result = await privateOperations.get(operation)(input);
      else assert.fail('unexpected private operation');
      return { rows: [{ result: structuredClone(result) }] };
    }, release(destroy) { releases.push(destroy); } };
  } };
  const fetch = async (url, options) => {
    const endpoint = new URL(url); assert.equal(endpoint.origin, 'https://fixture.supabase.co');
    calls.push({ path: endpoint.pathname, options: { ...options } });
    assert.equal(options.redirect, 'error');
    assert(options.signal instanceof AbortSignal);
    const bearer = options.headers.authorization?.replace(/^Bearer /, '');
    const args = options.body ? JSON.parse(options.body) : undefined;
    if (endpoint.pathname === '/auth/v1/token') {
      if (endpoint.search === '?grant_type=refresh_token') {
        assert(providerOperations.refresh, 'refresh must be explicitly arranged by this test');
        return providerOperations.refresh(args, options);
      }
      assert.equal(endpoint.search, '?grant_type=password'); assert.equal(args.password, 'synthetic-password'); signInCount++;
      return Response.json({ token_type: 'bearer', access_token: assistantJwt, refresh_token: 'SYNTHETIC-REFRESH-SECRET', user: { id: I.user } });
    }
    // As the real Auth health path answers (measured 13/11/2026): 200 with a publishable key, 401 without one; it takes no bearer.
    if (endpoint.pathname === '/auth/v1/health') {
      assert.equal(bearer, undefined, 'the reachability probe never carries a bearer');
      return options.headers.apikey ? Response.json({ name: 'GoTrue' }) : Response.json({ message: 'No API key found in request' }, { status: 401 });
    }
    if (bearer !== browserJwt && !acceptedAssistantTokens.has(bearer)) return Response.json({ error: 'not authorized' }, { status: 401 });
    if (endpoint.pathname === '/auth/v1/user') return Response.json({ id: I.user });
    // B5d: the crm_auth_context directory (hermes_organization_name_v1, hermes_building_directory_v1) is optional too — absent ⇒ null, never a failed call.
    if (['/rest/v1/rpc/hermes_group_action_context_v1', '/rest/v1/rpc/hermes_work_memory_capabilities_v1', '/rest/v1/rpc/hermes_room_schedule_capabilities_v1', '/rest/v1/rpc/hermes_domain_capabilities_v1', '/rest/v1/rpc/hermes_domain_capabilities_v2', '/rest/v1/rpc/hermes_domain_capabilities_v3', '/rest/v1/rpc/hermes_room_pass_capabilities_v1', '/rest/v1/rpc/hermes_task_create_capabilities_v1', '/rest/v1/rpc/hermes_customer_create_capabilities_v1', '/rest/v1/rpc/hermes_action_capabilities_v1',
      '/rest/v1/rpc/hermes_sale_capabilities_v1', '/rest/v1/rpc/hermes_sale_policy_capabilities_v1', '/rest/v1/rpc/hermes_connection_options_v11', '/rest/v1/rpc/hermes_connection_context_v11', '/rest/v1/rpc/hermes_connection_options_v10', '/rest/v1/rpc/hermes_connection_context_v10', '/rest/v1/rpc/hermes_connection_options_v9', '/rest/v1/rpc/hermes_connection_context_v9', '/rest/v1/rpc/hermes_connection_options_v8', '/rest/v1/rpc/hermes_connection_context_v8',
      '/rest/v1/rpc/hermes_connection_options_v7', '/rest/v1/rpc/hermes_connection_context_v7', '/rest/v1/rpc/hermes_connection_options_v6', '/rest/v1/rpc/hermes_connection_context_v6', '/rest/v1/rpc/hermes_connection_options_v5', '/rest/v1/rpc/hermes_connection_context_v5', '/rest/v1/rpc/hermes_connection_options_v4', '/rest/v1/rpc/hermes_connection_context_v4', '/rest/v1/rpc/hermes_connection_options_v3', '/rest/v1/rpc/hermes_connection_context_v3', '/rest/v1/rpc/hermes_connection_options_v2', '/rest/v1/rpc/hermes_connection_context_v2',
      '/rest/v1/rpc/hermes_organization_name_v1', '/rest/v1/rpc/hermes_building_directory_v1',
      // R2c part 2 (c): the asker's own display name is optional the same way; Đợt 5: the company rules too.
      '/rest/v1/rpc/hermes_user_display_name_v1', '/rest/v1/rpc/hermes_company_rules_v1',
      // Đợt 2b: danh mục production có task.create ⇒ lớp thao tác chung đọc hermes_action_capabilities_v1 và lớp task đọc thẳng
      // capability theo dõi việc; vắng (PGRST202) ⇒ không cấp khoá, như mọi họ tuỳ chọn.
      '/rest/v1/rpc/hermes_action_capabilities_v1', '/rest/v1/rpc/hermes_task_follow_capabilities_v1'].includes(endpoint.pathname))
      return Response.json({ code: 'PGRST202', message: 'Synthetic optional RPC absent', details: null, hint: null }, { status: 404 });
    if (endpoint.pathname === '/rest/v1/rpc/get_authorization_context_v1') return Response.json({ organizationId: I.org,
      membershipId: I.member, authorizationVersion: permissionVersion(), isPlatformAdmin: false, isOffboarded: false, permissions: { 'rooms.view': true } });
    if (endpoint.pathname === '/rest/v1/rpc/get_my_organizations') return Response.json({ user_id: I.user, organizations: [{ id: I.org }] });
    if (endpoint.pathname === '/rest/v1/rpc/hermes_scope_buildings_v1') {
      assert.equal(args.p_organization_id, I.org); assert.equal(args.p_permission_key, 'rooms.view'); return Response.json([I.building]);
    }
    if (endpoint.pathname === '/rest/v1/rpc/hermes_room_scope_map_v1') {
      assert.equal(bearer, assistantJwt); assert.equal(args.p_organization_id, I.org);
      assert.deepEqual(Object.keys(args).sort(), ['p_organization_id', 'p_scope_ids', 'p_connection_id', 'p_token_digest',
        'p_expected_epoch', 'p_expected_policy_version', 'p_expected_membership_id', 'p_expected_authorization_version', 'p_expected_session_revision'].sort());
      assert.deepEqual(args.p_scope_ids, [I.scope]); assert.equal(args.p_connection_id, I.connection);
      assert.equal(args.p_token_digest, joined.connection.tokenDigest); assert.equal(args.p_expected_membership_id, I.member);
      assert.equal(args.p_expected_authorization_version, permissionVersion()); assert.equal(args.p_expected_session_revision, joined.session.revision);
      if (args.p_expected_policy_version !== joined.policy.version || args.p_expected_epoch !== joined.connection.epoch) {
        return Response.json({ code: 'PT409' }, { status: 409 });
      }
      return Response.json({ organizationId: I.org, complete: true,
        scopes: [{ id: I.scope, scopeType: 'BUILDING', buildingId: I.building, areaId: null, cashbookId: null }], areaBuildings: [],
        permissionBuildingIds: [I.building], binding: { connectionId: I.connection, epoch: joined.connection.epoch,
          policyVersion: joined.policy.version, membershipId: I.member, authorizationVersion: permissionVersion(), sessionRevision: joined.session.revision } });
    }
    if (endpoint.pathname === '/rest/v1/rpc/hermes_sale_listing_rooms_v1') {
      assert.equal(bearer, assistantJwt); assert.deepEqual(args, { p_organization_id: I.org });
      const rawRoom = (roomId, buildingId) => ({ id: roomId, building_id: buildingId, code: '101', name: '101', floor: 1, area: 20,
        rent_price: 3000000, deposit_amount: 3000000, status_public: 'free', sale_state: null, sale_today: '2026-10-12',
        avail_date: null, expected_ready_on: null, contact: 'PRIVATE-CONTACT', note: 'PRIVATE-NOTE' });
      return Response.json({ pages: 1, buildings: [{ id: I.building, name: 'House A', code: 'A', note: 'PRIVATE-BUILDING-NOTE' },
        { id: id(80), name: 'Outside scope', code: 'X' }], rooms: [rawRoom(id(10), I.building), rawRoom(id(81), id(80))] });
    }
    assert.equal(bearer, browserJwt, 'management/prepare RPC uses browser session');
    if (endpoint.pathname === '/rest/v1/rpc/hermes_prepare_connection_v1') {
      prepareCount++; return Response.json({ id: I.connection, assistantId: I.assistant, userId: I.user, organizationId: I.org,
        state: 'pending', epoch: 1, restrictions: limits(), scopeIds: [], intentSecret: 'a'.repeat(64), intentExpiresAt: NOW + 300_000 });
    }
    if (endpoint.pathname === '/rest/v1/rpc/hermes_my_connections_v1') {
      // Canonical SQL checks membership even when this owner has no connections.
      if (args.p_org !== I.org) return Response.json({ code: '42501' }, { status: 403 });
      return Response.json(joined ? [metadata(joined.connection)] : []);
    }
    if (endpoint.pathname === '/rest/v1/rpc/hermes_connection_context_v1') return Response.json({ ...metadata(joined.connection),
      membershipId: I.member, authorizationVersion: permissionVersion(), isSuperadmin: false, policyVersion: 1,
      companyCeilings: limits(), effective: structuredClone(joined.connection.restrictions) });
    assert.fail('unexpected public RPC');
  };
  const configuration = { supabase: { url: 'https://fixture.supabase.co', publishableKey: 'sb_publishable_fixture' },
    store: { pool, expectedRole: 'hermes_store_test' }, encryption: { activeKeyVersion: 'fixture', keys: new Map([['fixture', key]]) },
    http: { allowedHosts: [HOST], allowedOrigins: [ORIGIN] }, fetch, clock: () => clock, audit: async event => { audits.push(structuredClone(event)); } };
  return { configuration, calls, sql, audits, releases, key, principal, pool, privateOperations, providerOperations, acceptedAssistantTokens,
    read: () => ({ joined, poolEnds, prepareCount, signInCount, clock }),
    // Three minutes of session and of token lease left: a refresh is due and the lease is still above the minimum a
    // refresh may start under (refresh-window.mjs, 150 s; the lease was 120 s here before that minimum existed).
    nearSessionExpiry() { clock = NOW + 57 * 60000; joined.connection.expiresAt = clock + 180000; },
    advance(ms) { clock += ms; }, // the stored lease and session keep their instants: an outage of that length
    grantRooms() { // A trusted fixture models an already-granted connection; browser connect remains default-off.
      joined.connection.restrictions.read.push('rooms.view'); joined.connection.scopeIds = [I.scope];
      joined.policy.read.push('rooms.view'); joined.policy.scopeIds = [I.scope]; joined.policy.version++;
    } };
}

async function listening(t, configuration) {
  const backend = createHermesBackend(configuration);
  assert.equal(backend.server.listening, false);
  await new Promise(done => backend.server.listen(0, '127.0.0.1', done));
  t.after(() => backend.close());
  const address = `http://127.0.0.1:${backend.server.address().port}`;
  const send = (path, body, headers = {}) => new Promise((resolve, reject) => {
    const values = { host: HOST, origin: ORIGIN, authorization: `Bearer ${browserJwt}`, 'content-type': 'application/json', ...headers };
    for (const key of Object.keys(values)) if (values[key] === undefined) delete values[key];
    const request = httpRequest(address + path, { method: 'POST', headers: values }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk)); response.on('end', () => {
        const text = Buffer.concat(chunks).toString(); resolve({ status: response.statusCode, body: text ? JSON.parse(text) : undefined, text, headers: response.headers });
      }); response.on('error', reject);
    }); request.on('error', reject); request.end(JSON.stringify(body));
  });
  const browser = (operation, more = {}, headers) => send(`/api/hermes/connections/${operation}`, { organizationId: I.org, ...more }, headers);
  const connect = () => browser('connect', { email: 'synthetic@example.invalid', password: 'synthetic-password', restrictions: limits(), scopeIds: [] });
  const mcp = (token, method = 'tools/list', params, headers) => send('/mcp', { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
    { authorization: `Bearer ${token}`, ...headers });
  return { ...backend, address, send, browser, connect, mcp };
}

test('TG3b opt-in runtime: the fast plan (4 reads) and the cached admission (B2-2) both cut Auth/capability adapter requests >=70%; audit is followed only by the business RPC; flag off = legacy lane', async t => {
  const measured = { cached: [], fast: [] };
  assert.deepEqual([...FAST_READ_OPERATIONS], ['customers', 'contracts', 'invoices', 'receivables']);
  // B2-2 sample: cached domains this fixture can grant (v1 leads/tasks, v2 income_expenses); W2 keys need capabilities_v3, absent here.
  const CACHED_SAMPLE = ['leads', 'tasks', 'income_expenses'];
  assert.ok(CACHED_SAMPLE.every(operation => CACHED_READ_OPERATIONS.includes(operation)));
  const allowed = ['customers.view', 'contracts.view', 'invoices.view', 'leads.view', 'tasks.view', 'income_expenses.view'];
  for (const enabled of [false, true]) {
    const f = fakeBackend(), events = [], records = [], baseFetch = f.configuration.fetch;
    let missingRpc = false, denied = false;
    f.configuration.readFastPath = enabled; f.configuration.callLog = record => { records.push(record); };
    const capabilities = family => Response.json({ organizationId: I.org, userId: I.user,
      membershipId: I.member, authorizationVersion: 1, isSuperadmin: false, policyVersion: f.read().joined?.policy.version ?? 1,
      permissions: Object.fromEntries(DOMAIN_FAMILIES[family].capabilities.map(key => [key,
        { allowed: allowed.includes(key), companyEnabled: allowed.includes(key), buildingIds: allowed.includes(key) ? [I.building] : [] }])) });
    f.configuration.fetch = async (url, options) => {
      const path = new URL(url).pathname; events.push(path);
      if (path.endsWith('/hermes_domain_capabilities_v1')) return capabilities('v1');
      if (path.endsWith('/hermes_domain_capabilities_v2')) return capabilities('v2');
      if (/\/hermes_domain_read_(?:fast_v1|v1|v2|v3)$/.test(path)) {
        if (denied) return Response.json({ code: '42501', message: 'fixture denied', details: null, hint: null }, { status: 403 });
        if (missingRpc) return Response.json({ code: 'PGRST202', message: 'fixture missing function', details: null, hint: null }, { status: 404 });
        const args = JSON.parse(options.body), operation = args.p_domain, definition = DOMAIN_READS[operation], joined = f.read().joined;
        assert.equal(options.headers.authorization, `Bearer ${assistantJwt}`);
        // Each family keeps its own result envelope on every lane: v2 adds source and time, v3 adds time; list reads carry
        // `summary` (required since the R2a release window closed) — here the summary of the empty page.
        const result = { organizationId: I.org, domain: operation, items: [], nextCursor: null,
          ...(Object.hasOwn(DOMAIN_SUMMARIES, operation) ? { summary: summarizeRows(operation, []) } : {}),
          ...(definition.family === 'v2' ? { source: definition.source, fetchedAt: new Date(NOW).toISOString() } : {}),
          ...(definition.family === 'v3' ? { fetchedAt: new Date(NOW).toISOString() } : {}) };
        if (!path.endsWith('/hermes_domain_read_fast_v1')) {
          // Legacy and cached lanes send the same reviewed RPC the same seven keys, read from the live snapshot.
          assert.deepEqual(args.p_binding, { connectionId: I.connection, tokenDigest: joined.connection.tokenDigest, expectedEpoch: joined.connection.epoch,
            expectedPolicyVersion: joined.policy.version, expectedMembershipId: I.member, expectedAuthorizationVersion: 1, expectedSessionRevision: joined.session.revision }, operation);
          return Response.json(result);
        }
        assert.deepEqual(Object.keys(args.p_binding).sort(), ['connectionId', 'tokenDigest', 'expectedEpoch', 'expectedSessionRevision'].sort());
        assert.deepEqual(Object.keys(args.p_input).sort(), [...DOMAIN_FAMILIES[definition.family].inputKeys].sort(), `${operation}: the family input shape reaches the fast RPC`);
        return Response.json({ authority: { organizationId: I.org, userId: I.user, connectionId: I.connection,
          permission: definition.permission, buildingIds: [I.building], cashbookIds: [] }, result });
      }
      return baseFetch(url, options);
    };
    f.configuration.audit = async value => { f.audits.push(value); events.push(`audit:${value.outcome}`); };
    const backend = await listening(t, f.configuration), connected = await backend.connect();
    assert.equal(connected.status, 200); const token = connected.body.token;
    const joined = f.read().joined; joined.connection.restrictions.read.push(...allowed); joined.policy.read.push(...allowed);
    joined.connection.scopeIds = [I.scope]; joined.policy.scopeIds = [I.scope];
    events.length = 0;
    const authRequests = list => list.filter(path => path === '/auth/v1/user' || /capabilities|group_action_context|get_authorization_context|get_my_organizations|hermes_scope_buildings/.test(path)).length;
    // Cold catalog first on the cached lane, then the fast plan warm: both lanes share the one read catalog entry.
    const lane = async (operations, label) => {
      const start = events.length;
      for (const operation of operations) {
        const at = events.length;
        const response = await backend.mcp(token, 'tools/call', { name: `crm_read_${operation}`, arguments: {} });
        assert.equal(response.status, 200); assert.equal(response.body.error, undefined, JSON.stringify(response.body));
        assert.equal(response.body.result.isError, false, JSON.stringify(response.body));
        const expectedRpc = enabled && label === 'fast' ? 'hermes_domain_read_fast_v1' : DOMAIN_FAMILIES[DOMAIN_READS[operation].family].readRpc;
        const tail = events.slice(at), afterAudit = tail.slice(tail.indexOf('audit:prepared') + 1);
        assert.equal(tail.filter(path => path.includes('/hermes_domain_read_')).at(-1), `/rest/v1/rpc/${expectedRpc}`, `${operation}: ${enabled ? label : 'legacy'} lane`);
        if (enabled) assert.deepEqual(afterAudit, [`/rest/v1/rpc/${expectedRpc}`], `${operation}: audit followed only by the business RPC`);
        else assert.ok(afterAudit.includes('/auth/v1/user') && afterAudit.at(-1) === `/rest/v1/rpc/${expectedRpc}`, `${operation}: the legacy lane rebuilds authority after the audit`);
        const record = records.at(-1);
        assert.equal(record.tool, `crm_read_${operation}`); assert.equal(record.path, enabled ? label : 'normal', operation);
        assert.equal(record.checkMs === null, enabled, `${operation}: checkMs only on the legacy lane`);
      }
      return authRequests(events.slice(start));
    };
    measured.cached.push(await lane(CACHED_SAMPLE, 'cached'));
    const warm = events.length;
    measured.fast.push(await lane(FAST_READ_OPERATIONS, 'fast'));
    assert.equal(authRequests(events.slice(warm).filter(path => path !== '/auth/v1/user')), 0, 'warm reads never read CRM permissions again, on either lane');
    if (enabled) assert.equal(events.filter(path => path.endsWith('/hermes_domain_read_fast_v1')).length, FAST_READ_OPERATIONS.length);
    if (enabled) {
      // 22/12: danh mục đọc hết 5 phút thì xác minh lại phiên Auth, quyền CRM vẫn lấy từ bộ nhớ; SQL từ chối (42501) ⇒ lần dựng sau đọc quyền thật.
      const customers = async () => { const at = events.length, response = await backend.mcp(token, 'tools/call', { name: 'crm_read_customers', arguments: {} });
        return { isError: response.body.result.isError, auth: events.slice(at).filter(path => path === '/auth/v1/user').length, all: authRequests(events.slice(at)) }; };
      f.advance(300_000); assert.deepEqual(await customers(), { isError: false, auth: 1, all: 1 });
      denied = true; assert.equal((await customers()).isError, true); denied = false;
      f.advance(300_000); const reread = await customers();
      assert.equal(reread.isError, false); assert.equal(reread.auth, 1); assert.ok(reread.all > 3, `a refusal drops the remembered permissions of the read lane too (${reread.all})`);
      missingRpc = true;
      for (const operation of ['customers', 'leads']) {
        const start = events.length;
        const failed = await backend.mcp(token, 'tools/call', { name: `crm_read_${operation}`, arguments: {} });
        assert.equal(failed.status, 200); assert.equal(failed.body.result.isError, true);
        assert.deepEqual(JSON.parse(failed.body.result.content[0].text), { error: 'backend_unavailable' });
        assert.equal(events.slice(start).filter(path => path.includes('/hermes_domain_read_')).length, 1, `${operation}: missing SQL is not retried or silently routed to another reader`);
      }
    }
    await backend.close();
  }
  for (const label of ['cached', 'fast']) {
    const [legacy, candidate] = measured[label];
    assert(legacy > 0, label); assert(candidate <= legacy * 0.3, `${label}: ${JSON.stringify(measured[label])}`);
  }
  t.diagnostic(`Auth/capability requests, same cold+warm set per lane: cached (${CACHED_SAMPLE.length} reads) legacy=${measured.cached[0]}, candidate=${measured.cached[1]}; fast (${FAST_READ_OPERATIONS.length} reads, warm) legacy=${measured.fast[0]}, candidate=${measured.fast[1]}. HTTP adapters are real; server and SQL responses are fixture ports, not remote latency evidence.`);
});

test('construction does no I/O, requires explicit audit/config, exposes no private services and leaves caller pool/key ownership intact', async () => {
  const f = fakeBackend(), original = Buffer.from(f.key);
  for (const delta of [{ audit: undefined }, { supabase: { ...f.configuration.supabase, serviceRole: 'PRIVATE' } },
    { roomsEnabled: true }, { http: { ...f.configuration.http, allowedHosts: [] } },
    { store: { pool: f.pool, expectedRole: 'postgres' } }, { fetch: undefined }]) {
    assert.throws(() => createHermesBackend({ ...f.configuration, ...delta }), error => error.message === 'invalid_backend_config' && error.cause === undefined);
  }
  const backend = createHermesBackend(f.configuration);
  assert.deepEqual(Object.keys(backend), ['server', 'close', 'resolveConnection', 'renewConnection', 'beginConnectionMaintenance', 'beginExternalConnectionMaintenance', 'beginExternalConnectionRecovery', 'startWorkMemoryRetention', 'workMemoryRetentionStatus']); assert.equal(backend.server.listening, false);
  assert.equal(f.calls.length, 0); assert.equal(f.sql.length, 0); assert.equal(f.audits.length, 0);
  assert.equal(backend.server.requestTimeout, 15000); assert.equal(backend.server.headersTimeout, 10000); assert.equal(backend.server.maxHeadersCount, 32);
  const first = backend.close(); assert.equal(backend.close(), first); await first;
  assert.equal(f.read().poolEnds, 0); assert.deepEqual(f.key, original);
});

test('host-owned retention uses only its fixed executor and backend close waits actual SQL drain', async () => {
  const f = fakeBackend(), entered = deferred(), held = deferred(); let calls = 0;
  f.privateOperations.set('prune_work_memories', async input => { calls++; assert.deepEqual(input, { limit: 500 }); entered.resolve(); await held.promise; return { pruned: 0 }; });
  const backend = createHermesBackend(f.configuration);
  backend.startWorkMemoryRetention(); backend.startWorkMemoryRetention(); await entered.promise;
  assert.equal(calls, 1); assert.equal(backend.workMemoryRetentionStatus().state, 'running');
  let closed = false; const close = backend.close().then(() => { closed = true; }); await tick(); assert.equal(closed, false);
  held.resolve(); await close; assert.equal(backend.workMemoryRetentionStatus().state, 'closed');
  assert.equal(f.calls.length, 0); assert.equal(calls, 1); assert.equal(f.read().poolEnds, 0);
});

test('trusted host resolves live owner without exposing credentials, permissions or a public identity route', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  const created = await http.connect(), token = created.body.token;
  const options = { signal: new AbortController().signal };
  const owner = await http.resolveConnection(token, options);
  assert.deepEqual(owner, { connectionId: I.connection, assistantId: I.assistant, userId: I.user,
    organizationId: I.org, expiresAt: f.read().joined.connection.expiresAt });
  assert(Object.isFrozen(owner));
  await assert.rejects(http.resolveConnection(token), { code: 'invalid_request' });
  await assert.rejects(http.resolveConnection(browserJwt, options), { code: 'unauthorized' });
  assert.equal((await http.send('/api/hermes/connections/resolve', {})).status, 404);
  const list = await http.mcp(token);
  assert(!list.body.result.tools.some(tool => /resolve|renew/i.test(tool.name)));
  f.read().joined.connection.state = 'revoked';
  await assert.rejects(http.resolveConnection(token, options), { code: 'unauthorized' });
  await http.close();
  await assert.rejects(http.resolveConnection(token, options), { code: 'backend_unavailable' });
});

test('trusted identity reads share bounded admission and close cancels late output', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  const token = (await http.connect()).body.token, started = deferred(), held = deferred();
  const originalConnect = f.pool.connect;
  f.pool.connect = async () => {
    started.resolve(); await held.promise; return originalConnect.call(f.pool);
  };
  const reads = Array.from({ length: 16 }, () => http.resolveConnection(token, { signal: new AbortController().signal }));
  // Attach rejection handlers before close; no late promise rejection is hidden.
  const results = Promise.allSettled(reads);
  await started.promise;
  await assert.rejects(http.resolveConnection(token, { signal: new AbortController().signal }), { code: 'busy' });
  assert.equal((await http.browser('list')).status, 429);
  const closed = http.close(); held.resolve(); await closed;
  const values = await results;
  assert(values.every(value => value.status === 'rejected'));
  assert.equal(f.read().poolEnds, 0);
});

test('trusted resolver retains startup ownership and admission after transport abort until actual pool work drains', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), token = (await http.connect()).body.token;
  const entered = deferred(), held = deferred(), original = f.pool.connect, controller = new AbortController();
  f.pool.connect = async () => { entered.resolve(); await held.promise; return original.call(f.pool); };
  let settled = 0;
  const reads = Array.from({ length: 16 }, () => http.resolveConnection(token, { signal: controller.signal }).then(
    () => { settled++; }, () => { settled++; }));
  try {
    await entered.promise; controller.abort(); await tick();
    assert.equal(settled, 0, 'a public adapter abort must not release startup ownership');
    await assert.rejects(http.resolveConnection(token, { signal: new AbortController().signal }), { code: 'busy' });
  } finally { held.resolve(); await Promise.all(reads); await http.close(); }
  assert.equal(settled, 16); assert.equal(f.read().poolEnds, 0);
});

test('real composed constructors serve connect, durable MCP authority and management over HTTP using one encrypted backend core', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  const created = await http.connect(); assert.equal(created.status, 200); const token = created.body.token;
  assert.match(token, /^hc_[A-Za-z0-9_-]{43}$/); assert.equal(f.read().signInCount, 1); assert.equal(f.read().prepareCount, 1);
  assert.equal((await http.browser('list')).body.connections[0].id, I.connection);
  assert.equal((await http.browser('context', { connectionId: I.connection })).body.context.membershipId, I.member);
  const listed = await http.mcp(token); assert.equal(listed.status, 200); assert.deepEqual(listed.body.result.tools.map(tool => tool.name), ['crm_auth_context']);
  const called = await http.mcp(token, 'tools/call', { name: 'crm_auth_context', arguments: {} });
  assert.equal(called.body.result.isError, false);
  const identity = JSON.parse(called.body.result.content[0].text); assert.equal(identity.userId, I.user); assert.equal(identity.organizationId, I.org);
  assert.deepEqual(identity.permissions, limits());
  // B5d: the directory SQL is absent in this fixture ⇒ the company name degrades to null (not an error); this connection
  // holds no building scope at all, so its building list is [] without any directory read.
  assert.deepEqual([identity.organizationName, identity.userName, identity.buildings, identity.companyRules], [null, null, [], null]);
  assert(f.calls.some(call => call.path === '/rest/v1/rpc/hermes_user_display_name_v1' && call.options.headers.authorization === `Bearer ${assistantJwt}`),
    'R2c part 2 (c): the display name is read with the assistant JWT of the asker');
  assert(f.calls.some(call => call.path === '/rest/v1/rpc/hermes_company_rules_v1' && call.options.headers.authorization === `Bearer ${assistantJwt}`),
    'Đợt 5: the company rules are read with the assistant JWT of the asker');
  assert(f.calls.some(call => call.path === '/rest/v1/rpc/hermes_organization_name_v1' && call.options.headers.authorization === `Bearer ${assistantJwt}`), 'directory read with the assistant JWT');
  const forbidden = await http.mcp(token, 'tools/call', { name: 'phong_trong', arguments: {} }); assert.equal(forbidden.body.result.isError, true);
  assert(!f.calls.some(call => call.path.includes('copilot_available_rooms') || call.path.includes('hermes_room_scope_map')));
  const restricted = await http.browser('restrict', { connectionId: I.connection, expectedEpoch: 2, restrictions: { read: [], action: [] }, scopeIds: [] });
  assert.equal(restricted.status, 200); assert.deepEqual((await http.mcp(token)).body.result.tools, []);
  assert.equal((await http.browser('revoke', { connectionId: I.connection, expectedEpoch: 3 })).status, 200);
  assert.equal((await http.mcp(token)).status, 401);
  assert(f.audits.length > 0); const serialized = JSON.stringify(f.sql) + JSON.stringify(f.audits) + created.text + called.text;
  for (const secret of [browserJwt, assistantJwt, 'SYNTHETIC-REFRESH-SECRET', 'synthetic-password']) assert(!serialized.includes(secret));
  assert.equal(f.read().joined.session.binding.sessionId, I.assistantSession);
  assert.equal(f.read().joined.session.envelope.algorithm, 'A256GCM'); assert(f.releases.every(value => value === false));
});

test('trusted host renewal uses composed authority/store, is absent from public routes, and stops after revoke/close', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  const created = await http.connect(), token = created.body.token, before = f.read().joined.connection.expiresAt;
  const result = await http.renewConnection(token, { signal: new AbortController().signal });
  assert.deepEqual(result, { ok: true, status: 'renewed', connectionId: I.connection, expiresAt: before + 1000, reconciled: false });
  assert.equal((await http.mcp(token)).status, 200);
  assert.equal((await http.browser('renew')).status, 404);
  assert.equal((await http.send('/internal/hermes/connection/renew', {}, { authorization: `Bearer ${token}` })).status, 404);
  assert(!JSON.stringify(result).includes(token));
  await assert.rejects(http.renewConnection(browserJwt, { signal: new AbortController().signal }), value => value.code === 'invalid_request');
  assert.equal((await http.browser('revoke', { connectionId: I.connection, expectedEpoch: 2 })).status, 200);
  await assert.rejects(http.renewConnection(token, { signal: new AbortController().signal }), value => value.code === 'unauthorized');
  await http.close();
  await assert.rejects(http.renewConnection(token, { signal: new AbortController().signal }), value => value.code === 'backend_closed');
  assert.equal(f.sql.filter(query => query.text?.includes('hermes_store_renew_connection_v1')).length, 1);
});

test('shared outer transport gate fences exact host ports, origins, encoding and auth namespaces on both endpoint families', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  for (const path of ['/mcp', '/api/hermes/connections/list', '/api/hermes/zalo/list', '/unknown']) {
    for (const headers of [{ host: 'broker.example' }, { host: 'broker.example:443' }, { host: 'evil.example', 'x-forwarded-host': HOST }, { origin: 'https://evil.example' }]) {
      const response = await http.send(path, {}, headers); assert.equal(response.status, 403);
      assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.headers['x-content-type-options'], 'nosniff');
    }
    assert.equal((await http.send(path, {}, { 'content-encoding': 'gzip' })).status, 415);
  }
  assert.equal(f.calls.length, 0); assert.equal(f.sql.length, 0);
  const created = await http.connect(), token = created.body.token;
  assert.equal((await http.mcp(browserJwt)).status, 401);
  assert.equal((await http.browser('list', {}, { authorization: `Bearer ${token}` })).status, 401);
  assert.equal((await http.browser('connect', { email: 'synthetic@example.invalid', password: 'synthetic-password', restrictions: limits(), scopeIds: [] }, { origin: undefined })).status, 403);
  assert.equal((await http.mcp(token, 'tools/list', undefined, { origin: undefined })).status, 200);
  assert.equal((await http.send('/mcp?token=synthetic', {})).status, 404);
  assert.equal(f.read().signInCount, 1);
});

test('duplicate Host/Authorization cannot be normalized into either transport before the outer gate', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  for (const path of ['/mcp', '/api/hermes/connections/list']) {
    const response = await new Promise((resolve, reject) => {
      const request = httpRequest(http.address + path, { method: 'POST', headers: ['Host', HOST, 'Origin', ORIGIN,
        'Authorization', `Bearer ${browserJwt}`, 'Authorization', 'Bearer attacker.jwt.token', 'Content-Type', 'application/json'] }, res => {
        const parts = []; res.on('data', part => parts.push(part)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString()) }));
      }); request.on('error', reject); request.end('{}');
    });
    assert.equal(response.status, 400); assert.equal(response.body.error, 'duplicate_header');
  }
  assert.equal(f.calls.length, 0); assert.equal(f.sql.length, 0);
});

test('private pool principal failure prevents SQL activation and returned HTTP error never exposes backend details', async t => {
  const f = fakeBackend(); f.principal.session_role = 'postgres';
  const http = await listening(t, f.configuration), response = await http.connect();
  assert.equal(response.status, 503); assert.equal(response.body.error, 'activation_outcome_unknown');
  assert.equal(f.sql.length, 1); assert.equal(f.read().joined, undefined); assert.deepEqual(f.releases, [true]);
  for (const secret of ['postgres', 'SELECT', browserJwt, assistantJwt, 'SYNTHETIC-REFRESH-SECRET']) assert(!response.text.includes(secret));
});

test('closing during browser sign-in aborts that pipeline, dispatches no later prepare/activation and does not end the caller pool', async t => {
  const f = fakeBackend(), wait = deferred(), entered = deferred(); const original = f.configuration.fetch;
  let signal;
  f.configuration.fetch = async (url, options) => {
    if (new URL(url).pathname === '/auth/v1/token') { signal = options.signal; entered.resolve(); return wait.promise; }
    return original(url, options);
  };
  const http = await listening(t, f.configuration), response = http.connect().catch(error => ({ error }));
  await entered.promise; await http.close(); assert(signal.aborted);
  assert((await response).error); wait.resolve(Response.json({ token_type: 'bearer', access_token: assistantJwt, refresh_token: 'synthetic', user: { id: I.user } }));
  await tick(); assert.equal(f.read().prepareCount, 0); assert.equal(f.sql.length, 0); assert.equal(f.read().poolEnds, 0);
});

test('closing MCP stops delivery but waits for bounded broker work rather than claiming caller cancellation', async t => {
  const f = fakeBackend(), entered = deferred(), wait = deferred();
  f.configuration.audit = async event => { f.audits.push(event); entered.resolve(); await wait.promise; };
  const http = await listening(t, f.configuration), created = await http.connect();
  const response = http.mcp(created.body.token).catch(error => ({ error })); await entered.promise;
  let closed = false; const closing = http.close().then(() => { closed = true; });
  await tick(); assert.equal(closed, false); wait.resolve(); await closing;
  assert((await response).error); assert.equal(f.read().poolEnds, 0);
});

test('composed room tool uses the encrypted assistant JWT, initial scope/data RPCs and awaited audit', async t => {
  const f = fakeBackend(), order = []; const original = f.configuration.fetch;
  f.configuration.fetch = async (url, options) => { order.push(new URL(url).pathname.split('/').at(-1)); return original(url, options); };
  f.configuration.audit = async event => { f.audits.push(event); order.push(`audit:${event.outcome}`); };
  const http = await listening(t, f.configuration), created = await http.connect(), token = created.body.token;
  assert.equal((await http.mcp(token, 'tools/call', { name: 'crm_available_rooms', arguments: {} })).body.result.isError, true);
  f.grantRooms();
  // Hai tool meta đợt 2 hiện khi sổ có báo cáo dùng khoá rooms.view (khoá đợt 1 đã bật, vd. Gói D rooms/room_detail).
  assert.deepEqual((await http.mcp(token)).body.result.tools.map(tool => tool.name),
    ['crm_auth_context', 'crm_available_rooms', ...(W2.permissions.includes('rooms.view') ? W2_TOOL_NAMES : [])]);
  order.length = 0;
  const response = await http.mcp(token, 'tools/call', { name: 'crm_available_rooms', arguments: { buildingName: 'House', limit: 100 } });
  assert.equal(response.body.result.isError, false);
  const data = JSON.parse(response.body.result.content[0].text);
  assert.equal(data.rooms.length, 1); assert.equal(data.rooms[0].building.id, I.building); assert.equal(data.rooms[0].availability.label, 'Trống sẵn');
  assert.equal(data.totalInSnapshot, 1); assert.equal(data.nextOffset, null); assert.equal(data.completeness, 'complete');
  assert.equal(order.filter(value => value === 'hermes_room_scope_map_v1').length, 1);
  assert(order.indexOf('hermes_sale_listing_rooms_v1') < order.indexOf('audit:prepared'));
  assert.equal(order.at(-1), 'audit:prepared');
  const exposed = response.text + JSON.stringify(f.audits);
  for (const secret of [token, browserJwt, assistantJwt, 'SYNTHETIC-REFRESH-SECRET', 'PRIVATE-CONTACT', 'PRIVATE-NOTE', 'PRIVATE-BUILDING-NOTE', 'Outside scope']) assert(!exposed.includes(secret));
  const invalid = await http.mcp(token, 'tools/call', { name: 'crm_available_rooms', arguments: { organizationId: id(99) } });
  assert.equal(JSON.parse(invalid.body.result.content[0].text).error, 'invalid_request');
  assert.equal(f.calls.filter(call => call.path.endsWith('hermes_sale_listing_rooms_v1')).length, 1);
});

test('roomRead=page: the direct room tool reads one bound page RPC (no scope map, no whole-page RPC), never falls back, and an unknown flag is refused', async t => {
  const f = fakeBackend(), order = [], original = f.configuration.fetch;
  assert.throws(() => createHermesBackend({ ...f.configuration, roomRead: 'other' }), { message: 'invalid_backend_config' });
  assert.throws(() => createHermesBackend({ ...f.configuration, roomRead: true }), { message: 'invalid_backend_config' });
  f.configuration.roomRead = 'page';
  let missing = false;
  f.configuration.fetch = async (url, options) => {
    const path = new URL(url).pathname; order.push(path.split('/').at(-1));
    if (path === '/rest/v1/rpc/hermes_available_rooms_page_v1') {
      if (missing) return Response.json({ code: 'PGRST202', message: 'fixture missing function', details: null, hint: null }, { status: 404 });
      assert.equal(options.headers.authorization, `Bearer ${assistantJwt}`);
      const args = JSON.parse(options.body), joined = f.read().joined;
      assert.deepEqual(Object.keys(args).sort(), ['p_binding', 'p_building_ids', 'p_building_name', 'p_limit', 'p_offset', 'p_organization_id', 'p_statuses'].sort());
      assert.deepEqual(args.p_binding, { connectionId: I.connection, tokenDigest: joined.connection.tokenDigest, expectedEpoch: joined.connection.epoch, expectedSessionRevision: joined.session.revision });
      assert.deepEqual([args.p_organization_id, args.p_building_ids, args.p_building_name, args.p_statuses, args.p_limit, args.p_offset], [I.org, null, 'House', null, 100, 0]);
      return Response.json({ authority: { organizationId: I.org, userId: I.user, connectionId: I.connection, permission: 'rooms.view', buildingIds: [I.building], cashbookIds: [] },
        result: { publishedPages: 1, totalCount: 1, offset: 0, limit: 100, nextOffset: null, salePolicies: ['Chính sách thử'],
          rooms: [{ id: id(10), building_id: I.building, floor: 1, name: '101', code: '101', area: 20, rent_price: 3000000, deposit_amount: 3000000, amenities: ['Máy lạnh'],
            description: null, sale_note: null, room_type: null, status_public: 'free', sale_state: 'READY', avail_date: null, sale_today: '2026-10-12', expected_ready_on: null,
            pass_contact_name: null, pass_contact_phone: null, pass_sale_policy: null, pass_price: null, pass_avail_date: null, pass_contact_manager: false }],
          buildings: [{ id: I.building, name: 'House A', code: 'A', address: 'Đường Thử', public_contact_name: null, public_contact_phone: null, page_contact_name: 'Hotline thử', page_contact_phone: '0900000001' }] } });
    }
    return original(url, options);
  };
  f.configuration.audit = async event => { f.audits.push(event); order.push(`audit:${event.outcome}`); };
  const http = await listening(t, f.configuration), created = await http.connect(), token = created.body.token;
  f.grantRooms(); order.length = 0;
  const response = await http.mcp(token, 'tools/call', { name: 'crm_available_rooms', arguments: { buildingName: 'House', limit: 100 } });
  assert.equal(response.body.result.isError, false, response.text);
  const data = JSON.parse(response.body.result.content[0].text);
  assert.deepEqual([data.source, data.rooms.length, data.rooms[0].building.id, data.rooms[0].availability.label, data.rooms[0].amenities, data.totalInSnapshot, data.nextOffset, data.completeness, data.salePolicies],
    ['hermes_available_rooms_page_v1', 1, I.building, 'Trống sẵn', 'Máy lạnh', 1, null, 'complete', ['Chính sách thử']]);
  assert.equal(order.filter(value => value === 'hermes_available_rooms_page_v1').length, 1);
  assert(!order.includes('hermes_room_scope_map_v1')); assert(!order.includes('hermes_sale_listing_rooms_v1'));
  assert(order.indexOf('hermes_available_rooms_page_v1') < order.indexOf('audit:prepared')); assert.equal(order.at(-1), 'audit:prepared');
  const exposed = response.text + JSON.stringify(f.audits);
  for (const secret of [token, browserJwt, assistantJwt, 'SYNTHETIC-REFRESH-SECRET']) assert(!exposed.includes(secret));
  // Missing candidate SQL: backend_unavailable, never a silent fallback to the legacy whole-page read.
  missing = true; order.length = 0;
  const failed = await http.mcp(token, 'tools/call', { name: 'crm_available_rooms', arguments: {} });
  assert.equal(failed.body.result.isError, true); assert.deepEqual(JSON.parse(failed.body.result.content[0].text), { error: 'backend_unavailable' });
  assert.equal(order.filter(value => value === 'hermes_available_rooms_page_v1').length, 1);
  assert(!order.includes('hermes_room_scope_map_v1')); assert(!order.includes('hermes_sale_listing_rooms_v1'));
});

test('server auth chain consults customer/action/sale capability RPCs; absent RPCs keep their action tools closed', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), created = await http.connect(), token = created.body.token;
  f.grantRooms();
  const listed = (await http.mcp(token)).body.result.tools.map(tool => tool.name);
  // Đợt 2 Thu chi: phiếu chi đi danh mục thao tác chung (hermes_action_capabilities_v1); họ crm_expense_* cũ đã gỡ, không còn hỏi
  // hermes_expense_capabilities_v1.
  for (const path of ['hermes_customer_create_capabilities_v1', 'hermes_action_capabilities_v1', 'hermes_sale_capabilities_v1', 'hermes_sale_policy_capabilities_v1'])
    assert(f.calls.some(call => call.path === `/rest/v1/rpc/${path}` && call.options.headers.authorization === `Bearer ${assistantJwt}`), path);
  assert(!listed.some(name => /^crm_(customer|lead|expense|action|sale)_/.test(name)));
  assert(!f.calls.some(call => call.path === '/rest/v1/rpc/hermes_expense_capabilities_v1'), 'họ phiếu chi cũ đã gỡ');
  for (const name of ['crm_customer_create', 'crm_lead_status', 'crm_expense_create', 'crm_expense_input_options', 'crm_action_run',
    'crm_sale_action', 'crm_sale_room_patch', 'crm_sale_room_lock', 'crm_sale_reservation_create', 'crm_sale_bulk_patch', 'crm_sale_policy_save']) {
    const response = await http.mcp(token, 'tools/call', { name, arguments: {} });
    assert.equal(JSON.parse(response.body.result.content[0].text).error, 'tool_not_available', name);
  }
  assert(!f.calls.some(call => /hermes_(customer_create_action|expense_action|expense_write|sale_actions|sale_policy_actions)_v1$/.test(call.path)), 'no action RPC without capability');
});

test('configured server admits larger expense creation envelopes only, without granting the money actions', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), token = (await http.connect()).body.token;
  const items = Array.from({ length: 30 }, (_, i) => ({
    buildingName: 'Tòa thử', roomName: String(i + 1), amount: 10000, content: 'ệ'.repeat(180),
  }));
  const params = JSON.stringify({ items });
  assert.ok(Buffer.byteLength(params) > 16_384 && Buffer.byteLength(params) < 65_536);
  const run = (name, action, supplied = params) => http.mcp(token, 'tools/call', { name, arguments: { action, params: supplied } });
  for (const action of ['expense.create', 'expense.statement_create']) {
    const accepted = await run('crm_action_run', action);
    assert.equal(accepted.status, 200);
    assert.equal(JSON.parse(accepted.body.result.content[0].text).error, 'tool_not_available');
  }
  for (const [name, action] of [['crm_action_run', 'expense.note'], ['crm_auth_context', 'expense.create']]) {
    const rejected = await run(name, action);
    assert.equal(rejected.status, 413);
    assert.deepEqual(rejected.body, { error: 'body_too_large' });
  }
  assert.equal((await run('crm_action_run', 'expense.create', 'ệ'.repeat(22_000))).status, 413);
});

test('actionPages: host opt-in per page on top of the production Thu chi catalog; absent RPC keeps crm_action_* hidden', async t => {
  const f = fakeBackend();
  for (const actionPages of ['contract', ['nope'], ['contract', 'contract'], [1], {}])
    assert.throws(() => createHermesBackend({ ...f.configuration, actionPages }), error => error.message === 'invalid_backend_config', JSON.stringify(actionPages));
  // Danh mục production đã có thao tác Thu chi (expense.*, gộp #271) nên cấu hình mặc định cũng hỏi capabilities của thao tác;
  // không có actionPages thì không nạp thao tác Hợp đồng và không bao giờ gọi RPC trang Hợp đồng.
  const off = fakeBackend(), plain = await listening(t, off.configuration), offToken = (await plain.connect()).body.token;
  off.grantRooms();
  assert(!(await plain.mcp(offToken)).body.result.tools.some(tool => tool.name.startsWith('crm_action_')));
  assert(off.calls.some(call => call.path === '/rest/v1/rpc/hermes_action_capabilities_v1'), 'danh mục Thu chi mặc định hỏi capabilities của thao tác');
  assert(!off.calls.some(call => call.path.endsWith('/hermes_contract_action_v1')));
  const on = fakeBackend(), http = await listening(t, { ...on.configuration, actionPages: ['contract'] }), token = (await http.connect()).body.token;
  on.grantRooms();
  const listed = (await http.mcp(token)).body.result.tools.map(tool => tool.name);
  assert(on.calls.some(call => call.path === '/rest/v1/rpc/hermes_action_capabilities_v1' && call.options.headers.authorization === `Bearer ${assistantJwt}`));
  assert(!listed.some(name => name.startsWith('crm_action_')), 'RPC vắng ⇒ không khoá nào ⇒ họ thao tác ẩn');
  assert(!on.calls.some(call => call.path.endsWith('/hermes_contract_action_v1')));
});

// Chat thật 31/10 (hồ sơ owner, production): crm_action_list page=contract trả 8 thao tác, contract.room_lock / room_unlock nằm ở
// notPermitted (forbidden); crm_sale_action list có room_release nhưng không có room_lock. Tái hiện bằng đúng chuỗi ghép của server.mjs
// (lớp thao tác MƯỢN sale_phong.lock_room, lớp Sale cấp) với câu trả lời capability như production: registry bật, chính sách công ty
// trung tính, kết nối inherit_crm giữ khoá — nhưng quyền CRM của tài khoản chủ (vai "Chủ công ty") THIẾU sale_phong.lock_room, nên
// hermes_sale_capabilities_v1 trả { allowed: false, companyEnabled: true }. Có quyền CRM ⇒ hai thao tác hiện, tám thao tác kia y nguyên.
// Từ 05/11 crm_sale_action không còn room_lock / room_release / reservation_* ở mọi ca (rời cầu Sale): giữ phòng chỉ còn contract.room_lock;
// gọi thẳng qua HTTP nhận action_rejected + lý do + câu tĩnh, không RPC ghi nào.
test('Hợp đồng: khoá tạm phòng mượn sale_phong.lock_room của lớp Sale — thiếu quyền CRM ⇒ forbidden, có quyền ⇒ hiện, kết nối không giữ khoá ⇒ ẩn', async t => {
  const catalog = createActionCatalog([...EXPENSE_ACTIONS, ...TASK_ACTIONS, ...INVOICE_ACTIONS, ...CONTRACT_ACTIONS]);
  const CONTRACT_KEYS = ['contracts.create', 'contracts.edit', 'contracts.renew', 'contracts.terminate'];
  const TC_KEYS = catalog.keys.filter(key => key.startsWith('income_expenses.'));
  const f = fakeBackend(), baseFetch = f.configuration.fetch;
  // Quyền CRM của tài khoản chủ: có contracts.*, income_expenses.*, deposits.*, rooms.edit, sale_phong.manage_images; sale_phong.lock_room
  // tuỳ ca. Trần công ty (companyEnabled) theo chính sách công ty của fixture (joined.policy.action), như SQL: registry ∩ chính sách.
  const state = { crmLock: false };
  const crm = key => key === 'sale_phong.lock_room' ? state.crmLock : SALE_ACTIONS.includes(key) || CONTRACT_KEYS.includes(key) || TC_KEYS.includes(key);
  const capability = key => {
    const on = f.read().joined?.policy.action.includes(key) === true, allowed = on && crm(key);
    return { allowed, companyEnabled: on, buildingIds: allowed ? [I.building] : [] };
  };
  const member = () => ({ organizationId: I.org, userId: I.user, membershipId: I.member,
    authorizationVersion: f.read().joined?.membership.authorizationVersion ?? 1, isSuperadmin: false, policyVersion: 1 });
  f.configuration.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    // SQL trả mọi khoá có dòng chính sách, kể cả sale_phong.lock_room của contract.room_lock; lớp thao tác bỏ qua khoá mượn.
    if (path === '/rest/v1/rpc/hermes_action_capabilities_v1') return Response.json({ ...member(),
      permissions: Object.fromEntries(catalog.keys.map(key => [key, capability(key)])), actions: Object.fromEntries(catalog.ids.map(action => [action, {}])) });
    if (path === '/rest/v1/rpc/hermes_sale_capabilities_v1') return Response.json({ ...member(),
      permissions: Object.fromEntries(SALE_ACTIONS.map(key => [key, capability(key)])) });
    return baseFetch(url, options);
  };
  const http = await listening(t, { ...f.configuration, actionPages: ['contract'] }), token = (await http.connect()).body.token;
  // inherit_crm: khoá kết nối = mọi khoá registry đang bật; chính sách công ty trung tính (0 dòng hermes_org_policies) = cùng tập.
  const joined = f.read().joined;
  const project = keys => { joined.connection.restrictions.action = [...keys]; joined.policy.action = [...keys]; };
  const beforeTc = [...new Set([...SALE_ACTIONS, 'sale_phong.edit', ...catalog.keys.filter(key => !TC_KEYS.includes(key))])].sort();
  const call = async (name, args) => {
    const response = await http.mcp(token, 'tools/call', { name, arguments: args });
    assert.equal(response.body.result.isError, false, response.text);
    return JSON.parse(response.body.result.content[0].text);
  };
  const contract = () => call('crm_action_list', { page: 'contract' });
  const saleOperations = async () => (await call('crm_sale_action', { operation: 'list' })).operations.map(entry => entry.operation);
  const EIGHT = ['contract.notice_set', 'contract.notice_cancel', 'contract.renew', 'contract.return', 'contract.occupant_add',
    'contract.occupant_remove', 'contract.draft', 'contract.renew_batch'];
  const LOCKS = ['contract.room_lock', 'contract.room_unlock'];

  // 1. Như production 31/10 08:19–08:21 (Thu chi chưa bật): đúng hai câu trả lời bot đã nhận.
  project(beforeTc);
  const observed = await contract();
  assert.deepEqual(observed.items.map(item => item.action), EIGHT);
  assert.deepEqual(observed.notPermitted.map(item => [item.action, item.reason]), LOCKS.map(action => [action, 'forbidden']));
  const sale = await saleOperations();
  assert(sale.includes('room_patch'), sale.join());
  assert.deepEqual(sale.filter(operation => Object.hasOwn(SALE_RETIRED_OPERATIONS, operation)), [], sale.join());

  // 2. Bật Thu chi (income_expenses.* vào registry ⇒ vào kết nối + chính sách) không đụng khoá tạm: vẫn thiếu quyền CRM ⇒ vẫn forbidden.
  project([...beforeTc, ...TC_KEYS]);
  const withTc = await contract();
  assert.deepEqual(withTc.items.map(item => item.action), EIGHT);
  assert.deepEqual(withTc.notPermitted.map(item => item.action), LOCKS);

  // 3. Chủ cấp quyền CRM sale_phong.lock_room (phiên bản quyền của công ty tăng): hai thao tác hiện đúng chỗ ngay lượt sau, hết notPermitted,
  // tám thao tác kia giữ nguyên từng mục.
  state.crmLock = true; joined.membership.authorizationVersion++;
  const granted = await contract();
  assert.deepEqual(granted.items.map(item => item.action), ['contract.notice_set', 'contract.notice_cancel', ...LOCKS, ...EIGHT.slice(2)]);
  assert.equal(granted.notPermitted, undefined);
  assert.deepEqual(granted.items.filter(item => !LOCKS.includes(item.action)), withTc.items);
  // Có quyền CRM giữ phòng mà Sale vẫn không quảng bá; gọi thẳng ⇒ lỗi rõ chỉ sang contract.room_lock / cọc trên web (qua mcp-http).
  assert.deepEqual((await saleOperations()).filter(operation => Object.hasOwn(SALE_RETIRED_OPERATIONS, operation)), []);
  for (const [operation, reason] of Object.entries(SALE_RETIRED_OPERATIONS)) {
    const refused = await http.mcp(token, 'tools/call', { name: 'crm_sale_action', arguments: { operation, input: {} } });
    assert.equal(refused.body.result.isError, true, operation);
    assert.deepEqual(JSON.parse(refused.body.result.content[0].text), { error: 'action_rejected', reason, detail: ACTION_REASONS[reason].text }, operation);
  }

  // 4. Kết nối loại trừ khoá (chính sách công ty tường minh vẫn có khoá) HOẶC chính sách công ty tắt khoá (SQL trả companyEnabled
  // false): ẩn mà không báo thiếu quyền, dù người dùng có quyền CRM.
  const all = [...beforeTc, ...TC_KEYS], without = all.filter(key => key !== 'sale_phong.lock_room');
  for (const [restrictions, policy] of [[without, all], [all, without]]) {
    joined.connection.restrictions.action = [...restrictions]; joined.policy.action = [...policy];
    const hidden = await contract();
    assert.deepEqual(hidden.items.map(item => item.action), EIGHT);
    assert.equal(hidden.notPermitted, undefined);
    assert(!(await saleOperations()).includes('room_lock'));
  }
  assert(!f.calls.some(call => /hermes_(contract_action|sale_actions)_v1$/.test(call.path)), 'chỉ liệt kê, không gọi RPC ghi');
});

// Đợt 3 học có kiểm duyệt (HOC-CO-KIEM-DUYET.md mục 4): host bật actionPages ["learning"] ⇒ learning.digest / learning.decide qua đúng
// RPC trang hermes_learning_action_v1; kết quả learning.digest mang message dựng TẤT ĐỊNH bằng formatLearningDigest (link theo
// publicWebOrigin, ngày theo announcedAt của SQL), không chuyển nội dung đề xuất; crm_action_status (cùng biên nhận) cho cùng tin;
// learning.decide xem trước rồi lượt 2 gửi đúng bản đã giải + basis. Không bật trang ⇒ không thao tác learning.*, không gọi RPC trang;
// tools/list y hệt nhau dù bật hay không (thêm trang không tốn byte tools/list).
test('actionPages learning: tin tối tất định từ kết quả SQL, duyệt qua xem trước; không bật trang ⇒ danh mục như cũ', async t => {
  const ORIGIN_WEB = 'https://app.example.vn', RID = id(91);
  const SQL_DIGEST = { announcedAt: '2026-11-04T14:00:00.123456Z', pendingTotal: 3, items: [
    { seq: 7, kind: 'skill_crm_write', title: 'Skill crm-task-management: tạo việc', content: 'Gọi crm_action_run task.create.' },
    { seq: 5, kind: 'memory_crm_write', title: 'Bộ nhớ: phiếu thu', content: 'Dùng expense.create cho phiếu chi.' }] };
  const expected = formatLearningDigest({ proposals: SQL_DIGEST.items, pendingTotal: 3, webOrigin: ORIGIN_WEB, date: new Date(SQL_DIGEST.announcedAt) });
  const run = async actionPages => {
    const f = fakeBackend(), baseFetch = f.configuration.fetch, rpcs = [], state = { outsideWindow: false };
    const catalog = createActionCatalog([...EXPENSE_ACTIONS, ...TASK_ACTIONS, ...INVOICE_ACTIONS, ...CONTRACT_ACTIONS, ...LEARNING_ACTIONS]);
    const member = () => ({ organizationId: I.org, userId: I.user, membershipId: I.member, authorizationVersion: 1, isSuperadmin: false, policyVersion: 1 });
    // SQL đã bật trang (dòng chính sách + khoá): khoá Bài học + một khoá production (phiếu chi) được cấp, khoá khác tắt ở công ty — để
    // so tools/list khi ba tool chung cùng hiện.
    const GRANTED = [LEARNING_REVIEW_KEY, 'income_expenses.create'];
    f.configuration.fetch = async (url, options) => {
      const path = new URL(url).pathname;
      if (path === '/rest/v1/rpc/hermes_action_capabilities_v1') return Response.json({ ...member(),
        permissions: Object.fromEntries(catalog.keys.map(key => [key, GRANTED.includes(key) ? { allowed: true, companyEnabled: true, buildingIds: key === LEARNING_REVIEW_KEY ? [] : [I.building] }
          : { allowed: false, companyEnabled: false, buildingIds: [] }])), actions: Object.fromEntries(catalog.ids.map(action => [action, {}])) });
      if (path === '/rest/v1/rpc/hermes_learning_action_v1') {
        const args = JSON.parse(options.body); rpcs.push(args);
        assert.equal(options.headers.authorization, `Bearer ${assistantJwt}`);
        // Khung giờ tin tối (20261111015658): ngoài 20:55–21:10 SQL trả đúng khuôn này, không ghi gì.
        if (args.p_action === 'learning.digest' && state.outsideWindow) return Response.json({ kind: 'rejected', reason: 'learning_digest_outside_window' });
        if (args.p_action === 'learning.digest') return Response.json({ kind: 'applied', link: '/settings/hermes?tab=bai-hoc', result: SQL_DIGEST });
        if (args.p_phase !== 'apply') return Response.json({ kind: 'preview', basis: 'b'.repeat(32), confirm: 'required', warnings: ['Không có đề xuất số: #9.'],
          resolved: { proposalIds: [id(70), id(71)], numbers: [1, 3] }, preview: { action: 'learning.decide', decision: 'DUYỆT', items: [{ number: 1 }, { number: 3 }] } });
        return Response.json({ kind: 'applied', link: '/settings/hermes?tab=bai-hoc', result: { decision: 'approve', numbers: [1, 3], count: 2 } });
      }
      if (path === '/rest/v1/rpc/hermes_action_status_v1') return Response.json({ kind: 'status', outcome: 'applied', action: 'learning.digest', result: SQL_DIGEST });
      return baseFetch(url, options);
    };
    const http = await listening(t, { ...f.configuration, publicWebOrigin: ORIGIN_WEB, ...(actionPages ? { actionPages } : {}) });
    const token = (await http.connect()).body.token;
    const joined = f.read().joined;
    joined.connection.restrictions.action = [...GRANTED]; joined.policy.action = [...GRANTED];
    const call = async (name, args) => {
      const response = await http.mcp(token, 'tools/call', { name, arguments: args });
      assert.equal(response.body.result.isError, false, response.text);
      return JSON.parse(response.body.result.content[0].text);
    };
    const raw = (name, args) => http.mcp(token, 'tools/call', { name, arguments: args });
    return { call, raw, rpcs, state, tools: (await http.mcp(token)).body.result.tools };
  };

  const on = await run(['contract', 'learning']);
  assert.deepEqual((await on.call('crm_action_list', {})).items.filter(item => item.page === 'learning').map(item => [item.action, item.confirm]),
    [['learning.digest', 'if_required'], ['learning.decide', 'if_required']]);
  assert.deepEqual((await on.call('crm_action_list', { page: 'learning' })).items.map(item => item.action), ['learning.digest', 'learning.decide']);
  const digest = await on.call('crm_action_run', { action: 'learning.digest', requestId: RID });
  assert.deepEqual(digest, { outcome: 'applied', applied: true, action: 'learning.digest', requestId: RID, link: '/settings/hermes?tab=bai-hoc',
    result: { message: expected, newCount: 2, numbers: [7, 5], pendingTotal: 3 } });
  assert.match(digest.result.message, /^Bài học Hermes chờ duyệt \(04\/11\): 2 đề xuất mới/);
  assert.match(digest.result.message, /Xem kỹ: https:\/\/app\.example\.vn\/settings\/hermes\?tab=bai-hoc$/);
  assert.deepEqual([on.rpcs[0].p_action, on.rpcs[0].p_phase, on.rpcs[0].p_params, on.rpcs[0].p_resolved, on.rpcs[0].p_expected_basis],
    ['learning.digest', 'auto', {}, null, null]);
  assert.deepEqual((await on.call('crm_action_status', { requestId: RID })).result, digest.result, 'tra trạng thái cho đúng tin cũ');
  const preview = await on.call('crm_action_run', { action: 'learning.decide', params: { numbers: [3, 1], decision: 'approve' } });
  assert.deepEqual([preview.outcome, preview.preview.decision, preview.warnings], ['confirmation_required', 'DUYỆT', ['Không có đề xuất số: #9.']]);
  const applied = await on.call('crm_action_run', { action: 'learning.decide', params: { numbers: [3, 1], decision: 'approve' },
    requestId: preview.requestId, confirmToken: preview.confirmToken });
  assert.deepEqual(applied.result, { decision: 'approve', numbers: [1, 3], count: 2 });
  assert.deepEqual([on.rpcs.at(-1).p_phase, on.rpcs.at(-1).p_resolved, on.rpcs.at(-1).p_expected_basis, on.rpcs.at(-1).p_params],
    ['apply', { proposalIds: [id(70), id(71)], numbers: [1, 3] }, 'b'.repeat(32), { numbers: [3, 1], decision: 'approve' }]);
  // Khuôn tham số sai ⇒ needs_input, không gọi SQL.
  const before = on.rpcs.length;
  assert.equal((await on.call('crm_action_run', { action: 'learning.decide', params: { numbers: [], decision: 'approve' } })).reason, 'invalid_params');
  assert.equal((await on.call('crm_action_run', { action: 'learning.decide', params: { numbers: [1], decision: 'maybe' } })).reason, 'invalid_params');
  assert.equal(on.rpcs.length, before);
  // Khung giờ tin tối: SQL từ chối learning.digest gọi ngoài 20:55–21:10 ⇒ mô hình nhận LỖI rõ (isError) với đúng mã + câu tĩnh của danh
  // sách đóng — không tin, không nội dung đề xuất, không khuôn "applied" nào để nhầm là đã gửi; connector gọi SQL đúng một lần, không
  // tự gọi lại. learning.decide không dính khung giờ.
  on.state.outsideWindow = true;
  const refused = await on.raw('crm_action_run', { action: 'learning.digest', requestId: id(92) });
  assert.equal(refused.body.result.isError, true, refused.text);
  assert.deepEqual(JSON.parse(refused.body.result.content[0].text), { error: 'action_rejected', reason: 'learning_digest_outside_window',
    detail: ACTION_REASONS.learning_digest_outside_window.text });
  assert.equal(on.rpcs.length, before + 1, 'bị từ chối ⇒ connector không tự gọi lại');
  assert.deepEqual([on.rpcs.at(-1).p_action, on.rpcs.at(-1).p_phase], ['learning.digest', 'auto']);
  assert.equal((await on.call('crm_action_run', { action: 'learning.decide', params: { numbers: [3, 1], decision: 'approve' } })).outcome, 'confirmation_required');
  on.state.outsideWindow = false;

  // Không bật trang (cấu hình như production): cùng SQL đã bật vẫn không có thao tác learning.*, gọi thẳng ⇒ unknown_action, không gọi
  // RPC trang; tools/list y hệt bản bật trang (ba tool chung tĩnh, enum page không có learning).
  for (const actionPages of [undefined, ['contract']]) {
    const off = await run(actionPages);
    assert.deepEqual(off.tools, on.tools, JSON.stringify(actionPages));
    assert.ok(off.tools.some(tool => tool.name === 'crm_action_run'));
    const listed = (await off.call('crm_action_list', {})).items.map(item => item.action);
    assert.ok(listed.includes('expense.create') && !listed.some(action => action.startsWith('learning.')), listed.join());
    for (const action of ['learning.digest', 'learning.decide'])
      assert.equal((await off.call('crm_action_run', { action, params: action === 'learning.decide' ? { numbers: [1], decision: 'approve' } : {} })).reason, 'unknown_action');
    assert.equal(off.rpcs.length, 0);
  }
});

// Lượt 11 (D-HĐ9): origin web để ghép link công khai của HĐ (crm_read_contract_detail publicLink); chỉ https, đúng dạng origin.
test('publicWebOrigin: optional https origin for the contract public link; anything else is refused', async t => {
  const f = fakeBackend();
  for (const publicWebOrigin of ['http://app.example.vn', 'https://app.example.vn/', 'app.example.vn', '', null, 1])
    assert.throws(() => createHermesBackend({ ...f.configuration, publicWebOrigin }), error => error.message === 'invalid_backend_config', JSON.stringify(publicWebOrigin));
  const http = await listening(t, { ...f.configuration, publicWebOrigin: 'https://app.example.vn' });
  assert.equal(typeof (await http.connect()).body.token, 'string');
});

test('composed direct room response finishes with initial admission after audit-time revoke; the next call is rejected', async t => {
  const f = fakeBackend(), original = f.configuration.fetch; let maps = 0;
  f.configuration.audit = async event => { f.audits.push(event); if (event.outcome === 'prepared' && maps === 1) f.read().joined.connection.state = 'revoked'; };
  f.configuration.fetch = async (url, options) => {
    if (new URL(url).pathname.endsWith('/hermes_room_scope_map_v1')) maps++;
    return original(url, options);
  };
  const http = await listening(t, f.configuration), created = await http.connect(); f.grantRooms();
  const response = await http.mcp(created.body.token, 'tools/call', { name: 'crm_available_rooms', arguments: {} });
  assert.equal(maps, 1); assert.equal(response.body.result.isError, false);
  assert.equal(JSON.parse(response.body.result.content[0].text).rooms.length, 1); assert.equal(f.audits.at(-1).outcome, 'prepared');
  const denied = await http.mcp(created.body.token, 'tools/call', { name: 'crm_available_rooms', arguments: {} });
  assert.equal(denied.status, 401); assert.equal(maps, 1);
});

test('mounted Zalo routes use verified browser identity and cannot dispatch ingress or arbitrary operations', async t => {
  const f = fakeBackend(), original = f.configuration.fetch, bindings = [];
  f.configuration.fetch = async (url, options) => {
    if (!new URL(url).pathname.endsWith('/hermes_zalo_binding_v1')) return original(url, options);
    assert.equal(options.headers.authorization, `Bearer ${browserJwt}`);
    const input = JSON.parse(options.body).p; bindings.push(input);
    return Response.json({ status: 'listed', userId: I.user, organizationId: I.org, nextCursor: null,
      ...(input.operation === 'bots' ? { bots: [{ accountId: id(70), name: 'Company bot', zaloUid: '12345' }] } : { bindings: [] }) });
  };
  const http = await listening(t, f.configuration);
  assert.equal((await http.send('/api/hermes/zalo/bots', { organizationId: I.org, afterAccountId: null })).body.bots[0].name, 'Company bot');
  assert.equal((await http.send('/api/hermes/zalo/list', { organizationId: I.org, afterBindingId: null })).status, 200);
  assert.equal((await http.send('/api/hermes/zalo/list', { organizationId: I.org, afterBindingId: null, userId: id(99) })).status, 400);
  assert.equal((await http.send('/api/hermes/zalo/observe', {})).status, 404);
  assert.equal((await http.send('/api/hermes/zalo/register', {})).status, 404);
  assert.equal((await http.send('/api/hermes/zalo/list?other=1', {})).status, 404);
  assert.equal((await http.send('/api/hermes/zalo/list', {}, { authorization: 'Bearer hc_' + 'a'.repeat(43) })).status, 401);
  assert.equal((await http.send('/api/hermes/zalo/begin', {}, { origin: undefined })).status, 403);
  assert.equal(bindings.length, 2); assert.equal(f.sql.length, 0);
  assert.equal(f.calls.filter(c => c.path === '/auth/v1/user').length, 2);
});

test('bot administration reaches only caller-JWT SQL, preserves permission denial and rejects stale configuration', async t => {
  const f = fakeBackend(), original = f.configuration.fetch, bot = id(70); let permitted = false, version = 0, mutations = 0;
  f.configuration.fetch = async (url, options) => {
    if (!new URL(url).pathname.endsWith('/hermes_zalo_binding_v1')) return original(url, options);
    assert.equal(options.headers.authorization, `Bearer ${browserJwt}`);
    const input = JSON.parse(options.body).p;
    if (!permitted) return Response.json({ code: '42501', message: 'PRIVATE' }, { status: 403 });
    if (input.operation === 'manageBots') return Response.json({ status: 'listed', userId: I.user, organizationId: I.org, nextCursor: null,
      bots: [{ accountId: bot, name: 'Secondary', zaloUid: '12345', connected: true, enabled: version > 0, version }] });
    assert.equal(input.operation, 'setBot'); assert.equal(input.accountId, bot);
    if (input.expectedVersion !== version) return Response.json({ code: 'PT409', message: 'PRIVATE' }, { status: 409 });
    mutations++; version++;
    return Response.json({ status: 'configured', userId: I.user, organizationId: I.org, accountId: bot, version, enabled: input.enabled });
  };
  const http = await listening(t, f.configuration);
  const denied = await http.send('/api/hermes/zalo/manageBots', { organizationId: I.org, afterAccountId: null });
  assert.equal(denied.status, 403); assert.deepEqual(denied.body, { error: 'forbidden' });
  permitted = true;
  assert.equal((await http.send('/api/hermes/zalo/manageBots', { organizationId: I.org, afterAccountId: null })).body.bots[0].version, 0);
  const request = { organizationId: I.org, accountId: bot, expectedVersion: 0, enabled: true };
  assert.equal((await http.send('/api/hermes/zalo/setBot', request)).body.version, 1);
  const stale = await http.send('/api/hermes/zalo/setBot', request);
  assert.equal(stale.status, 409); assert.deepEqual(stale.body, { error: 'context_changed' });
  assert.equal(mutations, 1); assert.equal(f.sql.length, 0);
});

test('binding shutdown waits for the dispatched RPC and never returns late success after disconnect', async t => {
  const f = fakeBackend(), original = f.configuration.fetch, entered = deferred(), wait = deferred(); let signal;
  f.configuration.fetch = async (url, options) => {
    if (!new URL(url).pathname.endsWith('/hermes_zalo_binding_v1')) return original(url, options);
    signal = options.signal; entered.resolve(); await wait.promise;
    return Response.json({ status: 'listed', userId: I.user, organizationId: I.org, nextCursor: null, bindings: [] });
  };
  const http = await listening(t, f.configuration);
  const response = http.send('/api/hermes/zalo/list', { organizationId: I.org, afterBindingId: null }).catch(error => ({ error }));
  await entered.promise;
  let closed = false; const close = http.close().then(() => { closed = true; });
  await tick(); assert(signal.aborted); assert.equal(closed, false);
  wait.resolve(); await close;
  assert((await response).error);
});

function arrangeRefresh(f) {
  const operations = [], old = structuredClone(f.read().joined.session);
  const nextJwt = jwt(I.assistantSession, NOW + 7200000); let ownerId, staged;
  f.acceptedAssistantTokens.add(nextJwt);
  f.providerOperations.refresh = args => {
    assert.deepEqual(args, { refresh_token: 'SYNTHETIC-REFRESH-SECRET' });
    return Response.json({ token_type: 'bearer', access_token: nextJwt, refresh_token: 'NEXT-SYNTHETIC-REFRESH' });
  };
  for (const operation of ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh', 'reconnect_session']) {
    f.privateOperations.set(operation, input => {
      operations.push(operation);
      assert.equal(input.credentialRef, old.credentialRef); assert.deepEqual(input.binding, old.binding);
      if (operation === 'acquire_refresh') {
        ownerId = input.ownerId; assert.match(ownerId, /^[a-f0-9-]{36}$/);
        return { status: 'acquired', credential: old, lease: { fence: 1, expiresAt: f.read().clock + input.leaseMs } };
      }
      assert.equal(input.ownerId, ownerId); assert.equal(input.revision, old.revision); assert.equal(input.fence, 1);
      if (operation === 'dispatch_refresh') return { ok: true, status: 'dispatched' };
      if (operation === 'stage_refresh') {
        staged = structuredClone(input); assert.equal(staged.expiresAt, NOW + 7200000);
        assert.notDeepEqual(staged.envelope, old.envelope);
        for (const secret of [nextJwt, assistantJwt, 'NEXT-SYNTHETIC-REFRESH']) assert(!JSON.stringify(staged).includes(secret));
        return { ok: true, status: 'staged' };
      }
      if (operation === 'publish_refresh') {
        assert(staged); const session = f.read().joined.session;
        session.envelope = staged.envelope; session.expiresAt = staged.expiresAt; session.revision++;
        // From publish onward an old bearer cannot pass a fresh Auth lookup.
        f.acceptedAssistantTokens.delete(assistantJwt);
        return { ok: true, status: 'published', revision: session.revision, fence: 1 };
      }
      return { ok: true, status: 'reconnect_required' };
    });
  }
  return { operations, nextJwt };
}

test('trusted maintenance composes actual refresh, encrypted publish and same-token renewal without a public route', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), token = (await http.connect()).body.token;
  f.nearSessionExpiry(); const refresh = arrangeRefresh(f), previousExpiry = f.read().joined.connection.expiresAt;
  const operation = http.beginConnectionMaintenance(token, { signal: new AbortController().signal });
  const result = await operation.result; await operation.drained;
  assert.deepEqual(result, { ok: true, status: 'renewed', connectionId: I.connection, expiresAt: previousExpiry + 1000, reconciled: false });
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 2); // One login, one refresh.
  assert.equal(f.read().joined.session.revision, 2);
  assert(f.calls.filter(call => call.path === '/auth/v1/user' && call.options.headers.authorization === `Bearer ${refresh.nextJwt}`).length >= 2);
  assert.equal((await http.resolveConnection(token, { signal: new AbortController().signal })).expiresAt, result.expiresAt);
  for (const secret of [token, assistantJwt, refresh.nextJwt, 'SYNTHETIC-REFRESH', 'credentialRef', 'sessionId']) assert(!JSON.stringify(result).includes(secret));
  for (const route of ['/api/hermes/connections/maintain', '/internal/hermes/refresh']) assert.equal((await http.send(route, {})).status, 404);
  assert(!(await http.mcp(token)).body.result.tools.some(tool => /maintain|refresh/i.test(tool.name)));
});

test('external connector parks only its token, drains an active MCP call and refreshes before admitting another call', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, entered = deferred(), held = deferred(), refreshEntered = deferred(), refreshHeld = deferred();
  t.after(() => { held.resolve(); refreshHeld.resolve(); });
  f.nearSessionExpiry(); const refresh = arrangeRefresh(f);
  // Delay the first SQL read, retaining the real HTTP dependency promise.
  let holdRead = true;
  const connect = f.pool.connect;
  f.pool.connect = async () => {
    const client = await connect(); const query = client.query;
    client.query = async statement => {
      if (holdRead && /hermes_store_read_connection_v1/.test(statement.text)) { holdRead = false; entered.resolve(); await held.promise; }
      return query(statement);
    };
    return client;
  };
  const respond = f.providerOperations.refresh;
  f.providerOperations.refresh = async (...args) => { refreshEntered.resolve(); await refreshHeld.promise; return respond(...args); };
  const first = http.mcp(token); await entered.promise;
  const operation = http.beginExternalConnectionMaintenance(token, { signal: new AbortController().signal });
  assert.throws(() => http.beginExternalConnectionMaintenance(token, { signal: new AbortController().signal }), { code: 'busy' });
  assert.equal((await http.mcp(token)).body.error, 'connection_maintenance');
  assert.equal((await http.mcp('hc_' + 'z'.repeat(43))).status, 401);
  assert.equal(refresh.operations.length, 0);
  held.resolve(); assert.equal((await first).status, 200); await refreshEntered.promise;
  assert.equal((await http.mcp(token)).status, 503); refreshHeld.resolve();
  const result = await operation.result; await operation.drained;
  assert.equal(result.status, 'renewed'); assert.equal((await http.mcp(token)).status, 200);
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  for (const method of ['createRuntimeGateway', 'createRuntimeSupervisor', 'createPrivateCommandRunner']) assert.equal(Object.hasOwn(http, method), false);
  assert(!f.calls.some(call => call.path.includes('llm-proxy')));
});

test('cancelled external maintenance retains the MCP fence until old SQL drains and never dispatches renewal', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, entered = deferred(), held = deferred(), controller = new AbortController();
  const connect = f.pool.connect; let once = true;
  f.pool.connect = async () => {
    const client = await connect(), query = client.query;
    client.query = async statement => {
      if (once && /hermes_store_read_connection_v1/.test(statement.text)) { once = false; entered.resolve(); await held.promise; }
      return query(statement);
    };
    return client;
  };
  const active = http.mcp(token); await entered.promise;
  const maintenance = http.beginExternalConnectionMaintenance(token, { signal: controller.signal });
  const failed = assert.rejects(maintenance.result, { code: 'backend_unavailable' }); controller.abort();
  try {
    assert.equal((await http.mcp(token)).body.error, 'connection_maintenance');
    assert(!f.sql.some(query => /hermes_store_renew_connection/.test(query.text)));
  } finally { held.resolve(); }
  await active; await failed; await maintenance.drained;
  assert.equal((await http.mcp(token)).status, 200);
  assert(!f.sql.some(query => /hermes_store_renew_connection/.test(query.text)));
});

test('external MCP request waits for the maintenance fence and is admitted only after refresh and renewal drained', async t => {
  const limits = { requestsPerMinute: 60, toolCallsPerMinute: 30, callTimeoutMs: 10_000, maintenanceWaitMs: 2000 };
  const refreshEntered = deferred(), refreshHeld = deferred();
  t.after(() => refreshHeld.resolve()); // Before backend close: a held provider must not deadlock cleanup.
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true, limits });
  const token = (await http.connect()).body.token;
  f.nearSessionExpiry(); const refresh = arrangeRefresh(f), respond = f.providerOperations.refresh;
  f.providerOperations.refresh = async (...args) => { refreshEntered.resolve(); await refreshHeld.promise; return respond(...args); };
  const operation = http.beginExternalConnectionMaintenance(token, { signal: new AbortController().signal });
  await refreshEntered.promise;
  const sql = f.sql.length, calls = f.calls.length; let settled = 0;
  const waiting = [http.mcp(token), http.mcp(token, 'tools/call', { name: 'crm_auth_context', arguments: {} })]
    .map(request => request.then(value => { settled++; return value; }));
  await new Promise(resolve => setTimeout(resolve, 50));
  // Held, not refused: nothing of the waiting requests touched SQL/Auth while parked.
  assert.equal(settled, 0); assert.equal(f.sql.length, sql); assert.equal(f.calls.length, calls);
  // Waiters are bounded by the per-connection concurrency; the next one is refused at once.
  assert.equal((await http.mcp(token)).body.error, 'connection_maintenance');
  refreshHeld.resolve();
  const result = await operation.result; await operation.drained;
  assert.equal(result.status, 'renewed');
  const [listed, called] = await Promise.all(waiting);
  // publish_refresh retires the old bearer, so a request admitted before the
  // fence opened would fail Auth; both succeed on the refreshed, renewed session.
  assert.equal(listed.status, 200); assert.equal(called.status, 200); assert.equal(called.body.result.isError, false);
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  assert.equal(f.sql.filter(query => /hermes_store_renew_connection/.test(query.text)).length, 1);
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 2); // One login, one refresh: never twice.
});

test('backend close wakes a request waiting on the maintenance fence and never dispatches it', async t => {
  const limits = { requestsPerMinute: 60, toolCallsPerMinute: 30, callTimeoutMs: 10_000, maintenanceWaitMs: 10_000 };
  const refreshEntered = deferred(), refreshHeld = deferred();
  t.after(() => refreshHeld.resolve()); // Before backend close: a held provider must not deadlock cleanup.
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true, limits });
  const token = (await http.connect()).body.token;
  f.nearSessionExpiry(); arrangeRefresh(f); const respond = f.providerOperations.refresh;
  f.providerOperations.refresh = async (...args) => { refreshEntered.resolve(); await refreshHeld.promise; return respond(...args); };
  const operation = http.beginExternalConnectionMaintenance(token, { signal: new AbortController().signal });
  void operation.result.catch(() => {});
  await refreshEntered.promise;
  const waiter = http.mcp(token).then(value => value, error => ({ status: 0, error }));
  await new Promise(resolve => setTimeout(resolve, 20));
  const started = Date.now(), closing = http.close();
  const outcome = await waiter;
  assert(Date.now() - started < 2000, 'close wakes the waiter instead of letting it sit out the wait');
  assert(outcome.status === 0 || (outcome.status === 503 && outcome.body.error === 'backend_closed'), JSON.stringify(outcome.body));
  refreshHeld.resolve(); await closing; await operation.drained.catch(() => {});
});

test('maintenance wait is bounded: a request still parked after the wait gets 503 without touching SQL', async t => {
  const limits = { requestsPerMinute: 60, toolCallsPerMinute: 30, callTimeoutMs: 10_000, maintenanceWaitMs: 50 };
  const refreshEntered = deferred(), refreshHeld = deferred();
  t.after(() => refreshHeld.resolve()); // Before backend close: a held provider must not deadlock cleanup.
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true, limits });
  const token = (await http.connect()).body.token;
  f.nearSessionExpiry(); arrangeRefresh(f); const respond = f.providerOperations.refresh;
  f.providerOperations.refresh = async (...args) => { refreshEntered.resolve(); await refreshHeld.promise; return respond(...args); };
  const operation = http.beginExternalConnectionMaintenance(token, { signal: new AbortController().signal });
  await refreshEntered.promise;
  const sql = f.sql.length, started = Date.now();
  const late = await http.mcp(token);
  assert.equal(late.status, 503); assert.equal(late.body.error, 'connection_maintenance'); assert(Date.now() - started >= 40);
  assert.equal(f.sql.length, sql);
  const longer = createHermesBackend({ ...f.configuration, connectorOnly: true, limits: { ...limits, maintenanceWaitMs: 10_000 } });
  assert.throws(() => createHermesBackend({ ...f.configuration, connectorOnly: true, limits: { ...limits, maintenanceWaitMs: 10_001 } }),
    { message: 'invalid_backend_config' });
  assert.throws(() => createHermesBackend({ ...f.configuration, connectorOnly: true, limits: { ...limits, toolCallsPerMinute: 61 } }),
    { message: 'invalid_backend_config' });
  // Total wait + deadline is capped below the MCP client timeout and idle-socket cut-off.
  for (const delta of [{ callTimeoutMs: 20_000, maintenanceWaitMs: 5001 }, { callTimeoutMs: 30_000, maintenanceWaitMs: 0 }]) {
    assert.throws(() => createHermesBackend({ ...f.configuration, connectorOnly: true, limits: { ...limits, ...delta } }),
      { message: 'invalid_backend_config' });
  }
  await createHermesBackend({ ...f.configuration, connectorOnly: true, limits: { ...limits, callTimeoutMs: 20_000, maintenanceWaitMs: 5000 } }).close();
  await longer.close();
  refreshHeld.resolve(); await operation.result; await operation.drained;
  assert.equal((await http.mcp(token)).status, 200);
});

// The SQL side of recovery as its contract states it: only the digest goes in; a lapsed lease gets a short window.
const probes = f => f.calls.filter(call => call.path === '/auth/v1/health');
function arrangeRecovery(f, { sessionReady = true, status = 'recovered' } = {}) {
  const inputs = [], joined = f.read().joined;
  inputs.probesBefore = []; // how many reachability probes had gone out when SQL was asked
  f.privateOperations.set('recover_connection', input => {
    inputs.push(structuredClone(input)); inputs.probesBefore.push(probes(f).length);
    if (joined.connection.state !== 'active') return { status: 'unavailable' };
    if (status === 'recovered') joined.connection.expiresAt = f.read().clock + 300_000;
    return { status, connectionId: joined.connection.id, credentialRef: joined.connection.credentialRef, binding: structuredClone(joined.session.binding),
      sessionReady, sessionExpiresAt: joined.session.expiresAt, expiresAt: joined.connection.expiresAt };
  });
  return inputs;
}
const RECOVER_SQL = 'SELECT app_private.hermes_store_recover_connection_v1($1::jsonb) AS result';

test('external recovery asks only the fixed store function with the token digest, parks its token and leaves admission to the normal authority path', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, signal = () => new AbortController().signal, joined = f.read().joined;
  f.advance(20 * 60000); // the host lost the database for longer than the 15-minute lease; the session is still good
  await assert.rejects(http.resolveConnection(token, { signal: signal() }), { code: 'unauthorized' });
  assert.equal((await http.mcp(token)).status, 401);
  const inputs = arrangeRecovery(f), respond = f.privateOperations.get('recover_connection'), entered = deferred(), held = deferred();
  f.privateOperations.set('recover_connection', async input => { entered.resolve(); await held.promise; return respond(input); });
  const operation = http.beginExternalConnectionRecovery(token, { signal: signal() }); assert(Object.isFrozen(operation));
  assert.throws(() => http.beginExternalConnectionRecovery(token, { signal: signal() }), { code: 'busy' });
  assert.throws(() => http.beginExternalConnectionMaintenance(token, { signal: signal() }), { code: 'busy' }); // one lane per token at a time
  await entered.promise;
  assert.equal((await http.mcp(token)).body.error, 'connection_maintenance'); // parked like maintenance
  assert.equal((await http.mcp('hc_' + 'z'.repeat(43))).status, 401); // only this token is parked
  held.resolve();
  const result = await operation.result; await operation.drained;
  assert.deepEqual(result, { ok: true, status: 'recovered', connectionId: I.connection, refreshed: false }); assert(Object.isFrozen(result));
  assert.deepEqual([...inputs], [{ tokenDigest: joined.connection.tokenDigest }]);
  assert.equal(f.sql.filter(query => query.text === RECOVER_SQL).length, 1);
  // The Auth provider was probed once, before SQL was asked, with the publishable key only: no bearer, no body.
  assert.deepEqual(inputs.probesBefore, [1]); assert.equal(probes(f).length, 1);
  const probe = probes(f)[0].options;
  assert.equal(probe.method, 'GET'); assert.equal(probe.body, undefined);
  assert.deepEqual(probe.headers, { apikey: 'sb_publishable_fixture', accept: 'application/json' });
  for (const secret of [token, joined.connection.tokenDigest, joined.connection.credentialRef, I.assistantSession, assistantJwt, 'binding', 'credentialRef']) {
    assert(!JSON.stringify(result).includes(secret), secret);
  }
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 1); // the login only: a good session is not refreshed
  // Recovery admitted nothing by itself: the same live authority path serves the token again and the normal lane extends the window.
  const owner = await http.resolveConnection(token, { signal: signal() });
  assert.equal(owner.expiresAt, f.read().clock + 300_000); assert.equal((await http.mcp(token)).status, 200);
  const renewal = http.beginExternalConnectionMaintenance(token, { signal: signal() });
  assert.equal((await renewal.result).status, 'renewed'); await renewal.drained;
  for (const route of ['/api/hermes/connections/recover', '/internal/hermes/connection/recover']) assert.equal((await http.send(route, {})).status, 404);
  assert(!(await http.mcp(token)).body.result.tools.some(tool => /recover/i.test(tool.name)));
});

test('external recovery refreshes an expired provider session under the revived lease, through the same composed refresh manager', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, signal = () => new AbortController().signal;
  f.advance(61 * 60000); // an outage longer than the provider session as well
  await assert.rejects(http.resolveConnection(token, { signal: signal() }), { code: 'unauthorized' });
  const refresh = arrangeRefresh(f), inputs = arrangeRecovery(f, { sessionReady: false });
  const operation = http.beginExternalConnectionRecovery(token, { signal: signal() });
  const result = await operation.result; await operation.drained;
  assert.deepEqual(result, { ok: true, status: 'recovered', connectionId: I.connection, refreshed: true });
  assert.equal(inputs.length, 1);
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  const order = f.sql.map(query => /hermes_store_(\w+)_v1/.exec(query.text ?? '')?.[1]).filter(name => /recover|refresh/.test(name ?? ''));
  assert.deepEqual(order, ['recover_connection', 'acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']); // revive first, refresh second
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 2); // one login, one refresh
  assert.equal(f.read().joined.session.revision, 2);
  for (const secret of [token, assistantJwt, refresh.nextJwt, 'SYNTHETIC-REFRESH', 'credentialRef', 'sessionId']) assert(!JSON.stringify(result).includes(secret));
  assert.equal((await http.resolveConnection(token, { signal: signal() })).expiresAt, f.read().clock + 300_000);
  assert.equal((await http.mcp(token)).status, 200);
  assert(!f.sql.some(query => /hermes_store_renew_connection/.test(query.text))); // recovery renews nothing: that stays the normal lane
});

test('external recovery: a refused provider refresh is a transient rejection; only the next SQL answer can end the connection', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, signal = () => new AbortController().signal;
  f.advance(61 * 60000);
  const refresh = arrangeRefresh(f), inputs = arrangeRecovery(f, { sessionReady: false });
  f.providerOperations.refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  const failed = http.beginExternalConnectionRecovery(token, { signal: signal() });
  await assert.rejects(failed.result, error => error.code === 'recovery_refresh_refused' && error.message === 'recovery_refresh_refused'); await failed.drained;
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'reconnect_session']); // quarantined by the refresh fence, not by this lane
  assert.equal((await http.mcp(token)).status, 401); // the fence is open again; the token is simply still refused
  f.read().joined.connection.state = 'revoked'; // SQL now knows the session is beyond recovery
  const final = http.beginExternalConnectionRecovery(token, { signal: signal() });
  assert.deepEqual(await final.result, { ok: true, status: 'unavailable', refreshed: false }); await final.drained;
  assert.equal(inputs.length, 2); assert.equal(refresh.operations.length, 3); // no second refresh
});

test('external recovery: an unreachable Auth provider is a transient rejection before SQL is asked; the lease is not moved and no refresh is dispatched', async t => {
  const f = fakeBackend(), fetch = f.configuration.fetch, refusedProbes = []; let reachable = false;
  // Only the fixed health path of the Auth origin is cut off: the same network state in which a dispatched refresh would be lost.
  f.configuration.fetch = (url, options) => {
    if (new URL(url).pathname !== '/auth/v1/health' || reachable) return fetch(url, options);
    refusedProbes.push({ ...options }); return Promise.reject(new Error('PRIVATE network down'));
  };
  const http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, signal = () => new AbortController().signal;
  f.advance(61 * 60000); // lease and provider session both lapsed during the outage
  const refresh = arrangeRefresh(f), inputs = arrangeRecovery(f, { sessionReady: false }), lapsed = f.read().joined.connection.expiresAt;
  const blocked = http.beginExternalConnectionRecovery(token, { signal: signal() });
  await assert.rejects(blocked.result, error => error.code === 'recovery_provider_unreachable' && error.message === 'recovery_provider_unreachable' && error.cause === undefined);
  await blocked.drained;
  assert.equal(refusedProbes.length, 1); assert.equal(inputs.length, 0); assert.equal(refresh.operations.length, 0);
  assert(refusedProbes[0].signal instanceof AbortSignal); assert.equal(refusedProbes[0].signal.aborted, true); // given up and cancelled
  assert.deepEqual(refusedProbes[0].headers, { apikey: 'sb_publishable_fixture', accept: 'application/json' });
  assert(!f.sql.some(query => query.text === RECOVER_SQL)); assert.equal(f.read().joined.connection.expiresAt, lapsed); // no SQL window was spent
  assert.equal(f.read().joined.session.revision, 1); assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 1); // the login only
  assert.equal((await http.mcp(token)).status, 401); // the fence is open again; the token is simply still refused
  reachable = true; // the provider answers: the very next attempt revives the lease and refreshes under it
  const operation = http.beginExternalConnectionRecovery(token, { signal: signal() });
  assert.deepEqual(await operation.result, { ok: true, status: 'recovered', connectionId: I.connection, refreshed: true }); await operation.drained;
  assert.deepEqual(inputs.probesBefore, [1]); assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  assert.equal((await http.mcp(token)).status, 200);
});

test('a session refresh due under a lease below the minimum is refused by maintenance before any dispatch; once the lease has lapsed, recovery refreshes under a fresh window', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true });
  const token = (await http.connect()).body.token, signal = () => new AbortController().signal;
  f.nearSessionExpiry(); f.read().joined.connection.expiresAt = f.read().clock + 120000; // refresh due with two minutes of lease left
  const refresh = arrangeRefresh(f), inputs = arrangeRecovery(f, { sessionReady: false });
  const refused = http.beginExternalConnectionMaintenance(token, { signal: signal() });
  await assert.rejects(refused.result, error => error.code === 'maintenance_rejected' && error.outcomeUnknown === false); await refused.drained;
  assert.equal(refresh.operations.length, 0); assert(!f.sql.some(query => /hermes_store_renew_connection/.test(query.text)));
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 1); assert.equal(f.read().joined.session.revision, 1);
  assert.equal((await http.mcp(token)).status, 200); // nothing was dispatched: the fence is open and the token still serves
  f.advance(4 * 60000); // the lease (and the session) lapse instead of being refreshed across
  await assert.rejects(http.resolveConnection(token, { signal: signal() }), { code: 'unauthorized' });
  const operation = http.beginExternalConnectionRecovery(token, { signal: signal() });
  assert.deepEqual(await operation.result, { ok: true, status: 'recovered', connectionId: I.connection, refreshed: true }); await operation.drained;
  assert.equal(inputs.length, 1); assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  const renewal = http.beginExternalConnectionMaintenance(token, { signal: signal() }); // five minutes of lease, fresh session: plain renewal
  assert.equal((await renewal.result).status, 'renewed'); await renewal.drained;
  assert.equal(refresh.operations.length, 4); assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 2); // one login, one refresh
  assert.equal((await http.mcp(token)).status, 200);
});

test('external recovery exists only on the connector, validates its caller and stops with the backend', async t => {
  const entered = deferred(), held = deferred();
  t.after(() => held.resolve()); // Before backend close: a held store call must not deadlock cleanup.
  const f = fakeBackend(), plain = await listening(t, f.configuration), token = (await plain.connect()).body.token, signal = () => new AbortController().signal;
  assert.throws(() => plain.beginExternalConnectionRecovery(token, { signal: signal() }), { code: 'invalid_request' });
  const g = fakeBackend(), http = await listening(t, { ...g.configuration, connectorOnly: true }), own = (await http.connect()).body.token;
  for (const bad of [[browserJwt, { signal: signal() }], [own], [own, { signal: {} }], ['hc_short', { signal: signal() }]]) {
    assert.throws(() => http.beginExternalConnectionRecovery(...bad), { code: 'invalid_request' });
  }
  const aborted = new AbortController(); aborted.abort();
  assert.throws(() => http.beginExternalConnectionRecovery(own, { signal: aborted.signal }), { code: 'backend_unavailable' });
  assert.equal(g.sql.filter(query => query.text === RECOVER_SQL).length, 0);
  // Close holds the pool-backed drain of an attempt in flight and refuses new ones.
  g.advance(20 * 60000); arrangeRecovery(g);
  const respond = g.privateOperations.get('recover_connection');
  g.privateOperations.set('recover_connection', async input => { entered.resolve(); await held.promise; return respond(input); });
  const operation = http.beginExternalConnectionRecovery(own, { signal: signal() }), rejected = assert.rejects(operation.result);
  await entered.promise;
  let closed = false, drained = false; const closing = http.close().then(() => { closed = true; }); void operation.drained.then(() => { drained = true; });
  await tick(); assert.equal(closed, false); assert.equal(drained, false); // the fence result follows the actual drain, like maintenance
  assert.throws(() => http.beginExternalConnectionRecovery(own, { signal: signal() }), { code: 'backend_unavailable' });
  held.resolve(); await rejected; await operation.drained; await closing; assert.equal(closed, true); assert.equal(g.read().poolEnds, 0);
});

test('connector status shows only the caller\'s own connections with last MCP activity and a fixed error code', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true }), token = (await http.connect()).body.token;
  const empty = await http.browser('status');
  assert.equal(empty.status, 200); assert.match(empty.body.connector.version, /^\d+\.\d+\.\d+$/);
  assert.equal(empty.body.connector.startedAt, NOW);
  assert.deepEqual(empty.body.connections, [{ id: I.connection, lastSuccessAt: null, lastToolCallAt: null, lastErrorCode: null, lastErrorAt: null }]);
  assert.equal((await http.mcp(token)).status, 200);
  const called = await http.mcp(token, 'tools/call', { name: 'crm_auth_context', arguments: {} });
  assert.equal(called.body.result.isError, false);
  const denied = await http.mcp(token, 'tools/call', { name: 'crm_read_customers', arguments: {} });
  assert.equal(JSON.parse(denied.body.result.content[0].text).error, 'tool_not_available');
  const status = await http.browser('status');
  assert.deepEqual(status.body.connections, [{ id: I.connection, lastSuccessAt: NOW, lastToolCallAt: NOW, lastErrorCode: 'tool_not_available', lastErrorAt: NOW }]);
  for (const secret of [token, assistantJwt, browserJwt, 'SYNTHETIC-REFRESH', 'credentialRef', 'crm_auth_context']) assert(!status.text.includes(secret));
  // Another organization or a missing browser session sees nothing.
  assert.equal((await http.browser('status', { organizationId: id(99) })).status, 403);
  assert.equal((await http.send('/api/hermes/connections/status', { organizationId: I.org }, { authorization: undefined })).status, 401);
  assert.equal((await http.browser('status', { connectionId: I.connection })).status, 400);
});

test('management overview and revoke avoid the capability catalog in the composed HTTP backend', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration);
  await http.connect();
  f.calls.length = 0; f.sql.length = 0;
  const overview = await http.browser('overview');
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.body.connections.map(row => row.id), [I.connection]);
  assert.deepEqual(overview.body.status.connections.map(row => row.id), [I.connection]);
  assert.deepEqual(f.calls.map(call => call.path), ['/auth/v1/user', '/rest/v1/rpc/hermes_my_connections_v1']);
  assert.equal(f.sql.length, 0);
  f.calls.length = 0;
  const revoked = await http.browser('revoke', { connectionId: I.connection, expectedEpoch: 2 });
  assert.equal(revoked.status, 200);
  assert.deepEqual(f.calls.map(call => call.path), ['/auth/v1/user', '/rest/v1/rpc/hermes_my_connections_v1']);
  assert.equal(f.sql.filter(query => query.text.startsWith('SELECT app_private.hermes_store_revoke_connection_v1')).length, 1);
});

test('backend close holds key and maintenance capacity until ignored-abort refresh fetch actually drains', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), token = (await http.connect()).body.token;
  f.nearSessionExpiry(); const refresh = arrangeRefresh(f), entered = deferred(), held = deferred();
  const respond = f.providerOperations.refresh; let providerSignal, destroyed = false;
  f.providerOperations.refresh = async (args, options) => { providerSignal = options.signal; entered.resolve(); await held.promise; return respond(args); };
  const fill = Buffer.prototype.fill;
  t.mock.method(Buffer.prototype, 'fill', function (value, ...args) {
    if (value === 0 && this.length === 32 && this.equals(f.key)) destroyed = true;
    return Reflect.apply(fill, this, [value, ...args]);
  });
  const operation = http.beginConnectionMaintenance(token, { signal: new AbortController().signal });
  const rejected = assert.rejects(operation.result, { code: 'maintenance_outcome_unknown' }); await entered.promise;
  let drained = false, closed = false; void operation.drained.then(() => { drained = true; });
  const closing = http.close().then(() => { closed = true; });
  try {
    await rejected; await tick(); assert(providerSignal.aborted); assert.equal(drained, false);
    assert.equal(closed, false); assert.equal(destroyed, false);
    assert.throws(() => http.beginConnectionMaintenance(token, { signal: new AbortController().signal }), { code: 'backend_closed' });
  } finally { held.resolve(); await operation.drained; await closing; }
  assert.equal(destroyed, true); assert.equal(f.read().poolEnds, 0); assert.equal(f.read().joined.session.revision, 1);
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'reconnect_session']);
  assert(!f.sql.some(query => /hermes_store_renew_connection/.test(query.text)));
  assert.equal(f.calls.filter(call => call.path === '/auth/v1/token').length, 2);
});

test('backend handoff persists before activation and returns the same opaque token through the existing browser route', async t => {
  const f = fakeBackend(), entered = deferred(), hold = deferred(); let captured;
  f.configuration.handoff = { async stage(record, { signal }) {
    assert(signal instanceof AbortSignal); assert(Object.isFrozen(record)); captured = structuredClone(record); entered.resolve();
    await hold.promise; return { status: 'stored', connectionId: record.connectionId, operationId: record.operationId };
  } };
  const http = await listening(t, f.configuration), pending = http.connect(); await entered.promise;
  try { assert.equal(f.read().joined, undefined); assert(!f.sql.some(query => /hermes_store_activate/.test(query.text))); }
  finally { hold.resolve(); }
  const response = await pending; assert.equal(response.status, 200); assert.equal(response.body.token, captured.token);
  assert.deepEqual([captured.connectionId, captured.assistantId, captured.userId, captured.organizationId], [I.connection,I.assistant,I.user,I.org]);
  for (const secret of [browserJwt, assistantJwt, 'SYNTHETIC-REFRESH-SECRET', 'synthetic-password']) assert(!JSON.stringify(captured).includes(secret));
  for (const route of ['/api/hermes/connections/handoff', '/internal/hermes/handoffs']) assert.equal((await http.send(route, {})).status, 404);
});

test('backend close waits actual handoff filesystem work after client disconnect before destroying session keys', async t => {
  const f = fakeBackend(), entered = deferred(), hold = deferred(); let destroyed = false, observed;
  f.configuration.handoff = { async stage(record, { signal }) {
    observed = signal; entered.resolve(); await hold.promise;
    return { status: 'stored', connectionId: record.connectionId, operationId: record.operationId };
  } };
  const fill = Buffer.prototype.fill;
  t.mock.method(Buffer.prototype, 'fill', function(value,...args) {
    if (value === 0 && this.length === 32 && this.equals(f.key)) destroyed = true;
    return Reflect.apply(fill,this,[value,...args]);
  });
  const http = await listening(t,f.configuration), response = http.connect().catch(() => null); await entered.promise;
  let closed = false; const closing = http.close().then(() => { closed = true; }); await response;
  try {
    await tick(); assert(observed.aborted); assert.equal(closed,false); assert.equal(destroyed,false);
    assert.equal(f.read().poolEnds,0); assert(!f.sql.some(query => /hermes_store_activate/.test(query.text)));
  } finally { hold.resolve(); await closing; }
  assert.equal(destroyed,true); assert(!f.sql.some(query => /hermes_store_activate/.test(query.text)));
});

test('unknown host handoff is a sanitized 503 enrollment receipt and never activates', async t => {
  const f = fakeBackend(); let stored;
  f.configuration.handoff = { async stage(record) { stored = record; throw Error('PRIVATE_PATH_AND_SECRET'); } };
  const http = await listening(t,f.configuration), response = await http.connect();
  assert.equal(response.status,503); assert.equal(response.body.error,'activation_outcome_unknown');
  assert.deepEqual(response.body.receipt,{connectionId:I.connection,operationId:stored.operationId});
  for (const secret of [stored.token,browserJwt,assistantJwt,'PRIVATE_PATH_AND_SECRET']) assert(!response.text.includes(secret));
  assert.equal(f.read().joined,undefined);
});

test('backend options composes real Auth and management using the fixed self RPC with no new authority or writes', async t=>{
  const f=fakeBackend(),base=f.configuration.fetch;
  const choices={userId:I.user,organizationId:I.org,membershipId:I.member,authorizationVersion:1,isSuperadmin:false,
    policyVersion:1,enabled:true,read:['assistant.context.read'],action:[],scopes:[]};
  let reads=0;
  f.configuration.fetch=async(url,options)=>{
    if(new URL(url).pathname==='/rest/v1/rpc/hermes_connection_options_v1') {
      reads++;assert.equal(options.headers.authorization,'Bearer '+browserJwt);
      assert.deepEqual(JSON.parse(options.body),{p_org:I.org});return Response.json(choices);
    }return base(url,options);
  };
  const http=await listening(t,f.configuration),result=await http.browser('options');
  assert.equal(result.status,200);assert.deepEqual(result.body,{options:choices});assert.equal(reads,1);
  assert.equal(f.read().signInCount,0);assert.equal(f.sql.length,0);
  for(const secret of [browserJwt,assistantJwt,'SYNTHETIC-REFRESH-SECRET'])assert(!result.text.includes(secret));
});
test('backend close drains ignored-abort options fetch and actual body cancellation before erasing keys',async t=>{
  const f=fakeBackend(),base=f.configuration.fetch,entered=deferred(),fetchHold=deferred(),cancelEntered=deferred(),cancelHold=deferred();
  let observed,destroyed=false;
  f.configuration.fetch=async(url,options)=>{
    if(new URL(url).pathname==='/rest/v1/rpc/hermes_connection_options_v1'){
      observed=options.signal;entered.resolve();await fetchHold.promise;
      return new Response(new ReadableStream({cancel(){cancelEntered.resolve();return cancelHold.promise;}}),{headers:{'content-type':'application/json'}});
    }return base(url,options);
  };
  const fill=Buffer.prototype.fill;
  t.mock.method(Buffer.prototype,'fill',function(value,...args){if(value===0&&this.length===32&&this.equals(f.key))destroyed=true;return Reflect.apply(fill,this,[value,...args]);});
  const http=await listening(t,f.configuration),request=http.browser('options').catch(()=>null);await entered.promise;
  let closed=false;const closing=http.close().then(()=>{closed=true;});await request;
  try{
    await tick();assert(observed.aborted);assert.equal(closed,false);assert.equal(destroyed,false);
    fetchHold.resolve();await cancelEntered.promise;await tick();assert.equal(closed,false);assert.equal(destroyed,false);
  }finally{fetchHold.resolve();cancelHold.resolve();await closing;}
  assert.equal(destroyed,true);assert.equal(f.read().poolEnds,0);
});

test('options disconnect cannot release the global sixteen-request budget before underlying fetches drain', {timeout:10000},async t=>{
  const f=fakeBackend(),base=f.configuration.fetch,hold=deferred(),entered=Array.from({length:16},deferred);
  let calls=0,active=0,peak=0;
  f.configuration.fetch=async(url,options)=>{
    if(new URL(url).pathname==='/rest/v1/rpc/hermes_connection_options_v1'){
      const index=calls++;if(index>=16)return Response.json({});
      active++;peak=Math.max(peak,active);entered[index].resolve();await hold.promise;active--;return Response.json({});
    }return base(url,options);
  };
  const http=await listening(t,f.configuration);
  try{
    for(let i=0;i<16;i++){
      const req=httpRequest(http.address+'/api/hermes/connections/options',{method:'POST',headers:{host:HOST,origin:ORIGIN,
        authorization:'Bearer '+browserJwt,'content-type':'application/json'}},response=>response.resume());
      req.on('error',()=>{});req.end(JSON.stringify({organizationId:I.org}));await entered[i].promise;req.destroy();
      for(let n=0;n<6;n++)await tick();
    }
    const rejected=await http.browser('options');assert.equal(rejected.status,429);
    assert.equal(calls,16);assert.equal(active,16);assert.equal(peak,16);
  }finally{hold.resolve();await http.close();}
});

// Nhớ quyền tới khi quyền đổi, tối đa 24 giờ (28/10 và 22/12, authority-context-cache.mjs). Production đo 28/10: keepalive `ping` 180 s của Hermes (2 lần dựng authority
// mỗi ping) + làn gia hạn ~10 phút (9–11 lần) = ~100 lần dựng/giờ, mỗi lần 15 RPC quyền CRM + /auth/v1/user.
const PERMISSION_READ = path => /^\/rest\/v1\/rpc\/(?:get_authorization_context_v1|get_my_organizations|hermes_scope_buildings_v1|hermes_group_action_context_v1|hermes_[a-z0-9_]*capabilities(?:_v[0-9]+)?)$/.test(path);
const INITIALIZE = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'hermes-fixture', version: '1' } };

test('nhớ quyền: ping/initialize/tools/list/tools/call qua MCP không đọc lại RPC quyền CRM; authorityCacheTtlMs 0 đọc quyền thật mọi lượt', async t => {
  const f = fakeBackend(), http = await listening(t, { ...f.configuration, connectorOnly: true }), token = (await http.connect()).body.token;
  const count = since => ({ permission: f.calls.slice(since).filter(call => PERMISSION_READ(call.path)).length,
    user: f.calls.slice(since).filter(call => call.path === '/auth/v1/user').length });
  let at = f.calls.length;
  assert.equal((await http.mcp(token, 'ping')).status, 200);
  const build = count(at).permission;
  assert.ok(build >= 3, `one cold build reads context, directory, scope and capabilities (${build})`);
  at = f.calls.length;
  for (let n = 0; n < 5; n++) assert.equal((await http.mcp(token, 'ping')).status, 200);
  assert.deepEqual((await http.mcp(token, 'tools/list')).body.result.tools.map(tool => tool.name), ['crm_auth_context']);
  assert.equal((await http.mcp(token, 'initialize', INITIALIZE)).status, 200);
  assert.deepEqual(count(at), { permission: 0, user: 14 }, 'seven warm calls: no CRM permission RPC, the Auth session still verified twice each');
  at = f.calls.length;
  const called = await http.mcp(token, 'tools/call', { name: 'crm_auth_context', arguments: {} });
  assert.equal(called.body.result.isError, false);
  assert.deepEqual(count(at), { permission: 0, user: 2 }, 'tools/call reuses the remembered permissions, the Auth session is still verified at admission and after the audit');
  // Xem trước/gửi tin nhóm Zalo giữ authority gốc: đọc quyền thật dù bộ nhớ còn hạn (ở đây người dùng không có quyền nhóm ⇒ bị từ chối).
  at = f.calls.length;
  const preview = await http.mcp(token, 'tools/call', { name: 'crm_group_room_preview', arguments: { roomIds: [I.building], conversationIds: [I.scope] } });
  assert.equal(preview.body.result.isError, true); assert.equal(count(at).permission, build, 'group preview reads CRM permissions again');
  // Thu hẹp kết nối (epoch mới) có hiệu lực ngay ở tools/list, không chờ hết hạn nhớ.
  assert.equal((await http.browser('restrict', { connectionId: I.connection, expectedEpoch: 2, restrictions: { read: [], action: [] }, scopeIds: [] })).status, 200);
  assert.deepEqual((await http.mcp(token, 'tools/list')).body.result.tools, []);
  // Dịch vụ nghiệp vụ (đọc phòng) cũng dùng quyền đã nhớ: chính sách mới ⇒ một lượt đọc quyền thật, lượt sau không đọc lại.
  const r = fakeBackend(), rooms = await listening(t, r.configuration), roomToken = (await rooms.connect()).body.token;
  assert.equal((await rooms.mcp(roomToken, 'ping')).status, 200); r.grantRooms();
  // Chốt 1: đổi vai trò, quyền riêng hay phạm vi làm phiên bản quyền của công ty tăng ⇒ cũng đúng một lượt đọc quyền thật.
  for (const change of [() => {}, () => { r.read().joined.membership.authorizationVersion++; }]) {
    change();
    for (const permission of [build, 0]) {
      const since = r.calls.length;
      const listed = await rooms.mcp(roomToken, 'tools/call', { name: 'crm_available_rooms', arguments: { buildingName: 'House', limit: 100 } });
      assert.equal(listed.body.result.isError, false); assert.equal(r.calls.slice(since).filter(call => PERMISSION_READ(call.path)).length, permission);
    }
  }
  // Tắt bằng cấu hình: mỗi ping dựng authority đầy đủ hai lần như trước 28/10.
  const g = fakeBackend(), legacy = await listening(t, { ...g.configuration, connectorOnly: true, authorityCacheTtlMs: 0 });
  const legacyToken = (await legacy.connect()).body.token, legacyAt = g.calls.length;
  for (let n = 0; n < 3; n++) assert.equal((await legacy.mcp(legacyToken, 'ping')).status, 200);
  assert.equal(g.calls.slice(legacyAt).filter(call => PERMISSION_READ(call.path)).length, 3 * 2 * build);
  const legacyCall = g.calls.length;
  assert.equal((await legacy.mcp(legacyToken, 'tools/call', { name: 'crm_auth_context', arguments: {} })).body.result.isError, false);
  assert.ok(g.calls.slice(legacyCall).filter(call => PERMISSION_READ(call.path)).length >= 2 * build, 'ttl 0: tools/call reads at admission and after the audit');
  t.diagnostic(`permission RPC per authority build=${build}; warm ping/tools/list/initialize/tools/call=0; ttl 0: ${2 * build} per ping`);
});

// Chuyển một toà vào cụm của người dùng không làm tăng phiên bản quyền của công ty: SQL (quyền thật) nhận lệnh ở toà đó trong khi phạm
// vi đã nhớ chưa có nó. live = trạng thái sống của database.
function scopeChangeBackend() {
  const f = fakeBackend(), original = f.configuration.fetch, live = { buildings: [I.building], allowed: true, invalidRoom: null, writes: new Map() };
  const cap = allowed => ({ allowed, companyEnabled: allowed, buildingIds: allowed ? [...live.buildings] : [] });
  const envelope = permissions => { const { joined } = f.read(); return Response.json({ organizationId: I.org, userId: I.user, membershipId: I.member,
    authorizationVersion: joined.membership.authorizationVersion, isSuperadmin: false, policyVersion: joined.policy.version, permissions }); };
  const answer = (name, args) => {
    if (!f.read().joined) return undefined; // lúc kết nối: như một database chưa có các RPC này
    if (name === 'hermes_scope_buildings_v1') return Response.json([...live.buildings]);
    if (name === 'hermes_sale_capabilities_v1') return envelope(Object.fromEntries(SALE_ACTIONS.map(key => [key, cap(live.allowed)])));
    if (name === 'hermes_domain_capabilities_v1') return envelope(Object.fromEntries(DOMAIN_FAMILIES.v1.capabilities.map(key => [key, cap(key === 'leads.view')])));
    if (name === 'hermes_domain_read_v1') return Response.json({ organizationId: I.org, domain: 'leads', nextCursor: null, summary: { count: 1, byStatus: { B1_LEAD: 1 }, sum: {} },
      items: [{ id: id(40), name: 'Khách thử', status: 'B1_LEAD', buildingId: live.buildings.at(-1), buildingName: 'Toà', roomId: null, roomName: null, nextFollowUp: null }] });
    if (name !== 'hermes_sale_actions_v1') return undefined;
    const { p_operation: operation, p_input: input } = args;
    if (operation === 'patch' && !live.allowed) return Response.json({ code: '42501', message: 'denied', details: null, hint: null }, { status: 403 });
    if (operation === 'patch' && input.roomId === live.invalidRoom) return Response.json({ code: '22023', message: 'invalid', details: null, hint: null }, { status: 400 });
    if (operation === 'patch') live.writes.set(input.requestId, { id: input.roomId, roomId: input.roomId, buildingId: live.buildings.at(-1), revision: 'b'.repeat(32),
      state: 'UPDATED', receivedAmount: null, receipts: [], expiresAt: null, fields: ['rent_price'] });
    const receipt = live.writes.get(input.requestId) ?? null;
    return Response.json({ organizationId: I.org, requestId: input.requestId, operation: receipt && 'patch', outcome: receipt ? 'applied' : 'not_found', receipt });
  };
  f.configuration.fetch = async (url, options) => {
    const path = new URL(url).pathname, reply = answer(path.split('/').pop(), options.body ? JSON.parse(options.body) : {});
    if (reply === undefined) return original(url, options);
    f.calls.push({ path, options: { ...options } }); return reply;
  };
  return { ...f, live, async open(t, configuration = {}) {
    const http = await listening(t, { ...f.configuration, ...configuration }), token = (await http.connect()).body.token, { joined } = f.read();
    for (const grants of [joined.connection.restrictions, joined.policy]) { grants.read.push('leads.view'); grants.action.push(...SALE_ACTIONS); }
    joined.policy.version++; // chính sách mới: lượt đầu đọc quyền thật rồi nhớ
    /** Một lượt gọi MCP: [lỗi?, nội dung JSON, số RPC đọc quyền]. */
    return async (name, input) => {
      const at = f.calls.length, reply = (await http.mcp(token, ...(name === 'ping' ? ['ping'] : ['tools/call', { name, arguments: input }]))).body;
      const text = reply.result?.content?.[0]?.text;
      return [reply.result?.isError ?? false, text === undefined ? null : JSON.parse(text), f.calls.slice(at).filter(call => PERMISSION_READ(call.path)).length];
    };
  } };
}
const NEW_BUILDING = id(30), patchOf = n => ({ requestId: id(50 + n), roomId: id(60 + n), expectedRevision: 'a'.repeat(32), rent_price: 3000000 });

test('nhớ quyền: toà vừa vào cụm ⇒ lệnh SQL đã ghi báo chưa rõ đúng một lần, lượt hỏi trạng thái đọc quyền thật và trả đúng; lô Sale cũng vậy', async t => {
  for (const [write, status, input, seen, settled] of [
    ['room_patch', 'action_status', patchOf(1), value => [value.error, value.requestId], value => [value.outcome, value.receipt.buildingId]],
    ['bulk_patch', 'bulk_status', { requestId: id(49), items: [patchOf(1), patchOf(2)] }, value => value.items.map(item => item.outcome),
      value => value.items.map(item => item.outcome)]]) {
    const f = scopeChangeBackend(), call = await f.open(t), sale = (operation, value) => call('crm_sale_action', { operation, input: value });
    const [, , build] = await call('ping'); assert.ok(build >= 3, `one real read first (${build})`);
    f.live.buildings.push(NEW_BUILDING);
    const [failed, first, reads] = await sale(write, input);
    assert.deepEqual([failed, reads, f.live.writes.size], [write === 'room_patch', 0, 1], `${write}: SQL wrote once, under the remembered scope`);
    assert.deepEqual(seen(first), write === 'room_patch' ? ['sale_outcome_unknown', input.requestId] : ['unknown', 'not_attempted']);
    const ask = write === 'room_patch' ? { requestId: input.requestId } : { requestId: input.requestId, items: input.items.map(({ requestId, roomId }) => ({ requestId, roomId })) };
    for (const expected of [build, 0]) {
      const [refused, value, again] = await sale(status, ask);
      assert.deepEqual([refused, again], [false, expected], `${status}: one real permission read, then remembered`);
      assert.deepEqual(settled(value), write === 'room_patch' ? ['applied', NEW_BUILDING] : ['applied', 'not_found']);
    }
    assert.equal(f.live.writes.size, 1, 'nothing is written again');
  }
});

test('nhớ quyền: SQL từ chối vì quyền (42501, phiên bản không tăng) ⇒ lượt kế tiếp đọc quyền thật, với lệnh đơn lẫn từng phòng trong lô Sale', async t => {
  for (const [operation, input, refused] of [['room_patch', patchOf(1), value => value.error], ['bulk_patch', { requestId: id(49), items: [patchOf(1), patchOf(2)] },
    value => value.items.map(item => item.code).join()]]) {
    const f = scopeChangeBackend(), call = await f.open(t), [, , build] = await call('ping');
    f.live.allowed = false;
    const [, value, reads] = await call('crm_sale_action', { operation, input });
    assert.deepEqual([refused(value), reads, f.live.writes.size], [operation === 'room_patch' ? 'forbidden' : 'forbidden,forbidden', 0, 0]);
    assert.equal((await call('ping'))[2], build, `${operation}: the refusal dropped the remembered permissions`);
    assert.equal((await call('crm_sale_action', { operation, input }))[1].error, 'tool_not_available', 'the real read no longer offers the tool');
    assert.equal((await call('ping'))[2], 0);
  }
});

test('nhớ quyền: lô Sale có một phòng nhập sai (22023) ⇒ không phải lỗi quyền, mục nhớ giữ nguyên', async t => {
  const f = scopeChangeBackend(), call = await f.open(t); assert.ok((await call('ping'))[2] >= 3);
  f.live.invalidRoom = patchOf(1).roomId;
  const [failed, value, reads] = await call('crm_sale_action', { operation: 'bulk_patch', input: { requestId: id(49), items: [patchOf(1), patchOf(2)] } });
  assert.deepEqual([failed, value.items.map(item => item.outcome).join(), reads], [false, 'invalid,applied', 0]);
  assert.equal((await call('ping'))[2], 0, 'an invalid item says nothing about permissions');
});

test('nhớ quyền: đọc nhanh (readFastPath) gặp toà vừa vào cụm ⇒ từ chối một lần rồi đọc quyền thật, không chờ hết 5 phút của danh mục đọc', async t => {
  for (const readFastPath of [true, false]) {
    const f = scopeChangeBackend(), call = await f.open(t, { readFastPath });
    const [failed, , build] = await call('crm_read_leads', {}); assert.equal(failed, false); assert.ok(build >= 3);
    assert.deepEqual((await call('crm_read_leads', {})).filter((_value, index) => index !== 1), [false, 0]);
    f.live.buildings.push(NEW_BUILDING);
    const [refused, value, reads] = await call('crm_read_leads', {});
    assert.deepEqual([refused, value.error, reads], [true, 'backend_unavailable', 0], 'a building outside the remembered scope is never shown');
    const [again, page, real] = await call('crm_read_leads', {});
    assert.deepEqual([again, page.items?.[0]?.buildingId, real], [false, NEW_BUILDING, build], `readFastPath ${readFastPath}: the very next read is right`);
  }
});

test('nhớ quyền: làn gia hạn/refresh của host dùng lại quyền đã nhớ, kể cả sau khi phiên Auth được làm mới', async t => {
  const f = fakeBackend(), http = await listening(t, f.configuration), token = (await http.connect()).body.token;
  const reads = since => f.calls.slice(since).filter(call => PERMISSION_READ(call.path)).length, signal = () => new AbortController().signal;
  let at = f.calls.length; assert.equal((await http.mcp(token, 'ping')).status, 200); assert.ok(reads(at) >= 3, 'one cold build');
  at = f.calls.length;
  assert.equal((await http.resolveConnection(token, { signal: signal() })).connectionId, I.connection);
  assert.equal((await http.renewConnection(token, { signal: signal() })).status, 'renewed');
  const plain = http.beginConnectionMaintenance(token, { signal: signal() });
  assert.equal((await plain.result).status, 'renewed'); await plain.drained;
  assert.equal(reads(at), 0, 'discovery, renewal and maintenance (12 authority builds) reuse the remembered CRM read');
  f.nearSessionExpiry(); const refresh = arrangeRefresh(f);
  at = f.calls.length;
  assert.equal((await http.mcp(token, 'ping')).status, 200); assert.equal(reads(at), 0, '57 min later the entry still stands');
  const operation = http.beginConnectionMaintenance(token, { signal: signal() });
  assert.equal((await operation.result).status, 'renewed'); await operation.drained;
  assert.deepEqual(refresh.operations, ['acquire_refresh', 'dispatch_refresh', 'stage_refresh', 'publish_refresh']);
  assert.equal(reads(at), 0, 'a refreshed provider session (new revision and expiry) changes no permission');
  assert.equal((await http.mcp(token, 'ping')).status, 200); assert.equal(reads(at), 0);
  assert(f.calls.filter(call => call.path === '/auth/v1/user' && call.options.headers.authorization === `Bearer ${refresh.nextJwt}`).length >= 2);
  for (const authorityCacheTtlMs of [-1, 1, 59_999, 86_400_001, '1800000', null, 1.5]) {
    assert.throws(() => createHermesBackend({ ...f.configuration, authorityCacheTtlMs }), /invalid_backend_config/, JSON.stringify(authorityCacheTtlMs));
  }
});
