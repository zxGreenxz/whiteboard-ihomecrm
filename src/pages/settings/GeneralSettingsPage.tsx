import { MAX_IMAGE_SOURCE_BYTES } from '@/lib/evidenceUpload';
import { testMediaSource } from '@/lib/storage/testMedia';
import {validateInputDrafts} from '@/lib/inputDraftValidation';
import { QueryRegion, refetchStartedSources } from '@/components/errors/QueryRegion';
import { InlineSkeleton, LoadingState } from '@/components/loading/LoadingState';
import { notifyActionError } from '@/lib/actionFeedback';
import { saveCompanyLogo } from '@/lib/companyLogo';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { useAuth } from '@/hooks/useAuth';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { focusFirstError } from '@/lib/formErrors';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import MainLayout from "@/components/layout/MainLayout";
import { supabase } from '@/integrations/supabase/client';
import { useIeAutoApproveThreshold, useSetIeAutoApproveThreshold } from '@/hooks/useIeAutoApproveThreshold';
import { CurrencyInput } from '@/components/ui/currency-input';
import { Settings, FileText, DollarSign, Bell, Upload, Info, Receipt, MapPin } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  useGeneralSettings,
  useUpdateGeneralSetting,
  useCompanyInfo,
  useUpdateCompanyInfo,
  useAcceptanceGeofenceSetting,
  useUpdateAcceptanceGeofenceSetting,
} from '@/hooks/useSettings';
import {
  useAccountingStandard,
  useSetAccountingStandard,
} from '@/hooks/useAccountingStandard';
import { toast } from 'sonner';

// =============================================
// Setting item configuration for each tab
// =============================================

interface ToggleSettingItem {
  type: 'toggle';
  key: string;
  label: string;
  tooltip: string;
}

interface SelectSettingItem {
  type: 'select';
  key: string;
  label: string;
  tooltip: string;
  options: { value: string; label: string }[];
}

interface NumberSettingItem {
  type: 'number';
  key: string;
  label: string;
  tooltip: string;
  min?: number;
  max?: number;
  suffix?: string;
}

type SettingItem = ToggleSettingItem | SelectSettingItem | NumberSettingItem;

const CONTRACT_SETTINGS: SettingItem[] = [
  {
    type: 'toggle',
    key: 'contract_auto_set_service_users',
    label: 'Tự cài số người dùng DV',
    tooltip: 'Tự động cài đặt số lượng người sử dụng dịch vụ khi tạo hợp đồng mới',
  },
  {
    type: 'toggle',
    key: 'contract_asset_inspection',
    label: 'Kiểm kê tài sản khi ký/thanh lý',
    tooltip: 'Yêu cầu kiểm kê tài sản khi ký hợp đồng mới hoặc thanh lý hợp đồng',
  },
  {
    type: 'toggle',
    key: 'contract_auto_create_on_renewal',
    label: 'Tự động lập HĐ mới khi gia hạn',
    tooltip: 'Hệ thống tự động tạo hợp đồng mới khi hợp đồng hiện tại được gia hạn',
  },
  {
    type: 'toggle',
    key: 'contract_e_signing_enabled',
    label: 'Ký HĐ online',
    tooltip: 'Cho phép ký hợp đồng điện tử online. Chủ nhà gửi link ký cho khách hàng',
  },
  {
    type: 'toggle',
    key: 'contract_payment_date_setting',
    label: 'Cài đặt ngày thanh toán',
    tooltip: 'Cho phép cài đặt ngày thanh toán cố định hàng tháng cho hợp đồng',
  },
  {
    type: 'toggle',
    key: 'contract_show_expiring_status',
    label: 'Hiển thị trạng thái sắp hết hạn',
    tooltip: 'Hiển thị cảnh báo khi hợp đồng sắp hết hạn trên danh sách và bảng tin',
  },
];

