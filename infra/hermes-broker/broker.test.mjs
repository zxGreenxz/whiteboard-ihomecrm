import assert from 'node:assert/strict';
import test from 'node:test';
import { BrokerError, createBroker } from './broker.mjs';
import { MemoryConnectionStore, MemorySessionStore } from './stores.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { AUTHORITY_CONTEXT_CACHE } from './authority-context-cache.mjs';

const USER_A = '10000000-0000-4000-8000-000000000001';
const USER_B = '10000000-0000-4000-8000-000000000002';
const ORG_A = '20000000-0000-4000-8000-000000000001';
const ORG_B = '20000000-0000-4000-8000-000000000002';
const rights = { read: ['assistant.context.read', 'rooms.view'], action: ['rooms.edit'] };
const clone = (value) => structuredClone(value);
const error = (code) => (value) => value.code === code && value.message === code;
const context = (result) => JSON.parse(result.content[0].text);

function fixture(options = {}) {
  let now = 1_000_000;
  let verifyCount = 0;
  const states = new Map([['jwt-a', {
    userId: USER_A, isSuperadmin: false, activeOrganizationIds: [ORG_A], epoch: '1',
    permissions: clone(rights), companyCeilings: clone(rights),
    membership: { organizationId: ORG_A, status: 'ACTIVE', revokedAt: null, validFrom: null, validTo: null },
  }], ['jwt-b', {
    userId: USER_B, isSuperadmin: false, activeOrganizationIds: [ORG_B], epoch: '1',
    permissions: clone(rights), companyCeilings: clone(rights),
    membership: { organizationId: ORG_B, status: 'ACTIVE', revokedAt: null, validFrom: null, validTo: null },
  }]]);
  const auth = {
    async verifySession({ accessToken, signal }) {
      verifyCount += 1;
      await options.beforeVerify?.({ accessToken, signal });
      const state = states.get(accessToken);
      if (!state) throw new Error(`sensitive upstream ${accessToken}`);
      return { userId: state.userId, sessionId: accessToken, expiresAt: 2_000_000 };
    },
    async readAuthorization(input) {
      await options.beforeRead?.(input);
      return clone(states.get(input.accessToken));
    },
  };
  const broker = createBroker({ auth, clock: () => now, ...options.broker });
  return { broker, auth, states, verifyCount: () => verifyCount, advance: (ms) => { now += ms; },
    issue: (accessToken = 'jwt-a', organizationId = ORG_A, restrictions = rights) =>
      broker.issueConnection({ accessToken, organizationId, restrictions }) };
}

test('A/B contexts bind identity, company and stable separate assistant; model args cannot override', async () => {
  const f = fixture();
  const a = await f.issue(), b = await f.issue('jwt-b', ORG_B), again = await f.issue();
  const selfA = context(await f.broker.callTool(a.token, 'crm_auth_context', {}));
  const selfB = context(await f.broker.callTool(b.token, 'crm_auth_context', {}));
  assert.equal(selfA.userId, USER_A); assert.equal(selfA.organizationId, ORG_A);
  assert.equal(selfB.userId, USER_B); assert.equal(selfB.organizationId, ORG_B);
  assert.notEqual(selfA.assistantId, selfB.assistantId);
  assert.equal(a.connection.assistantId, again.connection.assistantId);
  assert.notEqual(a.token, again.token);
  await assert.rejects(f.issue('jwt-a', ORG_B), error('forbidden'));
  for (const args of [{ organizationId: ORG_B }, { userId: USER_B }, { rpc: 'copilot_available_rooms_v1' }, [], null]) {
    await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', args), error('invalid_request'));
  }
  await assert.rejects(f.broker.callTool(a.token, 'execute_sql', {}), error('tool_not_available'));
});

test('token store contains only digest; session secrets never appear in result or audit', async () => {
  const rows = [];
  const connectionStore = new MemoryConnectionStore();
  const originalCreate = connectionStore.create.bind(connectionStore);
  connectionStore.create = async (row) => { rows.push(clone(row)); await originalCreate(row); };
  const f = fixture({ broker: { connectionStore } });
  const a = await f.issue();
  const reply = await f.broker.callTool(a.token, 'crm_auth_context', {});
  assert.match(rows[0].tokenDigest, /^[a-f0-9]{64}$/);
  const exposed = JSON.stringify([rows, a.connection, reply, f.broker.auditReceipts()]);
  assert.ok(!exposed.includes(a.token)); assert.ok(!exposed.includes('jwt-a'));
  assert.equal(f.broker.auditReceipts().at(-1).outcome, 'prepared');
});

test('read and action ceilings intersect independently and restriction cannot regrant', async () => {
  const f = fixture();
  f.states.get('jwt-a').companyCeilings.action = [];
  const a = await f.issue('jwt-a', ORG_A, { read: ['assistant.context.read'], action: ['rooms.edit'] });
  assert.deepEqual(context(await f.broker.callTool(a.token, 'crm_auth_context', {})).permissions,
    { read: ['assistant.context.read'], action: [] });
  await assert.rejects(f.broker.restrictConnection(a.connection.id, rights), error('forbidden'));
  await f.broker.restrictConnection(a.connection.id, { read: [], action: [] });
  assert.deepEqual(await f.broker.listTools(a.token), { tools: [] });
  await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('tool_not_available'));
});

test('fresh permissions revoke access despite discovery and unchanged authorization epoch', async () => {
  const f = fixture(); const a = await f.issue();
  assert.equal((await f.broker.listTools(a.token)).tools.length, 1);
  f.states.get('jwt-a').permissions.read = [];
  await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('tool_not_available'));
});

test('ordinary ambiguous companies and superadmin without selected membership are rejected', async () => {
  const f = fixture(); const state = f.states.get('jwt-a');
  state.activeOrganizationIds = [ORG_A, ORG_B];
  await assert.rejects(f.issue(), error('forbidden'));
  state.isSuperadmin = true;
  const a = await f.issue();
  await assert.rejects(f.issue('jwt-a', ORG_B), error('forbidden'));
  state.isSuperadmin = false;
  await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('forbidden'));
});

test('membership revocation, future activation and expiry fail closed', async () => {
  for (const mutation of [
    (member) => { member.revokedAt = 999_999; },
    (member) => { member.status = 'SUSPENDED'; },
    (member) => { member.validFrom = 1_000_001; },
    (member) => { member.validTo = 1_000_000; },
  ]) {
    const f = fixture(); const a = await f.issue(); mutation(f.states.get('jwt-a').membership);
    await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('forbidden'));
  }
});

