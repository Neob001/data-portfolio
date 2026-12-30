# Jobs Feed against fantastic-jobs and jobo.world; SEO and GEO: findings of 2026-12-30

Two read-only research passes (public Store pages and API, the rivals' own sites, Apify's documentation, web search). Nothing was run, signed in to or posted. Prices and users: state/store_rivals_2026-12-30.md.

## Side by side

| | fantastic-jobs (API) | jobo.world | Jobs Feed |
|---|---|---|---|
| Jobs / sites / ATS claimed | 3.5M a month / 320k+ / 106 | 8.5M live / 323k / 200+ | 770k / 25k / 11 |
| Refresh | hourly windows, new job in about 3 h | every 6 h | nightly; Workday sites take turns, up to 7 days |
| Inputs / output fields | 39 / 75 | 24 / 28 nested + company view | 17 / 32 flat |
| Pay filter | has-salary | minimum and maximum (USD) | none (the description promised one) |
| AI-derived fields | 24 | skills, summary, occupation | none (fixed rules) |
| Company data | LinkedIn, Crunchbase, domain | website, industries, funding, tech stack | name only |
| Workday descriptions | yes | yes | mostly missing |
| Only-new mode | time windows | none | sinceLastRun |
| Jobs per run | 10 to 5,000 | 1 to 10,000 | no cap |
| Users in 30 days | 1,671 | 557 | 268 |
| Runs in 30 days (per user) | 173,565 (104) | 57,956 (104) | 1,991 (7) |
| Reviews / bookmarks | 14 (4.11) / 130 | 3 (4.58) / 16 | 0 / 0 |

## Where Jobs Feed loses (by how much a buyer cares)

1. Coverage: about a tenth of what they claim; no iCIMS, SuccessFactors, Taleo, SmartRecruiters, ADP.
2. Price against jobo.world: twice theirs at Bronze, 3.8 times at Gold, with less data per row.
3. Workday descriptions.
4. Freshness: nightly against 1 to 6 hours.
5. Enrichment: no company domain, industry or size, no skills, no job category, no normalized city or region.
6. Filters: no pay, hybrid, category, company-exclusion filters.
7. No reviews, bookmarks or video.
8. Repeat use: 7 runs per user against 104. Their users are scheduled integrations; ours look like trials.

## Where Jobs Feed wins or can say so truthfully

- No personal data (fantastic-jobs outputs hiring-manager name and email).
- Fields from fixed rules; the same posting always gives the same answer (most of fantastic-jobs' open issues are wrong derived values).
- Jobs are re-checked at delivery and closed ones are not charged.
- sinceLastRun (jobo.world has an FAQ on why two runs differ).
- No cap and no minimum per run; relevance ranking; maxPerCompany; live mode for a site not in the index.
- Half fantastic-jobs' price at the free and Bronze tiers.
- Published sources and robots policy.

## Where their users come from

- fantastic-jobs: own site (5,000+ subscribers claimed), about 110 pages per ATS and comparison articles, a LinkedIn-jobs Actor with 17,755 users that links across, third-party reviews, Apify affiliate links.
- jobo.world: first in Store search for "career site jobs" and "ats jobs api" (its title is exactly "Career Site Jobs API"), 25 tutorials on its own site (4 with Apify, 4 with n8n), four videos in the README.

## SEO (web search): applies, small and slow

- An Apify Actor page ranked for all 10 buyer phrases tried. Ours appeared once, through the Lever sibling; fantastic-jobs for 5 of 10.
- Head phrases ("job postings api", "job listings api") go to large vendors; per-ATS phrases go to the vendor's own documentation, tutorials, fantastic.jobs pages and Actors.
- Read with one search engine, not Google itself.

## GEO (AI assistants and agents): applies, the larger of the two

- Agents reach Actors through Apify's MCP search, which shows 5 results by default and matches name, description and README; ranking follows the quality score. So being in the first five of Store search is the whole game.
- Jobs Feed in the Store search API: 1st "oracle jobs"; 2nd "career site jobs api", "greenhouse jobs api", "ats jobs api"; 3rd "lever jobs api"; 4th "ashby jobs api"; 5th "workday jobs api" and "jobs api"; 9th "job postings api"; 21st "job postings"; outside 30 for "job listings", "company jobs", "hiring", "job search".
- AI search summaries cite Actor pages (often the markdown copy) and lift price and counts from the first lines, so numbers that disagree inside the README get quoted wrongly.

## Actions that fit our limits, by expected effect

1. Make the README agree with itself: one dated coverage table with all 11 platforms (was the 2026-10-10 build with six). Done on branch claude/jobs-feed-salary-filters.
2. Headings that start with the search phrase or ask the buyer's question. Four done on the same branch.
3. Make the promised pay filter real; add hybrid and company exclusion. Done on the same branch.
4. State the price by plan (the page header says "from $4.90", the description "$7"). README done on the branch; the Store description is a separate text.
5. Pages per ATS on our GitHub Pages site (both rivals do this at scale): about a day, effect low to medium and months away.
6. Not worth it: llms.txt (no measured effect), keyword stuffing, more single-ATS Actors, MCP registry entries, anything needing accounts or posting.

Already in place: dataset fields all carry descriptions, no input description over 500 characters, SEO title and description are set, quality score 88/100 (12-22).
