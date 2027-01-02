import type { Logger } from '@n8n/backend-common';
import type {
	OperationContext,
	TransactionRunner,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
} from '@n8n/db';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import type { ErrorReporter } from 'n8n-core';
import { WebhookPathTakenError, WorkflowActivationError } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { ActivationErrorsService } from '@/activation-errors.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type {
	LifecycleHookCall,
	PublicationLifecycleHooks,
} from '@/workflows/publication/publication-lifecycle-hooks';
import type { Push } from '@/push';
import type {
	PublicationResult,
	TriggerPublicationStatus,
} from '@/workflows/publication/publication-result';
import { PublicationStatusReporter } from '@/workflows/publication/publication-status-reporter';
import { TriggerNodeIdTooLongError } from '@/workflows/publication/trigger-node-id-too-long.error';
import { WorkflowPushNotifier } from '@/workflows/workflow-push-notifier.service';
import type { WorkflowSharingService, Publisher } from '@n8n/backend-services';

describe('PublicationStatusReporter', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	const errorReporter = mock<ErrorReporter>();
	const outboxRepository = mock<WorkflowPublicationOutboxRepository>();
	const retryStateRepository = mock<WorkflowPublicationRetryStateRepository>();
	const transactionRunner = mock<TransactionRunner>();
	const activationErrorsService = mock<ActivationErrorsService>();
	const push = mock<Push>();
	const publisher = mock<Publisher>();
	const triggerStatusRepository = mock<WorkflowPublicationTriggerStatusRepository>();
	const operationContext: OperationContext = {};
	const workflowSharingService = mock<WorkflowSharingService>();
	const workflowPushNotifier = new WorkflowPushNotifier(push, workflowSharingService);
	const lifecycleHooks = mock<PublicationLifecycleHooks>();

	const reporter = new PublicationStatusReporter(
		logger,
		errorReporter,
		outboxRepository,
		retryStateRepository,
		transactionRunner,
		activationErrorsService,
		publisher,
		triggerStatusRepository,
		workflowPushNotifier,
		lifecycleHooks,
	);

	function makeRecord(
		overrides: Partial<WorkflowPublicationOutbox> = {},
	): WorkflowPublicationOutbox {
		return {
			id: 1,
			workflowId: 'wf-1',
			publishedVersionId: 'v-2',
			status: 'in_progress',
			errorMessage: null,
			createdAt: new Date(),
			updatedAt: new Date('2026-01-01T00:00:00.123Z'),
			...overrides,
		} as WorkflowPublicationOutbox;
	}

	const claim = expect.objectContaining({ id: 1, updatedAt: new Date('2026-01-01T00:00:00.123Z') });
	const userIds = ['user-1', 'user-2'];

	beforeEach(() => {
		vi.clearAllMocks();
		outboxRepository.markCompleted.mockResolvedValue(undefined);
		outboxRepository.markFailed.mockResolvedValue(undefined);
		outboxRepository.markPartialSuccess.mockResolvedValue(undefined);
		retryStateRepository.suppressRetry.mockResolvedValue(undefined);
		retryStateRepository.clearRetrySuppression.mockResolvedValue(undefined);
		activationErrorsService.deregister.mockResolvedValue(undefined);
		activationErrorsService.register.mockResolvedValue(undefined);
		triggerStatusRepository.replaceForWorkflow.mockResolvedValue(undefined);
		publisher.publishCommand.mockResolvedValue(undefined);
		workflowSharingService.getUserIdsWithAccessToWorkflowSafe.mockResolvedValue(userIds);
		transactionRunner.run.mockImplementation(
			async (_context, runInTransaction) => await runInTransaction(operationContext),
		);
	});

	test('completed writes trigger rows, marks the record completed, and clears activation errors', async () => {
		await reporter.report(makeRecord(), {
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'Webhook', status: 'activated', triggerKind: 'persisted' },
				{ nodeId: 'b', nodeName: 'Schedule', status: 'activated', triggerKind: 'in-memory' },
			],
		});

		expect(triggerStatusRepository.replaceForWorkflow).toHaveBeenCalledWith(
			'wf-1',
			[
				{
					nodeId: 'a',
					versionId: 'v-2',
					status: 'activated',
					triggerKind: 'persisted',
					errorMessage: null,
				},
				{
					nodeId: 'b',
					versionId: 'v-2',
					status: 'activated',
					triggerKind: 'in-memory',
					errorMessage: null,
				},
			],
			operationContext,
		);
		expect(outboxRepository.markCompleted).toHaveBeenCalledWith(claim, operationContext, undefined);
		expect(retryStateRepository.clearRetrySuppression).toHaveBeenCalledWith(
			'wf-1',
			operationContext,
		);
		expect(activationErrorsService.deregister).toHaveBeenCalledWith('wf-1');
		expect(outboxRepository.markFailed).not.toHaveBeenCalled();
		expect(workflowSharingService.getUserIdsWithAccessToWorkflowSafe).toHaveBeenCalledWith('wf-1');
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowActivated',
				data: { workflowId: 'wf-1', activeVersionId: 'v-2' },
			},
			userIds,
		);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: {
				type: 'workflowActivated',
				data: { workflowId: 'wf-1', activeVersionId: 'v-2' },
			},
		});
	});

	describe('lifecycle hooks', () => {
		const activated: TriggerPublicationStatus = {
			nodeId: 'a',
			nodeName: 'Schedule',
			status: 'activated',
			triggerKind: 'in-memory',
		};

		const call = mock<LifecycleHookCall>();

		beforeEach(() => {
			lifecycleHooks.prepareAfterActivate.mockResolvedValue(call);
			lifecycleHooks.prepareAfterDeactivate.mockResolvedValue(call);
		});

		/** The hook reads the retry note, so it is prepared before completing; it runs after. */
		function expectPreparedBeforeAndDispatchedAfter(
			prepare: { mock: { invocationCallOrder: number[] } },
			terminalWrite: { mock: { invocationCallOrder: number[] } },
		) {
			expect(lifecycleHooks.dispatch).toHaveBeenCalledWith(call);
			expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
				terminalWrite.mock.invocationCallOrder[0],
			);
			expect(terminalWrite.mock.invocationCallOrder[0]).toBeLessThan(
				lifecycleHooks.dispatch.mock.invocationCallOrder[0],
			);
		}

		test('completed prepares workflow.afterActivate and dispatches it once the record is completed', async () => {
			const record = makeRecord();
			await reporter.report(record, { type: 'completed', triggerStatuses: [activated] });

			expect(lifecycleHooks.prepareAfterActivate).toHaveBeenCalledWith(record);
			expectPreparedBeforeAndDispatchedAfter(
				lifecycleHooks.prepareAfterActivate,
				outboxRepository.markCompleted,
			);
			expect(lifecycleHooks.prepareAfterDeactivate).not.toHaveBeenCalled();
		});

		test('partial prepares workflow.afterActivate, because the version stays published', async () => {
			const record = makeRecord();
			await reporter.report(record, {
				type: 'partial',
				triggerStatuses: [
					activated,
					{
						nodeId: 'b',
						nodeName: 'Broken',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'boom',
					},
				],
				error: new Error('boom'),
			});

			expect(lifecycleHooks.prepareAfterActivate).toHaveBeenCalledWith(record);
			expectPreparedBeforeAndDispatchedAfter(
				lifecycleHooks.prepareAfterActivate,
				outboxRepository.markPartialSuccess,
			);
		});

		test('unpublished prepares workflow.afterDeactivate and dispatches it once the record is completed', async () => {
			const record = makeRecord();
			const result: PublicationResult = { type: 'unpublished' };
			await reporter.report(record, result);

			expect(lifecycleHooks.prepareAfterDeactivate).toHaveBeenCalledWith(record, result);
			expectPreparedBeforeAndDispatchedAfter(
				lifecycleHooks.prepareAfterDeactivate,
				outboxRepository.markCompleted,
			);
			expect(lifecycleHooks.prepareAfterActivate).not.toHaveBeenCalled();
		});

		test.each<PublicationResult>([
			{ type: 'failed', error: new Error('registration failed') },
			{ type: 'version-missing' },
			{ type: 'skipped', reason: 'workflow-not-found' },
		])('$type runs no lifecycle hook', async (result) => {
			await reporter.report(makeRecord(), result);

			expect(lifecycleHooks.prepareAfterActivate).not.toHaveBeenCalled();
			expect(lifecycleHooks.prepareAfterDeactivate).not.toHaveBeenCalled();
			expect(lifecycleHooks.dispatch).not.toHaveBeenCalledWith(expect.anything());
		});

		test.each<PublicationResult>([
			{ type: 'completed', triggerStatuses: [activated] },
			{ type: 'unpublished' },
		])(
			'$type dispatches the hook when clearing the activation errors fails after the commit',
			async (result) => {
				activationErrorsService.deregister.mockRejectedValueOnce(new Error('LOADING'));

				await expect(reporter.report(makeRecord(), result)).rejects.toThrow('LOADING');

				expect(lifecycleHooks.dispatch).toHaveBeenCalledWith(call);
			},
		);
	});

	describe('external teardown failures', () => {
		const failure = { nodeName: 'Trello Trigger', error: new Error('remote unreachable') };

		test('unpublished still completes the record, recording the failures as a warning', async () => {
			await reporter.report(makeRecord(), { type: 'unpublished', teardownFailures: [failure] });

			expect(outboxRepository.markCompleted).toHaveBeenCalledWith(
				claim,
				operationContext,
				'External webhook deregistration failed for: "Trello Trigger": remote unreachable',
			);
			expect(outboxRepository.markFailed).not.toHaveBeenCalled();
			expect(push.sendToUsers).toHaveBeenCalledWith(
				{
					type: 'workflowDeactivated',
					data: { workflowId: 'wf-1' },
				},
				userIds,
			);
		});

		test('unpublished reports the abandoned deregistrations once, at error level', async () => {
			await reporter.report(makeRecord(), { type: 'unpublished', teardownFailures: [failure] });

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({
					message:
						'External webhook deregistration failed for: "Trello Trigger": remote unreachable',
					level: 'error',
					cause: failure.error,
				}),
				{ shouldBeLogged: true },
			);
		});

		test('partial reports the abandoned deregistrations alongside the activation failures', async () => {
			await reporter.report(makeRecord(), {
				type: 'partial',
				triggerStatuses: [
					{ nodeId: 'a', nodeName: 'Schedule', status: 'activated', triggerKind: 'in-memory' },
					{
						nodeId: 'b',
						nodeName: 'Broken',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'boom',
					},
				],
				error: new Error('boom'),
				teardownFailures: [failure],
			});

			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({
					message:
						'External webhook deregistration failed for: "Trello Trigger": remote unreachable',
				}),
				{ shouldBeLogged: true },
			);
			expect(outboxRepository.markPartialSuccess).toHaveBeenCalled();
		});

		test('failed reports the abandoned deregistrations alongside the activation error', async () => {
			const activationError = new Error('registration failed');
			await reporter.report(makeRecord(), {
				type: 'failed',
				error: activationError,
				teardownFailures: [failure],
			});

			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({
					message:
						'External webhook deregistration failed for: "Trello Trigger": remote unreachable',
				}),
				{ shouldBeLogged: true },
			);
			// The activation error stays the record's failure and its own report.
			expect(errorReporter.error).toHaveBeenCalledWith(activationError, { shouldBeLogged: true });
			expect(outboxRepository.markFailed).toHaveBeenCalledWith(
				claim,
				'registration failed',
				operationContext,
			);
			expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				operationContext,
			);
		});

		test('completed still completes the record and reports, keeping the activation push', async () => {
			await reporter.report(makeRecord(), {
				type: 'completed',
				triggerStatuses: [
					{ nodeId: 'a', nodeName: 'Schedule', status: 'activated', triggerKind: 'in-memory' },
				],
				teardownFailures: [failure],
			});

			expect(outboxRepository.markCompleted).toHaveBeenCalledWith(
				claim,
				operationContext,
				'External webhook deregistration failed for: "Trello Trigger": remote unreachable',
			);
			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			expect(push.sendToUsers).toHaveBeenCalledWith(
				{
					type: 'workflowActivated',
					data: { workflowId: 'wf-1', activeVersionId: 'v-2' },
				},
				userIds,
			);
		});
	});

	test('unpublished clears trigger rows, marks the record completed, clears errors, and pushes deactivation', async () => {
		await reporter.report(makeRecord(), { type: 'unpublished' });

		expect(triggerStatusRepository.replaceForWorkflow).toHaveBeenCalledWith(
			'wf-1',
			[],
			operationContext,
		);
		expect(outboxRepository.markCompleted).toHaveBeenCalledWith(claim, operationContext, undefined);
		expect(retryStateRepository.clearRetrySuppression).toHaveBeenCalledWith(
			'wf-1',
			operationContext,
		);
		expect(activationErrorsService.deregister).toHaveBeenCalledWith('wf-1');
		expect(outboxRepository.markFailed).not.toHaveBeenCalled();
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowDeactivated',
				data: { workflowId: 'wf-1' },
			},
			userIds,
		);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: { type: 'workflowDeactivated', data: { workflowId: 'wf-1' } },
		});
	});

	test.each([
		{ reason: 'workflow-not-found' as const, message: 'Workflow not found' },
		{ reason: 'node-ids-healed' as const, message: 'healed' },
		{ reason: 'superseded' as const, message: 'superseded' },
	])(
		'skipped ($reason) completes the record, clears activation errors, and logs its own reason',
		async ({ reason, message }) => {
			await reporter.report(makeRecord(), { type: 'skipped', reason });

			expect(outboxRepository.markCompleted).toHaveBeenCalledWith(
				claim,
				operationContext,
				undefined,
			);
			expect(retryStateRepository.clearRetrySuppression).toHaveBeenCalledWith(
				'wf-1',
				operationContext,
			);
			expect(activationErrorsService.deregister).toHaveBeenCalledWith('wf-1');
			expect(outboxRepository.markFailed).not.toHaveBeenCalled();
			expect(push.sendToUsers).not.toHaveBeenCalled();
			expect(publisher.publishCommand).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining(message),
				expect.objectContaining({ workflowId: 'wf-1' }),
			);
		},
	);

	test('version-missing marks the record failed without reporting an error', async () => {
		await reporter.report(makeRecord(), { type: 'version-missing' });

		expect(retryStateRepository.suppressRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
		expect(outboxRepository.markFailed).toHaveBeenCalledWith(
			claim,
			'Published version not found',
			operationContext,
		);
		expect(errorReporter.error).not.toHaveBeenCalled();
		expect(activationErrorsService.deregister).not.toHaveBeenCalled();
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: 'Published version not found' },
			},
			userIds,
		);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: {
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: 'Published version not found' },
			},
		});
	});

	test('failed reports the error and marks the record failed with its message', async () => {
		const error = new Error('registration failed');

		await reporter.report(makeRecord(), { type: 'failed', error });

		expect(triggerStatusRepository.replaceForWorkflow).not.toHaveBeenCalled();
		expect(errorReporter.error).toHaveBeenCalledWith(error, { shouldBeLogged: true });
		expect(outboxRepository.markFailed).toHaveBeenCalledWith(
			claim,
			'registration failed',
			operationContext,
		);
		expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
		expect(outboxRepository.markCompleted).not.toHaveBeenCalled();
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: 'registration failed' },
			},
			userIds,
		);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: {
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: 'registration failed' },
			},
		});
	});

	test.each([
		['publish', true],
		['reconcile', false],
		['transfer', false],
	] as const)(
		'failed %s record marks the retry note as from a user request: %s',
		async (reason, marked) => {
			await reporter.report(makeRecord({ reason }), {
				type: 'failed',
				error: new Error('registration failed'),
			});

			if (marked) {
				expect(retryStateRepository.markFromUserRequest).toHaveBeenCalledWith(
					'wf-1',
					'v-2',
					operationContext,
				);
			} else {
				expect(retryStateRepository.markFromUserRequest).not.toHaveBeenCalled();
			}
		},
	);

	// An expected denial: the record must still fail and the UI must still be told,
	// but it is not a fault to report.
	test('failed by policy marks the record failed without reporting a fault', async () => {
		const error = new PolicyViolationError([
			{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked by policy' },
		]);

		await reporter.report(makeRecord(), { type: 'failed', error });

		expect(errorReporter.error).not.toHaveBeenCalled();
		expect(outboxRepository.markFailed).toHaveBeenCalledWith(
			claim,
			error.message,
			operationContext,
		);
		expect(retryStateRepository.suppressRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: error.message },
			},
			userIds,
		);
	});

	test('failed with trigger state writes rows before marking failed', async () => {
		const error = new Error('cron unavailable');

		await reporter.report(makeRecord(), {
			type: 'failed',
			error,
			nodeId: 'b',
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{ nodeId: 'a', nodeName: 'Webhook', status: 'activated', triggerKind: 'persisted' },
					{
						nodeId: 'b',
						nodeName: 'Schedule',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'cron unavailable',
					},
				],
			},
		});

		expect(triggerStatusRepository.replaceForWorkflow).toHaveBeenCalledWith(
			'wf-1',
			[
				{
					nodeId: 'a',
					versionId: 'v-2',
					status: 'activated',
					triggerKind: 'persisted',
					errorMessage: null,
				},
				{
					nodeId: 'b',
					versionId: 'v-2',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'cron unavailable',
				},
			],
			operationContext,
		);
		expect(outboxRepository.markFailed).toHaveBeenCalledWith(
			claim,
			'cron unavailable',
			operationContext,
		);
		expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: 'cron unavailable', nodeId: 'b' },
			},
			userIds,
		);
	});

	test.each(['v-1', 'v-2'])(
		'preserves running %s trigger rows while reporting a refused request',
		async (versionId) => {
			const error = new UserError('Credential access changed');
			await reporter.report(makeRecord(), {
				type: 'failed',
				error,
				triggerState: {
					versionId,
					triggerStatuses: [
						{ nodeId: 'a', nodeName: 'Live', status: 'activated', triggerKind: 'in-memory' },
						{
							nodeId: 'c',
							nodeName: 'Missing',
							status: 'failed',
							triggerKind: 'in-memory',
							errorMessage: 'Trigger is not registered',
						},
					],
				},
			});

			expect(triggerStatusRepository.replaceForWorkflow).toHaveBeenCalledWith(
				'wf-1',
				[
					{
						nodeId: 'a',
						versionId,
						status: 'activated',
						triggerKind: 'in-memory',
						errorMessage: null,
					},
					{
						nodeId: 'c',
						versionId,
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'Trigger is not registered',
					},
				],
				operationContext,
			);
			expect(outboxRepository.markFailed).toHaveBeenCalledWith(
				claim,
				error.message,
				operationContext,
			);
			expect(retryStateRepository.suppressRetry).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				operationContext,
			);
			expect(push.sendToUsers).toHaveBeenCalledWith(
				{
					type: 'workflowFailedToActivate',
					data: { workflowId: 'wf-1', errorMessage: error.message },
				},
				userIds,
			);
		},
	);

	test('failed with several failed triggers pushes no nodeId', async () => {
		const errorMessage =
			'Triggers failed to activate: "Schedule": cron unavailable; "Cron": bad cron';

		await reporter.report(makeRecord(), {
			type: 'failed',
			error: new Error(errorMessage),
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'b',
						nodeName: 'Schedule',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'cron unavailable',
					},
					{
						nodeId: 'c',
						nodeName: 'Cron',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'bad cron',
					},
				],
			},
		});

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{ type: 'workflowFailedToActivate', data: { workflowId: 'wf-1', errorMessage } },
			userIds,
		);
	});

	test('failed for one oversized trigger pushes that trigger node id', async () => {
		const error = new TriggerNodeIdTooLongError([{ id: 'too-long', name: 'Long' }]);

		await reporter.report(makeRecord(), {
			type: 'failed',
			error,
			nodeId: 'too-long',
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'fitting',
						nodeName: 'Fitting',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: error.message,
					},
				],
			},
		});

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: error.message, nodeId: 'too-long' },
			},
			userIds,
		);
	});

	test('failed for several oversized triggers pushes no node id', async () => {
		const error = new TriggerNodeIdTooLongError([
			{ id: 'first-long', name: 'First' },
			{ id: 'second-long', name: 'Second' },
		]);

		await reporter.report(makeRecord(), {
			type: 'failed',
			error,
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'fitting',
						nodeName: 'Fitting',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: error.message,
					},
				],
			},
		});

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: error.message },
			},
			userIds,
		);
	});

	test.each([
		{
			cause: 'policy',
			error: new PolicyViolationError([
				{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked by policy' },
			]),
		},
		{ cause: 'credential access', error: new UserError('Credential access changed') },
	])('failed by $cause with one failed row pushes no nodeId', async ({ error }) => {
		await reporter.report(makeRecord(), {
			type: 'failed',
			error,
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'b',
						nodeName: 'Schedule',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: error.message,
					},
				],
			},
		});

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowFailedToActivate',
				data: { workflowId: 'wf-1', errorMessage: error.message },
			},
			userIds,
		);
	});

	test('partial marks partial_success, writes all trigger rows, and pushes the failures without registering activation errors', async () => {
		await reporter.report(makeRecord(), {
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'Webhook', status: 'activated', triggerKind: 'persisted' },
				{
					nodeId: 'b',
					nodeName: 'Schedule',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'cron unavailable',
				},
				{
					nodeId: 'c',
					nodeName: 'Kafka',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'broker down',
				},
			],
			error: new AggregateError(
				[new Error('cron unavailable'), new Error('broker down')],
				'Triggers failed to activate',
			),
		});

		const expectedMessage =
			'Some triggers failed to activate: "Schedule": cron unavailable; "Kafka": broker down';

		expect(outboxRepository.markPartialSuccess).toHaveBeenCalledWith(
			claim,
			expectedMessage,
			operationContext,
		);
		expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
		expect(triggerStatusRepository.replaceForWorkflow).toHaveBeenCalledWith(
			'wf-1',
			[
				{
					nodeId: 'a',
					versionId: 'v-2',
					status: 'activated',
					triggerKind: 'persisted',
					errorMessage: null,
				},
				{
					nodeId: 'b',
					versionId: 'v-2',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'cron unavailable',
				},
				{
					nodeId: 'c',
					versionId: 'v-2',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'broker down',
				},
			],
			operationContext,
		);
		// CAT-3432: partial path must NOT register activation errors
		expect(activationErrorsService.register).not.toHaveBeenCalled();
		const expectedPushMsg = {
			type: 'workflowPartiallyActivated',
			data: {
				workflowId: 'wf-1',
				activeVersionId: 'v-2',
				errorMessage: expectedMessage,
				failedNodes: [
					{ nodeId: 'b', nodeName: 'Schedule', errorMessage: 'cron unavailable' },
					{ nodeId: 'c', nodeName: 'Kafka', errorMessage: 'broker down' },
				],
			},
		};
		expect(push.sendToUsers).toHaveBeenCalledWith(expectedPushMsg, userIds);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: expectedPushMsg,
		});
		expect(outboxRepository.markCompleted).not.toHaveBeenCalled();
		expect(outboxRepository.markFailed).not.toHaveBeenCalled();
	});

	test('a failed pubsub relay is reported but does not fail the report', async () => {
		const publishError = new Error('redis unavailable');
		publisher.publishCommand.mockRejectedValue(publishError);

		await expect(reporter.report(makeRecord(), { type: 'unpublished' })).resolves.toBeUndefined();

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowDeactivated',
				data: { workflowId: 'wf-1' },
			},
			userIds,
		);
		expect(outboxRepository.markCompleted).toHaveBeenCalledWith(claim, operationContext, undefined);
		// The rejection is handled asynchronously; flush the microtask queue.
		await new Promise(process.nextTick);
		expect(errorReporter.error).toHaveBeenCalledWith(publishError, { shouldBeLogged: true });
	});

	test('a failed recipient lookup does not suppress the pubsub relay', async () => {
		workflowSharingService.getUserIdsWithAccessToWorkflowSafe.mockResolvedValueOnce([]);

		await expect(reporter.report(makeRecord(), { type: 'unpublished' })).resolves.toBeUndefined();

		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: { type: 'workflowDeactivated', data: { workflowId: 'wf-1' } },
		});
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{ type: 'workflowDeactivated', data: { workflowId: 'wf-1' } },
			[],
		);
	});

	test('the pubsub relay still fires even if the recipient lookup itself throws', async () => {
		workflowSharingService.getUserIdsWithAccessToWorkflowSafe.mockRejectedValueOnce(
			new Error('db unavailable'),
		);

		await expect(reporter.report(makeRecord(), { type: 'unpublished' })).rejects.toThrow(
			'db unavailable',
		);

		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'display-workflow-publication-status',
			payload: { type: 'workflowDeactivated', data: { workflowId: 'wf-1' } },
		});
	});

	test('a relayed publication status is delivered to clients with access', async () => {
		await reporter.handleDisplayWorkflowPublicationStatus({
			type: 'workflowActivated',
			data: { workflowId: 'wf-1', activeVersionId: 'v-2' },
		});

		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'workflowActivated',
				data: { workflowId: 'wf-1', activeVersionId: 'v-2' },
			},
			userIds,
		);
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	const failedRow = (triggerKind: 'in-memory' | 'persisted'): TriggerPublicationStatus => ({
		nodeId: `${triggerKind}-node`,
		nodeName: `${triggerKind} node`,
		status: 'failed',
		triggerKind,
		errorMessage: 'activation failed',
	});

	const failedState = (
		...triggerStatuses: TriggerPublicationStatus[]
	): { versionId: string; triggerStatuses: TriggerPublicationStatus[] } => ({
		versionId: 'v-2',
		triggerStatuses,
	});

	const PERMANENT_FAILURES: Array<[string, PublicationResult]> = [
		['a missing version', { type: 'version-missing' }],
		[
			'an oversized node id with no storable trigger',
			{
				type: 'failed',
				error: new TriggerNodeIdTooLongError([{ id: 'too-long', name: 'Long' }]),
				triggerState: failedState(),
			},
		],
		[
			'a user error wrapped by trigger activation',
			{
				type: 'failed',
				error: new WorkflowActivationError('There was a problem activating the workflow', {
					cause: new UserError('The polling interval is too short.'),
				}),
				triggerState: failedState(failedRow('in-memory')),
			},
		],
		[
			'a serialized policy refusal',
			{
				type: 'failed',
				error: Object.assign(new Error('Blocked by policy'), { isPolicyRefusal: true }),
			},
		],
		[
			'a webhook path conflict',
			{
				type: 'failed',
				error: new WebhookPathTakenError('Webhook'),
				triggerState: failedState(failedRow('persisted')),
			},
		],
	];

	test.each(PERMANENT_FAILURES)('keeps permanent failures suppressed: %s', async (_, result) => {
		await reporter.report(makeRecord(), result);

		expect(retryStateRepository.suppressRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
	});

	const unreachable = (): Error =>
		Object.assign(new Error('connect EHOSTUNREACH 10.0.0.1:993'), { code: 'EHOSTUNREACH' });

	const RETRY_FAILURES: Array<[string, PublicationResult]> = [
		[
			'an unreachable host for an in-memory trigger',
			{ type: 'failed', error: unreachable(), triggerState: failedState(failedRow('in-memory')) },
		],
		[
			'an external webhook registration during an outage',
			{
				type: 'failed',
				error: new Error('Failed to register the webhook: socket hang up'),
				triggerState: failedState(failedRow('persisted')),
			},
		],
		[
			'an unreachable host for an in-memory and a webhook trigger',
			{
				type: 'failed',
				error: unreachable(),
				triggerState: failedState(failedRow('in-memory'), failedRow('persisted')),
			},
		],
		[
			'a webhook path conflict next to an unreachable host',
			{
				type: 'failed',
				error: new AggregateError(
					[new WebhookPathTakenError('Webhook'), unreachable()],
					'Triggers failed to activate',
				),
				triggerState: failedState(failedRow('persisted'), failedRow('in-memory')),
			},
		],
		[
			'an auth failure from the server',
			{
				type: 'failed',
				error: new WorkflowActivationError('There was a problem activating the workflow', {
					cause: new Error('Invalid credentials'),
				}),
				triggerState: failedState(failedRow('in-memory')),
			},
		],
		[
			'a deadline abort before reporting',
			{
				type: 'failed',
				error: new OperationalError('Workflow publication processing exceeded its deadline'),
			},
		],
		[
			'an unexpected applier failure',
			{
				type: 'failed',
				error: new UnexpectedError('Unexpected: applier failed', {
					cause: new Error('applier failed'),
				}),
			},
		],
	];

	test.each(RETRY_FAILURES)(
		'schedules a retry for a failure that is not permanent: %s',
		async (_, result) => {
			await reporter.report(makeRecord(), result);

			expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				operationContext,
			);
		},
	);

	test.each(['in-memory', 'persisted'] as const)(
		'partial schedules a retry for a failure that is not permanent: %s',
		async (triggerKind) => {
			await reporter.report(makeRecord(), {
				type: 'partial',
				triggerStatuses: [
					{ nodeId: 'ok', nodeName: 'Running', status: 'activated', triggerKind: 'in-memory' },
					failedRow(triggerKind),
				],
				error: unreachable(),
			});

			expect(retryStateRepository.scheduleRetry).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				operationContext,
			);
		},
	);

	// The partial result fires workflow.afterActivate itself, so a later retry must not fire it again.
	test('partial user publish does not mark the retry note as from a user request', async () => {
		await reporter.report(makeRecord({ reason: 'publish' }), {
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'ok', nodeName: 'Running', status: 'activated', triggerKind: 'in-memory' },
				failedRow('persisted'),
			],
			error: unreachable(),
		});

		expect(retryStateRepository.scheduleRetry).toHaveBeenCalled();
		expect(retryStateRepository.markFromUserRequest).not.toHaveBeenCalled();
	});

	// A retry of a failed user publish fired workflow.afterActivate on this partial result,
	// so the later retries of the failed triggers must not fire it again.
	test('partial retry clears the user-request mark on the retry note', async () => {
		await reporter.report(makeRecord({ reason: 'reconcile' }), {
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'ok', nodeName: 'Running', status: 'activated', triggerKind: 'in-memory' },
				failedRow('persisted'),
			],
			error: unreachable(),
		});

		expect(retryStateRepository.unmarkFromUserRequest).toHaveBeenCalledWith(
			'wf-1',
			operationContext,
		);
	});

	test('partial keeps a permanent failure suppressed', async () => {
		await reporter.report(makeRecord(), {
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'ok', nodeName: 'Running', status: 'activated', triggerKind: 'in-memory' },
				failedRow('persisted'),
			],
			error: new WebhookPathTakenError('Webhook'),
		});

		expect(retryStateRepository.suppressRetry).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
			operationContext,
		);
	});
});
