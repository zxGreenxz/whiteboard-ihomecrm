import { createContext } from 'react';
import type { RoomHint } from './ledger';
import type { Scope } from './queries';

type Target = Pick<Scope, 'org' | 'actor'> & Pick<RoomHint, 'roomId' | 'buildingId' | 'contractId'> & {
  nonce: string; invoiceId: string; txId: string; accountId: string; day: string; expires: number;
};
export type TransferDraft = {
  method: 'TK' | 'TT'; amount: number; accountId: string; day: string;
  invoiceId: string; org: string; actor: string; paid: number;
};
// Mỗi dòng chuyển khoản báo trạng thái lên phần tóm tắt của hộp thu nhiều hoá đơn.
export const BulkReport = createContext<((key: string, state?: string) => void) | null>(null);
let pending: Target | undefined;

export function prepareCollection(scope: Scope, accountId: string, txId: string, day: string, hint: RoomHint) {
  if (!hint.canOpen || !hint.invoiceId) return;
  const nonce = crypto.randomUUID();
  pending = { nonce, org: scope.org, actor: scope.actor, accountId, txId, day,
    buildingId: hint.buildingId, contractId: hint.contractId, roomId: hint.roomId, invoiceId: hint.invoiceId,
    expires: Date.now() + 300000 };
  return nonce;
}

export function collectionTarget(nonce: unknown, includeExpired = false) {
  return pending && pending.nonce === nonce && (includeExpired || pending.expires > Date.now()) ? pending : undefined;
}
export function clearCollection(nonce: string) {
  if (pending?.nonce === nonce) pending = undefined;
}
