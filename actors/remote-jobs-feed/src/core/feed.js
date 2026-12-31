// Run orchestration with injected I/O so tests can drive it end to end without Apify.
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createGunzip, createBrotliDecompress, gunzipSync } from 'node:zlib';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fetchJson as libFetchJson, FetchError } from '../lib/http.js';
import { compileSearch } from './filters.js';
import { compileKeyword } from './keywords.js';
import { TopK, rankCmp, newestCmp, compileLinePrefilter } from './rank.js';
import { createDeadline } from '../lib/deadline.js';
import {
  parseBoard, apiUrlFor, boardUrlFor, boardKey, dedupeJobs, atsOfUrl, parseJobDetail, detailUrlFor, DETAIL_ATS, oracleListUrl, oracleParts, isOracleSiteNumber,
  boardHost, robotsPathsFor, personioEnglishUrl, teamtailorPageUrl, ROBOTS_CHECKED_ATS, jobPathsFor, parseJobPage,
  mergeJobDetail, AGGREGATOR_SOURCES, JOB_PAGE_ATS, SINGLE_HOST_ATS, STORED_DESCRIPTION_ATS, paylocityGone, isPaylocityJobPage,
} from './transform.js';
import { selectShards, shardsForCompanies, INDEX_FORMAT, defaultApplyUrl, withAggregators } from './index_format.js';
import { clean, snippetOf, normKey } from './text.js';
import { robotsVerdict } from './robots.js';
import { enrichRow } from './enrich.js';

// Where the prebuilt jobs index is hosted (manifest.json + directory.json.gz + shards/).
// Placeholder until hosting is configured; overridable with the JOBS_INDEX_URL env var.
export const INDEX_BASE_URL = 'https://github.com/Neob001/data-portfolio/releases/download/jobs-index';

// Large, long-lived boards used when the index is unreachable, so the run still returns rows.
export const FALLBACK_BOARDS = [
  { ats: 'greenhouse', token: 'gitlab' },
  { ats: 'greenhouse', token: 'grafanalabs' },
  { ats: 'greenhouse', token: 'elastic' },
  { ats: 'greenhouse', token: 'canonical' },
  { ats: 'greenhouse', token: 'datadog' },
  { ats: 'greenhouse', token: 'cloudflare' },
  { ats: 'ashby', token: 'supabase' },
  { ats: 'ashby', token: 'posthog' },
  { ats: 'lever', token: 'acceldata' },
  { ats: 'workable', token: 'blueground' },
];

// Per-ATS fallback boards for a platform that FALLBACK_BOARDS does not cover (used when the index is
// unreachable or has no shard of the requested platform yet). Mid-size Workday sites (150-400 jobs, so
// 8-20 list pages each) keep the fallback run short.
export const EXTRA_FALLBACK_BOARDS = {
  workday: [
    { ats: 'workday', token: 'workday.wd5/Workday' },
    { ats: 'workday', token: 'crowdstrike.wd5/crowdstrikecareers' },
    { ats: 'workday', token: 'redhat.wd5/jobs' },
    { ats: 'workday', token: 'adobe.wd5/external_experienced' },
    { ats: 'workday', token: 'paypal.wd1/jobs' },
  ],
  // Career-site feeds: one request per board (+ robots.txt per host); mid-size boards (60-90 jobs, validated
  // 2026-10-14) with descriptions.
  personio: [
    { ats: 'personio', token: 'ommax' },
    { ats: 'personio', token: 'zollsoft' },
    { ats: 'personio', token: 'pmx' },
  ],
  teamtailor: [
    { ats: 'teamtailor', token: 'huaweiresearchcentergermanyaustria' },
    { ats: 'teamtailor', token: 'luminorbank' },
    { ats: 'teamtailor', token: 'ingeteam' },
  ],
  // Career pages / postings feeds (robots.txt per host first); boards with 15-300 open jobs (validated 2026-11-16).
  jazzhr: [
    { ats: 'jazzhr', token: 'brennancenter' },
    { ats: 'jazzhr', token: 'healthforce' },
    { ats: 'jazzhr', token: 'pitchup' },
  ],
  pinpoint: [
    { ats: 'pinpoint', token: 'nypl' },
    { ats: 'pinpoint', token: 'ymcaboston' },
    { ats: 'pinpoint', token: 'bmt' },
  ],
  // Oracle Recruiting Cloud career sites with 80-400 open jobs (checked 2026-12-16).
  oracle: [
    { ats: 'oracle', token: 'eglz.fa.us2/CX' },
    { ats: 'oracle', token: 'efpv.fa.us6/CX_1' },
    { ats: 'oracle', token: 'hckd.fa.us2/CX_1' },
  ],
};

// Workday CXS limits. The jobs endpoint rejects limit > 20 (HTTP 400) and reports at most total=2000.
export const WORKDAY = {
  pageSize: 20,
  maxJobsPerBoard: 2000, // live mode default cap per site (the index build sets its own, smaller cap)
  liveBoardBudgetMs: 150000, // stop paging one site after this long (newest jobs come first)
  pageReserveMs: 45000, // do not start another page with less than this left before the run deadline
  detailConcurrency: 2, // parallel job-detail calls for descriptions (all paced per ATS, see HOST_GAP_MS)
};
// Oracle Recruiting Cloud: the list resource answers up to 200 jobs per request (checked 2026-12-16; a 2,000-job site is
// ten requests). Pods answer slowly (1-13 s for a full page), so one request at a time per site, newest jobs first.
export const ORACLE = {
  pageSize: 200, maxJobsPerBoard: 2000, liveBoardBudgetMs: 150000, pageReserveMs: 60000,
  detailHosts: 12, // description calls in flight over all pods, at most WORKDAY.detailConcurrency of them per pod
};
// Teamtailor /jobs.rss pages: 100 items each, next ones at ?offset=N. Live mode reads up to 2,000 jobs per site
// (the index build sets its own cap); a page that adds no new job ends the paging (offset ignored).
export const TEAMTAILOR = { pageSize: 100, maxJobsPerBoard: 2000, pageReserveMs: 20000 };
// JazzHR / Pinpoint: the list (career page / postings.json) is one request; each job page (JSON-LD JobPosting:
// posted date, and for JazzHR the description) is one more. Live mode reads up to `liveMaxDetails` job pages
// per board, one at a time; the index build passes its own cap and a cache of pages read on earlier nights.
export const HOSTED = { liveMaxDetails: 25, detailReserveMs: 20000, detailTimeoutMs: 30000 };

// robots.txt product token we answer to (our User-Agent below starts with it).
export const ROBOTS_AGENT = 'factpipe-jobs-feed';

const UA = 'Mozilla/5.0 (compatible; factpipe-jobs-feed/1.0; +https://apify.com/factpipe)';

export const OUTPUT_FIELDS = [
  'job_id', 'title', 'company_name', 'company_board', 'ats', 'department', 'team', 'employment_type', 'seniority',
  'workplace_type', 'locations', 'country_codes', 'remote', 'salary_min', 'salary_max', 'salary_currency',
  'salary_period', 'salary_source', 'years_experience_min', 'visa_sponsorship', 'posted_at', 'updated_at', 'apply_url',
  'job_url', 'description_text', 'description_snippet', 'description_status', 'duplicate_sources', 'match_score',
  'matched_in', 'source_url', 'fetched_at',
];

/**
 * Output row. description_status: included | not_requested | unavailable (live fetch failed / empty).
 * match_score / matched_in: keyword relevance (rank.js), null when the run has no keywords.
 * Enrichment (enrich.js, deterministic): seniority from the title on every row; salary from the text
 * (salary_source "description"), years_experience_min and visa_sponsorship only when the full
 * description was read (includeDescription, or live mode where the board read returns it anyway).
 */
export function toOutput(job, includeDescription) {
  const row = {};
  for (const k of OUTPUT_FIELDS) row[k] = job[k] === undefined ? null : job[k];
  for (const k of ['locations', 'country_codes', 'duplicate_sources']) if (!Array.isArray(row[k])) row[k] = [];
  // Structured level / experience from the ATS (Personio) back up the title / description rules.
  enrichRow(row, row.description_text, { seniority: job.seniority_hint ?? null, yearsMin: job.years_experience_hint ?? null });
  if (!includeDescription) {
    row.description_text = null;
    row.description_status = 'not_requested';
  } else {
    row.description_status = row.description_text ? 'included' : 'unavailable';
  }
  return row;
}

/**
 * Slim index record + its shard's board header -> job object with every output field.
 * Header keys are boardKey()s, so EU Lever boards are "lever:eu:<token>". `builtAt` backs up a
 * missing header timestamp (fetched_at must be a string in the dataset schema).
 */
export function expandIndexRecord(rec, boards, builtAt = null) {
  const token = String(rec.company_board).toLowerCase();
  // Aggregator shards have one header entry for the whole source ("<source>:*").
  const b = boards[`${rec.ats}:${token}`] || boards[`${rec.ats}:eu:${token}`] || boards[`${rec.ats}:*`] || {};
  const board = { ats: rec.ats, token: b.t || rec.company_board, ...(b.r ? { region: b.r } : {}) };
  return {
    ...rec,
    apply_url: rec.apply_url || defaultApplyUrl(rec.ats, rec.job_url),
    duplicate_sources: rec.duplicate_sources || [],
    description_text: null,
    kw: b.kw ? `${rec.kw || ''} ${b.kw}` : (rec.kw || ''),
    source_url: apiUrlFor(board),
    fetched_at: b.f || builtAt || null,
    _board: board,
  };
}

/** Date the incremental tracker orders jobs by (YYYY-MM-DD). Undated jobs sort first, i.e. "old". */
export const trackDate = (job) => (job.posted_at || job.updated_at || '1970-01-01').slice(0, 10);

// ------------------------------------------------------------------ default I/O
const isLocal = (base) => base.startsWith('file://') || base.startsWith('/') || /^[A-Za-z]:\\/.test(base);
const localPath = (base, rel) => (base.startsWith('file://') ? fileURLToPath(`${base.replace(/\/$/, '')}/${rel}`) : `${base.replace(/\/$/, '')}/${rel}`);

