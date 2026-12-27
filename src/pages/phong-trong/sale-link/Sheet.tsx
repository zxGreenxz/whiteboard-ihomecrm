import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { inertIf, useLayerFocus } from './layer';

interface SheetProps {
  /** Tên lớp cho trình đọc màn hình. */
  name: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  covered?: boolean;
  role?: 'dialog' | 'alertdialog';
  /** Phím bấm trong lớp, trừ Esc là đóng. */
  onKey?: (key: string) => void;
}

/** Điện thoại: tấm trượt lên từ dưới. Máy tính: hộp giữa màn hình. */
export function Sheet({ name, onClose, children, className = '', covered = false, role = 'dialog', onKey }: SheetProps) {
  const layer = useLayerFocus<HTMLElement>();
  return (
    <div className="sl-layer" {...inertIf(covered)}>
      <button type="button" className="sl-shade" aria-label="Đóng" tabIndex={-1} onClick={onClose} />
      <section ref={layer} className={`sl-sheet ${className}`} role={role} aria-modal="true" aria-label={name} tabIndex={-1}
        onKeyDown={({ key }) => (key === 'Escape' ? onClose() : onKey?.(key))}>
        {children}
      </section>
    </div>
  );
}

export function SheetHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="sl-sheet-head">
      <h2>{title}</h2>
      <button type="button" className="sl-x" aria-label="Đóng" onClick={onClose}><X /></button>
    </div>
  );
}
