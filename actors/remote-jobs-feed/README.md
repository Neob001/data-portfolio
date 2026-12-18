# Remote Jobs API — Remote & Work-From-Home Jobs Feed

<!-- factpipe:hero:start -->

**Remote and work-from-home jobs from 16,000+ companies' official Workday, Greenhouse, Lever, Ashby, Workable and Recruitee job boards. Filter by region or time zone, ranked by relevance. $3 per 1,000 jobs.**

| Title | Company | Locations | Workplace | Salary min |
|---|---|---|---|---|
| Spanish Speaking Automotive Customer Service Ag… | Mercier Consultancy Group | Spain | remote | — |
| Customer Success Manager | Menlo Security | US - Distributed | remote | — |
| Director of Customer Success | Feathr | USA | remote | — |

*Real output from the “Remote customer support jobs” example, run on September 27, 2026.*

**Try a ready-made example:** [Remote customer support jobs](https://apify.com/factpipe/remote-jobs-feed/examples/remote-customer-support-jobs) · [Remote designer jobs open to Europe](https://apify.com/factpipe/remote-jobs-feed/examples/remote-designer-jobs-europe) · [Remote marketing jobs in the US](https://apify.com/factpipe/remote-jobs-feed/examples/remote-marketing-jobs-us)

<!-- factpipe:hero:end -->

Get **remote and work-from-home jobs from 6,000+ companies** in one feed, straight from the employers' own job boards on Workday, Greenhouse, Lever, Ashby, Workable, Recruitee and more. Filter by region or time zone ("US", "Europe", "EMEA", "Worldwide", "CET", "UTC-5"), keyword, company, department and posting date. Keyword searches are **ranked by relevance**, so jobs with your keyword in the title come first. You get flat, deduplicated JSON with apply links and salary ranges wherever the employer publishes them. **$3 per 1,000 jobs**, and you pay only for the jobs you get.

## Quick start

1. Click **Start** with the prefilled input: `keywords: ["developer"]`, `maxResults: 20`. Remote-only and "posted in the last 7 days" are built in. The run takes well under a minute.
2. You get the 20 most relevant remote developer jobs posted in the last week, each with company, locations, country codes, apply link and (where published) salary.
3. That first run costs at most **$0.06** (20 jobs × $0.003), which fits in Apify's free monthly credit. Add `timezonesOrRegions: ["Europe"]` (or "US", "Worldwide", "EST"...), or schedule the run daily with `sinceLastRun: true` to get only new remote jobs.

## What you get

One flat record per remote job opening:

```json
{
  "job_id": "ashby:ramp:d84bbf19-572a-499c-9c87-0c154ce85caf",
  "title": "Account Manager | Mid-Market",
  "company_name": "Ramp",
  "company_board": "ramp",
  "ats": "ashby",
  "department": "Sales",
  "team": "Account Manager",
  "employment_type": "full_time",
  "seniority": null,
  "workplace_type": "remote",
  "locations": ["New York, NY (HQ)", "San Francisco, CA", "Remote (US)"],
  "country_codes": ["US"],
  "remote": true,
  "salary_min": 190000,
  "salary_max": 260000,
  "salary_currency": "USD",
  "salary_period": "year",
  "salary_source": "structured",
  "years_experience_min": 3,
  "visa_sponsorship": null,
  "posted_at": "2025-06-05T17:33:32.680Z",
  "updated_at": null,
  "apply_url": "https://jobs.ashbyhq.com/ramp/d84bbf19-572a-499c-9c87-0c154ce85caf/application",
  "job_url": "https://jobs.ashbyhq.com/ramp/d84bbf19-572a-499c-9c87-0c154ce85caf",
  "description_text": "ABOUT RAMP\n\nRamp is building the smart infrastructure for finance teams…",
  "description_snippet": "ABOUT RAMP Ramp is building the smart infrastructure for finance teams, embedded in the transaction flow of every dollar a business spends…",
  "description_status": "included",
  "duplicate_sources": [],
  "match_score": 100,
  "matched_in": "title",
  "source_url": "https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true",
  "fetched_at": "2026-09-25T03:40:12.000Z"
}
```

- Every job is marked remote by the employer: the ATS's own remote/workplace field, or the word "remote" (or "anywhere", "work from home") in its location. Hybrid jobs are included only when the ATS also flags them as open to remote candidates.
- `match_score` (0–100) and `matched_in` (`title`, `department` or `description`) show why a job matched your keywords. Both are `null` without keywords.
- Salary fields come from the ATS's structured pay range or, when it has none, from pay stated in the description text (`salary_source` says which). They are never estimated.
- **No personal data.** Recruiter and hiring-manager fields are never copied, and contact details in descriptions are replaced with `[… redacted]`.

**Enrichment (deterministic, no AI).** Every job gets `seniority` (`intern`, `entry`, `mid`, `senior`, `lead`, `manager`, `director`, `executive`), read from the title by fixed rules, including common German, French, Spanish, Dutch and Portuguese markers. It is `null` when the title has no level marker ("Software Engineer"): no guessing. When the run reads the job's full description (`includeDescription`, the default), the text also gives `years_experience_min` ("3+ years", "3–5 years" → 3), `visa_sponsorship` (`true` when offered, `false` when ruled out, `null` when not mentioned) and, for jobs without structured pay, the pay stated in the text (`salary_source: "description"`; the ATS's own pay fields are `structured` and never overwritten). Without the description these three stay `null`. Same input, same output: no language model, no estimates.

