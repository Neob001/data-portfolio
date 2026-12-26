// iCIMS career portals (paged HTML job list + job-page JSON-LD): board refs, parsers on archived (trimmed) copies of
// real portal pages, robots.txt per host before any other request and per job page, no redirect ever followed, paging,
// refusals, live + search mode, schema validity of the rows in every jobs Actor. No request leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseBoardRef, boardRefOf, SWITCHED_OFF_ATS, parseBoard, apiUrlFor, boardUrlFor, boardHost, robotsPathsFor, jobPathsFor, jobPageUrlFor, atsOfUrl, ATS_LIST,
  ROBOTS_CHECKED_ATS, JOB_PAGE_ATS, DETAIL_ATS, parseJobPage, mergeJobDetail, icimsToken, icimsListUrl, icimsListEntries, icimsNameFromPage,
  icimsPlaces, icimsFillerDate,
} from '../src/core/transform.js';
import { fetchBoard, runFeed, toOutput, EXTRA_FALLBACK_BOARDS, HOST_GAP_MS, ICIMS, compactDetail, streamShardLines, readJobPages } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { IndexWriter } from '../src/core/index_writer.js';
import { load, sink, assertMatchesSchema } from './helpers.mjs';

// As shipped, no Actor accepts an iCIMS board from a user's input (first test). The other tests switch it on.
const SHIPPED_OFF = SWITCHED_OFF_ATS.has('icims');
SWITCHED_OFF_ATS.delete('icims');

const G = load('icims_portals.json');
const HH = { ats: 'icims', token: G.hhsys.token };
const HC = { ats: 'icims', token: G.hcisystems.token };
const NOW = Date.parse('2026-12-26T12:00:00Z');
const plain = (text) => ({ status: 200, text, contentType: 'text/plain; charset=utf-8' });
const ROBOTS = (b) => `https://${boardHost(b)}/robots.txt`;

/**
 * fetchText stand-in for the two golden portals: robots.txt, list pages by ?pr=N, job pages by job number (a job
 * without a golden page answers HTTP 410, as a closed job does). `extra`: url -> () => answer. Records calls + options.
 */
function net(extra = {}) {
  const calls = [];
  const opts = [];
  const fetchText = async (url, o = {}) => {
    calls.push(url);
    opts.push({ url, ...o });
    const give = (v) => {
      if (v && v.status && v.status >= 300) throw Object.assign(new Error(`HTTP ${v.status} at ${url}`), { status: v.status, failureClass: v.status === 403 ? 'blocked' : 'http_error' });
      return typeof v === 'string' || o.meta ? v : v.text;
    };
    if (extra[url]) return give(extra[url]());
    const u = new URL(url);
    const portal = [G.hhsys, G.hcisystems].find((p) => u.hostname === `${p.token}.icims.com`);
    if (!portal) return give({ status: 404 });
    if (u.pathname === '/robots.txt') return give(plain(G.robots_txt));
    if (u.pathname === '/jobs/search' && u.searchParams.get('in_iframe') === '1') return give(portal.pages[Number(u.searchParams.get('pr'))] ?? G.empty_page);
    const id = u.pathname.match(/^\/jobs\/(\d+)\/(?:[^/]+\/)?job$/)?.[1];
    if (id && u.search === '?in_iframe=1') return give(portal.job_pages[id] ?? { status: 410 });
    return give({ status: 404 });
  };
  const fetchJson = async (url) => { calls.push(url); throw Object.assign(new Error(`HTTP 404 at ${url}`), { status: 404 }); };
  return { fetchText, fetchJson, calls, opts };
}
const ids = (jobs) => jobs.map((j) => j.job_id.split(':')[2]);

