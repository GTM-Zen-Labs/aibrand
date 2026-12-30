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

function render(st, errOverride = "") {
  const status = (st && st.status) || "idle";
  const pill = el("statusPill");
  pill.textContent = status;
  pill.className = `pill ${status}`;

  const active = Boolean(st && st.active);
  el("btnStart").disabled = active;
  el("btnStop").disabled = !active;

  const captured = (st && st.capturedCount) || 0;
  const target = (st && st.targetPosts) || Number(el("targetPosts").value) || 30;
  el("capturedText").textContent = `${captured} / ${target}`;
  el("runIdText").textContent = st && st.runId ? st.runId.slice(0, 16) : "—";

  const box = el("checkpointBox");
  if (status === "paused_checkpoint") {
    box.classList.add("show");
  } else {
    box.classList.remove("show");
  }

  el("errText").textContent = errOverride || (st && st.lastError) || "";
}

async function refresh() {
  const res = await send({ type: "PING" });
  if (res.ok) {
    render(res.state);
  } else {
    render(null, res.error);
  }
}

el("btnStart").addEventListener("click", async () => {
  el("btnStart").disabled = true;
  el("errText").textContent = "Starting…";
  const res = await send({
    type: "START_SCAN",
    platform: el("platform").value,
    topic: el("topic").value.trim(),
    targetPosts: Number(el("targetPosts").value) || 30,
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

el("btnDashboard").addEventListener("click", async () => {
  await send({ type: "OPEN_DASHBOARD" });
});

refresh();
setInterval(refresh, 1500);
