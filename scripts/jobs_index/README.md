# jobs_index: company directory + jobs index for `actors/ats-jobs-feed`

Zero-token pipeline (stdlib Python + Node 22, no model calls, no API keys) that produces:

1. **`boards.json`**: the company directory. Every public ATS job board we know about that had at least one open job when it was last checked. This file is committed.
2. **`index/`**: the slim jobs search index that the Actor reads in search mode (~40–60 MB). It is rebuilt daily, hosted at the Actor's `INDEX_BASE_URL`, and not committed. Full descriptions are fetched live by the Actor.

```
discover_boards.py  ->  candidates.json  ->  validate_boards.py  ->  boards.json  ->  build_index.mjs  ->  index/
  (Common Crawl)          (tokens)            (1 API call/board)     (directory)     (all jobs)            (upload)
```

## Commands

```bash
cd scripts/jobs_index
# (a) refresh the company directory (resumable: re-run to continue after an interruption)
~/.local/bin/python3.12 discover_boards.py            # latest 2 crawls; auto walk-back for hosts with no pages
~/.local/bin/python3.12 discover_jazzhr.py            # JazzHR companies from JazzHR's public job sitemaps -> jazzhr_candidates.json
~/.local/bin/python3.12 validate_boards.py            # rechecks boards not checked in the last 20h
# (b) build the index (from the repo root or anywhere)
node build_index.mjs                                  # -> index/  (--transport curl behind an HTTP proxy; --skip-ats workable; --codec gz)
node build_index.mjs --limit 500 --out /tmp/idx       # representative subset (round-robin across ATSs)
```

Then publish with `publish_index.sh` (see Publishing and hosting).

## Sources and terms (checked 2026-09-18)

