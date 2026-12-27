import { useOrganization } from '@/contexts/OrganizationContext';
import { FinancialWorkflowError, workflowErrorMessage } from "@/lib/financialWorkflow";
import { payloadFingerprint } from '@/lib/financialPending';
import { hasUnconfirmedResponse } from '@/lib/operationOutcome';
import { focusFirstError } from "@/lib/formErrors";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState } from "@/components/loading/LoadingState";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { DateInput } from "@/components/ui/date-input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCreateAccount,
  useUpdateAccount,
  type AccountFormValues,
  type AccountWithBalance,
} from "@/hooks/useAccounts";
import { Checkbox } from "@/components/ui/checkbox";
import { useIsMobile } from "@/hooks/use-mobile";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { useStaffUsers } from "@/hooks/useStaffUsers";
import { useBuildings } from "@/hooks/useBuildings";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useFinanceV2Routes, isCanonicalAccess } from "@/lib/financeV2Route";
import { todayISO } from '@/lib/collect';

const NO_BUILDING = "__none__";

// =============================================================================
// Finance V2 — phân quyền sổ quỹ CUSTODIAN/KNOWER (route-aware, plan §12).
//
// CHỈ hoạt động khi route `access` của org sổ quỹ là CANONICAL
// (isCanonicalAccess). Khi đó section "Người được phép sử dụng" legacy được
// thay bằng 2 list "Người giữ sổ (CUSTODIAN)" / "Người biết sổ (KNOWER)",
// đọc qua get_cashbook_access_admin_v2 và ghi qua set_cashbook_access_v2
// (CAS revision + idempotency key). KHÔNG có fallback DML legacy — RPC lỗi
// = fail hiển thị lỗi. Org chưa CANONICAL: UI legacy giữ NGUYÊN.
// =============================================================================

export interface CashbookAccessMemberV2 {
  membership_id: string;
  user_id: string;
}

export interface CashbookAccessAdminV2 {
  cashbook_id: string;
  cashbook_name: string | null;
  revision: number;
  custodians: CashbookAccessMemberV2[];
  knowers: CashbookAccessMemberV2[];
  eligible_memberships: CashbookAccessMemberV2[];
}

// RPC v2 chưa có trong generated types cho tới lần regen sau forward-apply.
type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
const rpcV2 = (fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult> =>
  (supabase.rpc as unknown as (f: string, a?: Record<string, unknown>) => PromiseLike<RpcResult>)(fn, args);

/** organization_id của sổ quỹ — view accounts_with_balance KHÔNG có cột này
 *  nên khi record truyền vào thiếu, đọc trực tiếp từ bảng accounts (read-only). */
export function useCashbookOrgId(
  cashbookId: string | null | undefined,
  knownOrgId?: string | null
) {
  return useQuery({
    queryKey: ["cashbook-org-id", cashbookId],
    enabled: !!cashbookId && !knownOrgId,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await (supabase
        .from("accounts" as any)
        .select("organization_id") as any)
        .eq("id", cashbookId)
        .maybeSingle();
      if (error) throw error;
      return (data as { organization_id?: string | null } | null)?.organization_id ?? null;
    },
  });
}

/** GET phân quyền sổ (admin view). Cần quyền cashbooks.share — lỗi hiển thị,
 *  KHÔNG fallback đọc account_shared_users. */
export function useCashbookAccessAdminV2(
  cashbookId: string | null | undefined,
  enabled: boolean
) {
  return useQuery({
    queryKey: ["cashbook-access-admin-v2", cashbookId],
    enabled: enabled && !!cashbookId,
    retry: false,
    queryFn: async (): Promise<CashbookAccessAdminV2> => {
      const { data, error } = await rpcV2("get_cashbook_access_admin_v2", {
        p_cashbook_id: cashbookId,
      });
      if (error) throw error;
      const value = data as Partial<CashbookAccessAdminV2> | null;
      if (!value || value.cashbook_id !== cashbookId || !Number.isInteger(value.revision) || !Array.isArray(value.custodians) || !Array.isArray(value.knowers) || !Array.isArray(value.eligible_memberships)) throw new Error('Invalid cashbook access response');
      return value as CashbookAccessAdminV2;
    },
  });
}

