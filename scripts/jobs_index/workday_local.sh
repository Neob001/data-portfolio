#!/bin/zsh
# Read every Workday career site on the owner's Mac and hand the result to the nightly cloud build.
#
# Why: since 2026-11-16 Workday answers robots.txt with HTTP 429 to cloud IPs (GitHub runners, Apify) while the same
# request from the owner's Mac gets 200, so the cloud build lost ~4,000 Workday sites (~350k jobs). This script runs the
# SAME build_index.mjs code (robots.txt rule R1 per host, same pacing and 429 backoff, newest 500 jobs per site) with
# --ats workday --emit-boards, and force-pushes the file to the data-only branch `workday-data`. The nightly workflow
# reads that branch and adds those boards with --boards-from (file must be complete, <= 168 h old, >= 500 boards per
# platform; otherwise it fetches that platform itself, as before).
# Since 2026-12-02 the same run also reads Workable (owner OK 2026-12-02): from 2026-11-30 Workable rate-limits the cloud
# build (~400 of ~1,800 boards per night) while the Mac reads it without a 429. Same code, 1 board at a time, 3 s apart.
# LOCAL_ATS=workday reads Workday only.
#
#   scripts/jobs_index/workday_local.sh            # full run (~1.5-2.5 h), then push
#   scripts/jobs_index/workday_local.sh --no-push  # run only (tests)
#   WORKDAY_LIMIT=30 scripts/jobs_index/workday_local.sh --no-push   # small smoke run
#   scripts/jobs_index/workday_local.sh --if-due   # launchd (twice a day): skip when pushed < 20 h ago or in
#                                                  # Workday's Saturday maintenance window
#
# Zero-token. Needs node >= 22, git, the deploy key ~/.ssh/data_portfolio_deploy. Never touches the repo's working tree:
# the code comes from a detached worktree of origin/main, the data commit is made in a separate bare repo.
# Last line of output: "WORKDAY_LOCAL OK <boards> boards / <jobs> jobs, fresh <ATSs>, kept <ATSs> ..." or "WORKDAY_LOCAL FAIL <reason>".
set -u
setopt pipefail
unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy ALL_PROXY all_proxy

REPO=${0:A:h:h:h}
WORK=${WORKDAY_LOCAL_DIR:-$HOME/Library/Caches/factpipe-workday}
export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/data_portfolio_deploy -o BatchMode=yes"
PUSH=1; IF_DUE=0
for a in "$@"; do case $a in --no-push) PUSH=0;; --if-due) IF_DUE=1;; *) print -r -- "WORKDAY_LOCAL FAIL unknown option $a"; exit 2;; esac; done
MIN_BOARDS=${WORKDAY_MIN_BOARDS:-500}
LOCAL_ATS=${LOCAL_ATS:-workday,workable}
fail() { print -r -- "WORKDAY_LOCAL FAIL $*"; exit 1; }

