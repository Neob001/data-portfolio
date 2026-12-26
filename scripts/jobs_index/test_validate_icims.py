"""Tests for the iCIMS part of validate_boards.py and discover_boards.py (no network, simulated clock).

iCIMS is built but switched off: without --icims validate_boards.py must not contact any iCIMS host, whatever else is
on the command line. With it: robots.txt of each portal first, then one list page, no redirect followed, and a run of
refusals ends the platform's queue.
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
with open(os.path.join(HERE, '..', '..', 'actors', 'ats-jobs-feed', 'golden', 'icims_portals.json'), encoding='utf-8') as f:
    G = json.load(f)
PAGE = G['hhsys']['pages'][0]  # "Page 1 of 2", 2 job cards, "Job Listings at HH Health System"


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
    """urlopen() / open_no_redirect() of a small world: iCIMS portals by host label, one Personio board.
    portals: label -> {'robots': text | status, 'list': html | status}; an unknown iCIMS host is a removed portal (404)."""

    def __init__(self, portals):
        self.portals, self.calls, self.followed = portals, [], []

    def answer(self, req, redirects):
        url = req.full_url
        self.calls.append(url)
        if redirects:
            self.followed.append(url)
        m = re.match(r'https://([a-z0-9-]+)\.icims\.com(/.*)$', url)
        if not m:
            if url.endswith('/robots.txt'):
                return Response('User-agent: *\nAllow: /\n', 'text/plain')
            return Response('<?xml version="1.0"?><workzag-jobs><position><id>1</id></position></workzag-jobs>', 'text/xml')
        portal = self.portals.get(m.group(1), {'robots': 404, 'list': 404})
        what = portal['robots'] if m.group(2) == '/robots.txt' else portal['list'] if m.group(2) == '/jobs/search?pr=0&in_iframe=1' else 404
        if isinstance(what, int):
            raise urllib.error.HTTPError(url, what, 'x', email.message.Message(), None)
        # every portal links its own jobs
        return Response(what.replace('careers-hhsys.icims.com', f'{m.group(1)}.icims.com'), 'text/plain' if m.group(2) == '/robots.txt' else 'text/html;charset=UTF-8')

    def urlopen(self, req, timeout=None):
        return self.answer(req, True)

    def no_redirect(self, req, timeout=None):
        return self.answer(req, False)

    def icims(self):
        return [u for u in self.calls if '.icims.com' in u]


OK = {'robots': G['robots_txt'], 'list': PAGE}


class IcimsTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: getattr(v, k) for k in ('time', 'log', 'BOARDS', 'CHECKPOINT', 'CANDIDATES', 'COMMITTED_CANDIDATES', 'BANS', 'ROBOTS',
                                                 'open_no_redirect')}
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
        self.cands = os.path.join(t, 'icims_candidates.json')
        v.COMMITTED_CANDIDATES = [self.cands]
        for ats in ('icims', 'personio'):
            v.POLICY[ats] = (1, v.POLICY[ats][1])  # one worker: the simulated clock stays in step

    def tearDown(self):
        for k, val in self.saved.items():
            setattr(v, k, val)
        v.urllib.request.urlopen, sys.argv = self.urlopen, self.argv
        v.POLICY.clear()
        v.POLICY.update(self.policy)
        self.dir.cleanup()

    def world(self, portals, candidates, boards=()):
        self.net = Net(portals)
        v.urllib.request.urlopen, v.open_no_redirect = self.net.urlopen, self.net.no_redirect
        with open(self.cands, 'w') as f:
            json.dump({'_comment': 'test', 'icims': list(candidates)}, f)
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

    # ---------------------------------------------------------------- the gate
    def test_without_the_flag_no_icims_host_is_contacted(self):
        known = [{'ats': 'icims', 'token': 'careers-old', 'name': 'Old', 'jobs': 7, 'checked': '2026-12-01'},
                 {'ats': 'personio', 'token': 'acme', 'name': 'acme', 'jobs': 1, 'checked': '2026-12-01'}]
        for args in ([], ['--ats', 'icims'], ['--ats', 'icims,personio'], ['--tokens', 'careers-a'], ['--max-new', '1500', '--budget-min', '120'],
                     ['--ats', 'icims', '--limit', '5', '--max-new', '5']):
            self.world({'careers-a': OK, 'careers-old': OK}, ['careers-a', 'careers-b'], known)
            boards, last = self.sweep(*args)
            self.assertEqual(self.net.icims(), [], args)
            self.assertFalse([t for t, r in last.items() if r['ats'] == 'icims'], args)
            # a board already in boards.json stays as it was: not checked, not dropped
            self.assertIn(known[0], boards, args)
            self.assertTrue(any('switched off' in line and '--icims' in line for line in self.logged), args)
            if not args:  # the other platforms are checked as before
                self.assertEqual(last['acme']['status'], 200)
                self.assertEqual(self.net.calls, ['https://acme.jobs.personio.de/robots.txt', 'https://acme.jobs.personio.de/xml', 'https://acme.jobs.personio.de/'])

    def test_the_committed_list_and_the_workflow_stay_switched_off(self):
        self.assertIn(os.path.join(HERE, 'icims_candidates.json'), self.saved['COMMITTED_CANDIDATES'])
        self.assertEqual(v.GATED, {'icims': 'icims'})
        with open(os.path.join(HERE, 'icims_candidates.json'), encoding='utf-8') as f:
            c = json.load(f)
        self.assertIn('NOT VALIDATED', c['_comment'])
        self.assertGreater(len(c['icims']), 1000)
        self.assertEqual([t for t in c['icims'] if d.icims_token(t) != t], [])
        with open(os.path.join(HERE, '..', '..', '.github', 'workflows', 'jobs-index.yml'), encoding='utf-8') as f:
            workflow = f.read()
        self.assertNotIn('icims', workflow.lower())

    # ---------------------------------------------------------------- with --icims
    def test_with_the_flag_robots_first_then_one_list_page(self):
        self.world({'careers-a': OK, 'careers-none': {'robots': G['robots_txt'], 'list': G['empty_page']},
                    'careers-deny': {'robots': 'User-agent: *\nDisallow: /jobs/search\n', 'list': PAGE},
                    'careers-html': {'robots': '<html>app</html>', 'list': PAGE},
                    'careers-moved': {'robots': G['robots_txt'], 'list': 302},
                    'careers-other': {'robots': G['robots_txt'], 'list': '<html><body>Welcome</body></html>'}},
                   ['careers-a', 'careers-none', 'careers-deny', 'careers-html', 'careers-gone', 'careers-moved', 'careers-other'])
        boards, last = self.sweep('--icims', '--ats', 'icims')
        self.assertEqual(boards, [{'ats': 'icims', 'token': 'careers-a', 'name': 'HH Health System', 'jobs': 3,
                                   'checked': real_time.strftime('%Y-%m-%d', real_time.gmtime())}])
        self.assertEqual({t: r['status'] for t, r in last.items()},
                         {'careers-a': 200, 'careers-none': 200, 'careers-deny': 'robots', 'careers-html': 'robots', 'careers-gone': 404,
                          'careers-moved': 'not_feed', 'careers-other': 'not_feed'})
        self.assertEqual(last['careers-none']['jobs'], 0)
        self.assertIn('redirects (HTTP 302), not followed', last['careers-moved']['reason'])
        calls = self.net.icims()
        for tok in ('careers-a', 'careers-none', 'careers-gone', 'careers-moved', 'careers-other'):
            mine = [u for u in calls if f'//{tok}.' in u]
            self.assertEqual(mine, [f'https://{tok}.icims.com/robots.txt', f'https://{tok}.icims.com/jobs/search?pr=0&in_iframe=1'], tok)
        for tok in ('careers-deny', 'careers-html'):  # R1: nothing but robots.txt
            self.assertEqual([u for u in calls if f'//{tok}.' in u], [f'https://{tok}.icims.com/robots.txt'], tok)
        # only robots.txt goes through the redirect-following opener; no job page, no other path is asked for
        self.assertTrue(all(u.endswith('/robots.txt') for u in self.net.followed))
        self.assertEqual({re.sub(r'^https://[^/]+', '', u) for u in calls}, {'/robots.txt', '/jobs/search?pr=0&in_iframe=1'})
        # requests of the platform are at least 0.5 s apart
        self.assertGreaterEqual(v.POLICY['icims'][1], 0.5)

    def test_refusals_in_a_row_end_the_queue(self):
        tokens = [f'careers-co{i:02d}' for i in range(40)]
        self.world({t: {'robots': G['robots_txt'], 'list': 403} for t in tokens}, tokens)
        boards, last = self.sweep('--icims', '--ats', 'icims')
        self.assertEqual(boards, [])
        self.assertEqual(len(last), v.ICIMS_STOP_AFTER)
        self.assertTrue(all(r['status'] == 403 for r in last.values()))
        self.assertEqual(len(self.net.icims()), 2 * v.ICIMS_STOP_AFTER, 'no retry of a 403, nothing after the stop')
        self.assertTrue(any('in a row refused' in line for line in self.logged))
        # a refused robots.txt counts as well; an answered portal in between starts the count again
        v.ROBOTS = {}
        os.remove(v.CHECKPOINT)
        world = {t: {'robots': 403, 'list': PAGE} for t in tokens}
        world[tokens[5]] = OK
        self.world(world, tokens)
        boards, last = self.sweep('--icims', '--ats', 'icims')
        self.assertEqual([b['token'] for b in boards], [tokens[5]])
        self.assertEqual(len(last), 6 + v.ICIMS_STOP_AFTER)
        self.assertFalse([u for u in self.net.icims() if '/jobs/' in u and tokens[5] not in u])

    def test_rate_limit_is_not_hammered(self):
        tokens = [f'careers-co{i:02d}' for i in range(30)]
        self.world({t: {'robots': G['robots_txt'], 'list': 429} for t in tokens}, tokens)
        _, last = self.sweep('--icims', '--ats', 'icims')
        self.assertEqual(len(last), v.ICIMS_STOP_AFTER)
        lists = [u for u in self.net.icims() if '/jobs/' in u]
        self.assertEqual(len(lists), 2 * v.ICIMS_STOP_AFTER, 'one retry per portal, then the next; the queue ends after 10 portals')

    def test_sweep_time_limit_still_works(self):
        tokens = [f'careers-co{i:03d}' for i in range(400)]
        self.world({t: OK for t in tokens}, tokens)
        started = self.clock.t
        boards, last = self.sweep('--icims', '--ats', 'icims', '--budget-min', '1')
        self.assertLess(self.clock.t - started, 70)
        self.assertTrue(20 < len(last) < 100, len(last))
        self.assertEqual(len(boards), len(last))
        self.assertTrue(any('time limit of the sweep reached' in line for line in self.logged))

    # ---------------------------------------------------------------- pure parts
    def test_count_and_name(self):
        self.assertEqual(v.icims_count_and_name(PAGE, 'careers-hhsys.icims.com'), (3, 'HH Health System'))  # 2 cards, "Page 1 of 2"
        self.assertEqual(v.icims_count_and_name(G['hcisystems']['pages'][0], 'careers-hcisystems.icims.com'), (3, 'HCI'))
        self.assertEqual(v.icims_count_and_name(G['other_columns']['careers-haart'], 'careers-haart.icims.com'), (3, 'Spicerhaart'))  # page 3 of 3
        self.assertEqual(v.icims_count_and_name(G['empty_page']), (0, 'Healthcare Services Group, Inc.'))
        self.assertEqual(v.icims_count_and_name(G['gone_page']), (None, None))
        self.assertEqual(v.icims_count_and_name('<html><body>Access denied</body></html>'), (None, None))
        self.assertEqual(v.icims_count_and_name(None), (None, None))
        self.assertEqual(v.icims_count_and_name(PAGE.replace('iCIMS_JobCardItem', 'iCIMS_Card')), (None, None), 'pages counted, no job understood')
        other = PAGE.replace('https://careers-hhsys.icims.com/jobs/78785/', 'https://careers-other.icims.com/jobs/78785/')
        self.assertEqual(v.icims_count_and_name(other, 'careers-hhsys.icims.com')[0], 2, "a link to another host is not this portal's job")

    def test_hosts_paths_robots(self):
        self.assertEqual(v.board_host('icims', 'Careers-HHSys'), 'careers-hhsys.icims.com')
        self.assertEqual(v.api_url('icims', 'careers-hhsys'), 'https://careers-hhsys.icims.com/jobs/search?pr=0&in_iframe=1')
        paths = v.robots_paths('icims', 'careers-hhsys')
        self.assertEqual(paths, ['/jobs/search?pr=0&in_iframe=1', '/jobs/'])  # robotsPathsFor() in core/transform.js
        self.assertEqual(v.robots_verdict(200, G['robots_txt'], 'text/plain', paths), (True, 'robots.txt allows'))
        # the portal's own rules: sign-in, referral and candidate pages are closed
        for path in ('/jobs/login', '/jobs/78785/coord-nurse-apprentice/login', '/jobs/7/referral-coordinator/job', '/jobs/candidate', '/connect'):
            self.assertFalse(v.robots_verdict(200, G['robots_txt'], 'text/plain', [path])[0], path)
        self.assertTrue(v.robots_verdict(404, '', 'text/html', paths)[0])  # R1: no robots.txt = no restrictions
        for status in (403, 503, 0):
            self.assertFalse(v.robots_verdict(status, '', 'text/plain', paths)[0], status)
        self.assertIn('icims', v.ROBOTS_CHECKED)
        self.assertNotIn('icims', v.COOLDOWN_ATS)
        self.assertIsNone(v._NoRedirect().redirect_request(None, None, 302, 'Found', {}, 'https://careers-a.icims.com/jobs/login'))

    def test_discovery_tokens(self):  # the same cases as actors/ats-jobs-feed/tests/icims.test.mjs
        ext = lambda u: d.extract_token('icims', 'host', u)  # noqa: E731
        for url, tok in {'https://careers-hhsys.icims.com/jobs/search?ss=1&in_iframe=1': 'careers-hhsys',
                         'https://Careers-HHSys.icims.com/jobs/78785/coord-nurse-apprentice/job?mode=job': 'careers-hhsys',
                         'https://uscareers-acme.icims.com/': 'uscareers-acme', 'https://careers-en-gb-acme.icims.com/jobs': 'careers-en-gb-acme',
                         'https://careers-international-acme.icims.com/jobs': 'careers-international-acme', 'https://interns-acme.icims.com/jobs': 'interns-acme',
                         'https://careers-atriuminternal.icims.com/': 'careers-atriuminternal',
                         'https://careers-agencystaffcandidate.icims.com/': 'careers-agencystaffcandidate'}.items():
            self.assertEqual(ext(url), tok, url)
        for url in ['https://acme.icims.com/', 'https://login.icims.com/', 'https://www.icims.com/products', 'https://internal-acme.icims.com/jobs',
                    'https://internalcareers-acme.icims.com/jobs', 'https://usinternal-acme.icims.com/', 'https://careers-internal-acme.icims.com/',
                    'https://employees-acme.icims.com/jobs', 'https://caemployees-acme.icims.com/', 'https://intranet-acme.icims.com/',
                    'https://referral-acme.icims.com/', 'https://referral2-acme.icims.com/', 'https://onboarding-acme.icims.com/',
                    'https://onboard-acme.icims.com/', 'https://agency-acme.icims.com/', 'https://vendorrelations-acme.icims.com/',
                    'https://careers-acme.icims.com.evil.example/jobs', 'https://a.careers-acme.icims.com/']:
            self.assertIsNone(ext(url), url)
        # block boundaries of the URL index: one token per host
        s = lambda k: d.surt_token(k, 'com,icims,', 'host')  # noqa: E731
        self.assertEqual(s('com,icims,careers-hhsys)/jobs/78785/coord-nurse-apprentice/job'), d.token_surt('host', 'careers-hhsys'))
        self.assertEqual([h for h in d.HOSTS if h[0] == 'icims'], [('icims', '*.icims.com', 'com,icims,', 'host', None)])


if __name__ == '__main__':
    unittest.main()
