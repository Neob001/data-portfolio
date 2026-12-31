#!/usr/bin/env python3
"""Validate discovered ATS board tokens against the official public job-board APIs and career-site feeds.

Zero-token, stdlib only. Reads candidates.json (from discover_boards.py) and optionally the
existing boards.json (re-checks known boards too), calls each ATS API once per board with polite
per-host concurrency (<= 8; Lever paced to one request start per second, its robots.txt Crawl-delay), retries with
backoff, and keeps boards with >= 1 open job.

Resumable: each result is appended to state/validate.jsonl; re-runs skip boards checked within
--max-age-hours. Output: boards.json (sorted, minimal fields):
  [{"ats": "greenhouse", "token": "gitlab", "name": "GitLab", "jobs": 216, "checked": "2026-09-19"}, ...]
  Lever EU boards additionally carry "region": "eu".

Usage:
  python3 validate_boards.py                      # all candidates + known boards
  python3 validate_boards.py --ats ashby --limit 200
"""
from __future__ import annotations

import argparse
import html
import http.client
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
CANDIDATES = os.path.join(HERE, 'candidates.json')
# Committed candidates of the career-site platforms (from discover_boards.py): unlike candidates.json these
# files are in git, so the nightly workflow validates them incrementally (--max-new per run).
WORKDAY_CANDIDATES = os.path.join(HERE, 'workday_candidates.json')
COMMITTED_CANDIDATES = [WORKDAY_CANDIDATES, os.path.join(HERE, 'personio_candidates.json'),
                        os.path.join(HERE, 'teamtailor_candidates.json'), os.path.join(HERE, 'jazzhr_candidates.json'),
                        os.path.join(HERE, 'pinpoint_candidates.json'), os.path.join(HERE, 'oracle_candidates.json'),
                        os.path.join(HERE, 'paylocity_candidates.json')]  # Paylocity: only looked at with --paylocity (GATED)
BOARDS = os.path.join(HERE, 'boards.json')
CHECKPOINT = os.path.join(HERE, 'state', 'validate.jsonl')
BANS = os.path.join(HERE, 'state', 'bans.json')  # {ats: unix time until which we must not call it}


def load_bans():
    try:
        with open(BANS) as f:
            return {k: v for k, v in json.load(f).items() if v > time.time()}
    except (OSError, ValueError):
        return {}


def save_ban(ats, seconds):
    bans = load_bans()
    bans[ats] = max(bans.get(ats, 0), time.time() + seconds)
    os.makedirs(os.path.dirname(BANS), exist_ok=True)
    with open(BANS, 'w') as f:
        json.dump(bans, f)
UA = 'factpipe-jobs-index/1.0 (+https://apify.com/factpipe; job-board syndication)'

# Per-ATS: worker count and minimum seconds between requests on that host.
POLICY = {
    'greenhouse': (8, 0.0),
    'lever': (8, 1.0),       # api.lever.co robots.txt Crawl-delay: 1 -> one request start per second (responses are slow, so several in flight)
    'ashby': (6, 0.0),
    'workable': (1, 3.0),    # ~3,650 requests at 1-2 req/s earned a 429 with Retry-After ~23h
    'recruitee': (8, 0.0),
    # Workday career sites (not a documented API): 4 hosts in parallel, one site at a time per host, one
    # request start per 250 ms across all Workday hosts, robots.txt checked per host before any call.
    'workday': (4, 0.25),
    # Personio /xml and Teamtailor /jobs.rss career-site feeds: one host per company, robots.txt of that host first,
    # 4 boards in parallel, one request start per 250 ms across the platform.
    # Personio also gets the rate-limit cooldowns below (COOLDOWN_ATS).
    'personio': (4, 0.25),
    'teamtailor': (4, 0.25),
    # JazzHR career pages (HTML, <company>.applytojob.com/apply) and Pinpoint postings feeds (<company>.pinpointhq.com/
    # postings.json): one host per company, robots.txt of that host first; <= 4 resp. 2 request starts/s.
    'jazzhr': (4, 0.25),
    'pinpoint': (2, 0.5),
    # Oracle Recruiting Cloud career sites: 6 customer pods in parallel, one site at a time per pod, one request start per
    # 250 ms over all pods, robots.txt of the pod first.
    'oracle': (6, 0.25),
    # Paylocity Recruiting: ONE host for every company (recruiting.paylocity.com). One request at a time, one request
    # start per second, robots.txt first (once), no redirect followed, a refused request never repeated. Never without
    # --paylocity (GATED).
    'paylocity': (1, 1.0),
}
ROBOTS_CHECKED = ('workday', 'personio', 'teamtailor', 'jazzhr', 'pinpoint', 'oracle', 'paylocity')
# Platforms that are built but switched off: none of their candidates or boards is checked (no request to any of their
# hosts) unless the flag is passed. The nightly workflow passes none of them.
GATED = {'paylocity': 'paylocity'}  # ats -> name of the command-line flag (--paylocity)
PAYLOCITY_HOST = 'recruiting.paylocity.com'
PAYLOCITY_ON = False  # set by main() from --paylocity: without it get() / get_robots() refuse every Paylocity address
# Paylocity: this many companies in a row whose list gave no usable answer (an error, a page that is not a list, a
# redirect elsewhere) end the platform's queue for this run. A refusal (HTTP 403 / 429) ends it at once.
PAYLOCITY_STOP_AFTER_FAILURES = 5
ROBOTS_AGENT = 'factpipe-jobs-index'


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, file=sys.stderr, flush=True)


# Platforms whose HTTP 429 pauses the whole platform queue, as in the nightly build (RATE_LIMIT in build_index.mjs).
# Personio (measured 2026-12-19, CloudFront, no Retry-After): after ~770 requests in ~5 min at this script's pace every
# further request gets 429. Without a pause the rest of the alphabetical list failed every night, was kept for
# KEEP_PREV_DAYS and then dropped: on 2026-12-19 the index had no Personio site from n to z.
COOLDOWN_ATS = ('personio',)
# first_s doubling to max_s while no request is answered in between; after max_in_row pauses in a row, or budget_min
# after the sweep started, the platform's remaining boards are left as they are for the next run. Each pause doubles
# the spacing between request starts (at most max_interval_s); speed_up_after answered requests halve it again.
COOLDOWN = {'first_s': 30, 'max_s': 300, 'max_in_row': 16, 'max_interval_s': 2.0, 'speed_up_after': 100, 'budget_min': 90}