const INVOICE_SETTINGS: SettingItem[] = [
  {
    type: 'toggle',
    key: 'invoice_auto_approve_meter',
    label: 'Tự động duyệt chỉ số',
    tooltip: 'Tự động duyệt chỉ số công tơ điện nước sau khi nhân viên ghi chỉ số',
  },
  {
    type: 'toggle',
    key: 'invoice_auto_approve',
    label: 'Tự động duyệt hóa đơn',
    tooltip: 'Hóa đơn được tự động duyệt ngay sau khi tạo, không cần xác nhận thủ công',
  },
  {
    type: 'toggle',
    key: 'invoice_use_coefficient',
    label: 'Sử dụng hệ số',
    tooltip: 'Áp dụng hệ số nhân khi tính tiền dịch vụ (ví dụ: hệ số điện bậc thang)',
  },
  {
    type: 'toggle',
    key: 'invoice_auto_calc_coefficient',
    label: 'Tự động tính hệ số theo ngày',
    tooltip: 'Hệ thống tự động tính hệ số dựa trên số ngày sử dụng thực tế trong kỳ',
  },
  {
    type: 'select',
    key: 'invoice_service_cycle_type',
    label: 'Chu kỳ tính dịch vụ',
    tooltip: 'Chọn cách tính chu kỳ dịch vụ: theo tháng, theo ngày bắt đầu, hoặc theo ngày chốt',
    options: [
      { value: 'monthly', label: 'Theo chu kỳ trong tháng' },
      { value: 'start_date', label: 'Theo ngày bắt đầu tính tiền' },
      { value: 'cutoff_date', label: 'Theo ngày chốt tiền' },
    ],
  },
  {
    type: 'select',
    key: 'invoice_prorate_method',
    label: 'Chia tỷ lệ lẻ ngày',
    tooltip: 'Phương pháp tính tiền khi số ngày sử dụng không đủ tháng',
    options: [
      { value: 'actual_days', label: 'Theo số ngày trong tháng' },
      { value: 'fixed_30', label: 'Chia cố định 30 ngày' },
    ],
  },
  {
    type: 'number',
    key: 'invoice_payment_deadline_days',
    label: 'Hạn thanh toán',
    tooltip: 'Số ngày kể từ ngày phát hành hóa đơn đến hạn thanh toán',
    min: 1,
    max: 90,
    suffix: 'ngày',
  },
  {
    type: 'toggle',
    key: 'invoice_auto_create_deposit',
    label: 'Tự lập hóa đơn đặt cọc',
    tooltip: 'Tự động tạo hóa đơn đặt cọc khi khách hàng xác nhận đặt cọc',
  },
  {
    type: 'toggle',
    key: 'invoice_auto_generate_next',
    label: 'Tự động sinh hóa đơn kỳ tiếp',
    tooltip: 'Hệ thống tự động tạo hóa đơn cho kỳ thanh toán tiếp theo',
  },
  {
    type: 'toggle',
    key: 'invoice_allow_tenant_meter',
    label: 'Cho phép cư dân chốt điện nước',
    tooltip: 'Cho phép khách hàng tự nhập chỉ số điện nước từ ứng dụng Resident',
  },
];

const PAYMENT_SETTINGS: SettingItem[] = [
  {
    type: 'toggle',
    key: 'payment_auto_approve',
    label: 'Tự động duyệt thu chi',
    tooltip: 'Phiếu thu/chi được tự động duyệt ngay sau khi tạo, không cần xác nhận thủ công',
  },
];

// Tab Thông báo KHÔNG còn công tắc riêng: ba công tắc cũ ('Nhắc ngày lập hóa đơn', 'Nhắc hạn
// thanh toán', 'Nhận thông báo quá hạn HĐ') lưu vào bảng `settings` mà không nơi nào đọc —
// cài đặt giả (NOTIF-SETTINGS-1). Nhắc hoá đơn/HĐ/cọc nay chạy ở máy chủ và bật/tắt theo họ
// BILLING/CONTRACT_EXPIRY/DEPOSIT trên trang /account/notifications, cùng cấu hình công ty.

// =============================================
// Reusable Setting Row Component with Tooltip
// =============================================

