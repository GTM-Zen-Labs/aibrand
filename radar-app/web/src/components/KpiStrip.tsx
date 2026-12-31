import { fmtTimer } from "../lib/api";
import { useLocale } from "../locales";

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
  const { t } = useLocale();
  return (
    <section className="kpis">
      <div className="card kpi">
        <div className="k">{t.kpi.runStatus}</div>
        <div className="v">{status}</div>
      </div>
      <div className="card kpi">
        <div className="k">{t.kpi.timeLeft}</div>
        <div className="v">{fmtTimer(timeLeftSec)}</div>
      </div>
      <div className="card kpi">
        <div className="k">{t.kpi.capturedPosts}</div>
        <div className="v">{capturedCount}</div>
      </div>
      <div className="card kpi">
        <div className="k">{t.kpi.likedFollowed}</div>
        <div className="v">
          {likedCount} / {followedCount}
        </div>
      </div>
      <div className="card kpi">
        <div className="k">{t.kpi.topOutlier}</div>
        <div className="v">{topOutlier}</div>
      </div>
    </section>
  );
}
