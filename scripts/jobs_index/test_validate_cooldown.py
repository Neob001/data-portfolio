"""Tests for the rate-limit cooldowns of validate_boards.py (COOLDOWN_ATS; no network, simulated clock).

The simulated platform answers HTTP 429 once more than LIMIT requests arrived in the last WINDOW seconds, refused ones
included: what Personio did on 2026-12-19 (about 770 requests in 5 minutes, then 429 without Retry-After).
"""
import collections
import email.message
import json
import os
import sys
import tempfile
import time as real_time
import unittest
import urllib.error

import validate_boards as v

LIMIT, WINDOW = 200, 300
DAY = 86400


class FakeTime:
    """Stands in for the time module inside validate_boards: sleeping only moves the clock."""

    def __init__(self):
        self.t = 1_800_000_000.0
        self.slept = []

    def time(self):
        return self.t

    def sleep(self, s):
        self.slept.append(s)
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


class Platform:
    """urlopen() of a platform with a request limit per rolling window."""

    def __init__(self, clock, limit=LIMIT, retry_after=None):
        self.clock, self.limit, self.retry_after = clock, limit, retry_after
        self.seen = collections.deque()
        self.requests, self.refused, self.order = 0, 0, []

    def __call__(self, req, timeout=None):
        self.clock.t += 0.1  # the answer takes a moment
        now = self.clock.t
        while self.seen and self.seen[0] <= now - WINDOW:
            self.seen.popleft()
        self.seen.append(now)
        self.requests += 1
        url = req.full_url
        if len(self.seen) > self.limit:
            self.refused += 1
            headers = email.message.Message()
            if self.retry_after:
                headers['Retry-After'] = str(self.retry_after)
            raise urllib.error.HTTPError(url, 429, 'Too Many Requests', headers, None)
        if url.endswith('/robots.txt'):
            return Response('User-agent: *\nAllow: /\n', 'text/plain')
        self.order.append(url.split('//')[1].split('.')[0])
        return Response('<?xml version="1.0"?><workzag-jobs><position><id>1</id></position></workzag-jobs>', 'text/xml')


class CooldownTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: getattr(v, k) for k in ('time', 'log', 'BOARDS', 'CHECKPOINT', 'CANDIDATES', 'COMMITTED_CANDIDATES',
                                                 'BANS', 'COOLDOWN_ATS', 'ROBOTS')}
        self.urlopen, self.argv, self.policy = v.urllib.request.urlopen, sys.argv, dict(v.POLICY)
        self.clock = v.time = FakeTime()
        v.log = lambda *a: None
        v.ROBOTS = {}
        self.dir = tempfile.TemporaryDirectory()
        d = self.dir.name
        os.makedirs(os.path.join(d, 'state'))
        v.BOARDS, v.CHECKPOINT = os.path.join(d, 'boards.json'), os.path.join(d, 'state', 'validate.jsonl')
        v.CANDIDATES, v.COMMITTED_CANDIDATES, v.BANS = os.path.join(d, 'none.json'), [], os.path.join(d, 'state', 'bans.json')
        v.POLICY['personio'] = (1, 0.25)  # one worker: the simulated clock stays in step

    def tearDown(self):
        for k, val in self.saved.items():
            setattr(v, k, val)
        v.urllib.request.urlopen, sys.argv = self.urlopen, self.argv
        v.POLICY.clear()
        v.POLICY.update(self.policy)
        self.dir.cleanup()

    def seed(self, n, age_days):
        """n Personio boards with a good result that is age_days old."""
        tokens = [f'co{i:03d}' for i in range(n)]
        with open(v.BOARDS, 'w') as f:
            json.dump([{'ats': 'personio', 'token': t, 'name': t, 'jobs': 1, 'checked': '2026-12-01'} for t in tokens], f)
        with open(v.CHECKPOINT, 'w') as f:
            for t in tokens:
                f.write(json.dumps({'ats': 'personio', 'token': t, 'status': 200, 'jobs': 1, 'name': t, 'name_src': 'page',
                                    'checked': '2026-12-01', 'ts': self.clock.t - age_days * DAY}) + '\n')
        return tokens

    def sweep(self, *args, **platform):
        self.platform = v.urllib.request.urlopen = Platform(self.clock, **platform)
        sys.argv = ['validate_boards.py', '--ats', 'personio', '--max-age-hours', '150', *args]
        started = self.clock.t
        v.main()
        with open(v.BOARDS) as f:
            boards = {b['token'] for b in json.load(f)}
        last = {}
        with open(v.CHECKPOINT) as f:
            for line in f:
                r = json.loads(line)
                last[r['token']] = r
        return boards, last, started

    def test_without_cooldowns_the_end_of_the_list_is_dropped(self):
        """The fault of 2026-12-18: boards whose last good check is over 14 days old fail on the rate limit and go."""
        v.COOLDOWN_ATS = ()
        tokens = self.seed(300, 15)
        boards, last, _ = self.sweep()
        dropped = sorted(set(tokens) - boards)
        self.assertGreater(len(dropped), 100)
        self.assertGreater(min(dropped), 'co090')  # the alphabetical start of the list got through, the rest did not
        self.assertEqual({last[t]['status'] for t in dropped}, {429})

    def test_cooldowns_let_every_board_through(self):
        tokens = self.seed(300, 15)
        boards, last, started = self.sweep()
        self.assertEqual(boards, set(tokens))
        self.assertTrue(all(r['status'] == 200 and r['ts'] >= started for r in last.values()))
        self.assertGreater(self.platform.refused, 0)
        self.assertLess(self.platform.refused, 40)  # a pause after the first refusal, not one refusal per board
        self.assertTrue(any(s >= v.COOLDOWN['first_s'] - 1 for s in self.clock.slept))
        self.assertLess(self.clock.t - started, v.COOLDOWN['budget_min'] * 60)

    def test_time_budget_leaves_the_rest_untouched_and_first_next_time(self):
        tokens = self.seed(300, 15)
        boards, last, started = self.sweep('--cooldown-budget-min', '2')
        self.assertEqual(boards, set(tokens))  # nobody dropped: the unreached boards keep their last good result
        left = [t for t in tokens if last[t]['ts'] < started]
        self.assertGreater(len(left), 50)
        self.assertLess(len(left), 300)
        self.clock.t += DAY
        self.sweep('--cooldown-budget-min', '2')
        self.assertEqual(set(self.platform.order[:20]) - set(left), set())  # yesterday's leftovers come first

    def test_long_retry_after_still_stops_the_platform(self):
        tokens = self.seed(300, 8)
        boards, _, _ = self.sweep(retry_after=3600)
        self.assertEqual(boards, set(tokens))
        with open(v.BANS) as f:
            self.assertGreater(json.load(f)['personio'], self.clock.t)
        self.assertEqual(self.platform.refused, 1)

    def test_pacer_pauses_double_slow_down_and_stop(self):
        p = v.Pacer(0.25, cooldown=True)
        pauses = []
        for _ in range(v.COOLDOWN['max_in_row']):
            p.refused()
            pauses.append(p.pause_until - self.clock.t)
            p.refused()  # a second refusal during the pause changes nothing
            self.clock.t = p.pause_until
        self.assertEqual(pauses[:5], [30, 60, 120, 240, 300])
        self.assertEqual(max(pauses), 300)
        self.assertEqual(p.interval, 2.0)
        self.assertFalse(p.over())
        p.refused()
        self.assertTrue(p.over())
        q = v.Pacer(0.25, cooldown=True)
        q.refused(retry_after=90)
        self.assertEqual(q.pause_until - self.clock.t, 90)
        self.assertEqual(q.interval, 0.5)
        for _ in range(v.COOLDOWN['speed_up_after']):
            q.answered()
        self.assertEqual((q.interval, q.in_row), (0.25, 0))

    def test_other_platforms_behave_as_before(self):
        p = v.Pacer(0.25)
        v.urllib.request.urlopen = Platform(self.clock, limit=0)
        self.assertEqual(v.get('https://x.teamtailor.com/jobs.rss', p, retries=2, want_json=False), (429, None))
        self.assertEqual(self.clock.slept.count(2) + self.clock.slept.count(4), 2)  # 2 s, 4 s, no queue pause
        self.assertEqual((p.refusals, p.pause_until, p.interval), (0, 0.0, 0.25))

    def seed_two_ages(self):
        """150 boards last checked 7 days ago (co000-co149) and 150 last checked 12 days ago (co150-co299)."""
        tokens = self.seed(300, 7)
        with open(v.CHECKPOINT, 'a') as f:
            for t in tokens[150:]:
                f.write(json.dumps({'ats': 'personio', 'token': t, 'status': 200, 'jobs': 1, 'name': t, 'name_src': 'page',
                                    'checked': '2026-12-01', 'ts': self.clock.t - 12 * DAY}) + '\n')
        return tokens

    def test_sweep_time_limit_ends_the_run_in_time_and_drops_nobody(self):
        """The fault of 2026-12-24: the sweep ran into the 180-minute step limit and the night had no index. With
        --budget-min the sweep of every platform (here one without cooldowns) stops starting boards and ends normally."""
        v.COOLDOWN_ATS = ()
        tokens = self.seed_two_ages()
        boards, last, started = self.sweep('--budget-min', '1', limit=10 ** 9)
        self.assertLess(self.clock.t - started, 70)  # one minute plus the board that was under way
        self.assertEqual(boards, set(tokens))  # boards.json is written and nobody is dropped
        left = {t for t in tokens if last[t]['ts'] < started}
        self.assertGreater(len(left), 50)
        self.assertLess(len(left), 250)
        self.assertEqual(self.platform.refused, 0)
        # the longest-unchecked boards went first, although they are last in the alphabet
        self.assertTrue(all(t >= 'co150' for t in self.platform.order[:20]), self.platform.order[:20])
        # next night: what was left comes first; a run without the limit then reaches everybody
        self.clock.t += DAY
        self.sweep('--budget-min', '1', limit=10 ** 9)
        self.assertEqual(set(self.platform.order[:20]) - left, set())
        self.clock.t += DAY
        boards, last, _ = self.sweep(limit=10 ** 9)
        self.assertEqual(boards, set(tokens))
        self.assertTrue(all(r['status'] == 200 and r['ts'] >= started for r in last.values()))  # all read in these 3 nights

    def test_without_the_sweep_time_limit_the_order_is_unchanged(self):
        v.COOLDOWN_ATS = ()
        tokens = self.seed_two_ages()
        boards, last, started = self.sweep(limit=10 ** 9)
        self.assertEqual(self.platform.order, tokens)  # alphabetical, every board, as before
        self.assertTrue(all(r['ts'] >= started for r in last.values()))

    def test_oldest_first(self):
        done = {('personio', 'b', None): {'ts': 5}, ('personio', 'c', None): {'ts': 1}, ('personio', 'd', None): {'ts': 3}}
        items = [('a', None), ('B', None), ('c', None), ('d', None)]
        self.assertEqual([t for t, _ in v.oldest_first(items, done, 'personio')], ['c', 'd', 'B', 'a'])


if __name__ == '__main__':
    unittest.main()
