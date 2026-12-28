// Lớp nổi của Chat Zalo: bảng trượt từ dưới lên trên điện thoại, hộp giữa màn trên máy tính, màn trọn điện thoại, menu
// tại chỗ bấm. Tất cả nằm ngoài khung trang (portal) nên tự mang lớp gốc `.cz`, thiếu lớp này là mất hết màu và cỡ chữ.
import {
  createContext, forwardRef, useCallback, useContext, useLayoutEffect, useRef, useState,
  type ComponentPropsWithoutRef, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, X, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useKeyboardFrame } from '@/hooks/useKeyboardFrame';
import { useBackLevel } from '@/hooks/chat-zalo/backLevels';
import Ic from './Ic';
import type { MenuAt } from './menuAt';

export type { MenuAt } from './menuAt';

const TYPING = 'input, textarea, select, [contenteditable="true"]';

interface LayerProps {
  open: boolean;
  onClose: () => void;
  /** Tên hộp cho trình đọc màn hình. Bỏ trống khi trong hộp đã có LayerTitle. */
  label?: string;
  /** Lớp của hộp: `tam`, `tam hop-lon`, `tam menu`, `man`. */
  className: string;
  style?: CSSProperties;
  /** Nền sau hộp: che tối, trong suốt (menu máy tính), hoặc không có (màn trọn điện thoại). */
  backdrop?: 'dim' | 'clear' | 'none';
  /** Đang gửi dở: chạm ra ngoài hay phím Esc không làm mất hộp. */
  locked?: boolean;
  /** Ô được trỏ sẵn khi mở. Bỏ trống thì trỏ vào cả hộp, để điện thoại không bật bàn phím che mất nội dung. */
  initialFocus?: RefObject<HTMLElement>;
  onBox?: (box: HTMLDivElement | null) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

/** Khung chung của mọi lớp nổi. Dùng ChatSheet, ChatScreen hoặc ChatMenu; chỉ gọi thẳng khi cần hình khác. */
export function Layer({
  open, onClose, label, className, style, backdrop = 'dim', locked, initialFocus, onBox, onKeyDown, children,
}: LayerProps) {
  const phone = usePhoneViewport();
  useBackLevel(open && phone, () => { if (!locked) onClose(); });
  const box = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const setBox = useCallback((node: HTMLDivElement | null) => { box.current = node; onBox?.(node); }, [onBox]);
  const content = (
    <Dialog.Content
      ref={setBox}
      tabIndex={-1}
      className={className}
      style={style}
      aria-describedby={undefined}
      onKeyDown={onKeyDown}
      onOpenAutoFocus={event => {
        event.preventDefault();
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        (initialFocus?.current ?? box.current)?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        const back = opener.current, now = document.activeElement;
        const under = [...document.querySelectorAll('.cz.lop')].at(-1);
        // Trả con trỏ về nút vừa bấm. Không trả về ô chữ trên điện thoại (bàn phím bật lại), không giành của hộp còn mở, cũng
        // không giành của ô vừa được trỏ vào, ví dụ bấm Trả lời thì con trỏ đã nằm sẵn trong ô soạn.
        if (!back?.isConnected || (phone && back.matches(TYPING)) || (under ? !under.contains(back) : now && now !== document.body)) return;
        back.focus({ preventScroll: true });
      }}
      onEscapeKeyDown={event => { if (locked) event.preventDefault(); }}
      onInteractOutside={event => {
        const target = event.target instanceof Element ? event.target : null;
        if (locked || target?.closest('[data-sonner-toaster]')) event.preventDefault();
      }}
    >
      {label && <Dialog.Title className="chi-doc">{label}</Dialog.Title>}
      {children}
    </Dialog.Content>
  );
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Backdrop phone={phone} onContextMenu={backdrop === 'clear' ? event => event.preventDefault() : undefined}>
          {backdrop === 'none' ? content : <div className={clsx('che', backdrop === 'clear' && 'trong')}>{content}</div>}
        </Backdrop>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Khung trùm màn hình, co theo phần còn nhìn thấy khi bàn phím mở. Tách riêng để lớp đang đóng khỏi phải theo dõi bàn phím. */
const Backdrop = forwardRef<HTMLDivElement, { phone: boolean } & ComponentPropsWithoutRef<'div'>>(function Backdrop({ phone, ...rest }, ref) {
  const frame = useKeyboardFrame();
  return (
    <Dialog.Overlay
      ref={ref} className={clsx('cz lop', phone ? 'dt' : 'mt', phone && frame && 'go-phim')}
      style={frame ? { top: frame.top, bottom: frame.bottom, '--day': '0px' } as CSSProperties : undefined} {...rest}
    />
  );
});

/** Tiêu đề nhìn thấy được, cũng là tên hộp cho trình đọc màn hình. */
export const LayerTitle = Dialog.Title;

export function CloseButton({ onClose, disabled }: { onClose: () => void; disabled?: boolean }) {
  return <button type="button" className="nb" aria-label="Đóng" onClick={onClose} disabled={disabled}><Ic icon={X} /></button>;
}

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Thay dòng tiêu đề bằng nội dung riêng, ví dụ avatar kèm tên. `title` khi đó chỉ để trình đọc màn hình đọc. */
  heading?: ReactNode;
  /** Phần đứng yên ngay dưới tiêu đề, ví dụ ô tìm. */
  top?: ReactNode;
  footer?: ReactNode;
  /** Bề ngang hộp trên máy tính, bỏ trống là 480 px. */
  width?: number;
  locked?: boolean;
  initialFocus?: RefObject<HTMLElement>;
  children: ReactNode;
}

/** Bảng trượt từ dưới lên trên điện thoại, hộp nhỏ giữa màn trên máy tính. */
export function ChatSheet({ open, onClose, title, heading, top, footer, width, locked, initialFocus, children }: SheetProps) {
  const phone = usePhoneViewport();
  return (
    <Layer
      open={open} onClose={onClose} label={heading ? title : undefined} className="tam" locked={locked} initialFocus={initialFocus}
      style={width && !phone ? { width } : undefined}
    >
      <div className="td">
        {heading ?? <LayerTitle className="t gi cat">{title}</LayerTitle>}
        <CloseButton onClose={onClose} disabled={locked} />
      </div>
      {top && <div className="yen">{top}</div>}
      <div className="nd cuon">{children}</div>
      {footer && <div className="cn">{footer}</div>}
    </Layer>
  );
}

interface ScreenProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Dòng nhỏ dưới tiêu đề. */
  subtitle?: ReactNode;
  /** Chữ đọc cho nút quay lại trên điện thoại. */
  backLabel?: string;
  /** Hình trước tiêu đề, chỉ hiện trên máy tính. */
  lead?: ReactNode;
  /** Nút bên phải tiêu đề. */
  actions?: ReactNode;
  /** Phần đứng yên dưới tiêu đề, ví dụ ô tìm và hàng lọc. */
  top?: ReactNode;
  /** Điện thoại: đầu màn nền trắng có gạch chân, dùng khi thân là dòng tin. */
  whiteHead?: boolean;
  footer?: ReactNode;
  /** Hộp máy tính: `tam` là hộp thường, `tam rong` rộng 760 px, `tam hop-lon` là hộp hai cột. */
  box?: 'tam' | 'tam rong' | 'tam hop-lon';
  width?: number;
  height?: number;
  /** Tự dựng phần thân, không bọc trong ô cuộn. */
  bare?: boolean;
  locked?: boolean;
  initialFocus?: RefObject<HTMLElement>;
  children: ReactNode;
}

