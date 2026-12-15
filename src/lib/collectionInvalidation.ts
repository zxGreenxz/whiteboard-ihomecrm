import type { QueryClient } from '@tanstack/react-query';

export const collectionKeys = [
  'invoices', 'invoice', 'invoice-vouchers', 'invoice-payments-summary', 'payments', 'invoice-statistics',
  'unpaid-invoices', 'invoice-collectors', 'first-invoice-details', 'excess-amount', 'contract-deposit-vouchers',
  'income-expenses', 'accounts-with-balance', 'handover-vouchers', 'invoice-rounding-report',
  'can-reverse-collection', 'income-cancel-eligibility', 'profit-close-preview',
  'profit-post-lock', 'profit-close-state', 'contract-receipt-review', 'receipt-undo-preview',
] as const;

export function refreshCollection(client: QueryClient) {
  for (const key of collectionKeys) void client.invalidateQueries({ queryKey: [key] });
}