class Pacer:
    def __init__(self, interval, cooldown=False, budget_s=0):
        self.interval, self.lock, self.next, self.blocked = interval, threading.Lock(), 0.0, False
        self.base, self.cooldown = interval, cooldown
        self.pause_until, self.in_row, self.ok_streak, self.stopped = 0.0, 0, 0, False
        self.refusals, self.pauses = 0, 0
        self.ends_at = time.time() + budget_s if budget_s else 0
        self.failed_in_row = 0  # Paylocity: companies in a row without a usable answer (paylocity_answer)

    def wait(self):
        if self.interval <= 0 and not self.cooldown:
            return
        with self.lock:
            now = time.time()
            start = max(now, self.next, self.pause_until)
            self.next = start + self.interval
        if start > now:
            time.sleep(start - now)

    def refused(self, retry_after=0):
        """HTTP 429 on a COOLDOWN_ATS platform: unless a pause is running, pause its queue and slow the pacing."""
        with self.lock:
            self.refusals += 1
            self.ok_streak = 0
            now = time.time()
            if self.pause_until > now or self.stopped:
                return
            self.in_row += 1
            if self.in_row > COOLDOWN['max_in_row']:
                self.stopped = True
                return
            pause = max(min(COOLDOWN['max_s'], COOLDOWN['first_s'] * 2 ** (self.in_row - 1)), retry_after)
            self.pause_until = now + pause
            self.interval = max(self.interval, min(COOLDOWN['max_interval_s'], max(self.interval * 2, 0.25)))
            self.pauses += 1
            pace = self.interval
        log(f'  rate-limited (HTTP 429): pause {pause:.0f} s, then {pace:g} s between requests')

    def answered(self):
        """A request of a COOLDOWN_ATS platform was answered (anything but 429 / 5xx)."""
        with self.lock:
            self.in_row = 0
            self.ok_streak += 1
            if self.ok_streak >= COOLDOWN['speed_up_after'] and self.interval > self.base:
                self.ok_streak = 0
                self.interval = max(self.base, self.interval / 2)

    def over(self):
        """No further board of this platform in this run: too many pauses in a row, or its time is up."""
        return self.stopped or bool(self.ends_at and time.time() >= self.ends_at)


def _answered(pacer, code):
    if pacer.cooldown and code != 429 and code < 500:
        pacer.answered()


def _refused(pacer, code, retry_after):
    """HTTP 429 on a COOLDOWN_ATS platform -> True: ask again, the next pacer.wait() sits out the pause (however often
    it takes: the board is not at fault); False: the platform's queue is over for this run. None: not our case."""
    if not (pacer.cooldown and code == 429):
        return None
    seconds = int(retry_after) if retry_after and retry_after.isdigit() else 0
    if seconds > 300:
        pacer.blocked = seconds  # long block, as in get(): stop calling this platform, main() records the ban
        return False
    pacer.refused(seconds)
    return not pacer.over()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # urllib then raises HTTPError with the 3xx status


_NO_REDIRECT = urllib.request.build_opener(_NoRedirect)


def open_no_redirect(req, timeout=None):
    """urlopen() that never follows a redirect (Paylocity: a company that is gone redirects to a "not found" page, and
    any other redirect may lead to a sign-in page)."""
    return _NO_REDIRECT.open(req, timeout=timeout)


def is_paylocity_url(url):
    """Any address of Paylocity (any host of paylocity.com)."""
    host = (urllib.parse.urlsplit(url).hostname or '').lower()
    return host == 'paylocity.com' or host.endswith('.paylocity.com')


PAYLOCITY_URL_RX = re.compile(r'^https://recruiting\.paylocity\.com/(?:robots\.txt|recruiting/jobs/All/'
                              r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')


def paylocity_guard(url, pacer):
    """True for a Paylocity address (then: no redirect followed, HTTP 403 / 429 never repeated). Raises when Paylocity is
    switched off, when the address is not robots.txt or a company's list, or when the platform already refused a
    request in this run: no request is made then."""
    if not is_paylocity_url(url):
        return False
    if not PAYLOCITY_ON:
        raise RuntimeError(f'paylocity is switched off (no --paylocity): {url} not asked')
    if not PAYLOCITY_URL_RX.match(url):
        raise RuntimeError(f'not a Paylocity address validation reads: {url}')
    if pacer.stopped:
        raise RuntimeError(f'paylocity queue has ended for this run: {url} not asked')
    return True


def get(url, pacer, retries=3, timeout=90, want_json=True, body=None, accept=None, no_redirect=False):
    """-> (status, body) ; status 0 on network failure after retries. body (dict) -> JSON POST.
    no_redirect: a 3xx answer is returned as (status, its Location header), the Location is never requested."""
    single = paylocity_guard(url, pacer)
    no_redirect = no_redirect or single
    delay = 2
    attempt = -1
    while attempt < retries:
        attempt += 1
        pacer.wait()
        headers = {'User-Agent': UA, 'Accept': accept or ('application/json' if want_json else 'text/html'), 'Accept-Language': 'en-US'}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(url, data=data, headers=headers, method='POST' if data else 'GET')
        try:
            with (open_no_redirect if no_redirect else urllib.request.urlopen)(req, timeout=timeout) as r:
                body = r.read()
                _answered(pacer, r.status)
                return r.status, (json.loads(body) if want_json else body.decode('utf-8', 'replace'))
        except urllib.error.HTTPError as e:
            ra = e.headers.get('Retry-After') if e.headers else None
            if no_redirect and 300 <= e.code < 400:
                return e.code, (e.headers.get('Location') if e.headers else None)
            if e.code == 429 and ra and ra.isdigit() and int(ra) > 300:
                pacer.blocked = int(ra)  # long block: stop calling this host (circuit breaker), remember it
                return 429, None
            if single and e.code in (403, 429):
                return e.code, None  # Paylocity refused: never asked again (check_paylocity ends the platform's queue)
            _answered(pacer, e.code)
            again = _refused(pacer, e.code, ra)
            if again is not None:
                if again:
                    attempt -= 1  # a pause, not a failed try
                    continue
                return 429, None
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(min(60, int(ra)) if ra and ra.isdigit() else delay)
                delay *= 2
                continue
            return e.code, None
        except (ValueError, json.JSONDecodeError):
            return -1, None
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, http.client.HTTPException):
            if attempt < retries:
                time.sleep(delay)
                delay *= 2
                continue
            return 0, None
    return 0, None


def workday_parts(token):
    """'<tenant>.<wdN>/<site>' -> (tenant, wd, site, host)"""
    tw, _, site = token.partition('/')
    tenant, _, wd = tw.partition('.')
    return tenant.lower(), wd.lower(), site, f'{tenant.lower()}.{wd.lower()}.myworkdayjobs.com'


TT_REGIONAL = re.compile(r'^[a-z0-9][a-z0-9-]*\.[a-z]{2}$')


def board_host(ats, token):
    """Host of a robots-checked board (same as boardHost() in actors/ats-jobs-feed/src/core/transform.js)."""
    t = token.lower()
    if ats == 'workday':
        return workday_parts(token)[3]
    if ats == 'personio':
        return f'{t}.jobs.personio.de'
    if ats == 'teamtailor':
        return f'{t}.teamtailor.com' if '.' not in t or TT_REGIONAL.match(t) else t
    if ats == 'jazzhr':
        return f'{t}.applytojob.com'
    if ats == 'pinpoint':
        return f'{t}.pinpointhq.com'
    if ats == 'oracle':
        return f'{t.split("/")[0]}.oraclecloud.com'
    if ats == 'paylocity':
        return PAYLOCITY_HOST  # one host for every company
    return None


