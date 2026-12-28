// Các mảnh nhỏ dùng đi dùng lại trong Chat Zalo: thẻ phòng, tên kèm thẻ, ô tìm, nút lọc, công tắc, ô chọn, bớt thêm số.
import type { CSSProperties, KeyboardEvent, ReactNode, Ref } from 'react';
import { Check, ChevronDown, Minus, Plus, Search, X } from 'lucide-react';
import clsx from 'clsx';
import type { ChatTag } from '../roomTag';
import Ic from './Ic';

/** Thẻ nhỏ «302 - 32PVC» sau cùng trên tên; nhóm sale và môi giới mang thẻ «Sale» màu cam. */
export function RoomTag({ tag, large }: { tag?: ChatTag | null; large?: boolean }) {
  return tag ? <span className={clsx('the', tag.sale && 'sale', large && 'lon')}>{tag.text}</span> : null;
}

/** Tên kèm thẻ phòng. Tên dài thì cắt bớt, thẻ luôn hiện đủ. */
export function PersonName({ name, tag, style, className }: { name: string; tag?: ChatTag | null; style?: CSSProperties; className?: string }) {
  return <span className={clsx('ten-the', className)} style={style}><span className="cat">{name}</span><RoomTag tag={tag} /></span>;
}

interface SearchBoxProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  style?: CSSProperties;
  autoFocus?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

export function SearchBox({ value, onChange, label, placeholder, style, autoFocus, disabled, inputRef, onKeyDown }: SearchBoxProps) {
  return (
    <label className="otim" style={style}>
      <Ic icon={Search} size="sm" />
      <input
        ref={inputRef} type="text" value={value} disabled={disabled} autoFocus={autoFocus} aria-label={label} placeholder={placeholder}
        autoComplete="off" enterKeyHint="search" onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown}
      />
      {value && <button type="button" className="nb" aria-label="Xoá chữ tìm" onClick={() => onChange('')}><Ic icon={X} size="sm" /></button>}
    </label>
  );
}

interface ChipProps {
  on: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  /** Số đứng sau chữ, ví dụ số cuộc chat chưa đọc. */
  count?: number;
  /** Bấm là mở danh sách chọn. */
  menu?: boolean;
  disabled?: boolean;
  /** Chỉ chọn một trong nhóm: dùng khi nút là một lựa chọn thay vì bộ lọc bật tắt. */
  radio?: boolean;
}

/** Nút lọc hình viên thuốc. Vùng bấm cao 44 px trên điện thoại dù viên thuốc thấp hơn. */
export function Chip({ on, onClick, children, count, menu, disabled, radio }: ChipProps) {
  return (
    <button
      type="button" className="vc" disabled={disabled} onClick={onClick} aria-haspopup={menu ? 'dialog' : undefined}
      {...(radio ? { role: 'radio', 'aria-checked': on } : { 'aria-pressed': on })}
    >
      <span className={clsx('vien', on && 'chon')}>
        {children}{count ? <b>{count}</b> : null}{menu && <Ic icon={ChevronDown} size="xs" />}
      </span>
    </button>
  );
}

/** Hình công tắc. Nút bao ngoài tự mang role="switch" và aria-checked. */
export const Knob = ({ on }: { on: boolean }) => <span className={clsx('gat', on && 'bat')} aria-hidden="true" />;

/** Hình ô chọn. Nút bao ngoài tự mang role="checkbox" và aria-checked. */
export const Tick = ({ on }: { on: boolean }) => <span className={clsx('o', on && 'bat')} aria-hidden="true"><Ic icon={Check} /></span>;

interface PickRowProps {
  on: boolean;
  onToggle: () => void;
  avatar: ReactNode;
  name: string;
  tag?: ChatTag | null;
  sub?: ReactNode;
  disabled?: boolean;
  /** Lý do không chọn được, đọc khi rê chuột. */
  title?: string;
}

/** Một dòng chọn người nhận. */
export function PickRow({ on, onToggle, avatar, name, tag, sub, disabled, title }: PickRowProps) {
  return (
    <button type="button" className="chon-dong" role="checkbox" aria-checked={on} disabled={disabled} title={title} onClick={onToggle}>
      <Tick on={on} />{avatar}
      <span className="gi"><PersonName name={name} tag={tag} />{sub && <span className="phu cat">{sub}</span>}</span>
    </button>
  );
}

interface StepperProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Tên của con số, đọc kèm «bớt» và «thêm». */
  label: string;
  /** Chữ hiện giữa hai nút, ví dụ «3 phút». */
  text: string;
  disabled?: boolean;
}

/** Bớt và thêm một con số. */
export function Stepper({ value, onChange, min, max, step = 1, label, text, disabled }: StepperProps) {
  return (
    <span className="buoc" role="group" aria-label={label}>
      <button type="button" className="nb" aria-label={`Bớt ${label}`} disabled={disabled || value <= min} onClick={() => onChange(Math.max(min, value - step))}><Ic icon={Minus} size="sm" /></button>
      <b aria-live="polite">{text}</b>
      <button type="button" className="nb" aria-label={`Thêm ${label}`} disabled={disabled || value >= max} onClick={() => onChange(Math.min(max, value + step))}><Ic icon={Plus} size="sm" /></button>
    </span>
  );
}
