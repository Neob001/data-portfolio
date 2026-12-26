// Himalayas (aggregator source): normalizer, the separate index part (manifest.agg) and the opt-in read path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { runFeed, fetchBoard, streamShardLines } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { himalayasJob, AGGREGATOR_SOURCES, ATS_LIST, SWITCHED_OFF_ATS, HIMALAYAS_API, apiUrlFor, companyTitleKey } from '../src/core/transform.js';
import { IndexWriter } from '../src/core/index_writer.js';
import { withAggregators, selectShards } from '../src/core/index_format.js';
import { fakeNetwork, sink, FIXTURE_BOARDS, load } from './helpers.mjs';

const FX = load('himalayas_jobs.json');
const NOW = Date.parse('2026-12-04T03:00:00Z'); // the day after the fixture was read
const jobsOf = (now = NOW) => FX.jobs.map((j) => himalayasJob(j, { now })).filter(Boolean)
  .map((j) => ({ ...j, source_url: HIMALAYAS_API, fetched_at: new Date(now).toISOString() }));

test('himalayasJob: fields, links per their API terms, remote, expiry', () => {
  const jobs = jobsOf();
  assert.equal(jobs.length, FX.jobs.length);
  const j = jobs.find((x) => x.salary_min);
  assert.equal(j.ats, 'himalayas');
  assert.match(j.job_id, /^himalayas:[a-z0-9-]+:[a-z0-9-]+$/);
  assert.equal(j.company_board, j.job_id.split(':')[1]);
  assert.equal(j.job_url, `https://himalayas.app/companies/${j.company_board}/jobs/${j.job_id.split(':')[2]}`);
  assert.equal(j.apply_url, `${j.job_url}?utm_source=api`); // applicationLink, as their terms require
  assert.equal(j.workplace_type, 'remote');
  assert.equal(j.remote, true);
  assert.deepEqual([j.salary_min, j.salary_max, j.salary_currency, j.salary_period], [1600, 2600, 'USD', 'month']);
  assert.equal(j.employment_type, 'contract');
  assert.equal(j.seniority_hint, 'mid');
  assert.equal(j.posted_at, '2026-12-03T14:46:23.000Z');
  assert.ok(j.locations.length >= 1 && j.country_codes.length >= 1);
  assert.ok(j.description_text.length > 200 && !/<p>|<strong>/.test(j.description_text));
  // No restriction = worldwide; a job without salary numbers carries no period either.
  const open = jobs.find((x) => x.locations.includes('Worldwide'));
  assert.ok(open);
  assert.deepEqual([open.salary_min, open.salary_period], [null, null]);
  // Expired, or not a Himalayas job page: dropped.
  assert.equal(jobsOf(Date.parse('2027-03-01T00:00:00Z')).length, 0);
  assert.equal(himalayasJob({ ...FX.jobs[0], guid: 'https://example.com/jobs/1' }), null);
  assert.equal(himalayasJob({ ...FX.jobs[0], title: '' }), null);
  // An employer-board platform list stays what it was.
  assert.ok(!ATS_LIST.includes('himalayas') && AGGREGATOR_SOURCES.includes('himalayas'));
  assert.equal(apiUrlFor({ ats: 'himalayas', token: 'x' }), HIMALAYAS_API);
});

async function build(dir, { agg = true, extraBoard = null } = {}) {
  const builtAt = new Date(NOW);
  const net = fakeNetwork();
  const writer = await new IndexWriter(dir, { builtAt }).open();
  if (agg) await writer.addAggregated('himalayas', jobsOf().slice(0, 3)); // before the boards: order must not matter
  for (const b of FIXTURE_BOARDS) {
    const r = await fetchBoard(b, { fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => builtAt });
    await writer.addBoard(b, r.company_name, r.jobs);
  }
  if (extraBoard) await writer.addBoard(extraBoard.board, extraBoard.name, extraBoard.jobs);
  if (agg) {
    await writer.addAggregated('himalayas', [...jobsOf().slice(3), jobsOf()[0]]); // one job listed twice
    await writer.addAggregated('himalayas', [], { complete: true, pages: 1 });
  }
  return writer.finish();
}
const unpack = (buf, file) => (file.endsWith('.br') ? brotliDecompressSync(buf) : gunzipSync(buf)).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));

