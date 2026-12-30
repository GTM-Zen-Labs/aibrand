| Aspect | Summary |
|---|---|
| Status | Greenfield design proposal for `radar-app/` (no runtime code or commit hash yet) |
| Interactive diagram | Open [architecture.html](file:///home/vinh/computer-science/social-content/projects/aibrand/radar-app/architecture.html) in a browser (`xdg-open radar-app/architecture.html`) |
| Mode toggle | **With Server** (recommended for scale) vs **Static + Extension** (solo / small scans) |

```text
[TikTok/FB Tab] <-> [Chrome Extension (MV3)] <-> [Radar API Server] -> [LLM & Outlier]
       ^                       |                         |
       |                [Retry Buffer /                  v
  [Radar Web UI] <-----  IndexedDB]               [Research DB]
```

| Component | Role | `With Server` mode | `Static + Extension` mode |
|---|---|---|---|
| **TikTok / FB Tab** | Client's logged-in browser tab | DOM + `MAIN`-world `fetch`/`XHR` hook | Same |
| **Radar Web UI** | Hosted dashboard | Calls `GET /api/research` & sends scan commands | Reads snapshots via extension |
| **Chrome Extension** | MV3 worker & content scripts | Captures JSON batches, uploads via HTTPS | Parses JSON in JS, saves locally |
| **Browser Storage** | Local extension storage | `chrome.storage.local` retry queue | `IndexedDB` primary DB (~50 MB practical) |
| **Trend & Data APIs** | 7d keyword & external data | `keyword_seed_7d`, `keyword_trend_7d`, Glasser | Hidden / unavailable |
| **Radar API Server** | Python backend (`:8765`) | Reuses `cdp_reels.py`, `cdp_feed.py`, outlier math | Hidden / unavailable |
| **Research DB** | Persistent history | Postgres or JSON runs across devices/users | Hidden / unavailable |
| **LLM & Outlier Engine** | Topic & hook scoring | Gemini with server-held API key | Optional BYOK (client key) |

| Dimension | `With Server` | `Static + Extension` |
|---|---|---|
| Data volume | Unlimited historical runs, cross-run dedupe | ~2–5 KB/post JSON metadata fits ~2,000–10,000 posts locally |
| Parser maintenance | Reuses existing Python `viral_analyzer` | Requires JS rewrite of FB/TikTok parsers |
| API keys | Protected server-side | BYOK only (cannot hide shared keys) |
| Multi-device / team | Synced dashboard across any device | Tied to one Chrome profile |
| 7d keyword trends | Supported server-side | Unavailable |
| Hosting cost | One lightweight Python API | $0 static hosting |

| Action | Possible in Extension? | Technique | Risk & caveat |
|---|---|---|---|
| **Auto-scroll** | Yes | Content script `window.scrollBy` + jitter | Low risk; passive feed loading |
| **Read feed JSON** | Yes | `MAIN`-world `fetch`/`XHR` wrapper | Avoids brittle DOM scraping and debug banner |
| **Like / Follow (synthetic)** | Yes | Content script `el.click()` | `isTrusted === false`; platforms may shadow-drop or flag |
| **Like / Follow (trusted)** | Yes | `chrome.debugger` `Input.dispatchMouseEvent` | `isTrusted === true`, but shows Chrome debugging banner |
| **Store distribution** | Restricted | Unlisted CWS / Load Unpacked | Public Web Store may reject automated like/follow |

| Flow | Mode | Step sequence |
|---|---|---|
| **1. Feed Scan & Warmup** | Server | Web UI → Extension → Social Tab → Extension → API (`POST /api/ingest/batch`) → DB → LLM → Web UI |
| **2. Static Local Scan** | Static | Web UI → Extension → Social Tab → Extension → IndexedDB → optional BYOK LLM → Web UI |
| **3. Dashboard Load** | Server | Web UI → API (`GET /api/research`) → DB → Web UI |
| **4. Checkpoint & 2FA** | Both | Extension detects `/checkpoint` or CAPTCHA → halts → Web UI Focus Tab → user solves → resume |
| **5. Keyword Trends 7d** | Server | Web UI → API (`POST /api/keyword-trend`) → Trend APIs → DB → Web UI |
