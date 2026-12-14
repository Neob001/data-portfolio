# Jobs Feed (ats-jobs-feed): Console figures by day

Read 2026-12-14 about 05:00 UTC from the Apify Console (Insights > Monetization, Actor filter = Jobs Feed, one read per discount tier) in the owner's signed-in Chrome, on the owner's word ("You can check it yourself in Chrome"). The Apify API does not give these numbers. The Console says the current month can still change (unpaid invoices, refunds). 12-14 is a part day.

- **Paid results** = dataset results of users on a paying plan (Bronze + Silver + Gold tiers; Platinum and Diamond had none). Free-plan users are the "No discount" tier and bring no revenue.
- **Revenue** is what the Console shows, after Apify's 20% share (Bronze at the $5 list price shows as $3.60 per 1,000; at $7 as $5.04 plus the run fee).
- How to read it again: `https://console.apify.com/actors/insights/monetization?actorId=<Jobs Feed id>&tiers=BRONZE&timePeriod=2026-12` (tiers: FREE, BRONZE, SILVER, GOLD, PLATINUM, DIAMOND), table row + charts "Daily results", "User statistics".

## December 2026 (to 12-14, part day)

| Day | Paid results | of which Silver | Revenue $ | Paying users | All results (free incl.) | Runs succeeded | Note |
|---|---|---|---|---|---|---|---|
| 12-01 | 301 | 0 | 1.08 | 8 | 1,492 | 90 |  |
| 12-02 | 603 | 0 | 2.17 | 8 | 3,986 | 88 |  |
| 12-03 | 389 | 0 | 1.40 | 8 | 4,524 | 100 |  |
| 12-04 | 395 | 0 | 1.42 | 6 | 3,704 | 83 |  |
| 12-05 | 64 | 0 | 0.23 | 3 | 615 | 48 |  |
| 12-06 | 327 | 0 | 1.18 | 4 | 1,259 | 43 |  |
| 12-07 | 431 | 95 | 1.51 | 9 | 3,845 | 86 |  |
| 12-08 | 246 | 0 | 0.89 | 7 | 3,229 | 77 | index halved (488k) |
| 12-09 | 1,105 | 0 | 3.98 | 8 | 2,317 | 68 | Himalayas live |
| 12-10 | 4,887 | 14 | 25.24 | 9 | 7,444 | 140 | price $7 from 03:45Z; one Bronze burst (85 runs) |
| 12-11 | 565 | 0 | 3.02 | 6 | 2,132 | 65 |  |
| 12-12 | 731 | 0 | 3.80 | 4 | 2,075 | 36 |  |
| 12-13 | 396 | 10 | 2.05 | 6 | 790 | 25 |  |
| 12-14 | 213 | 0 | 1.15 | 2 | 346 | 20 | part day |

Month to date: revenue $49.11, paid results 10,653 (Bronze 10,534, Silver 119), free-plan results 27,105; 20 paying users (17 Bronze, 3 Silver), 161 free users.

## November 2026

| Day | Paid results | of which Silver | Revenue $ | Paying users | All results (free incl.) |
|---|---|---|---|---|---|
| 11-01 | 185 | 0 | 0.35 | 3 | 518 |
| 11-02 | 70 | 0 | 0.15 | 4 | 1,772 |
| 11-03 | 2,499 | 2,201 | 4.94 | 6 | 3,775 |
| 11-04 | 880 | 0 | 1.92 | 4 | 1,713 |
| 11-05 | 504 | 0 | 1.09 | 8 | 2,279 |
| 11-06 | 777 | 400 | 2.64 | 5 | 1,920 |
| 11-07 | 792 | 0 | 2.85 | 5 | 1,178 |
| 11-08 | 292 | 0 | 1.05 | 4 | 424 |
| 11-09 | 201 | 131 | 0.67 | 6 | 1,070 |
| 11-10 | 15,372 | 14,814 | 49.41 | 6 | 16,458 |
| 11-11 | 772 | 0 | 2.78 | 5 | 1,670 |
| 11-12 | 737 | 0 | 2.65 | 6 | 1,419 |
| 11-13 | 433 | 0 | 1.56 | 4 | 1,254 |
| 11-14 | 284 | 0 | 1.02 | 4 | 1,109 |
| 11-15 | 121 | 0 | 0.44 | 4 | 568 |
| 11-16 | 270 | 78 | 0.94 | 9 | 530 |
| 11-17 | 326 | 0 | 1.17 | 9 | 1,031 |
| 11-18 | 239 | 0 | 0.86 | 5 | 997 |
| 11-19 | 435 | 0 | 1.57 | 5 | 1,502 |
| 11-20 | 217 | 0 | 0.78 | 5 | 2,341 |
| 11-21 | 313 | 0 | 1.13 | 5 | 1,837 |
| 11-22 | 900 | 0 | 3.24 | 5 | 1,701 |
| 11-23 | 223 | 84 | 0.77 | 8 | 804 |
| 11-24 | 372 | 5 | 1.34 | 9 | 1,791 |
| 11-25 | 404 | 0 | 1.45 | 6 | 2,012 |
| 11-26 | 266 | 0 | 0.96 | 6 | 1,840 |
| 11-27 | 2,921 | 2,472 | 9.53 | 8 | 3,796 |
| 11-28 | 2,085 | 0 | 7.51 | 7 | 3,396 |
| 11-29 | 217 | 0 | 0.78 | 5 | 432 |
| 11-30 | 291 | 89 | 1.01 | 12 | 1,453 |

Month: revenue $106.56 (Bronze $44.26, Silver $62.06, Gold $0.25), paid results 33,398 (Bronze 13,031, Silver 20,274, Gold 93); 42 paying users (37 Bronze, 4 Silver, 1 Gold), 217 free users. Price: $3 per 1,000 until 11-06, then $5.

## What it shows

- Silver-tier buying was 58% of November revenue ($62.06, 20,274 results, on 11-03, 11-10 and 11-27, one Silver user on each of those days). In December to 12-14 Silver is $0.43 (119 results). Who the users are is not visible.
- Bronze, the everyday base: 434 paid results a day in November; 12-01 to 12-07 345 a day; 12-11 to 12-13 (after the price rise) 561 a day. Paying users per day: 5.9 in November, 6.6 on 12-01 to 12-13.
- 12-10: 4,873 Bronze results in 85 runs ($25.17), at the new price. November had no such Bronze day.
