import { createTaskServiceWithOptions } from './task-input-adapter.mjs';
import { createTaskAuth, createTaskReads } from './task-adapter.mjs';
import { createServer } from 'node:http';
import { createRoomPassAuth, createRoomPassReads, createRoomPassService } from './room-pass-adapter.mjs';
import { createCustomerActionAuth, createCustomerActionReads, createCustomerActionService } from './customer-action-adapter.mjs';
import { createSaleActionAuth, createSaleActionReads, createSaleActionService } from './sale-action-adapter.mjs';
import { SALE_ACTIONS } from './sale-action-contract.mjs';
import { createSalePolicyAuth, createSalePolicyReads, createSalePolicyService } from './sale-policy-adapter.mjs';
import { createSaleBulkService } from './sale-bulk-adapter.mjs';
import { createDomainMount } from './domain-mount.mjs';
import { publicWebOrigin as isPublicWebOrigin } from './public-link.mjs';
import { createCrmPermissionGaps } from './crm-permission-gaps.mjs';
import { createDomainAuthAdapter, createSupabaseDomainReads } from './domain-adapter.mjs';
import { createScheduleMount } from './schedule-mount.mjs';
import { createScheduleAuthAdapter, createSupabaseScheduleReads } from './schedule-adapter.mjs';
import { createZaloBroadcastService } from './zalo-broadcast-adapter.mjs';
import { createWorkMemoryAuthAdapter, createSupabaseWorkMemoryReads } from './work-memory-adapter.mjs';
import { createWorkMemoryService } from './work-memory-service.mjs';
import { createWorkMemoryRetention } from './work-memory-retention.mjs';
import { createHash } from 'node:crypto';
import { BrokerError, TOOLS_LIST_MAX_BYTES, createBroker } from './broker.mjs';
import { createGroupPreviewMount } from './group-preview-mount.mjs';
import { createExternalGroupMount } from './external-group-mount.mjs';
import { createHermesCapabilityAuthAdapter, createSupabaseGroupPreviewReads } from './group-preview-adapter.mjs';
import { createStoreTransport } from './store-transport.mjs';
import { createDurableConnectionStore } from './durable-connection-store.mjs';
import { createSessionCrypto } from './session-crypto.mjs';
import { createSupabaseDurableAuthAdapter } from './supabase-durable-auth-adapter.mjs';
import { createDurableAuthority } from './durable-authority.mjs';
import { AUTHORITY_CONTEXT_CACHE, DEFAULT_AUTHORITY_CACHE_TTL_MS, createAuthorityContextCache, validAuthorityCacheTtl } from './authority-context-cache.mjs';
import { createReadCatalogAuthority } from './read-catalog-authority.mjs';
import { createConnectionControlPlane, createSupabaseAssistantSignIn, createSupabaseConnectionPreparation } from './connection-control-plane.mjs';
import { createConnectionManagement, createSupabaseConnectionManagementReads } from './connection-management.mjs';
import { createConnectionHttpHandler } from './connection-http.mjs';
import { createConnectionRenewal } from './connection-renewal.mjs';
import { createConnectionMaintenance } from './connection-maintenance.mjs';
import { createConnectionRecovery } from './connection-recovery.mjs';
import { createRefreshManager } from './refresh-manager.mjs';
import { createDurableRefreshStore } from './durable-refresh-store.mjs';
import { createSupabaseRefreshProvider } from './supabase-refresh-provider.mjs';
import { createMcpHttpHandler } from './mcp-http.mjs';
import { createRoomReadService, createSupabaseRoomReads, ROOM_READ_MODES } from './room-read-service.mjs';
import { createZaloBindingService } from '../hermes-zalo-router/binding-service.mjs';
import { createZaloBindingPorts } from '../hermes-zalo-router/binding-adapter.mjs';
import { createZaloBindingHttpHandler } from '../hermes-zalo-router/binding-http.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createConnectorHealth } from './connector-health.mjs';
import { createActionCatalog } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { createVoucherPhotos, VOUCHER_PHOTO_ROUTE } from './voucher-photo.mjs';
import { createActionAuth, createActionLiveCatalog, createActionReads, createActionService } from './action-adapter.mjs';
import { PROBE_CONFIRM, PROBE_NOTE } from './action-probe-contract.mjs';
import { TASK_ACTION } from './task-contract.mjs';
// Danh mục production + thao tác của từng trang mà cấu hình host bật bằng actionPages (mỗi trang một dòng); dùng chung với
// catalog-names.mjs (kiểm hướng dẫn chuẩn infra/hermes-skills).
import { ACTION_PAGE_CATALOGS, PRODUCTION_ACTIONS } from './action-page-catalogs.mjs';
import { LEARNING_DIGEST, learningPresenters } from './learning-action-contract.mjs';

