import { Service } from '@n8n/di';
import type { LeaseMetrics } from '@n8n/leases';

const noOpLeaseMetrics: LeaseMetrics = {
	recording: false,
	setLeasesHeld: () => {},
	setLiveSessions: () => {},
	recordClaims: () => {},
	recordSessionLost: () => {},
};

@Service()
export class LeaseMetricsSink {
	resolve(): LeaseMetrics {
		return noOpLeaseMetrics;
	}
}
