import { Time } from '@n8n/constants';

export const JOB_TYPE_NAME = 'job';

/** How often a main rechecks the DB for a queued job whose completion event it may have missed. */
export const JOB_WAIT_RECHECK_INTERVAL_MS = 60 * Time.seconds.toMilliseconds;

/**
 * How long a worker's Bull client waits for a reply from Redis before it reconnects.
 * Keep this well above Bull's `drainDelay` (5s), because an idle worker gets a reply that often.
 */
export const WORKER_BULL_SOCKET_TIMEOUT_MS = 30 * Time.seconds.toMilliseconds;
