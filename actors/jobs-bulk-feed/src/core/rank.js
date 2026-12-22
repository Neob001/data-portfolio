// Keyword relevance ranking (owner approval "J1 ranking", 2026-09-25) and a bounded top-K collector.
//
// Every keyword is matched at the best of three levels:
//   title       - the phrase occurs in the job title at a word start ("engineer" ~ "Engineering Manager")
//   department  - the phrase, or every word of it, occurs in the department / team
//   description - every word of it occurs in the job's vocabulary (title + department/team + the first
//                 ~1,500 description characters, i.e. the index `kw` field)
// match_score (0-100) = tier base + up to 10 points for the share of keywords matched anywhere:
//   every keyword in the title  base 90 -> always 100
//   some keyword in the title   base 60 -> 60..70
//   department / team match     base 40 -> 40..50
//   description-only match      base 20 -> 20..30
// Ties are broken by the newest posted_at, then job_id (a total order, so paging by rank is exact).
import { compileKeyword, normText, jobKeywordTokens } from './keywords.js';

export const KEYWORD_SCOPES = ['title', 'title_and_department', 'title_and_description'];
export const MATCHED_IN = ['title', 'department', 'description', null];

const NO_KEYWORDS = Object.freeze({ score: null, matched_in: null });

const hasWord = (set, t) => set.has(t) || set.has(`${t}s`) || set.has(`${t}es`);

/**
 * keywords -> rank(job) returning { score, matched_in } when the job passes the keyword filter, or
 * null when it does not. Without keywords every job passes with { score: null, matched_in: null }.
 * @param keywords string[]  @param match 'any'|'all'  @param scope one of KEYWORD_SCOPES
 */
export function compileRanker(keywords, match = 'any', scope = 'title_and_description') {
  const kws = (keywords || []).map(compileKeyword).filter((k) => k.phrase);
  if (!kws.length) return () => NO_KEYWORDS;
  const useDept = scope !== 'title';
  const useDesc = scope === 'title_and_description';
  const n = kws.length;
  return (job) => {
    const titleNorm = normText(job.title);
    const titlePad = ` ${titleNorm}`;
    let dept = null;
    let vocab = null;
    let t = 0;
    let d = 0;
    let s = 0;
    for (const k of kws) {
      if (titlePad.includes(` ${k.phrase}`)) { t += 1; continue; }
      if (useDept) {
        if (!dept) {
          const text = normText([job.department, job.team].filter(Boolean).join(' '));
          dept = { pad: ` ${text}`, words: new Set(text.split(' ').filter(Boolean)) };
        }
        if (dept.pad.includes(` ${k.phrase}`) || k.tokens.every((w) => hasWord(dept.words, w))) { d += 1; continue; }
      }
      if (useDesc) {
        // Index rows carry `kw` (job words + the board's shared words); live rows are tokenized here.
        if (!vocab) {
          vocab = new Set([...titleNorm.split(' '),
            ...(typeof job.kw === 'string' ? job.kw.split(' ') : jobKeywordTokens(job))]);
        }
        if (k.tokens.every((w) => hasWord(vocab, w))) { s += 1; continue; }
      }
      if (match === 'all') return null;
    }
    const hits = t + d + s;
    if (!hits) return null;
    const base = t === n ? 90 : t ? 60 : d ? 40 : 20;
    return {
      score: base + Math.round((10 * hits) / n),
      matched_in: t ? 'title' : d ? 'department' : 'description',
    };
  };
}

// ------------------------------------------------------------------ raw-line prefilter
// A keyword search reads every needed shard, and for most lines the work (JSON.parse, record expansion,
// title normalization, the vocabulary Set) ends in "no match". compileLinePrefilter() answers one question
// on the raw index line, before any of that: can this job pass the keyword filter at all?
//
// It may say "yes" for a job that then fails the real filter; it must never say "no" for a job the real
// filter (compileRanker above) accepts. Why the test is safe:
//  - Every way a keyword can hit (phrase in the title, phrase or words in department/team, words in the
//    vocabulary of title + kw) needs each of the keyword's tokens to occur, as a word or the start of one,
//    in the normalized title, department, team or kw. So each token is a substring of that normalized text.
//  - A token is a run of [a-z0-9+#]. normText() only lowercases, decomposes (NFKD), deletes combining
//    marks and turns every other character into a space, so the same run is a substring of the raw field
//    values after foldText() (the same three steps without the last).
//  - The fields are cut out of the raw JSON line without parsing it. That relies on slim records being
//    flat (index_format.js: strings, numbers, null and arrays of strings; `kw` last), so `"title":` with
//    unescaped quotes can only be the key itself. A value holding any backslash escape is not trusted.
//  - The board's shared words are not in the job's line (they sit in the shard header), so a token missing
//    from the line still counts as possible when the header says the line's board has it.
//  - Whenever the test cannot read something with certainty, the line is kept and parsed as before.
const NON_ASCII = /[^\x00-\x7f]/;
const COMBINING_MARKS = /[\u0300-\u036f]/g;

/** The steps of normText() that decide which letters sit next to each other. */
export function foldText(s) {
  return NON_ASCII.test(s) ? s.toLowerCase().normalize('NFKD').replace(COMBINING_MARKS, '') : s.toLowerCase();
}