## Use cases

- **Remote job boards and newsletters**: a daily feed of new remote jobs with direct apply links, filtered by region.
- **Job seekers and career coaches**: remote roles open to your time zone, with salary where published.
- **Remote-work research**: which companies hire remotely, for which roles, from which regions.
- **AI agents and RAG**: small input, flat deterministic JSON, full plain-text descriptions.

## Input

| Field | Type | Notes |
|---|---|---|
| `keywords` | string[] | Case-insensitive. Title matches rank first, then department/team, then description (first ~1,500 characters) |
| `timezonesOrRegions` | string[] | `Worldwide` / `Anywhere`, `US`, `Canada`, `North America`, `LATAM`, `Americas`, `Europe`, `UK`, `EMEA`, `Middle East`, `Africa`, `APAC`, `Asia`, `ANZ`, time zones (`EST`, `PST`, `CET`, `GMT`, `IST`, `UTC-5`, `UTC+1`…) or any country name or ISO code. A job matches when its locations fall in one of them, **or when it says it is open anywhere / worldwide** |
| `keywordMatch` | `any` \| `all` | Default `any` |
| `keywordScope` | `title` \| `title_and_description` | Default `title_and_description` |
| `excludeKeywords` | string[] | Drops jobs whose title contains any of them |
| `locations` | string[] | Extra location text as written in the posting ("Remote (EU)") or ISO codes, OR-ed with the regions |
| `postedWithinDays` | integer | Default **7** |
| `companies` | string[] | Company names or board tokens |
| `ats` | string[] | `greenhouse`, `lever`, `ashby`, `workable`, `recruitee`, `workday`, `personio`, `teamtailor`, `jazzhr`, `oracle`, `pinpoint` |
| `departments` | string[] | Substring match on department or team |
| `employmentTypes` | string[] | `full_time`, `part_time`, `contract`, `temporary`, `internship`, `other` |
| `seniority` | string[] | `intern`, `entry`, `mid`, `senior`, `lead`, `manager`, `director`, `executive`, read from the job title. Jobs whose title has no level marker are excluded when this is set |
| `maxResults` | integer | Default 100 |
| `maxPerCompany` | integer | Optional cap on jobs from any one company (prefill 3), so a single employer posting many near-identical roles can't fill your results |
| `includeDescription` | boolean | Default `true`: full description fetched live from the ATS for each delivered job. Mostly missing for Workday jobs at the moment |
| `sinceLastRun` | boolean | Only jobs not delivered by an earlier run with the same filters |
| `companyUrls` | string[] | Live mode: fetch these job boards directly (remote jobs only) |

**How regions work.** A region is a list of country codes plus the words postings use for it. "Europe" matches jobs located in any European country, and jobs whose location says "Europe", "EU", "EMEA" or "CET". Country codes come from the ATS or from the location text ("Remote (US)" → US). Every region also includes jobs open worldwide ("Remote - Anywhere", "Worldwide", "Global"). For strict country matching, use `locations: ["US"]` instead.

**How it works.** The Actor searches a compact search index of every job board in our directory, rebuilt daily from the ATS APIs, and downloads only the parts that can match your filters. With keywords, it ranks every matching job before delivering the top `maxResults`. It then fetches the full description live from each company's ATS, which also drops jobs closed since the nightly build (not delivered, not charged).

**Workday:** since November 2026, Workday refuses most requests from cloud servers, and we do not work around that. Workday jobs still come with title, company, location, date and apply link, at the normal price, but most have no description (`description_status: "unavailable"`) and are not re-checked during your run.

