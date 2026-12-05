import { createServer } from 'node:http';
import { BrokerError, REQUEST_RECEIPT_UNKNOWN, ACTION_WEB_LINK, actionFacts, actionItem, rejectedDetail } from './broker.mjs';
import { CONNECTOR_VERSION } from './connector-health.mjs';
import { READ_MISUSE_HINT_TEXTS } from './read-misuse-hints.mjs';
import { ACTION_REJECT_REASONS } from './action-reasons.mjs';
import { ACTION_TOOL_SHAPE, CONFIRM_INVALID_TEXTS, EXPENSE_CREATE_BODY_MAX_BYTES, isExpenseBatchCreate, isRequestIdShapeDetail } from './action-contract.mjs';
import { vietnamToolResult } from './vietnam-time.mjs';

const VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every((key) => allowed.includes(key));
function reply(response, status, value, headers = {}) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers });
  response.end(value === undefined ? undefined : JSON.stringify(value));
}
// Whole seconds for Retry-After and the model-visible hint; never below 1.
const retryAfterSeconds = error => Number.isSafeInteger(error?.retryAfterMs) && error.retryAfterMs > 0
  ? Math.min(60, Math.ceil(error.retryAfterMs / 1000)) : 1;
// SQL read over its size cap: the model should narrow the call, not retry it unchanged.
const RESULT_TOO_LARGE_HINT = 'Kết quả quá lớn: gọi lại với limit nhỏ hơn hoặc bộ lọc hẹp hơn (query, buildingId, month).';
function rpcError(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }
async function readBody(request, cap) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > cap) throw new BrokerError('invalid_request');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function isExpenseCreateCall(message) {
  if (message?.method !== 'tools/call') return false;
  const name = message.params?.name, args = message.params?.arguments;
  if (ACTION_TOOL_SHAPE === 'shared') return name === 'crm_action_run' && typeof args?.action === 'string' && isExpenseBatchCreate(args.action.trim());
  return name === 'crm_expense_action' && typeof args?.operation === 'string' && isExpenseBatchCreate(`expense.${args.operation.trim()}`);
}

