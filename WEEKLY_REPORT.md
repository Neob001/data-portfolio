# factpipe weekly report — 2026-12-28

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
