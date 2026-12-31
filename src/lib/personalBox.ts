// =============================================================================
// Lưu trữ cá nhân (/luu-tru) và trang mở bằng ID + mật khẩu (/xem-file/<ID>) — chủ nhắn 22/12/2026.
// Mỗi nick một dòng lưu trữ riêng (tin nhắn + tệp). Bấm «Chia sẻ» mới sinh ID 3 ký tự + mật khẩu 3 ký tự.
// Server là hàng rào thật (migration 20261222152352): chặn dò mã, hết hạn, chỉ mở đúng tệp của mục được chia sẻ.
// =============================================================================
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { sanitizeStorageFileName, uploadToStorageWithDeadline } from "@/lib/storage";

export const PERSONAL_BOX_BUCKET = "personal-box";
export const PERSONAL_BOX_MAX_FILES = 10;
/** Giới hạn mỗi tệp trong kho Supabase (300 MiB, hiển thị là 300 MB trong giao diện). */
export const PERSONAL_BOX_MAX_BYTES = 300 * 1024 * 1024;
export const PERSONAL_BOX_MAX_TEXT = 20000;
export const PERSONAL_BOX_SHARE_DAYS = 7;
export const SHARED_ITEM_PATH = "/xem-file";
const SIGNED_SECONDS = 3600;

const fileSchema = z.object({ path: z.string(), name: z.string(), size: z.number().nonnegative(), type: z.string() });
export type BoxFile = z.infer<typeof fileSchema>;
const shareSchema = z.object({ code: z.string(), password: z.string(), expires_at: z.string() });
export type BoxShare = z.infer<typeof shareSchema>;
const itemSchema = z.object({ id: z.string(), body: z.string(), files: z.array(fileSchema), created_at: z.string(), share: shareSchema.nullable() });
export type BoxItem = z.infer<typeof itemSchema>;
const listSchema = z.object({ total: z.number(), items: z.array(itemSchema) });
const attemptSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("TICKET"), ticket: z.string() }),
  z.object({ status: z.literal("INVALID") }),
  z.object({ status: z.literal("LOCKED"), wait: z.enum(["SHORT", "DAY"]) }),
]);
const sharedSchema = z.object({ id: z.string(), body: z.string(), files: z.array(fileSchema), created_at: z.string(), expires_at: z.string() });
export interface SharedItem { status: "OK"; session: string; item: z.infer<typeof sharedSchema> }
export type OpenSharedResult = SharedItem | { status: "INVALID" } | { status: "LOCKED"; wait: "SHORT" | "DAY" };

interface RpcError { code?: string; message: string }
type RpcCall = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;
/** Ranh giới kiểu: dữ liệu trả về luôn qua zod ở `call`. */
const rpc: RpcCall = (name, args) => (supabase.rpc as unknown as RpcCall)(name, args);

function boxError(error: RpcError): Error {
  if (error.code === "42501") return new Error("Nick này không dùng được phần lưu trữ.");
  if (error.code === "22023" || error.code === "P0001") return new Error(error.message);
  if (!error.code) return new Error("Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.");
  return new Error("Máy chủ chưa xử lý được. Vui lòng thử lại.");
}
async function call<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const { data, error } = await rpc(name, args);
  if (error) throw boxError(error);
  return schema.parse(data);
}

export const listBox = (limit: number) => call("personal_box_items_v1", { p_limit: limit }, listSchema);
export const shareBoxItem = (id: string, days: number | null) => call("personal_box_share_v1", { p_id: id, p_days: days }, itemSchema);

/** Tệp đang chờ gửi. `path` có giá trị = đã nằm trong kho, gửi lại không tải lần nữa. */
export interface DraftFile { key: string; file: File; path?: string }

