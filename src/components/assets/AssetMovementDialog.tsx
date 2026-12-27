import { canUse } from "@/lib/permissionCheck";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { useCreateAssetMovement } from "@/hooks/useAssets";
import { useAssets } from "@/hooks/useAssets";
import { useRooms } from "@/hooks/useRooms";
import { getSessionUser } from "@/lib/authSession";
import { todayISO } from '@/lib/collect';
import { focusFirstError } from "@/lib/formErrors";
import {recordWriteMessage} from "@/lib/recordWriteOutcome";

const movementSchema = z.object({
  asset_id: z.string().min(1, "Phải chọn tài sản"),
  from_room_id: z.string().optional(),
  to_room_id: z.string().min(1, "Phải chọn căn hộ đích"),
  quantity: z.number().int("Số lượng phải là số nguyên").min(1, "Số lượng phải >= 1"),
  movement_date: z.string().min(1, "Ngày di chuyển là bắt buộc"),
  reason: z.string().optional(),
}).refine((row) => !row.from_room_id || row.from_room_id !== row.to_room_id, {
  path: ["to_room_id"],
  message: "Phòng đích phải khác phòng nguồn",
});

type MovementFormValues = z.infer<typeof movementSchema>;

interface AssetMovementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AssetMovementDialog({ open, onOpenChange }: AssetMovementDialogProps) {
  // Đợt 9 (luật 5): ghi di chuyển dùng mã do trình duyệt sinh, bấm lại gửi đúng mã cũ nên kết quả chưa rõ không khoá hộp.
  const createMovement = useCreateAssetMovement();
  const { data: perms } = useMyPermissions();
  const { selectedOrganizationId: org } = useOrganization();
  const allowed = (building?: string | null) => canUse(perms, "assets", "move", building) && canUse(perms, "assets", "create", building);
  const assetsQuery = useAssets(undefined, open);
  const assets = (assetsQuery.data ?? []).filter(asset => asset.organization_id === org && allowed(asset.building_id));
  const roomsQuery=useRooms(undefined, { enabled: open });
  const rooms = (roomsQuery.data ?? []).filter(room => "organization_id" in room && room.organization_id === org && allowed(room.building_id));
  const sources=[assetsQuery,roomsQuery];
  const sourceBlocked=sources.some(query=>query.isError||query.isLoading);

  const form = useForm<MovementFormValues>({
    resolver: zodResolver(movementSchema),
    defaultValues: {
      asset_id: "",
      from_room_id: "",
      to_room_id: "",
      quantity: 1,
      movement_date: todayISO(),
      reason: "",
    },
  });

  const selectedAssetId = form.watch("asset_id");
  const selectedAsset = assets.find(a => a.id === selectedAssetId);

  const onSubmit = async (data: MovementFormValues) => {
    if(sourceBlocked)return;
    form.clearErrors('root.server');
    const source = rooms.find((room) => room.id === data.from_room_id);
    const destination = rooms.find((room) => room.id === data.to_room_id);
    if (!selectedAsset || !destination || (data.from_room_id && !source)) {
      form.setError("root.server", { message: "Dữ liệu tài sản hoặc phòng đã đổi. Vui lòng chọn lại." });
      return;
    }
    if (selectedAsset.quantity != null && data.quantity > selectedAsset.quantity) {
      form.setError("quantity", { message: `Tài sản này có tổng cộng ${selectedAsset.quantity} đơn vị.` });
      return;
    }
    if (selectedAsset.room_id && selectedAsset.room_id !== data.from_room_id &&
        !window.confirm("Phòng nguồn khác vị trí hiện tại của tài sản. Ghi lịch sử từ " +
          (source ? [source.building?.name, source.name].filter(Boolean).join(" · ") : "Kho/Khác") + "?")) return;
    try {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');

      await createMovement.mutateAsync({
        asset_id: data.asset_id,
        from_room_id: data.from_room_id || null,
        to_room_id: data.to_room_id,
        quantity: data.quantity,
        movement_date: data.movement_date,
        from_location: source?.name ?? null,
        to_location: destination.name,
        reason: data.reason || null,
        user_id: user.id,
      });
      form.reset();
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to create movement:", error);
      form.setError('root.server', { type: 'server', message: recordWriteMessage(error,'ghi nhận di chuyển tài sản') });
    }
  };

  return (
    <Dialog open={open} onOpenChange={value=>{if(!form.formState.isSubmitting)onOpenChange(value);}}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl max-md:max-h-[92dvh] max-md:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Di chuyển tài sản</DialogTitle>
          <DialogDescription>Chỉ ghi lịch sử di chuyển. Để đổi vị trí hiện tại, hãy sửa thông tin tài sản.</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit, errors => { void focusFirstError(errors); })} className="space-y-4">
            {form.formState.errors.root?.server?.message && <p role="alert" className="text-sm text-destructive">{form.formState.errors.root.server.message}</p>}
            {sourceBlocked && <div role="alert" className="rounded border border-destructive p-3 text-sm">Chưa tải đủ dữ liệu tài sản. Tải lại trước khi lưu.<Button type="button" variant="outline" onClick={()=>{for(const query of sources)void query.refetch();}}>Tải lại dữ liệu</Button></div>}
            <fieldset disabled={sourceBlocked || form.formState.isSubmitting} className="space-y-4">
            <FormField
              control={form.control}
              name="asset_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Tài sản *</FormLabel>
                  <Select onValueChange={(id) => {
                    field.onChange(id);
                    const asset = assets.find((a) => a.id === id);
                    form.setValue("from_room_id", asset?.room_id ?? "");
                    form.setValue("to_room_id", "");
                    form.clearErrors(["quantity", "to_room_id"]);
                  }} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Chọn tài sản" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {assets.map((asset) => (
                        <SelectItem key={asset.id} value={asset.id}>
                          {asset.code ? `[${asset.code}] ` : ""}{asset.name}
                          {asset.room && ` - ${asset.room.name}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="from_room_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Từ căn hộ</FormLabel>
                    <Select onValueChange={(id) => field.onChange(id === "warehouse" ? "" : id)} value={field.value || "warehouse"}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Chọn phòng nguồn" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="warehouse">Kho/Khác</SelectItem>
                        {rooms.map((room) => (
                          <SelectItem key={room.id} value={room.id}>
                            {room.building?.name} - {room.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="to_room_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Đến căn hộ *</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Chọn căn hộ" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {rooms.map((room) => (
                          <SelectItem key={room.id} value={room.id}>
                            {room.building?.name} - {room.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Số lượng *{selectedAsset?.quantity != null && ` (tổng ${selectedAsset.quantity})`}</FormLabel>
                    <FormControl>
                      <NumberInput
                        min={1}
                        value={field.value}
                        onChange={(v) => field.onChange(v || 1)}
                        onBlur={field.onBlur}
                        name={field.name}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="movement_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Ngày di chuyển *</FormLabel>
                    <FormControl>
                      <DateInput
                        value={field.value || ''}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Lý do</FormLabel>
                  <FormControl>
                    <Textarea {...field} placeholder="Lý do di chuyển..." className="min-h-[60px]" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            </fieldset>
            <div className="flex justify-end gap-3 pt-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Hủy
              </Button>
              <Button type="submit" disabled={sourceBlocked || form.formState.isSubmitting || createMovement.isPending}>
                {createMovement.isPending ? "Đang ghi nhận..." : "Ghi nhận di chuyển"}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
