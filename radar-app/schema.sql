CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    account_handle TEXT NOT NULL DEFAULT '',
    topic TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    target_posts INT NOT NULL DEFAULT 50,
    captured_count INT NOT NULL DEFAULT 0,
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

CREATE INDEX IF NOT EXISTS idx_posts_platform_seen ON posts (platform, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_last_run ON posts (last_run_id);
