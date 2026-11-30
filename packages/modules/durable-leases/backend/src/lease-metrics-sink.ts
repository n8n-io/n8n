import { Service } from '@n8n/di';
import type { LeaseMetrics } from '@n8n/leases';

@Service()
export class LeaseMetricsSink implements LeaseMetrics {
	readonly recording: boolean = false;

	setLeasesHeld(_kind: string, _count: number): void {}

	setLiveSessions(_kind: string, _count: number): void {}

	recordClaims(_kind: string, _count: number): void {}

	recordSessionLost(_kind: string): void {}
}
