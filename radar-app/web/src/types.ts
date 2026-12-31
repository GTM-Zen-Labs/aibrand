export type Platform = "tiktok" | "facebook" | string;

export type NavTab = "dashboard" | "profiles";

export type ViewMode = "liked" | "frames" | "off_topic" | "followed";

export interface ExtensionAuthUser {
  uid: string;
  email?: string;
  displayName?: string;
}

export type PillTone = "neutral" | "ok" | "err";

export interface PillState {
  text: string;
  tone: PillTone;
}

export interface Run {
  id: string;
  platform: Platform;
  account_handle?: string | null;
  topic?: string | null;
  status: string;
  target_posts?: number | null;
  duration_sec?: number | null;
  ends_at?: string | null;
  profile_style?: string | null;
  captured_count?: number | null;
  assessed_count?: number | null;
  liked_count?: number | null;
  followed_count?: number | null;
  last_error?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface Post {
  url: string;
  video_id?: string | null;
  platform: Platform;
  author_handle?: string | null;
  author_name?: string | null;
  author_url?: string | null;
  author_followers?: number | null;
  caption?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  duration_sec?: number | null;
  audio_title?: string | null;
  hashtags?: string[] | null;
  published_at?: string | null;
  vibe_score?: number | null;
  liked?: boolean | null;
  followed?: boolean | null;
  assessed_for_profile?: string | null;
  frame_data_url?: string | null;
  outlier_ratio?: number | null;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  last_run_id?: string | null;
}

export interface FollowingEntry {
  handle: string;
  name?: string;
  signature?: string;
}

export interface Profile {
  platform: Platform;
  handle: string;
  display_name?: string | null;
  bio?: string | null;
  following_json?: Array<string | FollowingEntry> | null;
  following?: Array<string | FollowingEntry> | null;
  following_count?: number | null;
  following_private?: boolean | null;
  recent_posts_count?: number | null;
  style_description?: string | null;
  updated_at?: string | null;
}

export interface ExtensionState {
  active?: boolean;
  runId?: string | null;
  status?: string;
  platform?: Platform | null;
  remainingSec?: number;
  likedCount?: number;
  followedCount?: number;
  lastError?: string | null;
  profile?: Profile | null;
  auth?: ExtensionAuthUser | null;
}

export interface ExtensionResponse {
  ok?: boolean;
  error?: string;
  authRequired?: boolean;
  state?: ExtensionState;
  profile?: Profile;
}

export interface ProfileProgressEvent {
  pct: number;
  message: string;
  isError?: boolean;
}

export interface HealthResponse {
  ok: boolean;
  db?: string;
}
