import { spacedPhone } from '@/lib/vnPhone';
import { InfoLine } from './infoCards';
import type { ZaloProfile } from './types';

/** Các dòng riêng của môi giới: công ty, số máy riêng, khách đang chào, số đếm ghi trong hồ sơ. */
export default function BrokerInfo({ p }: { p: ZaloProfile }) {
  return (
    <>
      {p.company && <InfoLine label="Công ty">{p.company}</InfoLine>}
      {p.phone && <InfoLine label="Số môi giới">{spacedPhone(p.phone)}</InfoLine>}
      {p.rooms && <InfoLine label="Đang chào khách">{p.rooms}</InfoLine>}
      {p.stats?.map(({ label, value }) => <InfoLine key={label} label={label}>{value}</InfoLine>)}
    </>
  );
}
