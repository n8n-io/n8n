import { ModuleRegistry } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { LeaseErrorOp, LeaseMetrics } from '@n8n/leases';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';
import { DURATION_BUCKETS_SECONDS } from './constant';

@Service()
export class PrometheusLeaseMetricsService implements PrometheusMetricsCollector, LeaseMetrics {
	private initialized = false;

	private leasesHeld!: promClient.Gauge<'kind'>;
	private leasesReady!: promClient.Gauge<'kind'>;
	private sessionsLive!: promClient.Gauge<'kind'>;
	private claims!: promClient.Counter<'kind'>;
	private sessionsLost!: promClient.Counter<'kind'>;
	private fenceChecks!: promClient.Counter<'kind' | 'result'>;
	private syncRounds!: promClient.Counter<'kind' | 'result'>;
	private syncRowsInserted!: promClient.Counter<'kind'>;
	private syncRowsRevoked!: promClient.Counter<'kind'>;
	private syncRowsRemoved!: promClient.Counter<'kind'>;
	private claimToReady!: promClient.Histogram<'kind'>;
	private handover!: promClient.Histogram<'kind'>;
	private parked!: promClient.Counter<'kind'>;
	private renewal!: promClient.Histogram<'kind'>;
	private renewalFailures!: promClient.Counter<'kind'>;
	private errors!: promClient.Counter<'kind' | 'op'>;

	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	get enabled(): boolean {
		return (
			this.config.includeLeaseMetrics &&
			this.instanceSettings.instanceType === 'main' &&
			this.moduleRegistry.isActive('durable-leases')
		);
	}

	get recording(): boolean {
		return this.initialized;
	}

	init() {
		const prefix = this.config.prefix;

		this.leasesHeld = new promClient.Gauge({
			name: `${prefix}leases_held`,
			help: 'Number of leases of a kind that this instance holds.',
			labelNames: ['kind'],
		});

		this.leasesReady = new promClient.Gauge({
			name: `${prefix}leases_ready`,
			help: 'Number of leases of a kind that this instance holds and that are ready.',
			labelNames: ['kind'],
		});

		this.sessionsLive = new promClient.Gauge({
			name: `${prefix}lease_sessions_live`,
			help: 'Number of unexpired lease sessions of a kind, as read after the last successful renewal of this instance, and absent while this instance has no session. Cluster-wide view for the kind; aggregate with max, not sum.',
			labelNames: ['kind'],
		});

		this.claims = new promClient.Counter({
			name: `${prefix}lease_claims_total`,
			help: 'Total number of leases of a kind that this instance claimed.',
			labelNames: ['kind'],
		});

		this.sessionsLost = new promClient.Counter({
			name: `${prefix}lease_sessions_lost_total`,
			help: 'Total number of lease sessions of a kind that this instance lost.',
			labelNames: ['kind'],
		});

		this.fenceChecks = new promClient.Counter({
			name: `${prefix}lease_fence_checks_total`,
			help: 'Total number of fence checks of a lease kind by result: held when the lease was still held, refused otherwise.',
			labelNames: ['kind', 'result'],
		});

		this.syncRounds = new promClient.Counter({
			name: `${prefix}lease_sync_rounds_total`,
			help: 'Total number of lease sync rounds of a kind by result: ok when the round committed, lock-busy when another instance held the sync lock, failed otherwise.',
			labelNames: ['kind', 'result'],
		});

		this.syncRowsInserted = new promClient.Counter({
			name: `${prefix}lease_sync_rows_inserted_total`,
			help: 'Total number of lease rows of a kind that committed sync rounds of this instance inserted.',
			labelNames: ['kind'],
		});

		this.syncRowsRevoked = new promClient.Counter({
			name: `${prefix}lease_sync_rows_revoked_total`,
			help: 'Total number of held lease rows of a kind that committed sync rounds of this instance revoked.',
			labelNames: ['kind'],
		});

		this.syncRowsRemoved = new promClient.Counter({
			name: `${prefix}lease_sync_rows_removed_total`,
			help: 'Total number of lease rows of a kind that committed sync rounds of this instance deleted.',
			labelNames: ['kind'],
		});

		this.claimToReady = new promClient.Histogram({
			name: `${prefix}lease_claim_to_ready_seconds`,
			help: 'Time from the claim of a lease of a kind by this instance to the moment the lease became ready.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		this.handover = new promClient.Histogram({
			name: `${prefix}lease_handover_seconds`,
			help: 'Time from the revoke of a lease of a kind to the moment the lease became ready on its new holder on this instance. Only the first claim after a revoke gives a sample, so a hand-over whose first new holder does not become ready is missing.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		this.parked = new promClient.Counter({
			name: `${prefix}lease_parked_total`,
			help: 'Total number of leases of a kind that left the claim set on this instance, because a start failure used the last start attempt of the kind.',
			labelNames: ['kind'],
		});

		this.renewal = new promClient.Histogram({
			name: `${prefix}lease_renewal_seconds`,
			help: 'Duration of each lease session renewal call of a kind on this instance, failed calls included.',
			labelNames: ['kind'],
			buckets: DURATION_BUCKETS_SECONDS,
		});

		this.renewalFailures = new promClient.Counter({
			name: `${prefix}lease_renewal_failures_total`,
			help: 'Total number of lease session renewal calls of a kind on this instance that threw.',
			labelNames: ['kind'],
		});

		this.errors = new promClient.Counter({
			name: `${prefix}lease_errors_total`,
			help: 'Total number of failed lease engine operations of a kind on this instance by operation: claim-round, held-check, held-check-timeout, fail-safe, holder or release.',
			labelNames: ['kind', 'op'],
		});

		this.initialized = true;
	}

