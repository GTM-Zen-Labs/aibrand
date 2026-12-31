import { useEffect, useState } from "react";
import { fmtNum } from "../lib/api";
import { useLocale } from "../locales";
import type { Post, Run, ViewMode } from "../types";

type FrameBucket = "liked" | "off_topic";

interface TargetProfile {
  platform: string;
  handle: string;
  style_description?: string | null;
}

interface PostsSectionProps {
  posts: Post[];
  runs: Run[];
  selectedRunId: string;
  viewMode: ViewMode;
  targetProfile?: TargetProfile | null;
  onViewModeChange: (mode: ViewMode) => void;
  onRunChange: (runId: string) => void;
  onRefresh: () => void;
  onImproveStyle?: (shouldLike: Post[], shouldAvoid: Post[]) => Promise<void>;
}

function originalBucket(p: Post): FrameBucket {
  return p.liked || p.followed ? "liked" : "off_topic";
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
  targetProfile,
  onViewModeChange,
  onRunChange,
  onRefresh,
  onImproveStyle
}: PostsSectionProps) {
  const { t } = useLocale();
  const [overrides, setOverrides] = useState<Record<string, FrameBucket>>({});
  const [dragOverCol, setDragOverCol] = useState<FrameBucket | null>(null);
  const [improving, setImproving] = useState(false);
  const [improveMsg, setImproveMsg] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);

  useEffect(() => {
    setOverrides({});
    setImproveMsg(null);
  }, [selectedRunId]);

  const likedPosts = posts.filter((p) => Boolean(p.liked));
  const followedPosts = posts.filter((p) => Boolean(p.followed));
  const offTopicPosts = posts.filter(
    (p) => p.vibe_score != null && !p.liked && !p.followed
  );
  const framePosts = posts.filter((p) =>
    Boolean(p.frame_data_url && p.frame_data_url.startsWith("data:image/"))
  );

  const likedFrames = framePosts.filter(
    (p) => (overrides[p.url] ?? originalBucket(p)) === "liked"
  );
  const offTopicFrames = framePosts.filter(
    (p) => (overrides[p.url] ?? originalBucket(p)) === "off_topic"
  );

  const shouldLike = framePosts.filter(
    (p) => overrides[p.url] === "liked" && originalBucket(p) === "off_topic"
  );
  const shouldAvoid = framePosts.filter(
    (p) => overrides[p.url] === "off_topic" && originalBucket(p) === "liked"
  );
  const adjustedCount = shouldLike.length + shouldAvoid.length;

  const moveFrame = (url: string, dest: FrameBucket) => {
    const post = framePosts.find((p) => p.url === url);
    if (!post) return;
    setImproveMsg(null);
    setOverrides((prev) => {
      const next = { ...prev };
      if (originalBucket(post) === dest) {
        delete next[url];
      } else {
        next[url] = dest;
      }
      return next;
    });
  };

  const handleImprove = async () => {
    if (!onImproveStyle || !targetProfile) {
      setImproveMsg({ text: t.posts.improveStyleNoProfile, isError: true });
      return;
    }
    if (adjustedCount === 0) return;
    setImproving(true);
    setImproveMsg(null);
    try {
      await onImproveStyle(shouldLike, shouldAvoid);
      setOverrides({});
      setImproveMsg({
        text: `${t.posts.improveStyleOk} @${targetProfile.handle}`
      });
    } catch (err) {
      setImproveMsg({
        text: String((err as Error)?.message || err),
        isError: true
      });
    } finally {
      setImproving(false);
    }
  };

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

  const renderFrameColumn = (
    bucket: FrameBucket,
    title: string,
    items: Post[],
    emptyText: string
  ) => (
    <div
      className={`frames-col ${bucket}${dragOverCol === bucket ? " drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (dragOverCol !== bucket) setDragOverCol(bucket);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOverCol(null);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverCol(null);
        const url = e.dataTransfer.getData("text/plain");
        if (url) moveFrame(url, bucket);
      }}
    >
      <div className="frames-col-head">
        <strong>
          {title} ({items.length})
        </strong>
      </div>
      {items.length ? (
        <div className="frames-col-grid">
          {items.map((p) => {
            const badgeCls = p.platform === "facebook" ? "fb" : "tt";
            const author = p.author_handle
              ? `@${p.author_handle}`
              : p.author_name || "—";
            const cap = p.caption || "";
            const score =
              p.vibe_score != null ? Number(p.vibe_score).toFixed(1) : "—";
            const isChanged =
              overrides[p.url] !== undefined &&
              overrides[p.url] !== originalBucket(p);
            return (
              <div
                className={`frame-card${isChanged ? " changed" : ""}`}
                key={p.url}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", p.url);
                  e.dataTransfer.effectAllowed = "move";
                }}
              >
                <div className="frame-img-wrap">
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    <img
                      src={p.frame_data_url || ""}
                      alt="3s frame"
                      loading="lazy"
                      draggable={false}
                    />
                  </a>
                  {isChanged && (
                    <span className="frame-changed-badge">
                      {t.posts.framesMovedBadge}
                    </span>
                  )}
                </div>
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
          })}
        </div>
      ) : (
        <div className="empty">{emptyText}</div>
      )}
    </div>
  );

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
      ) : framePosts.length ? (
        <>
          <div className="frames-toolbar">
            <span className="frames-hint">
              {t.posts.framesHint}
              {targetProfile ? ` · @${targetProfile.handle}` : ""}
            </span>
            <div className="frames-toolbar-actions">
              {adjustedCount > 0 && (
                <>
                  <span className="frame-changed-badge">
                    {adjustedCount} {t.posts.framesAdjustedCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setOverrides({});
                      setImproveMsg(null);
                    }}
                    disabled={improving}
                  >
                    {t.posts.resetAdjustments}
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn-primary"
                onClick={() => void handleImprove()}
                disabled={improving || adjustedCount === 0 || !targetProfile}
                title={!targetProfile ? t.posts.improveStyleNoProfile : undefined}
              >
                {improving ? t.posts.improvingStyleBtn : t.posts.improveStyleBtn}
              </button>
            </div>
          </div>
          {improveMsg && (
            <div
              className={`frames-status${improveMsg.isError ? " err" : " ok"}`}
            >
              {improveMsg.text}
            </div>
          )}
          <div className="frames-split">
            {renderFrameColumn(
              "liked",
              t.posts.tabLiked,
              likedFrames,
              t.posts.emptyLikedFrames
            )}
            {renderFrameColumn(
              "off_topic",
              t.posts.tabOffTopic,
              offTopicFrames,
              t.posts.emptyOffTopicFrames
            )}
          </div>
        </>
      ) : (
        <div className="empty">{t.posts.emptyFrames}</div>
      )}
    </section>
  );
}
