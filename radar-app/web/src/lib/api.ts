import type { HealthResponse, Post, Profile, Run } from "../types";
import { auth } from "./firebase";

// In Vite dev (:5173), extension service workers still hit :8787 (host_permissions).
export const EXTENSION_API_BASE: string =
  import.meta.env.VITE_API_BASE ||
  (import.meta.env.DEV ? "http://127.0.0.1:8787" : window.location.origin);

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(url, {
    ...init,
    headers: {
      ...authHeaders,
      ...(init?.headers as Record<string, string> | undefined)
    }
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new ApiError(res.status, data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health");
  const data = (await res.json()) as HealthResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.db || "error");
  }
  return data;
}

export async function getMe(): Promise<{ uid: string; email: string }> {
  return fetchJson<{ uid: string; email: string }>("/api/me");
}

export async function getRuns(): Promise<Run[]> {
  const data = await fetchJson<{ runs?: Run[] }>("/api/runs");
  return data.runs ?? [];
}

export async function getPosts(runId?: string): Promise<Post[]> {
  const url = runId
    ? `/api/posts?run_id=${encodeURIComponent(runId)}`
    : "/api/posts";
  const data = await fetchJson<{ posts?: Post[] }>(url);
  return data.posts ?? [];
}

export async function getProfiles(): Promise<Profile[]> {
  const data = await fetchJson<{ profiles?: Profile[] }>("/api/profiles");
  return data.profiles ?? [];
}

export async function syncProfileStyle(
  platform: string,
  handle: string,
  style_description: string
): Promise<void> {
  await fetchJson("/api/profiles/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ platform, handle, style_description })
  });
}

export interface StyleFeedbackItem {
  url?: string;
  author_handle?: string;
  author_name?: string;
  caption?: string;
  vibe_score?: number | null;
}

export async function improveProfileStyle(payload: {
  platform: string;
  handle: string;
  current_style?: string;
  should_like: StyleFeedbackItem[];
  should_avoid: StyleFeedbackItem[];
  locale: string;
}): Promise<{ profile: Profile; style_description: string }> {
  return fetchJson("/api/profiles/improve-style", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function fmtNum(n?: number | null): string {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

export function fmtTimer(sec?: number | null): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function profileKey(p?: Pick<Profile, "platform" | "handle"> | null): string {
  return p && p.platform && p.handle ? `${p.platform}:${p.handle}` : "";
}
