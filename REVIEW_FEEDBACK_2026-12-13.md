# Review feedback, 2026-12-13

Answers to the outside reviewer's eight questions. Numbers were read today (public Apify statistics, the Mac's Workday
file, local session logs) unless dated. "Cannot tell" marks what neither the repo nor the public API shows.
Nothing was built or changed for this.

## 1. Premises of the 12-03 brief that the data contradicted

1. **"High-demand pools can be entered at $5+ per 1,000."** Every pool that passes Tier C sells below the floor:
   Shopify products $0.90-2.49, web page to text $1.50 (Apify's own Actors), job-board scrapers $1 or less.
   The floor and "high demand" exclude each other.
2. **"Three targets."** One passed the screen. The test "category vs distribution" has a sample of one.
3. **"Each new Actor has 10+ real users on day 20."** The one target is a source inside an existing Actor, so there
   is nothing to count. Our own new Actors draw 0-2 users in their first weeks (technology 2 in 25 days, tenders 0
   in 10, bulk feed 1 in 40), so a real new Actor would have failed the gate anyway.
4. **"A job-board source can be read whole from the cloud."** Himalayas' keyless allowance is one pool shared by
   all callers (their docs, see 7): 33,820 jobs the first night, 18,797 last night, of 123,785 listed.
5. **"Submit the technology event on 12-10, mode live 12-25."** Apify counts its one-change-a-month limit from the
   day of submission. Earliest submission 12-26, effective 01-09: after the sprint.
6. **"The day-30 gates can be read."** Revenue is not in the API. Every revenue figure in the repo is an owner paste
   from the Console; the last one covers Nov 1-16.
7. **"The baseline holds still."** Inside the window the index halved (12-08) and the price rose 40% (12-10).
   Whatever revenue does, the sprint cannot attribute it to a category.
8. **"Jobs Feed is a stable 900,000-job base."** On the day of the brief its Workday half already rested on one
   file from 12-01, and the Mac had been refused since 12-02.
9. **"Distribution means Store search."** October's page data: 90% of visitors arrived with no referrer, Store
   search and Google 3% each. Rank work moved nothing. The brief's two candidate bottlenecks (category, Store
   distribution) may both be the wrong axis.

## 2. Jobs Feed users 165 -> 259: causes

30-day users at each reading: 98 (11-03), 156 (11-16), 164 (11-23), 249 (12-09), 259 (12-12), 253 (12-13).

| Cause | For | Against |
|---|---|---|
| Himalayas | nothing | live 12-09; 85 of the 95 new users came before it |
| Agent / MCP traffic | agent-readiness pass shipped 11-17..19; 90% of October page visitors had no referrer (tools, direct), Perplexity 2% | the week after it shows +8 users; no origin data at all |
| Listing changes | "900,000+ jobs" and two new platforms on the listing from 11-30; price notice from 11-26 | earlier listing and rank work moved nothing; Store search was 3% of referrers |
| Seasonality | none | the Actor is 12 weeks old, there is no earlier year; December should pull demand for hiring data down, not up |

My reading: it is mostly the same slope as before. +58 users in 13 days to 11-16, +85 in 16 days to 12-09: about
5 a day both times. The odd stretch is 11-16..11-23 (+8), when the index was half-size for five days and two sister
Actors showed "under maintenance". That hints that coverage drives sign-ups, but 11-24 and 11-25 were also
half-size inside a strong stretch, so it is a hint only.

Cannot tell: run origin (API, console, MCP, schedule) and who pays. In October 13 of 137 users paid. "Users" is
mostly free accounts and is not revenue.

## 3. Workday forecast

**The index does not get back above 800,000 with today's settings. It levels off near 725,000, from the build of
12-17.**

- Sites: 1,740 of about 4,600 are in the file today, +760 a day, so every site has been read once by the 12-17 run.
- Jobs lag sites. The reader stops a site after 90 seconds, and after refusals requests are 2 seconds apart, so
  large sites are cut short. Sites that had 200+ jobs on 12-01 are stored at 33-49% of that count; smaller sites
  at about 97%. Those 844 large sites held 66% of all Workday jobs.
- At that depth a full pass gives about 294,000 Workday jobs, about 268,000 after duplicates. The other platforms
  hold 459,000. 800,000 needs 341,000 from Workday.
- Assumption: refusals stay as on 12-09..12-13 (the Mac gets about half the requests a full weekly read needs),
  six runs a week, 7-day carry.

What would lift it (not built; each is code plus an owner OK): large sites first and read to full depth; a second
run a day, which only helps if refusals do not rise with it (unknown).

If refusals get worse: coverage now falls in proportion, not off a cliff (steady state is six times the daily
yield). The listing's "450,000+" stands on the non-Workday base of 459,000, a 2% margin; I would bring a lower
number for approval the day that base dips. Refusals are not worked around, and a carry longer than 7 days is the
owner's lever (cost: closed jobs sold as open).

## 4. Churn signs without the Console