def robots_paths(ats, token):
    """Paths robots.txt must allow before we read a board (robotsPathsFor() in transform.js)."""
    if ats == 'workday':
        tenant, _, site, _ = workday_parts(token)
        return [f'/wday/cxs/{tenant}/{site}/jobs', f'/wday/cxs/{tenant}/{site}/job/', f'/{site}/']
    if ats == 'personio':
        return ['/xml', '/job/']
    if ats == 'teamtailor':
        return ['/jobs.rss', '/jobs.rss?offset=100', '/jobs/']
    if ats == 'jazzhr':
        return ['/apply', '/apply/']
    if ats == 'pinpoint':
        return ['/postings.json', '/en/postings/', '/postings/']
    if ats == 'oracle':
        rest = '/hcmRestApi/resources/latest/recruitingCEJobRequisition'
        return [f'{rest}s', f'{rest}Details', '/hcmUI/CandidateExperience/']
    if ats == 'paylocity':
        return [f'/recruiting/jobs/All/{token.lower()}', '/Recruiting/Jobs/Details/']
    return []


def api_url(ats, token, region=None):
    if ats == 'paylocity':
        return f'https://{PAYLOCITY_HOST}/recruiting/jobs/All/{token.lower()}'
    if ats == 'jazzhr':
        return f'https://{board_host(ats, token)}/apply'
    if ats == 'pinpoint':
        return f'https://{board_host(ats, token)}/postings.json'
    if ats in ('personio', 'teamtailor'):
        return f'https://{board_host(ats, token)}/' + ('xml' if ats == 'personio' else 'jobs.rss')
    if ats == 'workday':
        tenant, _, site, host = workday_parts(token)
        return f'https://{host}/wday/cxs/{tenant}/{urllib.parse.quote(site, safe="")}/jobs'
    t = urllib.parse.quote(token, safe='')
    return {
        'greenhouse': f'https://boards-api.greenhouse.io/v1/boards/{t}/jobs',
        'lever': f'https://api{".eu" if region == "eu" else ""}.lever.co/v0/postings/{t}?mode=json',
        'ashby': f'https://api.ashbyhq.com/posting-api/job-board/{t}',
        'workable': f'https://apply.workable.com/api/v1/widget/accounts/{t}',
        'recruitee': f'https://{t}.recruitee.com/api/offers/',
    }[ats]


def page_url(ats, token, region=None):
    if ats == 'pinpoint':
        return f'https://{board_host(ats, token)}/'
    if ats == 'personio':
        return f'https://{board_host(ats, token)}/'
    if ats == 'workday':
        _, _, site, host = workday_parts(token)
        return f'https://{host}/{urllib.parse.quote(site, safe="")}'
    t = urllib.parse.quote(token, safe='')
    return {'lever': f'https://jobs{".eu" if region == "eu" else ""}.lever.co/{t}', 'ashby': f'https://jobs.ashbyhq.com/{t}'}.get(ats)


def workday_name(page):  # noqa: C901
    """Company name from a Workday site's og:title ("Careers at X", "X Careers"); None otherwise.
    Same rules as workdayNameFromPage() in actors/ats-jobs-feed/src/core/feed.js."""
    m = (re.search(r'<meta[^>]*property="og:title"[^>]*content="([^"]{1,200})"', page or '', re.I)
         or re.search(r'<meta[^>]*content="([^"]{1,200})"[^>]*property="og:title"', page or '', re.I))
    if not m:
        return None
    t = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip()
    n = (re.fullmatch(r'(?i)(?:careers?|jobs?|work|opportunities)\s+(?:at|with|@)\s+(.{2,80})', t)
         or re.fullmatch(r'(?i)(.{2,80}?)\s+(?:careers?|jobs?|career site|job opportunities)', t))
    name = re.sub(r'[!.]+$', '', n.group(1)).strip() if n else None
    name = re.sub(r'(?i)^(?:welcome to|join)\s+', '', name).strip() if name else None
    return None if not name or re.fullmatch(r'(?i)our|the|external|internal|search|find|all|global', name) else name


# ---------------------------------------------------------------- robots.txt (RFC 9309), Workday hosts
# Same semantics as actors/ats-jobs-feed/src/core/robots.js: our group or "*", longest match wins, a tie
# goes to Allow, 404/410 = no robots.txt (all allowed, R1), other 4xx / 5xx / unreachable / HTML = all disallowed.
def parse_robots(text):
    groups, cur, last_agent = [], None, False
    for raw in (text or '').splitlines():
        line = raw.split('#', 1)[0].strip()
        m = re.match(r'^([A-Za-z-]+)\s*:\s*(.*)$', line)
        if not m:
            continue
        key, value = m.group(1).lower(), m.group(2).strip()
        if key == 'user-agent':
            if not last_agent or cur is None:
                cur = {'agents': [], 'rules': []}
                groups.append(cur)
            cur['agents'].append(value.lower())
            last_agent = True
            continue
        last_agent = False
        if cur is None or key not in ('allow', 'disallow') or (key == 'disallow' and value == ''):
            continue
        cur['rules'].append((key == 'allow', value))
    return groups


def robots_rules(groups, agent=ROBOTS_AGENT):
    specific = [g for g in groups if any(a != '*' and a and agent.startswith(a) for a in g['agents'])]
    use = specific or [g for g in groups if '*' in g['agents']]
    return [r for g in use for r in g['rules']]


def _rule_rx(path):
    anchored = path.endswith('$')
    body = '.*'.join(re.escape(p) for p in (path[:-1] if anchored else path).split('*'))
    return re.compile('^' + body + ('$' if anchored else ''))


def robots_allowed(rules, path):
    best = None
    for allow, rule in rules:
        if not rule or not _rule_rx(rule).match(path):
            continue
        n = len(rule.replace('*', ''))
        if best is None or n > best[0] or (n == best[0] and allow and not best[1]):
            best = (n, allow)
    return True if best is None else best[1]


def robots_transient(status):
    """robots.txt answers that mean "try later" (isTransientRobots() in core/feed.js): HTTP 429, 5xx, unreachable."""
    return status is None or status <= 0 or status == 429 or status >= 500


KEEP_PREV_DAYS = 14  # a board that answered 200 with jobs keeps that result through transient failures for this long


def robots_verdict(status, text, content_type, paths):
    """-> (allowed, reason) for the paths we read on one host (robotsVerdict() in core/robots.js).
    RFC 9309 for a missing file (owner decision R1, 2026-10-23): 404/410 = no robots.txt = no restrictions.
    Everything else stays strict: other 4xx, unreachable / 5xx, a non-text/plain answer and an HTML body all mean
    "disallow everything"."""
    if status == 0 or status < 0 or status >= 500:
        return False, 'robots.txt unreachable'
    if status in (404, 410):
        return True, f'no robots.txt (HTTP {status}): no restrictions (RFC 9309)'
    if status >= 400:
        return False, f'robots.txt HTTP {status}'
    if content_type is not None and not re.match(r'\s*text/plain\b', content_type, re.I):
        return False, f'robots.txt answered as {content_type or "no content type"}, not text/plain'
    if re.match(r'\s*<', text or ''):
        return False, 'robots.txt answered with an HTML page'  # not a robots file: assume not allowed
    rules = robots_rules(parse_robots(text))
    lower = [(a, r.lower()) for a, r in rules]
    for path in paths:
        if not robots_allowed(rules, path) or not robots_allowed(lower, path.lower()):
            return False, f'robots.txt disallows {path}'
    return True, 'robots.txt allows'


