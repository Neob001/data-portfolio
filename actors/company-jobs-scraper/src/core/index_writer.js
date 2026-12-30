// Writes the slim, sharded jobs search index (format v2: see index_format.js).
// Used by scripts/jobs_index/build_index.mjs and by the tests (tiny index in a temp dir).
// Memory stays bounded: every slim record is streamed to a temp file first; only a small dedupe
// map (key -> winner id) is held for the whole corpus, and one (ATS, date band) group at a time.
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { gzipSync, brotliCompressSync, constants as Z } from 'node:zlib';
import { join } from 'node:path';
import { dedupeKey, dedupeLite, preferLite, boardKey, companyTitleKey, AGGREGATOR_SOURCES, STORED_DESCRIPTION_ATS } from './transform.js';
import { companyKey } from './text.js';
import { factorBoardKeywords, jobKeywordTokens, KW_MAX_CHARS } from './keywords.js';
import { ageBand, bandWindow, AGE_BANDS, INDEX_FORMAT, SLIM_FIELDS, defaultApplyUrl } from './index_format.js';
import { detectTechIds, selfTechIds, boilerplateParagraphs, stripBoilerplate, TECHNOLOGIES, TECH_DICTIONARY_VERSION } from './tech.js';

export const TECH_ASSET_FILE = 'companies_tech.json.gz'; // read by technographics.js (TECH_ASSET)
export const TECH_SAMPLES_PER_TECH = 3;

export const SHARD_MAX_BYTES = 5 * 1024 * 1024; // hard cap per compressed shard
// Aggregator sources (manifest.agg): full descriptions are stored next to their shards, in blocks of this many jobs
// (newest first), because no employer board can be re-read for them at run time. A slim record's `d` is its block.
// 4,000 jobs = ~18 MB of text, ~4 MB packed: ~30 files for 120,000 jobs (each file is one release-asset upload a night).
export const AGG_DESC_BLOCK_JOBS = 4000;
const AGG = new Set(AGGREGATOR_SOURCES);
// Platforms on one shared host (transform.js STORED_DESCRIPTION_ATS): the descriptions of their jobs are stored next to
// the shards too (manifest.desc), in blocks of at most this many jobs. A block holds jobs of ONE posted-date band (the
// bands of the shards), in board order: a run delivers newest first, band by band, so each batch reads the few blocks of
// its band and no block twice. A slim record's `d` is its block (index into manifest.desc[ats].files).
export const STORED_DESC_BLOCK_JOBS = 2000;
const STORED = new Set(STORED_DESCRIPTION_ATS);
const RAW_CHUNK = { br: 32 * 1024 * 1024, gz: 16 * 1024 * 1024 }; // raw JSONL per shard before compression

export function compress(buf, codec, quality = 11) {
  if (codec === 'gz') return gzipSync(buf, { level: 9 });
  return brotliCompressSync(buf, {
    params: {
      [Z.BROTLI_PARAM_QUALITY]: quality,
      [Z.BROTLI_PARAM_LGWIN]: 24, // 16 MB window: repeated company text across a board's postings compresses away
      [Z.BROTLI_PARAM_SIZE_HINT]: buf.length,
      [Z.BROTLI_PARAM_MODE]: Z.BROTLI_MODE_TEXT,
    },
  });
}

/** Keyword tokens -> one string of at most `max` characters (whole words). */
function capWords(tokens, max) {
  let s = '';
  for (const t of tokens) {
    if (s.length + t.length + (s ? 1 : 0) > max) break;
    s += (s ? ' ' : '') + t;
  }
  return s;
}