test('switched off as shipped: an iCIMS address in the input is not a board, and no request is made', async () => {
  assert.equal(SHIPPED_OFF, true, 'core/transform.js ships with icims in SWITCHED_OFF_ATS');
  SWITCHED_OFF_ATS.add('icims');
  try {
    for (const ref of ['https://careers-hcisystems.icims.com/jobs/search?ss=1', 'careers-hcisystems.icims.com', 'icims:careers-hcisystems']) {
      assert.equal(parseBoardRef(ref), null, ref);
      assert.deepEqual(boardRefOf(ref), HC, ref);
    }
    assert.deepEqual(parseBoardRef('https://boards.greenhouse.io/acme'), { ats: 'greenhouse', token: 'acme' }, 'other platforms as before');
    const o = normalizeInput({ companyUrls: ['https://careers-hcisystems.icims.com/jobs/search?ss=1'] });
    assert.deepEqual([o.mode, o.boards, o.badRefs], ['live', [], ['https://careers-hcisystems.icims.com/jobs/search?ss=1']]);
    const n = net();
    const out = sink();
    await assert.rejects(runFeed(o, { ...out, fetchJson: n.fetchJson, fetchText: n.fetchText, now: () => NOW, hostGaps: {}, robotsCache: new Map() }),
      /No supported job-board URL in input/, 'the answer every unsupported address gets');
    assert.deepEqual([n.calls, out.rows.length, out.charges], [[], 0, 0]);
  } finally {
    SWITCHED_OFF_ATS.delete('icims');
  }
});

test('board refs: career portals only (no sign-in hosts, no staff portals); hosts, endpoints, robots paths', () => {
  const cases = {
    'https://careers-hhsys.icims.com/jobs/search?ss=1&in_iframe=1': HH,
    'https://Careers-HHSys.icims.com/jobs/78785/coord-nurse-apprentice/job?mode=job': HH,
    'careers-hhsys.icims.com': HH,
    'icims:careers-hhsys': HH,
    'https://uscareers-acme.icims.com/': { ats: 'icims', token: 'uscareers-acme' },
    'https://careers-en-gb-acme.icims.com/jobs': { ats: 'icims', token: 'careers-en-gb-acme' },
    'https://careers-international-acme.icims.com/jobs': { ats: 'icims', token: 'careers-international-acme' },
    'https://interns-acme.icims.com/jobs': { ats: 'icims', token: 'interns-acme' },
  };
  for (const [ref, want] of Object.entries(cases)) assert.deepEqual(parseBoardRef(ref), want, ref);
  // <customer>.icims.com is the customer's sign-in host; internal / employees / intranet / referral portals are for staff.
  for (const bad of ['https://acme.icims.com/', 'https://login.icims.com/', 'https://www.icims.com/products', 'https://internal-acme.icims.com/jobs',
    'https://internalcareers-acme.icims.com/jobs', 'https://usinternal-acme.icims.com/', 'https://careers-internal-acme.icims.com/', 'https://employees-acme.icims.com/jobs',
    'https://caemployees-acme.icims.com/', 'https://intranet-acme.icims.com/', 'https://referral-acme.icims.com/', 'https://referral2-acme.icims.com/',
    'https://onboarding-acme.icims.com/', 'https://onboard-acme.icims.com/', 'https://agency-acme.icims.com/', 'https://vendorrelations-acme.icims.com/',
    'icims:internal-acme', 'icims:acme', 'https://careers-acme.icims.com.evil.example/jobs']) assert.equal(parseBoardRef(bad), null, bad);
  assert.equal(icimsToken('careers-agencystaffcandidate'), 'careers-agencystaffcandidate');
  assert.equal(icimsToken('Careers-Acme'), 'careers-acme');
  assert.equal(icimsToken('careers-atriuminternal'), 'careers-atriuminternal', 'the last part is the customer, whatever its name');
  assert.ok(ATS_LIST.includes('icims') && ROBOTS_CHECKED_ATS.includes('icims') && JOB_PAGE_ATS.includes('icims') && !DETAIL_ATS.includes('icims'));
  assert.equal(boardHost(HH), 'careers-hhsys.icims.com');
  assert.equal(apiUrlFor(HH), 'https://careers-hhsys.icims.com/jobs/search?pr=0&in_iframe=1');
  assert.equal(icimsListUrl(HH, 7), 'https://careers-hhsys.icims.com/jobs/search?pr=7&in_iframe=1');
  assert.equal(boardUrlFor(HH), 'https://careers-hhsys.icims.com/jobs/search?ss=1');
  assert.deepEqual(robotsPathsFor(HH), ['/jobs/search?pr=0&in_iframe=1', '/jobs/']);
  const job = { ats: 'icims', job_url: 'https://careers-hhsys.icims.com/jobs/78785/coord-nurse-apprentice/job' };
  assert.deepEqual(jobPathsFor(HH, job), ['/jobs/78785/coord-nurse-apprentice/job', '/jobs/78785/coord-nurse-apprentice/job?in_iframe=1']);
  assert.equal(jobPageUrlFor(job), `${job.job_url}?in_iframe=1`);
  assert.equal(jobPageUrlFor({ ats: 'jazzhr', job_url: 'https://x.applytojob.com/apply/abcdef/X' }), 'https://x.applytojob.com/apply/abcdef/X');
  assert.equal(atsOfUrl(apiUrlFor(HH)), 'icims');
  assert.equal(atsOfUrl('https://careers-greenhouse.icims.com/jobs/1/x/job'), 'icims', 'a customer called like another platform');
  assert.ok(HOST_GAP_MS.icims >= 500);
  assert.equal(EXTRA_FALLBACK_BOARDS.icims, undefined, 'no built-in portal: nothing reads iCIMS unless a board of it is asked for');
});

