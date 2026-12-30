# Jobs Feed (ats-jobs-feed): Console figures by day, read 2026-12-30

Read 2026-12-30 about 04:00 UTC from the Apify Console (Insights > Monetization, Actor filter = Jobs Feed, one read each for Bronze, Silver, Gold and Free) in the owner's signed-in Chrome, on the owner's OK in the session of 2026-12-30 ("Yes, read it"), after the owner asked why 12-29 earned so little. Only that page was used; the tab was closed. 12-30 is a part day (four hours).

- Revenue is after Apify's 20% share. Days to 12-27 read the same as on 12-28 (see console_jobs_feed_2026-12-28.md); only the days from 12-20 are repeated here.
- "Runs" = succeeded runs of that tier on the day. No failed, aborted or timed-out run of a paying tier on any day from 12-16.
- Revenue per result is not constant (about $0.0053 to $0.0066): the page does not show how many runs had results, and that number cannot be worked out from the revenue.

## Paying tiers, 12-20 to 12-30

| Day | Bronze results | Bronze revenue $ | Bronze runs | Results per run | Bronze paying users | Silver results / $ | Gold results / $ | Revenue $ all tiers |
|---|---|---|---|---|---|---|---|---|
| 12-20 Sun | 239 | 1.34 | 18 | 13.3 | 5 | 0 | 0 | 1.34 |
| 12-21 Mon | 273 | 1.53 | 31 | 8.8 | 7 | 104 / 0.48 | 0 | 2.01 |
| 12-22 Tue | 104 | 0.63 | 26 | 4.0 | 6 | 0 | 180 / 0.78 | 1.41 |
| 12-23 Wed | 225 | 1.27 | 25 | 9.0 | 6 | 0 | 36 / 0.16 | 1.43 |
| 12-24 Thu | 372 | 2.03 | 25 | 14.9 | 7 | 0 | 654 / 2.60 | 4.63 |
| 12-25 Fri | 53 | 0.35 | 20 | 2.6 | 5 | 0 | 590 / 2.33 | 2.68 |
| 12-26 Sat | 112 | 0.64 | 16 | 7.0 | 4 | 0 | 0 | 0.64 |
| 12-27 Sun | 581 | 3.14 | 37 | 15.7 | 7 | 0 | 0 | 3.14 |
| 12-28 Mon | 139 | 0.77 | 23 | 6.0 | 8 | 165 / 0.76 | 0 | 1.53 |
| 12-29 Tue | 65 | 0.37 | 23 | 2.8 | 8 | 0 | 0 | 0.37 |
| 12-30 Wed (part) | 0 | 0.00 | 1 | 0.0 | 1 | 0 | 0 | 0.00 |

Month to 12-29: revenue $84.37 (Bronze $74.93, Silver $3.57, Gold $5.87).

## What 12-29 shows

- Paying users did not leave: 8 Bronze users ran the Actor on 12-28 and on 12-29, the highest count since 12-14. They made 23 runs each day, about the usual number.
- The runs brought back little: 2.8 results per run on 12-29 and 6.0 on 12-28, against 9.6 on average over 12-21 to 12-27. Days this small happened before with the same users (12-05: 64 results, 12-25: 53).
- No Silver or Gold buyer on 12-29. Silver bought 165 results on 12-28; the Gold user of 12-22 to 12-25 has not come back.
- No paying run failed or timed out.

## Free tier (no revenue; includes our own sample runs)

| Day | Results | Succeeded runs | Timed out | Users |
|---|---|---|---|---|
| 12-24 | 527 | 38 | 0 | 30 |
| 12-25 | 510 | 31 | 0 | 16 |
| 12-26 | 2,242 | 32 | 0 | 14 |
| 12-27 | 1,113 | 45 | 0 | 10 |
| 12-28 | 15,264 | 78 | 4 | 26 |
| 12-29 | 1,624 | 57 | 0 | 32 |
| 12-30 (part) | 247 | 9 | 0 | 8 |

12-28: our own account is on the free plan, so the measurement runs of that day (about 40 sample runs, among them the four deliberate short-timeout runs) are in these figures.

## Checks made the same day (nothing found broken)

- Public run statistics of the Actor: 1,981 succeeded, 3 failed, 4 timed out, 3 aborted in 30 days, unchanged since 12-28; runs kept arriving (last one minutes before the read).
- Two live sample runs on build 0.1.42 against the 12-29 index: 100 and 40 rows delivered and charged.
- Code before the two changes of 12-28 (commit f858739) against today's code, same index copy, without descriptions, 12 inputs (new-since-last-run with complete and incomplete state, first run, posted within 1 and 2 days, platform filter, newest, charge limits): identical rows, order and saved state in 11; the twelfth is the intended case of a charge limit that allows no row (1 row before, 0 now).
- No job in the 12-28 or 12-29 index is dated after its build day, so the new-since-last-run date mark is not pushed ahead.
- Jobs by posted date in the 12-29 index: 12-21 Mon 14,936; 12-22 19,224; 12-23 18,286; 12-24 9,123; 12-25 2,785; 12-26 2,981; 12-27 1,391; 12-28 Mon 11,853; 12-29 3,118 (to 11:27 UTC). The index is published about 13:20 UTC, so a run sees the postings of the day before; runs of 12-28 and of the morning of 12-29 mostly saw the Christmas days and the weekend.
- Of 13,085 jobs new in the 12-29 index on sites already known, 11,601 are dated 12-28 or 12-29; 928 carry an older date and 556 no date (JazzHR, Pinpoint), which a new-since-last-run or posted-within filter does not deliver.
