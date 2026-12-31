import { fmtTimer } from "../lib/api";

interface KpiStripProps {
  status: string;
  timeLeftSec: number;
  capturedCount: number;
  likedCount: number;
  followedCount: number;
  topOutlier: string;
}

export function KpiStrip({
  status,
  timeLeftSec,
  capturedCount,
  likedCount,
  followedCount,
  topOutlier
}: KpiStripProps) {
  return (
    <section className="kpis">
      <div className="card kpi">
        <div className="k">Run Status</div>
        <div className="v">{status}</div>
      </div>
      <div className="card kpi">
        <div className="k">Time Left</div>
        <div className="v">{fmtTimer(timeLeftSec)}</div>
      </div>
      <div className="card kpi">
        <div className="k">Captured Posts</div>
        <div className="v">{capturedCount}</div>
      </div>
      <div className="card kpi">
        <div className="k">Liked / Followed</div>
        <div className="v">
          {likedCount} / {followedCount}
        </div>
      </div>
      <div className="card kpi">
        <div className="k">Top Outlier×</div>
        <div className="v">{topOutlier}</div>
      </div>
    </section>
  );
}
