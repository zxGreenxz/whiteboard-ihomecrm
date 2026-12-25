import { beforeEach, expect, it, vi } from 'vitest';
import {
  useCreateTempPassword, useDeleteTempPassword, useLinkKey, useUnlinkKey,
} from './useDoorAccessMutations';

const cache = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...await original<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => cache,
  useMutation: (options: unknown) => options,
}));

beforeEach(() => vi.clearAllMocks());

it.each([
  [useCreateTempPassword, 'temp-passwords'],
  [useDeleteTempPassword, 'temp-passwords'],
  [useLinkKey, 'links'],
  [useUnlinkKey, 'links'],
] as const)('làm mới đúng danh sách và nhật ký theo người, công ty, máy cửa (%s)', (useAction, list) => {
  const caller = { actorId: 'TEST-user', organizationId: 'TEST-org' };
  // Chỉ gọi callback làm mới cache, không thực hiện lệnh thiết bị.
  const options = useAction(caller) as unknown as {
    onSettled: (value: unknown, error: Error | null, input: { deviceId: string }) => void;
  };
  for (const error of [null, new Error('TEST')]) {
    cache.invalidateQueries.mockClear();
    options.onSettled(undefined, error, { deviceId: 'TEST-door' });
    expect(cache.invalidateQueries.mock.calls).toEqual(
      [list, 'logs'].map(key => [{ queryKey: ['door-access', 'TEST-org', 'TEST-user', key, 'TEST-door'] }]),
    );
  }
});