function writeLine(stream, line) {
  if (stream.write(`${line}\n`)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onError = (e) => { stream.off('drain', onDrain); reject(e); };
    const onDrain = () => { stream.off('error', onError); resolve(); };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}
const endStream = (s) => new Promise((resolve, reject) => { s.end(resolve); s.once('error', reject); });

async function* readLines(path) {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

/** Full output record (+ kw) -> slim index record: searchable fields only, derivable fields omitted. */
export function slimRecord(job, kw) {
  const r = {};
  for (const k of SLIM_FIELDS) if (job[k] !== undefined) r[k] = job[k];
  if (r.apply_url === defaultApplyUrl(job.ats, job.job_url)) delete r.apply_url;
  r.kw = kw;
  return r;
}

export class IndexWriter {
  /**
   * @param outDir index output directory
   * @param opts { builtAt: Date, tmpDir?, codec: 'br'|'gz', tech: also write companies_tech.json.gz (technologies named
   *   in each job's title + full description, see tech.js / technographics.js) }
   */
  constructor(outDir, { builtAt = new Date(), tmpDir = null, codec = 'br', tech = false } = {}) {
    this.outDir = outDir;
    this.tmpDir = tmpDir || join(outDir, '.tmp');
    this.builtAt = builtAt;
    this.codec = codec;
    this.best = new Map(); // dedupe key -> { lite, dups: [] }
    this.boards = new Map(); // boardKey -> { ats, token, region, name, kw, fetched_at }
    this.rawJobs = 0;
    this.raw = null;
    this.tech = tech;
    this.techMs = 0; // CPU time spent detecting technologies (build report)
    this.techError = null; // set by techFailed(): detection switched off, no companies_tech asset
    // Aggregator sources: own dedupe map, own temp files; `titles` = company+title keys of every employer-board job.
    this.titles = new Set();
    this.companies = new Set(); // company keys (text.js companyKey) of every employer-board job
    this.agg = new Map(); // source -> { best: Map(dedupe key -> lite), raw: stream, jobs, fetched_at, meta }
    this.stored = new Map(); // ats of STORED_DESCRIPTION_ATS -> { left_out, jobs, inBand: Map(band -> jobs), streams: [block temp files] }
  }

  /** Switch technology detection off for the rest of the build and remember why (once). */
  techFailed(e) {
    this.tech = false;
    if (!this.techError) {
      this.techError = String(e?.stack || e).slice(0, 500);
      console.error(`technology detection disabled: ${this.techError}`);
    }
  }

  async open() {
    await rm(this.outDir, { recursive: true, force: true });
    await mkdir(join(this.outDir, 'shards'), { recursive: true });
    await mkdir(this.tmpDir, { recursive: true });
    this.raw = createWriteStream(join(this.tmpDir, 'raw.jsonl'));
    return this;
  }

  /** Add one board's normalized jobs (full output records incl. description_text / fetched_at). */
  async addBoard(board, companyName, jobs) {
    const bk = boardKey(board);
    const stored = STORED.has(board.ats);
    if (stored) {
      // The description of such a job comes from the index and from nowhere else at run time: a job without one (its
      // page was not read yet) waits outside the index until it has one.
      const st = this.stored.get(board.ats) || this.stored.set(board.ats, { left_out: 0, jobs: 0, inBand: new Map(), blockOf: new Map(), streams: [] }).get(board.ats);
      const all = jobs.length;
      jobs = jobs.filter((j) => typeof j.description_text === 'string' && j.description_text.trim());
      st.left_out += all - jobs.length;
      if (all && !jobs.length) return; // nothing of this company can be delivered yet: no board entry either
    }
    const { boardKw, jobKw } = factorBoardKeywords(jobs);
    this.boards.set(bk, {
      ats: board.ats, token: board.token, region: board.region || null, name: companyName || board.token,
      kw: boardKw, fetched_at: jobs[0]?.fetched_at || this.builtAt.toISOString(),
    });
    // A vendor's own board names its own product everywhere (GitLab, Snowflake): not a technology it buys.
    // Technology detection must never fail the index build: on any error it is switched off for the rest of the build
    // (no companies_tech asset; the error goes to the manifest / build report).
    let self = null;
    if (this.tech) {
      try { self = selfTechIds(companyName, board.token); } catch (e) { this.techFailed(e); }
    }
    // Paragraphs repeated in most of this board's posts (customer lists, "about us") are not technologies it uses.
    let boiler = null;
    if (this.tech) {
      try { boiler = boilerplateParagraphs(jobs.map((j) => j.description_text)); } catch (e) { this.techFailed(e); }
    }
    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i];
      const key = dedupeKey(job);
      const lite = dedupeLite(job);
      this.titles.add(companyTitleKey(job));
      const ck = companyKey(job.company_name || job.company_board);
      if (ck) this.companies.add(ck);
      const cur = this.best.get(key);
      if (!cur) {
        // duplicate_sources set by the caller (the same Oracle requisition on two sites of one pod) are kept.
        this.best.set(key, { lite, dups: [...(job.duplicate_sources || [])] });
      } else {
        const win = preferLite(cur.lite, lite);
        cur.dups.push(win === lite ? cur.lite.job_id : lite.job_id, ...(job.duplicate_sources || []));
        cur.lite = win;
      }
      let x;
      if (this.tech) {
        // Before truncation: the full description (up to DESCRIPTION_MAX) is only in memory here.
        try {
          const t0 = performance.now();
          let ids = detectTechIds(job.title, stripBoilerplate(job.description_text, boiler));
          if (self?.size) ids = ids.filter((id) => !self.has(id));
          this.techMs += performance.now() - t0;
          x = [ids.join('.'), job.description_text ? 1 : 0];
        } catch (e) { this.techFailed(e); x = undefined; }
      }
      await writeLine(this.raw, JSON.stringify({ bk, key, rec: slimRecord(job, jobKw[i]), ...(x ? { x } : {}), ...(stored ? { text: job.description_text } : {}) }));
      this.rawJobs += 1;
    }
  }

  /**
   * Add jobs of an aggregator source (transform.js AGGREGATOR_SOURCES), any number of calls per source: full output
   * records with description_text. They never touch the employer-board part of the index: own dedupe (same company +
   * title + locations within the source), and finish() leaves out every job whose company + title an employer board
   * has, and every other job of a company whose own board is in the index. Memory: one small entry per job; records and descriptions are streamed to temp files.
   * @param meta merged into manifest.agg[source] (e.g. { complete, pages } of the read)
   */
  async addAggregated(source, jobs, meta = null) {
    if (!AGG.has(source)) throw new Error(`not an aggregator source: ${source}`);
    let a = this.agg.get(source);
    if (!a) {
      a = { best: new Map(), raw: createWriteStream(join(this.tmpDir, `agg-${source}.jsonl`)), jobs: 0, fetched_at: null, meta: {} };
      this.agg.set(source, a);
    }
    if (meta) Object.assign(a.meta, meta);
    for (const job of jobs) {
      if (job.ats !== source) continue;
      const key = dedupeKey(job);
      const lite = dedupeLite(job);
      const cur = a.best.get(key);
      a.best.set(key, cur ? preferLite(cur, lite) : lite);
      a.fetched_at = a.fetched_at || job.fetched_at || null;
      const kw = capWords(jobKeywordTokens(job), KW_MAX_CHARS);
      await writeLine(a.raw, JSON.stringify({ key, tk: companyTitleKey(job), rec: slimRecord(job, kw), text: job.description_text || null }));
      a.jobs += 1;
    }
  }

  /**
   * Aggregator part of finish(): -> manifest.agg ({ source: { jobs, ..., shards: [...], desc: [files] } }) or null.
   * Shards are grouped by posted-date band like the main ones (files shards/<source>-b<band>-p<n>), one company's
   * jobs together; descriptions go to desc/<source>-<block>.jsonl.<ext>, [job_id, text] lines, newest jobs first.
   */
  async finishAggregated(builtAtMs, ext) {
    if (!this.agg.size) return null;
    await mkdir(join(this.outDir, 'desc'), { recursive: true });
    const out = {};
    for (const [source, a] of [...this.agg].sort((x, y) => x[0].localeCompare(y[0]))) {
      await endStream(a.raw);
      const path = join(this.tmpDir, `agg-${source}.jsonl`);
      // Pass 1: which records are kept, newest first -> description block of each.
      const kept = [];
      let dupSelf = 0;
      let dupEmployer = 0;
      let coveredEmployer = 0;
      const seen = new Set();
      for await (const line of readLines(path)) {
        const { key, tk, rec } = JSON.parse(line);
        if (a.best.get(key)?.job_id !== rec.job_id || seen.has(rec.job_id)) { dupSelf += 1; continue; }
        seen.add(rec.job_id);
        if (this.titles.has(tk)) { dupEmployer += 1; continue; }
        // The company's own board is in the index: its board is the record of what is open there. The job board's
        // copy is then a reworded title of a job we have, or a job the employer has closed (2026-12-04: Stripe).
        const ck = tk.slice(0, tk.indexOf('#'));
        if (ck && this.companies.has(ck)) { coveredEmployer += 1; continue; }
        kept.push([rec.job_id, rec.posted_at || '']);
      }
      kept.sort((x, y) => y[1].localeCompare(x[1]) || x[0].localeCompare(y[0]));
      const blockOf = new Map(kept.map(([id], i) => [id, Math.floor(i / AGG_DESC_BLOCK_JOBS)]));
      const blocks = Math.ceil(kept.length / AGG_DESC_BLOCK_JOBS);
      // Pass 2: slim records by band (in memory: ~1 KB per job), descriptions appended to their block's temp file.
      const descTmp = (n) => join(this.tmpDir, `agg-${source}-d${n}.jsonl`);
      const descStreams = Array.from({ length: blocks }, (_, n) => createWriteStream(descTmp(n)));
      const byBand = new Map();
      let withText = 0;
      for await (const line of readLines(path)) {
        const { rec, text } = JSON.parse(line);
        const block = blockOf.get(rec.job_id);
        if (block === undefined) continue;
        blockOf.delete(rec.job_id); // a job_id listed twice is written once
        if (text) { withText += 1; await writeLine(descStreams[block], JSON.stringify([rec.job_id, text])); }
        rec.d = block;
        const band = ageBand(rec.posted_at, builtAtMs);
        (byBand.get(band) || byBand.set(band, []).get(band)).push({ c: rec.company_board, p: rec.posted_at || '', id: rec.job_id, line: JSON.stringify(rec) });
      }
      for (const s of descStreams) await endStream(s);
      const desc = [];
      let bytes = 0;
      for (let n = 0; n < blocks; n += 1) {
        const file = `desc/${source}-${String(n).padStart(4, '0')}.jsonl.${ext}`;
        // Quality 9: a 4.5 MB block packs in ~0.15 s instead of ~4 s at 11, for 9% more bytes (measured 2026-12-04).
        const packed = compress(await readFile(descTmp(n)), this.codec, 9);
        await writeFile(join(this.outDir, file), packed);
        desc.push(file);
        bytes += packed.length;
      }
      const header = `${JSON.stringify({ _boards: { [`${source}:*`]: { f: a.fetched_at || this.builtAt.toISOString() } } })}\n`;
      const shards = [];
      for (const band of [...byBand.keys()].sort((x, y) => x - y)) {
        const rows = byBand.get(band).sort((x, y) => x.c.localeCompare(y.c) || y.p.localeCompare(x.p) || x.id.localeCompare(y.id));
        const win = bandWindow(band, builtAtMs);
        let part = 0;
        const writeChunk = async (chunk) => {
          const body = Buffer.from(`${header}${chunk.map((r) => r.line).join('\n')}\n`);
          const packed = compress(body, this.codec);
          if (packed.length > SHARD_MAX_BYTES && chunk.length > 1) {
            const mid = Math.ceil(chunk.length / 2);
            await writeChunk(chunk.slice(0, mid));
            await writeChunk(chunk.slice(mid));
            return;
          }
          const file = `shards/${source}-b${band}-p${part}.jsonl.${ext}`;
          await writeFile(join(this.outDir, file), packed);
          const dates = chunk.map((r) => r.p).filter(Boolean).sort();
          shards.push({ file, ats: source, band, part, jobs: chunk.length, bytes: packed.length, raw_bytes: body.length,
            posted_from: win.posted_from, posted_to: win.posted_to, newest: dates[dates.length - 1] || null, oldest: dates[0] || null });
          part += 1;
          bytes += packed.length;
        };
        let chunk = [];
        let size = 0;
        for (const r of rows) {
          chunk.push(r);
          size += r.line.length + 1;
          if (size >= RAW_CHUNK[this.codec === 'gz' ? 'gz' : 'br']) { await writeChunk(chunk); chunk = []; size = 0; }
        }
        if (chunk.length) await writeChunk(chunk);
      }
      out[source] = { ...a.meta, jobs: kept.length, jobs_read: a.jobs, duplicates_within_source: dupSelf, duplicates_of_employer_boards: dupEmployer, jobs_of_covered_employers: coveredEmployer,
        with_description: withText, fetched_at: a.fetched_at, bytes, desc_block_jobs: AGG_DESC_BLOCK_JOBS, desc, shards };
    }
    return out;
  }

  /**
   * Stored descriptions (STORED_DESCRIPTION_ATS) -> manifest.desc ({ ats: { jobs, block_jobs, bytes,
   * left_out_no_description, files } }) or null when no board of such a platform was added. Files:
   * desc/<ats>-<block>.jsonl.<ext>, [job_id, text] lines, one posted-date band per file.
   */
  async finishStored(ext) {
    if (!this.stored.size) return null;
    const out = {};
    for (const [ats, st] of [...this.stored].sort((x, y) => x[0].localeCompare(y[0]))) {
      const files = [];
      let bytes = 0;
      if (st.streams.length) await mkdir(join(this.outDir, 'desc'), { recursive: true });
      for (let n = 0; n < st.streams.length; n += 1) {
        await endStream(st.streams[n]);
        const file = `desc/${ats}-${String(n).padStart(4, '0')}.jsonl.${ext}`;
        const packed = compress(await readFile(join(this.tmpDir, `desc-${ats}-${n}.jsonl`)), this.codec, 9);
        await writeFile(join(this.outDir, file), packed);
        files.push(file);
        bytes += packed.length;
      }
      out[ats] = { jobs: st.jobs, block_jobs: STORED_DESC_BLOCK_JOBS, bytes, left_out_no_description: st.left_out, files };
    }
    return out;
  }

  /** Dedupe, group by (ATS, posted-date band), order by board, shard, compress, write manifest. */
  async finish() {
    await endStream(this.raw);
    const builtAtMs = this.builtAt.getTime();
    const groups = new Map();
    const groupPath = (ats, band) => join(this.tmpDir, `g-${ats}-${band}.jsonl`);
    let kept = 0;
    let tech = this.tech ? new TechAggregator() : null;
    for await (const line of readLines(join(this.tmpDir, 'raw.jsonl'))) {
      const { bk, key, rec, x, text } = JSON.parse(line);
      const entry = this.best.get(key);
      if (!entry || entry.lite.job_id !== rec.job_id || entry.done) continue;
      entry.done = true;
      if (STORED.has(rec.ats)) {
        // Kept rows only, in board order: the description goes to a block of its posted-date band, the row remembers
        // which one.
        const st = this.stored.get(rec.ats);
        const band = ageBand(rec.posted_at, builtAtMs);
        const n = st.inBand.get(band) || 0;
        st.inBand.set(band, n + 1);
        st.jobs += 1;
        const key = `${band}/${Math.floor(n / STORED_DESC_BLOCK_JOBS)}`;
        if (!st.blockOf.has(key)) {
          st.blockOf.set(key, st.streams.length);
          st.streams.push(createWriteStream(join(this.tmpDir, `desc-${rec.ats}-${st.streams.length}.jsonl`)));
        }
        const block = st.blockOf.get(key);
        await writeLine(st.streams[block], JSON.stringify([rec.job_id, text]));
        rec.d = block;
      }
      if (tech) {
        try { tech.add(bk, rec, x); } catch (e) { this.techFailed(e); tech = null; }
      }
      const dups = [...new Set(entry.dups)].filter((id) => id !== rec.job_id).sort();
      if (dups.length) rec.duplicate_sources = dups;
      const band = ageBand(rec.posted_at, builtAtMs);
      const gk = `${rec.ats}|${band}`;
      if (!groups.has(gk)) groups.set(gk, createWriteStream(groupPath(rec.ats, band)));
      await writeLine(groups.get(gk), JSON.stringify({ bk, rec }));
      kept += 1;
    }
    for (const s of groups.values()) await endStream(s);

    const shards = [];
    const boardShards = new Map();
    const boardCounts = new Map();
    const atsCounts = {};
    let totalBytes = 0;
    const ext = this.codec === 'gz' ? 'gz' : 'br';
    const desc = await this.finishStored(ext);
    const order = [...groups.keys()].map((k) => k.split('|')).map(([ats, band]) => [ats, Number(band)])
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
    for (const [ats, band] of order) {
      const rows = [];
      for await (const line of readLines(groupPath(ats, band))) {
        const { bk, rec } = JSON.parse(line);
        rows.push({ bk, p: rec.posted_at || '', id: rec.job_id, line: JSON.stringify(rec) });
      }
      // Board-contiguous order lets the compressor fold a company's repeated text; the Actor sorts
      // each shard's matches by posted_at before delivering.
      rows.sort((a, b) => a.bk.localeCompare(b.bk) || b.p.localeCompare(a.p) || a.id.localeCompare(b.id));
      const win = bandWindow(band, builtAtMs);
      let part = 0;
      const writeChunk = async (chunk) => {
        const header = { _boards: {} };
        for (const r of chunk) {
          if (header._boards[r.bk]) continue;
          const b = this.boards.get(r.bk);
          header._boards[r.bk] = { t: b.token, ...(b.region ? { r: b.region } : {}), f: b.fetched_at, kw: b.kw };
        }
        const body = Buffer.from(`${JSON.stringify(header)}\n${chunk.map((r) => r.line).join('\n')}\n`);
        const packed = compress(body, this.codec);
        if (packed.length > SHARD_MAX_BYTES && chunk.length > 1) {
          const mid = Math.ceil(chunk.length / 2);
          await writeChunk(chunk.slice(0, mid));
          await writeChunk(chunk.slice(mid));
          return;
        }
        const file = `shards/${ats}-b${band}-p${part}.jsonl.${ext}`;
        await writeFile(join(this.outDir, file), packed);
        const idx = shards.length;
        const dates = chunk.map((r) => r.p).filter(Boolean).sort();
        shards.push({
          file, ats, band, part, jobs: chunk.length, bytes: packed.length, raw_bytes: body.length,
          posted_from: win.posted_from, posted_to: win.posted_to,
          newest: dates[dates.length - 1] || null, oldest: dates[0] || null,
        });
        for (const r of chunk) {
          if (!boardShards.has(r.bk)) boardShards.set(r.bk, new Set());
          boardShards.get(r.bk).add(idx);
          boardCounts.set(r.bk, (boardCounts.get(r.bk) || 0) + 1);
        }
        part += 1;
        totalBytes += packed.length;
        atsCounts[ats] = (atsCounts[ats] || 0) + chunk.length;
      };
      let chunk = [];
      let size = 0;
      for (const r of rows) {
        chunk.push(r);
        size += r.line.length + 1;
        if (size >= RAW_CHUNK[this.codec === 'gz' ? 'gz' : 'br']) { await writeChunk(chunk); chunk = []; size = 0; }
      }
      if (chunk.length) await writeChunk(chunk);
    }

    const directory = [];
    for (const [bk, b] of [...this.boards.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
      const s = boardShards.get(bk);
      if (!s) continue; // board had no kept jobs
      directory.push([b.ats, b.token, b.name, boardCounts.get(bk) || 0, [...s].sort((x, y) => x - y)]);
    }
    const dirGz = gzipSync(Buffer.from(JSON.stringify(directory)), { level: 9 });
    await writeFile(join(this.outDir, 'directory.json.gz'), dirGz);

    const manifest = {
      format: INDEX_FORMAT,
      codec: this.codec === 'gz' ? 'gzip' : 'brotli',
      built_at: this.builtAt.toISOString(),
      boards: directory.length,
      boards_fetched: this.boards.size,
      jobs: kept,
      jobs_before_dedupe: this.rawJobs,
      bytes: totalBytes + dirGz.length,
      ats_counts: atsCounts,
      age_bands_days: AGE_BANDS.map(([lo, hi]) => [lo, hi === Infinity ? null : hi]),
      directory: 'directory.json.gz',
      shards,
    };
    if (tech && this.tech) {
      try {
        const t0 = Date.now();
        const out = tech.finish(this.boards, this.builtAt);
        const gz = gzipSync(Buffer.from(JSON.stringify(out.data)), { level: 9 });
        await writeFile(join(this.outDir, TECH_ASSET_FILE), gz);
        manifest.companies_tech = TECH_ASSET_FILE;
        manifest.companies_tech_stats = {
          ...out.stats, bytes: gz.length, extract_ms: Math.round(this.techMs), write_ms: Date.now() - t0,
        };
        manifest.bytes += gz.length;
      } catch (e) { this.techFailed(e); }
    }
    // Aggregator sources: a separate list, so Actors built before a source existed never read its rows.
    const agg = await this.finishAggregated(builtAtMs, ext);
    if (agg) {
      manifest.agg = agg;
      manifest.bytes += Object.values(agg).reduce((n, x) => n + x.bytes, 0);
    }
    if (desc) {
      manifest.desc = desc;
      manifest.bytes += Object.values(desc).reduce((n, x) => n + x.bytes, 0);
    }
    if (this.techError) manifest.companies_tech_stats = { error: this.techError };
    await writeFile(join(this.outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
    await rm(this.tmpDir, { recursive: true, force: true });
    return manifest;
  }
}

/**
 * Per-board technology counts for companies_tech.json.gz (format: technographics.js). Fed with the jobs the index
 * keeps after its dedupe, so the same opening on two boards counts once. Memory: one small tuple per job that names a
 * technology.
 */
export class TechAggregator {
  constructor() {
    this.boards = new Map(); // bk -> { o, x, L: Map(location -> i), D: Map(dept -> i), jobs: [...] }
    this.byAts = {};
  }

  /** One kept slim record + its [tech ids "3.17", has description 0|1] from addBoard(). */
  add(bk, rec, x) {
    let b = this.boards.get(bk);
    if (!b) { b = { o: 0, x: 0, L: new Map(), D: new Map(), jobs: [] }; this.boards.set(bk, b); }
    const a = this.byAts[rec.ats] || (this.byAts[rec.ats] = { jobs: 0, with_text: 0, with_tech: 0 });
    b.o += 1;
    a.jobs += 1;
    if (x?.[1]) { b.x += 1; a.with_text += 1; }
    if (!x?.[0]) return;
    a.with_tech += 1;
    const li = [];
    for (const l of rec.locations || []) {
      if (!b.L.has(l)) b.L.set(l, b.L.size);
      li.push(b.L.get(l));
    }
    const dept = rec.department || rec.team || null;
    if (dept && !b.D.has(dept)) b.D.set(dept, b.D.size);
    b.jobs.push({ t: x[0], n: x[0].split('.').length, cc: (rec.country_codes || []).join('.'), li: li.join('.'),
      di: dept ? b.D.get(dept) : -1, url: rec.job_url || null, p: rec.posted_at || '' });
  }

  /** -> { data (the asset), stats }. Sample job URLs: per board, up to TECH_SAMPLES_PER_TECH jobs per technology,
   * picking the jobs that name the most technologies first (newest first among equals). */
  finish(boardMeta, builtAt) {
    const out = [];
    let jobs = 0;
    let samples = 0;
    for (const [bk, b] of [...this.boards].sort((p, q) => p[0].localeCompare(q[0]))) {
      if (!b.jobs.length) continue;
      const meta = boardMeta.get(bk);
      if (!meta) continue;
      const order = b.jobs.map((j, i) => i).sort((i, k) => b.jobs[k].n - b.jobs[i].n || b.jobs[k].p.localeCompare(b.jobs[i].p));
      const per = new Map();
      const keep = new Set();
      for (const i of order) {
        const j = b.jobs[i];
        if (!j.url) continue;
        const tids = j.t.split('.');
        if (!tids.some((t) => (per.get(t) || 0) < TECH_SAMPLES_PER_TECH)) continue;
        for (const t of tids) per.set(t, (per.get(t) || 0) + 1);
        keep.add(i);
      }
      samples += keep.size;
      jobs += b.jobs.length;
      out.push({
        a: meta.ats, t: meta.token, ...(meta.region ? { r: meta.region } : {}), n: meta.name, f: meta.fetched_at, o: b.o, x: b.x,
        L: [...b.L.keys()], D: [...b.D.keys()],
        j: b.jobs.map((j, i) => (keep.has(i) ? [j.t, j.cc, j.li, j.di, j.url] : [j.t, j.cc, j.li, j.di])),
      });
    }
    return {
      data: {
        format: 1, built_at: builtAt.toISOString(), dictionary_version: TECH_DICTIONARY_VERSION,
        technologies: TECHNOLOGIES.map((t) => [t.slug, t.name, t.category]),
        boards: out,
      },
      stats: { boards: out.length, jobs_with_technology: jobs, sample_urls: samples, by_ats: this.byAts },
    };
  }
}
