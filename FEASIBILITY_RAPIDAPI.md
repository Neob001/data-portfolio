# Phase 0: can the jobs index be sold as a monthly API on RapidAPI? (2026-12-14)

Feasibility check only (owner direction 2026-12-14). Nothing was built, deployed, listed or changed; no account was
created, no page was signed in to, no terms were accepted. Every outside fact below was read on 2026-12-14 from a
public page unless marked otherwise. "Not confirmed" means I could not read it without a login or could not find it.

## Summary

| # | Question | Answer | In one line |
|---|---|---|---|
| 1 | RapidAPI terms, fee, payout | **owner decision** | Open to individuals, 25% fee, pays **only through PayPal**, about 5 to 9 weeks after the sale. Whether you can hold a PayPal account that receives payments is the one thing I cannot check for you. |
| 2 | May each source's rows be sold monthly | **owner decision** | No vendor text treats a monthly API differently from per-result sale. Workday and Pinpoint have explicit no-resale wording; Recruitee closes its public feed on 2027-02-10. |
| 3 | Serving within the free tier or $5 | **yes** (on the $5 plan; **no** on the free plan) | A database-backed edge function answers all three request types in a few milliseconds. The free plan fails on database size and daily write limits. |
| 4 | Private index | **yes** | 12 Actors, the nightly workflow, the Mac Workday job and 7 scheduled tasks read or write the public copy. Smallest fix: one secret header, entered by you in the Apify Console. |
| 5 | Effort | **yes** | 24 to 32 session hours to build, 1 to 2 hours a week after. About 28 to 40% of one week's all-model limit, but 55 to 80% of one week's Fable limit if done in a single week. |
| 6 | Accounts | **owner decision** | RapidAPI, PayPal, Cloudflare. PayPal identity checks can include photo ID and sometimes a selfie: your call whether the standing rule applies. |
| 7 | Reasons against | **yes** (support load is realistic) | Support volume is small. The weak points are demand and product strength, not operations. |

**Overall verdict: go with conditions.** No answer is a flat "no". The conditions are in section 7. The honest
expectation: the build is cheap and safe to try, and the 60-day gate (10 paying subscriptions or $300 a month) is
more likely to be missed than met.

---

## 1. RapidAPI today

### What the marketplace is

- The terms of service say "Last Updated: May 13, 2026" and name the operator as "Nokia of America Corporation,
  dba Rapid" (https://rapidapi.com/page/terms). The home page still calls it "Nokia API Hub".
