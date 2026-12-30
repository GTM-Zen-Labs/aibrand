(() => {
  const CHECKPOINT_URL_MARKERS = [
    "/checkpoint",
    "/login",
    "two_step_verification",
    "/challenge/",
    "/verify"
  ];
  const CHECKPOINT_TEXT_MARKERS = [
    "verify you are human",
    "drag the slider",
    "security check",
    "confirm your identity",
    "captcha",
    "xác minh danh tính",
    "kéo thanh trượt",
    "kiểm tra bảo mật"
  ];

  let scrolling = false;
  let scrollTimer = null;

  function isCheckpoint() {
    const href = (location.href || "").toLowerCase();
    if (CHECKPOINT_URL_MARKERS.some((m) => href.includes(m))) return true;
    const text = ((document.body && document.body.innerText) || "").slice(0, 4000).toLowerCase();
    return CHECKPOINT_TEXT_MARKERS.some((m) => text.includes(m));
  }

  function stopScroll() {
    scrolling = false;
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
  }

  function scrollStep() {
    if (!scrolling) return;
    if (isCheckpoint()) {
      stopScroll();
      chrome.runtime.sendMessage({
        type: "CHECKPOINT_DETECTED",
        url: location.href
      }).catch(() => {});
      return;
    }

    const delta = 800 + Math.floor(Math.random() * 420);
    window.scrollBy({ top: delta, behavior: "smooth" });
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true })
    );

    const delay = 2200 + Math.floor(Math.random() * 2300);
    scrollTimer = setTimeout(scrollStep, delay);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
    chrome.runtime.sendMessage({
      type: "RAW_PAYLOAD",
      platform: event.data.platform,
      url: event.data.url,
      body: event.data.body
    }).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === "START_SCROLL") {
      if (!scrolling) {
        scrolling = true;
        scrollStep();
      }
      sendResponse({ ok: true, scrolling: true });
      return true;
    }
    if (msg.type === "STOP_SCROLL") {
      stopScroll();
      sendResponse({ ok: true, scrolling: false });
      return true;
    }
    if (msg.type === "PING_CONTENT") {
      sendResponse({ ok: true, scrolling, url: location.href });
      return true;
    }
  });
})();