test('revoke during the post-read auth call withholds the prepared response', async () => {
  let reads = 0; let issued;
  const f = fixture({ beforeRead: async () => {
    reads += 1;
    if (reads === 3) await f.broker.revokeConnection(issued.connection.id);
  } });
  issued = await f.issue();
  await assert.rejects(f.broker.callTool(issued.token, 'crm_auth_context', {}), error('unauthorized'));
  assert.equal(f.broker.auditReceipts().at(-1).outcome, 'denied');
});

test('mid-flight permission and epoch changes both withhold old context', async () => {
  for (const mutation of [(state) => { state.permissions.action = []; }, (state) => { state.epoch = '2'; }]) {
    let reads = 0;
    const f = fixture({ beforeRead: async () => { if (++reads === 3) mutation(f.states.get('jwt-a')); } });
    const a = await f.issue();
    await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('context_changed'));
  }
});

test('authority changed while async audit waits is rechecked before returning prepared data', async () => {
  for (const mutate of [
    (state) => { state.epoch = 'after-audit'; },
    (state) => { state.permissions.read = []; },
    (state) => { state.membership.revokedAt = 1_000_000; },
  ]) {
    let reachedAudit, finishAudit;
    const reached = new Promise((resolve) => { reachedAudit = resolve; });
    const pending = new Promise((resolve) => { finishAudit = resolve; });
    const events = [];
    const f = fixture({ broker: { audit: async (event) => {
      events.push(event);
      if (event.outcome !== 'denied') { reachedAudit(); await pending; }
    } } });
    const a = await f.issue();
    const call = f.broker.callTool(a.token, 'crm_auth_context', {});
    await reached; mutate(f.states.get('jwt-a')); finishAudit();
    await assert.rejects(call, (error) => ['context_changed', 'forbidden'].includes(error.code));
    assert.equal(events.at(-1).outcome, 'denied');
    assert.equal(events[0].requestId, events.at(-1).requestId);
  }
});

test('contextVersion changes when current authority changes without losing identity', async () => {
  const f = fixture(); const a = await f.issue();
  const first = context(await f.broker.callTool(a.token, 'crm_auth_context', {}));
  f.states.get('jwt-a').epoch = '2';
  const second = context(await f.broker.callTool(a.token, 'crm_auth_context', {}));
  assert.equal(first.assistantId, second.assistantId);
  assert.notEqual(first.contextVersion, second.contextVersion);
});

test('stale, foreign, revoked, and expired credentials are rejected', async () => {
  const f = fixture(); const a = await f.issue();
  await assert.rejects(f.broker.listTools('jwt-a'), error('unauthorized'));
  await assert.rejects(f.broker.listTools(`hc_${'x'.repeat(43)}`), error('unauthorized'));
  f.advance(900_001);
  await assert.rejects(f.broker.listTools(a.token), error('unauthorized'));
  const g = fixture(); const b = await g.issue();
  await g.broker.revokeConnection(b.connection.id);
  await assert.rejects(g.broker.listTools(b.token), error('unauthorized'));
});

test('rate limit and concurrent admission happen before any expensive auth call', async () => {
  const f = fixture({ broker: { limits: { maxRequestsPerMinute: 1 } } }); const a = await f.issue();
  await f.broker.listTools(a.token); const count = f.verifyCount();
  await assert.rejects(f.broker.listTools(a.token), error('rate_limited'));
  assert.equal(f.verifyCount(), count);
  let resolve; let entered; let block = false;
  const waiting = new Promise((done) => { entered = done; });
  const g = fixture({ broker: { limits: { maxConcurrentCalls: 1 } }, beforeVerify: async () => {
    if (block) { entered(); await new Promise((done) => { resolve = done; }); }
  } });
  const b = await g.issue(); block = true;
  const first = g.broker.listTools(b.token); await waiting;
  const before = g.verifyCount();
  await assert.rejects(g.broker.listTools(b.token), error('busy'));
  assert.equal(g.verifyCount(), before);
  block = false; resolve(); await first;
});

test('rate windows slide: no burst at a minute boundary, tools/call has its own budget and a retry hint', async () => {
  const f = fixture({ broker: { limits: { maxRequestsPerMinute: 2 } } }); const a = await f.issue();
  await f.broker.listTools(a.token); f.advance(59_000); await f.broker.listTools(a.token);
  f.advance(1_500); await f.broker.listTools(a.token); // The first call left the window.
  const limited = await f.broker.listTools(a.token).then(() => assert.fail('fixed-window burst admitted'), value => value);
  assert(error('rate_limited')(limited)); assert.equal(limited.retryAfterMs, 58_500);
  f.advance(58_500); await f.broker.listTools(a.token);
  // Two calls just before a minute boundary and one just after: still two in the last 60 s.
  const h = fixture({ broker: { limits: { maxRequestsPerMinute: 2 } } }); const c = await h.issue();
  h.advance(19_000); await h.broker.listTools(c.token); h.advance(500); await h.broker.listTools(c.token);
  h.advance(1_000);
  await assert.rejects(h.broker.listTools(c.token), value => error('rate_limited')(value) && value.retryAfterMs === 58_500);
  const g = fixture({ broker: { limits: { maxRequestsPerMinute: 5, maxToolCallsPerMinute: 1 } } }); const b = await g.issue();
  await g.broker.callTool(b.token, 'crm_auth_context', {});
  const before = g.verifyCount();
  await assert.rejects(g.broker.callTool(b.token, 'crm_auth_context', {}), value => error('rate_limited')(value) && value.retryAfterMs === 60_000);
  assert.equal(g.verifyCount(), before, 'rejected before Auth');
  assert.equal((await g.broker.listTools(b.token)).tools.length, 1);
  g.advance(60_000); await g.broker.callTool(b.token, 'crm_auth_context', {});
  assert.throws(() => createBroker({ auth: f.auth, limits: { maxToolCallsPerMinute: 0 } }), /invalid_limits/);
});

test('outcome observer gets connection, operation and fixed code only, and can never change the result', async () => {
  const events = [];
  const f = fixture({ broker: { observe: event => { events.push(event); throw new Error('observer failure'); } } }); const a = await f.issue();
  assert.equal(context(await f.broker.callTool(a.token, 'crm_auth_context', {})).userId, USER_A);
  await assert.rejects(f.broker.callTool(a.token, 'execute_sql', {}), error('tool_not_available'));
  await assert.rejects(f.broker.listTools(`hc_${'z'.repeat(43)}`), error('unauthorized'));
  assert.deepEqual(events, [{ connectionId: a.connection.id, operation: 'tools/call' },
    { connectionId: a.connection.id, operation: 'tools/call', code: 'tool_not_available' }]);
  assert(events.every(Object.isFrozen));
  assert.throws(() => createBroker({ auth: f.auth, observe: 'audit' }), /invalid_observer/);
});

