// Món vừa mua dùng cho công việc nào, hay để kho.
import type { FlowCandidateJob, FlowVoucher, LineUse } from '@/types/materialFlow';
import { roomsInTitle } from './text';
import { coverage, foldMaterialText, itemWords, readWords, type Word } from './words';

/** Khác phòng thì tên việc phải có phần lớn tên món mới nhận. */
const MOST_WORDS = 0.6;
const DAY = 86_400_000;

const plainWeight = () => 1;

/** Phần tên món có trong tên việc, 0..1. */
export function jobFit(job: Pick<FlowCandidateJob, 'title'>, words: readonly Word[]): number {
  return coverage(words, readWords(job.title), plainWeight);
}

export const linesWords = (texts: readonly string[]): Word[] => texts.flatMap(text => itemWords(readWords(text)));

function daysApart(voucher: FlowVoucher, job: FlowCandidateJob): number {
  return Math.abs(Date.parse(voucher.voucher_date) - Date.parse(job.near_on)) / DAY;
}

/** Việc cùng phòng với phiếu; phiếu không ghi phòng thì xét phòng được nhắc trong tên phiếu. */
function inSameRoom(voucher: FlowVoucher): FlowCandidateJob[] {
  if (voucher.room_id) return voucher.jobs.filter(job => job.same_room);
  const rooms = roomsInTitle(voucher.name);
  return voucher.jobs.filter(job => job.room_name && rooms.includes(foldMaterialText(job.room_name)));
}

/** Chọn việc nhận vật tư: cùng phòng thì hợp tên trước rồi tới gần ngày; chỉ cùng toà thì phải hợp tên. */
export function pickJobForVoucher(voucher: FlowVoucher, lineTexts: readonly string[]): FlowCandidateJob | null {
  const words = linesWords(lineTexts);
  const best = (jobs: readonly FlowCandidateJob[], least: number) => jobs
    .map(job => ({ job, fit: jobFit(job, words), days: daysApart(voucher, job) })).filter(item => item.fit > least)
    .sort((a, b) => b.fit - a.fit || a.days - b.days || a.job.id.localeCompare(b.job.id))[0]?.job ?? null;
  const sameRoom = inSameRoom(voucher);
  const fitting = best(sameRoom, 0);
  if (fitting) return fitting;
  if (sameRoom.length) return sameRoom.length === 1 && daysApart(voucher, sameRoom[0]!) === 0 ? sameRoom[0]! : null;
  return voucher.room_id ? null : best(voucher.jobs, MOST_WORDS - 0.001);
}

/** Dùng ngay ở đâu khi người dùng chưa chọn: cho việc, cho phòng / toà của phiếu, hay cất kho (null). */
export function defaultLineUse(voucher: FlowVoucher, quantity: number, job: FlowCandidateJob | null): LineUse | null {
  if (voucher.building_is_virtual || !voucher.building_id || !(quantity > 0)) return null;
  if (job) return { target: 'JOB', job_id: job.id, quantity };
  return voucher.room_id || quantity === 1 ? { target: 'PLACE', quantity } : null;
}