mkdir -p "$WORK" || fail "cannot create $WORK"
# --if-due (launchd runs this at 13:00 and 17:00 local and again on wake after a missed time): one push a day is enough,
# and nothing useful comes back during Workday's weekly maintenance (Saturday ~06:30-11:30 UTC).
if (( IF_DUE )); then
  if [[ -r "$WORK/last_pushed" ]]; then
    read _B _TS < "$WORK/last_pushed"
    AGE_H=$(( ($(date +%s) - ${_TS:-0}) / 3600 ))
    # 12 h (was 20): last_pushed is now written on every push, and a 17:00 run that pushes at 19:30 must not make the
    # next day's 13:00 run "not due".
    if (( AGE_H < ${IF_DUE_MIN_H:-12} )); then print -r -- "WORKDAY_LOCAL SKIP pushed ${AGE_H} h ago"; exit 0; fi
  fi
  DOW=$(date -u +%u); HM=$(date -u +%H%M)
  if (( DOW == 6 && 10#$HM >= 630 && 10#$HM < 1130 )); then print -r -- "WORKDAY_LOCAL SKIP Workday Saturday maintenance window"; exit 0; fi
fi
# One run at a time.
if ! mkdir "$WORK/lock" 2>/dev/null; then
  if [[ -n "$(find "$WORK/lock" -maxdepth 0 -mmin +360 2>/dev/null)" ]]; then rm -rf "$WORK/lock"; mkdir "$WORK/lock"; else fail "another run is in progress ($WORK/lock)"; fi
fi
trap 'rm -rf "$WORK/lock"' EXIT

# 1. Code + board list = origin/main (WORKDAY_LOCAL_REF to test a branch), in a detached worktree (the main checkout is left alone).
REF=${WORKDAY_LOCAL_REF:-origin/main}
git -C "$REPO" fetch -q origin main || fail "git fetch origin main"
if [[ ! -d "$WORK/src/.git" && ! -f "$WORK/src/.git" ]]; then
  git -C "$REPO" worktree prune
  git -C "$REPO" worktree add -q --detach "$WORK/src" "$REF" || fail "git worktree add $REF"
else
  git -C "$WORK/src" checkout -q --detach --force "$REF" || fail "git checkout $REF in worktree"
fi
SRC_SHA=$(git -C "$WORK/src" rev-parse --short HEAD)

# 2. Read Workday (same flags as the cloud build, longer queue budget: nothing else runs in parallel here).
OUT="$WORK/workday_boards.jsonl.gz"
rm -rf "$WORK/index" "$OUT.tmp"
LIMIT_ARGS=()
[[ -n "${WORKDAY_LIMIT:-}" ]] && LIMIT_ARGS=(--limit "$WORKDAY_LIMIT")
T0=$SECONDS
# Rolling Workday read (2026-12-09): Workday's bot protection refuses most requests from this Mac since 2026-12-02,
# so one run reaches only ~650 of ~4,800 sites. The sites read longest ago come first (--last-read) and what a run does
# not reach keeps its last read (step 3, board by board). Pace = build_index.mjs POLICY unless WORKDAY_WORKERS /
# WORKDAY_GAP_MS are set: a test at 1 site at a time, 1.5 s apart read 5 sites in 30 min (every refusal pauses the
# whole queue), against ~130 per 30 min at the usual pace, so slower is not better here.
# --fetch-budget-min 170: no new board after 170 min on any platform (Workable needs ~95 min, Workday has its own 150).
LAST_READ="$WORK/last_read.json"
ORDER_ARGS=(); [[ -r "$LAST_READ" && -z "${WORKDAY_LIMIT:-}" ]] && ORDER_ARGS=(--last-read "$LAST_READ")
# Large sites first and to full depth (owner decision 2026-12-14): the 844 sites that had 200+ jobs on 2026-12-01
# (workday_large_sites.json, 66% of Workday's jobs) were stored at 33-49% of that count, because paging stopped after
# 90 s per site and a refused request threw the whole site read away. They are now read first, in 90 s stretches to
# the 500-job cap or the site's end, and a refused request keeps the pages already read (the site waits for the
# queue's pause and asks again). Workers, request gap, pauses and back-off are unchanged. A large site read by this
# code (full or cut short) less than WORKDAY_LARGE_REFRESH_H ago (144 h = one day before the 7-day carry ends) waits
# behind the other sites.
LARGE="$WORK/src/scripts/jobs_index/workday_large_sites.json"
LARGE_ARGS=(); LARGE_MERGE=()
if [[ -r "$LARGE" && -z "${WORKDAY_LIMIT:-}" ]]; then
  LARGE_ARGS=(--workday-large "$LARGE" --workday-large-refresh-h "${WORKDAY_LARGE_REFRESH_H:-144}")
  LARGE_MERGE=(--large-list "$LARGE")
fi
node --max-old-space-size=4096 "$WORK/src/scripts/jobs_index/build_index.mjs" --ats "$LOCAL_ATS" --fetch-budget-min "${LOCAL_FETCH_BUDGET_MIN:-170}" \
  --boards "$WORK/src/scripts/jobs_index/boards.json" "${LIMIT_ARGS[@]}" "${ORDER_ARGS[@]}" "${LARGE_ARGS[@]}" \
  --workday-workers "${WORKDAY_WORKERS:-0}" --workday-gap-ms "${WORKDAY_GAP_MS:-0}" \
  --workday-max-jobs 500 --workday-site-budget-s 90 --workday-budget-min "${WORKDAY_BUDGET_MIN:-150}" \
  --codec gz --no-tech --out "$WORK/index" --emit-boards "$OUT.tmp" > /dev/null 2> "$WORK/last_run.log" \
  || fail "build_index.mjs exited $? (see $WORK/last_run.log)"
MINS=$(( (SECONDS - T0) / 60 ))

# 3. Merge with the last pushed file. Workday, board by board (2026-12-09): a site read in this run replaces its old
# copy; a site not reached or refused today keeps its last read while that is <= MAX_AGE_H old (7 days, owner OK
# 2026-12-03; build_index.mjs --boards-from checks each board's read_at again). A read that was cut short does not
# replace a stored copy with more jobs (2026-12-14). `large:` in the summary = the large sites in the file.
# Other platforms as a whole: the fresh
# part when it is complete and large enough, otherwise the last pushed part while it is <= MAX_AGE_H old.
# Nothing fresh -> nothing pushed.
LAST="$WORK/last_pushed"   # "<Workday boards in the file> <epoch seconds>" of the last push
SHRINK_PCT=${WORKDAY_SHRINK_PCT:-60}
MIN_REQ=$MIN_BOARDS; [[ -n "${WORKDAY_LIMIT:-}" ]] && MIN_REQ=1
MAX_AGE_H=${BOARDS_MAX_AGE_H:-168}
LAST_WD=0
if [[ -z "${WORKDAY_LIMIT:-}" && -z "${WORKDAY_FORCE_PUSH:-}" && -r "$LAST" ]]; then
  read LAST_BOARDS LAST_TS < "$LAST"
  (( $(date +%s) - ${LAST_TS:-0} < MAX_AGE_H * 3600 )) && LAST_WD=${LAST_BOARDS:-0}
fi
OLD_ARG=(); [[ -r "$OUT" && -z "${WORKDAY_LIMIT:-}" ]] && OLD_ARG=(--old "$OUT")
MERGE=$(python3 "$WORK/src/scripts/jobs_index/merge_boards_file.py" --new "$OUT.tmp" "${OLD_ARG[@]}" --out "$OUT.merged" \
  --min-boards "$MIN_REQ" --max-old-age-h "$MAX_AGE_H" --last-workday "$LAST_WD" --shrink-pct "$SHRINK_PCT" \
  --per-board workday --max-board-age-h "$MAX_AGE_H" --last-read-out "$LAST_READ.tmp" "${LARGE_MERGE[@]}"); RC=$?
rm -f "$OUT.tmp"
(( RC == 2 )) && fail "emitted file incomplete ($MERGE)"
(( RC == 0 )) || fail "no platform read enough boards; previous file kept, not pushed ($MERGE)"
read BOARDS JOBS FRESH KEPT WD_FRESH WD_BOARDS RL WD_INFO LG_INFO <<< "$(print -r -- "$MERGE" | python3 -c 'import json,sys; m=json.load(sys.stdin); w=m.get("per_board",{}).get("workday"); g=m.get("large"); print(m["boards"], m["jobs"], ",".join(m["fresh"]) or "-", ",".join(m["kept"]) or "-", int("workday" in m["fresh"]), m["by_ats"].get("workday",{}).get("boards",0), json.dumps(m["new_rate_limited"],separators=(",",":")), ("workday:%d-read-today/%d-carried/oldest-%dh" % (w["fresh"], w["carried"], w["oldest_h"])) if w else "-", ("large:%d-of-%d-sites/%d-of-%d-jobs/%d-full/%d-deeper-kept" % (g["sites"], g["list_sites"], g["jobs"], g["list_jobs"], g["full"], (w or {}).get("kept_deeper", 0))) if g else "-")')"
mv -f "$OUT.merged" "$OUT"
[[ -s "$LAST_READ.tmp" && -z "${WORKDAY_LIMIT:-}" ]] && mv -f "$LAST_READ.tmp" "$LAST_READ"; rm -f "$LAST_READ.tmp"
SIZE=$(( $(stat -f %z "$OUT") / 1024 / 1024 ))
SUMMARY="$BOARDS boards / $JOBS jobs, fresh $FRESH, kept from last push $KEPT, $WD_INFO, $LG_INFO, ${SIZE} MB, ${MINS} min, rate-limited $RL, code $SRC_SHA"

# 4. Push to the data-only branch (orphan, one commit, force) from a separate bare repo.
if (( PUSH )); then
  if [[ ! -d "$WORK/data.git" ]]; then
    git init -q --bare "$WORK/data.git" || fail "git init data.git"
    git -C "$WORK/data.git" remote add origin "$(git -C "$REPO" remote get-url origin)" || fail "remote add"
  fi
  D=(git -C "$WORK/data.git" -c user.name="factpipe workday-local" -c user.email="noreply@factpipe.invalid")
  BLOB=$("${D[@]}" hash-object -w "$OUT") || fail "hash-object"
  TREE=$(printf '100644 blob %s\tworkday_boards.jsonl.gz\n' "$BLOB" | "${D[@]}" mktree) || fail "mktree"
  COMMIT=$("${D[@]}" commit-tree "$TREE" -m "workday boards $(date -u +%Y-%m-%dT%H:%M:%SZ): $SUMMARY") || fail "commit-tree"
  "${D[@]}" push -q --force origin "${COMMIT}:refs/heads/workday-data" || fail "git push workday-data"
  print -r -- "$WD_BOARDS $(date +%s)" > "$LAST"   # Workday sites in the pushed file + when (--if-due)
  "${D[@]}" prune --expire=now >/dev/null 2>&1   # only this script writes to data.git
  print -r -- "WORKDAY_LOCAL OK $SUMMARY, pushed workday-data ${COMMIT:0:7}"
else
  print -r -- "WORKDAY_LOCAL OK $SUMMARY (not pushed)"
fi
