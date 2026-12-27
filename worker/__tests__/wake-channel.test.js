import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWakeChannel } from '../lib/wake-channel.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fakeClient() {
  const opened = [], order = [];
  return {
    opened, order,
    removeAllChannels: vi.fn(async () => { order.push('remove'); }),
    realtime: { setAuth: vi.fn(async () => { order.push('auth'); }) },
    channel: vi.fn(() => {
      order.push('open');
      const channel = {
        on: (_type, _filter, handler) => { channel.receive = handler; return channel; },
        subscribe: handler => { channel.report = handler; return channel; },
      };
      opened.push(channel);
      return channel;
    }),
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('kênh nghe database gọi', () => {
  it('đặt khoá trước khi vào kênh riêng tư, và chuyển đúng loại việc', async () => {
    const client = fakeClient(), onCall = vi.fn(), onListening = vi.fn();
    startWakeChannel({ client, onCall, onListening });
    await flush();
    expect(client.order).toEqual(['remove', 'auth', 'open']);
    expect(onListening).not.toHaveBeenCalled();
    client.opened[0].report('SUBSCRIBED');
    client.opened[0].receive({ event: 'queue' });
    expect(onListening.mock.calls).toEqual([[true]]);
    expect(onCall.mock.calls).toEqual([['queue']]);
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])('%s: bỏ socket cũ, dựng kênh mới, giãn dần tới 60 giây', async status => {
    const client = fakeClient(), onCall = vi.fn(), onListening = vi.fn();
    startWakeChannel({ client, onCall, onListening });
    await flush();
    client.opened[0].report('SUBSCRIBED');
    const waits = [];
    for (let i = 0; i < 6; i++) {
      client.opened[i].report(status);
      const from = Date.now();
      while (client.opened.length === i + 1) await vi.advanceTimersByTimeAsync(1_000);
      waits.push(Date.now() - from);
    }
    expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    // Kênh cũ tỉnh lại muộn thì không được tính là đang nghe.
    onListening.mockClear();
    client.opened[0].report('SUBSCRIBED');
    client.opened[0].receive({ event: 'queue' });
    expect(onListening).not.toHaveBeenCalled();
    expect(onCall).not.toHaveBeenCalled();
    client.opened[6].report('SUBSCRIBED');
    expect(onListening.mock.calls).toEqual([[true]]);
  });

  it('không đặt được khoá thì vẫn thử lại', async () => {
    const client = fakeClient(), onListening = vi.fn();
    client.realtime.setAuth.mockRejectedValueOnce(new Error('down'));
    startWakeChannel({ client, onCall: vi.fn(), onListening });
    await flush();
    expect(onListening.mock.calls).toEqual([[false]]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(client.opened).toHaveLength(1);
  });

  it('dừng worker thì không dựng lại kênh', async () => {
    const client = fakeClient(), onListening = vi.fn();
    const channel = startWakeChannel({ client, onCall: vi.fn(), onListening });
    await flush();
    client.opened[0].report('SUBSCRIBED');
    channel.stop();
    client.opened[0].report('CLOSED');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(client.opened).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(client.removeAllChannels).toHaveBeenCalledTimes(2);
  });
});
