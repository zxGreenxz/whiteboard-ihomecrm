import { isRoomVideo } from '@/lib/roomMedia';
import { testMediaSource } from '@/lib/storage/testMedia';
import { StorageImage } from "@/components/ui/storage-image";
import { Button } from "@/components/ui/button";
import ImageUploadZone from "@/components/customers/ImageUploadZone";
import { X, ArrowLeft, ArrowRight, Star } from "lucide-react";
import { useRef } from "react";

/**
 * Editor mảng ảnh: hiển thị grid ảnh hiện có (xoá / sắp xếp / đặt ảnh bìa) + 1 ô
 * upload (luôn rỗng để thêm tiếp). Thứ tự mảng = thứ tự hiển thị; phần tử đầu = ảnh bìa.
 * Tái dùng cho cả phòng và toà nhà. Ảnh lưu dạng URL công khai (bucket room-sale-images).
 */
export default function SaleImageManager({
  value, onChange, bucket = "room-sale-images", disabled = false, onUploadingChange, allowRoomVideo = false,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  bucket?: string;
  allowRoomVideo?: boolean;
  disabled?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const imgs = value ?? [];
  const coverIndex = imgs.findIndex(url => !isRoomVideo(url));
  const latest = useRef(imgs);
  latest.current = imgs;

  const removeAt = (i: number) => onChange(imgs.filter((_, idx) => idx !== i));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    const from = imgs[i], to = imgs[j];
    if (from === undefined || to === undefined) return;
    const next = [...imgs];
    [next[i], next[j]] = [to, from];
    onChange(next);
  };
  const toFront = (i: number) => {
    if (i === 0) return;
    const next = [...imgs];
    const [x] = next.splice(i, 1);
    if (x === undefined) return;
    next.unshift(x);
    onChange(next);
  };

  return (
    <div className="space-y-3">
      {imgs.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          {imgs.map((url, i) => (
            <div key={url + i} className={`relative group self-start rounded-lg border overflow-hidden ${isRoomVideo(url) ? 'col-span-2' : ''}`}>
              {isRoomVideo(url) ? <video src={testMediaSource(url)} controls playsInline preload="metadata" className="w-full h-40 bg-black object-contain" aria-label={`Video phòng ${i + 1}`} /> : <StorageImage value={url} alt={`Ảnh ${i + 1}`} className="w-full h-28 object-cover" />}
              {i === coverIndex && (
                <span className="absolute top-1 left-1 text-[10px] bg-primary text-primary-foreground rounded px-1.5 py-0.5">
                  Ảnh bìa
                </span>
              )}
              <div className={`flex justify-center gap-1 py-0.5 ${isRoomVideo(url)
                ? "bg-slate-800"
                : "absolute inset-x-0 bottom-0 bg-black/45 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition"}`}>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-white hover:text-white hover:bg-white/20"
                  title="Sang trái" onClick={() => move(i, -1)} disabled={disabled || i === 0}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-white hover:text-white hover:bg-white/20"
                  title="Đặt làm ảnh bìa" onClick={() => toFront(i)} disabled={disabled || isRoomVideo(url) || i === coverIndex}>
                  <Star className="h-3.5 w-3.5" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-white hover:text-white hover:bg-white/20"
                  title="Sang phải" onClick={() => move(i, 1)} disabled={disabled || i === imgs.length - 1}>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
              <button type="button" disabled={disabled} onClick={() => removeAt(i)} title={isRoomVideo(url) ? "Xoá video" : "Xoá ảnh"}
                className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-1 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus:opacity-100 transition">
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <ImageUploadZone
        label={allowRoomVideo ? "Thêm ảnh hoặc video" : "Thêm ảnh"}
        value=""
        multiple
        onChange={(url) => { if (url) onChange([...latest.current, url]); }}
        onAddMany={(urls) => { if (urls.length) onChange([...latest.current, ...urls]); }}
        disabled={disabled}
        onUploadingChange={onUploadingChange}
        bucket={bucket}
        allowRoomVideo={allowRoomVideo}
        accept={allowRoomVideo ? "image/png,image/jpeg,image/jpg,image/webp,video/mp4" : "image/png,image/jpeg,image/jpg,image/webp"}
        maxSizeMB={5}
      />
    </div>
  );
}
