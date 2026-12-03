import { runJobsActor } from './core/actor_main.js';

// P3 (2026-11-03): $0.01 per run that delivers >= 1 job; dormant until the event is added to the Store pricing.
// Himalayas (owner APPROVE 2026-12-03): remote-board jobs from the index's aggregator part; the other job Actors do not opt in.
await runJobsActor({ slug: 'ats-jobs-feed', runFeeEvent: 'run-with-results', aggregators: ['himalayas'] });
