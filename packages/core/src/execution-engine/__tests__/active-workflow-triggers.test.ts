import type { Logger } from '@n8n/backend-common';
import type { ErrorEvent } from '@sentry/core';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type {
	IAllExecuteFunctions,
	ICredentialDataDecryptedObject,
	IDataObject,
	INode,
	INodeExecutionData,
	ITriggerResponse,
	IWorkflowExecuteAdditionalData,
	JsonObject,
	Workflow,
	WorkflowActivateMode,
	WorkflowExecuteMode,
	TriggerTime,
	CronExpression,
} from 'n8n-workflow';
import {
	LoggerProxy,
	NodeApiError,
	NodeOperationError,
	ObservableObject,
	TriggerCloseError,
	WorkflowActivationError,
	WorkflowDeactivationError,
} from 'n8n-workflow';
import nock from 'nock';
import type { Mock } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';

import { ErrorReporter } from '@/errors/error-reporter';
import type { InstanceSettings } from '@/instance-settings';
import { Tracing } from '@/observability';

import { ActiveWorkflowTriggers } from '../active-workflow-triggers';
import type { IGetExecuteTriggerFunctions } from '../interfaces';
import type { PollContext } from '../node-execution-context';
import { refreshOAuth2Token } from '../node-execution-context/utils/request-helpers/oauth';
import { NoOpPollJobManager } from '../noop-poll-job-manager';
import { PollJobManager } from '../poll-job-manager';
import { PollTriggerExecutor } from '../poll-trigger-executor';
import { ScheduledTaskManager } from '../scheduled-task-manager';
import type { TriggersAndPollers } from '../triggers-and-pollers';

const WORKFLOW_SCHEDULE_GROUP_TYPE = 'workflow';

