// ONE-OFF trial of the Paylocity description storage (branch claude/source-paylocity only; delete before a merge).
// After build_index.mjs --paylocity built ./trial_index from the 13 trial companies: reads the index it wrote, runs the
// Jobs Feed core on it with descriptions on and a network that records and refuses every request, and writes
// trial/paylocity_trial_result.json: counts, sizes and a few job records WITHOUT their description text.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFeed, streamShardLines } from '../../../actors/ats-jobs-feed/src/core/feed.js';
import { normalizeInput } from '../../../actors/ats-jobs-feed/src/core/filters.js';

const dir = resolve(process.argv[2] || 'trial_index');
const out = { ran_at: new Date().toISOString(), runner: process.env.RUNNER_NAME || null, github_run: process.env.GITHUB_RUN_ID || null };
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
try {
  if (!existsSync(join(dir, 'manifest.json'))) throw new Error('the build wrote no index');
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const report = JSON.parse(readFileSync(join(dir, 'build_report.json'), 'utf8'));
  out.build = { jobs: manifest.jobs, boards: manifest.boards, ats_counts: manifest.ats_counts, by_ats: report.by_ats, limits: report.paylocity_limits,
    hosted: report.hosted, stored_descriptions: report.stored_descriptions, fetch_seconds: report.fetch_seconds, failures_sample: report.failures_sample };
  const d = manifest.desc?.paylocity;
  const texts = new Map((d?.files || []).flatMap((f) => brotliDecompressSync(readFileSync(join(dir, f))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))));
  const lens = [...texts.values()].map((t) => t.length);
  out.blocks = { files: d?.files?.length ?? 0, jobs: texts.size, bytes: d?.bytes ?? 0, text_chars: { min: Math.min(...lens), median: median(lens), max: Math.max(...lens), total: lens.reduce((a, b) => a + b, 0) },
    packed_bytes_per_job: texts.size ? Math.round(d.bytes / texts.size) : null, at_the_20000_cap: lens.filter((n) => n >= 20000).length,
    texts_with_an_email_or_phone_left: [...texts.values()].filter((t) => /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(t) || /\(\d{3}\)\s?\d{3}-\d{4}/.test(t)).length };
  // The Actor core on this index, descriptions on. Any request it tried is recorded and refused.
  const asked = [];
  const no = async (u) => { asked.push(String(u)); throw new Error(`asked ${u}`); };
  for (const [name, input] of [['with_descriptions', { maxResults: 500 }], ['without_descriptions', { maxResults: 500, includeDescription: false }]]) {
    const rows = [];
    const t0 = Date.now();
    const summary = await runFeed(normalizeInput(input), { pushData: async (x) => { rows.push(...[].concat(x)); }, charge: async () => ({}), fetchText: no, fetchJson: no,
      indexBaseUrl: pathToFileURL(dir).href, streamShardLines, robotsCache: new Map() });
    out[name] = { rows: rows.length, ms: Date.now() - t0, description_status: rows.reduce((m, x) => ({ ...m, [x.description_status]: (m[x.description_status] || 0) + 1 }), {}),
      text_equals_block: rows.filter((x) => x.description_text && x.description_text === texts.get(x.job_id)).length,
      blocks_fetched: summary.description_blocks_fetched, blocks_failed: summary.description_blocks_failed, job_pages_fetched: summary.description_jobs_fetched,
      requests_tried: asked.length, fetch_timing: summary.fetch_timing };
    if (name === 'with_descriptions') {
      const filled = (k) => rows.filter((x) => x[k] !== null && x[k] !== undefined && x[k] !== '' && !(Array.isArray(x[k]) && !x[k].length)).length;
      out.fields = Object.fromEntries(['title', 'company_name', 'locations', 'country_codes', 'posted_at', 'apply_url', 'employment_type', 'salary_min', 'department', 'description_text'].map((k) => [k, filled(k)]));
      out.fields.remote_true = rows.filter((x) => x.remote === true).length;
      out.sample = rows.slice(0, 8).map((x) => ({ job_id: x.job_id, title: x.title, company_name: x.company_name, locations: x.locations, posted_at: x.posted_at,
        employment_type: x.employment_type, salary_min: x.salary_min, salary_max: x.salary_max, salary_period: x.salary_period, description_chars: (x.description_text || '').length }));
    }
  }
  out.requests_tried_by_the_actor = asked;
} catch (e) {
  out.error = String(e?.stack || e).slice(0, 1500);
}
writeFileSync(new URL('./paylocity_trial_result.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