def workday_robots_verdict(status, text, token, content_type=None):
    """-> (allowed, reason) for a Workday site's CXS list/detail paths and its own pages."""
    return robots_verdict(status, text, content_type, robots_paths('workday', token))


def workday_tenant_name(token):
    """Last-resort company name from the tenant: 'ibm' -> 'IBM', 'capitalone' -> 'Capitalone'
    (same as workdayTenantName() in actors/ats-jobs-feed/src/core/transform.js)."""
    t = workday_parts(token)[0]
    return t.upper() if len(t) <= 3 else t[:1].upper() + t[1:]


ROBOTS = {}  # host -> (status, text, content_type)
ROBOTS_LOCK = threading.Lock()


def get_robots(url, pacer, retries=1, timeout=30):
    """GET robots.txt with Accept: text/plain -> (status, text, content_type); status 0 when unreachable.
    Paylocity: no redirect followed (a 3xx is returned as its status = not allowed), HTTP 403 / 429 never repeated."""
    single = paylocity_guard(url, pacer)
    delay = 2
    attempt = -1
    while attempt < retries:
        attempt += 1
        pacer.wait()
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'text/plain'})
        try:
            with (open_no_redirect if single else urllib.request.urlopen)(req, timeout=timeout) as r:
                _answered(pacer, r.status)
                return r.status, r.read(512 * 1024).decode('utf-8', 'replace'), r.headers.get('Content-Type') or ''
        except urllib.error.HTTPError as e:
            if single and (e.code in (403, 429) or 300 <= e.code < 400):
                return e.code, '', (e.headers.get('Content-Type') if e.headers else '') or ''
            _answered(pacer, e.code)
            again = _refused(pacer, e.code, e.headers.get('Retry-After') if e.headers else None)
            if again:
                attempt -= 1  # a pause, not a failed try
                continue
            if again is not None:
                return 429, '', (e.headers.get('Content-Type') if e.headers else '') or ''
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(delay)
                delay *= 2
                continue
            return e.code, '', (e.headers.get('Content-Type') if e.headers else '') or ''
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, http.client.HTTPException):
            if attempt < retries:
                time.sleep(delay)
                delay *= 2
                continue
            return 0, '', None
    return 0, '', None


def host_robots(host, pacer):
    with ROBOTS_LOCK:
        if host in ROBOTS:
            return ROBOTS[host]
    # Accept text/plain: asked for text/html, Workday hosts answer /robots.txt with their HTML app page.
    res = get_robots(f'https://{host}/robots.txt', pacer)
    with ROBOTS_LOCK:
        ROBOTS[host] = res
    return ROBOTS[host]


def personio_name(page):
    """Company name from a Personio career page <title> (personioNameFromPage() in core/feed.js)."""
    m = re.search(r'<title[^>]*>([^<]{1,200})</title>', page or '', re.I)
    if not m:
        return None
    t = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip()
    n = re.fullmatch(r'(?i)(?:jobs?|stellenangebote|stellen|karriere|careers?|offres d[\'’]emploi|emplois?|vacatures|'
                     r'ofertas de (?:empleo|trabajo)|empleos?|posizioni aperte|lavora con noi|vagas|lediga jobb|ledige stillinger|'
                     r'työpaikat)\s+(?:bei|at|chez|bij|en|in|presso|da|na|hos|à|@|von)\s+(.{2,100})', t)
    name = re.sub(r'\s+', ' ', n.group(1)).strip() if n else None
    return None if not name or re.fullmatch(r'(?i)personio|uns|us|our company', name) else name


def feed_count_and_name(ats, body):
    """Personio /xml or Teamtailor /jobs.rss body -> (open jobs, company name) ; (None, None) if not that feed."""
    if not isinstance(body, str):
        return None, None
    if ats == 'personio':
        if not re.search(r'<workzag-jobs[\s>/]', body):
            return None, None
        return len(re.findall(r'<position>', body)), None
    if not re.search(r'<rss[\s>]', body) or not re.search(r'<channel>', body):
        return None, None
    m = re.search(r'<channel>\s*<title>([^<]{1,200})</title>', body)
    name = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip() if m else None
    return len(re.findall(r'<item>', body)), name or None


JAZZ_JOB_RX = re.compile(r"list-group-item-heading[^>]*>\s*<a\s+[^>]*href=[\"'][^\"']*/apply/([A-Za-z0-9]{6,80})/")


def jazzhr_count_and_name(body):
    """JazzHR career page HTML -> (open jobs, company name); (None, None) if it is not a JazzHR career page.
    Same rules as jazzhrListEntries() / jazzhrNameFromPage() in actors/ats-jobs-feed/src/core/transform.js."""
    if not isinstance(body, str) or not re.search(r'(?i)applytojob|jazzhr|resumator', body):
        return None, None
    n = len(set(JAZZ_JOB_RX.findall(body)))
    m = re.search(r'<title[^>]*>([^<]{1,250})</title>', body, re.I)
    t = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip() if m else ''
    nm = re.fullmatch(r'(?i)(.{1,200}?)\s+-\s+Career Page', t)
    name = nm.group(1).strip() if nm else None
    return n, (None if not name or re.fullmatch(r'(?i)jazzhr|career page', name) else name)


PAYLOCITY_ID_RX = re.compile(r'^[1-9]\d{0,14}$')


def paylocity_count_and_name(body):
    """A Paylocity company's list page -> (open jobs, company name); (None, None) if it is not such a page. Same rules
    as paylocityPageData() / paylocity() / paylocityName() in actors/ats-jobs-feed/src/core/transform.js: the jobs are
    the JSON object of the page's "window.pageData = {...}" script; postings for the company's own staff (IsInternal)
    and entries without a job number or title are not counted. No field naming a person is read."""
    if not isinstance(body, str):
        return None, None
    m = re.search(r'window\.pageData\s*=\s*(?=\{)', body)
    if not m:
        return None, None
    try:
        data, _ = json.JSONDecoder().raw_decode(body, m.end())
    except ValueError:
        return None, None
    if not isinstance(data, dict) or not isinstance(data.get('Jobs'), list):
        return None, None
    n = 0
    for j in data['Jobs']:
        if (isinstance(j, dict) and j.get('IsInternal') is not True and not isinstance(j.get('JobId'), bool)
                and PAYLOCITY_ID_RX.match(str(j.get('JobId') if j.get('JobId') is not None else ''))
                and isinstance(j.get('JobTitle'), str) and j['JobTitle'].strip()):
            n += 1
    name = data.get('ModuleTitle')
    name = re.sub(r'\s+', ' ', name).strip() if isinstance(name, str) else ''
    if not name:
        t = re.search(r'<title>\s*([^<]{1,200}?)\s+-\s+Job Opportunities\s*</title>', body, re.I)
        name = re.sub(r'\s+', ' ', html.unescape(t.group(1))).strip() if t else ''
    return n, (name or None)


