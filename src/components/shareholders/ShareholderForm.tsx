import { QueryRegion } from "@/components/errors/QueryRegion";
import { focusFirstError } from "@/lib/formErrors";
import { FinancialAlreadyRecordedError, FinancialWorkflowError, RepeatableWriteUnknownError, workflowErrorMessage } from "@/lib/financialWorkflow";
import { validateProfitPerson, validateShareRows } from "@/lib/profitFeedback";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAdminUsers } from "@/hooks/useAdminUsers";
import { shareholderOrganizationId } from "@/lib/profitLedger/selfView";
import type { ShareFormScope } from "@/lib/profitReportScope";
import { useAreas } from "@/hooks/useAreas";
import {
  useCreateShareholder,
  useUpdateShareholder,
  useShareholders,
  useBuildingShareholders,
  useSyncShareholderBuildings,
  type BuildingShareholder,
  type Shareholder,
} from "@/hooks/useShareholders";

interface Props {
  scope: ShareFormScope;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  shareholder: Shareholder | null;
}

interface BRow {
  building_id: string;
  percent: number;
}

/** Gỡ dấu lồng bản trước (`shareholder-save`, công ty đang chọn) của đúng hồ sơ sau khi lưu xong; không ném lỗi. */
async function forgetShareholderSave(businessKey: string): Promise<void> {
  try { const { forgetLegacyPending } = await import('@/lib/legacyPendingExit'); await forgetLegacyPending({ namespace: 'shareholder-save', businessKey }); }
  catch { /* Dấu bản trước không còn chặn gì; gỡ hỏng thì lần lưu sau gỡ lại. */ }
}

