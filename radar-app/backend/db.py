"""Database schema initialization and row JSON serialization helpers."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, Optional

from psycopg_pool import ConnectionPool

from .config import SCHEMA_PATH


def iso(val: Any) -> Any:
    if isinstance(val, datetime):
        return val.astimezone(timezone.utc).isoformat()
    return val


def row_json(row: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    out: Dict[str, Any] = {}
    for k, v in row.items():
        if isinstance(v, datetime):
            out[k] = iso(v)
        elif hasattr(v, "__float__") and type(v).__name__ == "Decimal":
            out[k] = float(v)
        else:
            out[k] = v
    return out


def init_schema(pool: ConnectionPool) -> None:
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with pool.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql)
        conn.commit()
