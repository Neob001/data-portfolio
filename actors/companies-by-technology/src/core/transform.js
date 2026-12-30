// Pure logic: ATS board detection, API URLs, per-ATS job normalization and cross-ATS dedupe.
// Shared by the Actor (live mode) and scripts/jobs_index/build_index.mjs (the jobs index).
import { clean, cleanDescription, snippetOf, normKey, companyKey, decodeEntities } from './text.js';
import { countryCodes } from './geo.js';
import { parseXml, child, childrenOf, textOf } from './xml.js';

export const ATS_LIST = ['greenhouse', 'lever', 'ashby', 'workable', 'recruitee', 'workday', 'personio', 'teamtailor', 'jazzhr', 'oracle', 'pinpoint', 'paylocity'];
// Platforms whose boards are career sites rather than documented JSON APIs: robots.txt of the board's host is
// read (Accept: text/plain) and must allow the paths we read BEFORE any other request to that host.
export const ROBOTS_CHECKED_ATS = ['workday', 'personio', 'teamtailor', 'jazzhr', 'pinpoint', 'oracle', 'paylocity'];
// Platforms whose list has no descriptions: each delivered job gets one detail call (detailUrlFor / parseJobDetail).
export const DETAIL_ATS = ['workday', 'oracle'];
// Platforms whose list is an HTML page without descriptions: the description (and posting date) is on each job's own
// page, as schema.org JobPosting data (parseJobPage). A delivered job without one gets its page read.
export const JOB_PAGE_ATS = ['jazzhr', 'paylocity'];
// Platforms whose descriptions are stored with the index when it is built (manifest.desc, see index_format.js), so an
// Actor run that delivers their jobs from the index asks the platform nothing: every company of theirs sits on ONE
// shared host, and one request per delivered job, by every user's run, would all land there. A job of theirs enters
// the index only once its page was read (index_writer.js addBoard). Live mode (a company the user names) still reads
// that company's list and job pages, paced and bounded as before.
export const STORED_DESCRIPTION_ATS = ['paylocity'];
// Job boards read through their own public API (not an employer's ATS board). Their jobs live in a separate part of
// the index (manifest.agg, see index_format.js) that only Actors opting in read; ATS_LIST stays employer boards only.
export const AGGREGATOR_SOURCES = ['himalayas'];
export const HIMALAYAS_API = 'https://himalayas.app/jobs/api';
export const WORKPLACE_TYPES = ['remote', 'hybrid', 'onsite', 'unknown'];
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'temporary', 'internship', 'other'];
export const SALARY_PERIODS = ['year', 'month', 'week', 'day', 'hour'];

// ------------------------------------------------------------------ board detection
// Teamtailor hosts that are not company career sites (first label).
const TT_RESERVED = ['www', 'app', 'api', 'cdn', 'assets', 'scripts', 'static', 'support', 'help', 'status', 'docs', 'blog',
  'partner', 'partners', 'marketplace', 'jobs', 'mail', 'go', 'demo', 'staging', 'test', 'sandbox', 'developer', 'developers'];
// JazzHR ({co}.applytojob.com) and Pinpoint ({co}.pinpointhq.com) hosts that are not company career sites.
// "pinpoint" itself is the vendor's own careers tenant, whose robots.txt disallows everything.
const HOSTED_RESERVED = ['www', 'app', 'api', 'cdn', 'assets', 'static', 'support', 'help', 'status', 'docs', 'blog',
  'developers', 'developer', 'mail', 'demo', 'staging', 'test', 'sandbox', 'login', 'auth', 'sso'];
