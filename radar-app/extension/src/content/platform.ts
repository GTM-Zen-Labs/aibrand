import type { Platform } from "../shared/types";

export const CHECKPOINT_URL_MARKERS = [
  "/checkpoint",
  "/login",
  "two_step_verification",
  "/challenge/",
  "/verify"
];

export const CHECKPOINT_TEXT_MARKERS = [
  "verify you are human",
  "drag the slider",
  "security check",
  "confirm your identity",
  "captcha",
  "xác minh danh tính",
  "kéo thanh trượt",
  "kiểm tra bảo mật"
];

const host = location.hostname || "";
export const platform: Platform = host.includes("facebook.com")
  ? "facebook"
  : host.includes("tiktok.com")
    ? "tiktok"
    : "";

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function isVisible(el: Element | null | undefined): el is HTMLElement {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
}

export function isCheckpoint(): boolean {
  const href = (location.href || "").toLowerCase();
  if (CHECKPOINT_URL_MARKERS.some((m) => href.includes(m))) return true;
  const text = ((document.body && document.body.innerText) || "").slice(0, 4000).toLowerCase();
  return CHECKPOINT_TEXT_MARKERS.some((m) => text.includes(m));
}

export function parseCompactCount(raw: string | null | undefined): number | null {
  const text = String(raw || "").trim().replace(/,/g, "");
  const m = text.match(/^(\d+(?:\.\d+)?)([KMB])?$/i);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = (m[2] || "").toUpperCase();
  const mult = suffix === "K" ? 1e3 : suffix === "M" ? 1e6 : suffix === "B" ? 1e9 : 1;
  return Math.round(base * mult);
}

export function extractJsonObjectAfter(
  text: string,
  marker: string
): Record<string, unknown> | null {
  const idx = text.indexOf(marker);
  if (idx === -1) return null;
  const start = text.indexOf("{", idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
