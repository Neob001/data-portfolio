"""Tests for the Paylocity part of validate_boards.py and discover_boards.py (no network, simulated clock).

Paylocity Recruiting is built but switched off: without --paylocity validate_boards.py must not contact any Paylocity
host, whatever else is on the command line. With it: robots.txt of the one host first (once), then one list page per
company, one request start per second, no redirect followed, and the first refusal (HTTP 403 / 429) ends the
platform's queue for the run without being repeated.
"""
import email.message
import json
import os
import re
import sys
import tempfile
import time as real_time
import unittest
import urllib.error

import discover_boards as d
import validate_boards as v

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, '..', '..', 'actors', 'ats-jobs-feed', 'golden', 'paylocity_boards.json'), encoding='utf-8') as f:
    G = json.load(f)
LIST = G['hca']['page']  # five jobs, "HCA Asset Management LLC"
HOST = 'https://recruiting.paylocity.com'
GONE = (302, {'Location': G['gone']['location']})


def guid(n):
    return f'{n:08d}-14a7-4cc8-82ca-c4b9e08a5c91'


class FakeTime:
    """Stands in for the time module inside validate_boards: sleeping only moves the clock."""

    def __init__(self):
        self.t = 1_800_000_000.0

    def time(self):
        return self.t

    def sleep(self, s):
        self.t += max(0, s)

    def __getattr__(self, name):
        return getattr(real_time, name)


class Response:
    def __init__(self, body, content_type):
        self.status, self._body, self.headers = 200, body.encode(), {'Content-Type': content_type}

    def read(self, *_):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class Net:
    """urlopen() / open_no_redirect() of a small world: Paylocity companies by GUID, one Personio board.
    robots: text | status; lists: guid -> html | status | (status, headers); a company not listed here answers as the
    host does for one that does not exist (302 to its "job not found" page)."""

    def __init__(self, clock, lists, robots=404):
        self.clock, self.lists, self.robots, self.calls, self.followed, self.at = clock, lists, robots, [], [], []

    def answer(self, req, redirects):
        url = req.full_url
        self.calls.append(url)
        self.at.append(self.clock.t)
        if redirects:
            self.followed.append(url)
        if 'paylocity.com' not in url:
            if url.endswith('/robots.txt'):
                return Response('User-agent: *\nAllow: /\n', 'text/plain')
            return Response('<?xml version="1.0"?><workzag-jobs><position><id>1</id></position></workzag-jobs>', 'text/xml')
        if url == f'{HOST}/robots.txt':
            what = self.robots
        else:
            m = re.fullmatch(re.escape(HOST) + r'/recruiting/jobs/All/([0-9a-f-]{36})', url)
            what = self.lists.get(m.group(1), GONE) if m else 500
        headers = email.message.Message()
        if isinstance(what, tuple):
            for k, val in what[1].items():
                headers[k] = val
            what = what[0]
        if isinstance(what, int):
            raise urllib.error.HTTPError(url, what, 'x', headers, None)
        return Response(what, 'text/plain' if url.endswith('/robots.txt') else 'text/html; charset=utf-8')

    def urlopen(self, req, timeout=None):
        return self.answer(req, True)

    def no_redirect(self, req, timeout=None):
        return self.answer(req, False)

    def paylocity(self):
        return [u for u in self.calls if 'paylocity.com' in u]


class PaylocityTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: getattr(v, k) for k in ('time', 'log', 'BOARDS', 'CHECKPOINT', 'CANDIDATES', 'COMMITTED_CANDIDATES', 'BANS', 'ROBOTS',
                                                 'open_no_redirect', 'PAYLOCITY_ON')}
        self.urlopen, self.argv, self.policy = v.urllib.request.urlopen, sys.argv, dict(v.POLICY)
        self.clock = v.time = FakeTime()
        self.logged = []
        v.log = lambda *a: self.logged.append(' '.join(str(x) for x in a))
        v.ROBOTS = {}
        self.dir = tempfile.TemporaryDirectory()
        t = self.dir.name
        os.makedirs(os.path.join(t, 'state'))
        v.BOARDS, v.CHECKPOINT = os.path.join(t, 'boards.json'), os.path.join(t, 'state', 'validate.jsonl')
        v.CANDIDATES, v.BANS = os.path.join(t, 'none.json'), os.path.join(t, 'state', 'bans.json')
        self.cands = os.path.join(t, 'paylocity_candidates.json')
        v.COMMITTED_CANDIDATES = [self.cands]
        v.POLICY['personio'] = (1, v.POLICY['personio'][1])  # one worker: the simulated clock stays in step

    def tearDown(self):
        for k, val in self.saved.items():
            setattr(v, k, val)
        v.urllib.request.urlopen, sys.argv = self.urlopen, self.argv
        v.POLICY.clear()
        v.POLICY.update(self.policy)
        self.dir.cleanup()

    def world(self, lists, candidates, boards=(), robots=404):
        self.net = Net(self.clock, lists, robots)
        v.urllib.request.urlopen, v.open_no_redirect = self.net.urlopen, self.net.no_redirect
        v.ROBOTS = {}
        with open(self.cands, 'w') as f:
            json.dump({'_comment': 'test', 'paylocity': list(candidates)}, f)
        with open(v.BOARDS, 'w') as f:
            json.dump(list(boards), f)

    def sweep(self, *args):
        sys.argv = ['validate_boards.py', '--max-age-hours', '150', *args]
        v.main()
        with open(v.BOARDS) as f:
            boards = json.load(f)
        last = {}
        if os.path.exists(v.CHECKPOINT):
            with open(v.CHECKPOINT) as f:
                for line in f:
                    r = json.loads(line)
                    last[r['token']] = r
        return boards, last

    def known(self, n, jobs=7):
        return {'ats': 'paylocity', 'token': guid(n), 'name': f'Old {n}', 'jobs': jobs, 'checked': '2026-12-01'}

    # ---------------------------------------------------------------- the gate
    def test_without_the_flag_no_paylocity_host_is_contacted(self):
        known = [self.known(9), {'ats': 'personio', 'token': 'acme', 'name': 'acme', 'jobs': 1, 'checked': '2026-12-01'}]
        for args in ([], ['--ats', 'paylocity'], ['--ats', 'paylocity,personio'], ['--tokens', guid(1)], ['--max-new', '1500', '--budget-min', '120'],
                     ['--ats', 'paylocity', '--limit', '5', '--max-new', '5']):
            self.world({guid(1): LIST, guid(9): LIST}, [guid(1), guid(2)], known)
            boards, last = self.sweep(*args)
            self.assertEqual(self.net.paylocity(), [], args)
            self.assertFalse([t for t, r in last.items() if r['ats'] == 'paylocity'], args)
            # a board already in boards.json stays as it was: not checked, not dropped
            self.assertIn(known[0], boards, args)
            self.assertTrue(any('switched off' in line and '--paylocity' in line for line in self.logged), args)
            if not args:  # the other platforms are checked as before
                self.assertEqual(last['acme']['status'], 200)
                self.assertEqual(self.net.calls, ['https://acme.jobs.personio.de/robots.txt', 'https://acme.jobs.personio.de/xml', 'https://acme.jobs.personio.de/'])

    def test_the_request_functions_refuse_paylocity_when_it_is_off(self):
        self.world({guid(1): LIST}, [])
        pacer = v.Pacer(1.0)
        v.PAYLOCITY_ON = False
        for call in (lambda: v.get(f'{HOST}/recruiting/jobs/All/{guid(1)}', pacer, want_json=False), lambda: v.get_robots(f'{HOST}/robots.txt', pacer),
                     lambda: v.get('https://www.paylocity.com/careers/', pacer, want_json=False)):
            self.assertRaisesRegex(RuntimeError, 'switched off', call)
        v.PAYLOCITY_ON = True
        # ... and, switched on, anything but robots.txt and a company's list
        for url in (f'{HOST}/Recruiting/Jobs/Details/4735133', f'{HOST}/Recruiting/Jobs/Apply/4735133', f'{HOST}/Recruiting/Jobs/JobNotFound',
                    'https://www.paylocity.com/careers/', 'https://access.paylocity.com/SignIn', f'http://recruiting.paylocity.com/recruiting/jobs/All/{guid(1)}',
                    f'{HOST}/recruiting/jobs/All/{guid(1)}/Acme'):
            self.assertRaisesRegex(RuntimeError, 'not a Paylocity address', lambda u=url: v.get(u, pacer, want_json=False))
        self.assertEqual(self.net.calls, [])
        self.assertEqual(v.get(f'{HOST}/recruiting/jobs/All/{guid(1)}', pacer, want_json=False)[0], 200)
        self.assertFalse(v.is_paylocity_url('https://boards-api.greenhouse.io/v1/boards/paylocity/jobs'))
        self.assertFalse(v.is_paylocity_url('https://notpaylocity.com/'))

    def test_the_committed_list_and_the_workflows_stay_switched_off(self):
        self.assertIn(os.path.join(HERE, 'paylocity_candidates.json'), self.saved['COMMITTED_CANDIDATES'])
        self.assertEqual(v.GATED, {'paylocity': 'paylocity'})
        self.assertIs(self.saved['PAYLOCITY_ON'], False)
        with open(os.path.join(HERE, 'paylocity_candidates.json'), encoding='utf-8') as f:
            c = json.load(f)
        self.assertIn('NOT VALIDATED', c['_comment'])
        self.assertGreater(len(c['paylocity']), 3000)
        self.assertEqual([t for t in c['paylocity'] if d.paylocity_token('recruiting.paylocity.com', f'/recruiting/jobs/All/{t}') != t], [])
        self.assertEqual(len(set(c['paylocity'])), len(c['paylocity']))
        # The second daily build never reads Paylocity. The nightly workflow may check and read it only for the first
        # fill: every build_index.mjs line that has --paylocity also has --paylocity-hold (nothing reaches the index),
        # and no --emit-ats list names it. (The Actors' side of the switch: tests/paylocity_gate.test.mjs.)
        wf = os.path.join(HERE, '..', '..', '.github', 'workflows')
        with open(os.path.join(wf, 'jobs-index-midday.yml'), encoding='utf-8') as f:
            self.assertNotIn('paylocity', f.read().lower())
        with open(os.path.join(wf, 'jobs-index.yml'), encoding='utf-8') as f:
            for line in f:
                if line.lstrip().startswith('#') or 'paylocity' not in line.lower():
                    continue
                if 'build_index.mjs' in line:
                    self.assertIn('--paylocity-hold', line)
                    self.assertNotRegex(line, r'--emit-ats \S*paylocity')
                else:
                    self.assertIn('validate_boards.py', line, 'only the site check and the held build read Paylocity')
                    self.assertRegex(line, r'--paylocity-max-new [1-9]\d{0,2}(?!\d)', 'at most 999 new companies a night')

    # ---------------------------------------------------------------- with --paylocity
    def test_with_the_flag_robots_once_then_one_list_per_company(self):
        self.world({guid(1): LIST, guid(2): G['empty']['page'], guid(4): (302, {'Location': 'https://access.paylocity.com/SignIn'}),
                    guid(5): '<html><body>Welcome</body></html>', guid(6): G['college']['page']},
                   [guid(n) for n in range(1, 7)])
        boards, last = self.sweep('--paylocity', '--ats', 'paylocity')
        today = real_time.strftime('%Y-%m-%d', real_time.gmtime())
        self.assertEqual(boards, [{'ats': 'paylocity', 'token': guid(1), 'name': 'HCA Asset Management LLC', 'jobs': 5, 'checked': today},
                                  {'ats': 'paylocity', 'token': guid(6), 'name': 'Smith Chason College', 'jobs': 19, 'checked': today}])
        self.assertEqual({t: r['status'] for t, r in last.items()},
                         {guid(1): 200, guid(2): 200, guid(3): 404, guid(4): 'not_feed', guid(5): 'not_feed', guid(6): 200})
        self.assertEqual(last[guid(2)]['jobs'], 0)
        self.assertIn('not followed', last[guid(3)]['reason'])
        self.assertIn('redirects (HTTP 302), not followed', last[guid(4)]['reason'])
        # robots.txt once (HTTP 404 = no restrictions, R1), then exactly one list request per company, in order
        self.assertEqual(self.net.calls, [f'{HOST}/robots.txt'] + [f'{HOST}/recruiting/jobs/All/{guid(n)}' for n in range(1, 7)])
        self.assertEqual(self.net.followed, [], 'no request of the platform goes through the redirect-following opener')
        # one request start per second at most
        gaps = [b - a for a, b in zip(self.net.at, self.net.at[1:])]
        self.assertTrue(all(g >= 1.0 for g in gaps), gaps)
        self.assertEqual(v.POLICY['paylocity'], (1, 1.0))

    def test_robots_txt_that_disallows_means_no_list_request(self):
        for robots in ('User-agent: *\nDisallow: /\n', 'User-agent: *\nDisallow: /recruiting/jobs/\n', 'User-agent: factpipe-jobs-index\nDisallow: /Recruiting/Jobs/Details/\n',
                       (302, {'Location': '/elsewhere'})):
            if os.path.exists(v.CHECKPOINT):
                os.remove(v.CHECKPOINT)
            self.world({guid(1): LIST}, [guid(1), guid(2)], robots=robots)
            boards, last = self.sweep('--paylocity', '--ats', 'paylocity')
            self.assertEqual(self.net.calls, [f'{HOST}/robots.txt'], robots)
            self.assertEqual({r['status'] for r in last.values()}, {'robots'}, robots)
            self.assertEqual(boards, [])

    def test_a_refused_list_ends_the_queue_and_is_not_repeated(self):
        for status in (429, 403):
            if os.path.exists(v.CHECKPOINT):
                os.remove(v.CHECKPOINT)
            lists = {guid(n): LIST for n in range(1, 41)}
            lists[guid(3)] = status
            known = [self.known(3), self.known(30)]
            self.world(lists, [guid(n) for n in range(1, 41)], known)
            boards, last = self.sweep('--paylocity', '--ats', 'paylocity', '--budget-min', '120')
            asked = self.net.paylocity()
            self.assertEqual(asked, [f'{HOST}/robots.txt'] + [f'{HOST}/recruiting/jobs/All/{guid(n)}' for n in (1, 2, 3)])
            self.assertEqual(asked.count(f'{HOST}/recruiting/jobs/All/{guid(3)}'), 1, 'the refused request is not repeated')
            self.assertEqual(asked[-1], f'{HOST}/recruiting/jobs/All/{guid(3)}', 'nothing is asked after the refusal')
            self.assertNotIn(guid(3), last, 'nothing is recorded against the company')
            self.assertIn(known[0], boards, 'it stays in boards.json as it was')
            self.assertTrue(any(f'HTTP {status}: refused, not asked again' in line for line in self.logged), self.logged)
            self.assertTrue(any('left untouched for the next run' in line for line in self.logged))
            self.assertFalse(os.path.exists(v.BANS), 'no ban without a long Retry-After: the build makes its own first request')

    def test_a_refused_robots_txt_ends_the_queue_with_one_request(self):
        for status in (403, 429):
            known = [self.known(1), self.known(2)]
            self.world({guid(1): LIST, guid(2): LIST}, [guid(n) for n in range(1, 30)], known, robots=status)
            boards, last = self.sweep('--paylocity', '--ats', 'paylocity')
            self.assertEqual(self.net.calls, [f'{HOST}/robots.txt'], status)
            self.assertEqual(last, {})
            self.assertEqual(boards, known, 'the boards stay as they were; the build reads robots.txt itself before any list')

    def test_a_long_retry_after_is_recorded_as_a_ban(self):
        lists = {guid(n): LIST for n in range(1, 10)}
        lists[guid(2)] = (429, {'Retry-After': '7200'})
        self.world(lists, [guid(n) for n in range(1, 10)])
        boards, last = self.sweep('--paylocity', '--ats', 'paylocity')
        self.assertEqual(self.net.calls, [f'{HOST}/robots.txt', f'{HOST}/recruiting/jobs/All/{guid(1)}', f'{HOST}/recruiting/jobs/All/{guid(2)}'])
        self.assertEqual([b['token'] for b in boards], [guid(1)])
        with open(v.BANS) as f:
            self.assertGreater(json.load(f)['paylocity'], self.clock.t + 7000)
        # the next run does not contact the platform while the ban lasts
        self.world(lists, [guid(n) for n in range(1, 10)], boards)
        self.sweep('--paylocity', '--ats', 'paylocity')
        self.assertEqual(self.net.calls, [])

    def test_answers_that_are_no_lists_in_a_row_end_the_queue_and_keep_good_boards(self):
        tokens = [guid(n) for n in range(1, 31)]
        for bad, per_company in ((503, 2), ('<html><body>Checking your browser before accessing the site.</body></html>', 1),
                                 ((302, {'Location': 'https://access.paylocity.com/SignIn'}), 1)):
            if os.path.exists(v.CHECKPOINT):
                os.remove(v.CHECKPOINT)
            known = [self.known(n) for n in range(1, 4)]
            self.world({t: bad for t in tokens}, tokens, known)
            # the known boards were good a day ago
            with open(v.CHECKPOINT, 'w') as f:
                for b in known:
                    f.write(json.dumps({'ats': 'paylocity', 'token': b['token'], 'status': 200, 'jobs': 7, 'name': b['name'], 'checked': '2026-12-29',
                                        'ts': self.clock.t - 160 * 3600}) + '\n')
            boards, last = self.sweep('--paylocity', '--ats', 'paylocity', '--budget-min', '120')
            lists = [u for u in self.net.calls if '/jobs/All/' in u]
            self.assertEqual(len(lists), per_company * v.PAYLOCITY_STOP_AFTER_FAILURES, bad)
            self.assertEqual(sorted(b['token'] for b in boards), [guid(1), guid(2), guid(3)], 'the three boards that were good keep their last result')
            self.assertTrue(any('in a row without a usable answer' in line for line in self.logged))
            self.assertEqual(self.net.followed, [])

    def test_a_company_that_is_gone_is_a_normal_answer(self):
        tokens = [guid(n) for n in range(1, 13)]
        self.world({}, tokens, [self.known(1)])
        boards, last = self.sweep('--paylocity', '--ats', 'paylocity')
        self.assertEqual(len([u for u in self.net.calls if '/jobs/All/' in u]), 12, 'the queue goes on: "no such company" is an answer')
        self.assertEqual({r['status'] for r in last.values()}, {404})
        self.assertEqual(boards, [], 'a company that is gone leaves boards.json')
        self.assertFalse(any(u.endswith('JobNotFound') for u in self.net.calls))

    def test_paylocity_has_its_own_limit_of_new_companies_per_run(self):
        tokens = [guid(n) for n in range(1, 8)]
        self.world({t: LIST for t in tokens}, tokens)
        boards, last = self.sweep('--paylocity', '--max-new', '1500', '--paylocity-max-new', '3')
        self.assertEqual(self.net.calls, [f'{HOST}/robots.txt'] + [f'{HOST}/recruiting/jobs/All/{guid(n)}' for n in (1, 2, 3)])
        self.assertTrue(any("{'paylocity': 4}" in line for line in self.logged), self.logged)
        self.net.calls.clear()
        boards, last = self.sweep('--paylocity', '--max-new', '1500', '--paylocity-max-new', '3')  # the next night: the next three
        self.assertEqual([u for u in self.net.calls if '/jobs/All/' in u], [f'{HOST}/recruiting/jobs/All/{guid(n)}' for n in (4, 5, 6)])
        self.assertEqual(len(boards), 6)
        self.net.calls.clear()
        boards, last = self.sweep('--paylocity', '--max-new', '2')  # without its own limit --max-new applies
        self.assertEqual([u for u in self.net.calls if '/jobs/All/' in u], [f'{HOST}/recruiting/jobs/All/{guid(7)}'])
        self.net.calls.clear()
        self.world({t: LIST for t in tokens}, tokens)
        os.remove(v.CHECKPOINT)
        self.sweep('--max-new', '1500', '--paylocity-max-new', '3')  # the limit is no switch
        self.assertEqual(self.net.paylocity(), [])

    def test_sweep_time_limit_still_works(self):
        tokens = [guid(n) for n in range(1, 401)]
        self.world({t: LIST for t in tokens}, tokens)
        started = self.clock.t
        boards, last = self.sweep('--paylocity', '--ats', 'paylocity', '--budget-min', '1')
        self.assertLess(self.clock.t - started, 70)
        self.assertTrue(40 < len(last) <= 61, len(last))
        self.assertEqual(len(boards), len(last))
        self.assertTrue(any('time limit of the sweep reached' in line for line in self.logged))

    # ---------------------------------------------------------------- pure parts
    def test_count_and_name(self):
        self.assertEqual(v.paylocity_count_and_name(LIST), (5, 'HCA Asset Management LLC'))
        self.assertEqual(v.paylocity_count_and_name(G['college']['page']), (19, 'Smith Chason College'))
        self.assertEqual(v.paylocity_count_and_name(G['empty']['page']), (0, 'Pool Tec'))
        for other in (None, 7, '', '<html><body>Access denied</body></html>', next(iter(G['hca']['job_pages'].values())),
                      '<script>window.pageData = {"ModuleTitle":"Acme"};</script>', '<script>window.pageData = {"Jobs":null};</script>',
                      '<script>window.pageData = {"Jobs":[{"JobId":1', '<script>window.pageData = [1];</script>'):
            self.assertEqual(v.paylocity_count_and_name(other), (None, None), str(other)[:60])
        page = ('<html><head><title>Acme &amp; Sons - Job Opportunities</title></head><script>window.pageData = ' + json.dumps({'Jobs': [
            {'JobId': 11, 'JobTitle': 'Kept'}, {'JobId': 12, 'JobTitle': 'Staff only', 'IsInternal': True}, {'JobId': 0, 'JobTitle': 'No number'},
            {'JobId': None, 'JobTitle': 'x'}, {'JobId': '13x', 'JobTitle': 'x'}, {'JobId': 14, 'JobTitle': '  '}, {'JobId': True, 'JobTitle': 'x'}, None, 'text',
            {'JobId': '15', 'JobTitle': 'Number as text', 'RecruiterName': 'Zyxwina Testperson'}]}) + ';</script></html>')
        self.assertEqual(v.paylocity_count_and_name(page), (2, 'Acme & Sons'), 'the same entries the Actor keeps; the name from the title when the data has none')

    def test_hosts_paths_robots(self):
        g = guid(1)
        self.assertEqual(v.board_host('paylocity', g.upper()), 'recruiting.paylocity.com')
        self.assertEqual(v.api_url('paylocity', g.upper()), f'{HOST}/recruiting/jobs/All/{g}')
        paths = v.robots_paths('paylocity', g)
        self.assertEqual(paths, [f'/recruiting/jobs/All/{g}', '/Recruiting/Jobs/Details/'])  # robotsPathsFor() in core/transform.js
        self.assertTrue(v.robots_verdict(404, '', 'text/html', paths)[0])  # R1: no robots.txt = no restrictions
        for status in (403, 503, 0, 302):
            self.assertFalse(v.robots_verdict(status, '', 'text/plain' if status != 302 else '', paths)[0], status)
        self.assertFalse(v.robots_verdict(200, 'User-agent: *\nDisallow: /recruiting/\n', 'text/plain', paths)[0])
        self.assertIn('paylocity', v.ROBOTS_CHECKED)

    def test_discovery_tokens(self):
        g = 'f486fd2e-14a7-4cc8-82ca-c4b9e08a5c91'
        hosts = [h for h in d.HOSTS if h[0] == 'paylocity']
        self.assertEqual([h[3] for h in hosts], ['paylocity', 'paylocity'])
        for url in (f'https://recruiting.paylocity.com/recruiting/jobs/All/{g}/HCA-Asset-Management-LLC', f'https://recruiting.paylocity.com/Recruiting/Jobs/All/{g.upper()}',
                    f'recruiting.paylocity.com/recruiting/jobs/all/{g}?location=All', f'https://recruiting.paylocity.com/Recruiting/PublicLeads/New/{g}'):
            self.assertEqual(d.extract_token('paylocity', 'paylocity', url), g, url)
        for url in ('https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735133', 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/4735133',
                    'https://recruiting.paylocity.com/recruiting/jobs/List/1234/Acme', 'https://recruiting.paylocity.com/Recruiting/PublicLeads/Add/1329',
                    f'https://recruiting.paylocity.com/recruiting/jobs/All/{g[:-1]}', f'https://recruiting.paylocity.com/recruiting/jobs/All/{g}x',
                    f'https://www.paylocity.com/recruiting/jobs/All/{g}', f'https://evil.example/recruiting/jobs/All/{g}', 'https://recruiting.paylocity.com/'):
            self.assertIsNone(d.extract_token('paylocity', 'paylocity', url), url)
        # the block scan tells companies apart by the GUID in the (lowercased) index key
        prefix = hosts[0][2]
        self.assertEqual(prefix, 'com,paylocity,recruiting)/recruiting/jobs/all/')
        self.assertEqual(d.surt_token(f'{prefix}{g}/hca-asset-management-llc', prefix, 'paylocity'), d.token_surt('paylocity', g))
        self.assertEqual(d.surt_token(f'{prefix}{g}', prefix, 'paylocity'), g)


if __name__ == '__main__':
    unittest.main()
