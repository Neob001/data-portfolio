// Oracle Recruiting Cloud career sites (owner APPROVE 2026-12-16): board refs, allow-listed requests, list and detail
// parsing, PERSONAL DATA (contact and hiring manager fields never asked for, never copied), robots.txt rule R1, site
// aliases, closed jobs, index round trip. Fixture: golden/oracle_sites.json (real answers, trimmed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseBoardRef, apiUrlFor, boardUrlFor, boardKey, oracleListUrl, oracleDetailUrl, oracleParts, parseBoard, parseOracleDetail,
  mergeOraclePod, atsOfUrl, ORACLE_LIST_FIELDS, ORACLE_DETAIL_FIELDS,
} from '../src/core/transform.js';
import { fetchBoard, runFeed, oracleCompanyName, oracleSiteFromPage, EXTRA_FALLBACK_BOARDS, ORACLE } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { IndexWriter } from '../src/core/index_writer.js';
import { load, sink, assertMatchesSchema } from './helpers.mjs';

const FX = load('oracle_sites.json');
const [MAIN, OTHER] = FX.sites;
const BOARD = { ats: 'oracle', token: MAIN.token };
const NOW = Date.parse('2026-12-16T12:00:00Z');
const jobsOf = (site) => site.list.items[0].requisitionList;
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status, failureClass: status === 403 ? 'blocked' : 'http_error' });

/** Fake Oracle pod(s). `list(url, offset, limit)` / `detail(id)` override the golden answers; records every URL. */
function fakeOracle({ sites = FX.sites, robots = 404, list = null, detail = null, page = null } = {}) {
  const calls = [];
  const siteOf = (url) => sites.find((s) => new URL(url).hostname === oracleParts(s.token).host);
  const fetchText = async (url, opts = {}) => {
    calls.push(url);
    if (url.endsWith('/robots.txt')) {
      if (typeof robots === 'number') throw httpError(robots);
      return opts.meta ? robots : robots.text;
    }
    return page ? page(url) : siteOf(url).site_page_head;
  };
  const fetchJson = async (url) => {
    calls.push(url);
    const u = decodeURIComponent(url);
    if (u.includes('/recruitingCEJobRequisitionDetails')) {
      const id = u.match(/Id="?([A-Za-z0-9_-]+)"?/)[1];
      return structuredClone(detail ? detail(id) : siteOf(url).details[id] ?? { items: [] });
    }
    const [, limit, offset] = u.match(/limit=(\d+),offset=(\d+)/).map(Number);
    if (list) return structuredClone(list(u, offset, limit));
    const s = siteOf(url).list.items[0];
    return structuredClone({ items: [{ TotalJobsCount: s.TotalJobsCount, requisitionList: s.requisitionList.slice(offset, offset + limit) }] });
  };
  return { calls, fetchText, fetchJson };
}
const read = (net, board = BOARD, extra = {}) => fetchBoard(board, { fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => new Date(NOW), robotsCache: new Map(), ...extra });

async function live(input, net, deps = {}) {
  const out = sink();
  const summary = await runFeed(normalizeInput(input, { now: NOW }), {
    fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, pushData: out.pushData, charge: out.charge, pace: async () => {},
    robotsCache: new Map(), ...deps,
  });
  return { rows: out.rows, charges: out.charges, summary, calls: net.calls };
}