## Pricing (pay per event)

| Event | Price | Meaning |
|---|---|---|
| `job-result` | **$3.00 per 1,000** ($0.003 each) | One remote job delivered. **No start fee.** Runs with no matches, jobs skipped by `sinceLastRun` and jobs found closed are never charged. |

Set a maximum charge per run in Apify, and the Actor stops cleanly when it is reached.

## Use with AI agents (MCP)

AI agents can find, run and pay for this Actor on their own; nothing to set up on our side.

- **Connect:** add `https://mcp.apify.com?tools=factpipe/remote-jobs-feed` to Claude, ChatGPT, Cursor, VS Code or any other MCP client and sign in with your Apify account. The agent sees the input schema, a description of every output field and this README.
- **Example:** "Find remote backend developer jobs open to Europe" becomes the input `{"keywords": ["backend"], "timezonesOrRegions": ["Europe"], "maxResults": 20}`.
- **Cap the spend:** pass `maxTotalChargeUsd` when starting the run (API or the Python/JavaScript client). The Actor stops at the cap and keeps the jobs already delivered; you are never charged above it.
- **Output:** flat JSON with the same fields on every run, read from the source by fixed rules (no language model, no estimates), so results can be cited as they are. `allFieldsDatasetUrl` in the run output has every field; `resultsDatasetUrl` has the table columns.

## Coverage

The search index holds 450,000+ open jobs from 16,000+ company job boards. Remote share, measured on the build of 2026-09-25, when the index was larger: **85,567 remote jobs** from **6,047 companies**. 8,666 of those remote jobs were posted in the 7 days before the build.

| ATS | Remote jobs in index |
|---|---|
| Ashby | 30,462 |
| Workable | 25,131 |
| Greenhouse | 16,394 |
| Lever | 11,968 |
| Recruitee | 1,612 |

**Personio and Teamtailor** (added 2026-10-14): 2,397 Personio and 1,956 Teamtailor career sites with open jobs (22,853 and 39,070 listed jobs) are in the directory and join the search index with its nightly build. Until a platform's first build, a search limited to it reads a few built-in boards live; any Personio or Teamtailor board also works in live mode (`companyUrls`).

