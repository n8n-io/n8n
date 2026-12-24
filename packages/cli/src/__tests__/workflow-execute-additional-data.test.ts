import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	CodeExecutionBackend,
	EventService,
	ExecutionLedger,
	UrlService,
	WorkflowPublishedDataService,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { ExecutionsConfig, GlobalConfig, type NodesConfig, WorkflowsConfig } from '@n8n/config';
import type { WorkflowEntity, Project, WorkflowHistory } from '@n8n/db';
import {
	ExecutionRepository,
	ExecutionDataRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ExecutionLifecycleHooks, ExternalSecretsProxy, WorkflowExecute } from 'n8n-core';
import type {
	EnvProviderState,
	IExecuteData,
	IExecuteFunctions,
	IWorkflowBase,
	IExecuteWorkflowInfo,
	IWorkflowExecuteAdditionalData,
	ExecuteWorkflowOptions,
	IRun,
	INodeExecutionData,
	INode,
	INodeType,
	ITaskData,
	WorkflowExecuteMode,
	ExecuteAgentWorkflowContext,
	IExecutionContext,
	IRunExecutionData,
	IWorkflowExecutionDataProcess,
	Workflow,
} from 'n8n-workflow';
import { ManualExecutionCancelledError, createRunExecutionData } from 'n8n-workflow';
import { OperationalError, UserError } from '@n8n/errors';
import type PCancelable from 'p-cancelable';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { SubExecutionTracker } from '@/scaling/sub-execution-tracker';
import { CredentialsHelper } from '@/credentials-helper';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import {
	CredentialsPermissionChecker,
	SubworkflowPolicyChecker,
	WorkflowPreExecute,
} from '@/executions/pre-execution-checks';
import { ExternalHooks } from '@/external-hooks';
import { hashAgentSandboxPrincipal } from '@/modules/agents/agent-sandbox-principal';
import { AgentWorkflowExecutionService } from '@/modules/agents/agent-workflow-execution.service';
import { AgentsService } from '@/modules/agents/agents.service';
import { AgentsSettingsService } from '@/modules/agents/agents-settings.service';
import { DataTableProxyService } from '@n8n/backend-module-data-table';
import { NodeTypes } from '@/node-types';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import { Telemetry } from '@/telemetry';
import {
	executeAgent,
	executeWorkflow,
	getBase,
	getRunData,
	getDraftWorkflowData,
	getPublishedWorkflowData,
	buildSubWorkflowOutput,
	triggerReturnsLastRunOnly,
} from '@/workflow-execute-additional-data';
import * as WorkflowHelpers from '@/workflow-helpers';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

const EXECUTION_ID = '123';
const LAST_NODE_EXECUTED = 'Last node executed';

const getMockRun = ({ lastNodeOutput }: { lastNodeOutput: Array<INodeExecutionData[] | null> }) =>
	mock<IRun>({
		data: {
			subWorkflowOutput: undefined,
			resultData: {
				runData: {
					[LAST_NODE_EXECUTED]: [
						{
							startTime: 100,
							data: {
								main: lastNodeOutput,
							},
						},
					],
				},
				lastNodeExecuted: LAST_NODE_EXECUTED,
			},
		},
		finished: true,
		mode: 'manual',
		startedAt: new Date(),
		status: 'new',
		waitTill: undefined,
	});

const getCancelablePromise = async (run: IRun) =>
	await mock<PCancelable<IRun>>({
		then: vi
			.fn()
			.mockImplementation(async (onfulfilled) => await Promise.resolve(run).then(onfulfilled)),
		catch: vi
			.fn()
			.mockImplementation(async (onrejected) => await Promise.resolve(run).catch(onrejected)),
		finally: vi
			.fn()
			.mockImplementation(async (onfinally) => await Promise.resolve(run).finally(onfinally)),
		[Symbol.toStringTag]: 'PCancelable',
	});

const processRunExecutionData = vi.fn();

const executeErrorWorkflow = vi.fn();
vi.mock('@/execution-lifecycle/execute-error-workflow', () => ({
	executeErrorWorkflow: (...args: unknown[]) => executeErrorWorkflow(...args),
}));

vi.mock('n8n-core', async () => ({
	__esModule: true,
	...(await vi.importActual<typeof import('n8n-core')>('n8n-core')),
	WorkflowExecute: vi.fn(function () {
		return { processRunExecutionData };
	}),
}));

// The re-entry guard only needs the metadata key from this module; mocking it
// keeps the heavy callable-workflow import graph out of this suite.
vi.mock('@/modules/agents/tools/workflow-guardrail-check', () => ({
	GUARDRAIL_CHECK_FOR_KEY: 'guardrailCheckFor',
}));

// A deep mock would invent an abort signal without listeners.
const mockExecuteOptions = (options: Partial<ExecuteWorkflowOptions> = {}) =>
	mock<ExecuteWorkflowOptions>({ abortSignal: undefined, ...options });

