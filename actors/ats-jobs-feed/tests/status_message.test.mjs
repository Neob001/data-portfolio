import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { finishedMessage, SCHEDULE_HINT, MANUAL_ORIGINS } from '../src/core/status_message.js';

const base = { rows: 20, mode: 'index' };

test('scheduled, API and unknown-origin runs keep the plain message', () => {
  for (const origin of ['SCHEDULER', 'API', 'WEBHOOK', 'ACTOR', 'MCP', 'CLI', 'STANDBY', 'TEST', 'DEVELOPMENT', null, undefined, '']) {
    assert.equal(finishedMessage({ ...base, origin }), '20 jobs delivered (index)', String(origin));
  }
});

test('a manual Console run without sinceLastRun gets the schedule hint, once', () => {
  const m = finishedMessage({ ...base, origin: 'WEB' });
  assert.equal(m, `20 jobs delivered (index). ${SCHEDULE_HINT}`);
  assert.equal(m.split(SCHEDULE_HINT).length, 2);
  assert.deepEqual(MANUAL_ORIGINS, ['WEB']);
});

test('no hint when the run already uses sinceLastRun, delivered nothing or fell back to live boards', () => {
  assert.equal(finishedMessage({ ...base, origin: 'WEB', sinceLastRun: true }), '20 jobs delivered (index)');
  assert.equal(finishedMessage({ ...base, rows: 0, origin: 'WEB' }), '0 jobs delivered (index)');
  assert.equal(finishedMessage({ ...base, origin: 'WEB', usedFallback: true }), '20 jobs delivered (index, index unreachable - live fallback)');
});

test('the fallback wording is unchanged', () => {
  assert.equal(finishedMessage({ rows: 5, mode: 'live', usedFallback: true, fallbackReason: 'platform_not_indexed' }),
    '5 jobs delivered (live, platform not in the index yet - live fallback)');
  assert.equal(finishedMessage({ rows: 5, mode: 'live', usedFallback: true, fallbackReason: 'index_unreachable' }),
    '5 jobs delivered (live, index unreachable - live fallback)');
  assert.equal(finishedMessage({ rows: 5, mode: 'live' }), '5 jobs delivered (live)');
});

test('an incremental run with nothing new says so and that nothing was charged', () => {
  for (const origin of ['SCHEDULER', 'WEB', 'API', null]) {
    assert.equal(finishedMessage({ rows: 0, mode: 'index', sinceLastRun: true, skippedSeen: 37, origin }),
      'No new jobs since the last run. Nothing was charged.');
  }
});

test('the quiet-day wording needs sinceLastRun, zero rows, earlier deliveries and no fallback', () => {
  assert.equal(finishedMessage({ rows: 0, mode: 'index', sinceLastRun: true, skippedSeen: 0 }), '0 jobs delivered (index)');
  assert.equal(finishedMessage({ rows: 0, mode: 'index', sinceLastRun: false, skippedSeen: 37 }), '0 jobs delivered (index)');
  assert.equal(finishedMessage({ rows: 3, mode: 'index', sinceLastRun: true, skippedSeen: 37 }), '3 jobs delivered (index)');
  assert.equal(finishedMessage({ rows: 0, mode: 'live', sinceLastRun: true, skippedSeen: 37, usedFallback: true }),
    '0 jobs delivered (live, index unreachable - live fallback)');
});

test('the quiet-day message carries no count (skippedSeen covers only the cursor date)', () => {
  for (const skippedSeen of [1, 15, 20000]) {
    assert.doesNotMatch(finishedMessage({ rows: 0, mode: 'search', sinceLastRun: true, skippedSeen }), /\d/);
  }
});

test('the hint names an input that exists and stays short', () => {
  const schema = JSON.parse(readFileSync(new URL('../INPUT_SCHEMA.json', import.meta.url), 'utf8'));
  assert.ok(schema.properties.sinceLastRun, 'sinceLastRun input exists');
  assert.ok(SCHEDULE_HINT.includes('sinceLastRun'));
  assert.ok(SCHEDULE_HINT.length <= 140, `hint is ${SCHEDULE_HINT.length} characters`);
});

test('actor_main passes the run origin and the sinceLastRun input to the message', () => {
  const src = readFileSync(new URL('../src/core/actor_main.js', import.meta.url), 'utf8');
  assert.match(src, /finishedMessage\(\{[\s\S]*?sinceLastRun: Boolean\(opts\.sinceLastRun\)[\s\S]*?skippedSeen: summary\.skipped_seen[\s\S]*?origin: process\.env\.APIFY_META_ORIGIN \|\| null/);
});
