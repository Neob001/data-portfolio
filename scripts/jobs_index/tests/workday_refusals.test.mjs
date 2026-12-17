// Workday refusals (owner decision 2026-12-16): a refused request keeps the pages already read, refused sites go to the
// back of the line, quick repeats on or off, every refused answer counted, and the run ends at its refusal budget. The
// pace (workers, gap, pauses, back-off) is not part of this change and not touched here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oldestFirst, latestOf, keepPages, askWithRepeats, abArm } from '../build_index.mjs';
import { fetchBoard } from '../../../actors/ats-jobs-feed/src/feed.js';

test('order: a refused site waits its turn by the time of its last try, not first again', () => {
  const list = ['read-old', 'refused-today', 'never', 'read-new', 'stored-but-refused'].map((token) => ({ ats: 'workday', token }));
  const last = { 'workday:read-old': '2026-12-11T05:00:00Z', 'workday:read-new': '2026-12-15T05:00:00Z', 'workday:stored-but-refused': '2026-12-10T05:00:00Z',
    _tried: { 'workday:refused-today': '2026-12-14T05:00:00Z', 'workday:stored-but-refused': '2026-12-16T05:00:00Z' } };
  assert.deepEqual(oldestFirst(list, latestOf(last, last._tried)).map((b) => b.token), ['never', 'read-old', 'refused-today', 'read-new', 'stored-but-refused']);
  assert.deepEqual(oldestFirst(list, latestOf({}, undefined)).map((b) => b.token), list.map((b) => b.token));
});

const blocked = (status = 429, extra = {}) => Object.assign(new Error(`HTTP ${status}`), { status, failureClass: 'blocked', ...extra });
async function ask(script, opts = {}) {
  const log = { sent: 0, answers: [], waits: [] };
  const send = async () => { const x = script[log.sent]; log.sent += 1; if (x instanceof Error) throw x; return x; };
  let result;
  try { result = await askWithRepeats(send, { repeats: 3, repeatRefused: true, onAnswer: (a) => log.answers.push(a), pause: async (ms) => { log.waits.push(ms); }, ...opts }); } catch (e) { result = e; }
  return { ...log, result, refused: log.answers.filter((a) => a.refused).length };
}

test('askWithRepeats: with quick repeats a refusal is asked again 2, 4, 8 s later and each refused answer is reported', async () => {
  const all = await ask([blocked(), blocked(), blocked(), blocked(), 'x']);
  assert.deepEqual([all.sent, all.refused, all.waits, all.result.status], [4, 4, [2000, 4000, 8000], 429]);
  const second = await ask([blocked(), 'ok']);
  assert.deepEqual([second.sent, second.refused, second.result], [2, 1, 'ok']);
  const robots = await ask([blocked(), blocked(), 'x'], { repeats: 1 });
  assert.deepEqual([robots.sent, robots.refused], [2, 2]);
});

test('askWithRepeats: without quick repeats a refusal is thrown at once, other errors are still repeated', async () => {
  const r = await ask([blocked(), 'ok'], { repeatRefused: false });
  assert.deepEqual([r.sent, r.refused, r.waits, r.result.status], [1, 1, [], 429]);
  const timeout = await ask([Object.assign(new Error('t'), { failureClass: 'timeout' }), 'ok'], { repeatRefused: false });
  assert.deepEqual([timeout.sent, timeout.refused, timeout.result], [2, 0, 'ok']);
  const gone = await ask([Object.assign(new Error('HTTP 404'), { status: 404, failureClass: 'http_error' }), 'ok']);
  assert.deepEqual([gone.sent, gone.refused, gone.result.status], [1, 0, 404]);
  const r403 = await ask([blocked(403), 'ok'], { repeat403: false }); // robots.txt: as getText before
  assert.deepEqual([r403.sent, r403.refused], [1, 1]);
});

test('askWithRepeats: Retry-After is waited for or thrown, and nothing is sent once the queue is over', async () => {
  assert.deepEqual((await ask([blocked(429, { retryAfterMs: 30000 }), 'ok'])).waits, [30000]);
  const long = await ask([blocked(429, { retryAfterMs: 900000 }), 'ok']);
  assert.deepEqual([long.sent, long.result.retryAfterMs], [1, 900000]);
  assert.equal((await ask([blocked(), 'ok'], { over: () => true })).sent, 1);
});

test('abArm: stable per host and close to half and half over the real Workday hosts and in every large data centre', () => {
  const boards = JSON.parse(readFileSync(new URL('../boards.json', import.meta.url), 'utf8'));
  const hosts = [...new Set((Array.isArray(boards) ? boards : boards.boards).filter((x) => x.ats === 'workday').map((x) => x.token.split('/')[0].toLowerCase()))];
  assert.equal(abArm('Acme.wd1'), abArm('acme.wd1'));
  for (const dc of ['', '.wd1', '.wd3', '.wd5']) {
    const l = hosts.filter((h) => h.endsWith(dc));
    const share = l.filter((h) => abArm(h) === 'on').length / l.length;
    assert.ok(share > 0.45 && share < 0.55, `${dc}: ${share}`);
  }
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
  assert.deepEqual(h.site, { pages: 2, refused: 2, gaveUp: false, asked: true });
  assert.deepEqual(h.log, { calls: 4, refused: 2, waits: 4 }); // every refusal reaches the queue; the pause is waited for before every request
});

test('keepPages: refused three times in a row -> the site stops and keeps its pages', async () => {
  const h = harness(['ok', 429, 429, 429, 'ok']);
  await h.wrapped('u');
  const end = await h.wrapped('u');
  assert.deepEqual(end, { total: 0, jobPostings: [] }); // feed.js reads this as the end of the list
  assert.deepEqual(h.site, { pages: 1, refused: 3, gaveUp: true, asked: true });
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
  assert.deepEqual(h.site, { pages: 0, refused: 0, gaveUp: false, asked: true });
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
  assert.deepEqual(site2, { pages: 3, refused: 0, gaveUp: false, asked: true });
});

test('with feed.js: refused on the first page -> the site fails (it is not stored as a site without jobs)', async () => {
  const site = { pages: 0, refused: 0, gaveUp: false };
  const opts = { onRefused: () => {}, waitForPause: async () => {}, over: () => false, maxRetries: 2 };
  await assert.rejects(fetchBoard({ ats: 'workday', token: 'acme.wd1/Careers' }, { fetchJson: keepPages(fakeWorkday({ refuseFromCall: 1 }), site, { ...opts, isPage: true }),
    fetchText: keepPages(robotsOk, site, { ...opts, isPage: false }), skipName: true, maxJobs: 500, budgetMs: Infinity, robotsCache: new Map() }), (e) => e.status === 429);
  assert.equal(site.gaveUp, true);
});

test('keepPages: once the queue has ended nothing is sent: a site not asked yet is left out, one with pages keeps them', async () => {
  const none = harness(['ok'], { overAfter: 0 });
  await assert.rejects(none.wrapped('u'), (e) => e.counted === true && e.status === undefined);
  assert.deepEqual([none.log.calls, none.site.notAsked], [0, true]);
  const ended = Object.assign(new Error('ended'), { ended: true, counted: true }); // budget spent while the request waited for its turn
  const some = harness(['ok', ended]);
  await some.wrapped('u');
  assert.deepEqual(await some.wrapped('u'), { total: 0, jobPostings: [] });
  assert.deepEqual([some.site.gaveUp, some.log.refused], [true, 0]);
});