/** Tên của user (full_name ▸ email), một query profiles .in('id', …). Hồ sơ không đọc được hoặc chưa có tên thì vắng mặt trong kết quả. */
export function useProfileLabels(userIds: string[]) {
  const sorted = Array.from(new Set(userIds)).sort();
  return useQuery({
    queryKey: ["profile-labels", sorted.join(",")],
    enabled: sorted.length > 0,
    staleTime: 60_000,
    queryFn: async (): Promise<Map<string, string>> => {
      const { data, error } = await (supabase
        .from("profiles")
        .select("id, full_name, email" as any) as any)
        .in("id", sorted);
      if (error) throw error;
      const map = new Map<string, string>();
      for (const p of ((data as { id: string; full_name?: string | null; email?: string | null }[]) ?? [])) {
        const ten = p.full_name || p.email;
        if (ten) map.set(p.id, ten);
      }
      return map;
    },
  });
}

/**
 * Mã yêu cầu ỔN ĐỊNH của một lần đặt phân quyền sổ (đợt 6), suy từ đúng phần set_cashbook_access_v2 băm: sổ, tập người giữ,
 * tập người biết (đã sắp xếp) và phiên bản mong đợi. Hàm máy chủ (production 25/11/2026) khoá sổ FOR UPDATE rồi mới tra mã:
 * bấm lại cùng lựa chọn sau một lần chưa rõ kết quả nhận lại đúng kết quả cũ; lựa chọn khác là mã khác và đi qua phép so
 * phiên bản. Không cần dấu chờ đối chiếu: đây là phân quyền ghi lặp lại được, không phải khoản tiền.
 */
function cashbookAccessRequestKey(args: { cashbookId: string; custodians: readonly string[]; knowers: readonly string[]; expectedRevision: number }): string {
  return `cashbook-access:${args.cashbookId}:${args.expectedRevision}:${payloadFingerprint([[...args.custodians].sort(), [...args.knowers].sort()])}`;
}

