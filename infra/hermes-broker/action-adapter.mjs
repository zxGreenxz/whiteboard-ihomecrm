import { WEB_ORG_READ_KEYS, canReadWeb, isWebRead, webSearch } from './web-read.mjs';
// Adapter SQL của thao tác ghi dùng chung (Đợt 1 nền chung, Mốc 6; NEN-CHUNG-THAO-TAC-GHI.md mục 9, 11). Cùng khuôn với
// expense-action-adapter.mjs: transport bound-user-rpc (JWT người dùng, chỉ các tên RPC đã khai), lớp quyền mở rộng
// (capabilities ⇒ khoá Action + phạm vi toà), cổng prepare/finalize của bound-user-operation.
// Chịu được thiếu SQL: hermes_action_capabilities_v1 chưa áp (PGRST202) ⇒ không thêm khoá nào ⇒ họ thao tác ẩn. Chỉ khoá mà
// danh mục của connector biết mới được gộp: SQL có thể khai thao tác (vd probe) mà bản connector này không đăng ký.
import { applyVoucherPhoto } from './voucher-photo.mjs';
import { CONFIRM_TTL_MS } from './confirm-guard.mjs';
import { createHash } from 'node:crypto';
import { BrokerError, actionFacts, actionRejected } from './broker.mjs';
import { domainExact, domainId } from './domain-contract.mjs';
import { createBoundUserRpcTransport } from './bound-user-rpc.mjs';
import { createBoundUserOperationService } from './bound-user-operation.mjs';
import { readWithBaseAuthorization } from './authorization-extension.mjs';

const fail = code => { throw new BrokerError(code); };
const positive = value => Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const BINDING_KEYS = ['connectionId', 'tokenDigest', 'expectedEpoch', 'expectedPolicyVersion', 'expectedMembershipId', 'expectedAuthorizationVersion', 'expectedSessionRevision'];
const PHASES = Object.freeze(['preview', 'auto', 'apply']);
const ACTION_RPCS = Object.freeze(['hermes_action_capabilities_v1', 'hermes_action_status_v1']);
// Đợt 4 bot Zalo: expense.create kèm ảnh đi RPC riêng (20261209145315, bao bước ghi của expense.create); không ảnh ⇒ RPC của danh mục như cũ.
// Một đường thu chi (25/12/2026): expense.approve kèm ảnh đi cùng RPC đó, cùng cách tải (xem trước không tải, ghi mới tải).
// Ảnh của bản xem trước được giữ tới hết hạn token xác nhận (+ 1 phút: token cấp sau khi SQL trả bản xem trước).
export const EXPENSE_CREATE_PHOTOS_RPC = 'hermes_expense_create_photos_v1';
const CREATE_PHOTO_HOLD_MS = CONFIRM_TTL_MS + 60_000;
// Review #611 N4: hỏng tải / dọn ảnh ⇒ facts {stage} ⇒ câu đúng việc (broker.mjs): 'create' "chưa lập phiếu nào", 'pay' "chưa chi phiếu nào" —
// không phải câu của expense.attach_photos (phiếu đã có, chỉ thiếu ảnh).
const PHOTO_FAILURES = Object.freeze(['photo_upload_failed', 'photo_cleanup_failed']);
const PHOTO_STAGES = Object.freeze({ 'expense.create': Object.freeze({ stage: 'create' }), 'expense.approve': Object.freeze({ stage: 'pay' }) });
const stagedOutcome = (outcome, facts) => plain(outcome) && outcome.kind === 'rejected' && PHOTO_FAILURES.includes(outcome.reason) &&
  outcome.facts === undefined ? { ...outcome, facts } : outcome;
const stagedError = (error, facts) => error?.code === 'action_rejected' && PHOTO_FAILURES.includes(error.reason) && error.facts === undefined
  ? actionRejected(error.reason, facts) : error;