test('index: Himalayas jobs live in manifest.agg only; employer shards and directory are byte-for-byte unchanged', async () => {
  const a = await mkdtemp(join(tmpdir(), 'him-a-'));
  const b = await mkdtemp(join(tmpdir(), 'him-b-'));
  try {
    const plain = await build(a, { agg: false });
    const m = await build(b);
    assert.deepEqual(m.shards, plain.shards);
    assert.equal(m.jobs, plain.jobs);
    assert.deepEqual(m.ats_counts, plain.ats_counts);
    assert.ok((await readFile(join(a, 'directory.json.gz'))).equals(await readFile(join(b, 'directory.json.gz'))));
    for (const s of m.shards) assert.ok((await readFile(join(a, s.file))).equals(await readFile(join(b, s.file))), s.file);
    assert.equal(plain.agg, undefined);

    const h = m.agg.himalayas;
    assert.equal(h.jobs, FX.jobs.length);
    assert.equal(h.jobs_read, FX.jobs.length + 1);
    assert.equal(h.duplicates_within_source, 1);
    assert.equal(h.duplicates_of_employer_boards, 0);
    assert.deepEqual([h.complete, h.pages], [true, 1]);
    assert.equal(h.desc.length, 1);
    assert.equal(h.shards.reduce((n, s) => n + s.jobs, 0), h.jobs);
    for (const s of h.shards) assert.equal(s.ats, 'himalayas');
    const lines = unpack(await readFile(join(b, h.shards[0].file)), h.shards[0].file);
    assert.deepEqual(Object.keys(lines[0]._boards), ['himalayas:*']);
    const rec = lines[1];
    assert.equal(rec.d, 0);
    assert.equal(rec.description_text, undefined); // slim: the text is in the description block
    assert.ok(rec.apply_url.endsWith('?utm_source=api') && rec.kw.length > 0);
    const desc = unpack(await readFile(join(b, h.desc[0])), h.desc[0]);
    assert.equal(desc.length, h.jobs);
    assert.ok(desc.every(([id, text]) => id.startsWith('himalayas:') && text.length > 100));
    assert.deepEqual(desc.map(([id]) => id).sort(), lines.slice(1).map((r) => r.job_id).sort());

    // withAggregators: opt-in view; default view is the plain manifest.
    assert.equal(withAggregators(m, []), m);
    const view = withAggregators(m, ['himalayas']);
    assert.equal(view.shards.length, m.shards.length + h.shards.length);
    assert.equal(view.jobs, m.jobs + h.jobs);
    assert.deepEqual(selectShards(view, { ats: ['himalayas'] }, { now: NOW }), h.shards.map((_, i) => m.shards.length + i));
  } finally { await rm(a, { recursive: true, force: true }); await rm(b, { recursive: true, force: true }); }
});

