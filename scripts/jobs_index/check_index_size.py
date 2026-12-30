#!/usr/bin/env python3
"""Second daily build: publish only an index that is not smaller than the one already live.

    check_index_size.py NEW_MANIFEST LIVE_MANIFEST [--min-total 0.9] [--min-ats 0.7]

The second build reads four platforms itself and takes the others from files of the nightly build. If one of those
files is missing or too old, its platforms are simply absent, and publishing would take them away from every Actor until
the next night. So: the new index must hold at least 90% of the live index's jobs, and every platform of the live index
at least 70% of its jobs there. Prints the verdict; exit 0 = publish, 1 = keep the live index, 2 = cannot tell (a
manifest is unreadable: keep the live index).
"""
import json
import sys


def verdict(new, live, min_total=0.9, min_ats=0.7):
    """-> (ok, [reasons])."""
    reasons = []
    nj, lj = int(new.get('jobs') or 0), int(live.get('jobs') or 0)
    if nj < min_total * lj:
        reasons.append(f'{nj} jobs is under {min_total:.0%} of the live index ({lj})')
    na, la = new.get('ats_counts') or {}, live.get('ats_counts') or {}
    for ats, n in sorted(la.items()):
        got = int(na.get(ats) or 0)
        if got < min_ats * int(n):
            reasons.append(f'{ats}: {got} jobs is under {min_ats:.0%} of the live index ({n})')
    return (not reasons, reasons)


def main(argv):
    opts = {'--min-total': 0.9, '--min-ats': 0.7}
    paths = []
    it = iter(argv)
    for a in it:
        if a in opts:
            opts[a] = float(next(it))
        else:
            paths.append(a)
    if len(paths) != 2:
        print(__doc__)
        return 2
    try:
        new, live = (json.load(open(p)) for p in paths)
    except (OSError, ValueError) as e:
        print(f'cannot compare ({e}): the live index stays')
        return 2
    ok, reasons = verdict(new, live, opts['--min-total'], opts['--min-ats'])
    print(f"new index: {new.get('jobs')} jobs, live index: {live.get('jobs')} jobs")
    for r in reasons:
        print('NOT published:', r)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
