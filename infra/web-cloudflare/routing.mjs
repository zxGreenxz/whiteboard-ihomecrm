export const immutable = /^\/(?:assets|qr-assets|ocr-assets)\//;
export const isApi = /^\/api(?:\/|$)/;
export function spaFallback(path) {
  return !isApi.test(path) && !immutable.test(path) && !/\.[^/]+$/.test(path);
}