test('list page -> records: id from the address, title, places with their country, type, teaser; page x of y', () => {
  const r = parseBoard(HH, G.hhsys.pages[0]);
  assert.deepEqual([r.company_name, r.page, r.pages, r.items], ['HH Health System', 1, 2, 2]);
  assert.deepEqual(r.jobs.map((j) => j.job_id), ['icims:careers-hhsys:78785', 'icims:careers-hhsys:76841']);
  const [a, b] = r.jobs;
  assert.deepEqual([a.title, a.ats, a.company_board, a.locations, a.country_codes, a.employment_type, a.department, a.posted_at, a.description_text, a.workplace_type, a.remote],
    ['Coord Nurse Apprentice', 'icims', 'careers-hhsys', ['Huntsville, AL'], ['US'], 'full_time', null, null, null, 'unknown', null]);
  assert.equal(a.job_url, 'https://careers-hhsys.icims.com/jobs/78785/coord-nurse-apprentice/job', 'the address without in_iframe');
  assert.equal(a.apply_url, a.job_url);
  assert.ok(a.description_snippet.startsWith('Job Summary The Nurse Apprentice Coordinator works as a liaison'), 'the list teaser');
  assert.equal(b.job_url, 'https://careers-hhsys.icims.com/jobs/76841/student-nurse%2c-marshall-medical-centers-south%2c-ob-gyn%2c-full-time%2c-days/job');
  assert.deepEqual(parseBoard(HH, G.hhsys.pages[1]).jobs.map((j) => [j.job_id.split(':')[2], j.locations[0], j.employment_type]),
    [['78630', 'Owens Cross Roads, AL', 'other'], ['78220', 'Huntsville, AL', 'full_time']]);
  // "Ontario, CA" is Ontario in California: the portal names the country, nothing is guessed from the place name.
  const hc = parseBoard(HC, G.hcisystems.pages[0]);
  assert.deepEqual([hc.company_name, hc.pages, ids(hc.jobs)], ['HCI', 1, ['3273', '3157', '3081']]);
  assert.deepEqual([hc.jobs[0].locations, hc.jobs[0].country_codes, hc.jobs[0].employment_type], [['Ontario, CA'], ['US'], null]);
  assert.equal(hc.jobs[1].description_snippet, 'We are seeking a skilled Fire Alarm Service Technicians to join our team. In this role you will need to be familiar with servicing, troubleshooting, and repairing Fire Alarm systems.');
  // Portals choose their own columns.
  const col = (tok) => parseBoard({ ats: 'icims', token: tok }, G.other_columns[tok]);
  const [ca] = col('careers-hcc-hqn').jobs;
  assert.deepEqual([col('careers-hcc-hqn').company_name, ca.locations, ca.country_codes, ca.posted_at], ['HarperCollins Publishers', ['Toronto, ON'], ['CA'], null]);
  const [hr] = col('careers-hrchitect').jobs;
  assert.deepEqual([hr.department, hr.employment_type, hr.workplace_type, hr.remote, hr.locations, hr.description_snippet], ['WorkForce Software', 'full_time', 'remote', true, [], null]);
  const [uk] = col('careers-haart').jobs;
  assert.deepEqual([col('careers-haart').company_name, col('careers-haart').page, uk.locations, uk.country_codes, uk.employment_type, uk.description_snippet],
    ['Spicerhaart', 3, ['Crystal Palace'], ['GB'], 'full_time', null]);
  assert.equal(icimsNameFromPage('<title>Careers | Job Listings at Acme &amp; Sons</title>'), 'Acme & Sons');
  assert.equal(icimsNameFromPage('<title>Welcome</title>'), null);
});

