import { DURATION_BUCKETS_SECONDS } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import type {
	PrometheusMetricsCollector,
	PrometheusMetricsCollectorOptions,
} from '@n8n/decorators';
import { Service } from '@n8n/di';

import { LeaseMetricsSink } from './lease-metrics-sink';

@Service()
export class PrometheusLeaseMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly sink: LeaseMetricsSink,
	) {}

	get enabled(): boolean {
		return this.config.includeLeaseMetrics;
	}

	init({ promClient }: PrometheusMetricsCollectorOptions) {
		const prefix = this.config.prefix;

		const leasesHeld = new promClient.Gauge({
			name: `${prefix}leases_held`,
			help: 'Number of leases of a kind that this instance holds.',
			labelNames: ['kind'],
		});

		const leasesReady = new promClient.Gauge({
			name: `${prefix}leases_ready`,
			help: 'Number of leases of a kind that this instance holds and that are ready.',
			labelNames: ['kind'],
		});

		const sessionsLive = new promClient.Gauge({
			name: `${prefix}lease_sessions_live`,
			help: 'Number of unexpired lease sessions of a kind, as read after the last successful renewal of this instance, and absent while this instance has no session. Cluster-wide view for the kind; aggregate with max, not sum.',
			labelNames: ['kind'],
		});

		const claims = new promClient.Counter({
			name: `${prefix}lease_claims_total`,
			help: 'Total number of leases of a kind that this instance claimed.',
			labelNames: ['kind'],
		});

		const sessionsLost = new promClient.Counter({
			name: `${prefix}lease_sessions_lost_total`,
			help: 'Total number of lease sessions of a kind that this instance lost.',
			labelNames: ['kind'],
		});

		const fenceChecks = new promClient.Counter({
			name: `${prefix}lease_fence_checks_total`,
			help: 'Total number of fence checks of a lease kind by result: held when the lease was still held, refused otherwise.',
			labelNames: ['kind', 'result'],
		});

		const syncRounds = new promClient.Counter({
			name: `${prefix}lease_sync_rounds_total`,
			help: 'Total number of lease sync rounds of a kind by result: ok when the round committed, lock-busy when another instance held the sync lock, failed otherwise.',
			labelNames: ['kind', 'result'],
		});

		const syncRowsInserted = new promClient.Counter({
			name: `${prefix}lease_sync_rows_inserted_total`,
			help: 'Total number of lease rows of a kind that committed sync rounds of this instance inserted.',
			labelNames: ['kind'],
		});

		const syncRowsRevoked = new promClient.Counter({
			name: `${prefix}lease_sync_rows_revoked_total`,
			help: 'Total number of held lease rows of a kind that committed sync rounds of this instance revoked.',
			labelNames: ['kind'],
		});

		const syncRowsRemoved = new promClient.Counter({
			name: `${prefix}lease_sync_rows_removed_total`,
			help: 'Total number of lease rows of a kind that committed sync rounds of this instance deleted.',
			labelNames: ['kind'],
		});

		const claimToReady = new promClient.Histogram({
			name: `${prefix}lease_claim_to_ready_seconds`,
			help: 'Time from the claim of a lease of a kind by this instance to the moment the lease became ready.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		const handover = new promClient.Histogram({
			name: `${prefix}lease_handover_seconds`,
			help: 'Time from the revoke of a lease of a kind to the moment the lease became ready on its new holder on this instance. Only the first claim after a revoke gives a sample, so a hand-over whose first new holder does not become ready is missing.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		const parked = new promClient.Counter({
			name: `${prefix}lease_parked_total`,
			help: 'Total number of leases of a kind that left the claim set on this instance, because a start failure used the last start attempt of the kind.',
			labelNames: ['kind'],
		});

		const renewal = new promClient.Histogram({
			name: `${prefix}lease_renewal_seconds`,
			help: 'Duration of each lease session renewal call of a kind on this instance, failed calls included.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		const renewalFailures = new promClient.Counter({
			name: `${prefix}lease_renewal_failures_total`,
			help: 'Total number of lease session renewal calls of a kind on this instance that threw.',
			labelNames: ['kind'],
		});

		const errors = new promClient.Counter({
			name: `${prefix}lease_errors_total`,
			help: 'Total number of failed lease engine operations of a kind on this instance by operation: claim-round, held-check, held-check-timeout, fail-safe, holder or release.',
			labelNames: ['kind', 'op'],
		});

		this.sink.startRecording({
			setLeasesHeld: (kind, count) => leasesHeld.set({ kind }, count),
			setLeasesReady: (kind, count) => leasesReady.set({ kind }, count),
			setLiveSessions: (kind, count) => sessionsLive.set({ kind }, count),
			clearLiveSessions: (kind) => sessionsLive.remove({ kind }),
			recordClaims: (kind, count) => claims.inc({ kind }, count),
			recordSessionLost: (kind) => sessionsLost.inc({ kind }),
			recordFenceCheck: (kind, result) => fenceChecks.inc({ kind, result }),
			recordSyncRound: (kind, result) => syncRounds.inc({ kind, result }),
			recordSyncRows: (kind, rows) => {
				syncRowsInserted.inc({ kind }, rows.inserted);
				syncRowsRevoked.inc({ kind }, rows.revoked);
				syncRowsRemoved.inc({ kind }, rows.removed);
			},
			recordClaimToReady: (kind, seconds) => claimToReady.observe({ kind }, seconds),
			recordHandover: (kind, seconds) => handover.observe({ kind }, seconds),
			recordParked: (kind) => parked.inc({ kind }),
			recordRenewal: (kind, seconds, failed) => {
				renewal.observe({ kind }, seconds);
				if (failed) renewalFailures.inc({ kind });
			},
			recordError: (kind, op) => errors.inc({ kind, op }),
		});
	}
}
