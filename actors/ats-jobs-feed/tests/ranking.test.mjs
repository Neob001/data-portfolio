import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFeed, expandIndexRecord } from '../src/core/feed.js';
import { normalizeInput } from '../src/core/filters.js';
import { compileRanker, rankCmp, TopK, compileLinePrefilter, rawField } from '../src/core/rank.js';
import { createTracker } from '../src/lib/incremental.js';
import { fakeNetwork, sink, NOW, buildIndex } from './helpers.mjs';

const RAMP_SECURITY = 'ashby:ramp:34413f8d-26bf-4bbc-8ade-eb309a0e2245';

async function search(dir, input, { tracker, topK } = {}) {
  const out = sink();
  const net = fakeNetwork();
  const read = [];
  const summary = await runFeed(normalizeInput(input), {
    ...out, indexBaseUrl: pathToFileURL(dir).href, tracker, topK, now: () => NOW, hostGaps: {}, fetchJson: net.fetchJson,
  });
  return { summary, rows: out.rows, charges: out.charges, calls: net.calls, read };
}

const job = (o) => ({ job_id: 'x:y:1', title: '', department: null, team: null, kw: '', posted_at: '2026-09-01T00:00:00Z', ...o });

test('ranker tiers: all keywords in title >> some in title > department/team > description only', () => {
  const rank = compileRanker(['security', 'engineer'], 'any', 'title_and_description');
  const all = rank(job({ title: 'Security Engineer' }));
  const some = rank(job({ title: 'Platform Engineer', kw: 'security cloud' }));
  const someOnly = rank(job({ title: 'Platform Engineer' }));
  const dept = rank(job({ title: 'Analyst', department: 'Security Engineering' }));
  const desc = rank(job({ title: 'Analyst', kw: 'security teams' }));
  assert.deepEqual(all, { score: 100, matched_in: 'title' });
  assert.deepEqual(some, { score: 70, matched_in: 'title' }, 'one in title, one in the description');
  assert.deepEqual(someOnly, { score: 65, matched_in: 'title' });
  assert.deepEqual(dept, { score: 50, matched_in: 'department' });
  assert.deepEqual(desc, { score: 25, matched_in: 'description' });
  assert.ok(all.score > some.score && some.score > someOnly.score && someOnly.score > dept.score && dept.score > desc.score);
  assert.equal(rank(job({ title: 'Chef', kw: 'kitchen' })), null, 'no keyword anywhere -> filtered out');
});

test('ranker: keywordMatch all, scopes, plurals and no-keyword pass-through', () => {
  const allRank = compileRanker(['python', 'django'], 'all');
  assert.equal(allRank(job({ title: 'Python Developer' })), null);
  assert.deepEqual(allRank(job({ title: 'Python Developer', kw: 'django rest' })), { score: 70, matched_in: 'title' });
  const titleOnly = compileRanker(['sales'], 'any', 'title');
  assert.equal(titleOnly(job({ title: 'Account Executive', department: 'Sales' })), null);
  const titleDept = compileRanker(['sales'], 'any', 'title_and_department');
  assert.deepEqual(titleDept(job({ title: 'Account Executive', department: 'Sales' })), { score: 50, matched_in: 'department' });
  assert.equal(titleDept(job({ title: 'Engineer', kw: 'sales' })), null, 'description is out of scope');
  assert.deepEqual(compileRanker(['designer'])(job({ title: 'Analyst', team: 'Designers' })), { score: 50, matched_in: 'department' });
  assert.deepEqual(compileRanker([])(job({ title: 'x' })), { score: null, matched_in: null });
});

test('rank order: score, then newest posted_at, then job_id; TopK keeps exactly the best k', () => {
  const items = [
    { job_id: 'a', match_score: 30, posted_at: '2026-09-20' },
    { job_id: 'b', match_score: 100, posted_at: '2025-01-01' },
    { job_id: 'c', match_score: 100, posted_at: '2026-01-01' },
    { job_id: 'd', match_score: 65, posted_at: '2026-09-24' },
    { job_id: 'e', match_score: 100, posted_at: '2026-01-01' },
  ];
  assert.deepEqual([...items].sort(rankCmp).map((x) => x.job_id), ['c', 'e', 'b', 'd', 'a']);
  const top = new TopK(3);
  for (const x of items) top.push(x);
  assert.deepEqual(top.sorted().map((x) => x.job_id), ['c', 'e', 'b']);
  assert.equal(top.dropped, 2);
});

