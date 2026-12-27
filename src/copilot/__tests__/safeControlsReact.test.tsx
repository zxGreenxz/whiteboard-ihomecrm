// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { taoCongCuDieuKhienAnToan } from '../safeControls';

afterEach(cleanup);

it.each(['room.search', 'customer.search', 'invoice.search'])('updates React state and clears %s exactly once per change', async control => {
  const onChange = vi.fn();
  function Search() {
    const [value, setValue] = useState('');
    return <>
      <input type="search" data-ai-safe={'fixture.' + control} value={value}
        onChange={e => { onChange(e.target.value); setValue(e.target.value); }} />
      <output>{value}</output>
    </>;
  }
  render(<Search />);
  const tools = taoCongCuDieuKhienAnToan({ key: 'fixture', safeControlIds: [control] }, document);
  for (const text of ['Phòng 101', '']) {
    await act(async () => {
      await tools.safe_input.execute({ control_id: control, text }, { signal: new AbortController().signal });
    });
    expect(screen.getByRole('status').textContent).toBe(text);
  }
  expect(onChange.mock.calls).toEqual([['Phòng 101'], ['']]);
});
