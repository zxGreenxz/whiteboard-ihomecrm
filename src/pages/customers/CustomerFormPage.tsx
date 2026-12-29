import { useParams, useNavigate } from 'react-router-dom';
import { UserPlus, Pencil } from 'lucide-react';
import MainLayout from '@/components/layout/MainLayout';
import CustomerForm from '@/components/customers/CustomerForm';
import {
  useCustomer,
  useCreateCustomer,
  useUpdateCustomer,
} from '@/hooks/useCustomers';
import { useVehicles } from '@/hooks/useVehicles';
import { scrollToNotice } from '@/lib/formErrors';
import type { CustomerFormData } from '@/types/customer';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/loading/LoadingState';
import { refetchStartedSources } from '@/components/errors/QueryRegion';

/**
 * CustomerFormPage
 * Route: /customers/new (create) and /customers/:id/edit (edit)
 * Requirements: 2.10, 2.11, 2.12, 5.1, 5.2
 */
export default function CustomerFormPage() {
  const [partialCustomer, setPartialCustomer] = useState<{ id: string; name: string; action: 'create' | 'update' } | null>(null);
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isEdit = !!id;
  const formShownFor = useRef<string>();

  // Load existing data in edit mode
  const customerQuery = useCustomer(id || '');
  const { data: customer, isLoading } = customerQuery;
  // Xe của khách, để sửa/xoá ngay trong form thay vì phải sang trang Phương tiện.
  const vehiclesQuery = useVehicles(
    { customer_id: id },
    undefined,
    { enabled: isEdit },
  );
  const { data: vehiclesData, isLoading: isLoadingVehicles } = vehiclesQuery;
  const createMutation = useCreateCustomer();
  // Mở trang này một lần là nhập một khách: chưa rõ đã lưu hay chưa mà sửa cả tên lẫn SĐT rồi bấm lại vẫn là khách đó.
  const [entryKey] = useState(() => crypto.randomUUID());
  const updateMutation = useUpdateCustomer();

  // Tạo khách hỏng xe: khách đã có, lưu lại sẽ tạo khách thứ hai ⇒ khoá form, mở khách để thêm xe. Sửa khách hỏng xe
  // (đợt 8): khách đã cập nhật, lưu lại cùng form đồng bộ tiếp (xe đã lưu được nhận lại theo biển số) ⇒ không khoá.
  const partialLocked = partialCustomer?.action === 'create';
  const handleSubmit = async (data: CustomerFormData) => {
    if (partialLocked) return;
    const result = isEdit && id
      ? await updateMutation.mutateAsync({id,data})
      : await createMutation.mutateAsync({ ...data, entryKey });
    if(result.vehicleError){
      setPartialCustomer({id:result.customer.id,name:result.customer.full_name,action:isEdit?'update':'create'});
      return;
    }
    setPartialCustomer(null);
    navigate('/customers');
  };
  const isSubmitting = createMutation.isPending || updateMutation.isPending;

  // Build default values from existing customer for edit mode
  const defaultValues: Partial<CustomerFormData> | undefined = customer
    ? {
        customer_type: customer.customer_type,
        full_name: customer.full_name,
        phone: customer.phone,
        email: customer.email ?? '',
        date_of_birth: customer.date_of_birth ?? undefined,
        gender: customer.gender ?? undefined,
        id_number: customer.id_number ?? undefined,
        id_issue_date: customer.id_issue_date ?? undefined,
        id_issue_place: customer.id_issue_place ?? undefined,
        is_foreign: customer.is_foreign,
        province: customer.province ?? undefined,
        district: customer.district ?? undefined,
        ward: customer.ward ?? undefined,
        detailed_address: customer.detailed_address ?? undefined,
        current_residence: customer.current_residence ?? undefined,
        permanent_address: customer.permanent_address ?? undefined,
        bank_account_number: customer.bank_account_number ?? undefined,
        bank_name: customer.bank_name ?? undefined,
        occupation: customer.occupation ?? undefined,
        workplace: customer.workplace ?? undefined,
        contact_person: customer.contact_person ?? undefined,
        contact_person_phone: customer.contact_person_phone ?? undefined,
        advisor: customer.advisor ?? undefined,
        advisor_phone: customer.advisor_phone ?? undefined,
        fingerprint_code: customer.fingerprint_code ?? undefined,
        customer_group: customer.customer_group ?? undefined,
        notes: customer.notes ?? undefined,
        avatar_url: customer.avatar_url ?? undefined,
        // DB default cho id_images là '[]'::jsonb, nhưng schema form chờ Record<string,string>.
        // Mọi mảng (kể cả [] rỗng) coi như chưa có ảnh để Zod không reject silently.
        id_images:
          customer.id_images && !Array.isArray(customer.id_images)
            ? (customer.id_images as Record<string, string>)
            : undefined,
        company_name: customer.company_name ?? undefined,
        representative: customer.representative ?? undefined,
        business_registration_url: customer.business_registration_url ?? undefined,
        headquarters_address: customer.headquarters_address ?? undefined,
        vehicles: (vehiclesData?.data ?? []).map((v) => ({
          id: v.id,
          vehicle_type: v.vehicle_type,
          vehicle_name: v.vehicle_name ?? '',
          color: v.color ?? '',
          license_plate: v.license_plate ?? '',
        })),
      }
    : undefined;

  // CustomerForm chỉ đọc defaultValues lúc mount ⇒ phải chờ cả xe về, kẻo
  // form mount với danh sách xe rỗng rồi lưu đè thành "xoá hết xe".
  // Máy còn giữ bản cũ thì cũng chờ lượt làm tươi đầu tiên: dựng form trên bản cũ rồi Lưu là đè lên số điện thoại người
  // khác vừa sửa và gỡ xe người khác vừa thêm. Form đã dựng rồi thì thôi, kẻo lượt làm tươi sau đó xoá chữ đang gõ.
  // Mất mạng thì lượt làm tươi bị treo (`paused`, không phải `isFetching`): cũng phải chờ.
  // Lúc chờ: khung trang + khối xám dạng form (chủ chốt 02/10/2026), vẫn không mount form.
  const waitingForLatest = formShownFor.current !== id
    && [customerQuery, vehiclesQuery].some((query) => query.fetchStatus !== 'idle' && !query.isFetchedAfterMount);
  if (isEdit && (isLoading || isLoadingVehicles || waitingForLatest)) {
    return (
      <MainLayout title="Chỉnh sửa khách hàng" subtitle="Cập nhật thông tin khách hàng" icon={Pencil}>
        <LoadingState
          label="dữ liệu khách hàng"
          variant="detail"
          rows={10}
          onRetry={() => refetchStartedSources([customerQuery, vehiclesQuery])}
        />
      </MainLayout>
    );
  }

  // Form đã dựng rồi mà lượt làm tươi ở nền hỏng thì giữ form: gỡ ra là mất chữ đang gõ.
  if (isEdit && formShownFor.current !== id && (customerQuery.isError || vehiclesQuery.isError)) {
    return <MainLayout title="Chỉnh sửa khách hàng" icon={Pencil}><div role="alert" className="rounded border border-destructive p-4 text-sm">Chưa tải được khách hàng hoặc phương tiện. Giữ dữ liệu hiện có và tải lại trước khi sửa.<Button variant="outline" onClick={() => {void customerQuery.refetch();void vehiclesQuery.refetch();}}>Tải lại dữ liệu</Button></div></MainLayout>;
  }
  if (isEdit && !customer) return <MainLayout title="Chỉnh sửa khách hàng" icon={Pencil}><p>Không tìm thấy khách hàng trong phạm vi bạn được phép xem.</p></MainLayout>;
  formShownFor.current = id;
  return (
    <MainLayout
      title={isEdit ? 'Chỉnh sửa khách hàng' : 'Thêm khách hàng'}
      subtitle={isEdit ? 'Cập nhật thông tin khách hàng' : 'Tạo khách hàng mới'}
      icon={isEdit ? Pencil : UserPlus}
    >
      {partialCustomer && (
        <div ref={partialLocked ? scrollToNotice : undefined} role="alert" className="mb-4 rounded border border-amber-500 bg-amber-50 p-4 text-sm text-amber-900">
          Đã {partialCustomer.action === 'create' ? 'tạo' : 'cập nhật'} khách hàng {partialCustomer.name} (ID {partialCustomer.id}), nhưng đồng bộ phương tiện chưa hoàn tất.
          {partialCustomer.action === 'create'
            ? <> Đối chiếu danh sách xe trước khi lưu lại. <Link className="underline" to={`/customers/${partialCustomer.id}/edit`}>Mở khách hàng để kiểm tra xe</Link>.</>
            : ' Bấm Lưu lần nữa để đồng bộ tiếp phương tiện: xe đã lưu ở lần trước được nhận lại theo biển số, không tạo trùng.'}
        </div>
      )}
      <CustomerForm
        defaultValues={defaultValues}
        onSubmit={handleSubmit}
        isSubmitting={isSubmitting}
        locked={partialLocked}
      />
    </MainLayout>
  );
}
