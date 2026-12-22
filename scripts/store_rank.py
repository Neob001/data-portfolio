#!/usr/bin/env python3
"""Where do our Actors show up in Apify Store search? Zero-token, read-only, no login.

Asks the public Store search (api.apify.com/v2/store, no token sent) for a fixed list of
buyer search terms and records, per term, the position of every factpipe Actor in the
first 40 results plus the ten leading Actors with their 30-day users. Writes
state/store_rank.json (latest) and appends one line per run to state/store_rank_history.jsonl,
so a listing change can be judged against the run before it.

Usage: python3 scripts/store_rank.py [--out state] [--owner factpipe] [--limit 40]
"""
import argparse
import datetime
import json
import os
import time
import urllib.parse
import urllib.request

QUERIES = [
    "jobs api", "job listings api", "job postings", "job postings api", "job scraper",
    "jobs scraper", "career site", "career page scraper", "ats jobs", "greenhouse",
    "lever jobs", "ashby", "workday", "workday jobs", "oracle jobs", "personio",
    "teamtailor", "workable", "jazzhr", "job board", "remote jobs", "hiring",
    "companies hiring", "job feed", "job data", "job postings dataset", "tech jobs",
    "software engineer jobs", "job search", "hiring signals", "recruiting",
    "job aggregator", "icims", "bamboohr", "expired jobs",
]


def search(query: str, limit: int) -> list:
    url = "https://api.apify.com/v2/store?" + urllib.parse.urlencode(
        {"search": query, "limit": limit, "sortBy": "relevance"})
    last = None
    for _ in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "store-rank-check"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)["data"]["items"]
        except Exception as e:  # network hiccup: wait and ask again, three tries in all
            last = e
            time.sleep(5)
    raise RuntimeError(f"store search failed for {query!r}: {last}")


def summarise(query: str, items: list, owner: str) -> dict:
    ours = {x["name"]: i + 1 for i, x in enumerate(items) if x.get("username") == owner}
    top = [{"actor": f"{x['username']}/{x['name']}",
            "users30": (x.get("stats") or {}).get("totalUsers30Days"),
            "title": x.get("title")} for x in items[:10]]
    return {"query": query, "ours": ours, "top": top}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "state"))
    ap.add_argument("--owner", default="factpipe")
    ap.add_argument("--limit", type=int, default=40)
    a = ap.parse_args()
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = []
    for q in QUERIES:
        rows.append(summarise(q, search(q, a.limit), a.owner))
        time.sleep(1)
    out = {"read_at": now, "owner": a.owner, "limit": a.limit, "queries": rows}
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "store_rank.json"), "w") as f:
        json.dump(out, f, indent=1)
    line = {"read_at": now, "ranks": {r["query"]: r["ours"] for r in rows if r["ours"]}}
    with open(os.path.join(a.out, "store_rank_history.jsonl"), "a") as f:
        f.write(json.dumps(line) + "\n")
    found = sum(1 for r in rows if r["ours"])
    print(f"STORE_RANK {now}: {found} of {len(rows)} search terms show a {a.owner} Actor in the first {a.limit}")
    for r in rows:
        ours = ", ".join(f"{n} #{p}" for n, p in sorted(r["ours"].items(), key=lambda kv: kv[1])) or "-"
        print(f"  {r['query']:24s} {ours}")


if __name__ == "__main__":
    main()
