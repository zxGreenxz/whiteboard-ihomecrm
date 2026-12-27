import { useSyncExternalStore } from 'react';

const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 900px)') : null);
const listen = (onChange: () => void) => {
  const query = media();
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
};

/** Màn rộng thì xếp kiểu máy tính; cùng mốc 900px với saleLink.css. */
export const useWide = (): boolean => useSyncExternalStore(listen, () => !!media()?.matches);
