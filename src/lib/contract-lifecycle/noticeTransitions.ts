import { z } from 'zod';
const base={contractId:z.string().guid(),expectedUpdatedAt:z.string().datetime({offset:true}),requestId:z.string().guid(),notes:z.string().optional(),noticeReason:z.string().trim().max(2000).optional()};
const renewSchema=z.object({...base,newEndDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),newRentPrice:z.number().optional(),newDeposit:z.number().optional(),noticeChoice:z.enum(['KEEP','CANCEL']),
  rentEffectiveFrom:z.iso.date().optional(),rentEffectiveMonth:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
}).strict().refine(x => (x.rentEffectiveFrom === undefined) === (x.rentEffectiveMonth === undefined));
const transferReading = z.object({
  meter_id: z.string().guid(), reading_id: z.string().guid().nullable(),
  previous_reading: z.number().nonnegative(), current_reading: z.number().nonnegative(),
  unit_price: z.number().nonnegative(),
}).strict().refine(x => x.current_reading >= x.previous_reading);
const transferSchema=z.object({...base,electric:z.array(transferReading).optional(),newRoomId:z.string().guid(),transferDate:z.iso.date(),newRentPrice:z.number().nonnegative().optional(),newDeposit:z.number().int().nonnegative(),quoteKey:z.string().regex(/^[0-9a-f]{32}$/)}).strict();
export type RenewNoticeInput=z.infer<typeof renewSchema>;
export type TransferRoomNoticeInput=z.infer<typeof transferSchema>;
export function buildRenewNoticeArgs(input:RenewNoticeInput,organizationId:string){const x=renewSchema.parse(input);return {
  p_organization_id:z.string().guid().parse(organizationId),p_contract_id:x.contractId,p_expected_updated_at:x.expectedUpdatedAt,p_new_end_date:x.newEndDate,
  ...(x.rentEffectiveFrom && x.rentEffectiveMonth ? {
    p_rent_effective_from:x.rentEffectiveFrom,p_rent_effective_month:x.rentEffectiveMonth,
  } : {}),
  p_notice_choice:x.noticeChoice,p_request_id:x.requestId,p_new_rent_price:x.newRentPrice,p_new_deposit:x.newDeposit,p_notes:x.notes,p_notice_reason:x.noticeReason,
};}
export function buildTransferRoomNoticeArgs(input:TransferRoomNoticeInput,organizationId:string){const x=transferSchema.parse(input);return {
  p_organization_id:z.string().guid().parse(organizationId),p_contract_id:x.contractId,p_expected_updated_at:x.expectedUpdatedAt,p_new_room_id:x.newRoomId,
  ...(x.electric ? {p_electric:x.electric} : {}),
  p_transfer_date:x.transferDate,p_request_id:x.requestId,p_new_rent_price:x.newRentPrice,p_new_deposit:x.newDeposit,p_quote_key:x.quoteKey,p_notes:x.notes,p_notice_reason:x.noticeReason,
};}
