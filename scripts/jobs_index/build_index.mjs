#!/usr/bin/env node
// Build the sharded jobs index from boards.json using the Actor's own parsers.
//
//   node scripts/jobs_index/build_index.mjs                     # all boards -> scripts/jobs_index/index/
//   node scripts/jobs_index/build_index.mjs --limit 500         # first 500 boards (spread across ATSs)
//   node scripts/jobs_index/build_index.mjs --ats greenhouse,ashby --out /tmp/idx
//   node scripts/jobs_index/build_index.mjs --skip-ats workable --transport curl --codec br
//   node scripts/jobs_index/build_index.mjs --ats workday --limit 60 --workday-max-jobs 200 --out /tmp/wd
//   node scripts/jobs_index/build_index.mjs --ats personio,teamtailor --limit 200 --out /tmp/feeds
//
// Polite per-host limits (same as validate_boards.py): Greenhouse 8 parallel, Ashby 6,
// Recruitee 8, Workable 1 @ >=3s spacing, Lever <=8 in flight @ >=1s between request starts (robots.txt Crawl-delay),
// Workday 8 sites in parallel (one per host) @ >=150 ms between request starts across all Workday hosts, robots.txt
// checked per host. Personio / Teamtailor (career-site feeds, one host per company): 6 boards in parallel @ >=200 ms
// between request starts per platform, robots.txt of each host read (Accept: text/plain) before its feed.
// JazzHR / Pinpoint (career page / postings.json + job pages, one host per company): 4 resp. 3 boards in parallel @
// >=250 / 500 ms between request starts per platform, robots.txt of each host first, then each job page's path too.
//
// Workday budget: a site's jobs come 20 per request, so a 2,000-job site costs 100 requests. Each site keeps
// its newest --workday-max-jobs jobs, stops paging after --workday-site-budget-s, and the whole Workday queue
// stops starting sites after --workday-budget-min (it runs in parallel with the other ATSs, so it must end
// before the slowest of them, Workable at ~3 s per board). The site order rotates daily, so a budget cut
// skips different sites on different nights.
//
// Personio / Teamtailor budget: one feed request per board (+ robots.txt; Personio + one English feed when a position
// has no default-language description). Each platform's queue runs in parallel with the others, rotates daily
// and stops starting boards after --personio-budget-min / --teamtailor-budget-min, with its own 429 breaker.
//
// JazzHR / Pinpoint budget (career page / postings.json + job pages for the JSON-LD details; robots.txt per host
// first, one request in flight per host): each runs in its own parallel queue inside --jazzhr-budget-min /
// --pinpoint-budget-min, in two passes. Pass 1 reads the lists (robots.txt + one request per board); pass 2 reads job
// pages, only for jobs not read on an earlier night, at most --jazzhr-max-details / --pinpoint-max-details per board,
// while the budget lasts. State between nights: state/hosted/<ats>.json.gz (restored with the rest of state/): each
// board's last list and the trimmed job-page data.
//   - JazzHR: pass 1 only reads boards whose job set in JazzHR's public sitemaps changed since their last read (or that
//     are older than --jazzhr-refresh-days, or never read: those first); unchanged boards are carried over with their
//     original fetched_at. Without the sitemaps, all boards in daily-rotated order.
//   - A board not reached in pass 1 (budget) or failing transiently keeps its last list for <= --hosted-carry-days,
//     minus jobs that left the sitemaps.
// Technographics: with every board's jobs still holding their full description text, IndexWriter (option tech) also
// writes companies_tech.json.gz: per board, the technologies (src/core/tech.js) named in each kept job's title and
// description. No extra request; measured cost in build_report.json (companies_tech.extract_ms).
// Himalayas (--himalayas, owner APPROVE 2026-12-03; off by default): a remote job board with a public JSON API
// (himalayas.app/jobs/api, 20 jobs per request, cursor paging, newest first; no key). One request in flight, >=
// --himalayas-gap-ms between request starts, robots.txt read first, inside --himalayas-budget-min, in parallel with the
// employer-board queues. Its jobs go to a separate part of the index (manifest.agg.himalayas, IndexWriter.addAggregated):
// jobs whose company + title an employer board already has are left out, and full descriptions are stored next to the
// shards (no request to Himalayas at Actor run time). A read cut short (budget, rate limit) keeps the newest jobs read.
// Oracle Recruiting Cloud (--oracle, owner APPROVE 2026-12-16; off by default): public career sites on customer pods
// (<pod>.fa.<region>.oraclecloud.com), up to 200 jobs per list request, robots.txt per pod first, one request in flight per
// pod, >= 250 ms between request starts over all pods, inside --oracle-budget-min, newest --oracle-max-jobs per site.
// WITHOUT --oracle its boards are left out even when boards.json has them: the rows have a new `ats` value, and an Actor
// built before that value existed crashes on it (2026-11-17..19). Rebuild every jobs Actor first, then add the flag.
// The sites of one pod share requisitions: a pod's sites are added together once all were read (mergeOraclePod).
// Paylocity Recruiting (--paylocity, owner APPROVE 2026-12-30; off by default): every company's list page is on ONE host
// (recruiting.paylocity.com/recruiting/jobs/All/<guid>), its jobs as JSON in the page; job pages carry the description
// and pay. WITHOUT --paylocity no Paylocity address is ever asked (getText refuses it) and no Paylocity row enters the
// index, whatever boards.json or a --boards-from file hold. With it: robots.txt first (once), two companies in flight,
// >= 1 s between request starts (--paylocity-gap-ms can only slow it), no redirect followed, a refused request (HTTP
// 403 / 429) never repeated: the first one ends every Paylocity request of the build. Lists are read longest-unread
// first inside --paylocity-list-budget-min; companies not reached keep their last list for --paylocity-carry-days. Job
// pages (pass 2) are read once per job, at most --paylocity-max-details per company and night, inside
// --paylocity-budget-min, and kept in state/hosted/paylocity.json.gz WITH the whole description: the index stores
// Paylocity descriptions next to its shards (manifest.desc.paylocity), so an Actor run asks Paylocity nothing for a job
// it delivers from the index. A job enters the index only once its page was read; until then it waits in the state
// file (build_report.json: stored_descriptions.paylocity.left_out_no_description).
// --paylocity-hold (with --paylocity): lists and job pages are read and kept in the state file as usual, but no
// Paylocity row goes into the index or the --emit-boards file. For the first fill (about two weeks of nights) before
// the platform is switched on in the Actors.
// Zero-token, deterministic. Needs node >= 22; imports only node builtins and the Actor's src/.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { gzipSync, gunzipSync, createGzip, createGunzip } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { execFile } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../actors/ats-jobs-feed/src');
const { fetchBoard, compactDetail, readJobPages, WORKDAY } = await import(join(SRC, 'feed.js'));
const { boardHost, mergeJobDetail, himalayasJob, HIMALAYAS_API, mergeOraclePod, JOB_PAGE_ATS, PAYLOCITY_HOST, STORED_DESCRIPTION_ATS } = await import(join(SRC, 'core/transform.js'));
const { robotsVerdict } = await import(join(SRC, 'core/robots.js'));
const { IndexWriter } = await import(join(SRC, 'index_writer.js'));
const { fetchJson, FetchError } = await import(join(SRC, 'lib/http.js'));
const execFileP = promisify(execFile);

const POLICY = {
  greenhouse: { workers: 8, gapMs: 0 },
  lever: { workers: 8, gapMs: 1000 }, // robots.txt Crawl-delay: 1 -> at most one request start per second
  ashby: { workers: 6, gapMs: 0 },
  workable: { workers: 1, gapMs: 3000 }, // ~3,650 requests at 1-2 req/s earned a 429 with Retry-After ~23h
  recruitee: { workers: 8, gapMs: 0 },
  // Career-site JSON (not a documented API): robots.txt checked per host, one site at a time per host,
  // <= 8.3 request starts/s across ~3,000 Workday tenant hosts (10 sites in flight). At 8/150 ms the
  // 85-min budget covered only 3,676 of 4,796 sites on GitHub runners (2026-10-20 build).
  workday: { workers: 10, gapMs: 120 },
  // Career-site feeds (Personio /xml, Teamtailor /jobs.rss): one host per company, robots.txt per host first.
  personio: { workers: 6, gapMs: 200 },
  teamtailor: { workers: 6, gapMs: 200 },
  // HTML career pages + job pages (JazzHR) / postings feed + job pages (Pinpoint): one request in flight per host
  // (a board's requests run one after another), <= 4 resp. 2 request starts/s across the platform. Pinpoint job pages
  // answer slowly (~2.3 s each, smoke run 2026-11-16), so 3 boards are in flight to use its 2/s.
  jazzhr: { workers: 4, gapMs: 250 },
  pinpoint: { workers: 3, gapMs: 500 },
  // Oracle pods answer a full list page in 1-13 s: 6 pods in flight, one request at a time each.
  oracle: { workers: 6, gapMs: 250 },
  // Paylocity: ONE host for every company. Two companies in flight, never more than one request start per second.
  paylocity: { workers: 2, gapMs: 1000 },
};
const PAYLOCITY_MIN_GAP_MS = 1000;
const ONE_PER_HOST = new Set(['workday', 'oracle']); // several sites per host: one at a time
const FEED_ATS = new Set(['personio', 'teamtailor']);
const HOSTED_ATS = new Set(['jazzhr', 'pinpoint', 'paylocity']);
const ROBOTS_ATS = new Set(['workday', 'personio', 'teamtailor', 'jazzhr', 'pinpoint', 'oracle', 'paylocity']);
// JazzHR's public job sitemaps (listed in every applytojob.com robots.txt): which jobs are live, per company.
const JAZZ_SITEMAP = (n) => `http://app.jazz.co/feeds/google/xml/${n}`;
const JAZZ_SITEMAP_ROBOTS = 'https://app.jazz.co/robots.txt';

