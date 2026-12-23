# factpipe weekly report — 2026-12-20

## Day-20 review (2026-12-23)

Raw numbers, Christmas week included and not adjusted. No pass line was set and no verdict is given (owner, 2026-12-14).

**Measure 1: Jobs Feed, Bronze paid results per day** (Console, read 12-23 about 10:57 UTC; revenue after Apify's 20% share)

| Period | Median | Average | Bronze revenue per day |
|---|---|---|---|
| November (30 days) | 320 | 434 | $1.48 |
| 12-01 to 12-07: full index, $5 per 1,000 | 336 | 345 | $1.24 |
| 12-08 and 12-09: index halved | 246 and 1,105 (two days) | 676 | $2.43 |
| 12-10: one burst, price change that day | 4,873 (one day) | 4,873 | $25.17 |
| 12-11 to 12-22: $7 per 1,000 + $0.01 per run with results | 380 | 430 | $2.30 |
| - first half, 12-11 to 12-16 | 586 | 592 | $3.12 |
| - second half, 12-17 to 12-22 | 280 | 269 | $1.48 |

Silver and Gold purchases in December, one paying user of the tier on each day:

| Day | Tier | Results | Revenue |
|---|---|---|---|
| 12-07 | Silver | 95 | $0.30 |
| 12-10 | Silver | 14 | $0.07 |
| 12-13 | Silver | 10 | $0.05 |
| 12-14 | Silver | 121 | $0.56 |
| 12-15 | Silver | 98 (both runs timed out) | $0.44 |
| 12-18 | Silver | 200 | $0.91 |
| 12-21 | Silver | 104 | $0.48 |
| 12-22 | Gold | 180 | $0.78 |
| 12-23 (part day) | Gold | 36 | $0.16 |

**Measure 2: index size** (`jobs-index` release; tonight's 12-23 build was not published yet)

| Build | Total jobs | Workday sites | Workday jobs |
|---|---|---|---|
| 12-04 | 913,151 | - | 450,703 |
| 12-09 | 488,352 | - | - |
| 12-13 | 545,563 | 1,740 | 86,068 |
| 12-21 | 811,986 | 2,238 | 132,099 |
| **12-22 (newest)** | **793,238** | **1,839** | **113,629** |

Himalayas rows that night: 0; the source has been off since 12-16. Oracle, in the index since 12-19, is 211,242 of the 793,238 jobs; all other sources together are 581,996.

Mac read of Workday, last 7 entries of history.log that report a read (the 17:00 "SKIP, pushed 2 h ago" lines are left out). Refused answers are capped at 500 per run since 12-18:

| Run | Sites read | Sites carried | Refused answers |
|---|---|---|---|
| 12-18 | 265 | 3,423 | 500 |
| 12-19 | 233 | 3,213 | 500 |
| 12-20 | 232 | 2,808 | 500 |
| 12-21 | 205 | 2,314 | 500 |
| 12-22 | 164 | 1,801 | 500 |
| 12-23, 13:00 JST | not known: the push to GitHub failed (connection closed) | | |
| 12-23, 17:00 JST | 184 | 1,567 | 500 |

The large-sites-first Workday read is not merged: the owner rejected the merge on 12-16 and the branch is kept. The refusal budget (merged 12-17) runs instead.

- Bronze paid results since the price rise have a median of 380 a day, against 320 in November, but the period falls into two halves: 586 a day to 12-16 and 280 a day from 12-17 to 12-22. Bronze paying users stayed at 6.3 a day in both halves, so the average buyer bought less.
- The numbers cannot say why. Himalayas was switched off on 12-16, the Christmas period began and Workday kept shrinking in the same days; six days per half is also a small sample. The Himalayas comparison is due 12-28.
- Large Silver buying did not return. Silver bought 642 results for $2.81 on seven days in December, against 20,274 results for $62.06 in November. The Console does not show who the buyers are.
- December to date is $70.93 (Bronze $67.19, Silver $2.81, Gold $0.93), of which $25.17 came from the single 12-10 burst. November was $106.56 in total.
- The index has recovered to 793,238 jobs mainly through Oracle. It lost 18,748 jobs from 12-21 to 12-22, almost all of it Workday (-18,470), and today's Mac read carries fewer Workday sites again (1,751 against 1,965 the day before), so tonight's build will probably be smaller.

## Money
- **Live Actors 33 · with real users 3 (was 4) · real users (30d) 261 (+6 vs 12-13: 255) · real runs (30d) 2,035 (+18).**
- Actors with real users: **ats-jobs-feed 259 users / 2,033 runs (+7 users, 0% fail)**; us-weather-forecast 1 (2 runs); ats-jobs-scraper 1 (0 runs). Dropped to 0: companies-by-technology.
- Revenue: not read this run (the Console is approved for the 12-23, 12-28 and 01-02 runs only). Check https://console.apify.com/actors/insights (Monetization tab); final monthly numbers come with the payout invoice. Last known (Console, after Apify's 20%): November $106.56; December 1-14 $49.11, 20 paying users.
- Jobs Feed price since 12-10: $7 per 1,000 jobs + $0.01 per run with results. All-time runs rose 3,889 -> 4,316 this week.

## Health
- health.py: 33 Actors checked, 0 flags. Scorecard flags (failed runs, 30d): **expired-jobs-checker 100%**, uk-company-lookup 8%. Jobs Feed 0%. remote-jobs-feed is no longer flagged.
- Listing differs from registry.json (icon only): companies-by-technology, government-tenders-api (unchanged since 12-13).
- Jobs index: 881,256 jobs / 25,501 boards on 12-19 with Oracle on (681,163 the build before). Listings still say 450,000+ / 16,000+, which is true.
- Personio: about 800 working sites (7,700 jobs) are missing from the index; the validator fix was merged 12-20 and its first nightly run is not checked yet.
- Workday on Apify's servers: descriptions mostly `unavailable` (HTTP 429); READMEs and Store text say so since 12-17.
- Staging/auto-test: no Apify notice on any Actor. registry.json kpis refreshed for all 34 Actors.
- Ops note: the full GitHub clone stalled twice (about 50 KB/s); a shallow clone worked.

## Decisions needed (answer yes/no in DECISIONS.md)
1. expired-jobs-checker: every run in 30 days failed (open since 12-09). Open a fix session to find the cause? yes/no
2. Scorecard proposals (new title/SEO copy; if still 0 users after 30 more days, a -30% price test) for the 29 Actors in state/scorecard.json `proposals`: sec-edgar-filings-search, eu-ted-tenders-monitor, uk-company-lookup, federal-register-monitor, fda-recalls-monitor, ofac-sanctions-screening, company-jobs-scraper, sitemap-url-extractor, wikipedia-scraper, open-food-facts-scraper, ecb-exchange-rates, email-security-checker, eu-vat-validation, lighthouse-auditor, sam-gov-contracts, dns-records-lookup, france-company-lookup, broken-link-checker, website-screenshot, remote-jobs-feed, companies-hiring, tech-stack-detector, greenhouse-jobs-api, lever-jobs-api, ashby-jobs-api, workday-jobs-api, and new this week jobs-bulk-feed, expired-jobs-checker, companies-by-technology. Approve all / name which / no.
3. pricing.py lists 27 Actors as KILL_REVIEW (near-zero paid runs). The list includes ats-jobs-feed, because the script cannot see paid runs; ignore that line. Unpublish any of the others? Default keep (idle cost $0).
4. Re-upload the two icons (companies-by-technology, government-tenders-api) with sync_listings.py so listings match the registry? yes/no
- Already scheduled, no answer needed now: 12-28 Jobs Feed report with the company-result price options (a)/(b); iCIMS comes back for approval after Oracle has been live a week (12-26).

## What we learned
- Workday's fall in sites per run was mostly queue order, not a stricter Workday: refused sites returned to the front each day. Count refused answers, not logged refusals (416 answers behind 90 log lines). The run now stops at 500 refused answers with no quick repeat.
- A source can shrink without any step failing: Personio answers HTTP 429 after about 750 requests, so sites late in the alphabet failed every night and expired after 14 days. Compare each platform's site count per build, by first letter, before calling a run clean.
- Oracle Recruiting Cloud added 209,993 unique jobs from 1,504 sites with no refusals (Jobs Feed peak memory 1,603 MB against 1,488-1,569 MB before), taking the index to 881,256. Himalayas was switched off 12-16; its effect on Bronze paid results per day is reported 12-28.

## Top build proposals (state/opportunities.json)
1. companies-house (score 1.54, 49 users/30d demand, about 8 h)
2. open-food-facts (1.48, 9 users, about 5 h)
3. wikipedia-data (1.32, 21 users, about 4 h)
