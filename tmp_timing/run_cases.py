#!/usr/bin/env python3
"""Branch-only: run the Jobs Feed code of this checkout with local storage for each case in cases.json and write
tmp_timing/result_<label>.json (run time, RUN_SUMMARY incl. fetch_timing, rows by platform). No row text is kept."""
import collections
import glob
import json
import os
import shutil
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ACTOR = os.path.join(os.path.dirname(HERE), 'actors', 'ats-jobs-feed')
cfg = json.load(open(os.path.join(HERE, 'cases.json')))
out = {'label': cfg['label'], 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'cases': []}
for case in cfg['cases']:
    st = os.path.join(HERE, 'storage')
    shutil.rmtree(st, ignore_errors=True)
    os.makedirs(os.path.join(st, 'key_value_stores', 'default'))
    json.dump(case['input'], open(os.path.join(st, 'key_value_stores', 'default', 'INPUT.json'), 'w'))
    env = dict(os.environ, CRAWLEE_STORAGE_DIR=st, APIFY_LOCAL_STORAGE_DIR=st)
    t0 = time.time()
    p = subprocess.run(['node', 'src/main.js'], cwd=ACTOR, env=env, capture_output=True, text=True, timeout=900)
    secs = round(time.time() - t0, 1)
    rows = []
    for f in sorted(glob.glob(os.path.join(st, 'datasets', 'default', '*.json'))):
        if os.path.basename(f).startswith('__'):
            continue
        r = json.load(open(f))
        rows.append((r.get('job_id'), r.get('ats'), r.get('company_board'), r.get('description_status')))
    try:
        summ = json.load(open(os.path.join(st, 'key_value_stores', 'default', 'RUN_SUMMARY.json')))
    except Exception as e:  # noqa: BLE001
        summ = {'_missing': type(e).__name__}
    boards = collections.defaultdict(set)
    for _, ats, b, _s in rows:
        boards[ats].add(b)
    log = (p.stdout + p.stderr).splitlines()
    out['cases'].append({
        'name': case['name'], 'exit': p.returncode, 'secs': secs, 'rows': len(rows),
        'rows_by_ats': dict(collections.Counter(a for _, a, _b, _s in rows).most_common()),
        'boards_by_ats': {k: len(v) for k, v in boards.items()},
        'without_description_by_ats': dict(collections.Counter(a for _, a, _b, s in rows if s != 'included')),
        'job_ids': [r[0] for r in rows],
        'summary': {k: summ.get(k) for k in ('rows', 'stop_reason', 'index_scan_ms', 'delivery_ms', 'duration_ms', 'description_boards_fetched', 'description_boards_failed',
                                              'description_jobs_fetched', 'description_jobs_failed', 'skipped_closed', 'descriptions_unavailable', 'fetch_timing', 'delivery_batches', '_missing')},
        'log_failures': dict(collections.Counter(' '.join(l.split()[-4:])[-60:] for l in log if 'failed' in l or 'skipped' in l).most_common(6)),
        'log_tail': log[-3:],
    })
    print(json.dumps({k: out['cases'][-1][k] for k in ('name', 'exit', 'secs', 'rows')}), flush=True)
    shutil.rmtree(st, ignore_errors=True)
json.dump(out, open(os.path.join(HERE, f"result_{cfg['label']}.json"), 'w'), indent=1)