def paylocity_answer(pacer, status, usable):
    """Paylocity is one host: a refusal (HTTP 403 / 429) ends its queue for this run at once, and so do
    PAYLOCITY_STOP_AFTER_FAILURES companies in a row without a usable answer."""
    refused = status in (403, 429)
    with pacer.lock:
        pacer.failed_in_row = 0 if usable else pacer.failed_in_row + 1
        stop = (refused or pacer.failed_in_row >= PAYLOCITY_STOP_AFTER_FAILURES) and not pacer.stopped
        if stop:
            pacer.stopped = True
        n = pacer.failed_in_row
    if stop:
        log(f'paylocity: HTTP {status}: refused, not asked again; no further Paylocity request in this run' if refused
            else f'paylocity: {n} companies in a row without a usable answer: no further Paylocity request in this run')


def check_paylocity(rec, pacer):
    """One company, after robots.txt of the host allowed it: its list page. No redirect followed, nothing repeated
    after a refusal."""
    status, body = get(api_url('paylocity', rec['token']), pacer, retries=1, timeout=60, want_json=False, accept='text/html, */*;q=0.1')
    rec['status'] = status
    if isinstance(status, int) and 300 <= status < 400:
        if re.search(r'(?i)/jobnotfound(?:[/?#]|$)', body or ''):
            # The host's answer for a company that does not exist (any more). Definitive; the page is never asked for.
            rec.update({'status': 404, 'reason': f'no such company (HTTP {status} to the "job not found" page, not followed)'})
            paylocity_answer(pacer, 404, True)
            return rec
        rec.update({'status': 'not_feed', 'reason': f'list redirects (HTTP {status}), not followed'})
        paylocity_answer(pacer, status, False)
        return rec
    if status != 200:
        paylocity_answer(pacer, status, False)
        return rec
    n, name = paylocity_count_and_name(body)
    if n is None:
        rec['status'] = 'not_feed'  # answered, but not a company's list page
        paylocity_answer(pacer, status, False)
        return rec
    paylocity_answer(pacer, status, True)
    rec['jobs'] = n
    rec['name'] = name or rec['token']
    rec['name_src'] = 'page' if name else 'token'
    return rec


def pinpoint_name(page):
    """Pinpoint career page -> company name from og:title "Careers at X" or <title> "Jobs at X | ..."
    (pinpointNameFromPage() in core/feed.js)."""
    og = re.search(r'<meta[^>]*property="og:title"[^>]*content="([^"]{1,200})"', page or '', re.I)
    ti = re.search(r'<title[^>]*>([^<]{1,250})</title>', page or '', re.I)
    for m in (og, ti):
        if not m:
            continue
        t = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip()
        n = re.fullmatch(r'(?i)(?:careers?|jobs?|work)\s+(?:at|with)\s+(.{2,120}?)(?:\s+[|–-]\s+.*)?', t)
        if n and n.group(1).strip().lower() != 'pinpoint':
            return n.group(1).strip()
    return None


# Oracle Recruiting Cloud: oracleCompanyName() / oracleSiteFromPage() in core/feed.js, same rules.
_OR_WORDS = (r'(?:external |internal |global |official |corporate )?(?:(?:careers?|jobs?|(?:e-)?recruit(?:ing|ment)|talent acquisition|candidate|employment)'
             r'(?: (?:site|page|portal|website|web site|center|centre|section|search|listings?|openings|opportunities|experience|external|system|team|careers?|jobs?))*'
             r'|(?:external|volunteer) site|external)')
_OR_RULES = [
    (re.compile(r'^(?:welcome to|(?:careers?|jobs?) (?:at|with|@)|work(?:ing)? (?:at|for|with)|join)\s+', re.I), ''),
    (re.compile(rf'^(?:{_OR_WORDS})\s*[|:@\-–—]\s*(?=\S)', re.I), ''),
    (re.compile(r'^candidate experience site\s+', re.I), ''),
    (re.compile(r'(\S)[\s\-–—:|_]+(?:official |external )?(?:careers?|candidate experience|recruitment)(?: external)? sites?\b.*$', re.I), r'\1'),
    (re.compile(rf'(\S)[\s\-–—:|,]+{_OR_WORDS}$', re.I), r'\1'),
    (re.compile(r'(\S)[\s\-–—:|]+(?:NEW|ORC|human resources(?: team)?|minimal(?: template)?)$'), r'\1'),
]
_OR_NONE = re.compile(
    rf'^(?:(?:the |our |my )?{_OR_WORDS}|oracle recruiting(?: cloud)?|default|site|home(?: page)?|cx(?:_\d+)?|(?:current|our) (?:opportunities|vacancies)|search jobs|find jobs'
    r'|new applicants|all(?: community)?|global|generic|join|early|americas|asia|apac/emea|mexico|campus|lateral|corporate|enterprise wide|human resources(?: team)?|my ?hr|partners?|providers|service center|schools?'
    r'|(?:student|intern|volunteer|graduate|professional|experienced professional)s?|internships?|student casual|staff and faculty|(?:substitute|classroom|special education)? ?teaching(?: and support)?|school support|skilled craft|office administration'
    r'|social worker|psychologist|paraprofessional|occupational therapist|speech language pathologist)$', re.I)


def oracle_company_name(site_name):
    t = re.sub(r'\s+', ' ', html.unescape(site_name or '')).strip()
    for _ in range(3):
        if not t or _OR_NONE.match(t):
            break
        before = t
        for rx, to in _OR_RULES:
            if not _OR_NONE.match(t):
                t = rx.sub(to, t, count=1)
        t = re.sub(r'[!.\s|:,\-–—]+$', '', t).strip()
        if t == before:
            break
    return None if len(t) < 2 or _OR_NONE.match(t) else t


def oracle_site(page):
    """Career-site page -> (site number, company name or None, internal?) ; (None, None, False) when the pod has no such site."""
    m = re.search(r'\bdata-sitenumber="(CX(?:_\d+)?)"', page or '', re.I)
    if not m:
        return None, None, False
    raw = re.search(r'<meta[^>]*property="og:site_name"[^>]*content="([^"]{1,200})"', page, re.I) or re.search(r'<title[^>]*>([^<]{1,200})</title>', page, re.I)
    raw = raw.group(1) if raw else ''
    return m.group(1), oracle_company_name(raw), bool(re.search(r'\binternal\b', raw, re.I))


def oracle_sibling_names(recs):
    """A site whose title names no company ("Students", "Career Site - Mexico") takes the name of the customer's first site that
    does (a pod is one customer), instead of the pod's code. Changes the records in place."""
    pods = {}
    for r in recs:
        if r['ats'] == 'oracle' and r.get('status') == 200:
            pods.setdefault(r['token'].split('/')[0], []).append(r)
    for sites in pods.values():
        named = [r for r in sites if r.get('name_src') == 'page']
        if named:
            first = min(named, key=lambda r: int((re.search(r'_(\d+)$', r['token']) or [0, 0])[1]))
            for r in sites:
                if r.get('name_src') == 'token':
                    r['name'] = first['name']


