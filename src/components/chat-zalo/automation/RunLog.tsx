import { useMemo } from 'react';
import clsx from 'clsx';
import type { ZaloAutomationRun } from '@/hooks/useZaloChat';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { vnTodayISO } from '@/lib/vnDate';
import { describeRun, RUNS_LOADED, type RunView } from './nhanCheDo';
import { dayLabel } from './schedule';

/** Mục «Nhật ký»: bảng trên máy tính, nhóm theo ngày trên điện thoại. Chỉ đọc, chương trình gửi là bên ghi. */
export default function RunLog({ runs }: { runs: readonly ZaloAutomationRun[] }) {
  const phone = usePhoneViewport();
  const rows = useMemo(() => runs.map(describeRun), [runs]);
  const today = vnTodayISO();
  return (
    <>
      <p className="phu" style={{ margin: phone ? '0 0 14px' : '0 0 12px' }}>
        Mỗi lượt gửi, bỏ lượt hay lỗi đều ghi ở đây. Đang bật mà mấy ngày liền không có dòng nào thì xem lại kết nối của nick Zalo.
      </p>
      {!rows.length ? (
        <div className="khoi trong-ds"><b>Chưa có lượt nào</b><p>Bật tự động hoá và chọn người nhận, lượt gửi đầu tiên sẽ hiện ở đây.</p></div>
      ) : phone ? <Days rows={rows} today={today} /> : <Table rows={rows} today={today} />}
      {rows.length >= RUNS_LOADED && <p className="phu" style={{ marginTop: 12, textAlign: 'center' }}>Đang hiện {rows.length} lượt gần nhất.</p>}
    </>
  );
}

interface RowsProps { rows: readonly RunView[]; today: string }

function Table({ rows, today }: RowsProps) {
  return (
    <table className="bang-nk">
      <thead>
        <tr>
          <th scope="col" style={{ width: '20%' }}>Lúc</th><th scope="col" style={{ width: '13%' }}>Kiểu</th><th scope="col" style={{ width: '16%' }}>Nơi nhận</th>
          <th scope="col" style={{ width: '10%' }}>Số tin</th><th scope="col" style={{ width: '41%' }}>Vì sao</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.id}>
            <td><b>{dayLabel(row.day, today, true)}, {row.clock}</b></td>
            <td><span className={clsx('kieu', row.tone)}>{row.label}</span></td>
            <td>{row.places}</td><td>{row.messages}</td><td className="ly-do">{row.reason}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Days({ rows, today }: RowsProps) {
  const days = [...new Set(rows.map(row => row.day))];
  return (
    <>
      {days.map(day => (
        <section key={day} aria-label={dayLabel(day, today)}>
          <div className="nhom-ten" style={{ marginTop: 18 }}>{dayLabel(day, today)}</div>
          <div className="khoi" style={{ marginTop: 8 }}>{rows.filter(row => row.day === day).map(row => <RunRow key={row.id} run={row} />)}</div>
        </section>
      ))}
    </>
  );
}

/** Một lượt đã chạy, dùng ở nhật ký điện thoại. */
function RunRow({ run }: { run: RunView }) {
  return (
    <div className={clsx('nk', run.tone)}>
      <span className="so">{run.clock}</span>
      <span className="gi"><b>{run.title}</b><small className="ly-do">{run.messages > 0 && `${run.messages} tin. `}{run.reason}</small></span>
      <span className="kieu">{run.label}</span>
    </div>
  );
}
