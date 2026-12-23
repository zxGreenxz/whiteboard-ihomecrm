import { describe, expect, it } from 'vitest';
import { publicFailure, PublicRequestError } from '@/lib/publicFeedback';
describe('public page feedback', () => {
  it('does not claim a server or malformed response is a network failure', () => {
    expect(publicFailure(new PublicRequestError(500), 'tải hóa đơn')).toMatch(/máy chủ/i);
    expect(publicFailure(new PublicRequestError(429), 'tải hóa đơn')).toContain('quá nhiều');
    expect(publicFailure(new Error('SQL secret'), 'tải hóa đơn')).not.toContain('SQL');
  });
});
