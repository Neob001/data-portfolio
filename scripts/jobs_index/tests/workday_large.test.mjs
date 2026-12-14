// Large Workday sites first and to full depth (owner decision 2026-12-14): read order and "a refused request keeps the
// pages already read". The pace (workers, gap, pauses, back-off) is not part of this change and not touched here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oldestFirst, largeFirst, latestOf, keepPages } from '../build_index.mjs';
import { fetchBoard } from '../../../actors/ats-jobs-feed/src/feed.js';

const b = (token) => ({ ats: 'workday', token });
const H = 3600000;
const NOW = Date.parse('2026-12-14T04:00:00Z');
const at = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString();

test('largeFirst: due large sites, then the other sites, then large sites with a young full read', () => {
  const list = [b('small-new'), b('big-full-young'), b('big-never'), b('small-never'), b('big-cut'), b('big-full-old'), b('small-old')];
  const lastRead = { 'workday:small-new': at(10), 'workday:small-old': at(100), 'workday:big-full-young': at(30),
    'workday:big-cut': at(20), 'workday:big-full-old': at(150) };
  const fullRead = { 'workday:big-full-young': at(30), 'workday:big-full-old': at(150) }; // big-cut is stored, but not as a full read
  const large = new Set(['big-full-young', 'big-never', 'big-cut', 'big-full-old']);
  const order = largeFirst(oldestFirst(list, lastRead), large, fullRead, { refreshH: 144, now: NOW }).map((x) => x.token);
  assert.deepEqual(order, [
    'big-never', 'big-full-old', 'big-cut', // due: never read first, then the oldest read
    'small-never', 'small-old', 'small-new', // the rest, oldest first as before
    'big-full-young', // full read 30 h ago: waits behind the small sites
  ]);
});

test('latestOf + largeFirst: a large site cut short yesterday is not due, one read by older code is', () => {
  const now = Date.parse('2026-12-15T04:00:00Z');
  const done = latestOf({ 'workday:full': '2026-12-14T09:00:00Z', 'workday:both': '2026-12-08T09:00:00Z' },
    { 'workday:cut': '2026-12-14T10:00:00Z', 'workday:both': '2026-12-14T10:00:00Z' }, undefined);
  assert.deepEqual(done, { 'workday:full': '2026-12-14T09:00:00Z', 'workday:both': '2026-12-14T10:00:00Z', 'workday:cut': '2026-12-14T10:00:00Z' });
  const list = ['full', 'cut', 'both', 'oldcode', 'small'].map((token) => ({ ats: 'workday', token }));
  const order = largeFirst(list, new Set(['full', 'cut', 'both', 'oldcode']), done, { refreshH: 144, now }).map((b) => b.token);
  assert.deepEqual(order, ['oldcode', 'small', 'full', 'cut', 'both']);
});

test('largeFirst: no list or no full reads known', () => {
  const list = [b('a'), b('big'), b('c')];
  assert.deepEqual(largeFirst(list, null), list);
  assert.deepEqual(largeFirst(list, new Set()), list);
  assert.deepEqual(largeFirst(list, new Set(['big'])).map((x) => x.token), ['big', 'a', 'c']); // every large site is due
  assert.deepEqual(largeFirst(list, new Set(['big']), { 'workday:big': 'not a date' }).map((x) => x.token), ['big', 'a', 'c']);
});

test('the committed list: 844 sites with 200+ jobs on 2026-12-01, all in boards.json', () => {
  const doc = JSON.parse(readFileSync(new URL('../workday_large_sites.json', import.meta.url), 'utf8'));
  const tokens = Object.keys(doc.sites);
  assert.equal(tokens.length, 844);
  assert.equal(doc.count, 844);
  assert.ok(Object.values(doc.sites).every((n) => Number.isInteger(n) && n >= 200 && n <= 500));
  assert.equal(Object.values(doc.sites).reduce((x, y) => x + y, 0), doc.jobs);
  const boards = JSON.parse(readFileSync(new URL('../boards.json', import.meta.url), 'utf8'));
  const wd = new Set((Array.isArray(boards) ? boards : boards.boards).filter((x) => x.ats === 'workday').map((x) => x.token));
  assert.deepEqual(tokens.filter((t) => !wd.has(t)), []);
});

