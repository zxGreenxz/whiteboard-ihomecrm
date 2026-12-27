import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TestMediaPlaceholder } from "@/components/ui/test-media-placeholder";
import { useAuth } from "@/hooks/useAuth";
import { useSignedUrlQuery } from "@/hooks/useSignedUrl";
import { supabase } from "@/integrations/supabase/client";
import { isPdfAttachment } from "@/lib/postingEvidenceItems";
import { getPublicUrl } from "@/lib/storage";
import { isUnavailableTestMedia } from "@/lib/storage/testMedia";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const web = /^(?:https?:\/\/|blob:)/i;
const unknownFile = <span className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">Không xác định được tệp công việc.</span>;

type SourceProps = { url: string; jobId?: string; children: (url: string) => ReactNode };

// complete_job_v1 đôi khi chỉ lưu khoá. Đối chiếu một lần cho mọi ảnh của việc,
// giống useJourneyJobPhotos. Chỉ đổi giá trị lúc xem, không sửa attachments khi lưu.
function RelativePhoto({ url, jobId, children }: SourceProps & { jobId: string }) {
  const viewer = useAuth();
  const photos = useQuery({
    queryKey: ["jobs", "photo-paths", viewer.data?.id, jobId],
    enabled: !!viewer.data?.id,
    staleTime: 60_000,
    retry: false,
    meta: { errorDisplay: "inline" },
    queryFn: async () => {
      const { data, error } = await supabase.from("job_photos").select("storage_path").eq("job_id", jobId);
      if (error) throw error;
      return data;
    },
  });
  if (photos.isError) return (
    <button type="button" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900"
      disabled={photos.isFetching} onClick={event => { event.stopPropagation(); void photos.refetch(); }}>
      Không kiểm tra được ảnh · Thử lại
    </button>
  );
  if (viewer.isPending || (photos.isFetching && !photos.data)) return <span className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-700">Đang kiểm tra ảnh…</span>;
  if (!photos.data?.some(photo => photo.storage_path === url)) return unknownFile;
  return <>{children(getPublicUrl("job-attachments", url))}</>;
}

export function JobAttachmentSource(props: SourceProps) {
  const { url, jobId, children } = props;
  if (!url || typeof url !== "string") return unknownFile;
  if (web.test(url)) return <>{children(url)}</>;
  const [actor, folder, job, file, extra] = url.split("/");
  if (!jobId || job !== jobId || !uuid.test(job) || folder !== "jobs" || !actor || !uuid.test(actor) ||
      !file || file === "." || file === ".." || !/^[A-Za-z0-9._-]{1,120}$/.test(file) || extra !== undefined) return unknownFile;
  return <RelativePhoto {...props} jobId={jobId} />;
}

type LinkProps = { url: string; className: string; alt: string; jobId?: string };

/** Tệp đã lưu khi giao việc hoặc báo kết quả. Không mở đường dẫn chưa ký khi ký lỗi. */
export function JobAttachmentLink({ jobId, url, ...props }: LinkProps) {
  return <JobAttachmentSource jobId={jobId} url={url}>
    {source => <SignedLink url={source} {...props} />}
  </JobAttachmentSource>;
}

function SignedLink({ url, className, alt }: LinkProps) {
  const { data: src, isError, isFetching, refetch } = useSignedUrlQuery(url, undefined, { errorDisplay: "inline" });
  const [broken, setBroken] = useState<string>();
  if (isUnavailableTestMedia(url)) return <TestMediaPlaceholder className={className} />;

  const unsigned = src === url && url.includes("/object/public/job-attachments/");
  if (isError || unsigned || (src && (broken === src || !web.test(src)))) {
    return (
      <button type="button" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900"
        disabled={isFetching} onClick={async () => { await refetch(); setBroken(undefined); }}>
        {isFetching ? "Đang tải lại…" : "Không mở được tệp · Thử lại"}
      </button>
    );
  }
  if (!src) return <span className="text-xs text-slate-500">Đang tải tệp…</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer"
      className="inline-flex items-center justify-center text-xs font-medium text-blue-700">
      {isPdfAttachment(url) ? "Mở PDF" : (
        <img className={className} src={src} alt={alt} onError={() => setBroken(src)} />
      )}
    </a>
  );
}
