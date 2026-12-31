import type { AuthState, PublicAuth } from "../shared/types";
import { scanState } from "./state";

let authState: AuthState | null = null;
let authLoadPromise: Promise<void> | null = null;

export function ensureAuthLoaded(): Promise<void> {
  if (!authLoadPromise) {
    authLoadPromise = new Promise((resolve) => {
      if (!chrome.storage?.local) {
        resolve();
        return;
      }
      chrome.storage.local.get(["radar_auth", "radar_api_base"], (res) => {
        const stored = res?.radar_auth as AuthState | undefined;
        authState = stored && stored.uid ? stored : null;
        const storedBase = res?.radar_api_base;
        if (typeof storedBase === "string" && storedBase.trim()) {
          scanState.apiBase = storedBase.trim().replace(/\/+$/, "");
        }
        resolve();
      });
    });
  }
  return authLoadPromise;
}

export async function setApiBase(raw: unknown): Promise<void> {
  const cleaned = String(raw || "").trim().replace(/\/+$/, "");
  if (!cleaned) return;
  scanState.apiBase = cleaned;
  if (chrome.storage?.local) {
    await new Promise<void>((resolve) =>
      chrome.storage.local.set({ radar_api_base: cleaned }, () => resolve())
    );
  }
}

export function getAuthState(): AuthState | null {
  return authState;
}

export function publicAuth(): PublicAuth | null {
  if (!authState) return null;
  return {
    uid: authState.uid,
    email: authState.email || "",
    displayName: authState.displayName || ""
  };
}

export async function setAuthState(incoming: Partial<AuthState>): Promise<void> {
  authState = {
    uid: String(incoming.uid || ""),
    email: String(incoming.email || ""),
    displayName: String(incoming.displayName || ""),
    idToken: String(incoming.idToken || ""),
    updatedAt: Date.now()
  };
  if (chrome.storage?.local) {
    await new Promise<void>((resolve) =>
      chrome.storage.local.set({ radar_auth: authState }, () => resolve())
    );
  }
}

export async function clearAuthState(): Promise<void> {
  authState = null;
  if (chrome.storage?.local) {
    await new Promise<void>((resolve) =>
      chrome.storage.local.remove("radar_auth", () => resolve())
    );
  }
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (authState?.idToken) {
    return { ...extra, Authorization: `Bearer ${authState.idToken}` };
  }
  return { ...extra };
}
