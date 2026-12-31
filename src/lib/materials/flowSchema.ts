import { z } from 'zod';
import type {
  FlowDecideResult, FlowJob, JobAnswerResult, MaterialFlowInbox, MaterialFlowSettings, MaterialMatchData,
  ReceiveVoucherResult, UnreceiveVoucherResult,
} from '@/types/materialFlow';

const id = z.string();
const nullableString = z.string().nullable();
const finite = z.number().finite();
const money = finite;
const count = z.number().int().nonnegative();
const usedMaterial = z.object({ material_id: id, material_name: id, unit: id, quantity: finite, manual_quantity: finite.optional() }).passthrough();
const material = z.object({
  id, code: nullableString, name: id, unit: id, category_id: nullableString, category_name: nullableString,
  on_hand: finite, avg_unit_cost: money, last_unit_price: money.nullable(), last_purchase_on: nullableString,
}).passthrough();
const review = z.object({
  state: z.enum(['SKIP', 'WAITING']).nullable(), note: nullableString, expected_on: nullableString, draft: z.unknown().nullable(),
  ai: z.unknown().nullable(), ai_key: nullableString, ai_model: nullableString, ai_at: nullableString,
  decided_by_name: nullableString, decided_at: nullableString,
}).passthrough();
const receiptLine = z.object({
  id, material_id: id, material_name: id, unit: id, quantity: finite, unit_price: money, line_total: money,
  source_text: nullableString, used_quantity: finite, used_added: finite, used_job_id: nullableString,
  used_job_title: nullableString, used_at_place: z.boolean(),
}).passthrough();
const receipt = z.object({
  purchase_id: id, code: id, purchase_date: id, vendor_name: nullableString, notes: nullableString,
  outside_amount: money, voucher_total: money, created_by_name: nullableString, created_at: id, lines: z.array(receiptLine),
}).passthrough();
const candidateJob = z.object({
  id, code: id, title: id, status: id, type_id: nullableString, room_id: nullableString, room_name: nullableString,
  same_room: z.boolean(), completed_at: nullableString, near_on: id, assignee_name: nullableString, used: z.array(usedMaterial),
}).passthrough();
const voucher = z.object({
  id, code: id, name: id, notes: nullableString, voucher_date: id, total_amount: money, approval_status: id,
  created_at: id, creator_name: nullableString, building_id: nullableString, building_name: nullableString,
  building_code: nullableString, building_is_virtual: z.boolean(), room_id: nullableString, room_name: nullableString,
  type_names: z.array(id), attachments: z.array(id), eligible: z.boolean(), review: review.nullable(), receipt: receipt.nullable(),
  issue: z.enum(['CANCELLED', 'AMOUNT_CHANGED']).nullable(), jobs: z.array(candidateJob),
}).passthrough();
const flowJob = z.object({
  id, code: id, title: id, status: id, completed_at: nullableString, type_id: nullableString, type_name: nullableString,
  eligible: z.boolean(), building_id: nullableString, building_name: nullableString, room_id: nullableString,
  room_name: nullableString, assignee_name: nullableString, review: z.object({
    state: z.enum(['SKIP', 'WAITING']).nullable(), note: nullableString, decided_by_name: nullableString, decided_at: nullableString,
  }).passthrough().nullable(), used: z.array(usedMaterial), voucher_ids: z.array(id), place_used: z.array(usedMaterial.extend({
    usage_date: id, voucher_code: nullableString,
  })),
}).passthrough();
const settings = z.object({ organization_id: id, start_date: id, voucher_type_ids: z.array(id),
  job_type_ids: z.array(id), is_default: z.boolean() }).passthrough();
const counts = z.object({ voucher_new: count, voucher_waiting: count, voucher_issue: count,
  jobs: count }).passthrough();
const inboxSchema = z.object({ settings, counts, vouchers: z.array(voucher), jobs: z.array(flowJob) }).passthrough();
const historyItem = z.object({ material_id: id, quantity: finite }).passthrough();
const history = z.object({ title: id, type_id: nullableString, used_on: id, items: z.array(historyItem) }).passthrough();
const alias = z.object({ alias_norm: id, material_id: id, hits: count }).passthrough();
const category = z.object({ id, name: id }).passthrough();
const matchSchema = z.object({ materials: z.array(material), aliases: z.array(alias), job_history: z.array(history),
  categories: z.array(category) }).passthrough();
const receiptResultLine = z.object({ usage_id: id, job_id: nullableString, material_id: id, quantity: finite, added: finite }).passthrough();
const receiveResultSchema = z.object({
  voucher_id: id, purchase_id: id, purchase_code: id, replayed: z.boolean(), replaced: z.boolean(), line_count: count,
  used: z.array(receiptResultLine), created_materials: z.array(z.object({ id, name: id }).passthrough()),
}).passthrough();
const unreceiveResultSchema = z.object({ voucher_id: id, purchase_id: id, usage_removed: finite.nonnegative() }).passthrough();
const jobAnswerResultSchema = z.object({
  job_id: id, usage_id: nullableString,
  lines: z.array(z.object({ material_id: id, quantity: finite, unit_cost_at_usage: money }).passthrough()),
  received: z.array(receiveResultSchema),
}).passthrough();
const decideResultSchema = z.object({ changed: count }).passthrough();
const savedSchema = z.object({ saved: z.literal(true) }).passthrough();

const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error('Dữ liệu máy chủ không đúng khuôn.');
  return result.data;
};

export const parseInbox = (value: unknown): MaterialFlowInbox => parse(inboxSchema, value) as MaterialFlowInbox;
export const parseMatchData = (value: unknown): MaterialMatchData => parse(matchSchema, value) as MaterialMatchData;
export const parseReceipt = (value: unknown): ReceiveVoucherResult => parse(receiveResultSchema, value) as ReceiveVoucherResult;
export const parseUnreceive = (value: unknown): UnreceiveVoucherResult => parse(unreceiveResultSchema, value) as UnreceiveVoucherResult;
export const parseJobAnswer = (value: unknown): JobAnswerResult => parse(jobAnswerResultSchema, value) as JobAnswerResult;
export const parseDecide = (value: unknown): FlowDecideResult => parse(decideResultSchema, value) as FlowDecideResult;
export const parseSettings = (value: unknown): MaterialFlowSettings => parse(settings, value) as MaterialFlowSettings;
export const parseSaved = (value: unknown): void => {
  parse(savedSchema, value);
};