describe('WorkflowExecuteAdditionalData', () => {
	const variablesService = mockInstance(VariablesService);
	variablesService.getAllCached.mockResolvedValue([]);
	const credentialsHelper = mockInstance(CredentialsHelper);
	const externalSecretsProxy = mockInstance(ExternalSecretsProxy);
	const eventService = mockInstance(EventService);
	mockInstance(ExternalHooks);
	Container.set(VariablesService, variablesService);
	Container.set(CredentialsHelper, credentialsHelper);
	Container.set(ExternalSecretsProxy, externalSecretsProxy);
	const executionRepository = mockInstance(ExecutionRepository);
	const executionPersistenceMock = mockInstance(ExecutionPersistence);
	executionPersistenceMock.deleteInFlightExecution.mockResolvedValue({ ended: false });
	executionPersistenceMock.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: false });
	mockInstance(ExecutionDataRepository);
	mockInstance(Telemetry);
	const workflowRepository = mockInstance(WorkflowRepository);
	const activeExecutions = mockInstance(ActiveExecutions);
	const subExecutionTracker = mockInstance(SubExecutionTracker);
	const credentialsPermissionChecker = mockInstance(CredentialsPermissionChecker);
	mockInstance(SubworkflowPolicyChecker);
	const workflowPreExecute = mockInstance(WorkflowPreExecute);
	const admission = mock<PolicyCleared<'executionAdmission'>>();
	mockInstance(WorkflowStatisticsService);
	mockInstance(WorkflowPublishHistoryRepository);
	mockInstance(DataTableProxyService);
	mockInstance(WorkflowHookContextService);
	const workflowPublishedDataService = mockInstance(WorkflowPublishedDataService);
	const deprecatedNodeTypes = mock<NodeTypes>();
	deprecatedNodeTypes.getByNameAndVersion.mockImplementation((type) =>
		type === 'n8n-nodes-base.function'
			? mock<INodeType>({ description: { deprecated: true } })
			: mock<INodeType>(),
	);
	Container.set(
		DeprecatedNodesValidationService,
		new DeprecatedNodesValidationService(
			mock<Logger>(),
			mock<NodesConfig>({ blockDeprecated: true }),
			deprecatedNodeTypes,
		),
	);
	const workflowsConfig = Container.get(WorkflowsConfig);
	afterEach(() => {
		// Keep the default (flag off) for every test; flag-on tests opt in.
		workflowsConfig.useWorkflowPublicationService = false;
	});
	beforeEach(() => {
		workflowPreExecute.run.mockResolvedValue({ admission });
	});

	const urlService = mockInstance(UrlService);
	Container.set(UrlService, urlService);

	test('logAiEvent should call MessageEventBus', async () => {
		const additionalData = await getBase({ userId: 'user-id', workflowId: 'workflow-id' });

		const eventName = 'ai-messages-retrieved-from-memory';
		const payload = {
			msg: 'test message',
			executionId: '123',
			nodeName: 'n8n-memory',
			workflowId: 'workflow-id',
			workflowName: 'workflow-name',
			nodeType: 'n8n-memory',
		};

		additionalData.logAiEvent(eventName, payload);

		expect(eventService.emit).toHaveBeenCalledTimes(1);
		expect(eventService.emit).toHaveBeenCalledWith(eventName, payload);
	});

	describe('executeWorkflow', () => {
		const runWithData = getMockRun({
			lastNodeOutput: [[{ json: { test: 1 } }]],
		});
		const ownershipService = mockInstance(OwnershipService);

		beforeEach(() => {
			// Both this and the executeAgent describe call mockInstance(OwnershipService),
			// which each Container.set a fresh mock. Re-bind ours so the source resolves it.
			Container.set(OwnershipService, ownershipService);
			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: EXECUTION_ID,
					name: 'Test Workflow',
					active: true,
					activeVersionId: 'active-version-id',
					activeVersion: {
						nodes: [],
						connections: {},
					},
					nodes: [],
					connections: {},
					staticData: {},
				}),
			);
			activeExecutions.addNewRun.mockResolvedValue(EXECUTION_ID);
			credentialsPermissionChecker.check.mockResolvedValue({ personalCredentialsCount: 0 });
			workflowPreExecute.run.mockResolvedValue({ admission });
			processRunExecutionData.mockReturnValue(getCancelablePromise(runWithData));
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-id-1', name: 'Mock Project', type: 'team' }),
			);
		});

		it('creates the row with the admission token from preExecute', async () => {
			await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: true }),
			);

			expect(activeExecutions.addNewRun).toHaveBeenCalledWith(expect.anything(), admission);
		});

		it('does not persist when preExecute blocks the run', async () => {
			workflowPreExecute.run.mockRejectedValue(new Error('blocked'));

			await expect(
				executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				),
			).rejects.toThrow('blocked');

			expect(activeExecutions.addNewRun).not.toHaveBeenCalled();
		});

		it('passes the owner project id and type of the sub-workflow to preExecute', async () => {
			workflowPreExecute.run.mockRejectedValue(new Error('blocked'));

			await expect(
				executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				),
			).rejects.toThrow('blocked');

			expect(workflowPreExecute.run.mock.calls[0][4]).toBe('project-id-1');
			expect(workflowPreExecute.run.mock.calls[0][5]).toBe('team');
		});

		it.each([false, true])(
			'persists caller lastRunOnly=%s before the child starts',
			async (returnLastRunOnly) => {
				const workflowData = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'trigger',
							name: 'Start',
							type: 'n8n-nodes-base.executeWorkflowTrigger',
							typeVersion: 1.3,
							position: [0, 0],
							parameters: {},
						},
					],
					connections: {},
				});
				activeExecutions.addNewRun.mockImplementationOnce(async (runData) => {
					expect(runData.executionData?.subWorkflowOutput).toEqual({
						lastRunOnly: returnLastRunOnly,
					});
					throw new Error('Stop after persistence check');
				});
				await expect(
					executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>(),
						{
							...mockExecuteOptions(),
							loadedWorkflowData: workflowData,
							loadedRunData: undefined,
							returnLastRunOnly,
						},
					),
				).rejects.toThrow('Stop after persistence check');
			},
		);

		it('passes the owner project of the sub-workflow to the active execution', async () => {
			activeExecutions.addNewRun.mockImplementationOnce(async () => {
				throw new Error('Stop after persistence check');
			});

			await expect(
				executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					{
						...mock<ExecuteWorkflowOptions>(),
						loadedWorkflowData: mock<IWorkflowBase>({
							nodes: [
								{
									id: 'trigger',
									name: 'Start',
									type: 'n8n-nodes-base.executeWorkflowTrigger',
									typeVersion: 1.3,
									position: [0, 0],
									parameters: {},
								},
							],
							connections: {},
						}),
						loadedRunData: undefined,
					},
				),
			).rejects.toThrow('Stop after persistence check');

			expect(activeExecutions.addNewRun).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'project-id-1' }),
				admission,
			);
		});

		it('keeps the saved output policy when supplied run data is reused', async () => {
			const executionData = createRunExecutionData({ subWorkflowOutput: { lastRunOnly: true } });
			activeExecutions.addNewRun.mockImplementationOnce(async (runData) => {
				expect(runData.executionData?.subWorkflowOutput).toEqual({ lastRunOnly: true });
				throw new Error('Stop after persistence check');
			});
			await expect(
				executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					{
						...mockExecuteOptions(),
						loadedWorkflowData: undefined,
						loadedRunData: { ...mock<IWorkflowExecutionDataProcess>(), executionData },
						returnLastRunOnly: false,
					},
				),
			).rejects.toThrow('Stop after persistence check');
		});

		it('persists explicit parent binary grants in the child run data', async () => {
			const workflowData = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'trigger',
						name: 'Start',
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.3,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});
			activeExecutions.addNewRun.mockImplementationOnce(async (runData) => {
				expect(runData.executionData?.binaryDataAccess).toEqual(['parent-binary-id']);
				throw new Error('Stop after persistence check');
			});

			await expect(
				executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					{
						parentWorkflowId: 'parent-id',
						loadedWorkflowData: workflowData,
						binaryDataAccess: ['parent-binary-id'],
					},
				),
			).rejects.toThrow('Stop after persistence check');
		});

		it('keeps the request guard of a run on its sub-workflows', async () => {
			const nodeRequestGuard = vi.fn();
			const evalLlmMockHandler = vi.fn();
			await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>({ nodeRequestGuard, evalLlmMockHandler }),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
			);

			const subExecutionData = vi.mocked(WorkflowExecute).mock.calls.at(-1)?.[0];
			expect(subExecutionData?.nodeRequestGuard).toBe(nodeRequestGuard);
			// The mock answers the hosts that the guard refuses.
			expect(subExecutionData?.evalLlmMockHandler).toBe(evalLlmMockHandler);
		});

		it.each<{ parentRootMode: WorkflowExecuteMode | undefined; parentMode: WorkflowExecuteMode }>([
			{ parentRootMode: undefined, parentMode: 'manual' },
			{ parentRootMode: 'manual', parentMode: 'integrated' },
		])(
			'persists the root execution mode before the child starts (parent root mode $parentRootMode, parent mode $parentMode)',
			async ({ parentRootMode, parentMode }) => {
				const workflowData = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'trigger',
							name: 'Start',
							type: 'n8n-nodes-base.executeWorkflowTrigger',
							typeVersion: 1.3,
							position: [0, 0],
							parameters: {},
						},
					],
					connections: {},
				});
				activeExecutions.addNewRun.mockImplementationOnce(async (runData) => {
					expect(runData.executionData?.rootExecutionMode).toBe('manual');
					throw new Error('Stop after persistence check');
				});
				await expect(
					executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>({ rootExecutionMode: parentRootMode }),
						{
							...mockExecuteOptions(),
							loadedWorkflowData: workflowData,
							loadedRunData: undefined,
							executionMode: parentMode,
						},
					),
				).rejects.toThrow('Stop after persistence check');
			},
		);

		it('should execute workflow, return data and execution id', async () => {
			const response = await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
			);

			expect(response).toEqual({
				data: runWithData.data.resultData.runData[LAST_NODE_EXECUTED][0].data!.main,
				executionId: EXECUTION_ID,
			});
		});

		it('should execute workflow, skip waiting', async () => {
			const response = await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: true }),
			);

			expect(response).toEqual({
				data: [null],
				executionId: EXECUTION_ID,
			});
		});

		it('should set sub workflow execution as running', async () => {
			await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined }),
			);

			expect(executionRepository.setRunning).toHaveBeenCalledWith(EXECUTION_ID);
		});

		it('should return waitTill property when workflow execution is waiting', async () => {
			const waitTill = new Date();
			runWithData.waitTill = waitTill;

			const response = await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
			);

			expect(response).toEqual({
				data: runWithData.data.resultData.runData[LAST_NODE_EXECUTED][0].data!.main,
				executionId: EXECUTION_ID,
				waitTill,
			});
		});

		it('should pass workflowId to getBase when executing subworkflow', async () => {
			const getVariablesSpy = vi.spyOn(WorkflowHelpers, 'getVariables');
			const workflowId = 'test-workflow-123';

			const workflowWithId = mock<WorkflowEntity>({
				id: workflowId,
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'active-version-id',
				activeVersion: {
					nodes: [],
					connections: {},
				},
				nodes: [],
				connections: {},
				staticData: {},
			});

			workflowRepository.get.mockResolvedValueOnce(workflowWithId);

			await executeWorkflow(
				mock<IExecuteWorkflowInfo>({ id: workflowId }),
				mock<IWorkflowExecuteAdditionalData>(),
				mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
			);

			// getBase backfills projectId from the workflow owner (mocked to
			// 'project-id-1' in this describe's beforeEach) before calling getVariables.
			expect(getVariablesSpy).toHaveBeenCalledWith(workflowId, 'project-id-1');
		});

		describe('credential permission check routing', () => {
			const nodeTypes = mockInstance(NodeTypes);
			const workflowStaticDataService = mockInstance(WorkflowStaticDataService);
			const nodeType = mock<INodeType>({ description: { properties: [] } });
			const nodes: INode[] = [
				{
					id: 'trigger',
					name: 'Trigger',
					type: 'n8n-nodes-base.executeWorkflowTrigger',
					typeVersion: 1.1,
					position: [0, 0],
					parameters: {},
				},
			];
			// Plain object: inline code is structure-validated, which a deep mock fails.
			const subWorkflowData = (): IWorkflowBase =>
				({
					id: 'sub-id',
					name: 'Sub Workflow',
					nodes: structuredClone(nodes),
					connections: {},
					staticData: {},
					settings: {},
				}) as IWorkflowBase;

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
				vi.mocked(credentialsPermissionChecker.check).mockClear();
				vi.mocked(credentialsPermissionChecker.checkForUser).mockClear();
				vi.mocked(WorkflowExecute).mockClear();
			});

			it('checks credentials against the triggering user for an inline sub-workflow', async () => {
				await executeWorkflow(
					{ code: subWorkflowData() },
					// `rootExecutionMode` explicit: a deep mock auto-stubs every
					// property, so leaving it out would hand `??` a truthy proxy.
					mock<IWorkflowExecuteAdditionalData>({
						userId: 'user-1',
						rootExecutionMode: undefined,
					}),
					{ parentWorkflowId: 'parent-1', executionMode: 'manual' },
				);

				expect(credentialsPermissionChecker.checkForUser).toHaveBeenCalledTimes(1);
				expect(vi.mocked(credentialsPermissionChecker.checkForUser).mock.calls[0][0]).toBe(
					'user-1',
				);
				expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
			});

			it('rejects an inline sub-workflow with a non-boolean disabled flag', async () => {
				const code = subWorkflowData();
				code.nodes = code.nodes.map((n) => ({ ...n, disabled: 1 as unknown as boolean }));

				await expect(
					executeWorkflow({ code }, mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }), {
						parentWorkflowId: 'parent-1',
						executionMode: 'manual',
					}),
				).rejects.toThrow('Workflow structure is invalid');
				expect(credentialsPermissionChecker.checkForUser).not.toHaveBeenCalled();
			});

			// A sub-workflow's own WorkflowExecute runs as 'integrated', so the
			// original mode has to come from the root.
			it('checks against the triggering user through a nested inline sub-workflow', async () => {
				await executeWorkflow(
					{ code: subWorkflowData() },
					mock<IWorkflowExecuteAdditionalData>({
						userId: 'user-1',
						rootExecutionMode: 'manual',
					}),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
						parentWorkflowId: 'parent-1',
						executionMode: 'integrated',
					}),
				);

				expect(credentialsPermissionChecker.checkForUser).toHaveBeenCalledTimes(1);
				expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
			});

			// A triggered run now carries the publishing user for attribution. That
			// must not turn this project check into a user check: an ordinary project
			// credential has to keep working on a schedule even if the publisher's own
			// access to it has since changed.
			it('keeps the project check for an inline sub-workflow in a triggered run', async () => {
				await executeWorkflow(
					{ code: subWorkflowData() },
					mock<IWorkflowExecuteAdditionalData>({
						userId: 'publisher-1',
						rootExecutionMode: undefined,
					}),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
						parentWorkflowId: 'parent-1',
						executionMode: 'trigger',
					}),
				);

				expect(credentialsPermissionChecker.check).toHaveBeenCalled();
				expect(credentialsPermissionChecker.checkForUser).not.toHaveBeenCalled();
			});

			// A retry and an evaluation are started by a person and have carried a
			// `userId` since long before publisher attribution existed, so narrowing
			// the gate to manual/chat would have quietly changed them — and outside
			// the feature flag, which never touches these modes.
			it.each(['retry', 'evaluation'] as const)(
				'checks against the acting user for an inline sub-workflow in a %s run',
				async (executionMode) => {
					await executeWorkflow(
						{ code: subWorkflowData() },
						mock<IWorkflowExecuteAdditionalData>({
							userId: 'user-1',
							rootExecutionMode: undefined,
						}),
						mockExecuteOptions({
							loadedWorkflowData: subWorkflowData(),
							doNotWaitToFinish: false,
							parentWorkflowId: 'parent-1',
							executionMode,
						}),
					);

					expect(credentialsPermissionChecker.checkForUser).toHaveBeenCalledTimes(1);
					expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
				},
			);

			it('checks credentials against the project for a database sub-workflow', async () => {
				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'db-id', code: undefined }),
					mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
					}),
				);

				expect(credentialsPermissionChecker.check).toHaveBeenCalled();
				expect(credentialsPermissionChecker.checkForUser).not.toHaveBeenCalled();
			});

			it('reports the personal credentials count of a database sub-workflow to telemetry', async () => {
				credentialsPermissionChecker.check.mockResolvedValue({ personalCredentialsCount: 2 });

				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'db-id', code: undefined }),
					mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
					}),
				);

				const [additionalDataIntegrated] = vi.mocked(WorkflowExecute).mock.calls[0];
				eventService.emit.mockClear();
				await additionalDataIntegrated.hooks?.runHook('workflowExecuteAfter', [runWithData, {}]);

				expect(eventService.emit).toHaveBeenCalledWith(
					'workflow-post-execute',
					expect.objectContaining({ telemetryMetadata: { personalCredentialsCount: 2 } }),
				);
			});

			it('reports how a sub-workflow started to telemetry', async () => {
				credentialsPermissionChecker.check.mockResolvedValue({ personalCredentialsCount: 0 });

				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'db-id', code: undefined }),
					mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						loadedRunData: undefined,
						parentExecution: { executionId: 'parent-execution-id', workflowId: 'parent-1' },
						doNotWaitToFinish: false,
					}),
				);

				const [additionalDataIntegrated] = vi.mocked(WorkflowExecute).mock.calls[0];
				eventService.emit.mockClear();
				// A fresh run: other tests change the status of the shared one.
				const run = getMockRun({ lastNodeOutput: [[{ json: { test: 1 } }]] });
				await additionalDataIntegrated.hooks?.runHook('workflowExecuteAfter', [run, {}]);

				expect(eventService.emit).toHaveBeenCalledWith(
					'workflow-post-execute',
					expect.objectContaining({
						telemetryMetadata: expect.objectContaining({
							origin: { caller: 'workflow' },
						}),
					}),
				);
			});

			it('falls back to the project check for an inline sub-workflow without a triggering user', async () => {
				const workflowData = subWorkflowData();
				await executeWorkflow(
					{ code: workflowData },
					mock<IWorkflowExecuteAdditionalData>({ userId: undefined }),
					{ parentWorkflowId: 'parent-1', executionMode: 'webhook' },
				);

				expect(credentialsPermissionChecker.check).toHaveBeenCalledWith(
					'parent-1',
					workflowData.nodes,
					undefined,
				);
				expect(credentialsPermissionChecker.checkForUser).not.toHaveBeenCalled();
				expect(activeExecutions.addNewRun).toHaveBeenCalledWith(
					expect.objectContaining({
						workflowData: expect.objectContaining({ id: 'parent-1' }),
					}),
					admission,
				);
				const [integratedAdditionalData] = vi.mocked(WorkflowExecute).mock.calls[0];
				expect(integratedAdditionalData.workflowId).toBe('parent-1');
			});

			it('keeps the parent identity for nested inline sub-workflows', async () => {
				const workflowData = subWorkflowData();
				const nestedWorkflowData = subWorkflowData();
				await executeWorkflow(
					{ code: workflowData },
					mock<IWorkflowExecuteAdditionalData>({ userId: undefined }),
					{ parentWorkflowId: 'parent-1', executionMode: 'webhook' },
				);
				const [integratedAdditionalData] = vi.mocked(WorkflowExecute).mock.calls[0];
				const parentWorkflowId = integratedAdditionalData.workflowId;
				if (!parentWorkflowId) throw new Error('Expected a parent workflow ID');

				await executeWorkflow({ code: nestedWorkflowData }, integratedAdditionalData, {
					parentWorkflowId,
					executionMode: 'webhook',
				});

				expect(credentialsPermissionChecker.check).toHaveBeenNthCalledWith(
					1,
					'parent-1',
					workflowData.nodes,
					undefined,
				);
				expect(credentialsPermissionChecker.check).toHaveBeenNthCalledWith(
					2,
					'parent-1',
					nestedWorkflowData.nodes,
					undefined,
				);
			});

			it('preserves parent static-data persistence for inline definitions without an id', async () => {
				await executeWorkflow(
					{ code: { ...subWorkflowData(), id: undefined } as unknown as IWorkflowBase },
					mock<IWorkflowExecuteAdditionalData>({ userId: undefined }),
					{ parentWorkflowId: 'parent-1', executionMode: 'webhook' },
				);
				const [integratedAdditionalData, , runExecutionData] =
					vi.mocked(WorkflowExecute).mock.calls[0];
				if (!integratedAdditionalData.hooks || !runExecutionData) {
					throw new Error('Expected sub-workflow hooks and run data');
				}
				const staticData = { global: { lastProcessedId: 123 } };

				await integratedAdditionalData.hooks.runHook('workflowExecuteAfter', [
					{ ...runWithData, data: runExecutionData, mode: 'integrated' },
					staticData,
				]);

				expect(workflowStaticDataService.saveStaticDataById).toHaveBeenCalledWith(
					'parent-1',
					staticData,
				);
			});

			it('preserves the triggering user in the sub-workflow additional data for inline sub-workflows so nested inline calls stay scoped to that user', async () => {
				await executeWorkflow(
					{ code: subWorkflowData() },
					mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
						parentWorkflowId: 'parent-1',
					}),
				);

				const integratedAdditionalData = vi.mocked(WorkflowExecute).mock.calls[0][0];
				expect(integratedAdditionalData.userId).toBe('user-1');
			});

			// Two reasons the user has to survive this boundary. It is what lets the
			// acting-user route pass a credential the person legitimately reaches, one
			// level down as at the top. And an empty user sent any inline sub-workflow
			// nested inside a stored one to the project check, which an inline
			// sub-workflow has no project for — skipping the user check entirely.
			it('carries the acting user into a database sub-workflow', async () => {
				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'db-id', code: undefined }),
					mock<IWorkflowExecuteAdditionalData>({ userId: 'user-1' }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						doNotWaitToFinish: false,
					}),
				);

				expect(credentialsPermissionChecker.check).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					'user-1',
				);
				const integratedAdditionalData = vi.mocked(WorkflowExecute).mock.calls[0][0];
				expect(integratedAdditionalData.userId).toBe('user-1');
			});
		});

		describe('pre-run check failure', () => {
			const nodeTypes = mockInstance(NodeTypes);
			const executionPersistence = Container.get(ExecutionPersistence);
			const executionLedger = mockInstance(ExecutionLedger, { isEnabled: true });
			const subWorkflowData = () =>
				mock<IWorkflowBase>({
					id: 'sub-id',
					name: 'Sub Workflow',
					nodes: [
						{
							id: 'trigger',
							name: 'Trigger',
							type: 'n8n-nodes-base.executeWorkflowTrigger',
							typeVersion: 1.1,
							position: [0, 0],
							parameters: {},
						},
					],
					connections: {},
					staticData: {},
					settings: { errorWorkflow: 'error-workflow-id' },
				});
			const runSubWorkflow = async (doNotWaitToFinish: boolean) =>
				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'sub-id', code: undefined }),
					mock<IWorkflowExecuteAdditionalData>({ userId: undefined, rootExecutionMode: undefined }),
					mockExecuteOptions({
						loadedWorkflowData: subWorkflowData(),
						loadedRunData: undefined,
						doNotWaitToFinish,
						parentWorkflowId: 'parent-id',
						executionMode: 'trigger',
					}),
				);

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mock<INodeType>({ description: { properties: [] } }),
				);
				executeErrorWorkflow.mockClear();
				vi.mocked(executionPersistence.saveExecutionOutcome).mockClear();
				executionLedger.recordEnded.mockClear();
				vi.mocked(WorkflowExecute).mockClear();
				activeExecutions.finalizeExecution.mockClear();
			});

			const failCredentialCheck = () =>
				credentialsPermissionChecker.check.mockRejectedValueOnce(
					new Error('Node "Trigger" does not have access to the credential'),
				);
			const failPolicyCheck = () =>
				vi.mocked(Container.get(SubworkflowPolicyChecker).check).mockRejectedValueOnce(
					new SubworkflowPolicyDenialError({
						subworkflowId: 'sub-id',
						subworkflowProject: mock<Project>({ type: 'team', name: 'Team Project' }),
						hasReadAccess: false,
						instanceUrl: 'http://localhost:5678',
					}),
				);

			it('starts the sub-workflow error workflow and fails the caller', async () => {
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				expect(WorkflowExecute).not.toHaveBeenCalled();
				expect(executeErrorWorkflow).toHaveBeenCalledTimes(1);
				const [workflowData, fullRunData, mode, executionId] = executeErrorWorkflow.mock.calls[0];
				expect(workflowData.settings.errorWorkflow).toBe('error-workflow-id');
				expect(fullRunData.status).toBe('error');
				expect(fullRunData.data.resultData.error.message).toContain('does not have access');
				expect(mode).toBe('integrated');
				expect(executionId).toBe(EXECUTION_ID);
			});

			it('marks the run as blocked by credential access when the credential check fails', async () => {
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				const [, fullRunData] = executeErrorWorkflow.mock.calls[0];
				expect(fullRunData.data.resultData.failedBeforeStart).toBe('credentialAccess');
			});

			it('keeps the recorded trigger when the credential check fails', async () => {
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				const [, fullRunData] = executeErrorWorkflow.mock.calls[0];
				expect(fullRunData.data.startData?.triggerNodeType).toBe(
					'n8n-nodes-base.executeWorkflowTrigger',
				);
			});

			it('marks the run as blocked by policy when the sub-workflow refuses its caller', async () => {
				failPolicyCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('cannot be called by this workflow');

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({
						data: expect.objectContaining({
							resultData: expect.objectContaining({ failedBeforeStart: 'policy' }),
						}),
					}),
				);
			});

			const expectFinalizedAsStartFailed = async () =>
				await vi.waitFor(() =>
					expect(activeExecutions.finalizeExecution).toHaveBeenCalledWith(
						EXECUTION_ID,
						expect.objectContaining({
							data: expect.objectContaining({
								resultData: expect.objectContaining({ failedBeforeStart: 'startFailed' }),
							}),
						}),
					),
				);

			it('marks the run as start failed when it cannot be set to running', async () => {
				executionRepository.setRunning.mockRejectedValueOnce(new Error('database unavailable'));

				await expect(runSubWorkflow(true)).resolves.toBeDefined();

				await expectFinalizedAsStartFailed();
			});

			it('marks the run as start failed when the engine throws before it starts', async () => {
				processRunExecutionData.mockImplementationOnce(() => {
					throw new Error('setup failed');
				});

				await expect(runSubWorkflow(true)).resolves.toBeDefined();

				await expectFinalizedAsStartFailed();
			});

			// The engine starts the first node at once, so a later cancel can let it run (CET-593).
			it('refuses a sub-workflow before its engine starts while the worker drains', async () => {
				const logger = mockInstance(Logger);
				activeExecutions.isRefusingNewInProcessExecutions.mockReturnValueOnce(true);

				await expect(runSubWorkflow(false)).rejects.toThrow(
					'The execution was cancelled because the system is shutting down',
				);

				expect(WorkflowExecute).not.toHaveBeenCalled();
				expect(executeErrorWorkflow).not.toHaveBeenCalled();
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({
						status: 'canceled',
						data: expect.objectContaining({
							resultData: expect.objectContaining({ failedBeforeStart: 'startFailed' }),
						}),
					}),
				);
				expect(logger.warn).toHaveBeenCalledWith(
					'Refused to start a sub-workflow because the worker is shutting down',
					expect.objectContaining({ executionId: EXECUTION_ID }),
				);
			});

			it('keeps a refused detached sub-workflow registered until its outcome is saved', async () => {
				activeExecutions.isRefusingNewInProcessExecutions.mockReturnValueOnce(true);
				let finishSave = () => {};
				vi.mocked(executionPersistence.saveExecutionOutcome).mockReturnValueOnce(
					new Promise((resolve) => {
						finishSave = () => resolve({ ended: true } as never);
					}),
				);

				await runSubWorkflow(true);
				await new Promise((resolve) => setTimeout(resolve, 0));

				// A draining worker exits once nothing is registered, so the save must come first.
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalled();
				expect(activeExecutions.finalizeExecution).not.toHaveBeenCalled();

				finishSave();
				await vi.waitFor(() => expect(activeExecutions.finalizeExecution).toHaveBeenCalled());
			});

			it('unregisters a sub-workflow that failed to start before its outcome is saved', async () => {
				processRunExecutionData.mockImplementationOnce(() => {
					throw new Error('setup failed');
				});
				let finishSave = () => {};
				vi.mocked(executionPersistence.saveExecutionOutcome).mockReturnValueOnce(
					new Promise((resolve) => {
						finishSave = () => resolve({ ended: true } as never);
					}),
				);

				await runSubWorkflow(true);
				await new Promise((resolve) => setTimeout(resolve, 0));

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalled();
				expect(activeExecutions.finalizeExecution).toHaveBeenCalledTimes(1);

				finishSave();
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(activeExecutions.finalizeExecution).toHaveBeenCalledTimes(1);
			});

			it('starts the sub-workflow error workflow when the caller does not wait', async () => {
				failCredentialCheck();

				await expect(runSubWorkflow(true)).resolves.toEqual({
					executionId: EXECUTION_ID,
					data: [null],
				});

				await vi.waitFor(() => expect(executeErrorWorkflow).toHaveBeenCalledTimes(1));
				expect(WorkflowExecute).not.toHaveBeenCalled();
			});

			it('records the failure without the error workflow and keeps the warning level when the sub-workflow policy refuses the caller', async () => {
				failPolicyCheck();

				const run = runSubWorkflow(false);

				await expect(run).rejects.toThrow('cannot be called by this workflow');
				await expect(run).rejects.toMatchObject({ level: 'warning', shouldReport: false });

				expect(WorkflowExecute).not.toHaveBeenCalled();
				expect(executeErrorWorkflow).not.toHaveBeenCalled();
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1);
			});

			it.each([false, true])(
				'does not start the error workflow when the policy refuses the caller and a credential check would fail (doNotWaitToFinish: %s)',
				async (doNotWaitToFinish) => {
					credentialsPermissionChecker.check.mockClear();
					failPolicyCheck();
					failCredentialCheck();
					// Drop the credential failure that the refused caller never reaches.
					onTestFinished(() => {
						credentialsPermissionChecker.check.mockReset();
					});

					const run = runSubWorkflow(doNotWaitToFinish);
					if (doNotWaitToFinish) {
						await expect(run).resolves.toEqual({ executionId: EXECUTION_ID, data: [null] });
					} else {
						await expect(run).rejects.toThrow('cannot be called by this workflow');
					}

					await vi.waitFor(() =>
						expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1),
					);
					expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
					expect(executeErrorWorkflow).not.toHaveBeenCalled();
				},
			);

			it('stores the failure when an after hook throws', async () => {
				onTestFinished(() => {
					eventService.emit.mockReset();
				});
				eventService.emit.mockImplementation((eventName) => {
					if (eventName === 'workflow-post-execute') throw new Error('hook failed');
					return true;
				});
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({ status: 'error' }),
				);
			});

			it('runs the before hooks without a workflow instance', async () => {
				const runHook = vi.spyOn(ExecutionLifecycleHooks.prototype, 'runHook');
				onTestFinished(() => runHook.mockRestore());
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				expect(runHook).toHaveBeenCalledWith('workflowExecuteBefore', [
					undefined,
					expect.anything(),
				]);
			});

			it('records the failure when a before hook throws', async () => {
				onTestFinished(() => {
					eventService.emit.mockReset();
				});
				eventService.emit.mockImplementation((eventName) => {
					if (eventName === 'workflow-pre-execute') throw new Error('hook failed');
					return true;
				});
				failCredentialCheck();

				await expect(runSubWorkflow(false)).rejects.toThrow('does not have access');

				expect(executeErrorWorkflow).toHaveBeenCalledTimes(1);
			});

			it('records and finalizes the failure when marking the execution as running fails', async () => {
				executionRepository.setRunning.mockRejectedValueOnce(new Error('database unavailable'));

				await expect(runSubWorkflow(true)).resolves.toEqual({
					executionId: EXECUTION_ID,
					data: [null],
				});

				await vi.waitFor(() =>
					expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1),
				);
				expect(activeExecutions.finalizeExecution).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({ status: 'error' }),
				);
				expect(WorkflowExecute).not.toHaveBeenCalled();
			});

			it('keeps the original error when recording the failure fails', async () => {
				processRunExecutionData.mockReturnValueOnce(Promise.reject(new Error('run failed')));
				vi.mocked(executionPersistence.saveExecutionOutcome).mockRejectedValueOnce(
					new Error('database unavailable'),
				);

				await expect(runSubWorkflow(false)).rejects.toThrow('run failed');
			});

			it('records the ended row when the failure save finished the run', async () => {
				processRunExecutionData.mockReturnValueOnce(Promise.reject(new Error('run failed')));
				vi.mocked(executionPersistence.saveExecutionOutcome).mockResolvedValueOnce({
					updated: true,
					ended: true,
				});

				await expect(runSubWorkflow(false)).rejects.toThrow('run failed');

				expect(executionLedger.recordEnded).toHaveBeenCalledWith(
					expect.objectContaining({
						executionId: EXECUTION_ID,
						workflowId: 'sub-id',
						outcome: 'error',
						mode: 'integrated',
					}),
				);
			});

			it('records no ended row when the engine already finished the run', async () => {
				processRunExecutionData.mockReturnValueOnce(Promise.reject(new Error('run failed')));

				await expect(runSubWorkflow(false)).rejects.toThrow('run failed');

				expect(executionLedger.recordEnded).not.toHaveBeenCalled();
			});

			it('leaves the error workflow to the engine hooks when the run itself fails', async () => {
				processRunExecutionData.mockReturnValueOnce(Promise.reject(new Error('run failed')));

				await expect(runSubWorkflow(false)).rejects.toThrow('run failed');

				expect(executeErrorWorkflow).not.toHaveBeenCalled();
				expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(1);
			});
		});

		describe('sub-workflow dynamic credential reporting', () => {
			const getMockRunWithCredentialFlags = (task: Partial<ITaskData>, executedByUserId?: string) =>
				mock<IRun>({
					data: {
						subWorkflowOutput: undefined,
						resultData: {
							runData: {
								[LAST_NODE_EXECUTED]: [
									{ startTime: 100, data: { main: [[{ json: { test: 1 } }]] }, ...task },
								],
							},
							lastNodeExecuted: LAST_NODE_EXECUTED,
						},
						executionData: { runtimeData: { executedByUserId } },
					},
					finished: true,
					mode: 'manual',
					startedAt: new Date(),
					status: 'new',
					waitTill: undefined,
				});

			it('reports usedDynamicCredentials and the resolved user when the sub-workflow resolved a private credential', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithCredentialFlags({ usedDynamicCredentials: true }, 'resolved-user'),
					),
				);

				const response = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				);

				expect(response.usedDynamicCredentials).toBe(true);
				expect(response.dynamicCredentialsResolvedUserId).toBe('resolved-user');
			});

			it('reports the attempted flag for telemetry', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithCredentialFlags({ attemptedDynamicCredentials: true }),
					),
				);

				const response = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				);

				expect(response.attemptedDynamicCredentials).toBe(true);
			});

			it('reports nothing when the sub-workflow used no private credentials', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(getMockRunWithCredentialFlags({})),
				);

				const response = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				);

				expect(response.usedDynamicCredentials).toBeUndefined();
				expect(response.attemptedDynamicCredentials).toBeUndefined();
				expect(response.dynamicCredentialsResolvedUserId).toBeUndefined();
			});

			it('reports the used flag without a user when the resolver maps to no n8n user', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(getMockRunWithCredentialFlags({ usedDynamicCredentials: true })),
				);

				const response = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: false }),
				);

				expect(response.usedDynamicCredentials).toBe(true);
				expect(response.dynamicCredentialsResolvedUserId).toBeUndefined();
			});

			it('reports nothing for detached sub-workflows (no embedded output)', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithCredentialFlags({ usedDynamicCredentials: true }, 'resolved-user'),
					),
				);

				const response = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish: true }),
				);

				expect(response.data).toEqual([null]);
				expect(response.usedDynamicCredentials).toBeUndefined();
				expect(response.dynamicCredentialsResolvedUserId).toBeUndefined();
			});

			describe('credentials the sub-workflow references', () => {
				beforeEach(() => {
					credentialsPermissionChecker.getCredentialIdsForNodes.mockReturnValue(['child-cred']);
				});

				const runSubWorkflow = async () =>
					await executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>(),
						mockExecuteOptions({
							loadedWorkflowData: undefined,
							doNotWaitToFinish: false,
						}),
					);

				it('reports them to the caller', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(getMockRunWithCredentialFlags({})),
					);

					const response = await runSubWorkflow();

					expect(response.usedCredentialIds).toEqual(['child-cred']);
				});

				it('rides them on the error when the sub-workflow fails', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							mock<IRun>({
								data: {
									subWorkflowOutput: undefined,
									resultData: {
										runData: { [LAST_NODE_EXECUTED]: [{ startTime: 100 }] },
										lastNodeExecuted: LAST_NODE_EXECUTED,
										error: { message: 'child failed', name: 'NodeOperationError' },
									},
									executionData: { runtimeData: {} },
								},
								finished: false,
								mode: 'manual',
								startedAt: new Date(),
								status: 'error',
								waitTill: undefined,
							}),
						),
					);

					await expect(runSubWorkflow()).rejects.toMatchObject({
						dynamicCredentialsUsage: { usedCredentialIds: ['child-cred'] },
					});
				});
			});

			describe('failed sub-workflow', () => {
				const getMockFailedRunWithCredentialFlags = (
					task: Partial<ITaskData>,
					executedByUserId?: string,
				) =>
					mock<IRun>({
						data: {
							subWorkflowOutput: undefined,
							resultData: {
								runData: {
									[LAST_NODE_EXECUTED]: [{ startTime: 100, ...task }],
								},
								lastNodeExecuted: LAST_NODE_EXECUTED,
								error: { message: 'child failed', name: 'NodeOperationError' },
							},
							executionData: { runtimeData: { executedByUserId } },
						},
						finished: false,
						mode: 'manual',
						startedAt: new Date(),
						status: 'error',
						waitTill: undefined,
					});

				it('attaches the attempted flag to the thrown error', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							getMockFailedRunWithCredentialFlags({ attemptedDynamicCredentials: true }),
						),
					);

					await expect(
						executeWorkflow(
							mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
							mock<IWorkflowExecuteAdditionalData>(),
							mockExecuteOptions({
								loadedWorkflowData: undefined,
								doNotWaitToFinish: false,
							}),
						),
					).rejects.toMatchObject({
						message: 'child failed',
						dynamicCredentialsUsage: { attemptedDynamicCredentials: true },
					});
				});

				it('attaches usage and the resolved user when a credential resolved before the failure', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							getMockFailedRunWithCredentialFlags(
								{ usedDynamicCredentials: true, attemptedDynamicCredentials: true },
								'resolved-user',
							),
						),
					);

					await expect(
						executeWorkflow(
							mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
							mock<IWorkflowExecuteAdditionalData>(),
							mockExecuteOptions({
								loadedWorkflowData: undefined,
								doNotWaitToFinish: false,
							}),
						),
					).rejects.toMatchObject({
						message: 'child failed',
						dynamicCredentialsUsage: {
							usedDynamicCredentials: true,
							attemptedDynamicCredentials: true,
							dynamicCredentialsResolvedUserId: 'resolved-user',
						},
					});
				});

				it('attaches nothing when the failed sub-workflow used no private credentials', async () => {
					credentialsPermissionChecker.getCredentialIdsForNodes.mockReturnValue([]);
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(getMockFailedRunWithCredentialFlags({})),
					);

					const promise = executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>(),
						mockExecuteOptions({
							loadedWorkflowData: undefined,
							doNotWaitToFinish: false,
						}),
					);
					await expect(promise).rejects.toThrow('child failed');
					await expect(promise).rejects.not.toHaveProperty('dynamicCredentialsUsage');
				});
			});
		});

		describe('sub-workflow redaction reporting', () => {
			const childContext = (fields: Partial<IExecutionContext>): IExecutionContext => ({
				version: 1,
				establishedAt: 0,
				source: 'integrated',
				...fields,
			});

			// A plain object: `mock()` does not keep `false` values in nested objects.
			const getMockRunWithContext = (runtimeData: IExecutionContext, failed = false) =>
				({
					data: {
						subWorkflowOutput: undefined,
						resultData: {
							runData: {
								[LAST_NODE_EXECUTED]: [
									{ startTime: 100, data: { main: [[{ json: { test: 1 } }]] } },
								],
							},
							lastNodeExecuted: LAST_NODE_EXECUTED,
							...(failed && { error: { message: 'child failed', name: 'NodeOperationError' } }),
						},
						executionData: { runtimeData },
					},
					finished: !failed,
					mode: 'integrated',
					startedAt: new Date(),
					status: failed ? 'error' : 'success',
					waitTill: undefined,
				}) as unknown as IRun;

			const run = async (doNotWaitToFinish = false) =>
				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish }),
				);

			it('reports the channels the sub-workflow redacts', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithContext(
							childContext({ redaction: { version: 2, production: true, manual: false } }),
						),
					),
				);

				const response = await run();

				expect(response.subWorkflowRedaction).toEqual({ production: true, manual: false });
			});

			it('also reports the channels its own sub-workflows reported to it', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithContext(
							childContext({
								redaction: { version: 2, production: false, manual: false },
								subWorkflowRedaction: { production: true, manual: true },
							}),
						),
					),
				);

				const response = await run();

				expect(response.subWorkflowRedaction).toEqual({ production: true, manual: true });
			});

			it('reports nothing when the sub-workflow redacts no channel', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithContext(
							childContext({ redaction: { version: 2, production: false, manual: false } }),
						),
					),
				);

				const response = await run();

				expect(response.subWorkflowRedaction).toBeUndefined();
			});

			it('reports nothing for detached sub-workflows (no embedded output)', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithContext(
							childContext({ redaction: { version: 2, production: true, manual: true } }),
						),
					),
				);

				const response = await run(true);

				expect(response.subWorkflowRedaction).toBeUndefined();
			});

			it('attaches the channels to the error of a failed sub-workflow', async () => {
				processRunExecutionData.mockReturnValue(
					getCancelablePromise(
						getMockRunWithContext(
							childContext({ redaction: { version: 2, production: true, manual: false } }),
							true,
						),
					),
				);

				await expect(run()).rejects.toMatchObject({
					message: 'child failed',
					subWorkflowRedaction: { production: true, manual: false },
				});
			});

			it('attaches the channels to the error when the engine throws mid-run', async () => {
				const executionData = createRunExecutionData();
				// The engine mutates the run data in place, so the context it established
				// before the crash is still readable.
				processRunExecutionData.mockImplementationOnce(async () => {
					executionData.executionData!.runtimeData = childContext({
						redaction: { version: 2, production: true, manual: true },
					});
					throw new Error('engine crashed');
				});

				await expect(
					executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>(),
						{
							...mockExecuteOptions(),
							loadedWorkflowData: undefined,
							loadedRunData: { ...mock<IWorkflowExecutionDataProcess>(), executionData },
							doNotWaitToFinish: false,
						},
					),
				).rejects.toMatchObject({
					message: 'engine crashed',
					subWorkflowRedaction: { production: true, manual: true },
				});
			});

			describe('when the sub-workflow opts out of redacting its callers', () => {
				const runLibrary = async () => {
					const options = mockExecuteOptions({ doNotWaitToFinish: false });
					// Assigned after `mock()`, which does not keep `false` values in nested objects.
					options.loadedWorkflowData = {
						id: 'library',
						name: 'Library',
						active: false,
						nodes: [],
						connections: {},
						settings: { redactCallerExecutions: false },
					} as unknown as IWorkflowBase;
					return await executeWorkflow(
						mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
						mock<IWorkflowExecuteAdditionalData>(),
						options,
					);
				};

				it('does not report its own channels', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							getMockRunWithContext(
								childContext({ redaction: { version: 2, production: true, manual: true } }),
							),
						),
					);

					const response = await runLibrary();

					expect(response.subWorkflowRedaction).toBeUndefined();
				});

				it('still reports the channels its own sub-workflows reported to it', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							getMockRunWithContext(
								childContext({
									redaction: { version: 2, production: true, manual: true },
									subWorkflowRedaction: { production: true, manual: false },
								}),
							),
						),
					);

					const response = await runLibrary();

					expect(response.subWorkflowRedaction).toEqual({ production: true, manual: false });
				});

				it('attaches only the reported channels to the error of a failed run', async () => {
					processRunExecutionData.mockReturnValue(
						getCancelablePromise(
							getMockRunWithContext(
								childContext({
									redaction: { version: 2, production: true, manual: true },
									subWorkflowRedaction: { production: true, manual: false },
								}),
								true,
							),
						),
					);

					await expect(runLibrary()).rejects.toMatchObject({
						message: 'child failed',
						subWorkflowRedaction: { production: true, manual: false },
					});
				});
			});
		});

		/**
		 * Tests for workflow version selection based on execution mode.
		 *
		 * Note: These tests verify that executeWorkflow accepts different execution modes.
		 * The actual version selection logic (draft vs published) is tested in detail in the
		 * getDraftWorkflowData and getPublishedWorkflowData test suites below.
		 */
		describe('workflow version selection based on execution mode', () => {
			const mockWorkflowData = mock<IWorkflowBase>({
				id: 'workflow-123',
				name: 'Test Workflow',
				nodes: [],
				connections: {},
				staticData: {},
			});

			it('should execute successfully with manual execution mode (uses draft version, includes test webhooks)', async () => {
				const result = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: mockWorkflowData,
						executionMode: 'manual',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(result.executionId).toBe(EXECUTION_ID);
				expect(result.data).toBeDefined();
			});

			it('should execute successfully with chat execution mode (uses draft version)', async () => {
				const result = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: mockWorkflowData,
						executionMode: 'chat',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(result.executionId).toBe(EXECUTION_ID);
				expect(result.data).toBeDefined();
			});

			it('should execute successfully with trigger execution mode (uses published version)', async () => {
				const result = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: mockWorkflowData,
						executionMode: 'trigger',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(result.executionId).toBe(EXECUTION_ID);
				expect(result.data).toBeDefined();
			});

			it('should execute successfully with webhook execution mode (uses published version for production webhooks)', async () => {
				const result = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: mockWorkflowData,
						executionMode: 'webhook',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(result.executionId).toBe(EXECUTION_ID);
				expect(result.data).toBeDefined();
			});

			it('should execute successfully with integrated execution mode (uses published version)', async () => {
				const result = await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: mockWorkflowData,
						executionMode: 'integrated',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(result.executionId).toBe(EXECUTION_ID);
				expect(result.data).toBeDefined();
			});
		});

		describe('workflow version selection for nested sub-workflows', () => {
			const triggerNode = (name: string): INode => ({
				id: name,
				name,
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion: 1.3,
				position: [0, 0],
				parameters: {},
			});
			const DRAFT_VERSION = 'draft-version-id';
			const PUBLISHED_VERSION = 'published-version-id';

			beforeEach(() => {
				activeExecutions.addNewRun.mockClear();
				workflowRepository.get.mockResolvedValue(
					mock<WorkflowEntity>({
						id: 'workflow-123',
						name: 'Test Workflow',
						active: true,
						versionId: DRAFT_VERSION,
						activeVersionId: PUBLISHED_VERSION,
						activeVersion: mock({
							versionId: PUBLISHED_VERSION,
							nodes: [triggerNode('Published Trigger')],
							connections: {},
						}),
						nodes: [triggerNode('Draft Trigger')],
						connections: {},
						staticData: {},
					}),
				);
			});

			const loadedVersionId = () =>
				activeExecutions.addNewRun.mock.lastCall?.[0].workflowData.versionId;

			it.each<[WorkflowExecuteMode | undefined, string]>([
				['manual', DRAFT_VERSION],
				['chat', DRAFT_VERSION],
				['trigger', PUBLISHED_VERSION],
				[undefined, PUBLISHED_VERSION],
			])(
				'uses the root execution mode %s when the parent runs as integrated',
				async (rootExecutionMode, expectedVersionId) => {
					await executeWorkflow(
						{ id: 'workflow-123' },
						mock<IWorkflowExecuteAdditionalData>({ rootExecutionMode }),
						mockExecuteOptions({
							loadedWorkflowData: undefined,
							loadedRunData: undefined,
							executionMode: 'integrated',
							parentWorkflowId: 'parent-123',
						}),
					);

					expect(loadedVersionId()).toBe(expectedVersionId);
				},
			);

			it('uses the parent execution mode when no root mode is recorded', async () => {
				await executeWorkflow(
					{ id: 'workflow-123' },
					mock<IWorkflowExecuteAdditionalData>({ rootExecutionMode: undefined }),
					mockExecuteOptions({
						loadedWorkflowData: undefined,
						loadedRunData: undefined,
						executionMode: 'manual',
						parentWorkflowId: 'parent-123',
					}),
				);

				expect(loadedVersionId()).toBe(DRAFT_VERSION);
			});
		});

		describe('sub-execution tracking for queue recovery', () => {
			const runPendingChild = () => {
				let finish!: (run: IRun) => void;
				let fail!: (error: Error) => void;
				processRunExecutionData.mockReturnValue(
					new Promise<IRun>((resolve, reject) => {
						finish = resolve;
						fail = reject;
					}) as unknown as PCancelable<IRun>,
				);
				const running = executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					mockExecuteOptions({
						loadedWorkflowData: undefined,
						doNotWaitToFinish: false,
						parentExecution: { executionId: 'parent-1', workflowId: 'parent-workflow' },
					}),
				);
				return { running, finish: () => finish(runWithData), fail };
			};

			beforeEach(() => {
				workflowsConfig.useWorkflowPublicationService = false;
				subExecutionTracker.addSubExecution.mockClear();
				subExecutionTracker.removeSubExecution.mockClear();
			});

			it('records the sub-execution under its parent until it ends', async () => {
				const child = runPendingChild();
				await vi.waitFor(() =>
					expect(subExecutionTracker.addSubExecution).toHaveBeenCalledWith(
						EXECUTION_ID,
						'parent-1',
					),
				);
				expect(subExecutionTracker.removeSubExecution).not.toHaveBeenCalled();

				child.finish();
				await child.running;

				expect(subExecutionTracker.removeSubExecution).toHaveBeenCalledWith(EXECUTION_ID);
			});

			it('removes the sub-execution when its run fails', async () => {
				const child = runPendingChild();
				await vi.waitFor(() => expect(subExecutionTracker.addSubExecution).toHaveBeenCalled());

				child.fail(new Error('boom'));
				await expect(child.running).rejects.toThrow();

				expect(subExecutionTracker.removeSubExecution).toHaveBeenCalledWith(EXECUTION_ID);
			});
		});

		// Regression test for CET-178: a missing sub-workflow is a user error, so
		// executeWorkflow must throw a non-reportable UserError that names the ID.
		it.each<{ executionMode: WorkflowExecuteMode; usePublicationService: boolean }>([
			{ executionMode: 'manual', usePublicationService: false },
			{ executionMode: 'chat', usePublicationService: false },
			{ executionMode: 'trigger', usePublicationService: false },
			{ executionMode: 'trigger', usePublicationService: true },
		])(
			'throws a UserError naming the missing sub-workflow ID in $executionMode mode (publicationService=$usePublicationService) without starting a sub-execution',
			async ({ executionMode, usePublicationService }) => {
				workflowsConfig.useWorkflowPublicationService = usePublicationService;
				activeExecutions.addNewRun.mockClear();
				if (usePublicationService) {
					workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce(null);
					workflowRepository.existsBy.mockResolvedValueOnce(false);
				} else {
					workflowRepository.get.mockResolvedValueOnce(null);
				}

				const promise = executeWorkflow(
					{ id: 'deleted-workflow-id' },
					mock<IWorkflowExecuteAdditionalData>({ rootExecutionMode: undefined }),
					mockExecuteOptions({
						loadedWorkflowData: undefined,
						loadedRunData: undefined,
						executionMode,
						parentWorkflowId: 'parent-123',
					}),
				);

				await expect(promise).rejects.toBeInstanceOf(UserError);
				await expect(promise).rejects.toMatchObject({
					shouldReport: false,
					message: expect.stringContaining('deleted-workflow-id'),
				});
				expect(activeExecutions.addNewRun).not.toHaveBeenCalled();
			},
		);

		describe('cancellation from the parent', () => {
			// A child run that stays in flight until the test finishes it.
			const startPendingChild = () => {
				let finish!: (run: IRun) => void;
				const pending = new Promise<IRun>((resolve) => {
					finish = resolve;
				});
				processRunExecutionData.mockReturnValue(pending as unknown as PCancelable<IRun>);
				return () => finish(runWithData);
			};

			const runChild = async (abortSignal: AbortSignal, doNotWaitToFinish = false) => {
				const options = mockExecuteOptions({ loadedWorkflowData: undefined, doNotWaitToFinish });
				options.abortSignal = abortSignal;
				return await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>(),
					options,
				);
			};

			beforeEach(() => {
				workflowPreExecute.run.mockClear();
				activeExecutions.addNewRun.mockClear();
				activeExecutions.finalizeExecution.mockClear();
				executionPersistenceMock.saveExecutionOutcome.mockClear();
				processRunExecutionData.mockClear();
				activeExecutions.stopExecution.mockClear();
				activeExecutions.attachWorkflowExecution.mockClear();
			});

			it('stops an awaited sub-workflow when the parent aborts', async () => {
				const finish = startPendingChild();
				const parent = new AbortController();

				const running = runChild(parent.signal);
				await vi.waitFor(() => expect(activeExecutions.attachWorkflowExecution).toHaveBeenCalled());
				parent.abort();

				expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.any(ManualExecutionCancelledError),
				);
				finish();
				await running;
			});

			it.each([false, true])(
				'does not create a child after the parent stops (detached: %s)',
				async (detached) => {
					const parent = new AbortController();
					parent.abort();

					await expect(runChild(parent.signal, detached)).rejects.toMatchObject({
						name: 'AbortError',
					});
					expect(workflowPreExecute.run).not.toHaveBeenCalled();
					expect(activeExecutions.addNewRun).not.toHaveBeenCalled();
				},
			);

			it('does not create a child if the parent stops during admission', async () => {
				const parent = new AbortController();
				workflowPreExecute.run.mockImplementationOnce(async () => {
					parent.abort();
					return await Promise.resolve({ admission });
				});

				await expect(runChild(parent.signal)).rejects.toMatchObject({ name: 'AbortError' });
				expect(activeExecutions.addNewRun).not.toHaveBeenCalled();
			});

			it('records an awaited child as canceled if the parent stops during registration', async () => {
				const parent = new AbortController();
				activeExecutions.addNewRun.mockImplementationOnce(async () => {
					parent.abort();
					return await Promise.resolve(EXECUTION_ID);
				});

				await expect(runChild(parent.signal)).rejects.toThrow(
					'The execution was cancelled manually',
				);
				expect(processRunExecutionData).not.toHaveBeenCalled();
				expect(executionPersistenceMock.saveExecutionOutcome).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({ status: 'canceled' }),
				);
				expect(activeExecutions.finalizeExecution).toHaveBeenCalledWith(
					EXECUTION_ID,
					expect.objectContaining({ status: 'canceled' }),
				);
			});

			it('does not stop a sub-workflow that has already finished', async () => {
				const parent = new AbortController();

				await runChild(parent.signal);
				parent.abort();

				expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
			});

			it('does not stop a sub-workflow the parent does not wait for', async () => {
				const finish = startPendingChild();
				const parent = new AbortController();

				await runChild(parent.signal, true);
				await vi.waitFor(() => expect(activeExecutions.attachWorkflowExecution).toHaveBeenCalled());
				parent.abort();

				expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
				finish();
			});
		});

		describe('sub-workflow execution timeouts', () => {
			const now = Date.now();
			const getDeadlineFromNow = (offsetSeconds: number) => now + offsetSeconds * 1000;
			const WorkflowExecuteMock = vi.mocked(WorkflowExecute);

			let dateSpy: MockInstance;
			beforeEach(() => {
				dateSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
				WorkflowExecuteMock.mockClear();
			});
			afterEach(() => {
				dateSpy.mockRestore();
			});

			const getSubWorkflowDeadline = () =>
				WorkflowExecuteMock.mock.calls[0][0].executionTimeoutTimestamp;

			const executeWorkflowWithTimeout = async (opts: {
				doNotWaitToFinish: boolean;
				subTimeout?: number;
				parentDeadline?: number;
				globalTimeout?: number;
				globalMaxTimeout?: number;
			}) => {
				Container.set(ExecutionsConfig, {
					timeout: opts.globalTimeout ?? -1,
					maxTimeout: opts.globalMaxTimeout ?? 3600,
				} as ExecutionsConfig);

				await executeWorkflow(
					mock<IExecuteWorkflowInfo>({ id: 'workflow-123' }),
					mock<IWorkflowExecuteAdditionalData>({ executionTimeoutTimestamp: opts.parentDeadline }),
					mockExecuteOptions({
						loadedWorkflowData: mock<IWorkflowBase>({
							id: 'sub-id',
							name: 'Sub Workflow',
							nodes: [],
							connections: {},
							// Pass real values for fields the Workflow constructor reads so
							// vitest-mock-extended keeps them as plain data rather than auto-mocking
							// them into functions (whose read-only `.mock` breaks ObservableObject).
							staticData: {},
							// Pass executionTimeout through even when undefined so vitest-mock-extended
							// keeps it as a real `undefined` rather than auto-mocking it into a function.
							settings: { executionTimeout: opts.subTimeout },
						}),
						doNotWaitToFinish: opts.doNotWaitToFinish,
					}),
				);

				if (opts.doNotWaitToFinish) {
					await new Promise(setImmediate);
				}
			};

			describe('doNotWaitToFinish: false (parent waits for sub-workflow result)', () => {
				it('should use parent deadline when sub-workflow timeout exceeds it', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 120,
						parentDeadline: getDeadlineFromNow(10),
						doNotWaitToFinish: false,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(10));
				});

				it('should use sub-workflow timeout when shorter than parent deadline', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 5,
						parentDeadline: getDeadlineFromNow(60),
						doNotWaitToFinish: false,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(5));
				});

				it('should use sub-workflow timeout when parent has no deadline', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 120,
						doNotWaitToFinish: false,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(120));
				});

				it('should cap sub-workflow timeout at global max timeout', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 7200,
						parentDeadline: getDeadlineFromNow(7200),
						doNotWaitToFinish: false,
						globalMaxTimeout: 3600,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(3600));
				});

				it('should not cap sub-workflow timeout when global max timeout is disabled (<=0)', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 7200,
						doNotWaitToFinish: false,
						globalMaxTimeout: -1,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(7200));
				});

				it('should cap the global default timeout at the global max timeout', async () => {
					await executeWorkflowWithTimeout({
						doNotWaitToFinish: false,
						globalTimeout: 20,
						globalMaxTimeout: 10,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(10));
				});

				it('should not cap the global default timeout when global max timeout is disabled (<=0)', async () => {
					await executeWorkflowWithTimeout({
						doNotWaitToFinish: false,
						globalTimeout: 600,
						globalMaxTimeout: -1,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(600));
				});

				it('should fall back to global default when sub-workflow has no timeout', async () => {
					await executeWorkflowWithTimeout({
						parentDeadline: getDeadlineFromNow(60),
						doNotWaitToFinish: false,
						globalTimeout: 30,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(30));
				});

				it('should use parent deadline when sub-workflow has no timeout, and global is unlimited', async () => {
					await executeWorkflowWithTimeout({
						parentDeadline: getDeadlineFromNow(10),
						doNotWaitToFinish: false,
						globalTimeout: -1,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(10));
				});

				it('should set no timeout when neither sub-workflow nor global timeout is set and parent has no deadline', async () => {
					await executeWorkflowWithTimeout({
						globalTimeout: -1,
						doNotWaitToFinish: false,
					});
					expect(getSubWorkflowDeadline()).toBeUndefined();
				});

				it('should ignore the global default timeout when the sub-workflow timeout is explicitly disabled (-1)', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: -1,
						doNotWaitToFinish: false,
						globalTimeout: 600,
					});
					expect(getSubWorkflowDeadline()).toBeUndefined();
				});

				it('should use parent deadline, not the global default, when the sub-workflow timeout is explicitly disabled (-1)', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: -1,
						parentDeadline: getDeadlineFromNow(60),
						doNotWaitToFinish: false,
						globalTimeout: 600,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(60));
				});
			});

			describe('doNotWaitToFinish: true (sub-workflow timeout independent of parent)', () => {
				it('should use sub-workflow own timeout regardless of parent deadline', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: 120,
						parentDeadline: getDeadlineFromNow(10),
						doNotWaitToFinish: true,
					});
					expect(getSubWorkflowDeadline()).toBe(getDeadlineFromNow(120));
				});

				it('should set no timeout when sub-workflow has no timeout and global timeout is unlimited', async () => {
					await executeWorkflowWithTimeout({
						parentDeadline: getDeadlineFromNow(10),
						doNotWaitToFinish: true,
						globalTimeout: -1,
					});
					expect(getSubWorkflowDeadline()).toBeUndefined();
				});

				it('should ignore the global default timeout when the sub-workflow timeout is explicitly disabled (-1)', async () => {
					await executeWorkflowWithTimeout({
						subTimeout: -1,
						parentDeadline: getDeadlineFromNow(10),
						doNotWaitToFinish: true,
						globalTimeout: 600,
					});
					expect(getSubWorkflowDeadline()).toBeUndefined();
				});
			});
		});
	});

	describe('getRunData', () => {
		it('should throw error to add trigger ndoe', () => {
			const workflow = mock<IWorkflowBase>({
				id: '1',
				name: 'test',
				nodes: [],
				active: false,
			});

			expect(() => getRunData(workflow)).toThrowError('Missing node to start execution');
		});

		const workflow = mock<IWorkflowBase>({
			id: '1',
			name: 'test',
			nodes: [
				{
					type: 'n8n-nodes-base.executeWorkflowTrigger',
				},
			],
			active: false,
		});

		it('should return default data', () => {
			const result = getRunData(workflow);
			expect(result).toEqual({
				executionData: createRunExecutionData({
					resumeToken: result.executionData?.resumeToken,
					executionData: {
						contextData: {},
						metadata: {},
						nodeExecutionStack: [
							{
								data: { main: [[{ json: {} }]] },
								metadata: { parentExecution: undefined },
								node: workflow.nodes[0],
								source: null,
							},
						],
						waitingExecution: {},
						waitingExecutionSource: {},
					},
					resultData: {
						error: undefined,
						lastNodeExecuted: undefined,
						metadata: undefined,
						pinData: undefined,
						runData: {},
					},
					startData: { triggerNodeType: 'n8n-nodes-base.executeWorkflowTrigger' },
				}),
				executionMode: 'integrated',
				workflowData: workflow,
			});
		});

		it('should return run data with input data and metadata', () => {
			const data = [{ json: { test: 1 } }];
			const parentExecution = {
				executionId: '123',
				workflowId: '567',
			};
			const result = getRunData(workflow, data, parentExecution);
			expect(result).toEqual({
				executionData: createRunExecutionData({
					resumeToken: result.executionData?.resumeToken,
					executionData: {
						contextData: {},
						metadata: {},
						nodeExecutionStack: [
							{
								data: { main: [data] },
								metadata: { parentExecution },
								node: workflow.nodes[0],
								source: null,
							},
						],
						waitingExecution: {},
						waitingExecutionSource: {},
					},
					parentExecution: {
						executionId: '123',
						workflowId: '567',
					},
					resultData: { runData: {} },
					startData: { triggerNodeType: 'n8n-nodes-base.executeWorkflowTrigger' },
				}),
				executionMode: 'integrated',
				workflowData: workflow,
			});
		});
	});

	describe.each([
		['draft', getDraftWorkflowData],
		['published', getPublishedWorkflowData],
	])('inline %s workflow data', (_version, loadWorkflow) => {
		// Regression guard for inline workflow identity (IAM-1105).
		it.each(['embedded-id', undefined])(
			'uses the parent identity with inline id %s',
			async (id) => {
				const workflowCode = mock<IWorkflowBase>({ id, nodes: [], connections: {} });

				const result = await loadWorkflow({ code: workflowCode }, 'parent-workflow-id');

				expect(result.id).toBe('parent-workflow-id');
			},
		);

		it('refuses inline nodes of a deprecated type', async () => {
			const nodes = [mock<INode>({ type: 'n8n-nodes-base.function', typeVersion: 1 })];
			const workflowCode = mock<IWorkflowBase>({ nodes, connections: {} });

			await expect(loadWorkflow({ code: workflowCode }, 'parent-workflow-id')).rejects.toThrow(
				DeprecatedNodesError,
			);
		});
	});

	describe('getPublishedWorkflowData', () => {
		beforeEach(() => {
			workflowRepository.get.mockClear();
			workflowRepository.existsBy.mockClear();
			workflowPublishedDataService.getPublishedWorkflowData.mockClear();
		});

		it('should load and use active version when workflow is active', async () => {
			const activeVersionNodes: INode[] = [
				mock<INode>({
					id: 'active-node',
					type: 'n8n-nodes-base.set',
					name: 'Active Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const activeVersionConnections = { 'Active Node': {} };
			const currentNodes: INode[] = [
				mock<INode>({
					id: 'current-node',
					type: 'n8n-nodes-base.set',
					name: 'Current Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const currentConnections = { 'Current Node': {} };

			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: 'workflow-123',
					name: 'Test Workflow',
					active: true,
					activeVersionId: 'version-456',
					versionId: 'draft-version',
					nodes: currentNodes,
					connections: currentConnections,
					activeVersion: mock({
						versionId: 'version-456',
						workflowId: 'workflow-123',
						nodes: activeVersionNodes,
						connections: activeVersionConnections,
						authors: 'user1',
						createdAt: new Date(),
						updatedAt: new Date(),
					}),
				}),
			);

			const result = await getPublishedWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			expect(result.nodes).toEqual(activeVersionNodes);
			expect(result.connections).toEqual(activeVersionConnections);
			expect(result.versionId).toBe('version-456');
			expect(workflowRepository.get).toHaveBeenCalledWith(
				{ id: 'workflow-123' },
				{ relations: ['activeVersion', 'tags'] },
			);
		});

		it('should throw error when workflow has no active version', async () => {
			const currentNodes: INode[] = [
				mock<INode>({
					id: 'current-node',
					type: 'n8n-nodes-base.set',
					name: 'Current Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const currentConnections = { 'Current Node': {} };

			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: 'workflow-123',
					name: 'Test Workflow',
					active: true,
					activeVersionId: null,
					nodes: currentNodes,
					connections: currentConnections,
					activeVersion: null,
				}),
			);

			const promise = getPublishedWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			// An unpublished sub-workflow is a user configuration issue, so it must
			// not reach the error reporter as an unexpected error.
			await expect(promise).rejects.toBeInstanceOf(OperationalError);
			await expect(promise).rejects.toThrow('Workflow is not active and cannot be executed.');
		});

		// Regression test for CET-178: a missing sub-workflow is a user error, so it
		// must throw a non-reportable UserError that names the workflow ID.
		it('should throw a UserError naming the workflow ID when workflow does not exist', async () => {
			workflowRepository.get.mockResolvedValueOnce(null);

			const promise = getPublishedWorkflowData({ id: 'non-existent' }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(UserError);
			await expect(promise).rejects.toMatchObject({
				shouldReport: false,
				message: expect.stringContaining('non-existent'),
			});
		});

		it('should use provided workflow code when id is not provided', async () => {
			const workflowCode = {
				id: 'code-workflow',
				name: 'Code Workflow',
				active: false,
				nodes: [
					{
						id: 'node1',
						type: 'n8n-nodes-base.set',
						name: 'Node 1',
						typeVersion: 1,
						parameters: {},
						position: [250, 300],
					} as INode,
				],
				connections: {},
			} as IWorkflowBase;

			const result = await getPublishedWorkflowData({ code: workflowCode }, 'parent-workflow-id');

			expect(result.id).toBe('parent-workflow-id');
			expect(result.nodes).toEqual(workflowCode.nodes);
			expect(workflowRepository.get).not.toHaveBeenCalled();
		});

		it('should set parent workflow settings when not provided in code', async () => {
			const workflowCode = mock<IWorkflowBase>({
				id: 'code-workflow',
				name: 'Code Workflow',
				active: false,
				nodes: [],
				connections: {},
				settings: undefined,
			});
			const parentSettings = { executionOrder: 'v1' as const };

			const result = await getPublishedWorkflowData(
				{ code: workflowCode },
				'parent-workflow-id',
				parentSettings,
			);

			expect(result.settings).toEqual(parentSettings);
		});

		it('reads the published version in a single query when the flag is on', async () => {
			workflowsConfig.useWorkflowPublicationService = true;

			const mappingNodes: INode[] = [
				mock<INode>({
					id: 'mapping-node',
					name: 'Mapping Node',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					parameters: {},
					position: [0, 0],
				}),
			];
			const mappingConnections = { 'Mapping Node': {} };
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
				workflow: mock<WorkflowEntity>({
					id: 'workflow-123',
					name: 'Test Workflow',
					versionId: 'draft-version',
				}),
				publishedVersion: mock<WorkflowHistory>({
					versionId: 'published-version',
					nodes: mappingNodes,
					connections: mappingConnections,
				}),
			});

			const result = await getPublishedWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledWith(
				'workflow-123',
			);
			// Single query: the workflow is not loaded separately under the flag.
			expect(workflowRepository.get).not.toHaveBeenCalled();
			expect(workflowRepository.existsBy).not.toHaveBeenCalled();
			expect(result.nodes).toEqual(mappingNodes);
			expect(result.connections).toEqual(mappingConnections);
			expect(result.versionId).toBe('published-version');
		});

		it('throws when there is no published version (flag on)', async () => {
			workflowsConfig.useWorkflowPublicationService = true;
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce(null);
			workflowRepository.existsBy.mockResolvedValueOnce(true);

			const promise = getPublishedWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(OperationalError);
			await expect(promise).rejects.toThrow('Workflow is not active and cannot be executed.');
		});

		it('should throw a UserError naming the workflow ID when workflow does not exist (flag on)', async () => {
			workflowsConfig.useWorkflowPublicationService = true;
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce(null);
			workflowRepository.existsBy.mockResolvedValueOnce(false);

			const promise = getPublishedWorkflowData({ id: 'non-existent' }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(UserError);
			await expect(promise).rejects.toMatchObject({
				shouldReport: false,
				message: expect.stringContaining('non-existent'),
			});
			expect(workflowRepository.existsBy).toHaveBeenCalledWith({ id: 'non-existent' });
		});

		it.each([
			{ usePublicationService: false, label: 'empty string', invalidId: '' },
			{ usePublicationService: true, label: 'empty string', invalidId: '' },
			{ usePublicationService: false, label: 'NaN', invalidId: Number.NaN },
			{ usePublicationService: true, label: 'NaN', invalidId: Number.NaN },
			{ usePublicationService: false, label: 'Infinity', invalidId: Number.POSITIVE_INFINITY },
			{ usePublicationService: true, label: 'Infinity', invalidId: Number.POSITIVE_INFINITY },
			{ usePublicationService: false, label: 'boolean (true)', invalidId: true },
			{ usePublicationService: true, label: 'boolean (true)', invalidId: true },
		])(
			'should throw a UserError without querying the database when workflow ID is $label (flag=$usePublicationService)',
			async ({ usePublicationService, invalidId }) => {
				workflowsConfig.useWorkflowPublicationService = usePublicationService;

				const promise = getPublishedWorkflowData(
					{ id: invalidId as unknown as string },
					'parent-workflow-id',
				);

				await expect(promise).rejects.toBeInstanceOf(UserError);
				await expect(promise).rejects.toMatchObject({ shouldReport: false });
				expect(workflowRepository.get).not.toHaveBeenCalled();
				expect(workflowRepository.existsBy).not.toHaveBeenCalled();
				expect(workflowPublishedDataService.getPublishedWorkflowData).not.toHaveBeenCalled();
			},
		);

		it('should coerce finite numeric workflow IDs to string before lookup (flag off)', async () => {
			workflowsConfig.useWorkflowPublicationService = false;
			workflowRepository.get.mockResolvedValueOnce(
				mock<WorkflowEntity>({
					id: '5',
					active: true,
					activeVersionId: 'version-5',
					nodes: [],
					connections: {},
					activeVersion: mock<WorkflowHistory>({
						versionId: 'version-5',
						nodes: [],
						connections: {},
					}),
				}),
			);

			const result = await getPublishedWorkflowData(
				{ id: 5 as unknown as string },
				'parent-workflow-id',
			);

			expect(workflowRepository.get).toHaveBeenCalledWith(
				{ id: '5' },
				{ relations: ['activeVersion', 'tags'] },
			);
			expect(result.id).toBe('5');
		});

		it('should coerce finite numeric workflow IDs to string before lookup (flag on)', async () => {
			workflowsConfig.useWorkflowPublicationService = true;
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce({
				workflow: mock<WorkflowEntity>({ id: '5', name: 'Legacy Numeric ID' }),
				publishedVersion: mock<WorkflowHistory>({
					versionId: 'version-5',
					nodes: [],
					connections: {},
				}),
			});

			const result = await getPublishedWorkflowData(
				{ id: 5 as unknown as string },
				'parent-workflow-id',
			);

			expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledWith('5');
			expect(result.id).toBe('5');
		});

		it.each([false, true])(
			'should throw a UserError naming the numeric workflow ID when not found (flag=%s)',
			async (usePublicationService) => {
				workflowsConfig.useWorkflowPublicationService = usePublicationService;
				if (usePublicationService) {
					workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce(null);
					workflowRepository.existsBy.mockResolvedValueOnce(false);
				} else {
					workflowRepository.get.mockResolvedValueOnce(null);
				}

				const promise = getPublishedWorkflowData(
					{ id: 123 as unknown as string },
					'parent-workflow-id',
				);

				await expect(promise).rejects.toBeInstanceOf(UserError);
				await expect(promise).rejects.toMatchObject({
					shouldReport: false,
					message: 'Workflow "123" does not exist.',
					extra: { workflowId: '123', parentWorkflowId: 'parent-workflow-id' },
				});
			},
		);
	});

	describe('getDraftWorkflowData', () => {
		beforeEach(() => {
			workflowRepository.get.mockClear();
		});

		it('loads a stored workflow that contains a deprecated node', async () => {
			const nodes = [mock<INode>({ type: 'n8n-nodes-base.function', typeVersion: 1 })];
			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({ id: 'workflow-123', nodes, connections: {} }),
			);

			const result = await getDraftWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			expect(result.nodes).toEqual(nodes);
		});

		it('should use draft version', async () => {
			const activeVersionNodes: INode[] = [
				mock<INode>({
					id: 'active-node',
					type: 'n8n-nodes-base.set',
					name: 'Active Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const activeVersionConnections = { 'Active Node': {} };
			const draftNodes: INode[] = [
				mock<INode>({
					id: 'draft-node',
					type: 'n8n-nodes-base.set',
					name: 'Draft Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const draftConnections = { 'Draft Node': {} };

			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: 'workflow-123',
					name: 'Test Workflow',
					active: true,
					activeVersionId: 'version-456',
					nodes: draftNodes,
					connections: draftConnections,
					activeVersion: mock({
						versionId: 'version-456',
						workflowId: 'workflow-123',
						nodes: activeVersionNodes,
						connections: activeVersionConnections,
						authors: 'user1',
						createdAt: new Date(),
						updatedAt: new Date(),
					}),
				}),
			);

			const result = await getDraftWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			// Should use draft nodes/connections, not active version
			expect(result.nodes).toEqual(draftNodes);
			expect(result.connections).toEqual(draftConnections);
		});

		it('should allow draft workflow without active version', async () => {
			const draftNodes: INode[] = [
				mock<INode>({
					id: 'draft-node',
					type: 'n8n-nodes-base.set',
					name: 'Draft Node',
					typeVersion: 1,
					parameters: {},
					position: [250, 300],
				}),
			];
			const draftConnections = { 'Draft Node': {} };

			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: 'workflow-123',
					name: 'Test Workflow',
					active: false,
					activeVersionId: null,
					nodes: draftNodes,
					connections: draftConnections,
					activeVersion: null,
				}),
			);

			const result = await getDraftWorkflowData({ id: 'workflow-123' }, 'parent-workflow-id');

			// Should use draft nodes/connections even without active version
			expect(result.nodes).toEqual(draftNodes);
			expect(result.connections).toEqual(draftConnections);
		});

		// Regression test for CET-178: a missing sub-workflow is a user error, so it
		// must throw a non-reportable UserError that names the workflow ID.
		it('should throw a UserError naming the workflow ID when workflow does not exist', async () => {
			workflowRepository.get.mockResolvedValueOnce(null);

			const promise = getDraftWorkflowData({ id: 'missing-workflow-id' }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(UserError);
			await expect(promise).rejects.toMatchObject({
				shouldReport: false,
				message: expect.stringContaining('missing-workflow-id'),
			});
		});

		// Regression test for CET-178: an expression that resolves to an empty string,
		// whitespace, null, a non-finite number, or another non-string value must throw
		// a non-reportable UserError without querying the database.
		it.each([
			['empty string', '', 'Workflow ID is empty.'],
			['whitespace', '   ', 'Workflow ID is empty.'],
			['null', null, 'Workflow ID is empty.'],
			['object', {}, 'Workflow ID is invalid.'],
			['array', [], 'Workflow ID is invalid.'],
			['boolean', true, 'Workflow ID is invalid.'],
			['NaN', Number.NaN, 'Workflow ID is invalid.'],
			['Infinity', Number.POSITIVE_INFINITY, 'Workflow ID is invalid.'],
			['-Infinity', Number.NEGATIVE_INFINITY, 'Workflow ID is invalid.'],
			['bigint', BigInt(42), 'Workflow ID is invalid.'],
			['symbol', Symbol('id'), 'Workflow ID is invalid.'],
			['function', () => 'id', 'Workflow ID is invalid.'],
		])(
			'should throw a UserError without querying the database when the workflow ID is %s',
			async (_label, invalidId, expectedMessage) => {
				const promise = getDraftWorkflowData(
					{ id: invalidId as unknown as string },
					'parent-workflow-id',
				);

				await expect(promise).rejects.toBeInstanceOf(UserError);
				await expect(promise).rejects.toMatchObject({
					shouldReport: false,
					message: expect.stringContaining(expectedMessage),
				});
				const caught = await promise.catch((error: unknown) => error);
				expect(() => JSON.stringify((caught as UserError).extra)).not.toThrow();
				expect(workflowRepository.get).not.toHaveBeenCalled();
			},
		);

		it.each([
			[5, '5'],
			[0, '0'],
		])(
			'should coerce finite numeric workflow ID %d to string "%s" before querying',
			async (numericId, expectedId) => {
				workflowRepository.get.mockResolvedValueOnce(
					mock<WorkflowEntity>({ id: expectedId, nodes: [], connections: {} }),
				);

				const result = await getDraftWorkflowData(
					{ id: numericId as unknown as string },
					'parent-workflow-id',
				);

				expect(workflowRepository.get).toHaveBeenCalledWith(
					{ id: expectedId },
					{ relations: ['activeVersion', 'tags'] },
				);
				expect(result.id).toBe(expectedId);
			},
		);

		it('should throw a UserError naming the numeric workflow ID when workflow does not exist', async () => {
			workflowRepository.get.mockResolvedValueOnce(null);

			const promise = getDraftWorkflowData({ id: 123 as unknown as string }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(UserError);
			await expect(promise).rejects.toMatchObject({
				shouldReport: false,
				message: 'Workflow "123" does not exist.',
				extra: { workflowId: '123', parentWorkflowId: 'parent-workflow-id' },
			});
			expect(workflowRepository.get).toHaveBeenCalledWith(
				{ id: '123' },
				{ relations: ['activeVersion', 'tags'] },
			);
		});

		it('should throw a UserError without querying the database when neither id nor code is provided', async () => {
			const promise = getDraftWorkflowData({ id: undefined }, 'parent-workflow-id');

			await expect(promise).rejects.toBeInstanceOf(UserError);
			await expect(promise).rejects.toMatchObject({ shouldReport: false });
			expect(workflowRepository.get).not.toHaveBeenCalled();
		});
	});

	describe('getBase', () => {
		const mockWebhookBaseUrl = 'https://webhook.example.com/';
		const mockTestWebhookBaseUrl = 'https://test-webhook.example.com/';
		const mockInstanceBaseUrl = 'https://editor.example.com';

		const globalConfig = mockInstance(GlobalConfig);
		Container.set(GlobalConfig, globalConfig);

		const mockVariables = { variable: 1 };

		beforeEach(() => {
			urlService.getWebhookBaseUrl.mockReturnValue(mockWebhookBaseUrl);
			urlService.getTestWebhookBaseUrl.mockReturnValue(mockTestWebhookBaseUrl);
			urlService.getInstanceBaseUrl.mockReturnValue(mockInstanceBaseUrl);
			globalConfig.endpoints = mock<GlobalConfig['endpoints']>({
				rest: '/rest/',
				formWaiting: '/form-waiting/',
				webhook: '/webhook/',
				webhookWaiting: '/webhook-waiting/',
				webhookTest: '/webhook-test/',
			});
			vi.spyOn(WorkflowHelpers, 'getVariables').mockResolvedValue(mockVariables);
		});

		it('should return base additional data with default values', async () => {
			const additionalData = await getBase();

			expect(additionalData).toMatchObject({
				currentNodeExecutionIndex: 0,
				credentialsHelper,
				executeWorkflow: expect.any(Function),
				restApiUrl: `${mockWebhookBaseUrl}/rest/`,
				instanceBaseUrl: `${mockInstanceBaseUrl}/`,
				formWaitingBaseUrl: `${mockWebhookBaseUrl}/form-waiting/`,
				webhookBaseUrl: `${mockWebhookBaseUrl}/webhook/`,
				webhookWaitingBaseUrl: `${mockWebhookBaseUrl}/webhook-waiting/`,
				webhookTestBaseUrl: `${mockTestWebhookBaseUrl}/webhook-test/`,
				currentNodeParameters: undefined,
				executionTimeoutTimestamp: undefined,
				userId: undefined,
				setExecutionStatus: expect.any(Function),
				variables: mockVariables,
				externalSecretsProxy,
				startRunnerTask: expect.any(Function),
				logAiEvent: expect.any(Function),
			});
		});

		it('should include userId when provided', async () => {
			const userId = 'test-user-id';
			const additionalData = await getBase({ userId });

			expect(additionalData.userId).toBe(userId);
		});

		describe('code tasks', () => {
			const codeExecutionBackend = mock<CodeExecutionBackend>();

			beforeEach(() => {
				Container.set(CodeExecutionBackend, codeExecutionBackend);
			});

			it('asks the code execution backend whether it can run the task type', async () => {
				codeExecutionBackend.getStatus.mockReturnValue({ available: false, reason: 'offline' });
				const additionalData = await getBase();

				expect(additionalData.getRunnerStatus?.('python')).toEqual({
					available: false,
					reason: 'offline',
				});
				expect(codeExecutionBackend.getStatus).toHaveBeenCalledWith('python');
			});

			it('hands a code task to the code execution backend', async () => {
				codeExecutionBackend.runTask.mockResolvedValue({ ok: true, result: [] });
				const additionalData = await getBase();
				const executeFunctions = mock<IExecuteFunctions>();
				const node = mock<INode>();
				const workflow = mock<Workflow>();
				const runExecutionData = mock<IRunExecutionData>();
				const envProviderState = mock<EnvProviderState>();
				const executeData = mock<IExecuteData>();

				const result = await additionalData.startRunnerTask(
					additionalData,
					'javascript',
					{ code: 'return []' },
					executeFunctions,
					{ main: [] },
					node,
					workflow,
					runExecutionData,
					1,
					2,
					'Code',
					[],
					{},
					'manual',
					envProviderState,
					executeData,
				);

				expect(result).toEqual({ ok: true, result: [] });
				expect(codeExecutionBackend.runTask).toHaveBeenCalledExactlyOnceWith({
					additionalData,
					taskType: 'javascript',
					settings: { code: 'return []' },
					executeFunctions,
					inputData: { main: [] },
					node,
					workflow,
					runExecutionData,
					runIndex: 1,
					itemIndex: 2,
					activeNodeName: 'Code',
					connectionInputData: [],
					siblingParameters: {},
					mode: 'manual',
					envProviderState,
					executeData,
				});
			});
		});

		describe('listAgents', () => {
			const agentsService = mockInstance(AgentsService);
			const agentsSettingsService = mockInstance(AgentsSettingsService);

			beforeEach(() => {
				Container.set(AgentsService, agentsService);
				Container.set(AgentsSettingsService, agentsSettingsService);
				vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockImplementation(
					(moduleName) => moduleName === 'agents',
				);
				agentsSettingsService.assertEnabled.mockResolvedValue(undefined);
				agentsService.findByUser.mockResolvedValue([
					mock<Awaited<ReturnType<AgentsService['findByUser']>>[number]>({
						id: 'agent-1',
						name: 'Weather Agent',
					}),
				]);
			});

			it('lists the agents of the user', async () => {
				const additionalData = await getBase();

				await expect(additionalData.listAgents?.('user-1')).resolves.toEqual([
					{ id: 'agent-1', name: 'Weather Agent' },
				]);
			});

			it('rejects while an admin has turned agents off in Settings > Agents', async () => {
				agentsSettingsService.assertEnabled.mockRejectedValue(new Error('Agents are disabled.'));
				const additionalData = await getBase();

				await expect(additionalData.listAgents?.('user-1')).rejects.toThrow('Agents are disabled.');
				expect(agentsService.findByUser).not.toHaveBeenCalled();
			});

			it('rejects while the agents module is inactive', async () => {
				vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);
				const additionalData = await getBase();

				await expect(additionalData.listAgents?.('user-1')).rejects.toThrow(
					'Agents are disabled on this instance. Ask an instance admin to enable the agents module.',
				);
				expect(agentsService.findByUser).not.toHaveBeenCalled();
			});
		});

		it('should include currentNodeParameters when provided', async () => {
			const currentNodeParameters = { param1: 'value1' };
			const additionalData = await getBase({ currentNodeParameters });

			expect(additionalData.currentNodeParameters).toBe(currentNodeParameters);
		});

		it('should include executionTimeoutTimestamp when provided', async () => {
			const executionTimeoutTimestamp = Date.now() + 1000;
			const additionalData = await getBase({
				executionTimeoutTimestamp,
			});

			expect(additionalData.executionTimeoutTimestamp).toBe(executionTimeoutTimestamp);
		});

		it('should include workflowSettings when provided', async () => {
			const workflowSettings = {
				executionTimeout: 300,
				credentialResolverId: 'test-resolver-123',
			};
			const additionalData = await getBase({
				workflowSettings,
			});

			expect(additionalData.workflowSettings).toBe(workflowSettings);
		});

		describe('projectId resolution', () => {
			const ownershipService = mockInstance(OwnershipService);

			beforeEach(() => {
				ownershipService.getWorkflowProjectCached.mockReset();
				// Both this and the executeWorkflow/executeAgent describes call
				// mockInstance(OwnershipService), which each Container.set a fresh mock.
				// Re-bind ours so the source resolves it.
				Container.set(OwnershipService, ownershipService);
			});

			it('backfills projectId from the workflow owner when missing', async () => {
				ownershipService.getWorkflowProjectCached.mockResolvedValue(
					mock<Project>({ id: 'owning-project-1' }),
				);

				const additionalData = await getBase({ workflowId: 'workflow-1' });

				expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('workflow-1');
				expect(additionalData.projectId).toBe('owning-project-1');
			});

			it('keeps the given projectId untouched when already present', async () => {
				const additionalData = await getBase({
					workflowId: 'workflow-1',
					projectId: 'given-project',
				});

				expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
				expect(additionalData.projectId).toBe('given-project');
			});

			it('leaves projectId unset when workflowId is missing', async () => {
				const additionalData = await getBase();

				expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
				expect(additionalData.projectId).toBeUndefined();
			});

			it('rejects when the workflow has no resolvable owning project', async () => {
				ownershipService.getWorkflowProjectCached.mockRejectedValue(new Error('not found'));

				await expect(getBase({ workflowId: 'workflow-1' })).rejects.toThrow('not found');
			});
		});
	});

	describe('executeAgent', () => {
		const ownershipService = mockInstance(OwnershipService);
		const agentWorkflowExecutionService = mockInstance(AgentWorkflowExecutionService);

		const AGENT_ID = 'agent-id';
		const MESSAGE = 'hello';
		const EXEC_ID = 'exec-id';
		const THREAD_ID = 'thread-id';
		const PROJECT_THREAD_ID = `workflow:project-project-1:${THREAD_ID}`;
		const executionSandboxScope = {
			principalHash: hashAgentSandboxPrincipal({
				type: 'workflow-execution',
				workflowId: 'workflow-1',
				executionId: EXEC_ID,
			}),
		};
		const projectSessionSandboxScope = {
			principalHash: hashAgentSandboxPrincipal({
				type: 'project-session',
				projectId: 'project-1',
				sessionId: THREAD_ID,
			}),
		};
		const callerWorkflowContext = (workflowId: string): ExecuteAgentWorkflowContext => ({
			workflowId,
			workflowName: 'My workflow',
			callingNodeName: 'Message an Agent',
			hasCallerSessionId: true,
			nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }],
			runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
		});

		beforeEach(() => {
			vi.clearAllMocks();
			// Both this and the getBase describe call mockInstance(OwnershipService),
			// which each Container.set a fresh mock. Re-bind ours so the source resolves it.
			Container.set(OwnershipService, ownershipService);
			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockImplementation(
				(moduleName) => moduleName === 'agents',
			);
			agentWorkflowExecutionService.executeForWorkflow.mockResolvedValue(
				mock<Awaited<ReturnType<typeof agentWorkflowExecutionService.executeForWorkflow>>>(),
			);
		});

		it('routes inline sources to executeInlineForWorkflow with a mode-derived run type', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const inlineAgent = {
				config: { name: 'Inline', model: 'openai/gpt-5', credential: 'c1', instructions: '' },
			};

			await executeAgent({ inlineAgent }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'trigger');

			expect(agentWorkflowExecutionService.executeForWorkflow).not.toHaveBeenCalled();
			expect(agentWorkflowExecutionService.executeInlineForWorkflow).toHaveBeenCalledWith(
				inlineAgent,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				'production',
				undefined,
				undefined,
			);
		});

		it('marks inline manual executions as test runs', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const inlineAgent = {
				config: { name: 'Inline', model: 'openai/gpt-5', credential: 'c1', instructions: '' },
			};

			await executeAgent({ inlineAgent }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'manual');

			expect(agentWorkflowExecutionService.executeInlineForWorkflow).toHaveBeenCalledWith(
				inlineAgent,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				'test',
				undefined,
				undefined,
			);
		});

		describe('eval runs', () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});

			it('runs the draft of a stored agent with the eval hook', async () => {
				const prepareForEval = vi.fn();

				await executeAgent(
					{ agentId: AGENT_ID },
					MESSAGE,
					EXEC_ID,
					THREAD_ID,
					additionalData,
					'evaluation',
					undefined,
					undefined,
					undefined,
					prepareForEval,
				);

				expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
					AGENT_ID,
					MESSAGE,
					EXEC_ID,
					PROJECT_THREAD_ID,
					'project-1',
					'user-1',
					true,
					undefined,
					undefined,
					executionSandboxScope,
					{ streamObserver: undefined, prepareForEval },
				);
			});

			it('runs an inline agent as a test run with the eval hook', async () => {
				const prepareForEval = vi.fn();
				const inlineAgent = {
					config: { name: 'Inline', model: 'openai/gpt-5', credential: 'c1', instructions: '' },
				};

				await executeAgent(
					{ inlineAgent },
					MESSAGE,
					EXEC_ID,
					THREAD_ID,
					additionalData,
					'evaluation',
					undefined,
					undefined,
					undefined,
					prepareForEval,
				);

				expect(agentWorkflowExecutionService.executeInlineForWorkflow).toHaveBeenCalledWith(
					inlineAgent,
					MESSAGE,
					EXEC_ID,
					PROJECT_THREAD_ID,
					'project-1',
					'user-1',
					'test',
					undefined,
					undefined,
					{ streamObserver: undefined, prepareForEval },
				);
			});

			it('keeps the published version for evaluation runs without the eval hook', async () => {
				await executeAgent(
					{ agentId: AGENT_ID },
					MESSAGE,
					EXEC_ID,
					THREAD_ID,
					additionalData,
					'evaluation',
				);

				expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
					AGENT_ID,
					MESSAGE,
					EXEC_ID,
					PROJECT_THREAD_ID,
					'project-1',
					'user-1',
					false,
					undefined,
					undefined,
					executionSandboxScope,
				);
			});
		});

		it('uses projectId from additionalData when present', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'manual',
			);

			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				true,
				undefined,
				undefined,
				executionSandboxScope,
			);
		});

		it('forwards the outputSchema to executeForWorkflow', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const outputSchema = {
				type: 'object' as const,
				properties: { answer: { type: 'string' as const } },
				required: ['answer'],
			};

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'manual',
				outputSchema,
			);

			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				true,
				outputSchema,
				undefined,
				executionSandboxScope,
			);
		});

		it('forwards the workflowContext to executeForWorkflow', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const workflowContext: ExecuteAgentWorkflowContext = {
				workflowId: 'workflow-1',
				workflowName: 'My workflow',
				callingNodeName: 'Message an Agent',
				hasCallerSessionId: true,
				nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }],
				runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
			};

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'manual',
				undefined,
				workflowContext,
			);

			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				true,
				undefined,
				workflowContext,
				projectSessionSandboxScope,
			);
		});

		it('shares a caller session across workflows in the same project', async () => {
			const firstAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const secondAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-2',
			});

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				firstAdditionalData,
				'manual',
				undefined,
				callerWorkflowContext('workflow-1'),
			);
			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				secondAdditionalData,
				'manual',
				undefined,
				callerWorkflowContext('workflow-2'),
			);

			expect(
				agentWorkflowExecutionService.executeForWorkflow.mock.calls.map((call) => call[3]),
			).toEqual([PROJECT_THREAD_ID, PROJECT_THREAD_ID]);
		});

		it('isolates the same caller session ID between projects', async () => {
			const firstAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			const secondAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-2',
				workflowId: 'workflow-2',
			});

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				firstAdditionalData,
				'manual',
				undefined,
				callerWorkflowContext('workflow-1'),
			);
			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				secondAdditionalData,
				'manual',
				undefined,
				callerWorkflowContext('workflow-2'),
			);

			expect(
				agentWorkflowExecutionService.executeForWorkflow.mock.calls.map((call) => call[3]),
			).toEqual([PROJECT_THREAD_ID, `workflow:project-project-2:${THREAD_ID}`]);
		});

		it('keeps the caller-facing session ID unchanged', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});
			agentWorkflowExecutionService.executeForWorkflow.mockResolvedValueOnce(
				mock<Awaited<ReturnType<typeof agentWorkflowExecutionService.executeForWorkflow>>>({
					session: {
						agentId: AGENT_ID,
						projectId: 'project-1',
						sessionId: PROJECT_THREAD_ID,
						threadId: PROJECT_THREAD_ID,
					},
				}),
			);

			const result = await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'manual',
				undefined,
				callerWorkflowContext('workflow-1'),
			);

			expect(result.session).toEqual({
				agentId: AGENT_ID,
				projectId: 'project-1',
				sessionId: THREAD_ID,
				threadId: PROJECT_THREAD_ID,
			});
		});

		it('bridges the invocation context to response chunks and editor progress', async () => {
			const sendDataToUI = vi.fn();
			const sendResponseChunk = vi.fn().mockResolvedValue(undefined);
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
				sendDataToUI,
			});

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'webhook',
				undefined,
				undefined,
				{
					nodeId: 'node-1',
					nodeName: 'Message an Agent',
					runIndex: 2,
					itemIndex: 3,
					sendResponseChunk,
				},
			);

			expect(agentWorkflowExecutionService.executeForWorkflow.mock.calls[0]?.[9]).toEqual(
				executionSandboxScope,
			);
			const streamObserver =
				agentWorkflowExecutionService.executeForWorkflow.mock.calls[0]?.[10]?.streamObserver;
			expect(streamObserver).toEqual(expect.any(Function));

			await streamObserver?.({ type: 'response-delta', delta: 'hello' });
			await streamObserver?.({
				type: 'capability-start',
				toolCallId: 'tc-1',
				capability: { kind: 'tool', name: 'lookup' },
			});

			expect(sendResponseChunk).toHaveBeenCalledWith('item', 'hello');
			expect(sendDataToUI).toHaveBeenCalledWith('agentNodeProgress', {
				executionId: EXEC_ID,
				nodeId: 'node-1',
				nodeName: 'Message an Agent',
				runIndex: 2,
				itemIndex: 3,
				sequenceNumber: 0,
				toolCallId: 'tc-1',
				capability: { kind: 'tool', name: 'lookup' },
				status: 'running',
			});
		});

		it('backfills projectId from the workflow owner when missing', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: undefined,
				workflowId: 'workflow-1',
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(
				mock<Project>({ id: 'project-1' }),
			);

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'manual',
			);

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('workflow-1');
			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				true,
				undefined,
				undefined,
				executionSandboxScope,
			);
		});

		it('throws a clear error when the agents module is disabled', async () => {
			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});

			await expect(
				executeAgent({ agentId: AGENT_ID }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'manual'),
			).rejects.toThrow(
				'Agents are disabled on this instance. Ask an instance admin to enable the agents module.',
			);
			expect(agentWorkflowExecutionService.executeForWorkflow).not.toHaveBeenCalled();
		});

		it('throws when projectId is missing and no workflowId is available to resolve it', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: undefined,
				projectId: undefined,
				workflowId: undefined,
			});

			await expect(
				executeAgent({ agentId: AGENT_ID }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'manual'),
			).rejects.toThrow(
				'Cannot execute agent without a projectId or workflowId in additional data',
			);
			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
			expect(agentWorkflowExecutionService.executeForWorkflow).not.toHaveBeenCalled();
		});

		it('throws when workflowId is missing even if projectId is present', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: undefined,
			});

			await expect(
				executeAgent({ agentId: AGENT_ID }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'manual'),
			).rejects.toThrow('Cannot execute agent without a workflowId in additional data');
			expect(agentWorkflowExecutionService.executeForWorkflow).not.toHaveBeenCalled();
		});

		it('executes for trigger runs without any user', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: undefined,
				projectId: undefined,
				workflowId: 'workflow-1',
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(
				mock<Project>({ id: 'project-1' }),
			);

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'trigger',
			);

			expect(ownershipService.getPersonalProjectOwnerCached).not.toHaveBeenCalled();
			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				undefined,
				false,
				undefined,
				undefined,
				executionSandboxScope,
			);
		});

		it.each<WorkflowExecuteMode>(['manual', 'chat'])(
			'runs draft agent for %s executions',
			async (mode) => {
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					userId: 'user-1',
					projectId: 'project-1',
					workflowId: 'workflow-1',
				});

				await executeAgent(
					{ agentId: AGENT_ID },
					MESSAGE,
					EXEC_ID,
					THREAD_ID,
					additionalData,
					mode,
				);

				// AgentWorkflowExecutionService.executeForWorkflow should use draft mode.
				expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
					AGENT_ID,
					MESSAGE,
					EXEC_ID,
					PROJECT_THREAD_ID,
					'project-1',
					'user-1',
					true,
					undefined,
					undefined,
					executionSandboxScope,
				);
			},
		);

		it.each<WorkflowExecuteMode>([
			'cli',
			'error',
			'integrated',
			'internal',
			'retry',
			'trigger',
			'webhook',
			'evaluation',
			'agent',
		])('runs published agent for %s executions', async (mode) => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
			});

			await executeAgent({ agentId: AGENT_ID }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, mode);

			// AgentWorkflowExecutionService.executeForWorkflow should use draft mode.
			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledWith(
				AGENT_ID,
				MESSAGE,
				EXEC_ID,
				PROJECT_THREAD_ID,
				'project-1',
				'user-1',
				false,
				undefined,
				undefined,
				executionSandboxScope,
			);
		});

		it('refuses to re-enter the agent a guardrail check execution is guarding', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
				getRunExecutionData: vi.fn().mockResolvedValue({
					resultData: { metadata: { guardrailCheckFor: AGENT_ID } },
				} as unknown as IRunExecutionData),
			});

			await expect(
				executeAgent({ agentId: AGENT_ID }, MESSAGE, EXEC_ID, THREAD_ID, additionalData, 'trigger'),
			).rejects.toThrow('guardrail check');
			expect(agentWorkflowExecutionService.executeForWorkflow).not.toHaveBeenCalled();
		});

		it('allows messaging another agent from a guardrail check execution', async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-1',
				projectId: 'project-1',
				workflowId: 'workflow-1',
				getRunExecutionData: vi.fn().mockResolvedValue({
					resultData: { metadata: { guardrailCheckFor: 'other-agent' } },
				} as unknown as IRunExecutionData),
			});

			await executeAgent(
				{ agentId: AGENT_ID },
				MESSAGE,
				EXEC_ID,
				THREAD_ID,
				additionalData,
				'trigger',
			);

			expect(agentWorkflowExecutionService.executeForWorkflow).toHaveBeenCalledTimes(1);
		});
	});

	describe('buildSubWorkflowOutput', () => {
		const twoRunsOnTerminalNode: Record<string, ITaskData[]> = {
			[LAST_NODE_EXECUTED]: [
				{ data: { main: [[{ json: { itemId: 0 } }]] } },
				{ data: { main: [[{ json: { itemId: 1 } }, { json: { itemId: 2 } }]] } },
			] as unknown as ITaskData[],
		};

		function buildRun(overrides: {
			mode?: IRun['mode'];
			runData?: Record<string, ITaskData[]>;
			pinData?: Record<string, unknown>;
			lastNodeExecuted?: string;
		}): IRun {
			return {
				mode: overrides.mode ?? 'manual',
				data: {
					subWorkflowOutput: undefined,
					resultData: {
						runData: overrides.runData ?? twoRunsOnTerminalNode,
						pinData: overrides.pinData,
						lastNodeExecuted:
							overrides.lastNodeExecuted === undefined
								? LAST_NODE_EXECUTED
								: overrides.lastNodeExecuted,
					},
				},
				finished: true,
			} as unknown as IRun;
		}

		function trigger(typeVersion: number, returnOutput?: string): INode {
			return mock<INode>({
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion,
				parameters: returnOutput === undefined ? {} : { returnOutput },
			});
		}

		const expectedItemsFromBothRunsConcatenated = [
			[{ json: { itemId: 0 } }, { json: { itemId: 1 } }, { json: { itemId: 2 } }],
		];
		const expectedItemsFromTheFinalRunOnly = [[{ json: { itemId: 1 } }, { json: { itemId: 2 } }]];

		it('merges every run when the trigger is v1.2+', () => {
			const output = buildSubWorkflowOutput(buildRun({ mode: 'trigger' }), [trigger(1.2)], false);
			expect(output).toEqual(expectedItemsFromBothRunsConcatenated);
		});

		it('falls back to `lastRunOnly` for pre-1.2 triggers by default', () => {
			const output = buildSubWorkflowOutput(buildRun({ mode: 'trigger' }), [trigger(1.1)], false);
			expect(output).toEqual(expectedItemsFromTheFinalRunOnly);
		});

		it('honours a pre-1.2 trigger that opted in via `returnOutput`', () => {
			const output = buildSubWorkflowOutput(
				buildRun({ mode: 'trigger' }),
				[trigger(1.1, 'allRuns')],
				false,
			);
			expect(output).toEqual(expectedItemsFromBothRunsConcatenated);
		});

		it('caller can force `lastRunOnly` even when the trigger declares `allRuns`', () => {
			const output = buildSubWorkflowOutput(buildRun({ mode: 'trigger' }), [trigger(1.2)], true);
			expect(output).toEqual(expectedItemsFromTheFinalRunOnly);
		});

		describe('pinData substitution', () => {
			it('ignores pinData when the sub-workflow is not running in manual mode', () => {
				const output = buildSubWorkflowOutput(
					buildRun({
						mode: 'trigger',
						pinData: { [LAST_NODE_EXECUTED]: [{ pinned: true }] },
					}),
					[trigger(1.2)],
					false,
				);
				expect(output).toEqual(expectedItemsFromBothRunsConcatenated);
			});

			it('substitutes pinData when manual mode, even on the merged-runs path', () => {
				const output = buildSubWorkflowOutput(
					buildRun({
						mode: 'manual',
						pinData: { [LAST_NODE_EXECUTED]: [{ pinned: true }] },
					}),
					[trigger(1.2)],
					false,
				);

				const expectedPinnedItems = [[{ json: { pinned: true }, pairedItem: { item: 0 } }]];
				expect(output).toEqual(expectedPinnedItems);
			});
		});

		it('returns `[null]` when the sub-workflow recorded no run data', () => {
			expect(
				buildSubWorkflowOutput(
					buildRun({ mode: 'trigger', runData: {}, lastNodeExecuted: undefined }),
					[trigger(1.2)],
					false,
				),
			).toEqual([null]);
		});
	});

	describe('triggerReturnsLastRunOnly', () => {
		function trigger(typeVersion: number, returnOutput?: string): INode {
			return mock<INode>({
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion,
				parameters: returnOutput === undefined ? {} : { returnOutput },
			});
		}

		it('returns true when there is no Execute Workflow Trigger', () => {
			expect(triggerReturnsLastRunOnly([])).toBe(true);
			expect(triggerReturnsLastRunOnly([mock<INode>({ type: 'n8n-nodes-base.set' })])).toBe(true);
		});

		it('defaults pre-1.2 triggers to `lastRunOnly` (backward compat)', () => {
			expect(triggerReturnsLastRunOnly([trigger(1)])).toBe(true);
			expect(triggerReturnsLastRunOnly([trigger(1.1)])).toBe(true);
		});

		it('honours a pre-1.2 trigger that opted in via `returnOutput`', () => {
			expect(triggerReturnsLastRunOnly([trigger(1.1, 'allRuns')])).toBe(false);
			expect(triggerReturnsLastRunOnly([trigger(1.1, 'lastRunOnly')])).toBe(true);
		});

		it('returns false on v1.2+ triggers (option deprecated, allRuns is the default)', () => {
			expect(triggerReturnsLastRunOnly([trigger(1.2)])).toBe(false);
			// Parameters on v1.2+ are ignored: the merged-runs behavior is the default.
			expect(triggerReturnsLastRunOnly([trigger(1.2, 'lastRunOnly')])).toBe(false);
		});
	});
});
