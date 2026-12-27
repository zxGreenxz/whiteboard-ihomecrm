import { invoiceCreditAfterPromotion, invoiceCreditNotes } from './customerCreditRpc';

// Hai màn lập hoá đơn giữ bản nháp ngoài bộ nhớ truy vấn. Chỉ gỡ phần dư vừa trả, giữ giảm giá khác.
const eventName = 'customer-credit-refunded';

export function notifyCreditRefund(contractId: string) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: contractId }));
}

export function onCreditRefund(listener: (contractId: string) => void) {
  const receive = (event: Event) => listener((event as CustomEvent<string>).detail);
  window.addEventListener(eventName, receive);
  return () => window.removeEventListener(eventName, receive);
}

export function removeRefundedCredit(discount: number, notes: string | null | undefined, applied: number, promotion = 0) {
  return {
    discount_amount: Math.max(0, discount - invoiceCreditAfterPromotion(discount, applied, promotion)),
    discount_notes: invoiceCreditNotes(notes ?? undefined, 0),
    applied_credit: 0,
  };
}
