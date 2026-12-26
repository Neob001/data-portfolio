// iCIMS in the nightly build: switched off unless --icims is passed (no request to any iCIMS host, no row in the
// index); with it, robots.txt per portal first, the paged list, then job pages once (kept between nights), no redirect
// followed, no personal field kept, and a platform that refuses us is left alone for the night. All requests are
// answered by fake_icims.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostedLines, saveHostedLines, planHosted } from '../build_index.mjs';

const url = (p) => new URL(p, import.meta.url);
const portal = (name) => ({ ats: 'icims', token: `careers-${name}`, name: `Acme ${name}`, jobs: 4 });

function night(dir, boards, mode, ...flags) {
  const log = join(dir, 'requests.log');
  rmSync(log, { force: true });
  writeFileSync(join(dir, 'boards.json'), JSON.stringify(boards));
  execFileSync(process.execPath, ['--import', url('./fake_icims.mjs').href, url('../build_index.mjs').pathname, '--boards', join(dir, 'boards.json'), '--out', join(dir, 'idx'),
    '--no-tech', '--hosted-state', join(dir, 'hosted'), '--emit-boards', join(dir, 'emit.gz'), '--icims-gap-ms', '250', ...flags],
  { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_ICIMS: mode, FAKE_ICIMS_LOG: log } });
  const state = join(dir, 'hosted', 'icims.jsonl.gz');
  return {
    manifest: JSON.parse(readFileSync(join(dir, 'idx', 'manifest.json'), 'utf8')),
    report: JSON.parse(readFileSync(join(dir, 'idx', 'build_report.json'), 'utf8')),
    emitted: gunzipSync(readFileSync(join(dir, 'emit.gz'))).toString('utf8'),
    requests: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [],
    state: existsSync(state) ? gunzipSync(readFileSync(state)).toString('utf8') : null,
  };
}
const fresh = () => mkdtempSync(join(tmpdir(), 'icims-build-'));
const build = (boards, mode, ...flags) => night(fresh(), boards, mode, ...flags);
const jobsOf = (r) => r.emitted.split('\n').filter((l) => l.includes('"board"')).flatMap((l) => JSON.parse(l).jobs);

test('without --icims validated iCIMS boards are left out of the index, and no iCIMS host is contacted', () => {
  for (const flags of [[], ['--ats', 'icims'], ['--icims-budget-min', '60', '--icims-max-details', '20', '--icims-max-jobs', '1000'], ['--oracle']]) {
    const r = build([portal('a'), portal('b')], 'ok', ...flags);
    assert.equal(r.manifest.jobs, 0, flags.join(' '));
    assert.ok(!JSON.stringify(r.manifest).includes('icims'), 'no trace of the platform in the manifest');
    assert.deepEqual(r.requests, [], flags.join(' '));
    assert.equal(r.state, null, 'no state file either');
    assert.equal(r.report.icims_limits, null);
  }
});

test('without --icims a --boards-from file cannot bring iCIMS rows in either', () => {
  const dir = fresh();
  const job = { job_id: 'icims:careers-a:1', ats: 'icims', title: 'Engineer', company_name: 'Acme', company_board: 'careers-a', job_url: 'https://careers-a.icims.com/jobs/1/engineer/job',
    apply_url: 'https://careers-a.icims.com/jobs/1/engineer/job', locations: [], country_codes: [], fetched_at: new Date().toISOString() };
  writeFileSync(join(dir, 'from.gz'), gzipSync(`${JSON.stringify({ board: { ats: 'icims', token: 'careers-a' }, name: 'Acme', jobs: [job] })}\n${JSON.stringify({ _end: true, built_at: new Date().toISOString(), ats: ['icims'], boards: 1, jobs: 1 })}\n`));
  const r = night(dir, [], 'ok', '--boards-from', join(dir, 'from.gz'), '--boards-from-min-boards', '1');
  assert.equal(r.manifest.jobs, 0);
  assert.deepEqual(r.requests, []);
});