/** Màn trọn có nút quay lại trên điện thoại, hộp giữa màn có nút đóng trên máy tính. */
export function ChatScreen({
  open, onClose, title, subtitle, backLabel = 'Quay lại', lead, actions, top, whiteHead, footer, box = 'tam', width, height, bare, locked, initialFocus, children,
}: ScreenProps) {
  const phone = usePhoneViewport();
  if (phone) {
    return (
      <Layer open={open} onClose={onClose} className="man" backdrop="none" locked={locked} initialFocus={initialFocus}>
        <div className={clsx('dau-man', whiteHead && 'nen-trang')}>
          <div className="tieude">
            <button type="button" className="nb" aria-label={backLabel} onClick={onClose} disabled={locked}><Ic icon={ChevronLeft} /></button>
            <LayerTitle asChild><h1>{title}{subtitle && <span className="nho">{subtitle}</span>}</h1></LayerTitle>
            {actions}
          </div>
          {top}
        </div>
        {bare ? children : <div className="than cuon">{children}</div>}
        {footer && <div className="day-man">{footer}</div>}
      </Layer>
    );
  }
  return (
    <Layer open={open} onClose={onClose} className={box} style={{ width, height }} locked={locked} initialFocus={initialFocus}>
      <div className="td">
        {lead}
        <span className="gi"><LayerTitle className="t">{title}</LayerTitle>{subtitle && <span className="phu nho-td">{subtitle}</span>}</span>
        {actions}
        <CloseButton onClose={onClose} disabled={locked} />
      </div>
      {top}
      {bare ? children : <div className="nd cuon">{children}</div>}
      {footer && <div className="cn">{footer}</div>}
    </Layer>
  );
}

const MenuClose = createContext<() => void>(() => undefined);
const EDGE = 8;

