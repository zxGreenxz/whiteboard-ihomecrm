import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Truck } from 'lucide-react';
import MainLayout from '@/components/layout/MainLayout';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { useSuppliersList } from '@/hooks/useSuppliersList';
import { normalizeVietnamese } from '@/lib/utils';

export default function SuppliersPage() {
  const suppliers = useSuppliersList();
  const [search, setSearch] = useState('');
  const term = normalizeVietnamese(search.trim());
  const results = (suppliers.data ?? []).filter(s => normalizeVietnamese(s.name).includes(term));
  return (
    <MainLayout title="Nhà cung cấp" subtitle="Tra cứu nhà cung cấp đang hoạt động của công ty" icon={Truck}>
      <div className="space-y-4">
        <Link to="/settings/categories" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Quay lại Danh mục khác
        </Link>
        <Card>
          <CardContent className="pt-6 space-y-4">
            <p className="text-sm text-muted-foreground">
              Danh sách này dùng khi chọn nhà cung cấp cho tài sản và phiếu nhập vật tư.
              Trang hiện chỉ hỗ trợ tra cứu.
            </p>
            <Input aria-label="Tìm nhà cung cấp" placeholder="Tìm theo tên nhà cung cấp" value={search} onChange={e => setSearch(e.target.value)} />
            <QueryRegion label="nhà cung cấp" queries={[suppliers]} skeleton="table">
              {results.length ? (
                <ul className="divide-y text-sm">{results.map(s => <li key={s.id} className="py-3 break-words">{s.name}</li>)}</ul>
              ) : <p className="text-muted-foreground text-sm">{term ? 'Không tìm thấy nhà cung cấp phù hợp.' : 'Không có nhà cung cấp nào để hiển thị.'}</p>}
            </QueryRegion>
          </CardContent>
        </Card>
      </div>
    </MainLayout>
  );
}
