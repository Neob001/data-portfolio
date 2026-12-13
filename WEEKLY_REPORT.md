# factpipe weekly report — 2026-12-13

## Money
- **Live Actors 33 · with real users 4 (was 5) · real users (30d) 255 (+2 vs 12-09: 253) · real runs (30d) 2,017 (+79).** The previous scorecard is 12-09, so the change covers 4 days, not 7.
- Actors with real users: **ats-jobs-feed 252 users / 2,009 runs (+3, 1% fail)**; us-weather-forecast 1 (7 runs); ats-jobs-scraper 1 (1 run); companies-by-technology 1 (new, 0 runs yet). Dropped to 0: companies-hiring, expired-jobs-checker.
- Revenue: not readable by API or this run. Check https://console.apify.com/actors/insights (Monetization tab); final monthly numbers come with the payout invoice. Last known: Nov 1-16 $74.15 (Oct $17.12).
- P4 is in effect since 12-10 03:45 UTC: Jobs Feed $7 per 1,000 jobs + $0.01 per run with results. Users kept coming after it (96 in 7 days on 12-12).

## Health
- health.py: 33 Actors checked, 0 flags. Scorecard flags (failed runs, 30d): **expired-jobs-checker 100%**, remote-jobs-feed 25%, uk-company-lookup 8%. Jobs Feed 1.4% failed or timed out (sprint gate limit 5%: pass).
- Listing differs from registry.json (icon only): companies-by-technology, government-tenders-api.
- Jobs index: 510,725 jobs on 12-13 (488,352 on 12-08). The rolling Workday read is merged and ran on schedule today: 1,740 Workday sites in the file, about 760 new sites a day. Listings still say 450,000+ / 16,000+, which is true.
- Himalayas nightly read fell to about 19,000 jobs (cut off after 1,251 requests two nights running).
- Staging/auto-test: no Apify notice on any Actor. Tenders-index build not checked this run.
- Ops note: the full GitHub clone was again too slow (about 100 KB/s); a shallow clone worked.

## Decisions needed (answer yes/no in DECISIONS.md)
1. expired-jobs-checker: every run in 30 days failed (open since 12-09). Open a fix session to find the cause? yes/no
2. Himalayas: the no-key allowance is shared with all callers and shrank to about 1,250 requests a day. Get a free API key (10,000 requests a day; terms clause 113(c) still applies)? yes/no
3. Jobs Feed company-result event: Apify allows the next price change on 12-26, effective 2027-01-09 at the earliest. Move the "jobs-feed-tech-mode-live" task from 12-25 to 01-09 and submit the event on 12-26? yes/no
4. Scorecard proposals (new title/SEO copy; if still 0 users after 30 more days, a -30% price test) for the 26 Actors in state/scorecard.json `proposals`: sec-edgar-filings-search, eu-ted-tenders-monitor, uk-company-lookup, federal-register-monitor, fda-recalls-monitor, ofac-sanctions-screening, company-jobs-scraper, sitemap-url-extractor, wikipedia-scraper, open-food-facts-scraper, ecb-exchange-rates, email-security-checker, eu-vat-validation, lighthouse-auditor, sam-gov-contracts, dns-records-lookup, france-company-lookup, broken-link-checker, website-screenshot, remote-jobs-feed, companies-hiring, tech-stack-detector, greenhouse-jobs-api, lever-jobs-api, ashby-jobs-api, workday-jobs-api. Approve all / name which / no.
5. pricing.py lists 27 Actors as KILL_REVIEW (near-zero paid runs; full list in the pricing.py output). Unpublish any? Default keep (idle cost $0).
6. Re-upload the two icons (companies-by-technology, government-tenders-api) with sync_listings.py so listings match the registry? yes/no

## What we learned
- Workday site count overstates recovery: sites with 200+ jobs are stored at 33-49% of their 12-01 depth (paging stops after 90 s per site), so the index will level off near 725,000 jobs from about 12-17, not 900,000.
- Apify's one-price-change-per-month limit counts from the submission of the last change, not its effective date, and a change on a public Actor needs 14 days' notice. So the company-result event cannot be submitted before 12-26.
- A competitor's title and price are not enough for a demand scan: the two $5 "Shopify" Actors sell store lists, not products (product scrapers charge $0.90-2.49 per 1,000). The Shopify build was dropped and the sprint stays on Jobs Feed.

## Top build proposals (state/opportunities.json)
1. companies-house (score 1.54, 49 users/30d demand, about 8 h)
2. open-food-facts (1.48, 9 users, about 5 h)
3. wikipedia-data (1.32, 21 users, about 4 h)
