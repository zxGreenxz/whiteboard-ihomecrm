// @vitest-environment jsdom
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { usePhongTrongStyles } from '../usePhongTrongStyles';

const Screen = () => { usePhongTrongStyles(); return <p>màn</p>; };
const sheets = () => document.head.querySelectorAll('style').length;

afterEach(cleanup);

it('kiểu dáng chỉ có trong lúc còn màn đang dùng, hai màn lồng nhau dùng chung một bản', () => {
  expect(sheets()).toBe(0);
  const outer = render(<Screen />);
  const inner = render(<Screen />);
  expect(sheets()).toBe(1);
  inner.unmount();
  expect(sheets()).toBe(1);
  outer.unmount();
  expect(sheets()).toBe(0);
  render(<Screen />);
  expect(sheets()).toBe(1);
});

// Tải sẵn mã khi rê chuột qua menu cũng gắn luôn tệp .css của màn đó vào màn đang xem.
it('tệp kiểu dáng import thẳng không được có luật cho cả trang (:root, html, body, *)', () => {
  const root = resolve(__dirname, '../../../..');
  const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
  const wide = globSync('src/**/*.css', { cwd: root })
    .filter((file) => /(?:^|[{},])\s*(?::root|html|body|\*)\s*[,{]/.test(read(file).replace(/\/\*[\s\S]*?\*\//g, '')))
    .map((file) => file.replace(/\\/g, '/'));
  expect(wide.sort()).toEqual(['src/index.css', 'src/pages/phong-trong/phongTrong.css']);
  const direct = globSync('src/{pages/phong-trong,pages/sale-phong,components/sale-phong}/**/*.{ts,tsx}', { cwd: root })
    .filter((file) => /import\s+["'][^"']*phongTrong\.css["']/.test(read(file)));
  expect(direct).toEqual([]);
});
