import { memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  MemoryRouter, UNSAFE_LocationContext, UNSAFE_RouteContext, useLocation, useNavigate, useNavigationType,
} from 'react-router-dom';
import { ArrowLeft, X } from 'lucide-react';
import { AppRouteTree } from '@/app/routes';
import ErrorBoundary from '@/components/errors/ErrorBoundary';
import { EmbeddedLayoutProvider } from '@/components/layout/embeddedLayout';
import { LoadingState } from '@/components/loading/LoadingState';
import { isBoardPath, type FramePlan } from './framePlan';

/**
 * Khung nổi: dựng NGUYÊN trang thật của app (cùng route, cùng quyền) đè lên Bảng chính, để xử lý xong
 * thì đóng lại và vẫn đứng ở bảng.
 *
 * Trang cần bộ định tuyến riêng, nếu không bấm một liên kết trong trang sẽ đổi luôn địa chỉ của bảng.
 * React Router cấm lồng hai bộ định tuyến, nên hai ngữ cảnh của bộ ngoài được đặt về trạng thái gốc.
 */
const ROOT_ROUTE = { outlet: null, matches: [], isDataRoute: false };

function IsolatedRouter({ path, children }: { path: string; children: ReactNode }) {
  // Mục đầu của lịch sử là chính Bảng chính: nút quay lại CỦA TRANG (navigate(-1)) sẽ về đây và đóng khung.
  const [entries] = useState(() => ['/bang-chinh', path]);
  return (
    <UNSAFE_LocationContext.Provider value={null as never}>
      <UNSAFE_RouteContext.Provider value={ROOT_ROUTE}>
        <MemoryRouter initialEntries={entries} initialIndex={1}>{children}</MemoryRouter>
      </UNSAFE_RouteContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}

/** Đứng trong bộ định tuyến riêng: biết người dùng đã đi sâu mấy trang, và khi nào nên đóng khung. */
function FrameNavigation({ onLeave, bar }: { onLeave: () => void; bar: HTMLElement | null }) {
  const location = useLocation();
  const kind = useNavigationType();
  const navigate = useNavigate();
  const depths = useRef(new Map<string, number>([[location.key, 0]]));
  const last = useRef(0);
  const known = depths.current.get(location.key);
  const depth = known ?? (kind === 'PUSH' ? last.current + 1 : last.current);
  useEffect(() => {
    depths.current.set(location.key, depth);
    last.current = depth;
  }, [depth, location.key]);
  const leaving = isBoardPath(location.pathname);
  useEffect(() => { if (leaving) onLeave(); }, [leaving, onLeave]);
  if (!bar || depth <= 0 || leaving) return null;
  return createPortal(
    <button type="button" className="bc-frame-back" onClick={() => navigate(-1)}>
      <ArrowLeft aria-hidden="true" /> Quay lại
    </button>,
    bar,
  );
}

/** Không dựng cây trang khi đang ở đường dẫn «nhà»: tránh vẽ Bảng tin một khung hình trước khi đóng. */
function FramePages() {
  const { pathname } = useLocation();
  return isBoardPath(pathname) ? null : <AppRouteTree />;
}

/** Tách riêng và ghi nhớ: con số trên đầu khung đổi thì trang đang thao tác bên dưới không bị vẽ lại. */
const FrameBody = memo(function FrameBody({ path, title, bar, onClose }: { path: string; title: string; bar: HTMLElement | null; onClose: () => void }) {
  return (
    <div className="bc-frame-body">
      <IsolatedRouter key={path} path={path}>
        <FrameNavigation onLeave={onClose} bar={bar} />
        <EmbeddedLayoutProvider value>
          <ErrorBoundary pageName={title}>
            <Suspense fallback={<div className="p-6"><LoadingState label={`Đang mở ${title}`} variant="detail" /></div>}>
              <FramePages />
            </Suspense>
          </ErrorBoundary>
        </EmbeddedLayoutProvider>
      </IsolatedRouter>
    </div>
  );
});

export interface FloatingFrameProps {
  plan: FramePlan;
  /** Con số mới nhất của ô, vẫn đổi tức thời khi khung đang mở. */
  figure: string | null;
  /** Phần bị khung che: không nhận bàn phím và trình đọc màn hình bỏ qua cho tới khi khung đóng. */
  behind: RefObject<HTMLElement>;
  /** Đóng xong thì về đâu: bảng, hay ngăn xem nhanh còn mở phía sau. */
  closeLabel: string;
  onClose: () => void;
}

export function FloatingFrame({ plan, figure, behind, closeLabel, onClose }: FloatingFrameProps) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  const opener = useMemo(() => (typeof document === 'undefined' ? null : document.activeElement), []);

  useLayoutEffect(() => {
    const covered = behind.current;
    covered?.setAttribute('inert', '');
    close.current?.focus({ preventScroll: true });
    return () => {
      // Phần tử đang inert không nhận được tiêu điểm, nên phải mở lại bảng trước rồi mới trả tiêu điểm về ô vừa bấm.
      covered?.removeAttribute('inert');
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [behind, opener]);

  return createPortal(
    <div className="bc-frame-layer">
      <section className="bc-frame" role="dialog" aria-modal="true" aria-labelledby="bc-khung-ten">
        <header className="bc-frame-head">
          <div className="bc-frame-side" ref={setBar} />
          <h2 id="bc-khung-ten">{plan.title}{figure && <span>{figure}</span>}</h2>
          <button type="button" ref={close} className="bc-frame-close" onClick={onClose}>
            {closeLabel} <X aria-hidden="true" />
          </button>
        </header>
        <FrameBody path={plan.path} title={plan.title} bar={bar} onClose={onClose} />
      </section>
    </div>,
    document.body,
  );
}