describe('ActiveWorkflowTriggers', () => {
	const workflowId = 'test-workflow-id';
	const workflow = mock<Workflow>();
	const workflowGroup = (id = workflowId) => ({ type: WORKFLOW_SCHEDULE_GROUP_TYPE, id });
	const additionalData = mock<IWorkflowExecuteAdditionalData>();
	const mode: WorkflowExecuteMode = 'trigger';
	const activation: WorkflowActivateMode = 'init';
	const tracing = new Tracing();

	const getTriggerFunctions = vi.fn() as IGetExecuteTriggerFunctions;
	const triggerResponse = mock<ITriggerResponse>();

	const pollFunctions = mock<PollContext>();
	const getPollFunctions = vi.fn<(...args: unknown[]) => PollContext>();

	LoggerProxy.init(mock());
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const scheduledTaskManager = mock<ScheduledTaskManager>();
	const triggersAndPollers = mock<TriggersAndPollers>();
	const errorReporter = mock<ErrorReporter>();
	const triggerNode = mock<INode>({ id: 'trigger-node' });
	const pollNode = mock<INode>({ id: 'poll-node' });

	let activeWorkflowTriggers: ActiveWorkflowTriggers;
	let acquireIsolate: Mock;
	let releaseIsolate: Mock;

	// The cron callback registered for scheduled polls is `() => void executeTrigger()` —
	// fire-and-forget. A single `await callback()` returns immediately, so we yield to
	// the event loop via setImmediate to let the full async chain settle.
	const flushPromises = async () => await new Promise<void>((resolve) => setImmediate(resolve));

	beforeEach(() => {
		vi.clearAllMocks();
		pollFunctions.__runPoll.mockImplementation(async (poll) => await poll());
		workflow.id = workflowId;
		scheduledTaskManager.getGroupIds.mockReturnValue([]);
		scheduledTaskManager.getTargetIds.mockReturnValue([]);
		scheduledTaskManager.hasTarget.mockReturnValue(false);
		acquireIsolate = vi.fn().mockResolvedValue(undefined);
		releaseIsolate = vi.fn().mockResolvedValue(undefined);
		// @ts-expect-error -- assign minimal expression stub for isolate-acquisition tests
		workflow.expression = { acquireIsolate, releaseIsolate };
		activeWorkflowTriggers = new ActiveWorkflowTriggers(
			logger,
			scheduledTaskManager,
			triggersAndPollers,
			errorReporter,
			new PollTriggerExecutor(logger, triggersAndPollers, tracing, errorReporter),
		);
	});

	type PollTimes = { item: TriggerTime[] };
	type TestOptions = {
		triggerNodes?: INode[];
		pollNodes?: INode[];
		triggerError?: Error;
		pollError?: Error;
		pollTimes?: PollTimes;
	};

	const addWorkflow = async ({
		triggerNodes = [],
		pollNodes = [],
		triggerError,
		pollError,
		pollTimes = { item: [{ mode: 'everyMinute' }] },
	}: TestOptions) => {
		workflow.getTriggerNodes.mockReturnValue(triggerNodes);
		workflow.getPollNodes.mockReturnValue(pollNodes);
		pollFunctions.getNodeParameter.calledWith('pollTimes').mockReturnValue(pollTimes);

		if (triggerError) {
			triggersAndPollers.runTriggerFunction.mockRejectedValueOnce(triggerError);
		} else {
			triggersAndPollers.runTriggerFunction.mockResolvedValue(triggerResponse);
		}

		if (pollError) {
			triggersAndPollers.runPollFunction.mockRejectedValueOnce(pollError);
		} else {
			getPollFunctions.mockReturnValue(pollFunctions);
		}

		return await activeWorkflowTriggers.addAllTriggers(
			workflowId,
			workflow,
			additionalData,
			mode,
			activation,
			getTriggerFunctions,
			getPollFunctions,
		);
	};

	it('counts a workflow with multiple triggers once and removes it after deactivation', async () => {
		expect(activeWorkflowTriggers.getDiagnosticCounts()).toEqual({ workflows: 0 });

		await addWorkflow({ triggerNodes: [triggerNode], pollNodes: [pollNode] });
		expect(activeWorkflowTriggers.getDiagnosticCounts()).toEqual({ workflows: 1 });

		await activeWorkflowTriggers.remove(workflowId);
		expect(activeWorkflowTriggers.getDiagnosticCounts()).toEqual({ workflows: 0 });
	});

	describe('addAllTriggers()', () => {
		describe('should activate workflow', () => {
			it('with trigger function nodes', async () => {
				await addWorkflow({ triggerNodes: [triggerNode] });

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
				expect(workflow.getTriggerNodes).toHaveBeenCalled();
				expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledWith(
					workflow,
					triggerNode,
					getTriggerFunctions,
					additionalData,
					mode,
					activation,
					expect.any(Function),
				);
			});

			it('ignores trigger function nodes that return no response and register no cron', async () => {
				workflow.getTriggerNodes.mockReturnValue([triggerNode]);
				workflow.getPollNodes.mockReturnValue([]);
				triggersAndPollers.runTriggerFunction.mockResolvedValue(undefined);

				await activeWorkflowTriggers.addAllTriggers(
					workflowId,
					workflow,
					additionalData,
					mode,
					activation,
					getTriggerFunctions,
					getPollFunctions,
				);

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
				expect(activeWorkflowTriggers.get(workflowId)).toBeUndefined();
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(new Set());
			});

			it('records trigger function nodes that return no response but register a cron', async () => {
				workflow.getTriggerNodes.mockReturnValue([triggerNode]);
				workflow.getPollNodes.mockReturnValue([]);
				triggersAndPollers.runTriggerFunction.mockResolvedValue(undefined);
				scheduledTaskManager.hasTarget.mockReturnValue(true);

				await activeWorkflowTriggers.addAllTriggers(
					workflowId,
					workflow,
					additionalData,
					mode,
					activation,
					getTriggerFunctions,
					getPollFunctions,
				);

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.has(triggerNode.id)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.get(triggerNode.id)).toBeUndefined();
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
					new Set([triggerNode.id]),
				);

				await activeWorkflowTriggers.removeTriggers(workflowId, new Set([triggerNode.id]));

				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					triggerNode.id,
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});

			it('with poll trigger nodes', async () => {
				await addWorkflow({ pollNodes: [pollNode] });

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.has(pollNode.id)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.get(pollNode.id)).toBeUndefined();
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
					new Set([pollNode.id]),
				);
				expect(workflow.getPollNodes).toHaveBeenCalled();
				expect(scheduledTaskManager.register).toHaveBeenCalled();
			});

			it('with both trigger function and poll trigger nodes', async () => {
				await addWorkflow({ triggerNodes: [triggerNode], pollNodes: [pollNode] });

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
				expect(workflow.getTriggerNodes).toHaveBeenCalled();
				expect(workflow.getPollNodes).toHaveBeenCalled();
				expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledWith(
					workflow,
					triggerNode,
					getTriggerFunctions,
					additionalData,
					mode,
					activation,
					expect.any(Function),
				);
				expect(scheduledTaskManager.register).toHaveBeenCalled();
				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledWith(
					workflow,
					pollNode,
					pollFunctions,
				);
			});

			it('with one node registered as both a trigger function and poll trigger', async () => {
				const hybridNode = mock<INode>({ id: 'hybrid-node' });

				await addWorkflow({ triggerNodes: [hybridNode], pollNodes: [hybridNode] });

				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.has(hybridNode.id)).toBe(true);
				expect(activeWorkflowTriggers.get(workflowId)?.get(hybridNode.id)).toBe(triggerResponse);
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
					new Set([hybridNode.id]),
				);

				await activeWorkflowTriggers.removeTriggers(workflowId, new Set([hybridNode.id]));

				expect(triggerResponse.closeFunction).toHaveBeenCalled();
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					hybridNode.id,
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});
		});

		describe('should throw error', () => {
			it('if trigger activation fails', async () => {
				const error = new Error('Trigger activation failed');
				await expect(
					addWorkflow({ triggerNodes: [triggerNode], triggerError: error }),
				).rejects.toThrow(WorkflowActivationError);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});

			it('if poll trigger activation fails', async () => {
				const error = new Error('Failed to activate poll trigger');
				await expect(addWorkflow({ pollNodes: [pollNode], pollError: error })).rejects.toThrow(
					WorkflowActivationError,
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});

			it('if the polling interval is too short', async () => {
				const pollTimes: PollTimes = {
					item: [
						{
							mode: 'custom',
							// 6-field expression with wildcard seconds = runs every second
							cronExpression: '* * * * * *' as CronExpression,
						},
					],
				};

				await expect(addWorkflow({ pollNodes: [pollNode], pollTimes })).rejects.toThrow(
					'The polling interval is too short. It has to be at least a minute.',
				);

				expect(scheduledTaskManager.register).not.toHaveBeenCalled();
			});

			it('should not throw for a 5-field cron expression with step values in minutes field', async () => {
				// Regression test: */15 9-17 * * * means "every 15 minutes between 9am-5pm"
				// This was incorrectly rejected because the check treated the minutes field as seconds
				const pollTimes: PollTimes = {
					item: [
						{
							mode: 'custom',
							cronExpression: '*/15 9-17 * * *' as CronExpression,
						},
					],
				};

				await expect(addWorkflow({ pollNodes: [pollNode], pollTimes })).resolves.toBeUndefined();

				expect(scheduledTaskManager.register).toHaveBeenCalled();
			});
		});

		describe('activation error level', () => {
			beforeEach(() => {
				getPollFunctions.mockReturnValue(pollFunctions);
			});

			const activationErrorFor = async (options: TestOptions): Promise<WorkflowActivationError> =>
				await addWorkflow(options).then(
					() => expect.fail('activation succeeded'),
					(e: WorkflowActivationError) => e,
				);

			it('keeps level error for a poll activation error caused by a node error', async () => {
				const pollError = new NodeOperationError(pollNode, 'Sheet with ID 0 not found');

				const error = await activationErrorFor({ pollNodes: [pollNode], pollError });

				expect(error.level).toBe('error');
			});

			it('sets level warning for a poll activation error tagged credential-invalid by the node', async () => {
				const pollError = new NodeApiError(pollNode, { httpCode: '401' });
				pollError.failure = { cause: 'credential-invalid' };

				const error = await activationErrorFor({ pollNodes: [pollNode], pollError });

				expect(error.level).toBe('warning');
			});

			const credentialsType = 'googleDriveOAuth2Api';
			const oauthNode = mock<INode>({
				id: 'oauth-node',
				name: 'Google Drive Trigger',
				credentials: { [credentialsType]: { id: 'credential-id', name: 'Google Drive account' } },
			});

			const revokedGrantError = async (): Promise<Error> => {
				const oauthAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
				(oauthAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
				oauthAdditionalData.ssrfBridge = undefined;
				oauthAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
					oauthTokenData: { access_token: 'old-token' },
				} as unknown as ICredentialDataDecryptedObject);

				const context = mockDeep<IAllExecuteFunctions>();
				context.getCredentials.mockResolvedValue({
					clientId: 'client-id',
					clientSecret: 'client-secret',
					grantType: 'authorizationCode',
					authUrl: 'https://oauth.example.com/auth',
					accessTokenUrl: 'https://oauth.example.com/token',
					authentication: 'body',
					oauthTokenData: { access_token: 'old-token', refresh_token: 'old-refresh-token' },
				});
				nock('https://oauth.example.com').post('/token').reply(400, { error: 'invalid_grant' });

				return await refreshOAuth2Token
					.call(context, credentialsType, oauthNode, oauthAdditionalData)
					.then(
						() => expect.fail('token refresh succeeded'),
						(e: Error) => e,
					);
			};

			it('does not send a poll activation error caused by a revoked OAuth2 grant to Sentry', async () => {
				const pollError = await revokedGrantError();
				const reporter = new ErrorReporter(logger, tracing);

				const error = await activationErrorFor({ pollNodes: [pollNode], pollError });

				expect(
					await reporter.beforeSend({} as ErrorEvent, { originalException: error }),
				).toBeNull();
			});

			it('sets level warning when a node rewraps the revoked-grant error in NodeApiError', async () => {
				const pollError = new NodeApiError(
					pollNode,
					(await revokedGrantError()) as unknown as JsonObject,
				);

				const error = await activationErrorFor({ pollNodes: [pollNode], pollError });

				expect(error.level).toBe('warning');
			});

			it('sets level warning on a trigger activation error caused by a revoked OAuth2 grant', async () => {
				const triggerError = await revokedGrantError();

				const error = await activationErrorFor({ triggerNodes: [triggerNode], triggerError });

				expect(error.level).toBe('warning');
			});

			it('does not send a trigger activation error caused by an imapflow connect timeout to Sentry', async () => {
				const triggerError = Object.assign(
					new Error('Failed to establish connection in required time'),
					{ code: 'CONNECT_TIMEOUT' },
				);
				const reporter = new ErrorReporter(logger, tracing);

				const error = await activationErrorFor({ triggerNodes: [triggerNode], triggerError });

				expect(
					await reporter.beforeSend({} as ErrorEvent, { originalException: error }),
				).toBeNull();
			});
		});

		describe('should roll back partial activation on failure', () => {
			it('closes already-registered trigger responses when a later trigger node fails', async () => {
				const firstResponse = mock<ITriggerResponse>();
				const failingTriggerNode = mock<INode>({ id: 'failing-trigger-node' });
				workflow.getTriggerNodes.mockReturnValue([triggerNode, failingTriggerNode]);
				workflow.getPollNodes.mockReturnValue([]);
				triggersAndPollers.runTriggerFunction
					.mockResolvedValueOnce(firstResponse)
					.mockRejectedValueOnce(new Error('Trigger activation failed'));

				await expect(
					activeWorkflowTriggers.addAllTriggers(
						workflowId,
						workflow,
						additionalData,
						mode,
						activation,
						getTriggerFunctions,
						getPollFunctions,
					),
				).rejects.toThrow(WorkflowActivationError);

				expect(firstResponse.closeFunction).toHaveBeenCalled();
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					triggerNode.id,
				);
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					failingTriggerNode.id,
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});

			it('closes already-registered trigger responses when a poll node fails', async () => {
				const responseWithClose = mock<ITriggerResponse>();
				workflow.getTriggerNodes.mockReturnValue([triggerNode]);
				workflow.getPollNodes.mockReturnValue([pollNode]);
				triggersAndPollers.runTriggerFunction.mockResolvedValue(responseWithClose);
				getPollFunctions.mockReturnValue(pollFunctions);
				pollFunctions.getNodeParameter
					.calledWith('pollTimes')
					.mockReturnValue({ item: [{ mode: 'everyMinute' }] });
				triggersAndPollers.runPollFunction.mockRejectedValueOnce(
					new Error('Failed to activate poll trigger'),
				);

				await expect(
					activeWorkflowTriggers.addAllTriggers(
						workflowId,
						workflow,
						additionalData,
						mode,
						activation,
						getTriggerFunctions,
						getPollFunctions,
					),
				).rejects.toThrow(WorkflowActivationError);

				expect(responseWithClose.closeFunction).toHaveBeenCalled();
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					triggerNode.id,
				);
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					pollNode.id,
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			});

			it('continues cleanup and still surfaces the activation error when a close function throws', async () => {
				const closeError = new Error('close failed');
				const failingResponse = mock<ITriggerResponse>();
				(failingResponse.closeFunction as Mock).mockRejectedValueOnce(closeError);
				const failingTriggerNode = mock<INode>({ id: 'failing-trigger-node' });
				workflow.getTriggerNodes.mockReturnValue([triggerNode, failingTriggerNode]);
				workflow.getPollNodes.mockReturnValue([]);
				triggersAndPollers.runTriggerFunction
					.mockResolvedValueOnce(failingResponse)
					.mockRejectedValueOnce(new Error('Trigger activation failed'));

				await expect(
					activeWorkflowTriggers.addAllTriggers(
						workflowId,
						workflow,
						additionalData,
						mode,
						activation,
						getTriggerFunctions,
						getPollFunctions,
					),
				).rejects.toThrow(WorkflowActivationError);

				expect(failingResponse.closeFunction).toHaveBeenCalled();
				// The close failure is reported with the workflow id, while cron
				// deregistration still runs.
				const [reportedError, meta] = (errorReporter.error as Mock).mock.calls[0];
				expect(reportedError).toBeInstanceOf(Error);
				expect((reportedError as Error).message).toContain(closeError.message);
				expect(meta).toEqual({ extra: { workflowId } });
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					triggerNode.id,
				);
				expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
					workflowGroup(),
					failingTriggerNode.id,
				);
			});
		});

		describe('should acquire expression isolate around scheduled polls', () => {
			// Regression test for CAT-3147: scheduled cron-driven polls run outside
			// the activation acquire/release window, so the expression bridge fails
			// with "No bridge acquired for this context" on every tick.
			it('should acquire and release the isolate when the scheduled poll fires', async () => {
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(null); // initial activation test poll
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(null); // scheduled poll

				await addWorkflow({ pollNodes: [pollNode] });

				acquireIsolate.mockClear();
				releaseIsolate.mockClear();
				triggersAndPollers.runPollFunction.mockClear();

				const registerCronCall = scheduledTaskManager.register.mock.calls[0];
				const executeScheduledPoll = registerCronCall[1] as () => Promise<void>;

				await executeScheduledPoll();
				await flushPromises();

				expect(acquireIsolate).toHaveBeenCalledTimes(1);
				expect(releaseIsolate).toHaveBeenCalledTimes(1);
				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledTimes(1);

				const [acquireOrder] = acquireIsolate.mock.invocationCallOrder;
				const [runPollOrder] = triggersAndPollers.runPollFunction.mock.invocationCallOrder;
				const [releaseOrder] = releaseIsolate.mock.invocationCallOrder;

				expect(acquireOrder).toBeLessThan(runPollOrder);
				expect(runPollOrder).toBeLessThan(releaseOrder);
			});

			it('should not acquire the isolate during the initial activation test poll', async () => {
				// The outer ActiveWorkflowManager.add() acquire covers the test poll
				// and the subsequent countTriggers call. Nested acquire/release would
				// release the outer's bridge early and break countTriggers.
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(null);

				await addWorkflow({ pollNodes: [pollNode] });

				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledTimes(1);
				expect(acquireIsolate).not.toHaveBeenCalled();
				expect(releaseIsolate).not.toHaveBeenCalled();
			});

			it('should release the isolate when __emit throws after a successful poll', async () => {
				const pollData = [[{ json: { foo: 'bar' } }]];
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(null); // initial activation test poll
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(pollData); // scheduled poll returns data

				const emitError = new Error('emit failed');
				pollFunctions.__emit.mockImplementationOnce(() => {
					throw emitError;
				});

				await addWorkflow({ pollNodes: [pollNode] });

				acquireIsolate.mockClear();
				releaseIsolate.mockClear();

				const registerCronCall = scheduledTaskManager.register.mock.calls[0];
				const executeScheduledPoll = registerCronCall[1] as () => Promise<void>;

				await executeScheduledPoll();
				await flushPromises();

				expect(acquireIsolate).toHaveBeenCalledTimes(1);
				expect(releaseIsolate).toHaveBeenCalledTimes(1);
				expect(pollFunctions.__emitError).toHaveBeenCalledWith(emitError);
			});

			it('should route a failed acquireIsolate on a scheduled poll through __emitError', async () => {
				// Without this routing, the rejection would escape the cron callback
				// `() => void executeTrigger()` and become an unhandled rejection — the
				// user would only see a process-level log line, not an error execution.
				triggersAndPollers.runPollFunction.mockResolvedValueOnce(null); // initial activation test poll

				await addWorkflow({ pollNodes: [pollNode] });

				const acquireError = new Error('Failed to acquire isolate');
				acquireIsolate.mockClear();
				releaseIsolate.mockClear();
				acquireIsolate.mockRejectedValueOnce(acquireError);
				triggersAndPollers.runPollFunction.mockClear();

				const registerCronCall = scheduledTaskManager.register.mock.calls[0];
				const executeScheduledPoll = registerCronCall[1] as () => Promise<void>;

				await executeScheduledPoll();
				await flushPromises();

				expect(acquireIsolate).toHaveBeenCalledTimes(1);
				expect(triggersAndPollers.runPollFunction).not.toHaveBeenCalled();
				expect(pollFunctions.__emitError).toHaveBeenCalledWith(acquireError);
			});

			it('should release the isolate even when the scheduled poll throws', async () => {
				const error = new Error('Poll function failed');
				triggersAndPollers.runPollFunction
					.mockResolvedValueOnce(null) // initial activation test poll
					.mockRejectedValueOnce(error); // scheduled poll fails

				await addWorkflow({ pollNodes: [pollNode] });

				acquireIsolate.mockClear();
				releaseIsolate.mockClear();

				const registerCronCall = scheduledTaskManager.register.mock.calls[0];
				const executeScheduledPoll = registerCronCall[1] as () => Promise<void>;

				await executeScheduledPoll();
				await flushPromises();

				expect(acquireIsolate).toHaveBeenCalledTimes(1);
				expect(releaseIsolate).toHaveBeenCalledTimes(1);
				expect(pollFunctions.__emitError).toHaveBeenCalledWith(error);
			});
		});

		describe('should handle polling errors', () => {
			it('should throw error when poll fails during initial testing', async () => {
				const error = new Error('Poll function failed');

				await expect(addWorkflow({ pollNodes: [pollNode], pollError: error })).rejects.toThrow(
					WorkflowActivationError,
				);

				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledWith(
					workflow,
					pollNode,
					pollFunctions,
				);
				expect(pollFunctions.__emit).not.toHaveBeenCalled();
				expect(pollFunctions.__emitError).not.toHaveBeenCalled();
			});

			it('should emit error when poll fails during regular polling', async () => {
				const error = new Error('Poll function failed');
				triggersAndPollers.runPollFunction
					.mockResolvedValueOnce(null) // Succeed on first call (testing)
					.mockRejectedValueOnce(error); // Fail on second call (regular polling)

				await addWorkflow({ pollNodes: [pollNode] });

				// Get the executeTrigger function that was registered
				const registerCronCall = scheduledTaskManager.register.mock.calls[0];
				const executeTrigger = registerCronCall[1] as () => Promise<void>;

				// Execute the trigger function to simulate a regular poll
				await executeTrigger();
				await flushPromises();

				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledTimes(2);
				expect(pollFunctions.__emit).not.toHaveBeenCalled();
				expect(pollFunctions.__emitError).toHaveBeenCalledWith(error);
			});
		});
	});

	describe('in-flight poll during workflow activation', () => {
		// If a poll() is already in flight when the workflow is removed/reactivated,
		// stopping the cron does not abort it; it still resolves later calling `__emit`,
		// triggering an execution against the superseded workflow version.

		it('should not emit from a poll that was already in flight when the workflow was removed', async () => {
			let resolveInFlightPoll!: (value: INodeExecutionData[][] | null) => void;

			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // initial activation test poll
				.mockReturnValueOnce(
					new Promise<INodeExecutionData[][] | null>((resolve) => {
						resolveInFlightPoll = resolve;
					}),
				); // scheduled poll that hangs in flight

			await addWorkflow({ pollNodes: [pollNode] });

			const registerCronCall = scheduledTaskManager.register.mock.calls[0];
			const executeScheduledPoll = registerCronCall[1] as () => void;

			// A cron tick fires and the poll() begins awaiting (e.g. a Gmail API call).
			executeScheduledPoll();
			await flushPromises();

			// While the poll is still in flight, the workflow is deactivated/reactivated.
			await activeWorkflowTriggers.remove(workflowId);

			// The in-flight poll now returns data
			resolveInFlightPoll([[{ json: {} }]]);
			await flushPromises();

			// The superseded registration must not trigger an execution.
			expect(pollFunctions.__emit).not.toHaveBeenCalled();
			expect(pollFunctions.__emitError).not.toHaveBeenCalled();

			// The dropped poll still releases the isolate it acquired.
			expect(acquireIsolate).toHaveBeenCalledTimes(1);
			expect(releaseIsolate).toHaveBeenCalledTimes(1);
		});

		it('should not emit an error from a poll that was already in flight when the workflow was removed', async () => {
			let rejectInFlightPoll!: (error: Error) => void;

			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // initial activation test poll
				.mockReturnValueOnce(
					new Promise<INodeExecutionData[][] | null>((_resolve, reject) => {
						rejectInFlightPoll = reject;
					}),
				); // scheduled poll that hangs in flight

			await addWorkflow({ pollNodes: [pollNode] });
			const executeScheduledPoll = scheduledTaskManager.register.mock.calls[0][1] as () => void;

			executeScheduledPoll();
			await flushPromises();

			// While the poll is still in flight, deactivate the workflow
			await activeWorkflowTriggers.remove(workflowId);

			// The in-flight poll now fails
			rejectInFlightPoll(new Error('poll failed'));
			await flushPromises();

			// The superseded registration must not create an error execution
			expect(pollFunctions.__emitError).not.toHaveBeenCalled();
			expect(pollFunctions.__emit).not.toHaveBeenCalled();
			expect(releaseIsolate).toHaveBeenCalledTimes(1);
		});

		it('should skip the poll entirely when the workflow is removed before running the poller', async () => {
			triggersAndPollers.runPollFunction.mockResolvedValueOnce(null); // initial activation test poll

			await addWorkflow({ pollNodes: [pollNode] });
			const executeScheduledPoll = scheduledTaskManager.register.mock.calls[0][1] as () => void;

			// Workflow is removed before the cron ticks
			await activeWorkflowTriggers.remove(workflowId);
			triggersAndPollers.runPollFunction.mockClear();

			executeScheduledPoll();
			await flushPromises();

			expect(triggersAndPollers.runPollFunction).not.toHaveBeenCalled();
			expect(pollFunctions.__emit).not.toHaveBeenCalled();
			expect(acquireIsolate).not.toHaveBeenCalled();
		});

		it('drops a stale in-flight poll but keeps emitting from the reactivated workflow', async () => {
			// Deactivate then reactivate while a poll is in flight.
			// Dropping the stale poll loses no events: its cursor advance is never
			// persisted (persistence happens only inside `__emit`), so the reactivated
			// registration re-fetches the same events — proven against the real
			// `__emit`/`saveStaticData` chain in active-workflow-manager.test.ts
			// ("does not persist the state of an in-flight poll dropped by workflow removal").
			let resolveStalePoll!: (value: INodeExecutionData[][] | null) => void;

			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // v1 activation test poll
				.mockReturnValueOnce(
					new Promise<INodeExecutionData[][] | null>((resolve) => {
						resolveStalePoll = resolve;
					}),
				); // v1 scheduled poll: hangs in flight

			await addWorkflow({ pollNodes: [pollNode] });
			const executeStalePoll = scheduledTaskManager.register.mock.calls[0][1] as () => void;

			executeStalePoll();
			await flushPromises();

			// Deactivate, then reactivate while v1 poll is in flight.
			await activeWorkflowTriggers.remove(workflowId);
			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // v2 activation test poll
				.mockResolvedValueOnce([[{ json: { fresh: true } }]]); // v2 scheduled poll

			await addWorkflow({ pollNodes: [pollNode] });
			const executeFreshPoll = scheduledTaskManager.register.mock.calls[1][1] as () => void;

			// The superseded v1 poll resolves now; it must be dropped.
			resolveStalePoll([[{ json: { stale: true } }]]);
			await flushPromises();
			expect(pollFunctions.__emit).not.toHaveBeenCalled();

			// The reactivated v2 poll still emits normally
			executeFreshPoll();
			await flushPromises();
			expect(pollFunctions.__emit).toHaveBeenCalledTimes(1);
			expect(pollFunctions.__emit).toHaveBeenCalledWith([[{ json: { fresh: true } }]]);
		});

		it('should not emit from a poll node removed while the workflow remains active', async () => {
			let resolveInFlightPoll!: (value: INodeExecutionData[][] | null) => void;

			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // initial activation test poll
				.mockReturnValueOnce(
					new Promise<INodeExecutionData[][] | null>((resolve) => {
						resolveInFlightPoll = resolve;
					}),
				); // scheduled poll that hangs in flight

			await addWorkflow({ triggerNodes: [triggerNode], pollNodes: [pollNode] });
			const executeScheduledPoll = scheduledTaskManager.register.mock.calls[0][1] as () => void;

			executeScheduledPoll();
			await flushPromises();

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set([pollNode.id]));
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			resolveInFlightPoll([[{ json: { stale: true } }]]);
			await flushPromises();

			expect(pollFunctions.__emit).not.toHaveBeenCalled();
			expect(pollFunctions.__emitError).not.toHaveBeenCalled();
			expect(releaseIsolate).toHaveBeenCalledTimes(1);
		});

		it('should not emit an error from a poll node removed while the workflow remains active', async () => {
			let rejectInFlightPoll!: (error: Error) => void;

			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null) // initial activation test poll
				.mockReturnValueOnce(
					new Promise<INodeExecutionData[][] | null>((_resolve, reject) => {
						rejectInFlightPoll = reject;
					}),
				); // scheduled poll that hangs in flight

			await addWorkflow({ triggerNodes: [triggerNode], pollNodes: [pollNode] });
			const executeScheduledPoll = scheduledTaskManager.register.mock.calls[0][1] as () => void;

			executeScheduledPoll();
			await flushPromises();

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set([pollNode.id]));
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			rejectInFlightPoll(new Error('poll failed'));
			await flushPromises();

			expect(pollFunctions.__emitError).not.toHaveBeenCalled();
			expect(pollFunctions.__emit).not.toHaveBeenCalled();
			expect(releaseIsolate).toHaveBeenCalledTimes(1);
		});
	});

	describe('remove()', () => {
		const setupForRemoval = async () => {
			await addWorkflow({ triggerNodes: [triggerNode] });
			return await activeWorkflowTriggers.remove(workflowId);
		};

		it('should remove an active workflow', async () => {
			const result = await setupForRemoval();

			expect(result).toBe(true);
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			expect(scheduledTaskManager.deregisterGroup).toHaveBeenCalledWith(workflowGroup());
			expect(triggerResponse.closeFunction).toHaveBeenCalled();
		});

		it('should return false when removing non-existent workflow', async () => {
			scheduledTaskManager.deregisterGroup.mockReturnValue(false);

			const result = await activeWorkflowTriggers.remove('non-existent');

			expect(result).toBe(false);
			// Crons are deregistered unconditionally, even for a workflow
			// not tracked as active; such a cron can always be stopped.
			expect(scheduledTaskManager.deregisterGroup).toHaveBeenCalledWith(
				workflowGroup('non-existent'),
			);
		});

		it('should not warn when removing a workflow not active in memory', async () => {
			// `remove` is routinely called for workflows not tracked as active (e.g.
			// webhook-only workflows), so that case must not emit a warning.
			await activeWorkflowTriggers.remove('not-active-in-memory');

			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should handle TriggerCloseError when closing trigger', async () => {
			const triggerCloseError = new TriggerCloseError(triggerNode, { level: 'warning' });
			(triggerResponse.closeFunction as Mock).mockRejectedValueOnce(triggerCloseError);

			const result = await setupForRemoval();

			expect(result).toBe(true);
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			expect(triggerResponse.closeFunction).toHaveBeenCalled();
			expect(errorReporter.error).toHaveBeenCalledWith(triggerCloseError, {
				extra: { workflowId },
			});
		});

		it('should report success and permanently drop the trigger reference when closeFunction fails with TriggerCloseError', async () => {
			// Characterizes the current leak (ENT-104): a trigger whose connection
			// outlives a failed close (e.g. a Kafka consumer) is reported as
			// deactivated while the connection keeps running, and the dropped
			// reference makes any later stop attempt a no-op.
			let connectionRunning = true;
			(triggerResponse.closeFunction as Mock).mockImplementationOnce(async () => {
				// a successful close would set connectionRunning = false before this
				throw new TriggerCloseError(triggerNode, { level: 'warning' });
			});
			await addWorkflow({ triggerNodes: [triggerNode] });

			const result = await activeWorkflowTriggers.remove(workflowId);

			expect(result).toBe(true);
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
			expect(activeWorkflowTriggers.get(workflowId)).toBeUndefined();
			expect(connectionRunning).toBe(true);

			const secondAttempt = await activeWorkflowTriggers.remove(workflowId);

			expect(secondAttempt).toBe(false);
			expect(triggerResponse.closeFunction).toHaveBeenCalledTimes(1);
		});

		it('should throw WorkflowDeactivationError when closeFunction throws regular error', async () => {
			const error = new Error('Close function failed');
			(triggerResponse.closeFunction as Mock).mockRejectedValueOnce(error);

			await addWorkflow({ triggerNodes: [triggerNode] });

			await expect(activeWorkflowTriggers.remove(workflowId)).rejects.toThrow(
				`Failed to deactivate trigger of workflow ID "${workflowId}": "Close function failed"`,
			);

			expect(triggerResponse.closeFunction).toHaveBeenCalled();
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		describe('best-effort teardown', () => {
			const nodeA = mock<INode>({ id: 'trigger-a' });
			const nodeB = mock<INode>({ id: 'trigger-b' });

			it('attempts every close and keeps only the failed nodes tracked', async () => {
				const failingResponse = mock<ITriggerResponse>();
				const healthyResponse = mock<ITriggerResponse>();
				(failingResponse.closeFunction as Mock).mockRejectedValue(new Error('close failed'));
				triggersAndPollers.runTriggerFunction
					.mockResolvedValueOnce(failingResponse)
					.mockResolvedValueOnce(healthyResponse);
				await addWorkflow({ triggerNodes: [nodeA, nodeB] });

				await expect(activeWorkflowTriggers.remove(workflowId)).rejects.toThrow(
					WorkflowDeactivationError,
				);

				// The failure must not stop the remaining cleanup.
				expect(healthyResponse.closeFunction).toHaveBeenCalledTimes(1);
				// The failed node stays tracked: dropping it would hide a possibly
				// still-live trigger from every later teardown and sweep.
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
					new Set([nodeA.id]),
				);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
			});

			it('reports every failure except the last, which is thrown', async () => {
				// With several permanent failures, throwing only the last would swallow
				// the others forever — each retry pass overwrites them again.
				const failingA = mock<ITriggerResponse>();
				const failingB = mock<ITriggerResponse>();
				(failingA.closeFunction as Mock).mockRejectedValue(new Error('close A failed'));
				(failingB.closeFunction as Mock).mockRejectedValue(new Error('close B failed'));
				triggersAndPollers.runTriggerFunction
					.mockResolvedValueOnce(failingA)
					.mockResolvedValueOnce(failingB);
				await addWorkflow({ triggerNodes: [nodeA, nodeB] });

				await expect(activeWorkflowTriggers.remove(workflowId)).rejects.toThrow('close B failed');

				// The first failure is reported directly; the last is the thrown one,
				// reported by the caller — every failure surfaces exactly once.
				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				expect(errorReporter.error).toHaveBeenCalledWith(
					expect.objectContaining({ message: expect.stringContaining('close A failed') }),
					expect.anything(),
				);
				// Both nodes stay tracked for the next pass.
				expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
					new Set([nodeA.id, nodeB.id]),
				);
			});

			it('retries only the still-tracked nodes and converges once the close succeeds', async () => {
				const flakyResponse = mock<ITriggerResponse>();
				const healthyResponse = mock<ITriggerResponse>();
				(flakyResponse.closeFunction as Mock)
					.mockRejectedValueOnce(new Error('close failed'))
					.mockResolvedValueOnce(undefined);
				triggersAndPollers.runTriggerFunction
					.mockResolvedValueOnce(flakyResponse)
					.mockResolvedValueOnce(healthyResponse);
				await addWorkflow({ triggerNodes: [nodeA, nodeB] });

				await expect(activeWorkflowTriggers.remove(workflowId)).rejects.toThrow(
					WorkflowDeactivationError,
				);
				// The healthy trigger was already closed by the first, failing attempt …
				expect(healthyResponse.closeFunction).toHaveBeenCalledTimes(1);

				const result = await activeWorkflowTriggers.remove(workflowId);

				expect(result).toBe(true);
				expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
				// … and must not be closed a second time by the retry.
				expect(healthyResponse.closeFunction).toHaveBeenCalledTimes(1);
				expect(flakyResponse.closeFunction).toHaveBeenCalledTimes(2);
			});
		});
	});

	describe('get() and isActive()', () => {
		it('should return workflow data for active workflow', async () => {
			await addWorkflow({ triggerNodes: [triggerNode] });

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
			expect(activeWorkflowTriggers.get(workflowId)).toBeDefined();
		});

		it('should return undefined for non-active workflow', () => {
			expect(activeWorkflowTriggers.isActive('non-existent')).toBe(false);
			expect(activeWorkflowTriggers.get('non-existent')).toBeUndefined();
		});
	});

	describe('getRegisteredTriggerNodeIds()', () => {
		it('unions canonical registrations with registered cron node ids', async () => {
			await addWorkflow({ triggerNodes: [mock<INode>({ id: 'trigger-a' })] });
			scheduledTaskManager.getTargetIds.mockReturnValue(['poll-a']);

			expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
				new Set(['poll-a', 'trigger-a']),
			);
		});

		it('returns poll node ids from canonical registration state', async () => {
			await addWorkflow({ pollNodes: [pollNode] });

			expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
				new Set([pollNode.id]),
			);
		});

		it('returns only cron node ids when the workflow has no canonical registrations', () => {
			scheduledTaskManager.getTargetIds.mockReturnValue(['poll-a']);

			expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds('other-wf')).toEqual(
				new Set(['poll-a']),
			);
		});
	});

	describe('allActiveWorkflows()', () => {
		it('should return all active workflow IDs', async () => {
			await addWorkflow({ triggerNodes: [triggerNode] });

			const activeIds = activeWorkflowTriggers.allActiveWorkflows();

			expect(activeIds).toEqual([workflowId]);
		});
	});

	describe('removeAllNonWebhookTriggerWorkflows()', () => {
		it('should remove all active workflows', async () => {
			await addWorkflow({ triggerNodes: [triggerNode] });

			await activeWorkflowTriggers.removeAllNonWebhookTriggerWorkflows();

			expect(activeWorkflowTriggers.allActiveWorkflows()).toEqual([]);
			expect(scheduledTaskManager.deregisterGroup).toHaveBeenCalledWith(workflowGroup());
		});
	});

	describe('addTriggers()', () => {
		const triggerNodeA = mock<INode>({ id: 'a' });
		const triggerNodeB = mock<INode>({ id: 'b' });

		const addTriggers = async (nodeIds: string[]) =>
			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				nodeIds,
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

		it('registers only the requested trigger nodes', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(triggerResponse);

			await addTriggers(['a']);

			expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledTimes(1);
			expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledWith(
				workflow,
				triggerNodeA,
				getTriggerFunctions,
				additionalData,
				mode,
				activation,
				expect.any(Function),
			);
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
		});

		it('merges newly added triggers into an already-active workflow', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(triggerResponse);

			await addTriggers(['a']);
			await addTriggers(['b']);

			expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledTimes(2);

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a', 'b']));
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
		});

		it('closes the stored trigger response before a node starts again', async () => {
			const events: string[] = [];
			const firstResponse: ITriggerResponse = {
				closeFunction: vi.fn(async () => {
					events.push('close-first');
				}),
			};
			const secondResponse: ITriggerResponse = { closeFunction: vi.fn() };
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValueOnce(firstResponse);
			await addTriggers(['a']);
			triggersAndPollers.runTriggerFunction.mockImplementationOnce(async () => {
				events.push('start-second');
				return secondResponse;
			});

			await addTriggers(['a']);

			expect(events).toEqual(['close-first', 'start-second']);
			expect(secondResponse.closeFunction).not.toHaveBeenCalled();
		});

		it('does not start a node again when closing its stored response fails', async () => {
			const firstResponse: ITriggerResponse = {
				closeFunction: vi.fn().mockRejectedValue(new Error('close failed')),
			};
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(firstResponse);
			await addTriggers(['a']);

			await expect(addTriggers(['a'])).rejects.toThrow(WorkflowActivationError);
			expect(triggersAndPollers.runTriggerFunction).toHaveBeenCalledTimes(1);
			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(firstResponse);
		});

		it('starts a node again when its stored response fails to close with a TriggerCloseError', async () => {
			const firstResponse: ITriggerResponse = {
				closeFunction: vi
					.fn()
					.mockRejectedValue(new TriggerCloseError(triggerNodeA, { level: 'warning' })),
			};
			const secondResponse: ITriggerResponse = { closeFunction: vi.fn() };
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction
				.mockResolvedValueOnce(firstResponse)
				.mockResolvedValueOnce(secondResponse);
			await addTriggers(['a']);

			await addTriggers(['a']);

			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(secondResponse);
		});

		it('reports a trigger registration as replaced once its node starts again', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue({ closeFunction: vi.fn() });
			await addTriggers(['a']);
			await addTriggers(['a']);

			const [isFirstCurrent, isSecondCurrent] =
				triggersAndPollers.runTriggerFunction.mock.calls.map((call) => call[6]);

			expect(isFirstCurrent?.()).toBe(false);
			expect(isSecondCurrent?.()).toBe(true);
		});

		it('reports a trigger registration as not current once its node is removed', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue({ closeFunction: vi.fn() });
			await addTriggers(['a']);
			const isCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));

			expect(isCurrent?.()).toBe(false);
		});

		it('reports a trigger registration as not current, and keeps its node registered, while its close is pending', async () => {
			const response: ITriggerResponse = { closeFunction: async () => await new Promise(() => {}) };
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(response);
			await addTriggers(['a']);
			const isCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			void activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));

			expect(isCurrent?.()).toBe(false);
			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(response);
		});

		it('keeps a trigger registration current when its close fails', async () => {
			const response: ITriggerResponse = {
				closeFunction: vi.fn().mockRejectedValue(new Error('close failed')),
			};
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(response);
			await addTriggers(['a']);
			const isCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			await expect(
				activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a'])),
			).rejects.toThrow();

			expect(isCurrent?.()).toBe(true);
		});

		it('does not make an older registration current again when its late close fails after a newer one replaced it', async () => {
			let failClose = () => {};
			const oldResponse: ITriggerResponse = {
				closeFunction: async () =>
					await new Promise<void>(
						(_, reject) => (failClose = () => reject(new Error('close failed'))),
					),
			};
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValueOnce(oldResponse);
			await addTriggers(['a']);
			const isOldCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			const removal = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			const triggers = activeWorkflowTriggers.get(workflowId)!;
			triggers.delete('a');
			const newToken = triggers.addTriggerResponse('a', { closeFunction: vi.fn() });
			failClose();
			await expect(removal).rejects.toThrow();

			expect(isOldCurrent?.()).toBe(false);
			expect(triggers.isCurrent('a', newToken)).toBe(true);
		});

		it('keeps a trigger registration current when two overlapping closes of it both fail', async () => {
			const failCloses: Array<() => void> = [];
			const response: ITriggerResponse = {
				closeFunction: async () =>
					await new Promise<void>((_, reject) =>
						failCloses.push(() => reject(new Error('close failed'))),
					),
			};
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValueOnce(response);
			await addTriggers(['a']);
			const isCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			const firstRemoval = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			const secondRemoval = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			failCloses[0]();
			await expect(firstRemoval).rejects.toThrow();
			expect(isCurrent?.()).toBe(false);

			failCloses[1]();
			await expect(secondRemoval).rejects.toThrow();
			expect(isCurrent?.()).toBe(true);
		});

		describe('shareStaticData()', () => {
			const nodes = {
				A: mock<INode>({ id: 'a', name: 'A' }),
				B: mock<INode>({ id: 'b', name: 'B' }),
				P: mock<INode>({ id: 'p', name: 'P' }),
			};

			/** Registers node A with `staticData`, and returns a copy of the workflow loaded later from the database. */
			const registerA = async (staticData: IDataObject) => {
				workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
				workflow.getPollNodes.mockReturnValue([]);
				workflow.nodes = nodes;
				workflow.staticData = ObservableObject.create(staticData);
				triggersAndPollers.runTriggerFunction.mockResolvedValue({ closeFunction: vi.fn() });
				await addTriggers(['a']);
				const registered = workflow.staticData;
				const loaded = mock<Workflow>({ id: workflowId, nodes });
				return { registered, loaded };
			};

			it('keeps the node data of registered triggers and takes the rest from the loaded copy', async () => {
				const { registered, loaded } = await registerA({
					'node:A': { lastMessageUid: 201 },
					global: { count: 1 },
				});
				loaded.staticData = ObservableObject.create({
					'node:A': { lastMessageUid: 100 },
					global: { count: 2 },
				});

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['b']));

				expect(loaded.staticData).toBe(registered);
				expect(registered).toEqual({
					'node:A': { lastMessageUid: 201 },
					global: { count: 2 },
				});
			});

			it('gives a node that starts again new node data, so its old start cannot change it', async () => {
				const { registered, loaded } = await registerA({ 'node:A': { lastMessageUid: 201 } });
				const oldNodeData = registered['node:A'] as IDataObject;
				loaded.staticData = ObservableObject.create({ 'node:A': { lastMessageUid: 201 } });

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['a']));
				oldNodeData.lastMessageUid = 300;

				expect(registered['node:A']).toEqual({ lastMessageUid: 201 });
			});

			it('does not mark the shared object as changed by the refresh alone', async () => {
				const { registered, loaded } = await registerA({ global: { count: 1 } });
				loaded.staticData = ObservableObject.create({ global: { count: 2 } });
				registered.__dataChanged = false;

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['b']));

				expect(registered.__dataChanged).toBe(false);
			});

			it('keeps a change of a registered trigger that is not saved yet', async () => {
				const { registered, loaded } = await registerA({ 'node:A': { lastMessageUid: 201 } });
				loaded.staticData = ObservableObject.create({});
				(registered['node:A'] as IDataObject).lastMessageUid = 202;

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['b']));

				expect(registered.__dataChanged).toBe(true);
			});

			it('marks the shared object as changed when a nested value of new node data changes', async () => {
				const { registered, loaded } = await registerA({});
				loaded.staticData = ObservableObject.create({ 'node:B': { cursor: 1 } });
				activeWorkflowTriggers.shareStaticData(loaded, new Set(['b']));
				registered.__dataChanged = false;

				(registered['node:B'] as IDataObject).cursor = 2;

				expect(registered.__dataChanged).toBe(true);
			});

			it('takes the node data of durable pollers from the loaded copy', async () => {
				const { registered, loaded } = await registerA({ 'node:P': { cursor: 1 } });
				activeWorkflowTriggers.get(workflowId)!.addPoller('p');
				vi.spyOn(
					activeWorkflowTriggers as unknown as { getPollJobManager: () => unknown },
					'getPollJobManager',
				).mockReturnValue(mock<PollJobManager>());
				loaded.staticData = ObservableObject.create({ 'node:P': { cursor: 5 } });

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['b']));

				expect(registered['node:P']).toEqual({ cursor: 5 });
			});

			it('leaves the workflow unchanged when the workflow has no registrations', () => {
				const staticData = ObservableObject.create({ global: { count: 1 } });
				const loaded = mock<Workflow>({ id: workflowId, nodes });
				loaded.staticData = staticData;

				activeWorkflowTriggers.shareStaticData(loaded, new Set(['a']));

				expect(loaded.staticData).toBe(staticData);
			});
		});

		it('does not untrack a newer registration when a late close of an older one settles', async () => {
			let finishClose = () => {};
			const oldResponse: ITriggerResponse = {
				closeFunction: async () => await new Promise<void>((resolve) => (finishClose = resolve)),
			};
			const newResponse: ITriggerResponse = { closeFunction: vi.fn() };
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValueOnce(oldResponse);
			await addTriggers(['a']);

			const removal = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			// A newer registration replaces the old one while the old close is still pending.
			const triggers = activeWorkflowTriggers.get(workflowId)!;
			triggers.delete('a');
			triggers.addTriggerResponse('a', newResponse);
			finishClose();
			await removal;

			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(newResponse);
		});

		it('gives a new response of a node its own token and close count', async () => {
			let failClose = () => {};
			const oldResponse: ITriggerResponse = {
				closeFunction: async () =>
					await new Promise<void>(
						(_, reject) => (failClose = () => reject(new Error('close failed'))),
					),
			};
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValueOnce(oldResponse);
			await addTriggers(['a']);
			const isOldCurrent = triggersAndPollers.runTriggerFunction.mock.calls[0][6];

			const removal = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			// An overlapping start stores a new response without a delete first.
			const triggers = activeWorkflowTriggers.get(workflowId)!;
			const newToken = triggers.addTriggerResponse('a', { closeFunction: vi.fn() });
			expect(triggers.isCurrent('a', newToken)).toBe(true);

			failClose();
			await expect(removal).rejects.toThrow();

			expect(triggers.isCurrent('a', newToken)).toBe(true);
			expect(isOldCurrent?.()).toBe(false);
		});

		it('shares workflow state across concurrent single-node registrations', async () => {
			const responseA = mock<ITriggerResponse>();
			const responseB = mock<ITriggerResponse>();
			const deferredA = createDeferredPromise<ITriggerResponse>();
			const deferredB = createDeferredPromise<ITriggerResponse>();
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockImplementation(async (_workflow, node) =>
				node.id === 'a' ? await deferredA.promise : await deferredB.promise,
			);

			const addA = addTriggers(['a']);
			const addB = addTriggers(['b']);

			expect(activeWorkflowTriggers.get(workflowId)).toBeDefined();

			deferredB.resolve(responseB);
			deferredA.resolve(responseA);
			await Promise.all([addA, addB]);

			expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
				new Set(['a', 'b']),
			);
			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(responseA);
			expect(activeWorkflowTriggers.get(workflowId)?.get('b')).toBe(responseB);
		});

		it('keeps the successful concurrent registration when another one fails', async () => {
			const responseA = mock<ITriggerResponse>();
			const deferredA = createDeferredPromise<ITriggerResponse>();
			const deferredB = createDeferredPromise<ITriggerResponse>();
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockImplementation(async (_workflow, node) =>
				node.id === 'a' ? await deferredA.promise : await deferredB.promise,
			);

			const addA = addTriggers(['a']);
			const addB = addTriggers(['b']);

			deferredB.reject(new Error('activation failed'));
			await expect(addB).rejects.toThrow('activation failed');

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			deferredA.resolve(responseA);
			await addA;

			expect(activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId)).toEqual(
				new Set(['a']),
			);
			expect(activeWorkflowTriggers.get(workflowId)?.get('a')).toBe(responseA);
			expect(activeWorkflowTriggers.get(workflowId)?.has('b')).toBe(false);
			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(workflowGroup(), 'b');
			expect(scheduledTaskManager.deregisterTarget).not.toHaveBeenCalledWith(workflowGroup(), 'a');
		});
	});

	describe('removeTriggers()', () => {
		const triggerNodeA = mock<INode>({ id: 'a' });
		const triggerNodeB = mock<INode>({ id: 'b' });
		const pollNodeP = mock<INode>({ id: 'p' });
		const responseA = mock<ITriggerResponse>();
		const responseB = mock<ITriggerResponse>();

		const addTriggerNodesAB = async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockImplementation(async (_workflow, node) =>
				node.id === 'a' ? responseA : responseB,
			);

			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				['a', 'b'],
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);
		};

		it('closes only the targeted trigger and deregisters its cron, leaving others active', async () => {
			await addTriggerNodesAB();

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));

			expect(responseA.closeFunction).toHaveBeenCalled();
			expect(responseB.closeFunction).not.toHaveBeenCalled();
			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(workflowGroup(), 'a');
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
		});

		it('drops the workflow once its last trigger registration is removed', async () => {
			await addTriggerNodesAB();

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a', 'b']));

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
		});

		it('keeps workflow state during concurrent removals until the last trigger is gone', async () => {
			const closeA = createDeferredPromise();
			const closeB = createDeferredPromise();
			const deferredResponseA = mock<ITriggerResponse>({
				closeFunction: vi.fn(async () => await closeA.promise),
			});
			const deferredResponseB = mock<ITriggerResponse>({
				closeFunction: vi.fn(async () => await closeB.promise),
			});
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA, triggerNodeB]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockImplementation(async (_workflow, node) =>
				node.id === 'a' ? deferredResponseA : deferredResponseB,
			);

			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				['a', 'b'],
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

			const removeA = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));
			const removeB = activeWorkflowTriggers.removeTriggers(workflowId, new Set(['b']));
			await flushPromises();

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			closeA.resolve(undefined);
			await flushPromises();

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			closeB.resolve(undefined);
			await Promise.all([removeA, removeB]);

			expect(deferredResponseA.closeFunction).toHaveBeenCalledTimes(1);
			expect(deferredResponseB.closeFunction).toHaveBeenCalledTimes(1);
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
		});

		it('keeps the workflow entry until the last trigger or cron is gone', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(responseA);
			scheduledTaskManager.hasGroup.mockReturnValueOnce(true).mockReturnValueOnce(false);

			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				['a'],
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));

			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['cron-a']));

			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(workflowGroup(), 'a');
			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(workflowGroup(), 'cron-a');
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
		});

		it('keeps the workflow active while a poll registration remains', async () => {
			workflow.getTriggerNodes.mockReturnValue([triggerNodeA]);
			workflow.getPollNodes.mockReturnValue([pollNodeP]);
			triggersAndPollers.runTriggerFunction.mockResolvedValue(responseA);
			getPollFunctions.mockReturnValue(pollFunctions);
			pollFunctions.getNodeParameter
				.calledWith('pollTimes')
				.mockReturnValue({ item: [{ mode: 'everyMinute' }] });
			triggersAndPollers.runPollFunction.mockResolvedValue(null);

			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				['a', 'p'],
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['a']));

			expect(responseA.closeFunction).toHaveBeenCalled();
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(true);
		});

		it('deregisters crons for a poll node with no trigger response', async () => {
			workflow.getTriggerNodes.mockReturnValue([]);
			workflow.getPollNodes.mockReturnValue([pollNodeP]);
			getPollFunctions.mockReturnValue(pollFunctions);
			pollFunctions.getNodeParameter
				.calledWith('pollTimes')
				.mockReturnValue({ item: [{ mode: 'everyMinute' }] });
			triggersAndPollers.runPollFunction.mockResolvedValue(null);

			await activeWorkflowTriggers.addTriggers(
				workflowId,
				workflow,
				['p'],
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

			await activeWorkflowTriggers.removeTriggers(workflowId, new Set(['p']));

			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(workflowGroup(), 'p');
			expect(activeWorkflowTriggers.isActive(workflowId)).toBe(false);
		});
	});

	describe('ScheduledTaskManager cron cleanup', () => {
		const hourly = '0 * * * *' as CronExpression;
		let realLogger: ReturnType<typeof mock<Logger>>;
		let realScheduledTaskManager: ScheduledTaskManager;
		let activeWorkflowTriggersReal: ActiveWorkflowTriggers;

		const registerStrandedCron = (id: string, nodeId = 'schedule-node') =>
			realScheduledTaskManager.register(
				{
					group: workflowGroup(id),
					targetId: nodeId,
					timezone: 'GMT',
					expression: hourly,
				},
				vi.fn(),
			);

		beforeEach(() => {
			vi.useFakeTimers();
			realLogger = mock<Logger>();
			realLogger.scoped.mockReturnValue(realLogger);
			realScheduledTaskManager = new ScheduledTaskManager(
				mock<InstanceSettings>({ isLeader: true }),
				mock<Logger>({ scoped: vi.fn().mockReturnValue(mock<Logger>()) }),
				mock(),
			);
			activeWorkflowTriggersReal = new ActiveWorkflowTriggers(
				realLogger,
				realScheduledTaskManager,
				triggersAndPollers,
				errorReporter,
				new PollTriggerExecutor(realLogger, triggersAndPollers, tracing, errorReporter),
			);
		});

		afterEach(() => {
			realScheduledTaskManager.deregisterGroups(WORKFLOW_SCHEDULE_GROUP_TYPE);
			vi.useRealTimers();
		});

		it('should stop a stranded cron on remove and report it as removed even when the workflow is not active in memory', async () => {
			// A cron registered in the ScheduledTaskManager while the workflow is not
			// tracked as active in memory must still be stoppable via remove(), and
			// counts as a removal so callers (e.g. the follower ghost sweep) see it.
			registerStrandedCron(workflowId);
			expect(realScheduledTaskManager.hasGroup(workflowGroup())).toBe(true);
			expect(activeWorkflowTriggersReal.isActive(workflowId)).toBe(false);

			const result = await activeWorkflowTriggersReal.remove(workflowId);

			expect(result).toBe(true);
			expect(realScheduledTaskManager.hasGroup(workflowGroup())).toBe(false);
		});

		it('should warn when it deregisters a cron for a workflow not active in memory', async () => {
			registerStrandedCron(workflowId);

			await activeWorkflowTriggersReal.remove(workflowId);

			// Stopping a cron for a not-active workflow is unexpected, so it's surfaced.
			expect(realLogger.warn).toHaveBeenCalledWith(
				expect.stringContaining('Deregistered orphaned crons'),
				{ workflowId },
			);
		});

		it('should deregister crons not tracked as active on removeAll', async () => {
			// removeAll must also stop crons whose workflow is no longer tracked as active.
			registerStrandedCron('orphan-workflow');
			expect(activeWorkflowTriggersReal.isActive('orphan-workflow')).toBe(false);
			expect(realScheduledTaskManager.hasGroup(workflowGroup('orphan-workflow'))).toBe(true);

			await activeWorkflowTriggersReal.removeAllNonWebhookTriggerWorkflows();

			expect(realScheduledTaskManager.hasGroup(workflowGroup('orphan-workflow'))).toBe(false);
		});

		it('should leave no registered cron when a later trigger node fails activation', async () => {
			// First trigger registers a cron, second throws → activation fails and the
			// already-registered cron must not be left behind.
			workflow.getTriggerNodes.mockReturnValue([
				mock<INode>({ id: 'trigger-node' }),
				mock<INode>({ id: 'failing-trigger-node' }),
			]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction
				.mockImplementationOnce(async () => {
					realScheduledTaskManager.register(
						{
							group: workflowGroup(),
							targetId: 'trigger-node',
							timezone: 'GMT',
							expression: hourly,
						},
						vi.fn(),
					);
					return triggerResponse;
				})
				.mockRejectedValueOnce(new Error('Trigger activation failed'));

			await expect(
				activeWorkflowTriggersReal.addAllTriggers(
					workflowId,
					workflow,
					additionalData,
					mode,
					activation,
					getTriggerFunctions,
					getPollFunctions,
				),
			).rejects.toThrow(WorkflowActivationError);

			expect(realScheduledTaskManager.hasGroup(workflowGroup())).toBe(false);
		});

		it('should leave no registered cron when a later poll node fails activation', async () => {
			// First poll node registers its cron, second fails its test poll → the
			// registered cron must be torn down. The cron is keyed by workflowId, so it
			// must match the id passed to addAllTriggers().
			workflow.id = workflowId;
			workflow.getTriggerNodes.mockReturnValue([]);
			workflow.getPollNodes.mockReturnValue([
				mock<INode>({ id: 'poll-a' }),
				mock<INode>({ id: 'poll-b' }),
			]);
			getPollFunctions.mockReturnValue(pollFunctions);
			pollFunctions.getNodeParameter
				.calledWith('pollTimes')
				.mockReturnValue({ item: [{ mode: 'everyMinute' }] });
			triggersAndPollers.runPollFunction
				.mockResolvedValueOnce(null)
				.mockRejectedValueOnce(new Error('Failed to activate poll trigger'));

			await expect(
				activeWorkflowTriggersReal.addAllTriggers(
					workflowId,
					workflow,
					additionalData,
					mode,
					activation,
					getTriggerFunctions,
					getPollFunctions,
				),
			).rejects.toThrow(WorkflowActivationError);

			expect(realScheduledTaskManager.hasGroup(workflowGroup())).toBe(false);
		});

		it('should tear down a lingering cron before re-adding so reactivation does not leave a duplicate', async () => {
			// A cron left over from a previously rolled-back activation
			// must be torn down before the new one registers
			// otherwise both would coexist and fire, duplicating executions.
			registerStrandedCron(workflowId, 'stale-node');
			expect(realScheduledTaskManager.getTargetIds(workflowGroup())).toEqual(['stale-node']);

			workflow.id = workflowId;
			workflow.getTriggerNodes.mockReturnValue([mock<INode>({ id: 'fresh-node' })]);
			workflow.getPollNodes.mockReturnValue([]);
			triggersAndPollers.runTriggerFunction.mockImplementationOnce(async () => {
				realScheduledTaskManager.register(
					{
						group: workflowGroup(),
						targetId: 'fresh-node',
						timezone: 'GMT',
						expression: hourly,
					},
					vi.fn(),
				);
				return triggerResponse;
			});

			await activeWorkflowTriggersReal.addAllTriggers(
				workflowId,
				workflow,
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);

			// Only the newly registered cron remains; the stale one was removed
			expect(realScheduledTaskManager.getTargetIds(workflowGroup())).toEqual(['fresh-node']);
		});
	});
	describe('poll triggers via the durable scheduler', () => {
		const customCron = '0 * * * *' as CronExpression;

		// Spy on the container rather than `Container.set`: setting an abstract
		// token pollutes it for the rest of the file, since its metadata never clears.
		let currentPollJobManager: PollJobManager | undefined;

		beforeEach(() => {
			currentPollJobManager = undefined;
			const realHas = Container.has.bind(Container);
			const realGet = Container.get.bind(Container);
			vi.spyOn(Container, 'has').mockImplementation((token) =>
				token === PollJobManager ? currentPollJobManager !== undefined : realHas(token),
			);
			vi.spyOn(Container, 'get').mockImplementation((token) =>
				token === PollJobManager ? currentPollJobManager : realGet(token),
			);
		});

		afterEach(() => {
			vi.mocked(Container.has).mockRestore();
			vi.mocked(Container.get).mockRestore();
		});

		const buildTriggers = (pollJobManager?: PollJobManager) => {
			currentPollJobManager = pollJobManager;
			return new ActiveWorkflowTriggers(
				logger,
				scheduledTaskManager,
				triggersAndPollers,
				errorReporter,
				new PollTriggerExecutor(logger, triggersAndPollers, tracing, errorReporter),
			);
		};

		const buildDurablePollJobManager = (inserted = false) => {
			const pollJobManager = mock<PollJobManager>();
			pollJobManager.register.mockResolvedValue({ inserted });
			return pollJobManager;
		};

		const activatePoll = async (
			triggers: ActiveWorkflowTriggers,
			pollTimes: PollTimes = { item: [{ mode: 'custom', cronExpression: customCron }] },
		) => {
			workflow.getTriggerNodes.mockReturnValue([]);
			workflow.getPollNodes.mockReturnValue([pollNode]);
			getPollFunctions.mockReturnValue(pollFunctions);
			pollFunctions.getNodeParameter.calledWith('pollTimes').mockReturnValue(pollTimes);
			// Reset to drop any `*Once` implementations queued but left unconsumed by
			// earlier tests, which `vi.clearAllMocks()` does not clear.
			triggersAndPollers.runPollFunction.mockReset();
			triggersAndPollers.runPollFunction.mockResolvedValue(null);

			await triggers.addAllTriggers(
				workflowId,
				workflow,
				additionalData,
				mode,
				activation,
				getTriggerFunctions,
				getPollFunctions,
			);
		};

		it.each([
			{
				name: 'no durable manager bound: registers an in-memory cron and polls once',
				buildManager: undefined,
				expectRegisterCalled: false,
				expectRunPollCalls: 1,
				expectCronRegistered: true,
			},
			{
				name: 'manager bound and freshly inserted: provisions the durable job, skips the cron, polls once inline to seed the cursor',
				buildManager: () => buildDurablePollJobManager(true),
				expectRegisterCalled: true,
				expectRunPollCalls: 1,
				expectCronRegistered: false,
			},
			{
				name: 'manager bound and a pure reconcile: provisions the durable job, skips the cron, does not re-poll',
				buildManager: () => buildDurablePollJobManager(false),
				expectRegisterCalled: true,
				expectRunPollCalls: 0,
				expectCronRegistered: false,
			},
			{
				name: 'manager bound to the no-op implementation: falls back to the in-memory cron',
				buildManager: () => new NoOpPollJobManager(),
				expectRegisterCalled: false,
				expectRunPollCalls: 1,
				expectCronRegistered: true,
			},
		])(
			'$name',
			async ({ buildManager, expectRegisterCalled, expectRunPollCalls, expectCronRegistered }) => {
				const pollJobManager = buildManager?.();
				const triggers = buildTriggers(pollJobManager);

				await activatePoll(triggers);

				if (expectRegisterCalled) {
					expect(vi.mocked((pollJobManager as PollJobManager).register)).toHaveBeenCalledWith(
						workflowId,
						pollNode,
						[{ mode: 'custom', cronExpression: customCron }],
						workflow.timezone,
					);
				} else if (pollJobManager && !(pollJobManager instanceof NoOpPollJobManager)) {
					expect(vi.mocked((pollJobManager as PollJobManager).register)).not.toHaveBeenCalled();
				}

				expect(triggersAndPollers.runPollFunction).toHaveBeenCalledTimes(expectRunPollCalls);

				if (expectCronRegistered) {
					expect(scheduledTaskManager.register).toHaveBeenCalledWith(
						{
							group: workflowGroup(),
							targetId: pollNode.id,
							timezone: workflow.timezone,
							expression: customCron,
						},
						expect.any(Function),
					);
				} else {
					expect(scheduledTaskManager.register).not.toHaveBeenCalled();
				}
			},
		);

		it('provisions nothing when the sub-minute guard fails activation', async () => {
			// The guard rejects before the branch, so a rejected activation creates
			// neither a durable job nor an in-memory cron.
			const pollJobManager = buildDurablePollJobManager();
			const triggers = buildTriggers(pollJobManager);

			await expect(
				activatePoll(triggers, {
					item: [{ mode: 'custom', cronExpression: '* * * * * *' as CronExpression }],
				}),
			).rejects.toThrow('The polling interval is too short. It has to be at least a minute.');

			expect(pollJobManager.register).not.toHaveBeenCalled();
			expect(scheduledTaskManager.register).not.toHaveBeenCalled();
		});

		// Durable job rows are torn down elsewhere (deactivate/delete/republish), not
		// by this in-memory teardown, so removeTriggers never touches the manager.
		it('removeTriggers clears only the legacy cron for a removed poll node, without touching the durable manager', async () => {
			const pollJobManager = buildDurablePollJobManager();
			const triggers = buildTriggers(pollJobManager);

			await activatePoll(triggers);
			pollJobManager.register.mockClear();

			await triggers.removeTriggers(workflowId, new Set([pollNode.id]));

			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
				workflowGroup(),
				pollNode.id,
			);
			expect(pollJobManager.register).not.toHaveBeenCalled();
		});
	});
});
