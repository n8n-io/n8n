import { DEFAULT_EXECUTION_LIMIT_SETTINGS, type ExecutionLimitSettings } from '@n8n/api-types';
import type { LicenseState, Logger } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { Publisher } from '@n8n/backend-services';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import type { ExecutionLimitSettingsStore } from '../execution-limit-settings.store';
import {
	ExecutionLimitsSnapshot,
	REFRESH_INTERVAL_MS,
	type LoadedLimits,
} from '../execution-limits-snapshot';

const SETTINGS: ExecutionLimitSettings = {
	periodUnit: 'week',
	instanceMaxExecutions: 1000,
	defaultProjectMaxExecutions: null,
};

const POLICY = { id: 'policy-1', name: 'Free tier' };
const LIMITED = {
	instance: { periodUnit: 'week', maxExecutions: 1000 },
	project: { periodUnit: 'day', maxExecutions: 50, policy: POLICY },
};
const UNLIMITED = { ...LIMITED, project: null };
const row = (projectId: string, policyId: string, maxExecutions: number | null) => ({
	projectId,
	policyId,
	name: `name-${policyId}`,
	periodUnit: 'day' as const,
	maxExecutions,
});
const PROJECT_POLICIES = [{ ...row('limited', 'policy-1', 50), name: 'Free tier' }];

