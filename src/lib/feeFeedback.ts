import { friendlyError } from './friendlyError';
import { gopCau, suyTrangThai } from './thuChi/hopDong';
import { voucherFailureMessage, voucherOutcomeUnknown, type VoucherFeedback } from './voucherFeedback';
// Exact reasons from utility/period-fee writers and 20260801011000_special_fee_wire_autopost.sql.
const reasons = [
 ['Số tiền phải lớn hơn 0', 'Nhập số tiền lớn hơn 0.'],
 ['Giá công bố phải lớn hơn 0', 'Nhập giá công bố lớn hơn 0.'],
 ['Kỳ không hợp lệ (cần YYYY-MM)', 'Chọn lại kỳ đóng tiền.'],
 ['Tháng hiệu lực phải dạng YYYY-MM', 'Chọn tháng bắt đầu áp dụng giá.'],
 ['Không tìm thấy đồng hồ điện/nước', 'Không tìm thấy đồng hồ điện/nước. Tải lại danh sách đồng hồ của tòa.'],
 ['Sổ quỹ không hợp lệ hoặc bạn không có quyền ghi chi vào sổ này', 'Chọn sổ quỹ bạn có quyền ghi chi.'],
 ['Sổ quỹ không hợp lệ hoặc là SỔ ẢO — phí cố định là tiền thật ra khỏi két', 'Chọn sổ quỹ tiền mặt hoặc ngân hàng có quyền ghi chi.'],
 ['Bạn không có quyền thao tác trên toà này', 'Bạn chưa có quyền thao tác phí của tòa này. Liên hệ người quản lý quyền.'],
] as const;
export function feeFailureMessage(error:unknown, action:string):string {
 if (voucherOutcomeUnknown(error)) return voucherFailureMessage(error,action);
 return friendlyError(error,`Chưa ${action}`,{operation:action,financial:true,rules:reasons.map(([message,description])=>({message,description}))}).description;
}
/** Phiếu phí hoặc điện nước vừa lập, đủ để báo cho người bấm. */
export interface PhieuPhiVuaLap {
 posting_status:string|null;
 /** `pay_utility_bill`: mã bút toán, null là phiếu còn Chưa chi. Máy chủ không trả ô này thì xét theo `posting_status`. */
 posting_id?:string|null;
 /** `pay_period_fee`: câu máy chủ viết sẵn cho người dùng. */
 status_note?:string|null;
 /** Cảnh báo của lần chi (vượt mức…): chỉ để nói cho biết. */
 warnings?:readonly {text:string}[];
}
/** Câu báo sau khi đóng phí hay điện nước. Câu của máy chủ hiện nguyên văn; `khoan` là «hạng mục · toà · số tiền». */
export function cauDongPhi(phieu:PhieuPhiVuaLap, khoan:string):VoucherFeedback & {description:string} {
 const daChi = phieu.posting_id===undefined ? suyTrangThai(phieu)==='DA_CHI' : phieu.posting_id!==null;
 const canhBao = (phieu.warnings??[]).map(item=>item.text);
 return {
  kind: canhBao.length?'warning':daChi?'success':'info',
  message: phieu.status_note?.trim() || (daChi?'Đã chi và vào sổ quỹ.':'Đã lưu phiếu, chưa chi. Chọn sổ, thêm ảnh rồi bấm Chi.'),
  description: gopCau([khoan,...canhBao]),
 };
}
export function parseGeneratedFeeReceipt(value:unknown) {
 const d = value as {period?:unknown;created?:unknown;posted?:unknown;totalAmount?:unknown;voucherIds?:unknown;note?:unknown;skippedBuildings?:unknown}|null;
 if (!d || typeof d.period!=='string' || ![d.created,d.posted,d.totalAmount].every(n=>typeof n==='number' && Number.isFinite(n) && n>=0)
   || !Number.isInteger(d.created) || !Number.isInteger(d.posted) || (d.posted as number)>(d.created as number)
   || !Array.isArray(d.voucherIds) || d.voucherIds.some(id=>typeof id!=='string'||!id) || d.voucherIds.length!==d.created) {
   throw new TypeError('Chưa xác nhận đầy đủ các phiếu phí vừa tạo');
 }
 const skippedBuildings = Array.isArray(d.skippedBuildings) ? d.skippedBuildings.filter((s): s is string => typeof s === 'string' && !!s.trim()) : [];
 return {period:d.period,created:d.created as number,posted:d.posted as number,totalAmount:d.totalAmount as number,voucherIds:d.voucherIds as string[],note:typeof d.note==='string'?d.note:'',skippedBuildings};
}
