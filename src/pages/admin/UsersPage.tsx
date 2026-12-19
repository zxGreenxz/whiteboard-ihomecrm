import { focusFirstError } from '@/lib/formErrors';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState, SkeletonBar } from '@/components/loading/LoadingState';
import { useState } from 'react';
import { useAdminUsers, useCreateAdminUser, type AdminUser } from '@/hooks/useAdminUsers';
import { useAuth } from '@/hooks/useAuth';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { quyenDaXacNhan } from '@/lib/resetUserPassword';
import {
  ResetUserPasswordDialog,
  type ResetUserPasswordTarget,
} from '@/components/account/ResetUserPasswordDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { KeyRound, UserPlus, ShieldCheck, Users } from 'lucide-react';

const tenTaiKhoan = (u: Pick<AdminUser, 'full_name' | 'email'>) => u.full_name || u.email || 'Không tên';

export default function AdminUsersPage() {
  const usersQuery = useAdminUsers();
  const { data: users = [], isLoading } = usersQuery;
  const createMutation = useCreateAdminUser();
  const [open, setOpen] = useState(false);
  // Trang này mở cho cả vai Admin (AdminOnlyRoute dùng is_admin); đặt lại mật khẩu chỉ cho superadmin
  // đã xác nhận, và không cho dòng của chính mình (chưa biết mình là ai thì ẩn cả cột).
  const laSuperAdmin = quyenDaXacNhan(useIsSuperAdmin());
  const toiId = useAuth().data?.id ?? null;
  const coCotDatLai = laSuperAdmin && toiId !== null;
  const [datLaiCho, setDatLaiCho] = useState<ResetUserPasswordTarget | null>(null);
  const [form, setForm] = useState({ email: '', password: '', full_name: '', phone: '' });

  const [errors, setErrors] = useState<Record<string,string>>({});
  const [serverError, setServerError] = useState('');
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation: Record<string,string> = {};
    if (!form.email.trim()) validation.email = 'Nhập email đăng nhập.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) validation.email = 'Nhập email đúng định dạng, ví dụ ten@congty.vn.';
    if (form.password.length < 6) validation.password = 'Mật khẩu phải có ít nhất 6 ký tự.';
    setErrors(validation);
    setServerError('');
    if (Object.keys(validation).length) { void focusFirstError(validation, { order: ['email','password'] }); return; }
    try { await createMutation.mutateAsync(form); }
    catch (error) { setServerError(actionErrorMessage(error, 'Chưa xác nhận được kết quả tạo tài khoản')); return; }
    setForm({ email: '', password: '', full_name: '', phone: '' });
    setOpen(false);
  };

  return (
    <div className="container mx-auto py-6 max-md:p-3 space-y-6">
      <div className="flex items-center justify-between max-md:flex-col max-md:items-stretch max-md:gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Users className="w-6 h-6" /> Quản lý tài khoản
          </h1>
          <p className="text-muted-foreground">
            Tạo và quản lý tài khoản người dùng trong hệ thống. Chỉ super_admin có quyền truy cập.
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button>
              <UserPlus className="w-4 h-4 mr-2" /> Tạo tài khoản
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Tạo tài khoản mới</DialogTitle>
              <DialogDescription>
                Tài khoản sẽ được kích hoạt ngay. Sau khi tạo, hãy phân role + assign building
                cho user qua trang Phân quyền nhân viên.
              </DialogDescription>
            </DialogHeader>
            <form noValidate onSubmit={handleSubmit} className="space-y-3">
              <div>
                <Label htmlFor="email">Email *</Label>
                <Input
                  id="email" name="email" aria-invalid={!!errors.email} aria-describedby={errors.email ? "email-error" : undefined} type="email" required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
                {errors.email && <p role="alert" id="email-error" className="text-sm text-destructive">{errors.email}</p>}
              </div>
              <div>
                <Label htmlFor="password">Mật khẩu *</Label>
                <Input
                  id="password" name="password" aria-invalid={!!errors.password} aria-describedby={errors.password ? "password-error" : undefined} type="password" required minLength={6}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
                {errors.password && <p role="alert" id="password-error" className="text-sm text-destructive">{errors.password}</p>}
              </div>
              <div>
                <Label htmlFor="full_name">Họ tên</Label>
                <Input
                  id="full_name"
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="phone">Số điện thoại</Label>
                <Input
                  id="phone"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </div>
              {serverError && <p role="alert" className="text-sm text-destructive">{serverError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Huỷ
                </Button>
                <Button type="submit" disabled={createMutation.isPending}>
                  {createMutation.isPending ? 'Đang tạo…' : 'Tạo'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {/* Khung thẻ + tiêu đề hiện ngay; chỉ phần bảng chờ dữ liệu (khối xám dòng bảng,
          số đếm là vạch xám) — chủ chốt 02/10/2026, không chữ "Đang tải…". */}
      <Card>
        <CardHeader>
          <CardTitle>
            Danh sách tài khoản
            {usersQuery.data !== undefined ? ` (${users.length})` : isLoading ? (
              <SkeletonBar className="ml-2 inline-block h-4 align-middle" style={{ width: '2rem' }} />
            ) : null}
          </CardTitle>
          <CardDescription>
            Phân quyền chi tiết được thiết lập qua trang "Nhân viên" (assign role + building).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QueryRegion label="danh sách tài khoản và phân công" queries={[usersQuery]} skeleton="table" rows={6}>
          {isLoading ? (
            <LoadingState label="danh sách tài khoản và phân công" variant="table" rows={6} />
          ) : (
            <Table phoneCards>
              <TableHeader>
                <TableRow>
                  <TableHead>Họ tên</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>SĐT</TableHead>
                  <TableHead>Vai trò</TableHead>
                  <TableHead>Toà nhà được giao</TableHead>
                  <TableHead>Tạo lúc</TableHead>
                  {coCotDatLai && <TableHead className="text-right">Thao tác</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">{u.full_name || '-'}</TableCell>
                    <TableCell>{u.email || '-'}</TableCell>
                    <TableCell>{u.phone || '-'}</TableCell>
                    <TableCell>
                      {u.is_super_admin ? (
                        <Badge variant="default" className="gap-1">
                          <ShieldCheck className="w-3 h-3" /> Super admin
                        </Badge>
                      ) : u.assignments_count > 0 ? (
                        <Badge variant="secondary">Staff</Badge>
                      ) : (
                        <Badge variant="outline">Chưa gán</Badge>
                      )}
                    </TableCell>
                    <TableCell>{u.assignments_count}</TableCell>
                    <TableCell>
                      {new Date(u.created_at).toLocaleDateString('vi-VN')}
                    </TableCell>
                    {coCotDatLai && (
                      <TableCell className="text-right">
                        {u.id !== toiId && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Đặt lại mật khẩu cho ${tenTaiKhoan(u)}`}
                            onClick={() => setDatLaiCho({ userId: u.id, name: tenTaiKhoan(u), login: u.email })}
                          >
                            <KeyRound className="mr-1.5 h-4 w-4" />
                            Đặt lại mật khẩu
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          </QueryRegion>
        </CardContent>
      </Card>

      <ResetUserPasswordDialog
        target={datLaiCho}
        onOpenChange={(moHopThoai) => {
          if (!moHopThoai) setDatLaiCho(null);
        }}
      />
    </div>
  );
}
