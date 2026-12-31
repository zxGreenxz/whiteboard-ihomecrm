import { useLocation, useNavigate } from 'react-router-dom';
import { Package, Receipt, ClipboardList, ArrowDownToLine, Inbox } from 'lucide-react';
import MainLayout from '@/components/layout/MainLayout';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import MaterialsListContent from '@/components/materials/MaterialsListContent';
import MaterialPurchasesContent from '@/components/materials/MaterialPurchasesContent';
import MaterialUsagesContent from '@/components/materials/MaterialUsagesContent';
import MaterialAdjustmentsContent from '@/components/materials/MaterialAdjustmentsContent';
import MaterialFlowInbox from '@/components/materials/flow/MaterialFlowInbox';
import { useMaterialFlowAccess, useMaterialFlowCounts } from '@/hooks/materials/useMaterialFlow';
import { formatQuantity } from '@/lib/materials/quantity';

type TabKey = 'inbox' | 'list' | 'purchases' | 'usages' | 'adjustments';

const PATH_TO_TAB: Record<string, TabKey> = {
  '/materials/inbox': 'inbox',
  '/materials': 'list',
  '/materials/purchases': 'purchases',
  '/materials/usages': 'usages',
  '/materials/adjustments': 'adjustments',
};

const TAB_TO_PATH: Record<TabKey, string> = {
  inbox: '/materials/inbox',
  list: '/materials',
  purchases: '/materials/purchases',
  usages: '/materials/usages',
  adjustments: '/materials/adjustments',
};

const tabClass = 'gap-1.5 max-md:min-h-10 max-md:gap-1 max-md:px-1';
const iconClass = 'h-4 w-4 max-md:hidden';

export default function MaterialsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const access = useMaterialFlowAccess();
  const counts = useMaterialFlowCounts({ enabled: access.ready && access.canView });
  const tab: TabKey = PATH_TO_TAB[location.pathname] ?? 'list';
  const inboxCount = counts.data ? counts.data.counts.voucher_new + counts.data.counts.voucher_issue + counts.data.counts.jobs : 0;

  return (
    <MainLayout>
      <div className="md:p-6 space-y-4">
        <div>
          <h1 className="max-md:sr-only text-xl md:text-2xl font-semibold">Kho vật tư</h1>
          <p className="text-sm text-muted-foreground max-md:hidden">
            Nhập kho từ phiếu chi, xuất kho theo công việc.
          </p>
        </div>

        <Tabs value={tab} onValueChange={(v) => navigate(TAB_TO_PATH[v as TabKey])}>
          <TabsList className="max-md:grid max-md:h-auto max-md:grid-cols-3">
            <TabsTrigger value="inbox" className={tabClass}>
              <Inbox className={iconClass} />
              Cần ghi{inboxCount > 0 && <span className="rounded-full bg-background px-1.5 text-xs">{formatQuantity(inboxCount)}</span>}
            </TabsTrigger>
            <TabsTrigger value="list" className={tabClass}>
              <Package className={iconClass} />
              Vật tư
            </TabsTrigger>
            <TabsTrigger value="purchases" className={tabClass}>
              <Receipt className={iconClass} />
              Phiếu nhập
            </TabsTrigger>
            <TabsTrigger value="usages" className={tabClass}>
              <ArrowDownToLine className={iconClass} />
              Phiếu xuất
            </TabsTrigger>
            <TabsTrigger value="adjustments" className={tabClass}>
              <ClipboardList className={iconClass} />
              Kiểm kê
            </TabsTrigger>
          </TabsList>

          <TabsContent value="inbox" className="mt-4">
            <MaterialFlowInbox />
          </TabsContent>

          <TabsContent value="list" className="mt-4">
            <MaterialsListContent />
          </TabsContent>
          <TabsContent value="purchases" className="mt-4">
            <MaterialPurchasesContent />
          </TabsContent>
          <TabsContent value="usages" className="mt-4">
            <MaterialUsagesContent />
          </TabsContent>
          <TabsContent value="adjustments" className="mt-4">
            <MaterialAdjustmentsContent />
          </TabsContent>
        </Tabs>
      </div>
    </MainLayout>
  );
}
