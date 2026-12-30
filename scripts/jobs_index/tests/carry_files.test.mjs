// Second daily build: the platforms the nightly build read are written to a file (--emit-boards + --emit-ats) and a
// later build adds them from it without a single request (--boards-from with several files).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardsFileSpecs } from '../build_index.mjs';

const url = (p) => new URL(p, import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'carry-'));
let n = 0;

function build(boards, ...flags) {
  const d = join(dir, `b${n += 1}`);
  const log = join(dir, `requests${n}.log`);
  writeFileSync(`${d}.boards.json`, JSON.stringify(boards));
  execFileSync(process.execPath, ['--import', url('./fake_oracle.mjs').href, url('../build_index.mjs').pathname, '--boards', `${d}.boards.json`, '--out', d,
    '--no-tech', ...flags], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_ORACLE: 'ok', FAKE_ORACLE_LOG: log } });
  return {
    manifest: JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')),
    report: JSON.parse(readFileSync(join(d, 'build_report.json'), 'utf8')),
    requests: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [],
  };
}
const pod = (i) => ({ ats: 'oracle', token: `pod${i}.fa.us2/CX`, name: `Acme ${i}`, jobs: 3 });
const lines = (p) => gunzipSync(readFileSync(p)).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
const wdJob = (i) => ({ job_id: `workday:acme${i}.wd1/ext:${i}`, ats: 'workday', company_board: `acme${i}.wd1/ext`, title: `Nurse ${i}`, company_name: `Clinic ${i}`, locations: ['Leeds'], posted_at: '2026-12-29T00:00:00.000Z',
  job_url: `https://acme${i}.wd1.myworkdayjobs.com/ext/job/${i}`, fetched_at: new Date().toISOString() });
function macFile(name, count, builtAt = new Date().toISOString()) {
  const rows = Array.from({ length: count }, (_, i) => JSON.stringify({ read_at: builtAt, board: { ats: 'workday', token: `acme${i}.wd1/ext` }, name: `Clinic ${i}`, jobs: [wdJob(i)] }));
  rows.push(JSON.stringify({ _end: true, built_at: builtAt, ats: ['workday'], boards: count, jobs: count }));
  const p = join(dir, name);
  writeFileSync(p, gzipSync(`${rows.join('\n')}\n`));
  return p;
}

test('boardsFileSpecs: one limit per file, a single value applies to all, no file means no spec', () => {
  assert.deepEqual(boardsFileSpecs(''), []);
  assert.deepEqual(boardsFileSpecs('a.gz', '168', '500'), [{ path: 'a.gz', maxAgeH: 168, minBoards: 500 }]);
  assert.deepEqual(boardsFileSpecs('a.gz, b.gz', '168,40', '500,100'), [{ path: 'a.gz', maxAgeH: 168, minBoards: 500 }, { path: 'b.gz', maxAgeH: 40, minBoards: 100 }]);
  assert.deepEqual(boardsFileSpecs('a.gz,b.gz', '72', '0'), [{ path: 'a.gz', maxAgeH: 72, minBoards: 0 }, { path: 'b.gz', maxAgeH: 72, minBoards: 0 }]);
  assert.deepEqual(boardsFileSpecs('a.gz', 'x', ''), [{ path: 'a.gz', maxAgeH: 36, minBoards: 0 }], 'unreadable limits fall back as before');
});

test('--emit-ats: only the named platforms are written out; without it, every platform as before', () => {
  const mac = macFile('mac1.gz', 3);
  const some = join(dir, 'some.gz');
  build([pod(1), pod(2)], '--oracle', '--boards-from', mac, '--boards-from-min-boards', '1', '--emit-boards', some, '--emit-ats', 'oracle');
  const rows = lines(some);
  assert.deepEqual([...new Set(rows.filter((r) => r.board).map((r) => r.board.ats))], ['oracle']);
  assert.equal(rows.filter((r) => r.board).length, 2);
  assert.equal(rows.at(-1)._end, true);
  assert.equal(rows.at(-1).boards, 2);
  const all = join(dir, 'all.gz');
  build([pod(1), pod(2)], '--oracle', '--boards-from', mac, '--boards-from-min-boards', '1', '--emit-boards', all);
  assert.deepEqual([...new Set(lines(all).filter((r) => r.board).map((r) => r.board.ats))].sort(), ['oracle', 'workday']);
});

