import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { MessageSquareText, Sparkles } from "lucide-react";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAuth } from "@/hooks/useAuth";
import { MorningSuggestions } from "./MorningSuggestions";
import { countPendingPhotos, countWorkAI } from "@/lib/workAI";

// Chỉ hẹn hai mốc đổi trạng thái trong ngày, kể cả khi người dùng để trang mở.
function useReminderDay(enabled: boolean) {
  const [day, setDay] = useState<string>();
  useEffect(() => {
    if (!enabled) return;
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      const today = new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
      const start = Date.parse(today + "T16:00:00+07:00");
      const active = now.getTime() >= start;
      setDay(active ? today : undefined);
      const next = active ? start + 8 * 3600000 : start;
      timer = window.setTimeout(refresh, next - now.getTime());
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled]);
  return enabled ? day : undefined;
}

const entryClass = (remind: boolean) =>
  "mb-2 flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold " +
  (remind
    ? "relative border-red-300 bg-red-50 py-2 text-red-800 before:pointer-events-none before:absolute before:inset-0 before:rounded-xl before:border-2 before:border-red-500 motion-safe:before:animate-pulse"
    : "border-teal-100 bg-white text-teal-800");

export default function WorkAIEntry({ owner = false }: { owner?: boolean }) {
  const { selectedOrganizationId: org } = useOrganization();
  const { data: user } = useAuth();
  const query = useQuery({
    queryKey: ["work-ai", "unread", org, user?.id],
    enabled: !!user?.id && !!org,
    staleTime: 60000,
    retry: false,
    refetchInterval: 300000,
    queryFn: () => (org ? countWorkAI(org) : 0),
  });
  const reminderDay = useReminderDay(!owner && !!org && !!user?.id);
  const photos = useQuery({
    queryKey: ["work-ai", "pending-photos", org, user?.id, reminderDay],
    enabled: !!reminderDay,
    staleTime: 60000,
    retry: false,
    refetchInterval: 300000,
    queryFn: () => (org ? countPendingPhotos(org) : 0),
  });
  const remindZalo = !!reminderDay && !query.isError && !!query.data;
  const onlyPhotos = !!reminderDay && query.data === 0 && !query.isError && !!photos.data && !photos.isError;
  return (
    <>
      <Link
        to="/my-day/so-ngay"
        className="mb-2 flex min-h-12 items-center justify-between rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white"
      >
        Sổ ngày · Việc và khung giờ <span aria-hidden="true">→</span>
      </Link>
      {!onlyPhotos && (
        <Link to="/my-day/ai?tab=zalo" className={entryClass(remindZalo)}>
          <Sparkles size={16} className={remindZalo ? "motion-safe:animate-pulse" : undefined} />
          <span className="flex-1">
            {remindZalo && "Cần cập nhật · "}
            {query.isError
              ? "Chưa tải được số gợi ý Zalo · Mở để kiểm tra"
              : query.data
                ? "Gợi ý từ Zalo · " + query.data + " đang chờ"
                : "Gợi ý từ Zalo và đánh giá AI"}
          </span>
          {!!query.data && <span className="text-xs">Xem tất cả</span>}
          <span aria-hidden="true">→</span>
        </Link>
      )}
      {reminderDay && (photos.isError || !!photos.data) && (
        <Link to="/my-day/ai?tab=photo&feedback=none" className={entryClass(!photos.isError)}>
          <MessageSquareText size={16} className={photos.isError ? undefined : "motion-safe:animate-pulse"} />
          <span className="flex-1">
            {onlyPhotos && <span className="block">Gợi ý từ Zalo và đánh giá AI</span>}
            {photos.isError
              ? "Chưa tải được số ảnh cần góp ý · Mở để kiểm tra"
              : "Cần góp ý · " + photos.data + " ảnh kiểm tra nhà"}
          </span>
          <span aria-hidden="true">→</span>
        </Link>
      )}
      {org && user?.id && !query.isError && !!query.data && (
        <MorningSuggestions key={org + user.id} org={org} actor={user.id} count={query.data} />
      )}
    </>
  );
}
