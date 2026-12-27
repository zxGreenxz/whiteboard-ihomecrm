import { CheckCircle2, CircleDashed, CircleX, Clock3, RotateCcw, SkipForward, TriangleAlert } from "lucide-react";
import { memo } from "react";

import type { JobStage, NetworkBuilding, NetworkJob } from "@/lib/network-center/contracts";
import { NetworkPage } from "./NetworkPage";
import { networkDateTime, stageLabels } from "./networkDisplay";

const jobStatus = {
  queued: { label: "Đang chờ", icon: Clock3 },
  running: { label: "Đang chạy", icon: CircleDashed },
  uncertain: { label: "Chưa thể kết luận", icon: TriangleAlert },
  success: { label: "Thành công", icon: CheckCircle2 },
  failed: { label: "Thất bại", icon: CircleX },
  rolled_back: { label: "Đã hoàn tác", icon: RotateCcw },
} satisfies Record<NetworkJob["status"], { label: string; icon: typeof CheckCircle2 }>;

const stageIcons = {
  pending: Clock3,
  running: CircleDashed,
  success: CheckCircle2,
  failed: CircleX,
  skipped: SkipForward,
} satisfies Record<JobStage["status"], typeof CheckCircle2>;

function StructuredFields({
  fields,
  emptyLabel,
}: {
  fields: object;
  emptyLabel: string;
}) {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return <span>{emptyLabel}</span>;

  return (
    <dl className="mt-1 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] break-words gap-x-3 gap-y-1 text-sm">
      {entries.map(([key, value]) => (
        <div className="contents" key={key}>
          <dt><code>{key}</code></dt>
          <dd className="break-all">{String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ChangesTab({ site, isDemo = true }: { site: NetworkBuilding; isDemo?: boolean }) {
  return <JobList jobs={site.jobs} isDemo={isDemo} />;
}

const JobList = memo(function JobList({ jobs, isDemo }: Pick<NetworkBuilding, "jobs"> & { isDemo: boolean }) {
  return (
    <section className="nc-panel">
      <div className="nc-panel-heading"><div><h3>Thay đổi</h3><p className="nc-eyebrow">{isDemo ? "Mô phỏng cục bộ · không gọi router thật" : "Hàng đợi worker · có backup và kiểm tra sau"}</p></div><strong>{jobs.length} lần thực hiện</strong></div>
      {jobs.length ? (
        <NetworkPage items={jobs}>{(rows) => (
          <ol className="nc-job-list" aria-live="polite">
            {rows.map((job) => {
              const currentJobStatus = jobStatus[job.status];
              const JobStatusIcon = currentJobStatus.icon;
              return (
                <li key={job.id}>
                  <div className="nc-job-heading"><div><p>{networkDateTime(job.createdAt)}</p><h4>{job.actionLabel}</h4></div><span className={`nc-job-status nc-status-${job.status}`}><JobStatusIcon /> {currentJobStatus.label}</span></div>
                  <p><strong>Lý do:</strong> {job.reason}</p>
                  <p><strong>Người thực hiện:</strong> {job.actor.label}</p>
                  <p><strong>Mã thao tác:</strong> <code>{job.action}</code></p>
                  <div><strong>Mục tiêu thực hiện:</strong>{" "}<StructuredFields fields={job.target} emptyLabel="Không có mục tiêu" /></div>
                  <div className="mt-2"><strong>Tham số thao tác:</strong>{" "}<StructuredFields fields={job.parameters} emptyLabel="Không có tham số" /></div>
                  <ol className="nc-stage-list">{job.stages.map((stage) => {
                    const StageStatusIcon = stageIcons[stage.status];
                    return <li className={`nc-stage-${stage.status}`} key={stage.key}><StageStatusIcon /><div><strong>{stage.label}</strong><span>{stageLabels[stage.status]}</span><p>{stage.detail}</p></div></li>;
                  })}</ol>
                  <div className="nc-job-result"><strong>{isDemo ? "Kết quả mô phỏng:" : "Kết quả worker:"}</strong> {job.result}</div>
                </li>
              );
            })}
          </ol>
        )}</NetworkPage>
      ) : <div className="nc-no-results">Chưa có lần thực hiện. Chạy một thao tác được phép trong tab Cấu hình để xem đủ 5 giai đoạn.</div>}
    </section>
  );
});