def check_oracle(rec, pacer):
    """robots.txt already allowed the pod. The site's page gives its real number (a URL name or a site that no longer exists
    answers with the pod's default site, and so would the job list: never ask for a number the page did not confirm)."""
    pod, _, site = rec['token'].partition('/')
    status, page = get(f'https://{pod}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/{urllib.parse.quote(site, safe="")}', pacer,
                       retries=2, timeout=60, want_json=False)
    rec['status'] = status
    if status != 200:
        return rec
    number, name, internal = oracle_site(page)
    if number is None or internal:
        rec['status'] = 'internal' if internal else 'no_site'
        return rec
    if number.lower() == site.lower():
        rec['token'] = f'{pod}/{number}'
    else:
        rec.update({'status': 'alias', 'alias_of': f'{pod}/{number}'})
        return rec
    # One job is enough for the total. Only the counters and job ids are asked for.
    status, body = get(f'https://{pod}.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true'
                       '&expand=requisitionList.secondaryLocations&fields=TotalJobsCount;requisitionList:Id'
                       f'&finder=findReqs;siteNumber={number},limit=1,offset=0,sortBy=POSTING_DATES_DESC', pacer, retries=2, timeout=60)
    rec['status'] = status
    if status != 200:
        return rec
    item = ((body.get('items') if isinstance(body, dict) else None) or [None])[0]
    if not isinstance(item, dict) or not isinstance(item.get('requisitionList'), list):
        rec['status'] = 'not_feed'
        return rec
    rec['jobs'] = int(item.get('TotalJobsCount') or 0)
    rec['name'] = name or pod.split('.')[0]
    rec['name_src'] = 'page' if name else 'token'
    return rec


def title_name(ats, page):
    m = re.search(r'<title[^>]*>([^<]{1,200})</title>', page or '', re.I)
    if not m:
        return None
    t = re.sub(r'\s+', ' ', html.unescape(m.group(1))).strip()
    if ats == 'ashby':
        t = re.sub(r'\s+(jobs|careers)$', '', t, flags=re.I)
    return None if re.fullmatch(r'(?i)jobs|careers|ashby|lever|job board|404|not found|', t) else t


def count_and_name(ats, body):
    if ats == 'workday':
        if not isinstance(body, dict) or not isinstance(body.get('jobPostings'), list):
            return None, None
        return (int(body.get('total') or 0) or len(body['jobPostings'])), None
    if ats == 'greenhouse':
        jobs = body.get('jobs') if isinstance(body, dict) else None
        name = next((j.get('company_name') for j in jobs or [] if j.get('company_name')), None)
    elif ats == 'lever':
        jobs, name = (body if isinstance(body, list) else None), None
    elif ats == 'ashby':
        jobs = [j for j in (body.get('jobs') or []) if j.get('isListed', True)] if isinstance(body, dict) else None
        name = None
    elif ats == 'workable':
        jobs = body.get('jobs') if isinstance(body, dict) else None
        name = (body.get('name') or '').strip() or None if isinstance(body, dict) else None
    else:
        jobs = body.get('offers') if isinstance(body, dict) else None
        name = next((o.get('company_name') for o in jobs or [] if o.get('company_name')), None)
    return (len(jobs) if isinstance(jobs, list) else None), name


def check(ats, token, region, pacers, prev=None):
    rec = {'ats': ats, 'token': token, 'checked': time.strftime('%Y-%m-%d', time.gmtime()), 'ts': time.time()}
    if ats in ROBOTS_CHECKED:
        # Before any other call to the board's host: its robots.txt must allow the paths we read.
        r_status, r_text, r_type = host_robots(board_host(ats, token), pacers[ats])
        allowed, reason = robots_verdict(r_status, r_text, r_type, robots_paths(ats, token))
        if ats == 'paylocity' and r_status in (403, 429):
            # The one host refused its robots.txt: nothing is read (R1) and nothing is recorded against the company.
            paylocity_answer(pacers[ats], r_status, False)
            rec.update({'status': r_status, 'reason': reason})
            return rec
        if not allowed:
            if robots_transient(r_status):
                # 429 / 5xx / unreachable: "try later", not "keep out". Still never called (R1), but not a refusal.
                rec.update({'status': r_status if r_status and r_status > 0 else -1, 'reason': reason})
                return rec
            rec.update({'status': 'robots', 'reason': reason})
            return rec
    if ats == 'oracle':
        return check_oracle(rec, pacers[ats])
    if ats == 'paylocity':
        return check_paylocity(rec, pacers[ats])
    if ats in ('jazzhr', 'pinpoint'):
        if ats == 'jazzhr':
            status, body = get(api_url(ats, token), pacers[ats], retries=2, timeout=90, want_json=False, accept='text/html')
            rec['status'] = status
            if status != 200:
                return rec
            n, name = jazzhr_count_and_name(body)
        else:
            status, body = get(api_url(ats, token), pacers[ats], retries=2, timeout=90)
            rec['status'] = status
            if status != 200:
                return rec
            data = body.get('data') if isinstance(body, dict) else None
            n = len(data) if isinstance(data, list) else None
            name = None
            if n:
                name = (prev or {}).get('name') if (prev or {}).get('name_src') == 'page' else None
                if not name:
                    st, page = get(page_url(ats, token), pacers[ats], retries=1, timeout=60, want_json=False)
                    name = pinpoint_name(page) if st == 200 else None
                rec['name_src'] = 'page' if name else 'token'
        if n is None:
            rec['status'] = 'not_feed'  # answered, but not a JazzHR career page / Pinpoint postings feed (definitive)
            return rec
        rec['jobs'] = n
        rec['name'] = name or token
        return rec
    if ats in ('personio', 'teamtailor'):
        accept = 'application/xml, text/xml;q=0.9, */*;q=0.1' if ats == 'personio' else 'application/rss+xml, application/xml;q=0.9, */*;q=0.1'
        status, body = get(api_url(ats, token), pacers[ats], retries=2, timeout=90, want_json=False, accept=accept)
        rec['status'] = status
        if status != 200:
            return rec
        n, name = feed_count_and_name(ats, body)
        if n is None:
            rec['status'] = 'not_feed'  # answered, but not a Personio / Teamtailor feed (definitive)
            return rec
        if ats == 'teamtailor' and n >= 100:
            # /jobs.rss lists 100 items per page; ?offset=100, 200... the next ones (counted up to 2,000 jobs).
            for off in range(100, 2000, 100):
                st, more = get(f'{api_url(ats, token)}?offset={off}', pacers[ats], retries=2, timeout=90, want_json=False, accept=accept)
                m, _ = feed_count_and_name(ats, more) if st == 200 else (None, None)
                if not m:
                    break
                n += m
                if m < 100:
                    break
        rec['jobs'] = n
        if n and ats == 'personio':
            name = (prev or {}).get('name') if (prev or {}).get('name_src') == 'page' else None
            if not name:
                st, page = get(page_url(ats, token), pacers['personio'], retries=1, timeout=60, want_json=False)
                name = personio_name(page) if st == 200 else None
            rec['name_src'] = 'page' if name else 'token'
        rec['name'] = name or token
        return rec
    if ats == 'workday':
        status, body = get(api_url(ats, token), pacers[ats], retries=2, timeout=45,
                           body={'appliedFacets': {}, 'limit': 20, 'offset': 0, 'searchText': ''})
    else:
        status, body = get(api_url(ats, token, region), pacers[ats], timeout=120 if ats == 'lever' else 60)
    rec['status'] = status
    if region:
        rec['region'] = region
    if status != 200:
        return rec
    n, name = count_and_name(ats, body)
    rec['jobs'] = n
    if n and ats == 'workday':
        name = (prev or {}).get('name') if (prev or {}).get('name_src') == 'page' else None
        if not name:
            st, page = get(page_url(ats, token), pacers['workday'], retries=1, timeout=30, want_json=False)
            name = workday_name(page) if st == 200 else None
            rec['name_src'] = 'page' if name else 'tenant'
        else:
            rec['name_src'] = 'page'
        rec['name'] = name or workday_tenant_name(token)
        return rec
    if n and not name and ats in ('lever', 'ashby'):
        st, page = get(page_url(ats, token, region), pacers[f'{ats}_page'], retries=1, timeout=30, want_json=False)
        name = title_name(ats, page) if st == 200 else None
    rec['name'] = name or token
    return rec


