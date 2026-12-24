import { Service } from '@n8n/di';
import type { LeaseMetrics } from '@n8n/leases';

const noOpLeaseMetrics: LeaseMetrics = {
	recording: false,
	setLeasesHeld: () => {},
	setLeasesReady: () => {},
	setLiveSessions: () => {},
	clearLiveSessions: () => {},
	recordClaims: () => {},
	recordSessionLost: () => {},
	recordFenceCheck: () => {},
	recordSyncRound: () => {},
	recordSyncRows: () => {},
	recordClaimToReady: () => {},
	recordHandover: () => {},
	recordParked: () => {},
	recordRenewal: () => {},
	recordError: () => {},
};

/** The host binds this at module load and the lease service resolves it on start; unbound, every metric is a no-op. */
@Service()
export class LeaseMetricsSink {
	resolve(): LeaseMetrics {
		return noOpLeaseMetrics;
	}
}
