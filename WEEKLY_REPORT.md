# factpipe weekly report — 2026-12-09

## Money
- **Live Actors 33 · with real users 5 (was 3) · real users (30d) 253 (+85 vs 11-23: 168) · real runs (30d) 1,938 (+426).** Previous scorecard is 11-23, so the change covers 16 days, not 7. New 12-03: government-tenders-api ($3.50/1k, 0 users yet).
- Actors with real users: **ats-jobs-feed 249 users / 1,931 runs (+85, 113 users in the last 7 days, 1% fail)**; us-weather-forecast 1 (7 runs); ats-jobs-scraper 1 (was 3); companies-hiring 1; expired-jobs-checker 1 (its runs failed, see Health).
- Revenue: not readable by API or this run. Check https://console.apify.com/actors/insights (Monetization tab). Last known: Nov 1-16 $74.15 (Oct $17.12).
- P4 (Jobs Feed $7/1k + $0.01 per run with results) takes effect 12-10 03:45 UTC. Himalayas went live in Jobs Feed today (build 0.1.27, 4 of 4 live sample runs passed).

## Health
- health.py: 33 Actors checked, 0 flags. Scorecard flags (failed runs, 30d): **expired-jobs-checker 100%**, remote-jobs-feed 25%, uk-company-lookup 8%.
- Listing differs from registry.json (icon only): companies-by-technology, government-tenders-api.
- **Jobs index lost Workday again:** the 12-01 Workday part passed its 7-day limit on 12-08 and Workday still answers 429 to the Mac. Index is 488,352 jobs since 12-08 16:11 UTC; the Jobs Feed listing still says "900,000+".
- Staging/auto-test: no Apify notice on any Actor. Tenders-index build not checked this run.
- Ops note: full GitHub clone was again very slow (about 4 MB/min); a shallow clone worked.

## Decisions needed (answer yes/no in DECISIONS.md)
1. Jobs Feed listing says "900,000+" jobs but the index holds 488,352 since 12-08 (Workday blocked). Change the listing and README count to "480,000+" until Workday returns? yes/no
2. expired-jobs-checker: every run in 30 days failed and it has its first real user. Open a fix session to find the cause? yes/no
3. Sprint day-10 gate is 12-13 and targets (a) YouTube transcripts and (c) broken-incumbent replacement have no candidate that passes the screen. Pick replacements from the next-best list in PLAN_30D_2026-12-03.md? yes (name which) / no (run the sprint on Himalayas alone)
4. Scorecard proposals (new title/SEO copy; if still 0 users after 30 more days, a -30% price test) for the 25 Actors in state/scorecard.json `proposals`: sec-edgar-filings-search, eu-ted-tenders-monitor, uk-company-lookup, federal-register-monitor, fda-recalls-monitor, ofac-sanctions-screening, company-jobs-scraper, sitemap-url-extractor, wikipedia-scraper, open-food-facts-scraper, ecb-exchange-rates, email-security-checker, eu-vat-validation, lighthouse-auditor, sam-gov-contracts, dns-records-lookup, france-company-lookup, broken-link-checker, website-screenshot, remote-jobs-feed, tech-stack-detector, greenhouse-jobs-api, lever-jobs-api, ashby-jobs-api, workday-jobs-api. Approve all / name which / none? (The sprint paused work on zero-user Actors until 01-02, so "none" is the default.)
5. pricing.py lists 26 Actors as KILL_REVIEW (near-zero paid runs; full list in the pricing.py output, e.g. ecb-exchange-rates, dns-records-lookup, website-screenshot). Unpublish any? Default keep (idle cost $0).
6. Re-upload the two icons (companies-by-technology, government-tenders-api) with sync_listings.py so listings match the registry? yes/no

## What we learned
- One file for Workday + Workable from the Mac (747 MB of text) broke Node's string limit, and the 12-04 index silently fell to 464k jobs for two hours; the build now reads the file line by line. Tests with small files did not catch it.
- Himalayas' limit is per UTC day (429 after about 2,500-3,300 requests), so the index takes only its newest 39k-53k jobs per night. Beta samples: 20 of 20 runs succeeded at $0.043 per 1,000 rows; 14.5% of its rows duplicate employer boards and are now left out.
- Workday answers 429 even to the Mac since 12-02 and slowing down did not help; keeping the last good part only bought 7 days, and the index fell from 913k to 488k jobs on 12-08.

## Top build proposals (state/opportunities.json)
1. companies-house (score 1.54, 49 users/30d demand, about 8 h)
2. open-food-facts (1.48, 9 users, about 5 h)
3. wikipedia-data (1.32, 21 users, about 4 h)