// Stateless Streamable HTTP JSON subset. No SSE, subscriptions, OAuth issuer,
// sessions, batch JSON-RPC, or remotely callable connection-management endpoints.
// Embeddable handler keeps the legacy hostname allowlist semantics. A shared
// browser/MCP server can enforce an exact authority (including port) outside it.
// Broker calls retain their own deadlines; this handler does not add a caller
// AbortSignal to the existing broker API or claim disconnect cancels that work.
export function createMcpHttpHandler({ broker, allowedHosts = ['127.0.0.1', 'localhost', '[::1]'],
  allowedOrigins = [], maxBodyBytes, allowLargeExpenseCreate = false, maxConcurrentRequests = 16 } = {}) {
  const bodyLimit = maxBodyBytes === undefined ? 16_384 : maxBodyBytes;
  // Embedders that supply a cap keep that cap for every request.
  const readLimit = allowLargeExpenseCreate && maxBodyBytes === undefined ? EXPENSE_CREATE_BODY_MAX_BYTES : bodyLimit;
  if (!broker || typeof allowLargeExpenseCreate !== 'boolean' || !Number.isSafeInteger(bodyLimit) || bodyLimit < 1 || bodyLimit > EXPENSE_CREATE_BODY_MAX_BYTES ||
      !Number.isSafeInteger(maxConcurrentRequests) || maxConcurrentRequests < 1) throw new TypeError('invalid_http_config');
  let active = 0;
  return async (request, response) => {
    let host;
    try {
      const parsed = new URL(`http://${request.headers.host ?? ''}`);
      if (parsed.username || parsed.password || parsed.pathname !== '/') throw new Error();
      host = parsed.hostname;
    } catch { reply(response, 403, { error: 'forbidden' }); return; }
    if (!allowedHosts.includes(host) || (request.headers.origin && !allowedOrigins.includes(request.headers.origin))) {
      reply(response, 403, { error: 'forbidden' }); return;
    }
    if (request.url !== '/mcp') { reply(response, 404, { error: 'not_found' }); return; }
    if (request.method !== 'POST') { response.setHeader('allow', 'POST'); reply(response, 405, { error: 'method_not_allowed' }); return; }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      reply(response, 415, { error: 'unsupported_content_type' }); return;
    }
    const declaredBytes = Number(request.headers['content-length'] ?? 0);
    if (declaredBytes > readLimit) {
      reply(response, 413, { error: 'body_too_large' }); request.resume(); return;
    }
    if (request.headers['mcp-protocol-version'] && !VERSIONS.has(request.headers['mcp-protocol-version'])) {
      reply(response, 400, { error: 'unsupported_protocol_version' }); return;
    }
    if (active >= maxConcurrentRequests) { reply(response, 429, { error: 'busy' }); return; }
    active += 1;
    let message;
    try {
      try {
        const body = await readBody(request, readLimit);
        message = JSON.parse(body.toString('utf8'));
        if (body.length > bodyLimit && !isExpenseCreateCall(message)) throw new BrokerError('invalid_request');
      } catch {
        if (declaredBytes > bodyLimit) reply(response, 413, { error: 'body_too_large' });
        else reply(response, 400, rpcError(null, -32700, 'invalid_json'));
        return;
      }
      if (!keys(message, ['jsonrpc', 'id', 'method', 'params']) || message.jsonrpc !== '2.0' ||
          typeof message.method !== 'string' ||
          (Object.hasOwn(message, 'id') && !(Number.isSafeInteger(message.id) || (typeof message.id === 'string' && message.id.length <= 128)))) {
        reply(response, 400, rpcError(null, -32600, 'invalid_request')); return;
      }
      const match = /^Bearer (hc_[A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
      if (!match) throw new BrokerError('unauthorized');
      const presentedToken = match[1];
      const id = message.id;
      let result;
      if (message.method === 'notifications/initialized' && !Object.hasOwn(message, 'id')) {
        await broker.authenticate(presentedToken);
        reply(response, 202); return;
      }
      if (!Object.hasOwn(message, 'id')) { reply(response, 400, rpcError(null, -32600, 'invalid_request')); return; }
      if (message.method === 'initialize') {
        if (!keys(message.params, ['protocolVersion', 'capabilities', 'clientInfo', '_meta']) ||
            typeof message.params.protocolVersion !== 'string' || !object(message.params.capabilities) || !object(message.params.clientInfo)) {
          reply(response, 200, rpcError(id, -32602, 'invalid_params')); return;
        }
        await broker.authenticate(presentedToken);
        result = { protocolVersion: VERSIONS.has(message.params.protocolVersion) ? message.params.protocolVersion : '2025-03-26',
          capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'ihomecrm-hermes-broker-p1', version: CONNECTOR_VERSION } };
      } else if (message.method === 'tools/list') {
        if (message.params !== undefined && (!keys(message.params, ['_meta']) || Object.hasOwn(message.params, 'cursor'))) {
          reply(response, 200, rpcError(id, -32602, 'invalid_params')); return;
        }
        result = await broker.listTools(presentedToken);
      } else if (message.method === 'tools/call') {
        if (!keys(message.params, ['name', 'arguments', '_meta']) || typeof message.params.name !== 'string') {
          reply(response, 200, rpcError(id, -32602, 'invalid_params')); return;
        }
        // R2e: mốc giờ UTC trong kết quả đổi sẵn sang giờ Việt Nam (+07:00) — mô hình hay lệch một ngày khi tự đổi.
        result = vietnamToolResult(await broker.callTool(presentedToken, message.params.name, message.params.arguments ?? {}));
      } else if (message.method === 'ping') {
        await broker.authenticate(presentedToken); result = {};
      } else {
        await broker.authenticate(presentedToken);
        reply(response, 200, rpcError(id, -32601, 'method_not_found')); return;
      }
      reply(response, 200, { jsonrpc: '2.0', id, result });
    } catch (error) {
      const safe = error instanceof BrokerError ? error : new BrokerError('backend_unavailable');
      const admission = ['rate_limited', 'busy'].includes(safe.code);
      // Per-connection quota is a tool outcome the model can read and wait on;
      // a transport-level 429 would make an MCP client drop/reconnect instead.
      if (message?.method === 'tools/call' && safe.code !== 'unauthorized') {
        const receipt = admission ? { retryAfterSeconds: retryAfterSeconds(safe) }
          : safe.code === 'send_outcome_unknown' && typeof safe.dispatchId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(safe.dispatchId)
          ? { dispatchId: safe.dispatchId } : REQUEST_RECEIPT_UNKNOWN.includes(safe.code) && typeof safe.requestId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(safe.requestId)
          ? { requestId: safe.requestId } : safe.code === 'result_too_large' ? { hint: RESULT_TOO_LARGE_HINT }
          // B5d: tên toà/phòng không giải được — mô hình cần lý do (toà/phòng trong phạm vi của chính kết nối) để hỏi lại.
          : safe.code === 'read_name_unresolved' && typeof safe.detail === 'string' ? { detail: safe.detail }
          // R2b: invalid_request của tool đọc gọi sai cách mang MỘT trong các hint tĩnh của read-misuse-hints.mjs (danh sách
          // đóng, chỉ nêu tool/tham số đúng); chuỗi nào khác — kể cả gán nhầm vào detail — không tới mô hình.
          : safe.code === 'invalid_request' && READ_MISUSE_HINT_TEXTS.includes(safe.detail) ? { detail: safe.detail }
          // Thu chi lượt 16: requestId sai khuôn UUID ⇒ câu tĩnh kèm số ký tự đã gửi (requestIdShapeDetail), không bao giờ chuỗi đã gửi.
          : safe.code === 'invalid_request' && isRequestIdShapeDetail(safe.detail) ? { detail: safe.detail }
          // Thu chi lượt 14: confirmation_invalid của thao tác ghi dùng chung mang MỘT câu tĩnh nói phần nào lệch (CONFIRM_INVALID_TEXTS).
          : safe.code === 'confirmation_invalid' && CONFIRM_INVALID_TEXTS.includes(safe.detail) ? { detail: safe.detail }
          // Đợt 1 nền chung: lỗi thật của thao tác ghi mang MỘT lý do dạng rejected của danh sách đóng action-reasons.mjs
          // cùng đúng câu tĩnh của nó; reason/detail nào khác (kể cả gán nhầm) không tới mô hình.
          // Thu chi: lỗi của một khoản trong lô kèm item (1–30) và câu "Khoản N: " + đúng câu tĩnh đó. CV12 (Công việc Mốc 3): kèm
          // link web khi đúng khuôn đường dẫn tương đối (không bao giờ chuỗi khác). Lượt 14 Hoá đơn: câu ghép từ dữ kiện đúng khuôn của mã
          // (tháng đã chốt, số đã thu — actionFacts) đứng sau câu tĩnh; dữ kiện lệch khuôn ⇒ cả câu không tới mô hình.
          // Bảng kê Đợt 4 (review #588 Nit 1): lỗi ở phiếu THU của dòng thu hồi kèm incomeItem (1–30, không đi cùng item) và câu
          // "Dòng thu hồi incomes#k: " + đúng câu tĩnh đó.
          : safe.code === 'action_rejected' && ACTION_REJECT_REASONS.includes(safe.reason) && (safe.item === undefined || actionItem(safe.item)) &&
            (safe.incomeItem === undefined || (safe.item === undefined && actionItem(safe.incomeItem))) &&
            (safe.facts === undefined || actionFacts(safe.reason, safe.facts) !== undefined) &&
            safe.detail === rejectedDetail(safe.reason, safe.item, safe.facts, safe.incomeItem)
            ? { reason: safe.reason, detail: safe.detail, ...(safe.item === undefined ? {} : { item: safe.item }),
              ...(safe.incomeItem === undefined ? {} : { incomeItem: safe.incomeItem }),
              ...(typeof safe.link === 'string' && ACTION_WEB_LINK.test(safe.link) ? { link: safe.link } : {}) } : {};
        reply(response, 200, { jsonrpc: '2.0', id: message.id, result: {
          content: [{ type: 'text', text: JSON.stringify({ error: safe.code, ...receipt }) }], isError: true,
        } });
      } else {
        reply(response, safe.status, { error: safe.code }, admission ? { 'retry-after': String(retryAfterSeconds(safe)) } : {});
      }
    } finally { active -= 1; }
  };
}

export function createMcpHttpServer(options = {}) {
  const server = createServer(createMcpHttpHandler(options));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 32;
  return server;
}
