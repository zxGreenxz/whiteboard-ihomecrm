import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { SessionPhoto, TimelineRow } from "@/lib/staffDay";
import { getPublicUrl, parseStorageRef } from "@/lib/storage";
import { useTeamScope } from "./useStaffDay";

const steps = z.array(z.object({ key: z.string(), label: z.string() }));
const bucket = "job-attachments";

// Hành trình chỉ trả số ảnh. Đọc theo lô dưới quyền người xem, giữ thứ tự lúc
// hoàn thành và ghép nhãn theo đường dẫn (thứ tự job_photos không cố định).
async function readJobPhotos(ids: string[]) {
  const result = new Map<string, SessionPhoto[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from("jobs")
      .select("id, completion_attachments, attachments, job_types(steps), job_photos(storage_path, step_key, geofence_status)")
      .in("id", ids.slice(i, i + 100));
    if (error) throw error;
    for (const job of data) {
      const labels = new Map(steps.safeParse(job.job_types?.steps).data?.map(s => [s.key, s.label]));
      const details = new Map(job.job_photos.map(p => [p.storage_path, p]));
      const photos = new Map<string, SessionPhoto>();
      // Việc cũ có thể chỉ ghi attachments. Việc mới thường ghi cùng ảnh vào cả hai cột.
      for (const files of [job.completion_attachments, job.attachments]) {
        if (!Array.isArray(files)) continue;
        for (const file of files) {
          if (typeof file !== "string" || !file.trim() || /\.pdf([?#]|$)/i.test(file)) continue;
          const ref = parseStorageRef(file);
          if (ref ? ref.bucket !== bucket : !details.has(file)) continue;
          const key = ref?.path ?? file;
          if (photos.has(key)) continue;
          const detail = details.get(key);
          photos.set(key, {
            path: ref ? file : getPublicUrl(bucket, key),
            label: (detail?.step_key && labels.get(detail.step_key)) || `số ${photos.size + 1}`,
            geofence_status: detail?.geofence_status,
          });
        }
      }
      result.set(job.id, [...photos.values()]);
    }
  }
  return result;
}

export function useJourneyJobPhotos(rows: readonly TimelineRow[]) {
  const { org, actorId, role } = useTeamScope();
  const ids = [...new Set(rows.flatMap(row => row.photoJobId ? [row.photoJobId] : []))].sort();
  return useQuery({
    queryKey: ["staff-day", "journey-job-photos", org, actorId, role, ids],
    enabled: !!actorId && !!role && ids.length > 0,
    queryFn: () => readJobPhotos(ids),
    staleTime: 60_000,
    meta: { errorDisplay: "inline" },
  });
}
