CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    account_handle TEXT NOT NULL DEFAULT '',
    topic TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    target_posts INT NOT NULL DEFAULT 50,
    duration_sec INT NOT NULL DEFAULT 300,
    ends_at TIMESTAMPTZ,
    profile_style TEXT NOT NULL DEFAULT '',
    captured_count INT NOT NULL DEFAULT 0,
    liked_count INT NOT NULL DEFAULT 0,
    followed_count INT NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS posts (
    url TEXT PRIMARY KEY,
    video_id TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL,
    author_handle TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL DEFAULT '',
    author_url TEXT NOT NULL DEFAULT '',
    author_followers BIGINT,
    caption TEXT NOT NULL DEFAULT '',
    views BIGINT NOT NULL DEFAULT 0,
    likes BIGINT NOT NULL DEFAULT 0,
    comments BIGINT NOT NULL DEFAULT 0,
    shares BIGINT NOT NULL DEFAULT 0,
    duration_sec DOUBLE PRECISION,
    audio_title TEXT NOT NULL DEFAULT '',
    hashtags JSONB NOT NULL DEFAULT '[]'::jsonb,
    published_at TEXT NOT NULL DEFAULT '',
    vibe_score DOUBLE PRECISION,
    liked BOOLEAN NOT NULL DEFAULT FALSE,
    followed BOOLEAN NOT NULL DEFAULT FALSE,
    assessed_for_profile TEXT NOT NULL DEFAULT '',
    frame_data_url TEXT NOT NULL DEFAULT '',
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_run_id TEXT REFERENCES scan_runs(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS creators (
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    profile_url TEXT NOT NULL DEFAULT '',
    followers BIGINT,
    post_count INT NOT NULL DEFAULT 0,
    median_views DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (platform, handle)
);

CREATE TABLE IF NOT EXISTS profiles (
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    following_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    style_description TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (platform, handle)
);

-- Idempotent migrations for databases created before timer/profile/interaction support
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS duration_sec INT NOT NULL DEFAULT 300;
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS profile_style TEXT NOT NULL DEFAULT '';
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS liked_count INT NOT NULL DEFAULT 0;
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS followed_count INT NOT NULL DEFAULT 0;

ALTER TABLE posts ADD COLUMN IF NOT EXISTS vibe_score DOUBLE PRECISION;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS liked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS followed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS assessed_for_profile TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS frame_data_url TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS following_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_posts_platform_seen ON posts (platform, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_last_run ON posts (last_run_id);
