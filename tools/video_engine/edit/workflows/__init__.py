"""Composable Lego editing workflows compiling typed params into effect_editor arrays."""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any, Callable

from tools.video_engine.edit.effect_editor import resolve_path, run_effect_pipeline
from tools.video_engine.edit.normalize import normalize_video

from .talking_head import build_talking_head_config

WorkflowBuilder = Callable[..., dict[str, Any]]

WORKFLOW_REGISTRY: dict[str, WorkflowBuilder] = {
    "talking-head": build_talking_head_config,
}


def register_workflow(name: str, builder: WorkflowBuilder) -> None:
    """Register a named workflow builder."""
    WORKFLOW_REGISTRY[name.strip().lower()] = builder


def get_workflow(name: str) -> WorkflowBuilder:
    """Return a registered workflow builder by name."""
    key = name.strip().lower()
    if key not in WORKFLOW_REGISTRY:
        known = ", ".join(sorted(WORKFLOW_REGISTRY))
        raise KeyError(f"Unknown workflow {name!r}. Available: {known}")
    return WORKFLOW_REGISTRY[key]


def list_workflows() -> list[str]:
    """Return sorted registered workflow names."""
    return sorted(WORKFLOW_REGISTRY)


def build_workflow_config(
    name: str,
    params: dict[str, Any],
    *,
    base_dir: Path | None = None,
) -> dict[str, Any]:
    """Compile a named workflow + params into an effect_editor config dict."""
    builder = get_workflow(name)
    return builder(params, base_dir=base_dir)


def run_workflow(
    name: str,
    params: dict[str, Any],
    *,
    base_dir: Path | None = None,
    brand_path: Path | None = None,
    normalize: bool = True,
    vscode: bool = False,
) -> Path:
    """Compile and execute a named workflow, optionally normalizing and exporting a VS Code MP4."""
    cfg = build_workflow_config(name, params, base_dir=base_dir)
    out_video = resolve_path(cfg["output_video"], base_dir)
    out_video.parent.mkdir(parents=True, exist_ok=True)
    # Run effect pipeline to a sibling file if normalizing in place.
    cfg_path = (base_dir or out_video.parent) / f".{out_video.stem}_workflow.json"
    render_target = out_video.with_name(f".{out_video.stem}_raw_edit.mp4") if normalize else out_video
    run_cfg = {**cfg, "output_video": str(render_target)}
    run_effect_pipeline(cfg_path, brand_path=brand_path, cfg_override=run_cfg)

    if normalize:
        normalize_video(render_target, out_video)
        render_target.unlink(missing_ok=True)

    if vscode:
        from tools.video_engine.conversion.vs_code_mp4 import convert_for_vscode

        vs_out = out_video.with_name(f"{out_video.stem}_vscode.mp4")
        convert_for_vscode(out_video, vs_out)

    # Clean up accidental stale temp file if any.
    if cfg_path.exists():
        cfg_path.unlink(missing_ok=True)
    return out_video


def run_self_check() -> None:
    """Verify workflow registry and talking-head Lego compilation."""
    assert "talking-head" in list_workflows()
    for missing_key in ("thumbnail_lines", "alignment_json", "outro_poster"):
        bad = {
            "input_video": "in.mp4",
            "output_video": "out.mp4",
            "thumbnail_lines": ["A", "B"],
            "alignment_json": "align.json",
            "outro_poster": "outro.png",
        }
        bad.pop(missing_key)
        try:
            build_workflow_config("talking-head", bad)
            raise AssertionError(f"Expected ValueError when missing {missing_key}")
        except ValueError:
            pass
    cfg = build_workflow_config(
        "talking-head",
        {
            "input_video": "in.mp4",
            "output_video": "out.mp4",
            "video_width": 360,
            "video_height": 640,
            "video_duration": 20.0,
            "thumbnail_lines": ["HOOK", "SUB"],
            "seam_times": [10.0],
            "alignment_json": "align.json",
            "bgm_file": "bgm.mp3",
            "outro_poster": "outro.png",
        },
    )
    types = [e["type"] for e in cfg["effects"]]
    assert types == ["hook_card", "transition", "subtitles", "sfx", "bgm"], types
    assert cfg["effects"][0]["start"] == 0.0 and cfg["effects"][0]["fade_in"] == 0.0
    assert cfg["effects"][1]["kind"] == "blur"
    assert [ev["sound"] for ev in cfg["effects"][3]["events"]] == ["pop", "whoosh", "ding"]
    assert cfg["outro_poster"]["image"] == "outro.png"
    print("edit/workflows self_check passed.")


__all__ = [
    "WORKFLOW_REGISTRY",
    "build_talking_head_config",
    "build_workflow_config",
    "get_workflow",
    "list_workflows",
    "register_workflow",
    "run_self_check",
    "run_workflow",
]
