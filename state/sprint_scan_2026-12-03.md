# Sprint rescan + source screens, 2026-12-03 (day 0)

Zero-token scan of the public Apify Store API (top 3,000 Actors by popularity, 70 keyword pools, per-Actor 30-day run
stats for the 500 most-used Actors and every pool's top 12). "Real users" = users in 30 days minus Apify's auto-test user.
Screens read robots.txt and public API/terms pages only. Rule 3 as proposed 2026-12-03 (Tier A / Tier C, R1 default).

## (a) YouTube transcripts: does NOT pass the screen
| Actor | users 30d | share | price /1k | failed runs | rating |
|---|---|---|---|---|---|
| johnvc/YoutubeTranscripts | 8,139 | 41% | $2.75 | 0.1% | 4.8 (12) |
| starvibe/youtube-video-transcript | 2,716 | 14% | $5.00 | 0.1% | 5.0 (23) |
| pintostudio/youtube-transcript-scraper | 2,645 | 13% | $10.00 | 4.0% | 3.7 (49) |
| supreme_coder/youtube-transcript-scraper | 2,105 | 11% | $1.00 | 4.8% | 5.0 (2) |
Pool: 19,695 real users over 96 Actors (Sept scan: 9.2k, leader pintostudio 26%). The September premise no longer holds:
the leader is now cheap, reliable and well rated.
- robots.txt (www.youtube.com, `User-agent: *`): `Disallow: /api/` (captions are served from /api/timedtext),
  `Disallow: /youtubei/` (the transcript panel API), `Disallow: /get_video_info`. Owner decision needed (not read).
- Anti-bot: not tested (robots). Public reports: caption URLs need a browser-generated token and cloud IPs get a
  "confirm you're not a bot" sign-in wall, i.e. it needs residential proxies / token generation = Tier C.
- Personal data: channel name = author name (strip). ToS: forbids automated access (Tier A would allow).

## Other pools (real users 30d; leader; price /1k; leader failed runs) and why they fail or pass
| Pool | users | leader | screen |
|---|---|---|---|
| Google Maps | 69,850 | compass/crawler-google-places 49.5k, $4 | Google bot defences; reviewer names |
| Google Search | 32,586 | apify/google-search-scraper 27.9k, $4.5 | Google bot defences |
| Web fetch / content crawler / RAG browser | ~69,000 | Apify's own (web-fetch 39.3k $1.5, 8.4% failed; website-content-crawler 11.9k) | PASSES (user-supplied URLs, robots honoured) but leader is Apify itself at $1.5; best clone 338 users at $3 |
| Amazon | 15,716 | junglee/Amazon-crawler 3.4k, $5 | heavy bot defences |
| Indeed | 15,446 | valig 6.8k at $0.10 | Cloudflare; price floor impossible |
| Google Trends | 7,655 | apify 4.1k, $6, 2.6% failed | Google rate limits (robots not reachable from here) |
| Naukri | 6,350 | valig 2.9k, $0.40 | robots.txt answers 403 |
| Booking / Airbnb / Tripadvisor / Zillow | 2-4k each | $2-5, <4% failed | strong leaders, heavy bot defences |
| Similarweb | 3,936 | tri_angle 1.2k, $2 | data host answers 403 |
| eBay | 2,816 | caffein.dev 1.0k, $4 | robots header: robots "strictly prohibited"; incumbents 8-9% failed from blocks |
| Shopify store products | ~600 | pnda 209 ($5), clearpath 201 ($5.99), autofacts 171 ($1, 10.4% failed) | PASSES: public /products.json, default robots allows it, no personal data, no bot defences |

## (b) Job-board source for ats-jobs-feed
| Source | Store pool | robots.txt | anti-bot | jobs | verdict |
|---|---|---|---|---|---|
| Himalayas API | 286 (leader $1) | allows /jobs | none (open JSON API, cursor paging) | 121,168 | PASSES Tier A. API terms forbid passing jobs to aggregators/feeds (REJECT 2026-11-03 under the old rule) |
| Arbeitsagentur | 321 (leader $0.79) | API host rest.arbeitsagentur.de answers 403 to robots.txt | none known | ~1M | owner decision (R1: unreadable robots = do not read); terms ban robots and building a job pool |
| Welcome to the Jungle | 720 ($0.30-2.99) | job pages + sitemaps allowed; `Disallow: /*?` | light | 9 job sitemaps | passes, but one page fetch per job (heavy for the nightly build) |
| RemoteOK API | 415 | allows | none | 100 | too small; terms need a follow link back |
| Seek | 1,077 | `Disallow: */job/`, `/api/jobsearch/`, `/graphql` | medium | - | owner decision (robots) |
| YC Work at a Startup | 283 | allows all | 406 to non-browser clients | - | fails (bot gate) |
| StepStone, Totaljobs, Naukri, Dice, Reed, Foundit | 200-6,350 | robots.txt answers 403 | heavy | - | fail |
| Indeed, Glassdoor, Upwork, Wellfound | 1,100-15,400 | search paths disallowed | Cloudflare/DataDome | - | fail |

## (c) Broken incumbents (>= 200 users, >= 8% failed runs, no personal data): none is replaceable under Tier C
| Actor | users | failed | price | why not |
|---|---|---|---|---|
| zerobreak/google-hotels-scraper | 532 | 41.5% | $4.99 | fails because Google blocks |
| bebity/glassdoor-jobs-scraper | 509 | 22.3% | $0.40 | Cloudflare; price |
| xtracto/shopee-search | 442 | 21.8% | $9 | login wall + bot defences |
| memo23/ebay-search-scraper-ppe | 424 | 9.3% | $5 | eBay blocks; robots header |
| pizani/taobao-product-scraper | 395 | 31.6% | $4.99 | login + bot defences |
| zen-studio/capterra-reviews-scraper | 237 | 21.3% | $1.99 | reviewer names; Cloudflare |
| dromb/coles (AU grocery) | 206 | 44.5% | $1 | bot defences |
| omkar-cloud/g2-product-scraper | 204 | 47.4% | $0.50 | DataDome; reviewer names |
| autofacts/shopify | 171 | 10.4% | $1 | replaceable (= Shopify products above), but incumbent price is $1 |
Excluded outright: Reddit (trudax/reddit-scraper-lite 7,037 users, 93% failed) = Tier C; lukaskrivka/google-sheets (login);
traffic generator and video downloader (abuse / copyright); apify/web-fetch (Apify's own).
The pattern: incumbents break because the target site blocks bots. A replacement that does not evade those blocks fails more often, not less.

## Correction 2026-12-13: the Shopify row above mixed two pools (Store API re-read 12-13)
| Pool | Actors (real users 30d, price per 1,000) |
|---|---|
| Shopify **products** of a given store | trovevault 186 ($0.90), autofacts 185 ($1.00), yck69 64 ($2.00), clearpath shop-by-shopify 44 ($2.49): about 480 users |
| Shopify **store lists / leads** | pnda 247 ($5), insanedev 216 ($5.50), clearpath store-leads 209 ($5.99), zaver 67, bulkleads 52, storeinspect 48: about 840 users |
The two "$5" Actors named on day 0 (pnda, clearpath) sell store lists, not products. Consequences:
- A products Actor at the sprint floor of $5 per 1,000 would cost 2 to 5 times the pool's going price, in a pool of about 480 users with no reliability gap to use (only autofacts fails often).
- A store-list Actor needs a new index of Shopify stores and its value is contact data (personal e-mail risk): excluded by the sprint rules (no new indexes) and Tier C.
- Our own launches into small pools: companies-by-technology 2 users in 25 days, government-tenders-api 0 in 10 days, jobs-bulk-feed 1 in 40 days; Jobs Feed 253 users. Earliest go-live would be about 12-18 (build, 48 h staging, owner approval), 5 days before the day-20 gate and in the Christmas weeks.
Verdict (decision delegated by the owner 12-13, principle "substantial revenue"): not built. Expected result by day 30 is a handful of users and a few dollars.
