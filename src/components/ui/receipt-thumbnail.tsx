import { useEffect, useRef, useState } from 'react';
import { StorageImage } from './storage-image';

// Đợi đến gần vùng nhìn mới xin ký. Một observer cho cả danh sách để các
// dòng cùng hiện dùng chung đợt ký và URL với ảnh phóng lớn.
const pending = new Map<Element, () => void>();
let observer: IntersectionObserver | undefined;

function DeferredReceipt({ value, alt, className }: { value: string; alt: string; className: string }) {
  const placeholder = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = placeholder.current;
    if (ready || !el) return;
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) pending.get(entry.target)?.();
      }
    }, { rootMargin: '200px 0px' });
    pending.set(el, () => setReady(true));
    observer.observe(el);
    return () => {
      observer?.unobserve(el);
      pending.delete(el);
      if (!pending.size) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, [ready]);
  return ready
    ? <StorageImage value={value} alt={alt} className={className} loading="eager" />
    : <span ref={placeholder} data-receipt-placeholder aria-hidden="true" className={className} />;
}

export function ReceiptThumbnail(props: { value: string; alt: string; className: string }) {
  return <DeferredReceipt key={props.value} {...props} />;
}
