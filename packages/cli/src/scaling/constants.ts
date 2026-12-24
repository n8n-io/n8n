import { Time } from '@n8n/constants';

export const JOB_TYPE_NAME = 'job';

/** How often a main rechecks the DB for a queued job whose completion event it may have missed. */
export const JOB_WAIT_RECHECK_INTERVAL_MS = 60 * Time.seconds.toMilliseconds;

/** How long Redis remembers that it already added a job, so that a repeated command adds no second job. */
export const ENQUEUE_DEDUPLICATION_TTL_MS = 10 * Time.minutes.toMilliseconds;