test('board refs: any page of a career site -> "<pod host>/<site>"; other Oracle Cloud hosts are no board', () => {
  const want = { ats: 'oracle', token: 'eglz.fa.us2/CX_1' };
  for (const ref of [
    'https://eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1',
    'https://eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/sites/CX_1/requisitions?keyword=nurse',
    'https://EGLZ.fa.us2.oraclecloud.com:443/hcmUI/CandidateExperience/pt-BR/sites/cx_1/job/15058/?utm_medium=jobshare',
    'eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/', 'oracle:eglz.fa.us2/CX_1', 'eglz.fa.us2/CX_1',
  ]) assert.deepEqual(parseBoardRef(ref), want, ref);
  // Pods without a region in the host name (JPMorgan Chase), pods with a customer name, named sites.
  assert.deepEqual(parseBoardRef('https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/210001'), { ats: 'oracle', token: 'jpmc.fa/CX_1001' });
  assert.deepEqual(parseBoardRef('jpmc.fa/CX_1001'), { ats: 'oracle', token: 'jpmc.fa/CX_1001' });
  assert.deepEqual(parseBoardRef('https://fa-etvl-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Careers'), { ats: 'oracle', token: 'fa-etvl-saasfaprod1.fa.ocs/Careers' });
  for (const bad of ['https://eglz.fa.us2.oraclecloud.com/', 'https://eglz.fa.us2.oraclecloud.com/hcmUI/faces/FuseWelcome', 'https://www.oraclecloud.com/x',
    'https://objectstorage.us-ashburn-1.oraclecloud.com/n/a/b/c/o/d.pdf', 'oracle:eglz', 'https://acme.taleo.net/careersection/2/jobsearch.ftl']) assert.equal(parseBoardRef(bad), null, bad);
  assert.equal(atsOfUrl(oracleListUrl(BOARD)), 'oracle');
  assert.equal(boardKey({ ats: 'oracle', token: 'jpmc.fa/CX_1001' }), 'oracle:jpmc.fa/cx_1001');
  assert.equal(boardUrlFor(BOARD), 'https://eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX');
});

test('golden list: flat rows in the shared schema; short text as snippet, no description', async () => {
  const r = await read(fakeOracle());
  assert.equal(r.company_name, 'Cottage Health');
  assert.equal(r.jobs.length, 3);
  const j = r.jobs.find((x) => x.job_id === 'oracle:eglz.fa.us2/cx:15058');
  assert.equal(j.title, 'Clinic Care Coordinator, Pediatric Multispecialty Clinic');
  assert.equal(j.workplace_type, 'onsite');
  assert.equal(j.posted_at.slice(0, 10), '2026-12-15');
  assert.deepEqual([j.locations, j.country_codes], [['Santa Barbara, CA, United States'], ['US']]);
  assert.equal(j.job_url, 'https://eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/15058');
  assert.equal(j.apply_url, j.job_url);
  assert.equal(j.description_text, null);
  assert.match(j.description_snippet, /^Pediatric Multispecialty Clinic, Full-Time/);
  assert.equal(r.jobs.find((x) => x.job_id.endsWith(':14925')).workplace_type, 'hybrid');
  const o = (await read(fakeOracle(), { ats: 'oracle', token: OTHER.token })).jobs[0];
  assert.equal(o.locations.length, 6, 'primary + secondary locations');
  assert.deepEqual(o.country_codes, ['US']);
  assert.throws(() => parseBoard(BOARD, { items: [{}] }), (e) => e.failureClass === 'schema_change');
});

// ------------------------------------------------------------------ personal data (Tier C, absolute)
// Made-up people. Oracle answers name a recruiter contact and the hiring manager when a client asks for all fields.
const PERSON = { ExternalContactName: 'Zyxwina Testperson', ExternalContactEmail: 'zyxwina.testperson@example.com', HiringManager: 'Quortlan Madeupname',
  ExternalContactPhone: '+1 202 555 0147', HiringManagerId: 'HM-99887766', Recruiter: 'Vexley Inventedrecruiter' };
const LEAK = /zyxwina|testperson|quortlan|madeupname|vexley|inventedrecruiter|99887766|555.?0147|ExternalContact|HiringManager/i;

test('personal data: requests name an explicit list of allowed fields, none of them a person', () => {
  for (const f of [...ORACLE_LIST_FIELDS, ...ORACLE_DETAIL_FIELDS]) assert.doesNotMatch(f, /contact|manager|recruiter|email|phone|person/i, f);
  for (const url of [oracleListUrl(BOARD), oracleDetailUrl(BOARD, `${boardUrlFor(BOARD)}/job/15058`)]) {
    assert.match(url, /[?&]fields=/, 'never an unrestricted request');
    assert.doesNotMatch(url, /Contact|HiringManager|expand=all|requisitionFlexFields/i);
  }
});

