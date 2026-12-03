#!/usr/bin/env python3
"""Merge a fresh --emit-boards file with the last pushed one, per platform (workday_local.sh, 2026-12-02).

Each platform (ATS) in the result comes either from the fresh run (when it read enough boards and, for Workday, did
not shrink below --shrink-pct of the last pushed Workday count) or, failing that, from the previous file as long as
that part is <= --max-old-age-h old. The final {"_end": ...} line carries built_at_by_ats (when each part was read);
build_index.mjs --boards-from checks the age per platform. built_at = the oldest part (older builds read only that).

  merge_boards_file.py --new run.jsonl.gz --old last.jsonl.gz --out merged.jsonl.gz --min-boards 500 [--last-workday N]

Prints one JSON summary line. Exit 0 when at least one platform is fresh, 1 when none is (nothing worth pushing),
2 on a bad fresh file.
"""
import argparse
import gzip
import json
import sys
import time
from datetime import datetime, timezone


def parse_ts(s):
    return datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()


def read(path):
    """-> (lines_by_ats {ats: [raw line]}, end dict) ; ({}, None) when missing/incomplete/corrupt."""
    by_ats, end = {}, None
    try:
        with gzip.open(path, 'rt', encoding='utf-8') as f:
            for raw in f:
                raw = raw.rstrip('\n')
                if not raw:
                    continue
                o = json.loads(raw)
                if o.get('_end'):
                    end = o
                    break
                a = (o.get('board') or {}).get('ats')
                if a:
                    by_ats.setdefault(a, []).append(raw)
    except (OSError, ValueError, EOFError):
        return {}, None
    return (by_ats, end) if end else ({}, None)


def part_ts(end, ats):
    return (end.get('built_at_by_ats') or {}).get(ats) or end['built_at']


def merge(new, old, min_boards, last_workday=0, shrink_pct=60, max_old_age_h=168, now=None):
    now = time.time() if now is None else now
    new_by, new_end = new
    old_by, old_end = old
    parts, fresh, kept, refused = {}, [], [], {}
    for a in sorted(set(new_by) | set(old_by)):
        n = len(new_by.get(a, []))
        ok = n >= min_boards
        if ok and a == 'workday' and last_workday > 0 and n * 100 < last_workday * shrink_pct:
            ok = False
        if ok:
            parts[a] = (new_by[a], new_end['built_at'])
            fresh.append(a)
            continue
        if a in new_by or a in (new_end or {}).get('by_ats', {}):
            refused[a] = n
        if old_end and a in old_by and (now - parse_ts(part_ts(old_end, a))) / 3600 <= max_old_age_h:
            parts[a] = (old_by[a], part_ts(old_end, a))
            kept.append(a)
    return parts, fresh, kept, refused


def write(path, parts):
    by_ats, boards, jobs = {}, 0, 0
    with gzip.open(path, 'wt', encoding='utf-8') as f:
        for a, (lines, _) in parts.items():
            j = 0
            for raw in lines:
                f.write(raw + '\n')
                j += len(json.loads(raw).get('jobs') or [])
            by_ats[a] = {'boards': len(lines), 'jobs': j}
            boards += len(lines)
            jobs += j
        ts = {a: t for a, (_, t) in parts.items()}
        end = {'_end': True, 'built_at': min(ts.values(), key=parse_ts), 'built_at_by_ats': ts, 'ats': list(parts),
               'boards': boards, 'jobs': jobs, 'by_ats': by_ats}
        f.write(json.dumps(end) + '\n')
    return end


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument('--new', required=True)
    p.add_argument('--old', default='')
    p.add_argument('--out', required=True)
    p.add_argument('--min-boards', type=int, default=500)
    p.add_argument('--last-workday', type=int, default=0)
    p.add_argument('--shrink-pct', type=int, default=60)
    p.add_argument('--max-old-age-h', type=float, default=168)
    a = p.parse_args(argv)
    new = read(a.new)
    if new[1] is None:
        print(json.dumps({'error': 'fresh file incomplete or unreadable'}))
        return 2
    old = read(a.old) if a.old else ({}, None)
    parts, fresh, kept, refused = merge(new, old, a.min_boards, a.last_workday, a.shrink_pct, a.max_old_age_h)
    summary = {'fresh': fresh, 'kept': kept, 'refused': refused,
               'new_by_ats': {k: len(v) for k, v in new[0].items()},
               'new_rate_limited': {k: v.get('rate_limited', 0) for k, v in new[1].get('by_ats', {}).items()}}
    if not fresh:
        print(json.dumps(summary))
        return 1
    end = write(a.out, parts)
    summary.update({'boards': end['boards'], 'jobs': end['jobs'], 'by_ats': end['by_ats'], 'built_at_by_ats': end['built_at_by_ats']})
    print(json.dumps(summary))
    return 0


if __name__ == '__main__':
    sys.exit(main())
