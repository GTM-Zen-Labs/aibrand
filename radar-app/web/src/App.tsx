import { useCallback, useEffect, useRef, useState } from "react";
import { AuthScreen } from "./components/AuthScreen";
import { CheckpointBanner } from "./components/CheckpointBanner";
import { Header } from "./components/Header";
import { KpiStrip } from "./components/KpiStrip";
import { PostsSection } from "./components/PostsSection";
import { ProfilePanel } from "./components/ProfilePanel";
import { ScanControls } from "./components/ScanControls";
import { Sidebar } from "./components/Sidebar";
import {
  EXTENSION_API_BASE,
  getHealth,
  getPosts,
  getProfiles,
  getRuns,
  improveProfileStyle,
  profileKey,
  syncProfileStyle
} from "./lib/api";
import {
  ensureKeepalive,
  extSend,
  onBridgeInvalidated,
  onBridgeReady,
  onProfileProgress,
  probeBridge
} from "./lib/extensionBridge";
import { auth, onIdTokenChanged, signOut, type User } from "./lib/firebase";
import { useLocale } from "./locales";
import type {
  ExtensionState,
  NavTab,
  PillState,
  Post,
  Profile,
  ProfileProgressEvent,
  Run,
  ViewMode
} from "./types";

const EXT_ID_STORAGE_KEY = "radar_ext_id";

type ExtConnState = "disconnected" | "connected" | "reload";
type DbConnState = "checking" | "ok" | "offline";

