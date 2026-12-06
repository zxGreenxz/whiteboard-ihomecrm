import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BrokerError, createBroker } from './broker.mjs';
import { createBoundUserOperationService } from './bound-user-operation.mjs';
import { createReadNameResolver, matchBuildings, ROOM_MATCH_LIMIT, ROOM_FILTER_PAGE_LIMIT, ROOM_FILTER_MAX_PAGES, DIRECTORY_RPCS } from './read-name-resolution.mjs';
import { DOMAIN_READS, DOMAIN_SUMMARIES, DOMAIN_TOOLS, READ_NAMES, READ_NAME_LIMITS, domainInput, splitReadNames, summarizeRows } from './domain-contract.mjs';
import { createDomainMount } from './domain-mount.mjs';
import { createReadCatalogAuthority } from './read-catalog-authority.mjs';
import { createSessionCrypto } from './session-crypto.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { W2 } from './wave2-registry.mjs';

// B5d (21/10/2026): tên toà/phòng → ID ở connector. Không PostgreSQL ở đây (hai hàm danh bạ dưới RLS:
// name-directory-sql.test.mjs); file này chứng minh hợp đồng phía connector: tách tên trước validator,
// khớp bằng/chứa/hoa thường/dấu/mã/tiền tố "Toà", 0 và ≥2 toà ⇒ lỗi mang chi tiết, phòng trùng tên ở nhiều toà như web
// (≤5 gộp, hơn thì hỏi lại), cache theo contextVersion, kế hoạch lọc hàng nhiều trang, và đường đi thật
// qua bound-user-operation + domain mount (JWT người hỏi, RPC danh bạ, p_input đã thay ID).
const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ORG, A, B, C, V, CONNECTION, ASSISTANT, USER, SESSION, CREDENTIAL, MEMBER, SCOPE] = Array.from({ length: 12 }, (_, n) => id(n + 1));
const R = n => id(100 + n);
const DIGEST = 'd'.repeat(64), VERSION = 'c'.repeat(64);
const code = expected => error => error instanceof BrokerError && error.code === expected;
const unresolved = pattern => error => error instanceof BrokerError && error.code === 'read_name_unresolved' && pattern.test(error.detail);
const BUILDINGS = [{ id: A, name: 'Toà 950NK', code: '950NK' }, { id: B, name: 'London Garden', code: null }, { id: C, name: 'London Park', code: 'LP' }];
// Review C2: quy tắc công ty chữ giả có `points` ĐIỂM MÃ — chữ tiếng Việt rồi 5 emoji ngoài BMP (mỗi emoji hai đơn vị UTF-16): 300 điểm mã = 305 đơn vị.
const RULE_EMOJI = '🏠🔑📸🧾💧';
const ruleOf = points => [...'Khách báo đã chuyển khoản thì xin ảnh biên lai rồi mới xác nhận. '.normalize('NFC').repeat(8)]
  .slice(0, points - [...RULE_EMOJI].length).join('') + RULE_EMOJI;
// Toà ảo (chi phí chung): chỉ danh bạ v2 với p_include_virtual trả.
const VIRTUAL_BUILDING = { id: V, name: 'Kho Văn Phòng Chung', code: null };
const ROOMS = [{ id: R(1), name: 'London 5', code: null, floor: 5, buildingId: A }, { id: R(2), name: 'London 50', code: null, floor: 5, buildingId: A },
  { id: R(3), name: 'London 5', code: null, floor: 5, buildingId: B }, { id: R(4), name: 'Studio 1', code: 'L5', floor: 1, buildingId: C },
  ...[5, 6, 7, 8, 9, 10].map(n => ({ id: R(n), name: `P${n}`, code: null, floor: 1, buildingId: C })), { id: R(11), name: 'P55', code: null, floor: 5, buildingId: B },
  ...[1, 2, 3, 4, 5, 6].map(n => ({ id: R(20 + n), name: `Căn ${n}`, code: null, floor: 2, buildingId: C }))];
const fold = value => value.toLowerCase().trim();
const buildingName = buildingId => BUILDINGS.find(row => row.id === buildingId).name;
// Cùng luật với SQL: khớp bằng (tên/mã) trước, không có thì chứa; chỉ trong các toà đã cho; sắp theo tên toà, tên phòng, id.
const directoryRooms = ({ p_building_ids, p_room_name }) => {
  const needle = fold(p_room_name), pool = ROOMS.filter(room => p_building_ids.includes(room.buildingId));
  const exact = pool.filter(room => fold(room.name) === needle || (room.code !== null && fold(room.code) === needle));
  const found = exact.length ? exact : pool.filter(room => fold(room.name).includes(needle) || (room.code !== null && fold(room.code).includes(needle)));
  return found.sort((x, y) => buildingName(x.buildingId).localeCompare(buildingName(y.buildingId)) || x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
};
function fakeRpc(calls = []) {
  return async (name, accessToken, args, { signal }) => {
    assert.ok(signal instanceof AbortSignal); calls.push({ name, accessToken, args: structuredClone(args) });
    if (name === 'hermes_building_directory_v1') return { buildings: BUILDINGS.filter(row => args.p_building_ids.includes(row.id)) };
    // v2 (Thu chi Mốc 3): như v1, thêm toà ảo khi p_include_virtual.
    if (name === 'hermes_building_directory_v2') return { buildings: [...BUILDINGS, ...(args.p_include_virtual ? [VIRTUAL_BUILDING] : [])]
      .filter(row => args.p_building_ids.includes(row.id)) };
    if (name === 'hermes_room_directory_v1') return { rooms: directoryRooms(args) };
    if (name === 'hermes_organization_name_v1') return { id: args.p_organization_id, name: 'Công ty Thử' };
    throw new Error(`unexpected rpc ${name}`);
  };
}
const identityOf = (keys, buildingIds = [A, B, C], contextVersion = VERSION) => ({ row: { id: CONNECTION, organizationId: ORG, userId: USER }, contextVersion,
  effective: { read: keys, action: [] }, scopesByPermission: Object.fromEntries(keys.map(key => [key, { buildingIds, cashbookIds: [] }])) });
const KEYS = [...new Set(Object.values(DOMAIN_READS).flatMap(definition => definition.family === 'w2' ? [...W2.permissions] : [definition.permission]))];
const signal = new AbortController().signal;
const setup = (overrides = {}) => {
  const calls = [], clock = { now: 1_800_000_000_000 };
  const resolver = createReadNameResolver({ rpc: fakeRpc(calls), clock: () => clock.now, ...overrides });
  // Like the broker: a validated input when it passes, the model's own when only the resolved names can make it pass.
  const prepared = (operation, input) => { try { return domainInput(operation, input); } catch { return input; } };
  const resolve = (operation, input, names, options = {}) => resolver.resolve({ operation, input: prepared(operation, input), names, lane: 'legacy',
    accessToken: 'bearer-fixture', identity: identityOf(KEYS), tokenDigest: DIGEST, signal, ...options });
  return { calls, clock, resolver, resolve };
};

// 21/10: tên toà không phân biệt dấu (NFD bỏ dấu kết hợp, đ/Đ → d, gộp khoảng trắng) và mô hình hay gửi "Toà <mã>":
// "le van tho" không khớp "Lê Văn Thọ" thì bot trả lời "không có toà" — sai. Phòng giữ luật cũ (SQL khớp room.name có dấu).
const ACCENTED = [{ id: A, name: 'Lê Văn Thọ', code: '44TL' }, { id: B, name: 'Đường Láng', code: null }, { id: C, name: 'Toà A', code: 'TA' },
  { id: V, name: 'Lê Văn Thọ 2', code: null }];
test('buildingName without accents: le van tho, DUONG, "Toà 44TL" match; exact still before contains; two matches and no match still refuse', async () => {
  const ids = name => matchBuildings(ACCENTED, name).map(row => row.id);
  assert.deepEqual(ids('le van tho'), [A], 'exact name without accents (not the contains match on "… 2")');
  assert.deepEqual(ids('  LÊ   VĂN  thọ '), [A], 'case, accents and repeated spaces');
  assert.deepEqual(ids('DUONG'), [B], 'Đ/đ as d, contains');
  assert.deepEqual(ids('đường láng'), [B]);
  assert.deepEqual([ids('Toà 44TL'), ids('toa 44tl'), ids('TOÀ  44tl')], [[A], [A], [A]], 'the model\'s "Toà" prefix is dropped to reach the code');
  assert.deepEqual(ids('Toà A'), [C], 'a building really named "Toà A" still matches exactly first');
  assert.deepEqual(ids('ta'), [C], 'code');
  assert.deepEqual(ids('le van'), [A, V], 'contains: two buildings');
  assert.deepEqual(ids('toa'), [C], 'a bare word "toa" is a needle, not a prefix');
  assert.deepEqual(ids('Sài Gòn'), []);
  const resolver = createReadNameResolver({ rpc: async (name, accessToken, args) => {
    assert.equal(name, 'hermes_building_directory_v1');
    return { buildings: ACCENTED.filter(row => args.p_building_ids.includes(row.id)) };
  } });
  const resolve = names => resolver.resolve({ operation: 'customers', input: domainInput('customers', {}), names, lane: 'legacy', accessToken: 'bearer-fixture',
    identity: identityOf(KEYS, [A, B, C, V]), tokenDigest: DIGEST, signal });
  assert.equal((await resolve({ buildingName: 'le van tho' })).input.buildingId, A);
  assert.equal((await resolve({ buildingName: 'Toà 44TL' })).input.buildingId, A);
  assert.equal((await resolve({ buildingName: 'DUONG' })).input.buildingId, B);
  await assert.rejects(resolve({ buildingName: 'le van' }), unresolved(/^Nhiều toà khớp 'le van': Lê Văn Thọ, Lê Văn Thọ 2 — nêu rõ\.$/));
  await assert.rejects(resolve({ buildingName: 'Sài Gòn' }), unresolved(/^Không thấy toà 'Sài Gòn' trong phạm vi được xem\.$/));
});

test('splitReadNames: names leave the arguments before the validator; blanks are absence; shape errors throw; nested params for crm_read_report', () => {
  assert.deepEqual(splitReadNames('customers', { query: '', buildingName: ' 950NK ', roomName: '   ', limit: 5 }), { args: { query: '', limit: 5 }, names: { buildingName: '950NK' } });
  assert.deepEqual(splitReadNames('customers', { query: 'An' }), { args: { query: 'An' }, names: null });
  assert.deepEqual(splitReadNames('customers', { buildingName: null, roomName: undefined }), { args: {}, names: null });
  assert.deepEqual(splitReadNames('report', { report: 'rooms', params: { buildingName: 'Toà A', roomName: 'P1', floor: 2 }, limit: 3 }),
    { args: { report: 'rooms', params: { floor: 2 }, limit: 3 }, names: { buildingName: 'Toà A', roomName: 'P1' } });
  assert.deepEqual(splitReadNames('report', { report: 'rooms' }), { args: { report: 'rooms' }, names: null });
  for (const bad of [{ buildingName: 12 }, { buildingName: 'x'.repeat(READ_NAME_LIMITS.buildingName + 1) }, { roomName: 'x'.repeat(READ_NAME_LIMITS.roomName + 1) },
    { roomName: 'P1\u0000' }, { buildingName: ['A'] }]) assert.throws(() => splitReadNames('customers', bad), TypeError, JSON.stringify(bad));
  // Tools without names (details, catalogue, zalo, approvals) and non-objects pass through untouched; the validator then decides.
  const detail = { customerId: A, buildingName: 'X' };
  assert.equal(splitReadNames('customer_detail', detail).args, detail);
  assert.equal(splitReadNames('customers', null).args, null);
  assert.throws(() => domainInput('customers', { buildingName: 'X' }), /invalid_domain_contract/, 'validator still refuses the key');
  // The advertised schemas and READ_NAMES agree: every list tool with a building filter takes buildingName; room only where rows carry roomId.
  for (const tool of DOMAIN_TOOLS) {
    const operation = tool.name.slice(9), spec = READ_NAMES[operation], properties = tool.inputSchema.properties;
    if (!spec || spec.room === 'param') { assert.equal(properties.buildingName, undefined, tool.name); continue; }
    assert.equal(typeof properties.buildingName.description, 'string', tool.name);
    assert.equal(Object.hasOwn(properties, 'roomName'), spec.room === 'rows', tool.name);
    if (spec.room === 'rows' && !spec.reports) assert.ok(Object.hasOwn(DOMAIN_READS[operation].fields ?? {}, 'roomId') || DOMAIN_READS[operation].reports, `${tool.name}: rows carry roomId`);
  }
  assert.deepEqual(DIRECTORY_RPCS, ['hermes_building_directory_v1', 'hermes_room_directory_v1', 'hermes_organization_name_v1', 'hermes_user_display_name_v1',
    'hermes_building_directory_v2', 'hermes_company_rules_v1']);
});

// Lượt 11 (nghiệm thu 24/10): "45 Hoa Mai" phải ra "45/3 Hoa Mai" ở cả đường đọc — cùng bộ vector với lõi giải tên SQL (ca read=true,
// infra/hermes-broker/name-match-vectors.json). Danh bạ đọc chỉ có toà trong phạm vi (không xoá, không ảo) ⇒ ngoài phạm vi = không khớp.
test('buildingName: house-number tokens after exact/contains, same vectors as the SQL write resolver; ambiguity still refuses', async () => {
  const vectors = JSON.parse(readFileSync(new URL('./name-match-vectors.json', import.meta.url), 'utf8'));
  const directory = vectors.buildings.filter(row => row.inScope && !row.deleted && !row.virtual).map(row => ({ id: row.key, name: row.name, code: row.code }));
  const cases = vectors.cases.filter(row => row.read);
  assert.ok(cases.length >= 9 && cases.some(row => row.tokens));
  const keyOf = name => vectors.buildings.find(row => row.name === name).key;
  for (const row of cases) {
    const expected = row.expect ? [row.expect] : row.why === 'ambiguous' ? row.candidates.map(keyOf) : [];
    assert.deepEqual(matchBuildings(directory, row.wanted).map(entry => entry.id), expected, JSON.stringify(row));
  }
  // Bằng / chứa vẫn đứng trước: toà tên đúng "45 Hoa Mai" thắng; chuỗi chỉ có số không đi bậc token lỏng.
  assert.deepEqual(matchBuildings([...directory, { id: 'exact', name: '45 Hoa Mai', code: null }], '45 Hoa Mai').map(entry => entry.id), ['exact']);
  assert.deepEqual(matchBuildings(directory, '45 3').map(entry => entry.id), []);
  const towers = [{ id: A, name: '45/3 Hoa Mai', code: null }, { id: B, name: '12/5 Hoa Sứ', code: null }, { id: C, name: '12/7 Hoa Sứ', code: null }];
  const resolver = createReadNameResolver({ rpc: async (name, _token, args) => {
    assert.equal(name, 'hermes_building_directory_v1');
    return { buildings: towers.filter(row => args.p_building_ids.includes(row.id)) };
  } });
  const resolveName = wanted => resolver.resolve({ operation: 'customers', input: domainInput('customers', { query: '' }), names: { buildingName: wanted },
    lane: 'legacy', accessToken: 'bearer-fixture', identity: identityOf(KEYS), tokenDigest: DIGEST, signal });
  assert.equal((await resolveName('45 Hoa Mai')).input.buildingId, A);
  await assert.rejects(resolveName('12 Hoa Sứ'), unresolved(/^Nhiều toà khớp '12 Hoa Sứ': 12\/5 Hoa Sứ, 12\/7 Hoa Sứ — nêu rõ\.$/));
});

test('buildingName: exact name/code first (case-insensitive), then contains; 0 ⇒ detail; ≥2 ⇒ detail lists the names in scope; buildingId must agree', async () => {
  const { calls, resolve } = setup();
  assert.deepEqual(matchBuildings(BUILDINGS, 'london park').map(row => row.id), [C]);
  assert.deepEqual(matchBuildings(BUILDINGS, '950nk').map(row => row.id), [A], 'code match');
  assert.deepEqual(matchBuildings(BUILDINGS, 'LONDON').map(row => row.id), [B, C], 'contains');
  assert.deepEqual(matchBuildings(BUILDINGS, 'lp').map(row => row.id), [C], 'exact code wins over contains');
  const one = await resolve('customers', { query: 'An' }, { buildingName: ' toà 950nk ' });
  assert.deepEqual(one, { input: { query: 'An', limit: 20, cursor: null, buildingId: A, status: null }, plan: null });
  assert.deepEqual(calls.map(call => call.name), ['hermes_building_directory_v1']);
  assert.deepEqual(calls[0].args, { p_organization_id: ORG, p_building_ids: [A, B, C] }); assert.equal(calls[0].accessToken, 'bearer-fixture');
  await assert.rejects(resolve('customers', {}, { buildingName: 'Sài Gòn' }), unresolved(/^Không thấy toà 'Sài Gòn' trong phạm vi được xem\.$/));
  await assert.rejects(resolve('customers', {}, { buildingName: 'london' }), unresolved(/^Nhiều toà khớp 'london': London Garden, London Park — nêu rõ\.$/));
  await assert.rejects(resolve('customers', { buildingId: B }, { buildingName: '950NK' }), unresolved(/^buildingId không phải toà '950NK' \(Toà 950NK\)\.$/));
  assert.equal((await resolve('customers', { buildingId: A }, { buildingName: '950NK' })).input.buildingId, A, 'same building restated is fine');
  // Only the key's own scope is searched: a building outside it is simply unseen.
  await assert.rejects(resolve('customers', {}, { buildingName: 'London Park' }, { identity: identityOf(KEYS, [A, B]) }), unresolved(/Không thấy toà 'London Park'/));
  await assert.rejects(resolve('customers', {}, { buildingName: 'x' }, { identity: identityOf(KEYS, []) }), unresolved(/không có toà nào/));
  // Error codes stay BrokerError(400) and never carry anything but the detail string.
  await assert.rejects(resolve('customers', {}, { buildingName: 'Sài Gòn' }), error => error.status === 400 && Object.keys(error).sort().join() === 'code,detail,name,status');
  // Report tools and the wave-2 entry resolve the same way into their own slot.
  assert.equal((await resolve('contract_search', { status: 'ACTIVE' }, { buildingName: 'London Garden' })).input.buildingId, B);
  const w2 = await resolve('report', { report: 'rooms', params: {} }, { buildingName: 'London Park' });
  assert.equal(w2.input.params.buildingId, C); assert.equal(w2.plan, null);
  await assert.rejects(resolve('report', { report: 'suppliers', params: {} }, { buildingName: 'London Park' }), unresolved(/^Báo cáo suppliers không lọc theo toà\.$/));
  await assert.rejects(resolve('customer_detail', { customerId: A }, { buildingName: 'x' }), unresolved(/không nhận buildingName\/roomName/));
  for (const bad of [{}, { other: 'x' }, { buildingName: '' }, { buildingName: 'a\u0001' }]) await assert.rejects(resolve('customers', {}, bad), code('invalid_request'), JSON.stringify(bad));
});

test('directory cache: one RPC per token+permission for 5 minutes; a new contextVersion, scope or permission reads again; rooms are never cached', async () => {
  const { calls, clock, resolve } = setup();
  await resolve('customers', {}, { buildingName: '950NK' }); await resolve('customers', {}, { buildingName: 'London Garden' });
  assert.equal(calls.length, 1, 'second lookup served from cache');
  await resolve('contracts', {}, { buildingName: '950NK' }); assert.equal(calls.length, 2, 'another permission is another directory');
  await resolve('customers', {}, { buildingName: '950NK' }, { identity: identityOf(KEYS, [A, B, C], 'e'.repeat(64)) }); assert.equal(calls.length, 3, 'contextVersion changed');
  await resolve('customers', {}, { buildingName: '950NK' }, { identity: identityOf(KEYS, [A, B]) }); assert.equal(calls.length, 4, 'scope changed');
  clock.now += 300_000; await resolve('customers', {}, { buildingName: '950NK' }, { identity: identityOf(KEYS, [A, B]) }); assert.equal(calls.length, 5, 'ttl elapsed');
  await resolve('customers', {}, { buildingName: '950NK' }, { tokenDigest: 'f'.repeat(64), identity: identityOf(KEYS, [A, B]) }); assert.equal(calls.length, 6, 'another connection');
  const before = calls.length;
  await resolve('customers', {}, { roomName: 'London 5' }, { identity: identityOf(KEYS, [A, B]) }); await resolve('customers', {}, { roomName: 'London 5' }, { identity: identityOf(KEYS, [A, B]) });
  assert.deepEqual(calls.slice(before).map(call => call.name), ['hermes_room_directory_v1', 'hermes_room_directory_v1']);
  assert.throws(() => createReadNameResolver({ rpc: fakeRpc(), ttlMs: 300_001 }), /invalid_read_name_resolver/);
  assert.throws(() => createReadNameResolver({}), /invalid_read_name_resolver/);
});

test('toà ảo (Thu chi Mốc 3): khoá income_expenses.view giải tên qua danh bạ v2 nhận toà ảo; khoá khác vẫn v1 bỏ toà ảo; cache tách theo loại danh bạ', async () => {
  const { calls, resolve } = setup();
  const identity = identityOf(KEYS, [A, B, C, V]);
  const run = (operation, input, names) => resolve(operation, input, names, { identity });
  // Câu ma trận 22/10: "tháng này kho văn phòng chung chi bao nhiêu" (không dấu cũng khớp).
  assert.equal((await run('income_expenses', {}, { buildingName: 'kho van phong chung' })).input.buildingId, V);
  assert.equal((await run('report', { report: 'expense_vouchers', params: {} }, { buildingName: 'Kho Văn Phòng Chung' })).input.params.buildingId, V);
  await assert.rejects(run('customers', {}, { buildingName: 'Kho Văn Phòng Chung' }), unresolved(/Không thấy toà 'Kho Văn Phòng Chung'/));
  await assert.rejects(run('report', { report: 'top_expenses', params: { month: '2026-10' } }, { buildingName: 'Kho Văn Phòng Chung' }),
    unresolved(/Không thấy toà/), 'top_expenses (khoá Phân tích tài chính) giữ v1');
  assert.deepEqual(calls.filter(call => call.name.startsWith('hermes_building_directory')).map(call => [call.name, call.args.p_include_virtual ?? null]),
    [['hermes_building_directory_v2', true], ['hermes_building_directory_v1', null], ['hermes_building_directory_v1', null]],
    'hai lời gọi thu chi cùng khoá: một RPC v2 (cache); khoá khác: v1');
  // Connector phát hành TRƯỚC migration: v2 vắng (transport trả null cho PGRST202 khi optional) ⇒ v1 như trước — toà thường vẫn giải được,
  // toà ảo chưa (không hỏng thành backend_unavailable).
  const absent = [];
  const before = createReadNameResolver({ rpc: async (name, accessToken, args, options, transport) => {
    absent.push([name, transport?.optional ?? false]);
    if (name === 'hermes_building_directory_v2') { assert.equal(transport?.optional, true, 'v2 luôn gọi optional'); return null; }
    return fakeRpc()(name, accessToken, args, options);
  } });
  const resolveBefore = (operation, input, names) => before.resolve({ operation, input, names, lane: 'legacy', accessToken: 'bearer-fixture', identity,
    tokenDigest: DIGEST, signal });
  assert.equal((await resolveBefore('income_expenses', {}, { buildingName: '950nk' })).input.buildingId, A);
  assert.deepEqual(absent, [['hermes_building_directory_v2', true], ['hermes_building_directory_v1', false]]);
});

test('roomName: searched inside the resolved building or the whole scope; duplicates across buildings pass together up to 5 like the web; more or a one-room report asks for the building', async () => {
  const { calls, resolve } = setup();
  // Inside one building: exactly the room of that building; the directory asks only for that building.
  const inA = await resolve('customers', { limit: 7 }, { buildingName: '950NK', roomName: 'london 5' });
  assert.deepEqual(calls.at(-1).args, { p_organization_id: ORG, p_building_ids: [A], p_room_name: 'london 5' });
  assert.deepEqual(inA.input, { query: '', limit: ROOM_FILTER_PAGE_LIMIT, cursor: null, buildingId: A, status: null }, 'customers: SQL query never matches a room; page limit 50');
  assert.deepEqual([inA.plan.maxPages, typeof inA.plan.next, typeof inA.plan.merge], [ROOM_FILTER_MAX_PAGES, 'function', 'function']);
  // Across the scope: "London 5" exists in A and B — both ids (directory order: building name, room name), no error
  // (output rows carry buildingName/buildingId to tell them apart).
  const both = await resolve('customers', {}, { roomName: 'London 5' });
  assert.deepEqual(calls.at(-1).args.p_building_ids, [A, B, C]); assert.equal(both.input.buildingId, null);
  assert.deepEqual(both.plan.merge([{ organizationId: ORG, domain: 'customers', items: [], nextCursor: null, fetchedAt: 'x' }]).roomFilter.roomIds, [R(3), R(1)]);
  await assert.rejects(resolve('customers', {}, { roomName: 'Phòng 99' }), unresolved(/^Không thấy phòng 'Phòng 99' trong phạm vi được xem\.$/));
  await assert.rejects(resolve('customers', {}, { buildingName: '950NK', roomName: 'Phòng 99' }), unresolved(/^Không thấy phòng 'Phòng 99' ở toà Toà 950NK\.$/));
  // "căn" contains Căn 1..6 (6 rooms, one building) ⇒ over the limit: name the building and the rooms.
  assert.equal(ROOM_MATCH_LIMIT, 5);
  await assert.rejects(resolve('customers', {}, { roomName: 'căn' }), unresolved(/^Phòng 'căn' khớp 6 phòng ở toà London Park: Căn 1, Căn 2, Căn 3, Căn 4, Căn 5, Căn 6 — nêu tên đầy đủ\.$/));
  // "lo" contains three rooms of two buildings ⇒ still ≤ 5 ⇒ all three ids go together (the rows name their building).
  const three = await resolve('customers', {}, { roomName: 'lo' });
  assert.deepEqual(three.plan.merge([{ organizationId: ORG, domain: 'customers', items: [], nextCursor: null, fetchedAt: 'x' }]).roomFilter.roomIds, [R(3), R(1), R(2)]);
  // "5" contains six rooms (name or code) across three buildings ⇒ over the limit: the towers are named, nothing else.
  await assert.rejects(resolve('customers', {}, { roomName: '5' }), unresolved(/^Phòng '5' có ở toà London Garden, London Park, Toà 950NK — nêu toà\.$/));
  await assert.rejects(resolve('customers', {}, { roomName: 'P' }), unresolved(/^Phòng 'P' có ở toà London Garden, London Park — nêu toà\.$/));
  // A tool whose rows have no room, and a wave-2 report with one roomId slot.
  await assert.rejects(resolve('leads', {}, { roomName: 'London 5' }), unresolved(/^crm_read_leads không lọc theo phòng/));
  await assert.rejects(resolve('report', { report: 'room_detail', params: {} }, { roomName: 'London 5' }), unresolved(/^Phòng 'London 5' có ở toà London Garden, Toà 950NK — nêu toà\.$/));
  // room_detail requires roomId: the model's input cannot pass the validator before the name is an id, so the resolver
  // takes it as sent (report/params only) and the service validates the resolved input afterwards.
  const detail = await resolve('report', { report: 'room_detail', params: {} }, { buildingName: 'London Garden', roomName: 'London 5' });
  assert.deepEqual(detail, { input: { report: 'room_detail', params: { roomId: R(3) } }, plan: null });
  assert.deepEqual(domainInput('report', detail.input), { report: 'room_detail', params: { roomId: R(3) }, limit: 20, offset: 0 });
  assert.deepEqual((await resolve('report', { report: 'room_detail' }, { buildingName: 'London Garden', roomName: 'London 5' })).input, { report: 'room_detail', params: { roomId: R(3) } }, 'params omitted');
  for (const bad of [{ report: 'nope', params: {} }, { report: 'room_detail', params: [] }, { report: 7 }]) await assert.rejects(resolve('report', bad, { roomName: 'London 5' }), code('invalid_request'), JSON.stringify(bad));
  await assert.rejects(resolve('customers', { limit: 999 }, { roomName: 'London 5' }), code('invalid_request'), 'an invalid list input stays invalid');
  await assert.rejects(resolve('report', { report: 'suppliers', params: {} }, { roomName: 'London 5' }), unresolved(/^Báo cáo suppliers không lọc theo phòng\.$/));
  await assert.rejects(resolve('invoice_report', { report: 'stats' }, { roomName: 'London 5' }), unresolved(/^roomName chỉ dùng với report=search\.$/));
  // A building the model named by id but outside the key's scope is refused before any room lookup.
  await assert.rejects(resolve('customers', { buildingId: V }, { roomName: 'London 5' }), code('forbidden'));
});

test('query = room name only where that lane\'s SQL matches room.name and the model sent no query; a code-only match never rewrites query', async () => {
  const { resolve } = setup();
  const query = async (operation, lane, input = {}, names = { buildingName: '950NK', roomName: 'London 5' }) => (await resolve(operation, input, names, { lane })).input.query;
  assert.equal(await query('receivables', 'legacy'), 'London 5'); assert.equal(await query('receivables', 'fast'), 'London 5');
  assert.equal(await query('meter_readings', 'legacy'), 'London 5');
  assert.equal(await query('contract_search', 'legacy', { status: 'ACTIVE' }), 'London 5');
  assert.equal(await query('contracts', 'fast'), 'London 5'); assert.equal(await query('contracts', 'legacy'), '', 'v1 matches contract_number only');
  for (const operation of ['customers', 'invoices', 'income_expenses', 'assets', 'tasks']) assert.equal(await query(operation, 'fast'), '', operation);
  assert.equal(await query('receivables', 'legacy', { query: 'HD001' }), 'HD001', 'the model\'s own query wins');
  assert.equal(await query('receivables', 'legacy', {}, { buildingName: 'London Park', roomName: 'L5' }), '', 'room found by code: its name does not contain the needle');
});

test('rows plan: pages of 50 are read until enough rows match or the SQL is exhausted (≤4 pages); the merge keeps SQL order, cuts at the asked limit and keeps a valid cursor/offset', async () => {
  const { resolve } = setup();
  const row = (n, roomId) => ({ id: id(500 + n), name: `K${n}`, phone: null, contractId: null, buildingId: A, roomId, roomName: roomId === R(1) ? 'London 5' : null });
  const page = (items, nextCursor) => ({ organizationId: ORG, domain: 'customers', items, nextCursor, fetchedAt: '2026-10-21T00:00:00.000Z' });
  const { input, plan } = await resolve('customers', { limit: 3 }, { buildingName: '950NK', roomName: 'London 5' });
  assert.equal(input.limit, 50);
  // Page 1: one match, more rows ⇒ next page from the SQL cursor; page 2: two matches ⇒ enough (3) ⇒ stop.
  const first = page([row(1, R(1)), row(2, R(2)), row(3, null)], id(503));
  assert.deepEqual(plan.next(first, input), { ...input, cursor: id(503) });
  const second = page([row(4, R(1)), row(5, R(1)), row(6, R(1))], id(506));
  assert.equal(plan.next(second, { ...input, cursor: id(503) }), null, 'three matches collected');
  const merged = plan.merge([first, second]);
  assert.deepEqual(merged.items.map(item => item.id), [id(501), id(504), id(505)], 'SQL order, cut at the asked limit');
  assert.equal(merged.nextCursor, id(505), 'cut ⇒ cursor is the last kept row');
  assert.deepEqual(merged.roomFilter, { roomIds: [R(1)], roomNames: ['London 5'], buildingIds: [A], scannedRows: 6, pages: 2, more: true, filteredOn: 'page' });
  assert.deepEqual(Object.keys(merged), ['organizationId', 'domain', 'items', 'nextCursor', 'fetchedAt', 'roomFilter']);
  // Exhausted SQL with fewer matches: cursor null, more false. An empty page stops too.
  const tail = plan.merge([page([row(7, R(2))], null)]);
  assert.deepEqual([tail.items, tail.nextCursor, tail.roomFilter.more, tail.roomFilter.scannedRows], [[], null, false, 1]);
  assert.equal(plan.next(page([], null), input), null);
  // Offset paging (reports): absolute positions survive the merge; nextOffset after the last kept row when cut.
  const report = await resolve('invoice_report', { report: 'search', limit: 2, offset: 10 }, { buildingName: '950NK', roomName: 'London 5' });
  assert.deepEqual([report.input.limit, report.input.offset], [50, 10]);
  const rows = (offset, items, nextOffset) => ({ organizationId: ORG, domain: 'invoice_report', fetchedAt: 'x', report: 'search', source: 'crm.invoices', unavailable: null,
    summary: null, items, offset, nextOffset, sourceCapped: false });
  const inv = (n, roomId) => ({ id: id(700 + n), roomId });
  const p1 = rows(10, [inv(1, R(2)), inv(2, R(1)), inv(3, R(2))], 13);
  assert.deepEqual(report.plan.next(p1, report.input), { ...report.input, offset: 13 });
  const p2 = rows(13, [inv(4, R(1)), inv(5, R(1))], 15);
  assert.equal(report.plan.next(p2, { ...report.input, offset: 13 }), null);
  const out = report.plan.merge([p1, p2]);
  assert.deepEqual([out.items.map(item => item.id), out.offset, out.nextOffset, out.roomFilter.more], [[id(702), id(704)], 10, 14, true]);
  assert.equal(report.plan.next(rows(1999, [inv(9, R(2))], 2001), report.input), null, 'the 2000 offset ceiling ends paging');
});

// Through the real services: bound-user-operation (JWT + identity, then the resolver, then the validator again, then the page loop)
// and the domain mount (directory RPCs over the bound transport, p_input carrying the resolved id, roomFilter merged).
function services(t) {
  const clock = { now: 1_800_000_000_000 }, EXPIRES_AT = clock.now + 3_600_000, GRANTS = ['assistant.context.read', ...KEYS];
  const crypto = createSessionCrypto({ activeKeyVersion: 'fixture', keys: new Map([['fixture', randomBytes(32)]]) }); t.after(() => crypto.destroy());
  const bearer = ['header', Buffer.from(JSON.stringify({ role: 'authenticated', sub: USER, session_id: SESSION, exp: EXPIRES_AT / 1000 })).toString('base64url'), 'signature'].join('.');
  const token = 'hc_' + 'B'.repeat(43), digest = createHash('sha256').update(token).digest('hex');
  const owner = { assistantId: ASSISTANT, userId: USER, organizationId: ORG, sessionId: SESSION };
  const snapshot = { status: 'active',
    connection: { id: CONNECTION, assistantId: ASSISTANT, organizationId: ORG, userId: USER, state: 'active', epoch: 2, restrictions: { read: GRANTS, action: [] },
      scopeIds: [SCOPE], tokenDigest: digest, credentialRef: CREDENTIAL, expiresAt: clock.now + 600_000 },
    session: { credentialRef: CREDENTIAL, revision: 1, envelope: crypto.seal({ accessToken: bearer, refreshToken: 'SYNTHETIC_REFRESH', expiresAt: EXPIRES_AT }, owner), expiresAt: EXPIRES_AT, binding: owner },
    membership: { membershipId: MEMBER, authorizationVersion: 1, isSuperadmin: false }, policy: { version: 1, read: GRANTS, action: [], scopeIds: [SCOPE] } };
  const connectionStore = { async readConnection({ tokenDigest }) { return tokenDigest === digest ? structuredClone(snapshot) : null; } };
  const auth = { async verifySession() { return { userId: USER, sessionId: SESSION, expiresAt: EXPIRES_AT }; }, async readAuthorization() { throw new Error('never'); } };
  const branded = new WeakSet();
  const identity = { row: { id: CONNECTION, assistantId: ASSISTANT, userId: USER, organizationId: ORG, state: 'active', epoch: 2, expiresAt: snapshot.connection.expiresAt,
    restrictions: { read: GRANTS, action: [] } }, effective: { read: GRANTS, action: [] }, policyEpoch: '1'.repeat(64), isSuperadmin: false, assistantScopeIds: [SCOPE],
  scopesByPermission: Object.fromEntries(GRANTS.map(key => [key, { buildingIds: [A, B, C], cashbookIds: [] }])), contextVersion: VERSION };
  const authority = { async identifyConnection() { return { connectionId: CONNECTION }; }, async resolve() { const value = structuredClone(identity); branded.add(value); return value; },
    async checkUnchanged(_token, before) { if (!branded.has(before)) throw new BrokerError('context_changed'); } };
  return { clock, crypto, connectionStore, auth, authority, token, digest, bearer, signal: new AbortController().signal };
}

test('bound-user-operation: names reach the resolver with the asker JWT and identity after admission; its input is validated again; no names ⇒ no resolver; names without a resolver ⇒ invalid_request', async t => {
  const f = services(t), executed = [], seen = [];
  const reads = { async execute(operation, value) { executed.push(structuredClone(value.input)); return { operation, cursor: value.input.cursor, items: [] }; } };
  const make = resolveInput => createBoundUserOperationService({ authority: f.authority, connectionStore: f.connectionStore, crypto: f.crypto, auth: f.auth, reads,
    mayUse: () => true, validateInput: (_operation, input) => { if (Object.hasOwn(input, 'bad')) throw new TypeError('bad'); return { ...input }; },
    validateResult: (_operation, result) => result, clock: () => f.clock.now, resolveInput });
  const resolver = make(async request => { seen.push(request); return { input: { ...request.input, buildingId: A }, plan: null }; });
  const run = async (service, options = {}) => { const receipt = await service.prepare(f.token, 'customers', { query: '' }, { signal: f.signal, ...options }); return service.finalize(f.token, receipt, { signal: f.signal }); };
  await run(resolver, { names: { buildingName: '950NK' } });
  assert.equal(seen.length, 1); assert.equal(seen[0].accessToken, f.bearer); assert.equal(seen[0].tokenDigest, f.digest);
  assert.deepEqual([seen[0].operation, seen[0].names, seen[0].input, seen[0].identity.row.organizationId], ['customers', { buildingName: '950NK' }, { query: '' }, ORG]);
  assert.deepEqual(executed.at(-1), { query: '', buildingId: A }, 'the RPC gets the resolved input');
  await run(resolver); assert.equal(seen.length, 1, 'no names ⇒ the resolver is never consulted');
  await assert.rejects(run(make(null), { names: { buildingName: '950NK' } }), code('invalid_request'));
  await assert.rejects(run(resolver, { names: {} }), code('invalid_request'));
  await assert.rejects(run(make(async () => ({ input: { bad: 1 }, plan: null })), { names: { buildingName: 'x' } }), code('invalid_request'), 'resolved input still faces the validator');
  await assert.rejects(run(make(async () => ({ input: {}, plan: { maxPages: 99, next() {}, merge() {} } })), { names: { buildingName: 'x' } }), code('backend_unavailable'), 'plan ceiling');
  await assert.rejects(run(make(async () => { throw Object.assign(new BrokerError('read_name_unresolved'), { detail: 'x' }); }), { names: { buildingName: 'x' } }), unresolved(/^x$/));
  // Page plan: the loop re-validates each next input, reads at most maxPages pages and returns the merge.
  const paged = make(async request => ({ input: { ...request.input, cursor: null }, plan: { maxPages: 3,
    next: (page, input) => page.cursor === 'c2' ? null : { ...input, cursor: page.cursor === null ? 'c1' : 'c2' }, merge: pages => ({ pages: pages.map(page => page.cursor) }) } }));
  assert.deepEqual(await run(paged, { names: { roomName: 'London 5' } }), { pages: [null, 'c1', 'c2'] });
  const unlimited = make(async request => ({ input: request.input, plan: { maxPages: 2, next: (page, input) => ({ ...input, cursor: `${page.cursor}+` }), merge: pages => pages.length } }));
  assert.equal(await run(unlimited, { names: { roomName: 'x' } }), 2, 'maxPages caps the loop');
});

test('domain mount end to end: buildingName/roomName become directory RPCs with the asker JWT, the read RPC gets p_input with the id, rows are filtered and merged; crm_auth_context directory port', async t => {
  const f = services(t), dependencyScope = createDependencyScope(); t.after(() => dependencyScope.close());
  const calls = [], fetchedAt = new Date(f.clock.now).toISOString();
  // Dòng đầy đủ sau B5c: buildingName bắt buộc (tolerant đã gỡ 21/10, domain-tolerance.test.mjs).
  const customersRow = (n, roomId) => ({ id: id(600 + n), name: `Khách ${n}`, phone: null, contractId: null, buildingId: A, buildingName: 'Toà 950NK', roomId, roomName: roomId === R(1) ? 'London 5' : null });
  // List reads carry `summary` (required since the R2a release window closed); empty pages carry the summary of no row.
  const empty = domain => Object.hasOwn(DOMAIN_SUMMARIES, domain) ? { summary: summarizeRows(domain, []) } : {};
  let displayUser = USER, displayName = 'Người Dùng Thử', companyRules = { rules: [{ number: 1, text: 'Báo giá phòng kèm link ảnh trên web.' }] }, companyRulesReply = null;
  const fetch = async (url, options) => {
    const name = new URL(url).pathname.replace('/rest/v1/rpc/', ''), args = JSON.parse(options.body);
    calls.push({ name, args, bearer: options.headers.authorization });
    // Đợt 5: quy tắc chữ đang áp dụng (SQL tự kiểm thành viên; không cache ở connector). companyRulesReply: phản hồi lỗi / treo (review C2).
    if (name === 'hermes_company_rules_v1') { assert.deepEqual(args, { p_organization_id: ORG }); return companyRulesReply ? companyRulesReply(options) : Response.json(companyRules); }
    if (name === 'hermes_building_directory_v1') return Response.json({ buildings: BUILDINGS.filter(row => args.p_building_ids.includes(row.id)) });
    if (name === 'hermes_room_directory_v1') return Response.json({ rooms: directoryRooms(args) });
    if (name === 'hermes_organization_name_v1') return Response.json({ id: args.p_organization_id, name: 'Công ty Thử' });
    // R2c part 2 (c): the asker's own display name (SQL reads auth.uid() only; no argument).
    if (name === 'hermes_user_display_name_v1') { assert.deepEqual(args, {}); return Response.json({ id: displayUser, name: displayName }); }
    if (name === 'hermes_domain_read_fast_v1' && args.p_domain === 'receivables') return Response.json({ authority: { organizationId: ORG, userId: USER, connectionId: CONNECTION,
      permission: 'invoices.view', buildingIds: [A, B, C], cashbookIds: [] }, result: { organizationId: ORG, domain: 'receivables', ...empty('receivables'), items: [], nextCursor: null, source: 'crm.invoices', fetchedAt } });
    if (name === 'hermes_domain_read_fast_v1') {
      // Full SQL page of 50 (the validator only accepts a cursor on a full page): matches at rows 2 and 50; the tail page holds one more.
      // The SQL summary counts the whole filtered set (52 rows of the building, before the connector filters the room).
      const page = args.p_input.cursor === null
        ? { items: Array.from({ length: 50 }, (_, index) => customersRow(index + 1, [2, 50].includes(index + 1) ? R(1) : index % 2 ? R(2) : null)), nextCursor: id(650) }
        : { items: [customersRow(51, R(1)), customersRow(52, null)], nextCursor: null };
      return Response.json({ authority: { organizationId: ORG, userId: USER, connectionId: CONNECTION, permission: 'customers.view', buildingIds: [A, B, C], cashbookIds: [] },
        result: { organizationId: ORG, domain: 'customers', summary: { count: 52, byStatus: {}, sum: {} }, ...page, fetchedAt } });
    }
    if (name === 'hermes_domain_read_v2') return Response.json({ organizationId: ORG, domain: args.p_domain, ...empty(args.p_domain), items: [], nextCursor: null, source: DOMAIN_READS[args.p_domain].source, fetchedAt });
    // crm_read_occupancy_report upcoming (v3 report, offset paging, no summary of its own): 15 synthetic contracts.
    if (name === 'hermes_domain_read_v3' && args.p_domain === 'occupancy_report') {
      const all = Array.from({ length: 15 }, (_, n) => ({ contractId: id(800 + n), contractNumber: `HD${n}`, buildingId: A, buildingName: 'Toà 950NK', roomId: id(850 + n),
        roomName: `P${n}`, effectiveEndDate: '2026-11-30', daysRemaining: 40, rentPrice: '3000000', extensionApplied: false }));
      const { offset, limit } = args.p_input, items = all.slice(offset, offset + limit);
      return Response.json({ organizationId: ORG, domain: 'occupancy_report', fetchedAt, report: 'upcoming', source: 'crm.occupancy_upcoming_vacancy_v2', unavailable: null,
        summary: null, items, offset, nextOffset: offset + items.length < all.length ? offset + items.length : null, sourceCapped: false });
    }
    if (name === 'hermes_w2_read_v1') return Response.json({ organizationId: ORG, domain: 'report', fetchedAt, report: args.p_input.report, source: W2.reports[args.p_input.report].source,
      unavailable: null, summary: null, items: [], offset: 0, nextOffset: null, sourceCapped: false, fence: { buildings: [B], cashbooks: [], orgWide: false } });
    return Response.json({ organizationId: ORG, domain: args.p_domain, ...empty(args.p_domain), items: [], nextCursor: null });
  };
  const supabase = { url: 'https://example.invalid/', publishableKey: 'sb_publishable_test' };
  const readAuthority = createReadCatalogAuthority({ authority: f.authority, connectionStore: f.connectionStore, clock: () => f.clock.now });
  const domains = createDomainMount({ authority: f.authority, connectionStore: f.connectionStore, crypto: f.crypto, auth: f.auth, supabase, dependencyScope, fetch, clock: () => f.clock.now, readAuthority }).createService();
  const run = async (operation, input, names) => {
    const receipt = await domains.prepareDomain(f.token, operation, input, names ? { signal: f.signal, names } : { signal: f.signal });
    return domains.finalizeDomain(f.token, receipt, { signal: f.signal });
  };
  const value = await run('customers', domainInput('customers', { limit: 3 }), { buildingName: '950nk', roomName: 'London 5' });
  assert.deepEqual(calls.map(call => call.name), ['hermes_building_directory_v1', 'hermes_room_directory_v1', 'hermes_domain_read_fast_v1', 'hermes_domain_read_fast_v1']);
  assert.ok(calls.every(call => call.bearer === `Bearer ${f.bearer}`), 'every call carries the asker JWT');
  assert.deepEqual(calls[0].args, { p_organization_id: ORG, p_building_ids: [A, B, C] });
  assert.deepEqual(calls[1].args, { p_organization_id: ORG, p_building_ids: [A], p_room_name: 'London 5' });
  assert.deepEqual(calls[2].args.p_input, { query: '', limit: 50, cursor: null, buildingId: A, status: null }, 'SQL input keys unchanged, id resolved, page 50');
  assert.equal(calls[3].args.p_input.cursor, id(650));
  assert.deepEqual(value.items.map(row => row.id), [id(602), id(650), id(651)]);
  assert.deepEqual(value.roomFilter, { roomIds: [R(1)], roomNames: ['London 5'], buildingIds: [A], scannedRows: 52, pages: 2, more: false, filteredOn: 'page' });
  assert.equal(value.nextCursor, null);
  assert.deepEqual(value.summary, { count: 3, byStatus: null, sum: {}, withoutContract: null },
    'every page read: the summary of the kept rows, never the SQL 52 of the building; their contract status/history is not in the rows (null)');
  // Asking for two: the first page already holds them ⇒ one read, cut, cursor = last kept row, more = true.
  calls.length = 0;
  const two = await run('customers', domainInput('customers', { limit: 2 }), { buildingName: '950nk', roomName: 'London 5' });
  assert.deepEqual([calls.filter(call => call.name === 'hermes_domain_read_fast_v1').length, two.items.map(row => row.id), two.nextCursor, two.roomFilter.more], [1, [id(602), id(650)], id(650), true]);
  assert.equal(two.summary, null, 'rows left unread: no figure rather than a wrong one');
  // Receivables (fast plan since B2): query becomes the room name, the seven v2 keys stay; the cached lane (leads) makes no directory call without names.
  calls.length = 0;
  await run('receivables', domainInput('receivables', {}), { buildingName: '950NK', roomName: 'London 5' });
  assert.deepEqual(calls.map(call => call.name), ['hermes_building_directory_v1', 'hermes_room_directory_v1', 'hermes_domain_read_fast_v1']);
  assert.deepEqual(calls[2].args.p_input, { query: 'London 5', limit: 50, cursor: null, buildingId: A, status: null, fromDate: null, toDate: null });
  calls.length = 0; await run('leads', domainInput('leads', {}));
  assert.deepEqual(calls.map(call => call.name), ['hermes_domain_read_v1'], 'no names ⇒ no directory');
  await assert.rejects(run('leads', domainInput('leads', {}), { buildingName: 'Sài Gòn' }), unresolved(/Không thấy toà 'Sài Gòn'/));
  // A deferred input (room_detail needs roomId): resolved, validated, then granted per report; the read RPC receives the id.
  calls.length = 0;
  await run('report', { report: 'room_detail', params: {} }, { buildingName: 'London Garden', roomName: 'London 5' });
  assert.deepEqual(calls.map(call => call.name), ['hermes_building_directory_v1', 'hermes_room_directory_v1', 'hermes_w2_read_v1']);
  assert.deepEqual(calls[2].args.p_input, { report: 'room_detail', params: { roomId: R(3) }, limit: 20, offset: 0 });
  await assert.rejects(run('report', { report: 'room_detail', params: {} }, { buildingName: 'London Garden' }), unresolved(/^Báo cáo room_detail không lọc theo toà\.$/), 'a building alone fits no slot of room_detail');
  await assert.rejects(run('report', { report: 'room_detail', params: {} }), code('invalid_request'), 'no names: the validator still requires roomId');
  // A complete offset-paged report without a summary of its own gets {count} after the validator; a page of it never does.
  const upcoming = extra => run('occupancy_report', domainInput('occupancy_report', { report: 'upcoming', days: 60, ...extra }));
  const whole = await upcoming({ limit: 50 });
  assert.deepEqual([whole.items.length, whole.nextOffset, whole.summary], [15, null, { count: 15 }], 'full50e question 14: 15, not a count by the model');
  const first = await upcoming({ limit: 10 }), last = await upcoming({ limit: 10, offset: 10 });
  assert.deepEqual([first.items.length, first.nextOffset, first.summary], [10, 10, null], 'more to read: null');
  assert.deepEqual([last.items.length, last.nextOffset, last.summary], [5, null, null], 'the last page alone is not the set');
  // crm_read_report (wave 2) has the same shape: the complete empty run above counts 0.
  assert.deepEqual((await run('report', { report: 'room_detail', params: {} }, { buildingName: 'London Garden', roomName: 'London 5' })).summary, { count: 0 });
  // crm_auth_context directory port: company name and the buildings of the widest read scope.
  calls.length = 0;
  const receipt = await domains.prepareContext(f.token, { organizationId: ORG, buildingIds: [A, B, C], contextVersion: VERSION }, { signal: f.signal });
  const context = await domains.finalizeContext(f.token, receipt, { signal: f.signal });
  assert.deepEqual(context, { organizationName: 'Công ty Thử', userName: 'Người Dùng Thử', buildings: BUILDINGS,
    companyRules: [{ number: 1, text: 'Báo giá phòng kèm link ảnh trên web.' }] });
  assert.deepEqual(calls.map(call => call.name).sort(), ['hermes_building_directory_v1', 'hermes_company_rules_v1', 'hermes_organization_name_v1', 'hermes_user_display_name_v1']);
  // Đợt 5: không cache — quy tắc vừa duyệt / ngừng hiện ngay ở lần gọi kế (cùng token, cùng contextVersion).
  companyRules = { rules: [] }; calls.length = 0;
  const again = await domains.finalizeContext(f.token, await domains.prepareContext(f.token, { organizationId: ORG, buildingIds: [A, B, C], contextVersion: VERSION }, { signal: f.signal }), { signal: f.signal });
  assert.deepEqual([again.companyRules, calls.map(call => call.name)], [[], ['hermes_company_rules_v1']]);
  // Review C2: quy tắc 300 điểm mã có emoji (305 đơn vị UTF-16) qua nguyên vẹn. Khuôn lệch / RPC lỗi ⇒ companyRules null, phần còn lại của ngữ cảnh
  // giữ nguyên, và cổng báo đúng một lần qua onCompanyRulesUnavailable (broker ghi mã cố định); không bao giờ hỏng cả ngữ cảnh.
  let flagged = 0;
  const contextWith = (options = {}) => domains.prepareContext(f.token, { organizationId: ORG, buildingIds: [A, B, C], contextVersion: VERSION }, { signal: f.signal })
    .then(pending => domains.finalizeContext(f.token, pending, { signal: f.signal, onCompanyRulesUnavailable() { flagged += 1; }, ...options }));
  companyRules = { rules: [{ number: 1, text: ruleOf(300) }] };
  assert.deepEqual([(await contextWith()).companyRules, flagged], [[{ number: 1, text: ruleOf(300) }], 0]);
  const failure = (status, body) => () => Response.json(body, { status });
  for (const [label, bad, reply] of [['control character', { rules: [{ number: 1, text: 'x\u0007' }] }], ['301 code points', { rules: [{ number: 1, text: ruleOf(301) }] }],
    ['duplicate number', { rules: [{ number: 1, text: 'a' }, { number: 1, text: 'b' }] }], ['extra field', { rules: [{ number: 1, text: 'a', status: 'active' }] }],
    ['rules null', { rules: null }], ['21 rules', { rules: Array.from({ length: 21 }, (_, i) => ({ number: i + 1, text: 'Quy tắc giả 🔑' })) }],
    ['SQL error 500', null, failure(500, { code: 'XX000', message: 'synthetic', details: null, hint: null })],
    ['SQL bad request 22023', null, failure(400, { code: '22023', message: 'synthetic', details: null, hint: null })],
    ['not JSON', null, () => new Response('<html>', { status: 502 })]]) {
    companyRules = bad; companyRulesReply = reply ?? null; flagged = 0;
    const degraded = await contextWith();
    assert.deepEqual(degraded, { organizationName: 'Công ty Thử', userName: 'Người Dùng Thử', buildings: BUILDINGS, companyRules: null }, label);
    assert.equal(flagged, 1, `${label}: reported once`);
  }
  // Huỷ của chính lời gọi và lỗi quyền-phiên (người hỏi có thể vừa mất quyền đọc công ty) vẫn là lỗi, không báo "quy tắc hỏng".
  for (const [label, reply, expected] of [['42501', failure(403, { code: '42501', message: 'synthetic', details: null, hint: null }), 'forbidden'],
    ['401', failure(401, { message: 'synthetic' }), 'unauthorized'], ['PT409', failure(409, { code: 'PT409', message: 'synthetic', details: null, hint: null }), 'context_changed']]) {
    companyRulesReply = reply; flagged = 0;
    await assert.rejects(contextWith(), code(expected), label);
    assert.equal(flagged, 0, label);
  }
  const controller = new AbortController();
  let started; const inFlight = new Promise(resolve => { started = resolve; });
  companyRulesReply = options => { started(); return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })); };
  flagged = 0;
  const hanging = contextWith({ signal: controller.signal });
  await inFlight; controller.abort();
  await assert.rejects(hanging, error => error?.name === 'AbortError' || code('timeout')(error), 'an aborted call stays a failure (never a context without the rules)');
  assert.equal(flagged, 0);
  companyRulesReply = null;
  companyRules = { rules: [{ number: 1, text: 'Báo giá phòng kèm link ảnh trên web.' }] };
  // The name must be the connection's own user: another id from SQL fails closed (new token digest, so no cache hit).
  displayUser = A;
  const other = services(t), otherDomains = createDomainMount({ authority: other.authority, connectionStore: other.connectionStore, crypto: other.crypto, auth: other.auth,
    supabase, dependencyScope, fetch, clock: () => other.clock.now }).createService();
  const otherReceipt = await otherDomains.prepareContext(other.token, { organizationId: ORG, buildingIds: [A], contextVersion: VERSION }, { signal: other.signal });
  await assert.rejects(otherDomains.finalizeContext(other.token, otherReceipt, { signal: other.signal }), code('backend_unavailable'));
  displayUser = USER;
  // The name is display text or null (no profile name): a non-text name fails closed; null passes through as null.
  for (const [bad, expected] of [[42, 'backend_unavailable'], ['', 'backend_unavailable'], ['Tên\u0007lạ', 'backend_unavailable'], [null, null]]) {
    displayName = bad;
    const fresh = services(t), freshDomains = createDomainMount({ authority: fresh.authority, connectionStore: fresh.connectionStore, crypto: fresh.crypto, auth: fresh.auth,
      supabase, dependencyScope, fetch, clock: () => fresh.clock.now }).createService();
    const freshReceipt = await freshDomains.prepareContext(fresh.token, { organizationId: ORG, buildingIds: [A], contextVersion: VERSION }, { signal: fresh.signal });
    const outcome = freshDomains.finalizeContext(fresh.token, freshReceipt, { signal: fresh.signal });
    if (expected === null) assert.equal((await outcome).userName, null, 'a user without a profile name: null');
    else await assert.rejects(outcome, code(expected), `name ${JSON.stringify(bad)}`);
  }
  displayName = 'Người Dùng Thử';
  await assert.rejects(domains.prepareContext(f.token, { organizationId: ORG, buildingIds: [A] }, { signal: f.signal }), code('invalid_request'));
  // Directory SQL not deployed yet (PGRST202): crm_auth_context degrades to null (another connection, so no cache hit); name
  // resolution itself still fails closed.
  const absent = async (url, options) => ['_directory_v1', 'organization_name', 'user_display_name', 'company_rules'].some(part => new URL(url).pathname.includes(part))
    ? Response.json({ code: 'PGRST202', message: 'absent', details: null, hint: null }, { status: 404 }) : fetch(url, options);
  const g = services(t);
  const degraded = createDomainMount({ authority: g.authority, connectionStore: g.connectionStore, crypto: g.crypto, auth: g.auth, supabase, dependencyScope, fetch: absent, clock: () => g.clock.now }).createService();
  const pending = await degraded.prepareContext(g.token, { organizationId: ORG, buildingIds: [A, B, C], contextVersion: VERSION }, { signal: g.signal });
  let absentFlagged = 0;
  assert.deepEqual(await degraded.finalizeContext(g.token, pending, { signal: g.signal, onCompanyRulesUnavailable() { absentFlagged += 1; } }),
    { organizationName: null, userName: null, buildings: null, companyRules: null });
  assert.equal(absentFlagged, 0, 'review C2: a function not deployed yet (PGRST202) is not a failed read');
  const receiptAbsent = await degraded.prepareDomain(g.token, 'leads', domainInput('leads', {}), { signal: g.signal, names: { buildingName: '950NK' } }).catch(error => error);
  assert.ok(code('backend_unavailable')(receiptAbsent), 'a read with a name fails closed without the directory');
});

// Review C2 (Đợt 5): SQL (char_length), web và validateActionParams đếm 300 ký tự của quy tắc theo ĐIỂM MÃ; trước đây resolver đếm .length UTF-16
// ⇒ quy tắc 300 ký tự có 5 emoji (305 đơn vị) đã duyệt bị coi là sai khuôn.
test('review C2: companyRules counts code points like SQL char_length — 300 with emoji pass whole, 301 is malformed', async () => {
  const RULE_300 = ruleOf(300), RULE_301 = ruleOf(301);
  assert.deepEqual([[...RULE_300].length, RULE_300.length, [...RULE_301].length, RULE_301.length], [300, 305, 301, 306]);
  let reply;
  const resolver = createReadNameResolver({ rpc: async (name, _token, args, options, transport) => {
    assert.deepEqual([name, args, options.signal instanceof AbortSignal, transport], ['hermes_company_rules_v1', { p_organization_id: ORG }, true, { optional: true }]);
    return structuredClone(reply);
  } });
  const read = () => resolver.companyRules({ accessToken: 'bearer-fixture', organizationId: ORG, signal, optional: true });
  reply = { rules: [{ number: 1, text: RULE_300 }, { number: 2, text: 'Báo giá phòng kèm link ảnh 📸' }] };
  assert.deepEqual(await read(), reply.rules);
  // 300 điểm mã toàn emoji = 600 đơn vị UTF-16: vẫn đủ trần.
  reply = { rules: [{ number: 1, text: '🏠'.repeat(300) }] };
  assert.deepEqual(await read(), reply.rules);
  for (const bad of [RULE_301, '🏠'.repeat(301), 'a'.repeat(301)]) {
    reply = { rules: [{ number: 1, text: bad }] };
    await assert.rejects(read(), code('backend_unavailable'), `${[...bad].length} code points`);
  }
});