const err429 = () => Object.assign(new Error('HTTP 429'), { status: 429 });
/** keepPages around a scripted request function; records what the queue would see. */
function harness(script, { isPage = true, maxRetries = 2, overAfter = Infinity } = {}) {
  const log = { calls: 0, refused: 0, waits: 0 };
  const site = { pages: 0, refused: 0, gaveUp: false };
  const fn = async () => {
    const step = script[log.calls] ?? 'ok';
    log.calls += 1;
    if (step === 429) throw err429();
    if (step instanceof Error) throw step;
    return step === 'ok' ? { total: 60, jobPostings: [] } : step;
  };
  const wrapped = keepPages(fn, site, { onRefused: () => { log.refused += 1; }, waitForPause: async () => { log.waits += 1; },
    over: () => log.refused >= overAfter, maxRetries, isPage });
  return { wrapped, site, log };
}

test('keepPages: a refused request is counted, waits for the pause and is sent again', async () => {
  const h = harness(['ok', 429, 429, 'ok']);
  await h.wrapped('u');
  await h.wrapped('u');
  assert.deepEqual(h.site, { pages: 2, refused: 2, gaveUp: false });
  assert.deepEqual(h.log, { calls: 4, refused: 2, waits: 4 }); // every refusal reaches the queue; the pause is waited for before every request
});

test('keepPages: refused three times in a row -> the site stops and keeps its pages', async () => {
  const h = harness(['ok', 429, 429, 429, 'ok']);
  await h.wrapped('u');
  const end = await h.wrapped('u');
  assert.deepEqual(end, { total: 0, jobPostings: [] }); // feed.js reads this as the end of the list
  assert.deepEqual(h.site, { pages: 1, refused: 3, gaveUp: true });
  assert.deepEqual(h.log, { calls: 4, refused: 3, waits: 4 }); // 1 + 2 retries, then no further request
});

test('keepPages: nothing read yet -> the refusal is thrown, marked as already counted', async () => {
  const h = harness([429, 429, 429]);
  await assert.rejects(h.wrapped('u'), (e) => e.status === 429 && e.counted === true);
  assert.equal(h.site.gaveUp, true);
  const robots = harness(['ok', 429, 429, 429], { isPage: false }); // robots.txt: never answered with a made-up result
  await robots.wrapped('r');
  await assert.rejects(robots.wrapped('r'), (e) => e.status === 429 && e.counted === true);
  assert.equal(robots.site.pages, 0);
});

test('keepPages: the queue is over (time budget, circuit breaker) -> no further request', async () => {
  const h = harness(['ok', 429, 'ok'], { overAfter: 1 });
  await h.wrapped('u');
  assert.deepEqual(await h.wrapped('u'), { total: 0, jobPostings: [] }); // refused, and the queue is over: no retry
  assert.deepEqual(h.log, { calls: 2, refused: 1, waits: 2 });
  assert.equal(h.site.gaveUp, true);
  assert.deepEqual(await h.wrapped('u'), { total: 0, jobPostings: [] }); // a further page is not even asked for
  assert.equal(h.log.calls, 2);
});

test('keepPages: a pause is waited for at the start of each 90 s stretch and after a refusal, as a site start was before', async () => {
  let t = 0;
  const log = { waits: 0, refused: 0 };
  const site = { pages: 0, refused: 0, gaveUp: false };
  const script = ['ok', 'ok', 'ok', 429, 'ok', 'ok'];
  let i = 0;
  const fn = async () => { const step = script[i]; i += 1; t += 20000; if (step === 429) throw err429(); return { total: 500, jobPostings: [] }; };
  const page = keepPages(fn, site, { onRefused: () => { log.refused += 1; }, waitForPause: async () => { log.waits += 1; },
    over: () => false, maxRetries: 2, isPage: true, stretchMs: 90000, now: () => t });
  await page('u'); // t 0: the site starts -> waits for a running pause
  assert.equal(log.waits, 1);
  await page('u'); await page('u'); // 20 s and 40 s into the stretch: no wait, like a site in flight
  assert.equal(log.waits, 1);
  await page('u'); // 60 s: refused -> the stretch ends, the retry waits for the pause, then succeeds
  assert.deepEqual([log.waits, log.refused, site.pages], [2, 1, 4]);
  await page('u'); // 20 s into the new stretch
  assert.equal(log.waits, 2);
  t += 90000; // the stretch is over
  await page('u');
  assert.equal(log.waits, 3);
  assert.equal(site.gaveUp, false);
});

