import { z } from 'zod';
import { isCivilDate } from './contractMoveOutNotice';

const date = z.string().refine(isCivilDate);
const version = z.string().datetime({ offset: true });
export const depositOccupancySchema = z.object({
  contract_id: z.string().uuid(), contract_updated_at: version,
  expected_move_out_date: date.nullable(),
  listing_id: z.string().uuid().nullable(), listing_updated_at: version.nullable(),
  avail_date: date.nullable(), can_confirm: z.boolean(),
});

export const depositPassNoticeSchema = z.object({
  confirmed: z.literal(true), move_out_on: date,
  contract_id: z.string().uuid(), contract_updated_at: version,
  listing_id: z.string().uuid(), listing_updated_at: version,
});
export type DepositOccupancy = z.infer<typeof depositOccupancySchema>;
export type DepositPassNotice = z.infer<typeof depositPassNoticeSchema>;
