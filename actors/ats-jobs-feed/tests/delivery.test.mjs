// Delivery: rows pushed and charged in chunks, descriptions prepared batch by batch, and a run that ends by itself
// when its timeout is near (instead of being killed by the platform as TIMED-OUT).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFeed, fetchBoard, DELIVERY, runTimeoutMessage } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { apiUrlFor } from '../src/core/transform.js';
import { IndexWriter } from '../src/core/index_writer.js';
import { createDeadline } from '../src/lib/deadline.js';
import { load, sink, NOW, assertMatchesSchema } from './helpers.mjs';

const TEMPLATE = load('greenhouse_jobs.json').jobs[0];

/** `nBoards` made-up Greenhouse boards with `perBoard` jobs each; board 0 holds the newest jobs, job 0 first. */
function world(nBoards, perBoard) {
  const boards = [];
  const routes = new Map();
  for (let b = 0; b < nBoards; b += 1) {
    const token = `co${b}`;
    const jobs = Array.from({ length: perBoard }, (_, j) => {
      const id = 9000000 + b * 1000 + j;
      const at = new Date(NOW - (b * perBoard + j + 1) * 3600000).toISOString();
      return { ...TEMPLATE, id, internal_job_id: id + 5000000, requisition_id: String(id), title: `Widget Engineer ${b}-${j}`, company_name: `Company ${b}`,
        absolute_url: `https://job-boards.greenhouse.io/${token}/jobs/${id}`, updated_at: at, first_published: at };
    });
    routes.set(apiUrlFor({ ats: 'greenhouse', token }), { token, body: { jobs, meta: { total: jobs.length } } });
    boards.push({ ats: 'greenhouse', token });
  }
  return { boards, routes };
}

async function withIndex(w, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-delivery-'));
  try {
    const builtAt = new Date(NOW - 86400000);
    const writer = await new IndexWriter(dir, { builtAt }).open();
    const fetchJson = async (url) => structuredClone(w.routes.get(url).body);
    for (const b of w.boards) {
      const r = await fetchBoard(b, { fetchJson, fetchText: async () => { throw new Error('no page'); }, now: () => builtAt });
      await writer.addBoard(b, r.company_name, r.jobs);
    }
    await writer.finish();
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Dataset + charging stand-in that works in chunks, as the platform does: `budget` = events the user's limit allows. */
function chunkSink({ budget = Infinity, onPush = () => {} } = {}) {
  const rows = [];
  const pushes = [];
  const charges = [];
  let charged = 0;
  return {
    rows, pushes, charges,
    pushData: async (chunk) => {
      assert.ok(Array.isArray(chunk), 'chunk mode pushes arrays');
      for (const r of chunk) assertMatchesSchema(r);
      pushes.push(chunk.length);
      rows.push(...chunk);
      await onPush(rows.length);
    },
    charge: async ({ eventName, count }) => {
      assert.equal(eventName, 'job-result');
      assert.ok(Number.isInteger(count) && count > 0);
      assert.ok(count <= budget - charged, 'never asks for more events than the limit allows');
      charged += count;
      charges.push(count);
      return { eventChargeLimitReached: budget - charged <= 0, chargedCount: count };
    },
    chargeRoom: (eventName) => { assert.equal(eventName, 'job-result'); return budget - charged; },
  };
}

function run(dir, w, input, out, { deadline, onFetch } = {}) {
  const calls = [];
  return runFeed(normalizeInput(input), {
    ...out,
    indexBaseUrl: pathToFileURL(dir).href,
    now: () => NOW,
    hostGaps: {},
    deadline,
    fetchJson: async (url) => {
      const route = w.routes.get(url);
      calls.push(route.token);
      if (onFetch) await onFetch(route.token, calls.length);
      return structuredClone(route.body);
    },
    fetchText: async () => { throw new Error('search mode never needs board pages'); },
  }).then((summary) => ({ summary, calls }));
}

const strip = (rows) => rows.map(({ fetched_at, ...r }) => r);
// With a keyword every made-up job matches with the same score, so one pass ranks them all, newest first. (Without
// keywords the feed delivers one posted-date band after another and ends each band with a smaller chunk.)
const KW = { keywords: ['widget'] };

test('chunks: the same rows in the same order as row by row, one push and one charge per 100 rows', async () => {
  const w = world(30, 20); // 600 jobs
  await withIndex(w, async (dir) => {
    const byRow = sink();
    const a = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, byRow);
    const chunks = chunkSink();
    const b = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, chunks);
    assert.equal(byRow.rows.length, 450);
    assert.deepEqual(strip(chunks.rows), strip(byRow.rows));
    assert.deepEqual(chunks.pushes, [100, 100, 100, 100, 50]);
    assert.deepEqual(chunks.charges, [100, 100, 100, 100, 50]);
    assert.equal(byRow.charges, 450, 'row by row: one charge call per row, as before');
    for (const r of [a, b]) {
      assert.equal(r.summary.rows, 450);
      assert.equal(r.summary.charged_events, 450);
      assert.equal(r.summary.stop_reason, 'max_results');
    }
    // with descriptions too
    const c = sink();
    await run(dir, w, { ...KW, maxResults: 450 }, c);
    const d = chunkSink();
    await run(dir, w, { ...KW, maxResults: 450 }, d);
    assert.deepEqual(strip(d.rows), strip(c.rows));
    assert.ok(d.rows.every((r) => r.description_status === 'included'));
  });
});