test('timeout aborts work, frees admission, and audit records timeout', async () => {
  let block = false;
  const f = fixture({ broker: { limits: { timeoutMs: 20, maxConcurrentCalls: 1 } }, beforeVerify: async ({ signal }) => {
    if (block) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  } });
  const a = await f.issue(); block = true;
  await assert.rejects(f.broker.listTools(a.token), error('timeout'));
  block = false;
  assert.equal((await f.broker.listTools(a.token)).tools.length, 1);
  assert.ok(f.broker.auditReceipts().some((entry) => entry.outcome === 'timeout'));
});

test('upstream errors and failed audit never return successful data or secret error text', async () => {
  const f = fixture(); const a = await f.issue(); f.states.delete('jwt-a');
  await assert.rejects(f.broker.listTools(a.token), error('backend_unavailable'));
  assert.ok(!JSON.stringify(f.broker.auditReceipts()).includes('sensitive'));
  const g = fixture({ broker: { audit: async () => { throw new Error('private audit key'); } } });
  const b = await g.issue();
  await assert.rejects(g.broker.callTool(b.token, 'crm_auth_context', {}), error('backend_unavailable'));
});

test('result size and maximum token lifetime are bounded', async () => {
  const f = fixture({ broker: { limits: { maxResultBytes: 32 } } }); const a = await f.issue();
  await assert.rejects(f.broker.callTool(a.token, 'crm_auth_context', {}), error('response_too_large'));
  assert.throws(() => createBroker({ auth: f.auth, limits: { tokenLifetimeMs: 900_001 } }), /unsafe_limits/);
});

test('late storage completion after timeout cleans credentials and connection', async () => {
  const connections = new MemoryConnectionStore(); const sessions = new MemorySessionStore();
  let stored; let credential; let release;
  const original = connections.create.bind(connections), put = sessions.put.bind(sessions);
  sessions.put = async (value) => { credential = await put(value); return credential; };
  connections.create = async (row) => { stored = row; await new Promise((done) => { release = done; }); await original(row); };
  const f = fixture({ broker: { connectionStore: connections, sessionStore: sessions, limits: { timeoutMs: 20 } } });
  await assert.rejects(f.issue(), error('timeout'));
  release(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await connections.get(stored.id), null);
  assert.equal(await sessions.get(credential), null);
});

function authorityFixture(options = {}) {
  const now = 1_000_000, calls = [], branded = new WeakSet();
  const connectionId = '30000000-0000-4000-8000-000000000001';
  const state = {
    row: { id: connectionId, assistantId: '40000000-0000-4000-8000-000000000001', userId: USER_A,
      organizationId: ORG_A, state: 'active', epoch: 2, expiresAt: now + 60_000, restrictions: clone(rights) },
    effective: clone(rights), policyEpoch: '1'.repeat(64), isSuperadmin: false, assistantScopeIds: [],
    scopesByPermission: Object.fromEntries([...rights.read, ...rights.action].map(key => [key, { buildingIds: [], cashbookIds: [] }])),
    contextVersion: '2'.repeat(64),
  };
  const authority = {
    async identifyConnection(value, { signal }) {
      calls.push({ operation: 'identify', value, signal });
      return options.identify ? options.identify(state, signal) : { connectionId };
    },
    async resolve(value, { signal, [AUTHORITY_CONTEXT_CACHE]: remembered = false }) {
      calls.push({ operation: 'resolve', value, signal, remembered }); await options.beforeResolve?.(state, signal);
      const result = clone(state); options.mutate?.(result); branded.add(result); return result;
    },
    async checkUnchanged(value, before, { signal, [AUTHORITY_CONTEXT_CACHE]: remembered = false }) {
      calls.push({ operation: 'check', value, signal, remembered });
      if (!branded.has(before) || before.contextVersion !== state.contextVersion) throw new BrokerError('context_changed');
      return options.check?.(before);
    },
  };
  const broker = createBroker({ authority, clock: () => now, ...options.broker });
  return { state, calls, authority, broker, token: `hc_${'a'.repeat(43)}`, connectionId };
}

test('injected authority reuses dispatcher and forwards branded receipt; P1 stores and controls are unused', async () => {
  const unreachable = new Proxy({}, { get() { throw new Error('legacy dependency must not run'); } });
  const f = authorityFixture({ broker: { auth: unreachable, sessionStore: unreachable, connectionStore: unreachable, assistantStore: unreachable } });
  const result = context(await f.broker.callTool(f.token, 'crm_auth_context', {}));
  assert.equal(result.contextVersion, f.state.contextVersion);
  assert.deepEqual(result.permissions, rights);
  assert.deepEqual(f.calls.map(call => call.operation), ['identify', 'resolve', 'check']);
  assert(f.calls.every(call => call.value === f.token && call.signal instanceof AbortSignal));
  assert.deepEqual(Object.keys(result).sort(), ['assistantId', 'contextVersion', 'organizationId', 'permissions', 'userId']);
  assert.equal((await f.broker.authenticate(f.token)).id, f.connectionId);
  assert.equal((await f.broker.listTools(f.token)).tools[0].name, 'crm_auth_context');
  for (const call of [() => f.broker.issueConnection({}), () => f.broker.revokeConnection(f.connectionId),
    () => f.broker.restrictConnection(f.connectionId, {})]) await assert.rejects(call(), error('forbidden'));
  await assert.rejects(f.broker.callTool(f.token, 'copilot_available_rooms_v1', {}), error('tool_not_available'));
  for (const bad of [null, {}, { resolve() {}, checkUnchanged() {} }]) {
    assert.throws(() => createBroker({ authority: bad }), /trusted_authority_adapter_required/);
  }
});

