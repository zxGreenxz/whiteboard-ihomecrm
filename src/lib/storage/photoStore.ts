import type { GeofenceStatus } from '@/lib/captureWatermark';
import type { UploadImagePolicy } from '@/lib/storage';

export interface JobCaptureResult {
  file: File;
  lat: number | null;
  lng: number | null;
  distanceM: number | null;
  status: GeofenceStatus;
  /** Địa chỉ reverse-geocode từ GPS (null nếu chưa lấy được). */
  address: string | null;
  /**
   * Moc bam nut CHUP — CÙNG biến `at` đã vẽ vào watermark, nên ảnh và cột DB
   * khớp nhau by construction. Chỉ để ĐỐI CHIẾU/audit: đây là đồng hồ thiết bị,
   * giả mạo được. Tiền luôn tính theo `jobs.completion_time` do server đóng dấu
   * (trigger jobs_stamp_completion_time — migration 20260720181000).
   */
  capturedAt: string;
}

interface LocalPhoto {
  id: string;
  owner: string;
  createdAt: number;
  file: File;
}

export interface SavedPhoto extends LocalPhoto {
  kind: 'storage';
  tab: string;
  order: number;
  bucket: string;
  path: string;
  policy?: UploadImagePolicy;
  limit?: number;
  privateUntilAttached?: boolean;
  field?: string;
  capture?: JobCaptureResult;
  prepared?: boolean;
  ready?: boolean;
  unverified?: boolean;
}

export interface CrewPhoto extends LocalPhoto {
  kind: 'crew';
  note: string;
  voice?: Blob;
  upload?: { path: string; at: number };
  submitted?: boolean;
  confirmed?: boolean;
  uploading?: boolean;
}

type Entry = SavedPhoto | CrewPhoto;
const STORE = 'photos';
export const KEEP_MS = 24 * 60 * 60 * 1000;

// Giới hạn thời gian chờ cả khi Safari không trả lời open(). Không giữ kết nối
// qua lúc vào nền. Chỉ báo đã lưu sau oncomplete (hết dung lượng có thể abort).
async function transaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T) {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction | undefined;
    let done = false;
    const opening = indexedDB.open('ihome-photo-resume-v1', 1);
    const timer = setTimeout(() => {
      done = true;
      try { tx?.abort(); } catch { /* đã đóng */ }
      reject(new Error('Không mở được bộ nhớ ảnh tạm.'));
    }, 6000);
    function finish(error?: unknown) {
      done = true;
      clearTimeout(timer);
      if (error) reject(error);
    }
    opening.onupgradeneeded = () => {
      const table = opening.result.createObjectStore(STORE, { keyPath: 'id' });
      table.createIndex('owner', 'owner');
      table.createIndex('createdAt', 'createdAt');
    };
    opening.onerror = () => finish(opening.error ?? new Error('Không mở được bộ nhớ.'));
    opening.onsuccess = () => {
      const db = opening.result;
      if (done) { db.close(); return; }
      try {
        const current = db.transaction(STORE, mode);
        tx = current;
        const result = work(current.objectStore(STORE));
        current.oncomplete = () => {
          finish();
          try { resolve(result()); } catch (error) { reject(error); }
        };
        current.onabort = () => finish(current.error ?? new Error('Không ghi được ảnh tạm.'));
      } catch (error) {
        try { tx?.abort(); } catch { /* đã đóng */ }
        finish(error);
      } finally {
        db.close();
      }
    };
  });
}

// Một số phiên WebKit cho mở IndexedDB nhưng từ chối ghi Blob/File.
// Chỉ đổi cách lưu cục bộ, giữ chính xác byte, tên, loại và thời điểm.
type Binary = { bytes: ArrayBuffer; name: string; type: string; modified: number };
type Packed = (Omit<SavedPhoto, 'file' | 'capture'> & { capture?: Omit<JobCaptureResult, 'file'> & { file: Binary } }
  | Omit<CrewPhoto, 'file' | 'voice'> & { voice?: Binary }) & { file: Binary };