test('with --icims: robots.txt first, every list page, each job page once; no redirect followed; no personal field kept', () => {
  const dir = fresh();
  const r = night(dir, [portal('a'), portal('b')], 'ok', '--icims');
  // (The two fake portals list the same four jobs of one company: the index keeps each once.)
  assert.deepEqual([r.manifest.jobs_before_dedupe, r.manifest.ats_counts.icims], [8, 4]);
  for (const p of ['a', 'b']) {
    const mine = r.requests.filter((l) => l.includes(`//careers-${p}.icims.com/`));
    assert.equal(mine[0], `follow https://careers-${p}.icims.com/robots.txt`, 'robots.txt before anything else');
    assert.deepEqual(mine.slice(1, 3), [0, 1].map((n) => `manual https://careers-${p}.icims.com/jobs/search?pr=${n}&in_iframe=1`));
    assert.equal(mine.length, 7, 'robots.txt + 2 list pages + 4 job pages');
    assert.ok(mine.slice(3).every((l) => /^manual https:\/\/careers-[ab]\.icims\.com\/jobs\/\d+\/[^/]+\/job\?in_iframe=1$/.test(l)), mine.slice(3).join('\n'));
  }
  assert.ok(r.requests.every((l) => !/login|referral|candidate|connect/.test(l)));
  const jobs = jobsOf(r);
  assert.equal(jobs.length, 8);
  assert.ok(jobs.every((j) => j.ats === 'icims' && j.posted_at === '2026-11-23T05:00:00.000Z' && j.description_text && j.source_url.endsWith('/jobs/search?pr=0&in_iframe=1')));
  for (const text of [r.emitted, r.state]) assert.doesNotMatch(text, /zyxwina|testperson|quortlan|madeupname|applicationContact|010-0199/i);
  assert.match(r.emitted, /\[email redacted\]/);
  assert.deepEqual([r.report.by_ats.icims.boards, r.report.by_ats.icims.jobs, r.report.by_ats.icims.job_pages_read, r.report.hosted.icims.cache.details], [2, 8, 8, 8]);
  assert.deepEqual([r.report.icims_limits.max_jobs_per_portal, r.report.icims_limits.list_budget_min, r.report.icims_limits.queue_budget_min], [1000, 40, 60]);
  // The next night: the lists again, but no job page a second time; dates and text come from the state.
  const r2 = night(dir, [portal('a'), portal('b')], 'ok', '--icims');
  assert.equal(r2.requests.length, 6, 'two portals: robots.txt + 2 list pages each');
  assert.ok(jobsOf(r2).every((j) => j.posted_at === '2026-11-23T05:00:00.000Z' && j.description_text));
  // A night on which the lists fail: last night's jobs are carried over, nothing is asked twice.
  const r3 = night(dir, [portal('a'), portal('b')], 'list503', '--icims');
  assert.equal(r3.manifest.jobs_before_dedupe, 8);
  assert.deepEqual([r3.report.hosted.icims.carried_boards, r3.report.hosted.icims.carried_jobs, r3.report.by_ats.icims.failed], [2, 8, 2]);
  assert.ok(r3.requests.filter((l) => l.includes('/jobs/search')).length <= 4, 'one repeat at most for a failed request');
});

test('limits: --icims-max-jobs cuts the list, --icims-max-details the job pages per portal and night; closed jobs leave', () => {
  const cut = build([portal('a')], 'ok', '--icims', '--icims-max-jobs', '2', '--icims-max-details', '1');
  assert.equal(cut.manifest.ats_counts.icims, 2);
  assert.deepEqual(cut.requests.map((l) => l.replace(/^\w+ https:\/\/careers-a\.icims\.com/, '').replace(/\/jobs\/\d+\/.*$/, '/jobs/<id>')), ['/robots.txt', '/jobs/search?pr=0&in_iframe=1', '/jobs/<id>']);
  assert.equal(cut.report.by_ats.icims.truncated, 1);
  assert.equal(jobsOf(cut).filter((j) => j.posted_at).length, 1);
  const closed = build([portal('a')], 'closed', '--icims');
  assert.equal(closed.manifest.jobs, 0, 'every job page answered 410: the jobs are closed');
  assert.equal(closed.report.by_ats.icims.jobs_closed_on_page, 4);
});

