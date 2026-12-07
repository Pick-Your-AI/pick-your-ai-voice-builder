#!/usr/bin/env python3
"""Column-pruned remote query of cfahlgren1/hub-stats (Apache-2.0), a daily copy of the Hugging
Face Hub API, for the catalog's repos. app/catalog-refresh.mjs runs it; nothing else does.

  uv run --no-project --with duckdb==2.0.1 python scripts/hub-stats.py <models.parquet URL> < in.json

stdin: {"repos": [repo ids], "bases": [model repo ids], "top": n}. stdout:
  {"rows": [one object per repo found, Hub API field names],
   "derivatives": [the n most downloaded quantized repos per base not in `repos`]}
DuckDB reads the parquet over HTTP range requests and fetches only the columns named below, not
the 1.8 GB file. Pass the CDN URL the Hub's resolve URL redirects to: every range request then
skips the redirect, which makes the scans two to three times faster. Set HUB_STATS_DUCKDB_HOME to
keep DuckDB's httpfs extension somewhere other than
~/.duckdb.
"""

import json
import os
import sys

import duckdb


def main():
    url = sys.argv[1]
    req = json.load(sys.stdin)
    con = duckdb.connect()
    home = os.environ.get("HUB_STATS_DUCKDB_HOME")
    if home:
        con.execute("SET home_directory = ?", [home])
        con.execute("SET extension_directory = ?", [os.path.join(home, "extensions")])
    con.execute("INSTALL httpfs")
    con.execute("LOAD httpfs")
    # The signed CDN URL has a literal '*' (filename*=UTF-8...) that is not a glob.
    con.execute("SET allow_asterisks_in_http_paths = true")
    con.execute("CREATE TEMP TABLE want (id VARCHAR)")
    con.executemany("INSERT INTO want VALUES (?)", [[r] for r in req["repos"]])
    con.execute("CREATE TEMP TABLE bases (id VARCHAR)")
    con.executemany("INSERT INTO bases VALUES (?)", [[r] for r in req["bases"]])
    src = "read_parquet('{}')".format(url.replace("'", "''"))

    rows = con.execute(
        f"""
        SELECT m.id,
               strftime(m.createdAt, '%Y-%m-%d'),
               m.downloads,
               m.downloadsAllTime,
               m.safetensors.total,
               m.gguf,
               m.baseModels.relation,
               list_transform(m.baseModels.models, lambda x: x.id),
               list_filter(m.tags, lambda t: t LIKE 'license:%')
        FROM {src} m
        SEMI JOIN want w ON m.id = w.id
        ORDER BY m.id
        """
    ).fetchall()
    out = []
    for rid, created, dl, dl_all, st_total, gguf, relation, bases, lic in rows:
        g = json.loads(gguf) if gguf else None
        out.append(
            {
                "id": rid,
                "createdAt": created,
                "downloads": dl,
                "downloadsAllTime": dl_all,
                "safetensors": {"total": st_total} if st_total else None,
                # Only the GGUF header fields the catalog compares; the chat template is dropped.
                "gguf": (
                    {k: g.get(k) for k in ("total", "architecture", "context_length")}
                    if g
                    else None
                ),
                "baseModels": (
                    {"relation": relation, "models": [{"id": b} for b in bases or []]}
                    if relation
                    else None
                ),
                "tags": lic or [],
            }
        )

    derivatives = con.execute(
        f"""
        -- Scan once with the filters pushed into the parquet read; rank the few thousand hits after.
        WITH d AS MATERIALIZED (
            SELECT b.id AS base, m.id, m.downloads, m.library_name,
                   list_contains(m.tags, 'gguf') AS gguf
            FROM {src} m, unnest(m.baseModels.models) AS u(bm)
            JOIN bases b ON b.id = bm.id
            WHERE m.baseModels.relation = 'quantized' AND m.downloads > 0
        )
        SELECT base, id, downloads, library_name, gguf
        FROM d
        WHERE id NOT IN (SELECT id FROM want)
        QUALIFY row_number() OVER (PARTITION BY base ORDER BY downloads DESC, id) <= ?
        ORDER BY base, downloads DESC, id
        """,
        [req["top"]],
    ).fetchall()
    json.dump(
        {
            "rows": out,
            "derivatives": [
                {"base": b, "id": i, "downloads": d, "library_name": lib, "gguf": g}
                for b, i, d, lib, g in derivatives
            ],
        },
        sys.stdout,
    )


if __name__ == "__main__":
    main()
