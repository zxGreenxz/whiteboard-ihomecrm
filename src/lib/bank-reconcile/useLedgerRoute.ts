import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

type LedgerSection = 'tien-vao' | 'phieu-thu';

// Chỉ lưu tên nhánh. Sổ, giao dịch và bộ lọc đối soát chỉ ở trong màn hình.
export function useLedgerRoute() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const requested = new URLSearchParams(search).get('doi-soat');
  const section: LedgerSection | null = requested === 'tien-vao' || requested === 'phieu-thu' ? requested : null;
  const setSection = useCallback((next: LedgerSection | null) => {
    const params = new URLSearchParams(search);
    if (next === params.get('doi-soat')) return;
    if (next) params.set('doi-soat', next);
    else params.delete('doi-soat');
    navigate({ pathname, search: params.toString(), hash }, { replace: true, state });
  }, [pathname, search, hash, state, navigate]);
  return { section, setSection };
}