export function App() {
  const { locale, t } = useLocale();
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");

  const [extId, setExtId] = useState<string>(
    () => localStorage.getItem(EXT_ID_STORAGE_KEY) || ""
  );
  const [extConn, setExtConn] = useState<ExtConnState>("disconnected");
  const [dbConn, setDbConn] = useState<DbConnState>("checking");
  const [detected, setDetected] = useState<PillState | null>(null);
  const [durationMin, setDurationMin] = useState("5");
  const [autoEngage, setAutoEngage] = useState(true);

  const [runStatus, setRunStatus] = useState("idle");
  const [timeLeftSec, setTimeLeftSec] = useState(0);
  const [likedCount, setLikedCount] = useState(0);
  const [followedCount, setFollowedCount] = useState(0);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [checkpointMsg, setCheckpointMsg] = useState<string | null>(null);

  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [posts, setPosts] = useState<Post[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>("liked");

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedProfileKey, setSelectedProfileKey] = useState("");
  const [profileUrl, setProfileUrl] = useState("");
  const [profileStyle, setProfileStyle] = useState("");
  const [profileScanStatus, setProfileScanStatus] = useState<PillState | null>(
    null
  );
  const [profileProgress, setProfileProgress] =
    useState<ProfileProgressEvent | null>(null);
  const [scanningProfile, setScanningProfile] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);

  const tRef = useRef(t);
  const userRef = useRef<User | null>(user);
  const extIdRef = useRef(extId);
  const profileStyleRef = useRef(profileStyle);
  const selectedRunIdRef = useRef(selectedRunId);
  const activeRunIdRef = useRef(activeRunId);

  tRef.current = t;
  userRef.current = user;
  extIdRef.current = extId;
  profileStyleRef.current = profileStyle;
  selectedRunIdRef.current = selectedRunId;
  activeRunIdRef.current = activeRunId;

  const syncAuthToExtension = useCallback(
    async (currentUser: User | null, idOverride?: string) => {
      const targetId = (
        idOverride !== undefined ? idOverride : extIdRef.current
      ).trim();
      try {
        if (currentUser) {
          const idToken = await currentUser.getIdToken();
          await extSend(
            {
              type: "SET_AUTH",
              apiBase: EXTENSION_API_BASE,
              auth: {
                uid: currentUser.uid,
                email: currentUser.email || "",
                displayName: currentUser.displayName || "",
                idToken
              }
            },
            10000,
            targetId
          );
        } else {
          await extSend({ type: "CLEAR_AUTH" }, 10000, targetId);
        }
      } catch {
        // extension may not be connected yet
      }
    },
    []
  );

  const syncFromExtState = useCallback((st?: ExtensionState) => {
    if (!st) return;
    const msg = tRef.current;
    if (st.runId) setActiveRunId(st.runId);
    if (st.status) setRunStatus(st.status);
    if (st.platform) {
      const fCount = Number(
        st.profile?.following_count || st.profile?.following?.length || 0
      );
      const hasHandle = Boolean(st.profile?.handle);
      const suffix = hasHandle
        ? ` · @${st.profile?.handle}${fCount > 0 ? ` (${fCount} ${msg.scan.followingSuffix})` : ""}`
        : ` · ${msg.scan.openProfileHint}`;
      setDetected({
        text: `${st.platform.toUpperCase()}${suffix}`,
        tone: hasHandle ? "ok" : "neutral"
      });
    }
    if (st.profile?.style_description && !profileStyleRef.current.trim()) {
      setProfileStyle(st.profile.style_description);
    }
    setTimeLeftSec(st.active ? Number(st.remainingSec || 0) : 0);
    setLikedCount(Number(st.likedCount || 0));
    setFollowedCount(Number(st.followedCount || 0));
    if (st.status === "paused_checkpoint") {
      setCheckpointMsg(st.lastError || msg.checkpoint.defaultMsg);
    } else {
      setCheckpointMsg(null);
    }
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      await getHealth();
      setDbConn("ok");
    } catch {
      setDbConn("offline");
    }
  }, []);

  const loadProfiles = useCallback(async (selectKey?: string | null) => {
    try {
      const list = await getProfiles();
      setProfiles(list);
      if (selectKey !== undefined && selectKey !== null) {
        const found = list.find((p) => profileKey(p) === selectKey);
        if (found) {
          setSelectedProfileKey(selectKey);
          setProfileStyle(found.style_description || "");
        }
      }
    } catch {
      // ignore transient profile load error
    }
  }, []);

  const loadPosts = useCallback(async (runIdOverride?: string) => {
    const targetRunId =
      runIdOverride !== undefined ? runIdOverride : selectedRunIdRef.current;
    const list = await getPosts(targetRunId || undefined);
    setPosts(list);
  }, []);

  const loadRuns = useCallback(async (selectId?: string | null) => {
    const list = await getRuns();
    setRuns(list);

    const prev =
      selectId !== undefined && selectId !== null
        ? selectId
        : selectedRunIdRef.current;
    const validSel = prev && list.some((r) => r.id === prev) ? prev : "";
    if (selectId !== undefined && selectId !== null) {
      setSelectedRunId(validSel);
    }

    const currentRun = list.find(
      (r) => r.id === (validSel || activeRunIdRef.current)
    );
    if (currentRun) {
      setRunStatus(currentRun.status);
      setLikedCount(Number(currentRun.liked_count || 0));
      setFollowedCount(Number(currentRun.followed_count || 0));
      if (currentRun.status === "running" && currentRun.ends_at) {
        const left = Math.max(
          0,
          Math.ceil((new Date(currentRun.ends_at).getTime() - Date.now()) / 1000)
        );
        setTimeLeftSec(left);
      } else {
        setTimeLeftSec(0);
      }
      if (currentRun.status === "paused_checkpoint") {
        setCheckpointMsg(currentRun.last_error || tRef.current.checkpoint.defaultRunMsg);
      } else {
        setCheckpointMsg(null);
      }
    }
  }, []);

  const pingExtension = useCallback(
    async (idOverride?: string): Promise<boolean> => {
      const id = (idOverride !== undefined ? idOverride : extIdRef.current).trim();
      if (id) {
        localStorage.setItem(EXT_ID_STORAGE_KEY, id);
      }
      try {
        const res = await extSend({ type: "PING" }, 15000, id);
        if (res && res.ok) {
          setExtConn("connected");
          ensureKeepalive(id);
          syncFromExtState(res.state);
          await syncAuthToExtension(userRef.current, id);
          return true;
        }
        throw new Error(res.error || "Unexpected response");
      } catch (err) {
        console.debug("[radar] Extension error:", err);
        setExtConn("disconnected");
        return false;
      }
    },
    [syncAuthToExtension, syncFromExtState]
  );

  useEffect(() => {
    return onIdTokenChanged(auth, (currentUser) => {
      userRef.current = currentUser;
      setUser(currentUser);
      setAuthLoading(false);
      void syncAuthToExtension(currentUser);
    });
  }, [syncAuthToExtension]);

  useEffect(() => {
    if (!user) return;
    void checkHealth();
    void loadProfiles();
    void loadRuns();
    void loadPosts();
    probeBridge();
    if (extIdRef.current) {
      void pingExtension(extIdRef.current);
    }

    const offReady = onBridgeReady((detectedId) => {
      if (detectedId) {
        setExtId(detectedId);
        localStorage.setItem(EXT_ID_STORAGE_KEY, detectedId);
      }
      void pingExtension(detectedId || extIdRef.current);
    });
    const offProgress = onProfileProgress((ev) => {
      setProfileProgress(ev);
    });
    const offInvalid = onBridgeInvalidated(() => {
      setExtConn("reload");
    });

    return () => {
      offReady();
      offProgress();
      offInvalid();
    };
  }, [user, checkHealth, loadPosts, loadProfiles, loadRuns, pingExtension]);

  useEffect(() => {
    if (!user || runStatus !== "running") return;
    const id = window.setInterval(() => {
      void loadRuns();
      void loadPosts();
    }, 3000);
    return () => window.clearInterval(id);
  }, [user, runStatus, loadPosts, loadRuns]);

  const handleLogout = async () => {
    await syncAuthToExtension(null);
    await signOut(auth);
  };

  const handleDetect = async () => {
    setDetected({ text: t.scan.detecting, tone: "neutral" });
    try {
      const res = await extSend(
        { type: "DETECT_CONTEXT", apiBase: EXTENSION_API_BASE },
        15000,
        extIdRef.current
      );
      syncFromExtState(res.state);
      if (!res.ok) {
        setDetected({
          text: res.error || t.scan.detectFailed,
          tone: "err"
        });
      }
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      setDetected({
        text:
          msg.includes("invalidated") || msg.includes("timed out")
            ? t.scan.refreshReconnect
            : msg,
        tone: "err"
      });
    }
  };

  const handleStart = async () => {
    const ok = await pingExtension();
    if (!ok) return;
    const durationSec = Math.round((Number(durationMin) || 5) * 60);
    try {
      const extRes = await extSend(
        {
          type: "START_SCAN",
          platform: "auto",
          durationSec,
          autoEngage,
          profileStyle: profileStyle.trim(),
          apiBase: EXTENSION_API_BASE
        },
        35000,
        extIdRef.current
      );
      const nextRunId = extRes.state?.runId ?? null;
      if (extRes.ok && nextRunId) {
        setActiveRunId(nextRunId);
      }
      syncFromExtState(extRes.state);
      await loadRuns(nextRunId);
      await loadPosts(nextRunId || undefined);
    } catch (err) {
      console.debug("[radar] Start failed:", err);
    }
  };

  const handleStop = async () => {
    try {
      const res = await extSend({ type: "STOP_SCAN" }, 15000, extIdRef.current);
      syncFromExtState(res.state);
      await loadRuns();
      await loadPosts();
    } catch (err) {
      console.debug("[radar] Stop failed:", err);
    }
  };

  const handleFocusTab = async () => {
    try {
      await extSend({ type: "FOCUS_TAB" }, 15000, extIdRef.current);
    } catch (err) {
      console.debug("[radar] Focus failed:", err);
    }
  };

  const handleResume = async () => {
    try {
      const res = await extSend(
        { type: "RESUME_SCAN" },
        15000,
        extIdRef.current
      );
      syncFromExtState(res.state);
    } catch (err) {
      console.debug("[radar] Resume failed:", err);
    }
  };

  const handleSelectProfile = (key: string) => {
    setSelectedProfileKey(key);
    const prof = profiles.find((p) => profileKey(p) === key);
    setProfileStyle(prof?.style_description || "");
  };

  const handleScanProfile = async () => {
    const url = profileUrl.trim();
    if (!url) {
      setProfileScanStatus({ text: t.profile.enterUrl, tone: "err" });
      return;
    }
    setScanningProfile(true);
    setProfileScanStatus({ text: t.profile.scanning, tone: "neutral" });
    setProfileProgress({ pct: 3, message: t.profile.startingScan });
    try {
      const res = await extSend(
        {
          type: "SCAN_PROFILE_URL",
          profileUrl: url,
          apiBase: EXTENSION_API_BASE,
          locale
        },
        90000,
        extIdRef.current
      );
      if (!res.ok) throw new Error(res.error || "Scan failed");
      const prof = res.profile || ({} as Profile);
      const k = profileKey(prof);
      await loadProfiles(k);
      if (prof.style_description !== undefined) {
        setProfileStyle(prof.style_description || "");
      }
      setProfileProgress({
        pct: 100,
        message: `${t.profile.donePrefix} — @${prof.handle} (${prof.following_count || 0} ${t.profile.followingWord}, ${prof.recent_posts_count || 0} ${t.profile.postsWord})`
      });
      setProfileScanStatus({
        text: `${t.profile.scannedPrefix} @${prof.handle}`,
        tone: "ok"
      });
    } catch (err) {
      const errMsg = String((err as Error)?.message || err);
      setProfileProgress({
        pct: 100,
        message: `${t.profile.failedPrefix}: ${errMsg}`,
        isError: true
      });
      setProfileScanStatus({ text: errMsg, tone: "err" });
    } finally {
      setScanningProfile(false);
    }
  };

  const handleSaveStyle = async () => {
    const prof = profiles.find((p) => profileKey(p) === selectedProfileKey);
    if (!prof) {
      setProfileScanStatus({
        text: t.profile.selectFirst,
        tone: "err"
      });
      return;
    }
    const styleDesc = profileStyle.trim();
    setSavingStyle(true);
    try {
      await syncProfileStyle(prof.platform, prof.handle, styleDesc);
      await loadProfiles(selectedProfileKey);
      try {
        await extSend(
          {
            type: "UPDATE_PROFILE_STYLE",
            apiBase: EXTENSION_API_BASE,
            platform: prof.platform,
            handle: prof.handle,
            style_description: styleDesc
          },
          15000,
          extIdRef.current
        );
      } catch {
        // extension may not be connected
      }
      setProfileScanStatus({
        text: `${t.profile.savedPrefix} @${prof.handle}`,
        tone: "ok"
      });
    } catch (err) {
      setProfileScanStatus({
        text: String((err as Error)?.message || err),
        tone: "err"
      });
    } finally {
      setSavingStyle(false);
    }
  };

  const selectedRun = runs.find((r) => r.id === selectedRunId) || null;
  const activeFrameProfile = (() => {
    if (selectedRun?.platform && selectedRun.account_handle) {
      const runHandle = selectedRun.account_handle;
      const matched = profiles.find(
        (p) =>
          p.platform === selectedRun.platform &&
          p.handle.toLowerCase() === runHandle.toLowerCase()
      );
      if (matched) return matched;
      return {
        platform: selectedRun.platform,
        handle: runHandle,
        style_description: selectedRun.profile_style || ""
      };
    }
    return (
      profiles.find((p) => profileKey(p) === selectedProfileKey) ||
      profiles[0] ||
      null
    );
  })();

  const handleImproveStyle = async (
    shouldLike: Post[],
    shouldAvoid: Post[]
  ) => {
    if (!activeFrameProfile) {
      throw new Error(t.posts.improveStyleNoProfile);
    }
    const res = await improveProfileStyle({
      platform: activeFrameProfile.platform,
      handle: activeFrameProfile.handle,
      current_style: activeFrameProfile.style_description || "",
      should_like: shouldLike.map((p) => ({
        url: p.url,
        author_handle: p.author_handle || "",
        author_name: p.author_name || "",
        caption: p.caption || "",
        vibe_score: p.vibe_score ?? null
      })),
      should_avoid: shouldAvoid.map((p) => ({
        url: p.url,
        author_handle: p.author_handle || "",
        author_name: p.author_name || "",
        caption: p.caption || "",
        vibe_score: p.vibe_score ?? null
      })),
      locale
    });
    const key = profileKey(res.profile);
    await Promise.all([
      loadProfiles(key || selectedProfileKey),
      loadPosts(selectedRunId)
    ]);
    if (
      !selectedProfileKey ||
      selectedProfileKey === key ||
      selectedProfileKey === profileKey(activeFrameProfile)
    ) {
      setProfileStyle(res.style_description);
    }
    try {
      await extSend(
        {
          type: "UPDATE_PROFILE_STYLE",
          apiBase: EXTENSION_API_BASE,
          platform: res.profile.platform,
          handle: res.profile.handle,
          style_description: res.style_description
        },
        15000,
        extIdRef.current
      );
    } catch {
      // extension may not be connected
    }
  };

  const handleRunChange = (runId: string) => {
    setSelectedRunId(runId);
    void loadPosts(runId);
  };

  const handleRefresh = () => {
    void loadRuns();
    void loadPosts();
  };

  if (authLoading) {
    return (
      <div className="auth-screen">
        <div className="auth-card">{t.auth.checkingSession}</div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  const extLabel =
    extConn === "connected"
      ? t.header.extConnected
      : extConn === "reload"
        ? t.header.extReload
        : t.header.extNotConnected;

  const dbLabel =
    dbConn === "ok"
      ? t.header.dbOk
      : dbConn === "offline"
        ? t.header.dbOffline
        : t.header.dbChecking;

  const systemStatus: PillState & { detail: string } =
    extConn === "connected" && dbConn === "ok"
      ? {
          text: t.header.systemOk,
          tone: "ok",
          detail: `${extLabel} · ${dbLabel} (${t.header.recheckHint})`
        }
      : dbConn === "checking"
        ? {
            text: t.header.systemChecking,
            tone: "neutral",
            detail: `${extLabel} · ${dbLabel}`
          }
        : {
            text:
              extConn === "reload"
                ? t.header.extReload
                : dbConn === "offline"
                  ? t.header.dbOffline
                  : t.header.extNotConnected,
            tone: "err",
            detail: `${extLabel} · ${dbLabel} (${t.header.recheckHint})`
          };

  const detectedPill: PillState = detected ?? {
    text: t.scan.autoDetectPending,
    tone: "neutral"
  };

  const profileStatusPill: PillState = profileScanStatus ?? {
    text: t.profile.idle,
    tone: "neutral"
  };

  const assessedCount = posts.filter((p) => p.vibe_score != null).length;
  const outlierRatios = posts
    .map((p) => Number(p.outlier_ratio))
    .filter((v) => Number.isFinite(v) && v > 0);
  const topOutlier = outlierRatios.length
    ? `${Math.max(...outlierRatios).toFixed(2)}×`
    : "—";

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        userEmail={user.email || user.displayName || user.uid}
        onSelectTab={setActiveTab}
        onLogout={() => void handleLogout()}
      />
      <div className="content-col">
        <Header
          title={activeTab === "profiles" ? t.nav.profiles : t.nav.dashboard}
          systemStatus={systemStatus}
          onRecheck={() => {
            void checkHealth();
            void pingExtension();
          }}
        />
        <main>
          {activeTab === "dashboard" ? (
            <>
              <ScanControls
                detected={detectedPill}
                durationMin={durationMin}
                autoEngage={autoEngage}
                isActive={runStatus === "running"}
                onDetect={() => void handleDetect()}
                onDurationChange={setDurationMin}
                onAutoEngageChange={setAutoEngage}
                onStart={() => void handleStart()}
                onStop={() => void handleStop()}
              />
              {checkpointMsg && (
                <CheckpointBanner
                  message={checkpointMsg}
                  onFocusTab={() => void handleFocusTab()}
                  onResume={() => void handleResume()}
                />
              )}
              <KpiStrip
                status={runStatus}
                timeLeftSec={timeLeftSec}
                capturedCount={assessedCount}
                likedCount={likedCount}
                followedCount={followedCount}
                topOutlier={topOutlier}
              />
              <PostsSection
                posts={posts}
                runs={runs}
                selectedRunId={selectedRunId}
                viewMode={viewMode}
                targetProfile={activeFrameProfile}
                onViewModeChange={setViewMode}
                onRunChange={handleRunChange}
                onRefresh={handleRefresh}
                onImproveStyle={handleImproveStyle}
              />
            </>
          ) : (
            <ProfilePanel
              profileUrl={profileUrl}
              profiles={profiles}
              selectedProfileKey={selectedProfileKey}
              profileStyle={profileStyle}
              status={profileStatusPill}
              progress={profileProgress}
              scanning={scanningProfile}
              saving={savingStyle}
              onProfileUrlChange={setProfileUrl}
              onSelectProfile={handleSelectProfile}
              onProfileStyleChange={setProfileStyle}
              onScanProfile={() => void handleScanProfile()}
              onSaveStyle={() => void handleSaveStyle()}
            />
          )}
        </main>
      </div>
    </div>
  );
}
