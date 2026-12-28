#!/usr/bin/env python3
"""One-off iCIMS trial (see .github/workflows/icims-trial.yml): `dns` notes whether portal hosts resolve from this
machine (no HTTP request); `summary` writes trial/icims_trial_result.json from what the validate and build steps left
behind. Job records are sampled WITHOUT their description text (only its length). Delete with the trial workflow."""
import collections
import gzip
import json
import os
import socket
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(HERE, 'icims_trial_result.json')
DNS = os.path.join(HERE, 'dns.json')
LONG = ('description', 'description_text', 'description_html', 'html', 'text', 'snippet', 'description_snippet')


def short(v):
    """A record with long text replaced by its length, every string cut to 160 characters."""
    if isinstance(v, dict):
        return {k: (f'<{len(x)} chars>' if k in LONG and isinstance(x, str) else short(x)) for k, x in v.items()}
    if isinstance(v, list):
        return [short(x) for x in v[:5]]
    if isinstance(v, str):
        return v[:160]
    return v


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception as e:  # noqa: BLE001 - the summary must be written whatever is missing
        return {'_missing': f'{type(e).__name__}: {e}'[:200]}


def read_text(path):
    try:
        with open(path) as f:
            return f.read()[-6000:]
    except Exception as e:  # noqa: BLE001
        return f'missing: {type(e).__name__}'


def dns():
    tokens = read_json(os.path.join(ROOT, 'icims_candidates.json')).get('icims', [])
    picks = tokens[:3] + tokens[len(tokens) // 2:len(tokens) // 2 + 3] + tokens[-2:]
    res = {}
    for t in picks:
        host = f'{t}.icims.com'
        try:
            res[host] = sorted({a[4][0] for a in socket.getaddrinfo(host, 443)})[:4]
        except Exception as e:  # noqa: BLE001
            res[host] = f'{type(e).__name__}: {e}'[:120]
    with open(DNS, 'w') as f:
        json.dump({'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'hosts': res}, f, indent=1)
    print(json.dumps(res, indent=1))


def summary():
    out = {'written_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'dns': read_json(DNS)}
    # validate: every checkpoint line of this run
    statuses = collections.Counter()
    reasons = collections.Counter()
    examples = collections.defaultdict(list)
    jobs_claimed = []
    try:
        with open(os.path.join(ROOT, 'state', 'validate.jsonl')) as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if r.get('ats') != 'icims':
                    continue
                s = str(r.get('status'))
                statuses[s] += 1
                if r.get('reason'):
                    reasons[str(r['reason'])[:80]] += 1
                if len(examples[s]) < 4:
                    examples[s].append(short({k: v for k, v in r.items() if k != 'ats'}))
                if isinstance(r.get('jobs'), int):
                    jobs_claimed.append(r['jobs'])
    except Exception as e:  # noqa: BLE001
        out['validate_error'] = f'{type(e).__name__}: {e}'[:200]
    jobs_claimed.sort()
    out['validate'] = {
        'checked': sum(statuses.values()), 'statuses': dict(statuses.most_common()), 'reasons': dict(reasons.most_common(12)),
        'examples': examples,
        'portals_with_a_list': len(jobs_claimed), 'jobs_on_first_pages_or_more': sum(jobs_claimed),
        'jobs_per_portal': ({'min': jobs_claimed[0], 'median': jobs_claimed[len(jobs_claimed) // 2], 'p90': jobs_claimed[int(len(jobs_claimed) * 0.9)],
                             'max': jobs_claimed[-1]} if jobs_claimed else None),
        'log_tail': read_text(os.path.join(HERE, 'validate_tail.txt')),
    }
    boards = read_json(os.path.join(ROOT, 'boards.json'))
    if isinstance(boards, list):
        ic = [b for b in boards if b.get('ats') == 'icims']
        out['boards_json'] = {'icims_boards': len(ic), 'sample': [short(b) for b in ic[:5]]}
    # build
    out['build_report'] = read_json(os.path.join(ROOT, 'trial_index', 'build_report.json'))
    out['build_log_tail'] = read_text(os.path.join(HERE, 'build_tail.txt'))
    man = read_json(os.path.join(ROOT, 'trial_index', 'manifest.json'))
    out['manifest'] = {k: man.get(k) for k in ('built_at', 'jobs', 'boards', 'ats_counts', '_missing') if k in man}
    # state between nights: boards with their list jobs, job-page details
    st = {'boards': 0, 'jobs': 0, 'details': 0, 'tried': 0}
    keys_jobs = collections.Counter()
    keys_details = collections.Counter()
    filled = collections.Counter()
    sample_jobs, sample_details, per_board = [], [], []
    try:
        with gzip.open(os.path.join(ROOT, 'state', 'hosted', 'icims.jsonl.gz'), 'rt') as f:
            for line in f:
                o = json.loads(line)
                if 'b' in o:
                    st['boards'] += 1
                    jobs = o.get('jobs') or []
                    st['jobs'] += len(jobs)
                    per_board.append(len(jobs))
                    if len(sample_jobs) < 8 and jobs:
                        sample_jobs.append({'board': o['b'], 'board_fields': short({k: v for k, v in o.items() if k not in ('b', 'jobs')}),
                                            'job': short(jobs[0])})
                    for j in jobs:
                        for k, v in j.items():
                            keys_jobs[k] += 1 if v not in (None, '', [], {}) else 0
                elif 'd' in o:
                    st['details'] += 1
                    v = o.get('v') or {}
                    if isinstance(v, dict):
                        for k, x in v.items():
                            keys_details[k] += 1
                            if x not in (None, '', [], {}):
                                filled[k] += 1
                    if len(sample_details) < 10:
                        sample_details.append({'job_id': o['d'], 'detail': short(v)})
                elif 't' in o:
                    st['tried'] += 1
    except Exception as e:  # noqa: BLE001
        st['error'] = f'{type(e).__name__}: {e}'[:200]
    per_board.sort()
    out['state'] = {**st, 'jobs_per_board': ({'median': per_board[len(per_board) // 2], 'p90': per_board[int(len(per_board) * 0.9)], 'max': per_board[-1]}
                                              if per_board else None),
                    'job_fields_filled': dict(keys_jobs.most_common()), 'detail_fields_present': dict(keys_details.most_common()),
                    'detail_fields_filled': dict(filled.most_common()), 'sample_jobs': sample_jobs, 'sample_details': sample_details}
    with open(OUT, 'w') as f:
        json.dump(out, f, indent=1, ensure_ascii=False)
    print(json.dumps({k: out[k] for k in ('dns', 'manifest')}, indent=1)[:3000])
    print(json.dumps(out['validate']['statuses']), json.dumps(st))


if __name__ == '__main__':
    (dns if sys.argv[1:] == ['dns'] else summary)()
