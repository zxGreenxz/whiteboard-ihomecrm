import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import clsx from 'clsx';
import { CHE_DO_NGAY } from '../automationConfig';
import type { GuiTheoSuKien, LichGui } from '../automationConfig';
import Ic from '../ui/Ic';
import { DAY_MODES, sendTimes, WEEK, withTime } from './schedule';
import { FieldError, StepRow, SwitchRow, TimeField, Warning } from './uiChung';

interface Props {
  value: LichGui;
  onChange: (value: LichGui) => void;
  /** Giờ đã chọn ở ô «Giờ mới» mà chưa bấm «Thêm»; null là chưa chọn gì. */
  newTime: string | null;
  onNewTime: (time: string | null) => void;
  eventDriven: GuiTheoSuKien;
  onEventDrivenChange: (value: GuiTheoSuKien) => void;
}

/** Mục «Lịch gửi»: giờ gửi, kiểu gửi từng ngày và các luật tự điều chỉnh. */
export default function SchedulePlanner({ value, onChange, newTime, onNewTime, eventDriven, onEventDrivenChange }: Props) {
  const [adding, setAdding] = useState(newTime === null ? null : { taken: false });
  const times = sendTimes(value), shown = newTime ?? '12:00';

  // Giờ đầu tiên là giờ chính: bỏ nó thì giờ kế tiếp lên thay.
  const setTimes = ([time = value.time, ...extraTimes]: string[]) => onChange({ ...value, time, extraTimes: extraTimes.sort() });
  const remove = (gone: string) => {
    setTimes([value.time, ...value.extraTimes].filter(time => time !== gone));
    // Ô «Giờ mới» đang để đúng giờ vừa bỏ thì bỏ luôn, không thì lúc lưu giờ đó lại vào lịch.
    if (gone === newTime) { onNewTime(null); setAdding(null); }
  };
  const add = () => {
    if (times.includes(shown)) { setAdding({ taken: true }); return; }
    onChange(withTime(value, shown));
    onNewTime(null);
    setAdding(null);
  };

  return (
    <div className="hai">
      <div>
        <div className="nhom-ten">Giờ gửi mỗi ngày</div>
        <div className="tu" style={{ marginTop: 10 }}>
          {times.map(time => (
            <span key={time} style={times.length === 1 ? { paddingRight: 14 } : undefined}>
              <span className="so">{time}</span>
              {times.length > 1 && (
                <button type="button" className="nb" aria-label={`Bỏ giờ ${time}`} onClick={() => remove(time)}>
                  <Ic icon={X} size="xs" />
                </button>
              )}
            </span>
          ))}
          {!adding && (
            <button type="button" className="link" style={{ padding: '0 8px' }} onClick={() => setAdding({ taken: false })}>
              <Ic icon={Plus} size="sm" />Thêm giờ
            </button>
          )}
        </div>
        {adding && (
          <div className="them-tu">
            <TimeField label="Giờ mới" value={shown} onChange={time => { onNewTime(time); setAdding({ taken: false }); }} />
            <button type="button" className="nut" onClick={add}>Thêm</button>
          </div>
        )}
        {adding?.taken && <FieldError>Giờ này đã có trong lịch.</FieldError>}

        <div className="nhom-ten" style={{ marginTop: 22 }}>Tự điều chỉnh</div>
        <div className="khoi" style={{ marginTop: 10, overflow: 'hidden' }}>
          <SwitchRow
            label="Có phòng mới thì gửi Đầy đủ" hint="Kể cả ngày đang để Gọn"
            on={value.upgradeOnNewRooms} onToggle={() => onChange({ ...value, upgradeOnNewRooms: !value.upgradeOnNewRooms })}
          />
          <SwitchRow
            label="Không có gì mới thì bỏ lượt" hint="Đỡ gửi lại đúng danh sách cũ"
            on={value.skipIfUnchanged} onToggle={() => onChange({ ...value, skipIfUnchanged: !value.skipIfUnchanged })}
          />
          <SwitchRow
            label="Phòng vừa trống thì gửi thêm" hint={`Gom các phòng trống trong ${eventDriven.debounceMinutes} phút vào một tin`}
            on={eventDriven.enabled} onToggle={() => onEventDrivenChange({ ...eventDriven, enabled: !eventDriven.enabled })}
          />
          {eventDriven.enabled && (
            <StepRow
              label="Gom phòng trống trong" value={eventDriven.debounceMinutes} unit="phút" min={5} max={720} step={5}
              onChange={debounceMinutes => onEventDrivenChange({ ...eventDriven, debounceMinutes })}
            />
          )}
        </div>
      </div>

      <div>
        <div className="nhom-ten">Kiểu gửi từng ngày<small><b>Đầy đủ</b> có ảnh từng phòng. <b>Gọn</b> chỉ có link và ảnh bảng.</small></div>
        <div className="khoi" style={{ marginTop: 10, overflow: 'hidden' }}>
          {WEEK.map(({ key, name }) => (
            <div key={key} className="dong" style={{ paddingTop: 6, paddingBottom: 6 }}>
              <span className="gi" style={{ whiteSpace: 'nowrap' }}>{name}</span>
              <div className="ba cao" role="radiogroup" aria-label={name}>
                {CHE_DO_NGAY.map(mode => {
                  const on = value.days[key] === mode, { label, className } = DAY_MODES[mode];
                  return (
                    <button
                      key={mode} type="button" role="radio" aria-checked={on} className={clsx(on && 'chon', className)}
                      onClick={() => onChange({ ...value, days: { ...value.days, [key]: mode } })}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {WEEK.every(({ key }) => value.days[key] === 'off') && (
          <Warning style={{ marginTop: 10 }}>Cả tuần đang để Nghỉ nên không có lượt nào gửi theo giờ.</Warning>
        )}
      </div>
    </div>
  );
}