test('a list that redirects (to the sign-in page) is not followed and gives no rows', () => {
  const r = build([portal('a')], 'redirect', '--icims');
  assert.equal(r.manifest.jobs, 0);
  assert.deepEqual(r.requests, ['follow https://careers-a.icims.com/robots.txt', 'manual https://careers-a.icims.com/jobs/search?pr=0&in_iframe=1']);
});

test('HTTP 403 from many portals in a row stops the source for the night; the build still ends well', () => {
  const r = build(Array.from({ length: 60 }, (_, i) => portal(`co${i}`)), '403', '--icims');
  assert.equal(r.manifest.jobs, 0);
  assert.equal(r.report.by_ats.icims.stopped_refused, true);
  assert.ok(r.requests.length >= 20 && r.requests.length <= 24, `${r.requests.length} requests, one robots.txt per portal, never repeated`);
  assert.ok(r.requests.every((l) => l.endsWith('/robots.txt')), 'a portal whose robots.txt answers 403 is never read (R1)');
});

test('job pages refused by many portals in a row: no further job page that night, the lists stand', () => {
  const r = build(Array.from({ length: 22 }, (_, i) => portal(`co${i}`)), 'pages403', '--icims');
  assert.equal(r.manifest.jobs_before_dedupe, 88, 'the lists are in the index, without page data');
  assert.ok(jobsOf(r).every((j) => j.posted_at === null && j.description_text === null && j.description_snippet));
  assert.equal(r.report.by_ats.icims.stopped_refused_pages, true);
  const pages = r.requests.filter((l) => /\/jobs\/\d+\//.test(l));
  assert.ok(pages.length >= 20 && pages.length <= 22, `${pages.length} job pages asked: one per portal, then none`);
});

test('state between nights: JSON lines, round trip, only complete files are used; longest-unread portals first', async () => {
  const dir = fresh();
  const state = { boards: { 'careers-a': { name: 'A', fetched_at: '2026-12-20T00:00:00.000Z', jobs: [{ job_id: 'icims:careers-a:1' }] } },
    details: { 'icims:careers-a:1': { posted_at: '2026-12-01T00:00:00.000Z' }, 'icims:careers-a:9': { posted_at: 'gone' } },
    tried: { 'careers-b': '2026-12-24T00:00:00.000Z', 'careers-old': '2026-10-01T00:00:00.000Z' } };
  assert.deepEqual(await saveHostedLines('icims', state, dir, Date.parse('2026-12-26T00:00:00Z')), { boards: 1, jobs: 1, details: 1 });
  const back = await loadHostedLines('icims', dir);
  assert.deepEqual(back, { boards: state.boards, details: { 'icims:careers-a:1': { posted_at: '2026-12-01T00:00:00.000Z' } }, tried: { 'careers-b': '2026-12-24T00:00:00.000Z' } });
  const file = join(dir, 'icims.jsonl.gz');
  const lines = gunzipSync(readFileSync(file)).toString('utf8').trim().split('\n');
  writeFileSync(file, gzipSync(`${lines.slice(0, -1).join('\n')}\n`)); // cut short: no _end line
  assert.deepEqual(await loadHostedLines('icims', dir), { boards: {}, details: {}, tried: {} });
  assert.deepEqual(await loadHostedLines('icims', join(dir, 'none')), { boards: {}, details: {}, tried: {} });
  const list = ['a', 'b', 'c', 'd'].map(portal);
  const plan = planHosted('icims', list, { boards: { 'careers-a': { fetched_at: '2026-12-25T00:00:00.000Z' }, 'careers-d': { fetched_at: '2026-12-21T00:00:00.000Z' } },
    tried: { 'careers-b': '2026-12-23T00:00:00.000Z', 'careers-d': '2026-12-24T00:00:00.000Z' } }, null, {});
  assert.deepEqual(plan.order.map((b) => b.token), ['careers-c', 'careers-b', 'careers-d', 'careers-a'], 'never tried, then by the last read or try');
  assert.deepEqual([plan.carry, plan.unchanged.size], [[], 0]);
});

test('the nightly workflow does not switch iCIMS on', () => {
  const yml = readFileSync(url('../../../.github/workflows/jobs-index.yml'), 'utf8');
  assert.doesNotMatch(yml, /icims/i);
});