test('list page: no job, not a portal page, markup we do not understand, links that are not this portal\'s jobs', () => {
  const none = parseBoard(HH, G.empty_page);
  assert.deepEqual([none.jobs, none.pages, none.company_name], [[], null, 'Healthcare Services Group, Inc.']);
  for (const bad of [G.gone_page, '<html><body>Access denied</body></html>', '{"jobs":[]}', '', null, { jobs: [] }]) {
    assert.throws(() => parseBoard(HH, bad), (e) => e.failureClass === 'schema_change');
  }
  // The heading counts pages, but the cards are no longer what we read: a schema change, not an empty portal.
  assert.throws(() => parseBoard(HH, G.hhsys.pages[0].replaceAll('iCIMS_JobCardItem', 'iCIMS_Card')), (e) => e.failureClass === 'schema_change');
  const page = G.hhsys.pages[0]
    .replace('https://careers-hhsys.icims.com/jobs/78785/coord-nurse-apprentice/job?in_iframe=1', 'https://careers-other.icims.com/jobs/78785/coord-nurse-apprentice/job?in_iframe=1');
  assert.deepEqual(icimsListEntries(HH, page).entries.map((e) => e.id), ['76841'], 'a link to another host is not this portal\'s job');
  const login = G.hhsys.pages[0].replace('/jobs/78785/coord-nurse-apprentice/job?in_iframe=1', '/jobs/78785/coord-nurse-apprentice/login');
  assert.deepEqual(icimsListEntries(HH, login).entries.map((e) => e.id), ['76841'], 'only /jobs/<number>/<slug>/job');
});

test('places: country-state-place, several joined by " | ", remote, other text kept', () => {
  assert.deepEqual(icimsPlaces('US-PA-Lancaster | US-PA-Ephrata | US-PA-Quarryville'), { locations: ['Lancaster, PA', 'Ephrata, PA', 'Quarryville, PA'], hints: ['US', 'US', 'US'] });
  assert.deepEqual(icimsPlaces('US-VA-Manassas | US-DC-Washington, DC'), { locations: ['Manassas, VA', 'Washington, DC'], hints: ['US', 'US'] });
  assert.deepEqual(icimsPlaces('IN-Pune'), { locations: ['Pune'], hints: ['IN'] });
  assert.deepEqual(icimsPlaces('US-Remote'), { locations: ['Remote'], hints: ['US'] });
  assert.deepEqual(icimsPlaces('US-FL-POMPANO BEACH'), { locations: ['POMPANO BEACH, FL'], hints: ['US'] });
  assert.deepEqual(icimsPlaces('Kona Yard'), { locations: ['Kona Yard'], hints: [] });
  assert.deepEqual(icimsPlaces('XX-Nowhere'), { locations: ['XX-Nowhere'], hints: [] }, 'not a country code: kept as written');
  assert.deepEqual(icimsPlaces(null), { locations: [], hints: [] });
});