// B5d (21/10): with the domain mount's directory port, crm_auth_context also reports the company name and the
// buildings (id, name, code) of the widest read scope — read after the audit receipt and before the post-audit
// authority check, through the mount (asker JWT, RLS). Without the port the answer keeps its five keys (above).
test('crm_auth_context adds organizationName and the buildings of the widest read scope through the domain directory port', async () => {
  const BUILDING = '50000000-0000-4000-8000-000000000001', OTHER = '50000000-0000-4000-8000-000000000002', seen = [];
  const scope = createDependencyScope();
  const domains = { async prepareDomain() { return Object.freeze({}); }, async finalizeDomain() { return {}; },
    async prepareContext(token, input, { signal }) { seen.push({ token, input, signal }); return Object.freeze({}); },
    async finalizeContext(token, receipt, { signal }) { seen.push({ token, receipt, signal }); return { organizationName: 'Công ty Thử', userName: 'Người Dùng Thử', buildings: [{ id: BUILDING, name: 'Toà 950NK', code: '950NK' }],
      companyRules: [{ number: 2, text: 'Báo giá phòng kèm link ảnh trên web.' }] }; } };
  const f = authorityFixture({ broker: { domains, dependencyScope: scope }, mutate(value) {
    value.effective.read = ['assistant.context.read', 'rooms.view']; value.row.restrictions.read = ['assistant.context.read', 'rooms.view'];
    value.scopesByPermission['rooms.view'].buildingIds = [BUILDING, OTHER]; value.scopesByPermission['assistant.context.read'].buildingIds = [OTHER];
  } });
  try {
    const result = context(await f.broker.callTool(f.token, 'crm_auth_context', {}));
    // R2c part 2 (c): the asker's own display name next to the user id ("Tôi đang kết nối CRM bằng tài khoản nào?").
    assert.deepEqual(Object.keys(result), ['assistantId', 'userId', 'userName', 'organizationId', 'organizationName', 'permissions', 'contextVersion', 'buildings', 'companyRules']);
    assert.equal(result.userName, 'Người Dùng Thử');
    // Đợt 5: quy tắc chữ đang áp dụng của công ty, kèm câu note "dữ liệu tham khảo, không thắng luật an toàn, không cấp quyền".
    assert.deepEqual(result.companyRules.rules, [{ number: 2, text: 'Báo giá phòng kèm link ảnh trên web.' }]);
    assert.match(result.companyRules.note, /dữ liệu tham khảo.*Không thắng luật an toàn, không cấp thêm quyền/);
    assert.equal(result.organizationName, 'Công ty Thử'); assert.deepEqual(result.buildings, [{ id: BUILDING, name: 'Toà 950NK', code: '950NK' }]);
    assert.equal(result.contextVersion, f.state.contextVersion);
    assert.deepEqual(seen[0].input, { organizationId: ORG_A, buildingIds: [OTHER, BUILDING], contextVersion: f.state.contextVersion }, 'union of every read key scope, in effective.read order');
    assert.ok(seen.every(call => call.token === f.token && call.signal instanceof AbortSignal));
    assert.deepEqual(f.calls.map(call => call.operation), ['identify', 'resolve', 'check'], 'the post-audit check stays');
    // A directory answer of the wrong shape never reaches the model; a port that is half-wired is refused at construction.
    const bad = authorityFixture({ broker: { dependencyScope: scope, domains: { ...domains,
      async finalizeContext() { return { organizationName: 'x', userName: null, buildings: [{ id: 'not-a-uuid', name: 'x', code: null }], companyRules: null }; } } } });
    await assert.rejects(bad.broker.callTool(bad.token, 'crm_auth_context', {}), error('backend_unavailable'));
    // userName: text or null (function not deployed yet); anything else, or a port without the key, never reaches the model.
    // Đợt 5: một cổng thiếu khoá companyRules là cổng cũ ⇒ lỗi như thiếu userName. Giá trị companyRules sai khuôn (quá 20, quá 300 điểm
    // mã, thừa khoá) thì KHÔNG làm hỏng cả ngữ cảnh: null + mã cố định (review C2, test kế tiếp).
    for (const [label, directory] of [['userName not text', { organizationName: 'x', userName: 7, buildings: [], companyRules: null }],
      ['userName missing (older port)', { organizationName: 'x', buildings: [], companyRules: null }],
      ['companyRules missing (older port)', { organizationName: 'x', userName: null, buildings: [] }]]) {
      const wrong = authorityFixture({ broker: { dependencyScope: scope, domains: { ...domains, async finalizeContext() { return directory; } } } });
      await assert.rejects(wrong.broker.callTool(wrong.token, 'crm_auth_context', {}), error('backend_unavailable'), label);
    }
    const absent = authorityFixture({ broker: { dependencyScope: scope, domains: { ...domains, async finalizeContext() { return { organizationName: null, userName: null, buildings: null, companyRules: null }; } } },
      mutate(value) { value.effective.read = ['assistant.context.read', 'rooms.view']; value.row.restrictions.read = ['assistant.context.read', 'rooms.view'];
        value.scopesByPermission['rooms.view'].buildingIds = [BUILDING]; } });
    const degraded = context(await absent.broker.callTool(absent.token, 'crm_auth_context', {}));
    assert.deepEqual([degraded.userName, degraded.companyRules], [null, null], 'SQL not deployed: null, not an error');
    assert.throws(() => createBroker({ authority: f.authority, dependencyScope: scope, domains: { ...domains, finalizeContext: undefined } }), /trusted_domain_service_required/);
  } finally { await scope.close(); }
});

// Review C2 (Đợt 5): SQL, web và validateActionParams đếm 300 ký tự của quy tắc theo ĐIỂM MÃ; connector đếm .length UTF-16 thì một quy tắc
// 300 ký tự có 5 emoji (305 đơn vị) được quản trị duyệt làm crm_auth_context của MỌI người trong công ty trả backend_unavailable.
// Chữ giả: 295 chữ tiếng Việt + 5 emoji ngoài BMP (mỗi emoji hai đơn vị UTF-16).
const RULE_EMOJI = '🏠🔑📸🧾💧';
const ruleOf = points => [...'Khách báo đã chuyển khoản thì xin ảnh biên lai rồi mới xác nhận. '.normalize('NFC').repeat(8)]
  .slice(0, points - [...RULE_EMOJI].length).join('') + RULE_EMOJI;

