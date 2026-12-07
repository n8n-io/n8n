/** The `BroadcastChannel` on which the data worker announces changes to its data. */
export const DATA_WORKER_CHANNEL = 'n8n-data-worker';

/** The Web Lock that the data worker which owns the database holds. */
export const DATA_DB_LOCK = 'n8n-data-db';

/** Each tab holds the Web Lock `<prefix><tabId>` while it lives. */
export const DATA_TAB_LOCK_PREFIX = 'n8n-data-tab:';

/** The Web Lock that the coordinator SharedWorker holds while it lives. */
export const DATA_COORDINATOR_LOCK = 'n8n-data-coordinator';
