/** Lease engine metrics per kind. Gauges take absolute values, so a call the host drops does not skew a later one. */
export interface LeaseMetrics {
	/** False while the host records nothing, so the provider can skip work that only feeds the metrics. */
	readonly recording: boolean;
	setLeasesHeld(kind: string, count: number): void;
	setLeasesReady(kind: string, count: number): void;
	setLiveSessions(kind: string, count: number): void;
	/** Drops the live sessions value of this instance, so a `max` across instances ignores an instance without a session. */
	clearLiveSessions(kind: string): void;
	recordClaims(kind: string, count: number): void;
	recordSessionLost(kind: string): void;
	recordFenceCheck(kind: string, result: 'held' | 'refused'): void;
	recordSyncRound(kind: string, result: 'ok' | 'failed' | 'lock-busy'): void;
	recordSyncRows(kind: string, rows: { inserted: number; revoked: number; removed: number }): void;
	recordClaimToReady(kind: string, seconds: number): void;
	recordHandover(kind: string, seconds: number): void;
}
