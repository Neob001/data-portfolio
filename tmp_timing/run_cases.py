#!/usr/bin/env python3
"""Branch-only: run the Jobs Feed code of main (BASE_ACTOR) and of this checkout with local storage for each case in
cases.json, one after the other in the same job, and write tmp_timing/result_<label>.json (run time, peak memory,
RUN_SUMMARY, rows by platform). No row text is kept."""
import collections
import glob
import json
import os
import shutil
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
NEW = os.path.join(os.path.dirname(HERE), 'actors', 'ats-jobs-feed')
BASE = os.environ.get('BASE_ACTOR')
cfg = json.load(open(os.path.join(HERE, 'cases.json')))
KEYS = ('rows', 'stop_reason', 'index_scan_ms', 'delivery_ms', 'duration_ms', 'description_boards_fetched', 'description_boards_failed', 'description_jobs_fetched',
        'description_jobs_failed', 'description_jobs_not_asked', 'skipped_closed', 'descriptions_unavailable', 'fetch_timing', 'delivery_batches', '_missing')


def one(actor, inp):
    st = os.path.join(HERE, 'storage')
    shutil.rmtree(st, ignore_errors=True)
    os.makedirs(os.path.join(st, 'key_value_stores', 'default'))
    json.dump(inp, open(os.path.join(st, 'key_value_stores', 'default', 'INPUT.json'), 'w'))
    env = dict(os.environ, CRAWLEE_STORAGE_DIR=st, APIFY_LOCAL_STORAGE_DIR=st)
    logf = os.path.join(HERE, 'run.log')
    t0 = time.time()
    with open(logf, 'w') as lf:
        p = subprocess.Popen(['node', 'src/main.js'], cwd=actor, env=env, stdout=lf, stderr=subprocess.STDOUT)
        _, status, ru = os.wait4(p.pid, 0)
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
    log = open(logf, errors='replace').read().splitlines()
    shutil.rmtree(st, ignore_errors=True)
    os.remove(logf)
    return {
        'exit': os.waitstatus_to_exitcode(status), 'secs': secs, 'peak_rss_mb': round(ru.ru_maxrss / 1024), 'rows': len(rows),
        'rows_by_ats': dict(collections.Counter(a for _, a, _b, _s in rows).most_common()),
        'boards_by_ats': {k: len(v) for k, v in boards.items()},
        'included_by_ats': dict(collections.Counter(a for _, a, _b, s in rows if s == 'included')),
        'without_description_by_ats': dict(collections.Counter(a for _, a, _b, s in rows if s != 'included')),
        'job_ids': [r[0] for r in rows],
        'described_ids': sorted(r[0] for r in rows if r[3] == 'included'),
        'summary': {k: summ.get(k) for k in KEYS if k in summ},
        'log_failures': dict(collections.Counter(' '.join(l.split()[-4:])[-60:] for l in log if 'failed' in l or 'skipped' in l).most_common(4)),
        'log_slowed': [l[-120:] for l in log if 'back to' in l][:3],
    }


out = {'label': cfg['label'], 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'cases': []}
for i, case in enumerate(cfg['cases']):
    order = (['base', 'new'] if i % 2 == 0 else ['new', 'base']) if BASE else ['new']
    res = {'name': case['name'], 'order': order}
    for which in order:
        res[which] = one(BASE if which == 'base' else NEW, case['input'])
        print(json.dumps({'case': case['name'], 'code': which, **{k: res[which][k] for k in ('exit', 'secs', 'peak_rss_mb', 'rows')}}), flush=True)
    out['cases'].append(res)
json.dump(out, open(os.path.join(HERE, f"result_{cfg['label']}.json"), 'w'), indent=1)
