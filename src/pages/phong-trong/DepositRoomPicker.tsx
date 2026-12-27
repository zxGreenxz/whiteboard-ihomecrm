import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Input } from '@/components/ui/input';
import { normalizeVietnamese } from '@/lib/utils';
type Room = { id: string; code: string; status: string; buildingName: string };
import './depositRoomPicker.css';

interface Props {
  buildings: {name: string; code: string; rooms: {id: string; code?: string; no?: number; status: string}[]}[];
  roomId: string;
  onSelect: (room: Room) => void;
  error?: string;
  disabled?: boolean;
}

const statusLabels: Record<string, string> = {
  free: 'Trống', pass: 'Khách nhờ sale', soon: 'Sắp trống',
};

function RoomLabel({ room }: { room: Room }) {
  return <>
    <span className="sd-picker-name"><strong>{room.code}</strong> · {room.buildingName}</span>
    <span className="sd-picker-status" data-status={room.status}>{statusLabels[room.status]}</span>
  </>;
}

export default function DepositRoomPicker({ buildings, roomId, onSelect, error, disabled }: Props) {
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const options = useMemo(() => buildings.flatMap(building => building.rooms
    .filter(room => Object.prototype.hasOwnProperty.call(statusLabels, room.status))
    .map(room => ({
      room: { id: room.id, code: room.code || String(room.no ?? ''), status: room.status, buildingName: building.name },
      text: normalizeVietnamese([room.code, room.no, building.name, building.code].join(' ')),
    }))), [buildings]);
  const current = options.find(({ room }) => room.id === roomId)?.room;
  const terms = normalizeVietnamese(query).split(/[\s·,./-]+/).filter(Boolean);
  const matches = terms.length ? options.filter(({ text }) => terms.every(term => text.includes(term))) : options;

  useEffect(() => {
    if (editing) search.current?.focus();
  }, [editing]);

  function finish(room?: Room) {
    setQuery('');
    setEditing(false);
    if (room) onSelect(room);
    requestAnimationFrame(() => change.current?.focus({ preventScroll: true }));
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (event.key === 'Escape' && current) {
      event.preventDefault();
      finish();
    } else if (target === search.current && event.key === 'Enter') {
      // Không để Enter trong ô tìm kiếm gửi cả hồ sơ.
      event.preventDefault();
      if (matches.length === 1) finish(matches[0].room);
      else list.current?.querySelector('button')?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      if (target instanceof HTMLButtonElement) {
        const next = down ? target.nextElementSibling : target.previousElementSibling;
        if (next instanceof HTMLButtonElement) next.focus();
        else if (!down) search.current?.focus();
      } else list.current?.querySelector<HTMLButtonElement>(down ? 'button' : 'button:last-child')?.focus();
    }
  }

  return <div className="sd-room-picker">
    {current && <div className="sd-picker-current">
      <RoomLabel room={current} />
      <button type="button" ref={change} disabled={disabled} aria-expanded={editing}
        onClick={() => editing ? finish() : setEditing(true)}>{editing ? 'Hủy' : 'Đổi'}</button>
    </div>}
    {(!current || editing) && <div onKeyDown={navigate}>
      <Input ref={search} type="search" autoComplete="off" disabled={disabled}
        placeholder="Tìm số phòng hoặc tên tòa" aria-label="Tìm phòng hoặc tòa nhà"
        aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        value={query} onChange={event => {
          setQuery(event.target.value);
          if (list.current) list.current.scrollTop = 0;
        }} />
      <div ref={list} className="sd-picker-list" role="group" aria-label="Phòng có thể chọn">
        {matches.map(({ room }) => <button key={room.id} type="button" disabled={disabled}
          aria-pressed={room.id === roomId} onClick={() => finish(room)}>
          <RoomLabel room={room} />
        </button>)}
        {!matches.length && <p role="status">{options.length
          ? 'Không tìm thấy phòng. Thử số phòng hoặc tên tòa khác.'
          : 'Hiện không có phòng đang chào.'}</p>}
      </div>
    </div>}
    {error && <p role="alert" className="sd-error" id={errorId}>{error}</p>}
  </div>;
}
