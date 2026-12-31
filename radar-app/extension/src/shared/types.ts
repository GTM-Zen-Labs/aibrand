export type Platform = "tiktok" | "facebook" | "";

export interface FollowingUser {
  handle: string;
  name?: string;
  signature?: string;
}

export interface RecentPost {
  caption: string;
  hashtags: string[];
  audio_title: string;
}

export interface ProfileData {
  handle: string;
  display_name: string;
  bio: string;
  secUid?: string;
  following?: FollowingUser[];
  following_count?: number;
  following_private?: boolean;
  recent_posts?: RecentPost[];
  recent_posts_count?: number;
  style_description?: string;
}

export interface VisiblePost {
  url: string;
  platform: Platform;
  author_handle: string;
  author_name: string;
  caption: string;
  audio_title: string;
}

export interface AuthState {
  uid: string;
  email: string;
  displayName: string;
  idToken: string;
  updatedAt: number;
}

export interface PublicAuth {
  uid: string;
  email: string;
  displayName: string;
}

export interface ScanState {
  active: boolean;
  runId: string | null;
  platform: Platform;
  profile: ProfileData;
  tabId: number | null;
  apiBase: string;
  durationSec: number;
  endsAt: number | null;
  autoEngage: boolean;
  capturedCount: number;
  assessedCount: number;
  likedCount: number;
  followedCount: number;
  status: string;
  lastError: string;
  buffer: string[];
  seenPayloads: Set<string>;
}

export interface ScanSnapshot {
  active: boolean;
  runId: string | null;
  platform: Platform;
  profile: ProfileData;
  tabId: number | null;
  apiBase: string;
  durationSec: number;
  endsAt: number | null;
  remainingSec: number;
  autoEngage: boolean;
  capturedCount: number;
  assessedCount: number;
  likedCount: number;
  followedCount: number;
  status: string;
  lastError: string;
  bufferedPayloads: number;
  auth: PublicAuth | null;
}

export interface ExtensionResponse {
  ok?: boolean;
  error?: string;
  authRequired?: boolean;
  platform?: Platform;
  profile?: ProfileData;
  tabId?: number;
  warning?: string;
  state?: ScanSnapshot;
  url?: string;
  frame_data_url?: string;
  should_like?: boolean;
  should_follow?: boolean;
  score?: number;
  captured_count?: number;
  assessed_count?: number;
  liked_count?: number;
  followed_count?: number;
}

export interface BugPayload {
  source?: string;
  level?: string;
  message?: string;
  stack?: string;
  url?: string;
  context?: Record<string, unknown>;
}