**JazzHR and Pinpoint** (added 2026-11-16): about 7,450 JazzHR companies (108,000 live jobs in JazzHR's public job sitemaps) and Pinpoint career sites join the directory as they are validated and the search index with its nightly build. JazzHR career pages list title and location; the posting date, description and published pay come from each job's page. Until a platform's first build, a search limited to it reads a few built-in boards live; any JazzHR or Pinpoint board also works in live mode (`companyUrls`).

**Oracle Recruiting Cloud** (added 2026-12): public career sites of employers that recruit with Oracle's HR cloud (`<company>.fa.<region>.oraclecloud.com`), many of them hospitals, banks, universities and public bodies. They join the directory as they are validated and the search index with its nightly build, with the newest 2,000 jobs of each site. Their job lists carry a title, locations, the posting date and often a one-line summary, so keyword search matches those; the full description is read live for each delivered job. Until the platform's first build, a search limited to it reads a few built-in boards live; any Oracle career site also works in live mode (`companyUrls`).

Only 584 remote jobs say explicitly that they are open worldwide ("Anywhere", "Worldwide", "Global"). Most remote jobs are limited to a country or region, which is why `timezonesOrRegions` matters.

## Sources and terms

Only official, public, unauthenticated job-board APIs and feeds that the ATS vendors publish for displaying and syndicating open jobs, plus public career pages where a platform has no feed (JazzHR: the job list and each job page's schema.org JobPosting data, the structured data published for search engines). No other career-site HTML is scraped, no logins, no LinkedIn or Indeed.

| ATS | API | Reuse terms |
|---|---|---|
| Greenhouse | [Job Board API](https://developers.greenhouse.io/job-board.html) | "Job Board data is publicly available"; no authentication for GET |
| Lever | [Postings API](https://github.com/lever/postings-api) | Published postings "are publicly viewable" and "may be scraped by third parties"; we respect its 1 request/s crawl delay |
| Ashby | [Public Job Posting API](https://developers.ashbyhq.com/docs/public-job-posting-api) | Public, unauthenticated posting API |
| Workable | [Public jobs endpoint](https://help.workable.com/hc/en-us/articles/115012771647) | Documented public endpoint for published jobs |
| Recruitee | [Careers Site API](https://docs.recruitee.com/reference/offers) | Public API returning published offers |
| Workday | Public career sites (`<company>.<wdN>.myworkdayjobs.com/<site>`) | Not a vendor-documented API: the job list and job pages each site loads for its visitors. Each host's robots.txt is checked first (career sites allow `/<site>/`); about 4 requests/s across all Workday hosts |
| Personio | [XML job feed](https://developer.personio.de/docs/retrieving-open-job-positions) (`<company>.jobs.personio.de/xml`) | Published by Personio for job portals and company sites. Each host's robots.txt is read first and only a text/plain file allowing `/xml` and `/job/` counts; a company that disallows it is never read |
| Teamtailor | Career-site RSS feed (`<company>.teamtailor.com/jobs.rss`) | The jobs feed each career site links for its visitors (`rel="alternate"`), no Teamtailor API or login. robots.txt checked per host first (career sites disallow only `/app/`, `/messages/` and similar) |
| JazzHR | Career page (`<company>.applytojob.com/apply`) and the schema.org JobPosting data on each job page | The public career page each company publishes, and the structured data its job pages publish for search engines; companies come from JazzHR's public job sitemaps. robots.txt checked per host first (it disallows only `/cb`). [Employ's terms](https://www.employinc.com/jazzhr-terms-of-service/) are a customer agreement with no clause on reading published jobs |
| Pinpoint | Postings feed (`<company>.pinpointhq.com/postings.json`) | The JSON each career site serves for its visitors, no login. robots.txt checked per company: a company that disallows it is never read, and single postings a company disallows are skipped |
| Oracle Recruiting Cloud | Public career sites (`<company>.fa.<region>.oraclecloud.com/hcmUI/CandidateExperience/.../sites/<site>`) | Not a vendor-documented public API: the job list and job pages each site loads for its visitors, no login. Each host's robots.txt is checked first; a host that refuses it is never read. Contact and hiring-manager fields are never requested |

## factpipe Jobs & Hiring Data

These Actors search the same daily index of 450,000+ open jobs from 16,000+ company job boards:

- [Jobs Feed API](https://apify.com/factpipe/ats-jobs-feed): every job, every filter, ranked by relevance.
- [Remote Jobs API](https://apify.com/factpipe/remote-jobs-feed) (this Actor): remote and work-from-home jobs only, filtered by region or time zone.
- [Greenhouse, Lever, Ashby & Workday Jobs Scraper](https://apify.com/factpipe/ats-jobs-scraper): pick the applicant tracking systems and companies you want.
- [Companies Hiring](https://apify.com/factpipe/companies-hiring): one row per company that is hiring for a role, as sales leads or market research.
- [Greenhouse Jobs API](https://apify.com/factpipe/greenhouse-jobs-api): every Greenhouse job board in one search.
- [Lever Jobs API](https://apify.com/factpipe/lever-jobs-api): every Lever job board, with salary where published.
- [Ashby Jobs API](https://apify.com/factpipe/ashby-jobs-api): every Ashby job board: startup and AI jobs, with salary where published.
- [Workday Jobs API](https://apify.com/factpipe/workday-jobs-api): jobs from the Workday career sites of large employers: title, company, location, date and apply link.
- [Bulk Job Postings Feed](https://apify.com/factpipe/jobs-bulk-feed): every new job every day as one bulk feed, no search needed.
- [Expired Jobs Checker](https://apify.com/factpipe/expired-jobs-checker): is a job posting still open? Open/closed per job ID or URL.

## FAQ

**How is this different from remote job boards?**
Every job comes from the employer's own applicant tracking system through its official public API, so there are no reposts, expired listings or paywalled apply links. A job disappears from the feed once the employer closes it.

**Can I get only jobs open to my country?**
Yes. Put your country or region in `timezonesOrRegions` ("Germany", "Europe", "US"). Jobs limited to other regions are left out. Jobs open worldwide are included.

**How fresh is the data?**
The index is rebuilt daily, and each delivered job is re-checked live against the ATS when descriptions are on (the default).

**Can I get only new remote jobs every day?**
Yes. Schedule the Actor with `sinceLastRun: true`. Each run returns and charges only jobs no earlier run with the same filters delivered.

**Can I call it from Python, JavaScript, Make, Zapier or an AI agent?**
Yes, through the Apify API, the official clients, Apify integrations (Make, Zapier, n8n, Google Sheets, Slack) or the Apify MCP server.

## Reliability

Official ATS APIs only. Retries with backoff, per-host rate limits, a `RUN_SUMMARY` record on every run, and a built-in live fallback if the search index is ever unreachable.
