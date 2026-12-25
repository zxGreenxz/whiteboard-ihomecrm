import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Plus, Wallet, Lock, X, Pencil, ArrowLeftRight, ReceiptText, FileText, Settings2, History } from "lucide-react";
import "@/styles/mobileApp.css";
import "@/styles/financeMobile.css";
import "@/styles/estateMobile.css";
import { useAccountsWithBalance, type AccountWithBalance } from "@/hooks/useAccounts";
import CashbookForm from "@/components/cashbooks/CashbookForm";
import CloseCashbookDialog from "@/components/cashbooks/CloseCashbookDialog";
import ReopenCashbookDialog from "@/components/cashbooks/ReopenCashbookDialog";
import CashbookReopenAction from "@/components/cashbooks/CashbookReopenAction";
import CashbookStopAction from "@/components/cashbooks/CashbookStopAction";
import CashbookClosingInbox, { closureRecordPath } from "@/components/cashbooks/CashbookClosingInbox";
import CashbookYearEndClosing from "@/components/cashbooks/CashbookYearEndClosing";
import ReceivingCashbookSettings from "@/components/cashbooks/ReceivingCashbookSettings";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  useCashbookCloseConfirmers,
  useCashbookClosingDeepLink,
  useCashbookClosings,
} from "@/hooks/useCashbookClosing";
import { useCanManageReceivingCashbooks } from "@/hooks/useCanManageReceivingCashbooks";
import { deferDialog } from "@/lib/deferDialog";

const ChuyenTienDialog = deferDialog(() => import("@/components/cashbooks/ChuyenTienDialog"));

const compact = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "tỷ";
  if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "tr";
  if (a >= 1e3) return (n / 1e3).toFixed(0) + "k";
  return n.toLocaleString("vi-VN");
};
const fmtVnd = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("vi-VN") + " đ");

/**
 * Sổ quỹ — màn hình app full-screen mobile (web-app). Dựng theo handoff Claude
 * Design (iHomeCRM Mobile.dc.html · 1e). Nối dữ liệu thật: useAccountsWithBalance.
 * "Giao dịch gần đây" nối sang Thu chi lọc theo sổ (/income-expense?account_id).
 * Tạo sổ dùng lại CashbookForm (desktop). Scope .cm-stage/.cm-app, ngoài MainLayout.
 *
 * ĐỢT 6 — nghi thức chốt sổ & bàn giao có mặt Ở ĐÂY, không chỉ trên desktop.
 * CashbooksPage rẽ nhánh bằng usePhoneViewport (≤767px) sang trang này, nên
 * nhánh `isMobile` bên trong CashbooksDesktop (useIsMobile, cùng ngưỡng 768px)
 * KHÔNG BAO GIỜ chạy trên điện thoại — hộp thư chờ ký đặt ở đó là đặt vào chỗ
 * chết. Người quản lý nộp tiền bằng điện thoại, nên thiếu cửa này là thiếu cả
 * nghi thức.
 *
 * Hộp thoại đề nghị/xác nhận dùng LẠI bản desktop (Radix Dialog portal ra
 * document.body, nằm trên .cm-stage vốn z-index 0) — cố ý không viết lại bản
 * mobile riêng: mọi chốt chặn an toàn (rào chặn, phát hiện sổ trôi, gõ "CHOT
 * SO", đối chiếu số đếm) chỉ nên tồn tại một bản.
 */
