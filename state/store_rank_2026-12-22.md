# Apify Store search: where Jobs Feed shows up (2026-12-22)

Read-only check, no login: the public Store search (`api.apify.com/v2/store?search=...`, relevance order, first 40 results) for 40 buyer search terms, read 2026-12-22 about 08:30 UTC. Raw summary per term: `state/store_rank_2026-12-22.json`. Nothing was changed. Every text below is a proposal and needs the owner's approval.

## Finding

Store search rewards the exact search phrase in the Actor **title**. Of the first 40 results for "jobs api", 34 carry the exact phrase "Jobs API" in the title, including Actors with 17 users in 30 days. Jobs Feed has 256 users in 30 days and is not in the first 40, because its title says "Jobs Feed API". The same holds for "career site": the first eight results all have "Career Site" in the title.

Jobs Feed is missing from the three searches where the two market leaders are found:

| Search term | Jobs Feed position | First result (users in 30 days) |
|---|---|---|
| career site | not in the first 40 | fantastic-jobs/career-site-job-listing-api (1,628) |
| jobs api | not in the first 40 | openclawai/job-board-scraper (1,704); second jobo.world/ats-jobs-api (428) |
| job postings | 19 | fantastic-jobs/career-site-job-listing-api (1,628) |
| job postings api | 9 | fantastic-jobs/career-site-job-listing-api (1,628) |
| job listings api | 2 | cleanscrape/google-jobs-scraper (28) |
| greenhouse | 2 | yugenox/ats-jobs-search (244) |
| ashby | 2 | yugenox/ats-jobs-search (244) |
| workday | 2 | fantastic-jobs/workday-jobs-api (165) |
| workday jobs | 7 | fantastic-jobs/workday-jobs-api (165) |
| lever jobs | 4 | lergassy/lever-jobs-scraper (18) |
| ats jobs | 6 | pumpkinapi/ats-jobs-scraper (199) |
| oracle jobs | 1 | Jobs Feed |
| teamtailor | 1 | Jobs Feed |
| job feed | 9 | memo23/google-jobs-scraper (96) |
| recruiting | 8 | codetr/linkedin-public-search-lead-extractor (90) |
| jazzhr | 25 | johnvc/jazzhr-jobs-api (6) |
| job search | 26 | curious_coder/linkedin-jobs-scraper (11,047) |

Not in the first 40 either: job scraper, jobs scraper, career page scraper, personio, workable, job board, remote jobs, hiring, job data, tech jobs, software engineer jobs, hiring signals, job aggregator, icims, bamboohr, smartrecruiters, salary data, and the LinkedIn / Indeed / Google Jobs searches (other products).

## Direct competitors (career-site jobs), 2026-12-22

Price per 1,000 jobs by Apify plan of the buyer (free / Bronze / Silver / Gold).

| Actor | Users 7 d | Users 30 d | All-time runs | Price per 1,000 jobs |
|---|---|---|---|---|
| fantastic-jobs/career-site-job-listing-api | 850 | 1,628 | 1,559,338 | $12 / $12 / $6 / $4 |
| jobo.world/ats-jobs-api ("Career Site Jobs API") | 208 | 428 | 156,885 | $4 / $3.10 / $2.20 / $1.30 |
| **factpipe/ats-jobs-feed** | 97 | 256 | 4,409 | $7 / $6.30 / $5.60 / $4.90 (+ $0.01 per run) |
| yugenox/ats-jobs-search | 108 | 244 | 4,093 | $2 flat |
| fantastic-jobs/career-site-job-listing-feed | 115 | 234 | 253,207 | $2.50 / $2 / $1.20 / $0.80 |
| hirebase/job-search | 82 | 207 | 94,615 | $5 flat |
| pumpkinapi/ats-jobs-scraper | 9 | 199 | 407 | $2 / $1.80 / $1.60 / $1.40 |
| fantastic-jobs/workday-jobs-api | 68 | 165 | 13,273 | $2 / $2 / $1.20 / $1.20 |
| cleanrowdata/fresh-jobs-index | 61 | 137 | 369 | $2.50 / $2 / $1.50 / $1 |
| glitchbound/workday-jobs-scraper | 47 | 136 | 3,544 | $2 / $1.70 / $1.40 / $1.20 |
| jtpalms/ats-jobs-index ("Career Site Jobs API: ...") | 57 | 130 | 1,963 | $3 / $5 / $4 / $3.50 |
| openclawai/career-site-ats-jobs-scraper | 30 | 78 | 1,448 | $2 / $2 / $1.80 / $1.60 |
| memo23/career-site-ats-jobs-api | 28 | 57 | 4,743 | $4 / $4 / $3.50 / $2.50 |

What this says:
- Jobs Feed is third by users among career-site job Actors, and the second most expensive. Only the leader charges more, and the leader's Gold price ($4) is below Jobs Feed's ($4.90).
- The leaders' run counts (1.5 million, 157,000, 95,000) against Jobs Feed's 4,400 show where the money is: customers who call the Actor from their own software many times a day. Those are the Silver and Gold buyers the 12-28 price options are about.
- These are users and runs, not revenue. Competitors' revenue is not visible.

## Proposal (needs the owner's approval, nothing applied)

1. **Store title of Jobs Feed.** Now: "Jobs Feed API — Workday, Greenhouse, Lever & Ashby Jobs". Proposed: "Career Site Jobs API — Workday, Greenhouse, Lever & Ashby" (57 characters, limit 60). It keeps the four platform names that carry the present positions, and adds the exact phrases "Career Site" and "Jobs API". The Actor's address (`factpipe/ats-jobs-feed`) does not change, so no customer integration breaks.
2. **Store description of Jobs Feed.** Proposed (217 characters, limit 220): "Job listings API: 600,000+ job postings from 20,000+ career sites on Workday, Oracle, Greenhouse, Lever, Ashby, Personio, Teamtailor, Workable, Recruitee, JazzHR & Pinpoint. Salary & remote filters. $7 per 1,000 jobs." Changes: the counts, "career sites" in place of "companies", Oracle added, "seniority" dropped to fit.
3. **Counts 600,000+ / 20,000+** in the other texts that now say 450,000+ / 16,000+ (READMEs of the jobs Actors, Store descriptions of Jobs Bulk Feed, Companies by Technology, Remote Jobs, Companies Hiring).

Basis for the counts: the index held 811,986 jobs from 25,785 boards on 12-21. The Workday part is still shrinking as planned (132,099 jobs on 12-21, expected 70,000 to 105,000 by 12-25), and Recruitee (12,574 jobs) ends 2027-02-10. The expected low point is about 740,000 jobs and 24,000 boards, so 600,000+ / 20,000+ keeps a margin of about 20%.

Risk of the title change: positions for "job feed" (9) and others that lean on the present title may move. The run of 12-22 is the baseline; `scripts/store_rank.py` (branch `claude/store-rank`) repeats the same read, so the change can be judged after three and seven days and reversed if positions for greenhouse, ashby, workday or "job listings api" fall.

## Apify's own quality score for Jobs Feed (Console > Insights > Actor quality, read 2026-12-22 on the owner's word)

**88 of 100, "Better than 98% of Actors on the platform".** "Growing user base": better than 99% of Actors. "Actor running smoothly": yes. "Quality basics": "Your Actor meets our quality standards and there are no critical areas requiring immediate attention. To improve your score further, focus on promoting your Actor to increase usage and engagement." The page lists no missing item. So the ranking gap to the leaders is not a quality defect of the listing or the code; it is users, repeat use, reviews and saves.
