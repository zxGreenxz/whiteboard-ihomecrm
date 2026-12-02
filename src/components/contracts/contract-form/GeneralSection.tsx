import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { DateInput } from "@/components/ui/date-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useWatch } from "react-hook-form";
import { ExitHoldRoomBanner } from "../ExitHoldRoomBanner";

import type { ContractFormState } from "./useContractFormState";

type GeneralSectionProps = Pick<
  ContractFormState,
  | "form"
  | "buildings"
  | "selectedBuildingId"
  | "filteredRooms"
  | "handleBuildingChange"
  | "handleRoomChange"
> & {
  buildingDisabled?: boolean;
  roomDisabled?: boolean;
  /** Hợp đồng mới (không phải sửa hợp đồng đã ký): báo phòng đang chờ khách sang nhượng. */
  exitHoldNotice?: boolean;
};

/** Theo dõi riêng phòng và ngày bắt đầu để chỉ băng báo vẽ lại khi hai ô này đổi. */
function ContractExitHoldNotice({ form }: Pick<ContractFormState, "form">) {
  const [roomId, startDate] = useWatch({ control: form.control, name: ["room_id", "start_date"] });
  return <ExitHoldRoomBanner variant="contract" roomId={roomId} startDate={startDate} />;
}

/** ===== Section 1: Thông tin chung ===== (JSX chuyển NGUYÊN VĂN) */
export function GeneralSection({
  form,
  buildings,
  selectedBuildingId,
  filteredRooms,
  handleBuildingChange,
  handleRoomChange,
  buildingDisabled = false,
  roomDisabled = false,
  exitHoldNotice = false,
}: GeneralSectionProps) {
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-foreground border-b pb-2">
        Thông tin chung
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Toà nhà */}
        <div className="space-y-2">
          <Label htmlFor="contract-building">
            Toà nhà <span className="text-destructive">*</span>
          </Label>
          <Select
            value={selectedBuildingId}
            onValueChange={value => {
              // Async option mounting may emit an empty value. There is no
              // explicit clear option, and a saved draft's building is fixed.
              if (buildingDisabled || !value) return;
              handleBuildingChange(value);
            }}
            disabled={buildingDisabled}
          >
            <SelectTrigger id="contract-building">
              <SelectValue placeholder="Chọn toà nhà" />
            </SelectTrigger>
            <SelectContent>
              {buildings.map((b: any) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Phòng */}
        <FormField
          control={form.control}
          name="room_id"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                Phòng <span className="text-destructive">*</span>
              </FormLabel>
              <Select
                value={field.value}
                onValueChange={(val) => {
                  if (roomDisabled || !val) return;
                  handleRoomChange(val);
                  field.onChange(val);
                }}
                disabled={roomDisabled || !selectedBuildingId}
              >
                <FormControl>
                  <SelectTrigger ref={field.ref} onBlur={field.onBlur}>
                    <SelectValue placeholder="Chọn phòng" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {/* Phòng RESERVED (đã cọc giữ chỗ) VẪN chọn được để ký HĐ cho
                      người đã cọc — chỉ gắn nhãn "Đã cọc" để nhận biết. */}
                  {filteredRooms.map((r: any) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                      {r.status === "RESERVED" ? " · Đã cọc" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

      </div>

      {exitHoldNotice && <ContractExitHoldNotice form={form} />}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Ngày ký */}
        <FormField
          control={form.control}
          name="signed_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Ngày ký</FormLabel>
              <FormControl>
                <DateInput
                  ref={field.ref}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Ngày bắt đầu */}
        <FormField
          control={form.control}
          name="start_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                Ngày bắt đầu <span className="text-destructive">*</span>
              </FormLabel>
              <FormControl>
                <DateInput
                  ref={field.ref}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Hạn hợp đồng */}
        <FormField
          control={form.control}
          name="end_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                Hạn hợp đồng <span className="text-destructive">*</span>
              </FormLabel>
              <FormControl>
                <DateInput
                  ref={field.ref}
                  value={field.value}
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

      {/* Ghi chú */}
      <FormField
        control={form.control}
        name="notes"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Ghi chú</FormLabel>
            <FormControl>
              <Textarea
                placeholder="Ghi chú hợp đồng..."
                rows={2}
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}
