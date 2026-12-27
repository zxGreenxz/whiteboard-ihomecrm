import type { InvoiceWithRelations } from '@/types/invoice';

export function representativeName(invoice: InvoiceWithRelations): string {
  const ccs = invoice.contract?.contract_customers ?? [];
  const rep = ccs.find((c) => c.is_representative) ?? ccs[0];
  return rep?.customer?.full_name ?? invoice.tenant?.full_name ?? '';
}
