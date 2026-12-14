#!/usr/bin/env python3
"""Merge a fresh --emit-boards file with the last pushed one, per platform (workday_local.sh, 2026-12-02).

Each platform (ATS) in the result comes either from the fresh run (when it read enough boards and, for Workday, did
not shrink below --shrink-pct of the last pushed Workday count) or, failing that, from the previous file as long as
that part is <= --max-old-age-h old. The final {"_end": ...} line carries built_at_by_ats (when each part was read);
build_index.mjs --boards-from checks the age per platform. built_at = the oldest part (older builds read only that).

--per-board workday (2026-12-09): that platform is merged board by board instead. Workday's bot protection lets the Mac
read only part of the ~4,800 sites per run, so every site read today replaces its old copy, and a site not read today
keeps its last read while that is <= --max-board-age-h old (each line carries read_at; build_index.mjs checks it again).
A site that answered today with no open job is dropped. Until 2026-12-08 a partial Workday read was thrown away whole
and the last full read aged out after 7 days (index 913k -> 488k jobs). --last-read-out writes {"ats:token": read_at}
for the next run's --last-read (oldest sites first).

Depth (2026-12-14, large-sites-first read): build_index.mjs marks every Workday line "full": true (read to the site's
end or its job cap) or "full": false (cut short by time, the end of the run or refusals). A fresh line marked
"full": false does not replace a stored copy that has more jobs and is still young enough: the deeper copy stays with
its own read_at (it still expires after --max-board-age-h). Lines without the mark (older code) replace as before.
--last-read-out then names today's attempt for such a site (so it is not first in line again tomorrow) and lists the
stored full reads under "_full" and the last cut-short read of a site under "_cut" (build_index.mjs --workday-large:
a large site with a young read of either kind is not due; a site stored by older code or never stored is).
--large-list workday_large_sites.json adds "large" to the summary: how many of those sites and jobs are stored.

  merge_boards_file.py --new run.jsonl.gz --old last.jsonl.gz --out merged.jsonl.gz --min-boards 500 [--last-workday N]

Prints one JSON summary line. Exit 0 when at least one platform is fresh, 1 when none is (nothing worth pushing),
2 on a bad fresh file.
"""
import argparse
import gzip
import json
import re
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


HEAD_RX = re.compile(r'"token":\s*"((?:[^"\\]|\\.)*)"')
READ_AT_RX = re.compile(r'^\{\s*"read_at":\s*"([^"]+)"')
FULL_RX = re.compile(r'^\{\s*"read_at":\s*"[^"]+",\s*"full":\s*(true|false)\b')


def line_info(raw):
    """-> (token, read_at or None) of a board line, without parsing its jobs."""
    cut = raw.find('"jobs"')
    head = raw[:cut if cut > 0 else 600]
    tok = HEAD_RX.search(head)
    ra = READ_AT_RX.match(head)
    return (json.loads('"%s"' % tok.group(1)) if tok else None), (ra.group(1) if ra else None)


def full_mark(raw):
    """-> True / False for a line marked "full" (right after read_at), None for a line without the mark."""
    m = FULL_RX.match(raw[:120])
    return None if not m else m.group(1) == 'true'


def job_count(raw):
    return len(json.loads(raw).get('jobs') or [])


def stamp(raw, read_at):
    """The line with read_at as its first key (unchanged when it has one)."""
    return raw if READ_AT_RX.match(raw) else '{"read_at": %s, %s' % (json.dumps(read_at), raw[1:].lstrip())


