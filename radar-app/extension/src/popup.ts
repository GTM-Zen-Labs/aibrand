import { installWindowBugReporter } from "./shared/runtime";
import type { ExtensionResponse, ScanSnapshot } from "./shared/types";

installWindowBugReporter("extension:popup");

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

function send(msg: Record<string, unknown>): Promise<ExtensionResponse> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res: ExtensionResponse | undefined) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, error: "Empty response" });
    });
  });
}

function fmtTimer(sec: number | undefined): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

let wasAuthed = false;

function render(st: ScanSnapshot | null | undefined, errOverride = ""): void {
  const authed = Boolean(st?.auth?.uid);
  el("authGate").classList.toggle("hidden", authed);
  el("authBar").classList.toggle("hidden", !authed);
  el("scannerBody").classList.toggle("hidden", !authed);

  if (authed && st?.auth) {
    el("authEmail").textContent = st.auth.email || st.auth.displayName || st.auth.uid;
  }

  const status = st?.status || "idle";
  const pill = el("statusPill");
  pill.textContent = authed ? status : "locked";
  pill.className = `pill ${authed ? status : "stopped"}`;

  if (!authed) {
    el("errText").textContent = errOverride || "";
    wasAuthed = false;
    return;
  }

  if (!wasAuthed) {
    wasAuthed = true;
    void detect();
  }

  const active = Boolean(st?.active);
  el<HTMLButtonElement>("btnStart").disabled = active;
  el<HTMLButtonElement>("btnStop").disabled = !active;

  el("detectedPlatform").textContent = st?.platform
    ? st.platform.toUpperCase()
    : "No social tab";

  const prof = st?.profile;
  if (prof?.handle) {
    el("detectedProfile").textContent = ` · @${prof.handle}`;
    el("detectedProfile").title = `@${prof.handle}`;
  } else {
    el("detectedProfile").textContent = " · (profile not detected)";
    el("detectedProfile").title = "";
  }

  const styleText = (prof?.style_description || "").trim();
  el("profileStyle").textContent =
    styleText || "No profile style saved yet. Scan & save on the dashboard.";

  el("timerText").textContent = active ? fmtTimer(st?.remainingSec) : "00:00";
  el("capturedText").textContent = String(st?.assessedCount || 0);
  el("likedText").textContent = String(st?.likedCount || 0);
  el("followedText").textContent = String(st?.followedCount || 0);

  const box = el("checkpointBox");
  if (status === "paused_checkpoint") box.classList.add("show");
  else box.classList.remove("show");

  el("errText").textContent = errOverride || st?.lastError || "";
}

async function detect(): Promise<void> {
  const res = await send({ type: "DETECT_CONTEXT", apiBase: "http://127.0.0.1:8787" });
  render(res.state, res.ok ? "" : res.error || "");
}

async function refresh(): Promise<void> {
  const res = await send({ type: "PING" });
  if (res.ok) render(res.state);
  else render(null, res.error || "");
}

el("btnDetect").addEventListener("click", () => void detect());

el("btnStart").addEventListener("click", async () => {
  el<HTMLButtonElement>("btnStart").disabled = true;
  el("errText").textContent = "Starting…";
  const mins = Number(el<HTMLInputElement>("durationMin").value) || 5;
  const res = await send({
    type: "START_SCAN",
    platform: "auto",
    durationSec: Math.round(mins * 60),
    autoEngage: el<HTMLInputElement>("autoEngage").checked,
    apiBase: "http://127.0.0.1:8787"
  });
  render(res.state, res.ok ? "" : res.error || "");
});

el("btnStop").addEventListener("click", async () => {
  const res = await send({ type: "STOP_SCAN" });
  render(res.state, res.ok ? "" : res.error || "");
});

el("btnFocus").addEventListener("click", async () => {
  const res = await send({ type: "FOCUS_TAB" });
  if (!res.ok) el("errText").textContent = res.error || "";
});

el("btnResume").addEventListener("click", async () => {
  const res = await send({ type: "RESUME_SCAN" });
  render(res.state, res.ok ? "" : res.error || "");
});

el("btnSignIn").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

el("btnSignOut").addEventListener("click", async () => {
  const res = await send({ type: "CLEAR_AUTH" });
  render(res.state, res.ok ? "" : res.error || "");
});

el("btnDashboard").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

void refresh();
setInterval(() => void refresh(), 1000);