	setLeasesHeld(kind: string, count: number): void {
		if (!this.initialized) return;
		this.leasesHeld.set({ kind }, count);
	}

	setLeasesReady(kind: string, count: number): void {
		if (!this.initialized) return;
		this.leasesReady.set({ kind }, count);
	}

	setLiveSessions(kind: string, count: number): void {
		if (!this.initialized) return;
		this.sessionsLive.set({ kind }, count);
	}

	clearLiveSessions(kind: string): void {
		if (!this.initialized) return;
		this.sessionsLive.remove({ kind });
	}

	recordClaims(kind: string, count: number): void {
		if (!this.initialized) return;
		this.claims.inc({ kind }, count);
	}

	recordSessionLost(kind: string): void {
		if (!this.initialized) return;
		this.sessionsLost.inc({ kind });
	}

	recordFenceCheck(kind: string, result: 'held' | 'refused'): void {
		if (!this.initialized) return;
		this.fenceChecks.inc({ kind, result });
	}

	recordSyncRound(kind: string, result: 'ok' | 'failed' | 'lock-busy'): void {
		if (!this.initialized) return;
		this.syncRounds.inc({ kind, result });
	}

	recordSyncRows(kind: string, rows: { inserted: number; revoked: number; removed: number }): void {
		if (!this.initialized) return;
		this.syncRowsInserted.inc({ kind }, rows.inserted);
		this.syncRowsRevoked.inc({ kind }, rows.revoked);
		this.syncRowsRemoved.inc({ kind }, rows.removed);
	}

	recordClaimToReady(kind: string, seconds: number): void {
		if (!this.initialized) return;
		this.claimToReady.observe({ kind }, seconds);
	}

	recordHandover(kind: string, seconds: number): void {
		if (!this.initialized) return;
		this.handover.observe({ kind }, seconds);
	}

	recordParked(kind: string): void {
		if (!this.initialized) return;
		this.parked.inc({ kind });
	}

	recordRenewal(kind: string, seconds: number, failed: boolean): void {
		if (!this.initialized) return;
		this.renewal.observe({ kind }, seconds);
		if (failed) this.renewalFailures.inc({ kind });
	}

	recordError(kind: string, op: LeaseErrorOp): void {
		if (!this.initialized) return;
		this.errors.inc({ kind, op });
	}
}
