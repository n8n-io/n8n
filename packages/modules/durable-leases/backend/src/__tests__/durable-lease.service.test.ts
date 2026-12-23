import { mockInstance } from '@n8n/backend-test-utils';
import { Logger } from '@n8n/backend-common';
import { LeasesConfig, PrometheusMetricsConfig } from '@n8n/config';
import type { NewLeaseSession } from '@n8n/db';
import {
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { LeaseKind, LeaseKindName } from '@n8n/leases';
import { UnknownLeaseKindError } from '@n8n/leases';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import type { LeaseTransaction } from '../durable-lease.service';
import { DurableLeaseService } from '../durable-lease.service';
import { PrometheusLeaseMetricsService } from '../lease-metrics.service';

describe('DurableLeaseService', () => {
	const validTimings = {
		leaseSeconds: 20,
		renewSeconds: 5,
		renewJitterRatio: 0.1,
		marginSeconds: 5,
		claimPollMs: 2000,
		claimPollJitterRatio: 0.2,
		claimBatch: 25,
		heldLeaseCheckTimeoutMs: 4000,
		backoffBaseSeconds: 5,
		backoffMaxSeconds: 300,
		syncLockSeconds: 30,
		handoverSeconds: 30,
		disarmGraceSeconds: 10,
	};
	const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

	const kindNamed = (name: LeaseKindName): LeaseKind<LeaseTransaction> => ({
		name,
		handler: { hold: vi.fn() },
		source: { listDesired: vi.fn(), pageDesired: vi.fn() },
	});

	let sessions: ReturnType<typeof mockInstance<LeaseSessionRepository>>;
	let leases: ReturnType<typeof mockInstance<LeaseRepository>>;
	let kinds: ReturnType<typeof mockInstance<LeaseKindRepository>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;

	const build = (timings: Partial<typeof validTimings> = {}) => {
		mockInstance(LeasesConfig, { ...validTimings, ...timings });
		return Container.get(DurableLeaseService);
	};

	const insertedSessions = () =>
		sessions.insertSession.mock.calls.map(([inserted]: [NewLeaseSession, unknown]) => inserted);

	beforeEach(() => {
		vi.useFakeTimers();
		Container.reset();
		const logger = mockInstance(Logger);
		logger.scoped.mockReturnValue(logger);
		mockInstance(InstanceSettings, { hostId: 'host-1' });
		kinds = mockInstance(LeaseKindRepository);
		kinds.insertIfMissing.mockResolvedValue();
		leases = mockInstance(LeaseRepository);
		leases.hasClaimableWithoutLocking.mockResolvedValue(false);
		leases.fetchHeldIdsAndTokens.mockResolvedValue([]);
		txRunner = mock<TransactionRunner>();
		Container.set(TransactionRunner, txRunner);
		sessions = mockInstance(LeaseSessionRepository);
		sessions.insertSession.mockResolvedValue();
		sessions.renewLive.mockResolvedValue(true);
		sessions.deleteSession.mockResolvedValue();
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('inserts each session with the instance host and one boot id for the process', async () => {
		const service = build();

		await service.registerKind(kindNamed('kind-a'));
		await service.registerKind(kindNamed('kind-b'));
		await service.stop();

		const [first, second] = insertedSessions();
		expect(first.hostId).toBe('host-1');
		expect(second.hostId).toBe('host-1');
		expect(first.bootId).toMatch(UUID_PATTERN);
		expect(second.bootId).toBe(first.bootId);
	});

	it('deletes the session row of each kind on stop', async () => {
		const service = build();
		await service.registerKind(kindNamed('kind-a'));
		await service.registerKind(kindNamed('kind-b'));
		const insertedIds = insertedSessions().map((inserted) => inserted.id);

		await service.stop();

		expect(insertedIds).toHaveLength(2);
		for (const id of insertedIds) {
			expect(sessions.deleteSession).toHaveBeenCalledWith(id, expect.anything());
		}
	});

	it('rejects a change to a kind that never registered', async () => {
		const service = build();

		await expect(service.changed('test-kind')).rejects.toThrow(UnknownLeaseKindError);
		await expect(service.changed('test-kind', [{ workflowId: 'a' }])).rejects.toThrow(
			UnknownLeaseKindError,
		);
	});

	it('applies a change to keys of a registered kind', async () => {
		const service = build();
		const kind = kindNamed('kind-a');
		vi.mocked(kind.source.listDesired).mockResolvedValue([
			{ key: { workflowId: 'a' }, data: { name: 'a' } },
		]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.insertMissing.mockResolvedValue();
		txRunner.run.mockImplementation(async (ctx, work) => await work(ctx));
		await service.registerKind(kind);

		await expect(service.changed('kind-a', [{ workflowId: 'a' }])).resolves.toBeUndefined();

		expect(leases.insertMissing).toHaveBeenCalledWith(
			'kind-a',
			[expect.objectContaining({ key: { workflowId: 'a' } })],
			expect.anything(),
		);
		await service.stop();
	});

	it('syncs every registered kind that has a source', async () => {
		const service = build();
		const kind = kindNamed('kind-a');
		vi.mocked(kind.source.pageDesired).mockResolvedValue({ specs: [], nextCursor: undefined });
		vi.mocked(kind.source.listDesired).mockResolvedValue([]);
		kinds.takeSyncLock.mockResolvedValue(true);
		kinds.confirmAndExtendSyncLock.mockResolvedValue(true);
		kinds.releaseSyncLock.mockResolvedValue();
		leases.fetchStoredDigests.mockResolvedValue([]);
		leases.fetchRefsAfterId.mockResolvedValue([]);
		txRunner.run.mockImplementation(async (ctx, work) => await work(ctx));
		await service.registerKind(kind);

		const syncing = expect(service.syncAll()).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(1000);
		await syncing;

		expect(kind.source.pageDesired).toHaveBeenCalledWith(undefined, 1000);
		await service.stop();
	});

	it('refuses to build with a renewal longer than a third of lease minus margin', () => {
		expect(() => build({ renewSeconds: 6 })).toThrow(UserError);
	});

	it('states the largest allowed renewal in whole seconds and the settings it comes from', () => {
		expect(() => build({ leaseSeconds: 12, renewSeconds: 3, marginSeconds: 5 })).toThrow(
			'N8N_LEASES_RENEW_SECONDS must be at most 2 seconds, which is N8N_LEASES_LEASE_SECONDS (12) minus N8N_LEASES_MARGIN_SECONDS (5), divided by three, got 3',
		);
	});

	it('names the margin when it leaves no time to renew', () => {
		expect(() => build({ leaseSeconds: 8, renewSeconds: 1, marginSeconds: 10 })).toThrow(
			'N8N_LEASES_MARGIN_SECONDS must be at most 5 seconds, so that N8N_LEASES_LEASE_SECONDS (8) leaves time to renew, got 10',
		);
	});

	it('states the smallest allowed hand-over in whole seconds, counting the renewal jitter', () => {
		expect(() =>
			build({
				handoverSeconds: 25,
				renewSeconds: 5,
				renewJitterRatio: 0.1,
				heldLeaseCheckTimeoutMs: 4000,
				marginSeconds: 5,
			}),
		).toThrow('N8N_LEASES_HANDOVER_SECONDS must be at least 26 seconds');
	});

	it('names both settings and both values when the hand-over is below the disarm grace', () => {
		const attempt = () => build({ handoverSeconds: 30, disarmGraceSeconds: 31 });

		expect(attempt).toThrow(UserError);
		expect(attempt).toThrow('N8N_LEASES_HANDOVER_SECONDS');
		expect(attempt).toThrow('N8N_LEASES_DISARM_GRACE_SECONDS');
		expect(attempt).toThrow('30');
		expect(attempt).toThrow('31');
	});

	it.each([
		['a lease length above the hand-over', { leaseSeconds: 31 }, 'N8N_LEASES_LEASE_SECONDS'],
		[
			'a longest claim poll wait above the shortest renewal wait',
			{ claimPollMs: 3751 },
			'N8N_LEASES_CLAIM_POLL_MS',
		],
		[
			'a held lease check timeout above the shortest renewal wait',
			{ heldLeaseCheckTimeoutMs: 4501 },
			'N8N_LEASES_HELD_CHECK_TIMEOUT_MS',
		],
		[
			'a held lease check timeout of 0',
			{ heldLeaseCheckTimeoutMs: 0 },
			'N8N_LEASES_HELD_CHECK_TIMEOUT_MS',
		],
		[
			'a backoff base above the backoff maximum',
			{ backoffBaseSeconds: 301, backoffMaxSeconds: 300 },
			'N8N_LEASES_BACKOFF_BASE_SECONDS',
		],
		[
			'a hand-over one second below three renewal intervals plus the check timeout and the margin',
			{ handoverSeconds: 23, renewSeconds: 5, renewJitterRatio: 0, marginSeconds: 5 },
			'N8N_LEASES_HANDOVER_SECONDS',
		],
	])('refuses to build with %s and names the setting', (_name, timings, envName) => {
		expect(() => build(timings)).toThrow(UserError);
		expect(() => build(timings)).toThrow(envName);
	});

	it.each([
		['a lease length equal to the hand-over', { leaseSeconds: 30 }],
		['a longest claim poll wait equal to the shortest renewal wait', { claimPollMs: 3750 }],
		[
			'a claim poll equal to the renewal interval when neither wait varies',
			{ claimPollMs: 5000, claimPollJitterRatio: 0, renewJitterRatio: 0 },
		],
		[
			'a held lease check timeout equal to the shortest renewal wait',
			{ heldLeaseCheckTimeoutMs: 4500 },
		],
		[
			'a backoff base equal to the backoff maximum',
			{ backoffBaseSeconds: 300, backoffMaxSeconds: 300 },
		],
		[
			'a hand-over equal to three renewal intervals plus the check timeout and the margin',
			{ handoverSeconds: 24, renewSeconds: 5, renewJitterRatio: 0, marginSeconds: 5 },
		],
		[
			'the default hand-over, renewal and margin',
			{ handoverSeconds: 30, renewSeconds: 5, marginSeconds: 5 },
		],
	])('builds with %s', (_name, timings) => {
		expect(() => build(timings)).not.toThrow();
	});

	it('claims with the injected lease repository for the session of a registered kind', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const service = build();

		await service.registerKind(kindNamed('kind-a'));
		await vi.advanceTimersByTimeAsync(validTimings.claimPollMs * 1.2);
		await service.stop();

		const [inserted] = insertedSessions();
		expect(leases.hasClaimableWithoutLocking).toHaveBeenCalledWith(
			expect.objectContaining({ leaseKind: 'kind-a', claimingSessionId: inserted.id }),
			{},
		);
	});

	describe('metrics', () => {
		afterEach(() => {
			promClient.register.clear();
		});

		it('renews sessions without counting them when lease metrics are off', async () => {
			vi.spyOn(Math, 'random').mockReturnValue(0.5);
			mockInstance(PrometheusMetricsConfig, { includeLeaseMetrics: false });
			const service = build();
			expect(Container.get(PrometheusLeaseMetricsService).enabled).toBe(false);

			await service.registerKind(kindNamed('kind-a'));
			await vi.advanceTimersByTimeAsync(5000);
			await service.stop();

			expect(sessions.renewLive).toHaveBeenCalledOnce();
			expect(sessions.countUnexpired).not.toHaveBeenCalled();
			expect(promClient.register.getMetricsAsArray()).toEqual([]);
		});

		it('starts recording renewals for an existing session when metrics start', async () => {
			vi.spyOn(Math, 'random').mockReturnValue(0.5);
			const service = build();
			sessions.countUnexpired.mockResolvedValue(3);
			await service.registerKind(kindNamed('kind-a'));
			await vi.advanceTimersByTimeAsync(5000);
			expect(sessions.renewLive).toHaveBeenCalledOnce();
			expect(sessions.countUnexpired).not.toHaveBeenCalled();

			mockInstance(PrometheusMetricsConfig, { prefix: 'test_', includeLeaseMetrics: true });
			Container.get(PrometheusLeaseMetricsService).init({ app: mock(), promClient });
			await vi.advanceTimersByTimeAsync(5000);
			await service.stop();

			const output = await promClient.register.metrics();
			expect(output).toContain('test_lease_renewal_seconds_count{kind="kind-a"} 1');
			expect(output).toContain('test_lease_sessions_live{kind="kind-a"} 3');
		});
	});
});