/** Kiểm yêu cầu runtime gửi xuống (action-runtime.mjs handle). TypeError ⇒ invalid_request ở bound-user-operation. */
export function actionRequest(catalog, operation, request) {
  const bad = () => { throw new TypeError('invalid_action_request'); };
  if (!plain(request) || request.op !== operation) bad();
  if (operation === 'status') { if (!domainExact(request, ['op', 'requestId']) || !UUID.test(request.requestId)) bad(); return request; }
  if (isWebRead(operation) && catalog.rpcs?.includes('hermes_web_action_v1')) {
    if (!domainExact(request, ['op', 'search']) || !webSearch(operation, request.search)) bad();
    return request;
  }
  if (operation !== 'run') bad();
  const apply = request.phase === 'apply';
  if (!domainExact(request, apply ? ['op', 'action', 'phase', 'requestId', 'params', 'resolved', 'basis'] : ['op', 'action', 'phase', 'requestId', 'params']) ||
      catalog.get(request.action) === null || !PHASES.includes(request.phase) || !UUID.test(request.requestId) || !plain(request.params) ||
      (apply && (!plain(request.resolved) || typeof request.basis !== 'string' || request.basis.length > 128))) bad();
  return request;
}

export function createActionReads({ catalog, voucherPhotos, statementOrders, ...options } = {}) {
  if (!catalog || !Array.isArray(catalog.rpcs)) throw new TypeError('invalid_action_reads');
  const messagePhotos = typeof catalog.get === 'function' && Object.keys(PHOTO_STAGES).some(id => catalog.get(id) !== null) ? [EXPENSE_CREATE_PHOTOS_RPC] : [];
  const capabilitiesRpc = catalog.rpcs.includes('hermes_web_action_v1') ? 'hermes_web_capabilities_v1' : 'hermes_action_capabilities_v1';
  const rpc = createBoundUserRpcTransport({ ...options, allowedNames: [...new Set([...ACTION_RPCS, capabilitiesRpc]), ...catalog.rpcs, ...messagePhotos, ...(capabilitiesRpc === 'hermes_web_capabilities_v1' ? ['hermes_web_read_v1'] : [])] });
  return Object.freeze({
    async capabilities({ accessToken, organizationId }, callOptions) {
      if (!domainId(organizationId)) fail('invalid_request');
      const args = { p_organization_id: organizationId };
      const result = await rpc(capabilitiesRpc, accessToken, args, callOptions, { optional: true });
      if (result !== null || capabilitiesRpc !== 'hermes_web_capabilities_v1') return result;
      // Only exact PGRST202 negotiates v1. Suppress web actions even if the
      // registry has been activated while the new projection is unavailable.
      const prior = await rpc('hermes_action_capabilities_v1', accessToken, args, callOptions, { optional: true });
      if (!plain(prior?.actions) || !plain(prior.permissions)) return prior;
      const rows = Object.entries(prior.actions);
      const excluded = new Set([...WEB_ORG_READ_KEYS, ...rows.filter(([id]) => id.startsWith('web_')).map(([, entry]) => entry?.capability)]);
      return { ...prior, actions: Object.fromEntries(rows.filter(([id]) => !id.startsWith('web_'))),
        permissions: Object.fromEntries(Object.entries(prior.permissions).filter(([key]) => !excluded.has(key))) };
    },
    async execute(operation, value, callOptions) {
      if (!domainExact(value, ['accessToken', 'binding', 'input']) || !domainExact(value.binding, BINDING_KEYS) || !domainId(value.binding.connectionId) ||
          !domainId(value.binding.expectedMembershipId) || !/^[a-f0-9]{64}$/.test(value.binding.tokenDigest) ||
          ['expectedEpoch', 'expectedAuthorizationVersion', 'expectedSessionRevision'].some(key => !positive(value.binding[key])) ||
          !(value.binding.expectedPolicyVersion === 0 || positive(value.binding.expectedPolicyVersion))) fail('invalid_request');
      let input; try { input = actionRequest(catalog, operation, value.input); } catch { fail('invalid_request'); }
      if (isWebRead(operation)) return rpc('hermes_web_read_v1', value.accessToken,
        { p_binding: value.binding, p_permission: operation, p_search: input.search }, callOptions, { action: true, write: false });
      if (operation === 'status') return rpc('hermes_action_status_v1', value.accessToken, { p_binding: value.binding, p_request_id: input.requestId }, callOptions, { action: true });
      const args = { p_binding: value.binding, p_action: input.action, p_phase: input.phase,
        p_request_id: input.requestId, p_params: input.params, p_resolved: input.resolved ?? null, p_expected_basis: input.basis ?? null };
      const name = catalog.get(input.action).rpc;
      const statement = input.action === 'expense.statement_create';
      let grant, params = input.params, stored = false;
      if (statement) {
        if (!statementOrders || !voucherPhotos) throw actionRejected('action_disabled');
        if (input.phase !== 'auto' || input.params.orderId !== input.requestId) fail('invalid_request');
        // Đợt 3a: params CHỈ {orderId} (sau «ok» / gọi lại) ⇒ hàm gắn dùng kế hoạch đã gắn của lệnh và trả nó về (params).
        stored = Object.keys(input.params).length === 1;
        // Only the connector's restricted database login can bind these params to the paired DM registered by the worker.
        const order = await statementOrders.call('bindExpenseStatement', {
          binding: value.binding, requestId: input.requestId, params: input.params,
        }, { signal: callOptions.signal });
        if (domainExact(order, ['outcome', 'reason']) && order.outcome === 'rejected' &&
            // Đợt 3b: statement_cancelled = đợt của lệnh đã huỷ (expense.statement_cancel) ⇒ lệnh gốc không ghi / phát lại được nữa.
            ['not_allowed', 'request_conflict', 'evidence_required', 'invalid_params', 'statement_cancelled'].includes(order.reason))
          return { kind: 'rejected', reason: order.reason };
        // 04/12/2026: a table voucherDate / period that the latest command does not state comes back with its closed facts.
        // Đợt 3a: {orderId} khi lệnh chưa có kế hoạch nào ⇒ facts {field:'plan', why:'missing'}.
        if (domainExact(order, ['outcome', 'reason', 'facts']) && order.outcome === 'rejected' && order.reason === 'invalid_params' &&
            actionFacts(order.reason, order.facts) !== undefined)
          return { kind: 'rejected', reason: order.reason, facts: actionFacts(order.reason, order.facts) };
        if (!(stored ? domainExact(order, ['grant', 'replay', 'params']) && plain(order.params) && order.params.orderId === input.requestId
          : domainExact(order, ['grant']) || domainExact(order, ['grant', 'replay'])) ||
            !(order.replay === undefined || typeof order.replay === 'boolean') ||
            typeof order.grant !== 'string' || !/^[0-9a-f]{64}$/.test(order.grant)) fail('backend_unavailable');
        grant = order.grant;
        if (stored) { params = order.params; args.p_params = params; }
        // Kết quả của lượt {orderId} kèm kế hoạch SQL vừa áp để runtime kiểm khuôn bản xem trước / biên nhận như lượt đủ kế hoạch.
        const withPlan = outcome => stored && plain(outcome) ? { ...outcome, statementPlan: params } : outcome;
        if (order.replay === true) {
          // Re-read under the actor's JWT. No staged bytes or fresh Storage objects are needed after restart.
          const status = await rpc('hermes_action_status_v1', value.accessToken,
            { p_binding: value.binding, p_request_id: input.requestId }, callOptions, { action: true });
          if (status?.kind !== 'status' || status.action !== input.action || status.outcome !== 'applied' || !plain(status.result))
            fail('backend_unavailable');
          return withPlan({ kind: 'applied', result: status.result });
        }
        if (!Array.isArray(params.photos)) fail('backend_unavailable');
        const photos = params.photos.map(image => voucherPhotos.resolve(value.binding, image));
        if (new Set(photos.map(photo => photo.meta.sha256)).size !== photos.length) fail('invalid_request');
        return withPlan(await options.dependencyScope.track(() => applyVoucherPhoto({ ...options, photos, requestId: input.requestId,
          accessToken: value.accessToken, signal: callOptions.signal }, (uploadId, dispatchUpload, rejectUpload) =>
          rpc(name, value.accessToken, { ...args, p_upload_id: uploadId, p_grant: grant }, {
            ...callOptions, onDispatch() { dispatchUpload(); callOptions.onDispatch(); },
            onRejected() { rejectUpload(); callOptions.onRejected(); },
          }, { write: true, action: true }))));
      }
      // Đợt 4 bot Zalo: expense.create kèm 1–6 ảnh. Xem trước: mọi ảnh phải đang được giữ cho đúng kết nối + phiên, rồi được giữ tiếp tới hết
      // hạn token. Ghi (sau «ok»): tải ảnh lên kho chứng từ rồi MỘT lời gọi SQL lập phiếu + gắn ảnh; SQL từ chối ⇒ applyVoucherPhoto dọn tệp.
      // Một đường thu chi: expense.approve kèm ảnh đi đúng đường này, lời gọi SQL gắn ảnh + chi.
      const stage = Object.hasOwn(PHOTO_STAGES, input.action) ? PHOTO_STAGES[input.action] : null;
      if (stage !== null && input.params.photos !== undefined) {
        if (!voucherPhotos || messagePhotos.length === 0) throw actionRejected('action_disabled');
        if (!Array.isArray(input.params.photos) || !['preview', 'apply'].includes(input.phase)) fail('invalid_request');
        const holdMs = input.phase === 'preview' ? CREATE_PHOTO_HOLD_MS : 0;
        const photos = input.params.photos.map(image => voucherPhotos.resolve(value.binding, image, { holdMs }));
        if (new Set(photos.map(photo => photo.meta.sha256)).size !== photos.length) fail('invalid_request');
        if (input.phase === 'preview') {
          try { return await rpc(EXPENSE_CREATE_PHOTOS_RPC, value.accessToken, args, callOptions, { write: false, action: true }); }
          catch (error) {
            // RPC bản trước 25/12/2026 chỉ nhận expense.create (RAISE 22023) ⇒ cùng nghĩa với công tắc TẮT: chưa nhận ảnh kèm lúc chi.
            if (input.action === 'expense.approve' && error?.code === 'invalid_request') return { kind: 'rejected', reason: 'invalid_params' };
            throw error;
          }
        }
        // Review #611 N3: kết cục xác định (SQL trả lời: đã ghi / phát lại / từ chối; hoặc lệnh ghi chưa gửi, hay bị từ chối dứt khoát) ⇒ nhả ảnh
        // ngay. Đã gửi mà mất phản hồi ⇒ giữ ảnh tới hạn như cũ (crm_action_status là chuẩn; chưa chắc đã ghi).
        let sent = false, refused = false;
        try {
          const outcome = await options.dependencyScope.track(() => applyVoucherPhoto({ ...options, photos, requestId: input.requestId,
            accessToken: value.accessToken, signal: callOptions.signal }, (uploadId, dispatchUpload, rejectUpload) =>
            rpc(EXPENSE_CREATE_PHOTOS_RPC, value.accessToken, { ...args, p_upload_id: uploadId }, {
              ...callOptions, onDispatch() { sent = true; dispatchUpload(); callOptions.onDispatch(); },
              onRejected() { refused = true; rejectUpload(); callOptions.onRejected(); },
            }, { write: true, action: true })));
          voucherPhotos.release(value.binding, photos);
          return stagedOutcome(outcome, stage);
        } catch (error) {
          if (!sent || refused) voucherPhotos.release(value.binding, photos);
          throw stagedError(error, stage);
        }
      }
      const batch = input.action === 'expense.attach_photos';
      if (batch || input.action === 'expense.add_photo') {
        if (!voucherPhotos) throw actionRejected('action_disabled');
        const images = batch ? input.params.photos : [input.params];
        const photos = images.map(image => voucherPhotos.resolve(value.binding, image));
        if (new Set(photos.map(photo => photo.meta.sha256)).size !== photos.length) fail('invalid_request');
        if (input.phase === 'apply' || (batch && input.phase === 'auto')) {
          return options.dependencyScope.track(() => applyVoucherPhoto({ ...options, photos, requestId: input.requestId,
            accessToken: value.accessToken, signal: callOptions.signal }, (uploadId, dispatchUpload, rejectUpload) =>
            rpc(name, value.accessToken, { ...args, p_upload_id: uploadId }, {
              ...callOptions, onDispatch() { dispatchUpload(); callOptions.onDispatch(); },
              onRejected() { rejectUpload(); callOptions.onRejected(); },
            }, { write: true, action: true })));
        }
        if (input.phase !== 'preview') fail('invalid_request');
      }
      return rpc(name, value.accessToken, args, callOptions, { write: input.phase !== 'preview', action: true });
    },
  });
}