export default function ShareholderForm({ open, onOpenChange, shareholder, scope }: Props) {
  const isEdit = !!shareholder;
  const usersQuery = useAdminUsers();
  const { data: users = [] } = usersQuery;
  const { buildings, organizationId } = scope;
  const areasQuery = useAreas();
  const { data: areas = [] } = areasQuery;
  const shareholdersQuery = useShareholders();
  const { data: shareholders = [] } = shareholdersQuery;
  const allSharesQuery = useBuildingShareholders();
  const { data: allShares = [] } = allSharesQuery;

  const createMut = useCreateShareholder();
  const updateMut = useUpdateShareholder();
  const syncMut = useSyncShareholderBuildings();

  const dialogRef = useRef<HTMLDivElement>(null);
  const initialized = useRef<string | null>(null);
  const openedShares = useRef<BuildingShareholder[]>([]);
  const entityKey = shareholder?.id ?? 'new';
  // Đợt 8: hồ sơ cổ đông vừa tạo ở lượt trước của chính hộp này (tỷ lệ chưa lưu xong) — lần bấm sau SỬA hồ sơ đó theo mã.
  const [createdId, setCreatedId] = useState<string | null>(null);
  // Chặn bấm đúp ngay trong lượt bấm (trạng thái đang lưu của mutation chỉ cập nhật ở lần vẽ sau).
  const saving = useRef(false);
  const [errors, setErrors] = useState<Record<string,string>>({});
  const [serverError, setServerError] = useState('');
  const [savedSteps, setSavedSteps] = useState<readonly {id:string;label:string}[]>([]);
  const [authUserId, setAuthUserId] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [rows, setRows] = useState<BRow[]>([]);

  // Đồng bộ thay cả bộ tỷ lệ. Phải kiểm cả cấu hình gốc, kể cả khi nháp đã bỏ dòng.
  const allowed = new Set(buildings.map(b => b.id));
  const targetId = shareholder?.id ?? createdId;
  const outsideScope = (shareholder && shareholderOrganizationId(shareholder) !== organizationId)
    || allShares.some(s => s.shareholder_id === targetId &&
      (shareholderOrganizationId(s) !== organizationId || !allowed.has(s.building_id)))
    || rows.some(r => r.building_id && !allowed.has(r.building_id));

  useEffect(() => {
    if (!open) { initialized.current = null; return; }
    if (allSharesQuery.isLoading || allSharesQuery.isError || initialized.current === entityKey) return;
    initialized.current = entityKey;
    setErrors({}); setServerError(''); setSavedSteps([]); setCreatedId(null);
    setAuthUserId(shareholder?.auth_user_id ?? "");
    setName(shareholder?.name ?? "");
    setNote(shareholder?.note ?? "");
    setIsActive(shareholder?.is_active ?? true);
    // Giữ nguyên bản lúc mở, kể cả khi bộ nhớ đệm được cập nhật trong lúc nhập.
    openedShares.current = shareholder
      ? allShares.filter(s => s.shareholder_id === shareholder.id).map(s => ({ ...s }))
      : [];
    setRows(openedShares.current.map(({ building_id, percent }) => ({ building_id, percent })));
  }, [open, shareholder, allShares, entityKey, allSharesQuery.isLoading, allSharesQuery.isError]);

  // Loại user đã gán cho cổ đông KHÁC (auth_user_id là UNIQUE).
  const linkedElsewhere = useMemo(() => {
    const set = new Set<string>();
    for (const s of shareholders) {
      if (s.auth_user_id && s.id !== shareholder?.id) set.add(s.auth_user_id);
    }
    return set;
  }, [shareholders, shareholder?.id]);

  const userOptions = useMemo(
    () =>
      users
        .filter((u) => !linkedElsewhere.has(u.id))
        .map((u) => ({
          value: u.id,
          label: u.full_name || u.email || u.id,
          keywords: [u.full_name ?? "", u.email ?? ""].filter(Boolean),
        })),
    [users, linkedElsewhere]
  );

  const buildingOptionsFor = (currentId: string) => {
    const chosen = new Set(rows.map((r) => r.building_id).filter((b) => b !== currentId));
    return buildings
      .filter((b) => !chosen.has(b.id))
      .map((b) => ({ value: b.id, label: b.name }));
  };

  // Khu vực → gợi ý thêm nhanh cả nhóm tòa. Đếm theo `buildings` (đã ẩn tòa ảo)
  // để số "(N toà)" khớp đúng những gì có thể thêm, bỏ qua khu rỗng.
  const areaOptions = useMemo(() => {
    return areas
      .filter(a => a.organization_id === organizationId)
      .map((a) => ({
        id: a.id,
        name: a.name,
        count: buildings.filter((b) => (b.area_ids || []).includes(a.id)).length,
      }))
      .filter((a) => a.count > 0)
      .map((a) => ({
        value: a.id,
        label: `${a.name} (${a.count} toà)`,
        keywords: a.name,
      }));
  }, [areas, buildings, organizationId]);

  // Thêm tất cả tòa của một khu (bỏ qua tòa đã có) thành các dòng tỷ lệ 0%.
  const addAreaBuildings = (areaId: string) => {
    if (!areaId) return;
    const existing = new Set(rows.map((r) => r.building_id).filter(Boolean));
    const toAdd = buildings
      .filter((b) => (b.area_ids || []).includes(areaId) && !existing.has(b.id))
      .map((b) => ({ building_id: b.id, percent: 0 }));
    if (toAdd.length === 0) {
      toast.info("Các tòa của khu này đã được thêm hết.");
      return;
    }
    setRows((p) => [...p, ...toAdd]);
  };

  const handleUserChange = (uid: string) => {
    setAuthUserId(uid);
    if (!name.trim()) {
      const u = users.find((x) => x.id === uid);
      if (u) setName(u.full_name || u.email || "");
    }
  };

  const addRow = () => setRows((p) => [...p, { building_id: "", percent: 0 }]);
  const removeRow = (i: number) => setRows((p) => p.filter((_, idx) => idx !== i));
  const setRow = (i: number, patch: Partial<BRow>) =>
    setRows((p) => p.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const busy = createMut.isPending || updateMut.isPending || syncMut.isPending;
  const saveBlocked = busy || outsideScope || allSharesQuery.isError || allSharesQuery.isFetching;
  // Đợt 8 (luật 5): bỏ dấu lồng `shareholder-save` bao hai lệnh con. Hồ sơ sửa theo mã (thêm mới tra theo tài khoản, vốn
  // duy nhất), tỷ lệ toà đặt cả bộ: bấm lại ghi lại đúng nội dung đó, nên lần chưa rõ hay dở dang KHÔNG khoá nút Lưu.
  const handleSave = async () => {
    if (saveBlocked || saving.current) return;
    const nextErrors = {...validateProfitPerson(name,authUserId),...validateShareRows(rows)};
    setErrors(nextErrors); setServerError(''); setSavedSteps([]);
    if(Object.keys(nextErrors).length) {await focusFirstError(nextErrors,{root:dialogRef.current});return;}
    const values={name:name.trim(),note:note.trim()||null,is_active:isActive,auth_user_id:authUserId};
    const legacyKey = shareholder?.id ?? `new:${authUserId}`;
    let confirmedId: string | undefined;
    saving.current = true;
    try {
      const check = { scope, expectedShares: openedShares.current };
      if (targetId) {
        await updateMut.mutateAsync({ id: targetId, values, ...check });
        confirmedId = targetId;
      } else {
        const created = await createMut.mutateAsync(values);
        if (!created?.id) throw new TypeError('Unconfirmed shareholder profile');
        confirmedId = created.id;
        setCreatedId(created.id);
      }
      await syncMut.mutateAsync({ shareholder_id: confirmedId, rows, ...check });
    } catch(error) {
      const failure=confirmedId?new FinancialWorkflowError(error instanceof RepeatableWriteUnknownError
        ?`Đã lưu hồ sơ cổ đông (mã ${confirmedId}) nhưng chưa xác nhận được tỷ lệ tòa nhà. Bấm Lưu lại để ghi lại đúng bộ tỷ lệ này: hồ sơ sửa theo mã, tỷ lệ đặt cả bộ nên không tạo thêm cổ đông hay dòng tỷ lệ.`
        :`Đã lưu hồ sơ cổ đông (mã ${confirmedId}) nhưng chưa lưu được tỷ lệ tòa nhà. ${workflowErrorMessage(error,'lưu tỷ lệ tòa nhà')}`,
        'failure',[{id:confirmedId,label:'Đã lưu hồ sơ cổ đông'}],error):error;
      setServerError(workflowErrorMessage(failure,'lưu cổ đông và tỷ lệ tòa nhà'));
      setSavedSteps(failure instanceof FinancialWorkflowError?failure.completed:[]);
      // Lần tạo trước đã ghi (tra theo tài khoản thấy hồ sơ): báo mã, gỡ dấu lồng bản trước của lần tạo đó (luật 4).
      if(error instanceof FinancialAlreadyRecordedError) await forgetShareholderSave(legacyKey);
      return;
    } finally {
      saving.current = false;
    }
    await forgetShareholderSave(legacyKey);
    toast.success(`Đã lưu cổ đông ${name.trim()} và tỷ lệ tại ${rows.length} tòa nhà.`);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent ref={dialogRef} className="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Sửa cổ đông" : "Thêm cổ đông"}</DialogTitle>
          <DialogDescription className="sr-only">Chỉ chọn các tòa thuộc phạm vi quản lý. Lưu sẽ thay toàn bộ tỷ lệ của cổ đông này.</DialogDescription>
        </DialogHeader>

        <QueryRegion label="cấu hình cổ đông" queries={[usersQuery, areasQuery, shareholdersQuery, allSharesQuery]} skeleton="detail" rows={6}>
        {outsideScope ? (
          <p role="alert" className="text-sm text-destructive">
            Có tỷ lệ ở tòa ngoài phạm vi quản lý. Không thể lưu vì thao tác này thay toàn bộ tỷ lệ. Hãy nhờ người có quyền trên tất cả các tòa liên quan chỉnh sửa.
          </p>
        ) : (
        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label>Tài khoản (user) <span className="text-red-500">*</span></Label>
            <SearchableSelect
              name="authUserId" aria-invalid={!!errors.authUserId} aria-describedby="profit-auth-error"
              value={authUserId}
              onValueChange={handleUserChange}
              placeholder="Chọn user để gắn cổ đông"
              options={userOptions}
            />
            {errors.authUserId && <p id="profit-auth-error" className="text-sm text-destructive">{errors.authUserId}</p>}
            <p className="text-xs text-muted-foreground">
              Cổ đông đăng nhập bằng tài khoản này để xem đúng phần của mình. Chưa có tài khoản? Tạo ở Quản trị → Người dùng.
            </p>
          </div>

          <div className="space-y-2">
            <Label>Tên hiển thị <span className="text-red-500">*</span></Label>
            <Input name="name" aria-invalid={!!errors.name} aria-describedby="profit-name-error" value={name} onChange={(e) => setName(e.target.value)} placeholder="VD: Hiệp, Hiển..." />
            {errors.name && <p id="profit-name-error" className="text-sm text-destructive">{errors.name}</p>}
          </div>

          <div className="space-y-2">
            <Label>Ghi chú</Label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <Label className="text-sm">Đang hoạt động</Label>
            <Switch checked={isActive} onCheckedChange={setIsActive} />
          </div>

          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-medium">Tòa nhà &amp; tỷ lệ (%)</Label>
              <Button type="button" variant="outline" size="sm" onClick={addRow}>
                <Plus className="h-4 w-4 mr-1" /> Thêm tòa
              </Button>
            </div>
            {areaOptions.length > 0 && (
              <SearchableSelect
                value=""
                onValueChange={addAreaBuildings}
                placeholder="+ Thêm nhanh theo khu vực…"
                searchPlaceholder="Tìm khu vực..."
                options={areaOptions}
              />
            )}
            {rows.length === 0 && (
              <p className="text-xs text-muted-foreground">Cổ đông này chưa có phần ở tòa nào. Bấm "Thêm tòa".</p>
            )}
            {rows.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <div className="flex-1">
                  <SearchableSelect
                    name={`rows.${i}.building_id`} aria-invalid={!!errors[`rows.${i}.building_id`]}
                    value={r.building_id}
                    onValueChange={(v) => setRow(i, { building_id: v })}
                    placeholder="Chọn tòa"
                    options={buildingOptionsFor(r.building_id)}
                  />
                </div>
                <div className="w-24 relative">
                  <Input
                    name={`rows.${i}.percent`} aria-invalid={!!errors[`rows.${i}.percent`]}
                    type="number"
                    min={0}
                    max={100}
                    value={r.percent || ""}
                    onChange={(e) => setRow(i, { percent: Number(e.target.value) })}
                    className="pr-6 text-right"
                    placeholder="0"
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                </div>
                <Button type="button" variant="ghost" size="icon" onClick={() => removeRow(i)}>
                  <Trash2 className="h-4 w-4 text-red-600" />
                </Button>
                {['building_id','percent'].map(field=>errors[`rows.${i}.${field}`]&&<p key={field} className="w-full text-sm text-destructive">{errors[`rows.${i}.${field}`]}</p>)}
              </div>
            ))}
          </div>
        </div>
        )}
        {serverError && <div role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{serverError}{savedSteps.map((step,i)=><p key={`${step.id}-${i}`}>{step.label}: <code>{step.id}</code></p>)}</div>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Huỷ</Button>
          <Button onClick={handleSave} disabled={saveBlocked}>
            {busy ? "Đang lưu..." : "Lưu"}
          </Button>
        </DialogFooter>
        </QueryRegion>
      </DialogContent>
    </Dialog>
  );
}
