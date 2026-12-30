# Jobs Feed price proposal for the window of 2027-01-26 (draft of 2026-12-30)

Owner 2026-12-30: prepare a proposal for the 01-26 window without the 1,000,000-jobs condition. Nothing here
is submitted. The earliest submission is 2027-01-26 (Apify allows one price change a month, counted from the
last submission on 2026-12-26). Before submitting: read the rivals' prices again, read the January Console
figures, and get the owner's approval of the final numbers and of the notice text.

## Proposal

| | Now | Proposed |
|---|---|---|
| job-result, Free plan | $7.00 per 1,000 | $7.00 (no change) |
| job-result, Bronze | $6.30 | $6.30 (no change) |
| job-result, Silver | $5.60 | **$4.00** |
| job-result, Gold and above | $4.90 | **$3.00** |
| run-with-results, Free plan | $0.01 per run | $0.01 (no change) |
| run-with-results, Bronze, Silver, Gold | $0.01 per run | **$0.0001** |
| company-result (from 2027-01-09) | $15 per 1,000 companies | no change |

A second form, if the owner wants to keep the run fee: the Silver and Gold prices only.

## Why these numbers

1. Bronze stays. Bronze users kept buying after the rise of 12-10 ($4.50 to $6.30): 6 to 8 paying users a day
   before and after, and Bronze brought $74.93 of December's $84.37 to 12-29. Nothing suggests a lower Bronze
   price would bring more than it costs.
2. Silver and Gold are where we lost. November: Silver bought 20,274 results for $62.06 (58% of the month),
   in three purchases: 11-03 at a Silver price of $2.40, 11-10 and 11-27 at $4.00 (price history in the
   Apify API). So this buyer bought twice at $4.00. Since the Silver price became $5.60 on 12-10:
   $3.57 in Silver and $5.87 in Gold to 12-29. One buyer is not proof that price was the reason; it is the
   only evidence there is.
3. Rivals at Silver / Gold per 1,000 (read 2026-12-30): fantastic-jobs $6.00 / $4.00 (1,670 users),
   jtpalms $4.00 / $3.50 (our scope, 168 users), jobo.world $2.20 / $1.30 (557 users). We are at
   $5.60 / $4.90 with the smallest index of the four. $4.00 / $3.00 puts us level with jtpalms and
   fantastic-jobs and above jobo.world, whose price we cannot match and should not chase.
4. Run fee. Ours is $0.01 on every plan; fantastic-jobs charges $0.0001 on paid plans and jobo.world
   $0.00005. The users who make the rivals' run counts start 20 to 100 small searches a day: with us that
   costs $6 to $30 a month in run fees alone. The fee stays on the free plan, where it discourages empty
   trial traffic and costs us nothing (free-plan use brings no revenue).

## What it costs and what it needs to pay back (Console figures, after Apify's share)

- Silver and Gold at December's volume: $9.44 a month becomes about $6.14, a loss of about $3.30 a month.
- Run fee on paid plans: brings at most about $5.50 a month now (23 Bronze runs a day, not all with results).
- So the certain cost is at most about $9 a month, about a tenth of December's revenue.
- Pay-back: one Silver purchase of 7,000 results at $4.00 brings $22.40. November's Silver volume (20,274
  results) at $4.00 would bring about $65 a month.

## What is not known

- Whether the Silver buyer left because of the price. They bought on 11-03, 11-10 and 11-27 and not since.
- Whether a price fall takes effect at once or after Apify's 14-day notice (the two rises each took 14 days).
- How many Bronze runs end without results (the run fee applies only to runs with results), so the $5.50
  is an upper bound.
- Rivals' prices on 01-26: they moved twice in 2026.

## Notice text (Apify emails it to the Actor's users; 250 characters at most; needs the owner's OK)

"Lower prices on Silver and Gold plans ($4.00 and $3.00 per 1,000 jobs) and a run fee of $0.0001 on paid
plans, so scheduled and high-volume use costs less. Free and Bronze job prices are unchanged." (197 characters)

## After approval

Submit in Console on or after 2027-01-26 (the wizard is described in LEARNINGS 2026-10-23); when effective,
update registry.json, the listing description, actor.json, the metadata test and the README pricing section
(plan prices, run-fee row, "The run fee is the same on every plan", the $0.29 and $70.01 examples), rebuild
Jobs Feed, and read Bronze / Silver / Gold results per day for the four weeks after.
