import type { HealthResponse, Post, Profile, Run } from "../types";

// In Vite dev (:5173), extension service workers still hit :8787 (host_permissions).
export const EXTENSION_API_BASE: string =
  import.meta.env.VITE_API_BASE ||
  (import.meta.env.DEV ? "http://127.0.0.1:8787" : window.location.origin);

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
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