const { values: args } = parseArgs({
  options: {
    boards: { type: 'string', default: join(HERE, 'boards.json') },
    out: { type: 'string', default: join(HERE, 'index') },
    limit: { type: 'string', default: '0' },
    ats: { type: 'string', default: '' },
    // "curl" routes requests through the curl binary, which honours HTTP(S)_PROXY (Node 22's fetch
    // does not); useful in sandboxes that only have a proxied route out.
    transport: { type: 'string', default: 'fetch' },
    codec: { type: 'string', default: 'br' }, // br (brotli q11, 16 MB window) or gz
    'skip-ats': { type: 'string', default: '' }, // e.g. workable while it is rate-limit banned
    'workday-max-jobs': { type: 'string', default: '300' }, // newest N jobs per Workday site (20 per request)
    'workday-site-budget-s': { type: 'string', default: '90' }, // stop paging one site after this long
    'workday-budget-min': { type: 'string', default: '85' }, // stop starting Workday sites after this long
    // Pace of the Workday queue (tests on the owner's Mac, 2026-12-09). 0 = the POLICY values (10 sites in flight,
    // 120 ms between request starts).
    // JSON { "<ats>:<token>": "<ISO time of the last good read>" } (merge_boards_file.py --last-read-out): Workday sites
    // are read oldest first, never-read ones before all, so a run that cannot finish the list continues where the
    // previous days stopped instead of re-reading the same sites.
    'last-read': { type: 'string', default: '' },
    // Workday refusals (owner decision 2026-12-16). --workday-keep-pages: every site keeps the pages it has when a
    // request is refused and goes on after --workday-site-budget-s in a new stretch (see keepPages).
    // --workday-refusal-budget N: the Workday queue ends when Workday has refused N requests (every refused answer
    // counts, quick repeats included; 0 = no budget). --workday-quick-repeat: after a refused answer ask again at once
    // (2 s later, as lib/http.js does) or not; `ab` gives half of the hosts each way in one run (a comparison).
    // Pace, pauses and back-off are unchanged by all three.
    'workday-keep-pages': { type: 'boolean', default: false },
    'workday-refusal-budget': { type: 'string', default: '0' },
    'workday-quick-repeat': { type: 'string', default: 'on' }, // on | off | ab
    'workday-workers': { type: 'string', default: '0' },
    'workday-gap-ms': { type: 'string', default: '0' },
    'personio-budget-min': { type: 'string', default: '45' }, // stop starting Personio boards after this long
    'teamtailor-budget-min': { type: 'string', default: '45' }, // stop starting Teamtailor boards after this long
    'teamtailor-max-jobs': { type: 'string', default: '1000' }, // newest-first pages of 100 per Teamtailor site
    'jazzhr-budget-min': { type: 'string', default: '80' }, // stop starting JazzHR boards after this long
    'pinpoint-budget-min': { type: 'string', default: '30' }, // stop starting Pinpoint boards after this long
    // Every queue (also Greenhouse, Lever, Ashby, Workable, Recruitee, which have no budget of their own) stops starting
    // boards after this long, so the build always reaches the publish step inside the workflow's step limit even when
    // one platform slows down (2026-11-28..30: three builds lost to the step limit). 0 = no overall limit.
    'fetch-budget-min': { type: 'string', default: '0' },
    'jazzhr-max-details': { type: 'string', default: '15' }, // new job pages read per JazzHR board per night
    'pinpoint-max-details': { type: 'string', default: '10' }, // new job pages read per Pinpoint board per night
    'jazzhr-refresh-days': { type: 'string', default: '7' }, // re-read an unchanged JazzHR board after this long
    'hosted-carry-days': { type: 'string', default: '3' }, // carry a board not read tonight for at most this long
    'jazzhr-sitemaps': { type: 'string', default: '5' }, // sitemap files to read (0 = none)
    // companies_tech.json.gz: technologies named in each job's title + full description (companies-by-technology).
    // Pure CPU on text already in memory (no extra request); --no-tech skips it.
    'no-tech': { type: 'boolean', default: false },
    // Boards fetched elsewhere (scripts/jobs_index/workday_local.sh on the owner's Mac: Workday answers robots.txt 429 to
    // cloud IPs since 2026-11-16). --emit-boards writes every board this run adds (board, name, jobs) as gzipped JSON lines
    // + a final {"_end": ...} line; --boards-from reads such a file and adds its boards instead of fetching their ATSs,
    // when it is complete, <= --boards-from-max-age-h old and has >= --boards-from-min-boards boards (else: fetch as usual).
    himalayas: { type: 'boolean', default: false }, // also read the Himalayas job board API (manifest.agg.himalayas)
    'himalayas-budget-min': { type: 'string', default: '120' }, // stop paging after this long (a full read: ~6,100 requests)
    'himalayas-gap-ms': { type: 'string', default: '1000' }, // between request starts
    'himalayas-max-pages': { type: 'string', default: '0' }, // 0 = to the end of the list (samples: e.g. 50)
    oracle: { type: 'boolean', default: false }, // also read the Oracle Recruiting Cloud boards (see the note at the top)
    'oracle-max-jobs': { type: 'string', default: '2000' }, // newest N jobs per site (200 per request)
    'oracle-site-budget-s': { type: 'string', default: '120' }, // stop paging one site after this long
    'oracle-budget-min': { type: 'string', default: '60' }, // stop starting Oracle sites after this long
    paylocity: { type: 'boolean', default: false }, // also read the Paylocity Recruiting companies (see the note at the top)
    'paylocity-budget-min': { type: 'string', default: '60' }, // no Paylocity request (list or job page) after this long
    'paylocity-list-budget-min': { type: 'string', default: '35' }, // stop starting company lists after this long (job pages get the rest)
    'paylocity-max-details': { type: 'string', default: '10' }, // new job pages read per company per night
    'paylocity-carry-days': { type: 'string', default: '7' }, // a company not read tonight keeps its last list this long (0 = never carried)
    'paylocity-gap-ms': { type: 'string', default: '0' }, // between request starts; 0 = 1000, never below 1000
    'paylocity-hold': { type: 'boolean', default: false }, // read and keep Paylocity in the state file, add none of it to the index
    bans: { type: 'string', default: join(HERE, 'state', 'bans.json') }, // rate-limit bans recorded by validate_boards.py (tests: a temp file)
    'hosted-state': { type: 'string', default: join(HERE, 'state', 'hosted') }, // JazzHR / Pinpoint / Paylocity state between nights (tests: a temp dir)
    // --boards-from takes several files, comma-separated (the second daily build: the Mac file + the platforms the
    // nightly build read, see .github/workflows/jobs-index-midday.yml); --boards-from-max-age-h and
    // --boards-from-min-boards then take one value per file (a single value applies to every file). A platform an
    // earlier file gave is not added again from a later one. --emit-ats limits --emit-boards to these platforms.
    'emit-boards': { type: 'string', default: '' },
    'emit-ats': { type: 'string', default: '' },
    'boards-from': { type: 'string', default: '' },
    'boards-from-max-age-h': { type: 'string', default: '36' },
    'boards-from-min-boards': { type: 'string', default: '500' },
  },
});
const HOSTED_STATE = resolve(args['hosted-state']);

const UA = 'factpipe-jobs-index/1.0 (+https://apify.com/factpipe; job-board syndication)';
const ROBOTS_AGENT = 'factpipe-jobs-index';

/** fetchJson-compatible GET/POST via curl, with the same retry/failure-class semantics as lib/http.js. */
async function curlJson(url, { retries = 3, timeoutMs = 180000, minDelayMs = 2000, method = 'GET', body } = {}) {
  let lastErr;
  const post = method === 'POST' ? ['-X', 'POST', '-H', 'content-type: application/json', '--data-binary', JSON.stringify(body ?? {})] : [];
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt) await new Promise((r) => setTimeout(r, minDelayMs * 2 ** (attempt - 1)));
    let out;
    try {
      ({ stdout: out } = await execFileP('curl', ['-sS', '-L', '--compressed', '--max-time', String(Math.ceil(timeoutMs / 1000)),
        '-A', UA, '-H', 'accept: application/json', '-H', 'accept-language: en-US', ...post, '-w', '\n%{http_code}', url], { maxBuffer: 512 * 1024 * 1024 }));
    } catch (e) {
      lastErr = new FetchError(`curl failed at ${url}: ${String(e.stderr || e.message).trim().slice(0, 200)}`, e.code === 28 ? 'timeout' : 'site_down');
      continue;
    }
    const nl = out.lastIndexOf('\n');
    const status = Number(out.slice(nl + 1));
    const body = out.slice(0, nl);
    if (status === 403 || status === 429) { lastErr = new FetchError(`HTTP ${status} at ${url}`, 'blocked', status); continue; }
    if (status >= 500) { lastErr = new FetchError(`HTTP ${status} at ${url}`, 'site_down', status); continue; }
    if (status < 200 || status >= 300) throw new FetchError(`HTTP ${status} at ${url}`, 'http_error', status);
    try { return JSON.parse(body); } catch { throw new FetchError(`Non-JSON response at ${url}`, 'schema_change', status); }
  }
  throw lastErr;
}

