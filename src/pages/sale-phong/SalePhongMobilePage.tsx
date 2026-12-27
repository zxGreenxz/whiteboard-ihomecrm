import {QueryRegion} from '@/components/errors/QueryRegion';
import { LoadingState, SkeletonBar } from '@/components/loading/LoadingState';
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ChevronRight, Plus, Share2, SlidersHorizontal, Info,
  Repeat, LayoutGrid, BarChart3, Monitor,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import '@/styles/mobileApp.css';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import { canUse } from '@/lib/permissionPages';
import type { ActionKey } from '@/lib/permissions';
import { useMyAvailableRooms } from '@/hooks/useMyAvailableRooms';
import { usePublicRoomTokens } from '@/hooks/usePublicRoomTokens';
import { usePassListings } from '@/hooks/usePassListings';
import PhongTrongPage from '@/pages/phong-trong/PhongTrongPage';
import type { HeaderAction } from '@/components/sale-phong/mobile/types';
import { useSaleDepositLink } from './useSaleDepositLink';

// Tab quản trị mobile (lazy để không phình chunk mobile mặc định).
const MobileShareTokens = lazy(() => import('@/components/sale-phong/mobile/MobileShareTokens'));
const MobileDisplaySettings = lazy(() => import('@/components/sale-phong/mobile/MobileDisplaySettings'));
const MobileSaleInfo = lazy(() => import('@/components/sale-phong/mobile/MobileSaleInfo'));
const MobilePassListings = lazy(() => import('@/components/sale-phong/mobile/MobilePassListings'));
const MobileAnalytics = lazy(() => import('@/components/sale-phong/mobile/MobileAnalytics'));
const SaleRoomWorkspace = lazy(() => import('@/components/sale-phong/SaleRoomWorkspace'));
const SaleDepositInbox = lazy(() => import('@/components/sale-phong/SaleDepositInbox'));

type TabKey = 'deposits' | 'tokens' | 'settings' | 'images' | 'pass' | 'floorplan' | 'analytics';
type Mode = 'update' | 'browse' | 'admin';

type TabDef = {
  label: string;
  desc: string;
  icon: LucideIcon;
  accent: string;
} & ({ key: 'deposits' } | { key: Exclude<TabKey, 'deposits'>; action: ActionKey });

const TAB_DEFS: TabDef[] = [
  { key: 'deposits', label: 'Giấy cọc', desc: 'Kiểm tra hồ sơ sale gửi', icon: LayoutGrid, accent: 'var(--acc-teal)' },
  { key: 'tokens', label: 'Link chia sẻ', desc: 'Tạo & quản lý link gửi khách', icon: Share2, accent: 'var(--acc-blue)', action: 'manage_tokens' },
  { key: 'settings', label: 'Cài đặt hiển thị', desc: 'Ngày "sắp trống", hotline', icon: SlidersHorizontal, accent: 'var(--acc-cyan)', action: 'manage_settings' },
  { key: 'images', label: 'Thông tin sale', desc: 'Liên hệ toà, nội thất & ảnh phòng', icon: Info, accent: 'var(--acc-violet)', action: 'manage_images' },
  { key: 'pass', label: 'Khách nhờ sale', desc: 'Phòng khách nhờ pass', icon: Repeat, accent: 'var(--acc-amber)', action: 'manage_pass_listings' },
  { key: 'floorplan', label: 'Sơ đồ tòa nhà', desc: 'Bố trí tọa độ từng tầng', icon: LayoutGrid, accent: 'var(--acc-teal)', action: 'edit_floor_plan' },
  { key: 'analytics', label: 'Thống kê', desc: 'Lượt xem, tương tác', icon: BarChart3, accent: 'var(--acc-slate)', action: 'view_analytics' },
];

/**
 * "Phòng trống" — màn app full-screen mobile (web-app), shell .cm-*. Redesign theo
 * handoff Claude Design "Quản lý phòng trống".
 *  - Cập nhật (mặc định): toàn bộ phòng trong phạm vi được giao, kèm quyền từng thao tác.
 *  - Phòng trống: nhúng PhongTrongPage với data in-app (useMyAvailableRooms). Chỉ đọc khi đang
 *    ở chế độ này (đợt 4 «Tải nhẹ»): ở Cập nhật đã có vòng đọc của bảng nội bộ, không chạy thêm
 *    vòng thứ hai chạy ngầm.
 *  - Quản lý: danh sách tab theo quyền. Chạm 1 hàng → mở màn tab full-screen,
 *    mỗi tab là component mobile-native riêng (bottom-sheet thay dialog desktop).
 */