/**
 * Value of a top-level string field in a raw slim-record line: the string, '' when the key is absent or
 * null, or null when it cannot be read with certainty (an escape in the value, or another value type).
 */
export function rawField(line, name) {
  const mark = `"${name}":`;
  const at = line.indexOf(mark);
  if (at < 0) return '';
  const from = at + mark.length;
  if (line.charCodeAt(from) !== 34) return line.startsWith('null', from) ? '' : null;
  const to = line.indexOf('"', from + 1);
  if (to < 0) return null;
  const v = line.slice(from + 1, to);
  return v.includes('\\') ? null : v;
}

/** The `kw` value of a raw slim-record line (always its last field), with the same three outcomes as rawField. */
function rawKw(line) {
  const at = line.lastIndexOf('"kw":');
  if (at < 0) return '';
  if (!line.endsWith('"}') || line.charCodeAt(at + 5) !== 34) return line.startsWith('null}', at + 5) ? '' : null;
  const v = line.slice(at + 6, line.length - 2);
  return v.includes('"') || v.includes('\\') ? null : v;
}

/**
 * keywords -> null (no keywords: nothing to prefilter) or { forShard(boards) -> (line) => boolean }.
 * forShard takes the shard header's `_boards` map; the returned test is false only for a raw job line
 * that compileRanker(keywords, match, scope) would reject.
 */
export function compileLinePrefilter(keywords, match = 'any', scope = 'title_and_description') {
  const kws = (keywords || []).map(compileKeyword).filter((k) => k.phrase);
  if (!kws.length) return null;
  const useDept = scope !== 'title';
  const useKw = scope === 'title_and_description';
  const tokens = [...new Set(kws.flatMap((k) => k.tokens))];
  const all = match === 'all';
  return {
    forShard(boards) {
      // token -> header keys of the boards whose shared words may hold it
      const boardHas = new Map();
      if (useKw) {
        for (const [key, b] of Object.entries(boards || {})) {
          if (!b || b.kw === undefined || b.kw === null || b.kw === '') continue;
          for (const t of tokens) {
            if (typeof b.kw === 'string' && !b.kw.includes(t)) continue;
            if (!boardHas.has(t)) boardHas.set(t, new Set());
            boardHas.get(t).add(key);
          }
        }
      }
      return (line) => {
        const title = rawField(line, 'title');
        if (title === null) return true;
        let own = title;
        if (useDept) {
          const dept = rawField(line, 'department');
          const team = rawField(line, 'team');
          if (dept === null || team === null) return true;
          own = `${title} ${dept} ${team}`;
        }
        const kw = useKw ? rawKw(line) : '';
        if (kw === null) return true;
        const text = foldText(own);
        let boardKeys; // undefined: not looked up yet; null: board unknown
        const possible = (t) => {
          if (text.includes(t) || kw.includes(t)) return true;
          const keys = boardHas.get(t);
          if (!keys) return false;
          if (boardKeys === undefined) {
            const ats = rawField(line, 'ats');
            const token = rawField(line, 'company_board');
            boardKeys = !ats || !token ? null
              : [`${ats}:${token.toLowerCase()}`, `${ats}:eu:${token.toLowerCase()}`, `${ats}:*`];
          }
          return boardKeys === null || boardKeys.some((k) => keys.has(k));
        };
        const hit = (k) => k.tokens.every(possible);
        return all ? kws.every(hit) : kws.some(hit);
      };
    },
  };
}

/** Rank order: higher match_score first, then newest posted_at, then job_id. <0 when a ranks before b. */
export function rankCmp(a, b) {
  const sa = a.match_score ?? -1;
  const sb = b.match_score ?? -1;
  if (sa !== sb) return sb - sa;
  const pa = a.posted_at || '';
  const pb = b.posted_at || '';
  if (pa !== pb) return pa < pb ? 1 : -1;
  return a.job_id < b.job_id ? -1 : a.job_id > b.job_id ? 1 : 0;
}

/** Newest-first order used when no keywords are given. */
export function newestCmp(a, b) {
  return (b.posted_at || '').localeCompare(a.posted_at || '') || a.job_id.localeCompare(b.job_id);
}

/** Keeps the best `k` items under `cmp` in a binary heap whose root is the worst kept item. */
export class TopK {
  constructor(k, cmp = rankCmp) {
    this.k = Math.max(1, k);
    this.cmp = cmp;
    this.heap = [];
    this.dropped = 0; // candidates rejected or evicted: > 0 means there is more below the kept set
  }

  get size() { return this.heap.length; }

  // "worse(a, b)": a ranks after b.
  worse(a, b) { return this.cmp(a, b) > 0; }

  push(item) {
    const h = this.heap;
    if (h.length < this.k) {
      h.push(item);
      let i = h.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!this.worse(h[i], h[p])) break;
        [h[i], h[p]] = [h[p], h[i]];
        i = p;
      }
      return true;
    }
    this.dropped += 1;
    if (!this.worse(h[0], item)) return false; // not better than the worst kept item
    h[0] = item;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < h.length && this.worse(h[l], h[m])) m = l;
      if (r < h.length && this.worse(h[r], h[m])) m = r;
      if (m === i) break;
      [h[i], h[m]] = [h[m], h[i]];
      i = m;
    }
    return true;
  }

  /** Kept items, best first. */
  sorted() { return [...this.heap].sort(this.cmp); }
}
