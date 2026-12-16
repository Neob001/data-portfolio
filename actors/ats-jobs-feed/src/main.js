import { runJobsActor } from './core/actor_main.js';

// P3 (2026-11-03): $0.01 per run that delivers >= 1 job; dormant until the event is added to the Store pricing.
// Himalayas rows (live 2026-12-09) switched off by the owner 2026-12-16: no `aggregators` option, so the index part is not read.
await runJobsActor({ slug: 'ats-jobs-feed', runFeeEvent: 'run-with-results' });