/** Any address of Paylocity (any host of paylocity.com). */
export const isPaylocityUrl = (url) => /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(?:[^/?#:]*\.)?paylocity\.com(?::\d+)?(?:[/?#]|$)/i.test(String(url));
/** The three kinds of address the build reads there: robots.txt, a company's list, a job page. */
export const PAYLOCITY_URL = new RegExp(`^https://${PAYLOCITY_HOST.replaceAll('.', '\\.')}/(?:robots\\.txt|recruiting/jobs/All/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|Recruiting/Jobs/Details/[1-9]\\d{0,14})$`);
let paylocityRefused = 0; // HTTP status of the first refused Paylocity request of this build (403 / 429)

/**
 * fetchText-compatible GET for robots.txt (Workday, Personio, Teamtailor hosts) and the Personio / Teamtailor feeds:
 * opts { accept, meta, retries, timeoutMs } like defaultFetchText in core/feed.js. 429 / 5xx / network errors are
 * retried with backoff; other HTTP errors throw a FetchError with .status. Company pages are never fetched here
 * (names come from boards.json).
 */
export async function getText(url, { accept = null, meta = false, retries = 2, timeoutMs = 60000 } = {}) {
  // Paylocity: nothing without --paylocity; with it only robots.txt, a company's list and a job page of the one host,
  // and nothing more once it refused a request in this build. No redirect followed, a 429 not repeated.
  const paylocity = isPaylocityUrl(url);
  if (paylocity) {
    if (!args.paylocity) throw new Error(`paylocity is switched off (no --paylocity): ${url} not asked`);
    if (!PAYLOCITY_URL.test(url)) throw new Error(`not a Paylocity address this build reads: ${url}`);
    if (paylocityRefused) throw Object.assign(new FetchError(`paylocity refused a request earlier in this build (HTTP ${paylocityRefused}): ${url} not asked`, 'blocked', paylocityRefused), { notAsked: true });
  }
  if (!paylocity && !url.endsWith('/robots.txt') && !/\/xml(?:\?language=en)?$|\/jobs\.rss(?:\?offset=\d+)?$/.test(url)
    && !/^https:\/\/[a-z0-9-]+\.applytojob\.com\/apply(?:\/[A-Za-z0-9]{6,80}\/[^/?#]*)?$/.test(url)
    && !/^https:\/\/[a-z0-9-]+\.pinpointhq\.com\/(?:postings\.json|(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?postings\/[0-9a-f-]{8,})$/.test(url)
    && !/^http:\/\/app\.jazz\.co\/feeds\/google\/xml\/\d$/.test(url)) throw new Error(`name from boards.json, not ${url}`);
  let last;
  for (let a = 0; a <= retries; a += 1) {
    if (a) await new Promise((r) => setTimeout(r, 2000 * 2 ** (a - 1)));
    let status;
    let text;
    let contentType;
    let location = null;
    try {
      if (args.transport === 'curl') {
        // (Paylocity: no -L, and the address a redirect names is reported on a line of its own, never asked.)
        const { stdout } = await execFileP('curl', ['-sS', ...(paylocity ? [] : ['-L']), '--compressed', '--max-time', String(Math.ceil(timeoutMs / 1000)), '-A', UA,
          ...(accept ? ['-H', `accept: ${accept}`] : []), '-w', `${paylocity ? '\n%{redirect_url}' : ''}\n%{http_code} %{content_type}`, url], { maxBuffer: 256 * 1024 * 1024 });
        const nl = stdout.lastIndexOf('\n');
        const tail = stdout.slice(nl + 1);
        status = Number(tail.split(' ')[0]);
        contentType = tail.slice(tail.indexOf(' ') + 1);
        text = stdout.slice(0, nl);
        if (paylocity) {
          const nl2 = text.lastIndexOf('\n');
          location = text.slice(nl2 + 1) || null;
          text = text.slice(0, Math.max(0, nl2));
        }
      } else {
        const res = await fetch(url, { headers: { 'User-Agent': UA, ...(accept ? { accept } : {}) }, redirect: paylocity ? 'manual' : 'follow', signal: AbortSignal.timeout(timeoutMs) });
        status = res.status;
        contentType = res.headers.get('content-type') || '';
        if (paylocity && status >= 300 && status < 400) location = res.headers.get('location');
        text = await res.text();
      }
    } catch (e) {
      last = new FetchError(`GET failed at ${url}: ${String(e.stderr || e.message).trim().slice(0, 200)}`, e.code === 28 || e.name === 'TimeoutError' ? 'timeout' : 'site_down');
      continue;
    }
    if (paylocity && (status === 403 || status === 429)) {
      paylocityRefused = status; // the one host has refused us: no request is repeated and no further one is made in this build
      throw new FetchError(`HTTP ${status} at ${url}`, 'blocked', status);
    }
    if (paylocity && status >= 300 && status < 400) throw Object.assign(new FetchError(`HTTP ${status} at ${url} (redirect, not followed)`, 'http_error', status), { location });
    if (status === 429 || status >= 500) { last = new FetchError(`HTTP ${status} at ${url}`, status === 429 ? 'blocked' : 'site_down', status); continue; }
    if (status < 200 || status >= 300) throw new FetchError(`HTTP ${status} at ${url}`, status === 403 ? 'blocked' : 'http_error', status);
    return meta ? { status, text, contentType } : text;
  }
  throw last;
}

/**
 * Read the Himalayas jobs API page by page into writer.addAggregated('himalayas', ...). Never throws: a failure ends
 * the read and what was read so far stays. -> stats for the build report.
 * Stops: end of the list (complete), time budget, --himalayas-max-pages, robots.txt not allowing /jobs/api, a 429
 * whose Retry-After ends after the time budget or 6 pauses in a row, 5 failed requests in a row, or a cursor that repeats.
 */
export async function readHimalayas(writer, { endsAt, gapMs = 1000, maxPages = 0, getJson = fetchJson, getRobots = getText, log = console.error, now = () => Date.now(), wait = sleep } = {}) {
  const st = { pages: 0, listed: 0, jobs: 0, skipped: 0, total: null, complete: false, stop_reason: null, rate_limited: 0, retry_after_s: null, paused_s: 0, errors: 0, seconds: 0 };
  const t0 = now();
  const done = (why) => { st.stop_reason = why; st.seconds = Math.round((now() - t0) / 1000); return st; };
  // robots.txt rule R1: read first (2xx), and it must allow the API path.
  const robots = await getRobots('https://himalayas.app/robots.txt', { accept: 'text/plain', meta: true, retries: 1, timeoutMs: 30000 })
    .catch((e) => (e?.status ? { status: e.status, text: '' } : { error: e?.message || 'unreachable' }));
  const verdict = robotsVerdict(robots, ROBOTS_AGENT, ['/jobs/api']);
  if (!verdict.allowed) { log(`  himalayas: not read (${verdict.reason})`); return done(`robots: ${verdict.reason}`.slice(0, 120)); }
  let cursor = null;
  let pauses = 0;
  let failures = 0;
  let nextStart = 0;
  const cursors = new Set();
  for (;;) {
    if (maxPages && st.pages >= maxPages) return done('max_pages');
    await wait(Math.min(nextStart, endsAt) - now());
    if (now() >= endsAt) return done('budget');
    nextStart = now() + gapMs;
    let page;
    try {
      page = await getJson(`${HIMALAYAS_API}?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { headers: { 'User-Agent': UA }, retries: 1, timeoutMs: 60000, minDelayMs: 5000, maxRetryAfterMs: 60000 });
    } catch (e) {
      if (e.status === 429 || e.status === 403) {
        st.rate_limited += 1;
        pauses += 1;
        // Retry-After is the API saying when to come back (set on the error only when it is longer than a minute).
        // One that ends inside tonight's time budget is waited out, then the same page is asked for again; a longer
        // one ends the read. The value goes into the build report (retry_after_s): build #87 of 2026-12-04 stopped
        // after 2,187 requests and did not record how long the API asked us to wait.
        const ra = Number.isFinite(e.retryAfterMs) ? e.retryAfterMs : null;
        if (ra !== null) st.retry_after_s = Math.round(ra / 1000);
        const backoff = Math.min(RATE_LIMIT.maxCooldownMs, RATE_LIMIT.firstCooldownMs * 2 ** (pauses - 1));
        const ms = ra === null ? backoff : Math.max(backoff, ra + 5000);
        if (pauses > 6 || (ra !== null && now() + ms >= endsAt)) {
          log(`  himalayas: HTTP ${e.status}${ra === null ? '' : ` (Retry-After ${st.retry_after_s} s)`} - stopping for tonight after ${st.pages} pages`);
          return done('rate_limited');
        }
        log(`  himalayas: HTTP ${e.status}${ra === null ? '' : ` (Retry-After ${st.retry_after_s} s)`} - pause ${Math.round(ms / 1000)} s after ${st.pages} pages`);
        st.paused_s += Math.round(Math.min(ms, Math.max(0, endsAt - now())) / 1000);
        await wait(Math.min(ms, Math.max(0, endsAt - now())));
        continue;
      }
      st.errors += 1;
      failures += 1;
      if (failures >= 5) { log(`  himalayas: ${failures} failed requests in a row (${e.message}) - stopping after ${st.pages} pages`); return done('errors'); }
      await wait(5000 * failures);
      continue;
    }
    if (!page || !Array.isArray(page.jobs)) { log('  himalayas: unexpected response shape - stopping'); return done('schema_change'); }
    pauses = 0;
    failures = 0;
    st.pages += 1;
    st.listed += page.jobs.length;
    if (Number.isFinite(Number(page.totalCount))) st.total = Number(page.totalCount);
    const fetchedAt = new Date(now()).toISOString();
    const jobs = [];
    for (const raw of page.jobs) {
      let job = null;
      try { job = himalayasJob(raw, { now: now() }); } catch { job = null; } // one malformed job never sinks the page
      if (job) jobs.push({ ...job, source_url: HIMALAYAS_API, fetched_at: fetchedAt }); else st.skipped += 1;
    }
    await writer.addAggregated('himalayas', jobs);
    st.jobs += jobs.length;
    if (st.pages % 250 === 0) log(`  himalayas: ${st.pages} pages, ${st.jobs} jobs${st.total ? ` of ${st.total}` : ''}, ${Math.round((now() - t0) / 1000)}s`);
    const next = page.nextCursor || null;
    if (!next || !page.jobs.length) { st.complete = true; return done('end'); }
    if (cursors.has(next)) return done('cursor_loop');
    cursors.add(next);
    cursor = next;
  }
}

/** Rotate a list by the day of the year, so a budget cut skips different items on different days. */
function rotateDaily(list, now = new Date()) {
  if (!list.length) return list;
  const day = Math.floor(now.getTime() / 86400000);
  const k = (day * 997) % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** Boards ordered by their last good read, oldest first; never-read boards first (stable within equal times). */
export function oldestFirst(list, lastRead = {}) {
  const t = (b) => Date.parse(lastRead[`${b.ats}:${b.token}`] || 0) || 0;
  return list.map((b, i) => [t(b), i, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]);
}

/** { key: ISO time } maps -> one map with the latest time per key. */
export function latestOf(...maps) {
  const out = {};
  for (const m of maps) for (const [k, v] of Object.entries(m || {})) if (typeof v === 'string' && !(Date.parse(out[k]) >= Date.parse(v))) out[k] = v;
  return out;
}

/** What feed.js reads as the end of a Workday site's list (a short page): the pages read before it are kept. */
const END_OF_LIST = { total: 0, jobPostings: [] };

const stretchStart = new WeakMap(); // site -> when its current stretch began (absent: none running)
/**
 * Wrap one Workday site's request function so that a refused request (HTTP 429) does not throw away the pages already
 * read. Nothing about the pace changes: the site's read is a row of stretches of at most stretchMs (the per-site time
 * limit every site has, 90 s), and a stretch is to the queue what one site read was before. It starts only when no
 * pause is running (waitForPause), it may finish while a pause runs, and a refused request ends it. The difference is
 * that the next stretch goes on at the page where the last one stopped.
 * A refusal is reported with onRefused (the queue counts it, pauses and slows down exactly as for any other site); the
 * same request is then sent again through the same pacer, at most maxRetries times in a row (the rule a refused board
 * has). When it is still refused, or over() says the queue has ended (time, refusal budget, circuit breaker), the site
 * stops: `site.gaveUp` is set, a list request returns END_OF_LIST when at least one page was read (isPage), otherwise
 * the error is thrown with `counted: true` (already counted, not put back in the queue). Once over() is true no
 * request is sent any more; a site that was not asked at all gets `site.notAsked`.
 * site = { pages, asked, refused, gaveUp } is updated in place. stretchMs 0 = wait for the pause before every request.
 */
export function keepPages(fn, site, { onRefused, waitForPause, over, maxRetries, isPage = false, stretchMs = 0, now = Date.now }) {
  return async (url, opts) => {
    for (let again = 0; ; again += 1) {
      if (!stretchStart.has(site) || now() - stretchStart.get(site) >= stretchMs) {
        await waitForPause();
        stretchStart.set(site, now());
      }
      if (over()) {
        site.gaveUp = true;
        if (isPage && site.pages > 0) return END_OF_LIST;
        if (!site.asked) site.notAsked = true;
        throw Object.assign(new Error('the queue has ended'), { counted: true });
      }
      site.asked = true;
      try {
        const r = await fn(url, opts);
        if (isPage) site.pages += 1;
        return r;
      } catch (e) {
        if (e?.ended) { // the queue ended while this request waited for its turn: it was not sent
          site.gaveUp = true;
          if (isPage && site.pages > 0) return END_OF_LIST;
          throw e;
        }
        if (e?.status !== 429) throw e;
        onRefused(e);
        site.refused += 1;
        stretchStart.delete(site); // the refusal ended this stretch
        if (again >= maxRetries || over()) {
          site.gaveUp = true;
          if (isPage && site.pages > 0) return END_OF_LIST;
          throw Object.assign(e, { counted: true });
        }
      }
    }
  };
}

/** Which half of the hosts a Workday host belongs to in a `--workday-quick-repeat ab` run (stable per host). */
export function abArm(host) {
  let h = 2166136261;
  for (const c of String(host).toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return ((h ^ (h >>> 13)) & 1) ? 'off' : 'on';
}

/**
 * One request with its quick repeats, every answer reported: onAnswer({ again, refused, ok }). `send` makes exactly one
 * attempt. Timeouts, 5xx and unreadable answers are repeated as in lib/http.js (minDelayMs, doubling, `repeats` times).
 * A refused answer (HTTP 429 or 403) is repeated the same way when repeatRefused, otherwise it is thrown at once and
 * the caller decides when to ask again. A Retry-After is always waited for; one above maxRetryAfterMs is thrown.
 * over(): no repeat is sent any more.
 */
export async function askWithRepeats(send, { repeats, minDelayMs = 2000, repeatRefused, repeat403 = true, onAnswer, over = () => false, maxRetryAfterMs = 60000, pause = sleep }) {
  for (let again = 0; ; again += 1) {
    try {
      const r = await send();
      onAnswer({ again, refused: false, ok: true });
      return r;
    } catch (e) {
      const refused = e?.status === 429 || e?.status === 403;
      onAnswer({ again, refused, ok: false });
      const final = (e?.failureClass === 'http_error' && !refused) || e?.retryAfterMs > maxRetryAfterMs || (refused && !repeatRefused) || (e?.status === 403 && !repeat403);
      if (final || again >= repeats || over()) throw e;
      await pause(Math.max(minDelayMs * 2 ** again, e?.retryAfterMs || 0));
    }
  }
}

function pacer(gapMs) {
  let next = 0;
  let gap = gapMs;
  const wait = async () => {
    if (!gap) return;
    const now = Date.now();
    const ms = Math.max(0, next - now);
    next = Math.max(now, next) + gap;
    if (ms) await new Promise((r) => setTimeout(r, ms));
  };
  // After a rate limit: double the spacing between request starts (at most RATE_LIMIT.maxGapMs), for the rest of the build.
  wait.slow = () => { gap = Math.max(gap, Math.min(RATE_LIMIT.maxGapMs, Math.max(gap * 2, 250))); return gap; }; // never faster than now
  // After RATE_LIMIT.speedUpAfter successful boards in a row: halve it again, never below the platform's own spacing.
  wait.fast = () => { gap = Math.max(gapMs, Math.floor(gap / 2)); return gap; };
  wait.gap = () => gap;
  return wait;
}

// Rate limits (HTTP 429 on any request of a platform, robots.txt included): the platform's queue pauses (30 s, doubling,
// at most 5 min), its pacing slows down, and the boards that got the 429 go back to the end of the queue (at most 2
// retries each); after `speedUpAfter` successful boards in a row the spacing halves again, down to the platform's own.
// robots.txt rule R1 is unchanged: a board is never read until its host's robots.txt was read with a 2xx.
// The queue stops for the night after `maxCooldowns` pauses in a row without one successful board, or at once when a host
// asks for more than `stopRetryAfterMs` via Retry-After.
const STORED_ATS = new Set(STORED_DESCRIPTION_ATS);
/**
 * What an earlier night kept of a job's page. A platform whose descriptions go into the index needs the whole text: an
 * entry that holds a description cut to 1,500 characters (written before descriptions were stored) counts as not read.
 */
export const detailOf = (ats, details, id) => {
  const d = details[id];
  return d && STORED_ATS.has(ats) && d.description_text && !d.full ? undefined : d;
};
const PAYLOCITY_STOP_AFTER_FAILURES = 5; // companies in a row whose list gave an error: the queue ends for the night
const RATE_LIMIT = { firstCooldownMs: 30000, maxCooldownMs: 300000, maxCooldowns: 16, maxGapMs: 2000, retriesPerBoard: 2,
  speedUpAfter: 50, stopRetryAfterMs: 600000, stopAfterRefusals: 20 };
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ------------------------------------------------------------------ JazzHR / Pinpoint state between nights
/** state/hosted/<ats>.json.gz -> { boards: {token: {name, fetched_at, jobs}}, details: {job_id: detail} } */
async function loadHosted(ats) {
  try {
    const d = JSON.parse(gunzipSync(await readFile(join(HOSTED_STATE, `${ats}.json.gz`))).toString('utf8'));
    return { boards: d.boards || {}, details: d.details || {}, ...(d.tried ? { tried: d.tried } : {}) };
  } catch { return { boards: {}, details: {} }; }
}

async function saveHosted(ats, state) {
  // Keep details only for jobs still listed on a kept board.
  const live = new Set();
  for (const b of Object.values(state.boards)) for (const j of b.jobs) live.add(j.job_id);
  const details = Object.fromEntries(Object.entries(state.details).filter(([id]) => live.has(id)));
  await mkdir(HOSTED_STATE, { recursive: true });
  const tmp = join(HOSTED_STATE, `${ats}.json.gz.tmp`);
  // tried (Paylocity): when a company was last asked, whatever came of it; forgotten after 30 days.
  const tried = state.tried ? Object.fromEntries(Object.entries(state.tried).filter(([, at]) => Date.now() - Date.parse(at) < 30 * 86400000)) : null;
  await writeFile(tmp, gzipSync(Buffer.from(JSON.stringify({ version: 1, saved_at: new Date().toISOString(), boards: state.boards, details, ...(tried ? { tried } : {}) })), { level: 6 }));
  await rename(tmp, join(HOSTED_STATE, `${ats}.json.gz`));
  return { boards: Object.keys(state.boards).length, jobs: live.size, details: Object.keys(details).length };
}

/**
 * JazzHR's public sitemaps -> Map(token -> Set(job id)) of live jobs, or null (robots.txt of app.jazz.co does not
 * allow them, or a file failed: then every board is read in rotated order instead).
 */
async function jazzSitemaps(n) {
  if (!n) return null;
  const robots = await getText(JAZZ_SITEMAP_ROBOTS, { accept: 'text/plain', meta: true, retries: 1, timeoutMs: 30000 })
    .catch((e) => (e?.status ? { status: e.status, text: '' } : { error: e?.message || 'unreachable' }));
  const v = robotsVerdict(robots, ROBOTS_AGENT, ['/feeds/google/xml/0']);
  if (!v.allowed) { console.error(`  jazzhr sitemaps not read: ${v.reason}`); return null; }
  const live = new Map();
  for (let i = 0; i < n; i += 1) {
    let xml;
    try { xml = await getText(JAZZ_SITEMAP(i), { accept: 'application/xml, text/xml;q=0.9, */*;q=0.1', retries: 2, timeoutMs: 300000 }); } catch (e) {
      if (e?.status === 404) break;
      console.error(`  jazzhr sitemap ${i} failed (${e.message}): boards are read in rotated order tonight`);
      return null;
    }
    let found = 0;
    for (const m of xml.matchAll(/<loc>\s*https?:\/\/([a-z0-9][a-z0-9-]*)\.applytojob\.com\/apply\/([A-Za-z0-9]{6,80})[/?<]/gi)) {
      const tok = m[1].toLowerCase();
      (live.get(tok) || live.set(tok, new Set()).get(tok)).add(m[2]);
      found += 1;
    }
    if (!found) break;
  }
  return live.size ? live : null;
}

/** JazzHR job id of a job record ("jazzhr:<token>:<id>"). */
const jazzId = (job) => String(job.job_id).split(':').pop();

/**
 * Order tonight's JazzHR / Pinpoint boards and pick the ones carried over without a request:
 * -> { order: boards to read, carry: boards reused from the cache, unchanged: Set(token) }.
 * JazzHR: boards whose sitemap jobs changed (or never read) are read, never-read first, in daily-rotated order;
 * unchanged boards are carried from the cache (pass 2 still reads their missing job pages).
 */
export function planHosted(ats, list, state, live, { refreshDays, carryDays, now = Date.now() }) {
  const ageDays = (b) => (now - Date.parse(b?.fetched_at || 0)) / 86400000;
  if (ats === 'paylocity') {
    // Longest-unread first (never asked first): what one night's list budget leaves behind is first the next night. A
    // try that stored nothing (no open job, failed) counts as a read here, or such companies would be first every night.
    const last = Object.fromEntries(list.map((b) => { const tok = String(b.token).toLowerCase(); return [`${b.ats}:${b.token}`, state.boards[tok]?.fetched_at]; }));
    const tried = Object.fromEntries(list.map((b) => [`${b.ats}:${b.token}`, state.tried?.[String(b.token).toLowerCase()]]));
    return { order: oldestFirst(list, latestOf(last, tried)), carry: [], unchanged: new Set() };
  }
  if (ats !== 'jazzhr' || !live) return { order: rotateDaily(list), carry: [], unchanged: new Set() };
  const order = [];
  const carry = [];
  const unchanged = new Set();
  for (const b of list) {
    const tok = String(b.token).toLowerCase();
    const cached = state.boards[tok];
    const ids = live.get(tok);
    if (!ids) { order.push({ b, fresh: 1 }); continue; } // no live job in the sitemaps tonight: read it to confirm
    // Compare with the board's sitemap entries when it was last read (a career page can list jobs the sitemaps
    // leave out, so its own job list is only the fallback for caches written before `sm` existed).
    const known = new Set(cached?.sm || (cached?.jobs || []).map(jazzId));
    const fresh = [...ids].filter((id) => !known.has(id)).length;
    const gone = [...known].filter((id) => !ids.has(id)).length;
    if (cached && !fresh && !gone && ageDays(cached) < refreshDays) {
      unchanged.add(tok);
      carry.push(b); // no list request; pass 2 still reads its missing job pages
    } else order.push({ b, fresh: cached ? fresh + gone : ids.size + 1e6 }); // never-read boards first
  }
  const rotated = rotateDaily(order);
  rotated.sort((x, y) => (y.fresh >= 1e6) - (x.fresh >= 1e6)); // stable: never-read boards first, each group in rotated order
  return { order: rotated.map((x) => x.b), carry, unchanged };
}

/** Read a --emit-boards file -> { ok, reason, end, items }. Never throws (a bad file means: fetch as usual). */
export async function readBoardsFile(path, { maxAgeH = 36, minBoards = 500, now = Date.now() } = {}) {
  // Read line by line: the whole file as one string fails above ~512 MB of text (Node's string limit), which the
  // Workday + Workable file passed on 2026-12-04 (747 MB): that build fell back to fetching Workday itself (3,000 jobs).
  let end = null;
  let oldBoards = 0;
  const items = [];
  const input = createReadStream(path);
  const gunzip = createGunzip();
  try {
    const failed = new Promise((_, reject) => { input.once('error', reject); gunzip.once('error', reject); });
    failed.catch(() => {});
    const read = (async () => {
      for await (const l of createInterface({ input: input.pipe(gunzip), crlfDelay: Infinity })) {
        if (!l) continue;
        let o;
        try { o = JSON.parse(l); } catch { return 'corrupt line'; }
        if (o._end) { end = o; break; }
        if (!(o?.board?.ats && o.board.token && Array.isArray(o.jobs))) continue;
        // A board carried over from an earlier day (merge_boards_file.py --per-board) has its own read time: one read
        // longer ago than maxAgeH is left out on its own, the rest of its platform stays.
        if (o.read_at && !((now - Date.parse(o.read_at)) / 3600000 <= maxAgeH)) { oldBoards += 1; continue; }
        items.push(o);
      }
      return null;
    })();
    const bad = await Promise.race([read, failed]);
    if (bad) return { ok: false, reason: bad, items: [] };
  } catch (e) {
    if (!end) return { ok: false, reason: `unreadable: ${e.message}`.slice(0, 200), items: [] };
  } finally {
    input.destroy();
    gunzip.destroy();
  }
  if (!end) return { ok: false, reason: 'incomplete (no _end line)', items: [] };
  // Age and minBoards apply per ATS (the file may hold several, e.g. Workday + Workable read on the Mac, each with its
  // own read time in built_at_by_ats): a stale or too-small ATS is left out (the build fetches it itself, as usual)
  // and the others are still used.
  const ageOf = (a) => (now - Date.parse(end.built_at_by_ats?.[a] || end.built_at)) / 3600000;
  const perAts = {};
  for (const it of items) perAts[it.board.ats] = (perAts[it.board.ats] || 0) + 1;
  const stale = Object.keys(perAts).filter((a) => !(ageOf(a) <= maxAgeH));
  if (!items.length ? !(ageOf(null) <= maxAgeH) : stale.length === Object.keys(perAts).length) {
    const a = stale[0] ?? null;
    return { ok: false, reason: `stale: built ${end.built_at_by_ats?.[a] || end.built_at} (${ageOf(a).toFixed(1)} h > ${maxAgeH} h)`, end, items: [] };
  }
  const dropped = Object.fromEntries(Object.entries(perAts).filter(([a, n]) => n < minBoards || stale.includes(a)));
  if (!items.length || Object.keys(dropped).length === Object.keys(perAts).length) {
    return { ok: false, reason: `too few boards: ${items.length} < ${minBoards}`, end, items: [], dropped };
  }
  const kept = Object.keys(dropped).length ? items.filter((it) => !(it.board.ats in dropped)) : items;
  return { ok: true, reason: null, end, items: kept, dropped, old_boards: oldBoards };
}

const fileReport = (ff) => ({ file: ff.file, used: ff.ok, reason: ff.reason, built_at: ff.end?.built_at || null, dropped_ats: ff.dropped || {},
  old_boards: ff.old_boards || 0, ats: ff.ats, boards: ff.end?.boards ?? null, jobs: ff.end?.jobs ?? null });

/** --boards-from a,b + --boards-from-max-age-h 168,40 + --boards-from-min-boards 500,100 -> one { path, maxAgeH, minBoards } per file. */
export function boardsFileSpecs(files, maxAgeH = '36', minBoards = '500') {
  const nth = (v, i) => { const p = String(v ?? '').split(',').map((x) => x.trim()); return Number(p[Math.min(i, p.length - 1)]); };
  return String(files || '').split(',').map((x) => x.trim()).filter(Boolean)
    .map((path, i) => ({ path, maxAgeH: nth(maxAgeH, i) || 36, minBoards: nth(minBoards, i) || 0 }));
}

async function main() {
  const t0 = Date.now();
  let boards = JSON.parse(await readFile(args.boards, 'utf8'));
  const only = new Set(args.ats.split(',').filter(Boolean));
  if (only.size) boards = boards.filter((b) => only.has(b.ats));
  const skip = new Set(args['skip-ats'].split(',').filter(Boolean));
  // Honour rate-limit bans recorded by validate_boards.py (state/bans.json).
  try {
    const bans = JSON.parse(await readFile(args.bans, 'utf8'));
    for (const [ats, until] of Object.entries(bans)) {
      if (!(until * 1000 > Date.now())) continue;
      if (ats === 'paylocity') {
        // Paylocity asked validation to stay away for a long time: no request tonight (getText refuses every Paylocity
        // address), but its companies stay in the queue so that their last lists are carried over.
        paylocityRefused = 429;
        console.error(`paylocity: no request tonight, banned until ${new Date(until * 1000).toISOString()}; the last lists are carried over`);
        continue;
      }
      skip.add(ats);
      console.error(`${ats}: skipped, banned until ${new Date(until * 1000).toISOString()}`);
    }
  } catch { /* no bans */ }
  if (skip.size) boards = boards.filter((b) => !skip.has(b.ats));
  if (!args.oracle) {
    const n = boards.length;
    boards = boards.filter((b) => b.ats !== 'oracle');
    if (boards.length < n) console.error(`oracle: ${n - boards.length} boards left out (no --oracle)`);
  }
  if (!args.paylocity) {
    const n = boards.length;
    boards = boards.filter((b) => b.ats !== 'paylocity');
    if (boards.length < n) console.error(`paylocity: ${n - boards.length} boards left out (no --paylocity)`);
  }
  const limit = Number(args.limit) || 0;
  if (limit && boards.length > limit) {
    // Round-robin across ATSs so a subset build is representative.
    const byAts = new Map();
    for (const b of boards) (byAts.get(b.ats) || byAts.set(b.ats, []).get(b.ats)).push(b);
    const picked = [];
    const lists = [...byAts.values()];
    for (let i = 0; picked.length < limit; i += 1) {
      let any = false;
      for (const l of lists) if (i < l.length && picked.length < limit) { picked.push(l[i]); any = true; }
      if (!any) break;
    }
    boards = picked;
  }
  const writer = await new IndexWriter(resolve(args.out), { builtAt: new Date(), codec: args.codec, tech: !args['no-tech'] }).open();
  const stats = { ok: 0, failed: 0, empty: 0, by_ats: {} };
  // --emit-boards: every board added to the index is also written out (lines in add order, addBoard calls are serialized).
  let emit = null;
  if (args['emit-boards']) {
    const gz = createGzip();
    const done = new Promise((res, rej) => { gz.pipe(createWriteStream(args['emit-boards'])).on('finish', res).on('error', rej); });
    emit = { gz, done, boards: 0, jobs: 0, empty: [], tried: {} };
    const add = writer.addBoard.bind(writer);
    const emitOnly = new Set(args['emit-ats'].split(',').map((x) => x.trim()).filter(Boolean));
    // meta (Workday: { full: true|false } = read to the site's end or its job cap, or cut short) goes before `board`,
    // where merge_boards_file.py reads it without parsing the jobs.
    writer.addBoard = async (board, name, jobs, meta = null) => {
      if (emitOnly.size && !emitOnly.has(board?.ats)) return add(board, name, jobs);
      if (jobs?.length) {
        if (!emit.gz.write(`${JSON.stringify({ read_at: new Date().toISOString(), ...(meta || {}), board, name, jobs })}\n`)) await new Promise((r) => emit.gz.once('drain', r));
        emit.boards += 1;
        emit.jobs += jobs.length;
      } else if (board?.ats && board.token) emit.empty.push(`${board.ats}:${board.token}`); // read fine, no open job: not carried over
      return add(board, name, jobs);
    };
  }
  // --paylocity-hold: Paylocity is read and kept in the state file, and nothing of it reaches the index or the
  // --emit-boards file (this wrapper sits in front of the one above).
  const held = args.paylocity && args['paylocity-hold'] ? { boards: 0, jobs: 0, with_description: 0 } : null;
  if (held) {
    const add = writer.addBoard;
    writer.addBoard = async (board, name, jobs, meta = null) => {
      if (board?.ats !== 'paylocity') return add.call(writer, board, name, jobs, meta);
      held.boards += 1;
      held.jobs += jobs.length;
      held.with_description += jobs.filter((j) => j.description_text).length;
      return undefined;
    };
  }
  // --boards-from: one file after the other (read, add, free), so two large files are never in memory together.
  const fromFiles = [];
  const givenByFile = new Set();
  for (const spec of boardsFileSpecs(args['boards-from'], args['boards-from-max-age-h'], args['boards-from-min-boards'])) {
    const ff = await readBoardsFile(spec.path, { maxAgeH: spec.maxAgeH, minBoards: spec.minBoards });
    // No Oracle row without --oracle (the same gate as for boards.json) and no platform twice. --skip-ats and bans do
    // not apply here, as before: they stop requests, and a file costs none (Workable comes from the Mac file while banned).
    ff.items = ff.items.filter((it) => (args.oracle || it.board.ats !== 'oracle') && (args.paylocity || it.board.ats !== 'paylocity') && !givenByFile.has(it.board.ats));
    ff.file = spec.path;
    ff.ats = [...new Set(ff.items.map((it) => it.board.ats))];
    fromFiles.push(ff);
    if (!ff.ok) {
      console.error(`boards from ${spec.path} NOT used (${ff.reason}) - fetching as usual`);
      continue;
    }
    boards = boards.filter((b) => !ff.ats.includes(b.ats));
    console.error(`boards from ${spec.path}: ${ff.items.length} boards (${ff.ats.join(', ')}, built ${ff.end.built_at}) - not fetched in this build`);
    for (const [a, n] of Object.entries(ff.dropped || {})) console.error(`boards from ${spec.path}: ${a} left out (${n} boards; too few or older than ${spec.maxAgeH} h) - fetched as usual`);
    for (const it of ff.items) {
      await writer.addBoard(it.board, it.name, it.jobs);
      const st = stats.by_ats[it.board.ats] || (stats.by_ats[it.board.ats] = { boards: 0, jobs: 0, failed: 0, source: 'boards-from', fetched: ff.end.built_at_by_ats?.[it.board.ats] || ff.end.built_at });
      st.boards += 1;
      st.jobs += it.jobs.length;
      stats.ok += 1;
    }
    for (const a of ff.ats) givenByFile.add(a);
    ff.items = []; // free the memory
  }
  console.error(`building index from ${boards.length} boards -> ${args.out}`);
  const failures = [];
  const queues = new Map();
  for (const b of boards) (queues.get(b.ats) || queues.set(b.ats, []).get(b.ats)).push(b);
  for (const a of ['workday', 'oracle', ...FEED_ATS]) if (queues.has(a)) queues.set(a, rotateDaily(queues.get(a)));
  if (args['last-read'] && queues.has('workday')) {
    // last._tried: the last try of a site that gave nothing to store (refused, no open job), so that it waits its turn
    // like a site that was read, instead of being first again every day.
    let last = {};
    try { last = JSON.parse(await readFile(args['last-read'], 'utf8')); } catch (e) { console.error(`--last-read ${args['last-read']} not used (${e.message})`); }
    queues.set('workday', oldestFirst(queues.get('workday'), latestOf(last, last._tried)));
  }
  // JazzHR / Pinpoint: cached state from earlier nights, tonight's JazzHR sitemaps, read order + carry-over.
  const hosted = {};
  const hostedCfg = {
    refreshDays: Number(args['jazzhr-refresh-days']) || 7,
    carryDays: Number(args['hosted-carry-days']) || 3,
    maxDetails: { jazzhr: Number(args['jazzhr-max-details']) || 0, pinpoint: Number(args['pinpoint-max-details']) || 0, paylocity: Number(args['paylocity-max-details']) || 0 },
    carryDaysOf: (a) => (a === 'paylocity' ? (/^\d+(\.\d+)?$/.test(args['paylocity-carry-days']) ? Number(args['paylocity-carry-days']) : 7) : hostedCfg.carryDays),
  };
  /** Load a JazzHR / Pinpoint queue's state + (JazzHR) tonight's sitemaps -> its read order. Runs inside that queue, so the
   * sitemap download never delays the other platforms. */
  async function prepareHosted(a, list) {
    const state = await loadHosted(a);
    if (a === 'paylocity') state.tried ||= {};
    const ts = Date.now();
    const live = a === 'jazzhr' ? await jazzSitemaps(Number(args['jazzhr-sitemaps'])) : null;
    if (a === 'jazzhr') console.error(`  jazzhr sitemaps read in ${((Date.now() - ts) / 1000).toFixed(0)}s`);
    const { order, carry, unchanged } = planHosted(a, list, state, live, hostedCfg);
    hosted[a] = { state, live, carry, unchanged, pass2: [], carried_unchanged: carry.length, carried_boards: 0, carried_jobs: 0, sitemap_boards: live ? live.size : null };
    console.error(`  ${a}: ${order.length} boards to read, ${carry.length} unchanged boards carried over${live ? ` (sitemaps: ${live.size} companies)` : ''}`);
    return order;
  }
  /** Cached jobs of a board (with cached job-page details), for a board not read tonight; [] when too old. */
  const carriedJobs = (a, b, { requireFresh = true } = {}) => {
    const h = hosted[a];
    const cached = h?.state.boards[String(b.token).toLowerCase()];
    if (!cached || (requireFresh && (Date.now() - Date.parse(cached.fetched_at || 0)) / 86400000 > hostedCfg.carryDaysOf(a))) return null;
    // Drop jobs that left the sitemaps since the board was read (closed); jobs the sitemaps never listed stay.
    const ids = h.live?.get(String(b.token).toLowerCase()) || new Set();
    const listedThen = new Set(cached.sm || []);
    const jobs = cached.jobs.filter((j) => !h.live || ids.has(jazzId(j)) || !listedThen.has(jazzId(j)))
      .map((j) => mergeJobDetail(j, detailOf(a, h.state.details, j.job_id)));
    return { name: cached.name, jobs };
  };
  // Per-queue time budgets: no new board of that platform after this point (each runs in parallel with the others).
  const queueEndsAt = {
    workday: t0 + (Number(args['workday-budget-min']) || 85) * 60000,
    jazzhr: t0 + (Number(args['jazzhr-budget-min']) || 80) * 60000,
    pinpoint: t0 + (Number(args['pinpoint-budget-min']) || 30) * 60000,
    personio: t0 + (Number(args['personio-budget-min']) || 45) * 60000,
    teamtailor: t0 + (Number(args['teamtailor-budget-min']) || 45) * 60000,
    ...(args.oracle ? { oracle: t0 + (Number(args['oracle-budget-min']) || 60) * 60000 } : {}),
  };
  // Paylocity: its lists stop at queueEndsAt.paylocity (--paylocity-list-budget-min), its job pages (pass 2) at plCfg.endsAt.
  const plCfg = { endsAt: t0 + (Number(args['paylocity-budget-min']) || 60) * 60000, gapMs: Math.max(PAYLOCITY_MIN_GAP_MS, Number(args['paylocity-gap-ms']) || 0) };
  if (args.paylocity) queueEndsAt.paylocity = Math.min(plCfg.endsAt, t0 + (Number(args['paylocity-list-budget-min']) || 35) * 60000);
  const fetchBudgetMin = Number(args['fetch-budget-min']) || 0;
  if (fetchBudgetMin > 0) {
    for (const a of queues.keys()) queueEndsAt[a] = Math.min(queueEndsAt[a] ?? Infinity, t0 + fetchBudgetMin * 60000);
    plCfg.endsAt = Math.min(plCfg.endsAt, t0 + fetchBudgetMin * 60000);
  }
  /** When pass 2 (job pages) of a JazzHR / Pinpoint / Paylocity queue ends. */
  const pagesEndAt = (a) => (a === 'paylocity' ? plCfg.endsAt : queueEndsAt[a]);
  const queueDone = (a) => { (stats.queue_minutes ||= {})[a] = Math.round((Date.now() - t0) / 6000) / 10; };
  const wdCfg = {
    maxJobs: Number(args['workday-max-jobs']) || 300,
    siteBudgetMs: (Number(args['workday-site-budget-s']) || 90) * 1000,
    endsAt: queueEndsAt.workday,
    keepPages: args['workday-keep-pages'],
    refusalBudget: Number(args['workday-refusal-budget']) || 0,
    quickRepeat: args['workday-quick-repeat'],
  };
  const wdDeadline = { hasTimeFor: () => Date.now() < wdCfg.endsAt };
  const orCfg = { maxJobs: Number(args['oracle-max-jobs']) || 2000, siteBudgetMs: (Number(args['oracle-site-budget-s']) || 120) * 1000 };
  const orDeadline = { hasTimeFor: () => Date.now() < queueEndsAt.oracle };
  // Oracle pods with sites still to read: host -> { left: sites not read yet, sites: [{ board, name, jobs }] }.
  const oraclePods = new Map();
  for (const b of queues.get('oracle') || []) {
    const h = boardHost(b);
    (oraclePods.get(h) || oraclePods.set(h, { left: 0, sites: [] }).get(h)).left += 1;
  }
  /** Add a pod's sites to the index (each requisition once). Called when its last site was read, or at the end of the queue. */
  const flushPod = async (host) => {
    const pod = oraclePods.get(host);
    if (!pod) return;
    oraclePods.delete(host);
    const s = stats.by_ats.oracle;
    for (const m of mergeOraclePod(pod.sites)) {
      s.shared_between_sites = (s.shared_between_sites || 0) + m.read - m.jobs.length;
      if (!m.jobs.length) continue;
      addLock = addLock.then(() => writer.addBoard(m.board, m.name, m.jobs));
      await addLock;
      s.jobs += m.jobs.length;
    }
  };
  const robotsCache = new Map();
  const busyHosts = new Set();
  const hostOf = (b) => String(b.token).split('/')[0].toLowerCase();
  let addLock = Promise.resolve();
  let done = 0;

  // Himalayas: one more parallel reader with its own budget (and the overall --fetch-budget-min).
  let himalayas = null;
  const himalayasRead = args.himalayas && !skip.has('himalayas') ? (async () => {
    const budget = Math.min(Number(args['himalayas-budget-min']) || 120, fetchBudgetMin || Infinity);
    himalayas = await readHimalayas(writer, { endsAt: t0 + budget * 60000, gapMs: Number(args['himalayas-gap-ms']) || 1000,
      maxPages: Number(args['himalayas-max-pages']) || 0, getJson: args.transport === 'curl' ? curlJson : fetchJson });
    await writer.addAggregated('himalayas', [], { complete: himalayas.complete, pages: himalayas.pages, listed_total: himalayas.total, stop_reason: himalayas.stop_reason });
    console.error(`  himalayas: ${himalayas.jobs} jobs from ${himalayas.pages} pages in ${himalayas.seconds}s (${himalayas.stop_reason})`);
  })() : null;

  await Promise.all([himalayasRead, ...[...queues.entries()].map(async ([ats, queued]) => {
    const list = HOSTED_ATS.has(ats) ? await prepareHosted(ats, queued) : queued;
    let pol = POLICY[ats] || { workers: 2, gapMs: 500 };
    if (ats === 'workday') pol = { workers: Number(args['workday-workers']) || pol.workers, gapMs: Number(args['workday-gap-ms']) || pol.gapMs };
    if (ats === 'paylocity') pol = { workers: pol.workers, gapMs: plCfg.gapMs };
    const wait = pacer(pol.gapMs);
    let next = 0;
    const getJson = args.transport === 'curl' ? curlJson : fetchJson;
    const limits = ats === 'oracle' ? { retries: 2, timeoutMs: 60000, minDelayMs: 2000 } : { retries: 3, timeoutMs: 180000, minDelayMs: 2000 };
    const politeFetchJson = async (url, opts) => { await wait(); return getJson(url, { ...opts, ...limits }); };
    const politeFetchText = async (url) => { throw new Error(`name from boards.json, not ${url}`); };
    // robots.txt and feeds of the career-site platforms, paced with the platform's other requests.
    const politeGetText = async (url, opts) => { await wait(); return getText(url, opts); };
    let pauseUntil = 0; // rate-limit cooldown of this ATS's queue (all workers wait)
    let refusedAnswers = 0; // every refused answer of this queue, quick repeats included (Workday)
    let cooldowns = 0; // pauses in a row without a successful board in between
    let stopped = false; // circuit breaker tripped: no more boards of this ATS tonight
    const tries = new Map(); // board -> rate-limited attempts
    let okStreak = 0; // successful boards since the last 429 (or the last speed-up)
    let refusedInRow = 0; // Oracle: sites that answered 403 (robots.txt or data) without a success in between
    let failedInRow = 0; // Paylocity: companies in a row whose list gave an error (not: no such company)
    const ok429 = () => {
      refusedInRow = 0;
      failedInRow = 0;
      cooldowns = 0;
      okStreak += 1;
      if (okStreak >= RATE_LIMIT.speedUpAfter && wait.gap() > pol.gapMs) { okStreak = 0; wait.fast(); }
    };
    /** A request of this queue was refused (HTTP 429): count it; unless a pause is running, pause the queue and slow the pacing. */
    const refused = (e, s) => {
      okStreak = 0;
      s.rate_limited = (s.rate_limited || 0) + 1;
      if (e.retryAfterMs > RATE_LIMIT.stopRetryAfterMs) {
        stopped = true;
        console.error(`  ${ats}: HTTP 429 with Retry-After ${Math.round(e.retryAfterMs / 1000)} s - stopping this ATS for tonight`);
      } else if (pauseUntil <= Date.now()) {
        cooldowns += 1;
        const base = Math.min(RATE_LIMIT.maxCooldownMs, RATE_LIMIT.firstCooldownMs * 2 ** (cooldowns - 1));
        pauseUntil = Date.now() + Math.max(base, e.retryAfterMs || 0);
        const gap = wait.slow();
        s.cooldowns = (s.cooldowns || 0) + 1;
        s.gap_ms = gap;
        console.error(`  ${ats}: HTTP 429 (${e.robots ? 'robots.txt' : 'data'}) - pause ${Math.round((pauseUntil - Date.now()) / 1000)} s, then ${gap} ms between requests`);
      }
    };
    // keepPages: the queue is over when its time is up, its refusal budget is spent or the circuit breaker tripped.
    const queueOver = () => stopped || cooldowns > RATE_LIMIT.maxCooldowns || Boolean(queueEndsAt[ats] && Date.now() >= queueEndsAt[ats]);
    const waitForPause = async () => {
      while (!queueOver() && pauseUntil > Date.now()) await sleep(Math.min(pauseUntil, queueEndsAt[ats] || Infinity) - Date.now());
    };
    /** One Workday request, paced, its answers counted per comparison group and data centre (by_ats.workday.answers). */
    const askWorkday = (b, s, kind, once) => async (url, opts) => {
      await wait();
      if (stopped) throw Object.assign(new Error('the queue has ended'), { ended: true, counted: true });
      const h = hostOf(b);
      const repeatOn = wdCfg.quickRepeat === 'ab' ? abArm(h) === 'on' : wdCfg.quickRepeat !== 'off';
      const A = ((s.answers ||= {})[repeatOn ? 'repeat' : 'no_repeat'] ||= {})[`${h.split('.')[1] || '?'} ${kind}`] ||= { asked: 0, refused_first: 0, repeats: 0, repeats_ok: 0, refused: 0, other_errors: 0 };
      return askWithRepeats(() => once(url, opts), { repeats: kind === 'robots' ? (opts?.retries ?? 2) : 3, repeatRefused: repeatOn, repeat403: kind !== 'robots', over: queueOver,
        onAnswer: ({ again, refused: no, ok }) => {
          if (again) { A.repeats += 1; if (ok) A.repeats_ok += 1; } else A.asked += 1;
          if (no) {
            A.refused += 1;
            if (!again) A.refused_first += 1;
            refusedAnswers += 1;
            s.refused_answers = refusedAnswers;
            if (wdCfg.refusalBudget && refusedAnswers >= wdCfg.refusalBudget && !stopped) {
              stopped = true;
              s.stopped_by = 'refusal budget';
              s.stopped_after_min = Math.round((Date.now() - t0) / 6000) / 10;
              console.error(`  workday: ${refusedAnswers} refused answers, the run's budget - no further request`);
            }
          } else if (!ok) A.other_errors += 1;
        } });
    };
    /** Boards not reached tonight keep their last read (<= the carry days old, JazzHR jobs filtered by tonight's sitemaps). */
    const carryRest = async (rest) => {
      for (const b of rest) {
        const c = carriedJobs(ats, b, { requireFresh: !hosted[ats].unchanged.has(String(b.token).toLowerCase()) });
        if (!c?.jobs.length) continue;
        addLock = addLock.then(() => writer.addBoard({ ats: b.ats, token: b.token }, c.name || b.name || b.token, c.jobs));
        await addLock;
        hosted[ats].carried_boards += 1;
        hosted[ats].carried_jobs += c.jobs.length;
      }
    };
    await Promise.all(Array.from({ length: pol.workers }, async () => {
      while (next < list.length) {
        if (!stopped && pauseUntil > Date.now() && !(queueEndsAt[ats] && Date.now() >= queueEndsAt[ats])) {
          await sleep(Math.min(pauseUntil, queueEndsAt[ats] || Infinity) - Date.now());
          continue;
        }
        if (queueEndsAt[ats] && Date.now() >= queueEndsAt[ats]) {
          const rest = list.slice(next);
          next = list.length; // claim the rest before any await (the other workers stop here)
          stats.skipped_budget = (stats.skipped_budget || 0) + rest.length;
          (stats.skipped_budget_by_ats ||= {})[ats] = (stats.skipped_budget_by_ats[ats] || 0) + rest.length;
          console.error(`  ${ats}: time budget spent - skipping its remaining ${rest.length} boards this build`);
          if (HOSTED_ATS.has(ats)) await carryRest(rest);
          break;
        }
        if (stopped || cooldowns > RATE_LIMIT.maxCooldowns) {
          const rest = list.slice(next);
          next = list.length; // claim the rest before any await (the other workers stop here)
          if (rest.length) {
            stats.skipped_rate_limited = (stats.skipped_rate_limited || 0) + rest.length;
            (stats.skipped_rate_limited_by_ats ||= {})[ats] = (stats.skipped_rate_limited_by_ats[ats] || 0) + rest.length;
            console.error(`  ${ats}: ${stats.by_ats[ats]?.stopped_by || (stopped ? 'stopped' : `still rate-limited after ${RATE_LIMIT.maxCooldowns} pauses`)} - skipping its remaining ${rest.length} boards this build`);
          }
          stopped = true;
          if (ats === 'paylocity') await carryRest(rest); // stopped tonight: the companies not asked keep their last list
          break;
        }
        if (ONE_PER_HOST.has(ats)) {
          // One site at a time per Workday host (tenant) / Oracle pod: take the next site whose host is idle.
          let i = next;
          while (i < list.length && busyHosts.has(hostOf(list[i]))) i += 1;
          if (i === list.length) { await new Promise((r) => setTimeout(r, 200)); continue; }
          [list[next], list[i]] = [list[i], list[next]];
        }
        const b = list[next];
        next += 1;
        const host = ONE_PER_HOST.has(ats) ? hostOf(b) : null;
        if (host) busyHosts.add(host);
        const board = { ats: b.ats, token: b.token, ...(b.region ? { region: b.region } : {}) };
        const s = stats.by_ats[ats] || (stats.by_ats[ats] = { boards: 0, jobs: 0, failed: 0 });
        const bt0 = Date.now();
        // --workday-keep-pages: the site is read in stretches of the per-site time limit until its cap or end, and a
        // refused request keeps the pages read so far (keepPages).
        const site = ats === 'workday' && wdCfg.keepPages ? { pages: 0, asked: false, refused: 0, gaveUp: false } : null;
        // (fetchText reads only robots.txt here: rule R1 is unchanged, no page is asked for before robots.txt answered 2xx.)
        const keep = (fn, isPage) => keepPages(fn, site, { onRefused: (e) => refused(isPage ? e : Object.assign(e, { robots: true }), s),
          waitForPause, over: queueOver, maxRetries: RATE_LIMIT.retriesPerBoard, isPage, stretchMs: wdCfg.siteBudgetMs });
        const askPage = askWorkday(b, s, 'jobs', (url, opts) => getJson(url, { ...opts, retries: 0, timeoutMs: 180000, maxRetryAfterMs: 0 }));
        const askRobots = askWorkday(b, s, 'robots', (url, opts) => getText(url, { ...opts, retries: 0 }));
        /** Per comparison group: what became of the sites (by_ats.workday.sites). Also remembers a try with nothing to store. */
        const siteDone = (k, jobsN = 0) => {
          if (ats !== 'workday') return;
          const g = wdCfg.quickRepeat === 'ab' ? abArm(host) === 'on' : wdCfg.quickRepeat !== 'off';
          const S = ((s.sites ||= {})[g ? 'repeat' : 'no_repeat'] ||= {})[host.split('.')[1] || '?'] ||= { stored_full: 0, stored_cut: 0, no_jobs: 0, refused: 0, failed: 0, jobs: 0, pages: 0 };
          S[k] += 1;
          S.jobs += jobsN;
          S.pages += site?.pages || 0;
          if (emit && !k.startsWith('stored')) emit.tried[`workday:${b.token}`] = new Date().toISOString();
        };
        try {
          // robots.txt is fetched once per host (shared cache across workers): count it for the board that needed it.
          const newHost = ROBOTS_ATS.has(ats) && !robotsCache.has(boardHost(board));
          const hs = hosted[ats]?.state;
          const known = hs ? { get: (id) => detailOf(ats, hs.details, id) } : null;
          const r = await fetchBoard(board, HOSTED_ATS.has(ats)
            ? { fetchText: politeGetText, skipName: true, robotsCache, robotsAgent: ROBOTS_AGENT, feedTimeoutMs: 90000,
              maxDetails: 0, knownDetails: known } // job pages in pass 2, after every board's list
            : ats === 'workday'
            ? { fetchJson: site ? keep(askPage, true) : askPage, fetchText: site ? keep(askRobots, false) : askRobots,
              skipName: true, maxJobs: wdCfg.maxJobs, budgetMs: site ? Infinity : wdCfg.siteBudgetMs,
              deadline: wdDeadline, robotsCache, robotsAgent: ROBOTS_AGENT }
            : ats === 'oracle' // boards.json holds resolved site numbers + names (validate_boards.py): no page request here
            ? { fetchJson: politeFetchJson, fetchText: politeGetText, skipName: true, maxJobs: orCfg.maxJobs, budgetMs: orCfg.siteBudgetMs,
              deadline: orDeadline, robotsCache, robotsAgent: ROBOTS_AGENT }
            : FEED_ATS.has(ats)
              ? { fetchText: politeGetText, skipName: true, robotsCache, robotsAgent: ROBOTS_AGENT, feedTimeoutMs: 90000,
                maxJobs: Number(args['teamtailor-max-jobs']) || 1000 }
              : { fetchJson: politeFetchJson, fetchText: politeFetchText });
          if (ROBOTS_ATS.has(ats)) {
            // Per-board cost: requests (feed / list pages + robots.txt fetches of new hosts) and wall time.
            s.requests = (s.requests || 0) + (r.pages ?? r.requests ?? 0) + (newHost ? 1 : 0);
            s.seconds = Math.round(((s.seconds || 0) + (Date.now() - bt0) / 1000) * 10) / 10;
            if (ONE_PER_HOST.has(ats)) s.listed_total = (s.listed_total || 0) + (r.total || 0);
            if (r.truncated) s.truncated = (s.truncated || 0) + 1;
          }
          if (hs) {
            s.jobs_robots_dropped = (s.jobs_robots_dropped || 0) + r.robots_dropped;
            const tok = String(b.token).toLowerCase();
            if (hs.tried) hs.tried[tok] = new Date().toISOString();
            // Paylocity: a list page that names no company takes the name validation stored (never the GUID).
            if (ats === 'paylocity' && !r.company_name) r.jobs = r.jobs.map((j) => ({ ...j, company_name: b.name || j.company_name }));
            if (r.jobs.length) {
              // The list result, without the description when the job page holds it (JazzHR: kept in details).
              hs.boards[tok] = { name: r.company_name || b.name || b.token, fetched_at: r.jobs[0].fetched_at,
                ...(hosted[ats].live ? { sm: [...(hosted[ats].live.get(tok) || [])] } : {}),
                jobs: r.jobs.map((j) => ({ ...j, description_text: JOB_PAGE_ATS.includes(ats) ? null : (j.description_text || '').slice(0, 1500) || null })) };
              hosted[ats].pass2.push({ board, name: r.company_name || b.name || b.token, jobs: r.jobs, read: true });
            } else { delete hs.boards[tok]; stats.empty += 1; }
            ok429();
            continue;
          }
          const name = r.company_name || b.name || b.token;
          // Personio: a position's own <subcompany> stays; otherwise the directory name replaces the token.
          const own = (j) => ats === 'personio' && j.company_name && j.company_name !== String(b.token);
          const jobs = r.jobs.map((j) => ({ ...j, company_name: r.company_name || own(j) ? j.company_name : name }));
          if (ats === 'oracle') {
            // Counted as read now; its jobs are added (and counted) with the pod's other sites, see flushPod().
            oraclePods.get(boardHost(board)).sites.push({ board, name, jobs, read: jobs.length });
            if (jobs.length) { stats.ok += 1; s.boards += 1; } else { stats.empty += 1; }
            ok429();
            continue;
          }
          // Workday: `full` = read to the site's end or to its job cap (not cut by time, the queue's end or refusals).
          const meta = ats === 'workday' ? { full: !site?.gaveUp && !(r.truncated && (r.pages || 0) * WORKDAY.pageSize < wdCfg.maxJobs) } : null;
          addLock = addLock.then(() => writer.addBoard(board, name, jobs, meta));
          await addLock;
          if (jobs.length) { stats.ok += 1; s.boards += 1; s.jobs += jobs.length; } else { stats.empty += 1; }
          siteDone(!jobs.length ? 'no_jobs' : meta?.full ? 'stored_full' : 'stored_cut', jobs.length);
          // A site that stopped on refusals is stored with the pages it has, but it is no sign that Workday answers
          // again: like a refused board before, it neither ends the row of pauses (they keep doubling) nor counts
          // towards speeding up.
          if (!site?.gaveUp) ok429();
        } catch (e) {
          if (site?.notAsked || (site?.gaveUp && !site.refused && !site.pages)) { s.not_asked = (s.not_asked || 0) + 1; continue; } // the queue ended before it gave anything: neither read nor refused
          if (!(ats === 'workday' && e.status === 429 && !site && (tries.get(b) || 0) < RATE_LIMIT.retriesPerBoard)) siteDone(site?.gaveUp || e.status === 429 ? 'refused' : 'failed');
          if (ats === 'paylocity') {
            // One host for every company. A refused request (HTTP 403 / 429, robots.txt or list) ends the queue for the
            // night at once: nothing is repeated, no pause-and-go-on. So do several companies in a row whose list gave
            // an error or a page that is not a list (a block page, a maintenance page, a redirect elsewhere): the
            // platform is not answering as it should. "No such company" (HTTP 404, gone) is a normal answer, and so is a
            // robots.txt that was read and disallows our paths (R1: every company is then forgotten, without a request).
            // After a stop the companies not asked keep their last list for --paylocity-carry-days (nothing is read).
            if (hosted[ats]?.state.tried && !e.notAsked) hosted[ats].state.tried[String(b.token).toLowerCase()] = new Date().toISOString();
            const no = e.status === 403 || e.status === 429 || (e.robots && /\bHTTP (?:403|429)\b/.test(e.message));
            if (e.gone || (e.robots && !e.transient && !no)) failedInRow = 0; else failedInRow += 1;
            if (no) s.refused = (s.refused || 0) + 1;
            if (!stopped && (no || failedInRow >= PAYLOCITY_STOP_AFTER_FAILURES)) {
              stopped = true;
              s[no ? 'stopped_refused' : 'stopped_failing'] = true;
              s.stopped_by = no ? `HTTP ${e.status || e.message.match(/\bHTTP (\d{3})\b/)?.[1]} (${e.robots ? 'robots.txt' : 'list'}): refused, nothing repeated` : `${failedInRow} companies in a row failed (${e.failureClass || 'error'})`;
              console.error(`  ${ats}: ${s.stopped_by} - no further Paylocity request tonight`);
            }
          } else if (e.status === 429) {
            // keepPages, the site gave up: its refusals were counted and waited out in keepPages (feed.js rethrows a
            // refused robots.txt as a new error, so the site's own flag is what tells). Not put back in the queue.
            const counted = Boolean(e.counted || site?.gaveUp);
            if (!counted) refused(e, s);
            const n = (tries.get(b) || 0) + 1;
            tries.set(b, n);
            if (!stopped && !counted && n <= RATE_LIMIT.retriesPerBoard) {
              list.push(b); // read it again after the pause
              s.requeued = (s.requeued || 0) + 1;
              if (ats === 'oracle') oraclePods.get(boardHost(board)).left += 1;
              continue;
            }
          }
          if (ats === 'oracle' && (e.status === 403 || (e.robots && /\bHTTP 403\b/.test(e.message)))) {
            // One customer's pod may refuse us (that pod is skipped). Many different ones in a row = Oracle itself does: stop.
            s.refused = (s.refused || 0) + 1;
            refusedInRow += 1;
            if (refusedInRow >= RATE_LIMIT.stopAfterRefusals && !stopped) {
              stopped = true;
              s.stopped_refused = true;
              console.error(`  ${ats}: ${refusedInRow} sites in a row answered HTTP 403 - stopping this ATS for tonight`);
            }
          }
          if (hosted[ats]) {
            // Gone (404/410) or disallowed: forget it. A transient failure keeps last night's jobs (carry-over rules).
            const tok = String(b.token).toLowerCase();
            if ((e.robots && !e.transient) || e.status === 404 || e.status === 410) delete hosted[ats].state.boards[tok];
            else {
              const c = carriedJobs(ats, b);
              if (c?.jobs.length) {
                addLock = addLock.then(() => writer.addBoard(board, c.name || b.name || b.token, c.jobs));
                await addLock;
                hosted[ats].carried_boards += 1;
                hosted[ats].carried_jobs += c.jobs.length;
              }
            }
          }
          if (e.robots) {
            // robots.txt disallows (or could not be read: 429 / 5xx / unreachable): the feed / site was never called
            s.skipped_robots = (s.skipped_robots || 0) + 1;
            const why = e.message.replace(/^.*skipped: /, '').replace(/disallows \/.*$/, 'disallows a path we read');
            s.robots_reasons ||= {};
            s.robots_reasons[why] = (s.robots_reasons[why] || 0) + 1;
          }
          stats.failed += 1;
          s.failed += 1;
          failures.push({ ats, token: b.token, status: e.status ?? null, failure_class: e.failureClass || 'unknown' });
        } finally {
          if (host) busyHosts.delete(host);
          if (ats === 'oracle') {
            const pod = oraclePods.get(boardHost(board));
            pod.left -= 1;
            if (!pod.left) await flushPod(boardHost(board));
          }
        }
        done += 1;
        if (done % 200 === 0) console.error(`  ${done}/${boards.length} boards, ${writer.rawJobs} jobs, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    }));
    if (ats === 'oracle') for (const h of [...oraclePods.keys()]) await flushPod(h); // pods the time budget cut short
    queueDone(ats);
    if (!HOSTED_ATS.has(ats)) return;
    // Pass 2 (JazzHR / Pinpoint): job pages of jobs not read on an earlier night, while the queue's budget lasts:
    // first the boards read tonight, then unchanged boards (sitemaps) that still have jobs without page data. Every
    // board is then added to the index, with or without new page data.
    const h = hosted[ats];
    const s = stats.by_ats[ats] || (stats.by_ats[ats] = { boards: 0, jobs: 0, failed: 0 });
    const known = { get: (id) => detailOf(ats, h.state.details, id) };
    const items = [...h.pass2];
    for (const b of h.carry) {
      const c = carriedJobs(ats, b, { requireFresh: false });
      if (c?.jobs.length) items.push({ board: { ats: b.ats, token: b.token }, name: c.name || b.name || b.token, jobs: c.jobs, read: false });
    }
    h.carry = [];
    const deadline = { hasTimeFor: (ms) => Date.now() + ms < pagesEndAt(ats) + (ats === 'paylocity' ? 0 : 60000) };
    let pagesStopped = false; // Paylocity: a job page was refused (HTTP 403 / 429)
    let k = 0;
    await Promise.all(Array.from({ length: pol.workers }, async () => {
      while (k < items.length) {
        const it = items[k];
        k += 1;
        let jobs = it.jobs;
        // Paylocity: no job page once a list (stopped) or a job page (pagesStopped) was refused or the lists kept failing.
        if (Date.now() < pagesEndAt(ats) && !(ats === 'paylocity' && (pagesStopped || stopped)) && hostedCfg.maxDetails[ats] > 0 && jobs.some((j) => !detailOf(ats, h.state.details, j.job_id))) {
          try {
            const p = await readJobPages(it.board, jobs, { fetchText: politeGetText, robotsCache, robotsAgent: ROBOTS_AGENT,
              maxDetails: hostedCfg.maxDetails[ats], knownDetails: known, deadline });
            s.requests = (s.requests || 0) + p.requests;
            s.job_pages_read = (s.job_pages_read || 0) + p.details.size;
            s.job_pages_failed = (s.job_pages_failed || 0) + p.details_failed;
            s.jobs_closed_on_page = (s.jobs_closed_on_page || 0) + p.closed;
            // Paylocity: the whole description is kept (`full`), it is what the index stores and the Actors deliver.
            for (const [id, d] of p.details) h.state.details[id] = STORED_ATS.has(ats) ? { ...compactDetail(d, true, Infinity), full: 1 } : compactDetail(d, JOB_PAGE_ATS.includes(ats));
            if (ats === 'paylocity' && p.refused && !pagesStopped) {
              pagesStopped = true;
              s.job_pages_refused = (s.job_pages_refused || 0) + 1;
              s.stopped_refused_pages = true;
              console.error(`  ${ats}: a job page answered HTTP ${p.refused} - no further Paylocity request tonight`);
            }
            for (const id of p.no_data) h.state.details[id] = {}; // page without JobPosting data: not read again
            if (p.closed) {
              const open = new Set(p.jobs.map((j) => j.job_id));
              const cb = h.state.boards[String(it.board.token).toLowerCase()];
              if (cb) cb.jobs = cb.jobs.filter((j) => open.has(j.job_id));
            }
            jobs = p.jobs;
          } catch (e) { /* job pages are an extra: the list stands */ }
        }
        if (!jobs.length) continue;
        addLock = addLock.then(() => writer.addBoard(it.board, it.name, jobs));
        await addLock;
        if (it.read) { stats.ok += 1; s.boards += 1; s.jobs += jobs.length; } else { h.carried_boards += 1; h.carried_jobs += jobs.length; }
      }
    }));
    queueDone(ats); // incl. pass 2
  })]);

  // Unchanged JazzHR boards (same live jobs in tonight's sitemaps, read < --jazzhr-refresh-days ago).
  const hostedReport = {};
  for (const [a, h] of Object.entries(hosted)) {
    for (const b of h.carry) {
      const c = carriedJobs(a, b, { requireFresh: false });
      if (!c?.jobs.length) continue;
      await writer.addBoard({ ats: b.ats, token: b.token }, c.name || b.name || b.token, c.jobs);
      h.carried_boards += 1;
      h.carried_jobs += c.jobs.length;
    }
    hostedReport[a] = { sitemap_companies: h.sitemap_boards, carried_unchanged: h.carried_unchanged, carried_boards: h.carried_boards,
      carried_jobs: h.carried_jobs, cache: await saveHosted(a, h.state) };
  }
  if (emit) {
    emit.gz.end(`${JSON.stringify({ _end: true, built_at: new Date().toISOString(), ats: Object.keys(stats.by_ats), boards: emit.boards, jobs: emit.jobs, empty: emit.empty, tried: emit.tried, by_ats: stats.by_ats })}\n`);
    await emit.done;
    console.error(`emitted ${emit.boards} boards / ${emit.jobs} jobs -> ${args['emit-boards']}`);
  }
  const fetchSec = (Date.now() - t0) / 1000;
  console.error(`fetched in ${fetchSec.toFixed(0)}s; deduping, sharding and compressing...`);
  const manifest = await writer.finish();
  const totalSec = (Date.now() - t0) / 1000;
  const report = {
    built_at: manifest.built_at,
    boards_in_input: boards.length,
    boards_with_jobs: stats.ok,
    boards_empty: stats.empty,
    boards_failed: stats.failed,
    boards_skipped_rate_limited: stats.skipped_rate_limited || 0,
    boards_skipped_budget: stats.skipped_budget || 0,
    workday_limits: { max_jobs_per_site: wdCfg.maxJobs, site_budget_s: wdCfg.siteBudgetMs / 1000, queue_budget_min: (wdCfg.endsAt - t0) / 60000,
      keep_pages: wdCfg.keepPages, refusal_budget: wdCfg.refusalBudget, quick_repeat: wdCfg.quickRepeat },
    oracle_limits: args.oracle ? { max_jobs_per_site: orCfg.maxJobs, site_budget_s: orCfg.siteBudgetMs / 1000 } : null,
    paylocity_limits: args.paylocity ? { gap_ms: plCfg.gapMs, max_new_job_pages_per_company: hostedCfg.maxDetails.paylocity, carry_days: hostedCfg.carryDaysOf('paylocity'),
      list_budget_min: (queueEndsAt.paylocity - t0) / 60000, queue_budget_min: (plCfg.endsAt - t0) / 60000, hold: Boolean(held) } : null,
    // --paylocity-hold: what was read and kept in the state file tonight without going into the index.
    paylocity_held: held,
    // Descriptions stored next to the shards (manifest.desc): jobs with a stored description, files, bytes, and the
    // jobs left out of the index because their page was not read yet.
    stored_descriptions: manifest.desc || null,
    queue_budget_min: Object.fromEntries(Object.entries(queueEndsAt).map(([a, at]) => [a, (at - t0) / 60000])),
    boards_skipped_budget_by_ats: stats.skipped_budget_by_ats || {},
    fetch_budget_min: fetchBudgetMin || null,
    queue_minutes: stats.queue_minutes || {}, // when each platform's queue finished (minutes after start): finds the slow one
    by_ats: stats.by_ats,
    hosted: hostedReport,
    // Himalayas read (requests, stop reason) + what the index kept of it (duplicates of employer boards left out).
    himalayas: himalayas ? { ...himalayas, ...Object.fromEntries(Object.entries(manifest.agg?.himalayas || {})
      .filter(([k]) => ['jobs', 'duplicates_within_source', 'duplicates_of_employer_boards', 'jobs_of_covered_employers', 'with_description', 'bytes'].includes(k))),
    shards: manifest.agg?.himalayas?.shards?.length ?? 0, desc_files: manifest.agg?.himalayas?.desc?.length ?? 0 } : null,
    // The first --boards-from file (the Mac file in both daily builds); further files in boards_from_more.
    boards_from: fromFiles.length ? fileReport(fromFiles[0]) : null,
    ...(fromFiles.length > 1 ? { boards_from_more: fromFiles.slice(1).map(fileReport) } : {}),
    jobs_before_dedupe: manifest.jobs_before_dedupe,
    jobs: manifest.jobs,
    shards: manifest.shards.length,
    codec: manifest.codec,
    total_bytes: manifest.bytes,
    raw_bytes: manifest.shards.reduce((a, s) => a + s.raw_bytes, 0),
    largest_shard_bytes: Math.max(0, ...manifest.shards.map((s) => s.bytes)),
    // Technology detection (companies_tech.json.gz): CPU ms inside addBoard + per-ATS share of jobs with a description.
    companies_tech: manifest.companies_tech_stats || null,
    fetch_seconds: Math.round(fetchSec),
    shard_seconds: Math.round(totalSec - fetchSec),
    total_seconds: Math.round(totalSec),
    failures_sample: failures.slice(0, 30),
  };
  await writeFile(join(resolve(args.out), 'build_report.json'), `${JSON.stringify(report, null, 1)}\n`);
  console.log(JSON.stringify(report, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
