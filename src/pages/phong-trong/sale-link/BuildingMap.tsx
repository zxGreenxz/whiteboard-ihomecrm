import type { Building } from '../sampleData';
import { Sheet, SheetHead } from './Sheet';
import { FloorRooms } from './parts';

/** Sơ đồ toà theo tầng. Chỉ có tầng còn phòng chào; bấm một phòng đang chào để xem phòng đó. */
export function BuildingMap({ building, current, covered, onRoom, onClose }: {
  building: Building; current: string; covered: boolean; onRoom: (key: string) => void; onClose: () => void;
}) {
  const title = `Sơ đồ toà ${building.name}`;
  return (
    <Sheet name={title} covered={covered} onClose={onClose}>
      <SheetHead title={title} onClose={onClose} />
      <div className="sl-sheet-body sl-map">
        <p className="sl-sub">Tầng đã kín phòng không hiện ở đây.</p>
        {building.floors.map(({ floor, rooms }) => (
          <section key={floor}>
            <h3>Tầng {floor}</h3>
            <FloorRooms rooms={[...rooms].sort((a, b) => a.no - b.no)} current={current} onRoom={onRoom} />
          </section>
        ))}
        <p className="sl-legend">
          <span><i className="here" />Đang xem</span><span><i className="ready" />Trống sẵn</span><span><i className="soon" />Sắp trống</span>
          <span><i className="pass" />Khách pass</span><span><i />Đã thuê</span>
        </p>
      </div>
    </Sheet>
  );
}
