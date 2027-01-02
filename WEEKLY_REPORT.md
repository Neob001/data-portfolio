# factpipe weekly report — 2026-12-28

## Day-30 review (2027-01-02)

Window 2026-12-03 to 2027-01-02. Raw numbers, Christmas and New Year weeks included and not adjusted. No pass line was set and no verdict is given (owner, 2026-12-14).

**Measure 1: Jobs Feed, Bronze paid results per day** (Console, read 01-02 about 05:02 UTC; revenue after Apify's 20% share)

| Period | Median | Average | Bronze revenue per day |
|---|---|---|---|
| Reference: November (30 days) | 320 | 434 | $1.48 |
| 12-01 to 12-07: full index, $5 per 1,000 | 336 | 345 | $1.24 |
| 12-08 and 12-09: index halved | 246 and 1,105 (two days) | 676 | $2.43 |
| 12-10: one burst, price change that day | 4,873 (one day) | 4,873 | $25.17 |
| Day 20 as reported then, 12-11 to 12-22 | 380 | 430 | $2.30 |
| 12-11 to 12-23: $7 per 1,000 + $0.01 per run with results | 373 | 415 | $2.22 |
| **Day 30: 12-24 to 01-01** | **155** | **209** | **$1.16** |

Silver and Gold purchases since 12-01:

| Day | Tier | Results | Revenue |
|---|---|---|---|
| 12-07 | Silver | 95 | $0.30 |
| 12-10 | Silver | 14 | $0.07 |
| 12-13 | Silver | 10 | $0.05 |
| 12-14 | Silver | 121 | $0.56 |
| 12-15 | Silver | 98 (both runs timed out) | $0.43 |
| 12-18 | Silver | 200 | $0.91 |
| 12-21 | Silver | 104 | $0.48 |
| 12-22 | Gold | 180 | $0.78 |
| 12-23 | Gold | 36 | $0.16 |
| 12-24 | Gold | 654 | $2.60 |
| 12-25 | Gold | 590 | $2.33 |
| 12-28 | Silver | 165 | $0.76 |
| 12-30 | Gold | 174 | $0.76 |
| 01-01 | Gold, two users | 591 | $2.34 |

| Month | Revenue | Bronze | Silver | Gold | Paid results |
|---|---|---|---|---|---|
| November | $106.56 | $44.26 | $62.06 | $0.25 | 33,398 |
| December | $87.33 | $77.13 | $3.57 | $6.63 | 18,193 |

Figures by day: state/console_jobs_feed_2027-01-02.md. There is no RapidAPI listing (paused to the end of January), so no subscribers or plan revenue to report.

**Measure 2: index size** (`jobs-index` release)

| Build | Total jobs | Workday sites | Workday jobs |
|---|---|---|---|
| 12-04 (reference) | 913,151 | - | 450,703 |
| 12-09 (reference) | 488,352 | - | - |
| 12-13 (reference) | 545,563 | 1,740 | 86,068 |
| Day 20: 12-22 | 793,238 | 1,839 | 113,629 |
| 01-01 | 772,045 | 1,340 | 100,860 |
| **Day 30: 01-02 (newest)** | **778,605** | **1,425** | **107,849** |

Workday jobs are counted after duplicates are removed (before: 110,207 on 01-01, 117,689 on 01-02); the day-20 figure did not state its basis and is taken to be the same. Himalayas rows in both builds: 0; the source has been off since 12-16. Oracle, in the index since 12-19, is 205,837 of the 778,605 jobs; all other sources together are 572,768.

Mac read of Workday, last 7 finished reads in history.log (the 17:00 JST "SKIP" lines are left out; today's read was still running):

| Run | Sites read | Sites carried | Refused answers |
|---|---|---|---|
| 12-26 | 288 | 1,171 | 500 |
| 12-27 | 162 | 1,227 | 500 |
| 12-28 | 198 | 1,184 | 500 |
| 12-29 | 159 | 1,218 | 500 |
| 12-30 | 213 | 1,259 | 500 |
| 12-31 | 194 | 1,146 | 500 |
| 01-01 | 211 | 1,214 | 500 |

Every run stops at its limit of 500 refused answers. The large-sites-first read is not merged: the owner rejected the merge on 12-16 and the branch is kept.

What the numbers show:
- The Bronze median fell to 155 a day after 12-24, from 373 in 12-11 to 12-23 and 320 in November. Bronze paying users did not fall (6.4 a day, 6.3 before); each run returned less, 8.9 results on average against 17.5.
- Large Silver buying did not return. December had 807 Silver results in eight days, the largest day 200; November had 20,274, nearly all on 11-03, 11-10 and 11-27.
- Gold buying grew from 93 results in November to 1,634 in December, all from one user, and 591 on 01-01 from two users.
- December revenue is 18% below November. Bronze brought $32.87 more, of which $25.17 is the one burst of 12-10; Silver brought $58.49 less.
- The index is 14,633 jobs (1.8%) smaller than on day 20 and 134,546 (14.7%) smaller than on 12-04. Workday has 414 fewer sites and 5,780 fewer jobs than on day 20.

What they cannot show:
- Why Bronze results fell. The holidays, fewer new postings, the price of 12-10, the Himalayas switch-off, title changes and two speed changes overlap, and nine days is a small sample. The first ordinary weeks of January are needed before the holidays can be ruled in or out.
- Whether the Silver buyer of November left because of the price, or whether the big November days came from the same user: the page shows no identities.
- Whether index size drives paid results. Both moved in this window together with everything above.

Jobs Feed price change: the hold of 12-14 ended on 12-26, when the owner chose the company-result event alone; lower Silver/Gold job prices were not submitted. It was submitted 2026-12-26 06:11 UTC and takes effect **2027-01-09 06:16 UTC**: $15 per 1,000 company results, job prices and the run fee unchanged. Checked in the Apify API on 01-02. The next price change can be submitted from 2027-01-26.

Also found while reading:
- **The second daily index build has not published.** It ran on 12-31 and 01-01 and both times it did not pass the size check against the live index, so nothing was published. The live index stayed as it was; the exact reason is in the step log, which needs a sign-in. The README change to "twice a day" stays on hold.
- Recruitee reminder due today: without Recruitee the 01-02 index would be 766,107 jobs and about 24,227 boards (778,605 - 12,498 and 24,934 - 707). The listed 600,000+ / 20,000+ would stay true. Recruitee's public API closes 2027-02-10.
- Paylocity fill, held out of the index: 21,270 jobs in 1,243 companies, 6,322 with their description read.

Decisions for the owner (answer in DECISIONS.md or in a session):
1. Find out why the second daily build does not pass the size check, and fix it on a branch? yes/no
2. From 2027-01-26: submit the draft price proposal (Silver $4.00, Gold $3.00 per 1,000 jobs, run fee $0.0001 on paid plans; state/price_proposal_2027-01-26.md)? yes / Silver and Gold prices only / no
3. From 2027-01-09: merge claude/jobs-feed-tech-mode, so the company-result event has a mode that uses it? yes/no
4. Still open from 12-31: merge claude/publish-cleanup-retry? yes/no. Paylocity fill with 15 minutes of lists and 35 of job pages, which ends earlier? yes/no

## Money
- **Live Actors 33 · with real users 3 (was 3) · real users (30d) 266 (+5 vs 12-20) · real runs (30d) 1,978 (-57).**
- Actors with real users: **ats-jobs-feed 264 users (+5) / 1,978 runs, 0% fail**; us-weather-forecast 1 user / 0 runs; open-food-facts-scraper 1 user (new), whose only run failed. Dropped to 0: ats-jobs-scraper.
- Revenue: not read in this run; it is not in the public API, and today's one approved Console read belongs to the 14:00 Jobs Feed report. Exact figure: https://console.apify.com/actors/insights (Monetization tab); final monthly numbers come with the payout invoice. Last known (Console 12-23, after Apify's 20%): **December to 12-23 $70.93**; November $106.56.
- Jobs Feed price: $7 per 1,000 jobs + $0.01 per run with results. From 2027-01-09 it also has $15 per 1,000 company results.

## Health
- health.py: 33 Actors checked, 0 flags. Jobs Feed, last 30 days: 1,998 of 2,008 runs succeeded.
- **open-food-facts-scraper 100% failed = 1 run of 1**, probably the new outside user's; cause not known.
- expired-jobs-checker 50% = 1 run of 2, our own run of 12-09. Checked 12-22: the Actor works. Not a signal.
- Icon differs from registry.json: companies-by-technology, government-tenders-api (open since 12-13).
- Jobs index: no build on 12-24 (site check hit its 180-minute limit). Fixed 12-26; 12-25 to 12-27 all built. Newest: 768,025 jobs (878,038 on 12-20). Listings say 600,000+, still true. The next heavy site check, about 12-31, is the first real test of the fix.
- Staging/auto-test: not checked with Apify this run. registry.json kpis refreshed for all 34 Actors.

## Decisions needed (answer yes/no in DECISIONS.md)
1. open-food-facts-scraper: open a session to find why the run failed? yes/no
2. Re-upload the two icons (companies-by-technology, government-tenders-api) with sync_listings.py? yes/no
3. Scorecard proposals: new title/SEO copy, then a -30% price test if still 0 users after 30 more days, for 29 Actors with 0 real users. Work on zero-user Actors is paused until 01-02, so a yes would start after that. Approve all / name which / no:
   sec-edgar-filings-search, eu-ted-tenders-monitor, uk-company-lookup, federal-register-monitor, fda-recalls-monitor, ofac-sanctions-screening, company-jobs-scraper, sitemap-url-extractor, wikipedia-scraper, ecb-exchange-rates, email-security-checker, eu-vat-validation, lighthouse-auditor, sam-gov-contracts, dns-records-lookup, france-company-lookup, broken-link-checker, website-screenshot, remote-jobs-feed, ats-jobs-scraper, companies-hiring, tech-stack-detector, greenhouse-jobs-api, lever-jobs-api, ashby-jobs-api, workday-jobs-api, jobs-bulk-feed, expired-jobs-checker, companies-by-technology.
4. pricing.py marks 27 Actors KILL_REVIEW (near-zero paid runs). Ignore ats-jobs-feed on that list: the script cannot see paid runs. Unpublish any of the others? Default: keep.

## What we learned
- Store search rewards the exact phrase in the title. With "Career Site Jobs API" in it, Jobs Feed went from outside the first 40 to 5th for "jobs api" and 4th for "career site"; "job feed" fell from 9th to 16th. A new title shows in search only after the next build.
- Keyword searches skip non-matching lines before parsing them: "nurse" 55 s -> 11 s, same rows in 9 of 9 comparisons. Live on the 12 job Actors since 12-23.
- A nightly step can grow until it costs the whole index: the weekly site check took 99, 169, then 180+ minutes. Read step timings, not only pass/fail.

## Top build proposals (state/opportunities.json)
1. companies-house (score 1.54, 49 users/30d demand, about 8 h; needs a free API key)
2. open-food-facts (1.48, 9 users) — already live as open-food-facts-scraper
3. wikipedia-data (1.32, 21 users) — already live as wikipedia-scraper
