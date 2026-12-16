// Oracle Recruiting Cloud rows reach the index only with --oracle: a build without the option (the nightly command until
// every jobs Actor has the "oracle" value in its dataset schema) leaves validated Oracle boards out, without a request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUILD = new URL('../build_index.mjs', import.meta.url).pathname;

test('without --oracle validated Oracle boards are left out of the index', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ora-gate-'));
  const boards = join(dir, 'boards.json');
  writeFileSync(boards, JSON.stringify([{ ats: 'oracle', token: 'no-such-pod.fa.invalid/CX', name: 'Acme', jobs: 5 }]));
  const build = (out, ...flags) => {
    execFileSync(process.execPath, [BUILD, '--boards', boards, '--out', join(dir, out), '--no-tech', ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(readFileSync(join(dir, out, 'manifest.json'), 'utf8'));
  };
  const m = build('off');
  assert.equal(m.ats_counts.oracle ?? 0, 0);
  assert.ok(!JSON.stringify(m).includes('oracle'), 'no trace of the platform in the manifest');
});

test('the nightly workflow passes --oracle only together with its own limits', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/jobs-index.yml', import.meta.url), 'utf8');
  if (/--oracle\b(?!-)/.test(yml)) for (const o of ['--oracle-max-jobs', '--oracle-budget-min']) assert.ok(yml.includes(o), o);
});