test('personal data: made-up contact and hiring manager values never reach the rows, the index files or the emitted boards', async () => {
  // Worst case: the pod ignores `fields` and sends everything, and an employer types a contact into the job text.
  const poison = (o) => ({ ...o, ...PERSON });
  const net = fakeOracle({
    sites: [{
      ...MAIN,
      list: { items: [{ ...PERSON, TotalJobsCount: 3, requisitionList: jobsOf(MAIN).map((j) => ({ ...poison(j), ShortDescriptionStr: `${j.ShortDescriptionStr || 'Join us.'} Write to ${PERSON.ExternalContactEmail} or call ${PERSON.ExternalContactPhone}.`,
        secondaryLocations: [poison({ Name: 'Goleta, CA, United States', CountryCode: 'US' })] })) }] },
      details: Object.fromEntries(Object.entries(MAIN.details).map(([id, d]) => [id, { items: [{ ...poison(d.items[0]),
        ExternalDescriptionStr: `${d.items[0].ExternalDescriptionStr}<p>Questions? Email ${PERSON.ExternalContactEmail} or call ${PERSON.ExternalContactPhone}</p>` }] }])),
    }],
  });
  // 1. Nightly read: what fetchBoard returns is what the builder writes to the index and to --emit-boards.
  const board = await read(net);
  assert.equal(board.jobs.length, 3);
  assert.doesNotMatch(JSON.stringify(board), LEAK);
  // 2. Every file of an index built from it.
  const dir = await mkdtemp(join(tmpdir(), 'ora-pii-'));
  try {
    const w = await new IndexWriter(dir, { builtAt: new Date(NOW) }).open();
    await w.addBoard(board.board, board.company_name, board.jobs);
    await w.finish();
    let files = 0;
    for (const f of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const raw = await readFile(join(f.parentPath ?? f.path, f.name));
      const text = (f.name.endsWith('.br') ? brotliDecompressSync(raw) : f.name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
      assert.doesNotMatch(text, LEAK, f.name);
      files += 1;
    }
    assert.ok(files >= 3, `${files} index files read`);
    // 3. Rows delivered from the index, with live descriptions; and 4. a pasted career-site URL.
    for (const [input, deps] of [[{ ats: ['oracle'] }, { indexBaseUrl: pathToFileURL(dir).href }], [{ companyUrls: [boardUrlFor(BOARD)] }, {}]]) {
      const r = await live(input, net, deps);
      assert.equal(r.rows.length, 3);
      assert.ok(r.rows.every((x) => x.description_status === 'included' && x.description_text.length > 100));
      assert.doesNotMatch(JSON.stringify(r.rows), LEAK);
      assert.doesNotMatch(JSON.stringify(r.summary), LEAK);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.ok(net.calls.length > 8 && net.calls.every((u) => !/ExternalContact|HiringManager/i.test(u)), 'no request names the fields');
});

// ------------------------------------------------------------------ access rules and site identity
test('robots.txt rule R1: 404 = no rules; 401/403/429/5xx, HTML or a disallow = the pod is not read', async () => {
  const text = (t, contentType = 'text/plain') => ({ status: 200, text: t, contentType });
  for (const robots of [401, 403, 429, 503, text('<!DOCTYPE html><html></html>', 'text/html'), text('User-agent: *\nDisallow: /'), text('User-agent: *\nDisallow: /hcmRestApi/')]) {
    const net = fakeOracle({ robots });
    await assert.rejects(read(net), (e) => e.robots === true && e.failureClass === 'blocked', JSON.stringify(robots));
    assert.deepEqual(net.calls.filter((u) => !u.endsWith('/robots.txt')), [], 'nothing but robots.txt was requested');
  }
  for (const robots of [404, text('User-agent: *\nDisallow: /fscmUI/')]) assert.equal((await read(fakeOracle({ robots }))).jobs.length, 3);
});

test('the site number comes from the site page: aliases, unknown sites, internal sites', async () => {
  assert.deepEqual(oracleSiteFromPage(MAIN.site_page_head), { site: 'CX', name: 'Cottage Health', internal: false });
  // A named alias resolves to the number of its page; an unknown site (no number on the page) must not be read, because
  // the list endpoint would answer with the jobs of the pod's default site.
  const net = fakeOracle();
  const r = await read(net, { ats: 'oracle', token: 'eglz.fa.us2/cottage-careers' });
  assert.equal(r.board.token, 'eglz.fa.us2/CX');
  assert.ok(net.calls.some((u) => u.includes('siteNumber=CX,')));
  for (const html of ['<html><title>Oracle</title><base href="/x" data-sitenumber=""/></html>', MAIN.site_page_head.replace('content="Cottage Health"', 'content="Cottage Health Internal Career Site"')]) {
    const n = fakeOracle({ page: () => html });
    await assert.rejects(read(n), (e) => e.status === 404);
    assert.ok(!n.calls.some((u) => u.includes('recruitingCEJobRequisitions')));
  }
});

test('company name from the site name', () => {
  for (const [site, name] of Object.entries({ 'Cottage Health': 'Cottage Health', 'Infoblox Careers': 'Infoblox', 'Careers at Heathrow': 'Heathrow',
    'VMIA External Career Site': 'VMIA', 'Molina Talent Acquisition': 'Molina', 'Johnson &amp; Wales': 'Johnson & Wales',
    'Howden Career Site 1': 'Howden', 'Careers | BXP': 'BXP', 'Candidate Experience Site - Campus': null, Students: null,
    'Silver Fern Farms External Careers Site - 2022': 'Silver Fern Farms', 'Ria ORC': 'Ria', 'External Career Site': null, Careers: null, CX_1: null, '': null })) {
    assert.equal(oracleCompanyName(site), name, site);
  }
});

test('paging: pages of 200 until the total; per-site cap; a failed later page keeps what was read', async () => {
  const big = (total) => (u, offset, limit) => ({ items: [{ TotalJobsCount: total, requisitionList: Array.from({ length: Math.max(0, Math.min(limit, 200, total - offset)) }, (_, i) => ({ ...jobsOf(MAIN)[0], Id: String(offset + i + 1) })) }] });
  const lists = (net) => net.calls.filter((u) => u.includes('recruitingCEJobRequisitions')).length;
  const a = fakeOracle({ list: big(450) });
  const ra = await read(a);
  assert.deepEqual([ra.jobs.length, ra.truncated, lists(a)], [450, false, 3]);
  const b = fakeOracle({ list: big(5000) });
  const rb = await read(b, BOARD, { workday: undefined });
  assert.deepEqual([rb.jobs.length, rb.truncated, rb.total], [ORACLE.maxJobsPerBoard, true, 5000]);
  const c = fakeOracle({ list: (u, o, l) => { if (o >= 200) throw httpError(500); return big(450)(u, o, l); } });
  const rc = await read(c);
  assert.deepEqual([rc.jobs.length, rc.truncated], [200, true]);
  const d = fakeOracle({ list: (u, o, l) => { if (o >= 200) throw httpError(429); return big(450)(u, o, l); } });
  await assert.rejects(read(d), (e) => e.status === 429, 'a rate limit is the caller\'s to back off from');
});

test('detail: texts joined and cleaned; a closed job (HTTP 200, no item) is skipped and not charged', async () => {
  const d = parseOracleDetail(BOARD, MAIN.details['14925']);
  assert.ok(d.description_text.length > 300 && !/<\w+/.test(d.description_text));
  assert.equal(parseOracleDetail(BOARD, { items: [] }), null);
  assert.throws(() => parseOracleDetail(BOARD, {}), (e) => e.failureClass === 'schema_change');
  const net = fakeOracle({ detail: (id) => (id === '14435' ? { items: [] } : MAIN.details[id]) });
  const r = await live({ companyUrls: [boardUrlFor(BOARD)] }, net);
  assert.deepEqual([r.rows.length, r.charges, r.summary.skipped_closed], [2, 2, 1]);
  for (const x of r.rows) assertMatchesSchema(x);
  const off = await live({ companyUrls: [boardUrlFor(BOARD)], includeDescription: false }, fakeOracle());
  assert.equal(off.rows.length, 3);
  assert.ok(!off.calls.some((u) => u.includes('RequisitionDetails')));
});

test('pacing: each request names its pod; a pod answering 429 slows the run down for good; the summary says where time went', async () => {
  const pacer = () => {
    const seen = [];
    const slowed = [];
    const pace = async (ats, host) => { seen.push([ats, host]); };
    pace.slowDown = (ats) => slowed.push(ats);
    return { pace, seen, slowed };
  };
  const pod = oracleParts(BOARD.token).host;
  const ok = pacer();
  const a = await live({ companyUrls: [boardUrlFor(BOARD)] }, fakeOracle(), { pacer: ok.pace });
  assert.ok(ok.seen.length >= 5 && ok.seen.every(([ats, host]) => ats === 'oracle' && host === pod), JSON.stringify(ok.seen.slice(0, 3)));
  assert.deepEqual(ok.slowed, []);
  const t = a.summary.fetch_timing.oracle;
  assert.equal(t.requests, ok.seen.length);
  assert.equal(t.failed, 0, 'the missing robots.txt (HTTP 404) is an answer, not a failure');
  assert.ok(t.wait_ms >= 0 && t.net_ms >= 0 && t.wall_ms >= 0 && !('slowed' in t));
  assert.ok(Array.isArray(a.summary.delivery_batches));

  const hit = pacer();
  const b = await live({ companyUrls: [boardUrlFor(BOARD)] }, fakeOracle({ detail: (id) => { if (id === '14435') throw httpError(429); return MAIN.details[id]; } }), { pacer: hit.pace });
  assert.deepEqual([...new Set(hit.slowed)], ['oracle']);
  assert.equal(b.summary.fetch_timing.oracle.slowed, true);
  assert.equal(b.summary.fetch_timing.oracle.failed, 1);
  assert.equal(b.rows.length, 3, 'the job is still delivered, without description');
  // HTTP 500 is no refusal.
  const down = pacer();
  await live({ companyUrls: [boardUrlFor(BOARD)] }, fakeOracle({ detail: (id) => { if (id === '14435') throw httpError(500); return MAIN.details[id]; } }), { pacer: down.pace });
  assert.deepEqual(down.slowed, []);
});

test('several sites of one pod: a requisition is kept once and the index remembers its other ids', async () => {
  const on = (site) => { const board = { ats: 'oracle', token: `eglz.fa.us2/${site}` }; return { board, name: `Site ${site}`, jobs: parseBoard(board, MAIN.list).jobs.map((j) => ({ ...j, company_name: `Site ${site}`, source_url: apiUrlFor(board), fetched_at: new Date(NOW).toISOString() })) }; };
  const merged = mergeOraclePod([on('CX_10'), on('CX_2'), on('CX')]);
  assert.deepEqual(merged.map((s) => [s.board.token, s.jobs.length]), [['eglz.fa.us2/CX', 3], ['eglz.fa.us2/CX_2', 0], ['eglz.fa.us2/CX_10', 0]]);
  assert.deepEqual(merged[0].jobs[0].duplicate_sources, ['oracle:eglz.fa.us2/cx_2:15058', 'oracle:eglz.fa.us2/cx_10:15058']);
  const dir = await mkdtemp(join(tmpdir(), 'ora-dup-'));
  try {
    const w = await new IndexWriter(dir, { builtAt: new Date(NOW) }).open();
    for (const s of merged) if (s.jobs.length) await w.addBoard(s.board, s.name, s.jobs);
    assert.equal((await w.finish()).ats_counts.oracle, 3);
    const r = await live({ ats: ['oracle'], includeDescription: false }, fakeOracle(), { indexBaseUrl: pathToFileURL(dir).href });
    assert.deepEqual(r.rows.find((x) => x.job_id.endsWith(':15058')).duplicate_sources.toSorted(), merged[0].jobs[0].duplicate_sources.toSorted());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('every jobs Actor accepts ats "oracle" rows: dataset schemas list the value (an unlisted value crashes a run)', () => {
  const actors = ['ats-jobs-feed', 'ashby-jobs-api', 'ats-jobs-scraper', 'companies-by-technology', 'companies-hiring', 'company-jobs-scraper', 'expired-jobs-checker',
    'greenhouse-jobs-api', 'jobs-bulk-feed', 'lever-jobs-api', 'remote-jobs-feed', 'workday-jobs-api'];
  for (const a of actors) {
    const p = JSON.parse(readFileSync(new URL(`../../${a}/.actor/actor.json`, import.meta.url), 'utf8')).storages.dataset.fields.properties;
    const enums = [];
    const walk = (o) => { if (o && typeof o === 'object') { if (Array.isArray(o.enum) && o.enum.includes('pinpoint')) enums.push(o.enum); Object.values(o).forEach(walk); } };
    walk(p);
    assert.ok(enums.length >= 1, a);
    for (const e of enums) assert.ok(e.includes('oracle'), a);
  }
  assert.equal(EXTRA_FALLBACK_BOARDS.oracle.length, 3);
});
