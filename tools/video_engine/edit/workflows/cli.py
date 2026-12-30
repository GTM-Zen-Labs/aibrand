"""CLI for `python -m tools.video_engine edit workflow`."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Sequence

from . import build_workflow_config, list_workflows, run_self_check, run_workflow


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="video_engine edit workflow",
        description="Run composable Lego editing workflows from parameterized JSON.",
    )
    parser.add_argument("name", nargs="?", help="Workflow name (e.g. talking-head)")
    parser.add_argument("--list", action="store_true", help="List available editing workflows")
    parser.add_argument("--check", action="store_true", help="Run workflow self-check")
    parser.add_argument("--params", type=Path, help="Path to workflow params JSON")
    parser.add_argument("--out", type=Path, help="Override output_video path")
    parser.add_argument("--brand", type=Path, default=None, help="Brand config JSON to enforce")
    parser.add_argument("--dry-run", action="store_true", help="Print compiled Lego effects JSON and exit")
    parser.add_argument("--no-normalize", action="store_true", help="Skip final BT.709 normalization pass")
    parser.add_argument("--vscode", action="store_true", help="Also export <stem>_vscode.mp4")
    args = parser.parse_args(list(argv) if argv is not None else None)

    if args.list:
        print(json.dumps({"workflows": list_workflows()}, indent=2))
        return 0
    if args.check:
        run_self_check()
        return 0
    if not args.name or not args.params:
        parser.error("Provide <workflow_name> --params <params.json> (or --list / --check).")

    params_path = args.params.resolve()
    params = json.loads(params_path.read_text(encoding="utf-8"))
    if args.out is not None:
        params["output_video"] = str(args.out)

    if args.dry_run:
        cfg = build_workflow_config(args.name, params, base_dir=params_path.parent)
        print(json.dumps(cfg, ensure_ascii=False, indent=2))
        return 0

    out = run_workflow(
        args.name,
        params,
        base_dir=params_path.parent,
        brand_path=args.brand,
        normalize=not bool(args.no_normalize),
        vscode=bool(args.vscode),
    )
    print(f"=== Workflow '{args.name}' completed: {out} ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
