import '@n8n/backend-services';

/** Payloads hold only metric values, so only cli touches `prom-client`. */
export interface ModelUsageMetricsEventMap {
	/** A model call reached the collector. `capturedBy` is the capture point that saw it. */
	'model-usage-call-captured': { callerType: string; capturedBy: string };
	/** A write stored rows. `unpriced` counts the rows that have no estimated cost. */
	'model-usage-rows-written': { count: number; unpriced: number };
	/** A write failed, so its rows wait for a retry. */
	'model-usage-write-failed': Record<string, never>;
	/** Records that are never stored: the buffer was full, or the record cannot be stored. */
	'model-usage-records-dropped': { reason: 'buffer_full' | 'unstorable' };
	/** A node request was a model call, but its response held no usage, so it is not recorded. */
	'model-usage-call-without-usage': { apiFormat: string };
}

declare module '@n8n/backend-services' {
	interface EventMap extends ModelUsageMetricsEventMap {}
}
