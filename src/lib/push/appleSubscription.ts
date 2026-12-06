import { supabase } from '@/integrations/supabase/client';
import { getSessionUserId } from '@/lib/authSession';
import { requireAccountWriteReceipt } from '@/lib/accountSettingsWriteReceipt';
import { withOrg } from '@/lib/orgPayload';
import { laUuid } from '@/lib/notifications/notificationIds';
import { applePermission, nativePush } from './appleBridge';
import type { EnsurePushOutcome } from '../push';

const columns = 'id,user_id,endpoint,is_active,revoked_at';

function binding(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Chưa xác định đăng ký trong Keychain của iPhone.');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length === 0) return null;
  if (!laUuid(row.userId) || !laUuid(row.deviceId) || typeof row.proof !== 'string' || !/^[0-9a-f]{64}$/.test(row.proof))
    throw new Error('Đăng ký trong Keychain không hợp lệ.');
  return { userId: row.userId, deviceId: row.deviceId, proof: row.proof };
}

async function bindingDigest(device: Awaited<ReturnType<typeof registrationContext>>, explicit: boolean) {
  let record = binding(await nativePush('binding'));
  if (!record || record.userId !== device.userId || record.deviceId !== device.id) {
    if (!explicit) throw new Error('Hãy bật lại thông báo cho tài khoản trên iPhone này.');
    if (record) {
      // Retire the previous binding before iOS resumes receiving alerts on the same token.
      const { data, error } = await supabase.functions.invoke('send-push', {
        body: { operation: 'release-ios-binding', binding: record },
      });
      if (error) throw error;
      requireAccountWriteReceipt(data, { id: record.deviceId, user_id: record.userId, released: true });
    }
    if (await getSessionUserId() !== device.userId) throw new Error('Phiên đăng nhập đã thay đổi.');
    record = binding(await nativePush('bind', device.userId, device.generation));
    if (!record || record.userId !== device.userId || record.deviceId !== device.id)
      throw new Error('Chưa xác nhận đăng ký mới của iPhone.');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(record.proof));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function installation() {
  const [userId, id] = await Promise.all([getSessionUserId(), nativePush('installation')]);
  if (!userId || !laUuid(id)) throw new Error('Chưa xác định được tài khoản hoặc bản cài iPhone.');
  return { userId, id };
}

async function registrationContext() {
  const [device, generation] = await Promise.all([installation(), nativePush('generation')]);
  if (typeof generation !== 'string' || !/^\d+$/.test(generation)) throw new Error('Chưa xác nhận phiên đăng ký iPhone.');
  return { ...device, generation };
}

async function ownRow({ userId, id }: Awaited<ReturnType<typeof installation>>) {
  const { data, error } = await supabase.from('push_subscriptions').select(columns)
    .eq('id', id).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (data) requireAccountWriteReceipt(data, { id, user_id: userId });
  return data;
}

export async function currentAppleEndpoint() {
  return (await ownRow(await installation()))?.endpoint ?? null;
}

export async function appleSubscribed() {
  if (await applePermission() !== 'granted' || await nativePush('optedIn') !== true) return false;
  const row = await ownRow(await installation());
  return !!row?.is_active && row.revoked_at === null;
}

// Serialise the background token refresh with enable, disable and sign-out in this web view.
let pending: Promise<unknown> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  // Each caller receives its own result. The next operation may run after either outcome.
  const operation = pending.then(task, task);
  pending = operation;
  return operation;
}

async function sync(device: Awaited<ReturnType<typeof registrationContext>>, org: string | null | undefined, explicit: boolean): Promise<EnsurePushOutcome> {
  if (await getSessionUserId() !== device.userId) throw new Error('Phiên đăng nhập đã thay đổi.');
  const row = await ownRow(device);
  if (!explicit && !row) {
    await nativePush('unregister', undefined, device.generation);
    return 'no-subscription';
  }
  if (!explicit && row?.revoked_at) return 'revoked';
  const digest = await bindingDigest(device, explicit);
  const token = await nativePush('register', undefined, device.generation);
  if (typeof token !== 'string' || !/^(?:[0-9a-f]{2}){1,256}$/.test(token)) throw new Error('Apple chưa cấp mã thiết bị hợp lệ.');
  const endpoint = 'apns://com.ihomecrm.mobile/' + token;
  if (await getSessionUserId() !== device.userId) throw new Error('Phiên đăng nhập đã thay đổi.');
  const expected = { id: device.id, user_id: device.userId, endpoint, auth: digest, is_active: true, revoked_at: null };
  let query;
  if (row) {
    // A fresh Apple registration supersedes a provider prune, even for the same token.
    // Updating also records the registration time used when considering late HTTP 410 responses.
    query = supabase.from('push_subscriptions').update({ endpoint, auth: digest, is_active: true, revoked_at: null })
      .eq('id', device.id).eq('user_id', device.userId);
    if (!explicit) query = query.is('revoked_at', null);
  } else {
    // A reinstall may have a new installation ID and the same Apple token.
    const previous = await supabase.from('push_subscriptions').select('id')
      .eq('endpoint', endpoint).eq('user_id', device.userId).maybeSingle();
    if (previous.error) throw previous.error;
    if (previous.data) {
      query = supabase.from('push_subscriptions').update({ id: device.id, auth: digest, is_active: true, revoked_at: null })
        .eq('id', previous.data.id).eq('user_id', device.userId).eq('endpoint', endpoint);
    } else {
      // Web Push key columns are required in this registry. APNs authenticates the provider instead.
      query = supabase.from('push_subscriptions').insert(withOrg({
        ...expected, user_agent: 'iHomeCRM Public iPhone', p256dh: '',
      }, org));
    }
  }
  const { data, error } = await query.select('id,user_id,endpoint,auth,is_active,revoked_at').single();
  if (error) throw error;
  requireAccountWriteReceipt(data, expected);
  return 'saved';
}

export function enableApplePush(org: string | null | undefined) {
  return exclusive(async () => {
    const device = await registrationContext();
    const permission = await applePermission(device.generation);
    if (permission === 'granted') {
      try { await sync(device, org, true); }
      catch (error) {
        // A token still bound to an earlier account must not resume receiving alerts.
        await nativePush('unregister', undefined, device.generation);
        throw error;
      }
    }
    return permission;
  });
}

export function refreshApplePush(org: string | null | undefined): Promise<EnsurePushOutcome> {
  return exclusive(async () => {
    if (await nativePush('optedIn') !== true) return 'no-subscription';
    return await applePermission() === 'granted' ? sync(await registrationContext(), org, false) : 'no-permission';
  });
}

export async function disableApplePush(): Promise<'disabled' | 'already-disabled'> {
  // Stop lock-screen alerts before any network lookup, even on offline logout.
  const [stopped, device] = await Promise.all([nativePush('unregister'), installation()]);
  if (stopped !== true) throw new Error('Chưa xác nhận tắt thông báo trên iPhone.');
  return exclusive(async () => {
    if (await getSessionUserId() !== device.userId) throw new Error('Phiên đăng nhập đã thay đổi.');
    const { data, error } = await supabase.from('push_subscriptions').delete()
      .eq('id', device.id).eq('user_id', device.userId).select('id,user_id');
    if (error) throw error;
    if (!Array.isArray(data) || data.length > 1) throw new Error('Chưa xác nhận gỡ đăng ký iPhone.');
    if (data.length === 0) return 'already-disabled';
    requireAccountWriteReceipt(data[0], { id: device.id, user_id: device.userId });
    return 'disabled';
  });
}