/** Danh mục thao tác SỐNG phía SQL: các dòng của app_private.hermes_action_policies, đọc qua `actions` của
 * hermes_action_capabilities_v1 mỗi lần lớp quyền chạy (Đợt 2b, review Mốc 2 mục 6). Connector mới chạy với DB cũ (chưa có dòng của
 * một thao tác) thì thao tác đó không "sống": runtime không quảng bá nó và broker không nghỉ hưu họ tool cũ mà nó thay. Của cả tiến
 * trình (danh mục SQL là của cả DB, không theo người); chưa đọc được lần nào, hoặc RPC vắng ⇒ không thao tác nào sống. */
export function createActionLiveCatalog() {
  let ids = new Set();
  return Object.freeze({
    observe(actions) { ids = new Set(actions !== null && typeof actions === 'object' && !Array.isArray(actions) ? Object.keys(actions) : []); },
    has: id => ids.has(id),
  });
}

/** Lớp quyền mở rộng: khoá Action của danh mục được bật cho người dùng (registry ∩ trần công ty ∩ quyền CRM) + phạm vi toà.
 * `live` (tuỳ chọn) ghi lại danh mục thao tác sống mỗi lần đọc capability.
 * `borrowedKeys` (tuỳ chọn, ⊆ khoá danh mục): khoá mà MỘT lớp quyền khác trong chuỗi đã là nguồn cấp (vd. sale_phong.lock_room của lớp
 * Sale, khoá cho contract.room_lock / room_unlock). Hai lớp cùng cấp một khoá là context_changed (rào ở mọi lớp), nên lớp này không
 * kiểm, không cấp các khoá đó; thao tác dùng chúng vẫn chạy được khi lớp chủ của khoá cấp (runtime xét quyền cuối cùng của chuỗi), còn
 * SQL của thao tác tự kiểm lại registry / chính sách / quyền CRM / phạm vi mỗi lượt. */
