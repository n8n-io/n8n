export interface LeaseMetrics {
	readonly recording: boolean;
	setLeasesHeld(kind: string, count: number): void;
	setLiveSessions(kind: string, count: number): void;
	recordClaims(kind: string, count: number): void;
	recordSessionLost(kind: string): void;
}