/** Gửi một mục. Lỗi giữa chừng thì gọi lại với cùng `id` và cùng `files`: phần đã tải giữ nguyên, không tạo mục đôi. */
export async function sendBoxItem(input: { userId: string; id: string; body: string; files: DraftFile[]; onProgress(done: number): void }): Promise<BoxItem> {
  for (const [index, draft] of input.files.entries()) {
    input.onProgress(index);
    if (draft.path) continue;
    const path = `${input.userId}/${input.id}/${crypto.randomUUID().slice(0, 8)}-${sanitizeStorageFileName(draft.file.name)}`;
    const { error } = await uploadToStorageWithDeadline(PERSONAL_BOX_BUCKET, path, draft.file, {
      contentType: draft.file.type || "application/octet-stream", cacheControl: "3600", upsert: false,
    });
    if (error) throw new Error(`Chưa gửi được «${draft.file.name}». Kiểm tra mạng rồi bấm gửi lại.`);
    draft.path = path;
  }
  return call("personal_box_add_v1", {
    p_id: input.id, p_body: input.body, p_files: input.files.map((draft) => ({ path: draft.path, name: draft.file.name })),
  }, itemSchema);
}

/** Bỏ một tệp khỏi ô soạn: nếu lần gửi hỏng trước đó đã tải nó lên thì dọn luôn trong kho. */
export async function discardDraftFile(draft: DraftFile): Promise<void> {
  if (!draft.path) return;
  const { error } = await supabase.storage.from(PERSONAL_BOX_BUCKET).remove([draft.path]);
  if (error) console.warn("[luu-tru] chưa dọn được tệp đã bỏ:", error.message);
}

/** Xoá tệp trước, xoá mục sau: hỏng giữa chừng thì mục còn đó để bấm xoá lại, không để tệp mồ côi. */
export async function deleteBoxItem(item: BoxItem): Promise<void> {
  if (item.files.length) {
    const { error } = await supabase.storage.from(PERSONAL_BOX_BUCKET).remove(item.files.map((file) => file.path));
    if (error) throw new Error("Chưa xoá được tệp. Vui lòng thử lại.");
  }
  await call("personal_box_delete_v1", { p_id: item.id }, z.object({ status: z.literal("OK") }));
}

/** Link tạm (1 giờ) theo đường dẫn tệp. `session` = phiên của người mở bằng ID + mật khẩu. */
export async function signBoxFiles(paths: string[], session?: string): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const bucket = supabase.storage.from(PERSONAL_BOX_BUCKET);
  if (session) bucket.setHeader("x-box-session", session);
  const { data, error } = await bucket.createSignedUrls(paths, SIGNED_SECONDS);
  if (error) throw new Error("Chưa mở được tệp. Vui lòng thử lại.");
  return Object.fromEntries(data.flatMap((row) => (row.path && row.signedUrl ? [[row.path, row.signedUrl]] : [])));
}

/**
 * Bỏ trống mật khẩu = thử mở bằng nick đang đăng nhập (đúng nick người chia sẻ thì vào thẳng).
 * Hai bước có chủ đích: bước một chỉ trả vé, kết quả đọc ở bước hai — xem đầu migration.
 */
export async function openShared(code: string, password: string): Promise<OpenSharedResult> {
  const attempt = await call("personal_box_open_v1", { p_code: code, p_password: password }, attemptSchema);
  if (attempt.status !== "TICKET") return attempt;
  const item = await call("personal_box_shared_v1", { p_ticket: attempt.ticket }, sharedSchema.nullable());
  return item ? { status: "OK", session: attempt.ticket, item } : { status: "INVALID" };
}

export const normalizeCode = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/gu, "").slice(0, 3);
export const sharedItemLink = (code: string) => `${window.location.origin}${SHARED_ITEM_PATH}/${code}`;
export const shareMessage = (share: BoxShare) => `${sharedItemLink(share.code)}\nID: ${share.code}\nMật khẩu: ${share.password}`;
export const downloadUrl = (url: string, name: string) => `${url}&download=${encodeURIComponent(name)}`;
export const fileSizeLabel = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export const boxTimeLabel = (value: string) =>
  new Date(value).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });
