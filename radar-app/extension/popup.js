const el = (id) => document.getElementById(id);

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

let wasAuthed = false;

function render(st, errOverride = "") {
  const authed = Boolean(st && st.auth && st.auth.uid);
  el("authGate").classList.toggle("hidden", authed);
  el("authBar").classList.toggle("hidden", !authed);
  el("scannerBody").classList.toggle("hidden", !authed);

  if (authed) {
    el("authEmail").textContent = st.auth.email || st.auth.displayName || st.auth.uid;
  }

  const status = (st && st.status) || "idle";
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

  const active = Boolean(st && st.active);
  el("btnStart").disabled = active;
  el("btnStop").disabled = !active;

  if (st && st.platform) {
    el("detectedPlatform").textContent = st.platform.toUpperCase();
  } else {
    el("detectedPlatform").textContent = "No social tab";
  }

  const prof = (st && st.profile) || {};
  if (prof.handle) {
    el("detectedProfile").textContent = ` · @${prof.handle}`;
    el("detectedProfile").title = `@${prof.handle}`;
  } else {
    el("detectedProfile").textContent = " · (profile not detected)";
    el("detectedProfile").title = "";
  }

  const styleText = (prof.style_description || "").trim();
  el("profileStyle").textContent =
    styleText || "No profile style saved yet. Scan & save on the dashboard.";

  el("timerText").textContent = active ? fmtTimer(st.remainingSec) : "00:00";
  el("capturedText").textContent = String((st && st.assessedCount) || 0);
  el("likedText").textContent = String((st && st.likedCount) || 0);
  el("followedText").textContent = String((st && st.followedCount) || 0);

  const box = el("checkpointBox");
  if (status === "paused_checkpoint") box.classList.add("show");
  else box.classList.remove("show");

  el("errText").textContent = errOverride || (st && st.lastError) || "";
}

async function detect() {
  const res = await send({ type: "DETECT_CONTEXT", apiBase: "http://127.0.0.1:8787" });
  render(res.state, res.ok ? "" : res.error);
}

async function refresh() {
  const res = await send({ type: "PING" });
  if (res.ok) render(res.state);
  else render(null, res.error);
}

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
    apiBase: "http://127.0.0.1:8787"
  });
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

el("btnSignIn").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

el("btnSignOut").addEventListener("click", async () => {
  const res = await send({ type: "CLEAR_AUTH" });
  render(res.state, res.ok ? "" : res.error);
});

el("btnDashboard").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

refresh();
setInterval(refresh, 1000);