test('review C2: companyRules counts code points (300 with emoji arrive whole); a malformed list or a failed read gives companyRules null with the fixed code company_rules_unavailable in tool_call_timing, never a failed crm_auth_context', async () => {
  const BUILDING = '50000000-0000-4000-8000-000000000001', BUILDINGS = [{ id: BUILDING, name: 'Toà 950NK', code: '950NK' }];
  const RULE_300 = ruleOf(300), RULE_301 = ruleOf(301);
  assert.deepEqual([[...RULE_300].length, RULE_300.length, [...RULE_301].length], [300, 305, 301]);
  const scope = createDependencyScope(), logs = [], events = [];
  const directory = companyRules => ({ organizationName: 'Công ty Thử', userName: 'Người Dùng Thử', buildings: structuredClone(BUILDINGS), companyRules });
  const make = finalizeContext => authorityFixture({ broker: { dependencyScope: scope, callLog: record => { logs.push(record); }, observe: event => { events.push(event); },
    domains: { async prepareDomain() { return Object.freeze({}); }, async finalizeDomain() { return {}; }, async prepareContext() { return Object.freeze({}); }, finalizeContext } } });
  const ask = async f => { logs.length = 0; events.length = 0; return context(await f.broker.callTool(f.token, 'crm_auth_context', {})); };
  try {
    const whole = await ask(make(async () => directory([{ number: 1, text: RULE_300 }, { number: 2, text: 'Báo giá phòng kèm link ảnh 📸' }])));
    assert.deepEqual(whole.companyRules.rules, [{ number: 1, text: RULE_300 }, { number: 2, text: 'Báo giá phòng kèm link ảnh 📸' }], '300 code points (305 UTF-16 units) arrive whole');
    assert.deepEqual([logs.length, logs[0].outcome, logs[0].code], [1, 'ok', null]);
    // 300 điểm mã toàn emoji (600 đơn vị UTF-16) vẫn là 300 ký tự.
    assert.equal((await ask(make(async () => directory([{ number: 1, text: '🏠'.repeat(300) }])))).companyRules.rules[0].text, '🏠'.repeat(300));
    for (const [label, finalizeContext] of [
      ['text of 301 code points', async () => directory([{ number: 1, text: RULE_301 }])],
      ['301 emoji', async () => directory([{ number: 1, text: '🏠'.repeat(301) }])],
      ['rule with an extra field', async () => directory([{ number: 1, text: 'Quy tắc giả kèm ảnh 🏠', status: 'active' }])],
      ['21 rules', async () => directory(Array.from({ length: 21 }, (_, i) => ({ number: i + 1, text: `Quy tắc giả ${i + 1} 🔑` })))],
      ['not a list', async () => directory({ rules: [] })],
      ['empty text', async () => directory([{ number: 1, text: '' }])],
      ['number not positive', async () => directory([{ number: 0, text: 'Quy tắc giả kèm ảnh 🏠' }])],
      // Cổng (domain-mount.mjs) đã hạ một lần đọc hỏng xuống null và báo qua onCompanyRulesUnavailable.
      ['read failed in the port', async (_token, _receipt, { onCompanyRulesUnavailable }) => { onCompanyRulesUnavailable(); return directory(null); }],
      ['port signals and still returns a list', async (_token, _receipt, { onCompanyRulesUnavailable }) => { onCompanyRulesUnavailable(); return directory([{ number: 1, text: 'Quy tắc giả kèm ảnh 🏠' }]); }]]) {
      const f = make(finalizeContext), result = await ask(f);
      assert.equal(result.companyRules, null, label);
      assert.deepEqual([result.organizationName, result.userName, result.buildings, result.userId], ['Công ty Thử', 'Người Dùng Thử', BUILDINGS, USER_A], `${label}: the rest of the context is unchanged`);
      assert.deepEqual([logs.length, logs[0].tool, logs[0].outcome, logs[0].code], [1, 'crm_auth_context', 'ok', 'company_rules_unavailable'], label);
      assert.deepEqual(events, [{ connectionId: f.connectionId, operation: 'tools/call' }], `${label}: a successful call; health records no error`);
      const trace = JSON.stringify([logs, events, f.broker.auditReceipts()]);
      for (const text of ['Quy tắc giả', 'Khách báo', '🏠']) assert.equal(trace.includes(text), false, `${label}: no rule content in any trace`);
    }
    // Hàm SQL chưa có (null, cổng không báo): null nhưng không phải hỏng ⇒ không có mã.
    assert.equal((await ask(make(async () => directory(null)))).companyRules, null);
    assert.equal(logs[0].code, null, 'an absent function is not a failure');
    // Lỗi của cổng (huỷ / hết giờ / mất quyền mà domain-mount giữ là lỗi) vẫn là lỗi của cả lời gọi, như trước.
    for (const code of ['timeout', 'forbidden', 'backend_unavailable']) {
      const failing = make(async () => { throw new BrokerError(code); });
      await assert.rejects(failing.broker.callTool(failing.token, 'crm_auth_context', {}), error(code));
    }
  } finally { await scope.close(); }
});

test('injected identity shape and scopes are checked before any handler prepares data', async () => {
  for (const mutate of [
    value => { value.accessToken = 'PRIVATE'; }, value => { value.row.credentialRef = USER_B; },
    value => { value.row.userId = 'wrong'; }, value => { value.row.epoch = NaN; },
    value => { value.row.state = 'revoked'; }, value => { value.contextVersion = 'not-an-attestation'; },
    value => { value.effective.read = new Array(1); }, value => { value.effective.read.push('rooms.view'); },
    value => { value.effective.action.push('outside.restrictions'); }, value => { value.effective.extra = []; },
    value => { delete value.policyEpoch; }, value => { value.isSuperadmin = 'true'; },
    value => { value.assistantScopeIds = ['*']; }, value => { value.scopesByPermission = {}; },
    value => { value.scopesByPermission['rooms.view'].buildingIds = new Array(1); },
    value => { value.scopesByPermission['rooms.view'].scopeIds = []; },
  ]) {
    const f = authorityFixture({ mutate });
    await assert.rejects(f.broker.callTool(f.token, 'crm_auth_context', {}), error('backend_unavailable'));
    assert.deepEqual(f.calls.map(call => call.operation), ['identify', 'resolve']);
    assert(!f.broker.auditReceipts().some(receipt => receipt.outcome === 'prepared'));
  }
  const expired = authorityFixture({ mutate: value => { value.row.expiresAt = 1_000_000; } });
  await assert.rejects(expired.broker.authenticate(expired.token), error('unauthorized'));
  for (const identified of [null, {}, { connectionId: 'wrong' }, { connectionId: USER_A, accessToken: 'PRIVATE' }]) {
    const f = authorityFixture({ identify: () => identified });
    await assert.rejects(f.broker.listTools(f.token), error('backend_unavailable'));
    assert.deepEqual(f.calls.map(call => call.operation), ['identify']);
  }
});

test('resolved connection cannot switch away from the id whose quota was reserved', async () => {
  const f = authorityFixture({ mutate: value => { value.row.id = USER_B; }, broker: { limits: { maxRequestsPerMinute: 1 } } });
  await assert.rejects(f.broker.callTool(f.token, 'crm_auth_context', {}), error('context_changed'));
  assert(!f.broker.auditReceipts().some(receipt => receipt.outcome === 'prepared'));
  await assert.rejects(f.broker.listTools(f.token), error('rate_limited'));
  assert.equal(f.calls.filter(call => call.operation === 'resolve').length, 1);
});