const TOKEN = '([A-Za-z0-9][A-Za-z0-9_.%-]*)';
export const BOARD_PATTERNS = [
  { ats: 'greenhouse', rx: new RegExp(`(?:boards|job-boards)\\.greenhouse\\.io/embed/job_board\\?for=${TOKEN}`, 'i') },
  { ats: 'greenhouse', rx: new RegExp(`(?:boards|job-boards)\\.greenhouse\\.io/${TOKEN}`, 'i') },
  { ats: 'greenhouse', rx: new RegExp(`boards-api\\.greenhouse\\.io/v1/boards/${TOKEN}`, 'i') },
  { ats: 'lever', rx: new RegExp(`jobs\\.eu\\.lever\\.co/${TOKEN}`, 'i'), region: 'eu' },
  { ats: 'lever', rx: new RegExp(`api\\.eu\\.lever\\.co/v0/postings/${TOKEN}`, 'i'), region: 'eu' },
  { ats: 'lever', rx: new RegExp(`jobs\\.lever\\.co/${TOKEN}`, 'i') },
  { ats: 'lever', rx: new RegExp(`api\\.lever\\.co/v0/postings/${TOKEN}`, 'i') },
  { ats: 'ashby', rx: new RegExp(`jobs\\.ashbyhq\\.com/${TOKEN}`, 'i') },
  { ats: 'ashby', rx: new RegExp(`api\\.ashbyhq\\.com/posting-api/job-board/${TOKEN}`, 'i') },
  { ats: 'workable', rx: new RegExp(`apply\\.workable\\.com/(?:api/v\\d/widget/accounts/)?${TOKEN}`, 'i') },
  { ats: 'workable', rx: /(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.workable\.com(?:\/|$)/i, skip: ['www', 'apply', 'help', 'resources'] },
  { ats: 'recruitee', rx: /(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.recruitee\.com(?:\/|$)/i, skip: ['www', 'app', 'api', 'blog', 'support'] },
  { ats: 'personio', rx: /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.jobs\.personio\.(?:de|com)(?:[/?#]|$)/i, skip: ['www', 'api', 'app'] },
  { ats: 'teamtailor', rx: /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*(?:\.[a-z]{2})?)\.teamtailor\.com(?:[/?#]|$)/i, skip: TT_RESERVED },
  { ats: 'jazzhr', rx: /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.applytojob\.com(?:[/?#]|$)/i, skip: HOSTED_RESERVED },
  { ats: 'pinpoint', rx: /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.pinpointhq\.com(?:[/?#]|$)/i, skip: HOSTED_RESERVED },
  // Paylocity Recruiting: a company's list page (or its "join our talent community" page), token = the company GUID.
  { ats: 'paylocity', rx: /^(?:https?:\/\/)?recruiting\.paylocity\.com\/recruiting\/(?:jobs\/all|publicleads\/new)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i },
];
const RESERVED_FIRST_SEGMENT = new Set(['embed', 'v1', 'j', 'api', 'jobs', 'static', 'assets']);

/**
 * One board reference -> { ats, token, region? } or null. Accepts board URLs (any page of the board)
 * and explicit "ats:token" strings such as "greenhouse:gitlab" or "lever:eu:acme".
 */
export function parseBoardRef(ref) {
  const b = boardRefOf(ref);
  return b && SWITCHED_OFF_ATS.has(b.ats) ? null : b;
}

/**
 * Platforms that are built but switched off for live reads: parseBoardRef() accepts no board of theirs, so no Actor
 * reads one from a user's input (a Paylocity address in `companyUrls` is "not a supported board", as before the source
 * was built). The nightly index build has its own switch (build_index.mjs --paylocity). To switch a platform on: take
 * it out of this set, run scripts/sync_jobs_core.py and rebuild the Actors.
 */
export const SWITCHED_OFF_ATS = new Set(['paylocity']);

/** parseBoardRef() without the SWITCHED_OFF_ATS check. */
export function boardRefOf(ref) {
  const s = String(ref ?? '').trim();
  if (!s) return null;
  const explicit = s.match(/^(greenhouse|lever|ashby|workable|recruitee|personio|teamtailor|jazzhr|pinpoint|paylocity):(?:(eu):)?([^\s/?#]+)$/i);
  if (explicit) {
    const ats = explicit[1].toLowerCase();
    if (ats === 'paylocity') return !explicit[2] && paylocityToken(explicit[3]) ? { ats, token: paylocityToken(explicit[3]) } : null;
    return withRegion({ ats, token: fixCase(ats, decodeURIComponent(explicit[3])) }, explicit[2] && ats === 'lever' ? 'eu' : null);
  }
  if (/\.oraclecloud\.com(?:[:/]|$)|^oracle:|^[a-z0-9][a-z0-9-]*\.fa(?:\.[a-z0-9.-]+)?\//i.test(s)) return parseOracleRef(s);
  if (/myworkday(?:jobs|site)\.com|^workday:|^[a-z0-9][a-z0-9-]*\.wd\d{1,3}\//i.test(s)) return parseWorkdayRef(s);
  for (const p of BOARD_PATTERNS) {
    const m = s.match(p.rx);
    if (!m) continue;
    const token = decodeURIComponent(m[1]);
    if (p.skip?.includes(token.toLowerCase().split('.')[0])) continue;
    if (RESERVED_FIRST_SEGMENT.has(token.toLowerCase())) continue;
    return withRegion({ ats: p.ats, token: fixCase(p.ats, token) }, p.region);
  }
  return null;
}
const withRegion = (b, region) => (region ? { ...b, region } : b);
const fixCase = (ats, t) => (['greenhouse', 'recruitee', 'personio', 'teamtailor', 'jazzhr', 'pinpoint', 'paylocity'].includes(ats) ? t.toLowerCase() : t);

// ------------------------------------------------------------------ Paylocity Recruiting
// Every company on Paylocity Recruiting has one public list page on ONE host shared by all of them:
// https://recruiting.paylocity.com/recruiting/jobs/All/<guid>[/<Company-Name>] (the name part is optional, measured
// 2026-12-30). The page carries all of the company's open jobs as JSON (`window.pageData = {...}`): title, place,
// publication date, remote flag; no description. A job's page, /Recruiting/Jobs/Details/<JobId>, has schema.org
// JobPosting data (description, pay). Token: the company GUID, lowercase. job_id = paylocity:<guid>:<JobId>.
export const PAYLOCITY_HOST = 'recruiting.paylocity.com';
const PAYLOCITY_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Company GUID as written anywhere -> the board token (lowercase), or null when it is not a GUID. */
export function paylocityToken(s) {
  const t = String(s ?? '').trim();
  return PAYLOCITY_GUID.test(t) ? t.toLowerCase() : null;
}

/** Paylocity job number -> its page (the only job address we read or publish). */
export const paylocityJobUrl = (id) => `https://${PAYLOCITY_HOST}/Recruiting/Jobs/Details/${id}`;

// Platforms whose companies all share ONE host: a refusal (HTTP 403 / 429) is about us, not about one company. The
// refused request is never repeated, the board's remaining job pages are not asked for, and a run asks the platform
// nothing more (runFeed). Their requests never follow a redirect either (hostedOpts in feed.js).
export const SINGLE_HOST_ATS = ['paylocity'];

/**
 * Paylocity answers a company or a job that no longer exists with a redirect to its "job not found" page (measured
 * 2026-12-30: HTTP 302, Location /Recruiting/Jobs/JobNotFound). Redirects are never followed; this one means "gone".
 * `e`: the error of a request made with noRedirect (its .status and .location).
 */
export const paylocityGone = (e) => e?.status >= 300 && e?.status < 400 && /\/jobnotfound(?:[/?#]|$)/i.test(String(e?.location ?? ''));

/** Is this HTML a Paylocity job page (its pageData names the job)? A page that is neither that nor JobPosting data is not one of theirs. */
export const isPaylocityJobPage = (html) => typeof paylocityPageData(html)?.jobTitle === 'string';

export function boardKey({ ats, token, region }) {
  return `${ats}${region ? `:${region}` : ''}:${String(token).toLowerCase()}`;
}

// ------------------------------------------------------------------ Workday career sites
// A Workday "board" is one public career site: https://<tenant>.<wdN>.myworkdayjobs.com/<site>.
// Its token is "<tenant>.<wdN>/<site>" (tenant and data-center lowercase, site as published; Workday
// treats site names case-insensitively). The site's own page loads its jobs from the CXS JSON endpoint
// POST /wday/cxs/<tenant>/<site>/jobs and one job from GET /wday/cxs/<tenant>/<site>/job/<path>.
const WD_LOCALE = /^[a-z]{2}(?:-[a-z]{2,4})?$/i;
const WD_SITE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const WD_TENANT = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const WD_RESERVED = new Set(['wday', 'robots.txt', 'favicon.ico', 'refreshfacet', 'sitemap.xml', 'llms.txt', 'assets', 'static',
  'api', 'talentcommunity', 'recruiting', 'job', 'jobs.xml', 'login', 'apply', 'cxs']);

function workdayBoard(tenant, wd, site) {
  let s;
  try { s = decodeURIComponent(site); } catch { return null; }
  if (!WD_TENANT.test(tenant) || !WD_SITE.test(s) || WD_LOCALE.test(s) || WD_RESERVED.has(s.toLowerCase())
    || /\.(txt|xml|json|html?|ico|png|jpe?g|svg|js|css)$/i.test(s)) return null;
  return { ats: 'workday', token: `${tenant.toLowerCase()}.${wd.toLowerCase()}/${s}` };
}

const pathSegments = (p) => String(p || '').split(/[?#]/)[0].split('/').filter(Boolean);

/**
 * Workday reference -> { ats: 'workday', token } or null. Accepts career-site URLs (any page of the
 * site, with or without a locale prefix such as /en-US/), job URLs, CXS API URLs, the
 * <wdN>.myworkdaysite.com/recruiting/<tenant>/<site> host form, "workday:<tenant>.<wdN>/<site>"
 * and the bare token "<tenant>.<wdN>/<site>".
 */
export function parseWorkdayRef(ref) {
  const s = String(ref ?? '').trim();
  let m = s.match(/^(?:workday:)?([a-z0-9][a-z0-9-]*)\.(wd\d{1,3})\/([^\s/?#]+)\/?$/i);
  if (m) return workdayBoard(m[1], m[2], m[3]);
  m = s.match(/^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.(wd\d{1,3})\.myworkdayjobs\.com(\/[^\s]*)?$/i);
  if (m) {
    let segs = pathSegments(m[3]);
    if (segs[0]?.toLowerCase() === 'wday') return segs[1]?.toLowerCase() === 'cxs' && segs[3] ? workdayBoard(m[1], m[2], segs[3]) : null;
    if (segs.length > 1 && WD_LOCALE.test(segs[0])) segs = segs.slice(1);
    return segs[0] ? workdayBoard(m[1], m[2], segs[0]) : null;
  }
  m = s.match(/^(?:https?:\/\/)?(wd\d{1,3})\.myworkdaysite\.com(\/[^\s]*)?$/i);
  if (m) {
    let segs = pathSegments(m[2]);
    if (segs[0]?.toLowerCase() === 'wday') return segs[1]?.toLowerCase() === 'cxs' && segs[3] ? workdayBoard(segs[2], m[1], segs[3]) : null;
    if (segs.length > 1 && WD_LOCALE.test(segs[0])) segs = segs.slice(1);
    return segs[0]?.toLowerCase() === 'recruiting' && segs[2] ? workdayBoard(segs[1], m[1], segs[2]) : null;
  }
  return null;
}

/** "<tenant>.<wdN>/<site>" -> { tenant, wd, site, host } */
export function workdayParts(token) {
  const [tw, ...rest] = String(token).split('/');
  const [tenant, wd] = tw.split('.');
  return { tenant: tenant.toLowerCase(), wd: (wd || '').toLowerCase(), site: rest.join('/'), host: `${tenant.toLowerCase()}.${(wd || '').toLowerCase()}.myworkdayjobs.com` };
}

/** CXS detail URL of one Workday job, from its public job_url (…/<site>/job/<location>/<slug>). */
export function workdayDetailUrl(board, jobUrl) {
  const { host, tenant, site } = workdayParts(board.token);
  let path;
  try { path = new URL(jobUrl).pathname; } catch { return null; }
  const i = path.indexOf('/job/');
  return i < 0 ? null : `https://${host}/wday/cxs/${tenant}/${encodeURIComponent(site)}${path.slice(i)}`;
}

/** Paths a robots.txt must allow before we read a Workday site (list, detail, the site's own pages). */
export function workdayRobotsPaths(board) {
  const { tenant, site } = workdayParts(board.token);
  return [`/wday/cxs/${tenant}/${site}/jobs`, `/wday/cxs/${tenant}/${site}/job/`, `/${site}/`];
}

/**
 * Workday's relative "postedOn" label -> ISO date (UTC midnight) relative to the fetch time, or null.
 * "Posted Today" = fetch day, "Posted Yesterday" = -1 day, "Posted 5 Days Ago" = -5 days and
 * "Posted 30+ Days Ago" = -30 days (meaning: 30 or more days ago; Workday gives no exact date in lists).
 */
export function workdayPostedAt(postedOn, fetchedAt) {
  const s = String(postedOn || '').toLowerCase();
  let days = null;
  if (/\btoday\b|\bjust posted\b/.test(s)) days = 0;
  else if (/\byesterday\b/.test(s)) days = 1;
  else {
    const m = s.match(/(\d{1,4})\s*\+?\s*days?\s+ago/);
    if (m) days = Number(m[1]);
  }
  const base = new Date(fetchedAt ?? Date.now());
  if (days === null || Number.isNaN(base.getTime())) return null;
  base.setUTCHours(0, 0, 0, 0);
  return new Date(base.getTime() - days * 86400000).toISOString();
}

/** Workday remoteType ("Remote", "Hybrid", "On-site", "Primarily On-Site / Occasionally from Home"...). */
export function workdayWorkplace(v) {
  const s = normKey(v);
  if (!s) return null;
  if (/hybrid|\bflex|occasional|partially remote|partly remote/.test(s)) return 'hybrid';
  if (/remote|home based|work from home|virtual|telecommut/.test(s)) return 'remote';
  if (/on ?site|in office|office based/.test(s)) return 'onsite';
  return null;
}

/** Stable per-site job id: the requisition id after the last "_" of the posting path, else the slug. */
export function workdayJobId(externalPath) {
  const slug = decodeURIComponent(pathSegments(externalPath).pop() || '');
  const tail = slug.includes('_') ? slug.slice(slug.lastIndexOf('_') + 1) : '';
  return /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(tail) && /\d/.test(tail) ? tail : slug;
}

function workdayPathLocation(externalPath) {
  const segs = pathSegments(externalPath);
  if (segs[0] !== 'job' || segs.length < 3) return null;
  let loc;
  try { loc = decodeURIComponent(segs[1]); } catch { return null; }
  return clean(loc.replace(/-+/g, ' '));
}

/** Prettified tenant ("ibm" -> "IBM", "capitalone" -> "Capitalone"): last-resort company name. */
export function workdayTenantName(token) {
  const t = workdayParts(token).tenant;
  if (!t) return String(token);
  return t.length <= 3 ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1);
}

// ------------------------------------------------------------------ Oracle Recruiting Cloud career sites
// An Oracle "board" is one public career site of a customer pod (owner APPROVE 2026-12-16, Tier A):
//   https://<pod>.fa[.<region>].oraclecloud.com/hcmUI/CandidateExperience/<lang>/sites/<site>[/job/<id>]
// Token: "<pod>.fa.<region>/<site number>". <site> in a URL is the site number (CX, CX_1, CX_3001) or a name the customer
// chose ("jobsearch"); the site's page names the number (data-sitenumber) and the company (og:site_name).
// The page loads its jobs from the pod's REST resources recruitingCEJobRequisitions (list) and ...Details (one job).
// A site number the pod does not know is NOT an error there: the pod answers with its default site's jobs. So a
// pasted site is always resolved through its page first (fetchOracleBoard), and the index build drops a job a pod
// already listed on another of its sites.
// PERSONAL DATA (Tier C, owner condition): the detail resource also has ExternalContactName, ExternalContactEmail and
// HiringManager. Every request names the fields it wants (`fields=`), so these are never sent to us, and the parsers
// copy named fields only. Never add them, nor requisitionFlexFields (free customer-defined fields), to either list.
const ORACLE_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.fa(?:\.[a-z0-9-]{1,30}){0,2}$/;
const ORACLE_SITE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const ORACLE_NOT_SITES = /^hcm(?:ui|restapi)$/i; // first path segments of a pod
const ORACLE_REST = '/hcmRestApi/resources/latest';
export const ORACLE_LIST_FIELDS = ['Id', 'Title', 'PostedDate', 'PrimaryLocation', 'PrimaryLocationCountry', 'WorkplaceTypeCode', 'JobFamily',
  'JobFunction', 'JobSchedule', 'ContractType', 'JobType', 'Department', 'ShortDescriptionStr'];
export const ORACLE_DETAIL_FIELDS = ['Id', 'Title', 'ExternalDescriptionStr', 'ExternalResponsibilitiesStr', 'ExternalQualificationsStr',
  'CorporateDescriptionStr', 'OrganizationDescriptionStr', 'ShortDescriptionStr', 'PrimaryLocation', 'PrimaryLocationCountry', 'JobSchedule',
  'ContractType', 'JobType', 'WorkplaceTypeCode'];

/** A site's own number ("CX", "CX_3001"), as opposed to a URL name that its page must resolve. */
export const isOracleSiteNumber = (site) => /^CX(?:_\d+)?$/.test(String(site));

function oracleBoard(host, site) {
  let s;
  try { s = decodeURIComponent(site); } catch { return null; }
  const h = host.toLowerCase();
  if (!ORACLE_HOST.test(h) || !ORACLE_SITE.test(s) || ORACLE_NOT_SITES.test(s)) return null;
  return { ats: 'oracle', token: `${h}/${/^cx(?:_\d+)?$/i.test(s) ? s.toUpperCase() : s}` };
}

/**
 * Oracle reference -> { ats: 'oracle', token } or null. Accepts any page of a career site (with or without the
 * language segment), "oracle:<pod>.fa.<region>/<site>" and the bare token.
 */
export function parseOracleRef(ref) {
  const s = String(ref ?? '').trim();
  let m = s.match(/^(?:oracle:)?([a-z0-9][a-z0-9.-]*?)(?:\.oraclecloud\.com)?\/([^\s/?#]+)\/?$/i);
  if (m) return oracleBoard(m[1], m[2]);
  m = s.match(/^(?:https?:\/\/)?([a-z0-9][a-z0-9.-]*)\.oraclecloud\.com(?::443)?\/hcmUI\/CandidateExperience\/(?:[a-z-]{2,10}\/)?sites\/([^\s/?#]+)/i);
  return m ? oracleBoard(m[1], m[2]) : null;
}

/** "<pod>.fa.<region>/<site>" -> { pod, site, host } */
export function oracleParts(token) {
  const [pod, ...rest] = String(token).split('/');
  return { pod: pod.toLowerCase(), site: rest.join('/'), host: `${pod.toLowerCase()}.oraclecloud.com` };
}

/** One page of a site's job list, newest first. Only ORACLE_LIST_FIELDS are requested. */
export function oracleListUrl(board, offset = 0, limit = 200) {
  const { host, site } = oracleParts(board.token);
  return `https://${host}${ORACLE_REST}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations`
    + `&fields=TotalJobsCount;requisitionList:${ORACLE_LIST_FIELDS.join(',')};requisitionList.secondaryLocations:Name,CountryCode`
    + `&finder=findReqs;siteNumber=${encodeURIComponent(site)},limit=${limit},offset=${offset},sortBy=POSTING_DATES_DESC`;
}

/** Detail URL of one Oracle job, from its public job_url (.../sites/<site>/job/<id>). Only ORACLE_DETAIL_FIELDS are requested. */
export function oracleDetailUrl(board, jobUrl) {
  const { host, site } = oracleParts(board.token);
  let id;
  try { id = decodeURIComponent(new URL(jobUrl).pathname.match(/\/job\/([^/]+)/)?.[1] || ''); } catch { return null; }
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) return null;
  return `https://${host}${ORACLE_REST}/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations`
    + `&fields=${ORACLE_DETAIL_FIELDS.join(',')};secondaryLocations:Name,CountryCode`
    + `&finder=ById;Id=%22${encodeURIComponent(id)}%22,siteNumber=${encodeURIComponent(site)}`;
}

/** Detail call of a DETAIL_ATS job. */
export const detailUrlFor = (board, jobUrl) => (board.ats === 'oracle' ? oracleDetailUrl(board, jobUrl) : workdayDetailUrl(board, jobUrl));

// ------------------------------------------------------------------ Personio / Teamtailor career-site feeds
// Personio: every career page <company>.jobs.personio.de (the same accounts answer on .jobs.personio.com)
// publishes its open positions as XML at /xml, documented by Personio for job portals
// (developer.personio.de "Retrieving open positions"). Without a parameter it answers in the account's
// default language; ?language=en returns English texts, and an EMPTY description for a position that has no
// English version (measured: 290 of 322 positions on one German board), so the core reads the default feed
// and only asks for ?language=en when a position came without description (personioEnglishUrl). Token: the
// company subdomain.
// Teamtailor: every career site publishes an RSS 2.0 feed of its open jobs at /jobs.rss (linked from its
// /jobs page as rel=alternate), with descriptions, structured locations, department and remote status. A page
// holds at most 100 items; ?offset=100, 200... returns the next ones (measured: 639 distinct jobs in 7 pages).
// A group site may list jobs whose links point to its sister sites / custom domains: job_url is the item link.
// Token: the host labels before .teamtailor.com ("acme", regional "acme.na"), or the full host of a
// Teamtailor-hosted custom domain ("careers.acme.com").
const TT_REGIONAL = /^[a-z0-9][a-z0-9-]*\.[a-z]{2}$/;

/** Host of a board read through a career-site feed (Personio, Teamtailor) or a Workday site; else null. */
export function boardHost(board) {
  const t = String(board.token).toLowerCase();
  if (board.ats === 'workday') return workdayParts(board.token).host;
  if (board.ats === 'oracle') return oracleParts(board.token).host;
  if (board.ats === 'personio') return `${t}.jobs.personio.de`;
  if (board.ats === 'teamtailor') return !t.includes('.') || TT_REGIONAL.test(t) ? `${t}.teamtailor.com` : t;
  if (board.ats === 'jazzhr') return `${t}.applytojob.com`;
  if (board.ats === 'pinpoint') return `${t}.pinpointhq.com`;
  if (board.ats === 'paylocity') return PAYLOCITY_HOST; // one host for every company
  return null;
}

/** Teamtailor feed page: offset 0 is the plain /jobs.rss. */
export const teamtailorPageUrl = (board, offset) => `${apiUrlFor(board)}${offset ? `?offset=${offset}` : ''}`;

/** Personio feed in English: fills descriptions of positions whose default-language text is empty. */
export const personioEnglishUrl = (board) => `https://${boardHost(board)}/xml?language=en`;

/** Paths a robots.txt must allow before we read a board of a robots-checked platform. */
export function robotsPathsFor(board) {
  if (board.ats === 'workday') return workdayRobotsPaths(board);
  if (board.ats === 'oracle') return [`${ORACLE_REST}/recruitingCEJobRequisitions`, `${ORACLE_REST}/recruitingCEJobRequisitionDetails`, '/hcmUI/CandidateExperience/'];
  if (board.ats === 'personio') return ['/xml', '/job/'];
  if (board.ats === 'teamtailor') return ['/jobs.rss', '/jobs.rss?offset=100', '/jobs/'];
  // JazzHR: the career page (job list) and the job pages under it. Pinpoint: the postings feed and job pages
  // (single postings a tenant disallows are dropped job by job, see jobPathsFor).
  if (board.ats === 'jazzhr') return ['/apply', '/apply/'];
  if (board.ats === 'pinpoint') return ['/postings.json', '/en/postings/', '/postings/'];
  // Paylocity: the company's list page and the job pages (path case as the site links them).
  if (board.ats === 'paylocity') return [`/recruiting/jobs/All/${String(board.token).toLowerCase()}`, '/Recruiting/Jobs/Details/'];
  return [];
}

/**
 * Paths of one job's page that robots.txt must also allow (JazzHR, Pinpoint): a tenant can disallow single
 * postings (Pinpoint lists "Disallow: /postings/<uuid>" for unlisted ones), and those jobs are never kept.
 */
export function jobPathsFor(board, job) {
  let path;
  try { path = new URL(job.job_url).pathname; } catch { return null; }
  if (board.ats === 'pinpoint') {
    const uuid = path.match(/\/postings\/([0-9a-f-]{8,})/i)?.[1];
    return uuid ? [path, `/postings/${uuid}`] : [path];
  }
  return [path];
}

export function apiUrlFor({ ats, token, region }) {
  if (ats === 'himalayas') return HIMALAYAS_API;
  if (ats === 'jazzhr') return `https://${boardHost({ ats, token })}/apply`;
  if (ats === 'pinpoint') return `https://${boardHost({ ats, token })}/postings.json`;
  if (ats === 'paylocity') return `https://${PAYLOCITY_HOST}/recruiting/jobs/All/${String(token).toLowerCase()}`;
  if (ats === 'personio') return `https://${boardHost({ ats, token })}/xml`;
  if (ats === 'teamtailor') return `https://${boardHost({ ats, token })}/jobs.rss`;
  if (ats === 'oracle') { // short form for source_url; the requests themselves are oracleListUrl / oracleDetailUrl
    const { host, site } = oracleParts(token);
    return `https://${host}${ORACLE_REST}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList&finder=findReqs;siteNumber=${site}`;
  }
  if (ats === 'workday') {
    const { host, tenant, site } = workdayParts(token);
    return `https://${host}/wday/cxs/${tenant}/${encodeURIComponent(site)}/jobs`;
  }
  const t = encodeURIComponent(token);
  if (ats === 'greenhouse') return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true`;
  if (ats === 'lever') return `https://api${region === 'eu' ? '.eu' : ''}.lever.co/v0/postings/${t}?mode=json`;
  if (ats === 'ashby') return `https://api.ashbyhq.com/posting-api/job-board/${t}?includeCompensation=true`;
  if (ats === 'workable') return `https://apply.workable.com/api/v1/widget/accounts/${t}?details=true`;
  if (ats === 'recruitee') return `https://${t}.recruitee.com/api/offers/`;
  return null;
}

export function boardUrlFor({ ats, token, region }) {
  if (ats === 'himalayas') return `https://himalayas.app/companies/${encodeURIComponent(token)}/jobs`;
  if (ats === 'jazzhr') return `https://${boardHost({ ats, token })}/apply`;
  if (ats === 'pinpoint') return `https://${boardHost({ ats, token })}/`;
  if (ats === 'paylocity') return `https://${PAYLOCITY_HOST}/recruiting/jobs/All/${String(token).toLowerCase()}`;
  if (ats === 'personio') return `https://${boardHost({ ats, token })}/`;
  if (ats === 'teamtailor') return `https://${boardHost({ ats, token })}/jobs`;
  if (ats === 'greenhouse') return `https://job-boards.greenhouse.io/${token}`;
  if (ats === 'lever') return `https://jobs${region === 'eu' ? '.eu' : ''}.lever.co/${token}`;
  if (ats === 'ashby') return `https://jobs.ashbyhq.com/${encodeURIComponent(token)}`;
  if (ats === 'workable') return `https://apply.workable.com/${token}/`;
  if (ats === 'recruitee') return `https://${token}.recruitee.com/`;
  if (ats === 'oracle') {
    const { host, site } = oracleParts(token);
    return `https://${host}/hcmUI/CandidateExperience/en/sites/${site}`;
  }
  if (ats === 'workday') {
    const { host, site } = workdayParts(token);
    return `https://${host}/${site}`;
  }
  return null;
}

/** ATS of an API URL (for per-host pacing). Hosted career sites first: a tenant may be called "greenhouse…". */
export function atsOfUrl(url) {
  const u = String(url);
  if (/\.myworkday(?:jobs|site)\.com\//.test(u)) return 'workday';
  if (/^https?:\/\/[^/?#]+\.oraclecloud\.com[:/]/.test(u)) return 'oracle';
  if (/\.applytojob\.com\/|\/\/app\.jazz\.co\//.test(u)) return 'jazzhr';
  if (/\.pinpointhq\.com\//.test(u)) return 'pinpoint';
  if (/^https?:\/\/recruiting\.paylocity\.com\//i.test(u)) return 'paylocity';
  if (/\.jobs\.personio\.(?:de|com)\//.test(u)) return 'personio';
  // Teamtailor custom domains are recognised by the feed path.
  if (/\.teamtailor\.com\/|\/jobs\.rss(?:[?#]|$)/.test(u)) return 'teamtailor';
  if (/greenhouse/.test(u)) return 'greenhouse';
  if (/lever\.co/.test(u)) return 'lever';
  if (/ashbyhq/.test(u)) return 'ashby';
  if (/workable/.test(u)) return 'workable';
  return 'recruitee';
}

// ------------------------------------------------------------------ field helpers
export function isoDateTime(v) {
  if (v === undefined || v === null || v === '') return null;
  let x = v;
  // Recruitee: "2026-09-15 08:11:57 UTC"
  if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/.test(x)) x = x.replace(' ', 'T').replace(' UTC', 'Z');
  const d = new Date(x);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1995 ? null : d.toISOString();
}

export function employmentType(v) {
  const s = normKey(v);
  if (!s) return null;
  if (/\bintern(ship)?s?\b|trainee|apprentice|werkstudent|working student|\bstage\b|stagiaire/.test(s)) return 'internship';
  if (/part ?time|parttime|teilzeit/.test(s)) return 'part_time';
  if (/contract|freelance|contractor|consultant|interim/.test(s)) return 'contract';
  if (/full ?time|fulltime|permanent|regular|vollzeit|salaried|employee/.test(s)) return 'full_time';
  if (/temp|fixed term|seasonal|casual/.test(s)) return 'temporary';
  return 'other';
}

function workplaceFrom(value) {
  const s = normKey(value).replace(/ /g, '');
  if (!s) return null;
  if (s.includes('remote')) return 'remote';
  if (s.includes('hybrid')) return 'hybrid';
  if (s === 'onsite' || s === 'inoffice' || s === 'office' || s === 'onpremise') return 'onsite';
  return null;
}

/** Workplace type from location text when the ATS has no explicit field. Never guesses on-site. */
function workplaceFromText(locations) {
  const t = (locations || []).join(' | ');
  if (/\bhybrid\b/i.test(t)) return 'hybrid';
  if (/\bremote\b|\bwork from home\b|\bwfh\b|\banywhere\b/i.test(t)) return 'remote';
  return 'unknown';
}

const remoteFlag = (wt) => (wt === 'remote' ? true : wt === 'onsite' || wt === 'hybrid' ? false : null);

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function salaryPeriod(v) {
  const s = normKey(v);
  if (!s) return null;
  if (/year|annual|annum|yearly/.test(s)) return 'year';
  if (/month/.test(s)) return 'month';
  if (/week/.test(s)) return 'week';
  if (/day|daily/.test(s)) return 'day';
  if (/hour/.test(s)) return 'hour';
  return null;
}

function salary(min, max, currency, period) {
  const lo = num(min);
  const hi = num(max);
  const per = salaryPeriod(period);
  const cur = clean(currency);
  if ((lo === null && hi === null) || !per || !cur || !/^[A-Za-z]{3}$/.test(cur)) {
    return { salary_min: null, salary_max: null, salary_currency: null, salary_period: null };
  }
  return { salary_min: lo, salary_max: hi, salary_currency: cur.toUpperCase(), salary_period: per };
}

const uniq = (arr) => [...new Set(arr.map(clean).filter(Boolean))];

function splitLocations(s) {
  const t = clean(s);
  if (!t) return [];
  return t.split(/\s*(?:;|\||\n)\s*/).map(clean).filter(Boolean);
}

function finish(board, raw) {
  const locations = uniq(raw.locations || []);
  const workplace = raw.workplace_type || workplaceFromText(locations);
  const text = raw.description_text ?? null;
  return {
    job_id: `${board.ats}:${String(board.token).toLowerCase()}:${raw.id}`,
    title: clean(raw.title),
    company_name: clean(raw.company_name) || String(board.token),
    company_board: String(board.token),
    ats: board.ats,
    department: clean(raw.department),
    team: clean(raw.team),
    employment_type: employmentType(raw.employment_type),
    workplace_type: workplace,
    locations,
    country_codes: countryCodes(locations, raw.country_hints || []),
    remote: raw.remote !== undefined ? raw.remote : remoteFlag(workplace),
    ...salary(raw.salary_min, raw.salary_max, raw.salary_currency, raw.salary_period),
    posted_at: isoDateTime(raw.posted_at),
    updated_at: isoDateTime(raw.updated_at),
    apply_url: clean(raw.apply_url) || clean(raw.job_url),
    job_url: clean(raw.job_url),
    description_text: text,
    description_snippet: snippetOf(text),
    duplicate_sources: [],
    // Structured level / experience the ATS publishes (Personio), used by enrich.js when the title or the
    // description gives none. Only set when present, so other platforms' records and the index are unchanged.
    ...(raw.seniority_hint ? { seniority_hint: raw.seniority_hint } : {}),
    ...(Number.isInteger(raw.years_experience_hint) ? { years_experience_hint: raw.years_experience_hint } : {}),
  };
}

// ------------------------------------------------------------------ per-ATS normalizers
function greenhouse(board, j, companyName) {
  if (!j || !j.absolute_url || j.id === undefined || !j.title) return null;
  let locations = splitLocations(j.location?.name);
  if (locations.length === 0) locations = (j.offices || []).map((o) => o?.name);
  return finish(board, {
    id: j.id,
    title: j.title,
    company_name: j.company_name || companyName,
    department: (j.departments || []).map((d) => d?.name).filter(Boolean).join(' / ') || null,
    team: null,
    employment_type: null,
    locations,
    posted_at: j.first_published || j.updated_at,
    updated_at: j.updated_at,
    job_url: j.absolute_url,
    apply_url: j.absolute_url,
    description_text: cleanDescription(j.content),
  });
}

const LEVER_WORKPLACE = { remote: 'remote', hybrid: 'hybrid', onsite: 'onsite', 'on-site': 'onsite' };
function lever(board, j) {
  if (!j || !j.hostedUrl || !j.id || !j.text) return null;
  const c = j.categories || {};
  const locations = Array.isArray(c.allLocations) && c.allLocations.length ? c.allLocations : [c.location];
  const listText = (j.lists || []).map((l) => `${l.text || ''}\n${l.content || ''}`).join('\n');
  const html = [j.description || j.descriptionBody || '', listText, j.additional || ''].join('\n');
  const sr = j.salaryRange || {};
  return finish(board, {
    id: j.id,
    title: j.text,
    company_name: null,
    department: c.department || null,
    team: c.team || null,
    employment_type: c.commitment,
    workplace_type: LEVER_WORKPLACE[String(j.workplaceType || '').toLowerCase()] || null,
    locations,
    country_hints: j.country ? [j.country] : [],
    salary_min: sr.min, salary_max: sr.max, salary_currency: sr.currency, salary_period: sr.interval,
    posted_at: typeof j.createdAt === 'number' ? j.createdAt : null,
    updated_at: null,
    job_url: j.hostedUrl,
    apply_url: j.applyUrl || j.hostedUrl,
    description_text: cleanDescription(html),
  });
}

const ASHBY_EMPLOYMENT = { FullTime: 'full_time', PartTime: 'part_time', Intern: 'intern', Contract: 'contract', Temporary: 'temporary' };
function ashby(board, j, companyName) {
  if (!j || !j.jobUrl || !j.id || !j.title || j.isListed === false) return null;
  const locations = [j.location, ...(j.secondaryLocations || []).map((l) => l?.location)];
  const hints = [j.address?.postalAddress?.addressCountry, ...(j.secondaryLocations || []).map((l) => l?.address?.postalAddress?.addressCountry)];
  const comp = (j.compensation?.summaryComponents || []).find((x) => x?.compensationType === 'Salary')
    || (j.compensation?.summaryComponents || []).find((x) => x?.compensationType === 'Hourly');
  const wt = workplaceFrom(j.workplaceType);
  return finish(board, {
    id: j.id,
    title: j.title,
    company_name: companyName,
    department: j.department || null,
    team: j.team || null,
    employment_type: ASHBY_EMPLOYMENT[j.employmentType] || j.employmentType,
    workplace_type: wt || (j.isRemote === true ? 'remote' : null),
    // Ashby's own isRemote flag (a hybrid role can also be open to remote candidates).
    remote: typeof j.isRemote === 'boolean' ? j.isRemote : undefined,
    locations,
    country_hints: hints.filter(Boolean),
    salary_min: comp?.minValue, salary_max: comp?.maxValue, salary_currency: comp?.currencyCode,
    salary_period: comp?.interval ? String(comp.interval).replace(/^1\s+/, '') : null,
    posted_at: j.publishedAt,
    updated_at: null,
    job_url: j.jobUrl,
    apply_url: j.applyUrl || j.jobUrl,
    description_text: cleanDescription(j.descriptionHtml, j.descriptionPlain),
  });
}

function workable(board, j, companyName) {
  if (!j || !j.shortcode || !j.title) return null;
  const locs = Array.isArray(j.locations) && j.locations.length
    ? j.locations.filter((l) => !l?.hidden).map((l) => [l.city, l.region, l.country].filter(Boolean).join(', '))
    : [[j.city, j.state, j.country].filter(Boolean).join(', ')];
  const hints = Array.isArray(j.locations) ? j.locations.map((l) => l?.countryCode) : [];
  const url = j.url || j.shortlink || `https://apply.workable.com/j/${j.shortcode}`;
  const tele = j.telecommuting === true || j.telecommuting === 'true';
  return finish(board, {
    id: j.shortcode,
    title: j.title,
    company_name: companyName,
    department: j.department || null,
    team: j.function || null,
    employment_type: j.employment_type,
    workplace_type: tele ? 'remote' : null,
    remote: tele ? true : (j.telecommuting === false || j.telecommuting === 'false') ? false : null,
    locations: locs,
    country_hints: [...hints, j.country].filter(Boolean),
    posted_at: j.published_on || j.created_at,
    updated_at: null,
    job_url: url,
    apply_url: j.application_url || url,
    description_text: cleanDescription(j.description),
  });
}

function recruitee(board, o) {
  if (!o || o.id === undefined || !o.title || !(o.careers_url || o.url)) return null;
  if (o.status && o.status !== 'published') return null;
  const locs = Array.isArray(o.locations) && o.locations.length
    ? o.locations.map((l) => [l.city, l.state, l.country].filter(Boolean).join(', ') || l.name)
    : [o.location];
  const hints = [...(o.locations || []).map((l) => l?.country_code), o.country_code].filter(Boolean);
  const wt = o.remote ? 'remote' : o.hybrid ? 'hybrid' : o.on_site ? 'onsite' : null;
  const s = o.salary || {};
  return finish(board, {
    id: o.id,
    title: o.title,
    company_name: o.company_name,
    department: o.department || null,
    team: null,
    employment_type: o.employment_type_code,
    workplace_type: wt,
    locations: locs,
    country_hints: hints,
    salary_min: s.min, salary_max: s.max, salary_currency: s.currency, salary_period: s.period,
    posted_at: o.published_at || o.created_at,
    updated_at: o.updated_at,
    job_url: o.careers_url || o.url,
    apply_url: o.careers_apply_url || o.careers_url,
    description_text: cleanDescription([o.description, o.requirements].filter(Boolean).join('\n')),
  });
}

// Workday list entries carry title, path, a location label, a relative posted label and (on some
// tenants) remoteType / timeType. No description, department or salary: descriptions come from the
// detail endpoint, only for delivered jobs (parseWorkdayDetail).
function workday(board, j, companyName, ctx) {
  if (!j || !j.title || !j.externalPath || !/^\/job\//.test(j.externalPath)) return null;
  const { host, site } = workdayParts(board.token);
  const locText = clean(j.locationsText);
  // "3 Locations": the list only names the primary one, in the posting path (/job/<location>/<slug>).
  const multi = !locText || /^\d+\s+(locations?|standorte|emplacements|ubicaciones|sedi|locais)$/i.test(locText);
  const jobUrl = `https://${host}/${site}${j.externalPath}`;
  return finish(board, {
    id: ctx.id,
    title: j.title,
    company_name: companyName || workdayTenantName(board.token),
    department: null,
    team: null,
    employment_type: j.timeType || null,
    workplace_type: workdayWorkplace(j.remoteType),
    locations: multi ? [workdayPathLocation(j.externalPath)] : [locText],
    posted_at: workdayPostedAt(j.postedOn, ctx.fetchedAt),
    updated_at: null,
    job_url: jobUrl,
    apply_url: `${jobUrl}/apply`,
    description_text: null,
  });
}

/**
 * Workday job detail response -> fields filled in at delivery: description (contacts redacted) and the
 * full location list (the list endpoint names only the primary location of multi-location jobs).
 */
export function parseWorkdayDetail(board, response) {
  const info = response?.jobPostingInfo;
  if (!info || typeof info !== 'object' || !info.title) throw schemaError('workday', board.token);
  const extra = Array.isArray(info.additionalLocations) ? info.additionalLocations : [];
  const locations = uniq([info.location, ...extra].filter((x) => typeof x === 'string'));
  const hints = [info.jobRequisitionLocation?.country?.alpha2Code, info.country?.descriptor].filter(Boolean);
  return {
    description_text: cleanDescription(info.jobDescription),
    locations,
    country_codes: countryCodes(locations, hints),
  };
}

// ------------------------------------------------------------------ Oracle Recruiting Cloud normalizers
const ORACLE_WORKPLACE = { ORA_ON_SITE: 'onsite', ORA_HYBRID: 'hybrid', ORA_REMOTE: 'remote' };
const oraclePlaces = (j) => {
  const more = (Array.isArray(j.secondaryLocations) ? j.secondaryLocations : []).filter((l) => l && typeof l === 'object');
  return { locations: uniq([j.PrimaryLocation, ...more.map((l) => l.Name)]), hints: uniq([j.PrimaryLocationCountry, ...more.map((l) => l.CountryCode)]) };
};
const oracleEmployment = (j) => {
  // Contract / job type first ("Intern", "Temporary"), then the schedule ("Full time"); a "Regular" contract says less than it.
  const type = [j.JobType, j.ContractType].map(employmentType).find((t) => t && t !== 'other' && t !== 'full_time');
  return type || employmentType(j.JobSchedule) || employmentType(j.JobType) || employmentType(j.ContractType);
};

/** Short employer texts only: a list entry has no description, its ShortDescriptionStr (contacts redacted) is the snippet. */
function oracle(board, j, companyName) {
  const id = clean(j?.Id);
  if (!id || !/^[A-Za-z0-9_-]{1,60}$/.test(id) || !j.Title) return null;
  const { locations, hints } = oraclePlaces(j);
  const url = `${boardUrlFor(board)}/job/${id}`;
  const job = finish(board, {
    id,
    title: j.Title,
    company_name: companyName,
    department: j.Department || j.JobFamily || j.JobFunction || null,
    team: null,
    employment_type: null,
    workplace_type: ORACLE_WORKPLACE[j.WorkplaceTypeCode] || null,
    locations,
    country_hints: hints,
    posted_at: j.PostedDate || null,
    updated_at: null,
    job_url: url,
    apply_url: url,
    description_text: null,
  });
  job.employment_type = oracleEmployment(j);
  job.description_snippet = snippetOf(cleanDescription(j.ShortDescriptionStr));
  return job;
}

/**
 * Oracle job detail response -> like parseWorkdayDetail(): description (contacts redacted) and full location list.
 * null: the pod has no such posting any more (HTTP 200 with no item) = closed. Named fields only, see PERSONAL DATA above.
 */
export function parseOracleDetail(board, response) {
  if (!Array.isArray(response?.items)) throw schemaError('oracle', board.token);
  const d = response.items[0];
  if (!d) return null;
  const parts = [d.ExternalDescriptionStr, d.ExternalResponsibilitiesStr, d.ExternalQualificationsStr, d.CorporateDescriptionStr, d.OrganizationDescriptionStr]
    .filter((x) => typeof x === 'string' && x.trim());
  const { locations, hints } = oraclePlaces(d);
  return {
    description_text: cleanDescription(parts.length ? parts.join('\n<br>\n') : d.ShortDescriptionStr),
    locations,
    country_codes: countryCodes(locations, hints),
  };
}

/** Detail response of a DETAIL_ATS job -> { description_text, locations, country_codes }, or null when it is closed. */
export const parseJobDetail = (board, response) => (board.ats === 'oracle' ? parseOracleDetail(board, response) : parseWorkdayDetail(board, response));

// ------------------------------------------------------------------ Personio / Teamtailor normalizers
// Personio position fields (developer.personio.de + real feeds): employmentType permanent | intern | trainee |
// working_student | freelance (some accounts: temporary), schedule full-time | part-time | full-or-part-time,
// seniority entry-level | experienced | executive | student, yearsOfExperience lt-1 | 1-2 | 2-5 | 5-7 | 7-10 |
// 10-15 | gt-15, optional salaryInformation { min, max, currencyCode, type: yearly | monthly | hourly }.
// "experienced" spans mid to senior, so it maps to no level of ours.
const PERSONIO_SENIORITY = { student: 'intern', 'entry-level': 'entry', executive: 'executive' };
const PERSONIO_YEARS = { 'lt-1': 0, '1-2': 1, '2-5': 2, '5-7': 5, '7-10': 7, '10-15': 10, 'gt-15': 15 };
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Personio employmentType + schedule -> one EMPLOYMENT_TYPES value (or null). */
export function personioEmployment(type, schedule) {
  const t = String(type || '').toLowerCase();
  const sch = String(schedule || '').toLowerCase();
  if (/intern|trainee|working.?student|freelance/.test(t)) return employmentType(t.replace(/_/g, ' '));
  if (sch === 'part-time') return 'part_time'; // "full-or-part-time" stays with the contract type
  if (/temp|fixed/.test(t)) return 'temporary';
  return employmentType(sch === 'full-time' ? sch : t || sch);
}

const PERSONIO_PERIOD = { yearly: 'year', monthly: 'month', weekly: 'week', daily: 'day', hourly: 'hour' };

function personio(board, p, companyName) {
  const id = textOf(p, 'id');
  const title = textOf(p, 'name');
  if (!/^\d+$/.test(id) || !title) return null;
  const offices = [textOf(p, 'office'), ...childrenOf(child(p, 'additionalOffices'), 'office').map((o) => o.text.trim())];
  const html = childrenOf(child(p, 'jobDescriptions'), 'jobDescription').map((d) => {
    const head = textOf(d, 'name');
    return `${head ? `<p><strong>${escHtml(head)}</strong></p>` : ''}${child(d, 'value')?.text || ''}`;
  }).join('\n');
  const jobUrl = `https://${boardHost(board)}/job/${id}`;
  const sal = child(p, 'salaryInformation');
  return finish(board, {
    id,
    title,
    company_name: textOf(p, 'subcompany') || companyName,
    salary_min: sal ? textOf(sal, 'min') : null,
    salary_max: sal ? textOf(sal, 'max') : null,
    salary_currency: sal ? textOf(sal, 'currencyCode') : null,
    salary_period: sal ? PERSONIO_PERIOD[textOf(sal, 'type').toLowerCase()] || textOf(sal, 'type') : null,
    department: textOf(p, 'department') || null,
    team: textOf(p, 'recruitingCategory') || null,
    employment_type: personioEmployment(textOf(p, 'employmentType'), textOf(p, 'schedule')),
    locations: offices,
    posted_at: textOf(p, 'createdAt') || null,
    updated_at: null,
    job_url: jobUrl,
    apply_url: jobUrl,
    description_text: html.trim() ? cleanDescription(html) : null,
    seniority_hint: PERSONIO_SENIORITY[textOf(p, 'seniority').toLowerCase()] || null,
    years_experience_hint: PERSONIO_YEARS[textOf(p, 'yearsOfExperience').toLowerCase()],
  });
}

// Teamtailor remoteStatus: none | hybrid | fully | temporary. "temporary" (temporarily remote) names no lasting
// arrangement, so it falls back to the location text like a missing value.
const TEAMTAILOR_WORKPLACE = { none: 'onsite', hybrid: 'hybrid', fully: 'remote' };

function teamtailor(board, item, companyName) {
  const link = textOf(item, 'link');
  const title = textOf(item, 'title');
  if (!link || !title || !/^https?:\/\//i.test(link)) return null;
  const id = link.match(/\/jobs\/(\d+)/)?.[1] || textOf(item, 'guid');
  if (!id) return null;
  const locs = childrenOf(child(item, 'locations'), 'location');
  // City and country only: an office's street address and zip are not needed to place a job.
  const locations = locs.map((l) => [textOf(l, 'city'), textOf(l, 'country')].filter(Boolean).join(', ') || textOf(l, 'name'));
  return finish(board, {
    id,
    title,
    company_name: companyName,
    department: textOf(item, 'department') || null,
    team: textOf(item, 'role') || null,
    employment_type: null,
    workplace_type: TEAMTAILOR_WORKPLACE[textOf(item, 'remoteStatus').toLowerCase()] || null,
    locations,
    country_hints: locs.map((l) => textOf(l, 'country')).filter(Boolean),
    posted_at: textOf(item, 'pubDate') || null,
    updated_at: null,
    job_url: link,
    apply_url: link,
    description_text: cleanDescription(textOf(item, 'description')),
  });
}

// ------------------------------------------------------------------ JazzHR / Pinpoint career sites
// JazzHR: every company has a public career page https://<co>.applytojob.com/apply that lists all open jobs
// (title, location, sometimes department) in one HTML page, and one page per job (/apply/<id>/<slug>) that
// carries a schema.org JobPosting (JSON-LD) for search engines: description, datePosted, employmentType,
// baseSalary, address. The list gives the index its jobs; the JSON-LD fills in the rest (parseJobPostingLd).
// Token: the subdomain.
// Pinpoint: every company has https://<co>.pinpointhq.com/postings.json (all open postings with description,
// department, employment type, workplace type and published compensation). No posting date there: the job
// page's JSON-LD datePosted fills it in. Token: the subdomain.

/** HTML entities + whitespace -> plain text of a short field. */
const plainField = (s) => clean(decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')));

/** JazzHR career page <title> "<Company> - Career Page" -> company name, else null. */
export function jazzhrNameFromPage(html) {
  const m = String(html || '').match(/<title[^>]*>([^<]{1,250})<\/title>/i);
  const t = m ? plainField(m[1]) : null;
  const name = t?.match(/^(.{1,200}?)\s+-\s+Career Page$/i)?.[1];
  return name && !/^(jazzhr|career page)$/i.test(name) ? clean(name) : null;
}

// Icons JazzHR puts before each list detail (Font Awesome classes).
const JAZZ_ICON = { 'map-marker': 'location', sitemap: 'department', building: 'department', briefcase: 'department', 'clock-o': 'employment', clock: 'employment' };

/** JazzHR career page HTML -> list entries [{ id, url, title, location, department, employment }]. */
export function jazzhrListEntries(board, html) {
  const host = boardHost(board);
  const out = [];
  const seen = new Set();
  // One chunk per list item: its heading link, then the detail <li>s up to the next item.
  const chunks = String(html).split(/<li[^>]*class=["']list-group-item["'][^>]*>/i).slice(1);
  for (const chunk of chunks) {
    const m = chunk.match(/<h3[^>]*list-group-item-heading[^>]*>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>\s*<\/h3>([\s\S]*)/i);
    if (!m) continue;
    let url;
    try { url = new URL(decodeEntities(m[1]), `https://${host}/`); } catch { continue; }
    const id = url.pathname.match(/^\/apply\/([A-Za-z0-9]{6,80})(?:\/|$)/)?.[1];
    if (!id || url.hostname.toLowerCase() !== host || seen.has(id)) continue;
    seen.add(id);
    const entry = { id, url: `https://${host}${url.pathname}`, title: plainField(m[2]), location: null, department: null, employment: null };
    for (const li of m[3].matchAll(/<li[^>]*>\s*<i class=['"]fa fa-([a-z-]+)['"][^>]*><\/i>([\s\S]*?)<\/li>/gi)) {
      const field = JAZZ_ICON[li[1].toLowerCase()];
      if (field && !entry[field]) entry[field] = plainField(li[2]);
    }
    out.push(entry);
  }
  return out;
}

function jazzhr(board, e, companyName) {
  if (!e?.id || !e.title) return null;
  return finish(board, {
    id: e.id,
    title: e.title,
    company_name: companyName,
    department: e.department || null,
    team: null,
    employment_type: e.employment || null,
    locations: [e.location],
    posted_at: null,
    updated_at: null,
    job_url: e.url,
    apply_url: e.url,
    description_text: null,
  });
}

// Pinpoint workplace_type: onsite | hybrid | remote.
const PINPOINT_WORKPLACE = { onsite: 'onsite', hybrid: 'hybrid', remote: 'remote' };

function pinpoint(board, p, companyName) {
  if (!p || !p.title || !p.url) return null;
  // The posting's public id is the UUID in its URL (also the JSON-LD "Pinpoint Job Posting ID"); the numeric id is internal.
  const id = String(p.url).match(/\/postings\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1]?.toLowerCase() ?? (p.id != null ? String(p.id) : null);
  if (!id) return null;
  const loc = p.location || {};
  const place = [loc.city, loc.province].map(clean).filter(Boolean).join(', ') || clean(loc.name);
  // Description sections as the career page shows them. reporting_to (a person's name) is never copied.
  const sections = [
    [null, p.description],
    [p.key_responsibilities_header, p.key_responsibilities],
    [p.skills_knowledge_expertise_header, p.skills_knowledge_expertise],
    [p.benefits_header, p.benefits],
  ].filter(([, body]) => clean(String(body ?? '').replace(/<[^>]*>/g, ' ')));
  const html = sections.map(([head, body]) => `${head ? `<p><strong>${escHtml(head)}</strong></p>` : ''}${body}`).join('\n');
  const visible = p.compensation_visible !== false;
  return finish(board, {
    id,
    title: p.title,
    company_name: companyName,
    department: p.job?.department?.name || null,
    team: p.job?.division?.name || null,
    employment_type: p.employment_type ? String(p.employment_type).replace(/_/g, ' ') : p.employment_type_text,
    workplace_type: PINPOINT_WORKPLACE[String(p.workplace_type || '').toLowerCase()] || null,
    locations: [place],
    salary_min: visible ? p.compensation_minimum : null,
    salary_max: visible ? p.compensation_maximum : null,
    salary_currency: visible ? p.compensation_currency : null,
    salary_period: visible ? p.compensation_frequency : null,
    posted_at: null,
    updated_at: null,
    job_url: p.url,
    apply_url: p.url,
    description_text: html.trim() ? cleanDescription(html) : null,
  });
}

/**
 * Paylocity list page HTML -> the object of its `window.pageData = {...};` script, or null when the page has none
 * (not a Paylocity list page: an error page, a page that asks for something else first).
 */
export function paylocityPageData(html) {
  const s = String(html ?? '');
  const m = s.match(/window\.pageData\s*=\s*\{/);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  const end = s.indexOf('</script', start);
  if (end < 0) return null;
  try {
    const d = JSON.parse(s.slice(start, end).trim().replace(/;$/, ''));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
  } catch { return null; }
}

/** Company name of a Paylocity list page (pageData.ModuleTitle), or null. */
export const paylocityName = (data, html = '') => clean(typeof data?.ModuleTitle === 'string' ? data.ModuleTitle : null)
  || clean(decodeEntities(String(html).match(/<title>\s*([^<]{1,200}?)\s+-\s+Job Opportunities\s*<\/title>/i)?.[1] || '')) || null;

/**
 * One entry of pageData.Jobs -> output record, or null: no job number or title, or a posting for the company's own
 * staff (IsInternal). Only the named fields below are read. The office's street address and postcode (JobLocation.
 * Address, Zip) are not copied; a place the company chose not to show (ShouldDisplayLocation false) gives its country
 * only. Any other field the list may carry (a recruiter, a hiring manager, a contact) is never copied.
 * IsRemote is what the job page shows as "Fully Remote" (measured 2026-12-30); IndeedRemoteType is not read (its
 * values 1 and 2 both occur with IsRemote true).
 */
function paylocity(board, j, companyName) {
  if (!j || typeof j !== 'object' || j.IsInternal === true) return null;
  const id = /^[1-9]\d{0,14}$/.test(String(j.JobId ?? '')) ? String(j.JobId) : null;
  if (!id || !clean(j.JobTitle)) return null;
  const loc = j.JobLocation && typeof j.JobLocation === 'object' ? j.JobLocation : {};
  const shown = j.ShouldDisplayLocation !== false;
  // As the job page writes it: "City, State"; a location without a city has its area in Metro ("St Louis"). The
  // company's own label of the place (LocationName: "Main Office", "Remote Worker") is only the last resort.
  const str = (x) => clean(typeof x === 'string' ? x : null);
  const place = [str(loc.City) || str(loc.Metro), str(loc.State)].filter(Boolean).join(', ') || str(j.LocationName);
  const url = paylocityJobUrl(id);
  const hints = typeof loc.Country === 'string' && loc.Country.trim() ? [loc.Country] : [];
  const job = finish(board, {
    id,
    title: j.JobTitle,
    company_name: companyName,
    department: typeof j.HiringDepartment === 'string' && !/^unspecified$/i.test(j.HiringDepartment.trim()) ? j.HiringDepartment : null,
    team: null,
    employment_type: null,
    workplace_type: j.IsRemote === true ? 'remote' : null,
    locations: shown && place ? [place] : [],
    country_hints: hints,
    posted_at: j.PublishedDate,
    updated_at: null,
    job_url: url,
    apply_url: url,
    description_text: null,
  });
  // The list names the place's country itself: nothing is guessed from the place name ("Ontario, CA" is in California,
  // "Ottawa, KS" in Kansas). Without a country it can read, the usual reading of the place name stands.
  const named = countryCodes([], hints);
  if (named.length) job.country_codes = named;
  return job;
}

// ------------------------------------------------------------------ Himalayas (remote job board, public JSON API)
const HIMALAYAS_JOB_URL = /^https:\/\/himalayas\.app\/companies\/([a-z0-9][a-z0-9-]*)\/jobs\/([a-z0-9][a-z0-9-]*)\/?$/i;
const HIMALAYAS_SENIORITY = { 'entry-level': 'entry', entry: 'entry', junior: 'entry', 'mid-level': 'mid', mid: 'mid', lead: 'lead',
  senior: 'senior', manager: 'manager', director: 'director', executive: 'executive' };
const epochIso = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? new Date(Number(v) * 1000).toISOString() : null);

/**
 * One job of GET himalayas.app/jobs/api -> output record (ats "himalayas", company_board = the company's Himalayas
 * slug), or null: no title / link / company, a link that is not a Himalayas job page, or expired (expiryDate <= now).
 * Their API terms: every apply action uses `applicationLink` (apply_url) and the listing credits Himalayas (job_url is
 * the Himalayas job page, ats names the source). Every job there is remote; `locations` are the countries the
 * employer restricts it to (none = worldwide). Exported for the index builder and tests.
 */
export function himalayasJob(j, { now = Date.now() } = {}) {
  if (!j || !j.title || !j.guid) return null;
  const m = String(j.guid).match(HIMALAYAS_JOB_URL);
  if (!m) return null;
  const slug = String(j.companySlug || m[1]).toLowerCase();
  if (Number(j.expiryDate) > 0 && Number(j.expiryDate) * 1000 <= now) return null;
  const restrictions = (Array.isArray(j.locationRestrictions) ? j.locationRestrictions : []).map(clean).filter(Boolean);
  const level = (Array.isArray(j.seniority) ? j.seniority : []).map((x) => HIMALAYAS_SENIORITY[String(x).toLowerCase().replace(/\s+/g, '-')]).find(Boolean);
  const job = finish({ ats: 'himalayas', token: slug }, {
    id: m[2].toLowerCase(),
    title: j.title,
    company_name: j.companyName,
    department: (Array.isArray(j.parentCategories) ? j.parentCategories : []).map(clean).filter(Boolean)[0] || null,
    team: null,
    employment_type: j.employmentType,
    workplace_type: 'remote',
    locations: restrictions.length ? restrictions : ['Worldwide'],
    salary_min: j.minSalary,
    salary_max: j.maxSalary,
    salary_currency: j.currency,
    salary_period: j.salaryPeriod || (j.minSalary || j.maxSalary ? 'year' : null),
    posted_at: epochIso(j.pubDate),
    updated_at: null,
    job_url: `https://himalayas.app/companies/${m[1]}/jobs/${m[2]}`,
    apply_url: /^https:\/\//i.test(String(j.applicationLink || '')) ? j.applicationLink : null,
    description_text: j.description ? cleanDescription(String(j.description)) : clean(j.excerpt),
    ...(level ? { seniority_hint: level } : {}),
  });
  return job.title && job.company_name ? job : null;
}

// ------------------------------------------------------------------ schema.org JobPosting (job pages)
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function ldBlocks(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let d;
    try { d = JSON.parse(m[1]); } catch {
      try { d = JSON.parse(m[1].replace(/[\u0000-\u001f]+/g, ' ')); } catch { continue; } // raw newlines inside strings
    }
    for (const x of asArray(d)) out.push(...(x && Array.isArray(x['@graph']) ? x['@graph'] : [x]));
  }
  return out;
}

const ldText = (v) => (v && typeof v === 'object' ? clean(v.name ?? v['@value'] ?? null) : clean(v));

/**
 * Job page HTML -> fields of its schema.org JobPosting, or null when the page has none:
 * { title, description_text, posted_at, valid_through, employment_type, salary_*, locations, country_hints,
 *   workplace_type, company_name }. Contacts in the description are redacted (cleanDescription).
 */
export function parseJobPostingLd(html) {
  const jp = ldBlocks(html).find((x) => x && asArray(x['@type']).includes('JobPosting'));
  if (!jp) return null;
  const places = asArray(jp.jobLocation);
  const locations = [];
  const hints = [];
  for (const pl of places) {
    const a = pl?.address || {};
    const country = ldText(a.addressCountry);
    const parts = [ldText(a.addressLocality), ldText(a.addressRegion)].filter(Boolean);
    if (parts.length) locations.push(parts.join(', '));
    else if (ldText(pl?.name)) locations.push(ldText(pl.name));
    if (country) hints.push(country);
  }
  const remote = asArray(jp.jobLocationType).some((t) => /telecommute/i.test(String(t)));
  const bs = jp.baseSalary || {};
  const v = bs.value && typeof bs.value === 'object' ? bs.value : { value: bs.value };
  const unit = clean(v.unitText || bs.unitText);
  const lo = v.minValue ?? v.value ?? null;
  const hi = v.maxValue ?? v.value ?? null;
  return {
    title: plainField(jp.title),
    description_text: jp.description ? cleanDescription(String(jp.description)) : null,
    posted_at: isoDateTime(jp.datePosted),
    valid_through: isoDateTime(jp.validThrough),
    employment_type: asArray(jp.employmentType).map((x) => String(x).replace(/_/g, ' '))[0] || null,
    ...salary(lo, hi, bs.currency || v.currency, unit),
    locations: uniq(locations),
    country_hints: uniq(hints),
    workplace_type: remote ? 'remote' : null,
    company_name: ldText(jp.hiringOrganization) || null,
  };
}

/**
 * One job page of a JazzHR / Pinpoint / Paylocity board -> parseJobPostingLd() result. Some JazzHR companies publish no
 * JobPosting data (measured 2026-11-16: 30 of 61 pages on 5 boards); their job page still shows the description in
 * its #job-description block, which is then the only field taken. null when neither is there.
 */
export function parseJobPage(ats, html) {
  const ld = parseJobPostingLd(html);
  if (ats === 'paylocity') {
    // Without JobPosting data: the text sections of the page. Both ways the text opens with the page's own section
    // heading "Description", which is not part of the job's text.
    const d = ld || paylocityJobPageText(html);
    if (d?.description_text) d.description_text = d.description_text.replace(/^\s*Description\s*\n+/, '') || null;
    return d;
  }
  if (ld || ats !== 'jazzhr') return ld;
  const s = String(html || '');
  const i = s.search(/<div[^>]*\bid=["']job-description["'][^>]*>/i);
  if (i < 0) return null;
  const rest = s.slice(i).replace(/^<div[^>]*>/i, '');
  const end = rest.search(/<div[^>]*(?:resumator-mobile-apply-wrapper|id=["']job-application-form-container["'])/i);
  const text = cleanDescription(end < 0 ? rest.slice(0, 200000) : rest.slice(0, end));
  return text ? { description_text: text } : null;
}

/**
 * A Paylocity job page without JobPosting data (measured 2026-12-30: 2 of 29 pages, both jobs whose location has no
 * city) -> { description_text } from the sections the page shows ("Description", "Requirements", "Salary
 * Description": a heading div followed by the text), or null when the page has no such section (not a job page).
 */
export function paylocityJobPageText(html) {
  const s = String(html ?? '');
  const from = s.search(/<div[^>]*\bclass=["'][^"']*\bjob-preview-details\b/i);
  if (from < 0) return null;
  let rest = s.slice(from, from + 400000);
  const end = rest.search(/<div[^>]*\bclass=["'][^"']*\bpreview-bottom-apply-btn\b|<footer\b|<script\b/i);
  if (end >= 0) rest = rest.slice(0, end);
  const parts = rest.split(/<div[^>]*\bclass=["'][^"']*\bjob-listing-header\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i).slice(1);
  const sections = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const head = plainField(parts[i]);
    if (clean(String(parts[i + 1]).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' '))) sections.push(`<p><strong>${escHtml(head || '')}</strong></p>${parts[i + 1]}`);
  }
  const text = sections.length ? cleanDescription(sections.join('\n')) : null;
  return text ? { description_text: text } : null;
}

/**
 * A job from a list (JazzHR career page, Pinpoint postings.json) + the JSON-LD of its page -> the job with
 * what the list lacked: posted date, description, employment type, structured salary, countries, remote.
 * Values the list already has are kept. `detail` may also be a cached, trimmed parseJobPostingLd() result.
 */
export function mergeJobDetail(job, detail) {
  if (!detail) return job;
  const out = { ...job };
  out.posted_at = job.posted_at || isoDateTime(detail.posted_at);
  if (!job.employment_type && detail.employment_type) out.employment_type = employmentType(detail.employment_type);
  const noPay = (job.salary_min === null || job.salary_min === undefined) && (job.salary_max === null || job.salary_max === undefined);
  if (noPay && (detail.salary_min != null || detail.salary_max != null)) {
    Object.assign(out, salary(detail.salary_min, detail.salary_max, detail.salary_currency, detail.salary_period));
  }
  if (!job.description_text && detail.description_text) {
    out.description_text = detail.description_text;
    out.description_snippet = snippetOf(detail.description_text);
  }
  if (!out.locations?.length && detail.locations?.length) out.locations = detail.locations;
  // Paylocity: the list names the country of the place (paylocity()), so the place name is not read again for one.
  const named = job.ats === 'paylocity' && job.country_codes?.length;
  out.country_codes = [...new Set([...(job.country_codes || []), ...countryCodes(named ? [] : out.locations || [], detail.country_hints || [])])].sort();
  if ((!job.workplace_type || job.workplace_type === 'unknown') && detail.workplace_type) {
    out.workplace_type = detail.workplace_type;
    out.remote = remoteFlag(detail.workplace_type);
  }
  return out;
}

/** Feed text (or an already parsed root) -> root element; a body that is not XML is a schema change. */
function feedRoot(ats, token, response) {
  if (response && typeof response === 'object' && Array.isArray(response.children)) return response;
  if (typeof response !== 'string') throw schemaError(ats, token);
  try { return parseXml(response); } catch { throw schemaError(ats, token); }
}

function schemaError(ats, token) {
  const e = new Error(`Unexpected ${ats} response shape for board ${token}`);
  e.failureClass = 'schema_change';
  return e;
}

/**
 * Raw ATS API response -> { company_name, jobs[] } (jobs lack source_url/fetched_at).
 * Throws a schema_change error when the response is not the documented shape.
 * Workday: `response` is a jobs page ({ total, jobPostings }) or several pages' postings merged into
 * one; `fetchedAt` anchors its relative "Posted N Days Ago" labels.
 */
export function parseBoard(board, response, { fetchedAt = new Date() } = {}) {
  const { ats, token } = board;
  let list;
  let companyName = null;
  if (ats === 'workday') {
    list = response?.jobPostings;
    if (!Array.isArray(list)) throw schemaError(ats, token);
    const jobs = [];
    const ids = new Set();
    for (const raw of list) {
      let job = null;
      try {
        // Requisition id; a second posting of the same requisition falls back to its full slug.
        let id = workdayJobId(raw.externalPath);
        if (ids.has(id)) id = decodeURIComponent(pathSegments(raw.externalPath).pop());
        if (ids.has(id)) continue;
        job = workday(board, raw, null, { id, fetchedAt });
        if (job) ids.add(id);
      } catch { job = null; }
      if (job && job.title && job.job_url) jobs.push(job);
    }
    return { company_name: null, jobs };
  }
  if (ats === 'oracle') {
    // One list page, or several pages' entries merged into one. An answer without the list is not the documented shape.
    const search = response?.items?.[0];
    list = search?.requisitionList;
    if (!Array.isArray(list)) throw schemaError(ats, token);
    const jobs = [];
    for (const raw of list) {
      let job = null;
      try { job = oracle(board, raw, null); } catch { job = null; }
      if (job && job.title && job.job_url) jobs.push(job);
    }
    return { company_name: null, jobs: mergeSameJobId(jobs), total: Number(search.TotalJobsCount) || 0, items: list.length };
  }
  if (ats === 'personio' || ats === 'teamtailor') {
    const root = feedRoot(ats, token, response);
    if (ats === 'personio') {
      if (root.name !== 'workzag-jobs') throw schemaError(ats, token);
      list = childrenOf(root, 'position');
    } else {
      const channel = child(root, 'channel');
      if (root.name !== 'rss' || !channel) throw schemaError(ats, token);
      list = childrenOf(channel, 'item');
      companyName = clean(textOf(channel, 'title')) || null;
    }
    const norm = ats === 'personio' ? personio : teamtailor;
    const jobs = [];
    const ids = new Set();
    for (const raw of list) {
      let job = null;
      try { job = norm(board, raw, companyName); } catch { job = null; } // one malformed job never sinks a board
      if (!job || !job.title || !job.job_url || ids.has(job.job_id)) continue;
      ids.add(job.job_id);
      jobs.push(job);
    }
    return { company_name: companyName, jobs, items: list.length };
  }
  if (ats === 'jazzhr') {
    // The career page: no list markup at all means it is not a JazzHR career page (a page with no openings
    // still has the "Current Openings" / "no openings" frame).
    const html = typeof response === 'string' ? response : null;
    if (html === null || !/applytojob|jazzhr|resumator/i.test(html)) throw schemaError(ats, token);
    companyName = jazzhrNameFromPage(html);
    const jobs = [];
    for (const e of jazzhrListEntries(board, html)) {
      let job = null;
      try { job = jazzhr(board, e, companyName); } catch { job = null; }
      if (job && job.title && job.job_url) jobs.push(job);
    }
    return { company_name: companyName, jobs };
  }
  if (ats === 'paylocity') {
    // The list page: without its pageData script, or with one that names no job list, it is not a company's list page.
    const data = typeof response === 'string' ? paylocityPageData(response) : null;
    if (!data || !Array.isArray(data.Jobs)) throw schemaError(ats, token);
    companyName = paylocityName(data, response);
    const jobs = [];
    let internal = 0;
    for (const raw of data.Jobs) {
      let job = null;
      if (raw?.IsInternal === true) internal += 1;
      try { job = paylocity(board, raw, companyName); } catch { job = null; }
      if (job && job.title && job.job_url) jobs.push(job);
    }
    return { company_name: companyName, jobs: mergeSameJobId(jobs), items: data.Jobs.length, internal };
  }
  if (ats === 'pinpoint') {
    let body = response;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { throw schemaError(ats, token); } }
    if (!Array.isArray(body?.data)) throw schemaError(ats, token);
    list = body.data;
    const jobs = [];
    for (const raw of list) {
      let job = null;
      try { job = pinpoint(board, raw, null); } catch { job = null; }
      if (job && job.title && job.job_url) jobs.push(job);
    }
    return { company_name: null, jobs: mergeSameJobId(jobs) };
  }
  if (ats === 'greenhouse') {
    list = response?.jobs;
    companyName = list?.find?.((j) => j?.company_name)?.company_name ?? null;
  } else if (ats === 'lever') {
    list = Array.isArray(response) ? response : undefined;
  } else if (ats === 'ashby') {
    list = response?.jobs;
  } else if (ats === 'workable') {
    list = response?.jobs;
    companyName = clean(response?.name);
  } else if (ats === 'recruitee') {
    list = response?.offers;
    companyName = list?.find?.((o) => o?.company_name)?.company_name ?? null;
  }
  if (!Array.isArray(list)) throw schemaError(ats, token);
  const norm = { greenhouse, lever, ashby, workable, recruitee }[ats];
  const jobs = [];
  for (const raw of list) {
    let job = null;
    try { job = norm(board, raw, companyName); } catch { job = null; } // one malformed job never sinks a board
    if (job && job.title && job.job_url) jobs.push(job);
  }
  return { company_name: companyName, jobs: mergeSameJobId(jobs) }; // null when the ATS response carries no company name
}

/**
 * One job per job_id within a board. Workable lists a multi-location posting once per location with the same
 * shortcode (30,818 repeated job_ids in the 2026-11-02 index); merge them: union of locations and country codes,
 * everything else from the first entry. Exported for tests.
 */
export function mergeSameJobId(jobs) {
  const byId = new Map();
  for (const job of jobs) {
    const cur = byId.get(job.job_id);
    if (!cur) { byId.set(job.job_id, job); continue; }
    cur.locations = [...new Set([...(cur.locations || []), ...(job.locations || [])])];
    if (Array.isArray(cur.country_codes) || Array.isArray(job.country_codes)) {
      cur.country_codes = [...new Set([...(cur.country_codes || []), ...(job.country_codes || [])])];
    }
  }
  return [...byId.values()];
}

/**
 * The sites of one Oracle pod share requisitions (a brand site, a campus site and the main site can list the same one),
 * under different site names, so dedupeKey() does not match them. [{ board, name, jobs }] of one pod -> the same list in
 * site-number order, where each requisition stays on the first site that lists it and names the other copies' job_ids in
 * duplicate_sources. The order does not depend on which site was read first, so a job keeps its job_id between nights.
 */
export function mergeOraclePod(sites) {
  const nr = (b) => Number(oracleParts(b.token).site.match(/_(\d+)$/)?.[1] ?? 0);
  const first = new Map(); // requisition id -> kept job
  return [...sites].sort((a, b) => nr(a.board) - nr(b.board) || a.board.token.localeCompare(b.board.token)).map((s) => ({
    ...s,
    jobs: s.jobs.filter((job) => {
      const id = job.job_id.slice(job.job_id.lastIndexOf(':') + 1);
      const kept = first.get(id);
      if (!kept) { first.set(id, job); return true; }
      kept.duplicate_sources = [...new Set([...(kept.duplicate_sources || []), job.job_id])];
      return false;
    }),
  }));
}

// ------------------------------------------------------------------ dedupe
// Teamtailor job ids are global: a group career site lists its sister sites' jobs under the same id and link
// (e.g. jobs/8466633 on anicuraglobal and on anicuraportugal), with a different company name. The id is the key.
const TT_JOB_ID = /\/jobs\/(\d+)/;

export function dedupeKey(job) {
  const tt = job.ats === 'teamtailor' ? String(job.job_url || '').match(TT_JOB_ID) : null;
  if (tt) return `teamtailor#${tt[1]}`;
  return [companyKey(job.company_name || job.company_board), normKey(job.title), job.locations.map(normKey).sort().join('|')].join('#');
}

/**
 * Company + title key: a job from an aggregator source (AGGREGATOR_SOURCES) is left out of the index when an employer
 * board in the index has the same company and title, whatever the location text (a job board words locations its own
 * way: "United States" where the employer's board says "Remote - US"). Workplace words in the title do not count
 * either ("Sr. Analyst (REMOTE)" on the employer's board is "Sr. Analyst" on the job board).
 */
export function companyTitleKey(job) {
  const title = normKey(String(job.title ?? '').replace(/\b(?:remote|hybrid|on-?site|wfh|work from home)\b/gi, ' '));
  return `${companyKey(job.company_name || job.company_board)}#${title || normKey(job.title)}`;
}

/** Minimal view of a job used to pick the kept copy among duplicates (also used by the index writer). */
export function dedupeLite(job) {
  const score = (job.salary_min !== null && job.salary_min !== undefined ? 4 : 0)
    + (job.description_text ? 2 : 0) + (job.country_codes?.length ? 1 : 0);
  return { job_id: job.job_id, score, posted_at: job.posted_at || '' };
}

/** Which of two lite views wins: more complete record, then newer, then smaller job_id. */
export function preferLite(a, b) {
  if (a.score !== b.score) return a.score > b.score ? a : b;
  if (a.posted_at !== b.posted_at) return a.posted_at > b.posted_at ? a : b;
  return a.job_id <= b.job_id ? a : b;
}

export function betterOf(a, b) {
  return preferLite(dedupeLite(a), dedupeLite(b)).job_id === a.job_id ? a : b;
}

/**
 * Collapse jobs that are the same opening (same normalized company + title + locations), e.g. a
 * company that moved ATS and still has both boards live. Keeps one, lists the others' job_ids.
 */
export function dedupeJobs(jobs) {
  const byKey = new Map();
  for (const job of jobs) {
    const k = dedupeKey(job);
    const cur = byKey.get(k);
    if (!cur) { byKey.set(k, { keep: job, dups: [] }); continue; }
    const keep = betterOf(cur.keep, job);
    cur.dups.push(keep === job ? cur.keep.job_id : job.job_id);
    cur.keep = keep;
  }
  return [...byKey.values()].map(({ keep, dups }) => ({
    ...keep,
    duplicate_sources: [...new Set([...(keep.duplicate_sources || []), ...dups])].filter((id) => id !== keep.job_id).sort(),
  }));
}