test('chunks and the charge limit: exactly the rows the limit allows are pushed, none uncharged', async () => {
  const w = world(30, 20);
  await withIndex(w, async (dir) => {
    const out = chunkSink({ budget: 230 });
    const r = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, out);
    assert.deepEqual(out.pushes, [100, 100, 30]);
    assert.deepEqual(out.charges, [100, 100, 30]);
    assert.equal(r.summary.rows, 230);
    assert.equal(r.summary.charged_events, 230);
    assert.equal(r.summary.stop_reason, 'charge_limit');
    const exact = chunkSink({ budget: 200 });
    const e = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, exact);
    assert.deepEqual(exact.pushes, [100, 100]);
    assert.equal(e.summary.stop_reason, 'charge_limit');
    const none = chunkSink({ budget: 0 });
    const n = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, none);
    assert.deepEqual(none.pushes, []);
    assert.equal(n.summary.rows, 0);
    assert.equal(n.summary.stop_reason, 'charge_limit');
    // a limit that is hit on the very row that fills maxResults is reported as the limit, as before
    const both = chunkSink({ budget: 150 });
    const x = await run(dir, w, { ...KW, maxResults: 150, includeDescription: false }, both);
    assert.equal(x.summary.rows, 150);
    assert.equal(x.summary.stop_reason, 'charge_limit');
  });
});

test('with descriptions, rows reach the dataset batch by batch, not after every board was read', async () => {
  const w = world(40, 10); // 400 jobs; the newest 200 are on boards 0-19
  await withIndex(w, async (dir) => {
    let callsNow = 0;
    const callsAtPush = [];
    const out = chunkSink({ onPush: () => { callsAtPush.push(callsNow); } });
    const r = await run(dir, w, { ...KW, maxResults: 400 }, out, { onFetch: (_t, n) => { callsNow = n; } });
    assert.equal(out.rows.length, 400);
    assert.ok(out.rows.every((x) => x.description_status === 'included'));
    assert.equal(r.calls.length, 40, 'still one call per board');
    assert.equal(callsAtPush[0], 20, 'the first rows are pushed after the boards of the first 200 jobs, not after all 40');
    assert.equal(DELIVERY.descriptionBatch, 200);
    // without keywords (one posted-date band after another): same rows as row by row, chunks never above 100
    const c = sink();
    await run(dir, w, { maxResults: 400, includeDescription: false }, c);
    const d = chunkSink();
    const s = await run(dir, w, { maxResults: 400, includeDescription: false }, d);
    assert.deepEqual(strip(d.rows), strip(c.rows));
    assert.ok(d.pushes.every((n) => n >= 1 && n <= 100) && d.pushes.length < 40, `chunks ${d.pushes}`);
    assert.deepEqual(d.charges, d.pushes);
    assert.equal(s.summary.charged_events, 400);
  });
});