async function binary(blob: Blob): Promise<Binary> {
  return { bytes: await blob.arrayBuffer(), type: blob.type, name: blob instanceof File ? blob.name : 'voice',
    modified: blob instanceof File ? blob.lastModified : 0 };
}
function unpack(value: File | Blob | Binary) {
  if ('modified' in value && value.bytes instanceof ArrayBuffer) {
    return new File([value.bytes], value.name, { type: value.type, lastModified: value.modified });
  }
  if (value instanceof File) return value;
  if (value instanceof Blob) return new File([value], 'photo', { type: value.type });
  throw new Error('Không đọc được ảnh tạm.');
}
function restore(item: Packed | Entry): Entry {
  const file = unpack(item.file);
  if (item.kind === 'crew') return { ...item, file, voice: item.voice && unpack(item.voice) };
  return { ...item, file, capture: item.capture && { ...item.capture, file: unpack(item.capture.file) } };
}
function writeEntries(items: (Entry | Packed)[], signal?: AbortSignal) {
  return transaction('readwrite', store => {
    // Có thể vừa đăng xuất trong khi WebKit mở DB hoặc chuyển File thành ArrayBuffer.
    if (signal?.aborted) throw new DOMException('Đã đổi phiên', 'AbortError');
    for (const item of items) store.put(item);
    return () => undefined;
  });
}
let needsBuffers = false;
export async function savePhotos(items: Entry[], signal?: AbortSignal) {
  if (!needsBuffers) {
    try { return await writeEntries(items, signal); }
    catch (error) {
      if (signal?.aborted || !globalThis.indexedDB || (error instanceof DOMException && error.name === 'QuotaExceededError')) throw error;
    }
  }
  // Xử lý từng tệp để không đưa cả lô ảnh gốc lên RAM cùng lúc.
  for (const item of items) {
    const file = await binary(item.file);
    const packed: Packed = item.kind === 'crew'
      ? { ...item, file, voice: item.voice && await binary(item.voice) }
      : { ...item, file, capture: item.capture && { ...item.capture,
        file: item.capture.file === item.file ? file : await binary(item.capture.file) } };
    await writeEntries([packed], signal);
    needsBuffers = true;
  }
}

export function removePhotos(ids: string[]) {
  return transaction('readwrite', store => {
    for (const id of ids) store.delete(id);
    return () => undefined;
  });
}

export function listPhotos(owner: string): Promise<Entry[]> {
  return transaction('readonly', store => {
    const query = store.index('owner').openCursor(owner);
    const rows: Entry[] = [];
    query.onsuccess = () => {
      const row = query.result;
      if (!row) return;
      const item = row.value as Entry | Packed;
      if (item.createdAt > Date.now() - KEEP_MS) rows.push(restore(item));
      row.continue();
    };
    return () => rows;
  });
}

export function purgePhotos(userId?: string) {
  return transaction('readwrite', store => {
    const cursor = userId
      ? store.index('owner').openKeyCursor(IDBKeyRange.bound(userId + ':', userId + ':\uffff'))
      : store.index('createdAt').openKeyCursor(IDBKeyRange.upperBound(Date.now() - KEEP_MS));
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      store.delete(row.primaryKey);
      row.continue();
    };
    return () => undefined;
  });
}

// Hai tab có thể cùng hiển thị một biên nhận. Chỉ tab lấy được bản ghi
// trong giao dịch này mới có quyền chuyển ảnh sang biểu mẫu.
export function takeSavedPhoto(id: string, owner: string) {
  return transaction('readwrite', store => {
    const request = store.get(id);
    let found: SavedPhoto | undefined;
    request.onsuccess = () => {
      const item = request.result ? restore(request.result as Entry | Packed) : undefined;
      if (item?.owner === owner && item.kind === 'storage' && item.ready && item.createdAt > Date.now() - KEEP_MS) {
        found = item;
        store.delete(id);
      }
    };
    return () => found;
  });
}