const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function reply(response, status, error) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', connection: 'close' });
  response.end(JSON.stringify({ error }));
}

/** Trusted composition only: constructs one durable authority/business core.
 * No listen(), env/vault lookup, DB provisioning, refresh scheduler or logger.
 * The caller owns the injected dedicated pool and must construct it with the
 * reviewed createStorePool TLS/principal/timeout contract; close() never ends it.
 * Keyring is copied by createSessionCrypto and owned by this composition. Caller
 * owns erasure of its original key bytes and supplying an explicit audit sink.
 * Deploy on a trusted loopback listener behind reviewed same-origin TLS. Exact
 * Host authorities include explicit ports; forwarded headers never override it.
 * Fixed context and available-room reads share the broker's authority/quota/audit.
 * Room discovery additionally requires rooms.view and mapped assistant scopes;
 * its final bound SQL decision follows audit. No future-tool switch is exposed.
 * MCP has the broker's own bounded deadline; its API currently accepts no caller
 * AbortSignal. Disconnect prevents delivery but does not immediately cancel the
 * broker. Its handler retains capacity until that bounded work settles. Browser
 * writes propagate disconnect through the existing connection HTTP handler.
 * resolveConnection() returns a fresh, fixed owner projection to the trusted
 * host (connector maintenance). It shares HTTP admission and is aborted/drained
 * on close. Its promise includes actual authority dependency drain, even after
 * an adapter timeout.
 * renewConnection() is a trusted host API with separate bounded admission;
 * it is not an HTTP route or model tool and never refreshes provider credentials.
 * beginConnectionMaintenance() composes token-derived fenced provider refresh
 * and renewal. It is not automatically scheduled and never accepts caller
 * credential refs; the connector reaches it through
 * beginExternalConnectionMaintenance(), which parks that token's MCP admission.
 * beginExternalConnectionRecovery() parks the same admission for the recovery
 * lane (connection-recovery.mjs): once the Auth provider answers a reachability
 * probe, SQL alone decides whether a lapsed token lease is revived, then an
 * unready provider session is refreshed through the SAME refresh manager and
 * provider. It grants nothing by itself: the token is served again only
 * once resolveConnection()/maintenance admit it with live Auth/CRM authority.
 * close() blocks admission, aborts renewals, destroys sockets, awaits handlers
 * and direct renewal/maintenance dependency promises, then destroys its
 * keyring. Socket loss/unknown write ACK is NOT rollback or a retry guarantee;
 * Nested adapters own transport cancellation; draining their public promises
 * does not prove an in-flight database write rolled back.
 * optional handoff.stage persists an encrypted host WAL before activation. The
 * host must inject it and own its close after backend.close; this backend
 * tracks actual stage I/O but never lists/decrypts WAL.
 * Quota/admission remain process-local; this is not a multi-replica deployment.
 */
const LIMIT_KEYS = ['requestsPerMinute', 'toolCallsPerMinute', 'callTimeoutMs', 'maintenanceWaitMs'];
const DEFAULT_BACKEND_LIMITS = Object.freeze({ requestsPerMinute: 60, toolCallsPerMinute: 60, callTimeoutMs: 10_000, maintenanceWaitMs: 0 });
const MAX_REQUEST_BUDGET_MS = 25_000;
const integerIn = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function backendLimits(value) {
  if (value === undefined) return DEFAULT_BACKEND_LIMITS;
  if (!exact(value, LIMIT_KEYS) || !integerIn(value.requestsPerMinute, 1, 600) ||
      !integerIn(value.toolCallsPerMinute, 1, value.requestsPerMinute) || !integerIn(value.callTimeoutMs, 1000, 30_000) ||
      !integerIn(value.maintenanceWaitMs, 0, 10_000) ||
      // Wait + whole-call deadline must finish before the Hermes MCP client timeout
      // (30 s) and this server's 35 s idle-socket cut-off.
      value.callTimeoutMs + value.maintenanceWaitMs > MAX_REQUEST_BUDGET_MS) throw new TypeError('invalid_backend_config');
  return Object.freeze(Object.fromEntries(LIMIT_KEYS.map(key => [key, value[key]])));
}

/** Optional `limits` (all four keys): per-connection sliding-window request and
 * tools/call rates, the broker's total deadline for one MCP invocation, and how
 * long an external MCP request waits for its connection's maintenance fence
 * before answering 503 connection_maintenance (0 keeps the immediate 503).
 * Optional `callLog(record)`: one tool_call_timing record per broker invocation
 * (phase durations, result size, outcome; never arguments, results or tokens).
 * The host owns the sink; this composition still has no logger of its own.
 * Optional `authorityCacheTtlMs` (default 24 h, 0 = off, else 1 min–24 h): how long
 * MCP calls and the host renewal lane may reuse a connection's last CRM authorization
 * read (authority-context-cache.mjs) while its permission version is unchanged; group
 * preview/send never does, and every business RPC still decides its own permission.
 */
