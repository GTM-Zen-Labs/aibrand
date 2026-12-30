"""Talking-head workflow compiling typed params into an ordered Lego effects array."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from tools.video_engine.edit.effect_editor import get_video_info, resolve_path


def _probe_video(input_video: str | Path, base_dir: Path | None) -> dict[str, Any]:
    try:
        resolved = resolve_path(input_video, base_dir)
        if resolved.is_file():
            return get_video_info(resolved)
    except Exception:
        pass
    return {"width": 720, "height": 1280, "duration": 0.0}


def build_talking_head_config(
    params: dict[str, Any],
    *,
    base_dir: Path | None = None,
) -> dict[str, Any]:
    """Validate required talking-head stages and compile an effect_editor config dict.

    Enforced Lego sequence:
      1. 0s thumbnail banner (``hook_card``, ``start=0.0``, ``fade_in=0.0``)
      2. Seam blur transitions (``transition`` with ``kind="blur"`` for each ``seam_times``)
      3. Running words (``subtitles`` via ``alignment_json`` or explicit ``subtitles``)
      4. SFX cues (``pop`` on hook, ``whoosh`` on seams, ``ding`` on final CTA banner)
      5. Optional BGM bed (``bgm``)
      6. Final CTA banner (``outro_poster`` image or tail ``cta_banner`` card)
    """
    input_video = params.get("input_video")
    output_video = params.get("output_video")
    if not input_video:
        raise ValueError("talking-head workflow requires 'input_video'.")
    if not output_video:
        raise ValueError("talking-head workflow requires 'output_video'.")

    thumb_lines = params.get("thumbnail_lines")
    if not thumb_lines and params.get("thumbnail_text"):
        thumb_lines = [
            ln.strip() for ln in str(params["thumbnail_text"]).splitlines() if ln.strip()
        ]
    if not thumb_lines:
        raise ValueError(
            "talking-head workflow requires 0s thumbnail ('thumbnail_lines' or 'thumbnail_text')."
        )

    alignment_json = params.get("alignment_json")
    explicit_subs = params.get("subtitles")
    if not alignment_json and not explicit_subs:
        raise ValueError(
            "talking-head workflow requires running words ('alignment_json' or 'subtitles')."
        )

    outro_raw = params.get("outro_poster")
    cta_banner_raw = params.get("cta_banner")
    if not outro_raw and not cta_banner_raw:
        raise ValueError(
            "talking-head workflow requires final CTA banner ('outro_poster' or 'cta_banner')."
        )

    info = _probe_video(input_video, base_dir)
    width = int(params.get("video_width") or info.get("width") or 720)
    height = int(params.get("video_height") or info.get("height") or 1280)
    duration = float(params.get("video_duration") if params.get("video_duration") is not None else (info.get("duration") or 0.0))

    effects: list[dict[str, Any]] = []

    # 1. 0s thumbnail hook banner (always opacity 1 at frame 0)
    thumb_w = int(params.get("thumbnail_width") or round(width * 0.955))
    thumb_h = int(params.get("thumbnail_height") or round(height * 0.175))
    thumb_font = int(params.get("thumbnail_font_size") or round(width * 0.066))
    thumb_y = int(params["thumbnail_pos_y"]) if params.get("thumbnail_pos_y") is not None else int(round((height - thumb_h) * 0.5))
    effects.append({
        "type": "hook_card",
        "lines": [str(ln) for ln in thumb_lines],
        "width": thumb_w,
        "height": thumb_h,
        "radius": int(params.get("thumbnail_radius", max(10, round(width * 0.05)))),
        "bg_color": str(params.get("thumbnail_bg_color", "#C92A2A")),
        "text_color": str(params.get("thumbnail_text_color", "#FFFFFF")),
        "font_size": thumb_font,
        "stroke_width": int(params.get("thumbnail_stroke_width", 2 if width >= 360 else 1)),
        "line_gap": int(params.get("thumbnail_line_gap", max(6, round(width * 0.028)))),
        "pos_y": thumb_y,
        "start": 0.0,
        "end": float(params.get("thumbnail_end", 2.6)),
        "fade_in": 0.0,
        "fade_out": float(params.get("thumbnail_fade_out", 0.2)),
    })

    # 2. Seam blur transitions (plus any explicit transitions)
    seam_times = [float(t) for t in (params.get("seam_times") or [])]
    seam_dur = float(params.get("seam_blur_duration", 0.28))
    seam_sigma = float(params.get("seam_blur_sigma", 14.0))
    for st in seam_times:
        effects.append({
            "type": "transition",
            "kind": "blur",
            "time": st,
            "duration": seam_dur,
            "sigma": seam_sigma,
        })
    for tr in params.get("transitions") or []:
        if isinstance(tr, dict):
            effects.append({"type": "transition", **tr})

    # 3. Running words / kinetic subtitles
    sub_effect: dict[str, Any] = {"type": "subtitles"}
    if alignment_json:
        sub_effect["alignment_json"] = str(alignment_json)
        if params.get("clause_bounds"):
            sub_effect["clause_bounds"] = params["clause_bounds"]
        if params.get("subtitle_replacements"):
            sub_effect["subtitle_replacements"] = params["subtitle_replacements"]
    else:
        sub_effect["items"] = explicit_subs
    if isinstance(params.get("subtitle_style"), dict):
        sub_effect.update(params["subtitle_style"])
    effects.append(sub_effect)

    # 4. SFX cues (hook pop, seam whoosh, CTA ding)
    if params.get("sfx_enabled", True):
        sfx_events: list[dict[str, Any]] = []
        hook_sfx = params.get("hook_sfx", "pop")
        if hook_sfx:
            sfx_events.append({
                "sound": str(hook_sfx),
                "time": float(params.get("hook_sfx_time", 0.05)),
                "volume": float(params.get("hook_sfx_volume", 0.30)),
            })
        seam_sfx = params.get("seam_sfx", "whoosh")
        if seam_sfx:
            for st in seam_times:
                sfx_events.append({
                    "sound": str(seam_sfx),
                    "time": max(0.0, st - 0.08),
                    "volume": float(params.get("seam_sfx_volume", 0.35)),
                })
        cta_sfx = params.get("cta_sfx", "ding")
        cta_time = params.get("cta_sfx_time")
        if cta_time is None and duration > 0:
            cta_time = round(duration, 3)
        if cta_sfx and cta_time is not None:
            sfx_events.append({
                "sound": str(cta_sfx),
                "time": float(cta_time),
                "volume": float(params.get("cta_sfx_volume", 0.35)),
            })
        for ev in params.get("sfx_events") or []:
            if isinstance(ev, dict):
                sfx_events.append(ev)
        if sfx_events:
            effects.append({"type": "sfx", "events": sfx_events})

    # 5. Optional BGM bed
    bgm_cfg: dict[str, Any] | None = None
    if isinstance(params.get("bgm"), dict):
        bgm_cfg = {"type": "bgm", "volume": 0.08, "fade_in": 0.5, "fade_out": 1.2, **params["bgm"]}
    elif params.get("bgm_file"):
        bgm_cfg = {
            "type": "bgm",
            "file": str(params["bgm_file"]),
            "volume": float(params.get("bgm_volume", 0.08)),
            "fade_in": float(params.get("bgm_fade_in", 0.5)),
            "fade_out": float(params.get("bgm_fade_out", 1.2)),
        }
    if bgm_cfg:
        effects.append(bgm_cfg)

    # 6. Final CTA banner (outro_poster or tail hook_card)
    outro_poster: dict[str, Any] | None = None
    if isinstance(outro_raw, str):
        outro_poster = {"image": outro_raw, "duration": float(params.get("outro_duration", 3.5)), "enabled": True}
    elif isinstance(outro_raw, dict) and outro_raw.get("image"):
        outro_poster = {
            "duration": float(params.get("outro_duration", 3.5)),
            "enabled": True,
            **outro_raw,
        }
    elif cta_banner_raw:
        cta_dur = float(params.get("cta_banner_duration", 3.0))
        cta_start = max(0.0, (duration - cta_dur) if duration > 0 else 0.0)
        cta_end = duration if duration > 0 else cta_dur
        if isinstance(cta_banner_raw, list):
            effects.append({
                "type": "hook_card",
                "lines": [str(x) for x in cta_banner_raw],
                "width": thumb_w,
                "height": thumb_h,
                "bg_color": str(params.get("cta_bg_color", "#141414")),
                "text_color": "#FFFFFF",
                "font_size": thumb_font,
                "pos_y": thumb_y,
                "start": cta_start,
                "end": cta_end,
                "fade_in": 0.15,
                "fade_out": 0.0,
            })
        elif isinstance(cta_banner_raw, dict):
            effects.append({
                "type": "hook_card",
                "start": cta_start,
                "end": cta_end,
                "fade_in": 0.15,
                "fade_out": 0.0,
                **cta_banner_raw,
            })

    for extra in params.get("extra_effects") or []:
        if isinstance(extra, dict):
            effects.append(extra)

    cfg: dict[str, Any] = {
        "slug": str(params.get("slug") or Path(str(output_video)).stem),
        "input_video": str(input_video),
        "output_video": str(output_video),
        "effects": effects,
    }
    if outro_poster:
        cfg["outro_poster"] = outro_poster
    return cfg


__all__ = ["build_talking_head_config"]