// Review C2 đầu-cuối: broker thật + domain mount thật + transport thật (fetch giả). Quy tắc hỏng không làm hỏng crm_auth_context; dấu vết là
// mã cố định company_rules_unavailable trong dòng tool_call_timing (callLog của host), không nội dung quy tắc, không thông điệp lỗi.
test('review C2 end to end: crm_auth_context through the real broker and domain mount — 300 code points with emoji pass; a broken rules read leaves the context whole with companyRules null and tool_call_timing company_rules_unavailable', async t => {
  const f = services(t), dependencyScope = createDependencyScope(); t.after(() => dependencyScope.close());
  let rules = () => Response.json({ rules: [{ number: 1, text: ruleOf(300) }] });
  const fetch = async (url, options) => {
    const name = new URL(url).pathname.replace('/rest/v1/rpc/', ''), args = JSON.parse(options.body);
    if (name === 'hermes_company_rules_v1') return rules();
    if (name === 'hermes_building_directory_v1') return Response.json({ buildings: BUILDINGS.filter(row => args.p_building_ids.includes(row.id)) });
    if (name === 'hermes_organization_name_v1') return Response.json({ id: args.p_organization_id, name: 'Công ty Thử' });
    if (name === 'hermes_user_display_name_v1') return Response.json({ id: USER, name: 'Người Dùng Thử' });
    return assert.fail(`unexpected RPC ${name}`);
  };
  const supabase = { url: 'https://example.invalid/', publishableKey: 'sb_publishable_test' };
  const domains = createDomainMount({ authority: f.authority, connectionStore: f.connectionStore, crypto: f.crypto, auth: f.auth, supabase, dependencyScope, fetch, clock: () => f.clock.now }).createService();
  const logs = [], audits = [];
  const broker = createBroker({ authority: f.authority, domains, dependencyScope, clock: () => f.clock.now,
    audit: async event => { audits.push(structuredClone(event)); }, callLog: record => { logs.push(record); } });
  const ask = async () => { logs.length = 0; return JSON.parse((await broker.callTool(f.token, 'crm_auth_context', {})).content[0].text); };
  const whole = await ask();
  assert.deepEqual(whole.companyRules.rules, [{ number: 1, text: ruleOf(300) }], '300 code points (305 UTF-16 units) reach the model whole');
  assert.deepEqual([logs.length, logs[0].outcome, logs[0].code], [1, 'ok', null]);
  for (const [label, reply] of [['301 code points', () => Response.json({ rules: [{ number: 1, text: ruleOf(301) }] })],
    ['SQL error', () => Response.json({ code: 'XX000', message: 'synthetic failure text', details: null, hint: null }, { status: 500 })]]) {
    rules = reply;
    const degraded = await ask();
    assert.equal(degraded.companyRules, null, label);
    assert.deepEqual([degraded.organizationName, degraded.userName, degraded.buildings, degraded.userId], ['Công ty Thử', 'Người Dùng Thử', BUILDINGS, USER], `${label}: the rest unchanged`);
    assert.deepEqual([logs.length, logs[0].tool, logs[0].outcome, logs[0].code], [1, 'crm_auth_context', 'ok', 'company_rules_unavailable'], label);
    const trace = JSON.stringify([logs, audits]);
    for (const text of ['Khách báo', '🏠', 'synthetic failure text', 'XX000']) assert.equal(trace.includes(text), false, `${label}: no rule text or raw error in any trace`);
  }
  // Mất quyền đọc công ty (42501 của hàm quy tắc) vẫn là lỗi của cả lời gọi.
  rules = () => Response.json({ code: '42501', message: 'synthetic', details: null, hint: null }, { status: 403 });
  await assert.rejects(broker.callTool(f.token, 'crm_auth_context', {}), code('forbidden'));
});
