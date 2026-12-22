# AI agents as a sales channel: what they see of our Actors (2026-12-22)

Owner's question: could part of our usage come from AI agents, and how do we get agents to find, pick and call
our Actors? Sources: Apify's MCP documentation (docs.apify.com/mcp.md), the source of Apify's MCP server
(github.com/apify/apify-mcp-server, v0.25.2), Apify's blog, and reads of the public Store search with the same
parameters the MCP server sends. Raw read: `state/agent_search_2026-12-22.json`.

## How an agent reaches an Actor on Apify

1. `search-actors`: the agent sends 1-3 keywords (Apify tells it: platform name + data type, e.g. "Instagram posts").
   The server calls `GET /v2/store?search=...&_useNewStoreBackend=true` and returns **5 Actors by default, 10 at most**;
   there is no second page for a keyword search. Only free and pay-per-event Actors, limited permissions, identity-verified
   developer. Ours qualify (`isVerified: true`, runs under limited permissions, pay per event).
2. Per result the agent sees: title, description, price per event, total and monthly users, rating, categories and up to
   20 input field names. It is told to prefer Actors with higher usage and ratings, and gets Store-wide price figures
   (main per-result event: median $0.002-0.0025, 90th percentile $0.011-0.015) with the instruction not to recommend
   an Actor priced far above the 90th percentile.
3. `fetch-actor-details`: input schema, pricing, Apify's own summary of the README, and the output fields (our dataset
   schema, which already describes every field).
4. `call-actor` waits **30 seconds by default (45 at most)**, then returns the run status. Results are read with
   `get-dataset-items`: 20 rows by default, and a page over 256 KB is refused.
5. Input schema as the agent gets it: a field description over 500 characters is cut at the last full sentence;
   `prefill` values are shown as "Example values".

## Where an agent finds us today (first 10 results, read 2026-12-22 ~10:00Z)

| Agent's keywords | Jobs Feed position |
|---|---|
| oracle jobs | 1 |
| greenhouse, lever, ashby, workday (platform only) | 2 |
| ashby jobs, teamtailor jobs | 2 |
| personio jobs, workable jobs | 3 |
| lever jobs | 4 |
| greenhouse jobs | 5 (last one shown by default) |
| ats jobs | 6 (not shown by default) |
| workday jobs | 7 (not shown by default) |
| jobs, job postings, job listings, job search, jobs api, job board, career site jobs, company jobs, remote jobs, hiring | not in the first 10 |

No other factpipe Actor is in the first 10 for any of 34 agent-style searches (tech stack, tenders, companies hiring,
expired jobs, remote jobs included). Our per-platform Actors (greenhouse-jobs-api and the like) carry the exact phrase
in the title and still do not show: they have almost no users. For agents, as for the Store, usage decides.

## What the agent's view of Jobs Feed gets wrong or makes hard

1. **Speed.** A keyword search takes about 50 s; the agent's wait is 30 s (45 at most). The agent is told the run is
   still going and has to poll. Branch `claude/keyword-search-speed` cuts the index scan about 2.6x on the test machine
   (same rows; see LEARNINGS). To be measured in the cloud after merge.
2. **Seniority filter text is cut.** The description is 661 characters; the agent loses the last part, including
   "Jobs whose title has no level marker are excluded when this is set". An agent that sets `seniority` then silently
   loses most jobs.
3. **Row size.** With full descriptions a row is about 6.2 KB (median; 9.8 KB at the 90th percentile), so the default
   page of 20 rows is 124-196 KB: under the 256 KB limit, but 40 rows are not. Without `description_text` a row is
   1.4 KB. Nothing in the input text tells an agent that.
