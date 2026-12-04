// readHimalayas (build_index.mjs): paging, stops and pauses, against a fake API. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readHimalayas } from '../build_index.mjs';

const FX = JSON.parse(readFileSync(new URL('../../../actors/ats-jobs-feed/golden/himalayas_jobs.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-04T03:00:00Z');
const ROBOTS_OK = { status: 200, text: 'User-agent: *\nDisallow: /companies/*/jobs/*/apply\n', contentType: 'text/plain' };

/** Fake API: `pages` pages of 2 fixture jobs each (distinct slugs), cursor c1, c2, ... */
function fakeApi(pages, { fail = {} } = {}) {
  const calls = [];
  const seen = {};
  const getJson = async (url, opts) => {
    calls.push(url);
    assert.match(opts.headers['User-Agent'], /factpipe-jobs-index/);
    const n = Number(new URL(url).searchParams.get('cursor')?.slice(1) || 0);
    seen[n] = (seen[n] || 0) + 1;
    if (fail[n] && seen[n] <= (fail[n].times || 1)) throw Object.assign(new Error(`HTTP ${fail[n].status}`), fail[n]);
    const jobs = [0, 1].map((k) => ({ ...FX.jobs[k], guid: `${FX.jobs[k].guid}-p${n}`, applicationLink: `${FX.jobs[k].guid}-p${n}?utm_source=api` }));
    return { totalCount: pages * 2, jobs, nextCursor: n + 1 < pages ? `c${n + 1}` : null };
  };
  return { getJson, calls };
}
function fakeWriter() {
  const jobs = [];
  return { jobs, addAggregated: async (source, list) => { assert.equal(source, 'himalayas'); jobs.push(...list); } };
}
const base = (over = {}) => {
  let t = NOW;
  const waits = [];
  return { waits, opts: { endsAt: NOW + 3600000, gapMs: 1000, now: () => t, wait: async (ms) => { if (ms > 0) { waits.push(ms); t += ms; } }, log: () => {},
    getRobots: async () => ROBOTS_OK, ...over } };
};

test('reads every page to the end, one request per page, paced, robots.txt first', async () => {
  const api = fakeApi(4);
  const w = fakeWriter();
  const { opts, waits } = base({ getJson: api.getJson });
  const st = await readHimalayas(w, opts);
  assert.deepEqual([st.pages, st.listed, st.jobs, st.total, st.complete, st.stop_reason], [4, 8, 8, 8, true, 'end']);
  assert.equal(api.calls.length, 4);
  assert.equal(api.calls[0], 'https://himalayas.app/jobs/api?limit=20');
  assert.equal(api.calls[1], 'https://himalayas.app/jobs/api?limit=20&cursor=c1');
  assert.deepEqual(waits, [1000, 1000, 1000]); // >= gapMs between request starts
  assert.equal(new Set(w.jobs.map((j) => j.job_id)).size, 8);
  assert.ok(w.jobs.every((j) => j.ats === 'himalayas' && j.fetched_at && j.source_url === 'https://himalayas.app/jobs/api'));
});

test('robots.txt that disallows the API path, or cannot be read: nothing is requested', async () => {
  for (const robots of [{ status: 200, text: 'User-agent: *\nDisallow: /jobs/api\n', contentType: 'text/plain' }, { status: 429, text: '' }, { error: 'unreachable' }]) {
    const api = fakeApi(3);
    const w = fakeWriter();
    const st = await readHimalayas(w, base({ getJson: api.getJson, getRobots: async () => robots }).opts);
    assert.equal(api.calls.length, 0);
    assert.equal(st.jobs, 0);
    assert.match(st.stop_reason, /^robots: /);
    assert.equal(st.complete, false);
  }
});

test('--himalayas-max-pages and the time budget stop the read; what was read stays', async () => {
  const a = fakeApi(10);
  const w = fakeWriter();
  const st = await readHimalayas(w, base({ getJson: a.getJson, maxPages: 3 }).opts);
  assert.deepEqual([st.pages, st.complete, st.stop_reason, w.jobs.length], [3, false, 'max_pages', 6]);
  const b = fakeApi(10);
  const st2 = await readHimalayas(fakeWriter(), base({ getJson: b.getJson, endsAt: NOW + 2500 }).opts);
  assert.deepEqual([st2.pages, st2.stop_reason], [3, 'budget']); // starts at 0 s, 1 s, 2 s
});

test('HTTP 429: pause and retry the same page; a Retry-After past the time budget or repeated 429s stop for the night', async () => {
  const a = fakeApi(3, { fail: { 1: { status: 429, times: 2 } } });
  const { opts, waits } = base({ getJson: a.getJson });
  const st = await readHimalayas(fakeWriter(), opts);
  assert.deepEqual([st.pages, st.complete, st.rate_limited], [3, true, 2]);
  assert.ok(waits.includes(30000) && waits.includes(60000));
  const b = fakeApi(3, { fail: { 1: { status: 429, times: 1, retryAfterMs: 3600000 } } });
  const st2 = await readHimalayas(fakeWriter(), base({ getJson: b.getJson }).opts);
  assert.deepEqual([st2.pages, st2.complete, st2.stop_reason, st2.retry_after_s, st2.paused_s], [1, false, 'rate_limited', 3600, 0]);
  // A Retry-After that ends inside the budget is waited out (plus 5 s), then the same page is read: the read completes.
  const d = fakeApi(3, { fail: { 1: { status: 429, times: 1, retryAfterMs: 1800000 } } });
  const dBase = base({ getJson: d.getJson });
  const st4 = await readHimalayas(fakeWriter(), dBase.opts);
  assert.deepEqual([st4.pages, st4.complete, st4.stop_reason, st4.rate_limited, st4.retry_after_s, st4.paused_s], [3, true, 'end', 1, 1800, 1805]);
  assert.ok(dBase.waits.includes(1805000));
  assert.equal(d.calls.length, 4); // page 1 asked for twice
  const c = fakeApi(3, { fail: { 2: { status: 429, times: 99 } } });
  const st3 = await readHimalayas(fakeWriter(), base({ getJson: c.getJson, endsAt: NOW + 6 * 3600000 }).opts);
  assert.deepEqual([st3.pages, st3.stop_reason, st3.rate_limited], [2, 'rate_limited', 7]);
});

test('failed requests: retried later, 5 in a row stop the read; an unexpected shape stops it at once', async () => {
  const a = fakeApi(3, { fail: { 1: { status: 502, times: 2 } } });
  const st = await readHimalayas(fakeWriter(), base({ getJson: a.getJson }).opts);
  assert.deepEqual([st.pages, st.complete, st.errors], [3, true, 2]);
  const b = fakeApi(3, { fail: { 1: { status: 502, times: 99 } } });
  const st2 = await readHimalayas(fakeWriter(), base({ getJson: b.getJson }).opts);
  assert.deepEqual([st2.pages, st2.stop_reason, st2.errors], [1, 'errors', 5]);
  const st3 = await readHimalayas(fakeWriter(), base({ getJson: async () => ({ error: 'nope' }) }).opts);
  assert.deepEqual([st3.pages, st3.stop_reason], [0, 'schema_change']);
});

test('a cursor that repeats ends the read instead of looping', async () => {
  let n = 0;
  const getJson = async () => { n += 1; return { jobs: [FX.jobs[0]], nextCursor: 'same' }; };
  const st = await readHimalayas(fakeWriter(), base({ getJson }).opts);
  assert.deepEqual([st.stop_reason, st.complete, n], ['cursor_loop', false, 2]);
});