test('search mode ranks by relevance across all shards: an old title match beats newer description matches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-rank-'));
  try {
    await buildIndex(dir);
    const r = await search(dir, { keywords: ['security', 'engineer'], includeDescription: false, maxResults: 100 });
    assert.ok(r.rows.length >= 4);
    assert.equal(r.rows[0].job_id, RAMP_SECURITY, 'both words in the title, although it is among the oldest postings');
    assert.equal(r.rows[0].match_score, 100);
    assert.equal(r.rows[0].matched_in, 'title');
    for (let i = 1; i < r.rows.length; i += 1) {
      const [a, b] = [r.rows[i - 1], r.rows[i]];
      assert.ok(a.match_score > b.match_score || (a.match_score === b.match_score && a.posted_at >= b.posted_at), `${a.job_id} before ${b.job_id}`);
    }
    const tiers = r.rows.map((x) => ['title', 'department', 'description'].indexOf(x.matched_in));
    assert.deepEqual(tiers, [...tiers].sort((x, y) => x - y), 'title matches first, then department, then description');
    assert.equal(r.summary.ranking, 'relevance');
    assert.equal(r.summary.shards_read, r.summary.shards_total, 'ranking reads every needed shard');

    // A tiny K forces several passes; the delivered order must be identical.
    const paged = await search(dir, { keywords: ['security', 'engineer'], includeDescription: false, maxResults: 100 }, { topK: 2 });
    assert.deepEqual(paged.rows.map((x) => x.job_id), r.rows.map((x) => x.job_id));
    assert.ok(paged.summary.ranking_passes > 1);

    const capped = await search(dir, { keywords: ['security', 'engineer'], includeDescription: false, maxResults: 2 });
    assert.deepEqual(capped.rows.map((x) => x.job_id), r.rows.slice(0, 2).map((x) => x.job_id));
    assert.equal(capped.charges, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ranked runs fetch live descriptions only for the delivered jobs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-rank-'));
  try {
    await buildIndex(dir);
    const r = await search(dir, { keywords: ['security', 'engineer'], maxResults: 1 });
    assert.deepEqual(r.rows.map((x) => x.job_id), [RAMP_SECURITY]);
    assert.equal(r.rows[0].description_status, 'included');
    assert.deepEqual(r.calls, ['https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('without keywords: newest first, match_score and matched_in are null', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-rank-'));
  try {
    await buildIndex(dir);
    const r = await search(dir, { includeDescription: false, maxResults: 100 });
    const posted = r.rows.map((x) => x.posted_at);
    assert.deepEqual(posted, [...posted].sort().reverse());
    assert.ok(r.rows.every((x) => x.match_score === null && x.matched_in === null));
    assert.equal(r.summary.ranking, 'newest');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sinceLastRun dedupe applies before ranking: a second ranked run delivers and charges nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-rank-'));
  try {
    await buildIndex(dir);
    let cursor = null;
    const pass = async () => {
      const tracker = createTracker(cursor);
      const r = await search(dir, { keywords: ['engineer'], sinceLastRun: true, includeDescription: false, maxResults: 3 }, { tracker });
      const next = tracker.next({ truncated: r.summary.stop_reason !== 'exhausted', runSince: tracker.since });
      if (next) cursor = next;
      return r;
    };
    const seen = [];
    for (let i = 0; i < 4; i += 1) seen.push(...(await pass()).rows.map((x) => x.job_id));
    assert.equal(new Set(seen).size, seen.length, 'never a repeat');
    const all = await search(dir, { keywords: ['engineer'], includeDescription: false, maxResults: 100 });
    assert.deepEqual(new Set(seen), new Set(all.rows.map((x) => x.job_id)), 'truncated ranked runs eventually deliver everything');
    const again = await pass();
    assert.equal(again.charges, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('live mode ranks too', async () => {
  const net = fakeNetwork();
  const out = sink();
  await runFeed(normalizeInput({ companyUrls: ['ashby:ramp', 'greenhouse:gitlab'], keywords: ['security', 'engineer'], includeDescription: false }), {
    ...out, fetchJson: net.fetchJson, fetchText: net.fetchText, now: () => NOW, hostGaps: {},
  });
  assert.equal(out.rows[0].job_id, RAMP_SECURITY);
  assert.ok(out.rows.every((x, i) => i === 0 || out.rows[i - 1].match_score >= x.match_score));
});

// ------------------------------------------------------------------ raw-line prefilter
// The prefilter may keep a line the ranker then rejects; it must never drop one the ranker accepts.
const slim = (o) => ({
  job_id: 'greenhouse:acme:1', title: 'Analyst', company_name: 'Acme', company_board: 'acme', ats: 'greenhouse', department: null,
  team: null, locations: ['Berlin, Germany'], posted_at: '2026-09-01T00:00:00.000Z', job_url: 'https://example.com/jobs/1',
  description_snippet: 'We build things.', duplicate_sources: [], kw: '', ...o,
});
const PREFILTER_BOARDS = {
  'greenhouse:acme': { t: 'acme', f: '2026-09-19T00:00:00Z', kw: 'kubernetes payroll nurses' },
  'personio:eu:nord': { t: 'Nord', r: 'eu', f: '2026-09-19T00:00:00Z', kw: 'pflege' },
  'himalayas:*': { f: '2026-09-19T00:00:00Z' },
};
const PREFILTER_JOBS = [
  slim({ title: 'Registered Nurse (ICU)' }),
  slim({ title: 'NURSE PRACTITIONER' }),
  slim({ title: 'Analyst', department: 'Nursing', team: 'Night shift' }),
  slim({ title: 'Analyst', kw: 'hospital nurses ward' }),
  slim({ title: 'Analyst' }), // only the board's shared words can match
  slim({ title: 'Analyst', company_board: 'Nord', ats: 'personio' }),
  slim({ title: 'Analyst', company_board: 'other', ats: 'lever', kw: 'finance' }),
  slim({ title: 'Ingénieur Logiciel', department: 'Développement' }),
  slim({ title: 'Inge\u0301nieur systèmes' }), // decomposed accent
  slim({ title: 'Senior C++ Developer', kw: 'c# .net' }),
  slim({ title: 'Head of "People" \\ Culture', kw: 'python' }), // escapes in the title: must be kept
  slim({ title: 'Staff Engineer\u2028Platform', kw: 'python django' }),
  slim({ title: 'Ｆullwidth Ｅngineer ﬁnance' }), // NFKD turns these into plain letters
  slim({ title: 'Software Engineer, AI', department: 'R&D', kw: 'machine learning llm' }),
  slim({ title: 'Maintenance Technician', kw: 'repairs' }),
  slim({ title: 'Account Executive', department: 'Sales', team: 'Enterprise', kw: 'quota saas' }),
  slim({ title: 'Data Engineer', kw: 'python kubernetes airflow' }),
  slim({ title: 'Krankenpfleger (m/w/d)', department: 'Pflege' }),
  slim({ title: 'Full-Stack Developer', kw: 'fullstack react' }),
  slim({ title: 'Analyst', department: 'Nursing', kw: undefined }), // no kw key at all
  slim({ title: 'Analyst', department: 'Nursing "A" ward', team: 'Zebra \\ crossing' }), // escapes outside the title
  slim({ title: 'Kitchen Porter', job_id: 'himalayas:x:9', ats: 'himalayas', company_board: 'x', kw: 'dishes nurse' }),
];
const PREFILTER_KEYWORDS = [
  ['nurse'], ['Nurse', 'pflege'], ['ingenieur'], ['ingénieur'], ['développement'], ['c++'], ['c#'], ['.net'], ['ai'], ['r&d'],
  ['software engineer'], ['head of'], ['people'], ['python', 'kubernetes'], ['python', 'django'], ['machine learning engineer', 'llm'],
  ['account executive'], ['full stack', 'fullstack', 'full-stack'], ['finance'], ['fullwidth engineer'], ['payroll'], ['zebra'],
  ['the'], ['krankenpfleger'], ['night shift'], ['enterprise sales'],
];

test('raw-line prefilter never drops a line the ranker accepts, and does drop plain non-matches', () => {
  let checked = 0;
  let dropped = 0;
  for (const keywords of PREFILTER_KEYWORDS) {
    for (const match of ['any', 'all']) {
      for (const scope of ['title', 'title_and_department', 'title_and_description']) {
        const rank = compileRanker(keywords, match, scope);
        const possible = compileLinePrefilter(keywords, match, scope).forShard(PREFILTER_BOARDS);
        for (const rec of PREFILTER_JOBS) {
          const line = JSON.stringify(rec);
          const accepted = rank(expandIndexRecord(JSON.parse(line), PREFILTER_BOARDS)) !== null;
          const kept = possible(line);
          checked += 1;
          if (!kept) dropped += 1;
          assert.ok(kept || !accepted, `dropped a match: ${JSON.stringify(keywords)} ${match} ${scope} -> ${rec.title}`);
        }
      }
    }
  }
  assert.ok(dropped > checked / 2, `the prefilter skips most non-matching lines (${dropped} of ${checked})`);
});

test('raw-line prefilter: what it keeps and why', () => {
  const pre = (keywords, match, scope) => compileLinePrefilter(keywords, match, scope).forShard(PREFILTER_BOARDS);
  const line = (o) => JSON.stringify(slim(o));
  assert.equal(compileLinePrefilter([]), null, 'no keywords: nothing to prefilter');
  assert.equal(compileLinePrefilter(['  ', '!!']), null, 'keywords without letters or digits count as none');
  assert.equal(pre(['zebra'])(line({ title: 'Analyst', kw: 'finance' })), false);
  assert.equal(pre(['nurse'])(line({ title: 'Analyst', company_board: 'other', kw: 'finance' })), false, 'another board: its shared words do not apply');
  assert.equal(pre(['nurse'])(line({ title: 'Analyst' })), true, "the board's shared words (shard header) have it");
  assert.equal(pre(['nurse'], 'any', 'title')(line({ title: 'Analyst' })), false, 'scope title ignores the shared words');
  assert.equal(pre(['nurse'], 'any', 'title_and_department')(line({ title: 'Analyst', kw: 'nurse' })), false, 'kw is out of scope');
  assert.equal(pre(['pflege'])(line({ title: 'Analyst', company_board: 'Nord', ats: 'personio' })), true, 'region-keyed board header');
  assert.equal(pre(['zebra'])(line({ title: 'Say "hi"' })), true, 'a title with an escape is not trusted: the line is parsed');
  assert.equal(pre(['zebra'])('{"title":"Analyst","kw":"plain words","later":"zebra"}'), true, 'kw not last: not trusted, parsed');
  assert.equal(pre(['zebra'])('{"title":"Analyst","kw":"a\\u007aebra"}'), true, 'kw with an escape: not trusted, parsed');
  assert.equal(pre(['zebra'])('{"title":"Analyst","kw":null}'), false);
  assert.equal(pre(['python', 'zebra'], 'all')(line({ title: 'Python Developer' })), false);
  assert.equal(pre(['python', 'zebra'], 'any')(line({ title: 'Python Developer' })), true);
  assert.equal(pre(['zebra'])('{"_boards":{}}'), false, 'a header line is read before the prefilter exists, never through it');
  assert.equal(rawField('{"a":"x","title":"T","department":null,"n":3}', 'title'), 'T');
  assert.equal(rawField('{"a":"x","title":"T","department":null,"n":3}', 'department'), '');
  assert.equal(rawField('{"a":"x","title":"T","department":null,"n":3}', 'team'), '');
  assert.equal(rawField('{"a":"x","title":"T","department":null,"n":3}', 'n'), null);
  assert.equal(rawField('{"title":"a\\"b"}', 'title'), null);
});

test('search rows are the same with and without the raw-line prefilter; slim records are flat with kw last', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-rank-'));
  try {
    const manifest = await buildIndex(dir);
    const run = async (input, linePrefilter) => {
      const out = sink();
      const net = fakeNetwork();
      const summary = await runFeed(normalizeInput({ includeDescription: false, maxResults: 100, ...input }), {
        ...out, indexBaseUrl: pathToFileURL(dir).href, now: () => NOW, hostGaps: {}, fetchJson: net.fetchJson, linePrefilter,
      });
      return { rows: out.rows, matched: summary.matched };
    };
    const inputs = [
      { keywords: ['engineer'] }, { keywords: ['security', 'engineer'], keywordMatch: 'all' }, { keywords: ['sales'], keywordScope: 'title' },
      { keywords: ['data'], keywordScope: 'title_and_department' }, { keywords: ['ai', 'remote'] }, { keywords: ['zebra'] },
      { keywords: ['engineer'], remote: 'remote_only' }, { keywords: ['manager'], excludeKeywords: ['senior'] },
    ];
    let delivered = 0;
    for (const input of inputs) {
      const fast = await run(input);
      const slow = await run(input, false);
      assert.deepEqual(fast, slow, JSON.stringify(input));
      delivered += fast.rows.length;
    }
    assert.ok(delivered > 5, 'the fixture searches do deliver rows');
    // The prefilter cuts fields out of the raw line: that only works while records stay flat and kw stays last.
    for (const sh of manifest.shards) {
      const buf = await readFile(join(dir, sh.file));
      const lines = (sh.file.endsWith('.br') ? brotliDecompressSync(buf) : gunzipSync(buf)).toString('utf8').trim().split('\n');
      for (const l of lines.slice(1)) {
        const rec = JSON.parse(l);
        assert.equal(Object.keys(rec).pop(), 'kw', 'kw is the last field of a slim record');
        for (const v of Object.values(rec)) {
          assert.ok(v === null || typeof v !== 'object' || (Array.isArray(v) && v.every((x) => typeof x !== 'object')), `flat record: ${l.slice(0, 80)}`);
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
