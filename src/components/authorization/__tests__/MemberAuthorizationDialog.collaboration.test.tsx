// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemberAuthorizationDialog } from '../MemberAuthorizationDialog';

const save = vi.hoisted(() => vi.fn());
const saved = vi.hoisted(() => ({
  overrideId: 'o', permissionKey: 'income_expenses.create', effect: 'ALLOW',
  scopeMode: 'SCOPED', reason: 'Thử', scopeIds: ['toa'],
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useOrganizationAuthorization', () => {
  const query = (data: unknown) => ({ data, status: 'success', fetchStatus: 'idle', isLoading: false, isError: false });
  const key = 'income_expenses.create';
  const member = {
    membershipId: 'ms', userId: 'u', fullName: 'Người thử', memberType: 'STAFF', status: 'ACTIVE', version: 1, isSelf: false,
    roleBindings: [{ bindingId: 'rb', roleId: 'ql', roleName: 'Quản lý', scopeIds: ['toa'] }],
    overrides: [saved],
    cashbooksHeld: [], effectiveKeys: [key, 'income_expenses.all_buildings', 'income_expenses.view', 'cashbooks.post', 'cashbooks.close_confirm', 'cashbooks.view'],
    collaborationPermissions: [
      { sourceRoleId: 'ql', permissionKey: key, scopeIds: ['cty'] },
      { sourceRoleId: 'ql', permissionKey: 'income_expenses.all_buildings', scopeIds: ['cty'] },
      { sourceRoleId: 'ql', permissionKey: 'income_expenses.view', scopeIds: ['toa'] },
      { sourceRoleId: 'ql', permissionKey: 'cashbooks.post', scopeIds: ['soA'] },
      { sourceRoleId: 'ql', permissionKey: 'cashbooks.close_confirm', scopeIds: ['soA'] },
      { sourceRoleId: 'ql', permissionKey: 'cashbooks.view', scopeIds: ['soA'] },
      { sourceRoleId: 'ql', permissionKey: 'cashbooks.view', scopeIds: ['soB'] },
    ],
  };
  return {
    useMemberAuthorization: () => query(member),
    useOrganizationRoles: () => query([{ roleId: 'ql', name: 'Quản lý', isSystem: false, status: 'ACTIVE', allowKeys: [], denyKeys: [] }]),
    useAuthorizationCatalog: () => query({
      scopes: [
        { scopeId: 'cty', scopeType: 'ORGANIZATION', label: 'Toàn công ty' },
        { scopeId: 'toa', scopeType: 'BUILDING', label: 'Toà Một', buildingId: 'b1' },
        ...Array.from({length: 9}, (_, i) => ({
          scopeId: 'toa' + (i + 2), scopeType: 'BUILDING', label: 'Toà ' + (i + 2), buildingId: 'b' + (i + 2),
        })),
        { scopeId: 'soA', scopeType: 'CASHBOOK', label: 'Sổ đã giao', cashbookId: 'a' },
        { scopeId: 'soB', scopeType: 'CASHBOOK', label: 'Sổ chỉ xem', cashbookId: 'b' },
      ],
      permissions: member.effectiveKeys.map(k => ({
        key: k, resource: k.split('.')[0], action: k.split('.')[1], sensitivity: 'ELEVATED',
        scopeKinds: k.startsWith('cashbooks.') ? ['CASHBOOK'] : ['ORGANIZATION', 'BUILDING'],
        requiredDimensions: [], requiresCashbookPossession: false,
      })),
    }),
    useSaveMemberAuthorization: () => ({ mutateAsync: save, isPending: false }),
  };
});
beforeEach(() => {
  saved.effect = 'ALLOW';
  saved.scopeIds = ['toa'];
  save.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

function tab(name: RegExp) {
  const t = screen.getByRole('tab', { name });
  fireEvent.mouseDown(t);
  fireEvent.click(t);
}
function edit() {
  render(<MemberAuthorizationDialog membershipId="ms" open onOpenChange={vi.fn()} />);
  tab(/Ngoại lệ/);
  fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
}
const change = () => fireEvent.click(screen.getByRole('button', { name: /Đổi thành Cấm/ }));
async function submit(expected: string, effect = 'DENY') {
  fireEvent.change(document.querySelector('[name="lydo"]')!, { target: { value: 'Thử cập nhật phân quyền' } });
  fireEvent.click(within(screen.getAllByRole('dialog')[0]!).getByRole('button', { name: /Lưu phân quyền/ }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].overrides[0]).toMatchObject({ effect, scope_ids: [expected] });
}

it('giữ hai quyền sổ làm hộ trong số còn, không đưa chúng vào nhóm toàn công ty', () => {
  render(<MemberAuthorizationDialog membershipId="ms" open onOpenChange={vi.fn()} />);
  tab(/Quyền hiệu lực/);
  const details = screen.getByText('Quyền làm hộ toàn công ty').closest('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelectorAll('li')).toHaveLength(2);
  expect(screen.getAllByText('cashbooks.post', { selector: 'code' })).toHaveLength(1);
  expect(screen.getAllByText('cashbooks.close_confirm', { selector: 'code' })).toHaveLength(1);
  expect(screen.getAllByText('cashbooks.view', { selector: 'code' })).toHaveLength(1);
  expect(screen.queryByText(/Sẽ MẤT/)).toBeNull();
});

it('chuyển sang Cấm lập phiếu mặc định toàn công ty', async () => {
  edit();
  change();
  expect(screen.queryByText(/Người này vẫn lập được phiếu/)).toBeNull();
  await submit('cty');
});

it('giữ phạm vi tự chọn và nhắc quyền làm hộ khi cấm hẹp', async () => {
  edit();
  fireEvent.click(screen.getByRole('button', { name: /Toà đang phụ trách/ }));
  change();
  expect(screen.getByText(/Người này vẫn lập được phiếu/)).toBeTruthy();
  await submit('toa');
});

it('Cấm rồi Cho trả lại đúng phạm vi ban đầu, không tạo thay đổi', () => {
  edit();
  change();
  fireEvent.click(screen.getByRole('button', { name: /Đổi thành Cho/ }));
  expect(screen.getByRole('button', { name: /Lưu phân quyền/ }).hasAttribute('disabled')).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it('đang Cho ở mười toà, Cấm rồi chọn lại một toà thì Cho chỉ giữ một toà', async () => {
  saved.scopeIds = ['toa', ...Array.from({length: 9}, (_, i) => 'toa' + (i + 2))];
  edit();
  change();
  fireEvent.click(screen.getByRole('button', { name: /Toà đang phụ trách/ }));
  fireEvent.click(screen.getByRole('button', { name: /Đổi thành Cho/ }));
  await submit('toa', 'ALLOW');
});

it('đã lưu Cấm ở một toà thì Cho rồi Cấm lại không mở rộng ra công ty', () => {
  saved.effect = 'DENY';
  edit();
  fireEvent.click(screen.getByRole('button', { name: /Đổi thành Cho/ }));
  change();
  expect(screen.getByText(/Người này vẫn lập được phiếu/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Lưu phân quyền/ }).hasAttribute('disabled')).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it('hiện thay đổi trước phần quyền làm hộ thu gọn', () => {
  edit();
  change();
  tab(/Quyền hiệu lực/);
  const changeList = screen.getByText(/Sẽ MẤT/);
  const group = screen.getByText('Quyền làm hộ toàn công ty');
  expect(changeList.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
