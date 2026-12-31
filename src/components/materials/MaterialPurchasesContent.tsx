import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Pencil, Trash2, MoreHorizontal, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import MaterialPurchaseFormDialog from '@/components/materials/MaterialPurchaseFormDialog';
import {
  useMaterialPurchases,
  useDeleteMaterialPurchase,
  type MaterialPurchaseWithItems,
} from '@/hooks/useMaterialPurchases';
import { format } from 'date-fns';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { useMaterialFlowAccess } from '@/hooks/materials/useMaterialFlow';
import { useReceiptSave } from '@/components/materials/flow/useReceiptSave';
import { deferDialog } from '@/lib/deferDialog';
import { formatVND } from '@/lib/utils';
const VoucherReceiptDialog = deferDialog(() => import('@/components/materials/flow/VoucherReceiptDialog'));

type PurchaseAction = (purchase: MaterialPurchaseWithItems) => void;

function PurchasesTable({ onEdit, onRemove }: { onEdit: PurchaseAction; onRemove: PurchaseAction }) {
  const purchasesQuery = useMaterialPurchases();
  const { data: purchases = [], isLoading } = purchasesQuery;
  const flowAccess = useMaterialFlowAccess();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <Card>
      <CardContent className="p-0">
        <QueryRegion label="danh sách phiếu nhập vật tư" queries={[purchasesQuery]} skeleton="table" rows={6}>
          <p className="px-4 py-2 text-sm text-muted-foreground">Tổng cộng {purchases.length} phiếu nhập</p>
          <Table phoneCards>
            <TableHeader>
              <TableRow>
                <TableHead data-label="Chi tiết" className="w-8" />
                <TableHead>Mã phiếu</TableHead>
                <TableHead>Ngày nhập</TableHead>
                <TableHead>Nhà cung cấp</TableHead>
                <TableHead className="text-right">Tổng tiền</TableHead>
                <TableHead>Ghi chú</TableHead>
                <TableHead className="w-[60px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableRow>
                  <TableCell colSpan={7} className="p-0">
                    <LoadingState label="phiếu nhập" variant="table" rows={4} />
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && purchases.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                    Chưa có phiếu nhập. Bấm "Thêm phiếu nhập" để bắt đầu.
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && purchases.map((p) => (
                  <Fragment key={p.id}>
                    <TableRow className="hover:bg-muted/40">
                      <TableCell>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6"
                          onClick={() => toggleExpanded(p.id)}
                        >
                          {expanded.has(p.id) ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                        </Button>
                      </TableCell>
                      <TableCell className="font-mono text-sm">
                        {p.code}
                        {p.income_expense_id && (
                          <Link to={`/income-expense/voucher/${p.income_expense_id}`} className="ml-2 font-sans text-xs text-primary hover:underline">
                            Từ phiếu chi
                          </Link>
                        )}
                      </TableCell>
                      <TableCell>{format(new Date(p.purchase_date), 'dd/MM/yyyy')}</TableCell>
                      <TableCell>{p.supplier?.name ?? p.vendor_name ?? '—'}</TableCell>
                      <TableCell className="text-right font-mono">
                        {formatVND(Number(p.total))}
                      </TableCell>
                      <TableCell className="text-muted-foreground truncate max-w-[280px]">
                        {p.notes ?? '—'}
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="icon" variant="ghost" className="h-7 w-7">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              disabled={Boolean(p.income_expense_id) && !flowAccess.canEdit}
                              onClick={() => onEdit(p)}
                            >
                              <Pencil className="h-3.5 w-3.5 mr-2" /> Sửa
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-red-600 focus:text-red-600"
                              disabled={Boolean(p.income_expense_id) && !flowAccess.canDelete}
                              onClick={() => onRemove(p)}
                            >
                              <Trash2 className="h-3.5 w-3.5 mr-2" /> {p.income_expense_id ? 'Gỡ khỏi kho' : 'Xoá'}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                    {expanded.has(p.id) && (
                      <TableRow>
                        <TableCell colSpan={7} className="p-0 bg-muted/30">
                          <div className="px-6 py-3">
                            <div className="text-xs text-muted-foreground uppercase mb-2 font-semibold">
                              Chi tiết phiếu nhập
                            </div>
                            <div className="overflow-x-auto border rounded bg-background">
                              <Table phoneCards>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Vật tư</TableHead>
                                    <TableHead className="text-right">Số lượng</TableHead>
                                    <TableHead className="text-right">Đơn giá</TableHead>
                                    <TableHead className="text-right">Thành tiền</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {p.items.length === 0 ? (
                                    <TableRow>
                                      <TableCell colSpan={4} className="text-muted-foreground text-center py-4">
                                        Phiếu này chưa có dòng nào.
                                      </TableCell>
                                    </TableRow>
                                  ) : (
                                    p.items.map((it) => (
                                      <TableRow key={it.id}>
                                        <TableCell>
                                          {it.material?.name ?? '(đã xoá)'}
                                          <span className="text-muted-foreground text-xs ml-1">
                                            {it.material?.unit ? `(${it.material.unit})` : ''}
                                          </span>
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                          {Number(it.quantity).toLocaleString('vi-VN')}
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                          {Number(it.unit_price).toLocaleString('vi-VN')}
                                        </TableCell>
                                        <TableCell className="text-right font-mono">
                                          {Number(it.line_total).toLocaleString('vi-VN')}
                                        </TableCell>
                                      </TableRow>
                                    ))
                                  )}
                                </TableBody>
                              </Table>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
              ))}
            </TableBody>
          </Table>
        </QueryRegion>
      </CardContent>
    </Card>
  );
}

function UnreceiveDialog({ target, onClose }: { target: MaterialPurchaseWithItems; onClose: () => void }) {
  const { remove } = useReceiptSave();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function unreceive() {
    if (removing || !target.income_expense_id) return;
    setError(null);
    setRemoving(true);
    try {
      await remove({ voucherId: target.income_expense_id, purchaseId: target.id });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa gỡ được vật tư khỏi kho.');
      setRemoving(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !removing && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Gỡ vật tư khỏi kho?</AlertDialogTitle>
          <AlertDialogDescription>Hệ thống sẽ trả lại tồn kho và phần đã ghi dùng ngay của phiếu này.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Huỷ</AlertDialogCancel>
          <Button type="button" disabled={removing} onClick={unreceive}>Gỡ khỏi kho</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function MaterialPurchasesContent() {
  const deleteMut = useDeleteMaterialPurchase();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MaterialPurchaseWithItems | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MaterialPurchaseWithItems | null>(null);
  const [flowEditId, setFlowEditId] = useState<string | null>(null);
  const [unreceiveTarget, setUnreceiveTarget] = useState<MaterialPurchaseWithItems | null>(null);

  function editPurchase(purchase: MaterialPurchaseWithItems | null) {
    if (purchase?.income_expense_id) {
      setFlowEditId(purchase.income_expense_id);
      return;
    }
    setEditing(purchase);
    setFormOpen(true);
  }

  function removePurchase(purchase: MaterialPurchaseWithItems) {
    if (purchase.income_expense_id) setUnreceiveTarget(purchase);
    else setDeleteTarget(purchase);
  }

  // Nút thêm phiếu hiện ngay; chỉ bảng chờ dữ liệu (dòng bảng xám) — chủ chốt 02/10/2026.
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => editPurchase(null)} className="gap-1.5">
          <Plus className="h-4 w-4" />
          Thêm phiếu nhập
        </Button>
      </div>

      <PurchasesTable onEdit={editPurchase} onRemove={removePurchase} />

      <MaterialPurchaseFormDialog open={formOpen} onOpenChange={setFormOpen} editing={editing} />
      {flowEditId && <VoucherReceiptDialog voucherIds={[flowEditId]} open onOpenChange={(next) => !next && setFlowEditId(null)} />}

      {unreceiveTarget && <UnreceiveDialog target={unreceiveTarget} onClose={() => setUnreceiveTarget(null)} />}

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xoá phiếu nhập {deleteTarget?.code}?</AlertDialogTitle>
            <AlertDialogDescription>
              Tồn kho và giá vốn trung bình của vật tư sẽ được tính lại tự động sau khi xoá.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={async () => {
                if (!deleteTarget) return;
                await deleteMut.mutateAsync(deleteTarget.id);
                setDeleteTarget(null);
              }}
            >
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
