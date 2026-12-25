// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Kiểm Báo cáo CHỈ NỐI DÂY vào bộ dùng chung của Thu chi: hộp chi tiết, bộ thao tác (useVoucherActions),
// hộp thao tác (VoucherActionDialogs). Chính các bộ đó có test riêng.
type Voucher = { id: string };
type DetailProps = { open: boolean; onOpenChange: (open: boolean) => void; [key: string]: unknown };
const seen = vi.hoisted(() => ({
  detail: [] as DetailProps[],
  dialogs: [] as unknown[],
  options: [] as Array<{ vouchers: readonly Voucher[]; onChanged?: () => void }>,
  controllers: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/components/income-expenses/IncomeExpenseDetailDialog', () => ({
  default: (props: DetailProps) => {
    seen.detail.push(props);
    if (!props.open) return null;
    // như hộp thật: gọi thao tác RỒI mới onOpenChange(false)
    const { pay } = props.actions as { pay: (rows: Voucher[]) => void };
    return (
      <div data-testid="detail">
        <button type="button" onClick={() => { pay([{ id: 'v-1' }]); props.onOpenChange(false); }}>chi</button>
        <button type="button" onClick={() => props.onOpenChange(false)}>dong</button>
      </div>
    );
  },
}));
vi.mock('@/components/income-expenses/VoucherActionDialogs', () => ({
  default: ({ actions }: { actions: { anyOpen: boolean; dialogs: { close: () => void } } }) => {
    seen.dialogs.push(actions);
    return actions.anyOpen ? <button type="button" data-testid="hop-thao-tac" onClick={actions.dialogs.close}>dong-hop</button> : null;
  },
}));
vi.mock('@/hooks/income-expenses/detailRead', () => ({
  useIncomeExpenseDetail: () => ({ data: { id: 'v-1' } }),
}));
vi.mock('@/hooks/income-expenses/useVoucherActions', () => ({
  useVoucherActions: (options: { vouchers: readonly Voucher[]; onChanged?: () => void }) => {
    seen.options.push(options);
    const [open, setOpen] = useState(false);
    const controller = { pay: () => setOpen(true), anyOpen: open, dialogs: { close: () => setOpen(false) } };
    seen.controllers.push(controller);
    return controller;
  },
}));

import ProfitVoucherViewer from '../ProfitVoucherViewer';

afterEach(cleanup);
beforeEach(() => {
  seen.detail.length = 0;
  seen.dialogs.length = 0;
  seen.options.length = 0;
  seen.controllers.length = 0;
});

const EXTRA_KEYS = [
  ['financial-analysis', 'monthly-pnl'],
  ['profit-verification'],
  ['profit-post-lock'],
  ['landlord-settlement', 'ihome'],
];

function setup() {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <ProfitVoucherViewer voucherId="v-1" organizationId="org-1" onClose={onClose} />
    </QueryClientProvider>,
  );
  return { invalidate, onClose };
}

describe('ProfitVoucherViewer — Báo cáo LN dùng đúng bộ thao tác của Thu chi', () => {
  it('trao cho hộp chi tiết và các hộp thao tác ĐÚNG một bộ dùng chung, bộ đó biết phiếu đang mở', () => {
    setup();
    const props = seen.detail.at(-1)!;
    const ctl = seen.controllers.at(-1)!;
    expect(props.open).toBe(true);
    expect(props.voucherId).toBe('v-1');
    expect(props.organizationIdHint).toBe('org-1');
    expect(props.actions).toBe(ctl);
    expect(seen.dialogs.at(-1)).toBe(ctl);
    expect(seen.options.at(-1)!.vouchers).toEqual([{ id: 'v-1' }]);
  });

  it('sau thao tác có ghi (onChanged) ⇒ làm mới đúng 4 nguồn số riêng của báo cáo', () => {
    const { invalidate } = setup();
    act(() => { seen.options.at(-1)!.onChanged!(); });
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toEqual(EXTRA_KEYS);
  });

  it('bấm Chi: hộp chi tiết đóng nhưng báo cáo GIỮ màn tới khi hộp Chi đóng', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByText('chi'));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.getByTestId('hop-thao-tac')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('hop-thao-tac'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('đóng hộp chi tiết khi không thao tác ⇒ trả màn ngay, không làm mới số', () => {
    const { invalidate, onClose } = setup();
    fireEvent.click(screen.getByText('dong'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(invalidate).not.toHaveBeenCalled();
  });
});
