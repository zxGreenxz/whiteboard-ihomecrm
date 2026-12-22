// Nội dung một mục (chữ + tệp), dùng chung cho /luu-tru và /xem-file.
import { Download, FileText } from "lucide-react";
import { useBoxFileUrls } from "@/hooks/usePersonalBox";
import { downloadUrl, fileSizeLabel, type BoxFile } from "@/lib/personalBox";

const SHOWN_IMAGES = /^image\/(png|jpe?g|webp|gif|avif)$/u;
const LINK = /(https?:\/\/[^\s<]+)/u;

function BoxText({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">
      {text.split(LINK).map((part, index) => index % 2
        ? <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-primary underline">{part}</a>
        : part)}
    </p>
  );
}

function BoxFileView({ file, url, missing }: { file: BoxFile; url: string | undefined; missing: boolean }) {
  return (
    <div className="space-y-1">
      {url && SHOWN_IMAGES.test(file.type) && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img src={url} alt={file.name} loading="lazy" className="max-h-80 max-w-full rounded-lg object-contain" />
        </a>
      )}
      {url && file.type.startsWith("video/") && <video src={url} controls preload="metadata" className="max-h-80 max-w-full rounded-lg" />}
      {url && file.type.startsWith("audio/") && <audio src={url} controls preload="metadata" className="w-full" />}
      <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-background p-2">
        <FileText className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.name}>{file.name}</p>
          <p className="text-xs text-muted-foreground">{missing ? "Không mở được tệp này. Tệp đã bị xoá hoặc đã ngừng chia sẻ." : fileSizeLabel(file.size)}</p>
        </div>
        {url && (
          <a href={downloadUrl(url, file.name)} aria-label={`Tải ${file.name}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md hover:bg-muted">
            <Download className="h-5 w-5" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
}

export function BoxContent({ scope, body, files, session }: { scope: string; body: string; files: BoxFile[]; session?: string }) {
  const urls = useBoxFileUrls(scope, files, session);
  return (
    <div className="space-y-2">
      {body && <BoxText text={body} />}
      {files.map((file) => <BoxFileView key={file.path} file={file} url={urls.data?.[file.path]} missing={urls.isSuccess && !urls.data[file.path]} />)}
      {urls.isError && (
        <button type="button" className="text-sm text-destructive underline" onClick={() => void urls.refetch()}>Chưa mở được tệp — bấm để thử lại</button>
      )}
    </div>
  );
}
