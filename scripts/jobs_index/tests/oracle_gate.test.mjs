// Oracle Recruiting Cloud in the nightly build: rows reach the index only with --oracle (the nightly command gets the
// option once every jobs Actor has the "oracle" value in its dataset schema); with it, the pods are read without any
// personal field and a source that refuses us is left alone for the night. All requests are answered by fake_oracle.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = (p) => new URL(p, import.meta.url);

function build(boards, mode, ...flags) {
  const dir = mkdtempSync(join(tmpdir(), 'ora-build-'));
  const log = join(dir, 'requests.log');
  writeFileSync(join(dir, 'boards.json'), JSON.stringify(boards));
  execFileSync(process.execPath, ['--import', url('./fake_oracle.mjs').href, url('../build_index.mjs').pathname, '--boards', join(dir, 'boards.json'), '--out', join(dir, 'idx'),
    '--no-tech', '--emit-boards', join(dir, 'emit.gz'), ...flags], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_ORACLE: mode, FAKE_ORACLE_LOG: log } });
  return {
    manifest: JSON.parse(readFileSync(join(dir, 'idx', 'manifest.json'), 'utf8')),
    report: JSON.parse(readFileSync(join(dir, 'idx', 'build_report.json'), 'utf8')),
    emitted: gunzipSync(readFileSync(join(dir, 'emit.gz'))).toString('utf8'),
    requests: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
  };
}
const pod = (i, site = 'CX') => ({ ats: 'oracle', token: `pod${i}.fa.us2/${site}`, name: `Acme ${i}`, jobs: 3 });

test('without --oracle validated Oracle boards are left out of the index, and nothing is requested', () => {
  const r = build([pod(1)], 'ok');
  assert.equal(r.manifest.jobs, 0);
  assert.ok(!JSON.stringify(r.manifest).includes('oracle'), 'no trace of the platform in the manifest');
  assert.deepEqual(r.requests, []);
});

test('with --oracle: each pod\'s requisitions once, no personal field asked for or kept', () => {
  const r = build([pod(1), pod(1, 'CX_2'), pod(2)], 'ok', '--oracle');
  assert.equal(r.manifest.ats_counts.oracle, 6, 'the second site of pod 1 lists the same 3 requisitions');
  assert.equal(r.requests.filter((u) => u.endsWith('/robots.txt')).length, 2, 'robots.txt once per pod');
  assert.ok(r.requests.every((u) => !/contact|manager/i.test(u)));
  assert.equal(r.emitted.split('\n').filter((l) => l.includes('"board"')).length, 2);
  assert.doesNotMatch(r.emitted, /zyxwina|testperson|quortlan|madeupname|ExternalContact|HiringManager/i);
});

test('HTTP 403 from many pods in a row stops the source for the night; the build still ends well', () => {
  const r = build(Array.from({ length: 60 }, (_, i) => pod(i)), '403', '--oracle');
  assert.equal(r.manifest.jobs, 0);
  assert.equal(r.report.by_ats.oracle.stopped_refused, true);
  assert.ok(r.requests.length >= 20 && r.requests.length <= 30, `${r.requests.length} requests, one robots.txt per pod, never retried`);
  assert.ok(r.requests.every((u) => u.endsWith('/robots.txt')), 'a pod whose robots.txt answers 403 is never read (R1)');
});

test('the nightly workflow passes --oracle only together with its own limits', () => {
  const yml = readFileSync(url('../../../.github/workflows/jobs-index.yml'), 'utf8');
  if (/--oracle\b(?!-)/.test(yml)) for (const o of ['--oracle-max-jobs', '--oracle-budget-min']) assert.ok(yml.includes(o), o);
});
