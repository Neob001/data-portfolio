# factpipe weekly report — 2026-12-20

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
