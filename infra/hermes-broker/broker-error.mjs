// Every code here can be audited as a denied/timeout tools/call event (recordAudit in invoke), so the host audit
// protocol must accept all of them: infra/hermes-runtime/audit-codes.test.mjs pins ERROR_STATUS ⊆ AUDIT_CODES
// (21/10 production: read_name_unresolved missing there became backend_unavailable for every unresolved name).
export const ERROR_STATUS = Object.freeze({
  unauthorized: 401, forbidden: 403, context_changed: 409, invalid_request: 400,
  // B5d: buildingName/roomName the directory in scope could not resolve (0 or ambiguous); `detail` names only
  // the model's own string and buildings/rooms the asker's RLS already lists (mcp-http forwards it).
  read_name_unresolved: 400,
  group_recipient_limit: 400, group_room_limit: 400,
  tool_not_available: 403, rate_limited: 429, busy: 429, timeout: 504, confirmation_invalid: 400,
  backend_unavailable: 503, response_too_large: 502, result_too_large: 413, send_outcome_unknown: 503, memory_outcome_unknown: 503, schedule_outcome_unknown: 503, room_pass_outcome_unknown: 503, task_outcome_unknown: 503,
  customer_outcome_unknown: 503, expense_outcome_unknown: 503, sale_outcome_unknown: 503, zalo_broadcast_outcome_unknown: 503,
  // Đợt 1 nền chung thao tác ghi (crm_action_*): lỗi thật (quyền/nghiệp vụ) mang `reason` của danh sách đóng
  // action-reasons.mjs (dạng rejected) + `detail` = câu tĩnh của mã đó; thiếu/mơ hồ đầu vào KHÔNG là lỗi (needs_input).
  action_rejected: 400, action_outcome_unknown: 503,
});

export class BrokerError extends Error {
  constructor(code) {
    super(Object.hasOwn(ERROR_STATUS, code) ? code : 'backend_unavailable');
    this.name = 'BrokerError';
    this.code = this.message;
    this.status = ERROR_STATUS[this.code];
  }
}