test('keepPages: other errors pass through untouched', async () => {
  const h = harness([Object.assign(new Error('HTTP 404'), { status: 404 })]);
  await assert.rejects(h.wrapped('u'), (e) => e.status === 404 && e.counted === undefined);
  assert.deepEqual(h.site, { pages: 0, refused: 0, gaveUp: false });
});

// With the real reader (feed.js): 3 pages of 20, the third page is refused for good.
function fakeWorkday({ refuseFromCall }) {
  let calls = 0;
  const posting = (i) => ({ title: `Engineer ${i}`, externalPath: `/job/City/Engineer_R-${i}`, locationsText: 'City', postedOn: 'Posted Today', bulletFields: [`R-${i}`] });
  return async (url, opts) => {
    calls += 1;
    if (calls >= refuseFromCall) throw err429();
    const offset = opts.body.offset;
    return { total: offset === 0 ? 60 : 0, jobPostings: Array.from({ length: 20 }, (_, i) => posting(offset + i)) };
  };
}
const robotsOk = async () => ({ status: 200, text: 'User-agent: *\nAllow: /\n', contentType: 'text/plain' });

test('with feed.js: a site refused on page 3 keeps pages 1-2 and is not a full read; unrefused it is read to its end', async () => {
  const board = { ats: 'workday', token: 'acme.wd1/Careers' };
  const site = { pages: 0, refused: 0, gaveUp: false };
  const seen = { refused: 0 };
  const opts = { onRefused: () => { seen.refused += 1; }, waitForPause: async () => {}, over: () => false, maxRetries: 2 };
  const r = await fetchBoard(board, { fetchJson: keepPages(fakeWorkday({ refuseFromCall: 3 }), site, { ...opts, isPage: true }),
    fetchText: keepPages(robotsOk, site, { ...opts, isPage: false }), skipName: true, maxJobs: 500, budgetMs: Infinity, robotsCache: new Map() });
  assert.equal(r.jobs.length, 40);
  assert.equal(site.gaveUp, true);
  assert.equal(seen.refused, 3);
  assert.equal(site.pages, 2);

  const site2 = { pages: 0, refused: 0, gaveUp: false };
  const r2 = await fetchBoard(board, { fetchJson: keepPages(fakeWorkday({ refuseFromCall: 99 }), site2, { ...opts, isPage: true }),
    fetchText: keepPages(robotsOk, site2, { ...opts, isPage: false }), skipName: true, maxJobs: 500, budgetMs: Infinity, robotsCache: new Map() });
  assert.equal(r2.jobs.length, 60);
  assert.equal(r2.truncated, false);
  assert.deepEqual(site2, { pages: 3, refused: 0, gaveUp: false });
});

test('with feed.js: refused on the first page -> the site fails (it is not stored as a site without jobs)', async () => {
  const site = { pages: 0, refused: 0, gaveUp: false };
  const opts = { onRefused: () => {}, waitForPause: async () => {}, over: () => false, maxRetries: 2 };
  await assert.rejects(fetchBoard({ ats: 'workday', token: 'acme.wd1/Careers' }, { fetchJson: keepPages(fakeWorkday({ refuseFromCall: 1 }), site, { ...opts, isPage: true }),
    fetchText: keepPages(robotsOk, site, { ...opts, isPage: false }), skipName: true, maxJobs: 500, budgetMs: Infinity, robotsCache: new Map() }), (e) => e.status === 429);
  assert.equal(site.gaveUp, true);
});
