// Pure input normalization and job filtering.
import { ATS_LIST, SWITCHED_OFF_ATS, AGGREGATOR_SOURCES, EMPLOYMENT_TYPES, parseBoardRef, boardKey } from './transform.js';
import { normKey, companyKey } from './text.js';
import { isCountryCode } from './geo.js';
import { compileRanker, KEYWORD_SCOPES } from './rank.js';
import { SENIORITY_LEVELS, seniorityFor } from './enrich.js';

const strList = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? v.split(',') : [])
  .map((x) => String(x ?? '').trim())
  .filter(Boolean);

export const REMOTE_MODES = ['any', 'remote_only', 'hybrid_only', 'onsite_only'];

/** Units of a pay period in a year: pay stated per hour, day, week or month is compared as a yearly amount. */
export const PERIODS_PER_YEAR = { year: 1, month: 12, week: 52, day: 260, hour: 2080 };

/**
 * The job's published pay as a yearly amount: the top of the range (the bottom when no top is given), or null when
 * the job board published no pay. Pay with no period is read as yearly.
 */
export function yearlyPay(job) {
  const amount = job.salary_max ?? job.salary_min;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  return amount * (PERIODS_PER_YEAR[job.salary_period] ?? 1);
}

/** Raw Actor input -> validated options with defaults. Throws a readable Error on bad input. */
export function normalizeInput(input = {}) {
  const remote = input.remote ?? 'any';
  if (!REMOTE_MODES.includes(remote)) throw new Error(`"remote" must be ${REMOTE_MODES.slice(0, -1).join(', ')} or ${REMOTE_MODES[REMOTE_MODES.length - 1]} (got ${remote})`);
  const keywordScope = input.keywordScope ?? 'title_and_description';
  if (!KEYWORD_SCOPES.includes(keywordScope)) throw new Error(`"keywordScope" must be one of ${KEYWORD_SCOPES.join(', ')} (got ${keywordScope})`);
  const keywordMatch = input.keywordMatch ?? 'any';
  if (!['any', 'all'].includes(keywordMatch)) throw new Error(`"keywordMatch" must be any or all (got ${keywordMatch})`);
  const ats = strList(input.ats).map((a) => a.toLowerCase());
  // Aggregator sources are valid names; only an Actor that opted in (runFeed deps.aggregators) has rows for them.
  // A platform that is built but switched off (SWITCHED_OFF_ATS) is not a valid name until it is switched on.
  const offered = ATS_LIST.filter((a) => !SWITCHED_OFF_ATS.has(a));
  for (const a of ats) if (!offered.includes(a) && !AGGREGATOR_SOURCES.includes(a)) throw new Error(`Unknown ATS "${a}". Supported: ${offered.join(', ')}`);
  const employmentTypes = strList(input.employmentTypes).map((e) => e.toLowerCase().replace(/[\s-]+/g, '_'));
  for (const e of employmentTypes) if (!EMPLOYMENT_TYPES.includes(e)) throw new Error(`Unknown employment type "${e}". Use: ${EMPLOYMENT_TYPES.join(', ')}`);
  const seniority = [...new Set(strList(input.seniority).map((e) => e.toLowerCase()))];
  for (const e of seniority) if (!SENIORITY_LEVELS.includes(e)) throw new Error(`Unknown seniority "${e}". Use: ${SENIORITY_LEVELS.join(', ')}`);
  const maxResults = input.maxResults === undefined || input.maxResults === null ? 100 : Number(input.maxResults);
  if (!Number.isInteger(maxResults) || maxResults < 1) throw new Error('"maxResults" must be a positive integer');
  const maxPerCompany = input.maxPerCompany === undefined || input.maxPerCompany === null || input.maxPerCompany === '' ? null : Number(input.maxPerCompany);
  if (maxPerCompany !== null && (!Number.isInteger(maxPerCompany) || maxPerCompany < 1)) throw new Error('"maxPerCompany" must be a positive integer');
  const postedWithinDays = input.postedWithinDays === undefined || input.postedWithinDays === null || input.postedWithinDays === ''
    ? null : Number(input.postedWithinDays);
  if (postedWithinDays !== null && (!Number.isFinite(postedWithinDays) || postedWithinDays <= 0)) throw new Error('"postedWithinDays" must be a positive number');

  const minSalary = input.minSalary === undefined || input.minSalary === null || input.minSalary === '' ? null : Number(input.minSalary);
  if (minSalary !== null && (!Number.isFinite(minSalary) || minSalary <= 0)) throw new Error('"minSalary" must be a positive number');
  const salaryCurrency = String(input.salaryCurrency ?? '').trim().toUpperCase() || null;
  if (salaryCurrency && !/^[A-Z]{3}$/.test(salaryCurrency)) throw new Error(`"salaryCurrency" must be a 3-letter currency code such as USD or EUR (got ${input.salaryCurrency})`);

  const boardRefs = [...strList(input.companyUrls), ...strList(input.boards)];
  const boards = [];
  const badRefs = [];
  const seen = new Set();
  for (const ref of boardRefs) {
    const b = parseBoardRef(ref);
    if (!b) { badRefs.push(ref); continue; }
    const k = boardKey(b);
    if (!seen.has(k)) { seen.add(k); boards.push(b); }
  }

  return {
    mode: boards.length > 0 || badRefs.length > 0 ? 'live' : 'search',
    boards,
    badRefs,
    keywords: strList(input.keywords),
    keywordMatch,
    keywordScope,
    excludeKeywords: strList(input.excludeKeywords),
    locations: strList(input.locations),
    // ISO codes matched against country_codes only (OR-ed with locations); set by wrapper Actors.
    countryCodes: strList(input.countryCodes).map((c) => c.toUpperCase().replace(/^UK$/, 'GB')),
    remote,
    companies: strList(input.companies),
    excludeCompanies: strList(input.excludeCompanies),
    // Pay filters read the pay the job board published as data (salary_min / salary_max); a job without it is left
    // out when any of them is set. minSalary and salaryCurrency imply hasSalary.
    hasSalary: Boolean(input.hasSalary) || minSalary !== null || salaryCurrency !== null,
    minSalary,
    salaryCurrency,
    ats,
    departments: strList(input.departments),
    employmentTypes,
    // Title-derived level (enrich.js seniorityOf); jobs without a level marker are excluded when set.
    seniority,
    postedWithinDays,
    sinceLastRun: Boolean(input.sinceLastRun),
    includeDescription: input.includeDescription === undefined ? true : Boolean(input.includeDescription),
    maxResults,
    maxPerCompany,
  };
}

