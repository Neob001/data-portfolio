# Career-site job Actors in the Apify Store: users and prices, read 2026-12-30

Read 2026-12-30 about 04:30 UTC from the public Store search (api.apify.com/v2/store, no login, no token). Prices are per 1,000 jobs delivered, by the buyer's Apify plan tier; "start" is the charge per run. Users are the Store's own 30-day and 7-day counts.

| Actor | Users 30 d | Users 7 d | Free | Bronze | Silver | Gold | Per run | Its own claim |
|---|---|---|---|---|---|---|---|---|
| fantastic-jobs/career-site-job-listing-api | 1,670 | 835 | $12.00 | $12.00 | $6.00 | $4.00 | $0.01 free, $0.0001 paid | 320k+ career sites, 106 ATS, AI and company enrichment |
| jobo.world/ats-jobs-api ("Career Site Jobs API") | 559 | 274 | $4.00 | $3.10 | $2.20 | $1.30 | $0.00005 | 8.5 million jobs, 200+ ATS |
| **factpipe/ats-jobs-feed** | 268 | 91 | $7.00 | $6.30 | $5.60 | $4.90 | $0.01 if the run has results | 600,000+ jobs, 20,000+ sites, 11 ATS |
| fantastic-jobs/career-site-job-listing-feed | 258 | 147 | $2.50 | $2.00 | $1.20 | $0.80 | $0.10 free, $0.001 paid | same data as their API, as a feed |
| jtpalms/ats-jobs-index ("Career Site Jobs API: Greenhouse, Lever, Ashby Job Postings") | 168 | 76 | $3.00 | $5.00 | $4.00 | $3.50 | $0.00005 | 21,000+ sites, 10 ATS, new-since-last-run mode |
| fantastic-jobs/workday-jobs-api | 177 | 81 | $2.00 | $2.00 | $1.20 | $1.20 | none | Workday only |
| fantastic-jobs/greenhouse-jobs-api | 91 | 27 | $2.00 | $2.00 | $1.20 | $1.20 | none | Greenhouse only |
| fantastic-jobs/ashby-jobs-api | 78 | 34 | $2.00 | $2.00 | $1.20 | $1.20 | none | Ashby only |

What it shows:

- For a buyer on the Silver or Gold tier (the tiers that made 58% of November's revenue), Jobs Feed costs $5.60 / $4.90 per 1,000 jobs. The Actor with the same title and 14 times the jobs (jobo.world) costs $2.20 / $1.30; the market leader with far wider coverage costs $6.00 / $4.00; a newer Actor with our scope (jtpalms) costs $4.00 / $3.50.
- At the Bronze tier Jobs Feed ($6.30) is below the leader ($12.00) and above the two others ($3.10, $5.00). Bronze users have stayed: 6 to 8 a day through December.
- Jobs Feed has 268 users in 30 days; the leader has six times as many, the Actor with our title twice as many.

Store search, same day (state/store_rank.json, read 12-28): Jobs Feed is not in the first 40 for "jobs scraper", "job scraper", "job search", "job data", "job board", "remote jobs", "job aggregator" or "job feed". For "jobs scraper" the Actors in places 5 to 10 have 10 to 17 users in 30 days.

The earliest date a Jobs Feed price can change is 2027-01-26 (the company-result event submitted 12-26 used this month's change). The owner's standing decision of 12-14: no price change now; a proposal for the late-January window only if the index is above 1,000,000 jobs and paid results per day are stable.
