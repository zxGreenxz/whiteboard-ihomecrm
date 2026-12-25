import { toast } from "sonner";
import { roomShareUrl } from "@/lib/publicLinks";

export async function copyRoomShareLink(token: string) {
  try {
    await navigator.clipboard.writeText(roomShareUrl(token));
    toast.success("Đã copy link — dán gửi khách ngay");
  } catch {
    toast.error("Trình duyệt chặn copy — hãy copy thủ công");
  }
}
