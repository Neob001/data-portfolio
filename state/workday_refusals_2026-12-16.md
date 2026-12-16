# Workday: why fewer sites are read per run, and what a refusal budget costs (2026-12-16)

Analysis only: no request was sent to Workday, nothing was built or merged. Rebuilt from the 12-01 full read (sizes), the read time of every stored site, the daily queue order and the run logs.

## Finding: the queue is stuck on sites that refuse

Share of tried sites (with open jobs on 12-01) that were stored, by Workday data centre:

| Data centre | 12-13 | 12-14 | 12-15 | 12-16 |
|---|---|---|---|---|
| wd1 | 44% of 617 | 53% of 621 | 50% of 483 | 41% of 438 |
| wd5 | 45% of 391 | 43% of 308 | 56% of 336 | 57% of 246 |
| wd3 | 11% of 274 | 10% of 396 | 12% of 560 | 5% of 640 |
| wd103 | 28% of 47 | 15% of 65 | 22% of 73 | 36% of 78 |
| others | 97% of 280 | 91% of 186 | 82% of 57 | 38% of 16 |

- Every run tries about 1,550 to 1,680 sites. Never-stored sites go first, so refused sites are first again the next day. wd3 sites were 17% of the tries on 12-13 and 44% on 12-16. That mix, more than a stricter Workday, explains 764 -> 390 sites. wd3 and wd1 were lower on 12-16 than the day before; one day does not show a trend.
- 1,259 sites have never been stored in this rolling read (711 on wd3).
- The log counts a refusal once per request after its quick repeats (robots.txt 2 tries, job lists up to 4). 1,044 logged refusals are therefore 2,088 to 4,176 refused answers.

## Model

Replays the queue code (10 sites in flight, gap, pauses, 90 s per site, 500 jobs per site) with one refusal chance per data centre for robots.txt and one for job pages. Check against the real runs: sites stored 4% to 21% too high, refusals -4% to +17%, and the branch trial 163 sites / 724 refusals / 51,124 jobs against the real 162 / 731 / 48,890. Plain main's jobs per run come out 0% to 10% too low. Treat every figure as +/- 15%. Two refusal levels: fitted on 12-15 + 12-16, and on 12-16 alone; ranges below are those two. Steady state, 7-day carry, 7 runs a week (since the 12-hour rule the Saturday 13:00 JST run starts before Workday's window). Jobs are in the Workday file; about 92% remain in the index after duplicates.

| Variant | Sites | Jobs | Refusals per run |
|---|---|---|---|
| main as is | 3,360-3,560 | 189,000-196,000 | 1,020-1,080 |
| branch as is (large sites first) | 1,480-1,630 | 310,000-320,000 | 610 |
| both changes, oldest first, large sites only | 3,090-3,200 | 324,000-336,000 | 880-930 |
| both changes, oldest first, all sites | 3,440-3,670 | 340,000-366,000 | 870-970 |
| same + a refused site goes to the back of the line | 3,710-3,750 | 370,000-381,000 | 780-810 |

Total requests per run are about the same in all (5,000 to 6,100).

## Refusal budget (run ends at N logged refusals)

| Budget | main as is | both changes, all sites | same + refused to the back |
|---|---|---|---|
| none | 3,360-3,560 / 189-196k | 3,440-3,670 / 340-366k | 3,710-3,750 / 370-381k |
| 700 | 2,610-2,710 / 145-150k | 3,100-3,290 / 308-331k | 3,420-3,550 / 350-367k |
| 600 | 2,520-2,660 / 136-143k | 2,750-2,950 / 269-295k | 3,270-3,410 / 338-352k |
| **500** | 2,340-2,470 / 123-128k | 2,370-2,470 / 231-245k | **3,110-3,280 / 322-341k** |
| 400 | 2,200-2,290 / 112-116k | 1,930-2,070 / 186-205k | 2,750-2,830 / 281-287k |
| 300 | 1,790-1,920 / 92-97k | 1,420-1,540 / 133-146k | 1,960-2,010 / 195-199k |

A cap per data centre (leave it for the day after 60 or 100 refusals) holds less than the 500 budget with refused sites at the back: 200-275k jobs.

## Corrections

- "about 2,300 to 2,500 sites" for main (told to the owner 12-16) was wrong: it took 390 sites a run as the level. Re-reads of sites that answer well follow once the never-stored ones have been tried.
- "shrinks from 12-18" is early: the model holds at about 245,000 jobs to 12-19 and drops on 12-21, when the 12-14 reads (with the branch trial's 48,890 jobs) expire.
- The branch as is would hold about 1,500 sites, not 2,700.

# Trial run of claude/workday-refusal-budget (2026-12-16, 13:09 to 13:28 UTC)

Branch commit 6d9d81d, on the Mac, Workday only, second run of the day, not published. Both versions in one run: about half of the hosts with the quick repeat after a refusal (`repeat`), the rest without. Order: oldest first inside each data centre, data centres mixed by their share of all sites. Budget: 500 refused answers for the run, both halves together. It was spent after 19 minutes (503 with the answers still on their way); nothing was sent after that.

| | With quick repeat | Without | Run |
|---|---|---|---|
| Sites tried | 56 | 40 | 96 |
| Sites stored | 45 | 21 | 66 |
| Jobs read | 5,397 | 1,079 | 6,476 |
| Refused answers | 416 | 87 | 503 |
| Logged refusals | 90 | 87 | 177 |
| Refused answers per stored site | 9.2 | 4.1 | 7.6 |
| Jobs per refused answer | 13.0 | 12.4 | 12.9 |

- **A quick repeat rarely helps.** In wd1, wd3 and wd5, first asks were answered 51% of the time (172 of 335), quick repeats 25% (79 of 318).
- The half with repeats happened to draw larger sites (120 against 51 jobs per stored site), so the jobs of the two halves are not comparable one to one.
- **Correction:** "a logged refusal is 2 to 4 refused answers" was too low. A request that succeeds on a repeat also leaves refused answers, and the log never shows them: here 416 answers for 90 logged refusals, 4.6 each. The budgets in the table above are in logged refusals; 500 logged refusals are about 2,000 to 2,500 refused answers.

## Steady state with the trial's rates, budget in refused answers

Same model, refusal chance per single answer as measured in the trial. The trial met more refusals than the run of the same morning (the model gives that run about 16,000 jobs, it read 25,678), so the levels may be a third too low; the comparison between versions is the safer part. Two values without repeat: rates as observed in that half, and the first-ask rates of the other half.

| Version | Budget (refused answers) | Refused answers per run | Sites | Jobs in the file |
|---|---|---|---|---|
| main as is | none | about 4,400 | 2,720 | 141,000 |
| new, with quick repeat | 500 | 500 | 460 | 43,000 |
| new, with quick repeat | 1,000 | 1,000 | 930 | 90,000 |
| new, with quick repeat | 2,000 | 2,000 | 1,940 | 192,000 |
| new, with quick repeat | none | 4,270 | 3,300 | 328,000 |
| **new, no quick repeat** | **500** | **500** | **1,130-1,380** | **68,000-106,000** |
| **new, no quick repeat** | **1,000** | **1,000** | **1,820-2,060** | **110,000-160,000** |
| new, no quick repeat | none | 1,250 | 2,030-2,280 | 119,000-178,000 |

Before the first real run after a merge, put `tried_seed_2026-12-16.json` (cache folder: 2,186 sites tried without result 12-13..12-16, rebuilt from the order and the logs) into `last_read.json` as `_tried`. Without it the 1,259 never-stored sites come first and use up the budget for days.
