/** Capacitor serves the signed iPhone bundle from its local URL scheme. */
export function isNativeIos(): boolean {
  return typeof window !== 'undefined' && window.location.protocol === 'capacitor:';
}

/** Shared links and recovery email must point to the web deployment for the same database. */
export function crmWebOrigin(): string {
  return isNativeIos() ? import.meta.env.VITE_MOBILE_WEB_ORIGIN : window.location.origin;
}
