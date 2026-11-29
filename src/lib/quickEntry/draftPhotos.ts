/** Store original bills separately from the small JSON drafts, scoped like the feed. */
async function withPhotos<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("ihome-quick-entry-bills", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("photos");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("photos", mode);
      const request = run(tx.objectStore("photos"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error("Chưa thể truy cập ảnh nháp."));
    });
  } finally { db.close(); }
}

export const storeDraftPhoto = (scope: string, id: string, file: File) =>
  withPhotos("readwrite", store => store.put(file, [scope, id]));
export const loadDraftPhoto = (scope: string, id: string): Promise<File | undefined> =>
  withPhotos("readonly", store => store.get([scope, id]));
/** Cleanup follows a completed save/discard and must not change its receipt. */
export async function removeDraftPhoto(scope: string, id?: string) {
  try {
    await withPhotos("readwrite", store => store.delete(id ? [scope, id] : IDBKeyRange.bound([scope], [scope, []])));
  } catch {
    console.warn("Chưa dọn được ảnh nháp khỏi bộ nhớ thiết bị.");
  }
}
