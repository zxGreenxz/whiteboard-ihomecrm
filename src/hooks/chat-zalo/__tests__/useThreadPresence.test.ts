// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useThreadPresence } from '../useZaloConversationActions';

const fixture = vi.hoisted(() => ({ config: { enabled: false }, rpc: vi.fn() }));
vi.mock('../../../../worker/lib/outbound-presence.json', () => ({ default: fixture.config }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: fixture.rpc } }));
vi.mock('@/hooks/useZaloChat', () => ({ QK: {} }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([false, true])('gửi tín hiệu theo cấu hình enabled=%s', enabled => {
  fixture.config.enabled = enabled;
  fixture.rpc.mockResolvedValue({ error: null });
  const { result } = renderHook(useThreadPresence);
  for (let i = 0; i < 2; i++) {
    result.current.sendSeen('thread');
    result.current.sendTyping('thread');
  }
  const params = { p_conversation_id: 'thread' };
  expect(fixture.rpc.mock.calls).toEqual(enabled ? [
    ['zalo_send_seen', params], ['zalo_send_typing', params],
  ] : []);
});