export function createHermesBackend(configuration = {}) {
  const optional = ['fetch', 'clock', 'handoff', 'connectorOnly', 'limits', 'readFastPath', 'roomRead', 'callLog', 'actionProbe', 'actionPages', 'publicWebOrigin',
    'authorityCacheTtlMs'];
  if (!plain(configuration) || Object.keys(configuration).some(key => !['supabase', 'store', 'encryption', 'http', 'audit', ...optional].includes(key)) ||
      !exact(configuration.supabase, ['url', 'publishableKey']) || !exact(configuration.store, ['pool', 'expectedRole']) ||
      !exact(configuration.encryption, ['activeKeyVersion', 'keys']) || !exact(configuration.http, ['allowedHosts', 'allowedOrigins']) ||
      typeof configuration.audit !== 'function' || (Object.hasOwn(configuration, 'fetch') && typeof configuration.fetch !== 'function') ||
      (Object.hasOwn(configuration, 'clock') && typeof configuration.clock !== 'function') ||
      (Object.hasOwn(configuration, 'connectorOnly') && configuration.connectorOnly !== true) ||
      (Object.hasOwn(configuration, 'readFastPath') && typeof configuration.readFastPath !== 'boolean') ||
      // Direct room tool source: 'legacy' (scope map + whole sale page) or 'page' (B3 SQL page RPC).
      (Object.hasOwn(configuration, 'roomRead') && !ROOM_READ_MODES.includes(configuration.roomRead)) ||
      (Object.hasOwn(configuration, 'callLog') && typeof configuration.callLog !== 'function') ||
      // Đợt 1 nền chung: true chỉ trên connector TEST (danh mục thử probe.*, D6). Vắng/false = danh mục rỗng: ba tool
      // crm_action_* không hiện, không gọi RPC nào của họ này.
      (Object.hasOwn(configuration, 'actionProbe') && typeof configuration.actionProbe !== 'boolean') ||
      // Đợt 2: trang có thao tác ghi thật được nạp thêm vào danh mục (vd ['contract'], đợt 3 học có kiểm duyệt: ['learning']). Vắng/[] = chỉ
      // danh mục production (thao tác Thu chi expense.*), không nạp thao tác của trang nào khác. Phiên chính bật sau khi migration của trang đã áp.
      (Object.hasOwn(configuration, 'actionPages') && (!Array.isArray(configuration.actionPages) ||
        configuration.actionPages.some(page => typeof page !== 'string' || !Object.hasOwn(ACTION_PAGE_CATALOGS, page)) ||
        new Set(configuration.actionPages).size !== configuration.actionPages.length)) ||
      // Lượt 11 (D-HĐ9): origin web (https) để ghép link công khai của HĐ; vắng = crm_read_contract_detail trả publicLink null.
      (Object.hasOwn(configuration, 'publicWebOrigin') && !isPublicWebOrigin(configuration.publicWebOrigin)) ||
      // Hạn nhớ quyền CRM (28/10, 22/12); vắng = 24 giờ, 0 = tắt (đọc quyền thật mọi lượt).
      (Object.hasOwn(configuration, 'authorityCacheTtlMs') && !validAuthorityCacheTtl(configuration.authorityCacheTtlMs)) ||
      (Object.hasOwn(configuration, 'handoff') && (!exact(configuration.handoff, ['stage']) ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(configuration.handoff, 'stage') ?? {}, 'value') ||
        typeof configuration.handoff.stage !== 'function'))) throw new TypeError('invalid_backend_config');
  const { supabase, store, encryption, http, audit, fetch: request = globalThis.fetch, clock = Date.now, callLog } = configuration;
  let crypto;
  try {
    const limits = backendLimits(configuration.limits);
    const health = createConnectorHealth({ clock });
    const dependencyScope = createDependencyScope();
    const transport = createStoreTransport({ pool: store.pool, expectedRole: store.expectedRole, dependencyScope });
    const retention = createWorkMemoryRetention({ transport });
    const connectionStore = createDurableConnectionStore({ transport, clock });
    crypto = createSessionCrypto(encryption);
    const baseAuth = createSupabaseDurableAuthAdapter({ ...supabase, fetch: request, clock, dependencyScope });
    const groupAuth = createHermesCapabilityAuthAdapter({ baseAuth,
      reads: createSupabaseGroupPreviewReads({ ...supabase, fetch: request, dependencyScope }) });
    const memoryReads = createSupabaseWorkMemoryReads({ ...supabase, fetch: request, dependencyScope });
    const memoryAuth = createWorkMemoryAuthAdapter({ baseAuth: groupAuth, reads: memoryReads });
    const scheduleAuth = createScheduleAuthAdapter({ baseAuth: memoryAuth,
      reads: createSupabaseScheduleReads({ ...supabase, fetch: request, dependencyScope }) });
    const domainAuth = createDomainAuthAdapter({ baseAuth: scheduleAuth, reads: createSupabaseDomainReads({ ...supabase, fetch: request, dependencyScope }) });
    const roomPassAuth = createRoomPassAuth({ baseAuth: domainAuth, reads: createRoomPassReads({ ...supabase, fetch: request, dependencyScope }) });
    // Each optional capability RPC absent (PGRST202) leaves its keys ungranted;
    // a present one is bound to the same caller/membership/policy version.
    const customerAuth = createCustomerActionAuth({ baseAuth: roomPassAuth, reads: createCustomerActionReads({ ...supabase, fetch: request, dependencyScope }) });
    // Thao tác ghi dùng chung (crm_action_*): danh mục production = thao tác trang Thu chi (Đợt 2; họ crm_expense_* cũ đã gỡ — TC1,
    // cùng khoá income_expenses.create), Công việc (Đợt 2b: task.create; Mốc 3: task.update, task.cancel; Mốc 4: task.create_batch) và
    // Hoá đơn (Đợt 3 Mốc 3: invoice.collect, khoá riêng thu_tien.collect_transfer seed TẮT ⇒ không hiện tới khi bật khoá) + thao tác
    // của các trang host bật (actionPages, vd. Hợp đồng). Thao tác chỉ hiện khi khoá registry bật và hermes_action_capabilities_v1 cấp;
    // RPC trang chưa áp (PGRST202) ⇒ action_disabled. Trang đã bật mà khoá còn TẮT trong registry ⇒ không kết nối nào giữ khoá ⇒ thao
    // tác ẩn; hermes_action_capabilities_v1 vắng (PGRST202) ⇒ không cấp khoá nào. Thao tác thử chỉ nạp thêm khi host bật actionProbe
    // (connector TEST). actionLive = danh mục thao tác SỐNG phía SQL, ghi lại mỗi lần đọc capability: thao tác Công việc sống ⇒ khoá
    // của nó CHỈ đến từ lớp này và tool cũ tương ứng nghỉ hưu; chưa sống (connector mới + DB cũ) thì lớp task cũ cấp khoá như
    // trước. Khoá nhận được = HERMES_ACTION_CAPABILITIES của capability-contract (mặc định của createActionCatalog): thao tác nào
    // khai khoá ngoài hợp đồng thì danh mục từ chối nạp, connector không khởi động. Đợt 3 Hoá đơn (Mốc 3–4): invoice.collect
    // (khoá thu_tien.collect_transfer) và invoice.meter_record (khoá meter_readings.create) nằm trong danh mục production như #279,
    // cả hai khoá seed TẮT ⇒ ẩn tới khi bật khoá.
    const actionCatalog = createActionCatalog([...PRODUCTION_ACTIONS,
      ...(configuration.actionProbe === true ? [PROBE_NOTE, PROBE_CONFIRM] : []),
      ...(configuration.actionPages ?? []).flatMap(page => ACTION_PAGE_CATALOGS[page])]);
    const actionLive = createActionLiveCatalog();
    // Khoá do HAI lớp cùng cần chỉ được MỘT lớp cấp (lớp sau thấy khoá đã có ⇒ context_changed cho mọi kết nối; sự cố TEST 23/10 khi
    // bật actionPages contract cùng sale_phong.lock_room). Khoá của lớp Sale (SALE_ACTIONS) do lớp Sale cấp như production; thao tác
    // trang dùng chung khoá đó (contract.room_lock / room_unlock) mượn khoá, không cấp lại. tasks.* đã phối hợp riêng (live, task-adapter).
    const actionAuth = createActionAuth({ baseAuth: customerAuth, catalog: actionCatalog, live: actionLive,
      borrowedKeys: actionCatalog.keys.filter(key => SALE_ACTIONS.includes(key)),
      reads: createActionReads({ ...supabase, fetch: request, dependencyScope, catalog: actionCatalog }) });
    const saleAuth = createSaleActionAuth({ baseAuth: actionAuth, reads: createSaleActionReads({ ...supabase, fetch: request, dependencyScope }) });
    const policyAuth = createSalePolicyAuth({ baseAuth: saleAuth, reads: createSalePolicyReads({ ...supabase, fetch: request, dependencyScope }) });
    const auth = createTaskAuth({ baseAuth: policyAuth, reads: createTaskReads({ ...supabase, fetch: request, dependencyScope }),
      createFromActions: actionCatalog.keys.includes(TASK_ACTION), actionIds: actionCatalog.ids, live: actionLive });
    // Lượt 11: khoá thao tác bật cho kết nối + công ty mà người dùng thiếu quyền CRM (theo ảnh chụp quyền) ⇒ runtime báo forbidden thay
    // vì action_disabled. Chỉ authority đầy đủ ghi (thao tác ghi không đi đường đọc nhanh).
    const permissionGaps = createCrmPermissionGaps();
    // Nhớ quyền (28/10, 22/12): chỉ lời gọi mang AUTHORITY_CONTEXT_CACHE (broker, dịch vụ nhận contextAuthority và làn gia hạn của host
    // dưới đây) được dùng lại phần đọc quyền CRM. Đường đọc nhanh đọc tập quyền khác (createDomainAuthAdapter) nên có bộ nhớ riêng.
    const newContextCache = () => createAuthorityContextCache({ ttlMs: configuration.authorityCacheTtlMs ?? DEFAULT_AUTHORITY_CACHE_TTL_MS, clock });
    const contextCache = newContextCache(), readContextCache = newContextCache();
    const authority = createDurableAuthority({ auth, connectionStore, crypto, clock, permissionGaps, contextCache });
    // Làn gia hạn/refresh của host: không trả dữ liệu CRM, chỉ giữ token sống; SQL gia hạn (hermes_store_renew_connection_v1) tự
    // kiểm thành viên, chính sách và giới hạn kết nối mỗi lần. Dịch vụ nghiệp vụ: RPC của từng lệnh tự kiểm quyền bằng JWT người dùng.
    // Nhóm Zalo (groupPreviews, externalGroups) giữ authority gốc: xem trước/gửi tin đọc quyền thật.
    const withContext = options => ({ ...(options ?? {}), [AUTHORITY_CONTEXT_CACHE]: true });
    const forgetContext = token => { contextCache.forget(token); readContextCache.forget(token); };
    const remembering = base => Object.freeze({ identifyConnection: base.identifyConnection, forget: forgetContext,
      resolve: (token, options) => base.resolve(token, withContext(options)),
      checkUnchanged: (token, receipt, options) => base.checkUnchanged(token, receipt, withContext(options)) });
    const contextAuthority = remembering(authority);
    const readAuthority = configuration.readFastPath === true ? createReadCatalogAuthority({ connectionStore, clock,
      authority: remembering(createDurableAuthority({ connectionStore, crypto, clock, contextCache: readContextCache,
        auth: createDomainAuthAdapter({ baseAuth, reads: createSupabaseDomainReads({ ...supabase, fetch: request, dependencyScope }) }) })) }) : undefined;
    const workMemory = createWorkMemoryService({ authority: contextAuthority, connectionStore, crypto, auth, reads: memoryReads, clock });
    const renewal = createConnectionRenewal({ authority: contextAuthority, connectionStore, clock });
    const refreshProvider = createSupabaseRefreshProvider({ ...supabase, fetch: request, clock, dependencyScope });
    const refreshManager = createRefreshManager({ store: createDurableRefreshStore({ transport }),
      provider: refreshProvider, crypto, clock, dependencyScope });
    // refreshBeforeMs must be >= the host's renewBeforeMs (host-service.mjs, 600000). The token target is capped at the
    // session expiry (SQL LEAST), and SQL refuses a renewal whose target is not past the token expiry (40001). With a
    // shorter session lead the renewal due at T-10 min finds target = T = token expiry and fails every session cycle.
    const maintenance = createConnectionMaintenance({ authority: contextAuthority, connectionStore, refreshManager, renewal, clock, dependencyScope,
      refreshBeforeMs: 600000 });
    // Làn tự hồi (13/11): cùng scope, cùng refresh manager và cùng mốc refresh phiên 10 phút với làn bảo trì. Phiên còn trong mốc đó
    // được refresh ngay trong cửa sổ SQL vừa bảo đảm cho token, thay vì để làn bảo trì refresh sau, khi cửa sổ đã ngắn đi.
    // providerProbe bắt buộc: làn hồi chạy đúng lúc mạng vừa về, phải thấy Auth trả lời trước khi hỏi SQL và trước mọi refresh
    // (refresh lỗi sau bước dispatch là cách ly phiên vĩnh viễn). Chính provider của refresh manager làm việc dò đó.
    const recovery = createConnectionRecovery({ connectionStore, refreshManager, providerProbe: refreshProvider, clock, dependencyScope,
      refreshBeforeMs: 600000 });
    const roomReads = createRoomReadService({ authority: contextAuthority, connectionStore, crypto, auth, clock, roomRead: configuration.roomRead ?? 'legacy',
      reads: createSupabaseRoomReads({ ...supabase, fetch: request, dependencyScope }) });
    // The concrete preview stack is reachable only through the broker's group
    // methods that need a host-supplied private command context (no MCP route).
    // Construction does not grant a capability, policy or connection action.
    const groupPreviews = createGroupPreviewMount({ auth, authority, connectionStore, crypto, clock, dependencyScope,
      supabase, fetch: request });
    const externalGroups = createExternalGroupMount({ auth, authority, connectionStore, crypto, clock, dependencyScope,
      supabase, fetch: request });
    // Same composed auth: chat_zalo.view/send (group) and manage_automation (schedule).
    const zaloBroadcasts = createZaloBroadcastService({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request });
    const schedules = createScheduleMount({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request }).createService();
    const domains = createDomainMount({ auth, authority: contextAuthority, readAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request,
      ...(configuration.publicWebOrigin === undefined ? {} : { publicWebOrigin: configuration.publicWebOrigin }) }).createService();
    const roomPass = createRoomPassService({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request });
    const tasks = createTaskServiceWithOptions({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request });
    const customers = createCustomerActionService({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request });
    // applyBudgetMs: lượt đồng ý chỉ gửi lệnh ghi khi trần cả lời gọi còn đủ (action-runtime.mjs APPLY_MIN_REMAINING_SHARE).
    // presenters (đợt 3 học có kiểm duyệt): host bật actionPages ["learning"] ⇒ kết quả learning.digest kèm message tất định (link theo
    // publicWebOrigin; origin tin tối không nhận ⇒ không khởi động). Không bật trang ⇒ không bộ dựng nào, kết quả như cũ.
    const voucherPhotos = createVoucherPhotos({ clock });
    const actions = createActionRuntime({ catalog: actionCatalog, clock, live: actionLive, permissionGaps, applyBudgetMs: limits.callTimeoutMs,
      presenters: actionCatalog.get(LEARNING_DIGEST.id) === null ? {} : learningPresenters({ webOrigin: configuration.publicWebOrigin ?? null }),
      service: createActionService({ auth, authority: contextAuthority, connectionStore, crypto, clock, dependencyScope, supabase, fetch: request,
        catalog: actionCatalog, voucherPhotos, statementOrders: transport }) });
    // 64 KiB caps tools/call data (and every other response); the static tools/list catalogue has its own 192 KiB cap.
    const saleActions = createSaleActionService({ authority: contextAuthority, connectionStore, crypto, auth, supabase, fetch: request, dependencyScope, clock });
    const salePolicies = createSalePolicyService({ authority: contextAuthority, connectionStore, crypto, auth, supabase, fetch: request, dependencyScope, clock });
    const saleBulk = createSaleBulkService({ authority: contextAuthority, saleActions });
    const broker = createBroker({ tasks, roomPass, customers, actions, saleActions, salePolicies, saleBulk, authority, roomReads, groupPreviews, externalGroups, workMemory, schedules, zaloBroadcasts, domains, dependencyScope, audit, clock,
      observe: health.record, callLog, authorityCache: { forget: forgetContext }, limits: { maxResultBytes: 65_536, maxToolsListBytes: TOOLS_LIST_MAX_BYTES, maxRequestsPerMinute: limits.requestsPerMinute,
        maxToolCallsPerMinute: limits.toolCallsPerMinute, timeoutMs: limits.callTimeoutMs } });
    // The host owns the WAL and its keyring. Track the actual filesystem promise
    // so an HTTP/control timeout cannot let close erase keys while stage is live.
    const stageHandoff = configuration.handoff?.stage.bind(configuration.handoff);
    const handoff = stageHandoff ? { stage: (record, options) => dependencyScope.track(() => stageHandoff(record, options)) } : undefined;
    const controlPlane = createConnectionControlPlane({ auth, connectionStore, crypto, clock, handoff,
      signInProvider: createSupabaseAssistantSignIn({ ...supabase, fetch: request }),
      preparation: createSupabaseConnectionPreparation({ ...supabase, fetch: request }) });
    const management = createConnectionManagement({ auth, connectionStore, clock, health,
      reads: createSupabaseConnectionManagementReads({ ...supabase, fetch: request, dependencyScope }) });
    const connections = createConnectionHttpHandler({ controlPlane, management, ...http });
    const binding = createZaloBindingService(createZaloBindingPorts({ auth, ...supabase, fetch: request, clock }));
    const zalo = createZaloBindingHttpHandler({ service: binding, ...http });
    // Connection HTTP validates/copies both lists. These separate snapshots fence
    // MCP and unknown routes too, before legacy MCP hostname-only checks.
    const hosts = new Set(http.allowedHosts), origins = new Set(http.allowedOrigins);
    const mcp = createMcpHttpHandler({ broker, allowedHosts: [...new Set([...hosts].map(host => new URL(`http://${host}`).hostname))],
      allowedOrigins: [...origins], allowLargeExpenseCreate: actionCatalog.get('expense.create') !== null });
    const pending = new Set(), closeAbort = new AbortController(); let closing = false, closePromise;
    const externalCalls = new Map();
    const tokenKey = token => typeof token === 'string' && /^hc_[A-Za-z0-9_-]{43}$/.test(token)
      ? createHash('sha256').update(token).digest('hex') : null;
    const releaseExternal = (key, entry) => {
      if (!entry.parked && entry.active.size === 0 && !entry.waiters.size && externalCalls.get(key) === entry) externalCalls.delete(key);
    };
    const externalEntry = key => {
      let entry = externalCalls.get(key);
      if (!entry) { entry = { active: new Set(), waiters: new Set(), parked: false }; externalCalls.set(key, entry); }
      return entry;
    };
    // The connector has no command pump or runtime supervisor. Park
    // admission for this token, drain actual HTTP dependencies, then reuse the
    // existing refresh/renew lane. Socket close alone never frees this fence.
    // Maintenance and recovery share the fence: one lane per token at a time.
    const parkedLane = lane => (token, { signal } = {}) => {
      const key = tokenKey(token);
      if (!configuration.connectorOnly || !key || !(signal instanceof AbortSignal)) throw new BrokerError('invalid_request');
      if (closing || signal.aborted) throw new BrokerError('backend_unavailable');
      if (pending.size >= 16) throw new BrokerError('busy');
      if (externalCalls.get(key)?.parked) throw new BrokerError('busy');
      const entry = externalEntry(key);
      entry.parked = true;
      const combined = AbortSignal.any([signal, closeAbort.signal]);
      let uncertainDrain = false;
      const work = (async () => {
        await Promise.allSettled([...entry.active]);
        if (closing || combined.aborted) throw new BrokerError('backend_unavailable');
        const operation = lane.begin(token, { signal: combined });
        try { return await operation.result; }
        finally { try { await operation.drained; } catch (error) { uncertainDrain = true; throw error; } }
      })();
      const drained = work.then(() => undefined, error => { if (uncertainDrain) throw error; }).finally(() => {
        // Wake waiting MCP requests synchronously: admitted while the fence is
        // open, or refused at once when an uncertain drain retains the fence.
        if (!uncertainDrain) entry.parked = false; else entry.retained = true;
        for (const wake of [...entry.waiters]) wake(!uncertainDrain);
        if (!uncertainDrain) releaseExternal(key, entry);
      });
      pending.add(drained);
      void drained.then(() => pending.delete(drained), () => pending.delete(drained));
      void work.catch(() => {}); void drained.catch(() => {});
      return Object.freeze({ result: work, drained });
    };
    const beginExternalConnectionMaintenance = parkedLane(maintenance), beginExternalConnectionRecovery = parkedLane(recovery);
    const resolveConnection = (token, { signal } = {}) => {
      if (!(signal instanceof AbortSignal)) return Promise.reject(new BrokerError('invalid_request'));
      if (closing || signal.aborted) return Promise.reject(new BrokerError('backend_unavailable'));
      if (pending.size >= 16) return Promise.reject(new BrokerError('busy'));
      const combined = AbortSignal.any([signal, closeAbort.signal]);
      const work = Promise.resolve().then(async () => {
        // Scope only the finite authority lookup. Preserve the 16-call limit
        // when a SQL/Auth observer aborts before its actual transport settles.
        // Vòng bảo trì của connector hỏi mỗi 30 s khi tới hạn gia hạn: chỉ cần chủ/hạn kết nối ⇒ dùng quyền CRM đã nhớ.
        const lookup = dependencyScope.begin(() => authority.resolve(token, { signal: combined, [AUTHORITY_CONTEXT_CACHE]: true }));
        let context;
        try { context = await lookup.result; } finally { await lookup.drained; }
        if (closing || combined.aborted) throw new BrokerError('backend_unavailable');
        const { id: connectionId, assistantId, userId, organizationId, expiresAt } = context.row;
        return Object.freeze({ connectionId, assistantId, userId, organizationId, expiresAt });
      });
      pending.add(work);
      void work.then(() => pending.delete(work), () => pending.delete(work));
      return work;
    };
    const server = createServer({ maxHeaderSize: 32_768 }, (req, res) => {
      if (closing) { reply(res, 503, 'backend_closed'); return; }
      const names = new Set();
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i].toLowerCase();
        if (names.has(name)) { reply(res, 400, 'duplicate_header'); return; } names.add(name);
      }
      if (names.size > 32) { reply(res, 431, 'too_many_headers'); return; }
      if (!hosts.has(req.headers.host) || (req.headers.origin !== undefined && !origins.has(req.headers.origin))) {
        reply(res, 403, 'forbidden'); return;
      }
      if (req.headers['content-encoding'] !== undefined) { reply(res, 415, 'unsupported_content_encoding'); return; }
      if (pending.size >= 16) { reply(res, 429, 'busy'); return; }
      const externalKey = configuration.connectorOnly && (req.url === '/mcp' || req.url === VOUCHER_PHOTO_ROUTE)
        ? tokenKey(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]) : null;
      const parked = externalKey ? externalCalls.get(externalKey) : undefined;
      if (parked?.parked) {
        // Renewal/refresh usually finishes within seconds. Hold the request (and
        // one shared slot) until the fence opens instead of failing the call;
        // admission still happens only while the fence is open, never during it.
        // At most the broker's per-connection concurrency (2) waits; a retained
        // (uncertain) fence never opens, so it refuses at once.
        if (!limits.maintenanceWaitMs || parked.retained || parked.waiters.size >= 2) { reply(res, 503, 'connection_maintenance'); return; }
        waitForFence(req, res, externalKey, parked); return;
      }
      dispatch(req, res, externalKey);
    });
    // Request observers can finish before ignored-abort Auth/SQL/fetch work.
    // Retain the shared admission slot until this finite dependency scope
    // actually drains; no long-lived listeners live in this scope.
    function dispatch(req, res, externalKey) {
      const entry = externalKey ? externalEntry(externalKey) : undefined;
      const requestWork = dependencyScope.begin(async () => {
        if (req.url === '/mcp') await mcp(req, res);
        else if (req.url === VOUCHER_PHOTO_ROUTE) await voucherPhotos.receive(req, res, token => broker.authorizeVoucherPhoto(token));
        else if (!await connections(req, res) && !await zalo(req, res)) reply(res, 404, 'not_found');
      });
      const work = (async () => {
        try { await requestWork.result; }
        catch { reply(res, 503, 'backend_unavailable'); }
        finally { await requestWork.drained; }
      })();
      pending.add(work);
      if (entry) {
        entry.active.add(work);
        void work.finally(() => { entry.active.delete(work); releaseExternal(externalKey, entry); }).catch(() => {});
      }
      void work.catch(() => reply(res, 503, 'backend_unavailable')).finally(() => { pending.delete(work); });
    }
    function waitForFence(req, res, key, entry) {
      let settle;
      const waiting = new Promise(resolve => { settle = resolve; });
      const finish = open => {
        if (!entry.waiters.delete(wake)) return;
        clearTimeout(timer); closeAbort.signal.removeEventListener('abort', closed); res.off('close', gone);
        // Dispatch synchronously inside the fence-open callback: no other
        // maintenance can park this token between the check and admission.
        if (open && !closing && !res.destroyed && !entry.parked) dispatch(req, res, key);
        else if (!res.destroyed) reply(res, 503, closing ? 'backend_closed' : 'connection_maintenance');
        releaseExternal(key, entry);
        settle();
      };
      const wake = open => finish(open), closed = () => finish(false), gone = () => finish(false);
      entry.waiters.add(wake);
      const timer = setTimeout(() => finish(false), limits.maintenanceWaitMs);
      closeAbort.signal.addEventListener('abort', closed, { once: true });
      res.once('close', gone);
      pending.add(waiting);
      void waiting.then(() => pending.delete(waiting));
    }
    server.requestTimeout = 15_000; server.headersTimeout = 10_000; server.maxHeadersCount = 32;
    server.setTimeout(35_000, socket => { socket.destroy(); });
    server.on('clientError', (_error, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\n\r\n');
      else socket.destroy();
    });
    const close = () => {
      if (closePromise) return closePromise;
      closing = true;
      closeAbort.abort();
      const retentionStopped = retention.close();
      const renewalsStopped = renewal.close();
      const refreshStopped = Promise.all([maintenance.close(), recovery.close(), refreshManager.close(), refreshProvider.close()]);
      void refreshStopped.catch(() => {});
      const bindingsStopped = binding.close();
      closePromise = (async () => {
        const stopped = new Promise(resolve => server.close(() => resolve()));
        server.closeAllConnections();
        await stopped;
        await Promise.allSettled([...pending]);
        await retentionStopped;
        await renewalsStopped;
        await refreshStopped;
        await bindingsStopped;
        await dependencyScope.close();
        voucherPhotos.close();
        crypto.destroy();
      })();
      return closePromise;
    };
    return Object.freeze({ server, close, resolveConnection, renewConnection: renewal.renew,
      beginConnectionMaintenance: maintenance.begin, beginExternalConnectionMaintenance, beginExternalConnectionRecovery,
      startWorkMemoryRetention() { if (closing) throw new BrokerError('backend_unavailable'); retention.start(); },
      workMemoryRetentionStatus: retention.status });
  } catch {
    crypto?.destroy();
    throw new TypeError('invalid_backend_config');
  }
}