| ATS | Endpoint used | Docs / terms | Verdict |
|---|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | [developers.greenhouse.io/job-board.html](https://developers.greenhouse.io/job-board.html) | **Included.** The docs say job board data is publicly available and GET endpoints need no authentication. robots.txt disallows only `/embed/`. |
| Lever | `api.lever.co/v0/postings/{company}?mode=json` (EU: `api.eu.lever.co`) | [github.com/lever/postings-api](https://github.com/lever/postings-api) | **Included.** The README says published postings "are publicly viewable" and "may be scraped by third parties". robots.txt sets `Crawl-delay: 1`, which we honour: at most one Lever request starts per second. |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true` | [developers.ashbyhq.com/docs/public-job-posting-api](https://developers.ashbyhq.com/docs/public-job-posting-api) | **Included.** Public and unauthenticated. The docs and [ashbyhq.com terms](https://www.ashbyhq.com/terms) contain no restriction on reading published postings. |
| Workable | `apply.workable.com/api/v1/widget/accounts/{subdomain}?details=true` | [help.workable.com: Using the Workable API to create a careers page](https://help.workable.com/hc/en-us/articles/115012771647) | **Included.** Workable documents the public `www.workable.com/api/accounts/{subdomain}?details=true`, which redirects to this widget endpoint. apply.workable.com robots.txt allows everything and sets `Content-Signal: search=yes`. The [customer terms](https://www.workable.com/terms) bind account holders, not readers of published jobs. **Rate limit:** after ~3,650 requests at 1–2 requests/s on 2026-09-18, it answered `429` with `Retry-After: 83276` (~23 h). The scripts now pace Workable at ≥3 s per request and stop calling it for the rest of the run on a long `Retry-After`. |
| Recruitee | `{company}.recruitee.com/api/offers/` | [docs.recruitee.com/reference/offers](https://docs.recruitee.com/reference/offers) ("Careers Site API") | **Included.** Public Careers Site API that "returns a collection of published company jobs" and needs no auth. |
| Workday | `POST {tenant}.{wdN}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs` (list, 20 per page) and `GET …/wday/cxs/{tenant}/{site}/job/{path}` (one job) | Owner approval J3 (2026-10-09). No vendor API docs: this is the JSON each public career site loads for its visitors. | **Included, with robots.txt checks.** Tenant hosts publish `Allow: /{site}/` (+ a sitemap) and disallow other sites / `/refreshFacet/`. Before any call we evaluate the host's robots.txt (RFC 9309, longest match) for `/wday/cxs/{tenant}/{site}/jobs`, `…/job/` and `/{site}/` and skip the site if any is disallowed (or robots.txt is unreachable / answers with HTML). See "Workday" below. |
| Personio | `{company}.jobs.personio.de/xml` (+ `?language=en` only for positions without default-language text) | [developer.personio.de: Retrieving open positions](https://developer.personio.de/docs/retrieving-open-job-positions) | **Included** (owner approval J5, 2026-10-14). Personio documents the XML feed of every career page for job portals and company sites; its [GTC](https://www.personio.com/terms/) bind customers and say nothing against reading published positions. robots.txt per host first: most answer `Allow: /`, but a company can set `Disallow: /` (career page switched off), and those boards are never read. |
| Teamtailor | `{company}.teamtailor.com/jobs.rss` (`?offset=100, 200…`, 100 items per page) | The feed is linked from each career site's `/jobs` page (`rel="alternate"`). No authenticated Teamtailor API is used. | **Included** (J5). Career-site robots.txt disallows only `/app/`, `/messages/`, `/messenger/`, `/facebook/tab/`, `/jobs/internal/` (and all of it for one named AI-data crawler), with `Content-Signal: search=yes, ai-train=no, ai-input=yes`: we build a job search index, no model training. Checked per host before any other request. The [terms](https://www.teamtailor.com/en/terms-and-conditions/) are a customer agreement with no clause on reading published jobs. |
| JazzHR | `{company}.applytojob.com/apply` (career page) + job pages' schema.org JobPosting | [Employ JazzHR ToS](https://www.employinc.com/jazzhr-terms-of-service/) (customer agreement) | **Included** (owner approval 2026-11-16). robots.txt per host (disallows only `/cb` for generic agents), job paths checked too. Companies from JazzHR's public job sitemaps. See "JazzHR and Pinpoint". |
| Oracle Recruiting Cloud | `GET {pod}.fa[.{region}].oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions` (list, 200 per page) and `…/recruitingCEJobRequisitionDetails` (one job) | Owner approval 2026-12-16 (source oracle-recruiting-cloud, Tier A). No public API promise: this is the JSON each public career site loads for its visitors. | **Included, with robots.txt checks and an allow-list of fields.** Almost every pod has no robots.txt (404 = no rules, R1); pods answering 403 are never read. Contact and hiring-manager fields are never requested. See "Oracle Recruiting Cloud". |
| Pinpoint | `{company}.pinpointhq.com/postings.json` (+ job page JSON-LD for the date) | No public ToS clause found (AUP: no e-mail harvesting) | **Included** (owner approval 2026-11-16). robots.txt varies per tenant: 17 of 166 candidates disallow `/postings.json` and are never read; single disallowed postings are dropped. |
| BambooHR | `{company}.bamboohr.com/careers/list` | [bamboohr.com/legal/terms-of-service](https://www.bamboohr.com/legal/terms-of-service) | **Excluded (2026-10-14, before any build).** robots.txt only disallows `/jobs/embed*.php`, but the Terms of Service cover "the Service offered at bamboohr.com … however accessed" and §4.2 forbids using it "with any robot, spider, other automated device, or manual process to monitor or copy any content from the Service". The careers pages are hosted on the Service, so automated reading is ToS-forbidden (CLAUDE.md rule 3). |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{id}/postings` | [developers.smartrecruiters.com/docs/posting-api](https://developers.smartrecruiters.com/docs/posting-api) | **Excluded.** `api.smartrecruiters.com/robots.txt` is `User-agent: * / Disallow: /` (only LinkedInBot is allowed on `/v1/companies/`). The docs also present the Posting API as a customer tool for building their own career site, with API-key/OAuth authentication. |

**Personal data:** no ATS field that names a person (Greenhouse `metadata`, Recruitee `mailbox_email`, etc.) is copied into records. In descriptions, `actors/ats-jobs-feed/src/core/text.js:redactContacts` replaces the following with `[… redacted]`:
- e-mail addresses, including obfuscated ones like `name(at)domain`
- phone numbers
- labelled contact names ("Recruiter: Jane Doe", "Ansprechpartner: …")
- capitalized name runs in contact sentences, meaning sentences that held an e-mail or phone number or that invite the reader to contact someone ("Neem contact op met …", "Reach out to …")

This is best-effort, and it over-redacts contact lines rather than under-redacting them. On 12,800 real Recruitee descriptions it changed 21% of them, mostly by removing e-mail addresses.

## Discovery details (`discover_boards.py`)

- Hosts: `boards.greenhouse.io`, `job-boards.greenhouse.io`, `jobs.lever.co`, `jobs.eu.lever.co`, `jobs.ashbyhq.com`, `apply.workable.com`, `*.recruitee.com`, plus the career-site hosts `*.myworkdayjobs.com`, `*.myworkdaysite.com`, `*.jobs.personio.de`, `*.jobs.personio.com` and `*.teamtailor.com` (token = the host labels). The board token is the first path segment, or the subdomain for Recruitee. Tokens are normalized (lowercase where the API is case-insensitive), reserved paths are removed and duplicates are dropped.
- The script first tries the public CDX API (`index.commoncrawl.org`) with sleeps and retries. When that fails (it returned HTTP 504 for every query on 2026-09-18), it reads the same index directly from `data.commoncrawl.org`: it binary-searches `cluster.idx` with Range requests, then fetches only the compressed CDX blocks where the board token changes.
- Recent crawls (2026-30, 2026-34) contain only `robots.txt` for `jobs.lever.co`. For any host with zero tokens, the script walks back through older crawls (`--walk-back`, default 12) until it finds board pages.
- The work is checkpointed per (crawl, host) in `state/discover/`.

## Validation details (`validate_boards.py`)

- One API call per board. Concurrency per ATS: Greenhouse 8, Recruitee 8, Ashby 6, Workable 1 with ≥3 s spacing. Lever is paced to one request start per second (Crawl-delay: 1), with up to 8 slow responses in flight. Retries use backoff and honour `Retry-After`.
- Keeps boards with ≥1 open job. Records `ats, token, name, jobs, checked` (plus `region: "eu"` for EU Lever).
- Lever and Ashby APIs don't return a company name, so the script reads the `<title>` of the hosted board page. Ashby titles are often just "Jobs", and then the token is used as the name.
- Results are checkpointed in `state/validate.jsonl`. A re-run only re-checks boards older than `--max-age-hours`, plus any earlier transient failures (429, 5xx, timeouts).
- Circuit breaker: a `429` with `Retry-After` > 300 s stops all calls to that ATS for the rest of the run. The builder pauses that ATS on a 429 (30 s doubling to 5 min, slower pacing, the boards retried later; robots.txt 429/5xx count as "try later", never as permission) and stops it for the night after 6 pauses in a row without a success.
- Personio (`COOLDOWN_ATS`, since 2026-12-19): a `429` pauses the whole Personio queue (30 s, doubling to 5 min while nothing is answered in between) and doubles the spacing between requests (at most 2 s; halved again after 100 answered requests), the same rules as the builder. A request refused with 429 waits out the pause and is asked again; it never counts against the board. The queue is read longest-unchecked first and ends after 16 pauses in a row or `--cooldown-budget-min` (90); boards not reached stay as they are and come first the next night. Before this, Personio answered 429 after about 770 requests in 5 minutes, the alphabetical rest of the list failed every night, was kept for 14 days and then dropped (no Personio site from n to z in the index of 2026-12-19).

## Workday (added 2026-10-09, owner approval J3)

A Workday "board" is one public career site, `https://<tenant>.<wdN>.myworkdayjobs.com/<site>`, with the token `<tenant>.<wdN>/<site>` (e.g. `nvidia.wd5/NVIDIAExternalCareerSite`). Parsing, fetching and robots logic live in the shared core (`actors/ats-jobs-feed/src/core/transform.js`, `feed.js`, `robots.js`).

- **Endpoints:** `POST /wday/cxs/<tenant>/<site>/jobs` with `{"appliedFacets":{},"limit":20,"offset":N,"searchText":""}` → `{total, jobPostings:[{title, externalPath, locationsText, postedOn, bulletFields, remoteType?, timeType?}]}`. `limit` > 20 is rejected (HTTP 400); `total` is only set on the first page (later pages say 0) and is capped at 2,000. One job: `GET /wday/cxs/<tenant>/<site>/job/<location>/<slug>` → `{jobPostingInfo: {jobDescription (HTML), location, additionalLocations, country, timeType, remoteType?, startDate, …}, hiringOrganization}`. A closed job answers 404, a non-public site 403 `permission denied`, a wrong `wdN` 422.
- **robots.txt (checked before any call, per host):** tenant hosts publish `Allow: /<site>/` per public site, `Disallow:` for internal sites and `/refreshFacet/`. We evaluate RFC 9309 rules (our group or `*`, longest match, tie → Allow) for `/wday/cxs/<tenant>/<site>/jobs`, `…/job/` and `/<site>/`, as written and lowercased (site names are case-insensitive), and skip the site when any is disallowed, when robots.txt is unreachable or 5xx, or when it comes back as HTML. Gotcha: **asked with `Accept: text/html`, Workday hosts answer `/robots.txt` with their HTML app page** — request it with `Accept: text/plain` (the first validation pass on 2026-10-09 missed this, see LEARNINGS).
- **Record mapping:** `job_id = workday:<token>:<requisition id>` (the part after the last `_` of the posting path, e.g. `JR2026537`, stable across runs; a second posting of the same requisition falls back to the full slug). `posted_at` = UTC midnight of fetch day − N for "Posted Today / Yesterday / N Days Ago / 30+ Days Ago" (30+ → −30 days, meaning *at least* 30 days). `locations`: the label, or for "N Locations" the primary location from the posting path; descriptions and the full location list come from the detail call, only for delivered jobs. `workplace_type` from `remoteType` (Flex → hybrid) else location text; `employment_type` from `timeType`; no salary/department in Workday lists. `apply_url` = `job_url + /apply`. Company name: the site page's `og:title` ("Careers at X" / "X Careers"), else the tenant (`ibm` → `IBM`, `capitalone` → `Capitalone`).
- **Index:** list pages only (no descriptions, so `kw` is empty and keywords match Workday titles; ~38 bytes per job brotli). Delivery fetches one detail per delivered job (404 → closed, skipped, not charged).
- **Politeness:** one request in flight per host (sites of a tenant are read one after another), a global pacer across all Workday hosts (Actor 250 ms, validation 250 ms, index build 150 ms between request starts), `Retry-After` honoured (shared `http.js`; a Retry-After above 60 s fails fast and trips the builder's 429 breaker).
- **Discovery:** `discover_boards.py --ats workday` adds `*.myworkdayjobs.com` and `*.myworkdaysite.com/recruiting/<tenant>/<site>` to the Common Crawl scan (zipnum works: these hosts are only 5–77 CDX blocks per crawl). `--max-blocks N` bounds a run and resumes there next time (`state/discover/*.progress`). The result is committed as `workday_candidates.json`, which `validate_boards.py` reads in CI too (`--max-new` caps never-checked candidates per night).

**Measured 2026-10-09 (this machine, direct connection):**
- **Discovery:** 6 crawls (CC-MAIN-2026-17 … 2026-39), zipnum, **387 s** in total → **6,380 candidate sites** on 3,540 tenants (one crawl alone: ~3,500 sites).
- **Validation:** all 6,380 checked in ~100 min (0.94 s per site at 4 requests/s: robots.txt once per host, one jobs POST, one site-page GET for the name) → **4,796 sites with ≥1 open job on 2,996 tenants, 850,315 listed jobs** (median 40 per site, 63 sites at Workday's 2,000 cap). Other answers: 612 sites with 0 jobs, 435 × 422 (wrong `wdN` / tenant gone), 164 × 403 (site not public), 88 × 404, 6 transient. **279 sites (220 tenants) are disallowed by their robots.txt and are never called**; 136 of those tenants have no usable site at all.
- **Index build cost per site** (300-site sample, `--workday-max-jobs 400`, 8 workers @ 150 ms): 4.9 requests and 6.9 s per site (sequential pages, ~1.4 s per request incl. pacing), **5.1 requests/s, 0.95 s of wall time per site**; 299/300 ok, 30 cut at the cap. Slim records cost ~36 bytes per job (brotli); 11% of Workday postings are same-title/same-location duplicates within a site and are folded by the dedupe.
- **Nightly budget:** the whole directory needs Σ ceil(min(total, cap)/20) requests: cap 200 → 19.8k, **300 → 23.6k**, 400 → 26.4k, 2000 → 41.1k. At 5.1 requests/s, cap 300 takes **~77 min** and keeps ~427k jobs (50% of listed; the newest 300 per site). The Workday queue runs in parallel with the other ATSs, whose fetch phase is bounded by Workable (1,979 boards × 3 s ≈ 99 min), so with `--workday-budget-min 85` (no new site after 85 min, ≤90 s tail per site) the fetch phase still ends at ~100 min; dedupe/shard grows by ~4 min (13 s per 23k Workday jobs measured) → build ≈ 110 min (step timeout raised 120 → 140). If a night is slow, the budget cut skips the last sites of a daily-rotated order, so different sites miss out on different nights. Index size: +~15 MB.
- **Actor (local):** workday-jobs-api prefill with the published index (no Workday yet) → live fallback over 5 built-in sites: 15 rows in 62 s; ats-jobs-feed live mode on NVIDIA (2,000 jobs) + Salesforce (1,554): both read in full, 20 rows in 117 s; search mode on a local index: 10 rows in 7 s (one detail call per delivered job).

### Workday read on the owner's Mac (since 2026-11-21, owner OK in chat)

From 2026-11-16 Workday answers `robots.txt` with HTTP 429 to cloud IPs (GitHub runners, Apify) while the same request from the owner's Mac gets 200; the cloud build fell from ~4,000 sites / ~350k jobs to 10-161 sites, and longer 429 backoff did not help (11-19: 905 x 429, 122 pauses). So:

- `workday_local.sh` (run nightly by the local scheduled task `workday-local`, see `routines/workday_local.md`) runs **the same** `build_index.mjs --ats workday` from a detached worktree of `origin/main` (robots.txt rule R1 per host, same pacing, 429 backoff, newest 500 jobs per site; queue budget 150 min since nothing else runs in parallel), with `--emit-boards`: every board added is written as one gzipped JSON line `{board, name, jobs}` plus a final `{"_end": true, built_at, boards, jobs, by_ats}` line. It force-pushes that file (`workday_boards.jsonl.gz`, ~20 MB for all of Workday: no descriptions in Workday lists) as the only commit of the data-only branch **`workday-data`**, from a separate bare repo (`~/Library/Caches/factpipe-workday/data.git`), so the repo's own checkout and history are untouched.
- The nightly workflow fetches that branch and passes `--boards-from workday_boards.jsonl.gz`: if the file is complete, <= 168 h old (`--boards-from-max-age-h 168` since 2026-12-03; 72 h before, 36 h until 2026-11-30; age and minimum are checked per platform, the file also holds Workable since 2026-12-03) and has >= 500 boards (`--boards-from-min-boards`), its boards go through `IndexWriter.addBoard` exactly as fetched ones (dedupe, shards, directory, companies_tech), Workday is **not** requested from the cloud, and `build_report.json` shows `boards_from` (used / reason / built_at) and `by_ats.workday.source = "boards-from"`. Otherwise the build fetches Workday itself, as before.
- If the Mac misses runs for 3 days the file goes stale and the index loses Workday until the next local run (the build step limit is 200 min, so a cloud Workday fallback can no longer time out the whole build, as on 2026-11-28/29).

## Personio and Teamtailor (added 2026-10-14, owner approval J5)

Both are career-site feeds, so they share the Workday rules: **robots.txt of the board's host is requested first, with `Accept: text/plain`, and a 2xx `text/plain` file that allows every path we read, or no robots file at all (HTTP 404/410, RFC 9309; owner decision R1 2026-10-23), counts as permission** (other 4xx, 5xx, unreachable, another content type or an HTML body = never read that host). The same rule applies to Workday.

- **Personio:** token = the company subdomain; the `.de` host serves the same accounts as `.com`. One request per board (`/xml`, the account's default language) → `position` elements: `id, subcompany, office, additionalOffices, department, recruitingCategory, name, jobDescriptions, employmentType, schedule, seniority, yearsOfExperience, keywords, occupation, createdAt` and sometimes `salaryInformation {min, max, currencyCode, type}`. `?language=en` returns an **empty** description for positions without an English version (290 of 322 on one board), so it is only fetched when a default-language position has no text, to fill that one in. Mapping: `job_id = personio:<token>:<id>`, `job_url = apply_url = https://<token>.jobs.personio.de/job/<id>`, `company_name` = the position's `subcompany`, else the career page title ("Jobs bei X"), `department`, `team` = recruitingCategory, `locations` = office + additional offices (bare city names; geo.js knows more DACH cities now), `employment_type` from employmentType + schedule (intern/trainee/working_student → internship, freelance → contract, part-time → part_time), structured salary, `posted_at` = createdAt. Personio's `seniority` (student → intern, entry-level → entry, executive → executive; "experienced" → nothing) backs up the title rules, and `yearsOfExperience` (lt-1 → 0, 1-2 → 1, 2-5 → 2 …) is `years_experience_min` even without a description; both travel in the index as optional `seniority_hint` / `years_experience_hint`, so the `seniority` filter sees them too.
- **Teamtailor:** token = the labels before `.teamtailor.com` (`acme`, regional `acme.na`); a custom domain hosted by Teamtailor works in live mode as `teamtailor:careers.acme.com` (Common Crawl discovery only sees `*.teamtailor.com`). `/jobs.rss` holds 100 items per page and `?offset=N` pages on (a page that adds nothing ends the paging). Items: `title, description (HTML), pubDate, link, remoteStatus (none/hybrid/fully/temporary), guid, tt:locations (name, address, zip, city, country), tt:department, tt:role, tt:division`. Mapping: `job_id = teamtailor:<token>:<numeric id from the link>`, `job_url = apply_url = link`, `company_name` = channel title, `locations` = "city, country" (street address and zip are not copied), country codes from the country names, `workplace_type` none → onsite, hybrid → hybrid, fully → remote, temporary → from the text. Group career sites list their sister sites' jobs under the same global id and link, so Teamtailor jobs dedupe on that id.
- **Politeness:** one host per company; 250 ms between request starts per platform in the Actor and validation (4 boards in parallel), 200 ms in the nightly build (6 boards in parallel), each platform its own queue, time budget and 429 breaker.

**Measured 2026-10-14 (this machine):**
- **Discovery:** 6 crawls (CC-MAIN-2026-17 … 2026-39), zipnum, 459 s → **4,170 Personio** and **2,696 Teamtailor** candidates (committed as `personio_candidates.json`, `teamtailor_candidates.json`).
- **Validation** (83 min, both platforms in parallel; ~1.2 s per board per platform with 4 boards in flight: robots.txt, the feed and, for Personio, the career page for the name): **Personio 2,397 boards with ≥1 open position (22,853 listed)**; 1,057 answered 404 (account gone), 375 disallowed by robots.txt (all of them disallow `/xml`, i.e. the whole career page), 341 with 0 positions, 0 other. **Teamtailor 1,956 sites with ≥1 job (39,070 listed)**; 1 404, 309 robots (301 robots.txt 404 (site gone), 3 unreachable, 3 HTML instead of text/plain, 1 HTTP 403, 1 HTTP 429), 424 empty, 6 other.
- **Index build** (`--ats personio,teamtailor`, 6 boards in parallel per platform @ 200 ms): Personio 2,396 boards → 22,848 jobs (22,723 after dedupe) in 1,127 s fetch + 34 s shard; 5,302 requests (2,396 robots.txt + 2,396 feeds + 510 English feeds = 2.2 per board), 0.47 s of wall time per board (2.8 s end to end per board); 5.2 MB brotli in 9 shards. Teamtailor 1,956 boards → 38,071 jobs (37,107 after the id dedupe; 1 site cut at the 1,000-job cap) in 952 s fetch + 63 s shard; 2.06 requests per board on a 400-board sample (400 robots.txt + 423 feed pages), 0.49 s of wall time per board; 7.9 MB in 9 shards. 0 failed boards, no 429.
- **Nightly budget:** both queues finish in ~16–19 min, in parallel with Workable's ~100-min queue, so the fetch phase does not get longer. `--personio-budget-min 45 --teamtailor-budget-min 45` leave ~2.4× headroom for directory growth (`--max-new 1500` per night) and slow nights (the order rotates daily, so a cut skips different boards). Dedupe + brotli grow by ~1.6 min (97 s measured for both) → build step ≈ 111 min of its 140-min timeout (109 min before). Index: +59,830 jobs (+8.2%, 729,734 → 789,564) and +13.1 MB (65 → 78 MB).

## JazzHR and Pinpoint (added 2026-11-16, owner approvals "source jazzhr" / "source pinpoint")

Same robots rule as the other career sites (R1): **robots.txt of each company host is requested first with `Accept: text/plain`; a 2xx `text/plain` file allowing every path we read, or HTTP 404/410, counts as permission** (other 4xx, 5xx, unreachable, HTML = that host is never read). On top of the board paths, **each job page's own path must be allowed**: a tenant can disallow single postings, and those jobs are dropped without a request.

- **JazzHR** (`{co}.applytojob.com`, token = subdomain). Discovery: `discover_jazzhr.py` reads JazzHR's public job sitemaps `http://app.jazz.co/feeds/google/xml/0..4` (listed in every applytojob.com robots.txt; app.jazz.co robots.txt read first) and writes `jazzhr_candidates.json` (companies + provenance). Board = the career page `/apply` (all open jobs in one HTML page: title, location, sometimes department; robots.txt of the tenants disallows only `/cb` for generic agents). Each job page `/apply/{id}/{slug}` carries a schema.org `JobPosting` (JSON-LD: description, `datePosted`, `employmentType`, `baseSalary`, address); about half of the pages in the smoke run had none, and then only the page's `#job-description` block is read (description only). `job_id = jazzhr:{co}:{id}`.
- **Pinpoint** (`{co}.pinpointhq.com`, token = subdomain). Discovery: `discover_boards.py --ats pinpoint` (Common Crawl, `*.pinpointhq.com`) → `pinpoint_candidates.json`. Board = `/postings.json` (all postings with description sections, department, division, employment type, workplace type and published compensation; no posting date). `reporting_to` (a person) is never copied. The job page's JSON-LD gives `datePosted` and the country. `job_id = pinpoint:{co}:{posting uuid}` (the id in the public URL). `pinpoint.pinpointhq.com` itself is `Disallow: /`.
- **Terms (re-read 2026-11-16):** Employ's [JazzHR Terms of Service](https://www.employinc.com/jazzhr-terms-of-service/) and [Terms of Use](https://www.employinc.com/terms-of-service/) are customer agreements (Order Form / registration, "Customer's internal use"); neither mentions robots, scraping, crawling or reading published career pages, and applytojob.com pages link no other site terms. Pinpoint: no public ToS clause found (AUP bans harvesting e-mail addresses only; we redact them). Re-check Employ's legal pages before each release (sister brand Jobvite's terms do ban scraping).
- **Nightly build:** two more parallel queues (`--jazzhr-budget-min 80`, `--pinpoint-budget-min 30`), one request in flight per host, ≤4 resp. ≤2 request starts/s per platform, two passes each. Pass 1 reads lists (robots.txt + one request per board); pass 2 reads job pages, only for jobs not read on an earlier night, at most `--jazzhr-max-details 15` / `--pinpoint-max-details 10` per board, while the budget lasts (large boards fill over several nights; a job without page data is indexed from the list, undated). State between nights: `state/hosted/<ats>.json.gz` (restored with the rest of `state/`): each board's last list and the trimmed page data. JazzHR boards whose job set in tonight's sitemaps is unchanged since their last read (read < `--jazzhr-refresh-days 7` ago) get no list request and keep their original `fetched_at`; never-read boards go first. A board not reached in pass 1 or failing transiently is carried for ≤ `--hosted-carry-days 3`, minus jobs that left the sitemaps. Delivery: JazzHR jobs get their job page (description; 404/410 = closed, not charged); Pinpoint re-reads `postings.json`.

## Oracle Recruiting Cloud (added 2026-12, owner approval "source oracle-recruiting-cloud" 2026-12-16, rule 3 Tier A)

Public career sites on customer pods: `https://{pod}.fa[.{region}].oraclecloud.com/hcmUI/CandidateExperience/{lang}/sites/{site}`. Token = `{pod host without .oraclecloud.com}/{site number}`, e.g. `eglz.fa.us2/CX`; `job_id = oracle:{token}:{requisition id}`.

- **Personal data (Tier C, absolute):** Oracle's answers can name a recruiter contact and the hiring manager. Every request carries a `fields=` list (`ORACLE_LIST_FIELDS`, `ORACLE_DETAIL_FIELDS` in `core/transform.js`), so `ExternalContactName`, `ExternalContactEmail` and `HiringManager` are never transferred, and records are built from named fields only. `tests/oracle.test.mjs` and `tests/oracle_gate.test.mjs` feed made-up people into every answer and assert that none reaches a row, an index file or the emitted boards file. Never add `expand=all`, flex fields or a request without `fields=`.
- **Site number, not site name:** the list endpoint answers an unknown site with the jobs of the pod's default site (HTTP 200, no error). The real number is read from the site page (`data-sitenumber`); `validate_boards.py` records URL names as `alias`, pages without a number as `no_site` and "… Internal Site" (a company's own employees) as `internal`; none of the three is read.
- **Names:** `og:site_name`, cleaned (`oracleCompanyName` in JS = `oracle_company_name` in Python, tested on the same names). A site whose title names no company ("Students") takes the name of the customer's first site that does.
- **Several sites of one pod share requisitions** (11% of the jobs read): `mergeOraclePod()` keeps each on the pod's lowest site number and records the other ids in `duplicate_sources`.
- **Build:** off unless `build_index.mjs --oracle` is given: the rows have a new `ats` value, and an Actor built before 2026-12-16 crashes on a value its dataset schema does not list. Rebuild every jobs Actor first. Own queue, 6 pods at a time, one request in flight per pod, >= 250 ms between request starts, newest `--oracle-max-jobs` (2,000) per site, `--oracle-site-budget-s` 120, `--oracle-budget-min` 60. HTTP 429 pauses and slows the queue like the other platforms; 20 sites in a row answering 403 end it for the night. Lists carry a one-line summary at most; full descriptions are read when a job is delivered.
- **Measured on a GitHub runner, 2026-12-16** (validation of all 2,667 Common Crawl candidates, then one full read): validation 28 min, 1,526 sites with open jobs on 1,067 pods, robots.txt 403 on 4 and unreachable (mostly 503) on 27; read 16.2 min, 3,650 requests, 0 failures, no 403 or 429. 246,607 jobs at 2,000 per site, 211,108 after dedupe, 8.9 MB of index. The cap cuts 33 sites; at 1,000 per site the index has 34,000 jobs fewer, at 500 73,000 fewer. Sharding and compression add about 3.5 min.
- **At delivery** (full descriptions, one request per job, at most 4 request starts a second over all pods, like Workday): a local run on 2026-12-16 delivered 2,630 Oracle jobs of 377 pods. 115 (4%) have no text at all on the employer's own page, 4 were on a pod whose robots.txt answered 403 at that moment, and 2 of 303 from the largest pod got HTTP 429. Those rows are delivered with `description_status: "unavailable"`. 3,000 Oracle jobs with descriptions take about 12-15 minutes.
- **Dates** are days without a time (`PostedDate`), stored as midnight UTC, as for Workday, JazzHR and Workable. When testing, never mix an Oracle read with an older index: jobs dated the next day fill the whole "newest first" result.
- **Rollout, in this order** (merging the branch starts no build: `jobs-index.yml` is not changed by it, and the builder leaves Oracle out without `--oracle`):
  1. Merge `claude/source-oracle`, wait for green CI. The next one or two nightly runs check the candidates (at most 1,500 new ones a night); the index stays as it is.
  2. Rebuild all 12 jobs Actors from main with `scripts/rebuild_actors.py` (budget guard applies; no `--tag beta`): `ats-jobs-feed ats-jobs-scraper remote-jobs-feed companies-hiring company-jobs-scraper expired-jobs-checker jobs-bulk-feed companies-by-technology greenhouse-jobs-api lever-jobs-api ashby-jobs-api workday-jobs-api`. Check for each that the live build's dataset schema lists `oracle`. If one build fails, stop here.
  3. Only then a separate commit on main to `.github/workflows/jobs-index.yml`: add `--oracle --oracle-max-jobs 2000 --oracle-budget-min 60` to "Build slim index" and `oracle` to the `--ats` list of the discover step. This push starts an index build at once.
  4. Read `build_report.json`: `by_ats.oracle` (failed, refused, `stopped_refused`), jobs per platform against the day before, build minutes. Then one small live sample with `ats: ["oracle"]`.
  5. Undo: take `--oracle` out of the workflow; the next index has no Oracle rows and the Actors need no rebuild.
- Candidates: `discover_boards.py --ats oracle --mode zipnum` (Common Crawl); `oracle_candidates.json` holds the sites resolved on 2026-12-16.

## iCIMS (built 2026-12-26 on `claude/source-icims`, owner approval "source icims" 2026-12-26, rule 3 Tier A): SWITCHED OFF

Public career portals, one host per portal: `https://{portal}-{customer}.icims.com` (`careers-acme`, `jobs-acme`, `uscareers-acme` …). Token = the host label; `job_id = icims:{token}:{job number}`.

- **State of the evidence: archived pages only.** On 2026-12-26 no `*.icims.com` portal host resolved (the name they all point to, `dist-sdl-prd.cloud.icims.tools`, had no address from this Mac or from public resolvers), so not one live answer was read. Parsers and fixtures (`golden/icims_portals.json`) come from Common Crawl copies of real portal pages captured 2026-12-01..12. Paging, pacing, bot defences, volume and build time are **not measured**.
- **What is read:** `robots.txt` of the portal's host first (R1), then `/jobs/search?pr={page}&in_iframe=1` (HTML, pages from 0, "Page 1 of N" in the heading, 20 jobs per page on most portals; each portal sets its own page size and columns), then `/jobs/{number}/{slug}/job?in_iframe=1` for the schema.org JobPosting (description, date, employment type, address). Nothing else, and **no redirect is ever followed** (apply links redirect to `/jobs/…/login`, which robots.txt disallows).
- **robots.txt of a portal** (archived 2026-12): `Disallow: /jobs/*referral`, `/jobs/referral`, `/jobs/*login`, `/jobs/login`, `/jobs/*candidate`, `/jobs/candidate`, `/jobs/reminder`, `/connect…`. A job whose title slug contains "referral", "login" or "candidate" (`/jobs/7/referral-coordinator/job`) is therefore disallowed: it is dropped from the list and its page is never asked for (`robots_dropped`). The same page can also be addressed without the slug (`/jobs/7/job`); that address is **not** used to get around the rule: owner's decision if those jobs are wanted.
- **Not read at all:** hosts without a hyphen (`acme.icims.com` is the customer's sign-in host; `login`, `community`, `cdn31` … are the vendor's) and portals that are not for the public: `internal-`, `internalcareers-`, `employees-`, `intranet-`, `referral-`, `onboarding-`, `agency-`, `vendor…` (`icimsToken` in `core/transform.js` = `icims_token` in `discover_boards.py`, tested on the same cases).
- **Personal data (Tier C):** records are built from named fields only (title, places, category, position type, dates, description). The JobPosting data seen has no contact field; if one appears (`applicationContact`, `author` …) it is not copied (tests with made-up names). Job text goes through the usual contact redaction.
- **Fields:** places are written `US-AL-Huntsville` / `CA-ON-Toronto` / `UK-Llandudno`; the country comes from that prefix, never from guessing ("Ontario, CA" is in California). `posted_at` comes from the job page only (a list's date column is `11/9/2026` on US portals and has no fixed format); a portal that publishes no date answers "now minus two years", which is recognised and stored as no date. Pay is not stored: `baseSalary` names no period (hour or year). Empty fields are the literal `UNAVAILABLE` and are treated as empty. A closed job's page answers HTTP 410; a removed portal answers 404 on every path.
- **Discovery:** `discover_boards.py --ats icims --mode zipnum` (Common Crawl host index; 249 s for six crawls on 2026-12-26). `icims_candidates.json`: 4,927 labels of 5,250 seen, **none validated**. `icims` is not in the nightly discover step's `--ats` list.
- **Validation:** `validate_boards.py --icims` only. Without the flag no iCIMS candidate or board is checked, whatever `--ats` / `--tokens` say (`GATED`, `test_validate_icims.py`). With it: robots.txt, then list page 0 (no redirect followed), 4 portals at a time, 0.5 s between request starts over the platform; `not_feed` for a list that redirects or is not a portal page; 10 portals in a row answering 403 / 429 end the platform's queue for that run. `jobs` in boards.json is the least the portal can have (full pages before the last one).
- **Build:** `build_index.mjs --icims` only; without it its boards are left out (also from a `--boards-from` file) and `getText()` refuses every icims.com address (`tests/icims_gate.test.mjs`). With it: own queue for the whole platform, 4 portals in flight, `--icims-gap-ms` (500, never below 250) between request starts, portals longest-unread first, lists until `--icims-list-budget-min` (40), then job pages until `--icims-budget-min` (60): at most `--icims-max-details` (20) new pages per portal per night, never one twice (state in `state/hosted/icims.jsonl.gz`, JSON lines: as one JSON text 300,000 jobs would pass Node's string limit). `--icims-max-jobs` (1,000) per portal, in the portal's own list order (not known to be newest first). A portal not reached keeps its last list for `--icims-carry-days` (7). A 429 pauses and slows the queue and that portal waits for another night; 20 portals in a row answering 403 / 429 end the lists, 20 in a row refusing job pages end the job pages (`stopped_refused`, `stopped_refused_pages` in `build_report.json`).
- **Actors (live reads):** `SWITCHED_OFF_ATS` in `core/transform.js` holds `icims`: `parseBoardRef()` accepts no iCIMS board, so an iCIMS address in `companyUrls` / `boards` is answered like any unsupported address ("No supported job-board URL in input") and no Actor contacts an iCIMS host, also after a rebuild. `company-jobs-scraper` keeps reporting such a careers page as `unsupported: icims`.
- **Arithmetic the owner should see before switching on** (from the estimates of the 12-14 screen, not measured): 2,100-6,700 portals with 150,000-370,000 jobs at 20 per page are 9,600-25,000 list requests plus one robots.txt per portal. At 2 request starts a second a 40-minute list budget holds 4,800 requests, so one round of all lists takes 2 to 6 nights, and job pages (60 - 40 minutes = 2,400 a night) would take months for the first fill. Until a job's page was read it is in the index without date and with the list's teaser only; its description is read at delivery (one request per delivered job, as for JazzHR). Faster needs a decision on pace (`--icims-gap-ms 250` doubles it) and budget, after a measured trial.
- **Rollout, in this order** (merging the branch starts no build and contacts no iCIMS host: `jobs-index.yml` is not changed by it):
  1. Merge `claude/source-icims`, wait for green CI.
  2. A measured trial off the nightly path, when the portal hosts resolve again: `python3 validate_boards.py --icims --ats icims --limit 200` on a GitHub runner, read the statuses (403 / 429 / `robots` / `not_feed`), then a build with `--ats icims --icims --limit 200 --out <dir>` and its `build_report.json` (`by_ats.icims`, minutes, `hosted.icims.cache`).
  3. Take `icims` out of `SWITCHED_OFF_ATS` (`actors/ats-jobs-feed/src/core/transform.js`; `tests/icims.test.mjs` asserts the shipped state: change that line with it), run `python3 scripts/sync_jobs_core.py`, commit. Then rebuild all 12 jobs Actors from main (`scripts/rebuild_actors.py`, budget guard applies) and check that each live build's dataset schema lists `icims`: an Actor built before the value existed crashes on such a row. From this rebuild on an iCIMS address in `companyUrls` is read live; once the index has iCIMS rows (step 4), delivery reads their job pages for descriptions.
  4. Only then a separate commit to `.github/workflows/jobs-index.yml`: `--icims` on the validate step, `--icims --icims-budget-min 60 --icims-list-budget-min 40 --icims-max-details 20 --icims-max-jobs 1000` on "Build slim index", and (if new portals are wanted nightly) `icims` in the discover step's `--ats` list. That push starts an index build.
  5. Undo: take `--icims` out of both steps; the next index has no iCIMS rows and the Actors need no rebuild (live reads of an iCIMS address stay possible until `icims` is back in `SWITCHED_OFF_ATS` and the Actors are rebuilt).
- **Listing texts** (READMEs, Store descriptions, input forms, the "600,000+ / 20,000+" counts) are unchanged: each needs the owner's OK. Changed by this branch, because the code requires it: the `ats` value `icims` in every jobs Actor's dataset schema. The `ats` input of `ats-jobs-feed` and `jobs-bulk-feed` does NOT offer iCIMS while it is in `SWITCHED_OFF_ATS` (their tests require the input list to equal the switched-on platforms, so step 3 forces the option in: add `icims` / "iCIMS" to both input schemas in that commit, with the owner's OK for the text).

## Himalayas (added 2026-12-04, owner approval "source himalayas-api" 2026-12-03, rule 3 Tier A)

**Off since 2026-12-16 (owner decision):** Jobs Feed no longer reads it and the nightly build no longer passes
`--himalayas`. The reader and its tests stay in the code, unused.

A remote job board, not an employer's ATS board: `build_index.mjs --himalayas` reads its public JSON API
(`https://himalayas.app/jobs/api?limit=20&cursor=...`, no key, newest first, ~121,000 jobs, 20 per request) with one
request in flight, >= 1 s between request starts, robots.txt read first (rule R1), inside `--himalayas-budget-min`
(120). Its API terms forbid passing listings to other job boards and aggregators; the owner approved it as Tier A on
2026-12-03 knowing that (it supersedes the REJECT of 2026-11-03). What their terms ask of API users is kept: `apply_url`
is their `applicationLink`, `job_url` is the Himalayas job page, `ats` is `himalayas`.

- **Separate part of the index.** Himalayas jobs are not in `manifest.shards` or the directory. They are in
  `manifest.agg.himalayas` (`shards`, `desc`, counts, `complete`, `stop_reason`). An Actor reads them only when its
  `main.js` passes `aggregators: ['himalayas']` (Jobs Feed only), so no other Actor's output, schema or company counts
  change, and an Actor built before the source existed cannot meet a row it does not know.
- **Duplicates.** A Himalayas job is left out when any employer board in the same build has the same company and
  title (`companyTitleKey`: location text and words like "remote" in the title are ignored). Measured 2026-12-04 on the
  2,934 newest jobs against the Greenhouse, Lever, Ashby, JazzHR and Personio parts of the index: 8.1% left out.
- **Descriptions.** Employer-board descriptions are fetched live at run time; there is nothing to re-read for a
  Himalayas job without calling Himalayas from every customer run, so the full text is stored with the index:
  `desc/himalayas-<n>.jsonl.br`, `[job_id, text]` lines, 4,000 jobs per file (newest first, ~4 MB each), and each slim record's
  `d` names its file. A run downloads only the files of the jobs it delivers. No request goes to Himalayas at run time.
- **Failure.** 429/403: pause (30 s doubling, at most 5 min), stop for the night after 6 in a row or a Retry-After
  over 10 min; 5 failed requests in a row or an unexpected response shape also stop it. Whatever was read stays (the
  newest jobs), `complete: false`, and the build goes on. No state is kept between nights.
- **Measured 2026-12-04** (owner's Mac, 60 pages): 1.2 s per page, no 429, every response served from their CDN cache;
  1,196 jobs = 0.28 MB of slim shards + 1.1 MB of descriptions (so ~26 MB + ~115 MB for the whole list); a 1,000-row
  delivery with descriptions from a local copy: 0.25 s.
- **GitHub runner check 2026-12-03** (temporary workflow on this branch, run 47138136465): 300 pages / 6,000 jobs at
  1 request/s read to the end with no 429 and no failed request, in under 8 minutes.
- Sample without the employer boards: `node build_index.mjs --ats none --himalayas --himalayas-max-pages 50 --out /tmp/him`.

## Index format (v2: slim search index)

```
index/
  manifest.json          {format: 2, codec: "brotli", built_at, boards, boards_fetched, jobs, jobs_before_dedupe,
                          bytes, ats_counts, age_bands_days, directory, shards:[{file, ats, band, part, jobs,
                          bytes, raw_bytes, posted_from, posted_to, newest, oldest}]}
  directory.json.gz      [[ats, token, company_name, jobs, [shard indices]], ...]
  shards/<ats>-b<band>-p<part>.jsonl.br   brotli (quality 11, 16 MB window); .jsonl.gz with --codec gz
  build_report.json      timings and failures of the build (not needed by the Actor)
  companies_tech.json.gz technologies named in each board's job posts (see "Technographics asset" below)
```

**Shard content:**
- Line 1 is the board header: `{"_boards": {"<ats>:<token>": {"t": token, "r": "eu"?, "f": fetched_at, "kw": board words}}}`.
- Every other line is one slim job record. It carries `job_id, title, company_name, company_board, ats, department, team, employment_type, workplace_type, locations, country_codes, remote, salary_*, posted_at, updated_at, job_url, description_snippet`, plus `kw`.
- `apply_url` and `duplicate_sources` are included only when they are not the ATS default or empty. `source_url` (the ATS API URL) and `fetched_at` come from the board header.
- **No full descriptions.** The Actor fetches them live for the jobs it delivers (one API call per board).

**`kw` field** (`actors/ats-jobs-feed/src/core/keywords.js`):
- It holds the distinct lowercase words (stopwords removed) of the department, team and the first 1,500 description characters, minus the title's words. It is capped at 500 characters per job.
- Words found in ≥60% of a board's postings (company boilerplate, EEO text) are stored once per board in the header, and the Actor merges them back at read time.
- Title matching is phrase-at-word-start. Description matching needs every word of the keyword (or its plural). Adjacency inside descriptions is not preserved.

**Why these choices (measured on the real index, per 60k-job sample):**

| Layout | 270k jobs | 355k (+Workable) |
|---|---|---|
| slim fields, no kw, gzip | 40 MB | 53 MB |
| + 1,500-char kw, gzip | ~130 MB | ~170 MB |
| + distinct-word kw, board-shared words factored, cap 500, gzip | 70 MB | 92 MB |
| same, **brotli** q11/16 MB window (chosen) | **44 MB** | **58 MB** |

- Gzip cannot meet the ≤60 MB target with any useful `kw`. Brotli's large window folds each company's repeated text across the board's postings, because shards are ordered by board. Node decompresses it natively.
- **Sharding:** one ATS × one posted-date band (0–2, 2–4, 4–8, 8–15, 15–31, 31–61, 61–121, 121–366 and 366+ days before `built_at`). Each shard holds ≤32 MB raw and ≤5 MB compressed, with records grouped by board. The Actor skips whole shards:
  - `ats` filter → other ATSs are never downloaded.
  - `postedWithinDays` / `sinceLastRun` → older bands are skipped.
  - `companies` → `directory.json.gz` maps the matching boards to their shards.
- Within each shard the Actor sorts matches by `posted_at` before delivering, newest band first.
- **Dedupe:** the same normalized company + title + locations is kept once (the most complete copy). The other ids go in `duplicate_sources`.

## Technographics asset (`companies_tech.json.gz`, owner approval S-2 2026-11-17)

For `actors/companies-by-technology` and the Jobs Feed `mode: "companies-by-technology"`. Written by `IndexWriter` (option `tech`, on in `build_index.mjs`; `--no-tech` skips it) and referenced by `manifest.companies_tech` (+ `manifest.companies_tech_stats`, also in `build_report.json` as `companies_tech`). No extra request: it reads text the build already holds.

- **Detection** (`src/core/tech.js`): while a board's jobs still carry their full `description_text` (up to 20,000 chars, before any truncation), every job's title + description is matched against a curated dictionary (611 technologies in 27 categories, ~1,540 aliases). One case-insensitive regex compiled as a prefix trie runs once per job; case, context and co-occurrence rules are checked in JS for the few hits. Ambiguous words (Go, R, C, Rust, Swift, Spark, Chef, Helm, …) count only in a list of technologies *and* when the post also names a related technology; known false friends (Excel the verb, "tableau de bord", DBT therapy, "snowflake schema", HVAC airflow, GCP = Good Clinical Practice, "Key Success Factors", "X Ventures", "ex-Stripe") are excluded. A vendor's own board does not count its own product (`selfTechIds`). Golden negatives: `actors/ats-jobs-feed/tests/tech.test.mjs`.
- **Counting:** after the index dedupe (the same opening on two boards counts once), per board: open jobs, jobs whose description was read, and one compact tuple per job naming ≥1 technology: `[tech ids, country codes, location indices, department index, job_url?]`. `job_url` is kept only for up to 3 sample jobs per technology per board. Format: header comment of `src/core/technographics.js`. Job text is never published.
- **Coverage = jobs with a description at build time:** Greenhouse, Lever, Ashby, Workable, Recruitee, Personio, Teamtailor, Pinpoint 100%; **Workday 0%** (list pages only: titles; ~52% of all jobs, build of 2026-11-15); JazzHR only for jobs whose page was read (15 new pages per board per night, cached).

**Measured 2026-11-17 (this machine):** 2,479 real jobs from 70 boards (avg 4,839 chars): **0.048 ms per job, 100 MB/s** (a flat 1,500-way alternation ran at 5.8 MB/s; the trie is 17x faster, same output); 48% of the jobs name ≥1 technology, 320 distinct technologies. Subset build (`--limit 150`, all 10 ATSs): 5,567 jobs → 341 ms of detection CPU in total, asset 40 KB for 108 boards / 1,063 jobs with a technology (~38 B per job). **Projection for the full nightly build** (~860k jobs before dedupe, ~400k with text): ~0.5–1 min of CPU, spread over the network-bound fetch phase, plus seconds for the final aggregation; ~7–8 MB asset. The build step stays at ~115 of its 140 minutes.

## Publishing and hosting

- The Actor reads `JOBS_INDEX_URL` (env var), else the `INDEX_BASE_URL` constant in `src/feed.js`. It needs `GET {base}/manifest.json`, `{base}/directory.json.gz` and each `{base}/<shard file>` as raw bytes. Redirects are fine (GitHub release downloads redirect). `file://` URLs and absolute paths work for local tests.
- `publish_index.sh` (not run by the build; `source` it and call one function):
  - `publish_github_release OWNER/REPO`: uses `$GITHUB_TOKEN` to delete the old assets of release `jobs-index`, then uploads `directory.json.gz` and `shard-<n>.jsonl.br`, with `manifest.json` last. It prints `INDEX_BASE_URL=https://github.com/OWNER/REPO/releases/download/jobs-index`.
  - `publish_apify_kvs STORE`: uses `$APIFY_TOKEN` to PUT each record (`manifest.json`, `directory.json.gz`, `shard-<n>.jsonl.*`) and delete stale extra shards. It prints `INDEX_BASE_URL=https://api.apify.com/v2/key-value-stores/STORE/records`. The store must be publicly readable.
  - Both publish flat names, with the manifest rewritten to match.
- `github-workflow.yml.draft` is a daily GitHub Actions job (03:00 UTC, 330 min timeout). It restores `state/` from the Actions cache, re-validates boards (any ATS with an active ban in `state/bans.json` is skipped), builds the slim index, saves state and publishes to the release. To enable it, copy it to `.github/workflows/` (owner decision).
- **Rate-limit bans:** a `429` with `Retry-After` > 300 s makes `validate_boards.py` stop calling that ATS and record `{ats: until}` in `state/bans.json`. Both scripts skip a banned ATS until the ban expires. The builder pauses that ATS on a 429 (30 s doubling to 5 min, slower pacing, the boards retried later; robots.txt 429/5xx count as "try later", never as permission) and stops it for the night after 6 pauses in a row without a success; `validate_boards.py` keeps a board's last good result (<= 14 days) through a transient failure (429 / 5xx / unreachable, robots.txt included) instead of dropping it.

## Measured (2026-09-18/19, this sandbox, via a local HTTP proxy)

**Discovery** (`--mode zipnum`, since the CDX API returned HTTP 504 for every query): the 2 latest crawls, plus a walk-back for Lever to CC-MAIN-2025-43/-30, took ~7 min per crawl pass. It produced **17,441 candidate tokens**: greenhouse 5,266, workable 4,470, ashby 3,547, lever 3,108 + 106 EU, recruitee 944.

**Validation:** ~16,600 boards checked in ~2.5 h, about half of that spent on Lever at 1 request/s. The result is **11,063 boards with ≥1 open job** in `boards.json`, listing 361,887 open jobs:

| ATS | Boards (with jobs) | Open jobs | Note |
|---|---|---|---|
| Greenhouse | 3,822 | 154,805 | |
| Ashby | 2,859 | 55,539 | |
| Workable | 1,979 | 84,660 | ~840 candidates still unchecked: Workable blocked this IP (429, ~23 h) |
| Lever | 1,626 | 53,754 | tokens from 2025 crawls, ~54% still live |
| Recruitee | 777 | 13,129 | |

**v1 full-description index build** (superseded by v2 below; all ATSs except Workable, which was blocked; `--transport curl`): **9,084 boards → 277,273 jobs → 269,391 after dedupe**. Output: **441.8 MB gzip in 120 shards** (largest 4.9 MB), built in **29 min** (1,696 s fetch plus 46 s dedupe/shard), 0 failed boards. That is ~1.6 KB gz per job. Adding Workable's ~85k jobs extrapolates to ~355k jobs and ~580 MB. At ≥3 s per Workable request it adds ~1.7 h, but it runs in parallel with the other ATSs.

**Full-description index (v1, superseded):** 441.8 MB gzip for 269,391 jobs.

**Slim search index (v2), 2026-09-19** (all ATSs except Workable, which is banned; `--transport curl --codec br`):
- **Size:** 269,386 jobs from 9,070 boards (277,276 before dedupe). **43.4 MB total** (brotli, 38 shards; largest 3.6 MB; 374.7 MB raw JSONL).
- **Build time:** 33.7 min (27.8 min fetching, bounded by Lever's 1 request/s; 5.9 min dedupe + brotli-11).
- **With Workable:** ~85k more jobs extrapolate to ~57 MB.

**Actor against the local slim index (live description fetches from this sandbox):**
- **Prefill** (engineer, remote_only, 7 days, 20 results, includeDescription true): 1 shard read, 17 boards fetched live for descriptions, **3.7 s**, peak memory 246 MB.
- **Worst-case keyword query** (`["kubernetes operator"]` all, all 38 shards, includeDescription true, maxResults 100): 67 matches from 45 boards, **84 s**, peak memory 307 MB. Most of that time is the live description calls. Large Greenhouse boards return multi-MB `content=true` payloads, and Lever is paced at 1 request/s.
- **Pure scan of all 38 shards with no match:** 3.4 s, 43 MB read.

Shrink guard (2026-11-21): a local run that reads < 60% of the boards of the last push (kept in
`~/Library/Caches/factpipe-workday/last_pushed`) is not pushed while that push is < 168 h old, so a Workday maintenance
window or outage never replaces a good file (`WORKDAY_FORCE_PUSH=1` overrides). The scheduled task skips Saturdays
(Workday weekly maintenance, Friday ~23:00-03:00 Pacific = Saturday 07:00-11:00 UTC).

**Rolling Workday read (since 2026-12-12, owner OK "merge workday-slow-read").** Workday's bot protection refuses most
of the Mac's requests since 2026-12-02, so one run reads about 550-850 of ~4,800 sites. `merge_boards_file.py
--per-board workday` therefore merges Workday site by site: a site read today replaces its old copy, a site not reached
keeps its last read for up to 168 h (`--max-board-age-h`), a site that answered with no open job is dropped. Every line
carries its own `read_at`; the cloud build skips a line older than 168 h (`boards_from.old_boards` in the build report).
`last_read.json` in the cache folder feeds `--last-read`, so the next run starts with the sites read longest ago. The
result line shows it as `workday:N-read-today/M-carried/oldest-Hh`. Before this, the merge kept or dropped Workday as a
whole and each day's fresh sites replaced the day before (index fell to 488,352 jobs on 12-08). A slower pace was tested
and is worse (5 sites in 30 min: every refusal pauses the queue). The refusals are not worked around.

**Refusals: keep pages, back of the line, budget (owner decision 2026-12-16).** Figures and reasons:
`state/workday_refusals_2026-12-16.md`. `workday_local.sh` passes:
- `--workday-keep-pages`: a refused request no longer throws the site's pages away. The site waits for the queue's pause
  and asks again, at most twice in a row (`keepPages`); still refused, it is stored with the pages it has. A site goes on
  after 90 s in a new stretch, which starts only when no pause is running, up to the 500-job cap.
- `--workday-refusal-budget 500` (`WORKDAY_REFUSAL_BUDGET`): the Workday part ends when Workday has refused 500 requests.
  Every refused answer counts (HTTP 429 or 403, quick repeats included). After that nothing more is sent.
- `--workday-quick-repeat on|off|ab` (`WORKDAY_QUICK_REPEAT`): ask again 2 s after a refused answer (as `lib/http.js`
  does elsewhere), or not. `ab` gives half of the hosts each way in one run (`abArm`), for a comparison.
- Order: oldest first, and a site that was tried without result waits its turn by the time of that try (`_tried` in
  `last_read.json`). Before, refused sites were first in line again every day and filled most of each run.
- Every Workday line carries `"full": true|false`; `merge_boards_file.py` does not let a cut-short read replace a stored
  copy that has more jobs and is <= 168 h old.
- Unchanged, on purpose: 10 sites in flight, the gap between requests, the pauses and the back-off after a refusal, the
  HTTP client and headers, robots.txt rule R1. Nothing here gets around Workday's bot protection.
- `build_report.json` -> `by_ats.workday`: `refused_answers`, `stopped_by`, `sites` (what became of the sites) and
  `answers` (first asks, quick repeats and their results), per comparison group and data centre. `rate_limited` counts a
  request once after its quick repeats, as before.

**Scheduler (since 2026-11-30, owner OK): macOS launchd, not a Claude scheduled task.** The Claude task only ran with the
Mac awake and the app open at 17:00 JST, and its session ended right after starting the script, so missed runs went
unnoticed (no push 11-21..25 and 11-27..29; builds 11-28/29 timed out). `scripts/jobs_index/install_launchd.sh` installs
`~/Library/LaunchAgents/com.factpipe.workday-local.plist`: 13:00 and 17:00 local time daily (a missed time runs once
after wake), `workday_local.sh --if-due` (skips when pushed < 12 h ago, `IF_DUE_MIN_H`, and in Workday's Saturday 06:30-11:30 UTC
maintenance window). Every result line is appended with a UTC timestamp to `~/Library/Caches/factpipe-workday/history.log`.
`install_launchd.sh --remove` uninstalls it.