export default function SalePhongMobilePage() {
  const navigate = useNavigate();
  const { data: perms } = useMyPermissions();
  const owner = useIsCompanyOwner();
  const showInbox = owner.data === true && !owner.isError;
  const [mode, setMode] = useState<Mode>('update');
  const { data: buildings, isLoading, isError, refetch } = useMyAvailableRooms({ enabled: mode === 'browse' });
  // Danh sách link của công ty cần quyền Quản lý link (máy chủ kiểm); không có quyền thì không đọc.
  const tokenQuery=usePublicRoomTokens({ enabled: canUse(perms, 'sale_phong', 'manage_tokens') });
  const tokens=tokenQuery.data;
  const passQuery = usePassListings();
  const { data: passListings } = passQuery;

  const [requestedTab, setOpenTab] = useState<TabKey | null>(null);
  const openTab = requestedTab === 'deposits' && !showInbox ? null : requestedTab;
  const [headerAction, setHeaderAction] = useState<HeaderAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [saleInfoDirty, setSaleInfoDirty] = useState(false);
  const inboxKey = useSaleDepositLink(showInbox, busy, () => {
    if (openTab === 'images' && saleInfoDirty && !window.confirm('Thông tin sale còn thay đổi chưa lưu. Bỏ bản nháp để mở giấy cọc?')) return;
    setSaleInfoDirty(false);
    setMode('admin');
    setOpenTab('deposits');
  });

  // Reset header action khi đổi/đóng tab.
  useEffect(() => { setHeaderAction(null); }, [openTab]);

  const adminTabs = useMemo(
    () => TAB_DEFS.filter((t) => t.key === 'deposits' ? showInbox : canUse(perms, 'sale_phong', t.action)),
    [perms, showInbox],
  );

  const activeTabDef = openTab ? TAB_DEFS.find((t) => t.key === openTab) : null;

  const statFor = (key: TabKey): string | null => {
    if (key === 'tokens' && tokens && !tokenQuery.isError && tokenQuery.status==='success') return `${tokens.length} link`;
    if (key === 'pass' && passListings && !passQuery.isError && passQuery.status === 'success') return `${passListings.length} phòng`;
    return null;
  };
  const statLoading = (key: TabKey) =>
    (key === 'tokens' && tokenQuery.isLoading) || (key === 'pass' && passQuery.isLoading);
  const statColor = (key: TabKey) =>
    key === 'tokens' ? 'rgba(37,99,235,.09)' : 'rgba(217,119,6,.1)';

  const goBack = () => {
    if (busy) return;
    if (openTab === 'images' && saleInfoDirty && !window.confirm('Thông tin sale còn thay đổi chưa lưu. Bỏ bản nháp và quay lại?')) return;
    setSaleInfoDirty(false);
    if (openTab) setOpenTab(null);
    else navigate('/');
  };

  const title = activeTabDef ? activeTabDef.label : 'Sale Phòng';
  const subtitle = activeTabDef
    ? 'Sale Phòng'
    : mode === 'update' ? 'Cập nhật nhanh từng phòng' : mode === 'browse'
      ? 'Bảng phòng trống của bạn'
      : 'Quản lý Sale Phòng';

  return (
    <div className="cm-stage">
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button className="mback" disabled={busy} onClick={goBack} aria-label={openTab ? 'Quay lại' : 'Về trang chủ'}>
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>
            {openTab && headerAction && (
              <div className="mtop-act">
                {headerAction.iconOnly ? (
                  <button className="mback" aria-label={headerAction.label} title={headerAction.label} onClick={headerAction.onClick}>
                    {headerAction.icon ? <headerAction.icon /> : <Plus />}
                  </button>
                ) : (
                  <button className="mtop-btn solid" onClick={headerAction.onClick}>
                    {headerAction.icon ? <headerAction.icon /> : <Plus />}{headerAction.label}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Segmented control chỉ ở cấp 1 */}
          {!openTab && (
            <div className="sp-seg">
              <div className="sp-pillseg">
                <button disabled={busy} className={mode === 'update' ? 'on' : ''} onClick={() => setMode('update')}>Cập nhật</button>
                <button disabled={busy} className={mode === 'browse' ? 'on' : ''} onClick={() => setMode('browse')}>Phòng trống</button>
                <button disabled={busy} className={mode === 'admin' ? 'on' : ''} onClick={() => setMode('admin')}>Quản lý</button>
              </div>
            </div>
          )}

          {/* Nội dung */}
          {openTab ? (
            <div className="mbody" style={openTab === 'deposits' ? undefined : { padding: 0 }}>
              <Suspense fallback={<div style={{ padding: "14px 16px" }}><LoadingState label="mục quản lý" variant="list" rows={4} /></div>}>
                {openTab === 'deposits' ? <SaleDepositInbox key={inboxKey} /> : renderTab(openTab, setHeaderAction, setBusy, setSaleInfoDirty)}
              </Suspense>
            </div>
          ) : mode === 'update' ? (
            <div className="mbody">
              <Suspense fallback={<LoadingState label="bảng cập nhật phòng" variant="list" rows={5} />}>
                <SaleRoomWorkspace mobile onBusyChange={setBusy} />
              </Suspense>
            </div>
          ) : mode === 'browse' ? (
            isLoading ? (
              // Khối xám dạng thẻ phòng thay chữ "Đang tải…" (chủ chốt 02/10/2026).
              <div className="mbody"><LoadingState label="danh sách phòng" variant="list" rows={6} onRetry={() => { void refetch(); }} /></div>
            ) : isError ? (
              <div className="mbody"><div className="stub">
                <p>Chưa tải được danh sách phòng. Thử lại để xem tình trạng hiện tại.</p>
                <button onClick={() => { void refetch(); }}>Thử lại</button>
              </div></div>
            ) : (
              <div className="sp-embed">
                <PhongTrongPage buildings={buildings ?? []} />
              </div>
            )
          ) : (
            <div className="mbody">
              {/* Chỉ báo lỗi ở đây; lúc chờ thì ô số trên hàng là vạch xám. */}
              <QueryRegion label="số link chia sẻ" queries={[tokenQuery]} skeleton="none">{null}</QueryRegion>
              <QueryRegion label="số phòng khách nhờ sale" queries={[passQuery]} skeleton="none">{null}</QueryRegion>
              {owner.isError && <p role="alert" className="mb-3 text-sm">Chưa xác nhận được quyền chủ công ty.{' '}
                <button type="button" className="underline" onClick={() => void owner.refetch()}>Thử lại</button>
              </p>}
              {adminTabs.length === 0 ? (
                <div className="stub">
                  <p>
                    Bạn chỉ có quyền xem trang này — chưa được cấp quyền quản lý link chia sẻ,
                    cài đặt, hình ảnh hay sơ đồ. Liên hệ quản trị viên nếu cần thêm quyền.
                  </p>
                </div>
              ) : (
                <div className="rowlist">
                  {adminTabs.map((t) => {
                    const stat = statFor(t.key);
                    return (
                      <button key={t.key} className="sp-navrow" onClick={() => setOpenTab(t.key)}>
                        <span className="ic" style={{ background: t.accent }}>
                          <t.icon size={20} />
                        </span>
                        <span className="tx">
                          <b>{t.label}</b>
                          <span>{t.desc}</span>
                          {stat ? (
                            <span className="statpill" style={{ background: statColor(t.key), color: t.accent }}>{stat}</span>
                          ) : statLoading(t.key) ? (
                            <span className="statpill ld-appear" aria-hidden="true" style={{ background: statColor(t.key) }}>
                              <SkeletonBar className="h-3" style={{ width: '3rem' }} />
                            </span>
                          ) : null}
                        </span>
                        <ChevronRight className="chev" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function renderTab(key: Exclude<TabKey, 'deposits'>, setHeaderAction: (a: HeaderAction | null) => void, setBusy: (busy: boolean) => void, setSaleInfoDirty: (dirty: boolean) => void) {
  switch (key) {
    case 'tokens':
      return <MobileShareTokens onHeaderAction={setHeaderAction} />;
    case 'settings':
      return <MobileDisplaySettings onHeaderAction={setHeaderAction} onBusyChange={setBusy} />;
    case 'images':
      return <MobileSaleInfo onBusyChange={setBusy} onDirtyChange={setSaleInfoDirty} />;
    case 'pass':
      return <MobilePassListings onHeaderAction={setHeaderAction} />;
    case 'analytics':
      return <MobileAnalytics />;
    case 'floorplan':
      return (
        <div className="stub">
          <span className="stub-ic"><Monitor /></span>
          <p>
            Trình chỉnh sửa <b>Sơ đồ tòa nhà</b> dùng thao tác kéo–thả, phù hợp màn hình lớn.
            Vui lòng mở trên máy tính để chỉnh sửa sơ đồ.
          </p>
        </div>
      );
    default:
      return null;
  }
}
