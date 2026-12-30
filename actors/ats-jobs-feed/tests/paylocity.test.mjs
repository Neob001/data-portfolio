// Paylocity Recruiting (one list page per company with its jobs as JSON + job-page JSON-LD, ONE host for every
// company): board refs, parsers on real (trimmed) pages, robots.txt before any other request, no redirect ever
// followed, a refused request never repeated, no personal data, live + search mode, schema validity of the rows in
// every jobs Actor. No request leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseBoardRef, boardRefOf, SWITCHED_OFF_ATS, parseBoard, apiUrlFor, boardUrlFor, boardHost, robotsPathsFor, jobPathsFor, atsOfUrl, ATS_LIST,
  ROBOTS_CHECKED_ATS, JOB_PAGE_ATS, DETAIL_ATS, SINGLE_HOST_ATS, parseJobPage, parseJobPostingLd, mergeJobDetail, paylocityToken, paylocityPageData,
  paylocityName, paylocityJobUrl, paylocityGone, isPaylocityJobPage, paylocityJobPageText, PAYLOCITY_HOST,
} from '../src/core/transform.js';
import { fetchBoard, runFeed, toOutput, EXTRA_FALLBACK_BOARDS, HOST_GAP_MS, compactDetail, streamShardLines, readJobPages, defaultFetchText } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { IndexWriter } from '../src/core/index_writer.js';
import { load, sink, assertMatchesSchema } from './helpers.mjs';

// As shipped, no Actor accepts a Paylocity board from a user's input (first test). The other tests switch it on.
const SHIPPED_OFF = SWITCHED_OFF_ATS.has('paylocity');
SWITCHED_OFF_ATS.delete('paylocity');

const G = load('paylocity_boards.json');
const HCA = { ats: 'paylocity', token: G.hca.token };
const COL = { ats: 'paylocity', token: G.college.token };
const EMPTY = { ats: 'paylocity', token: G.empty.token };
const NOW = Date.parse('2026-12-30T12:00:00Z');
const ROBOTS = `https://${PAYLOCITY_HOST}/robots.txt`;
const GONE = { status: G.gone.status, location: G.gone.location };
const PAGES = { ...G.hca.job_pages, ...G.college.job_pages };
const ids = (jobs) => jobs.map((j) => j.job_id.split(':')[2]);
const plain = (text) => ({ status: 200, text, contentType: 'text/plain; charset=utf-8' });

/**
 * fetchText stand-in for the golden companies: robots.txt (HTTP 404, as the host answers), list pages by GUID, job
 * pages by job number. A company or job without a golden page answers as the host does for one that does not exist:
 * HTTP 302 to its "job not found" page. `extra`: url -> () => answer. Records calls + options.
 */
function net(extra = {}) {
  const calls = [];
  const opts = [];
  const fetchText = async (url, o = {}) => {
    calls.push(url);
    opts.push({ url, ...o });
    const give = (v) => {
      if (v && v.status && v.status >= 300) {
        throw Object.assign(new Error(`HTTP ${v.status} at ${url}`), { status: v.status, failureClass: v.status === 403 || v.status === 429 ? 'blocked' : 'http_error',
          ...(v.location ? { location: v.location } : {}) });
      }
      return typeof v === 'string' || o.meta ? v : v.text;
    };
    if (extra[url]) return give(extra[url]());
    if (url === ROBOTS) return give({ status: G.robots_status });
    for (const c of [G.hca, G.college, G.empty]) if (url === apiUrlFor({ ats: 'paylocity', token: c.token })) return give(c.page);
    const id = url.match(/^https:\/\/recruiting\.paylocity\.com\/Recruiting\/Jobs\/Details\/(\d+)$/)?.[1];
    return give((id && PAGES[id]) || GONE);
  };
  const fetchJson = async (url) => { calls.push(url); throw Object.assign(new Error(`HTTP 404 at ${url}`), { status: 404 }); };
  return { fetchText, fetchJson, calls, opts };
}
/** A list page with the given pageData object. */
const listPage = (data) => `<html><head><title>x</title></head><body><script>\n    window.pageData = ${JSON.stringify(data)};\n  </script></body></html>`;
const dataOf = (c) => paylocityPageData(c.page);
const jobEntry = (over = {}) => ({ ...dataOf(G.hca).Jobs[1], ...over });

test('switched off as shipped: a Paylocity address in the input is not a board, and no request is made', async () => {
  assert.equal(SHIPPED_OFF, true, 'core/transform.js ships with paylocity in SWITCHED_OFF_ATS');
  SWITCHED_OFF_ATS.add('paylocity');
  try {
    const url = `https://recruiting.paylocity.com/recruiting/jobs/All/${G.hca.token}/HCA-Asset-Management-LLC`;
    for (const ref of [url, `recruiting.paylocity.com/recruiting/jobs/All/${G.hca.token}`, `paylocity:${G.hca.token}`]) {
      assert.equal(parseBoardRef(ref), null, ref);
      assert.deepEqual(boardRefOf(ref), HCA, ref);
    }
    assert.deepEqual(parseBoardRef('https://boards.greenhouse.io/acme'), { ats: 'greenhouse', token: 'acme' }, 'other platforms as before');
    const o = normalizeInput({ companyUrls: [url] });
    assert.deepEqual([o.mode, o.boards, o.badRefs], ['live', [], [url]]);
    assert.throws(() => normalizeInput({ ats: ['paylocity'] }), /Unknown ATS "paylocity"\. Supported: (?!.*paylocity)/, 'not a platform name while it is off');
    const n = net();
    const out = sink();
    await assert.rejects(runFeed(o, { ...out, fetchJson: n.fetchJson, fetchText: n.fetchText, now: () => NOW, hostGaps: {}, robotsCache: new Map() }),
      /No supported job-board URL in input/, 'the answer every unsupported address gets');
    assert.deepEqual([n.calls, out.rows.length, out.charges], [[], 0, 0]);
  } finally {
    SWITCHED_OFF_ATS.delete('paylocity');
  }
});