/** Filter subset that defines an incremental "feed" (the cursor key). */
export function filterIdentity(opts) {
  const sorted = (a) => [...a].map((x) => x.toLowerCase()).sort();
  return {
    mode: opts.mode,
    boards: opts.boards.map(boardKey).sort(),
    keywords: sorted(opts.keywords),
    keywordMatch: opts.keywordMatch,
    keywordScope: opts.keywordScope,
    excludeKeywords: sorted(opts.excludeKeywords),
    locations: sorted(opts.locations),
    remote: opts.remote,
    companies: sorted(opts.companies),
    ats: sorted(opts.ats),
    departments: sorted(opts.departments),
    employmentTypes: sorted(opts.employmentTypes),
    postedWithinDays: opts.postedWithinDays,
    // Only when used, so cursors of existing inputs keep their key.
    ...(opts.countryCodes?.length ? { countryCodes: sorted(opts.countryCodes) } : {}),
    ...(opts.seniority?.length ? { seniority: sorted(opts.seniority) } : {}),
    ...(opts.excludeCompanies?.length ? { excludeCompanies: sorted(opts.excludeCompanies) } : {}),
    ...(opts.hasSalary ? { hasSalary: true } : {}),
    ...(opts.minSalary != null ? { minSalary: opts.minSalary } : {}),
    ...(opts.salaryCurrency ? { salaryCurrency: opts.salaryCurrency } : {}),
  };
}

const lc = (s) => String(s ?? '').toLowerCase();

