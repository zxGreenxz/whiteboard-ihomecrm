import { QueryRegion } from "@/components/errors/QueryRegion";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ProfitHubSlot } from "@/pages/reports/finance/ProfitHubShell";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Pencil, Trash2, KeyRound, AlertTriangle } from "lucide-react";
import { useOrganization } from "@/contexts/OrganizationContext";
import { currentMonthVN } from "@/lib/collect";
import { canUse } from "@/lib/permissionCheck";
import { formatCurrency } from "@/lib/utils";
import { useHousePool } from "@/hooks/profit-ledger/useHousePool";
import { useBuildings } from "@/hooks/useBuildings";
import { useLandlordIhomeProfit } from "@/hooks/useLandlordSettlement";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useAdminUsers } from "@/hooks/useAdminUsers";
import {
  useShareholders,
  useBuildingShareholders,
  useDeleteShareholder,
  type Shareholder,
} from "@/hooks/useShareholders";
import {
  useProfitManagers,
  useManagerSalaries,
  useDeleteProfitManager,
  type ManagerSalaryRule,
  type ProfitManager,
} from "@/hooks/useProfitManagers";
import ShareholderForm from "./ShareholderForm";
import ProfitManagerForm from "./ProfitManagerForm";
import { shareConfigSummary } from "./shareConfigSummary";
import { periodToLabel } from "./shareholderUtils";

const rateFormat = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const percent = (value: number) => `${rateFormat.format(value)}%`;

export default function ShareConfigTab() {
  const { selectedOrganizationId, organization, isError: orgError } = useOrganization();
  const { data: permissions, isError } = useMyPermissions();
  if (!selectedOrganizationId) return <div className="ph-empty">Chọn công ty để xem tỷ lệ cổ đông.</div>;
  const canManage = (id?: string) => canUse(permissions, "shareholder_profit", "manage_shareholders", id);
  if (orgError || isError || !canManage()) return null;
  return (
    <CompanyShareConfig
      key={selectedOrganizationId}
      organizationId={selectedOrganizationId}
      companyName={organization?.id === selectedOrganizationId ? organization.name : undefined}
      canReadPool={organization?.id === selectedOrganizationId && organization.memberType === "OWNER"
        && canUse(permissions, "shareholder_profit", "distribute")}
      canManage={canManage}
    />
  );
}

