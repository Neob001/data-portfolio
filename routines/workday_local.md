# Routine: workday-local (status check only; the run itself is scheduled by macOS launchd since 2026-11-30)

The Workday read runs on the owner's Mac via launchd (`scripts/jobs_index/install_launchd.sh`, 13:00 + 17:00 local,
`workday_local.sh --if-due`, at most one push a day). Background: scripts/jobs_index/README.md "Workday read on the owner's Mac".
The old Claude scheduled task `workday-local` is disabled; do not re-enable it (it would run without --if-due).

When asked to check it (health or weekly report), zero-token:
1. `tail -5 ~/Library/Caches/factpipe-workday/history.log` - one line per launchd run: `<UTC> WORKDAY_LOCAL OK|FAIL|SKIP ...`.
2. `launchctl print gui/$UID/com.factpipe.workday-local | grep -E "state|last exit"` - the job is loaded.
3. Report in one sentence: last OK (boards, jobs, age) and its `workday:N-read-today/M-carried/oldest-Hh` part
   (rolling read since 2026-12-12; oldest must stay under 168 h) and its `R-refused-answers` part (budget 500 per run,
   owner decision 2026-12-16; a run that ends before 150 min because of it is normal). Flag it if the last OK is > 48 h old
   (the build ignores files > 168 h old), if boards < 2,000, or if refused answers are above 520. Do not tune the pace.
   `FAIL ... previous file kept` (shrink guard) after Workday maintenance is expected now and then.
Rules: never print or copy tokens/keys; never send the owner's e-mail anywhere; code fixes go to a claude/* branch.
