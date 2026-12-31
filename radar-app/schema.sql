CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    owner_uid TEXT NOT NULL DEFAULT '',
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
    owner_uid TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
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
    last_run_id TEXT REFERENCES scan_runs(id) ON DELETE SET NULL,
    PRIMARY KEY (owner_uid, url)
);

CREATE TABLE IF NOT EXISTS creators (
    owner_uid TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    profile_url TEXT NOT NULL DEFAULT '',
    followers BIGINT,
    post_count INT NOT NULL DEFAULT 0,
    median_views DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_uid, platform, handle)
);

CREATE TABLE IF NOT EXISTS profiles (
    owner_uid TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    following_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    style_description TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_uid, platform, handle)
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

-- Idempotent multi-tenant owner_uid migrations
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS owner_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS owner_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE creators ADD COLUMN IF NOT EXISTS owner_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS owner_uid TEXT NOT NULL DEFAULT '';

DO $$
DECLARE
    pk_name text;
    pk_cols text;
BEGIN
    SELECT c.conname, string_agg(a.attname, ',' ORDER BY k.ord)
      INTO pk_name, pk_cols
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
     WHERE n.nspname = current_schema() AND t.relname = 'profiles' AND c.contype = 'p'
     GROUP BY c.conname;
    IF pk_name IS NOT NULL AND pk_cols <> 'owner_uid,platform,handle' THEN
        EXECUTE format('ALTER TABLE profiles DROP CONSTRAINT %I', pk_name);
        ALTER TABLE profiles ADD PRIMARY KEY (owner_uid, platform, handle);
    END IF;

    SELECT c.conname, string_agg(a.attname, ',' ORDER BY k.ord)
      INTO pk_name, pk_cols
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
     WHERE n.nspname = current_schema() AND t.relname = 'posts' AND c.contype = 'p'
     GROUP BY c.conname;
    IF pk_name IS NOT NULL AND pk_cols <> 'owner_uid,url' THEN
        EXECUTE format('ALTER TABLE posts DROP CONSTRAINT %I', pk_name);
        ALTER TABLE posts ADD PRIMARY KEY (owner_uid, url);
    END IF;

    SELECT c.conname, string_agg(a.attname, ',' ORDER BY k.ord)
      INTO pk_name, pk_cols
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
     WHERE n.nspname = current_schema() AND t.relname = 'creators' AND c.contype = 'p'
     GROUP BY c.conname;
    IF pk_name IS NOT NULL AND pk_cols <> 'owner_uid,platform,handle' THEN
        EXECUTE format('ALTER TABLE creators DROP CONSTRAINT %I', pk_name);
        ALTER TABLE creators ADD PRIMARY KEY (owner_uid, platform, handle);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_posts_platform_seen ON posts (platform, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_last_run ON posts (last_run_id);
CREATE INDEX IF NOT EXISTS idx_scan_runs_owner_created ON scan_runs (owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_owner_seen ON posts (owner_uid, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_owner_updated ON profiles (owner_uid, updated_at DESC);
