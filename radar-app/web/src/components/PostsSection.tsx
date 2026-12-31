import { fmtNum } from "../lib/api";
import { useLocale } from "../locales";
import type { Post, Run, ViewMode } from "../types";

interface PostsSectionProps {
  posts: Post[];
  runs: Run[];
  selectedRunId: string;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onRunChange: (runId: string) => void;
  onRefresh: () => void;
}

function PostsTable({
  posts,
  emptyMsg,
  openLabel
}: {
  posts: Post[];
  emptyMsg: string;
  openLabel: string;
}) {
  if (!posts.length) {
    return (
      <tr>
        <td colSpan={11} className="empty">
          {emptyMsg}
        </td>
      </tr>
    );
  }

  return (
    <>
      {posts.map((p) => {
        const badgeCls = p.platform === "facebook" ? "fb" : "tt";
        const author = p.author_handle
          ? `@${p.author_handle}`
          : p.author_name || "—";
        const cap = p.caption || "";
        const ratio =
          p.outlier_ratio != null ? `${Number(p.outlier_ratio).toFixed(2)}×` : "—";
        const score =
          p.vibe_score != null ? Number(p.vibe_score).toFixed(1) : "—";
        const acts =
          [p.liked ? "♥" : "", p.followed ? "+F" : ""].filter(Boolean).join(" ") ||
          "—";
        return (
          <tr key={p.url}>
            <td>
              <span className={`badge ${badgeCls}`}>{p.platform}</span>
            </td>
            <td>{author}</td>
            <td className="caption" title={cap}>
              {cap || "—"}
            </td>
            <td className="num">{score}</td>
            <td>{acts}</td>
            <td className="num">{fmtNum(p.views)}</td>
            <td className="num">{fmtNum(p.likes)}</td>
            <td className="num">{fmtNum(p.comments)}</td>
            <td className="num">{fmtNum(p.shares)}</td>
            <td className="num">{ratio}</td>
            <td>
              <a href={p.url} target="_blank" rel="noopener noreferrer">
                {openLabel}
              </a>
            </td>
          </tr>
        );
      })}
    </>
  );
}

export function PostsSection({
  posts,
  runs,
  selectedRunId,
  viewMode,
  onViewModeChange,
  onRunChange,
  onRefresh
}: PostsSectionProps) {
  const { t } = useLocale();
  const likedPosts = posts.filter((p) => Boolean(p.liked));
  const followedPosts = posts.filter((p) => Boolean(p.followed));
  const offTopicPosts = posts.filter(
    (p) => p.vibe_score != null && !p.liked && !p.followed
  );
  const framePosts = posts.filter((p) =>
    Boolean(p.frame_data_url && p.frame_data_url.startsWith("data:image/"))
  );

  const tabs: Array<{ mode: ViewMode; label: string }> = [
    { mode: "liked", label: `${t.posts.tabLiked} (${likedPosts.length})` },
    { mode: "frames", label: `${t.posts.tabFrames} (${framePosts.length})` },
    {
      mode: "off_topic",
      label: `${t.posts.tabOffTopic} (${offTopicPosts.length})`
    },
    {
      mode: "followed",
      label: `${t.posts.tabFollowed} (${followedPosts.length})`
    }
  ];

  const isGrid = viewMode === "frames";
  const tableData =
    viewMode === "liked"
      ? { rows: likedPosts, empty: t.posts.emptyLiked }
      : viewMode === "off_topic"
        ? { rows: offTopicPosts, empty: t.posts.emptyOffTopic }
        : { rows: followedPosts, empty: t.posts.emptyFollowed };

  return (
    <section className="card">
      <div className="table-head">
        <div className="table-head-controls">
          <strong style={{ fontSize: 14 }}>{t.posts.title}</strong>
          <div className="view-tabs">
            {tabs.map((tab) => (
              <button
                key={tab.mode}
                type="button"
                className={viewMode === tab.mode ? "active" : ""}
                onClick={() => onViewModeChange(tab.mode)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <select
            value={selectedRunId}
            onChange={(e) => onRunChange(e.target.value)}
            style={{ width: 190, maxWidth: 220 }}
          >
            <option value="">{t.posts.allRuns}</option>
            {runs.map((r) => {
              const plat = r.platform === "facebook" ? "FB" : "TT";
              const mins = r.duration_sec
                ? `${Math.round(r.duration_sec / 60)}m`
                : "";
              const prof = r.account_handle ? `@${r.account_handle}` : r.status;
              const label = `${plat} · ${prof} · ${mins} (${r.assessed_count ?? r.captured_count ?? 0})`;
              return (
                <option key={r.id} value={r.id} title={`${r.id} · ${r.status}`}>
                  {label}
                </option>
              );
            })}
          </select>
          <button type="button" onClick={onRefresh}>
            {t.posts.refresh}
          </button>
        </div>
      </div>

      {!isGrid ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.posts.colPlatform}</th>
                <th>{t.posts.colAuthor}</th>
                <th>{t.posts.colCaption}</th>
                <th className="num">{t.posts.colScore}</th>
                <th>{t.posts.colActions}</th>
                <th className="num">{t.posts.colViews}</th>
                <th className="num">{t.posts.colLikes}</th>
                <th className="num">{t.posts.colComments}</th>
                <th className="num">{t.posts.colShares}</th>
                <th className="num">{t.posts.colOutlier}</th>
                <th>{t.posts.colLink}</th>
              </tr>
            </thead>
            <tbody>
              <PostsTable
                posts={posts.length ? tableData.rows : []}
                emptyMsg={posts.length ? tableData.empty : t.posts.emptyDb}
                openLabel={t.posts.open}
              />
            </tbody>
          </table>
        </div>
      ) : (
        <div className="frames-grid">
          {framePosts.length ? (
            framePosts.map((p) => {
              const badgeCls = p.platform === "facebook" ? "fb" : "tt";
              const author = p.author_handle
                ? `@${p.author_handle}`
                : p.author_name || "—";
              const cap = p.caption || "";
              const score =
                p.vibe_score != null ? Number(p.vibe_score).toFixed(1) : "—";
              return (
                <div className="frame-card" key={p.url}>
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    <img
                      src={p.frame_data_url || ""}
                      alt="3s frame"
                      loading="lazy"
                    />
                  </a>
                  <div className="frame-top">
                    <span className={`badge ${badgeCls}`}>{score}</span>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>
                      {author}
                    </span>
                  </div>
                  <div className="frame-cap" title={cap}>
                    {cap || "—"}
                  </div>
                  <div className="frame-meta">
                    <span>
                      👁 {fmtNum(p.views)} · ♥ {fmtNum(p.likes)}
                    </span>
                    <a href={p.url} target="_blank" rel="noopener noreferrer">
                      {t.posts.open}
                    </a>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="empty" style={{ gridColumn: "1 / -1" }}>
              {t.posts.emptyFrames}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
