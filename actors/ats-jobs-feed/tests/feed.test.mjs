import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { runFeed, fetchBoard, streamShardLines, readIndexFile, openIndex, FALLBACK_BOARDS, INDEX_BASE_URL, companyNameFromTitle } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { parseBoardRef } from '../src/core/transform.js';
import { SHARD_MAX_BYTES } from '../src/core/index_writer.js';
import { selectShards, AGE_BANDS } from '../src/core/index_format.js';
import { createTracker } from '../src/lib/incremental.js';
import { fakeNetwork, sink, FIXTURE_BOARDS, NOW, assertMatchesSchema, buildIndex } from './helpers.mjs';

const TOTAL_FIXTURE_JOBS = 11;

async function live(input, { chargeLimit, extra, tracker } = {}) {
  const net = fakeNetwork(extra);
  const out = sink({ chargeLimit });
  const opts = normalizeInput({ companyUrls: FIXTURE_BOARDS.map((b) => `${b.ats}:${b.token}`), ...input });
  const summary = await runFeed(opts, { ...out, fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, tracker, hostGaps: {} });
  return { summary, rows: out.rows, charges: out.charges, calls: net.calls };
}

async function search(dir, input, { tracker, chargeLimit, spy, extra } = {}) {
  const out = sink({ chargeLimit });
  const read = [];
  const net = fakeNetwork(extra);
  const summary = await runFeed(normalizeInput(input), {
    ...out,
    indexBaseUrl: pathToFileURL(dir).href,
    tracker,
    now: () => NOW,
    hostGaps: {},
    streamShardLines: (base, rel) => { read.push(rel); return (spy || streamShardLines)(base, rel); },
    fetchJson: net.fetchJson, // only used for on-demand descriptions in search mode
    fetchText: async () => { throw new Error('search mode never needs board pages'); },
  });
  return { summary, rows: out.rows, charges: out.charges, read, calls: net.calls };
}

const readShard = async (dir, file) => {
  const buf = await readFile(join(dir, file));
  return (file.endsWith('.br') ? brotliDecompressSync(buf) : gunzipSync(buf)).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
};

test('live mode: all fixture boards, schema-valid rows, one charge per row, newest first', async () => {
  const { summary, rows, charges } = await live({});
  assert.equal(rows.length, TOTAL_FIXTURE_JOBS);
  assert.equal(charges, rows.length, 'exactly one job-result charge per delivered row');
  assert.equal(summary.charged_events, rows.length);
  assert.equal(summary.boards_ok, 5);
  const posted = rows.map((r) => r.posted_at);
  assert.deepEqual(posted, [...posted].sort().reverse());
  const lever = rows.find((r) => r.ats === 'lever');
  assert.equal(lever.company_name, 'Shield AI', 'Lever company name from the hosted board title');
  assert.equal(rows.find((r) => r.ats === 'ashby').company_name, 'Ramp');
  assert.equal(lever.source_url, 'https://api.lever.co/v0/postings/shieldai?mode=json');
  assert.equal(lever.fetched_at, new Date(NOW).toISOString());
  assert.equal(new Set(rows.map((r) => r.job_id)).size, rows.length);
});

test('live mode: a failing board is reported and skipped; the rest still deliver', async () => {
  const net = fakeNetwork();
  const out = sink();
  const summary = await runFeed(normalizeInput({ companyUrls: ['greenhouse:gitlab', 'https://jobs.lever.co/doesnotexist'] }), {
    ...out, fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, hostGaps: {},
  });
  assert.equal(out.rows.length, 3);
  assert.equal(summary.boards_failed, 1);
  assert.deepEqual(summary.failed_boards, [{ board: 'lever:doesnotexist', status: 404, failure_class: 'http_error' }]);
});

test('charge decisions: maxResults, charge limit, no charge without rows, description toggle', async () => {
  const capped = await live({ maxResults: 4 });
  assert.equal(capped.rows.length, 4);
  assert.equal(capped.charges, 4);
  assert.equal(capped.summary.stop_reason, 'max_results');

  const limited = await live({}, { chargeLimit: 3 });
  assert.equal(limited.rows.length, 3, 'stops right after eventChargeLimitReached');
  assert.equal(limited.charges, 3);
  assert.equal(limited.summary.stop_reason, 'charge_limit');

  const none = await live({ keywords: ['astronaut underwater basket weaving'] });
  assert.equal(none.rows.length, 0);
  assert.equal(none.charges, 0, 'nothing matched -> nothing charged (no start fee)');
  assert.equal(none.summary.stop_reason, 'exhausted');

  const lean = await live({ includeDescription: false });
  assert.ok(lean.rows.every((r) => r.description_text === null && r.description_snippet));
});

