const el = (id) => document.getElementById(id);
let styleDirty = false;
let currentPlatform = "";
let currentHandle = "";

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, error: "Empty response" });
    });
  });
}

function fmtTimer(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function render(st, errOverride = "") {
  const status = (st && st.status) || "idle";
  const pill = el("statusPill");
  pill.textContent = status;
  pill.className = `pill ${status}`;

  const active = Boolean(st && st.active);
  el("btnStart").disabled = active;
  el("btnStop").disabled = !active;

  if (st && st.platform) {
    currentPlatform = st.platform;
    el("detectedPlatform").textContent = st.platform.toUpperCase();
  } else {
    el("detectedPlatform").textContent = "No social tab";
  }

  const prof = (st && st.profile) || {};
  if (prof.handle) {
    currentHandle = prof.handle;
    const fCount = Number(prof.following_count || (prof.following && prof.following.length) || 0);
    el("detectedProfile").textContent = fCount > 0 ? ` · @${prof.handle} (${fCount} following)` : ` · @${prof.handle}`;
  } else {
    el("detectedProfile").textContent = " · (profile not detected)";
  }

  if (!styleDirty && prof.style_description && !el("profileStyle").value.trim()) {
    el("profileStyle").value = prof.style_description;
  }

  el("timerText").textContent = active ? fmtTimer(st.remainingSec) : "00:00";
  el("capturedText").textContent = String((st && st.capturedCount) || 0);
  el("likedText").textContent = String((st && st.likedCount) || 0);
  el("followedText").textContent = String((st && st.followedCount) || 0);

  const box = el("checkpointBox");
  if (status === "paused_checkpoint") box.classList.add("show");
  else box.classList.remove("show");

  el("errText").textContent = errOverride || (st && st.lastError) || "";
}

async function detect() {
  const res = await send({ type: "DETECT_CONTEXT", apiBase: "http://127.0.0.1:8787" });
  if (res.ok && res.profile && res.profile.style_description && !styleDirty) {
    el("profileStyle").value = res.profile.style_description;
  }
  render(res.state, res.ok ? "" : res.error);
}

async function refresh() {
  const res = await send({ type: "PING" });
  if (res.ok) render(res.state);
  else render(null, res.error);
}

el("profileStyle").addEventListener("input", () => {
  styleDirty = true;
});

el("profileStyle").addEventListener("blur", async () => {
  const val = el("profileStyle").value.trim();
  if (!styleDirty) return;
  await send({
    type: "UPDATE_PROFILE_STYLE",
    platform: currentPlatform,
    handle: currentHandle,
    style_description: val
  });
});

el("btnDetect").addEventListener("click", detect);

el("btnStart").addEventListener("click", async () => {
  el("btnStart").disabled = true;
  el("errText").textContent = "Starting…";
  const mins = Number(el("durationMin").value) || 5;
  const res = await send({
    type: "START_SCAN",
    platform: "auto",
    durationSec: Math.round(mins * 60),
    autoEngage: el("autoEngage").checked,
    profileStyle: el("profileStyle").value.trim(),
    apiBase: "http://127.0.0.1:8787"
  });
  styleDirty = false;
  render(res.state, res.ok ? "" : res.error);
});

el("btnStop").addEventListener("click", async () => {
  const res = await send({ type: "STOP_SCAN" });
  render(res.state, res.ok ? "" : res.error);
});

el("btnFocus").addEventListener("click", async () => {
  const res = await send({ type: "FOCUS_TAB" });
  if (!res.ok) el("errText").textContent = res.error;
});

el("btnResume").addEventListener("click", async () => {
  const res = await send({ type: "RESUME_SCAN" });
  render(res.state, res.ok ? "" : res.error);
});

el("btnDashboard").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

detect();
setInterval(refresh, 1000);
