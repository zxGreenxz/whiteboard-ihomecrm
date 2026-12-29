import { useEffect, useRef } from 'react';
import { Users } from 'lucide-react';
import clsx from 'clsx';
import type { MentionPerson } from '../mentions';
import Ic from '../ui/Ic';
import ZaloAvatar from '../ZaloAvatar';

interface Props {
  people: MentionPerson[];
  /** Người đang được chọn bằng phím mũi tên, bấm Enter là nhắc. */
  current: number;
  onPick: (person: MentionPerson) => void;
}

/** Người trong nhóm khớp với chữ đang gõ sau dấu @. */
export default function MentionBar({ people, current, onPick }: Props) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { row.current?.children[current]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [current]);
  return (
    <div ref={row} className="nhac-ten cuon" role="group" aria-label="Nhắc tên">
      {people.map((person, index) => (
        // Giữ con trỏ ở ô soạn khi bấm, để bàn phím điện thoại không đóng rồi mở lại.
        <button key={person.uid} type="button" className={clsx(index === current && 'chon')} onMouseDown={event => event.preventDefault()} onClick={() => onPick(person)}>
          {person.uid === '-1' ? <span className="tc"><Ic icon={Users} size="sm" /></span>
            : <ZaloAvatar url={person.avatarUrl} initials={person.name.trim().split(/\s+/).pop()?.charAt(0) ?? '?'} size={32} fontSize={12} />}
          {person.name}
        </button>
      ))}
    </div>
  );
}