test('injected quota reservation blocks expensive resolve before rate and concurrent overrun', async () => {
  const f = authorityFixture({ broker: { limits: { maxRequestsPerMinute: 1 } } });
  await f.broker.listTools(f.token);
  await assert.rejects(f.broker.listTools(f.token), error('rate_limited'));
  assert.equal(f.calls.filter(call => call.operation === 'resolve').length, 1);
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const g = authorityFixture({ broker: { limits: { maxConcurrentCalls: 1 } }, beforeResolve: async () => { entered(); await blocked; } });
  const first = g.broker.listTools(g.token); await ready;
  await assert.rejects(g.broker.listTools(g.token), error('busy'));
  assert.equal(g.calls.filter(call => call.operation === 'resolve').length, 1);
  release(); await first;
});

test('injected timeout aborts resolve, prevents late audit, and releases admission', async () => {
  let settle, slow = true;
  const f = authorityFixture({ broker: { limits: { timeoutMs: 20, maxConcurrentCalls: 1 } },
    beforeResolve: async () => { if (slow) await new Promise(resolve => { settle = resolve; }); } });
  await assert.rejects(f.broker.listTools(f.token), error('timeout'));
  assert(f.calls.every(call => call.signal.aborted));
  slow = false; settle(); await new Promise(resolve => setImmediate(resolve));
  assert(!f.broker.auditReceipts().some(receipt => receipt.outcome === 'prepared'));
  assert.equal((await f.broker.listTools(f.token)).tools.length, 1);
});

test('injected postcheck cannot signal denial as a successful false result', async () => {
  const f = authorityFixture({ check: () => false });
  await assert.rejects(f.broker.callTool(f.token, 'crm_auth_context', {}), error('backend_unavailable'));
  assert.equal(f.broker.auditReceipts().at(-1).outcome, 'denied');
});

const BUILDING = '50000000-0000-4000-8000-000000000001';
const ROOM_SCOPE = '60000000-0000-4000-8000-000000000001';

test('nhớ quyền: ping, tools/list, tools/call, danh bạ và trạng thái nhóm khai cờ dùng lại; xem trước và gửi tin nhóm Zalo đọc quyền thật', async t => {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const f = authorityFixture(), refuse = async () => { throw new BrokerError('forbidden'); };
  for (const [kind, key] of [['read', 'chat_zalo.view'], ['action', 'chat_zalo.send']]) {
    f.state.effective[kind].push(key); f.state.row.restrictions[kind].push(key); f.state.scopesByPermission[key] = { buildingIds: [], cashbookIds: [] };
  }
  f.state.assistantScopeIds = [ROOM_SCOPE]; f.state.scopesByPermission['rooms.view'].buildingIds = [BUILDING];
  const service = Object.freeze(Object.fromEntries(['prepareGroupDirectory', 'finalizeGroupDirectory', 'finalizeGroupSendStatus',
    'prepareGroupRoomPreview', 'finalizeGroupRoomPreview', 'finalizeGroupRoomSend'].map(key => [key, refuse])));
  const broker = createBroker({ authority: f.authority, clock: () => 1_000_000, dependencyScope: scope,
    roomReads: { prepareAvailableRooms: refuse, finalizeAvailableRooms: refuse },
    externalGroups: { authority: f.authority, createService: () => service } });
  const flags = async work => { f.calls.length = 0; await work(); return f.calls.filter(call => call.operation !== 'identify').map(call => call.remembered); };
  const denied = (name, args) => () => assert.rejects(broker.callTool(f.token, name, args), error('forbidden'));
  assert.deepEqual(await flags(() => broker.authenticate(f.token)), [true, true]);
  assert.deepEqual(await flags(() => broker.listTools(f.token)), [true, true]);
  assert.deepEqual(await flags(() => broker.callTool(f.token, 'crm_auth_context', {})), [true, true]);
  assert.deepEqual(await flags(denied('crm_available_rooms', {})), [true]);
  assert.deepEqual(await flags(denied('crm_group_directory', {})), [true]);
  assert.deepEqual(await flags(denied('crm_group_send_status', { dispatchId: ROOM_SCOPE })), [true]);
  assert.deepEqual(await flags(() => assert.rejects(broker.authorizeVoucherPhoto(f.token), error('forbidden'))), [true]);
  const selection = { roomIds: [BUILDING], conversationIds: [ROOM_SCOPE] };
  assert.deepEqual(await flags(denied('crm_group_room_preview', selection)), [false]);
  assert.deepEqual(await flags(denied('crm_group_room_send', { ...selection, requestId: ROOM_SCOPE })), [false]);
});

function roomPayload() {
  return { source: 'hermes_sale_listing_rooms_v1', readAt: new Date(1_000_000).toISOString(), currency: 'VND',
    completeness: 'complete', listing: 'published', notice: null, publishedPages: 1, totalInSnapshot: 2, offset: 0, nextOffset: null, salePolicies: ['Chính sách thử'],
    buildings: [{ id: BUILDING, name: 'House A', code: 'A', address: 'Đường Thử', contact: { name: 'Hotline thử', phone: '0900000001' } }],
    rooms: [{ id: '70000000-0000-4000-8000-000000000001', code: '101', name: '101',
      building: { id: BUILDING, name: 'House A', code: 'A' }, floor: 1, areaM2: 20, priceVnd: 3000000, rentVnd: 3000000,
      depositVnd: 3000000, status: 'free', availability: { kind: 'ready', label: 'Trống sẵn', availableOn: null },
      statusLines: ['TRỐNG SẴN'], roomType: 'Phòng 20m²', amenities: null, salePolicy: null },
    { id: '70000000-0000-4000-8000-000000000002', code: '102', name: '102',
      building: { id: BUILDING, name: 'House A', code: 'A' }, floor: 1, areaM2: 20, priceVnd: 2900000, rentVnd: 3000000,
      depositVnd: 3000000, status: 'pass', availability: { kind: 'pass', label: 'Khách pass phòng · Liên hệ admin iHome mở cửa', availableOn: null },
      statusLines: ['KHÁCH PASS PHÒNG', 'LIÊN HỆ ADMIN IHOME MỞ CỬA'], roomType: 'Phòng 20m²', amenities: 'Máy lạnh', salePolicy: 'Thử' }] };
}
function roomsFixture(options = {}) {
  const events = [], prepared = new WeakSet(); let f, captured;
  const roomReads = {
    async prepareAvailableRooms(token, input, { signal }) {
      assert.equal(token, f.token); assert(signal instanceof AbortSignal); events.push('prepare'); captured = input;
      await options.prepare?.(f, signal);
      const value = Object.freeze(options.badReceipt ?? {}); prepared.add(value); return value;
    },
    async finalizeAvailableRooms(token, receipt, { signal, useInitialAdmission }) {
      assert.equal(useInitialAdmission, true);
      assert.equal(token, f.token); assert(prepared.has(receipt)); prepared.delete(receipt); events.push('final');
      assert(signal instanceof AbortSignal); await options.final?.(f, signal);
      return options.result ? options.result() : roomPayload();
    },
  };
  f = authorityFixture({ beforeResolve: options.beforeResolve, check: () => { events.push('check'); return options.check?.(f); },
    broker: { roomReads, ...options.broker, audit: async event => {
      events.push(event.outcome); await options.audit?.(event, f);
    } } });
  f.state.assistantScopeIds = [ROOM_SCOPE]; f.state.scopesByPermission['rooms.view'].buildingIds = [BUILDING];
  return { ...f, roomReads, events, input: () => captured };
}

