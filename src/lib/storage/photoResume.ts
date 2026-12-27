import { toast } from 'sonner';
import { takeSavedPhoto, listPhotos, purgePhotos, removePhotos, savePhotos, type SavedPhoto } from './photoStore';
import { importInBackground } from '../chunkReload';
import { uploadAbortError } from '../uploadAbortError';

type Start = Pick<SavedPhoto, 'bucket' | 'path' | 'file' | 'policy' | 'limit' | 'field' | 'capture' | 'prepared' | 'privateUntilAttached'>;
type Owner = { key: string; userId: string; controller: AbortController };
let owner: Owner | undefined;
let tab = '';
const active = new Set<string>();
const discarded = new WeakSet<SavedPhoto>();
let revision = 0;
let automatic: { id: string; controller: AbortController } | undefined;
const failed = new WeakMap<File, SavedPhoto>();
const listeners = new Set<() => void>();
let recovered: SavedPhoto[] = [];
let working = '';
let warned = false;

export function subscribePhotos(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const recoveredPhotos = () => recovered;
export const restoringPhoto = () => working;
export const currentPhotoOwner = () => owner?.key;
function publish(items: SavedPhoto[], id = '') {
  recovered = items;
  working = id;
  for (const listener of listeners) listener();
}
function warn() {
  if (warned) return;
  warned = true;
  toast.warning('Máy không giữ được ảnh tạm. Hãy giữ màn hình này mở đến khi tải xong.');
}

export function abortPhotoOwner(logout = false, userId?: string) {
  const previous = owner;
  owner = undefined;
  previous?.controller.abort();
  active.clear();
  publish([]);
  const id = previous?.userId ?? userId;
  if (id && logout) return purgePhotos(id).catch(() => {
    toast.warning('Chưa xoá được ảnh tạm trên máy. Hãy xoá dữ liệu trang nếu dùng chung thiết bị.');
  });
}

// Một khoá sống theo tab. Trang mới chỉ tiếp quản ảnh khi tab cũ không
// còn chạy. Khoá tự nhả khi hệ điều hành đóng trang, kể cả khi không unload.
const tabLock = (id: string) => 'ihome-photo-tab-' + id;
function holdTab(id: string, signal: AbortSignal) {
  if (!navigator.locks) return;
  void navigator.locks.request(tabLock(id), () => new Promise<void>(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  })).catch(() => { /* Trình duyệt chặn Web Locks. Vẫn dùng cùng khoá tệp khi gửi lại. */ });
}

export function startPhotoOwner(userId: string, orgId: string) {
  abortPhotoOwner();
  const current: Owner = { key: userId + ':' + orgId, userId, controller: new AbortController() };
  owner = current;
  if (!globalThis.crypto?.randomUUID) { owner = undefined; return; }
  tab = crypto.randomUUID();
  holdTab(tab, current.controller.signal);
  const resume = () => { if (document.visibilityState === 'visible') void resumePhotos(); };
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  void purgePhotos().catch(() => { /* listPhotos vẫn bỏ qua ảnh quá hạn. */ });
  resume();
  return () => {
    window.removeEventListener('online', resume);
    window.removeEventListener('pageshow', resume);
    document.removeEventListener('visibilitychange', resume);
    if (owner === current) abortPhotoOwner();
  };
}

export function assertPhotoOwner(item: SavedPhoto) {
  if (!owner || owner.key !== item.owner || owner.controller.signal.aborted) throw uploadAbortError();
  return owner;
}

// Lưu cả lô trước khi bắt đầu nén ảnh đầu tiên. Không giữ token, cookie,
// tham số gửi tin nhắn hay lệnh ghi tiền trong hàng đợi.
export async function stagePhotos(files: (Start | undefined)[]): Promise<(SavedPhoto | undefined)[]> {
  if (!owner) return [];
  const scope = owner;
  const { key, userId } = scope;
  if (files.some(input => input && active.has(failed.get(input.file)?.id ?? ''))) {
    throw new Error('Đang khôi phục ảnh, vui lòng đợi.');
  }
  const createdAt = Date.now();
  const items = files.map((input, order) => {
    if (!input || !input.file.type.startsWith('image/')) return undefined;
    if (input.bucket !== 'zalo-media' && !input.path.startsWith(userId + '/')) return undefined;
    const retry = failed.get(input.file);
    if (retry && !discarded.has(retry) && retry.owner === key && retry.bucket === input.bucket && retry.policy === input.policy &&
      retry.field === input.field && !active.has(retry.id)) {
      active.add(retry.id);
      failed.delete(input.file);
      return recovered.find(item => item.id === retry.id) ?? retry;
    }
    const id = crypto.randomUUID();
    active.add(id);
    return { ...input, id, owner: key, tab, order, kind: 'storage' as const, createdAt };
  });
  const records = items.filter((item): item is SavedPhoto => !!item);
  if (!records.length) return items;
  try {
    await savePhotos(records, scope.controller.signal);
  } catch {
    warn();
    records.forEach(item => active.delete(item.id));
    await removePhotos(records.map(item => item.id)).catch(warn);
    if (owner !== scope) throw uploadAbortError();
    return files.map(() => undefined);
  }
  if (owner !== scope) {
    await removePhotos(records.map(item => item.id)).catch(warn);
    throw uploadAbortError();
  }
  return items;
}