def merge_boards(ats, new_lines, new_end, old_lines, old_end, max_board_age_h, now):
    """Board-by-board merge of one platform -> (lines, newest read_at, info) or None when nothing is left.

    info['attempts'] = {token: read_at of today's read} for sites whose deeper stored copy was kept instead of
    today's cut-short read."""
    fresh_ts = new_end['built_at'] if new_end else None
    empty = {e.split(':', 1)[1] for e in (new_end or {}).get('empty', []) if e.startswith(ats + ':')}
    old_ts = part_ts(old_end, ats) if old_end else None
    young = {}  # token -> (read_at, raw) of the stored copies that are young enough to keep
    if old_end:
        for raw in old_lines:
            tok, ra = line_info(raw)
            if tok is not None and tok not in young and (now - parse_ts(ra or old_ts)) / 3600 <= max_board_age_h:
                young[tok] = (ra or old_ts, raw)
    out, seen, attempts = [], set(), {}
    fresh_n = kept_deeper = 0
    for raw in new_lines:
        tok, ra = line_info(raw)
        if tok is None or tok in seen:
            continue
        seen.add(tok)
        ra = ra or fresh_ts
        if full_mark(raw) is False and tok in young and job_count(young[tok][1]) > job_count(raw):
            # Today's read was cut short and the stored copy is deeper: keep the stored one (no shallower overwrite).
            old_ra, old_raw = young[tok]
            out.append((old_ra, stamp(old_raw, old_ra)))
            attempts[tok] = ra
            kept_deeper += 1
            continue
        out.append((ra, stamp(raw, ra)))
        fresh_n += 1
    carried = too_old = emptied = 0
    if old_end:
        for raw in old_lines:
            tok, ra = line_info(raw)
            if tok is None or tok in seen:
                continue
            seen.add(tok)
            if tok in empty:
                emptied += 1
                continue
            ra = ra or old_ts
            if (now - parse_ts(ra)) / 3600 > max_board_age_h:
                too_old += 1
                continue
            carried += 1
            out.append((ra, stamp(raw, ra)))
    if not out:
        return None
    times = sorted(parse_ts(t) for t, _ in out)
    info = {'fresh': fresh_n, 'carried': carried, 'kept_deeper': kept_deeper, 'dropped_too_old': too_old, 'dropped_no_jobs': emptied,
            'oldest_h': round((now - times[0]) / 3600, 1), 'median_h': round((now - times[len(times) // 2]) / 3600, 1)}
    newest = max((t for t, _ in out), key=parse_ts)
    info['attempts'] = attempts
    return [raw for _, raw in out], newest, info


def part_ts(end, ats):
    return (end.get('built_at_by_ats') or {}).get(ats) or end['built_at']


def merge(new, old, min_boards, last_workday=0, shrink_pct=60, max_old_age_h=168, now=None, per_board=(), max_board_age_h=168):
    now = time.time() if now is None else now
    new_by, new_end = new
    old_by, old_end = old
    parts, fresh, kept, refused = {}, [], [], {}
    for a in sorted(set(new_by) | set(old_by)):
        n = len(new_by.get(a, []))
        if a in per_board:
            m = merge_boards(a, new_by.get(a, []), new_end, old_by.get(a, []), old_end, max_board_age_h, now)
            if m:
                parts[a] = m
                (fresh if m[2]['fresh'] or m[2]['kept_deeper'] else kept).append(a)
            continue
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


def write(path, parts, large=None):
    """Write the merged file -> its end line. large = {"sites": {token: jobs on 2026-12-01}} (workday_large_sites.json):
    large['stored'] is then set to how much of those Workday sites the file holds."""
    by_ats, boards, jobs = {}, 0, 0
    big = (large or {}).get('sites') or {}
    stored = {'list_sites': len(big), 'list_jobs': sum(big.values()), 'sites': 0, 'jobs': 0, 'full': 0}
    with gzip.open(path, 'wt', encoding='utf-8') as f:
        for a, part in parts.items():
            lines = part[0]
            j = 0
            for raw in lines:
                f.write(raw + '\n')
                o = json.loads(raw)
                n = len(o.get('jobs') or [])
                j += n
                if a == 'workday' and big and (o.get('board') or {}).get('token') in big:
                    stored['sites'] += 1
                    stored['jobs'] += n
                    stored['full'] += o.get('full') is True
            by_ats[a] = {'boards': len(lines), 'jobs': j}
            boards += len(lines)
            jobs += j
        ts = {a: part[1] for a, part in parts.items()}
        end = {'_end': True, 'built_at': min(ts.values(), key=parse_ts), 'built_at_by_ats': ts, 'ats': list(parts),
               'boards': boards, 'jobs': jobs, 'by_ats': by_ats}
        f.write(json.dumps(end) + '\n')
    if large is not None:
        large['stored'] = stored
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
    p.add_argument('--per-board', default='', help='comma-separated platforms merged board by board')
    p.add_argument('--max-board-age-h', type=float, default=168)
    p.add_argument('--last-read-out', default='', help='write {"ats:token": read_at} of the per-board platforms here')
    p.add_argument('--large-list', default='', help='workday_large_sites.json: report how much of these sites is stored')
    a = p.parse_args(argv)
    new = read(a.new)
    if new[1] is None:
        print(json.dumps({'error': 'fresh file incomplete or unreadable'}))
        return 2
    old = read(a.old) if a.old else ({}, None)
    per_board = tuple(x for x in a.per_board.split(',') if x)
    parts, fresh, kept, refused = merge(new, old, a.min_boards, a.last_workday, a.shrink_pct, a.max_old_age_h,
                                        per_board=per_board, max_board_age_h=a.max_board_age_h)
    summary = {'fresh': fresh, 'kept': kept, 'refused': refused,
               'new_by_ats': {k: len(v) for k, v in new[0].items()},
               'new_rate_limited': {k: v.get('rate_limited', 0) for k, v in new[1].get('by_ats', {}).items()}}
    if not fresh:
        print(json.dumps(summary))
        return 1
    large = None
    if a.large_list:
        try:
            with open(a.large_list, encoding='utf-8') as f:
                large = {'sites': json.load(f).get('sites') or {}}
        except (OSError, ValueError):
            large = None
    end = write(a.out, parts, large)
    summary['per_board'] = {k: {x: v for x, v in part[2].items() if x != 'attempts'} for k, part in parts.items() if len(part) > 2}
    if large and large.get('stored'):
        summary['large'] = large['stored']
    if a.last_read_out:
        last, full, cut = {}, {}, {}
        for k, part in parts.items():
            if len(part) > 2:
                for raw in part[0]:
                    tok, ra = line_info(raw)
                    # The time of the last read: today's, also when the deeper stored copy was kept instead of it.
                    last[f'{k}:{tok}'] = part[2]['attempts'].get(tok, ra)
                    if full_mark(raw):
                        full[f'{k}:{tok}'] = ra
                    # The last read that was cut short: the stored one, or today's when the deeper copy was kept.
                    if tok in part[2]['attempts']:
                        cut[f'{k}:{tok}'] = part[2]['attempts'][tok]
                    elif full_mark(raw) is False:
                        cut[f'{k}:{tok}'] = ra
        last['_full'] = full  # stored full reads (the key is ignored by readers that only look up "<ats>:<token>")
        last['_cut'] = cut
        with open(a.last_read_out, 'w', encoding='utf-8') as f:
            json.dump(last, f)
    summary.update({'boards': end['boards'], 'jobs': end['jobs'], 'by_ats': end['by_ats'], 'built_at_by_ats': end['built_at_by_ats']})
    print(json.dumps(summary))
    return 0


if __name__ == '__main__':
    sys.exit(main())