test('index: a Himalayas job whose company + title an employer board has is left out, whatever its location text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'him-c-'));
  try {
    const twin = jobsOf()[1];
    const employer = { ...twin, ats: 'greenhouse', company_board: 'twinco', job_id: 'greenhouse:twinco:1', locations: ['Remote - anywhere'],
      job_url: 'https://job-boards.greenhouse.io/twinco/jobs/1', apply_url: 'https://job-boards.greenhouse.io/twinco/jobs/1' };
    employer.title = `${twin.title} (REMOTE)`; // workplace words in a title do not make it another job
    assert.equal(companyTitleKey(employer), companyTitleKey(twin));
    assert.notEqual(companyTitleKey({ ...twin, title: `Senior ${twin.title}` }), companyTitleKey(twin));
    const m = await build(dir, { extraBoard: { board: { ats: 'greenhouse', token: 'twinco' }, name: twin.company_name, jobs: [employer] } });
    const h = m.agg.himalayas;
    assert.equal(h.duplicates_of_employer_boards, 1);
    assert.equal(h.jobs_of_covered_employers, 0);
    assert.equal(h.jobs, FX.jobs.length - 1);
    const ids = (await Promise.all(h.shards.map(async (s) => unpack(await readFile(join(dir, s.file)), s.file).slice(1)))).flat().map((r) => r.job_id);
    assert.ok(!ids.includes(twin.job_id));
    // The employer copy carries no trace of the left-out one.
    const all = (await Promise.all(m.shards.map(async (s) => unpack(await readFile(join(dir, s.file)), s.file).slice(1)))).flat();
    assert.deepEqual(all.find((r) => r.job_id === 'greenhouse:twinco:1').duplicate_sources ?? [], []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

async function search(dir, input, deps = {}) {
  const out = sink();
  const read = [];
  const net = fakeNetwork();
  const summary = await runFeed(normalizeInput(input), {
    ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {},
    streamShardLines: (base, rel) => { read.push(rel); return streamShardLines(base, rel); },
    fetchJson: net.fetchJson, fetchText: async () => { throw new Error('no pages in search mode'); }, ...deps,
  });
  return { summary, rows: out.rows, charges: out.charges, read, calls: net.calls };
}

test('search: an Actor that did not opt in never reads Himalayas files; one that did gets schema-valid rows with descriptions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'him-d-'));
  try {
    const m = await build(dir);
    const off = await search(dir, { maxResults: 100 });
    assert.ok(off.rows.length > 0 && off.rows.every((r) => r.ats !== 'himalayas'));
    assert.ok(off.read.every((f) => !f.includes('himalayas')));
    assert.equal(off.summary.index_jobs, m.jobs);
    assert.equal((await search(dir, { ats: ['himalayas'] })).rows.length, 0);

    const on = await search(dir, { maxResults: 100 }, { aggregators: ['himalayas'] });
    const him = on.rows.filter((r) => r.ats === 'himalayas');
    assert.equal(him.length, FX.jobs.length);
    assert.equal(on.rows.length, off.rows.length + him.length);
    assert.equal(on.charges, on.rows.length);
    assert.equal(on.summary.index_jobs, m.jobs + FX.jobs.length);
    assert.equal(on.summary.description_blocks_fetched, 1);
    assert.ok(on.calls.every((u) => !u.includes('himalayas')), 'no request to Himalayas at run time');
    for (const r of him) {
      assert.equal(r.description_status, 'included');
      assert.ok(r.description_text.length > 100);
      assert.equal(r.source_url, HIMALAYAS_API);
      assert.equal(r.fetched_at, new Date(NOW).toISOString());
      assert.match(r.apply_url, /^https:\/\/himalayas\.app\/companies\/.+\?utm_source=api$/);
      assert.equal(r.remote, true);
      assert.ok(!('d' in r) && !('kw' in r));
    }
    assert.equal(him.find((r) => r.salary_min).seniority, 'mid'); // seniority_hint backs up the title rules

    // Filters: platform, keyword (title or description vocabulary), company, no description requested.
    const only = await search(dir, { ats: ['himalayas'], includeDescription: false }, { aggregators: ['himalayas'] });
    assert.equal(only.rows.length, FX.jobs.length);
    assert.ok(only.read.every((f) => f.includes('himalayas')) && only.read.every((f) => !f.startsWith('desc/')));
    assert.ok(only.rows.every((r) => r.description_status === 'not_requested' && r.description_text === null && r.description_snippet));
    const kw = await search(dir, { keywords: ['devops'] }, { aggregators: ['himalayas'] });
    assert.ok(kw.rows.some((r) => r.ats === 'himalayas' && /devops/i.test(r.title)));
    const co = await search(dir, { companies: ['GoFasti'] }, { aggregators: ['himalayas'] });
    assert.deepEqual(co.rows.map((r) => r.company_name), ['GoFasti']);
    const none = await search(dir, { ats: ['greenhouse'] }, { aggregators: ['himalayas'] });
    assert.ok(none.rows.length > 0 && none.rows.every((r) => r.ats === 'greenhouse'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('search: a missing description block still delivers the row (description unavailable), nothing crashes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'him-e-'));
  try {
    const m = await build(dir);
    await rm(join(dir, m.agg.himalayas.desc[0]));
    const r = await search(dir, { ats: ['himalayas'] }, { aggregators: ['himalayas'] });
    assert.equal(r.rows.length, FX.jobs.length);
    assert.ok(r.rows.every((x) => x.description_status === 'unavailable'));
    assert.equal(r.summary.description_blocks_failed, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Jobs Feed no longer opts in (owner 2026-12-16); a saved input with ats "himalayas" is still valid', async () => {
  const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.doesNotMatch(await read('src/main.js'), /aggregators:/);
  const input = JSON.parse(await read('INPUT_SCHEMA.json')).properties.ats.items;
  // a platform that is switched off (SWITCHED_OFF_ATS) is not offered in the input form until it is switched on
  assert.deepEqual(input.enum, [...ATS_LIST.filter((a) => !SWITCHED_OFF_ATS.has(a)), ...AGGREGATOR_SOURCES]);
  assert.equal(input.enumTitles.length, input.enum.length);
  assert.match(input.enumTitles.at(-1), /no longer included/);
  assert.doesNotMatch(await read('README.md'), /\| Himalayas \|/);
});

test('search without opt-in, index with or without the Himalayas part: ats ["himalayas"] returns nothing and reads nothing live', async () => {
  for (const agg of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'him-off-'));
    try {
      await build(dir, { agg });
      const only = await search(dir, { ats: ['himalayas'] });
      assert.equal(only.rows.length, 0);
      assert.equal(only.summary.used_fallback ?? false, false);
      const mixed = await search(dir, { ats: ['himalayas', 'greenhouse'] });
      assert.ok(mixed.rows.length > 0 && mixed.rows.every((r) => r.ats === 'greenhouse'));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('index: every Himalayas job of a company whose own board is in the index is left out, also under another title', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'him-d-'));
  try {
    const twin = jobsOf()[1];
    const sameCompany = jobsOf().filter((j) => j.company_name === twin.company_name).length;
    // The employer's board has one job under a title Himalayas does not list, and writes its name with a legal suffix.
    const employer = { ...twin, ats: 'greenhouse', company_board: 'twinco', company_name: `${twin.company_name}, Inc.`, job_id: 'greenhouse:twinco:2',
      title: 'Office Manager', job_url: 'https://job-boards.greenhouse.io/twinco/jobs/2', apply_url: 'https://job-boards.greenhouse.io/twinco/jobs/2' };
    const m = await build(dir, { extraBoard: { board: { ats: 'greenhouse', token: 'twinco' }, name: employer.company_name, jobs: [employer] } });
    const h = m.agg.himalayas;
    assert.deepEqual([h.duplicates_of_employer_boards, h.jobs_of_covered_employers], [0, sameCompany]);
    assert.equal(h.jobs, FX.jobs.length - sameCompany);
    const rows = (await Promise.all(h.shards.map(async (s) => unpack(await readFile(join(dir, s.file)), s.file).slice(1)))).flat();
    assert.ok(rows.length > 0 && rows.every((r) => r.company_name !== twin.company_name));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
