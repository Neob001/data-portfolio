// Pure helper (no apify import) so it is testable without node_modules: the status message of a run that ended
// normally (not by charge limit, timeout or failed boards).

/**
 * Run origins (APIFY_META_ORIGIN) where a person started the run by hand in Apify Console. Scheduled runs, API
 * calls, webhooks, other Actors and MCP clients never get the hint: their status message stays as it always was.
 */
export const MANUAL_ORIGINS = ['WEB'];

/** One sentence for a manual run without `sinceLastRun`: how to turn this search into a daily feed of new jobs. */
export const SCHEDULE_HINT = 'To get only new jobs each day: save this input as a task, set sinceLastRun to true and add the task to a schedule.';

/**
 * @param rows jobs delivered
 * @param mode 'index' | 'live'
 * @param usedFallback the index could not be used and boards were read live
 * @param fallbackReason 'platform_not_indexed' | anything else (index unreachable)
 * @param sinceLastRun the run's `sinceLastRun` input
 * @param skippedSeen matching jobs an earlier run already delivered (skipped, not charged)
 * @param origin APIFY_META_ORIGIN of the run (WEB, API, SCHEDULER, ...), null when unknown
 */
export function finishedMessage({ rows, mode, usedFallback = false, fallbackReason = null, sinceLastRun = false, skippedSeen = 0, origin = null }) {
  // An incremental run with nothing new is the normal quiet day of a schedule: say so instead of "0 jobs".
  if (sinceLastRun && rows === 0 && skippedSeen > 0 && !usedFallback) {
    // No count: the run scans only from the cursor's date on, so skippedSeen covers that last day, not all earlier deliveries.
    return 'No new jobs since the last run. Nothing was charged.';
  }
  const why = fallbackReason === 'platform_not_indexed' ? 'platform not in the index yet' : 'index unreachable';
  const base = `${rows} jobs delivered (${mode}${usedFallback ? `, ${why} - live fallback` : ''})`;
  if (rows > 0 && !sinceLastRun && !usedFallback && MANUAL_ORIGINS.includes(origin)) return `${base}. ${SCHEDULE_HINT}`;
  return base;
}