export default function CashbooksMobilePage() {
  const navigate = useNavigate();
  const accountsQuery = useAccountsWithBalance({ page: 1, pageSize: 100 });
  const {data,isLoading} = accountsQuery;
  const funds = (data?.data ?? []) as AccountWithBalance[];

  const [detail, setDetail] = useState<AccountWithBalance | null>(null);

  const [fabOpen, setFabOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [editing, setEditing] = useState<AccountWithBalance | null>(null);
  // Đợt 6 — đề nghị chốt & bàn giao (thay cho khoá/mở khoá tay).
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<AccountWithBalance | null>(null);
  const [reopenTarget, setReopenTarget] = useState<AccountWithBalance | null>(null);
  // Sổ nhận tiền (đợt 1 sửa phiếu) — chỉ chủ công ty / super admin thấy lối vào.
  // Trang này là nhánh điện thoại của CashbooksPage, nên thiếu lối vào ở đây là
  // chủ dùng điện thoại không tới được màn cài (cùng bẫy hộp thư chốt sổ đợt 6).
  const { allowed: canManageReceiving } = useCanManageReceivingCashbooks();
  const [receivingOpen, setReceivingOpen] = useState(false);

  // ── PA4 deep-link từ thông báo ────────────────────────────────────
  // `?close=<id>` (E6a) và `?confirm=<id>` (E6b). BẮT BUỘC nối ở CẢ trang này:
  // CashbooksPage rẽ nhánh bằng usePhoneViewport nên nối một bên desktop là
  // điện thoại bấm thông báo xong nằm im — mà người nộp tiền dùng điện thoại.
  // `funds` đã tải 100 dòng nên tra tên/ngân hàng ngay tại đây là đủ.
  const [deepLinkBookId, setDeepLinkBookId] = useState<string | null>(null);
  const [confirmRequestId, setConfirmRequestId] = useState<string | null>(null);

  useCashbookClosingDeepLink({
    onClose: useCallback((id: string) => {
      setDeepLinkBookId(id);
      setCloseOpen(true);
    }, []),
    onConfirm: useCallback((id: string) => setConfirmRequestId(id), []),
  });

  const closeBookId = closeTarget?.id ?? deepLinkBookId;
  const closeBook = useMemo(
    () => closeTarget ?? funds.find((f) => f.id === deepLinkBookId) ?? null,
    [closeTarget, deepLinkBookId, funds],
  );

  const { data: confirmers } = useCashbookCloseConfirmers(closeBookId ?? null);
  const closingsQuery = useCashbookClosings();
  const {data:closingData} = closingsQuery;
  const pendingForMe = (closingData?.pending ?? []).filter((p) => p.is_mine_to_confirm).length;

  // M1 (thống nhất tài chính 04/07): tách sổ TIỀN THẬT vs sổ THEO DÕI (ảo).
  // TỔNG TỒN QUỸ chỉ cộng sổ thật — sổ bút toán (CỌC, Cấn trừ, Thối, Làm tròn)
  // không phải tiền trong két, cộng vào chỉ gây nhiễu.
  const realFunds = useMemo(() => funds.filter((f) => !f.is_virtual), [funds]);
  const virtualFunds = useMemo(() => funds.filter((f) => !!f.is_virtual), [funds]);

  const stats = useMemo(() => {
    const count = realFunds.length;
    const locked = realFunds.filter((f) => !!f.lock_date).length;
    const total = realFunds.reduce((s, f) => s + (f.current_amount || 0), 0);
    return { count, locked, total, complete:realFunds.every(f => f.balance_visible && f.current_amount != null) };
  }, [realFunds]);

  const openCreate = () => {
    setEditing(null);
    setFabOpen(false);
    setFormOpen(true);
  };

  // Biên bản đã ký của ĐÚNG sổ đang mở — hiện ngay trong bottom sheet chi tiết,
  // vì trên điện thoại không có cột thao tác nào khác để treo đường link.
  const detailClosures = useMemo(
    () => (closingData?.closures ?? []).filter((c) => c.cashbook_id === detail?.id).slice(0, 3),
    [closingData, detail],
  );

  const detailCanManage = !detail?.stopped_at && !accountsQuery.isError && funds.find((f) => f.id === detail?.id)?.can_manage === true;
  const detailCanClose = !!detail && detailCanManage && !detail.lock_date;

  return (
    <div className="cm-stage">
      {/*
        Hộp thoại chốt sổ dài hơn màn hình điện thoại (3 bước, có bảng số liệu
        + cảnh báo khóa kỳ). DialogContent gốc không có max-height nên
        phần cuối — kể cả nút bấm — bị cắt khỏi viewport và người dùng KHÔNG
        cuộn tới được. Chặn ngưỡng ngay tại trang app điện thoại thay vì sửa
        DialogContent dùng chung.
      */}
      <style>{`
        @media (max-width: 767px) {
          div[role="dialog"][data-state="open"] {
            max-height: 88dvh;
            overflow-y: auto;
            width: calc(100vw - 20px);
          }
        }
      `}</style>
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button className="mback" onClick={() => navigate("/")} aria-label="Về trang chủ">
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <h1>Sổ quỹ</h1>
              <p>
                {accountsQuery.isError || accountsQuery.isLoading ? "Chưa xác nhận được số dư" : `${stats.count} sổ · ${stats.complete ? "tồn " + compact(stats.total) : "chưa đủ quyền xem tổng tồn"}`}
                {!closingsQuery.isError && pendingForMe > 0 ? ` · ${pendingForMe} chờ bạn ký` : ""}
              </p>
            </div>
          </div>

          <div className="mbody">
            {/* Đợt 6 — hộp thư chờ ký + đường ra biên bản. Tự ẩn khi rỗng. */}
            <CashbookYearEndClosing className="mb-3.5 w-full" />
            <CashbookClosingInbox variant="mobile" autoOpenRequestId={confirmRequestId} />

            {canManageReceiving && (
              <button
                type="button"
                className="cmenu-opt"
                style={{ marginBottom: 14 }}
                onClick={() => setReceivingOpen(true)}
              >
                <span className="cmenu-ic" style={{ background: "#e8f3ec", color: "#1f7a52" }}><Settings2 size={19} /></span>
                <span className="cmenu-tx">
                  <span className="cmenu-t">Sổ nhận tiền</span>
                  <span className="cmenu-s">Tiền mặt vào sổ riêng người thu · chuyển khoản / thanh toán theo toà</span>
                </span>
              </button>
            )}

            <QueryRegion label="danh sách và số dư sổ quỹ" queries={[accountsQuery]} skeleton="list" rows={4}>
            <div className="iestats">
              <div className="iestat">
                <span className="iestat-l"><Wallet />SỐ SỔ QUỸ</span>
                <span className="iestat-v">{stats.count}</span>
              </div>
              <div className="iestat">
                <span className="iestat-l"><Lock />ĐANG KHOÁ</span>
                <span className="iestat-v">{stats.locked}</span>
              </div>
              <div className="iediff pos">
                <span className="iediff-l">TỔNG TỒN QUỸ</span>
                <span className="iediff-v" style={{ color: stats.total >= 0 ? "#10b981" : "#ef4444" }}>
                  {stats.complete ? compact(stats.total) : "—"}
                  <small>{stats.complete ? "₫" : "Chưa đủ dữ liệu để tính tổng"}</small>
                </span>
              </div>
            </div>

            <div className="msub">
              <span className="msub-t">Sổ tiền thật</span>
              <span className="msub-n">{stats.count}</span>
            </div>

            {isLoading ? (
              <LoadingState label="sổ quỹ" variant="list" />
            ) : funds.length === 0 ? (
              <div className="stub"><p>Chưa có sổ quỹ nào. Tạo sổ mới qua nút (+).</p></div>
            ) : (
              <div className="rowlist">
                {realFunds.map((f) => {
                  const locked = !!f.lock_date;
                  const neg = (f.current_amount || 0) < 0;
                  return (
                    <div className={"fund" + (locked ? " locked" : "")} key={f.id} onClick={() => setDetail(f)}>
                      <div className="fund-top">
                        <div className="fund-l">
                          <span className="fund-ic"><Wallet /></span>
                          <div style={{ minWidth: 0 }}>
                            <div className="fund-nm">
                              <b>{f.name}</b>
                              {f.stopped_at && <span className="fund-lock">Đã ngưng</span>}
                              {locked && (
                                <span className="fund-lock"><Lock />Khoá</span>
                              )}
                            </div>
                            <div className="fund-sub">{[f.code, f.owner_name].filter(Boolean).join(" · ")}</div>
                          </div>
                        </div>
                        <div className="fund-r">
                          <div className="cap">Tồn quỹ</div>
                          <div className={"fund-bal " + (neg ? "neg" : "pos")}>{fmtVnd(f.current_amount)}</div>
                        </div>
                      </div>
                      <div className="fund-foot">
                        <span>Đầu kỳ: <span className="v">{fmtVnd(f.initial_amount)}</span></span>
                        <span>{f.owner_name || ""}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Sổ theo dõi (ảo) — chỉ chứa bút toán, không phải tiền trong két,
                KHÔNG cộng vào Tổng tồn quỹ. */}
            {!isLoading && virtualFunds.length > 0 && (
              <>
                <div className="msub" style={{ marginTop: 14 }}>
                  <span className="msub-t">Sổ theo dõi (bút toán — không phải tiền thật)</span>
                  <span className="msub-n">{virtualFunds.length}</span>
                </div>
                <div className="rowlist" style={{ opacity: 0.75 }}>
                  {virtualFunds.map((f) => {
                    const locked = !!f.lock_date;
                    return (
                      <div className={"fund" + (locked ? " locked" : "")} key={f.id} onClick={() => setDetail(f)}>
                        <div className="fund-top">
                          <div className="fund-l">
                            <span className="fund-ic"><Wallet /></span>
                            <div style={{ minWidth: 0 }}>
                              <div className="fund-nm">
                                <b>{f.name}</b>
                                <span className="fund-lock">Sổ ảo</span>
                                {locked && (
                                  <span className="fund-lock"><Lock />Khoá</span>
                                )}
                              </div>
                              <div className="fund-sub">{[f.code, f.owner_name].filter(Boolean).join(" · ")}</div>
                            </div>
                          </div>
                          <div className="fund-r">
                            <div className="cap">Số dư bút toán</div>
                            <div className="fund-bal" style={{ color: "#64748b" }}>{fmtVnd(f.current_amount)}</div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            </QueryRegion>
          </div>

          <button className={"fab" + (fabOpen ? " open" : "")} onClick={() => setFabOpen((o) => !o)} aria-label="Tạo mới">
            <Plus />
          </button>

          {/* Chi tiết sổ quỹ — bottom sheet */}
          {detail && (
            <div className="sheet-ov" onClick={() => setDetail(null)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-grab" />
                <div className="vd-hd">
                  <div className="vd-hd-t">SỔ QUỸ · {detail.code}</div>
                  <button className="sheet-x" onClick={() => setDetail(null)} aria-label="Đóng">
                    <X size={18} />
                  </button>
                </div>

                <div className="cdh" style={{ marginTop: 14 }}>
                  <div className="cdh-av"><Wallet /></div>
                  <div className="cdh-body">
                    <div className="cdh-name">{detail.name}</div>
                    <div className="cdh-sub">
                      {detail.stopped_at && <span className="fund-lock">Đã ngưng</span>}
                      {detail.lock_date && <span className="fund-lock"><Lock />Đang khoá</span>}
                      <span className="cdh-phone">Phụ trách: {detail.owner_name || "—"}</span>
                    </div>
                  </div>
                </div>

                <div className="vd-table">
                  <div className="vd-row"><div className="vd-row-l">Tồn quỹ</div><div className="vd-row-v"><b>{fmtVnd(detail.current_amount)}</b></div></div>
                  <div className="vd-row"><div className="vd-row-l">Số dư đầu kỳ</div><div className="vd-row-v">{fmtVnd(detail.initial_amount)}</div></div>
                  <div className="vd-row"><div className="vd-row-l">Mã sổ</div><div className="vd-row-v">{detail.code}</div></div>
                  {detail.lock_date && (
                    <div className="vd-row"><div className="vd-row-l">Đã chốt tới</div><div className="vd-row-v">{detail.lock_date}</div></div>
                  )}
                  {detail.is_default && (
                    <div className="vd-row"><div className="vd-row-l">Mặc định</div><div className="vd-row-v">Sổ quỹ mặc định</div></div>
                  )}
                </div>

                {/* Biên bản đã ký của sổ này — cửa vào trang in được. */}
                {detailClosures.length > 0 && (
                  <div className="vd-table" style={{ marginTop: 10 }}>
                    {detailClosures.map((c) => (
                      <div className="vd-row" key={c.closure_id}>
                        <div className="vd-row-l">Biên bản #{c.closure_id} · {c.closed_through}</div>
                        <div className="vd-row-v">
                          <button
                            type="button"
                            style={{
                              background: "none", border: 0, padding: 0,
                              color: "#2563eb", fontWeight: 600, textDecoration: "underline",
                            }}
                            onClick={() => navigate(closureRecordPath(c.closure_id))}
                          >
                            Xem biên bản
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="sheet-acts">
                  <button className="ghost" onClick={() => navigate(`/income-expense?account_id=${detail.id}`)}>
                    <ReceiptText />
                    Xem thu chi
                  </button>
                  {!detail.stopped_at && (
                    <button
                      className="primary"
                      onClick={() => {
                        setEditing(detail);
                        setDetail(null);
                        setFormOpen(true);
                      }}
                    >
                      <Pencil />
                      Sửa sổ
                    </button>
                  )}
                </div>

                <div className="sheet-acts" style={{ marginTop: 8 }}>
                  <button className="ghost" onClick={() => { setReopenTarget(detail); setDetail(null); }}>
                    <History />Lịch sử mở khóa
                  </button>
                </div>
                <CashbookReopenAction cashbookId={detail.id} locked={!!detail.lock_date && !detail.stopped_at}
                  onClick={() => { setReopenTarget(detail); setDetail(null); }} />
                <CashbookStopAction book={detail} onDone={() => setDetail(null)} />

                {/* Chốt sổ đứng riêng một hàng, dưới các thao tác thường ngày. */}
                {detailCanClose && (
                  <div className="sheet-acts" style={{ marginTop: 8 }}>
                    <button
                      className="primary"
                      style={{ background: "#b91c1c", width: "100%" }}
                      onClick={() => {
                        setDeepLinkBookId(null);
                        setCloseTarget(detail);
                        setDetail(null);
                        setCloseOpen(true);
                      }}
                    >
                      <Lock />
                      Chốt sổ &amp; bàn giao quỹ
                    </button>
                  </div>
                )}
                {!!detail.lock_date && !detail.stopped_at && (
                  <p style={{ margin: "10px 2px 0", fontSize: 12, color: "#8d8678", display: "flex", gap: 6 }}>
                    <FileText size={14} />
                    Sổ đã chốt tới {detail.lock_date}. Chỉ chủ tổ chức được mở khóa và phải ghi lý do.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* FAB menu — bottom sheet */}
          {fabOpen && (
            <div className="sheet-ov" onClick={() => setFabOpen(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-grab" />
                <div className="cmenu-hd">
                  <span className="cmenu-hd-t">Tạo mới</span>
                  <button className="sheet-x" style={{ marginLeft: "auto" }} onClick={() => setFabOpen(false)} aria-label="Đóng">
                    <X size={18} />
                  </button>
                </div>
                <div className="cmenu">
                  <button className="cmenu-opt" onClick={openCreate}>
                    <span className="cmenu-ic" style={{ background: "#e8f3ec", color: "#1f7a52" }}><Wallet size={19} /></span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Sổ quỹ mới</span>
                      <span className="cmenu-s">Thêm tài khoản / quỹ tiền mặt</span>
                    </span>
                  </button>
                  <button className="cmenu-opt" onClick={() => { setFabOpen(false); setTransferOpen(true); }}>
                    <span className="cmenu-ic" style={{ background: "#e7eefc", color: "#2563eb" }}><ArrowLeftRight size={19} /></span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Chuyển tiền</span>
                      <span className="cmenu-s">Từ sổ này sang sổ khác</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setFabOpen(false);
                      navigate("/income-expense");
                    }}
                  >
                    <span className="cmenu-ic" style={{ background: "#e7eefc", color: "#2563eb" }}><ReceiptText size={19} /></span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Ghi thu / chi nhanh</span>
                      <span className="cmenu-s">Tạo phiếu ghi vào sổ quỹ</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <ReopenCashbookDialog
        open={!!reopenTarget}
        onOpenChange={(open) => { if (!open) setReopenTarget(null); }}
        cashbookId={reopenTarget?.id ?? null}
        cashbookName={reopenTarget?.name}
      />

      {/* Thêm / sửa sổ quỹ — dùng lại dialog desktop */}
      <ChuyenTienDialog open={transferOpen} onOpenChange={setTransferOpen} />
      <CashbookForm
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o) setEditing(null);
        }}
        account={editing}
      />

      {/* Đợt 6 — đề nghị chốt & bàn giao, dùng lại dialog desktop */}
      <CloseCashbookDialog
        open={closeOpen}
        onOpenChange={(o) => {
          setCloseOpen(o);
          if (!o) {
            setCloseTarget(null);
            setDeepLinkBookId(null);
          }
        }}
        cashbookId={closeBookId ?? null}
        cashbookName={closeBook?.name ?? null}
        bankName={closeBook?.bank_name ?? null}
        candidates={confirmers ?? []}
      />

      {/* Sổ nhận tiền — dùng lại màn desktop trong hộp thoại (khuôn <style> đầu
          trang đã chặn chiều cao + cho cuộn trên điện thoại). */}
      {canManageReceiving && (
        <Dialog open={receivingOpen} onOpenChange={setReceivingOpen}>
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>Sổ nhận tiền</DialogTitle>
              <DialogDescription>Hình thức thu nào vào sổ nào — chỉ chủ công ty cài được.</DialogDescription>
            </DialogHeader>
            <ReceivingCashbookSettings />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
