import { ShieldCheck } from 'lucide-react';
import type { ChongSpam } from '../automationConfig';
import Ic from '../ui/Ic';
import { StepRow, TimeField } from './uiChung';

interface Props { value: ChongSpam; onChange: (value: ChongSpam) => void }

/**
 * Mục «Giữ an toàn». Đây là phanh giữ nick chứ không phải tuỳ chọn tốc độ: Zalo khoá nick không báo trước và mất luôn lịch sử
 * chat. Khoảng cho phép của từng số phải khớp chuanHoaBroadcast, chương trình gửi cũng kẹp lại đúng khoảng đó.
 */
export default function AntiSpamFields({ value, onChange }: Props) {
  const set = (change: Partial<ChongSpam>) => onChange({ ...value, ...change });
  const { from, to } = value.allowedHours;
  return (
    <>
      <div className="canh vang dai"><Ic icon={ShieldCheck} /><span className="gi">Gửi quá nhanh hoặc quá nhiều thì Zalo có thể khoá nick. Nên để như mức có sẵn.</span></div>
      <div className="nhom-ten" style={{ marginTop: 20 }}>Chỉ gửi trong khoảng giờ</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
        <TimeField label="Từ giờ" value={from} onChange={time => set({ allowedHours: { from: time, to } })} />
        <span className="phu">tới</span>
        <TimeField label="Tới giờ" value={to} onChange={time => set({ allowedHours: { from, to: time } })} />
      </div>
      <div className="nhom-ten" style={{ marginTop: 22 }}>Tốc độ và số lượng</div>
      <div className="khoi" style={{ overflow: 'hidden' }}>
        <StepRow label="Nghỉ giữa hai nhóm" value={value.gapBetweenRecipientsSec} unit="giây" min={30} max={3600} step={30} onChange={gapBetweenRecipientsSec => set({ gapBetweenRecipientsSec })} />
        <StepRow label="Nghỉ giữa hai phòng" value={value.gapBetweenRoomMsgsSec} unit="giây" min={5} max={600} step={5} onChange={gapBetweenRoomMsgsSec => set({ gapBetweenRoomMsgsSec })} />
        <StepRow label="Mỗi lượt gửi chi tiết" hint="Còn lại xem ở ảnh bảng và link" value={value.maxRoomsPerRun} unit="phòng" min={1} max={30} onChange={maxRoomsPerRun => set({ maxRoomsPerRun })} />
        <StepRow label="Mỗi ngày nhiều nhất" hint="Chạm mức này thì dừng tới mai" value={value.dailyCap} unit="tin" min={1} max={2000} step={10} onChange={dailyCap => set({ dailyCap })} />
      </div>
    </>
  );
}