function CompanyShareConfig({ organizationId, companyName, canManage, canReadPool }: {
  organizationId: string;
  companyName?: string;
  canReadPool: boolean;
  canManage: (buildingId: string) => boolean;
}) {
  const shareholdersQuery = useShareholders();
  const buildingsQuery = useBuildings();
  const sharesQuery = useBuildingShareholders();
  const usersQuery = useAdminUsers();
  const { data: users = [] } = usersQuery;
  const deleteSh = useDeleteShareholder();

  const managersQuery = useProfitManagers();
  const salaryRulesQuery = useManagerSalaries();
  const deleteMgr = useDeleteProfitManager();
  const period = `${currentMonthVN()}-01`;
  const landlordQuery = useLandlordIhomeProfit(period, period);
  const modelReady = !landlordQuery.isError && !landlordQuery.isFetching && !landlordQuery.isPlaceholderData;
  const operatedIds = modelReady && landlordQuery.data
    ? new Set(landlordQuery.data.filter(row => row.period_month === period).map(row => row.building_id))
    : undefined;
  const poolQuery = useHousePool(canReadPool ? organizationId : "", canReadPool ? 10000 : 0);
  const poolRules = canReadPool && !poolQuery.isError && !poolQuery.isFetching && !poolQuery.isPlaceholderData
    ? poolQuery.data?.rules : undefined;
  const config = shareConfigSummary({
    organizationId, operatedIds, period, poolRules,
    buildings: (buildingsQuery.data ?? []).filter(b => canManage(b.id)),
    shareholders: shareholdersQuery.data ?? [],
    shares: sharesQuery.data ?? [],
    managers: managersQuery.data ?? [],
    rules: salaryRulesQuery.data ?? [],
  });
  const { shareholders, managers, sharesByShareholder, rulesByManager } = config;

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Shareholder | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const [mgrFormOpen, setMgrFormOpen] = useState(false);
  const [editingMgr, setEditingMgr] = useState<ProfitManager | null>(null);
  const [deleteMgrId, setDeleteMgrId] = useState<string | null>(null);

  const buildingName = (id: string) =>
    `${config.buildingNames.get(id) ?? "—"}${operatedIds?.has(id) ? " · Vận hành hộ" : ""}`;
  const userEmail = (uid: string | null) =>
    uid ? users.find((u) => u.id === uid)?.email ?? users.find((u) => u.id === uid)?.full_name ?? "—" : null;

  // Mô tả gọn 1 quy tắc lương: hình thức + cơ sở + giá trị + số nhà.
  const ruleLabel = (r: ManagerSalaryRule): string => {
    const basis = r.basis === "PER_BUILDING" ? "mỗi nhà" : "tổng nhóm";
    const value = r.form === "FIXED" ? formatCurrency(r.amount) : `${percent(r.percent)} LN`;
    return `${value} · ${basis} · ${r.building_ids.length} nhà`;
  };

  const linkedShareholders = shareholders.filter((s) => s.auth_user_id).length;

  return (
    <QueryRegion label="lợi nhuận và cấu hình phân bổ" queries={[shareholdersQuery, buildingsQuery, sharesQuery, usersQuery, managersQuery, salaryRulesQuery]} skeleton="table" rows={6}>
    <>
      <ProfitHubSlot name="kpis">
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Cổ đông</div>
          <div className="ph-kpi__value">{shareholders.length}</div>
          <div className="ph-kpi__sub">{linkedShareholders} đã gán user đăng nhập</div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Quản lý điều hành</div>
          <div className="ph-kpi__value">{managers.length}</div>
          <div className="ph-kpi__sub">{config.activeRuleCount} quy tắc lương đang áp dụng</div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Tòa nhà</div>
          <div className="ph-kpi__value">{config.rows.length}</div>
          <div className="ph-kpi__sub">
            {operatedIds ? `${config.eligible} chia cổ đông · ${config.rows.length - config.eligible} vận hành hộ` : "Chưa rõ mô hình vận hành"}
          </div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Tỷ lệ gán đủ 100%</div>
          <div className={`ph-kpi__value ${config.over || config.invalid ? "ph-kpi__value--peach" : "ph-kpi__value--mint"}`}>
            {config.eligible && poolRules ? `${config.full}/${config.eligible} tòa` : "—"}
          </div>
          {config.eligible && !poolRules ? (
            <div className="ph-kpi__sub">Chưa đối chiếu phần góp theo nhà</div>
          ) : config.eligible ? (
            <div className={`ph-kpi__sub ${config.over ? "ph-kpi__sub--peach" : ""}`}>
              {config.under} tòa giữ lại · {config.over} tòa vượt 100%
              {config.invalid > 0 && ` · ${config.invalid} tòa sai tỷ lệ góp`}
            </div>
          ) : (
            <div className="ph-kpi__sub">{operatedIds ? "Không có tòa chia cổ đông" : "Chưa thể đối chiếu"}</div>
          )}
        </div>
      </ProfitHubSlot>

      <div className="ph-stack">
      <div className="ph-card">
        <div className="ph-card__head">
          <div>
            <div className="ph-card__title">
              Tổng tỷ lệ theo tòa · {periodToLabel(period)}{companyName && ` · ${companyName}`}
            </div>
            <p className="ph-card__note">
              Chỉ cộng tỷ lệ của cổ đông còn hiệu lực. Sau khi trừ lương điều hành, công ty giữ lại phần chưa chia.
              Ở nhà có quy tắc gom, tỷ lệ đã gán gồm cả phần góp theo nhà. Phần chênh dù chỉ 1% vẫn giữ lại, không chuyển vào quỹ chung.
            </p>
          </div>
          {landlordQuery.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              Chưa tải được mô hình vận hành nên chưa thể đối chiếu tỷ lệ và nhóm lương.
              <Button type="button" variant="outline" size="sm" onClick={() => void landlordQuery.refetch()}>Tải lại</Button>
            </div>
          ) : !operatedIds && <p role="status" className="ph-card__note">Đang kiểm tra mô hình vận hành…</p>}
          {!canReadPool ? (
            <p className="ph-card__note">Chỉ chủ công ty có quyền phân phối mới đối chiếu được quy tắc góp theo nhà.</p>
          ) : poolQuery.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              Chưa tải được quy tắc góp theo nhà.
              <Button type="button" variant="outline" size="sm" onClick={() => void poolQuery.refetch()}>Tải lại</Button>
            </div>
          ) : !poolRules ? <p role="status" className="ph-card__note">Đang kiểm tra phần góp theo nhà…</p>
            : config.rows.some(row => row.pool) && (
              <p className="ph-card__note">Bảng đối chiếu tỷ lệ góp. Bước xem trước khi chốt sẽ kiểm tra đúng hai người góp.</p>
            )}
          {config.invalid > 0 && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {config.invalid} tòa chưa khớp quy tắc góp theo nhà. Kiểm tra tỷ lệ từng cổ đông và phần giữ lại trước khi chốt.
            </p>
          )}
          {config.over > 0 && (
            <p role="alert" className="flex items-center gap-2 text-sm font-semibold text-destructive">
              <AlertTriangle className="h-4 w-4" />
              {config.over} tòa vượt 100%. Giảm tỷ lệ ở các tòa này trước khi chốt lợi nhuận.
            </p>
          )}
        </div>
        <BuildingShareTable rows={config.rows} poolReady={!!poolRules} />
      </div>

      <div className="ph-card">
        <div className="ph-card__head">
          <div className="ph-card__title">Cổ đông &amp; tỷ lệ theo tòa</div>
          <div className="ph-card__push">
            <Button className="ph-btn-primary" onClick={() => { setEditing(null); setFormOpen(true); }}>
              ＋ Thêm cổ đông
            </Button>
          </div>
        </div>
        {shareholders.length === 0 ? (
          <div className="ph-empty">Chưa có cổ đông nào. Bấm "Thêm cổ đông" để gán user + chọn tòa.</div>
        ) : (
          <div className="ph-grid-2" style={{ padding: "0 18px 18px", gap: 12 }}>
            {shareholders.map((s) => {
              const rows = sharesByShareholder.get(s.id) ?? [];
              return (
                <div key={s.id} className="ph-person">
                  <div className="ph-person__top">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="ph-person__name">{s.name}</div>
                      {!s.is_active && <div className="ph-rule__meta">Ngừng áp dụng · Không tính vào tổng tỷ lệ</div>}
                      {s.auth_user_id ? (
                        <div className="ph-person__meta ph-person__meta--ok">
                          <KeyRound className="h-3 w-3" /> {userEmail(s.auth_user_id)}
                        </div>
                      ) : (
                        <div className="ph-person__meta ph-person__meta--warn">
                          <AlertTriangle className="h-3 w-3" /> Chưa gán user — cổ đông không đăng nhập được
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <Button
                        className="ph-iconbtn"
                        aria-label={`Sửa ${s.name}`}
                        onClick={() => { setEditing(s); setFormOpen(true); }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        className="ph-iconbtn ph-iconbtn--danger"
                        aria-label={`Xoá ${s.name}`}
                        onClick={() => setDeleteId(s.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {rows.length === 0 ? (
                    <div className="ph-rule__meta" style={{ marginTop: 10 }}>Chưa gán tòa nào trong phạm vi đang xem.</div>
                  ) : (
                    <div className="ph-chipset">
                      {rows.map((r) => (
                        <span key={r.building_id} className="ph-pct">
                          {buildingName(r.building_id)} <b>{percent(r.percent)}</b>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Lương điều hành — trừ khỏi LN từng nhà trước khi chia cổ đông */}
      <div className="ph-card">
        <div className="ph-card__head">
          <div>
            <div className="ph-card__title">Lương điều hành</div>
            <div className="ph-card__note">
              Trừ khỏi lợi nhuận từng nhà <b>trước</b> khi chia cho cổ đông.
            </div>
          </div>
          <div className="ph-card__push">
            <Button className="ph-btn-primary" onClick={() => { setEditingMgr(null); setMgrFormOpen(true); }}>
              ＋ Thêm quản lý
            </Button>
          </div>
        </div>
        {managers.length === 0 ? (
          <div className="ph-empty">Chưa có quản lý điều hành nào. Bấm "Thêm quản lý" để gán user + cấu hình lương.</div>
        ) : (
          <div className="ph-grid-2" style={{ padding: "0 18px 18px", gap: 12 }}>
            {managers.map((m) => {
              const rows = rulesByManager.get(m.id) ?? [];
              return (
                <div key={m.id} className="ph-person">
                  <div className="ph-person__top">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="ph-person__name">{m.name}</div>
                      {!m.is_active && <div className="ph-rule__meta">Ngừng áp dụng</div>}
                      {m.auth_user_id ? (
                        <div className="ph-person__meta ph-person__meta--ok">
                          <KeyRound className="h-3 w-3" /> {userEmail(m.auth_user_id)}
                        </div>
                      ) : (
                        <div className="ph-person__meta ph-person__meta--warn">
                          <AlertTriangle className="h-3 w-3" /> Chưa gán user — quản lý không đăng nhập được
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <Button
                        className="ph-iconbtn"
                        aria-label={`Sửa ${m.name}`}
                        onClick={() => { setEditingMgr(m); setMgrFormOpen(true); }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        className="ph-iconbtn ph-iconbtn--danger"
                        aria-label={`Xoá ${m.name}`}
                        onClick={() => setDeleteMgrId(m.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {rows.length === 0 ? (
                    <div className="ph-rule__meta" style={{ marginTop: 10 }}>Chưa có quy tắc lương trong phạm vi đang xem.</div>
                  ) : (
                    rows.map((r) => (
                      <div key={r.id} className="ph-rule">
                        <div className="ph-rule__name">
                          {r.label || (r.form === "FIXED" ? "Tiền thực" : "Phần trăm")}
                        </div>
                        <div className="ph-rule__meta">{ruleLabel(r)}{!r.is_active && " · Ngừng áp dụng"}</div>
                        {r.mixedModels && (
                          <p role="alert" className="mt-1 text-xs font-semibold text-amber-800">
                            Nhóm lương gồm cả nhà chia cổ đông và nhà vận hành hộ. Kiểm tra lại các nhà trong nhóm trước khi chốt.
                          </p>
                        )}
                        <div className="ph-rule__tags">
                          {r.building_ids.map((bid) => (
                            <span key={bid} className="ph-rule__tag">{buildingName(bid)}</span>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      </div>

      <ShareholderForm scope={config.scope} open={formOpen} onOpenChange={(o) => { setFormOpen(o); if (!o) setEditing(null); }} shareholder={editing} />
      <ProfitManagerForm scope={config.scope} open={mgrFormOpen} onOpenChange={(o) => { setMgrFormOpen(o); if (!o) setEditingMgr(null); }} manager={editingMgr} />

      <AlertDialog open={!!deleteId} onOpenChange={(o) => { if (!o) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xoá cổ đông?</AlertDialogTitle>
            <AlertDialogDescription>
              Cổ đông sẽ bị ẩn. Dữ liệu lợi nhuận đã chốt và phiếu chi gắn cổ đông vẫn được giữ.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={(event) => { event.preventDefault(); if (deleteId) deleteSh.mutate(deleteId,{onSuccess:()=>setDeleteId(null)}); }}
              disabled={deleteSh.isPending}
            >
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteMgrId} onOpenChange={(o) => { if (!o) setDeleteMgrId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xoá quản lý điều hành?</AlertDialogTitle>
            <AlertDialogDescription>
              Quản lý sẽ bị ẩn và các quy tắc lương ngừng áp dụng cho lần chốt sau. Lương đã chốt
              và phiếu chi đã trả vẫn được giữ.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={(event) => { event.preventDefault(); if (deleteMgrId) deleteMgr.mutate(deleteMgrId,{onSuccess:()=>setDeleteMgrId(null)}); }}
              disabled={deleteMgr.isPending}
            >
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
    </QueryRegion>
  );
}

type ConfigRow = ReturnType<typeof shareConfigSummary>["rows"][number];

function closingEffect({ operated, total, pool }: ConfigRow, poolReady: boolean) {
  if (operated === undefined) return "Chưa rõ mô hình";
  if (operated) return "Vận hành hộ · Quyết toán riêng, không chia cổ đông. Cấu hình vẫn được giữ.";
  if (total > 100) return <strong className="bad">Vượt {percent(total - 100)} · Không thể chốt</strong>;
  if (!poolReady) return "Chưa đối chiếu phần góp";
  if (pool) {
    if (pool.direct === null) return <strong className="bad">Cần hai tỷ lệ {percent(pool.each)} · Không thể chốt</strong>;
    if (pool.invalid) return (
      <strong className="bad">
        {pool.difference > 0 ? "Thừa" : "Thiếu"} {percent(Math.abs(pool.difference))} sau khi tính phần giữ lại · Không thể chốt
      </strong>
    );
    return pool.retained ? `Giữ lại ${percent(pool.retained)}` : "Đủ 100%";
  }
  if (total < 100) return `Giữ lại ${percent(100 - total)}`;
  return <span className="pos">Đủ 100%</span>;
}

function BuildingShareTable({ rows, poolReady }: { rows: ConfigRow[]; poolReady: boolean }) {
  if (!rows.length) return <div className="ph-empty">Chưa có tòa nhà trong phạm vi đang xem.</div>;
  return (
    <div className="ph-tbl__scroll max-h-80">
      <table className="ph-tbl" aria-label="Tổng tỷ lệ theo tòa">
        <thead className="sticky top-0 bg-white">
          <tr>
            <th>Tòa nhà</th>
            <th>Cổ đông còn hiệu lực</th>
            <th className="num">Tổng đã gán</th>
            <th>Khi chốt tháng</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id}>
              <td className="name">{row.name}</td>
              <td>
                {row.holders.map(h => `${h.name} ${percent(h.percent)}`).join(" · ") || "Chưa gán"}
                {row.pool && (
                  <div className="ph-card__note">
                    Trực tiếp {row.pool.direct === null ? "chưa rõ" : percent(row.pool.direct)}
                    {" · "}Góp {percent(row.pool.contribution)} ({percent(row.pool.each)} × 2)
                    {" · "}Giữ lại {percent(row.pool.retained)}
                  </div>
                )}
              </td>
              <td className="num strong">{percent(row.total)}</td>
              <td>{closingEffect(row, poolReady)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
