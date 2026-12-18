import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useAuth } from "@/hooks/useAuth";
import { countWorkAI } from "@/lib/workAI";

export default function WorkAIEntry() {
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
  return (
    <>
      <Link
        to="/my-day/so-ngay"
        className="mb-2 flex min-h-12 items-center justify-between rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white"
      >
        Sổ ngày · Việc và khung giờ <span aria-hidden="true">→</span>
      </Link>
      <Link
        to="/my-day/ai"
        className="mb-2 flex min-h-11 items-center gap-2 rounded-xl border border-teal-100 bg-white px-4 text-sm font-semibold text-teal-800"
      >
        <Sparkles size={16} />
        <span className="flex-1">
          {query.data ? query.data + " gợi ý việc từ Zalo" : "Gợi ý và đánh giá AI"}
        </span>
        <span aria-hidden="true">→</span>
      </Link>
    </>
  );
}
