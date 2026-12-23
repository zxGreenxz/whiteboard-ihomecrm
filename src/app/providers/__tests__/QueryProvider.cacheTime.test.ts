import { describe, expect, it } from 'vitest';
import { queryClient } from '../QueryProvider';

describe('QueryProvider: thời gian giữ kết quả', () => {
  it('giữ kết quả màn vừa xem 1 giờ nhưng quá 1 phút thì vẫn hỏi lại', () => {
    expect(queryClient.getDefaultOptions().queries).toMatchObject({ gcTime: 3_600_000, staleTime: 60_000 });
  });
});
