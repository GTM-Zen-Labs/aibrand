import { profileKey } from "../lib/api";
import { useLocale, type LocaleMessages } from "../locales";
import type { PillState, Profile, ProfileProgressEvent } from "../types";

interface ProfilePanelProps {
  profileUrl: string;
  profiles: Profile[];
  selectedProfileKey: string;
  profileStyle: string;
  status: PillState;
  progress: ProfileProgressEvent | null;
  scanning: boolean;
  saving: boolean;
  onProfileUrlChange: (value: string) => void;
  onSelectProfile: (key: string) => void;
  onProfileStyleChange: (value: string) => void;
  onScanProfile: () => void;
  onSaveStyle: () => void;
}

function pillClass(tone: PillState["tone"]): string {
  return tone === "neutral" ? "pill" : `pill ${tone}`;
}

function formatFollowingPreview(
  prof: Profile | undefined,
  t: LocaleMessages
): string {
  if (!prof) return "";
  const list = Array.isArray(prof.following_json)
    ? prof.following_json
    : Array.isArray(prof.following)
      ? prof.following
      : [];
  const postsInfo =
    prof.recent_posts_count && prof.recent_posts_count > 0
      ? ` · ${t.profile.postsAnalyzed}: ${prof.recent_posts_count}`
      : "";
  if (list.length) {
    const names = list
      .slice(0, 15)
      .map((f) => `@${typeof f === "string" ? f : f.handle}`)
      .join(", ");
    const more =
      list.length > 15 ? ` +${list.length - 15} ${t.profile.moreSuffix}` : "";
    return `${t.profile.followingPrefix} (${list.length}): ${names}${more}${postsInfo}`;
  }
  const base = prof.following_private
    ? t.profile.followingPrivate
    : t.profile.followingNone;
  return `${base}${postsInfo}`;
}

export function ProfilePanel({
  profileUrl,
  profiles,
  selectedProfileKey,
  profileStyle,
  status,
  progress,
  scanning,
  saving,
  onProfileUrlChange,
  onSelectProfile,
  onProfileStyleChange,
  onScanProfile,
  onSaveStyle
}: ProfilePanelProps) {
  const { t } = useLocale();
  const selectedProfile = profiles.find(
    (p) => profileKey(p) === selectedProfileKey
  );
  const clampedPct = progress
    ? Math.max(0, Math.min(100, Math.round(Number(progress.pct) || 0)))
    : 0;

  return (
    <section className="card profile-card">
      <div className="profile-top">
        <label className="field-stack field-label profile-url-label">
          {t.profile.urlLabel}
          <input
            type="url"
            value={profileUrl}
            onChange={(e) => onProfileUrlChange(e.target.value)}
            placeholder={t.profile.urlPlaceholder}
          />
        </label>
        <button
          className="btn-primary"
          type="button"
          disabled={scanning}
          onClick={onScanProfile}
        >
          {t.profile.scanBtn}
        </button>
        <label className="field-stack field-label">
          {t.profile.savedProfiles}
          <select
            value={selectedProfileKey}
            onChange={(e) => onSelectProfile(e.target.value)}
            style={{ width: 200 }}
          >
            <option value="">{t.profile.selectProfile}</option>
            {profiles.map((p) => {
              const k = profileKey(p);
              const plat = p.platform === "facebook" ? "FB" : "TT";
              return (
                <option key={k} value={k}>
                  {plat} · @{p.handle}
                </option>
              );
            })}
          </select>
        </label>
        <span className={pillClass(status.tone)}>{status.text}</span>
      </div>

      {progress && (
        <div className="profile-progress">
          <div className="progress-track">
            <div
              className="progress-bar"
              style={{
                width: `${clampedPct}%`,
                background: progress.isError
                  ? "var(--danger)"
                  : "linear-gradient(90deg,var(--sky),var(--accent))"
              }}
            />
          </div>
          <div className="progress-log">
            [{clampedPct}%] {progress.message}
          </div>
        </div>
      )}

      <div className="style-block">
        <label className="field-stack field-label">
          {t.profile.styleLabel}
          <textarea
            rows={5}
            value={profileStyle}
            onChange={(e) => onProfileStyleChange(e.target.value)}
            placeholder={t.profile.stylePlaceholder}
          />
        </label>
        <div className="style-actions">
          <button
            className="btn-primary"
            type="button"
            disabled={saving}
            onClick={onSaveStyle}
          >
            {t.profile.saveStyle}
          </button>
        </div>
      </div>

      <div className="following-preview">
        {formatFollowingPreview(selectedProfile, t)}
      </div>
    </section>
  );
}
