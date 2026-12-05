import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, Search, TrendingUp, Wallet, Building2, X } from 'lucide-react';
import { prefetchOnIntent } from '@/lib/prefetchIntent';
import './homeLauncher.css';
import { hideAppSplash } from '@/lib/appSplash';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { useDashboardStats } from '@/hooks/useDashboard';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canShowSurface } from '@/lib/superAdminSurface';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { LAUNCHER_SECTIONS, type LauncherTile } from './launcherTiles';
import InstallHint from '@/components/pwa/InstallHint';
import { usePrefetchHeavyPages } from '@/hooks/usePrefetchHeavyPages';
import { useUnreadNotificationsCount } from '@/hooks/useNotifications';
import { canUse } from '@/lib/permissionPages';
import { HOME_SEARCH_MAX_LENGTH } from '@/lib/homeSearch';
import { lazyWithRetry } from '@/lib/lazyWithRetry';
import { fmtShort } from './homeFormat';
import { useHomeSearchState } from './useHomeSearchState';

// Bảng kết quả tìm là chunk riêng: chỉ nạp khi người dùng chạm vào ô tìm (hoặc mở thẳng `/?q=…`),
// trang chủ không gánh thêm mã và ba hook dữ liệu của nó.
// lazyWithRetry: mạng di động chập chờn làm hỏng lượt nạp đầu thì thử lại tại chỗ, không rơi
// xuống thẻ lỗi cả trang.
const loadSearchPanel = () => import('./HomeSearchPanel');
const HomeSearchPanel = lazyWithRetry(loadSearchPanel);
// Chạm ngón vào ô tìm là nạp trước, kịp xong trước khi bàn phím trượt lên.
const warmSearchPanel = () => {
  void loadSearchPanel().catch(() => { /* nạp trước là tuỳ chọn; lỗi thật do lượt mở chính xử */ });
};

/** Số trên nút chuông trang chủ: cùng quy ước với chuông desktop (99+). */
const nhanSoChuaDoc = (n: number): string => (n > 99 ? '99+' : String(n));

const greetByHour = (): string => {
  const h = new Date().getHours();
  if (h < 11) return 'Chào buổi sáng,';
  if (h < 13) return 'Chào buổi trưa,';
  if (h < 18) return 'Chào buổi chiều,';
  return 'Chào buổi tối,';
};

// Chữ cái đầu của TÊN (từ cuối) cho avatar — giống cách Header lấy initials.
const avatarInitial = (name?: string | null, email?: string | null): string => {
  const n = name?.trim();
  if (n) {
    const parts = n.split(/\s+/);
    return parts[parts.length - 1][0].toUpperCase();
  }
  return (email?.[0] || 'U').toUpperCase();
};

/**
 * Home launcher — màn hình chủ dạng app (mobile web-app).
 * Dựng pixel theo handoff Claude Design (ui_kits/mobile-app: index.html +
 * Home.jsx), nhưng nối dữ liệu THẬT: tên user (useProfile), 2 thẻ hero
 * (useDashboardStats), ô phân mục lọc theo quyền (useMyPermissions + canUse),
 * mỗi ô là <Link> tới đúng route đang có. CSS scope riêng (.hl-stage/.hl-app),
 * KHÔNG bọc MainLayout — đây là shell độc lập như Thu tiền.
 */
// Tiles only wait for permissions; hero data loads independently.
const LauncherGridSkeleton = () => (
  <>
    {[0, 1].map((s) => (
      <section className="lsec" key={s}>
        <div className="sk sk-lbl-sec" />
        <div className="lgrid">
          {Array.from({ length: 8 }).map((_, i) => (
            <div className="sk-tile" key={i}>
              <span className="sk sk-ic" />
              <span className="sk sk-lbl" />
            </div>
          ))}
        </div>
      </section>
    ))}
  </>
);

// Entrance fade CHỈ chạy lần đầu mỗi phiên. Các lần QUAY LẠI màn chính
// (vào page → back) render thẳng trạng thái cuối — không animation nào để
// "nháy/giựt", kể cả khi main thread khựng vì prefetch/parse chunk nền
// (iOS Safari không có requestIdleCallback nên burst prefetch dễ trúng đúng
// nhịp fade đang chạy lại → đứng hình rồi nhảy phắt = giật; xem 5b87ddc).
const enteredOnce = () => {
  try { return sessionStorage.getItem('hl:entered') === '1'; } catch { return true; }
};