interface SettingRowProps {
  item: SettingItem;
  value: boolean | string | number;
  onChange: (key: string, value: boolean | string | number) => void;
}

function SettingRow({ item, value, onChange }: SettingRowProps) {
  return (
    <div className="flex items-center justify-between py-3">
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <div className="space-y-0.5">
          <Label className="text-sm font-medium">{item.label}</Label>
        </div>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="h-4 w-4 text-muted-foreground shrink-0 cursor-help" />
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs">
              <p>{item.tooltip}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div className="ml-4 shrink-0">
        {item.type === 'toggle' && (
          <Switch
            checked={value === true || value === 'true'}
            onCheckedChange={(checked) => onChange(item.key, checked)}
          />
        )}

        {item.type === 'select' && (
          <Select
            value={String(value)}
            onValueChange={(v) => onChange(item.key, v)}
          >
            <SelectTrigger className="w-[240px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {item.options.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {item.type === 'number' && (
          <div className="flex items-center gap-2">
            <NumberInput
              className="w-[100px]"
              min={item.min}
              max={item.max}
              value={Number(value)}
              onChange={(v) => onChange(item.key, v)}
            />
            {item.suffix && (
              <span className="text-sm text-muted-foreground">{item.suffix}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// =============================================
// Settings Tab Content Component
// =============================================

interface SettingsTabContentProps {
  title: string;
  description: string;
  items: SettingItem[];
  settings: Record<string, boolean | string | number>;
  onSettingChange: (key: string, value: boolean | string | number) => void;
}

function SettingsTabContent({ title, description, items, settings, onSettingChange }: SettingsTabContentProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="divide-y">
          {items.map((item) => (
            <SettingRow
              key={item.key}
              item={item}
              value={settings[item.key] ?? (item.type === 'toggle' ? false : '')}
              onChange={onSettingChange}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// =============================================
// Ngưỡng tự duyệt phiếu CHI (t5_23 — org-wide, chỉ Chủ sở hữu đổi được)
// Nguồn sự thật: app_private.ie_auto_approve_config qua RPC get/set.
// Bỏ trống = tự duyệt mọi phiếu chi thường; đặt số = chi >= ngưỡng sinh ở NHÁP.
// =============================================

export function IeAutoApproveThresholdCard() {
  const thresholdQuery=useIeAutoApproveThreshold();
  const {data:threshold,isLoading}=thresholdQuery;
  const luuNguong = useSetIeAutoApproveThreshold();
  const [value, setValue] = useState<number>(0);
  const [saving, setSaving] = useState(false);
  const [failure,setFailure]=useState<string|null>(null);
  // Đợt 8 (luật 5): ngưỡng đặt tuyệt đối (upsert theo công ty) nên lưu lại cho cùng kết quả: kết quả chưa rõ chỉ báo rõ,
  // giữ số đang nhập, KHÔNG khoá nút (trước đợt 8: khoá tới khi tải lại trang).
  const edited=useRef(false);
  const inputRoot=useRef<HTMLDivElement>(null);
  useEffect(() => {
    if(thresholdQuery.isError || threshold===undefined || edited.current)return;
    setValue(threshold ?? 0);
  }, [threshold,thresholdQuery.isError]);

  const save = async (v: number | null) => {
    if(thresholdQuery.isError||threshold===undefined||!validateInputDrafts(inputRoot.current))return;
    if(v!==null&&(!Number.isFinite(v)||v<=0))return;
    setFailure(null);
    setSaving(true);
    try {
      await luuNguong(v);
      edited.current=false;
      toast.success(
        v === null
          ? 'Đã bỏ ngưỡng — mọi phiếu chi thường tự duyệt khi tạo'
          : `Đã đặt ngưỡng ${v.toLocaleString('vi-VN')}đ — phiếu chi từ mức này sinh ở CHỜ DUYỆT`,
      );
    } catch (e) {
      const message=actionErrorMessage(e,"lưu ngưỡng tự duyệt phiếu chi");
      setFailure(message);
      notifyActionError(e, "Chưa xác nhận được kết quả lưu ngưỡng tự duyệt phiếu chi");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ngưỡng tự duyệt phiếu chi</CardTitle>
        <CardDescription>
          Phiếu CHI thường DƯỚI ngưỡng tự duyệt ngay khi tạo; từ ngưỡng trở lên sinh ở
          trạng thái Chờ duyệt. Hạng mục đặc biệt (hoàn cọc, thanh lý, lương, lợi
          nhuận, hoa hồng, thưởng…) luôn phải duyệt bất kể số tiền. Phiếu thu không áp
          ngưỡng. Chỉ Chủ sở hữu tổ chức thay đổi được.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryRegion label="ngưỡng tự duyệt phiếu chi" queries={[thresholdQuery]}>
        {failure&&<p role="alert" className="mb-3 text-sm text-destructive">{failure}</p>}
        <div className="flex items-center gap-3" ref={inputRoot}>
          <CurrencyInput aria-label="Ngưỡng tự duyệt phiếu chi" value={value} onChange={(v: number) => {edited.current=true;setValue(v);}} />
          <span className="text-sm text-muted-foreground">đ</span>
          <Button
            size="sm"
            disabled={saving || isLoading || !Number.isFinite(value) || value <= 0}
            onClick={() => save(value)}
          >
            Lưu ngưỡng
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={saving || isLoading || threshold == null}
            onClick={() => save(null)}
          >
            Bỏ ngưỡng (tự duyệt tất cả)
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {isLoading
            ? <InlineSkeleton label="ngưỡng tự duyệt" width="14rem" />
            : threshold == null
              ? 'Hiện chưa đặt ngưỡng — mọi phiếu chi thường đang tự duyệt.'
              : `Ngưỡng hiện tại: ${Number(threshold).toLocaleString('vi-VN')}đ.`}
        </p>
        {value<=0&&<p className="mt-2 text-xs text-muted-foreground">Nhập ngưỡng lớn hơn 0 để lưu, hoặc chọn Bỏ ngưỡng.</p>}
        </QueryRegion>
      </CardContent>
    </Card>
  );
}

// =============================================
// Chuẩn kế toán (Đợt 1 — org-wide, chỉ Chủ sở hữu tổ chức đổi được)
// Nguồn sự thật: app_private.org_accounting_mode (sổ append-only) qua RPC.
// Liệt kê THEO TỪNG TỔ CHỨC có tên: chủ có 2 org sẽ thấy 2 dòng và không bao
// giờ bấm nhầm — mẫu cũ suy ra org bằng min(id) nên luôn ghi vào org thật.
// =============================================

function AccountingStandardCard() {
  const standardQuery = useAccountingStandard();
  const { data: orgs, isLoading } = standardQuery;
  const setStandard = useSetAccountingStandard();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Chuẩn kế toán</CardTitle>
        <CardDescription>
          <strong>Bật</strong>: phiếu đã ghi sổ được giữ nguyên để đối chiếu. Khi cần
          sửa, huỷ phiếu và tạo bản sao; huỷ khoản thu hoá đơn sẽ tạo phiếu đối ứng.
          <strong> Tắt</strong>: người giữ sổ có thể sửa hoặc huỷ phiếu trong kỳ chưa
          chốt. Khi huỷ, sổ quỹ loại bỏ ảnh hưởng của phiếu theo loại thu hoặc chi;
          quyền thao tác vẫn được kiểm soát bằng chốt kỳ và bàn giao sổ quỹ.
          Chỉ chủ sở hữu tổ chức thay đổi được chế độ này.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryRegion label="Chuẩn kế toán của tổ chức" queries={[standardQuery]} skeleton="list" rows={2}>
        {isLoading ? (
          <LoadingState label="Chuẩn kế toán của tổ chức" variant="list" rows={2} />
        ) : !orgs || orgs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Bạn chưa thuộc tổ chức nào.
          </p>
        ) : (
          <div className="space-y-3">
            {orgs.map((org) => (
              <div
                key={org.organization_id}
                className="flex items-center justify-between gap-4 rounded-md border border-zinc-200 p-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{org.organization_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {org.strict_mode
                      ? 'Phiếu đã ghi sổ được giữ nguyên để đối chiếu.'
                      : 'Cho phép sửa, huỷ phiếu trong kỳ chưa chốt.'}
                    {!org.can_manage && ' Chỉ Chủ sở hữu tổ chức đổi được.'}
                  </p>
                </div>
                <Switch
                  checked={org.strict_mode}
                  disabled={!org.can_manage || setStandard.isPending}
                  onCheckedChange={(checked) =>
                    setStandard.mutate({
                      organizationId: org.organization_id,
                      strict: checked,
                    })
                  }
                  aria-label={`Chuẩn kế toán cho ${org.organization_name}`}
                />
              </div>
            ))}
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Mỗi lần thay đổi đều lưu người thực hiện và thời điểm để tra cứu.
          Chế độ được áp dụng cho đúng tổ chức ghi trên từng dòng.
        </p>
        </QueryRegion>
      </CardContent>
    </Card>
  );
}

// =============================================
// Main Page Component
// =============================================

// Deep-link `?tab=notification` TRƯỚC ĐÂY KHÔNG CHẠY: `<Tabs defaultValue="basic">` là
// uncontrolled nên URL bị bỏ qua hoàn toàn. Chuyển sang controlled qua useSearchParams để
// thông báo/menu có thể trỏ thẳng vào đúng tab.
const SETTINGS_TABS = ['basic', 'contract', 'invoice', 'payment', 'notification'] as const;

const GeneralSettingsPage = () => {
  const aiAdmin = useIsSuperAdmin();
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  const requestedTab = searchParams.get('tab') ?? '';
  const activeTab = (SETTINGS_TABS as readonly string[]).includes(requestedTab)
    ? requestedTab
    : 'basic';

  const handleTabChange = (value: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', value);
    // replace: đổi tab không nên đẻ thêm một mục trong lịch sử — bấm Back phải rời trang.
    setSearchParams(next, { replace: true });
  };

  // General settings (individual keys)
  const generalQuery = useGeneralSettings();
  const { data: generalSettings, isLoading: loadingGeneral } = generalQuery;
  const updateSetting = useUpdateGeneralSetting();

  // Company info (for logo upload in basic tab)
  const companyQuery = useCompanyInfo();
  const { data: companyInfo, isLoading: loadingCompany } = companyQuery;
  const updateCompanyInfo = useUpdateCompanyInfo({ silent: true });
  const { data: logoUser } = useAuth();
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState('');
  const [uploadedLogo, setUploadedLogo] = useState<string | null>(null);

  // Geo-fence nghiệm thu (bật/tắt kiểm tra GPS + bán kính)
  const geofenceQuery = useAcceptanceGeofenceSetting();
  const { data: geofence } = geofenceQuery;
  const updateGeofence = useUpdateAcceptanceGeofenceSetting();

  const handleSettingChange = (key: string, value: boolean | string | number) => {
    const label = [...CONTRACT_SETTINGS, ...INVOICE_SETTINGS, ...PAYMENT_SETTINGS].find(item => item.key === key)?.label;
    updateSetting.mutate({ key, value, label });
  };

  const handleLogoUpload = () => {
    logoInputRef.current?.click();
  };

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || logoBusy) return;
    setLogoError('');
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > MAX_IMAGE_SOURCE_BYTES) {
      setLogoError('Chọn ảnh PNG, JPG hoặc WEBP không quá 25 MB.');
      void focusFirstError({ company_logo: 'invalid' });
      return;
    }
    if (!companyInfo || !logoUser) {
      setLogoError('Chưa tải đủ thông tin tài khoản và công ty để lưu logo.');
      return;
    }
    setLogoBusy(true);
    try {
      const result = await saveCompanyLogo(file, logoUser.id, (url) => updateCompanyInfo.mutateAsync({ ...companyInfo, company_logo_url: url }));
      setUploadedLogo(result.url);
      if (result.status === 'uploaded') {
        setLogoError('Ảnh đã tải lên nhưng chưa xác nhận được đã lưu vào cài đặt công ty. Tải lại cài đặt để kiểm tra trước khi chọn lại ảnh.');
      } else {
        toast.success('Đã cập nhật logo công ty.');
      }
    } catch (error) {
      setLogoError(actionErrorMessage(error, 'Chưa tải được logo công ty'));
    } finally {
      setLogoBusy(false);
    }
  };

  const isLoading = loadingGeneral || loadingCompany;

  // Tiêu đề trang hiện ngay cả lúc chờ; chỗ nội dung là khối xám — không chữ
  // "Đang tải cài đặt…" (chủ chốt 02/10/2026).
  const pageHeader = (
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-lg bg-gray-100 flex items-center justify-center">
            <Settings className="h-5 w-5 text-gray-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Cài đặt chung</h1>
            <p className="text-sm text-muted-foreground">
              Quản lý cấu hình hệ thống cho hợp đồng, hóa đơn, thu chi và thông báo
            </p>
            {aiAdmin.isSuccess && aiAdmin.data === true && <Link className="text-sm font-medium underline" to="/settings/ai-routing">Nguồn AI</Link>}
          </div>
        </div>
  );

  if (isLoading) {
    return (
      <MainLayout>
        <div className="container mx-auto p-6 max-w-4xl">
          {pageHeader}
          <LoadingState
            label="cài đặt"
            variant="detail"
            rows={8}
            onRetry={() => refetchStartedSources([generalQuery, companyQuery])}
          />
        </div>
      </MainLayout>
    );
  }

  const settings = generalSettings ?? {};

  return (
    <MainLayout>
      <div className="container mx-auto p-6 max-w-4xl">
        {/* Header */}
        {pageHeader}

        <QueryRegion label="cài đặt hệ thống" queries={[generalQuery, companyQuery, geofenceQuery]} skeleton="detail" rows={8}>

        {/* 5 Tabs */}
        <Tabs value={activeTab} onValueChange={handleTabChange}>
          <TabsList className="grid w-full grid-cols-5">
            <TabsTrigger value="basic">
              <Settings className="h-4 w-4 mr-2" />
              Cài đặt cơ bản
            </TabsTrigger>
            <TabsTrigger value="contract">
              <FileText className="h-4 w-4 mr-2" />
              Hợp đồng
            </TabsTrigger>
            <TabsTrigger value="invoice">
              <Receipt className="h-4 w-4 mr-2" />
              Hóa đơn
            </TabsTrigger>
            <TabsTrigger value="payment">
              <DollarSign className="h-4 w-4 mr-2" />
              Thu chi
            </TabsTrigger>
            <TabsTrigger value="notification">
              <Bell className="h-4 w-4 mr-2" />
              Thông báo
            </TabsTrigger>
          </TabsList>

          {/* Tab: Cài đặt cơ bản */}
          <TabsContent value="basic">
            <Card>
              <CardHeader>
                <CardTitle>Cài đặt cơ bản</CardTitle>
                <CardDescription>Upload logo và thông tin cơ bản của hệ thống</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-4">
                  <Label>Logo công ty</Label>
                  <div className="flex items-center gap-4">
                    <div className="h-24 w-24 rounded-lg border-2 border-dashed border-gray-300 flex items-center justify-center overflow-hidden bg-gray-50">
                      {(uploadedLogo || companyInfo?.company_logo_url) ? (
                        <img
                          src={testMediaSource(uploadedLogo ?? companyInfo?.company_logo_url ?? undefined)}
                          alt="Logo"
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <Upload className="h-8 w-8 text-gray-400" />
                      )}
                    </div>
                    <div className="space-y-2">
                      {logoError && <p id="company-logo-error" role="alert" className="text-sm text-destructive">{logoError}</p>}
                      <Button data-field-name="company_logo" aria-invalid={!!logoError} aria-describedby={logoError ? "company-logo-error" : undefined} disabled={logoBusy} variant="outline" onClick={handleLogoUpload}>
                        <Upload className="h-4 w-4 mr-2" />
                        Tải lên logo
                      </Button>
                      <p className="text-xs text-muted-foreground">
                        PNG, JPG, WEBP tối đa 2 MB sau nén
                      </p>
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => void handleLogoFileChange(e)}
                      />
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Geo-fence nghiệm thu công việc */}
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MapPin className="h-5 w-5 text-gray-600" />
                  Kiểm tra vị trí khi nghiệm thu
                </CardTitle>
                <CardDescription>
                  Khi nhân viên bấm "Hoàn thành công việc": luôn bắt chụp ảnh trực tiếp (gắn
                  ngày giờ + địa chỉ). Bật tuỳ chọn này để gắn thêm toạ độ GPS và cảnh báo nếu
                  chụp cách tòa quá bán kính cho phép (không chặn, chỉ ghi nhận để xem lại).
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between py-3 border-b">
                  <div className="flex items-center gap-2">
                    <Label className="text-sm font-medium">Bật kiểm tra GPS (geo-fence)</Label>
                  </div>
                  <Switch
                    checked={geofence?.enabled ?? true}
                    onCheckedChange={(checked) =>
                      updateGeofence.mutate({
                        enabled: checked,
                        radius_m: geofence?.radius_m ?? 70,
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between py-3">
                  <div className="flex items-center gap-2">
                    <Label className="text-sm font-medium">Bán kính cho phép</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <NumberInput
                      className="w-[100px]"
                      min={10}
                      max={2000}
                      value={geofence?.radius_m ?? 70}
                      onChange={(v) =>
                        updateGeofence.mutate({
                          enabled: geofence?.enabled ?? true,
                          radius_m: v,
                        })
                      }
                    />
                    <span className="text-sm text-muted-foreground">mét</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab: Hợp đồng */}
          <TabsContent value="contract">
            <SettingsTabContent
              title="Cấu hình hợp đồng"
              description="Các tùy chọn liên quan đến quản lý hợp đồng thuê"
              items={CONTRACT_SETTINGS}
              settings={settings}
              onSettingChange={handleSettingChange}
            />
          </TabsContent>

          {/* Tab: Hóa đơn */}
          <TabsContent value="invoice">
            <SettingsTabContent
              title="Cấu hình hóa đơn"
              description="Các tùy chọn liên quan đến tạo và quản lý hóa đơn"
              items={INVOICE_SETTINGS}
              settings={settings}
              onSettingChange={handleSettingChange}
            />
          </TabsContent>

          {/* Tab: Thu chi */}
          <TabsContent value="payment">
            <div className="space-y-4">
              <SettingsTabContent
                title="Cấu hình thu chi"
                description="Các tùy chọn liên quan đến quản lý thu chi"
                items={PAYMENT_SETTINGS}
                settings={settings}
                onSettingChange={handleSettingChange}
              />
              <AccountingStandardCard />
              <IeAutoApproveThresholdCard />
            </div>
          </TabsContent>

          {/* Tab: Thông báo */}
          <TabsContent value="notification">
            {/* Giữ tab để deep-link `?tab=notification` cũ không gãy; cấu hình thật đã chuyển trang. */}
            <Card>
              <CardHeader>
                <CardTitle>Cấu hình thông báo</CardTitle>
                <CardDescription>
                  Bật/tắt từng loại thông báo cho cả công ty, giờ yên của công ty và sức khoẻ giao
                  thông báo nay nằm ở trang Cài đặt thông báo — cùng chỗ với thiết bị nhận và tuỳ
                  chọn riêng của từng người.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild>
                  <Link to="/account/notifications">
                    <Bell className="h-4 w-4 mr-2" />
                    Mở Cài đặt thông báo
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
        </QueryRegion>
      </div>
    </MainLayout>
  );
};

export default GeneralSettingsPage;
