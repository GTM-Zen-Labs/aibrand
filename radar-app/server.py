"""Thin CLI entrypoint for the radar-app PostgreSQL API server."""

from __future__ import annotations

import argparse
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import sys
from typing import Optional, Sequence

from psycopg_pool import ConnectionPool

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from backend.check import run_check
from backend.config import WEB_DIR, get_dsn, load_dotenv
from backend.db import init_schema
from backend.routes import make_handler


def serve(host: str = "127.0.0.1", port: int = 8787) -> None:
    pool = ConnectionPool(conninfo=get_dsn(), min_size=1, max_size=8, open=True, kwargs={"autocommit": False})
    init_schema(pool)
    server = ThreadingHTTPServer((host, port), make_handler(pool, web_dir=WEB_DIR))
    print(f"radar-app server listening on http://{host}:{port} (postgres: {get_dsn().split('@')[-1]})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        pool.close()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="radar-app PostgreSQL API server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--env-file", default=None, help="Path to .env file (defaults to radar-app/.env if present)")
    parser.add_argument("--check", action="store_true", help="Run end-to-end API + Postgres self-check")
    args = parser.parse_args(argv)
    if args.env_file:
        env_path = Path(args.env_file).expanduser()
        if not env_path.is_file():
            print(f"error: env file not found: {env_path}", file=sys.stderr)
            return 2
        load_dotenv(env_path)
    else:
        load_dotenv(APP_DIR / ".env")
    load_dotenv(WEB_DIR / ".env.local")
    if args.check:
        return run_check()
    port = args.port if args.port is not None else int(os.environ.get("RADAR_PORT", "8787"))
    serve(host=args.host, port=port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
