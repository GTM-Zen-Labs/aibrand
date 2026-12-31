import { useCallback, useEffect, useRef, useState } from "react";
import { CheckpointBanner } from "./components/CheckpointBanner";
import { Header } from "./components/Header";
import { KpiStrip } from "./components/KpiStrip";
import { PostsSection } from "./components/PostsSection";
import { ProfilePanel } from "./components/ProfilePanel";
import { ScanControls } from "./components/ScanControls";
import {
  EXTENSION_API_BASE,
  getHealth,
  getPosts,
  getProfiles,
  getRuns,
  profileKey,
  syncProfileStyle
} from "./lib/api";
import {
  ensureKeepalive,
  extSend,
  onBridgeInvalidated,
  onBridgeReady,
  onProfileProgress
} from "./lib/extensionBridge";
import type {
  ExtensionState,
  PillState,
  Post,
  Profile,
  ProfileProgressEvent,
  Run,
  ViewMode
} from "./types";

const EXT_ID_STORAGE_KEY = "radar_ext_id";

export function App() {
  const [extId, setExtId] = useState<string>(
    () => localStorage.getItem(EXT_ID_STORAGE_KEY) || ""
  );
  const [extStatus, setExtStatus] = useState<PillState>({
    text: "Not connected",
    tone: "neutral"
  });
  const [dbStatus, setDbStatus] = useState<PillState>({
    text: "DB: checking…",
    tone: "neutral"
  });
  const [detected, setDetected] = useState<PillState>({
    text: "Auto-detect pending",
    tone: "neutral"
  });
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
  const [profileScanStatus, setProfileScanStatus] = useState<PillState>({
    text: "Idle",
    tone: "neutral"
  });
  const [profileProgress, setProfileProgress] =
    useState<ProfileProgressEvent | null>(null);
  const [scanningProfile, setScanningProfile] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);

  const extIdRef = useRef(extId);
  const profileStyleRef = useRef(profileStyle);
  const selectedRunIdRef = useRef(selectedRunId);
  const activeRunIdRef = useRef(activeRunId);

  extIdRef.current = extId;
  profileStyleRef.current = profileStyle;
  selectedRunIdRef.current = selectedRunId;
  activeRunIdRef.current = activeRunId;

  const syncFromExtState = useCallback((st?: ExtensionState) => {
    if (!st) return;
    if (st.runId) setActiveRunId(st.runId);
    if (st.status) setRunStatus(st.status);
    if (st.platform) {
      const fCount = Number(
        st.profile?.following_count || st.profile?.following?.length || 0
      );
      const hasHandle = Boolean(st.profile?.handle);
      const suffix = hasHandle
        ? ` · @${st.profile?.handle}${fCount > 0 ? ` (${fCount} following)` : ""}`
        : " · open profile / log in";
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
      setCheckpointMsg(
        st.lastError || "Checkpoint or login detected in your social tab."
      );
    } else {
      setCheckpointMsg(null);
    }
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      await getHealth();
      setDbStatus({ text: "DB: postgres OK", tone: "ok" });
    } catch {
      setDbStatus({ text: "DB: offline", tone: "err" });
    }
  }, []);

  const loadProfiles = useCallback(
    async (selectKey?: string | null) => {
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
    },
    []
  );

  const loadPosts = useCallback(async (runIdOverride?: string) => {
    const targetRunId =
      runIdOverride !== undefined ? runIdOverride : selectedRunIdRef.current;
    const list = await getPosts(targetRunId || undefined);
    setPosts(list);
  }, []);

  const loadRuns = useCallback(
    async (selectId?: string | null) => {
      const list = await getRuns();
      setRuns(list);

      const prev = selectId !== undefined && selectId !== null ? selectId : selectedRunIdRef.current;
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
          setCheckpointMsg(
            currentRun.last_error ||
              "Checkpoint detected. Focus the tab to complete verification."
          );
        } else {
          setCheckpointMsg(null);
        }
      }
    },
    []
  );

  const pingExtension = useCallback(
    async (idOverride?: string): Promise<boolean> => {
      const id = (idOverride !== undefined ? idOverride : extIdRef.current).trim();
      if (id) {
        localStorage.setItem(EXT_ID_STORAGE_KEY, id);
      }
      try {
        const res = await extSend({ type: "PING" }, 15000, id);
        if (res && res.ok) {
          setExtStatus({ text: "Connected", tone: "ok" });
          ensureKeepalive(id);
          syncFromExtState(res.state);
          return true;
        }
        throw new Error(res.error || "Unexpected response");
      } catch (err) {
        console.debug("[radar] Extension error:", err);
        setExtStatus({ text: "Not connected", tone: "err" });
        return false;
      }
    },
    [syncFromExtState]
  );

  useEffect(() => {
    void checkHealth();
    void loadProfiles();
    void loadRuns();
    void loadPosts();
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
      setExtStatus({ text: "Reload page", tone: "err" });
    });

    return () => {
      offReady();
      offProgress();
      offInvalid();
    };
  }, [checkHealth, loadPosts, loadProfiles, loadRuns, pingExtension]);

  useEffect(() => {
    if (runStatus !== "running") return;
    const id = window.setInterval(() => {
      void loadRuns();
      void loadPosts();
    }, 3000);
    return () => window.clearInterval(id);
  }, [runStatus, loadPosts, loadRuns]);

  const handleExtIdChange = (value: string) => {
    setExtId(value);
  };

  const handleDetect = async () => {
    setDetected({ text: "Detecting…", tone: "neutral" });
    try {
      const res = await extSend(
        { type: "DETECT_CONTEXT", apiBase: EXTENSION_API_BASE },
        15000,
        extIdRef.current
      );
      syncFromExtState(res.state);
      if (!res.ok) {
        setDetected({
          text: res.error || "Could not detect social tab",
          tone: "err"
        });
      }
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      setDetected({
        text:
          msg.includes("invalidated") || msg.includes("timed out")
            ? "Refresh page to reconnect"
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
      setProfileScanStatus({ text: "Enter profile URL", tone: "err" });
      return;
    }
    setScanningProfile(true);
    setProfileScanStatus({ text: "Scanning…", tone: "neutral" });
    setProfileProgress({ pct: 3, message: "Starting profile scan…" });
    try {
      const res = await extSend(
        {
          type: "SCAN_PROFILE_URL",
          profileUrl: url,
          apiBase: EXTENSION_API_BASE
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
        message: `Done — @${prof.handle} (${prof.following_count || 0} following, ${prof.recent_posts_count || 0} posts)`
      });
      setProfileScanStatus({ text: `Scanned @${prof.handle}`, tone: "ok" });
    } catch (err) {
      const errMsg = String((err as Error)?.message || err);
      setProfileProgress({ pct: 100, message: `Failed: ${errMsg}`, isError: true });
      setProfileScanStatus({ text: errMsg, tone: "err" });
    } finally {
      setScanningProfile(false);
    }
  };

  const handleSaveStyle = async () => {
    const prof = profiles.find((p) => profileKey(p) === selectedProfileKey);
    if (!prof) {
      setProfileScanStatus({
        text: "Select or scan a profile first",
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
      setProfileScanStatus({ text: `Saved @${prof.handle}`, tone: "ok" });
    } catch (err) {
      setProfileScanStatus({
        text: String((err as Error)?.message || err),
        tone: "err"
      });
    } finally {
      setSavingStyle(false);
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

  const assessedCount = posts.filter((p) => p.vibe_score != null).length;
  const outlierRatios = posts
    .map((p) => Number(p.outlier_ratio))
    .filter((v) => Number.isFinite(v) && v > 0);
  const topOutlier = outlierRatios.length
    ? `${Math.max(...outlierRatios).toFixed(2)}×`
    : "—";

  return (
    <>
      <Header
        extId={extId}
        extStatus={extStatus}
        dbStatus={dbStatus}
        onExtIdChange={handleExtIdChange}
        onPing={() => void pingExtension()}
      />
      <main>
        <ScanControls
          detected={detected}
          durationMin={durationMin}
          autoEngage={autoEngage}
          isActive={runStatus === "running"}
          onDetect={() => void handleDetect()}
          onDurationChange={setDurationMin}
          onAutoEngageChange={setAutoEngage}
          onStart={() => void handleStart()}
          onStop={() => void handleStop()}
        />
        <ProfilePanel
          profileUrl={profileUrl}
          profiles={profiles}
          selectedProfileKey={selectedProfileKey}
          profileStyle={profileStyle}
          status={profileScanStatus}
          progress={profileProgress}
          scanning={scanningProfile}
          saving={savingStyle}
          onProfileUrlChange={setProfileUrl}
          onSelectProfile={handleSelectProfile}
          onProfileStyleChange={setProfileStyle}
          onScanProfile={() => void handleScanProfile()}
          onSaveStyle={() => void handleSaveStyle()}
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
          onViewModeChange={setViewMode}
          onRunChange={handleRunChange}
          onRefresh={handleRefresh}
        />
      </main>
    </>
  );
}
