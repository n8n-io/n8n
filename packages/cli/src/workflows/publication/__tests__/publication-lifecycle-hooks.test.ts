import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { Person } from '@n8n/db';
import type {
	Role,
	UserRepository,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';
import {
	isUserRequested,
	LIFECYCLE_HOOK_SHUTDOWN_WAIT_MS,
	LIFECYCLE_HOOK_TIMEOUT_MS,
	PublicationLifecycleHooks,
	type LifecycleHookCall,
} from '@/workflows/publication/publication-lifecycle-hooks';

describe('PublicationLifecycleHooks', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const externalHooks = mock<ExternalHooks>();
	const workflowContext = mock<WorkflowHookContextService>();
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const publishHistoryRepository = mock<WorkflowPublishHistoryRepository>();
	const userRepository = mock<UserRepository>();
	const outboxRepository = mock<WorkflowPublicationOutboxRepository>();
	const retryStateRepository = mock<WorkflowPublicationRetryStateRepository>();
	const globalConfig = { generic: { gracefulShutdownTimeout: 30 } } as GlobalConfig;

	const hooks = new PublicationLifecycleHooks(
		logger,
		externalHooks,
		workflowContext,
		workflowRepository,
		workflowHistoryRepository,
		publishHistoryRepository,
		userRepository,
		outboxRepository,
		retryStateRepository,
		globalConfig,
	);

	const user = Object.assign(new Person(), {
		id: 'user-1',
		email: 'ada@n8n.io',
		firstName: 'Ada',
		lastName: 'Lovelace',
		role: { slug: 'global:owner' } as Role,
	});

	const versionNodes = [{ id: 'n-1', name: 'Schedule' }] as WorkflowHistory['nodes'];
	const draftNodes = [{ id: 'n-2', name: 'Draft' }] as WorkflowEntity['nodes'];

	function makeRecord(
		overrides: Partial<WorkflowPublicationOutbox> = {},
	): WorkflowPublicationOutbox {
		return {
			id: 1,
			workflowId: 'wf-1',
			publishedVersionId: 'v-2',
			status: 'in_progress',
			reason: 'publish',
			errorMessage: null,
			createdAt: new Date(),
			updatedAt: new Date(),
			...overrides,
		} as WorkflowPublicationOutbox;
	}

	function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
		return {
			id: 'wf-1',
			name: 'My workflow',
			versionId: 'v-3',
			nodes: draftNodes,
			connections: {},
			isArchived: false,
			active: true,
			activeVersionId: 'v-2',
			activeVersion: { versionId: 'v-2', nodes: versionNodes, connections: {} },
			...overrides,
		} as WorkflowEntity;
	}

	/** Prepares a call and runs it directly, without the dispatch queue. */
	async function fire(prepared: Promise<LifecycleHookCall | undefined>) {
		const call = await prepared;
		await call?.run();
		return call;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		workflowRepository.create.mockImplementation((entity) => entity as WorkflowEntity);
		userRepository.findOne.mockResolvedValue(user);
		externalHooks.run.mockResolvedValue(undefined);
		externalHooks.hasHook.mockReturnValue(true);
		outboxRepository.hasLaterPublishRequest.mockResolvedValue(false);
		retryStateRepository.findUserRequestRetryTarget.mockResolvedValue(null);
	});

	test.each([
		['prepareAfterActivate', 'workflow.afterActivate'],
		['prepareAfterDeactivate', 'workflow.afterDeactivate'],
	] as const)('%s reads nothing when no %s hook is registered', async (method, hook) => {
		externalHooks.hasHook.mockReturnValue(false);

		expect(await hooks[method](makeRecord())).toBeUndefined();

		expect(externalHooks.hasHook).toHaveBeenCalledWith(hook);
		expect(workflowRepository.findOne).not.toHaveBeenCalled();
		expect(retryStateRepository.findUserRequestRetryTarget).not.toHaveBeenCalled();
	});

	test.each([
		['publish', true],
		[undefined, true],
		['transfer', false],
		['reconcile', false],
	] as const)('isUserRequested is %s for a %s record', (reason, expected) => {
		expect(isUserRequested(makeRecord({ reason }))).toBe(expected);
	});

	describe('prepareAfterActivate', () => {
		beforeEach(() => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 10, userId: 'user-1' });
			workflowRepository.findOne.mockResolvedValue(makeWorkflow());
		});

		test('runs workflow.afterActivate with the running version and the publisher', async () => {
			await fire(hooks.prepareAfterActivate(makeRecord()));

			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'activated',
			);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', [
				expect.objectContaining({
					id: 'wf-1',
					active: true,
					activeVersionId: 'v-2',
					nodes: versionNodes,
				}),
				workflowContext,
				{
					id: 'user-1',
					email: 'ada@n8n.io',
					firstName: 'Ada',
					lastName: 'Lovelace',
					role: 'global:owner',
				},
			]);
		});

		test('treats a record from before the reason column as a user publish', async () => {
			await fire(hooks.prepareAfterActivate(makeRecord({ reason: undefined })));

			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', expect.anything());
		});

		test.each(['startup', 'leadership-takeover', 'reconcile', 'transfer'] as const)(
			'skips a %s record, which workflow.activate never sees',
			async (reason) => {
				expect(await hooks.prepareAfterActivate(makeRecord({ reason }))).toBeUndefined();
			},
		);

		test('runs workflow.afterActivate when a retry applies a failed user publish', async () => {
			retryStateRepository.findUserRequestRetryTarget.mockResolvedValue('v-2');

			await fire(hooks.prepareAfterActivate(makeRecord({ reason: 'reconcile' })));

			expect(retryStateRepository.findUserRequestRetryTarget).toHaveBeenCalledWith('wf-1');
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', [
				expect.objectContaining({ id: 'wf-1', activeVersionId: 'v-2' }),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('skips a retry of a version that no failed user request targets', async () => {
			retryStateRepository.findUserRequestRetryTarget.mockResolvedValue('v-1');

			expect(await hooks.prepareAfterActivate(makeRecord({ reason: 'startup' }))).toBeUndefined();
		});

		test('skips a system-authored version', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 10, userId: null });

			expect(await hooks.prepareAfterActivate(makeRecord())).toBeUndefined();
		});

		test('skips a version that a later publish already replaced', async () => {
			workflowRepository.findOne.mockResolvedValue(makeWorkflow({ activeVersionId: 'v-4' }));

			expect(await hooks.prepareAfterActivate(makeRecord())).toBeUndefined();
		});

		// An unpublish and a republish of v-2 came in while v-2 applied.
		test('skips a record that a later publish request replaces', async () => {
			outboxRepository.hasLaterPublishRequest.mockResolvedValue(true);
			const record = makeRecord();

			expect(await hooks.prepareAfterActivate(record)).toBeUndefined();
			expect(outboxRepository.hasLaterPublishRequest).toHaveBeenCalledWith(record);
		});

		test('logs a failure to prepare instead of throwing', async () => {
			workflowRepository.findOne.mockRejectedValue(new Error('connection lost'));

			await expect(hooks.prepareAfterActivate(makeRecord())).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'workflow.afterActivate hook failed, the publication status stays as it is',
				{ workflowId: 'wf-1', outboxId: 1, error: 'connection lost' },
			);
		});
	});

	describe('prepareAfterDeactivate', () => {
		const unpublishedWorkflow = makeWorkflow({
			active: false,
			activeVersionId: null,
			activeVersion: null,
		});

		beforeEach(() => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: 'user-1' });
			workflowRepository.findOne.mockResolvedValue(unpublishedWorkflow);
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				mock<WorkflowHistory>({ versionId: 'v-2', nodes: versionNodes, connections: {} }),
			);
		});

		test('runs workflow.afterDeactivate with the deactivated version and the user', async () => {
			await fire(hooks.prepareAfterDeactivate(makeRecord()));

			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'deactivated',
			);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({
					id: 'wf-1',
					active: false,
					activeVersionId: null,
					activeVersion: null,
					versionId: 'v-2',
					nodes: versionNodes,
				}),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('runs without an actor for a system unpublish', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: null });

			await fire(hooks.prepareAfterDeactivate(makeRecord()));

			expect(userRepository.findOne).not.toHaveBeenCalled();
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ id: 'wf-1' }),
				workflowContext,
				undefined,
			]);
		});

		test('falls back to the draft nodes when the deactivated version was pruned', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(null);

			await fire(hooks.prepareAfterDeactivate(makeRecord()));

			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ nodes: draftNodes }),
				workflowContext,
				expect.anything(),
			]);
		});

		test('uses what the applier loaded when the workflow was deleted in the meantime', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			workflowHistoryRepository.findOneBy.mockResolvedValue(null);
			publishHistoryRepository.findLatestEvent.mockResolvedValue(null);
			const deactivatedVersion = mock<WorkflowHistory>({
				versionId: 'v-2',
				nodes: versionNodes,
				connections: {},
			});

			await fire(
				hooks.prepareAfterDeactivate(makeRecord(), {
					workflow: { ...unpublishedWorkflow, isArchived: true },
					deactivatedVersion,
					unpublishedBy: 'user-1',
				}),
			);

			// The delete also removed the publish history, so the user comes from the applier.
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ id: 'wf-1', versionId: 'v-2', nodes: versionNodes }),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('prefers the publish history over what the applier loaded', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: null });

			await fire(hooks.prepareAfterDeactivate(makeRecord(), { unpublishedBy: 'user-1' }));

			expect(userRepository.findOne).not.toHaveBeenCalled();
		});

		// An archive unpublishes the workflow, and this hook is the signal that its triggers stopped.
		test('runs for an archive of a published workflow', async () => {
			workflowRepository.findOne.mockResolvedValue({ ...unpublishedWorkflow, isArchived: true });

			expect(await hooks.prepareAfterDeactivate(makeRecord())).toBeDefined();
		});

		test('runs with the version of the failed user unpublish when a retry applies it', async () => {
			retryStateRepository.findUserRequestRetryTarget.mockResolvedValue('v-2');
			const retry = makeRecord({ reason: 'reconcile', publishedVersionId: '__unpublish__' });

			await fire(hooks.prepareAfterDeactivate(retry));

			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'deactivated',
			);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ versionId: 'v-2', nodes: versionNodes }),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('skips a workflow that was published again', async () => {
			workflowRepository.findOne.mockResolvedValue(makeWorkflow());

			expect(await hooks.prepareAfterDeactivate(makeRecord())).toBeUndefined();
		});

		test('skips a record that a later publish request replaces', async () => {
			outboxRepository.hasLaterPublishRequest.mockResolvedValue(true);
			const record = makeRecord();

			expect(await hooks.prepareAfterDeactivate(record)).toBeUndefined();
			expect(outboxRepository.hasLaterPublishRequest).toHaveBeenCalledWith(record);
		});

		test('skips a reconcile record without a failed user request', async () => {
			expect(
				await hooks.prepareAfterDeactivate(makeRecord({ reason: 'reconcile' })),
			).toBeUndefined();
		});
	});

	describe('findUnpublishUser', () => {
		test('reads the user of the version that the hook reports', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: 'user-2' });

			expect(await hooks.findUnpublishUser(makeRecord())).toBe('user-2');
			// The record version, not the mapping version: an unpublish can overtake a publish.
			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'deactivated',
			);
		});

		test('reads the version of the failed user unpublish for a retry', async () => {
			retryStateRepository.findUserRequestRetryTarget.mockResolvedValue('v-1');
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: 'user-2' });

			const retry = makeRecord({ reason: 'reconcile', publishedVersionId: '__unpublish__' });

			expect(await hooks.findUnpublishUser(retry)).toBe('user-2');
			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-1',
				'deactivated',
			);
		});

		test('reads nothing when no workflow.afterDeactivate hook is registered', async () => {
			externalHooks.hasHook.mockReturnValue(false);

			expect(await hooks.findUnpublishUser(makeRecord())).toBeNull();
			expect(publishHistoryRepository.findLatestEvent).not.toHaveBeenCalled();
		});

		test('logs a failed read and gives no user, so the unpublish goes on', async () => {
			publishHistoryRepository.findLatestEvent.mockRejectedValue(new Error('db down'));

			expect(await hooks.findUnpublishUser(makeRecord())).toBeNull();
			expect(logger.warn).toHaveBeenCalled();
		});
	});

	describe('dispatch', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		function makeCall(id: number, run: () => Promise<void>): LifecycleHookCall {
			return { hook: 'workflow.afterActivate', record: makeRecord({ id }), run };
		}

		test('runs the calls of one workflow in order, without blocking the caller', async () => {
			const order: number[] = [];
			let releaseFirst = () => {};
			const first = new Promise<void>((resolve) => (releaseFirst = resolve));

			hooks.dispatch(
				makeCall(1, async () => {
					await first;
					order.push(1);
				}),
			);
			const second = vi.fn(async () => {
				order.push(2);
			});
			hooks.dispatch(makeCall(2, second));

			await new Promise(setImmediate);
			expect(second).not.toHaveBeenCalled();

			releaseFirst();
			await vi.waitFor(() => expect(order).toEqual([1, 2]));
		});

		test('runs the next call when a hook does not finish in time', async () => {
			vi.useFakeTimers();
			const second = vi.fn(async () => {});

			hooks.dispatch(makeCall(1, async () => await new Promise<void>(() => {})));
			hooks.dispatch(makeCall(2, second));

			await vi.advanceTimersByTimeAsync(LIFECYCLE_HOOK_TIMEOUT_MS);

			expect(second).toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				`workflow.afterActivate hook did not finish in ${LIFECYCLE_HOOK_TIMEOUT_MS}ms, the next hooks of this workflow run now`,
				{ workflowId: 'wf-1', outboxId: 1 },
			);
		});

		test('logs a hook failure instead of throwing', async () => {
			hooks.dispatch(
				makeCall(1, async () => {
					throw new Error('downstream unreachable');
				}),
			);

			await vi.waitFor(() =>
				expect(logger.warn).toHaveBeenCalledWith(
					'workflow.afterActivate hook failed, the publication status stays as it is',
					{ workflowId: 'wf-1', outboxId: 1, error: 'downstream unreachable' },
				),
			);
		});

		test('logs a hook failure that comes after the timeout', async () => {
			vi.useFakeTimers();
			let fail = (_error: Error) => {};
			hooks.dispatch(
				makeCall(1, async () => await new Promise<void>((_resolve, reject) => (fail = reject))),
			);

			await vi.advanceTimersByTimeAsync(LIFECYCLE_HOOK_TIMEOUT_MS);
			fail(new Error('downstream unreachable'));
			await vi.advanceTimersByTimeAsync(0);

			expect(logger.warn).toHaveBeenCalledWith(
				'workflow.afterActivate hook failed, the publication status stays as it is',
				{ workflowId: 'wf-1', outboxId: 1, error: 'downstream unreachable' },
			);
		});

		test('ignores an undefined call', () => {
			expect(() => hooks.dispatch(undefined)).not.toThrow();
		});
	});

	describe('shutdown', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		function makeCall(workflowId: string, run: () => Promise<void>): LifecycleHookCall {
			return { hook: 'workflow.afterActivate', record: makeRecord({ workflowId }), run };
		}

		test('waits for the queued calls to finish', async () => {
			let release = () => {};
			const running = new Promise<void>((resolve) => (release = resolve));
			const queued = vi.fn(async () => {});
			hooks.dispatch(makeCall('wf-a', async () => await running));
			hooks.dispatch(makeCall('wf-a', queued));

			let done = false;
			const shutdown = hooks.shutdown().then(() => (done = true));
			await new Promise(setImmediate);
			expect(done).toBe(false);

			release();
			await shutdown;
			expect(queued).toHaveBeenCalled();
		});

		test('stops waiting after the timeout and logs the workflows it leaves', async () => {
			vi.useFakeTimers();
			const hang = async () => await new Promise<void>(() => {});
			hooks.dispatch(makeCall('wf-b', hang));
			hooks.dispatch(makeCall('wf-b', hang));

			const shutdown = hooks.shutdown();
			await vi.advanceTimersByTimeAsync(LIFECYCLE_HOOK_SHUTDOWN_WAIT_MS);
			await shutdown;

			expect(logger.warn).toHaveBeenCalledWith(
				'Lifecycle hooks did not finish before shutdown, the queued calls are lost',
				{ workflowIds: expect.arrayContaining(['wf-b']) },
			);
		});

		test('waits for less when the graceful shutdown timeout is short', async () => {
			vi.useFakeTimers();
			globalConfig.generic.gracefulShutdownTimeout = 1;
			hooks.dispatch(makeCall('wf-c', async () => await new Promise<void>(() => {})));

			let done = false;
			const shutdown = hooks.shutdown().then(() => (done = true));
			await vi.advanceTimersByTimeAsync(200);
			await shutdown;

			expect(done).toBe(true);
			globalConfig.generic.gracefulShutdownTimeout = 30;
		});
	});
});
