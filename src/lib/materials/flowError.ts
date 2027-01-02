/** Máy chủ từ chối vì người khác vừa ghi trước: màn hình đang giữ số cũ. */
export class MaterialFlowConflictError extends Error {
  override readonly name = 'MaterialFlowConflictError';
}