def oldest_first(items, done, ats):
    """[(token, region)] with the longest-unchecked board first and never-checked candidates last. A board kept through
    a rate limit keeps its old time stamp, so it comes before the boards that are merely due; with the alphabetical
    order the end of the list was the part that never got its turn."""
    def age(item):
        prev = done.get((ats, item[0].lower(), item[1]))
        return (1, 0) if prev is None else (0, prev.get('ts', 0))
    return sorted(items, key=age)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ats', default='')
    ap.add_argument('--limit', type=int, default=0, help='max boards per ATS (0 = all)')
    ap.add_argument('--max-age-hours', type=float, default=20, help='skip boards checked more recently than this')
    ap.add_argument('--tokens', default='', help='only these board tokens (comma list), e.g. to re-check a few boards')
    ap.add_argument('--cooldown-budget-min', type=float, default=COOLDOWN['budget_min'],
                    help='platforms with rate-limit cooldowns (Personio): start no further board this many minutes '
                         'after the sweep began; the rest stay as they are and come first in the next run')
    ap.add_argument('--budget-min', type=float, default=0,
                    help='whole sweep: start no further board of any platform this many minutes after the sweep began '
                         '(0 = no limit). The boards not reached keep their last result and come first in the next '
                         'run, so one slow night cannot run into the workflow step timeout and cost the nightly index.')
    ap.add_argument('--max-new', type=int, default=0,
                    help='per ATS, check at most N never-checked candidates this run (0 = all); the rest wait for '
                         'the next run. Lets the nightly workflow work through workday_candidates.json incrementally.')
    ap.add_argument('--paylocity-max-new', type=int, default=0,
                    help='Paylocity only: check at most N never-checked companies this run (0 = --max-new applies). '
                         'Keeps the nightly number of requests to the one Paylocity host small while the list is new.')
    ap.add_argument('--paylocity', action='store_true',
                    help='also check Paylocity Recruiting companies (paylocity_candidates.json and the Paylocity boards in '
                         'boards.json). Without this flag no Paylocity host is contacted, even with --ats paylocity or --tokens.')
    args = ap.parse_args()
    global PAYLOCITY_ON
    PAYLOCITY_ON = bool(args.paylocity)
    gated_off = {ats for ats, flag in GATED.items() if not getattr(args, flag)}
    gated = {}
    only = {a for a in args.ats.split(',') if a}
    os.makedirs(os.path.dirname(CHECKPOINT), exist_ok=True)

    todo = {}
    cands = {}
    if os.path.exists(CANDIDATES):  # absent in CI: then only the known boards in boards.json are re-checked
        with open(CANDIDATES) as f:
            cands = json.load(f)
    sources = [cands]
    for path in COMMITTED_CANDIDATES:  # committed, so CI sees them too
        if os.path.exists(path):
            with open(path) as f:
                sources.append(json.load(f))
    for src in sources:
        for key, tokens in src.items():
            if key.startswith('_'):
                continue  # _comment
            ats, _, region = key.partition(':')
            for t in tokens:
                todo.setdefault((ats, t.lower(), region or None), t)
    known = {}
    if os.path.exists(BOARDS):
        with open(BOARDS) as f:
            for b in json.load(f):
                todo.setdefault((b['ats'], b['token'].lower(), b.get('region')), b['token'])
                known[(b['ats'], b['token'].lower(), b.get('region'))] = b

    done = {}
    if os.path.exists(CHECKPOINT):
        with open(CHECKPOINT) as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                done[(r['ats'], r['token'].lower(), r.get('region'))] = r
    fresh = time.time() - args.max_age_hours * 3600
    bans = load_bans()
    for ats, until in bans.items():
        log(f'{ats}: skipped, rate-limit ban until {time.strftime("%Y-%m-%d %H:%M", time.gmtime(until))} UTC')
    per_ats = {}
    new_count = {}

    def max_new(ats):  # never-checked candidates of this platform per run (0 = all)
        return args.paylocity_max_new if ats == 'paylocity' and args.paylocity_max_new > 0 else args.max_new
    for (ats, low, region), tok in sorted(todo.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] or "")):
        if ats in gated_off:
            gated[ats] = gated.get(ats, 0) + 1
            continue  # switched off: never checked, whatever --ats or --tokens say
        if (only and ats not in only) or ats in bans:
            continue
        if args.tokens and low not in {t.lower() for t in args.tokens.split(',')}:
            continue
        prev = done.get((ats, low, region))
        # Definitive answers (200 / 404 / 410 / robots-disallowed; Workday also 403 "permission denied" = site not
        # public, 422 = wrong data center) are reused while fresh; transient failures are retried.
        # Oracle: 'alias' (a URL name of another site, which is checked under its number), 'no_site', 'internal' hardly ever
        # change: looked at again after 30 days.
        if prev and prev.get('status') in ('alias', 'no_site', 'internal') and prev.get('ts', 0) >= time.time() - 30 * 86400:
            continue
        final = (200, 404, 410, 'robots', 'not_feed') + ((403, 422) if ats == 'workday' else ())
        # Refusals only because robots.txt was missing (HTTP 404/410) predate R1 (2026-10-23: a missing file = no
        # restrictions): re-check them now instead of waiting for them to age out.
        # Refusals recorded for a rate-limited / failing robots.txt (429, 5xx, unreachable; before 2026-11-18 these
        # counted as "robots") are transient: re-check them now as well.
        stale_robots = prev and prev.get('status') == 'robots' and re.match(
            r'robots\.txt (HTTP (404|410|429|5\d\d)\b|unreachable)', prev.get('reason') or '')
        if prev and prev.get('ts', 0) >= fresh and prev.get('status') in final and not stale_robots:
            continue
        if prev is None and max_new(ats):
            new_count[ats] = new_count.get(ats, 0) + 1
            if new_count[ats] > max_new(ats):
                continue
        per_ats.setdefault(ats, []).append((tok, region))
    if gated:
        log('switched off, not checked (no request to their hosts):', {a: f'{n} candidates and boards, needs --{GATED[a]}' for a, n in gated.items()})
    deferred = {a: n - max_new(a) for a, n in new_count.items() if n > max_new(a)}
    if deferred:
        log('never-checked candidates left for later runs (--max-new, --paylocity-max-new):', deferred)
    # With a time limit on the sweep every platform reads its longest-unchecked boards first: what one night leaves
    # behind is first the next night, whatever its place in the alphabet.
    for ats in (per_ats if args.budget_min else COOLDOWN_ATS):
        if ats in per_ats:
            per_ats[ats] = oldest_first(per_ats[ats], done, ats)
    if args.limit:
        per_ats = {a: v[:args.limit] for a, v in per_ats.items()}
    log('to check:', {a: len(v) for a, v in per_ats.items()}, '| already fresh:', len(done))

    pacers = {}
    for ats, (_, interval) in POLICY.items():
        pacers[ats] = Pacer(interval, cooldown=ats in COOLDOWN_ATS, budget_s=args.cooldown_budget_min * 60 if ats in COOLDOWN_ATS else 0)
        pacers[f'{ats}_page'] = Pacer(max(interval, 0.25))
    lock = threading.Lock()
    t0 = time.time()
    sweep_ends_at = t0 + args.budget_min * 60 if args.budget_min else 0
    counter = {'n': 0, 'ok': 0}
    left_budget = {}
    with open(CHECKPOINT, 'a') as ck:
        def run(ats, tok, region):
            if ats in gated_off:
                return  # switched off (GATED): second lock behind the selection above
            if pacers[ats].blocked:
                return  # host asked us to back off for a long time; leave the rest for the next run
            if sweep_ends_at and time.time() >= sweep_ends_at:
                with lock:
                    left_budget[ats] = left_budget.get(ats, 0) + 1
                return  # the sweep's time is up (--budget-min): untouched, first in the next run
            if pacers[ats].over():
                with lock:
                    counter[f'left_{ats}'] = counter.get(f'left_{ats}', 0) + 1
                return  # too many pauses in a row or the platform's time is up: untouched, first in the next run
            prev = done.get((ats, tok.lower(), region))
            if ats == 'oracle' and prev and prev.get('ts', 0) >= t0:
                return  # already checked in this run, as the site behind another candidate's URL name
            try:
                rec = check(ats, tok, region, pacers, prev)
            except Exception as e:  # noqa: BLE001 - one bad board never stops the sweep
                rec = {'ats': ats, 'token': tok, 'status': -2, 'error': str(e)[:200], 'ts': time.time()}
            st = rec.get('status')
            if ats == 'paylocity' and (st in (403, 429) or (st == -2 and pacers[ats].stopped)):
                with lock:  # the platform refused us (or its queue ended while this company waited): untouched
                    counter[f'left_{ats}'] = counter.get(f'left_{ats}', 0) + 1
                return
            if ats == 'paylocity' and st == 'not_feed' and prev and prev.get('status') == 200 and prev.get('jobs') and prev.get('ts', 0) >= time.time() - KEEP_PREV_DAYS * 86400:
                with lock:  # tonight's answer was not a list page (a block or maintenance page): keep the last good result
                    counter['kept'] = counter.get('kept', 0) + 1
                return
            if st == 429 and pacers[ats].cooldown and (pacers[ats].over() or pacers[ats].blocked):
                with lock:  # the platform's queue ended while this board was waiting: untouched, like the rest
                    counter[f'left_{ats}'] = counter.get(f'left_{ats}', 0) + 1
                return
            if (isinstance(st, int) and robots_transient(st) and prev and prev.get('status') == 200 and prev.get('jobs')
                    and prev.get('ts', 0) >= time.time() - KEEP_PREV_DAYS * 86400):
                # Rate limit / outage tonight: keep the last good result (the build checks robots.txt again before reading).
                with lock:
                    counter['kept'] = counter.get('kept', 0) + 1
                return
            with lock:
                ck.write(json.dumps(rec) + '\n')
                ck.flush()
                done[(ats, tok.lower(), region)] = rec
                resolved = rec.get('alias_of')
                resolved = resolved if resolved and (ats, resolved.lower(), region) not in done else None
                counter['n'] += 1
                counter['ok'] += 1 if rec.get('jobs') else 0
                if counter['n'] % 250 == 0:
                    log(f"  {counter['n']} checked, {counter['ok']} with jobs, {time.time() - t0:.0f}s")
            if resolved:
                run(ats, resolved, region)  # same pod, same worker: still one request at a time per host

        def run_host(ats, items):
            for tok, region in items:  # one site at a time per Workday host / Oracle pod
                run(ats, tok, region)

        pools = []
        for ats, items in per_ats.items():
            pool = ThreadPoolExecutor(max_workers=POLICY[ats][0])
            if ats in ('workday', 'oracle'):
                by_host = {}
                for tok, region in items:
                    by_host.setdefault(board_host(ats, tok), []).append((tok, region))
                for host_items in by_host.values():
                    pool.submit(run_host, ats, host_items)
            else:
                for tok, region in items:
                    pool.submit(run, ats, tok, region)
            pools.append(pool)
        for pool in pools:
            pool.shutdown(wait=True)
    if left_budget:
        log(f'time limit of the sweep reached ({args.budget_min:g} min): boards left for the next run:', left_budget)
    for ats in per_ats:
        if pacers[ats].blocked:
            save_ban(ats, pacers[ats].blocked)
            log(f'{ats}: rate-limited (Retry-After {pacers[ats].blocked}s); ban recorded in state/bans.json, rest left for later')
        if ats == 'paylocity' and counter.get('left_paylocity'):
            log(f"paylocity: {counter['left_paylocity']} companies left untouched for the next run")
        if pacers[ats].refusals:
            log(f"{ats}: {pacers[ats].refusals} rate-limited answers (HTTP 429), {pacers[ats].pauses} pauses, "
                f"{counter.get(f'left_{ats}', 0)} boards left for the next run")

    oracle_sibling_names(done.values())
    boards = []
    for (ats, low, region), r in done.items():
        if r.get('status') == 200 and r.get('jobs'):
            b = {'ats': ats, 'token': r['token'], 'name': r.get('name') or r['token'], 'jobs': r['jobs'], 'checked': r['checked']}
            if region:
                b['region'] = region
            boards.append(b)
    # Known boards with no check result here (another --ats, a banned ATS, no checkpoint) stay as they were.
    boards += [b for k, b in known.items() if k not in done]
    boards.sort(key=lambda b: (b['ats'], b.get('region') or '', b['token'].lower()))
    with open(BOARDS, 'w') as f:
        f.write('[\n' + ',\n'.join(json.dumps(b, ensure_ascii=False, separators=(',', ':')) for b in boards) + '\n]\n')
    summary = {}
    for b in boards:
        s = summary.setdefault(b['ats'], {'boards': 0, 'jobs': 0})
        s['boards'] += 1
        s['jobs'] += b['jobs']
    log('boards.json:', len(boards), 'boards', summary, f'({time.time() - t0:.0f}s)')
    if counter.get('kept'):
        log(f"kept the last good result of {counter['kept']} boards through a transient failure (429 / 5xx / unreachable)")
    blocked = {}
    for (ats, _, _), r in done.items():
        if r.get('status') == 'robots':
            blocked[ats] = blocked.get(ats, 0) + 1
    if blocked:
        log('skipped because robots.txt disallows the endpoint (never called):', blocked)


if __name__ == '__main__':
    main()