describe('ExecutionLimitsSnapshot', () => {
	const settingsStore = mock<ExecutionLimitSettingsStore>();
	const assignmentRepository = mock<ExecutionLimitAssignmentRepository>();
	const publisher = mock<Publisher>();
	const licenseState = mock<LicenseState>();
	let snapshot: ExecutionLimitsSnapshot;

	beforeEach(() => {
		vi.resetAllMocks();
		settingsStore.read.mockResolvedValue(SETTINGS);
		assignmentRepository.findAllAssignments.mockResolvedValue(PROJECT_POLICIES);
		publisher.publishCommand.mockResolvedValue();
		licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
		snapshot = new ExecutionLimitsSnapshot(
			settingsStore,
			assignmentRepository,
			publisher,
			licenseState,
			mockLogger(),
		);
	});

	afterEach(() => {
		snapshot.stop();
		vi.useRealTimers();
	});

	it('reads the limits of a project after a load', async () => {
		await snapshot.reload();

		expect(snapshot.read('limited')).toEqual(LIMITED);
		expect(snapshot.read('other')).toEqual(UNLIMITED);
	});

	it('gives only the instance limit to a run with no project', async () => {
		await snapshot.reload();

		expect(snapshot.read(null)).toEqual(UNLIMITED);
	});

	it('has nothing to read until a load succeeds', async () => {
		settingsStore.read.mockRejectedValueOnce(new Error('database is down'));

		await snapshot.reload();
		expect(snapshot.read('limited')).toBeNull();

		await snapshot.reload();
		expect(snapshot.read('limited')).toEqual(LIMITED);
	});

	it('reloads on every refresh interval after the start, until the stop', async () => {
		vi.useFakeTimers();
		await snapshot.start();
		expect(snapshot.read('limited')).toEqual(LIMITED);

		assignmentRepository.findAllAssignments.mockResolvedValue([]);
		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
		expect(snapshot.read('limited')).toEqual(UNLIMITED);

		snapshot.stop();
		assignmentRepository.findAllAssignments.mockResolvedValue(PROJECT_POLICIES);
		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
		expect(snapshot.read('limited')).toEqual(UNLIMITED);
	});

	it.each([
		['settings', () => settingsStore.read],
		['policy', () => assignmentRepository.findAllAssignments],
	])('keeps the loaded limits when a %s read fails', async (_, read) => {
		await snapshot.reload();
		read().mockRejectedValueOnce(new Error('database is down'));

		await snapshot.reload();

		expect(snapshot.read('limited')).toEqual(LIMITED);
	});

	it('loads the changed limits on a reload request', async () => {
		await snapshot.reload();
		settingsStore.read.mockResolvedValue(DEFAULT_EXECUTION_LIMIT_SETTINGS);
		assignmentRepository.findAllAssignments.mockResolvedValue([]);

		await snapshot.reload();

		expect(snapshot.read('limited')).toEqual({ instance: null, project: null });
	});

	it('applies the lowest policy of a project that has several policies', async () => {
		assignmentRepository.findAllAssignments.mockResolvedValue([
			row('limited', 'high', 500),
			row('limited', 'low', 5),
		]);

		await snapshot.reload();

		expect(snapshot.read('limited')?.project).toMatchObject({
			maxExecutions: 5,
			policy: { id: 'low', name: 'name-low' },
		});
	});

	describe('warning for projects with several policies', () => {
		let logger: ReturnType<typeof mock<Logger>>;
		const several = [row('a', 'low', 5), row('a', 'high', 500)];

		beforeEach(() => {
			logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			snapshot = new ExecutionLimitsSnapshot(
				settingsStore,
				assignmentRepository,
				publisher,
				licenseState,
				logger,
			);
		});

		it('logs one time for a list that does not change', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue(several);

			await snapshot.reload();
			await snapshot.reload();
			await snapshot.reload();

			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ projectCount: 1, projectIds: ['a'] }),
			);
		});

		it('logs again when the list changes', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue(several);
			await snapshot.reload();

			assignmentRepository.findAllAssignments.mockResolvedValue([
				...several,
				row('b', 'low', 5),
				row('b', 'high', 500),
			]);
			await snapshot.reload();

			expect(logger.warn).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenLastCalledWith(
				expect.any(String),
				expect.objectContaining({ projectCount: 2, projectIds: ['a', 'b'] }),
			);
		});

		it('does not log for a list with no project that has several policies', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue([row('a', 'low', 5)]);

			await snapshot.reload();

			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('does not log when the list goes back to empty', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue(several);
			await snapshot.reload();
			assignmentRepository.findAllAssignments.mockResolvedValue([]);
			await snapshot.reload();

			expect(logger.warn).toHaveBeenCalledTimes(1);
		});

		it('does not log again when the same projects appear in another order', async () => {
			const projectB = [row('b', 'low', 5), row('b', 'high', 500)];
			assignmentRepository.findAllAssignments.mockResolvedValue([...several, ...projectB]);
			await snapshot.reload();

			assignmentRepository.findAllAssignments.mockResolvedValue([...projectB, ...several]);
			await snapshot.reload();

			expect(logger.warn).toHaveBeenCalledTimes(1);
		});
	});

	describe('readLoaded', () => {
		const scopesOf = (loaded: LoadedLimits | null) => loaded?.limitedScopes;

		it('is null before a load', () => {
			expect(snapshot.readLoaded()).toBeNull();
		});

		it('gives the limit of the instance and of each limited project', async () => {
			await snapshot.reload();

			expect(scopesOf(snapshot.readLoaded())).toEqual([
				{ scope: { type: 'instance' }, limit: { periodUnit: 'week', maxExecutions: 1000 } },
				{
					scope: { type: 'project', projectId: 'limited' },
					limit: { periodUnit: 'day', maxExecutions: 50, policy: POLICY },
				},
			]);

			settingsStore.read.mockResolvedValue(DEFAULT_EXECUTION_LIMIT_SETTINGS);
			assignmentRepository.findAllAssignments.mockResolvedValue([]);
			await snapshot.reload();

			expect(scopesOf(snapshot.readLoaded())).toEqual([]);
		});

		it('leaves out a project whose policy has no maximum', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue([row('open', 'policy-2', null)]);

			await snapshot.reload();

			const loaded = snapshot.readLoaded();
			expect(loaded?.limitOf({ type: 'project', projectId: 'open' })).toBeNull();
			expect(scopesOf(loaded)?.map(({ scope }) => scope.type)).toEqual(['instance']);
			expect(snapshot.read('open')?.project).toBeNull();
		});

		it('gives each project the period of its own policy', async () => {
			assignmentRepository.findAllAssignments.mockResolvedValue([
				{ ...row('daily', 'p1', 5), periodUnit: 'day' },
				{ ...row('monthly', 'p2', 5), periodUnit: 'month' },
			]);

			await snapshot.reload();

			const loaded = snapshot.readLoaded();
			expect(loaded?.limitOf({ type: 'project', projectId: 'daily' })?.periodUnit).toBe('day');
			expect(loaded?.limitOf({ type: 'project', projectId: 'monthly' })?.periodUnit).toBe('month');
		});

		it('gives a new object at each successful load only', async () => {
			await snapshot.reload();
			const first = snapshot.readLoaded();
			expect(snapshot.readLoaded()).toBe(first);

			settingsStore.read.mockRejectedValueOnce(new Error('database is down'));
			await snapshot.reload();
			expect(snapshot.readLoaded()).toBe(first);

			await snapshot.reload();
			expect(snapshot.readLoaded()).not.toBe(first);
			expect(snapshot.readLoaded()).toEqual(first);
		});
	});

	describe('refreshAfterWrite', () => {
		it('reloads this process and tells the other processes to reload', async () => {
			await snapshot.refreshAfterWrite();

			expect(snapshot.read('limited')).toEqual(LIMITED);
			expect(publisher.publishCommand).toHaveBeenCalledExactlyOnceWith({
				command: 'reload-execution-limits',
			});
		});

		it('resolves when the publish fails, because the write already committed', async () => {
			publisher.publishCommand.mockRejectedValue(new Error('redis is down'));

			await expect(snapshot.refreshAfterWrite()).resolves.toBeUndefined();
		});
	});

	it('skips reading from the database and clears loaded limits when unlicensed', async () => {
		await snapshot.reload();
		expect(snapshot.read('limited')).toEqual(LIMITED);
		vi.clearAllMocks();

		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		await snapshot.reload();

		expect(settingsStore.read).not.toHaveBeenCalled();
		expect(assignmentRepository.findAllAssignments).not.toHaveBeenCalled();
		expect(snapshot.read('limited')).toBeNull();
		expect(snapshot.readLoaded()).toBeNull();
	});

	it('loads on the next tick once the license turns on after an unlicensed start', async () => {
		vi.useFakeTimers();
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);

		await snapshot.start();
		expect(settingsStore.read).not.toHaveBeenCalled();
		expect(snapshot.read('limited')).toBeNull();

		licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

		expect(snapshot.read('limited')).toEqual(LIMITED);
	});

	it.each(['reload-execution-limits', 'pubsub-reconnected'])('reloads on %s', (eventName) => {
		const handlers = Container.get(PubSubMetadata)
			.getHandlers()
			.filter(
				(handler) =>
					handler.eventName === eventName &&
					handler.eventHandlerClass.name === 'ExecutionLimitsSnapshot',
			);

		expect(handlers.map(({ methodName, filter }) => ({ methodName, filter }))).toEqual([
			{ methodName: 'reload', filter: undefined },
		]);
	});
});
