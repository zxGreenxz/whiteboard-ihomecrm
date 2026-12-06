import { chuanHoaIdThongBao, laUuid } from '@/lib/notifications/notificationIds';

interface PushHandler {
  postMessage(request: { action: string; id?: string }): Promise<unknown>;
}

function handler(): PushHandler | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { webkit?: { messageHandlers?: { ihomePublicPush?: PushHandler } } })
    .webkit?.messageHandlers?.ihomePublicPush;
}

export const hasPublicIosPush = () => typeof handler()?.postMessage === 'function';

type ApplePushAction = 'installation' | 'permission' | 'optedIn' | 'request' | 'register' | 'unregister' | 'tap' | 'ack';

export async function nativePush(action: ApplePushAction, id?: string): Promise<unknown> {
  const bridge = handler();
  if (!bridge) throw new Error('Ứng dụng chưa hỗ trợ APNs.');
  return bridge.postMessage(id ? { action, id } : { action });
}

export async function applePermission(request = false): Promise<NotificationPermission> {
  const value = await nativePush(request ? 'request' : 'permission');
  if (value !== 'denied' && value !== 'default' && value !== 'granted') throw new Error('Chưa xác nhận quyền thông báo iPhone.');
  return value;
}

export interface AppleTap {
  id: string;
  userId: string;
  notificationIds: string[];
  organizationId: string | null;
  url: string;
}

export async function readAppleTap(): Promise<AppleTap | null> {
  const value = await nativePush('tap');
  if (!value || typeof value !== 'object') return null;
  const tap = value as Record<string, unknown>;
  if (!laUuid(tap.id) || !laUuid(tap.userId)) return null;
  return {
    id: tap.id, userId: tap.userId,
    notificationIds: chuanHoaIdThongBao(Array.isArray(tap.notificationIds) ? tap.notificationIds : []),
    organizationId: laUuid(tap.organizationId) ? tap.organizationId : null,
    url: typeof tap.url === 'string' ? tap.url : '/notifications',
  };
}
