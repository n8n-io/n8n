import { ModuleRegistry } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { LeaseMetrics } from '@n8n/leases';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';

@Service()
export class PrometheusLeaseMetricsService implements PrometheusMetricsCollector, LeaseMetrics {
	private initialized = false;

	private leasesHeld!: promClient.Gauge<'kind'>;
	private leasesReady!: promClient.Gauge<'kind'>;
	private sessionsLive!: promClient.Gauge<'kind'>;
	private claims!: promClient.Counter<'kind'>;
	private sessionsLost!: promClient.Counter<'kind'>;
	private fenceChecks!: promClient.Counter<'kind' | 'result'>;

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
}
