// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import type { Room } from '../../sampleData';
import StaffTools from '../StaffTools';
import { makeRoom } from './data';

const h = vi.hoisted(() => ({ permissions: undefined as unknown }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: h.permissions }) }));
vi.mock('../../QuickDepositModal', () => ({ QuickDepositModal: ({ room }: { room: Room }) => <div data-testid="tao-coc">{room.id}</div> }));
vi.mock('../../LockRoomModal', () => ({ LockRoomModal: ({ action }: { action: { room: Room } }) => <div data-testid="lock">{action.room.id}</div> }));
vi.mock('../../useTracking', () => ({ useTrack: () => ({ track: vi.fn(), trackError: vi.fn() }) }));

const allow = (permissions: PermissionsMap | undefined) => { h.permissions = permissions; };
const buttons = (room: Room) => {
  const onAction = vi.fn();
  render(<StaffTools room={room} onAction={onAction} />);
  return { onAction, names: screen.queryAllByRole('button').map((button) => button.textContent) };
};
beforeEach(() => allow(undefined));
afterEach(cleanup);

describe('nút của nhân viên khớp quyền máy chủ kiểm lại', () => {
  it('chưa biết quyền thì chưa hiện gì', () => {
    expect(buttons(makeRoom()).names).toEqual([]);
  });

  it('tạo cọc chỉ ở toà được giao quyền tạo cọc; quyền cũ của Sale phòng không đủ', () => {
    allow({ deposits: { create: { org_wide: false, building_ids: ['a'] } } });
    expect(buttons(makeRoom()).names).toEqual(['Tạo cọc']);
    cleanup();
    expect(buttons(makeRoom({ buildingId: 'b' })).names).toEqual([]);
    cleanup();
    allow({ sale_phong: { create_deposit: true } });
    expect(buttons(makeRoom()).names).toEqual([]);
  });

  it('lock tạm chỉ cho phòng đang bán, không cho phòng khách nhờ sang lại', () => {
    allow({ sale_phong: { lock_room: true } });
    const { names, onAction } = buttons(makeRoom({ status: 'soon' }));
    expect(names).toEqual(['Lock tạm']);
    fireEvent.click(screen.getByRole('button', { name: 'Lock tạm' }));
    expect(onAction).toHaveBeenCalledWith('lock');
    cleanup();
    expect(buttons(makeRoom({ status: 'pass' })).names).toEqual([]);
  });
});

describe('hộp nhập', () => {
  const dialog = (action: 'deposit' | 'lock', onClose = vi.fn()) => <StaffTools room={makeRoom()} action={action} onClose={onClose} say={vi.fn()} />;

  it('chỉ mở khi có quyền của đúng việc đó', () => {
    allow({ deposits: { create: true } });
    render(dialog('deposit'));
    expect(screen.getByTestId('tao-coc').textContent).toBe('room-101');
    cleanup();
    const onClose = vi.fn();
    render(dialog('lock', onClose));
    expect(screen.queryByTestId('lock')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('quyền bị thu hồi lúc đang nhập thì đóng hộp', () => {
    allow({ deposits: { create: true } });
    const onClose = vi.fn();
    const view = render(dialog('deposit', onClose));
    expect(onClose).not.toHaveBeenCalled();
    allow({ deposits: { create: { org_wide: false, building_ids: ['b'] } } });
    view.rerender(dialog('deposit', onClose));
    expect(screen.queryByTestId('tao-coc')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