const HomeLauncher = () => {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();
  const { data: profile } = useProfile();
  const { data: stats } = useDashboardStats(null);
  const { data: perms, isLoading: permsLoading } = useMyPermissions();
  const [animateIn] = useState(() => !enteredOnce());
  const superAdmin = useIsSuperAdmin();
  // Chuông chỉ hiện khi vào được /notifications (route bọc RequirePermission
  // notifications.view — thiếu quyền thì bấm vào bị đá ngược về chính trang này).
  const xemThongBao = !permsLoading && canUse(perms, 'notifications', 'view');
  const { data: soChuaDoc } = useUnreadNotificationsCount();

  // Ô tìm: mở/đóng và chuỗi đang gõ nằm trên URL (`/?q=…`) để nút Back đóng màn tìm và quay lại
  // từ một kết quả thì còn nguyên chuỗi. Ô chỉ hiện khi vào được ít nhất một trong ba trang đích
  // (trong lúc chờ bảng quyền thì vẫn hiện, để khung không nhảy).
  const search = useHomeSearchState();
  const searchInput = useRef<HTMLInputElement>(null);
  const coNhomTimDuoc = permsLoading
    || canUse(perms, 'rooms', 'view')
    || canUse(perms, 'customers', 'view')
    || canUse(perms, 'invoices', 'view');
  const hienOTim = search.isOpen || coNhomTimDuoc;
  const haBanPhim = () => searchInput.current?.blur();
  const dongTim = () => {
    haBanPhim();
    search.close();
  };

  // Màn tìm đóng bằng nút Back/vuốt-back trong lúc ô còn focus: hạ bàn phím theo, nếu không
  // bàn phím đứng trơ trên trang chủ và gõ thêm một phím lại mở màn tìm.
  useEffect(() => {
    if (!search.isOpen) searchInput.current?.blur();
  }, [search.isOpen]);

  // Thân trang chủ bị ẩn (display: none) trong lúc tìm, và trình duyệt bỏ vị trí cuộn của vùng bị
  // ẩn. Ghi lại vị trí lúc còn hiện, trả lại ngay khi hiện lại — đóng màn tìm là về đúng chỗ cũ.
  const homeBody = useRef<HTMLDivElement>(null);
  const homeScrollTop = useRef(0);
  useLayoutEffect(() => {
    if (!search.isOpen && homeBody.current) homeBody.current.scrollTop = homeScrollTop.current;
  }, [search.isOpen]);

  // Ẩn splash tức thì ngay khi launcher mount (skeleton bên dưới lo phần dữ liệu).
  useEffect(() => {
    hideAppSplash();
    try { sessionStorage.setItem('hl:entered', '1'); } catch { /* ignore */ }
  }, []);

  // Tải nền trang đầu Hoá đơn/Thu chi/Hợp đồng/Công việc lúc rảnh — bấm ô
  // là hiện ngay, không "Đang tải".
  usePrefetchHeavyPages();

  const name = profile?.full_name || user?.email || 'Bạn';

  // Ô chỉ hiện khi có quyền XEM tương ứng (khớp đúng route guard). Section rỗng → ẩn.
  const canShow = (t: LauncherTile) => canShowSurface(t, perms, !superAdmin.isError && !superAdmin.isLoading && !superAdmin.isPending && superAdmin.data === true);
  const sections = LAUNCHER_SECTIONS
    .map((s) => ({ ...s, items: s.items.filter(canShow) }))
    .filter((s) => s.items.length > 0);

  const badgeOf = (t: LauncherTile): string | null => {
    if (t.badge === 'totalRooms' && stats?.totalRooms) return String(stats.totalRooms);
    return null;
  };

  return (
    <div className="hl-stage">
      <div className="hl-app">
        <div className={animateIn ? 'route route-anim' : 'route'}>
          <header className={search.isOpen ? 'home-hdr is-search' : 'home-hdr'}>
            <div className="hh-top">
              <div className="hh-mark"><Building2 /></div>
              <div className="hh-greet">
                <span className="hh-hello">{greetByHour()}</span>
                <span className="hh-name">{name}</span>
              </div>
              <div className="hh-actions">
                {xemThongBao ? (
                  <Link
                    to="/notifications"
                    className="hh-icbtn"
                    aria-label={soChuaDoc ? `Thông báo: ${nhanSoChuaDoc(soChuaDoc)} chưa đọc` : 'Thông báo'}
                  >
                    {/* Số thật thay chấm đỏ cố định cũ (luôn báo "có mới" kể cả khi 0). */}
                    <Bell />{soChuaDoc ? <span className="nt" aria-hidden="true">{nhanSoChuaDoc(soChuaDoc)}</span> : null}
                  </Link>
                ) : null}
                <Link to="/account/profile" className="hh-avatar" aria-label="Tài khoản">
                  {avatarInitial(profile?.full_name, profile?.email || user?.email)}
                </Link>
              </div>
            </div>
            {hienOTim ? (
              <form
                className="hh-searchbar"
                role="search"
                onSubmit={(e) => {
                  // Kết quả đã hiện theo từng phím; «Tìm» trên bàn phím chỉ còn việc hạ bàn phím.
                  e.preventDefault();
                  haBanPhim();
                }}
              >
                <label className="hh-search">
                  <Search aria-hidden="true" />
                  <input
                    ref={searchInput}
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={HOME_SEARCH_MAX_LENGTH}
                    aria-label="Tìm phòng, khách, hoá đơn"
                    placeholder="Tìm phòng, khách, hoá đơn…"
                    value={search.text}
                    onChange={(e) => search.setText(e.target.value)}
                    onFocus={search.open}
                    onPointerDown={warmSearchPanel}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape') return;
                      e.preventDefault();
                      dongTim();
                    }}
                  />
                  {search.text !== '' ? (
                    <button
                      type="button"
                      className="hh-search-clear"
                      aria-label="Xoá chữ đang tìm"
                      onClick={() => {
                        search.setText('');
                        searchInput.current?.focus();
                      }}
                    >
                      <X />
                    </button>
                  ) : null}
                </label>
                {search.isOpen ? (
                  <button type="button" className="hh-search-cancel" onClick={dongTim}>Huỷ</button>
                ) : null}
              </form>
            ) : null}
          </header>

          {search.isOpen ? (
            <Suspense fallback={<div className="hs-panel" aria-busy="true" />}>
              <HomeSearchPanel
                text={search.text}
                query={search.query}
                onDismissKeyboard={haBanPhim}
                onNavigate={search.flush}
              />
            </Suspense>
          ) : null}

          <div
            className="home-body"
            ref={homeBody}
            hidden={search.isOpen}
            onScroll={(e) => {
              if (!e.currentTarget.hidden) homeScrollTop.current = e.currentTarget.scrollTop;
            }}
          >
            <InstallHint />
            <div className="hero">
              <div className="hero-card rev">
                <div className="hero-l"><TrendingUp />THU THÁNG NÀY</div>
                <div className="hero-v">{stats ? fmtShort(stats.revenueThisMonth) : '—'}<small>₫</small></div>
                <div className="hero-s">{stats ? `${stats.occupiedRooms} phòng đang thuê` : ' '}</div>
              </div>
              <div className="hero-card debt">
                <div className="hero-l"><Wallet />CÔNG NỢ</div>
                <div className="hero-v">{stats ? fmtShort(stats.totalDebt) : '—'}<small>₫</small></div>
                <div className="hero-s">{stats ? 'Tổng còn phải thu' : ' '}</div>
              </div>
            </div>

            {permsLoading ? <LauncherGridSkeleton /> : sections.map((sec) => (
              <section className="lsec" key={sec.label}>
                <p className="lsec-lbl">{sec.label}</p>
                <div className="lgrid">
                  {sec.items.map((t) => {
                    const Icon = t.icon;
                    const badge = badgeOf(t);
                    const soft = !(t.id === 'thu-tien' || t.id === 'invoices');
                    return (
                      <Link
                        key={t.id}
                        to={t.href}
                        className={'tile' + (t.hot ? ' hot' : '')}
                        onPointerDown={() => prefetchOnIntent(queryClient, t.href)}
                      >
                        <span className="tile-ic" style={{ background: t.accent }}>
                          <Icon />
                          {badge ? (
                            <span className={'tile-badge' + (soft ? ' soft' : '')}>{badge}</span>
                          ) : null}
                        </span>
                        <span className="tile-lbl">{t.title}</span>
                      </Link>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HomeLauncher;