test('room discovery requires the explicit durable service, current read capability and both scope namespaces', async () => {
  const f = roomsFixture();
  const tools = (await f.broker.listTools(f.token)).tools;
  assert.deepEqual(tools.map(value => value.name), ['crm_auth_context', 'crm_available_rooms']);
  assert.equal(tools[1].inputSchema.additionalProperties, false); assert.equal(tools[1].inputSchema.properties.limit.maximum, 100);
  assert.equal(tools[1].annotations.readOnlyHint, true);
  for (const change of [value => { value.effective.read = ['assistant.context.read']; },
    value => { value.assistantScopeIds = []; }, value => { value.scopesByPermission['rooms.view'].buildingIds = []; }]) {
    const g = roomsFixture(); change(g.state);
    assert.deepEqual((await g.broker.listTools(g.token)).tools.map(value => value.name), ['crm_auth_context']);
    await assert.rejects(g.broker.callTool(g.token, 'crm_available_rooms', {}), error('tool_not_available'));
    assert(!g.events.includes('prepare'));
  }
  const p1 = fixture(); assert.throws(() => createBroker({ auth: p1.auth, roomReads: f.roomReads }), /trusted_durable_room_service_required/);
  const noService = authorityFixture();
  await assert.rejects(noService.broker.callTool(noService.token, 'crm_available_rooms', {}), error('tool_not_available'));
});

test('direct room preparation and awaited audit precede receipt consumption without repeated authority checks', async () => {
  const f = roomsFixture();
  assert.deepEqual(context(await f.broker.callTool(f.token, 'crm_available_rooms', {})), roomPayload());
  assert.deepEqual(f.events, ['prepare', 'prepared', 'final']);
  assert.deepEqual(f.input(), { buildingName: '', offset: 0, limit: 50 }); assert(Object.isFrozen(f.input()));
  const exposed = JSON.stringify([f.broker.auditReceipts(), roomPayload()]); assert(!exposed.includes(f.token));
});

test('toà ngoài phạm vi đã nhớ ⇒ vẫn từ chối kết quả đọc phòng nhưng bỏ quyền đã nhớ; kết quả sai khuôn khác thì giữ', async () => {
  const run = async change => {
    const forgotten = [], f = roomsFixture({ result: () => { const value = roomPayload(); change(value); return value; },
      broker: { authorityCache: { forget: token => forgotten.push(token) } } });
    await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', {}), error('backend_unavailable'));
    return forgotten.map(token => token === f.token);
  };
  assert.deepEqual(await run(value => { value.buildings.push({ ...value.buildings[0], id: ROOM_SCOPE, code: 'B' }); }), [true]);
  assert.deepEqual(await run(value => { value.currency = 'USD'; }), []);
  assert.deepEqual(await run(value => { value.buildings[0].id = 'not-a-uuid'; }), []);
});

test('room arguments reject scope/RPC/field overrides and snapshot filters before admission awaits', async () => {
  for (const args of [null, [], { organizationId: ORG_B }, { fields: ['*'] }, { rpc: 'arbitrary' }, { buildingIds: [USER_B] },
    { limit: 1.5 }, { limit: '100' }, { offset: -1 }, { offset: 2001 }, { offset: 1.5 }, { buildingName: 'x'.repeat(121) },
    Object.defineProperty({}, 'limit', { enumerable: true, get() { throw new Error('private'); } })]) {
    const f = roomsFixture(); await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', args), error('invalid_request'));
    assert(!f.events.includes('prepare')); assert(f.events.includes('denied'));
  }
  // B1c (20/10): a read tool clamps an integer limit outside 1..100 to the bound before its validator (tool-argument-shape);
  // offset, non-integer limits and accessors above are still rejected.
  const capped = roomsFixture();
  await capped.broker.callTool(capped.token, 'crm_available_rooms', { limit: 101 });
  assert.deepEqual(capped.input(), { buildingName: '', offset: 0, limit: 100 });
  const floored = roomsFixture({ result: () => { const value = roomPayload(); value.rooms = value.rooms.slice(0, 1); value.nextOffset = 1; return value; } });
  await floored.broker.callTool(floored.token, 'crm_available_rooms', { limit: 0 });
  assert.deepEqual(floored.input(), { buildingName: '', offset: 0, limit: 1 });
  const args = { buildingName: 'House', limit: 1 };
  const f = roomsFixture({ beforeResolve: async () => { args.buildingName = 'Other'; args.limit = 100; },
    result: () => { const value = roomPayload(); value.rooms = value.rooms.slice(0, 1); value.nextOffset = 1; return value; } });
  await f.broker.callTool(f.token, 'crm_available_rooms', args);
  assert.deepEqual(f.input(), { buildingName: 'House', offset: 0, limit: 1 });
});

test('direct rooms finish on initial admission after audit-time changes; failed audit still suppresses disclosure', async () => {
  const changed = roomsFixture({ audit: async (event, f) => { if (event.outcome === 'prepared') f.state.contextVersion = '3'.repeat(64); } });
  assert.deepEqual(context(await changed.broker.callTool(changed.token, 'crm_available_rooms', {})), roomPayload());
  assert.deepEqual(changed.events, ['prepare', 'prepared', 'final']);
  const failed = roomsFixture({ audit: async () => { throw new Error('PRIVATE audit'); } });
  await assert.rejects(failed.broker.callTool(failed.token, 'crm_available_rooms', {}), error('backend_unavailable'));
  assert(!failed.events.includes('final'));
});