test('live mode dedupes the same opening listed on two ATS boards', async () => {
  const gh = JSON.parse(await readFile(new URL('../golden/greenhouse_jobs.json', import.meta.url), 'utf8'));
  const copy = structuredClone(gh);
  copy.jobs = copy.jobs.slice(0, 1).map((j) => ({ ...j, id: 999, absolute_url: 'https://job-boards.greenhouse.io/gitlab2/jobs/999' }));
  const net = fakeNetwork({ 'https://boards-api.greenhouse.io/v1/boards/gitlab2/jobs?content=true': () => copy });
  const { rows, pushData, charge } = sink();
  await runFeed(normalizeInput({ companyUrls: ['greenhouse:gitlab', 'greenhouse:gitlab2'] }), { pushData, charge, fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, hostGaps: {} });
  assert.equal(rows.length, 3);
  const kept = rows.find((r) => r.title === 'AI Engineer');
  assert.equal(kept.duplicate_sources.length, 1);
});

test('index builder: slim brotli-sharded index with manifest, directory and cross-ATS dedupe', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    const twin = { ...(await live({ companyUrls: ['greenhouse:gitlab'] })).rows[0] };
    const dup = { ...twin, job_id: 'ashby:gitlab:dup-1', ats: 'ashby', company_board: 'gitlab', description_text: null, description_snippet: null };
    const manifest = await buildIndex(dir, { extraJobs: [dup] });
    assert.equal(manifest.format, 2);
    assert.equal(manifest.jobs_before_dedupe, TOTAL_FIXTURE_JOBS + 1);
    assert.equal(manifest.jobs, TOTAL_FIXTURE_JOBS, 'duplicate collapsed');
    assert.equal(manifest.boards, 5, 'the dup-only board kept no jobs, so it is not in the directory');
    assert.deepEqual(Object.keys(manifest.ats_counts).sort(), ['ashby', 'greenhouse', 'lever', 'recruitee', 'workable']);
    assert.equal(manifest.codec, 'brotli');
    for (const s of manifest.shards) {
      assert.ok(s.bytes <= SHARD_MAX_BYTES);
      assert.ok(s.file.endsWith('.jsonl.br'));
      assert.ok(s.band >= 0 && s.band < AGE_BANDS.length);
      const [header, ...lines] = await readShard(dir, s.file);
      assert.ok(header._boards, 'first line is the board header');
      assert.equal(lines.length, s.jobs);
      for (const j of lines) {
        assert.equal(j.ats, s.ats);
        assert.ok(header._boards[`${j.ats}:${j.company_board}`], 'every job has its board in the header');
        assert.equal(j.description_text, undefined, 'no full descriptions in the slim index');
        assert.equal(typeof j.kw, 'string');
        assert.ok(j.kw.length <= 500);
        assert.ok(j.description_snippet.length <= 300);
      }
      const boards = lines.map((j) => j.company_board);
      assert.deepEqual(boards, [...boards].sort(), 'grouped by board for compression');
    }
    const directory = JSON.parse(gunzipSync(await readFile(join(dir, 'directory.json.gz'))).toString('utf8'));
    assert.deepEqual(directory.find((d) => d[0] === 'lever').slice(0, 4), ['lever', 'shieldai', 'Shield AI', 2]);
    const all = await search(dir, { includeDescription: false });
    const kept = all.rows.find((r) => r.job_id === twin.job_id);
    assert.deepEqual(kept.duplicate_sources, ['ashby:gitlab:dup-1']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('search mode over a local index: same rows as live, shard pruning by ats / date / company', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    const manifest = await buildIndex(dir);
    const all = await search(dir, { maxResults: 1000 });
    assert.equal(all.rows.length, TOTAL_FIXTURE_JOBS);
    assert.equal(all.charges, TOTAL_FIXTURE_JOBS);
    assert.equal(all.summary.index_built_at, manifest.built_at);
    const liveRows = (await live({ maxResults: 1000 })).rows;
    const strip = (r) => { const { fetched_at, ...x } = r; return x; };
    const byId = (rows) => Object.fromEntries(rows.map((r) => [r.job_id, strip(r)]));
    assert.deepEqual(byId(all.rows), byId(liveRows), 'index + on-demand description reproduces the live record exactly');
    assert.ok(all.rows.every((r) => r.description_status === 'included'));
    assert.equal(all.calls.length, 5, 'one live API call per board, however many of its jobs are delivered');
    for (const r of all.rows) assertMatchesSchema(r);
    const posted = all.rows.map((r) => r.posted_at);

    const lean = await search(dir, { maxResults: 1000, includeDescription: false });
    assert.equal(lean.calls.length, 0, 'no ATS calls without descriptions');
    assert.ok(lean.rows.every((r) => r.description_text === null && r.description_status === 'not_requested' && r.description_snippet));
    assert.equal(lean.charges, TOTAL_FIXTURE_JOBS);
    void posted;

    const onlyLever = await search(dir, { ats: ['lever'] });
    assert.ok(onlyLever.rows.every((r) => r.ats === 'lever') && onlyLever.rows.length === 2);
    assert.ok(onlyLever.read.every((f) => f.includes('/lever-')), `read only lever shards: ${onlyLever.read}`);

    const recent = await search(dir, { postedWithinDays: 3 });
    assert.deepEqual(recent.rows.map((r) => r.job_id), ['recruitee:channable:2751915']);
    assert.ok(recent.read.length < manifest.shards.length, 'older date bands skipped without download');

    const company = await search(dir, { companies: ['Blueground'] });
    assert.equal(company.rows.length, 2);
    assert.ok(company.read.every((f) => f.includes('/workable-')));

    const unknown = await search(dir, { companies: ['Not Indexed Co'] });
    assert.equal(unknown.rows.length, 0);
    assert.equal(unknown.read.length, 0);

    const title = await search(dir, { keywords: ['platform'], keywordScope: 'title', includeDescription: false });
    const deep = await search(dir, { keywords: ['platform'], includeDescription: false });
    assert.ok(title.rows.every((r) => /platform/i.test(r.title)));
    assert.ok(deep.rows.length > title.rows.length, 'description scope finds jobs whose title lacks the word');

    const first = await search(dir, { maxResults: 2 });
    assert.equal(first.rows.length, 2);
    assert.equal(first.summary.stop_reason, 'max_results');
    assert.equal(first.rows[0].job_id, 'recruitee:channable:2751915', 'newest band is streamed first');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('selectShards orders newest band first and prunes by ats and cutoff', () => {
  const manifest = { shards: [
    { ats: 'lever', band: 3, part: 0, posted_to: '2026-09-10' },
    { ats: 'greenhouse', band: 0, part: 0, posted_to: '2026-09-21' },
    { ats: 'greenhouse', band: 8, part: 0, posted_to: '2025-09-18' },
    { ats: 'ashby', band: 0, part: 1, posted_to: '2026-09-21' },
    { ats: 'ashby', band: 0, part: 0, posted_to: '2026-09-21' },
  ] };
  assert.deepEqual(selectShards(manifest, { ats: [] }), [4, 3, 1, 0, 2]);
  assert.deepEqual(selectShards(manifest, { ats: ['greenhouse'] }), [1, 2]);
  assert.deepEqual(selectShards(manifest, { ats: [], postedWithinDays: 7 }, { now: NOW }), [4, 3, 1]);
  assert.deepEqual(selectShards(manifest, { ats: [] }, { since: '2026-09-01' }), [4, 3, 1, 0]);
});

test('incremental (sinceLastRun): second pass returns 0 rows and charges 0; a new job is picked up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    await buildIndex(dir);
    let cursor = null; // what loadTracker would persist in the named key-value store
    const pass = async (input = {}) => {
      const tracker = createTracker(cursor);
      const r = await search(dir, { sinceLastRun: true, maxResults: 1000, includeDescription: false, ...input }, { tracker });
      const next = tracker.next({ truncated: r.summary.stop_reason !== 'exhausted', runSince: tracker.since });
      if (next) cursor = next;
      return r;
    };
    const p1 = await pass();
    assert.equal(p1.rows.length, TOTAL_FIXTURE_JOBS);
    assert.equal(p1.charges, TOTAL_FIXTURE_JOBS);
    const p2 = await pass();
    assert.equal(p2.rows.length, 0);
    assert.equal(p2.charges, 0);
    assert.ok(p2.summary.skipped_seen > 0 || p2.read.length === 0);

    // A new posting appears in tomorrow's index.
    const fresh = { ...p1.rows[0], job_id: 'greenhouse:gitlab:1234', title: 'Brand New Role', posted_at: new Date(NOW - 3600000).toISOString(), job_url: 'https://job-boards.greenhouse.io/gitlab/jobs/1234', apply_url: 'https://job-boards.greenhouse.io/gitlab/jobs/1234' };
    await buildIndex(dir, { extraJobs: [fresh] });
    const p3 = await pass();
    assert.deepEqual(p3.rows.map((r) => r.job_id), ['greenhouse:gitlab:1234']);
    assert.equal(p3.charges, 1);
    const p4 = await pass();
    assert.equal(p4.charges, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('incremental with a truncated first run delivers the remainder next time, never a repeat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    await buildIndex(dir);
    let cursor = null;
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      const tracker = createTracker(cursor);
      const r = await search(dir, { sinceLastRun: true, maxResults: 5, includeDescription: false }, { tracker });
      const next = tracker.next({ truncated: r.summary.stop_reason !== 'exhausted', runSince: tracker.since });
      if (next) cursor = next;
      seen.push(...r.rows.map((x) => x.job_id));
    }
    assert.equal(seen.length, TOTAL_FIXTURE_JOBS);
    assert.equal(new Set(seen).size, TOTAL_FIXTURE_JOBS);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fallback: unreachable index -> live fetch of built-in boards, run still returns rows', async () => {
  const net = fakeNetwork();
  const out = sink();
  const summary = await runFeed(normalizeInput({ keywords: ['engineer'], maxResults: 20 }), {
    ...out,
    indexBaseUrl: pathToFileURL(join(tmpdir(), 'definitely-missing-index')).href,
    fallbackBoards: FIXTURE_BOARDS,
    fetchJson: net.fetchJson,
    fetchText: net.fetchText,
    now: () => NOW,
    hostGaps: {},
    log: () => {},
  });
  assert.equal(summary.used_fallback, true);
  assert.equal(summary.mode, 'fallback_live');
  assert.ok(out.rows.length >= 1);
  assert.equal(out.charges, out.rows.length);

  // A corrupt manifest is treated the same way.
  const bad = await runFeed(normalizeInput({ maxResults: 1 }), {
    ...sink(), indexBaseUrl: 'https://index.invalid', readIndexFile: async () => Buffer.from('{"format":99}'),
    fallbackBoards: FIXTURE_BOARDS, fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, hostGaps: {},
  });
  assert.equal(bad.used_fallback, true);
  assert.equal(bad.rows, 1);
});

test('built-in fallback boards and index URL are well-formed', () => {
  assert.ok(FALLBACK_BOARDS.length >= 8 && FALLBACK_BOARDS.length <= 12);
  for (const b of FALLBACK_BOARDS) assert.deepEqual(parseBoardRef(`${b.ats}:${b.token}`), b);
  assert.equal(new Set(FALLBACK_BOARDS.map((b) => b.ats)).size >= 3, true);
  assert.match(INDEX_BASE_URL, /^https:\/\//);
});

test('company name from hosted board titles', () => {
  assert.equal(companyNameFromTitle('lever', '<title>Shield AI</title>'), 'Shield AI');
  assert.equal(companyNameFromTitle('ashby', '<title>Ramp Jobs</title>'), 'Ramp');
  assert.equal(companyNameFromTitle('ashby', '<title>Jobs</title>'), null);
  assert.equal(companyNameFromTitle('lever', ''), null);
});

test('on-demand descriptions: failed board fetch -> delivered + charged with description_status "unavailable"', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    await buildIndex(dir);
    const down = () => { throw Object.assign(new Error('HTTP 503'), { status: 503, failureClass: 'site_down' }); };
    const r = await search(dir, { ats: ['lever'] }, { extra: { 'https://api.lever.co/v0/postings/shieldai?mode=json': down } });
    assert.equal(r.rows.length, 2);
    assert.equal(r.charges, 2, 'the job itself was delivered, so it is charged');
    assert.ok(r.rows.every((x) => x.description_text === null && x.description_status === 'unavailable'));
    assert.equal(r.summary.description_boards_failed, 1);
    for (const x of r.rows) assertMatchesSchema(x);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on-demand descriptions: a job closed since the index build is skipped and not charged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    await buildIndex(dir);
    const lever = JSON.parse(await readFile(new URL('../golden/lever_postings.json', import.meta.url), 'utf8'));
    const r = await search(dir, { ats: ['lever'] }, { extra: { 'https://api.lever.co/v0/postings/shieldai?mode=json': () => lever.slice(0, 1) } });
    assert.equal(r.rows.length, 1);
    assert.equal(r.charges, 1);
    assert.equal(r.summary.skipped_closed, 1);
    assert.equal(r.rows[0].description_status, 'included');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on-demand descriptions respect per-host pacing (Lever >= 1 s, Workable >= 3 s between calls)', async () => {
  const { hostPacer, HOST_GAP_MS } = await import('../src/core/feed.js');
  assert.equal(HOST_GAP_MS.workable, 3000);
  assert.equal(HOST_GAP_MS.lever, 1000);
  const pace = hostPacer({ workable: 60 });
  const t0 = Date.now();
  await pace('workable'); await pace('workable'); await pace('workable'); await pace('greenhouse');
  assert.ok(Date.now() - t0 >= 110, 'third workable call waits two gaps');
});

test('pacing: unchanged gaps for every platform but Oracle; Oracle is paced per pod and falls back after a refusal', async () => {
  const { hostPacer, HOST_GAP_MS, PER_HOST_GAP_MS, REFUSED_GAP_MS } = await import('../src/core/feed.js');
  // Workday, Lever, Workable, Personio, Teamtailor, JazzHR, Pinpoint: as before this change (owner 2026-12-16: no
  // pacing change that works around refusals; Workday sites do refuse).
  assert.deepEqual(HOST_GAP_MS, { greenhouse: 0, ashby: 0, recruitee: 0, lever: 1000, workable: 3000, workday: 250, personio: 250, teamtailor: 250, jazzhr: 500, pinpoint: 500, oracle: 100, paylocity: 1000 });
  assert.deepEqual(PER_HOST_GAP_MS, { oracle: 250 }, 'one pod never gets more than the 4 request starts a second it could get before');
  assert.deepEqual(REFUSED_GAP_MS, { oracle: 250 });
  const took = async (fn) => { const t0 = Date.now(); await fn(); return Date.now() - t0; };

  // Same pod: the per-pod gap applies. Different pods: only the small gap over all pods.
  const pace = hostPacer({ oracle: 5, workday: 40 }, { oracle: 150 });
  assert.ok(await took(() => Promise.all([pace('oracle', 'a'), pace('oracle', 'a'), pace('oracle', 'a')])) >= 290, 'third call on one pod waits two per-pod gaps');
  const many = await took(() => Promise.all(['b', 'c', 'd', 'e', 'f'].map((h) => pace('oracle', h))));
  assert.ok(many >= 15 && many < 140, `five pods: ${many} ms`);
  // A pod's queue does not hold other pods back.
  const mixed = await took(async () => { const slow = Promise.all([pace('oracle', 'g'), pace('oracle', 'g'), pace('oracle', 'g')]); await pace('oracle', 'h'); return slow.then(() => {}, () => {}) && null; });
  assert.ok(mixed < 140, `another pod started after ${mixed} ms`);
  // A caller that names no pod (Companies Hiring's fallback) keeps the old pace: the per-pod gap over all its calls.
  const blind = hostPacer({ oracle: 5 }, { oracle: 150 });
  assert.ok(await took(() => Promise.all([blind('oracle'), blind('oracle'), blind('oracle')])) >= 290);
  // A platform without a per-host gap ignores the host: one gap over the whole platform, as before.
  assert.ok(await took(() => Promise.all([pace('workday', 'x'), pace('workday', 'y'), pace('workday', 'z')])) >= 75);

  // After a refusal: 250 ms over all pods for the rest of the run; never faster than the platform already was.
  const p2 = hostPacer({ oracle: 5 }, { oracle: 20 });
  p2.slowDown('oracle');
  assert.ok(await took(() => Promise.all([p2('oracle', 'a'), p2('oracle', 'b'), p2('oracle', 'c')])) >= 490, 'different pods now wait the fallback gap');
  const p3 = hostPacer({ oracle: 400, lever: 30 }, {});
  p3.slowDown('oracle'); p3.slowDown('lever');
  assert.ok(await took(() => Promise.all([p3('oracle', 'a'), p3('oracle', 'b')])) >= 390, 'a larger gap stays');
  assert.ok(await took(() => Promise.all([p3('lever'), p3('lever'), p3('lever')])) < 200, 'no fallback gap defined: unchanged');
});

test('EU Lever boards: index header "lever:eu:<token>" -> EU API source_url, fetched_at and descriptions from the EU host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-index-'));
  try {
    const builtAt = new Date(NOW - 86400000);
    const lever = JSON.parse(await readFile(new URL('../golden/lever_postings.json', import.meta.url), 'utf8'));
    const euUrl = 'https://api.eu.lever.co/v0/postings/shieldai?mode=json';
    const net = fakeNetwork({ [euUrl]: () => lever });
    const { IndexWriter } = await import('../src/core/index_writer.js');
    const writer = await new IndexWriter(dir, { builtAt }).open();
    const board = { ats: 'lever', token: 'shieldai', region: 'eu' };
    const r = await fetchBoard(board, { fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => builtAt });
    await writer.addBoard(board, 'Shield AI', r.jobs);
    await writer.finish();
    const out = await search(dir, { ats: ['lever'] }, { extra: { [euUrl]: () => lever } });
    assert.equal(out.rows.length, 2);
    for (const row of out.rows) {
      assert.equal(row.source_url, euUrl);
      assert.equal(row.fetched_at, builtAt.toISOString());
      assert.equal(row.description_status, 'included');
      assertMatchesSchema(row);
    }
    assert.deepEqual(out.calls, [euUrl]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('maxPerCompany: no company exceeds the cap; without it every fixture job is delivered', async () => {
  const all = await live({});
  const capped = await live({ maxPerCompany: 1 });
  const perBoard = (rows) => rows.reduce((m, r) => m.set(r.company_board, (m.get(r.company_board) || 0) + 1), new Map());
  assert.equal(all.rows.length, TOTAL_FIXTURE_JOBS);
  assert.ok([...perBoard(all.rows).values()].some((n) => n > 1), 'fixture must have a company with several jobs');
  assert.ok([...perBoard(capped.rows).values()].every((n) => n === 1));
  assert.equal(capped.rows.length, perBoard(all.rows).size);
  assert.equal(capped.charges, capped.rows.length);
  capped.rows.forEach(assertMatchesSchema);
  assert.throws(() => normalizeInput({ maxPerCompany: 0 }), /maxPerCompany/);
});

test('openIndex waits out a brief manifest.json 404 (nightly publish swaps it), other files fail fast', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    if (String(url).endsWith('/manifest.json') && calls < 3) return new Response('Not Found', { status: 404 });
    if (String(url).endsWith('/manifest.json')) return new Response(JSON.stringify({ format: 2, shards: [] }), { status: 200 });
    return new Response('Not Found', { status: 404 });
  };
  const index = await openIndex({ indexBaseUrl: 'https://index.example' });
  assert.equal(index.manifest.format, 2);
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(readIndexFile('https://index.example', 'shard-0.jsonl.br', { attempts: 3 }), /HTTP 404/);
  assert.equal(calls, 1); // a missing shard is not retried
});

test('per-run fee (P3): only for runs with results, only once the event is priced', async () => {
  const { shouldChargeRunFee } = await import('../src/core/run_fee.js');
  const priced = { 'job-result': 0.005, 'run-with-results': 0.01 };
  assert.equal(shouldChargeRunFee('run-with-results', 20, priced), true);
  assert.equal(shouldChargeRunFee('run-with-results', 0, priced), false, 'empty runs stay free (CLAUDE.md rule 4)');
  assert.equal(shouldChargeRunFee('run-with-results', 20, { 'job-result': 0.005 }), false, 'dormant until the event is in the pricing');
  assert.equal(shouldChargeRunFee('run-with-results', 20, null), false);
  assert.equal(shouldChargeRunFee(null, 20, priced), false, 'other Actors pass no runFeeEvent');
});

test('one job per job_id within a board: Workable per-location repeats are merged', async () => {
  const { mergeSameJobId } = await import('../src/core/transform.js');
  const a = { job_id: 'workable:acme:ABC123', title: 'Engineer', locations: ['Berlin, Germany'], country_codes: ['DE'] };
  const b = { job_id: 'workable:acme:ABC123', title: 'Engineer', locations: ['Paris, France'], country_codes: ['FR'] };
  const c = { job_id: 'workable:acme:XYZ', title: 'Designer', locations: ['Berlin, Germany'], country_codes: ['DE'] };
  const out = mergeSameJobId([a, b, c]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].locations, ['Berlin, Germany', 'Paris, France']);
  assert.deepEqual(out[0].country_codes, ['DE', 'FR']);
  assert.equal(out[1].job_id, 'workable:acme:XYZ');
});
