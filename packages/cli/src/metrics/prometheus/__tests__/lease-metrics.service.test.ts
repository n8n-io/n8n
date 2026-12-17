import type { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { PrometheusLeaseMetricsService } from '../lease-metrics.service';

describe('PrometheusLeaseMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, {
		prefix: 'n8n_',
		includeLeaseMetrics: true,
	});
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });
	const moduleRegistry = mock<ModuleRegistry>();

	let service: PrometheusLeaseMetricsService;

	const names = [
		'n8n_leases_held',
		'n8n_leases_ready',
		'n8n_lease_sessions_live',
		'n8n_lease_claims_total',
		'n8n_lease_sessions_lost_total',
		'n8n_lease_fence_checks_total',
		'n8n_lease_sync_rounds_total',
		'n8n_lease_sync_rows_inserted_total',
		'n8n_lease_sync_rows_revoked_total',
		'n8n_lease_sync_rows_removed_total',
		'n8n_lease_claim_to_ready_seconds',
		'n8n_lease_handover_seconds',
		'n8n_lease_parked_total',
		'n8n_lease_renewal_seconds',
		'n8n_lease_renewal_failures_total',
		'n8n_lease_errors_total',
	];

	const rows = { inserted: 1, revoked: 1, removed: 1 };

	const value = async (name: string, kind: string) => {
		const metric = await promClient.register.getSingleMetric(name)?.get();
		return metric?.values.find((v) => v.labels.kind === kind)?.value;
	};

	beforeEach(() => {
		promClient.register.clear();
		vi.clearAllMocks();
		Object.assign(config, { prefix: 'n8n_', includeLeaseMetrics: true });
		Object.assign(instanceSettings, { instanceType: 'main' });
		moduleRegistry.isActive.mockReturnValue(true);
		service = new PrometheusLeaseMetricsService(config, instanceSettings, moduleRegistry);
	});

	afterEach(() => {
		promClient.register.clear();
	});

	describe('enabled', () => {
		it('is true when opted in, on a main instance, with the module active', () => {
			expect(service.enabled).toBe(true);
		});

		it('is false when not opted in', () => {
			config.includeLeaseMetrics = false;
			expect(service.enabled).toBe(false);
		});

		it.each(['worker', 'webhook'])('is false on a %s instance', (instanceType) => {
			Object.assign(instanceSettings, { instanceType });
			expect(service.enabled).toBe(false);
		});

		it('is false when the module is not active', () => {
			moduleRegistry.isActive.mockReturnValue(false);
			expect(service.enabled).toBe(false);
		});
	});

	describe('before init', () => {
		it('is not recording', () => {
			expect(service.recording).toBe(false);
		});

		it('creates no metric and does not throw when a method is called', () => {
			expect(() => {
				service.setLeasesHeld('test-kind', 1);
				service.setLeasesReady('test-kind', 1);
				service.setLiveSessions('test-kind', 1);
				service.clearLiveSessions('test-kind');
				service.recordClaims('test-kind', 1);
				service.recordSessionLost('test-kind');
				service.recordFenceCheck('test-kind', 'held');
				service.recordSyncRound('test-kind', 'ok');
				service.recordSyncRows('test-kind', rows);
				service.recordClaimToReady('test-kind', 1);
				service.recordHandover('test-kind', 1);
				service.recordParked('test-kind');
				service.recordRenewal('test-kind', 1, true);
				service.recordError('test-kind', 'holder');
			}).not.toThrow();

			expect(promClient.register.getMetricsAsArray()).toEqual([]);
		});
	});

	describe('init', () => {
		it('is recording after init', () => {
			service.init();

			expect(service.recording).toBe(true);
		});

		it('registers exactly the sixteen metrics with the configured prefix', () => {
			Object.assign(config, { prefix: 'custom_' });

			service.init();

			const registered = promClient.register.getMetricsAsArray().map((metric) => metric.name);
			expect(registered.sort()).toEqual(
				names.map((name) => name.replace(/^n8n_/, 'custom_')).sort(),
			);
		});

		it('labels each metric with the kind, the fence checks and sync rounds also with the result, and the errors also with the operation', async () => {
			service.init();
			service.setLeasesHeld('test-kind', 1);
			service.setLeasesReady('test-kind', 1);
			service.setLiveSessions('test-kind', 1);
			service.recordClaims('test-kind', 1);
			service.recordSessionLost('test-kind');
			service.recordFenceCheck('test-kind', 'held');
			service.recordSyncRound('test-kind', 'ok');
			service.recordSyncRows('test-kind', rows);
			service.recordClaimToReady('test-kind', 1);
			service.recordHandover('test-kind', 1);
			service.recordParked('test-kind');
			service.recordRenewal('test-kind', 1, true);
			service.recordError('test-kind', 'holder');

			const metrics = await promClient.register.getMetricsAsJSON();
			const labelSets = (values: Array<{ labels: Record<string, unknown> }>) => [
				...new Set(
					values.map(({ labels }) => {
						const { le: _le, ...rest } = labels;
						return JSON.stringify(rest);
					}),
				),
			];
			expect(
				Object.fromEntries(
					metrics.map(({ name, values }) => [
						name,
						labelSets(values).map((set) => JSON.parse(set)),
					]),
				),
			).toEqual({
				...Object.fromEntries(names.map((name) => [name, [{ kind: 'test-kind' }]])),
				n8n_lease_fence_checks_total: [{ kind: 'test-kind', result: 'held' }],
				n8n_lease_sync_rounds_total: [{ kind: 'test-kind', result: 'ok' }],
				n8n_lease_errors_total: [{ kind: 'test-kind', op: 'holder' }],
			});
		});
	});

	describe('recording', () => {
		beforeEach(() => {
			service.init();
		});

		it('sets the held leases of a kind', async () => {
			service.setLeasesHeld('kind-a', 3);
			service.setLeasesHeld('kind-a', 2);
			service.setLeasesHeld('kind-b', 5);

			expect(await value('n8n_leases_held', 'kind-a')).toBe(2);
			expect(await value('n8n_leases_held', 'kind-b')).toBe(5);
		});

		it('sets the ready leases of a kind', async () => {
			service.setLeasesReady('kind-a', 3);
			service.setLeasesReady('kind-a', 2);
			service.setLeasesReady('kind-b', 5);

			expect(await value('n8n_leases_ready', 'kind-a')).toBe(2);
			expect(await value('n8n_leases_ready', 'kind-b')).toBe(5);
		});

		it('sets the live sessions of a kind', async () => {
			service.setLiveSessions('kind-a', 4);
			service.setLiveSessions('kind-a', 3);

			expect(await value('n8n_lease_sessions_live', 'kind-a')).toBe(3);
		});

		it('removes the live sessions of a kind and keeps the other kinds', async () => {
			service.setLiveSessions('kind-a', 3);
			service.setLiveSessions('kind-b', 2);
			service.clearLiveSessions('kind-a');

			expect(await value('n8n_lease_sessions_live', 'kind-a')).toBeUndefined();
			expect(await value('n8n_lease_sessions_live', 'kind-b')).toBe(2);
		});

		it('adds the claimed leases of a kind', async () => {
			service.recordClaims('kind-a', 2);
			service.recordClaims('kind-a', 3);
			service.recordClaims('kind-b', 1);

			expect(await value('n8n_lease_claims_total', 'kind-a')).toBe(5);
			expect(await value('n8n_lease_claims_total', 'kind-b')).toBe(1);
		});

		it('counts each lost session of a kind', async () => {
			service.recordSessionLost('kind-a');
			service.recordSessionLost('kind-a');

			expect(await value('n8n_lease_sessions_lost_total', 'kind-a')).toBe(2);
		});

		it('counts the fence checks of a kind by result', async () => {
			service.recordFenceCheck('kind-a', 'held');
			service.recordFenceCheck('kind-a', 'held');
			service.recordFenceCheck('kind-a', 'refused');
			service.recordFenceCheck('kind-b', 'refused');

			const metric = await promClient.register
				.getSingleMetric('n8n_lease_fence_checks_total')
				?.get();
			expect(metric?.values.map(({ labels, value }) => ({ labels, value }))).toEqual(
				expect.arrayContaining([
					{ labels: { kind: 'kind-a', result: 'held' }, value: 2 },
					{ labels: { kind: 'kind-a', result: 'refused' }, value: 1 },
					{ labels: { kind: 'kind-b', result: 'refused' }, value: 1 },
				]),
			);
			expect(metric?.values).toHaveLength(3);
		});

		it('counts the sync rounds of a kind by result', async () => {
			service.recordSyncRound('kind-a', 'ok');
			service.recordSyncRound('kind-a', 'ok');
			service.recordSyncRound('kind-a', 'failed');
			service.recordSyncRound('kind-b', 'lock-busy');

			const metric = await promClient.register
				.getSingleMetric('n8n_lease_sync_rounds_total')
				?.get();
			expect(metric?.values.map(({ labels, value }) => ({ labels, value }))).toEqual(
				expect.arrayContaining([
					{ labels: { kind: 'kind-a', result: 'ok' }, value: 2 },
					{ labels: { kind: 'kind-a', result: 'failed' }, value: 1 },
					{ labels: { kind: 'kind-b', result: 'lock-busy' }, value: 1 },
				]),
			);
			expect(metric?.values).toHaveLength(3);
		});

		it('adds the rows that sync inserted, revoked and removed for a kind', async () => {
			service.recordSyncRows('kind-a', { inserted: 3, revoked: 2, removed: 1 });
			service.recordSyncRows('kind-a', { inserted: 1, revoked: 0, removed: 4 });
			service.recordSyncRows('kind-b', { inserted: 7, revoked: 0, removed: 0 });

			expect(await value('n8n_lease_sync_rows_inserted_total', 'kind-a')).toBe(4);
			expect(await value('n8n_lease_sync_rows_revoked_total', 'kind-a')).toBe(2);
			expect(await value('n8n_lease_sync_rows_removed_total', 'kind-a')).toBe(5);
			expect(await value('n8n_lease_sync_rows_inserted_total', 'kind-b')).toBe(7);
		});

		it.each([
			['claim to ready', 'n8n_lease_claim_to_ready_seconds', 'recordClaimToReady'],
			['hand-over', 'n8n_lease_handover_seconds', 'recordHandover'],
		] as const)('observes the %s time of a kind in seconds', async (_label, name, method) => {
			service[method]('kind-a', 0.3);
			service[method]('kind-a', 120);

			const metric = await promClient.register.getSingleMetric(name)?.get();
			const sample = (metricName: string, le?: number) =>
				metric?.values.find(
					(v) =>
						'metricName' in v &&
						v.metricName === metricName &&
						v.labels.kind === 'kind-a' &&
						(le === undefined || v.labels.le === le),
				)?.value;
			expect(sample(`${name}_count`)).toBe(2);
			expect(sample(`${name}_sum`)).toBeCloseTo(120.3);
			expect(sample(`${name}_bucket`, 0.5)).toBe(1);
			expect(sample(`${name}_bucket`, 600)).toBe(2);
		});

		it('counts each parked lease of a kind', async () => {
			service.recordParked('kind-a');
			service.recordParked('kind-a');

			expect(await value('n8n_lease_parked_total', 'kind-a')).toBe(2);
		});

		it('observes every renewal of a kind and counts only the failed ones', async () => {
			service.recordRenewal('kind-a', 0.02, false);
			service.recordRenewal('kind-a', 3, true);

			const metric = await promClient.register.getSingleMetric('n8n_lease_renewal_seconds')?.get();
			const sample = (metricName: string) =>
				metric?.values.find(
					(v) => 'metricName' in v && v.metricName === metricName && v.labels.kind === 'kind-a',
				)?.value;
			expect(sample('n8n_lease_renewal_seconds_count')).toBe(2);
			expect(sample('n8n_lease_renewal_seconds_sum')).toBeCloseTo(3.02);
			expect(await value('n8n_lease_renewal_failures_total', 'kind-a')).toBe(1);
		});

		it('counts the errors of a kind by operation', async () => {
			service.recordError('kind-a', 'claim-round');
			service.recordError('kind-a', 'claim-round');
			service.recordError('kind-a', 'release');
			service.recordError('kind-b', 'fail-safe');

			const metric = await promClient.register.getSingleMetric('n8n_lease_errors_total')?.get();
			expect(metric?.values.map(({ labels, value }) => ({ labels, value }))).toEqual(
				expect.arrayContaining([
					{ labels: { kind: 'kind-a', op: 'claim-round' }, value: 2 },
					{ labels: { kind: 'kind-a', op: 'release' }, value: 1 },
					{ labels: { kind: 'kind-b', op: 'fail-safe' }, value: 1 },
				]),
			);
			expect(metric?.values).toHaveLength(3);
		});
	});
});