4. **Price as the agent sees it.** Jobs Feed: $0.007 per job + $0.01 per run. The four Actors next to it for
   "greenhouse": $0.002, $0.002, $0.003, $0.004. Below the "unusually expensive" line, but the most expensive of the
   five. Companies by Technology at $0.015 sits at that line. (Price is the owner's decision on 12-28.)

## Can we see how much of our usage is agents?

Not from here. Apify tags every run with its origin (API, WEB, SCHEDULER, MCP, APIFY_AI, ...), and the Actor can read it
at run time (`APIFY_META_ORIGIN`), but a publisher's API token lists only the publisher's own runs. One other publisher
who measured it reports MCP at 4.1% of about 170,000 runs (Apify blog, 2026). Whether Console Insights shows origin is
not verified: one look at the Jobs Feed Insights page would settle it (needs the owner's OK).

## Other places agents pick tools

ChatGPT, Claude, LangChain, CrewAI, n8n and Make reach Apify Actors only through Apify's own server or plugin; a
single Actor cannot be listed there. The official MCP registry takes servers, not Actors: an own listing would mean
running an own MCP endpoint (new product, not built). The README already has a "Use with AI agents (MCP)" section with
the direct URL `https://mcp.apify.com?tools=factpipe/ats-jobs-feed`.

## Proposal (nothing below is applied)

A. Merge `claude/keyword-search-speed`, build with the `beta` tag, compare beta and live on the same searches in the
   cloud, then make it live.
B. Input text, two fields (exact text in DECISIONS when approved):
   - `seniority` (499 characters, warning first): "Only jobs at these levels, read from the job title by fixed rules
     (no AI). Jobs whose title has no level marker ("Software Engineer") are excluded when this is set; leave empty for
     all jobs. Levels: intern (Intern, Working student, Trainee), entry (Junior, Graduate, Associate), mid (Mid-level,
     Engineer II), senior (Senior, Staff, Principal), lead (Lead, Team lead), manager (people managers, not
     Product/Project Manager), director (Director, Head of, VP), executive (CxO, SVP, President, Founder)."
   - `includeDescription`: "Fetch the full plain-text description (HTML stripped, contact details redacted, max 20,000
     characters) live from the company's ATS for every delivered job. Adds a few seconds per company and makes each row
     about 6 KB instead of 1.4 KB; set false for compact results. A 300-character snippet is always included."
C. One read of Jobs Feed Insights in the Console to see whether run origin is shown.
D. Take the agent's price view into the 12-28 price decision.

Not proposed: removing the prefilled example values (they also serve the first run of a human visitor; effect on agents
is reported by one blog author only), a status row for empty results (changes the output for existing users), an own
MCP server.

## Follow-up 2026-12-23 (owner: "yes, merge the branch, change the two texts, and read Insights")

A. Merged (ecc30ef), beta build 0.1.36. Cloud comparison, live 0.1.35 against beta, same index build, same inputs:

| Search (sample) | Rows identical | Run time live | Run time beta | Index scan live | Index scan beta |
|---|---|---|---|---|---|
| nurse, 5 rows | yes | 55 s | 11 s | 51.1 s | 7.6 s |
| python + kubernetes (all), 20 rows | yes | 45 s | 11 s | 42.5 s | 7.8 s |
| software engineer, 20 rows | yes | 47 s | 26 s | 43.6 s | 21.1 s |
| ai, 20 rows | yes | 47 s | 54 s | 44.0 s | 50.2 s |
| c++ in title, remote only, 20 rows | yes | 11 s | 10 s | 7.2 s | 5.7 s |
| form example input (engineer, remote only, 7 days, with descriptions), 4 pairs | yes, all 4 | 9, 10, 22, 10 s | 52, 10, 10, 32 s | 4.8-17.9 s | 4.8-28.5 s |

The example input reads 33 shards on both builds; its spread comes from the cloud container (the description stage,
which the change does not touch, swung from 2.7 to 20.6 s in the same runs). The live rebuild was refused by the
permission check: live is still 0.1.35.

B. Both texts are in `actors/ats-jobs-feed/INPUT_SCHEMA.json` on main (7ce57af) and in the beta build; live with the
next live build. Six other Actors carry the old texts (ats-jobs-scraper and the five made from it, remote-jobs-feed).

C. Insights read once (Monetization, Acquisition, Debugging; Payouts not opened). Run origin is not shown anywhere.
Acquisition, December to 12-22: 111 people viewed the Actor page, 27 the input page, 251 started the Actor. Referrers of
page viewers: none 74%, www.google.com 10%, apify.com 7%, accounts.google.com 5%, console.apify.com 4%,
mcp.apify.com 1%. More than half of the starters never opened the Actor page (API, integration or agent starts; the
page does not split them). Agent share stays unmeasured.

Live since 2026-12-23 (owner: "yes, rebuild the 12 job Actors"): Jobs Feed build 0.1.38 carries the speed-up and both
input texts; the 11 other job Actors were rebuilt from the same commit and each passed a small example run.