/** Checkbox group chọn membership cho 1 vai trò (CUSTODIAN/KNOWER). */
function MembershipChecklist({
  title,
  hint,
  eligible,
  selected,
  onToggle,
  lockedId,
  labels,
}: {
  title: string;
  hint: string;
  eligible: CashbookAccessMemberV2[];
  selected: string[];
  onToggle: (membershipId: string, on: boolean) => void;
  /** Membership của chính actor — server cấm tự đổi vai trò của mình (§2.5). */
  lockedId: string | null;
  labels: Map<string, string> | undefined;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-sm font-medium">{title}</div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {eligible.length === 0 ? (
        <p className="text-xs text-muted-foreground italic px-1">
          Không có thành viên nào trong tổ chức.
        </p>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto border rounded-md p-2">
          {eligible.map((m) => {
            const checked = selected.includes(m.membership_id);
            const locked = lockedId === m.membership_id;
            return (
              <label
                key={m.membership_id}
                className={
                  "flex items-start gap-2 text-sm " +
                  (locked ? "opacity-60 cursor-not-allowed" : "cursor-pointer")
                }
                title={
                  locked
                    ? "Không thể tự đổi vai trò của chính mình qua form này"
                    : undefined
                }
              >
                <Checkbox
                  checked={checked}
                  disabled={locked}
                  onCheckedChange={(v) => onToggle(m.membership_id, v === true)}
                  className="mt-0.5"
                />
                <span className="leading-tight">
                  {labels?.get(m.user_id) ?? m.user_id.slice(0, 8)}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

const schema = z.object({
  name: z.string().trim().min(1, "Nhập tên sổ quỹ.").max(120, "Tên sổ quỹ không quá 120 ký tự."),
  initial_amount: z.coerce.number().min(0, "Số dư đầu kỳ không âm"),
  initial_date: z.string().min(1, "Chọn ngày bắt đầu ghi nhận số dư."),
  description: z.string().nullable().optional(),
  quick_default_building_id: z.string().nullable().optional(),
  user_id: z.string().min(1, "Chọn người phụ trách sổ quỹ."),
});

type FormValues = z.infer<typeof schema>;

interface CashbookFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: AccountWithBalance | null; // null = thêm
}

// Trước đây file này tự định nghĩa một hàm TÊN Y HỆT `todayISO` nhưng ruột dùng
// toISOString() — tức ngày UTC. Nó che mất helper đúng cùng tên ở @/lib/collect,
// nên người đọc thấy `todayISO()` sẽ yên tâm rằng đã xử lý múi giờ, trong khi
// thực tế ngày mở sổ quỹ (mốc của số dư đầu kỳ) lệch về hôm trước suốt 00:00–07:00
// giờ VN. Đây là kiểu nguy hiểm nhất: không phải thiếu helper, mà là có một bản
// giả cùng tên. Nay import bản thật.

interface CashbookBlockedDraft {
  values: FormValues;
  custodianIds: string[];
  knowerIds: string[];
  accessSnapshot: CashbookAccessAdminV2 | null;
  failure: unknown;
}

/** Keep unresolved drafts by cashbook identity while the page stays mounted. */
const CashbookForm = (props: CashbookFormProps) => {
  const [blockedDrafts, setBlockedDrafts] = useState<Record<string, CashbookBlockedDraft>>({});
  const {selectedOrganizationId}=useOrganization();
  const {data:actor}=useAuth();
  const scope = [actor?.id??'pending-actor',props.account?.organization_id??selectedOrganizationId??'pending-org',props.account?.id??'new-cashbook'].join(':');
  return <CashbookFormEditor key={scope} {...props} blockedDraft={blockedDrafts[scope]}
    onBlocked={draft => setBlockedDrafts(current => ({...current,[scope]:draft}))} />;
};

const CashbookFormEditor = ({ open, onOpenChange, account, blockedDraft, onBlocked }: CashbookFormProps & {
  blockedDraft?: CashbookBlockedDraft;
  onBlocked: (draft: CashbookBlockedDraft) => void;
}) => {
  const isEditing = !!account;
  const createMut = useCreateAccount({silent:true});
  const updateMut = useUpdateAccount({silent:true});
  const isMobile = useIsMobile();
  const { data: isAdmin } = useIsAdmin();
  const { data: currentUser } = useAuth();
  const { data: myPerms } = useMyPermissions();
  const staffQuery = useStaffUsers();
  const {data:staffUsers} = staffQuery;
  const buildingsQuery = useBuildings({ includeVirtual: true });
  const {data:buildings=[]} = buildingsQuery;

  // Người phụ trách hiện tại của form (theo dõi để loại trừ khỏi list shared).
  const ownerId = account?.user_id ?? currentUser?.id ?? "";

  // Chỉ owner của sổ hoặc admin được sửa danh sách shared, VÀ phải có quyền
  // chi tiết cashbooks.share (fallback legacy: cashbooks.edit).
  const canEditShared =
    (!!isAdmin || (!!currentUser?.id && ownerId === currentUser.id)) &&
    canUse(myPerms, "cashbooks", "share");

  // ── Finance V2 (route-aware): CUSTODIAN/KNOWER thay list shared khi org
  //    của sổ có access route CANONICAL. Sổ MỚI chưa có org/id → luôn legacy.
  const qc = useQueryClient();
  const v2Routes = useFinanceV2Routes();
  const orgFromAccount = account?.organization_id ?? null;
  const orgIdQuery = useCashbookOrgId(
    open && isEditing ? account?.id : null,
    orgFromAccount
  );
  const cashbookOrgId = orgFromAccount ?? orgIdQuery.data ?? null;
  const v2AccessMode =
    isEditing && isCanonicalAccess(v2Routes.getOrg(cashbookOrgId));

  const accessQuery = useCashbookAccessAdminV2(
    account?.id ?? null,
    open && v2AccessMode && canEditShared
  );
  const access = accessQuery.data ?? null;

  const accessLoaded = useRef<string | null>(blockedDraft ? account?.id ?? null : null);
  const accessSnapshot = useRef<CashbookAccessAdminV2 | null>(blockedDraft?.accessSnapshot ?? null);
  useEffect(() => { if (!open && !blockedRef.current) accessLoaded.current = null; }, [open]);
  const [custodianIds, setCustodianIds] = useState<string[]>(blockedDraft?.custodianIds ?? []);
  const [knowerIds, setKnowerIds] = useState<string[]>(blockedDraft?.knowerIds ?? []);
  useEffect(() => {
    if (open && access && accessLoaded.current !== account?.id) {
      accessLoaded.current = account?.id ?? null;
      accessSnapshot.current = access;
      setCustodianIds(access.custodians.map((c) => c.membership_id));
      setKnowerIds(access.knowers.map((k) => k.membership_id));
    }
  }, [open, access, account?.id]);

  const accessUserIds = access
    ? [
        ...access.eligible_memberships,
        ...access.custodians,
        ...access.knowers,
      ].map((m) => m.user_id)
    : [];
  const profileQuery = useProfileLabels(accessUserIds);
  const {data:profileLabels} = profileQuery;

  // Membership của chính actor — server cấm tự đổi vai trò mình (42501).
  const myMembershipId =
    access?.eligible_memberships.find((m) => m.user_id === currentUser?.id)
      ?.membership_id ?? null;

  const setAccessMut = useMutation({
    meta: {handlesFeedback:true},
    mutationFn: async (args: {
      cashbookId: string;
      custodians: string[];
      knowers: string[];
      expectedRevision: number;
    }) => {
      const { data, error } = await rpcV2("set_cashbook_access_v2", {
        p_cashbook_id: args.cashbookId,
        p_custodians: args.custodians,
        p_knowers: args.knowers,
        p_expected_revision: args.expectedRevision,
        p_idempotency_key: cashbookAccessRequestKey(args),
      });
      if (error) throw error;
      const receipt = data && typeof data === 'object' ? data as Record<string,unknown> : {};
      if (receipt.cashbook_id !== args.cashbookId || receipt.revision !== args.expectedRevision + 1 ||
          receipt.custodian_count !== args.custodians.length || receipt.knower_count !== args.knowers.length) {
        throw new TypeError('Unconfirmed cashbook access write');
      }
      return data;
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({
        queryKey: ["cashbook-access-admin-v2", vars.cashbookId],
      });
    },

  });

  const defaults = useMemo<FormValues>(
    () => ({
      name: account?.name ?? "",
      initial_amount: Number(account?.initial_amount ?? 0),
      initial_date: account?.initial_date?.slice(0, 10) ?? todayISO(),
      description: account?.description ?? "",
      quick_default_building_id: account?.quick_default_building_id ?? null,
      user_id: account?.user_id ?? currentUser?.id ?? "",
    }),
    [account, currentUser?.id]
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(schema) as Resolver<FormValues>,
    defaultValues: blockedDraft?.values ?? defaults,
  });

  const draftLoaded = useRef(!!blockedDraft);
  const blockedRef = useRef(!!blockedDraft);
  // Người phụ trách user_id đang chọn (sync với form để loại khỏi list shared).
  const selectedOwnerId = form.watch("user_id") || ownerId;

  useEffect(() => {
    if (open && !draftLoaded.current) {form.reset(defaults);draftLoaded.current=true;}
    if (!open && !blockedRef.current) draftLoaded.current=false;
  }, [open, defaults, form]);

  const formRoot = useRef<HTMLFormElement>(null);
  const [failure, setFailure] = useState<unknown>(blockedDraft?.failure);
  useEffect(() => {
    if (blockedDraft) form.setError('root.server', {type:'server',message:workflowErrorMessage(blockedDraft.failure, `lưu sổ quỹ ${blockedDraft.values.name}`)});
  }, [blockedDraft, form]);
  const saveSources = [v2Routes, staffQuery, buildingsQuery, ...(isEditing && !orgFromAccount ? [orgIdQuery] : []), ...(v2AccessMode && canEditShared ? [accessQuery, ...(accessUserIds.length ? [profileQuery] : [])] : [])];
  const sourceBlocked = saveSources.some(query => query.isError || query.isLoading);
  // Đợt 6: bỏ dấu ngoài bao các lệnh con. Tạo sổ (dấu `cashbook-create`) tự giữ dấu của mình; phân quyền sổ gửi mã ổn
  // định (`cashbookAccessRequestKey`). Đợt 8: sửa sổ đặt giá trị tuyệt đối nên không giữ dấu nào (chưa rõ thì báo «bấm
  // lại»). Lần chưa rõ kết quả không khoá nút Lưu: bấm lại là đối chiếu (tạo sổ gửi lại cùng mã; sửa sổ ghi lại đúng nội
  // dung; phân quyền cùng lựa chọn nhận lại kết quả cũ). Bản nháp vẫn được giữ.
  const onSubmit = async (values: FormValues) => {
    if (sourceBlocked) return;
    form.clearErrors("root.server");
    try {
    const payload: AccountFormValues = {
      name: values.name,
      initial_amount: values.initial_amount,
      initial_date: values.initial_date,
      description: values.description || null,
      quick_default_building_id: values.quick_default_building_id || null,
      // Chỉ admin mới được set/đổi người phụ trách. Non-admin gửi cũng vô hại
      // vì RLS chặn đổi user_id sang user khác (admin_all bypass cho admin).
      user_id: isAdmin ? values.user_id : undefined,
    };

    let accountId: string;
    if (isEditing && account) {
      await updateMut.mutateAsync({ id: account.id, values: payload });
      accountId = account.id;
    } else {
      const created = (await createMut.mutateAsync(payload)) as any;
      accountId = created?.id;
    }

    if (!accountId) throw new TypeError("Unconfirmed cashbook identity");

    // Phân quyền sổ chỉ còn MỘT đường: set_cashbook_access_v2 (CAS revision +
    // idempotency) ghi vào cashbook_possession_bindings. Đường legacy
    // account_shared_users đã bị gỡ 02/08/2026 — nó ghi vào bảng mà không còn
    // ai đọc, nên giữ lại chỉ tạo ra quyền ảo không có tác dụng.
    //
    // Sổ TẠO MỚI không đặt phân quyền ở đây: chưa có revision để CAS, và
    // create_cashbook_v1 đã tự cấp CUSTODIAN cho người phụ trách. Giao thêm vai
    // trò thì mở lại sổ để sửa.
    if (canEditShared && accountId && v2AccessMode && accessSnapshot.current) {
      const sameSet = (a: string[], b: string[]) =>
        a.length === b.length &&
        [...a].sort().join("|") === [...b].sort().join("|");
      const origCustodians = accessSnapshot.current.custodians.map((c) => c.membership_id);
      const origKnowers = accessSnapshot.current.knowers.map((k) => k.membership_id);
      if (
        !sameSet(custodianIds, origCustodians) ||
        !sameSet(knowerIds, origKnowers)
      ) {
        try {
          await setAccessMut.mutateAsync({
            cashbookId: accountId,
            custodians: custodianIds,
            knowers: knowerIds,
            expectedRevision: accessSnapshot.current.revision,
          });
        } catch (error) {
          if (!hasUnconfirmedResponse(error)) throw error;
          throw new FinancialWorkflowError(
            `Đã lưu thông tin sổ quỹ ${values.name}. Chưa xác nhận được phân quyền người giữ và người biết sổ; bấm Lưu lại để gửi lại đúng lựa chọn này (máy chủ không ghi hai lần).`,
            'partial', [{id:accountId,label:`Đã lưu thông tin sổ quỹ ${values.name}`}], error,
          );
        }
      }
    }

    toast.success(`Đã ${isEditing ? "lưu thay đổi" : "tạo"} sổ quỹ ${values.name}.`);
    onOpenChange(false);
    } catch (error) {
      setFailure(error);
      // Chưa rõ kết quả: giữ bản nháp (kể cả khi đóng/mở lại form) để lần bấm sau gửi lại đúng nội dung đó.
      blockedRef.current = (error instanceof FinancialWorkflowError && error.outcome !== "failure") || hasUnconfirmedResponse(error);
      if (blockedRef.current) onBlocked({
        values: {...values}, custodianIds:[...custodianIds], knowerIds:[...knowerIds], accessSnapshot:accessSnapshot.current, failure:error,
      });
      form.setError("root.server", {type:"server",message:workflowErrorMessage(error, `lưu sổ quỹ ${values.name}`)});
    }
  };

  const isPending =
    createMut.isPending ||
    updateMut.isPending ||
    setAccessMut.isPending;

  return (
    <Dialog open={open} onOpenChange={next => {if (!isPending) onOpenChange(next);}}>
      <DialogContent
        className={
          isMobile
            ? "max-w-full w-full h-[100vh] !top-0 !left-0 !translate-x-0 !translate-y-0 rounded-none p-4 overflow-y-auto"
            : "max-w-xl"
        }
      >
        <DialogHeader>
          <DialogTitle className="uppercase tracking-wide">
            {isEditing ? "Cập nhật sổ quỹ" : "Thêm sổ quỹ"}
          </DialogTitle>
          <DialogDescription>Thông tin và quyền sử dụng của sổ quỹ đang chọn.</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            ref={formRoot} noValidate onSubmit={form.handleSubmit(onSubmit, errors => { void focusFirstError(errors, {root:formRoot.current}); })}
            className="space-y-4"
          >
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Tên sổ quỹ <span className="text-red-500">*</span>
                  </FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {isAdmin && (
              <FormField
                control={form.control}
                name="user_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Người phụ trách <span className="text-red-500">*</span>
                    </FormLabel>
                    <Select
                      value={field.value || undefined}
                      onValueChange={field.onChange}
                    >
                      <FormControl>
                        <SelectTrigger ref={field.ref} name={field.name} onBlur={field.onBlur}>
                          <SelectValue placeholder="Chọn người phụ trách" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {(staffUsers ?? []).map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {u.full_name || u.email || u.id.slice(0, 8)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="initial_amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Số dư đầu kỳ</FormLabel>
                    <FormControl>
                      <CurrencyInput
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="initial_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Ngày chốt số dư đầu kỳ</FormLabel>
                    <FormControl>
                      <DateInput
                        value={field.value || ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Mô tả</FormLabel>
                  <FormControl>
                    <Textarea
                      rows={3}
                      placeholder="Ghi chú thêm về sổ quỹ (tuỳ chọn)"
                      {...field}
                      value={field.value ?? ""}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="quick_default_building_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Tòa nhà mặc định khi tạo phiếu nhanh</FormLabel>
                  <Select
                    value={field.value ?? NO_BUILDING}
                    onValueChange={(v) =>
                      field.onChange(v === NO_BUILDING ? null : v)
                    }
                  >
                    <FormControl>
                      <SelectTrigger ref={field.ref} name={field.name} onBlur={field.onBlur}>
                        <SelectValue placeholder="— Không gán —" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value={NO_BUILDING}>— Không gán —</SelectItem>
                      {buildings.map((b: any) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                          {b.code ? ` (${b.code})` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Khi tạo phiếu nhanh và chọn tòa nhà này, sổ quỹ sẽ được tự
                    chọn (vẫn đổi lại được).
                  </p>
                  <FormMessage />
                </FormItem>
              )}
            />

            {canEditShared && v2AccessMode && (
              <div className="space-y-3">
                {accessQuery.isLoading ? (
                  <LoadingState label="phân quyền sổ quỹ" rows={4} />
                ) :accessQuery.isError || !access ? (
                  <p className="text-xs text-red-600 px-1">
                    {workflowErrorMessage(accessQuery.error, "tải phân quyền sổ quỹ")}
                  </p>
                ) : (
                  <>
                    <MembershipChecklist
                      title="Người giữ sổ"
                      hint="Trực tiếp giữ tiền — được Thu/Chi (ghi sổ) trên sổ quỹ này."
                      eligible={access.eligible_memberships}
                      selected={custodianIds}
                      lockedId={myMembershipId}
                      labels={profileLabels}
                      onToggle={(mid, on) =>
                        setCustodianIds((prev) =>
                          on
                            ? prev.includes(mid)
                              ? prev
                              : [...prev, mid]
                            : prev.filter((x) => x !== mid)
                        )
                      }
                    />
                    <MembershipChecklist
                      title="Người được xem sổ"
                      hint="Được xem sổ quỹ và số dư — không được Thu/Chi."
                      eligible={access.eligible_memberships}
                      selected={knowerIds}
                      lockedId={myMembershipId}
                      labels={profileLabels}
                      onToggle={(mid, on) =>
                        setKnowerIds((prev) =>
                          on
                            ? prev.includes(mid)
                              ? prev
                              : [...prev, mid]
                            : prev.filter((x) => x !== mid)
                        )
                      }
                    />
                    <p className="text-xs text-muted-foreground">
                      Vai trò của chính bạn bị khóa — tự đổi vai trò phải qua
                      quy trình riêng.
                    </p>
                  </>
                )}
              </div>
            )}

            {canEditShared && !v2AccessMode && (
              <p className="text-xs text-muted-foreground italic px-1">
                Lưu sổ xong rồi mở lại để giao vai trò Người giữ sổ / Người biết
                sổ.
              </p>
            )}

            {sourceBlocked && <QueryRegion label="danh mục và phân quyền sổ quỹ" queries={saveSources} skeleton="none"><p>Chưa tải đủ dữ liệu để lưu sổ.</p></QueryRegion>}
            {form.formState.errors.root?.server?.message && <div role="alert" className="rounded border border-red-300 p-3 text-sm text-red-600"><p>{form.formState.errors.root.server.message}</p>{failure instanceof FinancialWorkflowError && failure.completed.map(step => <p key={step.id}>{step.label} — mã: {step.id}</p>)}</div>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isPending}
              >
                Huỷ bỏ
              </Button>
              <Button type="submit" disabled={isPending || sourceBlocked}>
                {isPending ? "Đang lưu..." : "Lưu"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
};

export default CashbookForm;