// IndexedDB trả bản sao, chỉ mã lần tải khớp ảnh gốc trong biểu mẫu còn mở.
export function failedPhotoMatches(file: File, photo: SavedPhoto) {
  return failed.get(file)?.id === photo.id;
}

export function discardFailedPhoto(file: File) {
  const item = failed.get(file);
  if (!item) return;
  failed.delete(file);
  void forgetPhoto(item);
}

export async function forgetPhoto(item: SavedPhoto) {
  discarded.add(item);
  revision++;
  if (automatic?.id === item.id) automatic.controller.abort();
  active.delete(item.id);
  publish(recovered.filter(p => p.id !== item.id), working === item.id ? '' : working);
  await removePhotos([item.id]).catch(warn);
}

export async function persistPhoto(item: SavedPhoto) {
  const scope = assertPhotoOwner(item);
  if (discarded.has(item)) return false;
  try {
    await savePhotos([item], scope.controller.signal);
  } catch {
    // Nếu không lưu được bản nén thì bỏ bản thô, tránh tạo byte khác khi tải lại.
    await forgetPhoto(item);
    warn();
    return false;
  }
  if (discarded.has(item)) { await forgetPhoto(item); return false; }
  if (scope !== owner) throw uploadAbortError();
  return true;
}

export function finishBatch(items: (SavedPhoto | undefined)[], files: File[], cancelled: boolean) {
  items.forEach((item, index) => {
    if (!item) return;
    active.delete(item.id);
    if (discarded.has(item)) return;
    if (cancelled || item.ready) void forgetPhoto(item);
    else if (files[index]) failed.set(files[index], item);
  });
}

let running: Owner | undefined;
export async function resumePhotos() {
  const scope = owner;
  if (!scope || running === scope || !globalThis.indexedDB) return;
  running = scope;
  const signal = scope.controller.signal;
  const scan = async () => {
    const version = revision;
    const stored = await listPhotos(scope.key);
    if (signal.aborted) return;
    const held = await navigator.locks?.query?.();
    if (signal.aborted) return;
    if (version !== revision) return;
    const pending = stored.filter((item): item is SavedPhoto => item.kind === 'storage' &&
      !active.has(item.id) && (item.tab === tab || !held?.held?.some(lock => lock.name === tabLock(item.tab))));
    pending.sort((a, b) => a.createdAt - b.createdAt || a.order - b.order);
    publish(pending);
    for (const item of pending) {
      if (signal.aborted || navigator.onLine === false) break;
      if (item.ready || active.has(item.id) || !recovered.includes(item)) continue;
      active.add(item.id);
      const controller = new AbortController();
      automatic = { id: item.id, controller };
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      publish([...recovered], item.id);
      try {
        const { uploadFileDetailed } = await importInBackground(() => import('../storage'));
        assertPhotoOwner(item);
        await uploadFileDetailed(item.bucket, item.path, item.file, {
          ticket: item, maxBytes: item.limit, imagePolicy: item.policy,
          resilient: { signal: controller.signal, patient: true, readableBeforeAttach: !item.privateUntilAttached },
        });
      } catch {
        // Lỗi hoặc hết thời gian vẫn giữ ảnh, không lặp lệnh nghiệp vụ.
      } finally {
        signal.removeEventListener('abort', abort);
        if (automatic?.controller === controller) automatic = undefined;
        if (controller.signal.aborted && !signal.aborted) await forgetPhoto(item);
        active.delete(item.id);
        if (!signal.aborted) publish([...recovered]);
      }
    }
  };
  try {
    if (navigator.locks) {
      await navigator.locks.request('ihome-photo-resume-' + scope.key, { ifAvailable: true }, lock => lock ? scan() : undefined);
    } else await scan();
  } catch {
    // Có thể trình duyệt đang chặn IndexedDB. Lúc chọn tệp sẽ có thông báo.
  } finally {
    if (running === scope) running = undefined;
  }
}

export async function claimPhoto(item: SavedPhoto) {
  if (active.has(item.id)) return;
  active.add(item.id);
  try {
    const scope = assertPhotoOwner(item);
    const saved = await takeSavedPhoto(item.id, scope.key);
    if (!saved || scope !== owner) throw uploadAbortError();
    revision++;
    discarded.add(item);
    publish(recovered.filter(p => p.id !== item.id), working);
    return saved;
  } catch {
    toast.warning('Ảnh tạm đã được dùng hoặc không còn trên máy.');
    return;
  } finally {
    active.delete(item.id);
  }
}
