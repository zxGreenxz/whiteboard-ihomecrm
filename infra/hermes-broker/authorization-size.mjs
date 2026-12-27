// Only account for the actual UUID entries in a permissions snapshot. Keep the
// 128 KiB budget for metadata. The caller independently validates every key,
// every ID and both 256-element limits before trusting the snapshot.
const base = 131_072;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
export function fitsAuthorization(value) {
  const size = Buffer.byteLength(JSON.stringify(value));
  if (size <= base) return true;
  const scopes = Object.values(value?.scopesByPermission ?? {});
  if (scopes.length > 256) return false;
  let allowance = base;
  for (const scope of scopes) {
    const list = scope?.buildingIds;
    if (!Array.isArray(list) || list.length > 256 || !list.every(id => typeof id === 'string' && uuid.test(id))) return false;
    allowance += 39 * list.length;
  }
  return size <= allowance;
}
// One 256-building array per live action plus metadata. This applies only to
// the dedicated permissions RPC, never to business data or tool results.
export const WEB_PERMISSION_BYTES = base + 128 * 256 * 40;