test('job page: JobPosting data -> description, date, type; "UNAVAILABLE" is no value; pay without a period is not pay', () => {
  const d = parseJobPage('icims', G.hcisystems.job_pages['3157']);
  assert.deepEqual([d.title, d.posted_at, d.valid_through, d.employment_type, d.locations, d.country_hints, d.company_name, d.workplace_type],
    ['Fire Alarm Service Technician', '2026-11-23T05:00:00.000Z', '2027-11-23T05:00:00.000Z', 'FULL TIME', ['Ontario, CA'], ['US'], 'HCI Systems', null]);
  assert.deepEqual([d.salary_min, d.salary_max, d.salary_currency, d.salary_period], [null, null, null, null], 'baseSalary 32-40 USD names no period (hour? year?)');
  assert.ok(d.description_text.startsWith('Overview\n\nWe are seeking a skilled Fire Alarm Service Technicians to join our team.'));
  const remote = parseJobPage('icims', G.remote_job_page);
  assert.deepEqual([remote.locations, remote.country_hints, remote.workplace_type, remote.company_name], [['Sao Paulo'], ['BR'], 'remote', 'Hyland']);
  assert.ok(!JSON.stringify(remote).includes('UNAVAILABLE'));
  assert.equal(parseJobPage('icims', G.remote_job_page.replace('"name": "Hyland"', '"name": "UNAVAILABLE"')).company_name, null);
  // A portal without posting dates answers "now minus two years" (and validThrough "now plus one year"): no date.
  const hh = parseJobPage('icims', G.hhsys.job_pages['76841']);
  assert.match(G.hhsys.job_pages['76841'], /"datePosted": "2024-12-03T01:24:40\.441Z"/);
  assert.deepEqual([hh.posted_at, hh.valid_through, hh.employment_type, hh.locations], [null, '2027-12-03T01:24:40.441Z', 'OTHER', ['Boaz, AL']]);
  assert.equal(icimsFillerDate('2024-12-03T01:24:40.441Z', '2027-12-03T01:24:40.441Z'), true);
  assert.equal(icimsFillerDate('2023-12-08T05:00:00.000Z', '2026-12-08T05:00:00.000Z'), false, 'a date at a whole minute is a posting date');
  assert.equal(icimsFillerDate('2026-11-23T05:00:00.000Z', '2027-11-23T05:00:00.000Z'), false);
  assert.equal(icimsFillerDate(null, '2027-12-03T01:24:40.441Z'), false);
  assert.equal(parseJobPage('icims', G.empty_page), null);
  assert.equal(parseJobPage('icims', '<div id="job-description">text</div>'), null, 'the JazzHR fallback is JazzHR markup only');
});