interface MenuProps {
  open: boolean;
  onClose: () => void;
  label: string;
  /** Chỗ bấm; điện thoại luôn trượt từ dưới lên nên không dùng. */
  at?: MenuAt | null;
  /** Đầu menu: người hoặc tin đang nói tới. Điện thoại bỏ trống thì hiện `label`, máy tính bỏ trống thì không có đầu. */
  heading?: ReactNode;
  phoneHeading?: ReactNode;
  children: ReactNode;
}

/** Menu việc cần làm: bảng trượt trên điện thoại, khung nhỏ tại chỗ bấm trên máy tính. Các dòng là MenuRow. */
export function ChatMenu({ open, onClose, label, at, heading, phoneHeading, children }: MenuProps) {
  const phone = usePhoneViewport();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [spot, setSpot] = useState<MenuAt | null>(null);
  const x = at?.x ?? 0, y = at?.y ?? 0;
  // Đo xong mới đặt chỗ, để menu mở sát mép phải hay mép dưới vẫn nằm trọn trong màn.
  useLayoutEffect(() => {
    if (!box || phone) { setSpot(null); return; }
    const rect = box.getBoundingClientRect();
    setSpot({
      x: Math.max(EDGE, Math.min(x, window.innerWidth - rect.width - EDGE)),
      y: Math.max(EDGE, Math.min(y, window.innerHeight - rect.height - EDGE)),
    });
  }, [box, phone, x, y]);

  const body = <MenuClose.Provider value={onClose}>{children}</MenuClose.Provider>;
  if (phone) {
    return (
      <Layer open={open} onClose={onClose} label={phoneHeading ? label : undefined} className="tam">
        <div className="td">{phoneHeading ?? <LayerTitle className="t gi cat">{label}</LayerTitle>}<CloseButton onClose={onClose} /></div>
        <div className="nd cuon">{body}</div>
      </Layer>
    );
  }
  return (
    <Layer
      open={open} onClose={onClose} label={label} className="tam menu" backdrop="clear" onBox={setBox}
      style={{ '--x': `${spot?.x ?? x}px`, '--y': `${spot?.y ?? y}px`, opacity: spot ? undefined : 0 } as CSSProperties}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.viec:not(:disabled)')];
        const now = rows.findIndex(row => row === document.activeElement);
        rows[(now + (event.key === 'ArrowDown' ? 1 : now < 0 ? 0 : -1) + rows.length) % rows.length]?.focus();
      }}
    >
      {heading && <div className="dau-menu">{heading}</div>}
      <div className="nd">{body}</div>
    </Layer>
  );
}

interface MenuRowProps {
  icon: LucideIcon;
  label: string;
  /** Chữ nhỏ dưới tên việc. */
  sub?: string;
  /** Chữ nhỏ bên phải. */
  hint?: string;
  /** Màu của biểu tượng, ví dụ màu nhãn. */
  tint?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** Một việc trong menu. Bấm là đóng menu trước rồi mới làm. */
export function MenuRow({ icon, label, sub, hint, tint, danger, disabled, onSelect }: MenuRowProps) {
  const close = useContext(MenuClose);
  return (
    <button type="button" className={clsx('viec', danger && 'do')} disabled={disabled} onClick={() => { close(); onSelect(); }}>
      <Ic icon={icon} color={tint} /><span className="gi">{label}{sub && <small>{sub}</small>}</span>{hint && <span className="phu">{hint}</span>}
    </button>
  );
}

interface ConfirmProps {
  open: boolean;
  title: string;
  /** Nói rõ bấm rồi thì điều gì xảy ra. */
  body: ReactNode;
  note?: ReactNode;
  confirm: string;
  cancel?: string;
  /** Việc không làm mất gì thì nút màu xanh; bỏ trống là nút đỏ. */
  safe?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Hỏi lại trước việc khó lùi. */
export function ConfirmSheet({ open, title, body, note, confirm, cancel = 'Thôi, để vậy', safe, busy, onConfirm, onClose }: ConfirmProps) {
  const phone = usePhoneViewport();
  const yes = <button key="yes" type="button" className={clsx('nut', !safe && 'do', phone && 'day')} onClick={onConfirm} disabled={busy}>{confirm}</button>;
  const no = <button key="no" type="button" className={clsx('nut chu xam', phone && 'day')} onClick={onClose} disabled={busy}>{cancel}</button>;
  return (
    <Layer open={open} onClose={onClose} className="tam hep" locked={busy}>
      <div className="hoi-lai"><LayerTitle>{title}</LayerTitle><p>{body}</p>{note && <p className="phu">{note}</p>}</div>
      <div className="cn hoi-nut">{phone ? [yes, no] : [no, yes]}</div>
    </Layer>
  );
}
