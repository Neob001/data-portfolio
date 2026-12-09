// --boards-from (Workday read on the owner's Mac, 2026-11-21): only a complete, fresh, large-enough file is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBoardsFile, oldestFirst } from '../build_index.mjs';

const dir = mkdtempSync(join(tmpdir(), 'boards-from-'));
const job = (i) => ({ job_id: `workday:acme.wd1/ext:${i}`, title: `Engineer ${i}`, fetched_at: '2026-11-21T08:00:00Z' });
const line = (i) => JSON.stringify({ board: { ats: 'workday', token: `acme${i}.wd1/ext` }, name: `Acme ${i}`, jobs: [job(i)] });
const end = (builtAt, boards) => JSON.stringify({ _end: true, built_at: builtAt, ats: ['workday'], boards, jobs: boards });
const write = (name, lines) => { const p = join(dir, name); writeFileSync(p, gzipSync(`${lines.join('\n')}\n`)); return p; };
const NOW = Date.parse('2026-11-21T12:00:00Z');

test('a complete, fresh file with enough boards is used', async () => {
  const p = write('ok.gz', [line(1), line(2), line(3), end('2026-11-21T09:00:00Z', 3)]);
  const r = await readBoardsFile(p, { maxAgeH: 36, minBoards: 3, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].board.token, 'acme1.wd1/ext');
});

test('incomplete, stale, too small, corrupt or missing files are refused (the build then fetches as usual)', async () => {
  const cases = [
    [write('noend.gz', [line(1), line(2)]), /incomplete/],
    [write('stale.gz', [line(1), end('2026-11-19T09:00:00Z', 1)]), /stale/],
    [write('small.gz', [line(1), end('2026-11-21T09:00:00Z', 1)]), /too few/],
    [write('corrupt.gz', ['{not json', end('2026-11-21T09:00:00Z', 1)]), /corrupt/],
    [join(dir, 'missing.gz'), /unreadable/],
  ];
  for (const [p, rx] of cases) {
    const r = await readBoardsFile(p, { maxAgeH: 36, minBoards: 2, now: NOW });
    assert.equal(r.ok, false, p);
    assert.match(r.reason, rx);
    assert.deepEqual(r.items, []);
  }
  const trunc = join(dir, 'trunc.gz');
  writeFileSync(trunc, gzipSync(`${line(1)}\n${end('2026-11-21T09:00:00Z', 1)}\n`).subarray(0, 30));
  assert.match((await readBoardsFile(trunc, { now: NOW })).reason, /unreadable/);
});

test('the minimum applies per ATS: a too-small ATS is left out (fetched as usual), the others are used', async () => {
  const wl = (i) => JSON.stringify({ board: { ats: 'workable', token: `w${i}` }, name: `W ${i}`, jobs: [job(100 + i)] });
  const p = write('mixed.gz', [line(1), line(2), line(3), wl(1), end('2026-11-21T09:00:00Z', 4)]);
  const r = await readBoardsFile(p, { maxAgeH: 36, minBoards: 2, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((it) => it.board.ats), ['workday', 'workday', 'workday']);
  assert.deepEqual(r.dropped, { workable: 1 });
  const both = write('both.gz', [line(1), line(2), wl(1), wl(2), end('2026-11-21T09:00:00Z', 4)]);
  const r2 = await readBoardsFile(both, { maxAgeH: 36, minBoards: 2, now: NOW });
  assert.equal(r2.items.length, 4);
  assert.deepEqual(r2.dropped, {});
});

test('age applies per ATS via built_at_by_ats: a stale part is left out, a fresh part is used', async () => {
  const wl = (i) => JSON.stringify({ board: { ats: 'workable', token: `w${i}` }, name: `W ${i}`, jobs: [job(100 + i)] });
  const endBy = (by) => JSON.stringify({ _end: true, built_at: '2026-11-19T09:00:00Z', built_at_by_ats: by, boards: 4, jobs: 4 });
  const p = write('perage.gz', [line(1), line(2), wl(1), wl(2), endBy({ workday: '2026-11-19T09:00:00Z', workable: '2026-11-21T09:00:00Z' })]);
  const r = await readBoardsFile(p, { maxAgeH: 36, minBoards: 2, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((it) => it.board.ats), ['workable', 'workable']);
  assert.deepEqual(Object.keys(r.dropped), ['workday']);
  const allOld = write('allold.gz', [line(1), line(2), endBy({ workday: '2026-11-19T09:00:00Z' })]);
  const r2 = await readBoardsFile(allOld, { maxAgeH: 36, minBoards: 2, now: NOW });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /stale/);
});

test('the file is read line by line: lines after the _end line are ignored and blank lines are skipped', async () => {
  // 2026-12-04: the Workday + Workable file (747 MB of text) could not be read as one string (Node's ~512 MB string
  // limit), so the build fetched Workday itself and the index lost ~450,000 jobs. The reader no longer builds one string.
  const p = write('blank.gz', [line(1), '', line(2), line(3), end('2026-11-21T09:00:00Z', 3), '{not json after the end']);
  const r = await readBoardsFile(p, { maxAgeH: 36, minBoards: 3, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3);
  assert.equal(r.end.boards, 3);
});

test('a board carried from an earlier day has its own read_at: one read too long ago is left out, the platform stays', async () => {
  const carried = (i, readAt) => JSON.stringify({ read_at: readAt, board: { ats: 'workday', token: `acme${i}.wd1/ext` }, name: `Acme ${i}`, jobs: [job(i)] });
  const p = write('perboard.gz', [carried(1, '2026-11-21T09:00:00Z'), carried(2, '2026-11-16T09:00:00Z'), carried(3, '2026-11-10T09:00:00Z'), line(4),
    end('2026-11-21T09:00:00Z', 4)]);
  const r = await readBoardsFile(p, { maxAgeH: 168, minBoards: 3, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((it) => it.board.token), ['acme1.wd1/ext', 'acme2.wd1/ext', 'acme4.wd1/ext']); // acme3: read 11 days ago
  assert.equal(r.old_boards, 1);
  // With too few boards left after that, the platform is fetched by the build itself, as before.
  const r2 = await readBoardsFile(p, { maxAgeH: 100, minBoards: 3, now: NOW });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /too few/);
});

test('oldestFirst: never-read sites first, then by last good read, order kept among equals', () => {
  const b = (t) => ({ ats: 'workday', token: t });
  const list = [b('a'), b('b'), b('c'), b('d'), b('e')];
  const last = { 'workday:a': '2026-12-08T10:00:00Z', 'workday:c': '2026-12-05T10:00:00Z', 'workday:d': '2026-12-08T10:00:00Z', 'workable:b': '2026-12-01T00:00:00Z' };
  assert.deepEqual(oldestFirst(list, last).map((x) => x.token), ['b', 'e', 'c', 'a', 'd']);
  assert.deepEqual(oldestFirst(list, {}).map((x) => x.token), ['a', 'b', 'c', 'd', 'e']);
});

