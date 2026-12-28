// Mảnh dùng chung của các mục Tự động hoá: công tắc có chú thích, dòng bớt thêm số, ô giờ, dải lưu ý, dải báo lỗi tải.
import type { CSSProperties, ReactNode } from 'react';
import { Clock, TriangleAlert } from 'lucide-react';
import { friendlyError } from '@/lib/friendlyError';
import { vnTodayISO } from '@/lib/vnDate';
import Ic from '../ui/Ic';
import { Knob, Stepper } from '../ui/bits';
import { dayLabel, vnClock } from './schedule';
import './automation.css';

interface SwitchRowProps { on: boolean; onToggle: () => void; label: string; hint?: string }

export function SwitchRow({ on, onToggle, label, hint }: SwitchRowProps) {
  return (
    <button type="button" className="dong" role="switch" aria-checked={on} onClick={onToggle}>
      <span className="gi">{label}{hint && <small>{hint}</small>}</span><Knob on={on} />
    </button>
  );
}

interface StepRowProps {
  label: string;
  hint?: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

/** Bớt thêm theo mốc chẵn: số lẻ đã lưu từ trước, ví dụ 47 phút, bấm thêm thành 50 và bấm bớt thành 45. */
export function StepRow({ label, hint, value, unit, min, max, step = 1, onChange }: StepRowProps) {
  const change = (next: number) => onChange(next > value
    ? Math.min(max, (Math.floor(value / step) + 1) * step)
    : Math.max(min, (Math.ceil(value / step) - 1) * step));
  return (
    <div className="dong" style={{ minHeight: 68, paddingRight: 12 }}>
      <span className="gi" style={{ textWrap: 'balance' }}>{label}{hint && <small>{hint}</small>}</span>
      <Stepper label={label} text={`${value} ${unit}`} value={value} min={min} max={max} step={step} onChange={change} />
    </div>
  );
}

interface TimeFieldProps { value: string; onChange: (value: string) => void; label: string }

/** Chữ nhìn thấy luôn là giờ 24 tiếng; ô giờ của máy nằm trong suốt bên trên để bấm là mở bảng chọn. */
export function TimeField({ value, onChange, label }: TimeFieldProps) {
  return (
    <span className="truong so gia">
      <span>{value}</span><Ic icon={Clock} size="sm" />
      <input
        type="time" value={value} aria-label={label}
        // Xoá trắng thì giữ giờ cũ: cài đặt không có trạng thái «không có giờ».
        onChange={event => { if (event.target.value) onChange(event.target.value); }}
        onClick={event => { try { event.currentTarget.showPicker(); } catch { /* Máy không cho mở thì gõ tay. */ } }}
      />
    </span>
  );
}

interface WarningProps { children: ReactNode; action?: ReactNode; style?: CSSProperties }

export function Warning({ children, action, style }: WarningProps) {
  return <div className="canh vang" style={style}><Ic icon={TriangleAlert} /><span className="gi">{children}</span>{action}</div>;
}

/** Câu báo lỗi ngay dưới ô vừa bấm. */
export const FieldError = ({ children }: { children: ReactNode }) => <p role="alert" className="loi-o">{children}</p>;

/** Phần của một truy vấn cần để báo lỗi và tải lại. */
export interface Source { error: unknown; isFetching: boolean; refetch: () => unknown }

function failureText(what: string, error: unknown, loadedAt: number) {
  const { recovery, description } = friendlyError(error, '', { operation: `xem ${what}` });
  if (recovery === 'sign-in') return 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.';
  if (recovery === 'contact-admin' && /quyền/i.test(description)) return description;
  if (!loadedAt) return `Chưa tải được ${what}.`;
  const at = new Date(loadedAt), today = vnTodayISO(), day = vnTodayISO(at);
  return `Chưa cập nhật được ${what}, đang hiện bản tải lúc ${vnClock(at)}${day === today ? '' : ` ${dayLabel(day, today, true)}`}.`;
}

interface LoadFailedProps {
  what: string;
  /** Các nguồn đang hỏng. Không có nguồn nào hỏng thì không hiện gì. */
  sources: readonly Source[];
  /** Lúc tải bản cũ đang còn hiện, bỏ trống khi chưa có gì để hiện. */
  loadedAt?: number;
  style?: CSSProperties;
}

export function LoadFailed({ what, sources, loadedAt = 0, style }: LoadFailedProps) {
  if (!sources.length) return null;
  return (
    <div role="alert" className="canh" style={style}>
      <Ic icon={TriangleAlert} />
      <span className="gi">{failureText(what, sources[0]?.error, loadedAt)}</span>
      <button type="button" className="link" disabled={sources.some(source => source.isFetching)} onClick={() => { for (const source of sources) void source.refetch(); }}>
        Thử lại
      </button>
    </div>
  );
}
