"""Algorithmic inflow research across controlled social channels."""

from loop.viral_analyzer.research.inflow.collect import (
    collect_channel_inflow,
    detect_auth_or_challenge,
    enrich_candidates_via_cdp,
    extract_reels_from_graphql,
    load_snapshots_from_path,
)
from loop.viral_analyzer.research.inflow.config import (
    FEED_URLS,
    ChannelSpec,
    InflowConfig,
    load_channels_config,
)
from loop.viral_analyzer.research.inflow.interactions import (
    follow_page_on_channel,
    follow_pages,
    like_reel_on_channel,
    like_reels,
)
from loop.viral_analyzer.research.inflow.pipeline import (
    analyze_inflow,
    normalize_inflow_reel,
    render_inflow_markdown,
    run_inflow_research,
)
from loop.viral_analyzer.research.inflow.warmup import (
    WarmupConfig,
    render_warmup_markdown,
    run_warmup,
    score_reels_vibe,
)

__all__ = [
    "ChannelSpec",
    "FEED_URLS",
    "InflowConfig",
    "WarmupConfig",
    "analyze_inflow",
    "collect_channel_inflow",
    "detect_auth_or_challenge",
    "enrich_candidates_via_cdp",
    "extract_reels_from_graphql",
    "follow_page_on_channel",
    "follow_pages",
    "like_reel_on_channel",
    "like_reels",
    "load_channels_config",
    "load_snapshots_from_path",
    "normalize_inflow_reel",
    "render_inflow_markdown",
    "render_warmup_markdown",
    "run_inflow_research",
    "run_warmup",
    "score_reels_vibe",
]