export function createActionAuth({ baseAuth, reads, catalog, live, borrowedKeys = [] } = {}) {
  if ([baseAuth?.verifySession, baseAuth?.readAuthorization, reads?.capabilities].some(fn => typeof fn !== 'function') || !Array.isArray(catalog?.keys) ||
      !Array.isArray(borrowedKeys) || borrowedKeys.some(key => typeof key !== 'string' || !catalog.keys.includes(key)) || new Set(borrowedKeys).size !== borrowedKeys.length)
    throw new TypeError('invalid_action_auth');
  const BORROWED = new Set(borrowedKeys);
  const KEYS = catalog.keys.filter(key => !BORROWED.has(key));
  return Object.freeze({ verifySession: input => baseAuth.verifySession(input), async readAuthorization(input) {
    // Danh mục rỗng: không gọi RPC nào. Danh mục chỉ có khoá mượn vẫn đọc capability để biết thao tác nào sống.
    if (!catalog.keys.length) return baseAuth.readAuthorization(input);
    const extended = await readWithBaseAuthorization(baseAuth, input,
      () => reads.capabilities({ accessToken: input.accessToken, organizationId: input.organizationId }, { signal: input.signal }));
    const current = extended.current;
    // Khoá của họ này chỉ đến từ capabilities, không bao giờ từ lớp quyền gốc.
    if (KEYS.some(key => current.permissions.action.includes(key) || current.companyCeilings.action.includes(key))) fail('context_changed');
    const cap = extended.capability();
    if (cap === null) { live?.observe(null); return current; }
    if (!domainExact(cap, ['organizationId', 'userId', 'membershipId', 'authorizationVersion', 'isSuperadmin', 'policyVersion', 'permissions', 'actions']) ||
        cap.organizationId !== input.organizationId || cap.userId !== input.userId || cap.membershipId !== current.membership.membershipId ||
        cap.authorizationVersion !== current.membership.authorizationVersion || cap.isSuperadmin !== current.isSuperadmin ||
        !(cap.policyVersion === 0 || positive(cap.policyVersion)) || !plain(cap.permissions) || !plain(cap.actions)) fail('context_changed');
    const granted = [], ceilings = [], scopes = {}, read = [], readCeilings = [];
    const web = catalog.rpcs?.includes('hermes_web_action_v1');
    for (const key of web ? [...KEYS, ...WEB_ORG_READ_KEYS] : KEYS) {
      // Khoá danh mục biết mà SQL chưa khai (bản migration cũ hơn) ⇒ không cấp.
      if (!Object.hasOwn(cap.permissions, key)) continue;
      const permission = cap.permissions[key];
      if (!domainExact(permission, ['allowed', 'companyEnabled', 'buildingIds']) || typeof permission.allowed !== 'boolean' || typeof permission.companyEnabled !== 'boolean' ||
          permission.allowed && !permission.companyEnabled || !Array.isArray(permission.buildingIds) || permission.buildingIds.length > 256 ||
          permission.buildingIds.some(value => !domainId(value)) || new Set(permission.buildingIds).size !== permission.buildingIds.length ||
          !permission.allowed && permission.buildingIds.length) fail('context_changed');
      if (WEB_ORG_READ_KEYS.includes(key)) {
        if (permission.buildingIds.length || current.permissions.read.includes(key) || current.companyCeilings.read.includes(key)) fail('context_changed');
        if (permission.companyEnabled) readCeilings.push(key);
        if (permission.allowed) { read.push(key); scopes[key] = { buildingIds: [], cashbookIds: [] }; }
        continue;
      }
      if (permission.companyEnabled) ceilings.push(key);
      if (permission.allowed) { granted.push(key); scopes[key] = { buildingIds: [...permission.buildingIds], cashbookIds: [] }; }
    }
    live?.observe(cap.actions);
    return { ...current, permissions: { ...current.permissions, read: [...current.permissions.read, ...read], action: [...current.permissions.action, ...granted] },
      companyCeilings: { ...current.companyCeilings, read: [...current.companyCeilings.read, ...readCeilings], action: [...current.companyCeilings.action, ...ceilings] },
      scopesByPermission: { ...current.scopesByPermission, ...scopes }, epoch: createHash('sha256').update(JSON.stringify({ base: current.epoch, cap })).digest('hex') };
  } });
}

/** Cổng prepareAction/finalizeAction cho action-runtime.mjs (createActionRuntime({ service })). */
export function createActionService({ authority, connectionStore, crypto, auth, supabase, dependencyScope, fetch, clock = Date.now, catalog, voucherPhotos, statementOrders } = {}) {
  const reads = createActionReads({ ...supabase, dependencyScope, fetch, catalog, voucherPhotos, statementOrders });
  const service = createBoundUserOperationService({ authority, connectionStore, crypto, auth, reads, clock,
    mayUse: (effective, operation) => isWebRead(operation) ? canReadWeb(effective.read,operation)
      : ['run', 'status'].includes(operation) && catalog.any(effective),
    validateInput: (operation, request) => actionRequest(catalog, operation, request),
    // Khuôn chi tiết của kết quả do action-runtime.mjs kiểm; ở đây chỉ chặn thứ không phải object dữ liệu.
    validateResult: (operation, result) => { if (!plain(result) || (!isWebRead(operation) && typeof result.kind !== 'string')) throw new TypeError('invalid_action_result'); return result; } });
  return Object.freeze({
    prepareAction: (token, request, options) => service.prepare(token, request?.op, request, options),
    finalizeAction: (token, receipt, options) => service.finalize(token, receipt, options),
  });
}