test('no personal data: contact fields of a JobPosting are never copied; contacts in the text are redacted', () => {
  const ld = JSON.parse(G.hcisystems.job_pages['3157'].match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  ld.applicationContact = { '@type': 'ContactPoint', name: 'Zyxwina Testperson', email: 'zyxwina.testperson@example.com', telephone: '+1 555 010 0199' };
  ld.hiringOrganization.contactPoint = { '@type': 'ContactPoint', name: 'Quortlan Madeupname', email: 'quortlan@example.com' };
  ld.author = { '@type': 'Person', name: 'Quortlan Madeupname' };
  ld.description += '<p>Recruiter: Zyxwina Testperson. Questions: zyxwina.testperson@example.com or (555) 010-0199.</p>';
  const html = G.hcisystems.job_pages['3157'].replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, `<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
  const d = parseJobPage('icims', html);
  const merged = mergeJobDetail(parseBoard(HC, G.hcisystems.pages[0]).jobs[1], d);
  for (const out of [d, merged, compactDetail(d, true)]) {
    assert.doesNotMatch(JSON.stringify(out), /zyxwina|testperson|quortlan|madeupname|example\.com|010[- ]0199/i);
  }
  assert.match(d.description_text, /\[email redacted\]/);
  assert.deepEqual(Object.keys(d).sort(), ['company_name', 'country_hints', 'description_text', 'employment_type', 'locations', 'posted_at', 'salary_currency',
    'salary_max', 'salary_min', 'salary_period', 'title', 'valid_through', 'workplace_type']);
});

test('merge: the job page fills date, text and type; the list keeps its places, and their country is not guessed again', () => {
  const [, tech] = parseBoard(HC, G.hcisystems.pages[0]).jobs;
  const m = mergeJobDetail(tech, parseJobPage('icims', G.hcisystems.job_pages['3157']));
  assert.deepEqual([m.posted_at, m.employment_type, m.locations, m.country_codes, m.salary_min], ['2026-11-23T05:00:00.000Z', 'full_time', ['Ontario, CA'], ['US'], null]);
  assert.ok(m.description_text.startsWith('Overview') && m.description_snippet.startsWith('Overview We are seeking'));
  const c = compactDetail(parseJobPage('icims', G.hcisystems.job_pages['3157']), true, 80);
  assert.equal(c.description_text.length, 80);
  assert.ok(!('title' in c) && !('company_name' in c) && !('valid_through' in c));
  assert.equal(mergeJobDetail(tech, c).posted_at, '2026-11-23T05:00:00.000Z', 'the cached form gives the same date');
});

test('fetch: robots.txt first, then every list page, then job pages; a closed job (410) is dropped; nothing follows a redirect', async () => {
  const n = net();
  const r = await fetchBoard(HH, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  assert.deepEqual(n.calls.slice(0, 3), [ROBOTS(HH), icimsListUrl(HH, 0), icimsListUrl(HH, 1)]);
  assert.deepEqual(n.calls.slice(3), ['78785/coord-nurse-apprentice', '76841/student-nurse%2c-marshall-medical-centers-south%2c-ob-gyn%2c-full-time%2c-days',
    '78630/cln-clinic-assistant---prn---first-shift', '78220/biomed-tech-ii'].map((p) => `https://careers-hhsys.icims.com/jobs/${p}/job?in_iframe=1`));
  assert.deepEqual([ids(r.jobs), r.closed, r.details.size, r.requests, r.list_pages, r.truncated, r.robots_dropped], [['76841'], 3, 1, 6, 2, false, 0]);
  const [job] = r.jobs;
  assert.deepEqual([job.company_name, job.source_url, job.fetched_at, job.posted_at, job.employment_type],
    ['HH Health System', apiUrlFor(HH), new Date(NOW).toISOString(), null, 'full_time']);
  assert.ok(job.description_text.startsWith('Overview\n\nThe Nurse Tech works under the direction of the RN/LPN.'));
  for (const o of n.opts) assert.equal(o.noRedirect, o.url.endsWith('/robots.txt') ? undefined : true, o.url);
  // A redirect (to a sign-in page, say) is an error for that request, never a second request.
  const moved = net({ [icimsListUrl(HC, 0)]: () => ({ status: 302 }) });
  await assert.rejects(fetchBoard(HC, { fetchText: moved.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.status === 302);
  assert.deepEqual(moved.calls, [ROBOTS(HC), icimsListUrl(HC, 0)]);
});

test('fetch: list only (build pass 1); known details need no request; job cap and deadline cut the paging', async () => {
  const n = net();
  const known = new Map([['icims:careers-hcisystems:3273', { posted_at: '2026-12-01T00:00:00.000Z', description_text: 'Cached text.' }]]);
  const r = await fetchBoard(HC, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map(), maxDetails: 0, knownDetails: known });
  assert.deepEqual(n.calls, [ROBOTS(HC), icimsListUrl(HC, 0)], 'one page says "Page 1 of 1": no second request');
  assert.deepEqual([ids(r.jobs), r.jobs[0].description_text, r.jobs[1].description_text, r.requests, r.truncated, r.total], [['3273', '3157', '3081'], 'Cached text.', null, 1, false, 3]);
  const cap = net();
  const c = await fetchBoard(HH, { fetchText: cap.fetchText, now: () => new Date(NOW), robotsCache: new Map(), maxDetails: 0, maxJobs: 2 });
  assert.deepEqual([cap.calls.length, ids(c.jobs), c.truncated, c.total], [2, ['78785', '76841'], true, 4]);
  const late = net();
  const l = await fetchBoard(HH, { fetchText: late.fetchText, now: () => new Date(NOW), robotsCache: new Map(), maxDetails: 0, deadline: { hasTimeFor: () => false } });
  assert.deepEqual([late.calls.length, l.jobs.length, l.truncated], [2, 2, true]);
  // A heading that promises more pages than there are: the first page that adds no job ends the paging.
  const loop = net({ [icimsListUrl(HH, 1)]: () => G.hhsys.pages[0] });
  const lp = await fetchBoard(HH, { fetchText: loop.fetchText, now: () => new Date(NOW), robotsCache: new Map(), maxDetails: 0 });
  assert.deepEqual([loop.calls.length, lp.jobs.length, lp.truncated], [3, 2, false]);
  assert.ok(ICIMS.maxJobsPerBoard >= 1000);
});

test('robots (R1): a disallowing or unreadable robots.txt means no request; a job whose slug is disallowed is never read or kept', async () => {
  for (const bad of [plain('User-agent: *\nDisallow: /'), plain('User-agent: *\nDisallow: /jobs/search'), { status: 200, text: '<html>app</html>', contentType: 'text/html' },
    { status: 403 }, { status: 503 }]) {
    const n = net({ [ROBOTS(HH)]: () => bad });
    await assert.rejects(fetchBoard(HH, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.robots === true && e.failureClass === 'blocked');
    assert.deepEqual(n.calls.filter((u) => !u.endsWith('/robots.txt')), []);
  }
  // The real rules: Disallow /jobs/*referral, /jobs/*login, /jobs/*candidate.
  const page = G.hcisystems.pages[0].replace('/jobs/3157/fire-alarm-service-technician/job', '/jobs/3157/referral-coordinator/job')
    .replace('/jobs/3081/teledata-structured-cabling-technician/job', '/jobs/3081/candidate-experience-lead/job');
  const n = net({ [icimsListUrl(HC, 0)]: () => page });
  const r = await fetchBoard(HC, { fetchText: n.fetchText, now: () => new Date(NOW), robotsCache: new Map() });
  assert.equal(r.robots_dropped, 2);
  assert.ok(!n.calls.some((u) => /referral|candidate/.test(u)), 'never requested');
  assert.ok(!r.jobs.some((j) => /3157|3081/.test(j.job_id)));
  // A removed portal: robots.txt 404 (no restrictions), then its list answers 404 as well.
  const gone = net({ [ROBOTS(HH)]: () => ({ status: 404 }), [icimsListUrl(HH, 0)]: () => ({ status: 404 }) });
  await assert.rejects(fetchBoard(HH, { fetchText: gone.fetchText, now: () => new Date(NOW), robotsCache: new Map() }), (e) => e.status === 404 && !e.robots);
});

test('refusals: HTTP 403 / 429 on a job page ends that board\'s page reads; a challenge page is not remembered as "no data"', async () => {
  const jobs = parseBoard(HC, G.hcisystems.pages[0]).jobs;
  const page = (id) => jobPageUrlFor(jobs.find((j) => j.job_id.endsWith(id)));
  for (const status of [403, 429]) {
    const n = net({ [page('3273')]: () => ({ status }) });
    const r = await readJobPages(HC, jobs, { fetchText: n.fetchText, robotsCache: new Map(), maxDetails: 15 });
    assert.deepEqual(n.calls, [ROBOTS(HC), page('3273')], 'no further page after the refusal');
    assert.deepEqual([r.refused, r.details.size, r.details_failed, r.jobs.length, r.no_data], [status, 0, 1, 3, []]);
  }
  const challenge = net({ [page('3273')]: () => '<html><body>Checking your browser before accessing the site.</body></html>' });
  const c = await readJobPages(HC, jobs, { fetchText: challenge.fetchText, robotsCache: new Map(), maxDetails: 15 });
  assert.deepEqual([c.no_data, c.details_failed, c.details.size, c.refused], [[], 1, 2, null], 'not cached: read again another night');
  const bare = net({ [page('3273')]: () => G.empty_page });
  assert.deepEqual((await readJobPages(HC, jobs, { fetchText: bare.fetchText, robotsCache: new Map(), maxDetails: 15 })).no_data, ['icims:careers-hcisystems:3273'],
    'a portal page without JobPosting data is remembered');
  const none = net();
  const all = new Map(jobs.map((j) => [j.job_id, { posted_at: '2026-12-01T00:00:00.000Z' }]));
  await readJobPages(HC, jobs, { fetchText: none.fetchText, robotsCache: new Map(), knownDetails: all, maxDetails: 15 });
  assert.deepEqual(none.calls, [], 'every page known: no request at all');
});

async function live(input, extra = {}) {
  const n = net(extra);
  const out = sink();
  const summary = await runFeed(normalizeInput(input), { ...out, fetchJson: n.fetchJson, fetchText: n.fetchText, now: () => NOW, hostGaps: {}, robotsCache: new Map() });
  return { summary, rows: out.rows, charges: out.charges, calls: n.calls };
}

test('live mode: an iCIMS portal -> schema-valid rows with descriptions, one charge each, closed jobs free', async () => {
  const r = await live({ companyUrls: ['https://careers-hcisystems.icims.com/jobs/search?ss=1'] });
  assert.equal(r.summary.boards_ok, 1);
  assert.deepEqual(r.rows.map((x) => x.job_id).sort(), ['icims:careers-hcisystems:3081', 'icims:careers-hcisystems:3157'], '3273 has no page here: closed (410)');
  assert.equal(r.charges, 2);
  for (const x of r.rows) assertMatchesSchema(x);
  assert.ok(r.rows.every((x) => x.ats === 'icims' && x.description_status === 'included' && x.company_name === 'HCI' && x.source_url === apiUrlFor(HC)));
  assert.deepEqual(r.rows.find((x) => x.job_id.endsWith('3081')).posted_at, '2026-11-18T05:00:00.000Z');
  assert.equal(r.calls[0], ROBOTS(HC));
});

test('index + search mode: list records in the index; delivery reads each job page, skips a closed one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icims-index-'));
  try {
    const builtAt = new Date(NOW - 3600000);
    const n = net();
    const writer = await new IndexWriter(dir, { builtAt }).open();
    const b = await fetchBoard(HC, { fetchText: n.fetchText, now: () => builtAt, robotsCache: new Map(), skipName: true, maxDetails: 0 });
    await writer.addBoard(HC, b.company_name, b.jobs);
    const manifest = await writer.finish();
    assert.equal(manifest.ats_counts.icims, 3);
    const out = sink();
    const s = net();
    const summary = await runFeed(normalizeInput({ ats: ['icims'] }), {
      ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: s.fetchJson, fetchText: s.fetchText, streamShardLines,
    });
    assert.equal(summary.mode, 'search');
    assert.deepEqual(out.rows.map((x) => x.job_id).sort(), ['icims:careers-hcisystems:3081', 'icims:careers-hcisystems:3157']);
    assert.deepEqual([summary.skipped_closed, out.charges, summary.description_boards_fetched], [1, 2, 0]);
    for (const x of out.rows) assertMatchesSchema(x);
    assert.ok(out.rows.every((x) => x.description_text && x.posted_at));
    assert.ok(!s.calls.some((u) => u.includes('/jobs/search')), 'descriptions come from job pages, not a re-read of the list');
    assert.equal(s.calls[0], ROBOTS(HC), 'robots.txt before the first job page');
    // Without descriptions nothing is read at all.
    const quiet = net();
    const out2 = sink();
    await runFeed(normalizeInput({ ats: ['icims'], includeDescription: false }), {
      ...out2, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: quiet.fetchJson, fetchText: quiet.fetchText, streamShardLines,
    });
    assert.deepEqual([out2.rows.length, quiet.calls], [3, []]);
    for (const x of out2.rows) assertMatchesSchema(x);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an index without iCIMS jobs: a search limited to iCIMS reads no portal (no built-in boards)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icims-none-'));
  try {
    const writer = await new IndexWriter(dir, { builtAt: new Date(NOW - 3600000) }).open();
    await writer.finish();
    const n = net();
    const out = sink();
    const summary = await runFeed(normalizeInput({ ats: ['icims'] }), {
      ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, robotsCache: new Map(), fetchJson: n.fetchJson, fetchText: n.fetchText, streamShardLines,
    });
    assert.deepEqual([out.rows.length, summary.used_fallback, n.calls], [0, false, []]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every jobs Actor accepts iCIMS rows (dataset schema enums)', () => {
  const rows = [...parseBoard(HH, G.hhsys.pages[0]).jobs, ...parseBoard(HC, G.hcisystems.pages[0]).jobs]
    .map((j) => toOutput({ ...j, source_url: apiUrlFor({ ats: j.ats, token: j.company_board }), fetched_at: new Date(NOW).toISOString(), match_score: null, matched_in: null }, true));
  let seen = 0;
  for (const slug of ['ats-jobs-feed', 'ats-jobs-scraper', 'remote-jobs-feed', 'companies-hiring', 'companies-by-technology', 'company-jobs-scraper', 'expired-jobs-checker',
    'jobs-bulk-feed', 'greenhouse-jobs-api', 'lever-jobs-api', 'ashby-jobs-api', 'workday-jobs-api']) {
    const f = new URL(`../../${slug}/.actor/actor.json`, import.meta.url);
    if (!existsSync(f)) continue;
    seen += 1;
    assert.ok(JSON.parse(readFileSync(f, 'utf8')).storages.dataset.fields.properties.ats.enum.includes('icims'), `${slug}: dataset ats enum lacks icims`);
  }
  assert.ok(seen >= 1);
  for (const x of rows) assertMatchesSchema(x);
});
