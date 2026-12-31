// Paylocity Recruiting in the nightly build: switched off unless --paylocity is passed (no request to any Paylocity
// host, no row in the index); with it, robots.txt first, each company's list, then job pages once (kept between
// nights), at most one request start per second, no redirect followed, no personal field kept, and nothing more is
// asked once the platform refuses a request. All requests are answered by fake_paylocity.mjs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync, gzipSync, brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { planHosted, isPaylocityUrl, PAYLOCITY_URL, getText } from '../build_index.mjs';

const run = promisify(execFile);
const url = (p) => new URL(p, import.meta.url);
const guid = (n) => `${String(n).padStart(8, '0')}-14a7-4cc8-82ca-c4b9e08a5c91`;
const company = (n) => ({ ats: 'paylocity', token: guid(n), name: `Acme ${n}`, jobs: 5 });
const HOST = 'https://recruiting.paylocity.com';

async function night(dir, boards, mode, ...flags) {
  const log = join(dir, 'requests.log');
  rmSync(log, { force: true });
  writeFileSync(join(dir, 'boards.json'), JSON.stringify(boards));
  await run(process.execPath, ['--import', url('./fake_paylocity.mjs').href, url('../build_index.mjs').pathname, '--boards', join(dir, 'boards.json'), '--out', join(dir, 'idx'),
    '--no-tech', '--hosted-state', join(dir, 'hosted'), '--emit-boards', join(dir, 'emit.gz'), ...flags],
  { env: { ...process.env, FAKE_PAYLOCITY: mode, FAKE_PAYLOCITY_LOG: log }, maxBuffer: 64 * 1024 * 1024 });
  const state = join(dir, 'hosted', 'paylocity.json.gz');
  const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  return {
    manifest: JSON.parse(readFileSync(join(dir, 'idx', 'manifest.json'), 'utf8')),
    report: JSON.parse(readFileSync(join(dir, 'idx', 'build_report.json'), 'utf8')),
    emitted: gunzipSync(readFileSync(join(dir, 'emit.gz'))).toString('utf8'),
    requests: lines.map((l) => l.slice(l.indexOf(' ') + 1)),
    starts: lines.map((l) => Number(l.split(' ')[0])),
    state: existsSync(state) ? gunzipSync(readFileSync(state)).toString('utf8') : null,
  };
}
/** job_id -> text of every description block of a built index (manifest.desc.paylocity). */
const blockTexts = (dir, manifest) => new Map((manifest.desc?.paylocity?.files || []).flatMap((f) => brotliDecompressSync(readFileSync(join(dir, 'idx', f))).toString('utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l))));
const fresh = () => mkdtempSync(join(tmpdir(), 'paylocity-build-'));
const build = (boards, mode, ...flags) => night(fresh(), boards, mode, ...flags);
const jobsOf = (r) => r.emitted.split('\n').filter((l) => l.includes('"board"')).flatMap((l) => JSON.parse(l).jobs);
const paths = (r) => r.requests.map((l) => l.replace(`manual ${HOST}`, '').replace(/\/recruiting\/jobs\/All\/.*$/, '/list').replace(/\/Recruiting\/Jobs\/Details\/\d+$/, '/job'));

// Every night here is its own process with its own temp directory: they run side by side (a night asks at most one
// request per second, as the real one does).
describe('Paylocity in the nightly build', { concurrency: 16 }, () => {
  it('without --paylocity validated Paylocity companies are left out of the index, and no Paylocity host is contacted', async () => {
    for (const flags of [[], ['--ats', 'paylocity'], ['--paylocity-budget-min', '60', '--paylocity-max-details', '20', '--paylocity-list-budget-min', '30'], ['--oracle']]) {
      const r = await build([company(1), company(2)], 'ok', ...flags);
      assert.equal(r.manifest.jobs, 0, flags.join(' '));
      assert.ok(!JSON.stringify(r.manifest).includes('paylocity'), 'no trace of the platform in the manifest');
      assert.deepEqual(r.requests, [], flags.join(' '));
      assert.equal(r.state, null, 'no state file either');
      assert.equal(r.report.paylocity_limits, null);
    }
  });

  it('without --paylocity a --boards-from file cannot bring Paylocity rows in either', async () => {
    const dir = fresh();
    const tok = guid(1);
    const job = { job_id: `paylocity:${tok}:1`, ats: 'paylocity', title: 'Engineer', company_name: 'Acme', company_board: tok, job_url: `${HOST}/Recruiting/Jobs/Details/1`,
      apply_url: `${HOST}/Recruiting/Jobs/Details/1`, locations: [], country_codes: [], fetched_at: new Date().toISOString(), description_text: 'The whole text of job 1.' };
    // (a second job whose page was not read yet: it has no text, and so no place in the index)
    const waiting = { ...job, job_id: `paylocity:${tok}:2`, title: 'Analyst', job_url: `${HOST}/Recruiting/Jobs/Details/2`, apply_url: `${HOST}/Recruiting/Jobs/Details/2`, description_text: null };
    writeFileSync(join(dir, 'from.gz'), gzipSync(`${JSON.stringify({ board: { ats: 'paylocity', token: tok }, name: 'Acme', jobs: [job, waiting] })}\n${JSON.stringify({ _end: true, built_at: new Date().toISOString(), ats: ['paylocity'], boards: 1, jobs: 1 })}\n`));
    const off = await night(dir, [], 'ok', '--boards-from', join(dir, 'from.gz'), '--boards-from-min-boards', '1');
    assert.equal(off.manifest.jobs, 0);
    assert.deepEqual(off.requests, []);
    const on = await night(dir, [], 'ok', '--boards-from', join(dir, 'from.gz'), '--boards-from-min-boards', '1', '--paylocity');
    assert.deepEqual([on.manifest.jobs, on.requests], [1, []], 'with the flag the file\'s rows are taken (the second daily build), still without a request');
    assert.deepEqual([on.manifest.desc.paylocity.jobs, on.manifest.desc.paylocity.left_out_no_description, on.manifest.desc.paylocity.files.length], [1, 1, 1], 'the text travels with the file into the second build\'s index');
    assert.deepEqual(blockTexts(dir, on.manifest), new Map([[job.job_id, job.description_text]]));
  });

  it('with --paylocity: robots.txt once, each list, each job page once; one request a second; no redirect followed; no personal field kept', async () => {
    const dir = fresh();
    // --paylocity-gap-ms below 1000 is not taken: one request start per second at most.
    const r = await night(dir, [company(1), company(2)], 'ok', '--paylocity', '--paylocity-max-details', '2', '--paylocity-gap-ms', '50');
    // Two job pages per company tonight: those four jobs are in the index, the other six wait until their page is read.
    assert.deepEqual([r.manifest.jobs_before_dedupe, r.manifest.ats_counts.paylocity], [4, 2], '(the two fake companies list the same five jobs: the index keeps each once)');
    assert.deepEqual([r.manifest.desc.paylocity.jobs, r.manifest.desc.paylocity.left_out_no_description, r.report.stored_descriptions.paylocity.left_out_no_description], [2, 6, 6]);
    assert.equal(r.requests[0], `manual ${HOST}/robots.txt`, 'robots.txt before anything else, and only once');
    assert.deepEqual(paths(r).sort(), ['/job', '/job', '/job', '/job', '/list', '/list', '/robots.txt']);
    assert.deepEqual(paths(r).slice(0, 3), ['/robots.txt', '/list', '/list'], 'the lists first, job pages after them');
    assert.ok(r.requests.every((l) => l.startsWith(`manual ${HOST}/`)), 'every request: the one host, redirects not followed');
    assert.ok(r.requests.every((l) => !/apply|signin|login|publicleads/i.test(l)));
    const gaps = r.starts.slice(1).map((t, i) => t - r.starts[i]);
    assert.ok(gaps.every((g) => g >= 950), `request starts ${gaps.join(', ')} ms apart`);
    assert.equal(r.report.paylocity_limits.gap_ms, 1000);
    const jobs = jobsOf(r);
    assert.equal(jobs.length, 10);
    assert.ok(jobs.every((j) => j.ats === 'paylocity' && j.posted_at && j.company_name === 'HCA Asset Management LLC' && j.country_codes.join() === 'US'
      && j.source_url === `${HOST}/recruiting/jobs/All/${j.company_board}` && j.job_url === j.apply_url && j.job_url.startsWith(`${HOST}/Recruiting/Jobs/Details/`)));
    assert.equal(jobs.filter((j) => j.description_text).length, 4, 'two job pages per company tonight');
    for (const text of [r.emitted, r.state, JSON.stringify(r.manifest), JSON.stringify(r.report)]) {
      assert.doesNotMatch(text, /zyxwina|testperson|quortlan|madeupname|applicationContact|RecruiterName|HiringManager|555.?0147/i);
    }
    assert.match(r.emitted, /\[email redacted\]/);
    assert.deepEqual([r.report.by_ats.paylocity.boards, r.report.by_ats.paylocity.jobs, r.report.by_ats.paylocity.job_pages_read, r.report.hosted.paylocity.cache.details], [2, 10, 4, 4]);
    assert.deepEqual([r.report.paylocity_limits.max_new_job_pages_per_company, r.report.paylocity_limits.list_budget_min, r.report.paylocity_limits.queue_budget_min, r.report.paylocity_limits.carry_days], [2, 35, 60, 7]);
    // The next night: the lists again and two more job pages per company; no job page a second time.
    const r2 = await night(dir, [company(1), company(2)], 'ok', '--paylocity', '--paylocity-max-details', '2');
    assert.deepEqual(paths(r2).sort(), ['/job', '/job', '/job', '/job', '/list', '/list', '/robots.txt']);
    const pagesOf = (x) => new Set(x.requests.filter((l) => l.includes('/Details/')));
    assert.deepEqual([pagesOf(r).size, pagesOf(r2).size, [...pagesOf(r2)].filter((l) => pagesOf(r).has(l))], [2, 2, []], 'the second night asks two other job pages (both fake companies list the same job numbers)');
    assert.equal(jobsOf(r2).filter((j) => j.description_text).length, 8);
    assert.deepEqual([r2.manifest.jobs_before_dedupe, r2.manifest.ats_counts.paylocity, r2.manifest.desc.paylocity.left_out_no_description], [8, 4, 2]);
    // A night on which the lists fail: last night's jobs are carried over with their text; after five failures in a
    // row the queue ends (here two companies: both fail, one repeat each at most).
    const r3 = await night(dir, [company(1), company(2)], 'list503', '--paylocity');
    assert.equal(r3.manifest.jobs_before_dedupe, 8, 'the eight jobs whose page was read, with their text');
    assert.equal(blockTexts(dir, r3.manifest).size, 4);
    assert.deepEqual([r3.report.hosted.paylocity.carried_boards, r3.report.hosted.paylocity.carried_jobs, r3.report.by_ats.paylocity.failed], [2, 10, 2]);
    assert.equal(jobsOf(r3).filter((j) => j.description_text).length, 8);
    assert.ok(r3.requests.filter((l) => l.includes('/jobs/All/')).length <= 4, 'one repeat at most for a request that failed with 5xx');
    assert.ok(!r3.requests.some((l) => l.includes('/Details/')), 'no job page on a night whose lists failed');
  });

  it('robots.txt answers HTTP 403: one request, nothing else that night; the build still ends well', async () => {
    const r = await build(Array.from({ length: 30 }, (_, i) => company(i + 1)), '403', '--paylocity');
    assert.deepEqual(r.requests, [`manual ${HOST}/robots.txt`], 'asked once, never repeated, no list after it (R1)');
    assert.equal(r.manifest.jobs, 0);
    assert.deepEqual([r.report.by_ats.paylocity.stopped_refused, r.report.boards_skipped_rate_limited >= 28], [true, true]);
  });

  it('robots.txt disallows the lists: no list is read, and what was read before is forgotten (R1)', async () => {
    const dir = fresh();
    const boards = Array.from({ length: 9 }, (_, i) => company(i + 1));
    await night(dir, boards.slice(0, 2), 'ok', '--paylocity', '--paylocity-max-details', '0');
    const r = await night(dir, boards, 'disallow', '--paylocity');
    assert.deepEqual(r.requests, [`manual ${HOST}/robots.txt`]);
    assert.deepEqual([r.manifest.jobs, r.report.by_ats.paylocity.skipped_robots, r.report.by_ats.paylocity.stopped_failing, r.report.hosted.paylocity.cache.boards], [0, 9, undefined, 0],
      'a rule in robots.txt is an answer about every company: none is carried');
  });

  it('--paylocity-carry-days 0: after a refusal nothing read earlier stays in the index', async () => {
    const dir = fresh();
    const boards = [company(1), company(2), company(3)];
    await night(dir, boards.slice(0, 2), 'ok', '--paylocity', '--paylocity-max-details', '0');
    const r = await night(dir, boards, 'list429', '--paylocity', '--paylocity-carry-days', '0');
    assert.deepEqual([paths(r), r.manifest.jobs, r.report.paylocity_limits.carry_days], [['/robots.txt', '/list'], 0, 0]);
  });

  it('a list answers HTTP 429: not repeated, no further request, last night\'s lists are carried', async () => {
    const dir = fresh();
    const boards = Array.from({ length: 6 }, (_, i) => company(i + 1));
    const first = await night(dir, boards.slice(0, 2), 'ok', '--paylocity');
    assert.equal(first.manifest.jobs_before_dedupe, 10);
    const r = await night(dir, boards, 'list429', '--paylocity');
    assert.deepEqual(paths(r), ['/robots.txt', '/list'], 'the refused list is not asked again and no other company is asked');
    assert.equal(r.requests[1], `manual ${HOST}/recruiting/jobs/All/${guid(3)}`, 'never-read companies first');
    assert.deepEqual([r.report.by_ats.paylocity.stopped_refused, r.report.by_ats.paylocity.refused >= 1], [true, true]);
    assert.deepEqual([r.manifest.jobs_before_dedupe, r.report.hosted.paylocity.carried_boards], [10, 2], 'the two companies read the night before stay in the index');
  });

  for (const status of [403, 429]) {
    it(`a job page answers HTTP ${status}: no further request that night, the lists stand`, async () => {
      const r = await build([company(1), company(2), company(3)], `pages${status}`, '--paylocity');
      assert.deepEqual(paths(r), ['/robots.txt', '/list', '/list', '/list', '/job'], 'one job page asked, then none');
      assert.deepEqual([r.manifest.jobs, r.manifest.desc.paylocity.left_out_no_description, r.report.hosted.paylocity.cache.boards], [0, 15, 3],
        'the lists are kept for the next night; without their pages the jobs are not in the index yet');
      assert.ok(jobsOf(r).every((j) => j.description_text === null && j.posted_at));
      assert.equal(r.report.by_ats.paylocity.stopped_refused_pages, true);
    });
  }

  it('lists that redirect elsewhere (a sign-in page) are not followed; five in a row end the queue', async () => {
    const r = await build(Array.from({ length: 12 }, (_, i) => company(i + 1)), 'signin', '--paylocity');
    assert.equal(r.manifest.jobs, 0);
    assert.ok(r.requests.every((l) => l.startsWith(`manual ${HOST}/`)), 'the sign-in address is never asked');
    const lists = paths(r).filter((p) => p === '/list').length;
    assert.ok(lists >= 5 && lists <= 6, `${lists} lists asked of 12 (five failures in a row, plus at most the one already under way)`);
    assert.equal(r.report.by_ats.paylocity.stopped_failing, true);
  });

  it('lists that answer with a page that is not a list (a block page) end the queue the same way', async () => {
    const r = await build(Array.from({ length: 12 }, (_, i) => company(i + 1)), 'challenge', '--paylocity');
    const lists = paths(r).filter((p) => p === '/list').length;
    assert.ok(lists >= 5 && lists <= 6, `${lists} lists asked of 12`);
    assert.deepEqual([r.manifest.jobs, r.report.by_ats.paylocity.stopped_failing], [0, true]);
    assert.ok(!paths(r).includes('/job'));
  });

  it('companies that no longer exist (302 to "job not found") are a normal answer: not followed, forgotten, the queue goes on', async () => {
    const dir = fresh();
    const boards = Array.from({ length: 7 }, (_, i) => company(i + 1));
    await night(dir, boards.slice(0, 1), 'ok', '--paylocity', '--paylocity-max-details', '0');
    const r = await night(dir, boards, 'gone', '--paylocity');
    assert.deepEqual(paths(r), ['/robots.txt', ...Array(7).fill('/list')]);
    assert.deepEqual([r.manifest.jobs, r.report.by_ats.paylocity.stopped_failing, r.report.hosted.paylocity.cache.boards], [0, undefined, 0], 'the company read the night before is not carried: it is gone');
  });

  it('a rate-limit ban recorded by validation: no request at all that night, last night\'s lists are carried', async () => {
    const dir = fresh();
    const boards = [company(1), company(2), company(3)];
    await night(dir, boards.slice(0, 2), 'ok', '--paylocity');
    writeFileSync(join(dir, 'bans.json'), JSON.stringify({ paylocity: Date.now() / 1000 + 3600 }));
    const r = await night(dir, boards, 'ok', '--paylocity', '--bans', join(dir, 'bans.json'));
    assert.deepEqual(r.requests, []);
    assert.deepEqual([r.manifest.jobs_before_dedupe, r.report.hosted.paylocity.carried_boards], [10, 2]);
    // ... and a ban that has run out changes nothing.
    writeFileSync(join(dir, 'bans.json'), JSON.stringify({ paylocity: Date.now() / 1000 - 60 }));
    const after = await night(dir, boards, 'ok', '--paylocity', '--bans', join(dir, 'bans.json'), '--paylocity-max-details', '0');
    assert.deepEqual(paths(after), ['/robots.txt', '/list', '/list', '/list']);
  });

  it('descriptions: the whole text is kept between nights and stored next to the shards; an Actor run reads it there and asks Paylocity nothing', async () => {
    const dir = fresh();
    const r = await night(dir, [company(1), company(2)], 'ok', '--paylocity');
    assert.deepEqual([r.manifest.ats_counts.paylocity, r.manifest.desc.paylocity.jobs, r.manifest.desc.paylocity.left_out_no_description], [5, 5, 0]);
    const texts = blockTexts(dir, r.manifest);
    assert.equal(texts.size, 5);
    for (const [id, text] of texts) {
      assert.ok(text.length > 2500 && text.includes(`ENDMARK${id.split(':')[2]}.`), `${id}: the text is whole (${text.length} characters)`);
      assert.doesNotMatch(text, /zyxwina|testperson|555.?0147/i, 'contact details are taken out before the text is stored');
    }
    const state = JSON.parse(r.state);
    const kept = Object.entries(state.details);
    assert.equal(kept.length, 10);
    assert.ok(kept.every(([id, d]) => d.full === 1 && d.description_text.includes(`ENDMARK${id.split(':')[2]}.`)), 'the state file keeps the whole text, marked as such');
    assert.ok([...texts].every(([id, text]) => state.details[id].description_text === text));
    // The Actor on this index: any request would throw. (As shipped the platform is not a valid `ats` name.)
    const { runFeed, streamShardLines } = await import('../../../actors/ats-jobs-feed/src/core/feed.js');
    const { normalizeInput } = await import('../../../actors/ats-jobs-feed/src/core/filters.js');
    assert.throws(() => normalizeInput({ ats: ['paylocity'] }), /Unknown ATS "paylocity"/);
    const asked = [];
    const no = async (u) => { asked.push(u); throw new Error(`asked ${u}`); };
    const rows = [];
    const summary = await runFeed(normalizeInput({ maxResults: 50 }), { pushData: async (x) => { rows.push(...[].concat(x)); }, charge: async () => ({}), fetchText: no, fetchJson: no,
      indexBaseUrl: pathToFileURL(join(dir, 'idx')).href, streamShardLines, robotsCache: new Map() });
    assert.deepEqual([rows.length, summary.descriptions_unavailable, summary.description_jobs_fetched, asked], [5, 0, 0, []]);
    assert.ok(rows.every((x) => x.ats === 'paylocity' && x.description_status === 'included' && x.description_text === texts.get(x.job_id)));
    // The next night reads no job page again, and the index holds the same texts.
    const r2 = await night(dir, [company(1), company(2)], 'ok', '--paylocity');
    assert.deepEqual(paths(r2), ['/robots.txt', '/list', '/list']);
    assert.deepEqual(blockTexts(dir, r2.manifest), texts);
  });

  it('a job-page entry kept with a cut description (written before descriptions were stored) is read again, not delivered cut', async () => {
    const dir = fresh();
    await night(dir, [company(1)], 'ok', '--paylocity');
    const file = join(dir, 'hosted', 'paylocity.json.gz');
    const state = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
    for (const d of Object.values(state.details)) { delete d.full; d.description_text = d.description_text.slice(0, 1500); }
    writeFileSync(file, gzipSync(JSON.stringify(state)));
    // A night without job pages: the cut texts are not taken into the index.
    const r0 = await night(dir, [company(1)], 'ok', '--paylocity', '--paylocity-max-details', '0');
    assert.deepEqual([paths(r0), r0.manifest.jobs, r0.manifest.desc.paylocity.left_out_no_description], [['/robots.txt', '/list'], 0, 5]);
    // Nor on a night whose list fails and last night's jobs are carried over.
    const rf = await night(dir, [company(1)], 'list503', '--paylocity');
    assert.deepEqual([rf.manifest.jobs, rf.report.hosted.paylocity.carried_jobs, rf.manifest.desc.paylocity.left_out_no_description], [0, 5, 5]);
    // The next night with job pages reads all five again.
    const r = await night(dir, [company(1)], 'ok', '--paylocity');
    assert.deepEqual(paths(r), ['/robots.txt', '/list', ...Array(5).fill('/job')]);
    const texts = blockTexts(dir, r.manifest);
    assert.equal(texts.size, 5);
    assert.ok([...texts].every(([id, t]) => t.includes(`ENDMARK${id.split(':')[2]}.`)));
  });

  it('--paylocity-hold: lists and job pages are read and kept, nothing of Paylocity reaches the index or the carry file; the next night without it has everything', async () => {
    const dir = fresh();
    const off = await night(dir, [company(1), company(2)], 'ok', '--paylocity-hold');
    assert.deepEqual([off.requests, off.state, off.report.paylocity_held], [[], null, null], 'the flag alone (without --paylocity) reads nothing');
    const r = await night(dir, [company(1), company(2)], 'ok', '--paylocity', '--paylocity-hold');
    assert.deepEqual(paths(r).sort(), [...Array(10).fill('/job'), '/list', '/list', '/robots.txt']);
    assert.equal(r.manifest.jobs, 0);
    assert.ok(!JSON.stringify(r.manifest).includes('paylocity'), 'no trace of the platform in the manifest');
    assert.ok(!existsSync(join(dir, 'idx', 'desc')), 'no description file');
    assert.ok(!r.emitted.includes('"board"'), 'nothing in the file the second daily build reads');
    assert.deepEqual([r.report.paylocity_held, r.report.paylocity_limits.hold, r.report.stored_descriptions], [{ boards: 2, jobs: 10, with_description: 10 }, true, null]);
    assert.deepEqual([r.report.hosted.paylocity.cache.boards, r.report.hosted.paylocity.cache.details], [2, 10]);
    // Switched on: the first night needs no job page, every job comes with its text.
    const on = await night(dir, [company(1), company(2)], 'ok', '--paylocity');
    assert.deepEqual(paths(on), ['/robots.txt', '/list', '/list']);
    assert.deepEqual([on.manifest.ats_counts.paylocity, on.manifest.desc.paylocity.jobs, on.manifest.desc.paylocity.left_out_no_description, on.report.paylocity_held], [5, 5, 0, null]);
    assert.equal(blockTexts(dir, on.manifest).size, 5);
  });

  it('closed jobs (job page 302 to "job not found") leave the index', async () => {
    const r = await build([company(1)], 'closed', '--paylocity');
    assert.equal(r.manifest.jobs, 0, 'every job page said the job is closed');
    assert.equal(r.report.by_ats.paylocity.jobs_closed_on_page, 5);
  });
});

describe('Paylocity: order, state and addresses', () => {
  it('longest-unread companies first; a try that stored nothing counts as a read', () => {
    const list = [1, 2, 3, 4].map(company);
    const plan = planHosted('paylocity', list, { boards: { [guid(1)]: { fetched_at: '2026-12-25T00:00:00.000Z' }, [guid(4)]: { fetched_at: '2026-12-21T00:00:00.000Z' } },
      tried: { [guid(2)]: '2026-12-23T00:00:00.000Z', [guid(4)]: '2026-12-24T00:00:00.000Z' } }, null, {});
    assert.deepEqual(plan.order.map((b) => b.token), [3, 2, 4, 1].map(guid), 'never asked, then by the last read or try');
    assert.deepEqual([plan.carry, plan.unchanged.size], [[], 0]);
  });

  it('the only Paylocity addresses the build asks: robots.txt, a company\'s list, a job page', () => {
    for (const ok of [`${HOST}/robots.txt`, `${HOST}/recruiting/jobs/All/${guid(1)}`, `${HOST}/Recruiting/Jobs/Details/4735133`]) {
      assert.ok(isPaylocityUrl(ok) && PAYLOCITY_URL.test(ok), ok);
    }
    for (const no of [`${HOST}/Recruiting/Jobs/Apply/4735133`, `${HOST}/Recruiting/Jobs/JobNotFound`, `${HOST}/recruiting/jobs/All/${guid(1)}/Acme`, `${HOST}/recruiting/jobs/All/${guid(1)}?x=1`,
      `${HOST}/Recruiting/PublicLeads/New/${guid(1)}`, `${HOST}/`, `http://recruiting.paylocity.com/robots.txt`, 'https://www.paylocity.com/robots.txt', 'https://access.paylocity.com/SignIn',
      'https://paylocity.com/', `${HOST}/Recruiting/Jobs/Details/4735133/x`, `${HOST}/Recruiting/Jobs/Details/0`]) {
      assert.ok(isPaylocityUrl(no), `${no} is a Paylocity address`);
      assert.ok(!PAYLOCITY_URL.test(no), `${no} is never asked`);
    }
    for (const other of ['https://boards-api.greenhouse.io/v1/boards/paylocity/jobs', 'https://example.com/recruiting.paylocity.com/', 'https://notpaylocity.com/', 'https://paylocity.com.example.org/x']) {
      assert.ok(!isPaylocityUrl(other), other);
    }
  });

  it('the request function itself asks no Paylocity address without --paylocity (the second lock)', async () => {
    // This process was started without --paylocity, like every build that does not pass the flag.
    const real = globalThis.fetch;
    const asked = [];
    globalThis.fetch = async (u) => { asked.push(String(u)); return new Response('x', { status: 200 }); };
    try {
      for (const u of [`${HOST}/robots.txt`, `${HOST}/recruiting/jobs/All/${guid(1)}`, `${HOST}/Recruiting/Jobs/Details/4735133`, 'https://www.paylocity.com/robots.txt',
        'https://access.paylocity.com/robots.txt']) {
        await assert.rejects(getText(u, { retries: 0 }), /paylocity is switched off/, u);
      }
      assert.deepEqual(asked, []);
      // (other hosts' robots.txt is asked as before)
      assert.equal(await getText('https://acme.jobs.personio.de/robots.txt', { retries: 0 }), 'x');
      assert.deepEqual(asked, ['https://acme.jobs.personio.de/robots.txt']);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('with --paylocity the request function still asks nothing but robots.txt, a list and a job page', async () => {
    const dir = fresh();
    const log = join(dir, 'requests.log');
    const urls = [`${HOST}/Recruiting/Jobs/Apply/4735133`, `${HOST}/Recruiting/Jobs/JobNotFound`, 'https://access.paylocity.com/SignIn', 'https://www.paylocity.com/robots.txt',
      `${HOST}/recruiting/jobs/All/${guid(1)}/Acme`, `${HOST}/robots.txt`, `${HOST}/recruiting/jobs/All/${guid(1)}`, `${HOST}/Recruiting/Jobs/Details/4735133`];
    const script = `const m = await import(${JSON.stringify(url('../build_index.mjs').href)});
      for (const u of ${JSON.stringify(urls)}) { try { await m.getText(u, { retries: 0 }); console.log('ANSWERED ' + u); } catch (e) { console.log((e.status ? 'HTTP' + e.status : 'REFUSED') + ' ' + u); } }`;
    const { stdout } = await run(process.execPath, ['--import', url('./fake_paylocity.mjs').href, '--input-type=module', '-e', script, '--', '--paylocity'],
      { env: { ...process.env, FAKE_PAYLOCITY: 'ok', FAKE_PAYLOCITY_LOG: log } });
    assert.deepEqual(stdout.trim().split('\n'), [...urls.slice(0, 5).map((u) => `REFUSED ${u}`), `HTTP404 ${HOST}/robots.txt`, ...urls.slice(6).map((u) => `ANSWERED ${u}`)]);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((l) => l.slice(l.indexOf(' ') + 1)), urls.slice(5).map((u) => `manual ${u}`), 'only the three kinds reach the network');
  });

  it('while the Actors have Paylocity switched off, the workflows put none of it into the index', async () => {
    const { SWITCHED_OFF_ATS } = await import('../../../actors/ats-jobs-feed/src/core/transform.js');
    assert.ok(SWITCHED_OFF_ATS.has('paylocity'), 'when Paylocity is switched on in the Actors, this test and the hold go together');
    assert.doesNotMatch(readFileSync(url('../../../.github/workflows/jobs-index-midday.yml'), 'utf8'), /paylocity/i, 'the second daily build never reads it');
    const lines = readFileSync(url('../../../.github/workflows/jobs-index.yml'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#') && /paylocity/i.test(l));
    for (const l of lines.filter((x) => x.includes('build_index.mjs'))) {
      assert.match(l, /--paylocity-hold(\s|$)/, 'the nightly build may read Paylocity only with the hold');
      assert.doesNotMatch(l, /--emit-ats \S*paylocity/, 'and hands none of it to the second daily build');
    }
    for (const l of lines.filter((x) => !x.includes('build_index.mjs'))) assert.match(l, /validate_boards\.py/, 'nothing else reads Paylocity');
  });
});
