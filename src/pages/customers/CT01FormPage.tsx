import { recordWriteBlocked, recordWriteMessage } from '@/lib/recordWriteOutcome';
import { scrollToNotice } from '@/lib/formErrors';
import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useCustomer } from '@/hooks/useCustomers';
import { useCreateCT01Declaration } from '@/hooks/useCT01Declarations';
import { CT01Form } from '@/components/customers/CT01Form';
import CT01PrintLayout from '@/components/customers/CT01PrintLayout';
import { toCT01FormData, type CT01FormValues } from '@/lib/ct01Validation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/loading/LoadingState';

/** Mỗi khách một tờ khai riêng: đổi khách thì bản in, lời báo và chữ đang gõ của khách trước không mang sang. */
export default function CT01FormPage() {
  const { id = '' } = useParams<{ id: string }>();
  return <CustomerCT01 key={id} id={id} />;
}

function CustomerCT01({ id }: { id: string }) {
  const navigate = useNavigate();
  const printRef = useRef<HTMLDivElement>(null);
  const [printData, setPrintData] = useState<CT01FormValues | null>(null);

  const customerQuery = useCustomer(id);
  const { data: customer, isLoading } = customerQuery;
  const [failure,setFailure] = useState('');
  const [blocked,setBlocked] = useState(false);
  // Lưu xong thì mở lại tờ khai từ hồ sơ khách: lỡ bấm lưu lần nữa không tạo tờ thứ hai y hệt. Bản vừa lưu vẫn in lại được.
  const [savedCount,setSavedCount] = useState(0);
  const busy = useRef(false);
  const createDeclaration = useCreateCT01Declaration();
  // Rời tờ khai rồi thì thôi in, kể cả khi lệnh lưu trả lời sau đó: lệnh in hẹn trễ sẽ in nhầm màn khác.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

  const handleSubmitAndPrint = async (values: CT01FormValues) => {
    if (!id || busy.current || blocked || customerQuery.isError || createDeclaration.isPending) return;
    busy.current = true;
    setFailure('');
    try {
      await createDeclaration.mutateAsync({ customerId: id, data: toCT01FormData(values) });
      setPrintData(values);
      setSavedCount(count => count + 1);
      setTimeout(() => { if (open.current) window.print(); }, 100);
    } catch (error) {
      setFailure(recordWriteMessage(error, 'lưu tờ khai CT01'));
      setBlocked(recordWriteBlocked(error));
    } finally { busy.current = false; }
  };

  const handlePrintOnly = () => {
    if (printData) {
      window.print();
    }
  };

  if (isLoading) {
    // Khung trang (quay lại + tiêu đề) hiện ngay, tờ khai là khối xám (chủ chốt 02/10/2026).
    return (
      <div className="container mx-auto py-6 space-y-6">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => navigate('/customers')} aria-label="Quay lại">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <h1 className="text-xl font-semibold">Tờ khai thay đổi thông tin cư trú (CT01)</h1>
        </div>
        <LoadingState label="thông tin khách hàng" variant="detail" rows={8} onRetry={() => void customerQuery.refetch()} />
      </div>
    );
  }

  // Đã có hồ sơ của khách này thì giữ tờ khai đang điền: lượt làm tươi ngầm hỏng vì mất mạng không được xoá chữ vừa gõ. Chỉ
  // tạm chưa cho lưu, vì hồ sơ đang hiện có thể đã cũ.
  if (customerQuery.isError && !customer) return <div role="alert" className="p-6 text-destructive">Chưa tải được thông tin khách hàng. <Button onClick={()=>void customerQuery.refetch()}>Tải lại</Button></div>;

  if (!customer) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-destructive">Không tìm thấy khách hàng.</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => navigate('/customers')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h1 className="text-xl font-semibold">Tờ khai thay đổi thông tin cư trú (CT01)</h1>
          <p className="text-sm text-muted-foreground">{customer.full_name}</p>
        </div>
      </div>

      {/* Form Card */}
      <Card>
        <CardHeader>
          <CardTitle>Thông tin tờ khai</CardTitle>
        </CardHeader>
        <CardContent>
          {customerQuery.isError && <p role="alert" className="mb-3 text-sm text-amber-800">Chưa tải lại được hồ sơ khách nên tạm chưa lưu được. Chữ đang điền vẫn giữ. <Button type="button" variant="link" className="h-auto p-0" onClick={() => void customerQuery.refetch()}>Tải lại hồ sơ</Button></p>}
          {failure && <p key={failure} ref={blocked ? scrollToNotice : undefined} role="alert" className="mb-3 text-sm text-destructive">{failure}</p>}
          <CT01Form
            key={savedCount}
            customer={customer}
            onSubmit={handleSubmitAndPrint}
            isLoading={createDeclaration.isPending}
            locked={blocked}
            submitDisabled={customerQuery.isError}
          />
        </CardContent>
      </Card>

      {/* Action buttons */}
      {printData && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={handlePrintOnly}>
            Chỉ in
          </Button>
        </div>
      )}

      {/* Print layout (hidden on screen, visible when printing) */}
      {printData && (
        <CT01PrintLayout ref={printRef} data={printData} />
      )}
    </div>
  );
}
