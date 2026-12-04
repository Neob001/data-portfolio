# data-portfolio operating rules (condensed — the full brief lives with the owner)

One-person, AI-native data business: narrow pay-per-event Actors on Apify Store from public, legally safe sources. Owner reviews ~1h/week via WEEKLY_REPORT.md and DECISIONS.md; everything else is automated.

## Hard constraints (never violate)
1. **No Anthropic API key anywhere.** No model calls at Actor runtime — Actors are deterministic Node.js. All model work runs as Claude Code Routines under the Max subscription.
2. **Zero-token first.** Every job tries scripts/ before any model. Escalation: script → Haiku → Sonnet → Opus/Fable, each only when the previous explicitly fails. Repair scope = one actor dir, make golden tests pass, no refactors. Max 1 Opus repair/actor/day.
3. **Legal (tiered, owner 2026-12-03):** public, no-login data only. Every new source needs its own APPROVE line in DECISIONS.md first, after a source screen (ToS text, robots.txt, anti-bot level, personal data in the output, cost per 1,000 results).
   - **Tier A (allowed with an APPROVE line):** public, no-login, non-personal business data, even where the site's ToS restricts automated access.
   - **Tier C (absolute):** no personal data (no person profiles, officers/PSC, personal emails or phones, reviewer or author names: strip them); no LinkedIn, Instagram, Facebook, X, Reddit, TikTok; no login, no fake accounts, no CAPTCHA solving, no bypassing technical access controls; no sources requiring photo-ID + selfie verification (ID.me or equivalent, standing REJECT 2026-09-12).
   - **robots.txt:** rule R1 stays the default. A Tier A candidate blocked only by robots.txt is neither auto-rejected nor read: list it with the exact rule text for the owner's explicit decision.
4. **Pricing:** PPE only (rentals retired). Charge only successful non-empty results. Launch 10–20% below incumbent per-result cost; changes go through scripts/pricing.py proposals + owner approval.
5. Truncate everything fed to a model: last 200 log lines, tiny golden samples, one actor dir.
6. **Apify free plan only (owner, 2026-11-03): never pay Apify.** Our own runs/builds must fit the $5 monthly credit with $1 spare: `scripts/apify_api.py` refuses to start a run/build above $4 used (`BudgetExceeded` — wait for the cycle reset on the 10th, never work around it). Cloud tests are samples (prefill or `maxResults` <= 1,000; `staging_run.py` caps it); full-volume checks run locally. Never suggest a paid plan or extra credits.

## Layout
- `actors/<slug>/`: src/ (main.js + pure transform.js + lib/ synced from shared/js — NEVER edit lib/ directly), tests/ (node --test vs golden/), INPUT_SCHEMA.json, .actor/, README.md.
- `scripts/`: zero-token jobs (health, classify_failure, autofix_l1, pricing, opportunity_scan, issue_triage, report, sync_shared).
- `routines/`: one prompt file per Routine — follow them exactly.
- `registry.json`: source of truth for every actor (id, status, pricing, KPIs).
- `DECISIONS.md`: owner approvals (`YYYY-MM-DD | APPROVE|REJECT | item-id | note`). Read at the start of every run.
- `LEARNINGS.md`: append-only; log every repair/issue/price change/launch.
- `state/`: script outputs (json), not hand-edited.

## Actor standard
Flat typed records, ISO dates, `source_url` + `fetched_at` on every record; explicit PPE events; retries/backoff/rate limits via shared http.js; structured failure classes (`http_error timeout blocked selector_miss schema_change site_down`); RUN_SUMMARY key-value record every run; 3–5 tiny golden fixtures with passing tests; README with use-case keywords, JSON sample, small input schema. One Actor = one action. 48h private staging before public.

## Workflow
After editing shared/js: run `python3 scripts/sync_shared.py` and commit the synced copies. Per-actor check: `cd actors/<slug> && npm test`. Model-written fixes go to `claude/*` branches, never straight to main.

## Fast-revenue modules (addendum, 2026-09-12)
Two engines on top of the base system: (1) `broken_incumbent_scan` — find high-demand Store Actors currently failing users, ship a compatible replacement in ≤48h (24h staging), same-or-superset input schema, PPE 10–20% below incumbent; (2) `demand_capture` — find public "where can I get this data" questions (official/public APIs only; skip any source whose ToS forbids automated reading), draft useful disclosed replies.
Standing decisions in DECISIONS.md: replacements in the daily top-3 with legal_flag false auto-build+publish (owner veto ≤24h via INC-id); demand builds ≤6h auto-build+stage (veto via DC-id); community replies are NEVER auto-posted — owner ticks [x] in DAILY_APPROVALS.md first, no exceptions, never propose changing this rule.
Ethics: never post in incumbents' issue tabs, never copy their code/README/screenshots, neutral "Switching from X" field map only. Anti-spam: ≤5 posts/platform/day, 1 per thread, disclose affiliation, reply must be useful without the link. Legal blocklist unchanged and absolute; replacements only for public, no-login targets.
State: targets/incumbents.json, targets/demand_signals.json, DAILY_APPROVALS.md. Every actor gains registry fields origin ("replacement"|"demand"|"scan"), incumbent_actor_id, first_paid_run_date, source_question_url.