test('run timeout near, before a fetch starts: the run ends by itself with complete rows only', async () => {
  const w = world(10, 5); // 50 jobs, 8 boards are read at a time
  await withIndex(w, async (dir) => {
    let left = Infinity;
    const deadline = { timeLeftMs: () => left, hasTimeFor: (ms) => left > ms };
    const out = chunkSink();
    const r = await run(dir, w, { maxResults: 50 }, out, { deadline, onFetch: () => { left = 20000; } }); // under the 25 s a fetch needs
    assert.equal(r.summary.stop_reason, 'run_timeout');
    assert.deepEqual([...new Set(r.calls)].sort(), ['co0', 'co1', 'co2', 'co3', 'co4', 'co5', 'co6', 'co7'], 'boards 8 and 9 were never asked');
    assert.equal(out.rows.length, 40, 'the jobs ranked before the first job without a description');
    assert.ok(out.rows.every((x) => x.description_status === 'included'), 'no row without the description that was asked for');
    assert.equal(r.summary.charged_events, 40);
    assert.equal(r.summary.description_boards_failed, 0);
  });
});

test('run timeout near, a fetch still under way: it is left behind and the rows before it are delivered', async () => {
  const w = world(10, 5);
  const saved = { ...DELIVERY };
  Object.assign(DELIVERY, { fetchReserveMs: 400, stopReserveMs: 250, exitReserveMs: 20 });
  try {
    await withIndex(w, async (dir) => {
      const deadline = createDeadline({ deadlineMs: Date.now() + 900 });
      const out = chunkSink();
      const t0 = Date.now();
      const r = await run(dir, w, { maxResults: 50 }, out, { deadline, onFetch: (token) => (token === 'co2' ? new Promise(() => {}) : null) }); // co2 never answers
      assert.ok(Date.now() - t0 < 900, 'ended before the timeout');
      assert.equal(r.summary.stop_reason, 'run_timeout');
      assert.equal(out.rows.length, 10, 'boards 0 and 1: everything ranked before the first job of the board that hangs');
      assert.ok(out.rows.every((x) => x.description_status === 'included' && /^greenhouse:co[01]:/.test(x.job_id)));
      assert.equal(r.summary.charged_events, 10);
    });
  } finally {
    Object.assign(DELIVERY, saved);
  }
});

test('run timeout near, without descriptions: no further chunk is started', async () => {
  const w = world(30, 20);
  await withIndex(w, async (dir) => {
    let left = Infinity;
    const deadline = { timeLeftMs: () => left, hasTimeFor: (ms) => left > ms };
    const out = chunkSink({ onPush: () => { left = 3000; } });
    const r = await run(dir, w, { ...KW, maxResults: 450, includeDescription: false }, out, { deadline });
    assert.equal(r.summary.stop_reason, 'run_timeout');
    assert.deepEqual(out.pushes, [100]);
    assert.equal(r.summary.rows, 100);
    assert.equal(r.summary.charged_events, 100);
  });
});

test('a caller without chargeRoom, or with an unknown room, still delivers row by row', async () => {
  const w = world(3, 5);
  await withIndex(w, async (dir) => {
    const out = sink();
    const r = await run(dir, w, { maxResults: 12, includeDescription: false }, { ...out, chargeRoom: () => null });
    assert.equal(out.rows.length, 12);
    assert.equal(out.charges, 12);
    assert.equal(r.summary.stop_reason, 'max_results');
    const limited = sink({ chargeLimit: 4 });
    const l = await run(dir, w, { maxResults: 12, includeDescription: false }, limited);
    assert.equal(limited.rows.length, 4);
    assert.equal(l.summary.stop_reason, 'charge_limit');
  });
});

test('status message of a run that ended at its timeout', () => {
  assert.equal(runTimeoutMessage(146, 300),
    '146 of up to 300 jobs delivered: the run reached its timeout. Only delivered jobs are charged. For the rest, raise the run timeout or lower maxResults.');
});
