import { Service } from '@n8n/di';
import type { LeaseMetrics } from '@n8n/leases';

@Service()
export class LeaseMetricsSink {
	private readonly metrics: LeaseMetrics = {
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

	resolve(): LeaseMetrics {
		return this.metrics;
	}

	startRecording(callbacks: Omit<LeaseMetrics, 'recording'>) {
		// The provider and its sessions keep the object they received before Prometheus started.
		Object.assign(this.metrics, callbacks, { recording: true });
	}
}