test('board refs: the company GUID is the token; one host, endpoints, robots paths', () => {
  const g = G.hca.token;
  const cases = [
    `https://recruiting.paylocity.com/recruiting/jobs/All/${g}/HCA-Asset-Management-LLC`,
    `https://recruiting.paylocity.com/recruiting/jobs/All/${g}`,
    `https://recruiting.paylocity.com/Recruiting/Jobs/All/${g.toUpperCase()}/HCA?location=All+Locations&department=All+Departments`,
    `recruiting.paylocity.com/recruiting/jobs/all/${g}/`,
    `https://recruiting.paylocity.com/Recruiting/PublicLeads/New/${g}`,
    `paylocity:${g}`,
    `Paylocity:${g.toUpperCase()}`,
  ];
  for (const ref of cases) assert.deepEqual(parseBoardRef(ref), HCA, ref);
  for (const bad of ['https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735133', 'https://recruiting.paylocity.com/recruiting/jobs/List/1234/Acme',
    'https://recruiting.paylocity.com/recruiting/jobs/All/not-a-guid/Acme', `https://recruiting.paylocity.com/recruiting/jobs/All/${g.slice(0, -1)}`,
    'https://recruiting.paylocity.com/', 'https://www.paylocity.com/careers/', `https://evil.example/recruiting.paylocity.com/recruiting/jobs/All/${g}`,
    'paylocity:acme', 'paylocity:', `paylocity:eu:${g}`]) assert.equal(parseBoardRef(bad), null, bad);
  assert.equal(paylocityToken(` ${g.toUpperCase()} `), g);
  assert.equal(paylocityToken(`${g}x`), null);
  assert.ok(ATS_LIST.includes('paylocity') && ROBOTS_CHECKED_ATS.includes('paylocity') && JOB_PAGE_ATS.includes('paylocity') && SINGLE_HOST_ATS.includes('paylocity'));
  assert.ok(!DETAIL_ATS.includes('paylocity'));
  assert.equal(boardHost(HCA), 'recruiting.paylocity.com');
  assert.equal(boardHost(COL), boardHost(HCA), 'every company is on the same host');
  assert.equal(apiUrlFor(HCA), `https://recruiting.paylocity.com/recruiting/jobs/All/${g}`);
  assert.equal(boardUrlFor(HCA), apiUrlFor(HCA));
  assert.equal(apiUrlFor({ ats: 'paylocity', token: g.toUpperCase() }), apiUrlFor(HCA));
  assert.deepEqual(robotsPathsFor(HCA), [`/recruiting/jobs/All/${g}`, '/Recruiting/Jobs/Details/']);
  assert.equal(paylocityJobUrl('4735133'), 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735133');
  assert.deepEqual(jobPathsFor(HCA, { job_url: paylocityJobUrl('4735133') }), ['/Recruiting/Jobs/Details/4735133']);
  assert.equal(atsOfUrl(apiUrlFor(HCA)), 'paylocity');
  assert.equal(atsOfUrl(paylocityJobUrl(1)), 'paylocity');
  assert.equal(atsOfUrl(ROBOTS), 'paylocity');
  assert.notEqual(atsOfUrl('https://boards-api.greenhouse.io/v1/boards/paylocity/jobs'), 'paylocity');
  assert.equal(EXTRA_FALLBACK_BOARDS.paylocity, undefined, 'no built-in boards: nothing reads Paylocity unless a board of it is asked for');
  assert.equal(HOST_GAP_MS.paylocity, 1000, 'one request start per second over the one host');
});

test('list page -> records: number, title, place, country, remote, department, date; no description, no pay', () => {
  const r = parseBoard(HCA, G.hca.page);
  assert.deepEqual([r.company_name, r.jobs.length, r.items, r.internal], ['HCA Asset Management LLC', 5, 5, 0]);
  assert.deepEqual(ids(r.jobs), ['4735133', '4099768', '4009998', '3912105', '4512871']);
  const [a, b] = r.jobs;
  assert.deepEqual({ ...a, description_snippet: undefined }, {
    job_id: `paylocity:${G.hca.token}:4735133`,
    title: 'Inventory and Data Specialist Consultant',
    company_name: 'HCA Asset Management LLC',
    company_board: G.hca.token,
    ats: 'paylocity',
    department: null,
    team: null,
    employment_type: null,
    workplace_type: 'remote',
    locations: ['St Louis, MO'], // City is null: the area is in Metro, as the job page writes it
    country_codes: ['US'],
    remote: true,
    salary_min: null, salary_max: null, salary_currency: null, salary_period: null,
    posted_at: '2026-12-15T17:23:55.000Z', // PublishedDate 2026-12-15T11:23:55-06:00
    updated_at: null,
    apply_url: 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735133',
    job_url: 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4735133',
    description_text: null,
    description_snippet: undefined,
    duplicate_sources: [],
  });
  assert.deepEqual([b.title, b.department, b.locations, b.remote], ['Commercial Appraiser, Remote', 'Commercial Insurance Appraisal', ['ST LOUIS, MO'], true]);
  const c = parseBoard(COL, G.college.page);
  assert.deepEqual([c.company_name, c.jobs.length], ['Smith Chason College', 19]);
  assert.ok(c.jobs.every((j) => j.title && j.posted_at && j.job_url && j.locations.length === 1 && j.department === null && j.description_text === null));
  // The list names the country: "Ontario, CA" is Ontario in California, not Canada.
  const ontario = c.jobs.filter((j) => j.locations[0] === 'Ontario, CA');
  assert.equal(ontario.length, 2);
  assert.ok(c.jobs.every((j) => j.country_codes.join() === 'US'));
  const metro = c.jobs.find((j) => j.job_id.endsWith(':4699646'));
  assert.deepEqual([metro.locations, metro.remote, metro.workplace_type], [['Phoenix or So California'], null, 'unknown'], 'never guesses on-site');
  assert.equal(c.jobs.filter((j) => j.remote === true).length, 0);
});

test('list page: no open job, not a list page, entries we cannot use', () => {
  const e = parseBoard(EMPTY, G.empty.page);
  assert.deepEqual([e.company_name, e.jobs, e.items], ['Pool Tec', [], 0]);
  // Not a company's list page: every one of these is a schema change, never "no jobs".
  const notList = [null, undefined, 42, { Jobs: [] }, '', '<html><body>Checking your browser before accessing the site.</body></html>',
    '<html><head><title>Object moved</title></head><body><h2>Object moved to <a href="/Recruiting/Jobs/JobNotFound">here</a>.</h2></body></html>',
    listPage({ ModuleTitle: 'Acme' }), listPage({ ModuleTitle: 'Acme', Jobs: null }), listPage({ ModuleTitle: 'Acme', Jobs: {} }),
    '<script>window.pageData = {"Jobs":[{"JobId":1,"JobTitle":"cut off', '<script>window.pageData = [1,2];</script>', '<script>window.pageData = {not json};</script>',
    G.hca.job_pages['4099768']];
  for (const body of notList) assert.throws(() => parseBoard(HCA, body), (err) => err.failureClass === 'schema_change', String(body).slice(0, 60));
  assert.equal(paylocityPageData('<script>window.pageData = {"a":1}</script>').a, 1, 'the closing semicolon is optional');
  assert.equal(paylocityName({ ModuleTitle: '  MERION GOLF CLUB ' }), 'MERION GOLF CLUB');
  assert.equal(paylocityName({ ModuleTitle: 7 }), null);
  // A list page whose data names no company: the name of the page title, never the GUID.
  const untitled = G.empty.page.replace('"ModuleTitle":"Pool Tec"', '"ModuleTitle":null');
  assert.notEqual(untitled, G.empty.page);
  assert.equal(parseBoard(EMPTY, untitled).company_name, 'Pool Tec');
  assert.equal(paylocityName({}, '<title>Acme &amp; Sons - Job Opportunities</title>'), 'Acme & Sons');
  assert.equal(paylocityName({}, '<title>Job Opportunities</title>'), null);
  // Entries: staff-only postings and entries without a usable number or title are left out; one bad entry never sinks the page.
  const page = listPage({ ModuleTitle: 'Acme Corp', Jobs: [
    jobEntry({ JobId: 11, JobTitle: 'Kept' }),
    jobEntry({ JobId: 12, JobTitle: 'For our own staff', IsInternal: true }),
    jobEntry({ JobId: 0, JobTitle: 'No number' }), jobEntry({ JobId: '13x', JobTitle: 'Odd number' }), jobEntry({ JobId: null, JobTitle: 'Null number' }),
    jobEntry({ JobId: 14, JobTitle: '   ' }), null, 'text', 7, [],
    jobEntry({ JobId: '15', JobTitle: 'Number as text', JobLocation: null, LocationName: '', IsRemote: false }),
    jobEntry({ JobId: 11, JobTitle: 'Kept', JobLocation: { City: 'Reno', State: 'NV', Country: 'USA' } }),
    jobEntry({ JobId: 16, JobTitle: 'Hidden place', ShouldDisplayLocation: false, IsRemote: false, JobLocation: { City: 'Austin', State: 'TX', Country: 'USA', Address: '1 Main St' } }),
    jobEntry({ JobId: 17, JobTitle: 'Label only', IsRemote: false, LocationName: 'Main Office', JobLocation: { City: null, State: null, Metro: null, Country: 'USA' } }),
    jobEntry({ JobId: 18, JobTitle: 'Abroad', IsRemote: false, HiringDepartment: 'Unspecified', JobLocation: { City: 'Toronto', State: 'ON', Country: 'Canada' } }),
    jobEntry({ JobId: 19, JobTitle: 'No country', IsRemote: false, HiringDepartment: { Name: 'x' }, PublishedDate: 'soon', JobLocation: { City: 'Lyon', State: null, Country: null } }),
  ] });
  const r = parseBoard(HCA, page);
  assert.deepEqual([r.items, r.internal], [16, 1]);
  assert.deepEqual(ids(r.jobs), ['11', '15', '16', '17', '18', '19']);
  const by = Object.fromEntries(r.jobs.map((j) => [j.job_id.split(':')[2], j]));
  assert.ok(r.jobs.every((j) => j.company_name === 'Acme Corp'));
  assert.deepEqual(by['11'].locations, ['ST LOUIS, MO', 'Reno, NV'], 'the same job number twice: one record, both places');
  assert.deepEqual([by['15'].locations, by['15'].country_codes, by['15'].remote], [[], [], null]);
  assert.deepEqual([by['16'].locations, by['16'].country_codes], [[], ['US']], 'a place the company does not show: its country only');
  assert.deepEqual(by['17'].locations, ['Main Office']);
  assert.deepEqual([by['18'].locations, by['18'].country_codes, by['18'].department], [['Toronto, ON'], ['CA'], null]);
  assert.deepEqual([by['19'].locations, by['19'].country_codes, by['19'].department, by['19'].posted_at], [['Lyon'], ['FR'], null, null]);
});

test('job page: JobPosting data -> description, pay; a page without it -> the text sections; anything else -> nothing', () => {
  const d = parseJobPage('paylocity', G.hca.job_pages['4099768']);
  assert.ok(d.description_text.startsWith('HCA Asset Management is looking for our next Commercial Insurance Appraiser.'), d.description_text.slice(0, 80));
  assert.ok(!/^Description/.test(d.description_text), 'the page\'s own section heading is not part of the text');
  assert.match(d.description_text, /\nRequirements\n/);
  assert.deepEqual([d.salary_min, d.salary_max, d.salary_currency, d.salary_period], [60000, 70000, 'USD', 'year']);
  assert.deepEqual([d.title, d.company_name, d.employment_type, d.country_hints, d.posted_at], ['Commercial Appraiser, Remote', 'HCA Asset Management', null, ['US'], '2026-05-20T02:25:36.000Z']);
  const hourly = parseJobPage('paylocity', G.college.job_pages['4736991']);
  assert.deepEqual([hourly.salary_min, hourly.salary_max, hourly.salary_period], [25, 31.25, 'hour']);
  // No JSON-LD on the page (a job whose place has no city): the sections the page shows.
  const html = G.hca.job_pages['4735133'];
  assert.equal(parseJobPostingLd(html), null);
  const t = parseJobPage('paylocity', html);
  assert.deepEqual(Object.keys(t), ['description_text']);
  assert.ok(t.description_text.startsWith('HCA is seeking its next Inventory and Data Specialist Consultant'));
  assert.match(t.description_text, /\nRequirements\n[\s\S]*\nSalary Description\n\s*\$50,000\+/);
  assert.ok(!t.description_text.includes('Apply'), 'the buttons of the page are not text');
  assert.equal(paylocityJobPageText(html).description_text.startsWith('Description'), true, 'the raw sections keep their headings');
  // Neither: a list page, the "moved" page, a challenge page, nothing.
  for (const other of [G.hca.page, '<html><body>Object moved</body></html>', '<html><body>Checking your browser…</body></html>', '', null,
    '<div class="job-preview-details"><div class="job-listing-header">Description</div><div> &nbsp; </div></div>']) {
    assert.equal(parseJobPage('paylocity', other), null, String(other).slice(0, 50));
  }
  assert.equal(isPaylocityJobPage(html), true);
  assert.equal(isPaylocityJobPage(G.hca.page), false, 'a list page is not a job page');
  assert.equal(isPaylocityJobPage('<html><body>Checking your browser…</body></html>'), false);
  // Other platforms are read as before.
  assert.equal(parseJobPage('pinpoint', html), null);
});

// ------------------------------------------------------------------ personal data (Tier C, absolute)
const PERSON = { RecruiterName: 'Zyxwina Testperson', RecruiterEmail: 'zyxwina.testperson@example.com', HiringManager: { Name: 'Quortlan Madeupname', Phone: '+1 202 555 0147' },
  ContactPhone: '(202) 555-0147', PostedBy: 'Vexley Inventedrecruiter', HiringManagerId: 'HM-99887766' };
const LEAK = /zyxwina|testperson|quortlan|madeupname|vexley|inventedrecruiter|99887766|555.?0147|Recruiter|HiringManager|PostedBy|ContactPhone/i;
const STREET = /N\. Central Ave|Vineyard Ave|Wilshire Blvd|Rancheros Drive|85012|91764|90010|92069|OFF-SITE|SmartyAddress|LocationId|ModuleId/i;

test('no personal data: made-up recruiter / contact fields are never copied, nor is the office street address', async () => {
  // The real list page carries office street addresses and postcodes: they are not in any record.
  const real = parseBoard(HCA, G.hca.page);
  assert.match(G.college.page, /"Address":"3110 N\. Central Ave"[^}]*"Zip":"85012"/);
  assert.doesNotMatch(JSON.stringify(parseBoard(COL, G.college.page)), STREET);
  // The same page with people added everywhere a person could be named: on the page, on every job, on every place.
  const data = dataOf(G.hca);
  const poisoned = listPage({ ...data, ...PERSON, Jobs: data.Jobs.map((j) => ({ ...j, ...PERSON, JobLocation: { ...j.JobLocation, ...PERSON, ContactName: PERSON.RecruiterName } })) });
  const r = parseBoard(HCA, poisoned);
  assert.equal(r.jobs.length, 5);
  assert.doesNotMatch(JSON.stringify(r), LEAK);
  assert.deepEqual(r.jobs.map((j) => ({ ...j })), real.jobs.map((j) => ({ ...j })), 'the added fields change nothing');
  // Job page: contact fields of the JobPosting are not read; contacts written into the text are redacted.
  const ld = (extra, desc = '') => G.hca.job_pages['4099768'].replace('"@type":"JobPosting",', `"@type":"JobPosting",${extra}`)
    .replace('"description":"', `"description":"${desc}`);
  const page = ld('"applicationContact":{"@type":"ContactPoint","name":"Zyxwina Testperson","email":"zyxwina.testperson@example.com","telephone":"+1 202 555 0147"},'
    + '"author":{"@type":"Person","name":"Quortlan Madeupname"},"hiringManager":"Vexley Inventedrecruiter",',
  '<p>Questions? Write to zyxwina.testperson@example.com or call (202) 555-0147.</p>');
  assert.match(page, /Quortlan Madeupname/);
  const d = parseJobPage('paylocity', page);
  assert.doesNotMatch(JSON.stringify(d), /zyxwina|testperson|quortlan|madeupname|vexley|inventedrecruiter|555.?0147/i);
  assert.deepEqual(Object.keys(d).sort(), ['company_name', 'country_hints', 'description_text', 'employment_type', 'locations', 'posted_at', 'salary_currency', 'salary_max',
    'salary_min', 'salary_period', 'title', 'valid_through', 'workplace_type']);
  // ... and the page without JSON-LD: contacts in its text sections are redacted as well.
  const bare = G.hca.job_pages['4735133'].replace('<div><p>HCA is seeking', '<div><p>Ask zyxwina.testperson@example.com, (202) 555-0147.</p><p>HCA is seeking');
  assert.doesNotMatch(JSON.stringify(parseJobPage('paylocity', bare)), /zyxwina|testperson|555.?0147/i);
  // End to end: board read + job pages + the rows a run would deliver.
  const n = net({ [apiUrlFor(HCA)]: () => poisoned, [paylocityJobUrl('4099768')]: () => page, [paylocityJobUrl('4735133')]: () => bare });
  const b = await fetchBoard(HCA, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  const rows = b.jobs.map((j) => toOutput({ ...j, match_score: null, matched_in: null }, true));
  assert.equal(rows.length, 3);
  assert.doesNotMatch(JSON.stringify(rows), LEAK);
  assert.doesNotMatch(JSON.stringify(rows), STREET);
  assert.doesNotMatch(JSON.stringify([...b.details.values()].map((x) => compactDetail(x, true))), LEAK);
});

test('merge: the job page fills text and pay; the list keeps its date and place, and the country is not guessed again', () => {
  const jobs = parseBoard(COL, G.college.page).jobs;
  const ont = jobs.find((j) => j.job_id.endsWith(':4739800'));
  const m = mergeJobDetail(ont, parseJobPage('paylocity', G.college.job_pages['4739800']));
  assert.deepEqual([m.locations, m.country_codes], [['Ontario, CA'], ['US']], '"Ontario, CA" stays in the US after the merge');
  assert.equal(m.posted_at, ont.posted_at, 'the list\'s date stands');
  assert.deepEqual([m.salary_min, m.salary_max, m.salary_currency, m.salary_period], [25.48, 29.81, 'USD', 'hour']);
  assert.ok(m.description_text.length > 500 && m.description_snippet.length > 50);
  assert.equal(m.employment_type, null, 'the platform publishes no employment type');
  // A cached, trimmed detail gives the same record without the page.
  const again = mergeJobDetail(ont, compactDetail(parseJobPage('paylocity', G.college.job_pages['4739800']), true));
  assert.deepEqual([again.salary_min, again.country_codes, again.description_text.length], [25.48, ['US'], 1500]);
  // Other platforms: the place is still read for a country at the merge.
  assert.deepEqual(mergeJobDetail({ ats: 'jazzhr', locations: ['Toronto, ON'], country_codes: [] }, { country_hints: [] }).country_codes, ['CA']);
});

test('fetch: robots.txt first, then the list, then job pages; a closed job is dropped; no redirect followed, no refused request repeated', async () => {
  const n = net();
  const r = await fetchBoard(HCA, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  assert.deepEqual(n.calls, [ROBOTS, apiUrlFor(HCA), ...['4735133', '4099768', '4009998', '3912105', '4512871'].map(paylocityJobUrl)]);
  assert.deepEqual([ids(r.jobs), r.closed, r.details.size, r.no_data, r.requests, r.robots_dropped, r.refused], [['4735133', '4099768', '4009998'], 2, 3, [], 6, 0, undefined],
    'the two jobs without a page here answer 302 to "job not found": closed');
  const [a, b] = r.jobs;
  assert.deepEqual([a.company_name, a.source_url, a.fetched_at], ['HCA Asset Management LLC', apiUrlFor(HCA), new Date(NOW).toISOString()]);
  assert.ok(a.description_text.startsWith('HCA is seeking') && b.description_text.startsWith('HCA Asset Management is looking'));
  assert.deepEqual([b.salary_min, b.salary_max, b.salary_period, b.posted_at], [60000, 70000, 'year', '2026-12-02T21:16:39.000Z'], 'the date the list gives, not the job page\'s');
  for (const o of n.opts) assert.deepEqual([o.noRedirect, o.retryRefused], [true, false], o.url);
  assert.deepEqual(n.opts.map((o) => o.retries), [1, 1, 1, 1, 1, 1, 1], 'at most one repeat, and only of a request that failed without an answer or with 5xx');
  // A company that does not exist (any more): the list redirects to "job not found" -> HTTP 404, gone. Never followed.
  const none = { ats: 'paylocity', token: '00000000-0000-4000-8000-000000000000' };
  const g = net();
  await assert.rejects(fetchBoard(none, { fetchText: g.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.status === 404 && e.gone === true && !e.robots);
  assert.deepEqual(g.calls, [ROBOTS, apiUrlFor(none)]);
  // Any other redirect (to a sign-in page, say) is an error for that request, never a second request, and not "gone".
  const moved = net({ [apiUrlFor(HCA)]: () => ({ status: 302, location: 'https://access.paylocity.com/SignIn' }) });
  await assert.rejects(fetchBoard(HCA, { fetchText: moved.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.status === 302 && !e.gone);
  assert.deepEqual(moved.calls, [ROBOTS, apiUrlFor(HCA)]);
  assert.equal(paylocityGone({ status: 302, location: '/Recruiting/Jobs/JobNotFound' }), true);
  assert.equal(paylocityGone({ status: 302, location: 'https://recruiting.paylocity.com/Recruiting/jobs/JobNotFound?x=1' }), true);
  for (const e of [{ status: 302, location: '/SignIn' }, { status: 302 }, { status: 404, location: '/Recruiting/Jobs/JobNotFound' }, { status: 200 }, null]) assert.equal(paylocityGone(e), false);
  // A page that is not a list page (a challenge, an error page answered with 200) is a schema change: nothing is read after it.
  const odd = net({ [apiUrlFor(HCA)]: () => '<html><body>Checking your browser before accessing the site.</body></html>' });
  await assert.rejects(fetchBoard(HCA, { fetchText: odd.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.failureClass === 'schema_change');
  assert.deepEqual(odd.calls, [ROBOTS, apiUrlFor(HCA)]);
});

test('fetch: list only (build pass 1); known details need no request; a company without jobs', async () => {
  const n = net();
  const known = new Map([[`paylocity:${G.hca.token}:4009998`, { posted_at: '2026-12-01T00:00:00.000Z', description_text: 'Cached text.', salary_min: 1, salary_max: 2, salary_currency: 'USD', salary_period: 'hour' }]]);
  const r = await fetchBoard(HCA, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map(), maxDetails: 0, knownDetails: known, skipName: true });
  assert.deepEqual(n.calls, [ROBOTS, apiUrlFor(HCA)]);
  assert.deepEqual([r.jobs.length, r.requests, r.jobs[2].description_text, r.jobs[2].salary_period, r.jobs[0].description_text], [5, 1, 'Cached text.', 'hour', null]);
  assert.equal(r.jobs[2].posted_at, '2026-12-02T21:16:34.000Z', 'the list\'s date stands over the cached one');
  const e = net();
  const empty = await fetchBoard(EMPTY, { fetchText: e.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  assert.deepEqual([empty.jobs, empty.company_name, e.calls], [[], 'Pool Tec', [ROBOTS, apiUrlFor(EMPTY)]]);
  // Two companies, one robots.txt request: they share the host.
  const two = net();
  const cache = new Map();
  await fetchBoard(HCA, { fetchText: two.fetchText, now: () => new Date(NOW), robotsCache: cache, maxDetails: 0 });
  await fetchBoard(COL, { fetchText: two.fetchText, now: () => new Date(NOW), robotsCache: cache, maxDetails: 0 });
  assert.deepEqual(two.calls, [ROBOTS, apiUrlFor(HCA), apiUrlFor(COL)]);
});

test('robots (R1): no robots.txt (404) allows; a disallowing or unreadable one means no request; a refused one is not asked twice', async () => {
  for (const bad of [plain('User-agent: *\nDisallow: /'), plain('User-agent: *\nDisallow: /recruiting/jobs/'), plain('User-agent: *\nDisallow: /Recruiting/Jobs/Details/'),
    plain('User-agent: factpipe-jobs-feed\nDisallow: /'), { status: 200, text: '<html>app</html>', contentType: 'text/html' }, { status: 403 }, { status: 429 }, { status: 503 }]) {
    const n = net({ [ROBOTS]: () => bad });
    await assert.rejects(fetchBoard(HCA, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.robots === true && e.failureClass === 'blocked');
    assert.deepEqual(n.calls, [ROBOTS], JSON.stringify(bad).slice(0, 60));
    assert.deepEqual([n.opts[0].accept, n.opts[0].retryRefused, n.opts[0].noRedirect], ['text/plain', false, true]);
  }
  // A robots.txt that allows the list but not one job's page: that job is dropped and its page never read.
  const n = net({ [ROBOTS]: () => plain('User-agent: *\nDisallow: /Recruiting/Jobs/Details/4099768\n') });
  const r = await fetchBoard(HCA, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  assert.equal(r.robots_dropped, 1);
  assert.ok(!n.calls.includes(paylocityJobUrl('4099768')) && !ids(r.jobs).includes('4099768'));
});

test('refusals: HTTP 403 / 429 on a job page ends that board\'s page reads; a challenge page is not remembered as "no data"', async () => {
  const jobs = parseBoard(HCA, G.hca.page).jobs;
  for (const status of [403, 429]) {
    const n = net({ [paylocityJobUrl('4735133')]: () => ({ status }) });
    const r = await readJobPages(HCA, jobs, { fetchText: n.fetchText, robotsCache: new Map(), maxDetails: 15 });
    assert.deepEqual(n.calls, [ROBOTS, paylocityJobUrl('4735133')], 'no further page after the refusal, and the refused page is not asked again');
    assert.deepEqual([r.refused, r.details.size, r.details_failed, r.jobs.length, r.no_data, r.closed], [status, 0, 1, 5, [], 0]);
    const b = await fetchBoard(HCA, { fetchText: net({ [paylocityJobUrl('4735133')]: () => ({ status }) }).fetchText, now: () => new Date(NOW), robotsCache: new Map() });
    assert.deepEqual([b.refused, b.jobs.length], [status, 5], 'the board keeps its list');
  }
  const challenge = net({ [paylocityJobUrl('4735133')]: () => '<html><body>Checking your browser before accessing the site.</body></html>' });
  const c = await readJobPages(HCA, jobs, { fetchText: challenge.fetchText, robotsCache: new Map(), maxDetails: 15 });
  assert.deepEqual([c.no_data, c.details_failed, c.details.size, c.refused, c.closed], [[], 1, 2, null, 2], 'not cached: read again another night');
  // A real job page that has neither JobPosting data nor a text section is remembered, so it is not read every night.
  const bare = net({ [paylocityJobUrl('4735133')]: () => '<html><body><script>window.pageData = {"jobTitle":"x","moduleName":"y"};</script></body></html>' });
  assert.deepEqual((await readJobPages(HCA, jobs, { fetchText: bare.fetchText, robotsCache: new Map(), maxDetails: 15 })).no_data, [`paylocity:${G.hca.token}:4735133`]);
  // A 5xx is a failure of that page only: the next ones are still read.
  const down = net({ [paylocityJobUrl('4735133')]: () => ({ status: 503 }) });
  const d = await readJobPages(HCA, jobs, { fetchText: down.fetchText, robotsCache: new Map(), maxDetails: 15 });
  assert.deepEqual([d.refused, d.details.size, d.details_failed], [null, 2, 1]);
  // maxDetails caps the requests; every page known: no request at all.
  const cap = net();
  const two = await readJobPages(HCA, jobs, { fetchText: cap.fetchText, robotsCache: new Map(), maxDetails: 2 });
  assert.deepEqual([cap.calls.length, two.details.size, two.jobs.length], [3, 2, 5]);
  const none = net();
  await readJobPages(HCA, jobs, { fetchText: none.fetchText, robotsCache: new Map(), knownDetails: new Map(jobs.map((j) => [j.job_id, { description_text: 'x' }])), maxDetails: 15 });
  assert.deepEqual(none.calls, []);
});

test('the real request function: a 429 is not repeated when told so; a redirect is reported, not followed', async () => {
  const real = globalThis.fetch;
  const seen = [];
  const answer = (status, headers = {}) => new Response(status >= 300 && status < 400 ? null : 'body', { status, headers });
  try {
    let queue = [answer(429), answer(200)];
    globalThis.fetch = async (url, init) => { seen.push({ url, redirect: init.redirect, ua: init.headers['User-Agent'] }); return queue.shift(); };
    await assert.rejects(defaultFetchText('https://recruiting.paylocity.com/x', { retries: 2, retryRefused: false, noRedirect: true }), (e) => e.status === 429 && e.failureClass === 'blocked');
    assert.equal(seen.length, 1, 'one request, no repeat');
    assert.equal(seen[0].redirect, 'manual');
    assert.match(seen[0].ua, /factpipe-jobs-feed/, 'the honest User-Agent');
    queue = [answer(302, { location: '/Recruiting/Jobs/JobNotFound' }), answer(200)];
    seen.length = 0;
    await assert.rejects(defaultFetchText('https://recruiting.paylocity.com/y', { retries: 2, retryRefused: false, noRedirect: true }),
      (e) => e.status === 302 && e.location === '/Recruiting/Jobs/JobNotFound' && paylocityGone(e));
    assert.equal(seen.length, 1);
    queue = [answer(403), answer(200)];
    seen.length = 0;
    await assert.rejects(defaultFetchText('https://recruiting.paylocity.com/z', { retries: 2, retryRefused: false, noRedirect: true }), (e) => e.status === 403);
    assert.equal(seen.length, 1);
    // Unchanged for everyone else: a 429 is repeated, redirects are followed.
    queue = [answer(429), answer(200)];
    seen.length = 0;
    assert.equal(await defaultFetchText('https://example.com/a', { retries: 1 }), 'body');
    assert.deepEqual(seen.map((s) => s.redirect), ['follow', 'follow']);
  } finally {
    globalThis.fetch = real;
  }
});

async function live(input, extra = {}) {
  const n = net(extra);
  const out = sink();
  const logs = [];
  const summary = await runFeed(normalizeInput(input), { ...out, fetchJson: n.fetchJson, fetchText: n.fetchText, now: () => NOW, hostGaps: {}, robotsCache: new Map(), log: (m) => logs.push(m) });
  return { summary, rows: out.rows, charges: out.charges, calls: n.calls, logs };
}
const LIST_URL = (c) => `https://recruiting.paylocity.com/recruiting/jobs/All/${c.token}/x`;

test('live mode: a Paylocity company -> schema-valid rows with descriptions, one charge each, closed jobs free', async () => {
  const r = await live({ companyUrls: [LIST_URL(G.hca)] });
  assert.equal(r.summary.boards_ok, 1);
  assert.deepEqual(r.rows.map((x) => x.job_id.split(':')[2]).sort(), ['4009998', '4099768', '4735133'], 'the two jobs without a page here are closed');
  assert.equal(r.charges, 3);
  for (const x of r.rows) assertMatchesSchema(x);
  assert.ok(r.rows.every((x) => x.ats === 'paylocity' && x.description_status === 'included' && x.company_name === 'HCA Asset Management LLC' && x.source_url === apiUrlFor(HCA)
    && x.remote === true && x.country_codes.join() === 'US'));
  assert.equal(r.calls[0], ROBOTS);
  assert.equal(r.calls.filter((u) => u === ROBOTS).length, 1);
});

test('live mode, pacing as shipped: request starts to the one host are at least a second apart', async () => {
  const n = net();
  const at = [];
  const out = sink();
  const fetchText = (url, o) => { at.push(Date.now()); return n.fetchText(url, o); };
  // No hostGaps given: the run uses HOST_GAP_MS. robots.txt, then two companies' lists (one without open jobs, one gone).
  await runFeed(normalizeInput({ companyUrls: [LIST_URL(G.empty), LIST_URL({ token: '00000000-0000-4000-8000-000000000000' })] }),
    { ...out, fetchJson: n.fetchJson, fetchText, now: () => Date.now(), robotsCache: new Map() });
  assert.deepEqual([n.calls[0], n.calls.length, out.rows.length], [ROBOTS, 3, 0]);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(gaps.every((g) => g >= 950), `request starts ${gaps.join(', ')} ms apart`);
});

test('live mode: once Paylocity refuses a request, the run asks it nothing more', async () => {
  for (const status of [429, 403]) {
    // Three companies in one run; the second list is refused.
    const r = await live({ companyUrls: [LIST_URL(G.empty), LIST_URL(G.college), LIST_URL(G.hca)], includeDescription: false }, { [apiUrlFor(COL)]: () => ({ status }) });
    const asked = r.calls.filter((u) => u !== ROBOTS);
    assert.ok(asked.length <= 2 && asked.filter((u) => u === apiUrlFor(COL)).length === 1, `refused once, never repeated: ${asked.join(' ')}`);
    assert.ok(!asked.includes(apiUrlFor(HCA)) || asked.indexOf(apiUrlFor(HCA)) < asked.indexOf(apiUrlFor(COL)), 'nothing is asked after the refusal');
    assert.ok(r.logs.some((m) => new RegExp(`paylocity: HTTP ${status}: no further request`).test(m)));
    assert.ok(r.summary.boards_failed >= 1);
  }
});

test('index + search mode: list records in the index; delivery reads each job page, skips a closed one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paylocity-index-'));
  try {
    const builtAt = new Date(NOW - 3600000);
    const n = net();
    const writer = await new IndexWriter(dir, { builtAt }).open();
    const b = await fetchBoard(HCA, { fetchText: n.fetchText, now: () => builtAt, robotsCache: new Map(), skipName: true, maxDetails: 0 });
    await writer.addBoard(HCA, b.company_name, b.jobs);
    const manifest = await writer.finish();
    assert.equal(manifest.ats_counts.paylocity, 5);
    const out = sink();
    const s = net();
    const summary = await runFeed(normalizeInput({ ats: ['paylocity'] }), {
      ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: s.fetchJson, fetchText: s.fetchText, streamShardLines,
    });
    assert.equal(summary.mode, 'search');
    assert.deepEqual(out.rows.map((x) => x.job_id.split(':')[2]).sort(), ['4009998', '4099768', '4735133']);
    assert.deepEqual([summary.skipped_closed, out.charges, summary.description_boards_fetched], [2, 3, 0]);
    for (const x of out.rows) assertMatchesSchema(x);
    assert.ok(out.rows.every((x) => x.description_text && x.posted_at && x.country_codes.join() === 'US'));
    assert.ok(!s.calls.includes(apiUrlFor(HCA)), 'descriptions come from job pages, not a re-read of the list');
    assert.equal(s.calls[0], ROBOTS, 'robots.txt before the first job page');
    // Without descriptions nothing is read at all.
    const quiet = net();
    const out2 = sink();
    await runFeed(normalizeInput({ ats: ['paylocity'], includeDescription: false }), {
      ...out2, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: quiet.fetchJson, fetchText: quiet.fetchText, streamShardLines,
    });
    assert.deepEqual([out2.rows.length, quiet.calls], [5, []]);
    for (const x of out2.rows) assertMatchesSchema(x);
    // Delivery: a refused job page ends the reads of the platform for the run; the other rows come without text.
    const out3 = sink();
    const refused = net({ [paylocityJobUrl('4735133')]: () => ({ status: 429 }), [paylocityJobUrl('4099768')]: () => ({ status: 429 }), [paylocityJobUrl('4009998')]: () => ({ status: 429 }),
      [paylocityJobUrl('3912105')]: () => ({ status: 429 }), [paylocityJobUrl('4512871')]: () => ({ status: 429 }) });
    await runFeed(normalizeInput({ ats: ['paylocity'] }), {
      ...out3, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: refused.fetchJson, fetchText: refused.fetchText, streamShardLines,
    });
    assert.equal(refused.calls.filter((u) => u !== ROBOTS).length, 1, 'one refused job page, then no further request');
    assert.equal(out3.rows.length, 5);
    assert.ok(out3.rows.every((x) => !x.description_text));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an index without Paylocity jobs: a search limited to Paylocity reads nothing (no built-in boards)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paylocity-none-'));
  try {
    const writer = await new IndexWriter(dir, { builtAt: new Date(NOW - 3600000) }).open();
    await writer.finish();
    const n = net();
    const out = sink();
    const summary = await runFeed(normalizeInput({ ats: ['paylocity'] }), {
      ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: n.fetchJson, fetchText: n.fetchText, streamShardLines,
    });
    assert.deepEqual([out.rows.length, summary.used_fallback, n.calls], [0, false, []]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every jobs Actor accepts Paylocity rows (dataset schema enums)', () => {
  const rows = [...parseBoard(HCA, G.hca.page).jobs, ...parseBoard(COL, G.college.page).jobs]
    .map((j) => toOutput({ ...j, source_url: apiUrlFor({ ats: j.ats, token: j.company_board }), fetched_at: new Date(NOW).toISOString(), match_score: null, matched_in: null }, true));
  let seen = 0;
  for (const slug of ['ats-jobs-feed', 'ats-jobs-scraper', 'remote-jobs-feed', 'companies-hiring', 'companies-by-technology', 'company-jobs-scraper', 'expired-jobs-checker',
    'jobs-bulk-feed', 'greenhouse-jobs-api', 'lever-jobs-api', 'ashby-jobs-api', 'workday-jobs-api']) {
    const f = new URL(`../../${slug}/.actor/actor.json`, import.meta.url);
    if (!existsSync(f)) continue;
    seen += 1;
    assert.ok(JSON.parse(readFileSync(f, 'utf8')).storages.dataset.fields.properties.ats.enum.includes('paylocity'), `${slug}: dataset ats enum lacks paylocity`);
  }
  assert.ok(seen >= 1);
  assert.equal(rows.length, 24);
  for (const x of rows) assertMatchesSchema(x);
  // The input form does not offer the platform while it is switched off (the listing text is the owner's to change).
  const input = JSON.parse(readFileSync(new URL('../INPUT_SCHEMA.json', import.meta.url), 'utf8'));
  assert.ok(!JSON.stringify(input).toLowerCase().includes('paylocity'));
});
