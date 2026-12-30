#!/usr/bin/env python3
"""How often do users come back? Public usage figures of our jobs Actor and its Store rivals.

Zero-token, read-only, no login: reads each Actor's public record (api.apify.com/v2/acts/<owner>~<name>,
no token sent) and records users in 7 / 30 / 90 days, runs in 30 days, runs per user in 30 days and the
share of the month's users who were active in the last week (7-day users / 30-day users). That share is
the better sign of recurring use: runs per user is a mean that a few heavy accounts can carry.

Writes state/store_usage.json (latest) and appends one line per run to state/store_usage_history.jsonl.

Usage: python3 scripts/store_usage.py [--out state] [owner~name ...]
"""
import argparse
import datetime
import json
import os
import time
import urllib.request

ACTORS = [
    "factpipe~ats-jobs-feed",
    "fantastic-jobs~career-site-job-listing-api",
    "jobo.world~ats-jobs-api",
    "fantastic-jobs~career-site-job-listing-feed",
    "jtpalms~ats-jobs-index",
]


def usage_row(actor: dict) -> dict:
    """Public Actor record (the API's `data` object) -> one flat row. Missing figures stay None, never 0."""
    stats = actor.get("stats") or {}
    u7, u30, u90 = (stats.get(k) for k in ("totalUsers7Days", "totalUsers30Days", "totalUsers90Days"))
    runs30 = (stats.get("publicActorRunStats30Days") or {}).get("TOTAL")
    return {
        "actor": f"{actor.get('username')}/{actor.get('name')}",
        "users_7d": u7,
        "users_30d": u30,
        "users_90d": u90,
        "users_total": stats.get("totalUsers"),
        "runs_30d": runs30,
        "runs_total": stats.get("totalRuns"),
        "runs_per_user_30d": round(runs30 / u30, 1) if runs30 is not None and u30 else None,
        "week_share_of_month": round(u7 / u30, 2) if u7 is not None and u30 else None,
    }


def fetch(actor_ref: str) -> dict:
    url = f"https://api.apify.com/v2/acts/{actor_ref}"
    last = None
    for _ in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "store-usage-check"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)["data"]
        except Exception as e:  # network hiccup: wait and ask again, three tries in all
            last = e
            time.sleep(3)
    raise last


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="state")
    ap.add_argument("actors", nargs="*", default=ACTORS)
    args = ap.parse_args()
    rows, failed = [], []
    for ref in args.actors:
        try:
            rows.append(usage_row(fetch(ref)))
        except Exception as e:
            failed.append({"actor": ref, "error": str(e)[:200]})
    out = {"read_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "actors": rows, "failed": failed}
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "store_usage.json"), "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    with open(os.path.join(args.out, "store_usage_history.jsonl"), "a") as f:
        f.write(json.dumps(out, separators=(",", ":")) + "\n")
    for r in rows:
        print(f"{r['actor']}: users 7d/30d {r['users_7d']}/{r['users_30d']} ({r['week_share_of_month']}), "
              f"runs 30d {r['runs_30d']}, runs per user {r['runs_per_user_30d']}")
    for r in failed:
        print(f"FAILED {r['actor']}: {r['error']}")
    return 1 if failed and not rows else 0


if __name__ == "__main__":
    raise SystemExit(main())
