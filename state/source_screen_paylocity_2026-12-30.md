# Source screen: Paylocity Recruiting (2026-12-30)

Completes row 5 of state/source_screen_2026-12-14.md, whose terms column read "not read". No build has started:
the source needs its own APPROVE line first (CLAUDE.md rule 3).

| Point | Finding |
|---|---|
| What it is | Public career pages that Paylocity hosts for its customers: `recruiting.paylocity.com/recruiting/jobs/All/{guid}/{name}` holds all of a company's open jobs as embedded JSON; each job page carries JobPosting data |
| Size (12-14 estimate) | 7,500 to 14,000 companies, 70,000 to 130,000 open jobs; middle estimate about 90,000 jobs added |
| Login | none |
| robots.txt | `recruiting.paylocity.com/robots.txt` returns HTTP 404 (read 12-14 and again 12-30): no restrictions. `www.paylocity.com/robots.txt` exists but is another host and lists only CMS folders |
| Bot defences | none seen on `recruiting.paylocity.com` (12-14 probe from the Mac and from a GitHub runner; 12-30 one page read). `www.paylocity.com` (the marketing site, not a source) shows a JavaScript gate to non-browser clients; it was read in a browser, not worked around |
| Personal data | none in the list or job-page fields (12-14 sample) |
| Terms | Paylocity's published terms page (`www.paylocity.com/terms-and-conditions/`, read in a browser 12-30) holds an API End User License Agreement, Developer Tools Terms of Service, Recognition & Rewards terms and a Card Program Agreement. None is a terms of use for the public career pages and none mentions robots, spiders, scraping or automated reading of them. The API agreement binds those who use Paylocity's API, which this source would not. The career pages themselves link only a privacy policy. Paylocity's partner rules forbid partners to drive its logged-in product with screen-scraping software: not our case (no login, no partner agreement) |
| Tier | A candidate: public, no login, non-personal business data; no terms restriction found |
| Cost per 1,000 results | no proxy, no browser: one page per company, the same class as JazzHR |
| Build estimate | about 7 session hours: reader, company discovery from Common Crawl (a new token shape, like Workday), validation run, tests |

Not checked: whether single customers put their own terms on their Paylocity career page.
