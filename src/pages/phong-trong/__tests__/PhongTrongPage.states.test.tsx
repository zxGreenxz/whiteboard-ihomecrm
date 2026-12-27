// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PhongTrongPage from '../PhongTrongPage';

vi.mock('@/hooks/useAuth', () => ({ useSession: () => ({ data: null }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: null }) }));
vi.mock('../QuickDepositModal', () => ({ QuickDepositModal: () => null }));
vi.mock('../LockRoomModal', () => ({ LockRoomModal: () => null }));

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

it('hết phòng thì nói hết phòng, không bịa phòng mẫu', () => {
  render(<PhongTrongPage buildings={[]} />);
  expect(screen.getByText('Hiện chưa có phòng trống.')).toBeTruthy();
});

it('gắn kiểu dáng của trang trong lúc mở, rời trang thì gỡ', () => {
  const { unmount } = render(<PhongTrongPage buildings={[]} />);
  expect(document.head.querySelectorAll('style')).toHaveLength(1);
  unmount();
  expect(document.head.querySelectorAll('style')).toHaveLength(0);
});