- An undated notice on RapidAPI's own site says: "As of this month, Rapid is an independent company"
  (https://rapidapi.com/page/new-chapter). It adds that payouts "continue on their current schedule". Two web
  searches found no press report of this, and the terms have not been updated to match. **Treat ownership as
  changing right now.**
- It still takes new providers: the provider guides describe sign-up and listing with no waiting list, the Jobs
  category shows 786 APIs, and the top listings were updated within the last week. I did not open the sign-up form.

### Fee, payout, delay

| Item | What the document says | Source |
|---|---|---|
| Fee | "Rapid takes a flat 25% marketplace fee on all payments made through the API Hub." In force since 2025-11-15 (the earlier rate, 20% as I recall, is not on the page). | https://docs.rapidapi.com/docs/payouts-and-finance |
| Fee changes | "Rapid, at its sole discretion, may modify its transaction fee with no less than 7 days' advance notice." | https://rapidapi.com/page/terms |
| Payout method | "Rapid currently only pays out API providers via PayPal." PayPal's own fee comes off on top. | payouts-and-finance |
| Delay | Paid "in the first week of the second month following transaction". A sale on 1 January arrives in the first week of March. | terms; payouts-and-finance |
| Threshold | None stated in either document. | |
| Who may provide | "individuals and entities"; must be "over the age of 18". No company is required. | terms |
| Excluded places | "Belarus, Cuba, Crimea, Donetsk, Iran, North Korea, Russia, Syria". No other country limit is stated. | terms |
| Tax | "API Providers are solely responsible for determining, calculating, collecting, reporting, and remitting all applicable Taxes". No tax form is asked for in the documents read. | terms |
| Refunds | "NO REFUNDS WILL BE ISSUED." If Rapid does refund or loses a chargeback, it "will offset the amount paid to you". | terms; payouts-and-finance |

### Can you receive payouts?

RapidAPI's side is open: an individual can list and be paid. The requirement is a PayPal account linked by logging
in to PayPal from RapidAPI's "Personal Payouts" page. Apify pays you by bank transfer through Wise; RapidAPI
cannot. **PayPal is the likely blocker**, in the same way residency was for AWS Data Exchange (S-5). I did not
look up anything about your country or account. You need to check, for your own case:

1. Does PayPal in your country of residence offer an account type that can **receive** commercial payments (in some
   places personal accounts can only send, and receiving needs a business-type account)?
2. Can that account withdraw to a bank account you hold, and at what fee and exchange rate?
3. What identity check does PayPal ask for there (see section 6: this may touch the photo-ID rule)?
4. Does PayPal ask for tax information before releasing received funds?

If the answer to (1) or (2) is no, question 1 becomes "no" and everything else stops.

### Comparable job APIs on RapidAPI

Plans, quotas and scores are from each listing's public pricing page. "Topics" is the count on the listing's public
Discussions tab. RapidAPI shows no subscriber counts.

| API (provider) | Listed since | Paid plans per month | What a plan buys | Popularity / latency / service level | Topics |
|---|---|---|---|---|---|
| JSearch (OpenWeb Ninja), Google for Jobs | 2022-09 | $25 / $75 / $150 | 10k / 50k / 200k requests; overage $0.003 to $0.001 | 9.9 / 6,543 ms / 99% | 115 |
| **Active Jobs DB (Fantastic.jobs)**, career sites and ATS | 2024-03 | $45 / $95 / $175 | 5k / 20k / 50k jobs (hard limit, no overage) | 9.9 / 833 ms / 100% | 9 |
| Job Posting Feed API (Fantastic.jobs) | 2024-10 | $95 / $195 | 150 / 1,000 requests of 500 jobs | 9.6 / 2,710 ms / 100% | 0 |
| LinkedIn Job Search API (Fantastic.jobs) | 2024-11 | $45 / $95 / $175 | 10k / 20k / 50k jobs | 9.9 / 565 ms / 100% | 5 |
| Jobs API (individual provider), job boards | 2023-12 | $10 / $20 / $40 | 20k / 60k / 200k requests | 9.9 / 932 ms / 99% | 23 |
| Daily International Job Postings (Techmap) | 2022-02 | $29 / $99 / $299 | 3k / 10k / 30k requests of 10 jobs; overage $0.04 to $0.01 | 9.9 / 431 ms / 100% | 0 |
| **Remote Jobs** (small provider), remote jobs from ATS platforms | 2024-12 | $15 / $40 / $100 | up to 50k / 150k / 500k jobs | 9.7 / 1,694 ms / 99% | 0 |
| Jobs Search API (PR Labs), job boards | 2024-07 | $4.99 / $29 / $49 | 20k / 200k / 500k requests | 9.9 / 4,672 ms / 100% | 3 |
| faang.watch API, a few large career sites | 2025-01 | $30 / $80 / $500 | 300 / 1,000 / 10,000 requests | 9.4 / 455 ms / 100% | 1 |

What this shows:

- **Popularity does not separate winners from the rest.** Nearly every listing on the first page scores 9.4 to 9.9,
  including ones last updated two years ago. It is not evidence of revenue.
- **The only public sign of paying customers is custom plans.** The page data of JSearch holds 60 private plans
  (up to $300 a month) and Active Jobs DB 36 (paid ones $95 to $500). The small listings have none or one.
- **Price per 1,000 jobs.** Active Jobs DB: $9.00, $4.75, $3.50. Techmap: about $1. Remote Jobs: $0.30 to $0.20.
  Ours on Apify: $7.00 (Silver $5.60, Gold $4.90).
- **Your two figures.** "One founder": confirmed, the About page says the company is "founded and operated by" one
  named person and claims 5,000+ subscribers across all channels (https://fantastic.jobs/about; their claim).
  "$95-750": **not confirmed.** Their RapidAPI plans are $45 to $195. Their direct plans run from $45 (5,000 jobs)
  to $2,800 (2 million jobs) a month, then custom (https://fantastic.jobs/api).
- **Their product against ours.** They state hourly refresh, 300,000+ career sites on 60 platforms, full description
  text and a six-month backfill. We have a nightly refresh, about 23,000 boards on 10 platforms, 545,563 jobs and a
  300-character snippet (none for Workday).

---

## 2. Sources

No vendor document read today draws a line between selling rows per result and selling them by monthly plan. The
risk does not change in kind. Three things do change:

1. **You give an express warranty.** A RapidAPI provider "represents and warrants that ... it owns (or has full
   rights to) to market, promote, offer to sell, sell, grants access to, and distribute the APIs", and must
   indemnify Rapid against intellectual-property and legal claims (terms). Under Tier A we knowingly read some
   sources against their terms. For those sources that warranty would not be true.
2. **A named, reachable seller.** The listing is tied to a PayPal identity, and RapidAPI runs a public report form
   for trademark and IP complaints (https://docs.rapidapi.com/docs/intellectual-property-issues). A listing that
   names "Workday" or "Greenhouse" in its title is easier to find and to report than an Apify run.
3. **Bulk delivery.** A "feed of everything new" endpoint is closer to wholesale copying than a search. In the EU
   a court has held that copying and indexing a job-ad database can infringe the database right (CV-Online Latvia
   v Melons, C-762/19; summary read, not the judgment; not legal advice).

Rows marked * come from a research pass I delegated; I re-read the Recruitee page myself.

| Source | Jobs in index 12-13 | What the vendor's text says | Verdict |
|---|---|---|---|
| Greenhouse | 143,533 | Job Board API docs are written for the employer's own careers page; no terms bind a visitor. The job-seeker agreement that bans resale covers only their candidate portal. (https://developers.greenhouse.io/job-board.html) * | **include** |
| Lever | 45,186 | "These jobs may be scraped by third parties." (https://github.com/lever/postings-api) * | **include** |
| Ashby | 52,686 | Docs: for a self-hosted careers page. Terms are a customer agreement only. * | **include** |
| Workable | 50,344 | The endpoint we read is not documented. Terms are a customer agreement only. robots.txt signals "search=yes". * | **include** |
| Teamtailor | 40,897 | Help article: "all of the data is publicly available"; the feed is for sharing "elsewhere". Terms bind customers. * | **include** |
| JazzHR | 89,065 | Customer agreement only; no clause on reading career pages. * | **include** |
| Personio | 19,652 | Docs describe the XML feed for job sites. The terms page refused the read today (HTTP 429); the 10-14 screen found a customer agreement only. | **include**, terms to be re-read in a browser before listing |
| Recruitee | 12,690 | "Deadline for introducing the token to calls is **10 February 2027**"; after it, calls without a token get 401. Tokens are issued per customer account. (https://docs.recruitee.com/reference/authentication-1) | **include until 2027-02-10, then it is gone everywhere**, Apify included (a token is a login: Tier C). The page says the XML offer feed is not covered by the token; that would be a new source screen. |
| Workday | 86,068 (target 450,000) | Site terms claim to bind visitors and forbid scraping and to "Sell, resell or commercially use our Sites"; the career-site hosts are not named. (https://www.workday.com/en-us/legal/site-terms.html) * Workday also refuses most of our requests since 12-02. | **owner decision.** Same risk you accepted as Tier A (J3), but this is the vendor most likely to object and the source the coverage plan depends on. |
| Pinpoint | 5,442 | Acceptable-use policy claims to bind any user of any Pinpoint site and gives no right to "reproduce, copy, or resell any Content". * This is new: the 11-16 screen found no such clause. | **owner decision.** I would leave it out of the subscription product (1% of rows). |
| Himalayas | 50,601 (separate section) | Excluded by you. It sits in its own part of the index, so leaving it out costs nothing. | **exclude** |

**Tier C check of the served fields.** Index rows carry: job_id, title, company_name, company_board, ats, department,
team, employment_type, workplace_type, locations, country_codes, remote, salary fields, posted_at, updated_at,
job_url, description_snippet, duplicate_sources, kw (search words, not served), and two optional hints. No field
names a person. In all 545,563 snippets I found no e-mail-shaped string; 4,670 carry a redaction marker. A rough
pattern for phone numbers matched 852 snippets; I did not check them one by one (most such matches are salary
ranges or reference numbers). The redaction is best-effort, as the README says.

Note on the research pass: it read Pinpoint's policy page once before noticing that robots.txt disallows that page
for crawlers. It was not read again.

---

## 3. Serving

### What one request costs with today's index

The index is 91 brotli files, 80.8 MB compressed, 701 MB as text. A keyword search with no other filter must read
all of it. Measured on this Mac: **2.5 seconds of CPU** (0.7 s to decompress, 1.8 s to parse). An edge function is
slower than this Mac, so expect 5 to 10 seconds. By-company needs one file of up to 35 MB.

| Cloudflare limit | Free plan | Workers Paid, $5 a month | Source |
|---|---|---|---|
| CPU per request | 10 ms | 30 s default, up to 5 min | https://developers.cloudflare.com/workers/platform/limits/ |
| Requests | 100,000 a day | 10 million a month included, then $0.30 per million | limits; https://developers.cloudflare.com/workers/platform/pricing/ |
| CPU included | (the 10 ms cap) | 30 million ms a month, then $0.02 per million ms | pricing |
| Memory | 128 MB | 128 MB | limits |
| Subrequests per request | 50 | 10,000 | limits |
| D1 database size | 500 MB | 10 GB (5 GB of storage included) | https://developers.cloudflare.com/d1/platform/limits/ |
| D1 rows written | 100,000 a day | 50 million a month included, then $1 per million | https://developers.cloudflare.com/d1/platform/pricing/ |
| D1 rows read | 5 million a day | 25 billion a month included | D1 pricing |
| R2 storage | 10 GB, 1 million writes and 10 million reads a month free, no egress charge, on either plan | | https://developers.cloudflare.com/r2/pricing/ |

**Free plan: no.** Today's files cannot be searched in 10 ms. A database on the free plan fails twice: the test
database I built from the real index is 523 MB against a 500 MB limit, and the nightly changes would pass 100,000
written rows on many days.

**$5 plan: yes.** Other edge hosts were not examined in depth: none I know of offers a built-in full-text database
at this price.

### Format the endpoints need

A SQLite database in Cloudflare D1 with a full-text index (D1 documents support for the "FTS5 module ... for
full-text search", https://developers.cloudflare.com/d1/sql-api/sql-statements/). One row per job, an index on
company and on date, full-text on title and keywords. Measured locally on the real index (SQLite 3.50, this Mac):

| Request | Time | Rows returned |
|---|---|---|
| Search "kubernetes", newest 100 | 1.5 ms | 100 |
| Search a very common word ("manager", 84,548 matches), newest 100, rows stored newest-first | 0.4 ms | 100 |
| Search title phrase + remote + country + last 7 days | 8.7 ms | 100 |
| Feed: jobs since a date, page of 500 | 0.3 ms | 500 |
| By company, largest board (4,498 jobs), page of 500 | 1.0 ms | 500 |

Building the whole database from the index took 10 seconds locally. Database time does not count as the function's
CPU time; the function only checks the secret, runs one or two queries and writes JSON.

**Nightly build.** The build step (about 116 of 200 minutes) stays as it is. A new step after publishing compares
tonight's rows with last night's and sends only the changes to D1. That needs a list of row fingerprints kept in the
existing state cache. My estimate is 10,000 to 40,000 changed rows a night (6,527 jobs carry a posting date in the
last two days), far below the included 50 million written rows a month. A full reload every night would not fit: it
would cost roughly $10 to $40 a month in written rows. **Not measured:** how long D1 takes to apply a change file;
this needs one test in Phase 2. The job has about 118 minutes spare before its 350-minute limit.

**What the product cannot do in this form:** return full descriptions. The index holds a 300-character snippet for
450,797 jobs and nothing for Workday. Every comparable listing in section 1 returns full text. Storing full text
means a build change, 2.5 to 5 GB of database (at or past the included 5 GB) and more copyright exposure.

### Worst-case monthly cost against the $5 cap

Assumptions: each request is one function call of about 5 ms CPU (not measured on Cloudflare) and reads under 1,000
rows; a subscriber on the largest plan uses a full quota of 25,000 requests (the leader's largest public quota).

| Subscribers, all at full quota | Requests a month | Cost |
|---|---|---|
| 10 | 250,000 | **$5.00** |
| 100 | 2.5 million | **$5.00** |
| 1,000 | 25 million | **about $11.40** ($5 + $4.50 requests + $1.90 CPU) |
| 1,000 at typical use (a fifth of quota) | 5 million | **$5.00** |

- The $5 plan fee **is** the cap. Any sales tax Cloudflare adds for your billing address, or any overage, breaks it.
- The cap holds while sold quotas add up to less than about 6 million requests a month. RapidAPI enforces plan
  quotas and rate limits at its own gateway, so we choose that ceiling when we set the plans.
- Actor runs fetching the index through the function add about 200,000 requests a month; storage and reads stay
  inside R2's free allowance.
- Cloudflare's spending limit can block usage charges, but it "is not an exact maximum bill" and "excludes the
  monthly subscription fee" (https://developers.cloudflare.com/workers/platform/spend-management/).

### Rejecting direct calls

RapidAPI's gateway "adds an `X-RapidAPI-Proxy-Secret` header to every request", unique per API
(https://docs.rapidapi.com/docs/hub-listing-gateway-tab). The function compares that header with a secret stored in
Cloudflare and answers 403 to anything else, before touching the database. RapidAPI also publishes its gateway IP
addresses for an allow list; the header check is enough. Not confirmed: how RapidAPI counts a per-job quota like
the leader's "Jobs" object. If that needs something we cannot do, the fallback is request quotas with a fixed
maximum of rows per request.

---

## 4. Private index

### Can a competitor copy the index today?

Yes, completely and for free. `manifest.json` on the public `jobs-index` release lists every file; 81 MB (137 MB
with Himalayas) downloads without any key, every night. That is the same data Jobs Bulk Feed sells. The Workday
file on the public `workday-data` branch (145,220 jobs on 12-13) is open the same way.

Going private protects the built files, **not the recipe**: the code and `boards.json` (the list of 22,895 company
boards) stay public, so anyone can run the same build on their own free runner. Only the Workday part is hard to
repeat, because it needs a home connection.

### Readers and writers, and the smallest fix

| Reader or writer | What breaks | Smallest fix | Who enters a secret |
|---|---|---|---|
| 12 Actors with `src/core/feed.js` (ats-jobs-feed, jobs-bulk-feed, companies-by-technology, companies-hiring, expired-jobs-checker, remote-jobs-feed, ats-jobs-scraper, company-jobs-scraper, and the Greenhouse, Lever, Ashby, Workday ones) | Every search-mode run fails or falls back to ten built-in boards | The edge function passes index files through from private storage to callers that send a read key. Actors already read `JOBS_INDEX_URL`; add one header from a secret environment variable (a few lines in the shared reader, synced to all 12, one rebuild each). | You, in the Apify Console (Actor > Source > Environment variables, marked secret), once per Actor. Never in chat. |
| Nightly workflow `jobs-index.yml` (publishes the release) | Nothing breaks; it would keep publishing publicly | Replace the publish step with an upload to the private bucket, then the database change step. | You: one Cloudflare API token and the account id as GitHub Actions secrets. |
| Mac Workday job (`workday_local.sh`, pushes to branch `workday-data`) and the workflow step that fetches it | The raw Workday file stays public | Upload the file to the private bucket instead; the workflow downloads it from there. | You: an upload token in a file on the Mac. |
| Scheduled tasks that read the release (sprint reviews 12-23 and 01-02, and five older one-off launch or check tasks) | The two reviews cannot read index size | Keep `build_report.json` (counts only) public on the release. No secret needed. | nobody |
| `routines/launch_companies_by_technology.md`, registry notes, README text | Stale wording | Text edits. | nobody |
| `government-tenders-api` (reads `tenders-index`) | Nothing: separate release, stays public | none | nobody |

Order matters: new Actor builds first, each checked with a sample run, and only then are the public files removed.
Old public copies go stale within days.

**Apify side.** Run cost and behaviour do not change (the same files, from a different host). Twelve rebuilds and
twelve sample runs fit the $5 credit guard if spread over the cycle; the cycle resets on the 10th. If the function
or the bucket is down, every Actor is down with it: today they depend on GitHub only, afterwards on Cloudflare.

**What stays public:** all code, the board directory, build reports with counts, the tenders index.

---

## 5. Effort

| Part | Session hours |
|---|---|
| Edge function: three endpoints, input checks, secret check, tests against a local database | 6 to 8 |
| Database: schema, nightly change file, upload step, failure handling, tests | 6 to 8 |
| Private index: bucket upload, pass-through for Actors, reader change synced to 12 Actors, rebuilds and sample runs, Workday file move, review-task text | 5 to 7 |
| RapidAPI listing material: API definition file, docs text, four plans with what each undercuts, terms-of-use text (for your approval) | 3 to 4 |
| End-to-end test through RapidAPI's gateway (you click, I read results) | 2 |
| Unattended checks: row count against the manifest each night, a failing workflow as the alarm, weekly-report lines | 2 to 3 |
| **Total** | **24 to 32** |

**Upkeep:** 1 to 2 session hours a week (a failed load, drafts of replies, the report). Your time: 30 to 60
minutes a week including approving replies.

**Max usage.** Basis: 162 model calls took 13% of the weekly all-model limit and 26% of the weekly Fable limit
(12-09 to 12-13). Phase 2 is larger than the Himalayas work (about 240 calls): I estimate 350 to 500 calls.

- All-model meter: **28 to 40% of one week.** Under your line.
- Fable meter: **55 to 80% of one week** if it all lands in one week on Fable. **Over your line.**
- It stays under the line on both meters if the work is split over two or more weeks in short, fresh sessions (the
  cost driver is re-reading a long session, not output), which the 12-15 to 01-15 window allows.

For reference, the meter stood at 9% all-model and 17% Fable after this session, shared with two other sessions
since the weekly reset.

---

## 6. Accounts you would create yourself

I create no account and type no credential. Secrets go from the screen where they are shown straight into the place
named below, never into chat.

**A. PayPal (do this first: it decides question 1)**
1. Confirm on PayPal's site for your country that an account there can receive commercial payments and withdraw to
   your bank.
2. Open or upgrade the account. Asks for: legal name, address, date of birth, a bank account or card, and identity
   verification.
3. **Flag:** PayPal's identity verification commonly asks for a photo of a government ID and in some places a
   selfie or liveness check. CLAUDE.md has a standing REJECT for *sources* that need photo-ID plus selfie. Whether
   that rule also covers a payout account is your decision.
4. Cost: free to open. Fees for receiving a payout, converting currency and withdrawing: not confirmed, read them
   on PayPal's fee page for your country.

**B. RapidAPI provider account**
1. Sign up at rapidapi.com with an e-mail address (or Google, GitHub or Facebook sign-in); enter the six-digit code
   sent by e-mail. Free. No card and no identity document are mentioned in the guides.
2. Avatar > Personal Payouts > Link PayPal: log in to PayPal there.
3. My APIs > add an API project; upload the definition file I prepare; set the base URL of the edge function.
4. Hub Listing > Gateway > Firewall Settings: copy the `X-RapidAPI-Proxy-Secret` value and paste it into the
   Cloudflare function's secrets (step C4).
5. Hub Listing > Monetize: enter the plans you approved. General tab: paste the approved text, tick the terms box,
   switch visibility to public. Ticking that box accepts RapidAPI's provider terms, including the warranty in
   section 2.

**C. Cloudflare (hosting)**
1. Sign up with an e-mail address and password; confirm by e-mail. No identity document.
2. Add a payment method and buy Workers Paid: **$5.00 a month before tax.** Add the R2 subscription: $0 within the
   free allowance, but it needs the payment method.
3. Billing > Spend Management: set a Workers spending limit and an e-mail alert.
4. Create one API token limited to Workers, D1 and R2 on this account. Paste it and the account id into GitHub
   (repository Settings > Secrets and variables > Actions). Paste the RapidAPI secret from B4 and a random index
   read key into the function's secrets.
5. No domain is needed.

**D. Existing accounts**
- Apify Console: add the index read key as a secret environment variable on each of the 12 Actors.
- The Mac: one file holding an upload token for the Workday job.

---

## 7. What would make me advise against this

### Support, first

- **Duty.** "Each API Provider (not Rapid) is responsible for all support and all claims relating thereto" (terms).
- **Channels.** Three, all inside RapidAPI: direct messages (from the listing's Contact button and replies to
  announcements), the public Discussions tab, and announcements you send. A direct message also triggers an e-mail
  to you (https://docs.rapidapi.com/docs/my-apis-inbox). RapidAPI does not give you subscribers' e-mail addresses.
- **Deadlines and scores.** I found no reply deadline and no response-rate score in the terms, the provider guides
  or the listing data. The listing shows three numbers: popularity, average latency and service level (the share
  of calls that did not fail). Slow replies do not lower them; failed calls do.
- **Refunds and disputes.** Rapid's terms say no refunds. Overage forgiveness is your choice ("We do not refund any
  overage without your explicit permission"). A chargeback is investigated by Rapid and, if lost, deducted from
  your payout. Plans with hard limits and no overage remove most of these cases.

**Volume estimate.**

| Evidence | Count |
|---|---|
| JSearch, the largest jobs API on the hub: public topics | 115 in 51 months, about 12 in 2026 |
| Active Jobs DB (provider claims 5,000+ subscribers across channels) | 9 in 33 months |
| Jobs API, 3 years listed | 23, none since June 2025 |
| Six other listings | 0 to 5 each |

Direct messages are private, so I cannot count them; I assume three to five times the public topics.

- **At 10 subscribers:** 1 to 3 messages a month, mostly questions before buying from free-plan users.
- **At 50 subscribers:** 1 to 3 a week.
- Each is a draft from me and about five minutes of yours.

**"Drafted by Claude, sent after your approval, about one hour of your time a week in total" is realistic on
volume.** It is not realistic on speed in one case: an outage. When the index halved on 12-04 and 12-08, a monthly
subscriber would have written the same day, and an answer that waits for the next session and then for your
approval takes days. With no refund on offer, that subscriber cancels or disputes the charge. The listing text has
to say plainly: nightly data, no uptime promise, replies within a few days.

### The reasons, most serious first

1. **Demand is unproven and the evidence points the wrong way.** Jobs Bulk Feed, the closest thing we sell to a
   feed product, has 1 user after 40 days. November's Silver-tier buying ($62.06, 58% of the month) has not
   returned: $0.43 to 12-14. About 42 payers a month spend around $1 each. RapidAPI's numbers add nothing:
   popularity is 9.4 or more for almost everyone.
2. **We would be the weaker product at every point except price, and price is already taken.** The leader offers
   hourly data, about ten times the jobs, six times the platforms and full text, from $45. A small provider sells
   50,000 ATS jobs for $15. Ours: nightly, 545,563 jobs, snippet only. The only open position is "cheap and honest
   about it", and cheap plans need many subscribers to reach $300.
3. **The gate is more likely missed than met.** Ten paying subscriptions in 60 days on a new listing, in a category
   of 786, with no audience outside Apify and no way to market to Apify users there. My estimate is under one in
   four. At the gate's $300 a month you would receive $225 after the 25% fee, less PayPal's cut.
4. **The express warranty.** Section 2, point 1. With Workday and Pinpoint in the product you would be warranting
   distribution rights we know we lack. Per-run Actors carry the same underlying risk, but not as a signed
   statement to a US marketplace under a real-name payout account.
5. **The platform is unsettled.** The fee was reset to 25% thirteen months ago and can change on seven days'
   notice. Ownership is changing this month by the site's own notice. Payout is PayPal only, five to nine weeks
   after the sale.
6. **Supply is fragile for a monthly promise.** The index is built by a free GitHub runner with no service level,
   and the Workday part needs your Mac switched on and is refused about half the time. Four incidents in five
   weeks (11-16, 11-28/29, 12-04, 12-08). Unattended operation holds only if a bad night keeps yesterday's data
   live instead of publishing a half index. That rule exists for the Workday file, not yet for the whole index.
7. **Moving the index touches the product that earns 98% of revenue.** After the move every Actor depends on
   Cloudflare being up and on twelve secrets being entered correctly. A mistake there costs real money on Apify to
   chase a channel with none yet.
8. **The $5 cap has no room.** The plan fee equals it. Tax breaks it on day one in many places.
9. **Recruitee leaves on 2027-02-10**, four weeks after the planned launch, whatever we do.
10. **2027-01-15 is reachable only if PayPal is settled by about 12-28.** The build is 24 to 32 hours and competes
    with the Phase 1 coverage work for the same weekly limit, over the holidays.

### Verdict: go with conditions

The cost of trying is small ($5 a month, about a third of one week's limit, one risky migration), the stop rule is
clear, and the private index and the serving layer are needed for any later direct plan. I would not go without
these:

1. **PayPal first.** You confirm you can receive and withdraw before any build starts. If not: stop, answer 1 is no.
2. **Cap wording.** You accept "$5.00 plus any tax", and that I report before sold quotas pass 6 million requests.
3. **Sources.** You decide Workday in or out and Pinpoint in or out, knowing the warranty. My advice: Workday in
   (it is the product), Pinpoint out.
4. **Descriptions.** You accept a snippet-and-link product at a low price, or you approve stored full text as a
   separate decision with its storage and copyright cost. My advice: launch without.
5. **Migration as its own step.** Private index first, proven on Apify for a week, before any listing goes public.
6. **Listing honesty.** Nightly refresh, no uptime promise, replies within a few days, hard limits, no overage.
7. **Usage.** Phase 2 runs in short sessions across at least two weeks, so neither weekly meter passes half.
8. **You accept that the 60-day gate will more likely fail,** and that failing it means maintenance mode as you
   wrote.

### One word per question

| 1 RapidAPI | 2 Sources | 3 Serving | 4 Private index | 5 Effort | 6 Accounts | 7 Advice against |
|---|---|---|---|---|---|---|
| owner decision | owner decision | yes | yes | yes | owner decision | yes (go with conditions) |

---

## How this was checked

- RapidAPI: provider guides as markdown from docs.rapidapi.com (payouts-and-finance, monetizing, monetize tab,
  gateway tab, community tab, inbox, account creation, request headers, IP issues), the terms page, the notice
  page; listing, pricing and discussion pages of nine job APIs, read as served to a signed-out visitor.
- Cloudflare: limits and pricing pages for Workers, D1, R2 and KV, and the spending-limit page.
- Sources: one delegated research pass over the ten vendors' docs, terms and robots.txt (at most one sample request
  per endpoint); Recruitee's notice re-read by me. Not read: Personio's terms (HTTP 429), Workday's customer
  agreement, Pinpoint's customer agreement.
- Local measurement: the published index of 2026-12-13 (545,563 jobs) downloaded to a scratch folder, scanned with
  Node 22, loaded into SQLite with a full-text index, timed. Nothing was deployed.
- Not done: any test through RapidAPI or Cloudflare, any look at PayPal for a specific country, any change to code,
  prices, listings or DECISIONS.md.