test('a second build takes two files and asks the carried platforms nothing; the index is the same', () => {
  const mac = macFile('mac2.gz', 3);
  const carry = join(dir, 'carry.gz');
  const night = build([pod(1), pod(2)], '--oracle', '--boards-from', mac, '--boards-from-min-boards', '1', '--emit-boards', carry, '--emit-ats', 'oracle');
  assert.ok(night.requests.length > 0);
  // The second build is told to read Greenhouse only (no such board here): everything else must come from the files.
  const day = build([pod(1), pod(2)], '--oracle', '--ats', 'greenhouse', '--boards-from', `${mac},${carry}`, '--boards-from-max-age-h', '168,40', '--boards-from-min-boards', '1,1');
  assert.deepEqual(day.requests, [], 'no request at all');
  assert.deepEqual(day.manifest.ats_counts, night.manifest.ats_counts);
  assert.deepEqual(Object.keys(day.manifest.ats_counts).sort(), ['oracle', 'workday']);
  assert.equal(day.manifest.ats_counts.workday, 3);
  assert.equal(day.manifest.jobs, night.manifest.jobs);
  assert.equal(day.report.boards_from.file, mac);
  assert.deepEqual(day.report.boards_from.ats, ['workday']);
  assert.equal(day.report.boards_from_more.length, 1);
  assert.equal(day.report.boards_from_more[0].used, true);
  assert.deepEqual(day.report.boards_from_more[0].ats, ['oracle']);
  assert.equal(day.report.by_ats.oracle.source, 'boards-from');
  assert.ok(!('boards_from_more' in night.report), 'one file: the report is as before');
});

test('a carried file without --oracle adds no Oracle row; a missing or old file leaves its platforms out', () => {
  const mac = macFile('mac3.gz', 3);
  const carry = join(dir, 'carry3.gz');
  build([pod(1)], '--oracle', '--emit-boards', carry, '--emit-ats', 'oracle');
  const gated = build([], '--boards-from', `${mac},${carry}`, '--boards-from-min-boards', '1,1');
  assert.ok(!('oracle' in gated.manifest.ats_counts));
  assert.equal(gated.manifest.ats_counts.workday, 3);
  const absent = build([], '--oracle', '--ats', 'greenhouse', '--boards-from', `${mac},${join(dir, 'nothing.gz')}`, '--boards-from-min-boards', '1,1');
  assert.equal(absent.report.boards_from_more[0].used, false);
  assert.ok(!('oracle' in absent.manifest.ats_counts), 'the size check then keeps the live index (check_index_size.py)');
  const old = macFile('old.gz', 3, new Date(Date.now() - 50 * 3600000).toISOString());
  const stale = build([], '--boards-from', `${carry},${old}`, '--boards-from-max-age-h', '40,40', '--boards-from-min-boards', '1,1', '--oracle');
  assert.equal(stale.report.boards_from_more[0].used, false);
  assert.match(stale.report.boards_from_more[0].reason, /stale/);
});

test('a platform that comes from a file is not read again, also when the build was not limited with --ats', () => {
  const carry = join(dir, 'carry5.gz');
  const night = build([pod(1), pod(2)], '--oracle', '--emit-boards', carry, '--emit-ats', 'oracle');
  const again = build([pod(1), pod(2)], '--oracle', '--boards-from', carry, '--boards-from-min-boards', '1');
  assert.deepEqual(again.requests, []);
  assert.equal(again.manifest.ats_counts.oracle, night.manifest.ats_counts.oracle);
});

test('a platform that an earlier file gave is not added again from a later file', () => {
  const a = macFile('twice-a.gz', 3);
  const b = macFile('twice-b.gz', 5);
  const r = build([], '--boards-from', `${a},${b}`, '--boards-from-min-boards', '1,1');
  assert.equal(r.manifest.ats_counts.workday, 3);
});

test('the workflows: the nightly build writes the carry file, the second build reads it and checks the size before publishing', () => {
  const night = readFileSync(url('../../../.github/workflows/jobs-index.yml'), 'utf8');
  const day = readFileSync(url('../../../.github/workflows/jobs-index-midday.yml'), 'utf8');
  assert.match(night, /--emit-boards carry\/boards\.jsonl\.gz --emit-ats oracle,personio,teamtailor,pinpoint,jazzhr/);
  assert.match(day, /--ats greenhouse,lever,ashby,recruitee /);
  assert.match(day, /--boards-from workday_boards\.jsonl\.gz,carry\/boards\.jsonl\.gz/);
  assert.match(day, /check_index_size\.py/);
  assert.match(day, /group: jobs-index\n/, 'never at the same time as the nightly build');
  for (const word of ['validate_boards.py', 'discover_boards.py', '--last-read', 'workday-budget-min', 'personio-budget-min', 'oracle-budget-min']) {
    assert.ok(!day.includes(word), `${word}: the second build asks only Greenhouse, Lever, Ashby and Recruitee`);
  }
});