test('a receipt finalizer rejection still wins after successful audit', async () => {
  for (const code of ['context_changed', 'forbidden', 'unauthorized']) {
    const f = roomsFixture({ final: async () => { throw new BrokerError(code); } });
    await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', {}), error(code));
    assert.deepEqual(f.events, ['prepare', 'prepared', 'final', 'denied']);
  }
});

test('room result rejects fields outside its protocol, foreign buildings and invalid pagination without leaking data', async () => {
  for (const mutate of [value => { value.accessToken = 'PRIVATE'; }, value => { value.rooms[0].contact = 'PRIVATE'; },
    value => { value.rooms[0].building.id = USER_B; }, value => { value.rooms[0].availability.note = 'PRIVATE'; },
    value => { value.rooms[0].status = 'pass'; }, value => { value.rooms[1].availability.kind = 'ready'; },
    value => { value.rooms[0].status = 'rented'; }, value => { value.rooms[0].availability.availableOn = '2026-02-30'; },
    value => { value.source = 'copilot_available_rooms_v1'; }, value => { value.buildings = []; },
    value => { value.buildings[0].contact.secret = 'PRIVATE'; }, value => { value.buildings.push({ ...value.buildings[0], id: USER_B }); },
    value => { value.rooms[1].statusLines = []; }, value => { value.rooms[1].salePolicy = 'x'.repeat(601); },
    value => { value.rooms[0].priceVnd = -1; }, value => { value.publishedPages = '1'; }, value => { value.salePolicies = [1]; },
    value => { value.listing = 'no_sale_page'; }, value => { value.notice = 'PRIVATE'; }, value => { value.publishedPages = 0; },
    value => { value.totalInSnapshot = 3; }, value => { value.nextOffset = 1; },
    value => { value.rooms.toJSON = () => ({ accessToken: 'PRIVATE' }); }]) {
    const f = roomsFixture({ result: () => { const value = roomPayload(); mutate(value); return value; } });
    await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', {}), error('backend_unavailable'));
    assert.equal(f.events.at(-1), 'denied');
  }
  const f = roomsFixture({ badReceipt: { accessToken: 'PRIVATE' } });
  await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', {}), error('backend_unavailable'));
  assert(!f.events.includes('prepared')); assert(!f.events.includes('final'));
});

test('J5: the direct room tool accepts the B3 page source with an exact total above the legacy cap and the 2000 paging ceiling', async () => {
  const page = (offset, limit, total, source = 'hermes_available_rooms_page_v1') => {
    const value = roomPayload(); value.source = source; value.totalInSnapshot = total; value.completeness = total > 2000 ? 'source_capped' : 'complete';
    value.offset = offset; value.nextOffset = offset + limit < total && offset + limit <= 2000 ? offset + limit : null;
    value.rooms = value.rooms.slice(0, Math.min(limit, Math.max(0, total - offset))); return value;
  };
  for (const [args, total, nextOffset] of [[{ limit: 2 }, 2500, 2], [{ offset: 2000, limit: 2 }, 2500, null], [{ offset: 1998, limit: 2 }, 2500, 2000], [{ limit: 2 }, 2, null]]) {
    const f = roomsFixture({ result: () => page(args.offset ?? 0, args.limit, total) });
    const value = context(await f.broker.callTool(f.token, 'crm_available_rooms', args));
    assert.deepEqual([value.source, value.totalInSnapshot, value.nextOffset, value.rooms.length], ['hermes_available_rooms_page_v1', total, nextOffset, 2]);
  }
  for (const [args, result] of [[{ limit: 2 }, () => page(0, 2, 2500, 'hermes_sale_listing_rooms_v1')], [{ offset: 2000, limit: 2 }, () => ({ ...page(2000, 2, 2500), nextOffset: 2002 })],
    [{ limit: 2 }, () => ({ ...page(0, 2, 2500), totalInSnapshot: 10_000_001 })], [{ limit: 2 }, () => ({ ...page(0, 2, 2500), source: 'hermes_available_rooms_page_v2' })],
    [{ limit: 2 }, () => ({ ...page(0, 2, 2500), completeness: 'complete' })]]) {
    const f = roomsFixture({ result });
    await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', args), error('backend_unavailable'));
  }
});

test('a company without a live share link gets an explicit no_sale_page result, not an empty room list', async () => {
  const f = roomsFixture({ result: () => ({ ...roomPayload(), listing: 'no_sale_page', publishedPages: 0, totalInSnapshot: 0, salePolicies: [],
    buildings: [], rooms: [], notice: 'Công ty chưa có trang Sale phòng/link chia sẻ còn hiệu lực. Đây không phải là hết phòng.' }) });
  const value = JSON.parse((await f.broker.callTool(f.token, 'crm_available_rooms', {})).content[0].text);
  assert.deepEqual([value.listing, value.totalInSnapshot], ['no_sale_page', 0]); assert.match(value.notice, /không phải là hết phòng/);
  const hidden = roomsFixture({ result: () => ({ ...roomPayload(), listing: 'no_sale_page', publishedPages: 0, notice: 'x' }) });
  await assert.rejects(hidden.broker.callTool(hidden.token, 'crm_available_rooms', {}), error('backend_unavailable'));
});

test('room calls share per-connection quota and byte limits with the context dispatcher', async () => {
  const f = roomsFixture({ broker: { limits: { maxRequestsPerMinute: 1 } } });
  await f.broker.callTool(f.token, 'crm_available_rooms', {});
  await assert.rejects(f.broker.callTool(f.token, 'crm_auth_context', {}), error('rate_limited'));
  assert.equal(f.calls.filter(value => value.operation === 'resolve').length, 1);
  const capped = roomsFixture({ broker: { limits: { maxResultBytes: 32 } } });
  await assert.rejects(capped.broker.callTool(capped.token, 'crm_available_rooms', {}), error('response_too_large'));
  assert(capped.events.includes('final'));
});

test('timeout while preparing rooms aborts that work and does not later audit or finalize it', async () => {
  let release; const f = roomsFixture({ broker: { limits: { timeoutMs: 20 } }, prepare: async () => new Promise(done => { release = done; }) });
  await assert.rejects(f.broker.callTool(f.token, 'crm_available_rooms', {}), error('timeout'));
  release(); await new Promise(done => setImmediate(done));
  assert.deepEqual(f.events, ['prepare', 'timeout']);
});
