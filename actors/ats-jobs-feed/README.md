# Career Site Jobs API & Jobs Scraper: Workday, Greenhouse, Ashby

<!-- factpipe:hero:start -->

**Search 600,000+ live openings from 20,000+ companies' official Workday, Greenhouse, Lever, Ashby, Personio, Teamtailor, Workable, Recruitee, JazzHR, Pinpoint and Oracle job boards. Deduplicated JSON with salary, remote and location filters. $7 per 1,000 jobs.**

| Title | Company | Locations | Workplace | Salary min |
|---|---|---|---|---|
| Software Engineer | Whitespace | Alexandria, Virginia, United States | remote | — |
| Staff Software Engineer, GI | Hinge Health | San Francisco-HQ | hybrid | 197000 |
| Senior Software Engineer (Fundraising) — Remote | GiveDirectly | Remote | remote | — |

*Real output from the “Remote software engineer jobs (last 7 days)” example, run on September 27, 2026.*

**Try a ready-made example:** [Remote software engineer jobs (last 7 days)](https://apify.com/factpipe/ats-jobs-feed/examples/remote-software-engineer-jobs) · [AI & machine learning engineer jobs](https://apify.com/factpipe/ats-jobs-feed/examples/ai-machine-learning-engineer-jobs) · [Product manager jobs in the United States](https://apify.com/factpipe/ats-jobs-feed/examples/product-manager-jobs-united-states) · [Data analyst jobs in Europe](https://apify.com/factpipe/ats-jobs-feed/examples/data-analyst-jobs-europe)

<!-- factpipe:hero:end -->

Search **live job openings from 20,000+ companies** in one feed. The jobs come from the **companies' own job boards** on Workday, Greenhouse, Lever, Ashby, Personio, Teamtailor, Workable, Recruitee, JazzHR, Pinpoint and Oracle Recruiting Cloud. Filter by keyword, location, country, remote, company, department, employment type and posting date. Keyword searches are **ranked by relevance** (title matches first), and you get flat, deduplicated JSON with salary ranges wherever the employer publishes them. **$7 per 1,000 jobs** plus $0.01 per run that returns at least one job. Runs with no results are free.

## Quick start

1. Click **Start** with the prefilled input: `keywords: ["engineer"]`, `remote: "remote_only"`, `postedWithinDays: 7`, `maxResults: 20`. The run takes well under a minute.
2. You get the 20 most relevant remote engineering jobs posted in the last week (jobs with "engineer" in the title first, newest first among equals), each with company, locations, country codes, apply link and (where published) salary.
3. That first run costs at most **$0.15** (20 jobs × $0.007, plus the $0.01 run fee), which fits in Apify's free monthly credit. Then change the filters or schedule the run with `sinceLastRun: true` to get a daily feed of new jobs only.

**Useful to you?** A rating or a short review on the [Apify Store page](https://apify.com/factpipe/ats-jobs-feed) helps other teams find this Actor.

## What does the Career Site Jobs API return?

One flat record per job opening:

```json
{
  "job_id": "ashby:ramp:34413f8d-26bf-4bbc-8ade-eb309a0e2245",
  "title": "Security Engineer, Cloud",
  "company_name": "Ramp",
  "company_board": "ramp",
  "ats": "ashby",
  "department": "Engineering",
  "team": "Backend",
  "employment_type": "full_time",
  "seniority": null,
  "workplace_type": "hybrid",
  "locations": ["New York, NY (HQ)", "Remote (Canada)", "Remote (US)", "Miami, FL"],
  "country_codes": ["CA", "US"],
  "remote": true,
  "salary_min": 211400,
  "salary_max": 290600,
  "salary_currency": "USD",
  "salary_period": "year",
  "salary_source": "structured",
  "years_experience_min": 5,
  "visa_sponsorship": null,
  "posted_at": "2026-04-07T17:12:35.753Z",
  "updated_at": null,
  "apply_url": "https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245/application",
  "job_url": "https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245",
  "description_text": "ABOUT RAMP\n\nRamp is building the smart infrastructure for finance teams…",
  "description_snippet": "ABOUT RAMP Ramp is building the smart infrastructure for finance teams, embedded in the transaction flow of every dollar a business spends…",
  "description_status": "included",
  "duplicate_sources": [],
  "match_score": 100,
  "matched_in": "title",
  "source_url": "https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true",
  "fetched_at": "2026-09-19T03:00:00.000Z"
}
```

- `workplace_type` is one of `remote`, `hybrid`, `onsite` or `unknown`. We never guess: when an ATS has no workplace field (Greenhouse), the value comes from the location text ("Remote, Canada"), and otherwise it is `unknown`.
- Salary fields come from the ATS's structured compensation (Ashby, Lever, Recruitee, Personio) or, when it has none, from pay stated in the description text (`salary_source` says which). They are never estimated.
- `country_codes` are ISO 3166 alpha-2 codes. They come from the ATS's own country fields where available, and are otherwise inferred from the location text on a best-effort basis.
- `duplicate_sources` lists the other `job_id`s of the same opening. Example: a company that still has an old board live after switching ATS. Each opening is delivered and charged once.
- `description_text` is fetched **live from the company's ATS** for each delivered job (see below). `description_status` is `included`, `not_requested` (when `includeDescription: false`) or `unavailable` (the ATS could not be reached or refused the request, or the posting has no text). **Most Workday jobs are `unavailable` at the moment** (see Descriptions).
- `match_score` (0–100) and `matched_in` (`title`, `department` or `description`) show why a job matched your keywords. Both are `null` when you search without keywords.
- **No personal data.** Recruiter and hiring-manager fields are never copied. In descriptions, e-mail addresses, phone numbers and names in contact lines ("Questions? Call Jane on …") are replaced with `[… redacted]`.

**Enrichment (deterministic, no AI).** Every job gets `seniority` (`intern`, `entry`, `mid`, `senior`, `lead`, `manager`, `director`, `executive`), read from the title by fixed rules, including common German, French, Spanish, Dutch and Portuguese markers. It is `null` when the title has no level marker ("Software Engineer"): no guessing. When the run reads the job's full description (`includeDescription`, the default), the text also gives `years_experience_min` ("3+ years", "3–5 years" → 3), `visa_sponsorship` (`true` when offered, `false` when ruled out, `null` when not mentioned) and, for jobs without structured pay, the pay stated in the text (`salary_source: "description"`; the ATS's own pay fields are `structured` and never overwritten). Without the description these three stay `null`. Personio publishes a level and the years of experience as fields: they fill `seniority` when the title has no level word and `years_experience_min` even without the description. Same input, same output: no language model, no estimates.

## Use cases

- **Job boards and aggregators**: a clean, deduplicated feed of direct-from-employer jobs with apply links, refreshed daily.
- **Sales and lead generation**: see who is hiring for which team and where. A hiring burst signals budget. Filter by department ("sales", "security") or by company list.
- **Recruiting and talent intelligence**: track competitors' openings, salary ranges and remote policy.
- **Job alerts and newsletters**: schedule with `sinceLastRun` to get only the jobs posted since the previous run.
- **AI agents and RAG**: small input, flat deterministic JSON, and full plain-text descriptions (up to 20,000 characters).

## Input: how to filter job postings

| Field | Type | Notes |
|---|---|---|
| `keywords` | string[] | Case-insensitive. A title matches at a word start ("engineer" matches "Engineering Manager"). In the description, every word of the keyword must appear |
| `keywordMatch` | `any` \| `all` | Default `any` |
| `keywordScope` | `title` \| `title_and_description` | Default `title_and_description`: title, department, team and the **first ~1,500 characters** of the description |
| `excludeKeywords` | string[] | Drops jobs whose **title** contains any of them |
| `locations` | string[] | City/state/country/region text as written in the posting, or an ISO country code (`US`, `DE`, `UK`) |
| `remote` | `any` \| `remote_only` \| `hybrid_only` \| `onsite_only` | `hybrid_only` keeps jobs marked hybrid. `onsite_only` excludes jobs marked remote |
| `postedWithinDays` | integer | First published within the last N days |
| `companies` | string[] | Company names (`Datadog`) or board tokens (`datadog`, `greenhouse:datadog`) |
| `excludeCompanies` | string[] | Leaves out these companies, matched like `companies`: staffing agencies, or your own company |
| `ats` | string[] | Any of `greenhouse`, `lever`, `ashby`, `workable`, `recruitee`, `workday`, `personio`, `teamtailor`, `jazzhr`, `oracle`, `pinpoint`. Empty = all |
| `departments` | string[] | Substring match on department or team |
| `employmentTypes` | string[] | `full_time`, `part_time`, `contract`, `temporary`, `internship`, `other` |
| `seniority` | string[] | `intern`, `entry`, `mid`, `senior`, `lead`, `manager`, `director`, `executive`, read from the job title. Jobs whose title has no level marker are excluded when this is set |
| `hasSalary` | boolean | Only jobs whose job board publishes a pay range as data (`salary_min` / `salary_max`), about 9% of all jobs |
| `minSalary` | integer | Only jobs whose published pay reaches this amount per year, in the job's own currency. The top of the range is compared; hourly pay counts as 2,080 hours a year, monthly as 12 months |
| `salaryCurrency` | string | Only pay in this currency: `USD`, `EUR`, `GBP`, `CAD`… Combine with `minSalary` |
| `maxResults` | integer | Default 100. With keywords, the most relevant jobs come first; without keywords, the newest |
| `maxPerCompany` | integer | Optional cap on jobs from any one company (prefill 3), so a single employer posting many near-identical roles can't fill your results |
| `includeDescription` | boolean | Default `true`. Fetches the full plain-text description (max 20,000 chars) live from the ATS for every delivered job. A 300-char snippet is always included. Set `false` for the fastest runs |
| `sinceLastRun` | boolean | Incremental feed: returns only jobs not delivered by an earlier run with the same filters |
| `companyUrls` | string[] | **Live mode**: board URLs (`https://job-boards.greenhouse.io/gitlab`, `https://jobs.lever.co/acme`, `https://jobs.ashbyhq.com/acme`, `https://apply.workable.com/acme`, `https://acme.recruitee.com`, `https://acme.wd5.myworkdayjobs.com/External`, `https://acme.jobs.personio.de`, `https://acme.teamtailor.com`, `https://acme.applytojob.com/apply`, `https://acme.pinpointhq.com`; a Teamtailor custom domain as `teamtailor:careers.acme.com`) or `ats:token` strings. These boards are fetched live, so you can use companies that are not in the index yet |

**Ranking.** With keywords, every matching job gets a `match_score`:

| Where the keywords matched | `match_score` |
|---|---|
| Every keyword in the title | 100 |
| Some keywords in the title | 60–70 |
| Department or team | 40–50 |
| Description only | 20–30 |

More keywords matched means a higher score inside each band. Among equal scores, the newest posting comes first. So a search for `["security engineer"]` returns jobs titled "Security Engineer" before jobs that only mention security engineering in their description, however new those are. The Actor ranks across the whole index, not just the newest postings, before it delivers the top `maxResults`. Without keywords, results come newest first.

**How it works.** By default the Actor searches a compact, prebuilt search index of every board in our directory, rebuilt daily from the ATS APIs. The whole index is about 53 MB compressed. It holds every searchable field, plus the distinct words of each posting's first ~1,500 description characters. The Actor downloads only the parts that can match your `ats`, `companies` and date filters.

**Descriptions.** For every job it is about to deliver, the Actor fetches the description from the ATS. A single API call per company returns all of that company's jobs, so 100 jobs from 20 companies cost 20 calls. Lever and Workable calls are spaced out to respect their limits. A side benefit: a job the employer closed after the nightly build is detected and skipped, not delivered or charged. If a company's ATS can't be reached, the job is still delivered with `description_status: "unavailable"`.

**Workday descriptions are mostly missing.** Since November 2026, Workday refuses most requests from cloud servers, including the ones this Actor runs on, and we do not work around that. Workday jobs still come with title, company, location, date and apply link, at the normal price, but most have no description and are not re-checked during your run. If you need a description for every job, leave `workday` out of `ats`.

**Live mode.** With `companyUrls` it fetches those boards live instead of using the index.

**Fallback.** If the index is ever unreachable, the run falls back to live-fetching a small set of large boards, so a scheduled run never fails empty.

**Incremental mode.** With `sinceLastRun: true`, the Actor keeps a small cursor per filter combination in a named key-value store in your Apify account (`factpipe-ats-jobs-feed-state`). Jobs already delivered are skipped and not charged. A second run straight after the first returns 0 jobs and costs $0. Note that the cursor follows each job's posting date, so a board added to the index later only contributes jobs posted after your last run.

## How do I schedule a daily feed of new jobs?

Save a search once, put it on a schedule, and each day you receive only the jobs that are new since the run before.

1. Set your filters, switch on **Only new jobs since last run** (`sinceLastRun: true`) and run it once. The first run delivers the current matches.
2. Save that input as a **task** in Apify Console.
3. Open [Schedules](https://console.apify.com/schedules), create a schedule (for example every day at 07:00), add the task and enable the schedule.

From then on each run delivers, and charges, only jobs that no earlier run with the same filters delivered. **A run that finds nothing new costs $0**: no job charge and no run fee. Example at the free-plan price: a daily run that finds 40 new jobs costs **$0.29** (40 × $0.007 plus the $0.01 run fee).

**How often?** The index is rebuilt once a day, so one run a day gets everything. A second run on the same day finds nothing new and costs $0.

**Several searches, one schedule.** Save one task per search, for example one per job category, country or company list. One schedule can start several tasks, and every filter combination keeps its own record of what it has delivered.

**One fixed address for the latest results.** The dataset of a task's last successful run is always at the same address, in JSON, CSV, Excel, XML or RSS:

```
https://api.apify.com/v2/actor-tasks/<TASK_ID>/runs/last/dataset/items?status=SUCCEEDED&format=json&token=<YOUR_API_TOKEN>
```

For an XML feed with the fields a job board import usually needs, use `format=xml&xmlRoot=jobs&xmlRow=job&fields=title,company_name,locations,apply_url,posted_at,description_text`.

With `sinceLastRun` on, that address holds only the jobs of the last run, which can be none on a quiet day. If your site replaces its whole job list on every import, leave `sinceLastRun` off and use a fixed window such as `postedWithinDays: 30`. Such a run delivers and charges the whole window each time.

**Send new jobs somewhere else.** [Apify integrations](https://docs.apify.com/platform/integrations) can start when a task run succeeds: webhooks, Make, Zapier, n8n, Slack and Google Sheets.

## Pricing: how much does the Career Site Jobs API cost?

| Event | Price | Meaning |
|---|---|---|
| `job-result` | **$7.00 per 1,000** ($0.007 each) | One job record delivered, with or without its description. **Jobs skipped by `sinceLastRun`, jobs found closed at delivery time, and failed boards are never charged.** |
| `run-with-results` | **$0.01 per run** | Charged once per run that returns at least one job. **Runs with no results are free.** |

The price per 1,000 jobs falls with your Apify plan: **$7.00** on the free plan, **$6.30** on Bronze, **$5.60** on Silver, **$4.90** on Gold and above. The run fee is the same on every plan.

Example at the free-plan price: a run that delivers 10,000 jobs costs **$70.01** ($70 for the jobs plus the $0.01 run fee). Set a maximum charge per run in Apify, and the Actor stops cleanly when it is reached.

## Use with AI agents (MCP)

AI agents can find, run and pay for this Actor on their own; nothing to set up on our side.

- **Connect:** add `https://mcp.apify.com?tools=factpipe/ats-jobs-feed` to Claude, ChatGPT, Cursor, VS Code or any other MCP client and sign in with your Apify account. The agent sees the input schema, a description of every output field and this README.
- **Example:** "Find senior data engineer jobs in Germany posted this week" becomes the input `{"keywords": ["data engineer"], "locations": ["Germany"], "seniority": ["senior"], "postedWithinDays": 7, "maxResults": 20}`.
- **Cap the spend:** pass `maxTotalChargeUsd` when starting the run (API or the Python/JavaScript client). The Actor stops at the cap and keeps the jobs already delivered; you are never charged above it.
- **Output:** flat JSON with the same fields on every run, read from the source by fixed rules (no language model, no estimates), so results can be cited as they are. `allFieldsDatasetUrl` in the run output has every field; `resultsDatasetUrl` has the table columns.

## Coverage: which ATS platforms and how many jobs?

Search-index build of 2026-12-29:

| ATS | Jobs in index |
|---|---|
| Oracle Recruiting Cloud | 210,506 |
| Greenhouse | 140,940 |
| Workday | 92,923 |
| JazzHR | 87,655 |
| Ashby | 51,206 |
| Workable | 49,756 |
| Teamtailor | 45,159 |
| Lever | 44,561 |
| Personio | 29,387 |
| Recruitee | 12,635 |
| Pinpoint | 5,866 |
| **Total** | **770,594** from **24,974** company job boards (after collapsing 61,162 duplicate listings) |

The index is rebuilt every night, so the numbers move by a few percent from day to day.

Workday sites contribute their newest 500 jobs each to the index. Workday limits how many sites we can read per day, so sites take turns, and a site's jobs stay in the index for up to 7 days after it was last read. Reading a Workday site live (`companyUrls`) is refused most of the time at the moment; a refused site returns no jobs and costs nothing.

**Personio and Teamtailor** (added 2026-10-14): 2,397 Personio and 1,956 Teamtailor career sites with open jobs (22,853 and 39,070 listed jobs) are in the directory and join the search index with its nightly build. Until a platform's first build, a search limited to it reads a few built-in boards live; any Personio or Teamtailor board also works in live mode (`companyUrls`).

**Oracle Recruiting Cloud** (added 2026-12): public career sites of employers that recruit with Oracle's HR cloud (`<company>.fa.<region>.oraclecloud.com`), many of them hospitals, banks, universities and public bodies. They join the directory as they are validated and the search index with its nightly build, with the newest 2,000 jobs of each site. Their job lists carry a title, locations, the posting date and often a one-line summary, so keyword search matches those; the full description is read live for each delivered job. Until the platform's first build, a search limited to it reads a few built-in boards live; any Oracle career site also works in live mode (`companyUrls`).

**JazzHR and Pinpoint** (added 2026-11-16): about 7,450 JazzHR companies (108,000 live jobs in JazzHR's public job sitemaps) and Pinpoint career sites join the directory as they are validated and the search index with its nightly build. JazzHR career pages list title and location; the posting date, description and published pay come from each job's page. Until a platform's first build, a search limited to it reads a few built-in boards live; any JazzHR or Pinpoint board also works in live mode (`companyUrls`).

**Himalayas** (a remote job board) was included for a few days in December 2026 and no longer is: every job now comes from an employer's own job board. The `ats` value `himalayas` is still accepted, so saved inputs keep working, but it returns no jobs.

About 9% of indexed jobs (69,221 in the build above) carry a pay range published as data, mostly on JazzHR, Ashby, Lever, Recruitee, Personio and Pinpoint. `hasSalary`, `minSalary` and `salaryCurrency` filter on it.

Coverage grows as the directory is refreshed. Every board in the index had at least one open job when it was last checked. If a company you need is missing, pass its board URL in `companyUrls`.

## Sources and terms

Only official, public, unauthenticated job-board APIs and feeds that the ATS vendors publish for displaying and syndicating open jobs, plus public career pages where a platform has no feed (JazzHR: the job list and each job page's schema.org JobPosting data, the structured data published for search engines). No other career-site HTML is scraped, no logins, no LinkedIn or Indeed.

| ATS | API | Reuse terms |
|---|---|---|
| Greenhouse | [Job Board API](https://developers.greenhouse.io/job-board.html) | "Job Board data is publicly available"; no authentication for GET |
| Lever | [Postings API](https://github.com/lever/postings-api) | Published postings "are publicly viewable" and "may be scraped by third parties"; we respect its 1 request/s crawl delay |
| Ashby | [Public Job Posting API](https://developers.ashbyhq.com/docs/public-job-posting-api) | Public, unauthenticated posting API |
| Workable | [Public jobs endpoint](https://help.workable.com/hc/en-us/articles/115012771647) | Documented public endpoint for published jobs; robots.txt allows crawling |
| Recruitee | [Careers Site API](https://docs.recruitee.com/reference/offers) | Public API returning published offers |
| Workday | Public career sites (`<company>.<wdN>.myworkdayjobs.com/<site>`) | Not a vendor-documented API: the job list and job pages each site loads for its visitors. Each host's robots.txt is checked first (career sites allow `/<site>/`); about 4 requests/s across all Workday hosts |
| Personio | [XML job feed](https://developer.personio.de/docs/retrieving-open-job-positions) (`<company>.jobs.personio.de/xml`) | Published by Personio for job portals and company sites. Each host's robots.txt is read first and only a text/plain file allowing `/xml` and `/job/` counts; a company that disallows it is never read |
| Teamtailor | Career-site RSS feed (`<company>.teamtailor.com/jobs.rss`) | The jobs feed each career site links for its visitors (`rel="alternate"`), no Teamtailor API or login. robots.txt checked per host first (career sites disallow only `/app/`, `/messages/` and similar) |
| JazzHR | Career page (`<company>.applytojob.com/apply`) and the schema.org JobPosting data on each job page | The public career page each company publishes, and the structured data its job pages publish for search engines; companies come from JazzHR's public job sitemaps. robots.txt checked per host first (it disallows only `/cb`). [Employ's terms](https://www.employinc.com/jazzhr-terms-of-service/) are a customer agreement with no clause on reading published jobs |
| Oracle Recruiting Cloud | Public career sites (`<company>.fa.<region>.oraclecloud.com/hcmUI/CandidateExperience/.../sites/<site>`) | Not a vendor-documented public API: the job list and job pages each site loads for its visitors, no login. Each host's robots.txt is checked first; a host that refuses it is never read. Contact and hiring-manager fields are never requested |
| Pinpoint | Postings feed (`<company>.pinpointhq.com/postings.json`) | The JSON each career site serves for its visitors, no login. robots.txt checked per company: a company that disallows it is never read, and single postings a company disallows are skipped |

SmartRecruiters is deliberately **not** included, because its API host's robots.txt disallows automated access. BambooHR is **not** included either: its Terms of Service forbid using any robot or spider to monitor or copy content from the service, which hosts its customers' careers pages.

## factpipe Jobs & Hiring Data

These Actors search the same daily index of 600,000+ open jobs from 20,000+ company job boards:

- [Jobs Feed API](https://apify.com/factpipe/ats-jobs-feed) (this Actor): every job, every filter, ranked by relevance.
- [Remote Jobs API](https://apify.com/factpipe/remote-jobs-feed): remote and work-from-home jobs only, filtered by region or time zone.
- [Greenhouse, Lever, Ashby & Workday Jobs Scraper](https://apify.com/factpipe/ats-jobs-scraper): pick the applicant tracking systems and companies you want.
- [Companies Hiring](https://apify.com/factpipe/companies-hiring): one row per company that is hiring for a role, as sales leads or market research.
- [Greenhouse Jobs API](https://apify.com/factpipe/greenhouse-jobs-api): every Greenhouse job board in one search.
- [Lever Jobs API](https://apify.com/factpipe/lever-jobs-api): every Lever job board, with salary where published.
- [Ashby Jobs API](https://apify.com/factpipe/ashby-jobs-api): every Ashby job board: startup and AI jobs, with salary where published.
- [Workday Jobs API](https://apify.com/factpipe/workday-jobs-api): jobs from the Workday career sites of large employers: title, company, location, date and apply link.
- [Bulk Job Postings Feed](https://apify.com/factpipe/jobs-bulk-feed): every new job every day as one bulk feed, no search needed.
- [Expired Jobs Checker](https://apify.com/factpipe/expired-jobs-checker): is a job posting still open? Open/closed per job ID or URL.
- [Companies by Technology](https://apify.com/factpipe/companies-by-technology): companies whose job posts name a technology, $15 per 1,000 companies

## FAQ

**How is this different from LinkedIn or Indeed scrapers?**
We don't scrape any job site. Every job comes from the employer's own applicant tracking system, through the official public API that also powers the company's careers page. That makes the data first-party and current: a job is gone from the feed once the employer closes it. It also carries the direct apply link, and there are no reposts, recruiter spam or login walls. There is no ban risk and no proxy cost, which is why it costs $7 per 1,000 jobs.

**How fresh is the data?**
The search index is rebuilt daily. With `includeDescription` on (the default), every delivered job is re-checked live against the employer's ATS during your run, and closed jobs are dropped (most Workday jobs cannot be re-checked at the moment). `fetched_at` is when the index read that board, and `posted_at` is the employer's own publish date.

**Does keyword search cover the whole description?**
It covers the title, department, team and the first ~1,500 characters of each description, which is usually the role summary and the first requirements. Words that appear in most of one company's postings (its "About us" boilerplate) are matched per company. Use `keywordScope: "title"` for strict title searches.

**Which companies are covered?**
More than 20,000 company job boards with open jobs on Greenhouse, Lever, Ashby, Workable, Recruitee and Workday, plus the Personio and Teamtailor career sites added in October 2026, JazzHR and Pinpoint added in November 2026, and Oracle Recruiting Cloud in December 2026 (see Coverage). They were discovered from Common Crawl's public URL index and each was validated against its ATS API or feed. Use `companies` to restrict the search, or `companyUrls` for any board that isn't indexed.

**Why do some jobs have no salary?**
Only some employers publish pay: as structured ranges (mostly Ashby, Lever, Recruitee, Personio, Pinpoint and JazzHR) or as a stated range in the description, such as US pay-transparency ranges on Greenhouse. The first is `salary_source: "structured"`, the second `"description"` (read with fixed rules, only when the run reads the description). Pay is never estimated: a job that states none has `null` salary fields.

**How are seniority, years of experience and visa sponsorship determined?**
By fixed, published rules, not by an AI model, so the same posting always gives the same answer. `seniority` comes from title words ("Senior", "Staff Engineer", "Head of", "Werkstudent"…); "Product Manager" or "Account Manager" are not people-manager titles and stay `null` unless the title has another level word. `years_experience_min` takes the first required "N+ years" in the description and ignores company-age phrases ("founded 20 years ago"). `visa_sponsorship` is `false` whenever the posting rules sponsorship out, even if it also mentions it positively. Anything ambiguous stays `null`.

**Can I get only new jobs every day?**
Yes. Schedule the Actor with `sinceLastRun: true`. Each run returns and charges only jobs that no earlier run with the same filters delivered, and a run with nothing new costs $0. The steps are under "How do I schedule a daily feed of new jobs?" above.

**How often should I run it?**
Once a day. The index is rebuilt once a day, so a second run on the same day finds nothing new.

**Can I call it from Python, JavaScript, Make, Zapier or an AI agent?**
Yes. Run it through the Apify API or the official Python/JavaScript clients. You can connect it to Make, Zapier, n8n, Slack or Google Sheets through Apify integrations, or expose it to AI agents through the Apify MCP server.

## Related factpipe Actors

- [Career Page Scraper](https://apify.com/factpipe/company-jobs-scraper): give it a company *homepage* and it finds the careers page and ATS for you.

## Reliability

Official ATS APIs only. The Actor uses retries with backoff, per-host rate limits and structured failure reporting, and writes a `RUN_SUMMARY` record on every run. Its daily auto-test input has a built-in live fallback.