/** retry404: keep retrying a 404 (manifest.json is briefly missing while the nightly publish swaps it). */
export async function readIndexFile(base, rel, { timeoutMs = 30000, attempts = 3, retry404 = false } = {}) {
  if (isLocal(base)) return readFile(localPath(base, rel));
  let last;
  for (let a = 0; a < attempts; a += 1) {
    if (a) await new Promise((r) => setTimeout(r, 1000 * a));
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/${rel}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404) throw new FetchError(`HTTP 404 for index file ${rel}`, 'http_error', 404);
      if (!res.ok) throw new FetchError(`HTTP ${res.status} for index file ${rel}`, res.status >= 500 ? 'site_down' : 'http_error', res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      last = e;
      if (e.status === 404 && !retry404) break;
    }
  }
  throw last;
}

/**
 * Async iterator over the lines of a brotli (.br) or gzip (.gz) JSONL shard, streamed (bounded memory).
 * A download that stalls for `stallMs` (no bytes) is aborted, so the caller can retry it quickly.
 */
export async function* streamShardLines(base, rel, { timeoutMs = 120000, stallMs = 20000 } = {}) {
  let source;
  let timer = null;
  if (isLocal(base)) {
    source = createReadStream(localPath(base, rel));
  } else {
    const stall = new AbortController();
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(new FetchError(`shard ${rel} stalled for ${stallMs / 1000} s`, 'timeout')), stallMs);
    };
    arm();
    let res;
    try {
      res = await fetch(`${base.replace(/\/$/, '')}/${rel}`, {
        headers: { 'User-Agent': UA }, signal: AbortSignal.any([stall.signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
    if (!res.ok || !res.body) {
      clearTimeout(timer);
      throw new FetchError(`HTTP ${res.status} for shard ${rel}`, res.status >= 500 ? 'site_down' : 'http_error', res.status);
    }
    source = Readable.fromWeb(res.body);
    source.on('data', arm);
  }
  const unzip = rel.endsWith('.br') ? createBrotliDecompress() : createGunzip();
  source.on('error', (e) => unzip.destroy(e));
  const rl = createInterface({ input: source.pipe(unzip), crlfDelay: Infinity });
  try {
    for await (const line of rl) if (line) yield line;
  } finally {
    clearTimeout(timer);
    rl.close();
    source.destroy?.();
  }
}

// Delivery (runFeed). Rows are pushed and charged in chunks of `chunkRows` (one dataset call and one charge call per
// chunk instead of two calls per row) when the caller can say how many rows the user's charge limit still allows
// (deps.chargeRoom); without it, row by row as before. With descriptions, jobs are prepared `descriptionBatch` at a
// time, so rows reach the dataset steadily and a long run holds few descriptions in memory. Near the run's timeout the
// run ends by itself instead of being killed (status TIMED-OUT, no summary): no description fetch starts with less
// than `fetchReserveMs` left, fetches still under way are left behind at `stopReserveMs`, and the rows whose
// descriptions arrived are delivered. Only complete rows are delivered and charged; stop_reason 'run_timeout'.
export const DELIVERY = { chunkRows: 100, descriptionBatch: 200, fetchReserveMs: 25000, stopReserveMs: 12000, exitReserveMs: 5000, cacheBoards: 1500, cacheJobs: 6000, refusedHostMs: 15000 };
/** Status message of a run that ended by itself because its timeout was near (stop_reason 'run_timeout'). */
export function runTimeoutMessage(rows, maxResults) {
  return `${rows} of up to ${maxResults} jobs delivered: the run reached its timeout. Only delivered jobs are charged. `
    + 'For the rest, raise the run timeout or lower maxResults.';
}
/** Returned by a description fetch that was not started because the run's timeout is near. */
const NO_TIME = Symbol('no_time');

/**
 * GET a text resource (pages, robots.txt, XML/RSS feeds). opts: { accept, meta, timeoutMs = 15000, retries = 0, retryRefused = true, noRedirect }.
 * 429 / 5xx / network errors are retried with backoff; other HTTP errors throw at once (FetchError with
 * .status). meta: true -> { status, text, contentType } (robots.txt needs the content type), else the text.
 * retryRefused: false -> an HTTP 429 throws at once like a 403 (Paylocity: a refused request is never repeated).
 * noRedirect: a redirect is not followed and counts as an HTTP error with its status and .location (Paylocity sends a
 * job or company that is gone to its "job not found" page; nothing but the addresses we name is ever requested).
 */
export async function defaultFetchText(url, { accept = null, meta = false, timeoutMs = 15000, retries = 0, retryRefused = true, noRedirect = false } = {}) {
  let last;
  for (let a = 0; a <= retries; a += 1) {
    if (a) await new Promise((r) => setTimeout(r, 1000 * 2 ** (a - 1)));
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, ...(accept ? { accept } : {}) }, redirect: noRedirect ? 'manual' : 'follow', signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      last = new FetchError(`${timeout ? `Timeout after ${timeoutMs}ms` : e.message} at ${url}`, timeout ? 'timeout' : 'site_down');
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      last = new FetchError(`HTTP ${res.status} at ${url}`, res.status === 429 ? 'blocked' : 'site_down', res.status);
      if (res.status === 429 && !retryRefused) throw last;
      continue;
    }
    if (res.status >= 300 && res.status < 400) {
      // Only with noRedirect (a followed redirect never ends here): the address it points to is reported, not requested.
      const location = res.headers.get('location') || '';
      throw Object.assign(new FetchError(`HTTP ${res.status} at ${url} (redirect to ${location.slice(0, 200) || '?'}, not followed)`, 'http_error', res.status), { location });
    }
    if (!res.ok) throw new FetchError(`HTTP ${res.status} at ${url}`, res.status === 403 ? 'blocked' : 'http_error', res.status);
    const text = await res.text();
    return meta ? { status: res.status, text, contentType: res.headers.get('content-type') || '' } : text;
  }
  throw last;
}

/** fetchText() result -> body text (a test double or a meta call may return { text }). */
const bodyOf = (r) => (typeof r === 'string' ? r : r?.text ?? '');

/** Company display name from a hosted board page title (Lever and Ashby APIs don't return it). */
export function companyNameFromTitle(ats, html) {
  const m = String(html || '').match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  if (!m) return null;
  let t = clean(m[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"'));
  if (!t) return null;
  if (ats === 'ashby') t = t.replace(/\s+(jobs|careers)$/i, '');
  if (/^(jobs|careers|ashby|lever|job board|404|not found)$/i.test(t)) return null;
  return t;
}

/**
 * Company name from a Workday career-site page: its og:title when it reads "Careers at X", "X Careers"
 * or "X Jobs" (the <title> is empty; the page is a JS app). null otherwise (callers fall back to the tenant).
 */
export function workdayNameFromPage(html) {
  const m = String(html || '').match(/<meta[^>]*property="og:title"[^>]*content="([^"]{1,200})"/i)
    || String(html || '').match(/<meta[^>]*content="([^"]{1,200})"[^>]*property="og:title"/i);
  if (!m) return null;
  const t = clean(m[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"'));
  if (!t) return null;
  const n = t.match(/^(?:careers?|jobs?|work|opportunities)\s+(?:at|with|@)\s+(.{2,80})$/i)?.[1]
    || t.match(/^(.{2,80}?)\s+(?:careers?|jobs?|career site|job opportunities)$/i)?.[1];
  const name = clean(n?.replace(/[!.]+$/, '').replace(/^(?:welcome to|join)\s+/i, ''));
  return name && !/^(our|the|external|internal|search|find|all|global)$/i.test(name) ? name : null;
}

/**
 * Company name from a Personio career page <title> ("Jobs bei X", "Jobs at X", "Karriere bei X", "Offres d'emploi
 * chez X"...); null when the title has another form (callers fall back to the directory name / token).
 */
export function personioNameFromPage(html) {
  const m = String(html || '').match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  if (!m) return null;
  const t = clean(m[1].replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"'));
  const n = t?.match(/^(?:jobs?|stellenangebote|stellen|karriere|careers?|offres d['’]emploi|emplois?|vacatures|ofertas de (?:empleo|trabajo)|empleos?|posizioni aperte|lavora con noi|vagas|lediga jobb|ledige stillinger|työpaikat)\s+(?:bei|at|chez|bij|en|in|presso|da|na|hos|à|@|von)\s+(.{2,100})$/i)?.[1];
  const name = clean(n);
  return name && !/^(personio|uns|us|our company)$/i.test(name) ? name : null;
}

// ------------------------------------------------------------------ robots.txt (career-site hosts)
const ROBOTS_CACHE = new Map(); // host -> Promise<{ status, text, contentType? } | { error }>

/** GET /robots.txt with Accept: text/plain (asked for text/html, Workday hosts answer with their HTML app). */
async function fetchRobots(url, fetchText, extra = {}) {
  try {
    const r = await fetchText(url, { accept: 'text/plain', meta: true, retries: 1, timeoutMs: 15000, ...extra });
    return typeof r === 'string' ? { status: 200, text: r } : { status: r.status ?? 200, text: r.text ?? '', contentType: r.contentType ?? null };
  } catch (e) {
    return e?.status ? { status: e.status, text: '' } : { error: e?.message || 'unreachable' };
  }
}

/**
 * Robots verdict for the paths we read on a board's host ({ allowed, reason }), for the platforms in
 * ROBOTS_CHECKED_ATS (Workday career-site JSON, Personio and Teamtailor feeds). Called BEFORE any other
 * request to that host; one robots.txt fetch per host per process (cache). Only a text/plain robots.txt
 * that allows every path counts as permission (robots.js robotsVerdict).
 */
/** Request options of a platform on one shared host (SINGLE_HOST_ATS): a refused request is never repeated, no redirect is followed. */
const hostedOpts = (ats) => (SINGLE_HOST_ATS.includes(ats) ? { retryRefused: false, noRedirect: true } : {});

export async function boardRobots(board, { fetchText = defaultFetchText, cache = ROBOTS_CACHE, agent = ROBOTS_AGENT } = {}) {
  const host = boardHost(board);
  if (!cache.has(host)) cache.set(host, fetchRobots(`https://${host}/robots.txt`, fetchText, hostedOpts(board.ats)));
  const pending = cache.get(host);
  const fetched = await pending;
  const verdict = robotsVerdict(fetched, agent, robotsPathsFor(board));
  // Rate-limited (429) or down (5xx / unreachable): still "do not read" (rule R1), but transient: forget the answer
  // so a later attempt asks again, and mark it so callers back off and retry instead of treating it as a refusal.
  if (!verdict.allowed && isTransientRobots(fetched)) {
    if (cache.get(host) === pending) cache.delete(host);
    return { ...verdict, transient: true, status: fetched?.status ?? null };
  }
  return verdict;
}

/** robots.txt answers that say "try later", not "keep out": HTTP 429, 5xx, unreachable. */
export function isTransientRobots(fetched) {
  return !fetched || Boolean(fetched.error) || fetched.status === 429 || fetched.status >= 500;
}
export const workdayRobots = boardRobots;

function robotsError(board, verdict) {
  // A transient robots.txt failure carries its HTTP status (429 -> the caller's rate-limit handling) and `transient`.
  return Object.assign(new FetchError(`${boardKey(board)} skipped: ${verdict.reason}`, 'blocked', verdict.status ?? null),
    { robots: true, transient: Boolean(verdict.transient) });
}

/**
 * One Workday site, list pages only (no descriptions): POST .../jobs pages of 20, newest first, until
 * the site's total, `maxJobs`, the per-site `budgetMs` or the run deadline is reached. A site cut short
 * returns the jobs it has with `truncated: true`.
 */
async function fetchWorkdayBoard(board, { fetchJson, fetchText, now, skipName, maxJobs = WORKDAY.maxJobsPerBoard,
  budgetMs = WORKDAY.liveBoardBudgetMs, deadline = null, robotsCache, robotsAgent }) {
  const verdict = await workdayRobots(board, { fetchText, cache: robotsCache, agent: robotsAgent });
  if (!verdict.allowed) throw robotsError(board, verdict);
  const url = apiUrlFor(board);
  const started = Date.now();
  const postings = [];
  const seen = new Set();
  let total = null;
  let truncated = false;
  let pages = 0;
  for (let offset = 0; ; offset += WORKDAY.pageSize) {
    if (pages > 0 && (Date.now() - started >= budgetMs || (deadline && !deadline.hasTimeFor(WORKDAY.pageReserveMs)))) { truncated = true; break; }
    const page = await fetchJson(url, {
      method: 'POST',
      body: { appliedFacets: {}, limit: WORKDAY.pageSize, offset, searchText: '' },
      headers: { 'User-Agent': UA, 'content-type': 'application/json', 'accept-language': 'en-US' },
      retries: 2, timeoutMs: 30000, minDelayMs: 1000,
    });
    pages += 1;
    if (!Array.isArray(page?.jobPostings)) parseBoard(board, page); // throws schema_change
    if (total === null) total = Number(page.total) || 0; // later pages report total 0
    for (const p of page.jobPostings) {
      if (p?.externalPath && !seen.has(p.externalPath)) { seen.add(p.externalPath); postings.push(p); }
    }
    if (page.jobPostings.length < WORKDAY.pageSize || offset + WORKDAY.pageSize >= total) break;
    if (postings.length >= maxJobs) { truncated = true; break; }
  }
  if (postings.length > maxJobs) { postings.length = maxJobs; truncated = true; }
  const fetchedAt = now();
  const parsed = parseBoard(board, { total, jobPostings: postings }, { fetchedAt });
  let name = null;
  if (!skipName && parsed.jobs.length) {
    try { name = workdayNameFromPage(await fetchText(boardUrlFor(board))); } catch { name = null; }
  }
  const iso = fetchedAt.toISOString();
  const jobs = parsed.jobs.map((j) => ({ ...j, company_name: name || j.company_name, source_url: url, fetched_at: iso }));
  return { board, company_name: name, jobs, source_url: url, truncated, total, pages };
}

// Words a career site adds to the company's name ("Infoblox Careers", "Howden Career Site 1", "Careers | BXP"). The same rules are in
// scripts/jobs_index/validate_boards.py (oracle_company_name); both are tested on the same names.
const ORACLE_SITE_WORDS = String.raw`(?:external |internal |global |official |corporate )?(?:(?:careers?|jobs?|(?:e-)?recruit(?:ing|ment)|talent acquisition|candidate|employment)(?: (?:site|page|portal|website|web site|center|centre|section|search|listings?|openings|opportunities|experience|external|system|team|careers?|jobs?))*|(?:external|volunteer) site|external)`;
const ORACLE_SITE_NAME_RX = [
  [/^(?:welcome to|(?:careers?|jobs?) (?:at|with|@)|work(?:ing)? (?:at|for|with)|join)\s+/i, ''],
  [new RegExp(String.raw`^(?:${ORACLE_SITE_WORDS})\s*[|:@\-–—]\s*(?=\S)`, 'i'), ''], // "Careers | BXP"
  [/^candidate experience site\s+/i, ''],
  [/(\S)[\s\-–—:|_]+(?:official |external )?(?:careers?|candidate experience|recruitment)(?: external)? sites?\b.*$/i, '$1'], // "Mayo Career Site US"
  [new RegExp(String.raw`(\S)[\s\-–—:|,]+${ORACLE_SITE_WORDS}$`, 'i'), '$1'],
  [/(\S)[\s\-–—:|]+(?:NEW|ORC|human resources(?: team)?|minimal(?: template)?)$/, '$1'],
];
const ORACLE_NO_NAME_RX = new RegExp(String.raw`^(?:(?:the |our |my )?${ORACLE_SITE_WORDS}|oracle recruiting(?: cloud)?|default|site|home(?: page)?|cx(?:_\d+)?|(?:current|our) (?:opportunities|vacancies)|search jobs|find jobs`
  + String.raw`|new applicants|all(?: community)?|global|generic|join|early|americas|asia|apac/emea|mexico|campus|lateral|corporate|enterprise wide|human resources(?: team)?|my ?hr|partners?|providers|service center|schools?`
  + String.raw`|(?:student|intern|volunteer|graduate|professional|experienced professional)s?|internships?|student casual|staff and faculty|(?:substitute|classroom|special education)? ?teaching(?: and support)?|school support|skilled craft|office administration`
  + String.raw`|social worker|psychologist|paraprofessional|occupational therapist|speech language pathologist)$`, 'i');

/** Site name (og:site_name) -> company name, or null when it names no company ("External Career Site", "Students"). */
export function oracleCompanyName(siteName) {
  let t = clean(String(siteName ?? '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"'));
  for (let i = 0; i < 3 && t && !ORACLE_NO_NAME_RX.test(t); i += 1) {
    const before = t;
    for (const [rx, to] of ORACLE_SITE_NAME_RX) if (!ORACLE_NO_NAME_RX.test(t)) t = t.replace(rx, to);
    t = t.replace(/[!.\s|:,\-–—]+$/, '').trim();
    if (t === before) break;
  }
  return !t || t.length < 2 || ORACLE_NO_NAME_RX.test(t) ? null : t;
}

/** Oracle career-site page -> { site: "CX_1", name, internal } ; null when the pod has no such site (page without a site number). */
export function oracleSiteFromPage(html) {
  const h = String(html || '');
  const site = h.match(/\bdata-sitenumber="([^"]{1,100})"/i)?.[1];
  if (!site || !isOracleSiteNumber(site)) return null;
  const raw = h.match(/<meta[^>]*property="og:site_name"[^>]*content="([^"]{1,200})"/i)?.[1] ?? h.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1];
  // "Acme Internal Site": a career site for the company's own employees that happens to be reachable. Never read.
  return { site, name: oracleCompanyName(raw), internal: /\binternal\b/i.test(raw || '') };
}

/**
 * One Oracle Recruiting Cloud site, list pages only (no descriptions): robots.txt of the pod, the site's page (its real
 * site number and company name; skipped when the caller knows both: skipName + a site number), then pages of 200 jobs,
 * newest first, until the site's total, `maxJobs`, the per-site `budgetMs` or the run deadline. A later page that fails
 * keeps the pages read so far (`truncated`), except on HTTP 429, which is the caller's to back off from.
 */
async function fetchOracleBoard(asked, { fetchJson, fetchText, now, skipName, maxJobs = ORACLE.maxJobsPerBoard,
  budgetMs = ORACLE.liveBoardBudgetMs, deadline = null, robotsCache, robotsAgent }) {
  const verdict = await boardRobots(asked, { fetchText, cache: robotsCache, agent: robotsAgent });
  if (!verdict.allowed) throw robotsError(asked, verdict);
  let board = asked;
  let name = null;
  let requests = 0;
  if (!skipName || !isOracleSiteNumber(oracleParts(asked.token).site)) {
    requests += 1;
    const page = oracleSiteFromPage(bodyOf(await fetchText(boardUrlFor(asked), { accept: 'text/html', retries: 1, timeoutMs: 30000 })));
    if (!page) throw new FetchError(`${boardKey(asked)}: no such career site on this Oracle pod`, 'http_error', 404);
    if (page.internal) throw new FetchError(`${boardKey(asked)}: the company's internal career site, not read`, 'http_error', 404);
    board = { ...asked, token: `${oracleParts(asked.token).pod}/${page.site}` };
    name = page.name;
  }
  const started = Date.now();
  const list = [];
  const seen = new Set();
  let total = null;
  let truncated = false;
  let pages = 0;
  for (let offset = 0; ;) {
    if (pages > 0 && (Date.now() - started >= budgetMs || (deadline && !deadline.hasTimeFor(ORACLE.pageReserveMs)))) { truncated = true; break; }
    const limit = Math.min(ORACLE.pageSize, maxJobs - list.length);
    let search;
    try {
      const page = await fetchJson(oracleListUrl(board, offset, limit), {
        headers: { 'User-Agent': UA, 'accept-language': 'en' }, retries: 2, timeoutMs: 60000, minDelayMs: 2000,
      });
      requests += 1;
      parseBoard(board, { items: [{ requisitionList: page?.items?.[0]?.requisitionList }] }); // throws schema_change
      search = page.items[0];
    } catch (e) {
      if (!pages || e.status === 429) throw e;
      truncated = true;
      break;
    }
    pages += 1;
    if (total === null) total = Number(search.TotalJobsCount) || 0;
    for (const j of search.requisitionList) if (j?.Id && !seen.has(String(j.Id))) { seen.add(String(j.Id)); list.push(j); }
    offset += search.requisitionList.length;
    if (!search.requisitionList.length || offset >= total) break;
    if (list.length >= maxJobs) { truncated = true; break; }
  }
  const { jobs } = parseBoard(board, { items: [{ TotalJobsCount: total, requisitionList: list }] });
  const iso = now().toISOString();
  const url = apiUrlFor(board);
  return { board, company_name: name, jobs: jobs.map((j) => ({ ...j, company_name: name || j.company_name, source_url: url, fetched_at: iso })),
    source_url: url, truncated, total, pages, requests };
}

// Feed requests: what the feed is, then anything (some hosts label XML as text/html).
const FEED_ACCEPT = {
  personio: 'application/xml, text/xml;q=0.9, */*;q=0.1',
  teamtailor: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1',
  jazzhr: 'text/html, */*;q=0.1',
  pinpoint: 'application/json, */*;q=0.1',
  paylocity: 'text/html, */*;q=0.1',
};

/** Pinpoint career page -> company name from og:title "Careers at X" or <title> "Jobs at X | ...", else null. */
export function pinpointNameFromPage(html) {
  const h = String(html || '');
  const og = h.match(/<meta[^>]*property="og:title"[^>]*content="([^"]{1,200})"/i)?.[1];
  const title = h.match(/<title[^>]*>([^<]{1,250})<\/title>/i)?.[1];
  for (const raw of [og, title]) {
    const t = clean(String(raw || '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"'));
    const n = t?.match(/^(?:careers?|jobs?|work)\s+(?:at|with)\s+(.{2,120}?)(?:\s+[|\u2013-]\s+.*)?$/i)?.[1];
    if (n && !/^pinpoint$/i.test(n)) return clean(n);
  }
  return null;
}

/** Trimmed job-page fields for a cache (index build): the description only when the list has none (JazzHR). */
export function compactDetail(d, keepDescription, maxChars = 1500) {
  if (!d) return null;
  const { title, valid_through, company_name, description_text, ...rest } = d;
  return { ...rest, description_text: keepDescription && description_text ? description_text.slice(0, maxChars) : null };
}

/**
 * Job pages of listed JazzHR / Pinpoint jobs -> the jobs merged with their JSON-LD details. Jobs with a known detail
 * (knownDetails: Map-like job_id -> detail, read on an earlier night) need no request; at most `maxDetails` pages are
 * read, one after another, and only while `deadline` has time. robots.txt of the host must allow each page's path
 * (checked against the cached file; a host that disallows the board reads no page). A page answering 404/410 means
 * the job closed: it is dropped. -> { jobs, details: Map(job_id -> detail), no_data: [job_id], details_failed, closed, requests, refused }
 * Paylocity (one host for every company): no redirect is followed; a redirect to its "job not found" page means the
 * job closed; a page refused with HTTP 403 / 429 is not repeated and ends the reads of this board (`refused`: its
 * status); a page that is neither JobPosting data nor a Paylocity job page is not remembered as "no data".
 */
export async function readJobPages(board, listed, { fetchText = defaultFetchText, robotsCache = ROBOTS_CACHE, robotsAgent = ROBOTS_AGENT,
  maxDetails = HOSTED.liveMaxDetails, knownDetails = null, deadline = null } = {}) {
  const details = new Map();
  const noData = [];
  let closed = 0;
  let detailsFailed = 0;
  let requests = 0;
  let refused = null;
  const paylocity = board.ats === 'paylocity';
  const pageOpts = { accept: 'text/html', retries: 1, timeoutMs: HOSTED.detailTimeoutMs, ...hostedOpts(board.ats) };
  const jobs = [];
  const missing = listed.some((j) => !knownDetails?.get(j.job_id));
  const verdict = missing && maxDetails > 0 ? await boardRobots(board, { fetchText, cache: robotsCache, agent: robotsAgent }) : { allowed: false };
  const robotsFile = verdict.allowed ? await robotsCache.get(boardHost(board)) : null;
  for (const job of listed) {
    const known = knownDetails?.get(job.job_id);
    if (known) { jobs.push(mergeJobDetail(job, known)); continue; }
    const paths = robotsFile && jobPathsFor(board, job);
    if (!paths || !robotsVerdict(robotsFile, robotsAgent, paths).allowed || details.size + detailsFailed >= maxDetails || refused
      || (deadline && !deadline.hasTimeFor(HOSTED.detailReserveMs))) { jobs.push(job); continue; }
    try {
      requests += 1;
      const html = bodyOf(await fetchText(job.job_url, pageOpts));
      const d = parseJobPage(board.ats, html);
      if (d) details.set(job.job_id, d);
      else { detailsFailed += 1; if (!paylocity || isPaylocityJobPage(html)) noData.push(job.job_id); }
      jobs.push(mergeJobDetail(job, d));
    } catch (e) {
      if (e?.status === 404 || e?.status === 410 || (paylocity && paylocityGone(e))) { closed += 1; continue; }
      if (SINGLE_HOST_ATS.includes(board.ats) && (e?.status === 403 || e?.status === 429)) refused = e.status;
      detailsFailed += 1;
      jobs.push(job);
    }
  }
  return { jobs, details, no_data: noData, details_failed: detailsFailed, closed, requests, refused };
}

/**
 * One JazzHR / Pinpoint / Paylocity board: robots.txt of its host first (never any other request when it does not
 * allow the career page / postings feed / list page and job pages), then the list in one request, then job pages for
 * the JSON-LD details (posted date; JazzHR and Paylocity also description, employment type, salary). A job whose own
 * page robots.txt disallows is dropped; a job page answering 404/410 means the job closed since the list was cached
 * (dropped too). Paylocity: no redirect is followed; a list that redirects to the "job not found" page is a company
 * that is gone (thrown as HTTP 404, `gone`).
 * opts.knownDetails: Map(job_id -> detail) read earlier (no request); opts.maxDetails: job pages to read now.
 */
async function fetchHostedBoard(board, { fetchText, now, skipName, robotsCache = ROBOTS_CACHE, robotsAgent = ROBOTS_AGENT, feedTimeoutMs = 60000,
  maxDetails = HOSTED.liveMaxDetails, knownDetails = null, deadline = null }) {
  const verdict = await boardRobots(board, { fetchText, cache: robotsCache, agent: robotsAgent });
  if (!verdict.allowed) throw robotsError(board, verdict);
  const url = apiUrlFor(board);
  let body;
  try {
    body = bodyOf(await fetchText(url, { accept: FEED_ACCEPT[board.ats], retries: board.ats === 'paylocity' ? 1 : 2, timeoutMs: feedTimeoutMs, ...hostedOpts(board.ats) }));
  } catch (e) {
    if (board.ats === 'paylocity' && paylocityGone(e)) {
      throw Object.assign(new FetchError(`${boardKey(board)}: no such company on Paylocity (HTTP ${e.status} to its "job not found" page, not followed)`, 'http_error', 404), { gone: true });
    }
    throw e;
  }
  const parsed = parseBoard(board, body);
  let requests = 1;
  const robotsFile = await robotsCache.get(boardHost(board));
  let robotsDropped = 0;
  const listed = parsed.jobs.filter((j) => {
    const paths = jobPathsFor(board, j);
    const ok = paths && robotsVerdict(robotsFile, robotsAgent, paths).allowed;
    if (!ok) robotsDropped += 1;
    return ok;
  });
  let name = parsed.company_name;
  if (!name && board.ats === 'pinpoint' && !skipName && listed.length) {
    try { name = pinpointNameFromPage(bodyOf(await fetchText(boardUrlFor(board), { timeoutMs: 20000 }))); requests += 1; } catch { name = null; }
  }
  const pages = await readJobPages(board, listed, { fetchText, robotsCache, robotsAgent, maxDetails, knownDetails, deadline });
  requests += pages.requests;
  const { jobs, details, no_data: noData, details_failed: detailsFailed, closed } = pages;
  const iso = now().toISOString();
  const out = jobs.map((j) => ({ ...j, company_name: name || j.company_name, source_url: url, fetched_at: iso }));
  return {
    board, company_name: name, jobs: out, source_url: url, requests, details, no_data: noData, details_failed: detailsFailed, closed, robots_dropped: robotsDropped,
    ...(pages.refused ? { refused: pages.refused } : {}),
  };
}

/**
 * One Personio / Teamtailor board: robots.txt of its host first (never any other request when it does not
 * allow /xml + /job/ resp. /jobs.rss (+ ?offset=) + /jobs/), then the feed: Personio one request (+ an English
 * one only when a position came without description); Teamtailor pages of 100 until a short page, `maxJobs`
 * or the run deadline (then `truncated`). `requests` counts feed requests (robots.txt not included).
 */
async function fetchFeedBoard(board, { fetchText, now, skipName, robotsCache, robotsAgent, feedTimeoutMs = 60000,
  maxJobs = TEAMTAILOR.maxJobsPerBoard, deadline = null }) {
  const verdict = await boardRobots(board, { fetchText, cache: robotsCache, agent: robotsAgent });
  if (!verdict.allowed) throw robotsError(board, verdict);
  const url = apiUrlFor(board);
  const opts = { accept: FEED_ACCEPT[board.ats], retries: 2, timeoutMs: feedTimeoutMs };
  const parsed = parseBoard(board, bodyOf(await fetchText(url, opts)));
  let { jobs } = parsed;
  let requests = 1;
  let truncated = false;
  if (board.ats === 'teamtailor' && parsed.items >= TEAMTAILOR.pageSize) {
    const ids = new Set(jobs.map((j) => j.job_id));
    for (let offset = TEAMTAILOR.pageSize; ; offset += TEAMTAILOR.pageSize) {
      if (jobs.length >= maxJobs || (deadline && !deadline.hasTimeFor(TEAMTAILOR.pageReserveMs))) { truncated = true; break; }
      const page = parseBoard(board, bodyOf(await fetchText(teamtailorPageUrl(board, offset), opts)));
      requests += 1;
      const fresh = page.jobs.filter((j) => !ids.has(j.job_id));
      for (const j of fresh) { ids.add(j.job_id); jobs.push(j); }
      if (page.items < TEAMTAILOR.pageSize || !fresh.length) break;
    }
    if (jobs.length > maxJobs) { jobs = jobs.slice(0, maxJobs); truncated = true; }
  }
  if (board.ats === 'personio' && jobs.some((j) => !j.description_text)) {
    try {
      requests += 1;
      const en = new Map(parseBoard(board, bodyOf(await fetchText(personioEnglishUrl(board), opts))).jobs.map((j) => [j.job_id, j]));
      jobs = jobs.map((j) => (j.description_text || !en.get(j.job_id)?.description_text ? j
        : { ...j, description_text: en.get(j.job_id).description_text, description_snippet: en.get(j.job_id).description_snippet }));
    } catch { /* the default-language feed stands */ }
  }
  let name = parsed.company_name;
  if (!name && board.ats === 'personio' && !skipName && jobs.length) {
    try { name = personioNameFromPage(bodyOf(await fetchText(boardUrlFor(board), { timeoutMs: 20000 }))); } catch { name = null; }
  }
  const iso = now().toISOString();
  const token = String(board.token);
  // Personio: a position's own <subcompany> beats the board name; the token is only the last resort.
  const out = jobs.map((j) => ({
    ...j, company_name: j.company_name && j.company_name !== token ? j.company_name : name || j.company_name, source_url: url, fetched_at: iso,
  }));
  return { board, company_name: name, jobs: out, source_url: url, requests, truncated };
}

// ------------------------------------------------------------------ live boards
/** Fetch one board live -> { board, company_name, jobs, source_url } ; throws FetchError on failure. */
export async function fetchBoard(board, { fetchJson = libFetchJson, fetchText = defaultFetchText, now = () => new Date(), skipName = false, ...wd } = {}) {
  if (board.ats === 'workday') return fetchWorkdayBoard(board, { fetchJson, fetchText, now, skipName, ...wd });
  if (board.ats === 'oracle') return fetchOracleBoard(board, { fetchJson, fetchText, now, skipName, ...wd });
  if (board.ats === 'personio' || board.ats === 'teamtailor') return fetchFeedBoard(board, { fetchText, now, skipName, ...wd });
  if (board.ats === 'jazzhr' || board.ats === 'pinpoint' || board.ats === 'paylocity') return fetchHostedBoard(board, { fetchText, now, skipName, ...wd });
  const url = apiUrlFor(board);
  const response = await fetchJson(url, { headers: { 'User-Agent': UA }, retries: 2, timeoutMs: board.ats === 'lever' ? 90000 : 45000, minDelayMs: 1000 });
  const parsed = parseBoard(board, response);
  let name = parsed.company_name;
  if (!name && !skipName && (board.ats === 'lever' || board.ats === 'ashby') && parsed.jobs.length) {
    try { name = companyNameFromTitle(board.ats, await fetchText(boardUrlFor(board))); } catch { name = null; }
  }
  const fetchedAt = now().toISOString();
  const jobs = parsed.jobs.map((j) => ({ ...j, company_name: name || j.company_name, source_url: url, fetched_at: fetchedAt }));
  return { board, company_name: name, jobs, source_url: url };
}

// Minimum spacing between request starts per ATS host (Lever robots.txt Crawl-delay: 1; Workable
// rate-limits hard). Shared by live mode and on-demand descriptions within a run.
// Workday: at most one request start per 250 ms across all Workday hosts in a run, and one request in
// flight per site (its pages are read one after another): career-site JSON is not a documented API.
// Personio / Teamtailor: one subdomain per company, all on one platform: 250 ms between request starts.
// JazzHR / Pinpoint: one subdomain per company on one platform, career pages and job pages are HTML: 500 ms.
// Oracle: every customer has its own pod (host). Measured 2026-12-28: a pod answers a job detail in about 0.3 s, and
// the one gap of 250 ms over ALL pods was the whole delivery time of runs with many Oracle jobs (208 requests = 52 s,
// 209 s of queueing). So the gap is now per pod: 250 ms between request starts on ONE pod (what a single pod could
// already get before, never more), 100 ms over all pods. After any HTTP 429 / 403 from an Oracle pod the run goes back
// to 250 ms over all pods for the rest of the run (hostPacer().slowDown).
// Paylocity: ONE host for every company (recruiting.paylocity.com), list pages and job pages are HTML: one request
// start per second over the whole platform.
export const HOST_GAP_MS = {
  greenhouse: 0, ashby: 0, recruitee: 0, lever: 1000, workable: 3000, workday: 250, personio: 250, teamtailor: 250, jazzhr: 500, pinpoint: 500, oracle: 100,
  paylocity: 1000,
};
/** Gap between request starts on one host of a platform whose customers each have their own host. */
export const PER_HOST_GAP_MS = { oracle: 250 };
/** Platform-wide gap a platform falls back to for the rest of a run once one of its hosts refuses (HTTP 429 / 403). */
export const REFUSED_GAP_MS = { oracle: 250 };

/**
 * pace(ats, host?) resolves when a request to that platform may start: `gaps[ats]` apart over the whole platform and,
 * where `perHost[ats]` is set, that far apart on the same host (no host given: all such calls count as one host).
 * The platform-wide slots are given out in the order asked; a request that also waits for its host starts later
 * without holding the others back.
 * pace.slowDown(ats): the platform's gap becomes REFUSED_GAP_MS[ats] (never smaller than it was) from now on.
 */
export function hostPacer(gaps = HOST_GAP_MS, perHost = PER_HOST_GAP_MS) {
  const next = {};
  const own = { ...gaps };
  const slot = (key, gap, now) => { const at = Math.max(now, next[key] || 0); next[key] = at + gap; return at; };
  const pace = async (ats, host = null) => {
    const now = Date.now();
    let at = now;
    if (own[ats]) at = slot(ats, own[ats], now);
    // A caller that names no host is paced as if all its requests went to one host (the pace before 2026-12-28).
    if (perHost[ats] && own[ats]) at = Math.max(at, slot(`${ats} ${host || '?'}`, perHost[ats], now));
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  };
  pace.slowDown = (ats) => { if (REFUSED_GAP_MS[ats] && own[ats]) own[ats] = Math.max(own[ats], REFUSED_GAP_MS[ats]); };
  return pace;
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// ------------------------------------------------------------------ index access (shared by all jobs Actors)
/** Parallel shard downloads when every needed shard is read anyway (ranking, aggregation). */
export const SHARD_CONCURRENCY = 4;

/**
 * Open the published index: -> { base, manifest, readFile, stream }. Throws when the manifest is
 * unreachable or has an unsupported format (callers fall back to live boards).
 */
export async function openIndex(deps = {}) {
  const base = deps.indexBaseUrl || INDEX_BASE_URL;
  const readFileImpl = deps.readIndexFile || readIndexFile;
  const stream = deps.streamShardLines || streamShardLines;
  const manifest = JSON.parse((await readFileImpl(base, 'manifest.json', { timeoutMs: 20000, attempts: 5, retry404: true })).toString('utf8'));
  if (manifest.format !== INDEX_FORMAT || !Array.isArray(manifest.shards)) throw new Error(`unsupported index format ${manifest.format}`);
  return { base, manifest, readFile: readFileImpl, stream };
}

/** directory.json.gz rows: [ats, token, company_name, jobs, [shard indices]]. */
export async function readDirectory(index) {
  return JSON.parse(gunzipSync(await index.readFile(index.base, index.manifest.directory || 'directory.json.gz')).toString('utf8'));
}

/**
 * Stream one shard into a fresh accumulator; on a network error the shard is re-read from the start
 * into a new accumulator (up to `attempts` times), so a retry never double-counts.
 * @param begin () => { add(job, boardHeader) }  @returns the accumulator of the successful attempt
 * @param prefilter compileLinePrefilter() result: job lines that cannot pass the keyword filter are skipped unparsed
 */
export async function scanShard(index, shard, begin, { attempts = 3, log = () => {}, prefilter = null } = {}) {
  let last;
  for (let a = 0; a < attempts; a += 1) {
    if (a) await new Promise((r) => setTimeout(r, 1000 * a));
    const acc = begin();
    let boards = {};
    let possible = null; // raw-line test of this shard, known once its header line is read
    try {
      for await (const line of index.stream(index.base, shard.file)) {
        if (possible && !possible(line)) continue; // cannot match the keywords: skip before parsing
        let rec;
        try { rec = JSON.parse(line); } catch { continue; }
        if (rec._boards) { boards = rec._boards; possible = prefilter ? prefilter.forShard(boards) : null; continue; }
        acc.add(expandIndexRecord(rec, boards, index.manifest.built_at), boards);
      }
      return acc;
    } catch (e) {
      last = e;
      log(`Shard ${shard.file} read failed (attempt ${a + 1}/${attempts}): ${e.message}`);
    }
  }
  throw Object.assign(last || new Error(`shard ${shard.file} unreadable`), { failureClass: last?.failureClass || 'site_down' });
}

// ------------------------------------------------------------------ the run
/**
 * @param opts normalizeInput() result
 * @param deps { pushData, charge, tracker?, log?, indexBaseUrl?, fetchJson?, fetchText?, readIndexFile?,
 *               streamShardLines?, fallbackBoards?, now?, topK?, deadline?, robotsCache?, maxJobsPerBoard? }
 *   maxJobsPerBoard: live mode reads at most this many jobs of a paged board (Workday, Teamtailor) instead of
 *   the platform default (a caller that needs only N jobs per company does not page through 2,000).
 *   aggregators: aggregator sources (transform.js AGGREGATOR_SOURCES) this Actor also searches, e.g. ['himalayas'];
 *   default none, so the index's aggregator part is invisible to an Actor that does not ask for it.
 */
export async function runFeed(opts, deps) {
  const log = deps.log || (() => {});
  const nowMs = deps.now ? deps.now() : Date.now();
  const search = compileSearch(opts);
  const ranked = opts.keywords.some((k) => compileKeyword(k).phrase);
  // deps.linePrefilter === false reads every line the long way (used to prove both ways give the same rows).
  const prefilter = deps.linePrefilter === false ? null
    : compileLinePrefilter(opts.keywords, opts.keywordMatch, opts.keywordScope || 'title_and_description');
  const tracker = deps.tracker || null;
  const pace = deps.pacer || hostPacer(deps.hostGaps);
  const deadline = deps.deadline || createDeadline();
  const rawFetchText = deps.fetchText || defaultFetchText;
  // Pages, robots.txt and feeds are paced per ATS like the JSON calls.
  const hostOf = (url) => { try { return new URL(url).host; } catch { return null; } };
  // Where the time of the run's own requests to job sites goes, per platform (summary.fetch_timing): how many
  // requests, how long they waited for the platform's pacing gap (wait_ms), how long the answers took (net_ms, summed
  // over requests that may overlap) and the span from the first request to the last answer (wall_ms).
  const timing = {};
  let batchLast = {}; // platform -> when its last answer of the current delivery batch came
  // A platform on one shared host (SINGLE_HOST_ATS) that refused a request (HTTP 403 / 429) is asked nothing more in
  // this run: platform -> the status it answered.
  const refusedPlatform = new Map();
  async function timed(url, call) {
    const ats = atsOfUrl(url) || 'other';
    if (refusedPlatform.has(ats)) {
      throw Object.assign(new FetchError(`${ats} refused a request earlier in this run (HTTP ${refusedPlatform.get(ats)}): ${url} not asked`, 'blocked', refusedPlatform.get(ats)), { notAsked: true });
    }
    const t0 = Date.now();
    const s = timing[ats] || (timing[ats] = { requests: 0, failed: 0, wait_ms: 0, net_ms: 0, first: t0, last: t0 });
    s.requests += 1;
    await pace(atsOfUrl(url), hostOf(url));
    const t1 = Date.now();
    s.wait_ms += t1 - t0;
    try {
      return await call();
    } catch (e) {
      if (e?.status !== 404 && e?.status !== 410) s.failed += 1; // 404 / 410 are answers: no robots.txt, job closed
      if ((e?.status === 429 || e?.status === 403) && SINGLE_HOST_ATS.includes(ats) && !refusedPlatform.has(ats)) {
        refusedPlatform.set(ats, e.status);
        log(`${ats}: HTTP ${e.status}: no further request to it in this run`);
      }
      // A platform that refuses is asked more slowly for the rest of the run (never faster).
      if ((e?.status === 429 || e?.status === 403) && pace.slowDown && REFUSED_GAP_MS[ats]) {
        if (!s.slowed) log(`${ats}: HTTP ${e.status}, back to ${REFUSED_GAP_MS[ats]} ms between requests for the rest of the run`);
        s.slowed = true;
        pace.slowDown(ats);
      }
      throw e;
    } finally {
      const t2 = Date.now();
      s.net_ms += t2 - t1;
      s.last = Math.max(s.last, t2);
      batchLast[ats] = t2;
    }
  }
  const fetchText = (url, o) => timed(url, () => rawFetchText(url, o));
  const robotsCache = deps.robotsCache || undefined;
  const summary = {
    mode: opts.mode, rows: 0, charged_events: 0, matched: 0, skipped_seen: 0, skipped_closed: 0, stop_reason: 'exhausted',
    ranking: ranked ? 'relevance' : 'newest',
    boards_requested: 0, boards_ok: 0, boards_failed: 0, boards_truncated: 0, failed_boards: [], shards_total: 0, shards_read: 0, shards_failed: 0,
    ranking_passes: 0, index_scan_ms: 0, delivery_ms: 0, description_boards_fetched: 0, description_boards_failed: 0, descriptions_unavailable: 0,
    description_jobs_fetched: 0, description_jobs_failed: 0, description_jobs_not_asked: 0, description_blocks_fetched: 0, description_blocks_failed: 0,
    index_built_at: null, index_jobs: null, used_fallback: false, fallback_reason: null, bad_refs: opts.badRefs || [],
    delivery_batches: [],
    get fetch_timing() {
      return Object.fromEntries(Object.entries(timing).map(([ats, s]) => [ats, {
        requests: s.requests, failed: s.failed, wait_ms: s.wait_ms, net_ms: s.net_ms, wall_ms: s.last - s.first, ...(s.slowed ? { slowed: true } : {}),
      }]));
    },
  };
  const delivered = new Set();
  const perCompany = new Map();
  let stopped = false;
  const pacedFetchJson = (fj) => (url, o) => timed(url, () => (fj || libFetchJson)(url, o));
  const paced = pacedFetchJson(deps.fetchJson);

  /** Incremental check for a job that passed the filters; stamps its relevance. Counts into `c`. */
  function accept(job, r, c = summary) {
    c.matched += 1;
    if (tracker?.isDuplicate(trackDate(job), job.job_id)) { c.skipped_seen += 1; return false; }
    job.match_score = r.score;
    job.matched_in = r.matched_in;
    return true;
  }

  /** Filter + dedupe + incremental check. */
  function eligible(job) {
    if (delivered.has(job.job_id)) return false;
    const r = search(job, nowMs);
    return Boolean(r) && accept(job, r);
  }

  // Rows wait in `pending` and go out in chunks (DELIVERY.chunkRows); `room` = job-result events the user's charge
  // limit still allows, so no row is pushed that cannot be charged. Row by row when the caller gives no chargeRoom.
  const pending = [];
  const roomNow = () => { const r = deps.chargeRoom ? deps.chargeRoom('job-result') : null; return typeof r === 'number' && !Number.isNaN(r) ? r : null; };
  let room = roomNow();
  const chunkRows = room == null ? 1 : DELIVERY.chunkRows;
  if (room == null) room = Infinity;
  async function flush() {
    if (!pending.length) return;
    const rows = pending.splice(0);
    await deps.pushData(chunkRows === 1 ? rows[0] : rows);
    // PPE: one job-result per delivered row (with or without description); nothing else is charged.
    const res = chunkRows === 1 ? await deps.charge({ eventName: 'job-result' }) : await deps.charge({ eventName: 'job-result', count: rows.length });
    summary.charged_events += rows.length;
    if (chunkRows > 1) room = roomNow() ?? Infinity;
    if (res?.eventChargeLimitReached || room <= 0) { stopped = true; summary.stop_reason = 'charge_limit'; }
  }
  async function emit(job) {
    if (room <= 0) { stopped = true; summary.stop_reason = 'charge_limit'; return; } // the limit allows no row at all
    const row = toOutput(job, opts.includeDescription);
    if (row.description_status === 'unavailable') summary.descriptions_unavailable += 1;
    pending.push(row);
    delivered.add(job.job_id);
    perCompany.set(job.company_board, (perCompany.get(job.company_board) || 0) + 1);
    tracker?.observe(trackDate(job), job.job_id);
    summary.rows += 1;
    if (summary.rows >= opts.maxResults) { stopped = true; summary.stop_reason = 'max_results'; }
    if (pending.length >= room) { stopped = true; summary.stop_reason = 'charge_limit'; } // the last row the limit allows
    if (stopped || pending.length >= chunkRows) await flush();
  }

  // A description fetch is "settled" once its promise ended either way: when the run's time is up, a job whose fetch
  // is still under way is not delivered (see deliver()).
  const settled = new WeakSet();
  const track = (p) => { const done = () => settled.add(p); p.then(done, done); return p; };
  const noTime = () => !deadline.hasTimeFor(DELIVERY.fetchReserveMs);
  // A site that just refused (robots.txt or a job answered HTTP 429 / 403, or robots.txt was unreachable) is not asked
  // again for DELIVERY.refusedHostMs: its other jobs of the batch are delivered without description at once. Before,
  // every one of them asked the refusing site again (and once more as a retry).
  const refusedAt = new Map(); // host -> ms
  const refusedNow = (host) => Date.now() - (refusedAt.get(host) ?? -Infinity) < DELIVERY.refusedHostMs;
  const isRefusal = (e) => e?.status === 429 || e?.status === 403;

  // ---- on-demand descriptions: one live API call per board returns all its jobs; cached per run.
  const boardCache = new Map(); // boardKey -> Promise<Map(job_id -> description_text) | null>
  function liveBoard(board) {
    const k = boardKey(board);
    if (!boardCache.has(k)) {
      if (noTime()) return Promise.resolve(NO_TIME); // not cached: nothing was asked
      boardCache.set(k, track(fetchBoard(board, { fetchJson: paced, fetchText, robotsCache, skipName: true, maxDetails: 0, now: () => new Date(nowMs) })
        .then((r) => { summary.description_boards_fetched += 1; return new Map(r.jobs.map((j) => [j.job_id, j.description_text])); })
        .catch((e) => { summary.description_boards_failed += 1; log(`Description fetch for ${k} failed: ${e.message}`); return null; })));
    }
    return boardCache.get(k);
  }

  // ---- Workday, Oracle: their list endpoints have no descriptions, so each delivered job gets one detail call.
  // -> { description_text, locations, country_codes } | 'closed' (HTTP 404, or Oracle's empty answer: closed since listed) | null
  //    | NO_TIME (the run's timeout is near: not asked)
  const detailCache = new Map();
  function liveDetailJob(job) {
    if (!detailCache.has(job.job_id)) {
      if (noTime()) return Promise.resolve(NO_TIME);
      detailCache.set(job.job_id, track((async () => {
        const board = job._board || { ats: job.ats, token: job.company_board };
        const host = boardHost(board);
        if (refusedNow(host)) { summary.description_jobs_failed += 1; summary.description_jobs_not_asked += 1; return null; }
        const verdict = await boardRobots(board, { fetchText, cache: robotsCache });
        if (!verdict.allowed) {
          if (verdict.transient) refusedAt.set(host, Date.now());
          summary.description_jobs_failed += 1;
          log(`Description for ${job.job_id} skipped: ${verdict.reason}`);
          return null;
        }
        const url = detailUrlFor(board, job.job_url);
        if (!url) { summary.description_jobs_failed += 1; return null; }
        if (noTime()) return NO_TIME;
        try {
          const r = await paced(url, { headers: { 'User-Agent': UA, 'accept-language': 'en-US' }, retries: 1, timeoutMs: 20000, minDelayMs: 1000 });
          const d = parseJobDetail(board, r);
          if (!d) return 'closed';
          summary.description_jobs_fetched += 1;
          return d;
        } catch (e) {
          if (e.status === 404 || e.status === 410) return 'closed';
          if (isRefusal(e)) refusedAt.set(host, Date.now());
          summary.description_jobs_failed += 1;
          log(`Description for ${job.job_id} failed: ${e.message}`);
          return null;
        }
      })()));
    }
    return detailCache.get(job.job_id);
  }
  const needsDetail = (job) => DETAIL_ATS.includes(job.ats) && opts.includeDescription;
  /** Detail calls of a batch: Workday detailConcurrency at a time; Oracle several pods at a time, as many per pod. */
  const readDetails = (jobs) => {
    const lanes = new Map(); // "<pod>#<n>" -> jobs read one after another
    jobs.filter((j) => j.ats === 'oracle').forEach((j, i) => {
      const k = `${oracleParts(j.company_board).pod}#${i % WORKDAY.detailConcurrency}`;
      (lanes.get(k) || lanes.set(k, []).get(k)).push(j);
    });
    return Promise.all([
      mapLimit(jobs.filter((j) => j.ats !== 'oracle'), WORKDAY.detailConcurrency, liveDetailJob),
      mapLimit([...lanes.values()], ORACLE.detailHosts, async (lane) => { for (const j of lane) await liveDetailJob(j); }),
    ]);
  };

  // ---- JazzHR, Paylocity: the job list has no descriptions; each delivered job without one gets its job page
  // (schema.org JobPosting). -> parseJobPostingLd() result | 'closed' (HTTP 404/410) | null | NO_TIME
  const pageCache = new Map();
  function liveJobPage(job) {
    if (!pageCache.has(job.job_id)) {
      if (noTime()) return Promise.resolve(NO_TIME);
      pageCache.set(job.job_id, track((async () => {
        const board = job._board || { ats: job.ats, token: job.company_board };
        const host = boardHost(board);
        if (refusedNow(host)) { summary.description_jobs_failed += 1; summary.description_jobs_not_asked += 1; return null; }
        const verdict = await boardRobots(board, { fetchText, cache: robotsCache });
        if (!verdict.allowed && verdict.transient) refusedAt.set(host, Date.now());
        const paths = jobPathsFor(board, job);
        const jobOk = verdict.allowed && paths && robotsVerdict(await (robotsCache || ROBOTS_CACHE).get(boardHost(board)), ROBOTS_AGENT, paths).allowed;
        if (!jobOk) { summary.description_jobs_failed += 1; log(`Job page for ${job.job_id} skipped: robots.txt`); return null; }
        if (noTime()) return NO_TIME;
        try {
          const d = parseJobPage(job.ats, await rawFetchTextPaced(job.job_url, hostedOpts(job.ats)));
          if (d) summary.description_jobs_fetched += 1; else summary.description_jobs_failed += 1;
          return d;
        } catch (e) {
          if (e.status === 404 || e.status === 410 || (job.ats === 'paylocity' && paylocityGone(e))) return 'closed';
          if (isRefusal(e)) refusedAt.set(host, Date.now());
          summary.description_jobs_failed += 1;
          log(`Job page for ${job.job_id} failed: ${e.message}`);
          return null;
        }
      })()));
    }
    return pageCache.get(job.job_id);
  }
  const rawFetchTextPaced = async (url, extra = {}) => bodyOf(await fetchText(url, { accept: 'text/html', retries: 1, timeoutMs: HOSTED.detailTimeoutMs, ...extra }));
  // ---- Aggregator sources: no employer board to re-read. Their descriptions are in the index, in blocks next to the
  // shards (manifest.agg[source].desc[job.d]); a batch reads each block it needs once and keeps only its own jobs.
  // ---- Stored descriptions (STORED_DESCRIPTION_ATS, Paylocity): the same blocks, at manifest.desc[ats].files[job.d].
  // A job of theirs that came from the index (job._board) is NEVER read from the platform in a run: every user's
  // run would ask the one host all its companies share. Without its block (not published, unreadable) the job is
  // delivered without description.
  const AGG = new Set(AGGREGATOR_SOURCES);
  const STORED = new Set(STORED_DESCRIPTION_ATS);
  let aggIndex = null; // set once the index is open (search mode)
  const fromStored = (job) => STORED.has(job.ats) && Boolean(job._board);
  const needsBlock = (job) => opts.includeDescription && (AGG.has(job.ats) || fromStored(job)) && !job.description_text;
  const needsJobPage = (job) => JOB_PAGE_ATS.includes(job.ats) && opts.includeDescription && !job.description_text && !fromStored(job);
  async function blockDescriptions(jobs) {
    const want = new Map(); // file -> Set(job_id)
    for (const job of jobs) {
      const file = AGG.has(job.ats) ? aggIndex?.manifest.agg?.[job.ats]?.desc?.[job.d] : aggIndex?.manifest.desc?.[job.ats]?.files?.[job.d];
      if (file) (want.get(file) || want.set(file, new Set()).get(file)).add(job.job_id);
    }
    const found = new Map();
    await mapLimit([...want], SHARD_CONCURRENCY, async ([file, ids]) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const got = new Map();
        try {
          for await (const line of aggIndex.stream(aggIndex.base, file)) {
            const sep = line.indexOf('"', 2); // ["<job_id>", ...: test the id before parsing a whole description
            if (!ids.has(line.slice(2, sep))) continue;
            const [id, text] = JSON.parse(line);
            got.set(id, text);
            if (got.size === ids.size) break;
          }
          for (const [id, text] of got) found.set(id, text);
          summary.description_blocks_fetched += 1;
          return;
        } catch (e) {
          if (attempt) { summary.description_blocks_failed += 1; log(`Description block ${file} failed: ${e.message}`); }
        }
      }
    });
    return found;
  }
  // Index records need their board re-read for descriptions; live-mode records already carry them.
  const needsBoard = (job) => opts.includeDescription && job._board && !DETAIL_ATS.includes(job.ats) && !JOB_PAGE_ATS.includes(job.ats) && !AGG.has(job.ats);

  /**
   * Deliver matches in the given order, fetching descriptions only for jobs about to be delivered
   * (index records: one board call per board; Workday, Oracle: one detail call per job). Jobs found closed are
   * skipped (not delivered, not charged). `prechecked`: filters and the incremental check already ran.
   * With descriptions, DELIVERY.descriptionBatch jobs are prepared at a time. Near the run's timeout the delivery ends
   * by itself (stop_reason 'run_timeout'): a job whose description was not read in time is not delivered.
   */
  const needsFetch = (job) => needsBoard(job) || needsDetail(job) || needsJobPage(job) || needsBlock(job);
  const cutForTime = () => { stopped = true; summary.stop_reason = 'run_timeout'; };
  async function deliver(matches, { prechecked = false } = {}) {
    // Descriptions of earlier passes are not needed again; a long run must not keep them all.
    if (boardCache.size > DELIVERY.cacheBoards) boardCache.clear();
    if (detailCache.size > DELIVERY.cacheJobs) detailCache.clear();
    if (pageCache.size > DELIVERY.cacheJobs) pageCache.clear();
    try {
      let i = 0;
      while (i < matches.length && !stopped) {
        if (!deadline.hasTimeFor(DELIVERY.stopReserveMs)) { cutForTime(); break; }
        const batch = [];
        let fetching = false;
        while (i < matches.length && batch.length < opts.maxResults - summary.rows && !(fetching && batch.length >= DELIVERY.descriptionBatch)) {
          const job = matches[i];
          i += 1;
          if (opts.maxPerCompany != null && (perCompany.get(job.company_board) || 0)
            + batch.filter((b) => b.company_board === job.company_board).length >= opts.maxPerCompany) continue;
          if (prechecked ? !delivered.has(job.job_id) : eligible(job)) { batch.push(job); fetching = fetching || needsFetch(job); }
        }
        if (!batch.length) break;
        const boards = [...new Map(batch.filter(needsBoard).map((j) => [boardKey(j._board), j._board])).values()];
        const blockJobs = batch.filter(needsBlock);
        const fetches = Promise.all([
          blockJobs.length ? blockDescriptions(blockJobs) : null,
          mapLimit(boards, 8, (b) => liveBoard(b)),
          readDetails(batch.filter(needsDetail)),
          mapLimit(batch.filter(needsJobPage), WORKDAY.detailConcurrency, (j) => liveJobPage(j)),
        ]);
        // The fetches of this batch, or the moment the run must wrap up, whichever comes first.
        const batchStart = Date.now();
        batchLast = {};
        let timer = null;
        const left = (deadline.timeLeftMs ? deadline.timeLeftMs() : Infinity) - DELIVERY.stopReserveMs;
        const first = !fetching || left === Infinity ? await fetches : await Promise.race([
          fetches, new Promise((res) => { timer = setTimeout(() => res(NO_TIME), Math.max(0, left)); }),
        ]);
        clearTimeout(timer);
        // Which platforms the batch waited for: its three slowest, ms from the batch's start to their last answer.
        if (fetching && summary.delivery_batches.length < 25) {
          summary.delivery_batches.push({
            jobs: batch.length, ms: Date.now() - batchStart,
            slowest: Object.fromEntries(Object.entries(batchLast).map(([a, at]) => [a, at - batchStart]).sort((x, y) => y[1] - x[1]).slice(0, 3)),
          });
        }
        const late = first === NO_TIME; // some fetches are still under way: deliver the jobs before the first of them
        if (late) fetches.catch(() => {});
        const blockText = late ? null : first[0];
        const inTime = (p) => !late || (p && settled.has(p));
        for (const job of batch) {
          if (stopped) break;
          if (!deadline.hasTimeFor(DELIVERY.exitReserveMs)) { cutForTime(); break; }
          if (needsBlock(job)) {
            if (late) { cutForTime(); break; }
            job.description_text = (blockText && blockText.get(job.job_id)) || null;
          } else if (needsBoard(job)) {
            if (!inTime(boardCache.get(boardKey(job._board)))) { cutForTime(); break; }
            const live = await liveBoard(job._board);
            if (live === NO_TIME) { cutForTime(); break; }
            if (live && !live.has(job.job_id)) { summary.skipped_closed += 1; continue; } // closed since the index build
            job.description_text = live ? live.get(job.job_id) || null : null;
          } else if (needsDetail(job)) {
            if (!inTime(detailCache.get(job.job_id))) { cutForTime(); break; }
            const d = await liveDetailJob(job);
            if (d === NO_TIME) { cutForTime(); break; }
            if (d === 'closed') { summary.skipped_closed += 1; continue; }
            if (d) {
              job.description_text = d.description_text;
              job.description_snippet = job.description_snippet || snippetOf(d.description_text);
              // The detail names every location; the list only the primary one. The detail list replaces it
              // when it contains it (so location filters still hold), else both are kept.
              const keys = new Set(d.locations.map(normKey));
              job.locations = d.locations.length && job.locations.every((l) => keys.has(normKey(l)))
                ? d.locations : [...new Set([...job.locations, ...d.locations])];
              job.country_codes = [...new Set([...job.country_codes, ...d.country_codes])].sort();
            }
          }
          let ready = job;
          if (needsJobPage(job)) {
            if (!inTime(pageCache.get(job.job_id))) { cutForTime(); break; }
            const d = await liveJobPage(job);
            if (d === NO_TIME) { cutForTime(); break; }
            if (d === 'closed') { summary.skipped_closed += 1; continue; }
            ready = mergeJobDetail(job, d);
          }
          const { kw, _board, d, ...out } = ready;
          await emit(out);
        }
      }
    } finally {
      await flush(); // rows prepared so far reach the dataset also when the delivery stops or fails
    }
  }

  async function runLive(boards) {
    summary.boards_requested = boards.length;
    // Several sites of one Workday tenant / Oracle pod share a host: read them one after another.
    const groups = new Map();
    for (const b of boards) {
      const k = ROBOTS_CHECKED_ATS.includes(b.ats) ? boardHost(b) : boardKey(b);
      (groups.get(k) || groups.set(k, []).get(k)).push(b);
    }
    const results = await mapLimit([...groups.values()], 6, async (group) => {
      const out = [];
      for (const b of group) out.push(...await liveOne(b));
      return out;
    });
    const jobs = [];
    for (const job of dedupeJobs(results.flat())) {
      const r = search(job, nowMs);
      if (r && accept(job, r)) jobs.push(job);
    }
    jobs.sort(ranked ? rankCmp : newestCmp);
    await deliver(jobs, { prechecked: true });
  }

  /** One live board -> its jobs ([] when it failed; the failure is recorded in the summary). */
  async function liveOne(b) {
    try {
      const r = await fetchBoard(b, {
        fetchJson: paced, fetchText, now: () => new Date(nowMs), deadline, robotsCache, ...(deps.maxJobsPerBoard ? { maxJobs: deps.maxJobsPerBoard } : {}),
      });
      summary.boards_ok += 1;
      if (r.truncated) {
        summary.boards_truncated += 1;
        log(`Board ${boardKey(b)}: read the newest ${r.jobs.length} of ${r.total} jobs (per-site cap / time budget).`);
      }
      return r.jobs;
    } catch (e) {
      summary.boards_failed += 1;
      summary.failed_boards.push({ board: boardKey(b), status: e.status ?? null, failure_class: e.failureClass || 'unknown', ...(e.robots ? { robots: true } : {}), ...(e.transient ? { transient: true } : {}) });
      log(`Board ${boardKey(b)} failed: ${e.message}`);
      return [];
    }
  }

  /** Built-in boards for a live fallback; a platform FALLBACK_BOARDS lacks (Workday, Personio, Teamtailor) gets its own. */
  function fallbackBoards() {
    const base = deps.fallbackBoards || FALLBACK_BOARDS;
    if (!opts.ats.length || base.some((b) => opts.ats.includes(b.ats))) return base;
    const extra = opts.ats.flatMap((a) => EXTRA_FALLBACK_BOARDS[a] || []);
    return extra.length ? extra : base;
  }

  async function runFallback(reason, code) {
    const boards = fallbackBoards();
    log(`${reason}; falling back to live fetch of ${boards.length} built-in boards.`);
    summary.used_fallback = true;
    summary.fallback_reason = code;
    summary.mode = 'fallback_live';
    await runLive(boards);
    return summary;
  }

  if (opts.mode === 'live') {
    if (opts.boards.length === 0) throw Object.assign(new Error(`No supported job-board URL in input: ${opts.badRefs.join(', ')}`), { failureClass: 'http_error' });
    await runLive(opts.boards);
    return summary;
  }

  // Search mode: stream the slim index; fall back to live boards when it is unreachable.
  let index;
  try {
    index = await openIndex(deps);
  } catch (e) {
    return runFallback(`Jobs index unreachable (${e.message})`, 'index_unreachable');
  }
  // Employer-board shards plus the aggregator sources this Actor opted into (deps.aggregators; default none).
  const manifest = withAggregators(index.manifest, deps.aggregators);
  aggIndex = index;
  // A platform the index does not hold yet (a newly added source before its first nightly build).
  if (opts.ats.length && !manifest.shards.some((s) => opts.ats.includes(s.ats))) {
    const own = fallbackBoards().filter((b) => opts.ats.includes(b.ats));
    if (own.length) {
      summary.index_built_at = index.manifest.built_at;
      return runFallback(`The jobs index (built ${index.manifest.built_at}) has no ${opts.ats.join('/')} jobs yet`, 'platform_not_indexed');
    }
  }
  summary.index_built_at = manifest.built_at;
  summary.index_jobs = manifest.jobs;

  let shardAllow = null;
  if (opts.companies.length) {
    const { allow, matched } = shardsForCompanies(await readDirectory(index), opts.companies);
    shardAllow = allow;
    // Aggregator shards are not in the directory: all of them are scanned (the company filter runs on each job).
    for (let i = index.manifest.shards.length; i < manifest.shards.length; i += 1) shardAllow.add(i);
    log(`companies filter matched ${matched.length} boards in the index${matched.length ? '' : ' - add the company board URL in live mode (companyUrls) if it is not indexed yet'}.`);
  }
  const order = selectShards(manifest, opts, { since: tracker?.since ?? null, now: nowMs, shardAllow });
  summary.shards_total = order.length;
  const shardFailed = (i, e) => {
    summary.shards_failed += 1;
    log(`Skipping shard ${manifest.shards[i].file}: ${e.message}`);
    if (summary.shards_failed === order.length) throw e; // nothing readable: fail loudly
  };

  // Candidates are collected into a bounded top-K (K = 3 x maxResults, max 3,000) and only the delivered
  // set gets live descriptions. When more than K candidates exist and the run still needs rows after
  // delivering them (closed jobs, or maxResults > 1,000), another pass collects the next K strictly
  // below the last candidate of the previous pass.
  //  - with keywords: relevance order (rank.js) over every needed shard;
  //  - without: newest first, one posted-date band at a time (all ATSs of the band merged), so the run
  //    stops after the first bands that fill maxResults.
  const K = deps.topK || Math.min(3000, opts.maxResults * 3);
  const cmp = ranked ? rankCmp : newestCmp;
  let lastScanMs = 0;
  async function collectAndDeliver(shardIdxs) {
    let boundary = null;
    let pass = 0;
    while (!stopped) {
      // Another pass over the index takes about as long as the last one: not started when the run's timeout is nearer.
      if (lastScanMs && !deadline.hasTimeFor(lastScanMs * 1.5 + DELIVERY.stopReserveMs)) { cutForTime(); return; }
      pass += 1;
      summary.ranking_passes += 1;
      const first = pass === 1;
      const top = new TopK(K, cmp);
      const t0 = Date.now();
      await mapLimit(shardIdxs, SHARD_CONCURRENCY, async (i) => {
        let acc;
        try {
          acc = await scanShard(index, manifest.shards[i], () => {
            const local = new TopK(K, cmp);
            const c = { matched: 0, skipped_seen: 0 };
            return {
              local, c,
              add: (job) => {
                if (delivered.has(job.job_id)) return;
                const r = search(job, nowMs);
                if (!r || !accept(job, r, c)) return;
                if (boundary && cmp(boundary, job) >= 0) return; // already ranked in an earlier pass
                local.push(job);
              },
            };
          }, { log, prefilter });
        } catch (e) { if (first) shardFailed(i, e); return; }
        if (first) { summary.shards_read += 1; summary.matched += acc.c.matched; summary.skipped_seen += acc.c.skipped_seen; }
        top.dropped += acc.local.dropped;
        for (const job of acc.local.heap) top.push(job);
      });
      const list = top.sorted();
      const t1 = Date.now();
      summary.index_scan_ms += t1 - t0;
      lastScanMs = Math.max(lastScanMs, t1 - t0);
      if (!list.length) return;
      await deliver(list, { prechecked: true });
      summary.delivery_ms += Date.now() - t1;
      if (!top.dropped) return;
      boundary = list[list.length - 1];
    }
  }

  if (ranked) {
    await collectAndDeliver(order);
  } else {
    const bands = [...new Set(order.map((i) => manifest.shards[i].band))];
    for (const band of bands) {
      if (stopped) break;
      await collectAndDeliver(order.filter((i) => manifest.shards[i].band === band));
    }
  }
  return summary;
}