/** Company filter term matches a job's board token or (normalized) company name. */
export function companyMatches(term, job) {
  const t = lc(term).trim();
  const ref = parseBoardRef(term);
  if (ref && /[:/.]/.test(term)) return ref.ats === job.ats && lc(ref.token) === lc(job.company_board);
  if (t === lc(job.company_board)) return true;
  // Workday: "nvidia" / "Capital One" also name the tenant of "<tenant>.<wdN>/<site>".
  if (job.ats === 'workday' && normKey(term).replace(/ /g, '') === lc(job.company_board).split('.')[0]) return true;
  const ck = companyKey(term);
  const jk = companyKey(job.company_name);
  if (!ck || !jk) return false;
  return ck === jk || (ck.length >= 4 && ` ${jk} `.includes(` ${ck} `));
}

/**
 * opts -> search(job, now) returning { score, matched_in } for a matching job and null otherwise.
 * All filters are AND-ed; values inside one filter are OR-ed (except keywords with keywordMatch
 * "all"). Keyword relevance: see rank.js (score and matched_in are null without keywords).
 */
export function compileSearch(opts) {
  const rank = compileRanker(opts.keywords, opts.keywordMatch, opts.keywordScope || 'title_and_description');
  const excl = opts.excludeKeywords.map(lc);
  const locTerms = opts.locations.map((l) => ({ raw: l, text: normKey(l), code: isCountryCode(l) ? l.toUpperCase().replace(/^UK$/, 'GB') : null }));
  const codes = new Set(opts.countryCodes || []);
  const depts = opts.departments.map(lc);
  const ats = new Set(opts.ats);
  const emp = new Set(opts.employmentTypes);
  const sen = opts.seniority?.length ? new Set(opts.seniority) : null;
  const maxAgeMs = opts.postedWithinDays ? opts.postedWithinDays * 86400000 : null;
  const exclCompanies = opts.excludeCompanies || [];
  const wantPay = Boolean(opts.hasSalary) || opts.minSalary != null || Boolean(opts.salaryCurrency);

  return (job, now = Date.now()) => {
    if (ats.size && !ats.has(job.ats)) return null;
    if (opts.remote === 'remote_only' && !(job.workplace_type === 'remote' || job.remote === true)) return null;
    if (opts.remote === 'onsite_only' && (job.workplace_type === 'remote' || job.remote === true)) return null;
    if (opts.remote === 'hybrid_only' && job.workplace_type !== 'hybrid') return null;
    if (wantPay) {
      const pay = yearlyPay(job);
      if (pay === null) return null;
      if (opts.minSalary != null && pay < opts.minSalary) return null;
      if (opts.salaryCurrency && String(job.salary_currency ?? '').toUpperCase() !== opts.salaryCurrency) return null;
    }
    if (emp.size && !emp.has(job.employment_type)) return null;
    if (sen && !sen.has(seniorityFor(job.title, job.seniority_hint))) return null;
    if (maxAgeMs !== null) {
      const t = job.posted_at ? Date.parse(job.posted_at) : NaN;
      if (!Number.isFinite(t) || now - t > maxAgeMs) return null;
    }
    if (opts.companies.length && !opts.companies.some((c) => companyMatches(c, job))) return null;
    if (exclCompanies.length && exclCompanies.some((c) => companyMatches(c, job))) return null;
    if (depts.length) {
      const d = `${lc(job.department)} | ${lc(job.team)}`;
      if (!depts.some((x) => d.includes(x))) return null;
    }
    if (locTerms.length || codes.size) {
      const text = ` ${normKey(job.locations.join(' | '))} `;
      const ok = job.country_codes.some((c) => codes.has(c))
        || locTerms.some((l) => (l.code && job.country_codes.includes(l.code)) || (l.text && text.includes(` ${l.text} `)));
      if (!ok) return null;
    }
    if (excl.length) {
      const title = lc(job.title);
      if (excl.some((x) => title.includes(x))) return null;
    }
    return rank(job);
  };
}

/** opts -> predicate(job, now): true when compileSearch() matches. */
export function compileFilter(opts) {
  const search = compileSearch(opts);
  return (job, now = Date.now()) => search(job, now) !== null;
}