Readable today:
- 7-day users: 113 (12-09), 96 (12-12), 83 (12-13). Down 27% in four days; the last window lies almost wholly
  after the halving and the price rise.
- 30-day users 259 -> 253: the first fall in any reading since launch.
- Runs: 39 in the last 28 hours against a 30-day average of 68 a day. It was a weekend, so this is weak.
- Failed runs unchanged at 1.4%: if users are leaving, it is not because runs break.
- A capped run now returns fewer rows: at the same spending cap, $7 buys 29% fewer rows than $5.

Cannot tell: whether any of the leavers paid. Losing free users costs nothing; losing two or three heavy payers
could be most of the revenue.

First checks once Console revenue is pasted:
1. Paying users and paid results per day, 12-01..12-13, cut at 12-08 16:00Z (halving) and 12-10 03:45Z (price).
   The two days between them are the only clean read of the halving alone.
2. The top five payers' share of November revenue, and whether each ran after 12-08 and after 12-10.
3. Paid results per run for paying users before and after 12-08. A half index means fewer matches per query, so
   revenue per run can fall with no churn at all.
4. Revenue per paid result after 12-10 and the count of run-fee events, to confirm P4 bills as designed.

## 5. Highest-value thing, and what to stop

**Do:** make the Jobs Feed index whole and keep it whole, starting with the 844 large Workday sites read to full
depth (a third of the 12-01 index). It is the only lever that moves the product behind 98% of revenue by tens of
percent, and the Store's leader sells exactly that (coverage, at $12 per 1,000). Before it, one two-minute owner
paste of Console revenue, so we know which way revenue actually moved.

**Stop:** the search for a second Store target; more work on Himalayas (19,000 rows, shrinking, see 7); the day-20
gate as written (read Jobs Feed paid results per day instead); treating the technology mode as a growth bet (the
standalone Actor has 2 users; keep the 12-26 submission, it is already approved and cheap).

## 6. The reviewer's view: off-Store licensing

Right: by the data the Store business is Jobs Feed (253 users against 2 or fewer for everything else).

Where it is wrong or unsupported:
1. Tier C did not sink the other Actors. Small pools and Store rank did. Tier C blocks the large pools.
2. Off-Store demand is assumed. The nearest test, the bulk feed (whole index in one run), has 1 user in 40 days.
   The visible headroom is on the Store: the jobs leader has six times our users at a higher price.
3. S-5 is not open to the owner as things stand: provider eligibility excludes a mainland-China address, and it
   needs a tax form, US bank details and answers to buyers within one business day.
4. Licensing raises the legal bar. AWS requires the right to distribute; Tier A sources cannot go in, so Himalayas
   is out, and the employer-board screens in the repo were done for query results, not for resale as a data set
   (as far as I know; not re-read today).
5. A self-serve API needs hosting outside the Apify free plan, a payment account in the owner's name, metering
   and a support channel. Each one meets a current rule.
6. Supply: a licence buyer expects a service level, and half the product hangs on one Mac that Workday refuses.

What the repo makes easy: the index is already a nightly, versioned, static artefact with build reports; the
shared core and the bulk feed are most of a delivery job.

What it makes hard: that artefact and this repo are public, so the thing to be licensed is a free download today,
and taking it private breaks the Actors' free hosting. There is no customer identity anywhere, revenue is not
machine-readable, and the zero-contact rule stands.

## 7. Himalayas free API key

**No. The key's terms do not allow our use.** Clause 113 of himalayas.app/terms states that it applies to the API
"including with an API key". Its condition (c) limits display to sites and apps the user operates and says:
"Do not pass them on to third parties", naming job boards, aggregators, job search engines and feeds. Jobs Feed
hands the rows to Apify customers as a feed. Condition (f) lets them suspend keys and accounts that break the
terms, and gives higher limits only against a link to the site where the jobs are shown; we have none.

Two things follow. The same clause already covers the keyless read we do now: that use rests on the owner's Tier A
decision of 12-03, not on permission. And a key would add an account in the owner's name that has accepted terms
we would be breaking, with a usage count attached. I recommend against it.

Their docs also explain the shrinking read: requests without a key share one public allowance with every other
caller. We cannot fix that on our side.

## 8. Cost so far

- Money: none beyond the Max subscription. No API credits. Apify own usage $0.03 this cycle, under $1 last cycle.
- Model usage 12-03..12-13 (local session logs): 478 model calls, 0.49M output tokens, 2.7M cache-write and 93M
  cache-read tokens. 420 of the calls are the one long sprint session; the rest are scheduled tasks.
- Plan meter today: 13% of the weekly all-model limit and 26% of the weekly Fable limit, for the week holding
  12-09..12-13 (162 calls). 12-03 and 12-04 (316 calls) fell in the week before; by proportion about 25% and 50%
  of that week's limits. That is an estimate: the meter keeps no history.
- By task: Himalayas (source, rollout, duplicate rule, go-live) is the largest, roughly half of all calls, for
  about 19,000 rows a night. Then the day-0 scan and rule text, then the Workday rolling read.
- The driver is context re-read in one very long session, not output.
