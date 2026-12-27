import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BellRing, Copy, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { crmWebOrigin } from "@/lib/mobileRuntime";
import { getSessionUserId } from "@/lib/authSession";

const devicePath = "/account/notifications?tab=device";

export function DeviceCount({ count }: { count?: number }) {
  if (count === undefined) return null;
  return (
    <span className={"block text-xs font-normal " + (count ? "text-muted-foreground" : "text-amber-800 dark:text-amber-300")}>
      {count ? count + " thiết bị" : "Chưa có thiết bị"}
    </span>
  );
}

export function DeviceGuide({ refresh }: { refresh: () => void }) {
  const [copied, setCopied] = useState<"yes" | "manual" | null>(null);
  const url = new URL(devicePath, crmWebOrigin()).href;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("manual");
    }
  }
  return (
    <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
      <p className="font-semibold">Chưa có thiết bị nhận thông báo đẩy</p>
      <p>Chia sẻ liên kết để thành viên tự đăng nhập, bật thông báo và cấp quyền trên máy muốn nhận.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          <Copy className="mr-2 h-4 w-4" />Sao chép liên kết bật thông báo
        </Button>
        <Button variant="ghost" size="sm" onClick={refresh}>
          <RefreshCw className="mr-2 h-4 w-4" />Kiểm tra lại thiết bị
        </Button>
      </div>
      {copied && <p role="status" className="break-all text-xs">
        {copied === "yes" ? "Đã sao chép liên kết." : <>Sao chép thủ công <span className="select-all">{url}</span></>}
      </p>}
    </div>
  );
}

/** Chỉ đếm đăng ký của chính tài khoản. Việc xin quyền phải do người dùng chủ động. */
export function PushSetupNotice({ menu = false, openDevice }: { menu?: boolean; openDevice?: () => void }) {
  const { data: user } = useAuth();
  const actor = user?.id;
  const query = useQuery({
    queryKey: ["my-push-devices", "setup", actor],
    enabled: !!actor,
    retry: false,
    staleTime: 30_000,
    meta: { label: "thiết bị nhận thông báo", errorDisplay: "inline" },
    queryFn: async () => {
      if (!actor || await getSessionUserId() !== actor) return null;
      const { count, error } = await supabase.from("push_subscriptions")
        .select("id", { count: "exact", head: true }).eq("user_id", actor).eq("is_active", true);
      if (error) throw error;
      return count;
    },
  });
  if (!actor || query.isError || query.data !== 0) return null;
  if (menu) return (
    <DropdownMenuItem asChild>
      <Link to={devicePath} className="flex gap-2 text-primary">
        <BellRing className="h-4 w-4 shrink-0" />Chưa có thiết bị · Bật thông báo đẩy
      </Link>
    </DropdownMenuItem>
  );
  return (
    <div className="my-2 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
      <BellRing className="h-4 w-4 shrink-0 text-primary" />
      <p className="min-w-40 flex-1">Bạn chưa có thiết bị nhận thông báo khi đóng web.</p>
      {openDevice ? (
        <Button size="sm" onClick={openDevice}>Bật thông báo đẩy</Button>
      ) : (
        <Button size="sm" asChild><Link to={devicePath}>Bật thông báo đẩy</Link></Button>
      )}
    </div>
  );
}
