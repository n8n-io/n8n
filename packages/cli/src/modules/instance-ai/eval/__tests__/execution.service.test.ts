import type { NodeTypesProxy, PostHogClient } from '@n8n/backend-services';
import type { Mock } from 'vitest';
import type { AgentJsonConfig, InstanceAiEvalExecutionRequest } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { InstanceAiConfig } from '@n8n/config';
import type { ProcessedDataRepository, User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';
import type { BinaryDataService, EvalLlmMockHandler, NodeRequestGuard } from 'n8n-core';
import type {
	IConnections,
	INode,
	IRunExecutionData,
	IRun,
	IWorkflowBase,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes, TimeoutExecutionCancelledError } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import type { DynamicNodeParametersService } from '@/services/dynamic-node-parameters.service';
import type { ActiveExecutions } from '@/active-executions';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { PrepareWorkflowAgentForEval } from '@/modules/agents/evaluation/agent-evaluation.contracts';
import type { DataTableService } from '@n8n/backend-module-data-table';
import type { WorkflowRunner } from '@/workflow-runner';
import type { OwnershipService } from '@/services/ownership.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

// ---------------------------------------------------------------------------
// Mocks — must be before the import of the class under test
// ---------------------------------------------------------------------------

vi.mock('@n8n/instance-ai', () => ({
	createEvalAgent: vi.fn(),
	extractText: vi.fn(),
}));
vi.mock('../data-table-rows', async (importOriginal) => ({
	...(await importOriginal<typeof import('../data-table-rows')>()),
	generateDataTableRows: vi.fn(),
}));
vi.mock('../pin-data-generator', () => ({
	generatePinData: vi.fn(),
}));
vi.mock('../mock-handler', () => ({
	createLlmMockHandler: vi.fn(),
}));
vi.mock('../node-run-mock', () => ({
	createNodeRunMockHandler: vi.fn(),
}));
vi.mock('../workflow-analysis', () => ({
	partitionAiRoots: vi.fn(),
	buildVendorLlmRouting: vi.fn().mockReturnValue({
		subNodeToRoot: new Map(),
		rootToSubNode: new Map(),
	}),
	generateMockHints: vi.fn(),
	identifyNodesForHints: vi.fn(),
	identifyNodesForPinData: vi.fn(),
	identifyNodesForRunMock: vi.fn(),
	detectBinaryDependencies: vi.fn(),
}));

// Class-based mock — `vi.fn().mockImplementation(() => obj)` doesn't reliably return the object via `new`.
const mockWireServerStart = vi.fn();
const mockWireServerStop = vi.fn();
const capturedWireServerOptions: { last: unknown } = { last: undefined };
vi.mock('../llm-wire-server', () => {
	class MockLlmWireServer {
		start = mockWireServerStart;
		stop = mockWireServerStop;
		url = 'http://127.0.0.1:54321';
		constructor(options: unknown) {
			capturedWireServerOptions.last = options;
		}
	}
	return { LlmWireServer: MockLlmWireServer };
});

const mockRestoreNoProxy = vi.fn();
vi.mock('@n8n/backend-network/proxy', () => ({
	ensureHostsBypassProxy: vi.fn(() => mockRestoreNoProxy),
}));
vi.mock('@n8n/workflow-sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/workflow-sdk')>()),
	normalizePinData: vi.fn((pd: unknown) => pd),
}));

// Same constructor-protocol gotcha — use a class so `new Workflow()` returns an instance with `getStartNode`.
const mockGetStartNode = vi.fn();
// No-op by default (reset in beforeEach). A test that needs the real constructor's parameter rewrite installs it here.
const mockWorkflowConstructed = vi.fn();
vi.mock('n8n-workflow', async () => {
	const actual = await vi.importActual<typeof import('n8n-workflow')>('n8n-workflow');
	class MockWorkflow {
		nodes: Record<string, unknown>;
		connections: IConnections;
		staticData: Record<string, Record<string, unknown>>;
		getStartNode = mockGetStartNode;
		constructor(options: {
			nodes?: Array<{ name: string }>;
			connections?: IConnections;
			staticData?: Record<string, Record<string, unknown>>;
		}) {
			mockWorkflowConstructed(options);
			// Key the entity's node objects by name (same references, so the SUT's
			// in-place parameter patching propagates to the executed workflow).
			this.nodes = Object.fromEntries((options?.nodes ?? []).map((node) => [node.name, node]));
			this.connections = options?.connections ?? {};
			this.staticData = options?.staticData ?? {};
		}
		getStaticData(type: string, node?: { name: string }) {
			return (this.staticData[type === 'node' ? `node:${node?.name}` : 'global'] ??= {});
		}
		getChildNodes(nodeName: string) {
			return actual.getChildNodes(this.connections, nodeName);
		}
	}
	return {
		...actual,
		Workflow: MockWorkflow,
	};
});

const mockExecuteAgent = vi.fn();
const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/workflow-execute-additional-data')>()),
	executeAgent: async (...args: unknown[]) => await mockExecuteAgent(...args),
	getBase: async (...args: unknown[]) => await mockGetBase(...args),
}));
vi.mock('../mcp-mock-fetch', () => ({ createMcpMockFetch: vi.fn() }));
vi.mock('../web-search-mock', () => ({ createWebSearchMock: vi.fn() }));

// ---------------------------------------------------------------------------
// Import SUT and mocked modules (after vi.mock calls)
// ---------------------------------------------------------------------------

import { generateDataTableRows } from '../data-table-rows';
import { EvalExecutionService } from '../execution.service';
import type { EvalSimGym } from '../sim-gym';
import { EvalMockedCredentialsHelper } from '../eval-mocked-credentials-helper';
import { createMcpMockFetch } from '../mcp-mock-fetch';
import { createLlmMockHandler } from '../mock-handler';
import { createNodeRunMockHandler } from '../node-run-mock';
import { createWebSearchMock } from '../web-search-mock';
import { generatePinData } from '../pin-data-generator';
import {
	buildVendorLlmRouting,
	detectBinaryDependencies,
	generateMockHints,
	identifyNodesForHints,
	identifyNodesForPinData,
	identifyNodesForRunMock,
	partitionAiRoots,
} from '../workflow-analysis';
import type { MockHints } from '../workflow-analysis';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const generateMockHintsMock = vi.mocked(generateMockHints);
const detectBinaryDependenciesMock = vi.mocked(detectBinaryDependencies);
const identifyNodesForHintsMock = vi.mocked(identifyNodesForHints);
const identifyNodesForPinDataMock = vi.mocked(identifyNodesForPinData);
const identifyNodesForRunMockMock = vi.mocked(identifyNodesForRunMock);
const createNodeRunMockHandlerMock = vi.mocked(createNodeRunMockHandler);
const partitionAiRootsMock = vi.mocked(partitionAiRoots);
const createLlmMockHandlerMock = vi.mocked(createLlmMockHandler);
const generatePinDataMock = vi.mocked(generatePinData);
const generateDataTableRowsMock = vi.mocked(generateDataTableRows);

function makeWorkflowEntity(overrides: Partial<IWorkflowBase> = {}) {
	return {
		id: 'wf-1',
		name: 'Test Workflow',
		active: false,
		nodes: [
			{
				id: 'node-1',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			} as INode,
			{
				id: 'node-2',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 1,
				position: [200, 0],
				parameters: {},
			} as INode,
		],
		connections: {},
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	} as unknown as IWorkflowBase;
}

function makeUser(): User {
	return { id: 'user-1' } as User;
}

function makeEmptyHints(): MockHints {
	return {
		globalContext: 'Test context',
		triggerContent: { body: { email: 'test@example.com' } },
		nodeHints: { 'HTTP Request': 'Return user data' },
		warnings: [],
		bypassPinData: {},
	};
}

function makeIRun(overrides: Partial<IRun> = {}): IRun {
	return {
		data: {
			resultData: {
				runData: {},
			},
		} as unknown as IRunExecutionData,
		mode: 'evaluation',
		startedAt: new Date(),
		status: 'success',
		...overrides,
	} as IRun;
}

function makeStartNode(): INode {
	return {
		id: 'node-1',
		name: 'Webhook',
		type: 'n8n-nodes-base.webhook',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	} as INode;
}

function placeholderValue(hint: string): string {
	return `<__PLACEHOLDER_VALUE__${hint}__>`;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EvalExecutionService', () => {
	const DB_EXECUTION_ID = 'exec-42';

	let service: EvalExecutionService;
	const workflowFinderService = mock<WorkflowFinderService>();
	const nodeTypes = mock<NodeTypesProxy>();
	const logger = mock<Logger>();
	const postHogClient = mock<PostHogClient>();
	const workflowRunner = mock<WorkflowRunner>();
	const activeExecutions = mock<ActiveExecutions>();
	const binaryDataService = mock<BinaryDataService>();
	const workflowStaticDataService = mock<WorkflowStaticDataService>();
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
	const ownershipService = mock<OwnershipService>();
	const dataTableService = mock<DataTableService>();
	const processedDataRepository = mock<ProcessedDataRepository>();
	const instanceAiConfig = { evalInstance: true } as InstanceAiConfig;
	const moduleRegistry = mock<ModuleRegistry>();
	const credentialsService = mock<CredentialsService>();
	const simGym = mock<EvalSimGym>();
	const dynamicNodeParametersService = mock<DynamicNodeParametersService>();

	// Captured configureAdditionalData closure so tests can re-invoke it on a
	// stub additionalData without booting the real runner.
	let lastConfigureAdditionalData:
		| ((ad: { credentialsHelper?: unknown; evalLlmMockHandler?: unknown }) => unknown)
		| undefined;

	type StubAdditionalData = {
		credentialsHelper: unknown;
		evalLlmMockHandler?: (req: unknown, node: unknown) => Promise<unknown>;
	};

	function makeMockedAdditionalData(): StubAdditionalData {
		return {
			credentialsHelper: { resolve: vi.fn() },
			evalLlmMockHandler: undefined,
		};
	}

	beforeEach(async () => {
		vi.clearAllMocks();
		lastConfigureAdditionalData = undefined;

		service = new EvalExecutionService(
			workflowFinderService,
			nodeTypes,
			logger,
			postHogClient,
			workflowRunner,
			activeExecutions,
			binaryDataService,
			workflowStaticDataService,
			loadNodesAndCredentials,
			ownershipService,
			dataTableService,
			processedDataRepository,
			instanceAiConfig,
			moduleRegistry,
			credentialsService,
			simGym,
			dynamicNodeParametersService,
		);

		// Root vi config sets `restoreMocks: true`, which strips implementations
		// between tests — re-set every impl we depend on here.
		identifyNodesForHintsMock.mockReturnValue([]);
		identifyNodesForPinDataMock.mockReturnValue([]);
		identifyNodesForRunMockMock.mockReturnValue([]);
		createNodeRunMockHandlerMock.mockReturnValue(vi.fn());
		partitionAiRootsMock.mockReturnValue({ unpinNodes: [], pinNodes: [], autoPinned: [] });
		generateMockHintsMock.mockResolvedValue(makeEmptyHints());
		generatePinDataMock.mockResolvedValue({});
		createLlmMockHandlerMock.mockReturnValue(vi.fn());
		mockGetStartNode.mockReturnValue(makeStartNode());
		mockWorkflowConstructed.mockReset();
		mockWireServerStart.mockResolvedValue('http://127.0.0.1:54321');
		mockWireServerStop.mockResolvedValue(undefined);
		// Default: kill-switch enabled. Tests that need it off flip this.
		postHogClient.getFeatureFlags.mockResolvedValue({});

		const proxyModule = (await import('@n8n/backend-network/proxy')) as unknown as {
			ensureHostsBypassProxy: Mock;
		};
		proxyModule.ensureHostsBypassProxy.mockImplementation(() => mockRestoreNoProxy);

		// Mirror runMainProcess: capture + invoke the closure on a stub additionalData.
		workflowRunner.run.mockImplementation(async (data) => {
			const ad = makeMockedAdditionalData();
			lastConfigureAdditionalData = data.configureAdditionalData;
			if (data.configureAdditionalData) {
				await data.configureAdditionalData(ad as never);
			}
			return DB_EXECUTION_ID;
		});
		activeExecutions.getPostExecutePromise.mockResolvedValue(makeIRun());

		// NodeTypesProxy.getByNameAndVersion returns a minimal node type with no webhook
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { properties: [], group: [] } as unknown as INodeTypeDescription,
		} as never);
	});

	// ── errorResult (workflow not found) ─────────────────────────────

	describe('when workflow is not found', () => {
		it('returns error result with descriptive message', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(null);

			const result = await service.executeWithLlmMock('wf-missing', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('wf-missing')]),
			);
		});

		it('returns empty nodeResults', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(null);

			const result = await service.executeWithLlmMock('wf-missing', makeUser());

			expect(result.nodeResults).toEqual({});
		});

		it('returns empty hints with defaults', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(null);

			const result = await service.executeWithLlmMock('wf-missing', makeUser());

			expect(result.hints.globalContext).toBe('');
			expect(result.hints.triggerContent).toEqual({});
			expect(result.hints.nodeHints).toEqual({});
		});
	});

	// ── executeWithLlmMock orchestration ─────────────────────────────

	describe('orchestration', () => {
		beforeEach(() => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
		});

		it('calls generateMockHints with workflow and node names', async () => {
			const hintNodes = [makeStartNode()];
			identifyNodesForHintsMock.mockReturnValue(hintNodes);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(generateMockHintsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ id: 'wf-1' }),
					nodeNames: ['Webhook'],
				}),
			);
		});

		it('lists only trigger nodes as start points, not action nodes with a webhook method', async () => {
			const schedule = {
				id: 'n1',
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			} as INode;
			const slack = { ...schedule, id: 'n2', name: 'Slack', type: 'n8n-nodes-base.slack' } as INode;
			nodeTypes.getByNameAndVersion.mockImplementation(
				(type) =>
					(type === 'n8n-nodes-base.slack'
						? { description: { properties: [], group: ['output'] }, webhook: vi.fn() }
						: {
								description: { properties: [], group: ['trigger', 'schedule'] },
								trigger: vi.fn(),
							}) as never,
			);
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [schedule, slack] }) as never,
			);
			identifyNodesForHintsMock.mockReturnValue([slack]);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(generateMockHintsMock).toHaveBeenCalledWith(
				expect.objectContaining({ triggerNodeNames: ['Schedule Trigger'] }),
			);
		});

		it('forwards scenarioHints to generateMockHints', async () => {
			identifyNodesForHintsMock.mockReturnValue([]);

			await service.executeWithLlmMock('wf-1', makeUser(), {
				scenarioHints: 'error scenario',
			});

			expect(generateMockHintsMock).toHaveBeenCalledWith(
				expect.objectContaining({ scenarioHints: 'error scenario' }),
			);
		});

		it('calls createLlmMockHandler with hints from Phase 1', async () => {
			const hints = makeEmptyHints();
			hints.globalContext = 'shared context';
			hints.nodeHints = { 'HTTP Request': 'return list of users' };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(createLlmMockHandlerMock).toHaveBeenCalledWith(
				expect.objectContaining({
					globalContext: 'shared context',
					nodeHints: { 'HTTP Request': 'return list of users' },
				}),
			);
		});

		it('excludes guaranteed-pin placeholders from the pinnedOutputs summary', async () => {
			const hints = makeEmptyHints();
			hints.bypassPinData = {
				Agent: [{ json: { output: 'real pinned data' } }],
				// Guarantee-loop placeholder — an execution guard, not scenario data.
				'Sub Agent': [{ json: {} }],
			};
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const options = createLlmMockHandlerMock.mock.calls[0][0] as { pinnedOutputs?: string };
			expect(options.pinnedOutputs).toContain('Agent');
			expect(options.pinnedOutputs).toContain('real pinned data');
			expect(options.pinnedOutputs).not.toContain('Sub Agent');
		});

		it('omits pinnedOutputs entirely when every pin is a placeholder', async () => {
			const hints = makeEmptyHints();
			hints.bypassPinData = { 'Sub Agent': [{ json: {} }] };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const options = createLlmMockHandlerMock.mock.calls[0][0] as { pinnedOutputs?: string };
			expect(options.pinnedOutputs).toBeUndefined();
		});

		it('returns the DB-assigned executionId from workflowRunner.run', async () => {
			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.executionId).toBe(DB_EXECUTION_ID);
		});

		it('pins the trigger to zero items when the scenario says it emits nothing', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {};
			hints.triggerEmitsNoItems = true;
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
				pinData?: Record<string, unknown[]>;
			};
			expect(runArg.pinData?.Webhook).toEqual([]);
		});

		describe('trigger content', () => {
			function triggerCapableStart() {
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: { properties: [], group: ['trigger'] } as unknown as INodeTypeDescription,
					webhook: vi.fn(),
				} as never);
			}

			it('returns a framework error and does not run when Phase 1 leaves a trigger start node without content', async () => {
				triggerCapableStart();
				const empty = makeEmptyHints();
				empty.triggerContent = {};
				empty.warnings = ['Phase 1 attempt 2/2: empty triggerContent'];
				generateMockHintsMock.mockResolvedValue(empty);

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.success).toBe(false);
				expect(result.errors[0]).toMatch(
					/^FRAMEWORK ISSUE: .*no trigger content for start node "Webhook" \(Phase 1 attempt 2\/2: empty triggerContent\)/,
				);
				expect(workflowRunner.run).not.toHaveBeenCalled();
			});

			it('keeps the zero-item pin when the scenario says the trigger emits nothing', async () => {
				triggerCapableStart();
				const hints = makeEmptyHints();
				hints.triggerContent = {};
				hints.triggerEmitsNoItems = true;
				generateMockHintsMock.mockResolvedValue(hints);

				await service.executeWithLlmMock('wf-1', makeUser());

				const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
					pinData?: Record<string, unknown[]>;
				};
				expect(runArg.pinData?.Webhook).toEqual([]);
			});

			it('pins one trigger item for each record when a polling start node gets several', async () => {
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: { properties: [], group: ['trigger'], polling: true },
					poll: vi.fn(),
				} as never);
				const hints = makeEmptyHints();
				hints.triggerContent = { Company: 'Acme' };
				hints.triggerItems = [{ Company: 'Acme' }, { Company: 'Globex' }];
				generateMockHintsMock.mockResolvedValue(hints);

				await service.executeWithLlmMock('wf-1', makeUser());

				const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
					pinData?: Record<string, unknown[]>;
				};
				expect(runArg.pinData?.Webhook).toEqual([
					{ json: { Company: 'Acme' } },
					{ json: { Company: 'Globex' } },
				]);
			});

			it('pins only the first trigger item when a start node that does not poll gets several', async () => {
				triggerCapableStart();
				const hints = makeEmptyHints();
				hints.triggerContent = { body: { email: 'ada@example.com' } };
				hints.triggerItems = [
					{ body: { email: 'ada@example.com' } },
					{ body: { email: 'grace@example.com' } },
				];
				generateMockHintsMock.mockResolvedValue(hints);

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
					pinData?: Record<string, unknown[]>;
				};
				expect(runArg.pinData?.Webhook).toEqual([{ json: { body: { email: 'ada@example.com' } } }]);
				expect(result.hints?.warnings).toContainEqual(
					expect.stringContaining('2 trigger items for start node "Webhook", which does not poll'),
				);
			});

			it('runs as usual when the trigger content is present', async () => {
				triggerCapableStart();

				await service.executeWithLlmMock('wf-1', makeUser());

				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			});

			it('pins one empty item for a Manual Trigger without trigger content', async () => {
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: { properties: [], group: ['trigger'] } as unknown as INodeTypeDescription,
					trigger: vi.fn(),
				} as never);
				const manualTrigger = {
					id: 'node-1',
					name: 'Run',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				} as INode;
				mockGetStartNode.mockReturnValue(manualTrigger);
				workflowFinderService.findWorkflowForUser.mockResolvedValue(
					makeWorkflowEntity({ nodes: [manualTrigger] }) as never,
				);
				const hints = makeEmptyHints();
				hints.triggerContent = {};
				generateMockHintsMock.mockResolvedValue(hints);

				await service.executeWithLlmMock('wf-1', makeUser());

				expect(generateMockHintsMock).toHaveBeenCalledWith(
					expect.objectContaining({ defaultStartNodeName: 'Run' }),
				);
				const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
					pinData?: Record<string, unknown[]>;
				};
				expect(runArg.pinData?.Run).toEqual([{ json: {} }]);
			});
		});

		describe('engine readiness', () => {
			// The patcher leaves an invalid id-mode locator alone, so the readiness check rejects it.
			const idLocatorNode = (): INode =>
				({
					id: 'node-2',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [200, 0],
					parameters: { project: { __rl: true, mode: 'id', value: 'IT' } },
				}) as INode;
			const startToLocator: IConnections = {
				Webhook: { main: [[{ node: 'HTTP Request', type: NodeConnectionTypes.Main, index: 0 }]] },
			};

			function mockIdLocatorNodeType() {
				nodeTypes.getByNameAndVersion.mockImplementation((nodeType) => {
					if (nodeType !== 'n8n-nodes-base.httpRequest') {
						return {
							description: { properties: [], group: [] } as unknown as INodeTypeDescription,
						} as never;
					}
					return {
						description: {
							group: [],
							properties: [
								{
									displayName: 'Project',
									name: 'project',
									type: 'resourceLocator',
									default: { mode: 'list', value: '' },
									required: true,
									modes: [
										{
											displayName: 'ID',
											name: 'id',
											type: 'string',
											validation: [
												{
													type: 'regex',
													properties: {
														regex: '^[0-9]+$',
														errorMessage: 'Not a valid Jira Project ID',
													},
												},
											],
										},
									],
								},
							],
						} as unknown as INodeTypeDescription,
					} as never;
				});
			}

			it('refuses to start when a node downstream of the start node still has a parameter issue', async () => {
				workflowFinderService.findWorkflowForUser.mockResolvedValue(
					makeWorkflowEntity({
						nodes: [makeStartNode(), idLocatorNode()],
						connections: startToLocator,
					}) as never,
				);
				mockIdLocatorNodeType();

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(workflowRunner.run).not.toHaveBeenCalled();
				expect(result.success).toBe(false);
				expect(result.errors[0]).toMatch(
					/^Execution failed: n8n refused to start the workflow: .*'HTTP Request' node has issues:\n- Not a valid Jira Project ID/,
				);
				expect(result.nodeResults['HTTP Request']?.configIssues).toBeDefined();
				expect(result.nodeResults.Webhook?.executionMode).not.toBe('pinned');
			});

			it('runs when the node with the parameter issue is not downstream of the start node', async () => {
				workflowFinderService.findWorkflowForUser.mockResolvedValue(
					makeWorkflowEntity({
						nodes: [makeStartNode(), idLocatorNode()],
						connections: {},
					}) as never,
				);
				mockIdLocatorNodeType();

				await service.executeWithLlmMock('wf-1', makeUser());

				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			});
		});

		it('routes through WorkflowRunner with evaluation mode + pin data + user', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = { body: { email: 'jane@example.com' } };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({
					executionMode: 'evaluation',
					userId: 'user-1',
					workflowData: expect.objectContaining({ id: 'wf-1' }),
					pinData: expect.objectContaining({
						Webhook: [{ json: { body: { email: 'jane@example.com' } } }],
					}),
					configureAdditionalData: expect.any(Function),
				}),
			);
		});

		it('runs with blank workflow staticData even when the entity carries some', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					staticData: { global: { lastLeadsRow: 4 } },
				} as never) as never,
			);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(workflowRunner.run).toHaveBeenCalledWith(
				expect.objectContaining({
					workflowData: expect.objectContaining({ id: 'wf-1', staticData: undefined }),
				}),
			);
		});

		it('blanks the persisted workflow staticData after the run', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					staticData: { global: { lastLeadsRow: 4 } },
				} as never) as never,
			);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(workflowStaticDataService.saveStaticDataById).toHaveBeenCalledWith('wf-1', {});
			// The blank must land after the run — it undoes what the execution's
			// lifecycle hooks persisted.
			expect(workflowRunner.run.mock.invocationCallOrder[0]).toBeLessThan(
				workflowStaticDataService.saveStaticDataById.mock.invocationCallOrder[0],
			);
		});

		it('blanks the persisted workflow staticData even when the execution fails', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			activeExecutions.getPostExecutePromise.mockRejectedValue(new Error('execution crashed'));

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(workflowStaticDataService.saveStaticDataById).toHaveBeenCalledWith('wf-1', {});
		});

		it('aborts the mock handler when the run ends, so a request loop left running stops', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			activeExecutions.getPostExecutePromise.mockRejectedValue(new Error('execution crashed'));

			await service.executeWithLlmMock('wf-1', makeUser());

			const options = createLlmMockHandlerMock.mock.calls[0][0] as { signal?: AbortSignal };
			expect(options.signal?.aborted).toBe(true);
		});

		it('clears the workflow deduplication state before and after each run', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);

			await service.executeWithLlmMock('wf-1', makeUser());
			await service.executeWithLlmMock('wf-1', makeUser());

			const clears = processedDataRepository.deleteForWorkflow.mock;
			expect(clears.calls).toEqual([['wf-1'], ['wf-1'], ['wf-1'], ['wf-1']]);
			// Keys that builder-verify runs recorded must be gone before the first scenario reads them.
			const runs = workflowRunner.run.mock.invocationCallOrder;
			expect(clears.invocationCallOrder[0]).toBeLessThan(runs[0]);
			expect(clears.invocationCallOrder[1]).toBeGreaterThan(runs[0]);
		});

		it('leaves the deduplication state alone on an instance that is not an eval instance', async () => {
			instanceAiConfig.evalInstance = false;
			try {
				workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
				await service.executeWithLlmMock('wf-1', makeUser());
				expect(processedDataRepository.deleteForWorkflow).not.toHaveBeenCalled();
			} finally {
				instanceAiConfig.evalInstance = true;
			}
		});

		it('preserves an intentional zero-item bypass pin instead of injecting a phantom item', async () => {
			const bypassNode = {
				id: 'node-3',
				name: 'Only New Jobs',
				type: 'n8n-nodes-base.postgres',
				typeVersion: 1,
				position: [400, 0],
				parameters: {},
			} as INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [makeStartNode(), bypassNode] }) as never,
			);
			identifyNodesForPinDataMock.mockReturnValue([bypassNode]);
			generatePinDataMock.mockResolvedValue({ 'Only New Jobs': [] });

			await service.executeWithLlmMock('wf-1', makeUser());

			const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
				pinData?: Record<string, unknown[]>;
			};
			expect(runArg.pinData?.['Only New Jobs']).toEqual([]);
		});

		it('returns a framework failure when bypass pin data generation fails', async () => {
			const bypassNode = {
				id: 'node-3',
				name: 'Read Orders',
				type: 'n8n-nodes-base.postgres',
				typeVersion: 1,
				position: [400, 0],
				parameters: {},
			} as INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [makeStartNode(), bypassNode] }) as never,
			);
			identifyNodesForPinDataMock.mockReturnValue([bypassNode]);
			generatePinDataMock.mockRejectedValue(new Error('pin generator down'));

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual([
				'FRAMEWORK ISSUE: Phase 1.5 pin data generation failed: pin generator down',
			]);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('awaits the run via ActiveExecutions.getPostExecutePromise', async () => {
			await service.executeWithLlmMock('wf-1', makeUser());

			expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledWith(DB_EXECUTION_ID);
		});

		// Stopping rejects the promise the service awaits, as ActiveExecutions does —
		// pinning that the budget is reported and not that rejection.
		it('stops the execution and reports it when the run outlives the caller budget', async () => {
			vi.useFakeTimers();
			try {
				let rejectRun: (error: Error) => void = () => {};
				activeExecutions.getPostExecutePromise.mockImplementation(
					async () =>
						await new Promise<never>((_resolve, reject) => {
							rejectRun = reject;
						}),
				);
				activeExecutions.stopExecution.mockImplementation((_id, cancellationError) => {
					rejectRun(cancellationError);
				});

				const pending = service.executeWithLlmMock('wf-1', makeUser(), { timeoutMs: 30_000 });
				await vi.advanceTimersByTimeAsync(30_001);
				const result = await pending;

				expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
					DB_EXECUTION_ID,
					expect.any(TimeoutExecutionCancelledError),
				);
				expect(result.success).toBe(false);
				expect(result.errors).toEqual([expect.stringContaining('30s eval budget')]);
			} finally {
				vi.useRealTimers();
			}
		});

		// Hint generation is an LLM call, so it has to come out of the caller's
		// budget — otherwise the request outlives the deadline it declared.
		it('charges setup time against the caller budget', async () => {
			vi.useFakeTimers();
			try {
				let rejectRun: (error: Error) => void = () => {};
				activeExecutions.getPostExecutePromise.mockImplementation(
					async () =>
						await new Promise<never>((_resolve, reject) => {
							rejectRun = reject;
						}),
				);
				activeExecutions.stopExecution.mockImplementation((_id, cancellationError) => {
					rejectRun(cancellationError);
				});
				// Setup burns 25s of the 30s budget. The clock moves without running
				// timers — advancing them here would re-enter the timer queue the test
				// drives below.
				generateMockHintsMock.mockImplementation(async () => {
					vi.setSystemTime(Date.now() + 25_000);
					return makeEmptyHints();
				});

				const pending = service.executeWithLlmMock('wf-1', makeUser(), { timeoutMs: 30_000 });
				// Only the 5s left after setup, not another full 30s.
				await vi.advanceTimersByTimeAsync(5_001);
				const result = await pending;

				expect(activeExecutions.stopExecution).toHaveBeenCalled();
				expect(result.errors).toEqual([expect.stringContaining('30s eval budget')]);
			} finally {
				vi.useRealTimers();
			}
		});

		it('keeps waiting indefinitely when the caller sends no budget', async () => {
			await service.executeWithLlmMock('wf-1', makeUser());

			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});

		it('wraps additionalData.credentialsHelper inside configureAdditionalData', async () => {
			await service.executeWithLlmMock('wf-1', makeUser());

			const ad = makeMockedAdditionalData();
			const originalHelper = ad.credentialsHelper;
			await lastConfigureAdditionalData!(ad as never);

			// The helper should be replaced (wrapped) — not the same reference.
			expect(ad.credentialsHelper).not.toBe(originalHelper);
			// And the eval LLM handler should be set.
			expect(ad.evalLlmMockHandler).toEqual(expect.any(Function));
		});

		it('answers for nodes the HTTP mock cannot reach at run time and records each run', async () => {
			const sendEmail = {
				id: 'node-2',
				name: 'Send Email',
				type: 'n8n-nodes-base.emailSend',
				typeVersion: 2.1,
				position: [0, 0],
				parameters: {},
			} as INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [makeStartNode(), sendEmail] }) as never,
			);
			identifyNodesForRunMockMock.mockReturnValue([sendEmail]);
			const nodeOutput = [[{ json: { accepted: ['ana@example.com'] }, pairedItem: { item: 0 } }]];
			createNodeRunMockHandlerMock.mockImplementation((options) => async (context) => {
				options.onRun?.(context.getNode(), { items: [] }, nodeOutput[0]);
				return nodeOutput;
			});
			let nodeMockOutputs: unknown[] = [];
			workflowRunner.run.mockImplementation(async (data) => {
				const ad: { evalNodeMockHandler?: (context: unknown) => Promise<unknown> } = {};
				await data.configureAdditionalData?.(ad as never);
				nodeMockOutputs = [
					await ad.evalNodeMockHandler?.({ getNode: () => sendEmail }),
					await ad.evalNodeMockHandler?.({ getNode: () => makeStartNode() }),
				];
				return DB_EXECUTION_ID;
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(nodeMockOutputs).toEqual([nodeOutput, undefined]);
			expect(createNodeRunMockHandlerMock).toHaveBeenCalledWith(
				expect.objectContaining({ nodeNames: new Set(['Send Email']) }),
			);
			expect(result.nodeResults['Send Email']).toMatchObject({
				executionMode: 'mocked',
				interceptedRequests: [
					expect.objectContaining({
						nodeType: 'n8n-nodes-base.emailSend',
						mockResponse: nodeOutput[0],
					}),
				],
			});
		});

		it('returns a partial-failure result when the run resolves with undefined', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(undefined);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.executionId).toBe(DB_EXECUTION_ID);
			expect(result.errors).toEqual([expect.stringContaining('no run data')]);
		});
	});

	// ── pinNodes / interception partition ────────────────────────────

	describe('interception partition', () => {
		beforeEach(() => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
		});

		it('calls partitionAiRoots with an empty explicit pin list when pinNodes is omitted', async () => {
			await service.executeWithLlmMock('wf-1', makeUser());

			expect(partitionAiRootsMock).toHaveBeenCalledWith(expect.anything(), []);
		});

		it('forwards explicit pinNodes from the request to partitionAiRoots', async () => {
			await service.executeWithLlmMock('wf-1', makeUser(), { pinNodes: ['Agent'] });

			expect(partitionAiRootsMock).toHaveBeenCalledWith(expect.objectContaining({ id: 'wf-1' }), [
				'Agent',
			]);
		});

		it('omits the exclusion set when the partition returns no unpinNodes', async () => {
			// Default mock returns empty unpinNodes → no AI roots intercepted.
			await service.executeWithLlmMock('wf-1', makeUser());

			expect(identifyNodesForPinDataMock).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				undefined,
			);
		});

		it("surfaces the partition's typo-guard error when an explicit pin name is invalid", async () => {
			partitionAiRootsMock.mockImplementation(() => {
				throw new UserError('Cannot pin — not found in workflow: "Ghost".');
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser(), {
				pinNodes: ['Ghost'],
			});

			expect(result.success).toBe(false);
			expect(result.errors).toEqual([expect.stringContaining('not found in workflow')]);
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(mockWireServerStart).not.toHaveBeenCalled();
		});

		// PostHog kill-switch: when partitionAiRoots wants to intercept any
		// roots, the flag is consulted. Flag OFF silently degrades to the
		// pinned baseline so the eval still produces a result — no error,
		// just the today-baseline behaviour. This is the right default once
		// interception is the default-on path.
		describe('PostHog kill-switch (flag off)', () => {
			beforeEach(() => {
				partitionAiRootsMock.mockReturnValue({
					unpinNodes: ['Agent'],
					pinNodes: [],
					autoPinned: [],
				});
				postHogClient.getFeatureFlags.mockResolvedValue({
					'085_eval_vendor_sdk_interception': false,
				});
			});

			it('silently degrades to the pinned baseline (no wire server, no error)', async () => {
				const result = await service.executeWithLlmMock('wf-1', makeUser());

				// No refusal — the eval still completes through the pinned path.
				expect(result.errors).toEqual([]);
				expect(mockWireServerStart).not.toHaveBeenCalled();
				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			});

			it('does not consult PostHog when the partition has nothing to intercept', async () => {
				partitionAiRootsMock.mockReturnValue({
					unpinNodes: [],
					pinNodes: [],
					autoPinned: [],
				});

				await service.executeWithLlmMock('wf-1', makeUser());

				expect(postHogClient.getFeatureFlags).not.toHaveBeenCalled();
			});

			it('also degrades silently when PostHog itself rejects (fail-closed)', async () => {
				postHogClient.getFeatureFlags.mockRejectedValue(new Error('PostHog down'));

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.errors).toEqual([]);
				expect(mockWireServerStart).not.toHaveBeenCalled();
			});
		});

		// Flag ON (or unset — fail-open default): the partition's unpinNodes
		// drive the rewrite path and boot the wire server.
		describe('PostHog kill-switch (flag on)', () => {
			beforeEach(() => {
				partitionAiRootsMock.mockReturnValue({
					unpinNodes: ['Agent'],
					pinNodes: [],
					autoPinned: [],
				});
			});

			it('forwards the exclusion set to identifyNodesForPinData when interception is enabled', async () => {
				await service.executeWithLlmMock('wf-1', makeUser());

				expect(identifyNodesForPinDataMock).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'wf-1' }),
					new Set(['Agent']),
				);
			});

			it('boots and tears down the wire server around the workflow run', async () => {
				await service.executeWithLlmMock('wf-1', makeUser());

				expect(mockWireServerStart).toHaveBeenCalledTimes(1);
				expect(workflowRunner.run).toHaveBeenCalledTimes(1);
				expect(mockWireServerStop).toHaveBeenCalledTimes(1);
				expect(mockRestoreNoProxy).toHaveBeenCalledTimes(1);
			});

			it('tears down the wire server even if the workflow run throws', async () => {
				workflowRunner.run.mockRejectedValue(new Error('explode'));

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.success).toBe(false);
				expect(mockWireServerStop).toHaveBeenCalledTimes(1);
				expect(mockRestoreNoProxy).toHaveBeenCalledTimes(1);
			});

			it('does not boot the wire server when the partition has no unpinNodes', async () => {
				partitionAiRootsMock.mockReturnValue({
					unpinNodes: [],
					pinNodes: [],
					autoPinned: [],
				});

				await service.executeWithLlmMock('wf-1', makeUser());

				expect(mockWireServerStart).not.toHaveBeenCalled();
				expect(mockWireServerStop).not.toHaveBeenCalled();
			});

			it('tears down the wire server when NO_PROXY patching throws after boot', async () => {
				const proxyModule = (await import('@n8n/backend-network/proxy')) as unknown as {
					ensureHostsBypassProxy: Mock;
				};
				proxyModule.ensureHostsBypassProxy.mockImplementationOnce(() => {
					throw new Error('env mutation blocked');
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.success).toBe(false);
				expect(result.errors).toEqual([expect.stringContaining('env mutation blocked')]);
				expect(mockWireServerStart).toHaveBeenCalledTimes(1);
				expect(mockWireServerStop).toHaveBeenCalledTimes(1);
			});

			it('records a wire-server turn against the AI root in nodeResults via onIntercept', async () => {
				// Simulate the wire server firing onIntercept mid-execution by
				// invoking the captured callback after run() returns but before
				// getPostExecutePromise resolves. This exercises
				// `recordWireServerTurn` end-to-end without booting a real
				// Express server.
				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					const opts = capturedWireServerOptions.last as {
						onIntercept?: (turn: unknown) => void;
					};
					opts.onIntercept?.({
						rootName: 'Agent',
						url: 'https://api.openai.com/v1/chat/completions',
						method: 'POST',
						nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						requestBody: { model: 'gpt-4o', messages: [] },
						mockResponse: { content: 'hello from mock' },
					});
					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.nodeResults['Agent']).toBeDefined();
				expect(result.nodeResults['Agent'].executionMode).toBe('mocked');
				expect(result.nodeResults['Agent'].interceptedRequests).toEqual([
					{
						url: 'https://api.openai.com/v1/chat/completions',
						method: 'POST',
						nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						requestBody: { model: 'gpt-4o', messages: [] },
						mockResponse: { content: 'hello from mock' },
					},
				]);
			});

			it('preserves a pre-existing pinned executionMode when a wire-server turn fires for the same name', async () => {
				generateMockHintsMock.mockResolvedValue({
					...makeEmptyHints(),
					bypassPinData: {
						Agent: [{ json: { triggered: 'pre-pin' } }],
					},
				});

				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					const opts = capturedWireServerOptions.last as {
						onIntercept?: (turn: unknown) => void;
					};
					opts.onIntercept?.({
						rootName: 'Agent',
						url: 'https://api.openai.com/v1/chat/completions',
						method: 'POST',
						nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						requestBody: { model: 'gpt-4o', messages: [] },
						mockResponse: { content: 'reply' },
					});
					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				// 'pinned' from the bypass pass survives — preservation rule.
				expect(result.nodeResults['Agent'].executionMode).toBe('pinned');
				expect(result.nodeResults['Agent'].interceptedRequests).toHaveLength(1);
			});

			// Headline ledger-attribution rule for M3: a single eval run produces
			// two kinds of traffic — vendor-SDK model turns (attributed to the AI
			// root via the wire server's URL path) and tool HTTP traffic
			// (attributed to the tool node via the existing helpers.httpRequest
			// interceptor). The two must land in separate `nodeResults` entries;
			// tools whose HTTP traffic gets folded into the Agent's ledger would
			// mask real bugs.
			it('splits the ledger: model turns to the Agent root, tool HTTP to the tool node', async () => {
				const innerMockHandler = vi.fn().mockResolvedValue({
					body: { content: 'tool result' },
					headers: { 'content-type': 'application/json' },
					statusCode: 200,
				});
				createLlmMockHandlerMock.mockReturnValue(innerMockHandler);

				// Capture the configureAdditionalData closure so we can invoke
				// the evalLlmMockHandler it installs (tool-HTTP path).
				let capturedAd: StubAdditionalData | undefined;
				workflowRunner.run.mockImplementation(async (data) => {
					const ad = makeMockedAdditionalData();
					await data.configureAdditionalData?.(ad as never);
					capturedAd = ad;
					return DB_EXECUTION_ID;
				});

				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					const opts = capturedWireServerOptions.last as {
						onIntercept?: (turn: unknown) => void;
					};
					// Model turn — wire server's onIntercept fires with the root name.
					opts.onIntercept?.({
						rootName: 'Agent',
						url: 'https://api.openai.com/v1/chat/completions',
						method: 'POST',
						nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						requestBody: { model: 'gpt-4o', messages: [] },
						mockResponse: {
							tool_calls: [{ id: 'c1', function: { name: 'getOrder', arguments: '{}' } }],
						},
					});

					// Tool HTTP — invoked from `request-helper-functions.ts` with
					// the tool node's identity. We pulled it off the stub
					// additionalData via configureAdditionalData above.
					if (!capturedAd?.evalLlmMockHandler) {
						throw new Error(
							'configureAdditionalData did not install evalLlmMockHandler — ledger-split test invariant broken.',
						);
					}
					await capturedAd.evalLlmMockHandler(
						{ url: 'https://orders.example.com/v1/orders/42', method: 'GET' },
						{
							id: 'tool-node',
							name: 'Get Order Tool',
							type: 'n8n-nodes-base.httpRequestTool',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					);

					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				// Model turn attributed to Agent only.
				expect(result.nodeResults['Agent']).toBeDefined();
				expect(result.nodeResults['Agent'].interceptedRequests).toHaveLength(1);
				expect(result.nodeResults['Agent'].interceptedRequests[0].nodeType).toBe(
					'@n8n/n8n-nodes-langchain.lmChatOpenAi',
				);

				// Tool HTTP attributed to the tool node, NOT to the Agent.
				expect(result.nodeResults['Get Order Tool']).toBeDefined();
				expect(result.nodeResults['Get Order Tool'].interceptedRequests).toHaveLength(1);
				expect(result.nodeResults['Get Order Tool'].interceptedRequests[0].url).toBe(
					'https://orders.example.com/v1/orders/42',
				);
				expect(result.nodeResults['Get Order Tool'].interceptedRequests[0].nodeType).toBe(
					'n8n-nodes-base.httpRequestTool',
				);
				expect(result.nodeResults['Get Order Tool'].executionMode).toBe('mocked');

				// Cross-check: neither side's ledger contains the other side's URL.
				const agentUrls = result.nodeResults['Agent'].interceptedRequests.map((r) => r.url);
				const toolUrls = result.nodeResults['Get Order Tool'].interceptedRequests.map((r) => r.url);
				expect(agentUrls).not.toContain('https://orders.example.com/v1/orders/42');
				expect(toolUrls).not.toContain('https://api.openai.com/v1/chat/completions');
			});

			it('detaches the ledger entry from a node mutating the served response in place', async () => {
				// The reported failure: the OpenAI node's json_schema mode parses
				// `output[].content[].text` in place, so an aliased entry rewrote
				// history and the judge blamed the mock. Asserted at this call site,
				// not just on the helper, so a refactor can't bypass the snapshot.
				const served = { output: [{ content: [{ type: 'output_text', text: '{"a":1}' }] }] };
				const innerMockHandler = vi.fn().mockResolvedValue({
					body: served,
					headers: { 'content-type': 'application/json' },
					statusCode: 200,
				});
				createLlmMockHandlerMock.mockReturnValue(innerMockHandler);

				let capturedAd: StubAdditionalData | undefined;
				workflowRunner.run.mockImplementation(async (data) => {
					const ad = makeMockedAdditionalData();
					await data.configureAdditionalData?.(ad as never);
					capturedAd = ad;
					return DB_EXECUTION_ID;
				});

				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					const response = (await capturedAd?.evalLlmMockHandler?.(
						{ url: 'https://api.openai.com/v1/responses', method: 'POST' },
						{
							id: 'node-2',
							name: 'HTTP Request',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					)) as { body: typeof served } | undefined;
					// Node code mutates the body it was handed.
					response!.body.output[0].content[0].text = { a: 1 } as never;
					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				const recorded = result.nodeResults['HTTP Request'].interceptedRequests[0]
					.mockResponse as typeof served;
				expect(recorded.output[0].content[0].text).toBe('{"a":1}');
			});

			it('records "(no URL)" when broken node routing emits a request without a URL', async () => {
				const innerMockHandler = vi.fn().mockResolvedValue({
					body: { error: { message: 'no URL' } },
					headers: { 'content-type': 'application/json' },
					statusCode: 400,
				});
				createLlmMockHandlerMock.mockReturnValue(innerMockHandler);

				let capturedAd: StubAdditionalData | undefined;
				workflowRunner.run.mockImplementation(async (data) => {
					const ad = makeMockedAdditionalData();
					await data.configureAdditionalData?.(ad as never);
					capturedAd = ad;
					return DB_EXECUTION_ID;
				});

				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					// A declarative node whose resource/operation doesn't exist emits a
					// request with no URL (observed: openAi audio/transcribe).
					await capturedAd?.evalLlmMockHandler?.(
						{ method: 'GET' },
						{
							id: 'broken-node',
							name: 'Transcribe Audio',
							type: '@n8n/n8n-nodes-langchain.openAi',
							typeVersion: 1.1,
							position: [0, 0],
							parameters: {},
						},
					);
					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				expect(result.nodeResults['Transcribe Audio'].interceptedRequests).toEqual([
					expect.objectContaining({ url: '(no URL)', method: 'GET' }),
				]);
			});

			it('upgrades a pre-marked "real" entry to "mocked" when a wire-server turn fires', async () => {
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						group: [],
						properties: [
							{
								name: 'requiredField',
								type: 'string',
								required: true,
								default: '',
								displayName: 'Required Field',
							},
						],
					} as unknown as INodeTypeDescription,
				} as never);

				activeExecutions.getPostExecutePromise.mockImplementation(async () => {
					const opts = capturedWireServerOptions.last as {
						onIntercept?: (turn: unknown) => void;
					};
					opts.onIntercept?.({
						rootName: 'HTTP Request',
						url: 'https://api.openai.com/v1/chat/completions',
						method: 'POST',
						nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						requestBody: { model: 'gpt-4o', messages: [] },
						mockResponse: { content: 'reply' },
					});
					return makeIRun();
				});

				const result = await service.executeWithLlmMock('wf-1', makeUser());

				// 'real' (from config-issue pre-marking) gets upgraded to 'mocked'.
				expect(result.nodeResults['HTTP Request']).toBeDefined();
				expect(result.nodeResults['HTTP Request'].executionMode).toBe('mocked');
			});
		});
	});

	// ── Parameter issue patching ─────────────────────────────────────

	describe('parameter issue patching', () => {
		it.each([
			{
				mappingMode: 'defineBelow',
				value: {
					row_number: '={{ $json.row_number }}',
					PRD: '={{ $json.output.prd }}',
					'Test Cases': '={{ $json.output.test_cases }}',
				},
			},
			{ mappingMode: 'autoMapInputData', value: null },
		])(
			'keeps a Sheets update mapping ($mappingMode) when Phase 1 builds the workflow before the sheet picker is filled',
			async (mapper) => {
				const actual = await vi.importActual<typeof import('n8n-workflow')>('n8n-workflow');
				// What the real `Workflow` constructor does: rewrite each node's
				// parameters in place, without the ones hidden by displayOptions.
				mockWorkflowConstructed.mockImplementation(
					(options: { nodes: INode[]; nodeTypes: NodeTypesProxy }) => {
						for (const node of options.nodes) {
							const nodeType = options.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
							if (!nodeType) continue;
							node.parameters =
								actual.NodeHelpers.getNodeParameters(
									nodeType.description.properties,
									node.parameters,
									true,
									false,
									node,
									nodeType.description,
								) ?? {};
						}
					},
				);
				const sheetsType = {
					description: {
						group: [],
						properties: [
							{ displayName: 'Resource', name: 'resource', type: 'string', default: 'sheet' },
							{ displayName: 'Operation', name: 'operation', type: 'string', default: 'update' },
							{ displayName: 'Document', name: 'documentId', type: 'string', default: '' },
							{ displayName: 'Sheet', name: 'sheetName', type: 'string', default: '' },
							{
								displayName: 'Columns',
								name: 'columns',
								type: 'resourceMapper',
								default: { mappingMode: 'defineBelow', value: null },
								// Same rule as the node's `untilSheetSelected`.
								displayOptions: {
									show: { resource: ['sheet'], operation: ['update'] },
									hide: { sheetName: [''] },
								},
							},
						],
					} as unknown as INodeTypeDescription,
				};
				nodeTypes.getByNameAndVersion.mockImplementation(
					(type) =>
						(type === 'n8n-nodes-base.googleSheets'
							? sheetsType
							: {
									description: { properties: [], group: [] } as unknown as INodeTypeDescription,
								}) as never,
				);
				workflowFinderService.findWorkflowForUser.mockResolvedValue(
					makeWorkflowEntity({
						nodes: [
							makeStartNode(),
							{
								id: 'node-2',
								name: 'Write PRD to Row',
								type: 'n8n-nodes-base.googleSheets',
								typeVersion: 4.7,
								position: [200, 0],
								parameters: {
									resource: 'sheet',
									operation: 'update',
									documentId: { __rl: true, mode: 'list', value: '' },
									sheetName: { __rl: true, mode: 'list', value: '' },
									columns: { ...mapper, matchingColumns: ['row_number'], schema: [] },
								},
							} as INode,
						],
						connections: {
							Webhook: {
								main: [[{ node: 'Write PRD to Row', type: NodeConnectionTypes.Main, index: 0 }]],
							},
						},
					}) as never,
				);
				// The mock gets the entity by reference and Phase 2 changes it later: copy at call time.
				let hintedNodes: INode[] = [];
				generateMockHintsMock.mockImplementation(async (options) => {
					hintedNodes = structuredClone(options.workflow.nodes);
					return makeEmptyHints();
				});

				await service.executeWithLlmMock('wf-1', makeUser());

				const runArg = workflowRunner.run.mock.calls[0][0];
				const sheetsNode = runArg.workflowData.nodes.find(
					(node) => node.name === 'Write PRD to Row',
				);
				expect(sheetsNode?.parameters.columns).toMatchObject({
					mappingMode: mapper.mappingMode,
					matchingColumns: ['row_number'],
					...(mapper.value ? { value: mapper.value } : {}),
				});
				const hintedSheetsNode = hintedNodes.find((node) => node.name === 'Write PRD to Row');
				expect(hintedSheetsNode?.parameters.columns).toMatchObject({
					matchingColumns: ['row_number'],
				});
			},
		);

		it('keeps missing required parameters visible as failed config issues after synthesis', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			nodeTypes.getByNameAndVersion.mockImplementation((nodeType) => {
				if (nodeType !== 'n8n-nodes-base.httpRequest') {
					return {
						description: { properties: [], group: [] } as unknown as INodeTypeDescription,
					} as never;
				}

				return {
					description: {
						group: [],
						properties: [
							{
								name: 'requiredField',
								type: 'string',
								required: true,
								default: '',
								displayName: 'Required Field',
							},
						],
					} as unknown as INodeTypeDescription,
				} as never;
			});
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: { ok: true } }]] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());
			const runArg = workflowRunner.run.mock.calls[0][0];
			const httpNode = runArg.workflowData.nodes.find((node) => node.name === 'HTTP Request');

			expect(httpNode?.parameters).toMatchObject({
				requiredField: '__evalMockValue',
			});
			expect(result.nodeResults['HTTP Request'].configIssues).toBeDefined();
			expect(result.success).toBe(false);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('HTTP Request')]),
			);
		});

		it('synthesizes numeric values for id-shaped placeholders', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						{
							id: 'node-2',
							name: 'Graph Node',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 1,
							position: [200, 0],
							parameters: {
								node: placeholderValue('Facebook Page ID'),
								account: placeholderValue('Instagram Business Account ID'),
								note: placeholderValue('Video caption'),
							},
						} as INode,
					],
				}) as never,
			);

			await service.executeWithLlmMock('wf-1', makeUser());
			const runArg = workflowRunner.run.mock.calls[0][0];
			const graphNode = runArg.workflowData.nodes.find((node) => node.name === 'Graph Node');

			expect(graphNode?.parameters).toMatchObject({
				node: '100000000',
				account: '100000000',
				note: '__evalMockValue',
			});
		});

		it('fills empty required fields of run-mocked nodes but records no config issue, like pinned nodes', async () => {
			const sendEmail = {
				id: 'node-2',
				name: 'Send Email',
				type: 'n8n-nodes-base.emailSend',
				typeVersion: 2.1,
				position: [200, 0],
				parameters: { fromEmail: placeholderValue('Sender address'), toEmail: '' },
			} as INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [makeStartNode(), sendEmail] }) as never,
			);
			nodeTypes.getByNameAndVersion.mockImplementation(
				(nodeType) =>
					({
						description: {
							group: [],
							properties:
								nodeType === 'n8n-nodes-base.emailSend'
									? ['fromEmail', 'toEmail'].map((name) => ({
											name,
											type: 'string',
											required: true,
											default: '',
											displayName: name,
										}))
									: [],
						} as unknown as INodeTypeDescription,
					}) as never,
			);
			identifyNodesForRunMockMock.mockReturnValue([sendEmail]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());
			const runArg = workflowRunner.run.mock.calls[0][0];
			const sendNode = runArg.workflowData.nodes.find((node) => node.name === 'Send Email');

			// The engine refuses to run a node with an empty required field, mocked or not.
			expect(sendNode?.parameters.toEmail).not.toBe('');
			expect(result.nodeResults['Send Email']?.configIssues).toBeUndefined();
		});

		it('synthesizes validator-shaped values for selected resource placeholders', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						{
							id: 'node-2',
							name: 'Resource Node',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 1,
							position: [200, 0],
							parameters: {
								calendarId: placeholderValue('Select a calendar'),
								documentId: placeholderValue('Select spreadsheet'),
								folderId: placeholderValue('Select folder'),
								sheetName: placeholderValue('Select sheet'),
								fileId: placeholderValue('Select file'),
								driveId: placeholderValue('Select drive'),
							},
						} as INode,
					],
				}) as never,
			);

			await service.executeWithLlmMock('wf-1', makeUser());
			const runArg = workflowRunner.run.mock.calls[0][0];
			const resourceNode = runArg.workflowData.nodes.find((node) => node.name === 'Resource Node');

			expect(resourceNode?.parameters).toMatchObject({
				calendarId: 'eval-calendar-id',
				documentId: 'eval-spreadsheet-id',
				folderId: 'eval-folder-id',
				sheetName: '0',
				fileId: 'eval-file-id',
				driveId: 'eval-drive-id',
			});
		});

		const missingFolderIssue = { folderId: ['Parameter "folderId" is required.'] };

		it.each([
			// The hint asks for the Drive resource itself.
			['Google Drive folder for generated PRDs', 'eval-folder-id', undefined],
			['Google Drive folder for PRD documents', 'eval-folder-id', undefined],
			['Google Drive file for the report template', 'eval-file-id', undefined],
			// Rules that already matched keep priority.
			['Google Drive folder ID for PRD documents', '100000000', undefined],
			['Select Google Drive folder', 'eval-folder-id', undefined],
			['Google Drive folder for selected documents', 'eval-spreadsheet-id', undefined],
			// The hint asks for a property, or does not say which kind of folder.
			['Google Drive folder name', '__evalMockValue', missingFolderIssue],
			['Name of the Google Drive folder', '__evalMockValue', missingFolderIssue],
			['Google Drive file path', '__evalMockValue', missingFolderIssue],
			['Google Drive file type', '__evalMockValue', missingFolderIssue],
			['Google Drive file content', '__evalMockValue', missingFolderIssue],
			['Folder for invoices', '__evalMockValue', missingFolderIssue],
		])('resolves the placeholder "%s" to %s', async (hint, expectedValue, expectedIssues) => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						{
							id: 'node-2',
							name: 'Create Doc',
							type: 'n8n-nodes-base.googleDocs',
							typeVersion: 2,
							position: [200, 0],
							parameters: { folderId: placeholderValue(hint) },
						} as INode,
					],
				}) as never,
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());
			const runArg = workflowRunner.run.mock.calls[0][0];
			const docNode = runArg.workflowData.nodes.find((node) => node.name === 'Create Doc');

			expect(docNode?.parameters.folderId).toBe(expectedValue);
			expect(result.nodeResults['Create Doc']?.configIssues).toEqual(expectedIssues);
		});
	});

	// ── buildResult behavior ─────────────────────────────────────────

	describe('buildResult (via execution)', () => {
		beforeEach(() => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
		});

		it('returns success=true when no errors in run data', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: { id: 1 } }]] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(true);
			expect(result.errors).toEqual([]);
		});

		it('captures node errors from run data', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: {} }]] },
										error: { message: 'Connection refused' } as Error,
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('Connection refused')]),
			);
		});

		it('captures workflow-level execution error', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {},
							error: { message: 'Workflow timed out' } as Error,
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('Workflow timed out')]),
			);
		});

		it('sets executionMode to "real" for logic nodes in run data', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'Set Node': [
									{
										startTime: 2000,
										executionTime: 50,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: { key: 'value' } }]] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.nodeResults['Set Node']).toBeDefined();
			expect(result.nodeResults['Set Node'].executionMode).toBe('real');
		});

		it('captures startTime from run data', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										startTime: 1710000000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: { ok: true } }]] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.nodeResults['HTTP Request'].startTime).toBe(1710000000);
		});

		it('truncates per-branch items to MAX_OUTPUT_ITEMS_PER_BRANCH and reports full outputCount', async () => {
			const items = Array.from({ length: 15 }, (_, i) => ({ json: { idx: i } }));
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: { main: [items] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			const entry = result.nodeResults['HTTP Request'];
			expect(entry.outputs.main[0]).toHaveLength(10);
			expect(entry.outputCount).toBe(15);
			expect(entry.truncated).toBe(true);
			expect(entry.iterationCount).toBe(1);
		});

		it('preserves per-branch structure for Filter/IF/Switch nodes', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								Filter: [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: {
											main: [
												[{ json: { id: 1, kept: true } }, { json: { id: 2, kept: true } }],
												[{ json: { id: 3, dropped: true } }],
											],
										},
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			const entry = result.nodeResults['Filter'];
			expect(entry.outputs.main).toHaveLength(2);
			expect(entry.outputs.main[0]).toHaveLength(2);
			expect(entry.outputs.main[1]).toHaveLength(1);
			expect(entry.outputCount).toBe(3);
		});

		it('captures non-main connection outputs (AI sub-nodes)', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'OpenAI Chat Model': [
									{
										startTime: 1000,
										executionTime: 200,
										executionIndex: 0,
										source: [],
										data: {
											ai_languageModel: [[{ json: { response: 'hi' } }]],
										},
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			const entry = result.nodeResults['OpenAI Chat Model'];
			expect(entry.outputs.ai_languageModel).toBeDefined();
			expect(entry.outputs.ai_languageModel[0]).toHaveLength(1);
			expect(entry.outputs.main).toBeUndefined();
			expect(entry.outputCount).toBe(1);
		});

		it('records iterationCount and firstErrorIteration for nodes that ran multiple times', async () => {
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: {
							runData: {
								'Code (in loop)': [
									{
										startTime: 1000,
										executionTime: 50,
										executionIndex: 0,
										source: [],
										data: { main: [[{ json: { iter: 0 } }]] },
									},
									{
										startTime: 1100,
										executionTime: 50,
										executionIndex: 1,
										source: [],
										data: { main: [[{ json: { iter: 1 } }]] },
										error: { message: 'boom' } as unknown as Error,
									},
									{
										startTime: 1200,
										executionTime: 50,
										executionIndex: 2,
										source: [],
										data: { main: [[{ json: { iter: 2 } }]] },
									},
								],
							},
						},
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			const entry = result.nodeResults['Code (in loop)'];
			expect(entry.iterationCount).toBe(3);
			expect(entry.firstErrorIteration).toBe(1);
		});
	});

	// ── buildTriggerPinData (via execution) ──────────────────────────

	describe('buildTriggerPinData (via execution)', () => {
		beforeEach(() => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
		});

		it('marks the trigger node as pinned when triggerContent is present', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = { body: { email: 'test@example.com' } };
			generateMockHintsMock.mockResolvedValue(hints);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.nodeResults['Webhook']).toBeDefined();
			expect(result.nodeResults['Webhook'].executionMode).toBe('pinned');
		});

		it('mirrors an LLM-embedded binary map as real item.binary while keeping json intact', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: { subject: 'invoice' },
				binary: { image: { mimeType: 'image/png', fileName: 'chart.png', data: 'bm90LWEtcG5n' } },
			};
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			// json stays untouched so $json.binary.* references keep resolving
			expect(item?.json).toEqual(hints.triggerContent);
			expect(item?.binary?.image).toMatchObject({
				mimeType: 'image/png',
				fileName: 'chart.png',
			});
			// Real synthesized bytes back the item-level binary, not the LLM's fake base64
			expect(item?.binary?.image.data).not.toBe('bm90LWEtcG5n');
			expect(Buffer.from(item?.binary?.image.data ?? '', 'base64').length).toBeGreaterThan(0);
		});

		it('does not treat name-only object maps under a binary json key as file metadata', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: {},
				binary: { probe: { name: 'Temp Sensor', value: 23 } },
			};
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			expect(item?.json).toEqual(hints.triggerContent);
			expect(item?.binary).toBeUndefined();
		});

		it('prefers richer embedded metadata when the consumer requirement is the generic fallback', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: {},
				binary: { Document: { mimeType: 'application/pdf', fileName: 'contract.pdf' } },
			};
			generateMockHintsMock.mockResolvedValue(hints);
			detectBinaryDependenciesMock.mockReturnValueOnce({
				propertyName: 'Document',
				contentType: 'application/octet-stream',
				filename: 'input.bin',
			});

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			expect(item?.binary?.Document).toMatchObject({
				mimeType: 'application/pdf',
				fileName: 'contract.pdf',
			});
		});

		it('keeps a non-binary-shaped "binary" json field untouched', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = { binary: true, body: { mode: 'fast' } };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			expect(item?.json).toEqual({ binary: true, body: { mode: 'fast' } });
			expect(item?.binary).toBeUndefined();
		});

		it('lets a consumer-derived binary requirement override an embedded entry with the same key', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: {},
				binary: { upload: { mimeType: 'image/png', fileName: 'wrong.png' } },
			};
			generateMockHintsMock.mockResolvedValue(hints);
			detectBinaryDependenciesMock.mockReturnValueOnce({
				propertyName: 'upload',
				contentType: 'application/pdf',
				filename: 'input.pdf',
			});

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			expect(item?.binary?.upload).toMatchObject({
				mimeType: 'application/pdf',
				fileName: 'input.pdf',
			});
		});

		it('writes the embedded text into a synthesized PDF', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: {},
				binary: {
					attachment_0: {
						mimeType: 'application/pdf',
						fileName: 'invoice.pdf',
						text: 'Invoice Number: INV-2026-0042',
					},
				},
			};
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			const pdf = Buffer.from(item?.binary?.attachment_0.data ?? '', 'base64');
			expect(pdf.toString('latin1')).toContain('(Invoice Number: INV-2026-0042) Tj');
		});

		it('does not add the requirement key when the embedded map names other files', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {
				body: {},
				binary: { CV_0: { mimeType: 'application/pdf', fileName: 'cv.pdf' } },
			};
			generateMockHintsMock.mockResolvedValue(hints);
			detectBinaryDependenciesMock.mockReturnValueOnce({
				propertyName: 'data',
				contentType: 'application/octet-stream',
				filename: 'input.bin',
			});

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			const item = runData.pinData?.['Webhook']?.[0];
			expect(Object.keys(item?.binary ?? {})).toEqual(['CV_0']);
		});

		it('pins Form Trigger content in the Form Trigger shape when it comes back webhook-shaped', async () => {
			const formTrigger = {
				id: 'node-1',
				name: 'Feedback Form',
				type: 'n8n-nodes-base.formTrigger',
				typeVersion: 2.6,
				position: [0, 0],
				parameters: {
					formFields: { values: [{ fieldLabel: 'Email', fieldName: 'email', fieldType: 'email' }] },
				},
			} as INode;
			mockGetStartNode.mockReturnValue(formTrigger);
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [formTrigger] }) as never,
			);
			const hints = makeEmptyHints();
			hints.triggerContent = { headers: {}, query: {}, body: { email: 'test@example.com' } };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.pinData?.['Feedback Form']?.[0]?.json).toEqual({
				email: 'test@example.com',
				submittedAt: expect.any(String),
				formMode: 'production',
			});
		});

		it('keeps the body envelope of a Webhook trigger', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = { headers: {}, query: {}, body: { email: 'test@example.com' } };
			generateMockHintsMock.mockResolvedValue(hints);

			await service.executeWithLlmMock('wf-1', makeUser());

			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.pinData?.['Webhook']?.[0]?.json).toEqual(hints.triggerContent);
		});

		it('does not create pin data when triggerContent is empty', async () => {
			const hints = makeEmptyHints();
			hints.triggerContent = {};
			generateMockHintsMock.mockResolvedValue(hints);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			// When triggerContent is empty, the start node is NOT marked as pinned
			// (it may still appear in results from run data as 'real')
			const webhookResult = result.nodeResults['Webhook'];
			if (webhookResult) {
				expect(webhookResult.executionMode).not.toBe('pinned');
			}
		});
	});

	// ── No start node ────────────────────────────────────────────────

	describe('when no start node is found', () => {
		it('returns error result', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			mockGetStartNode.mockReturnValue(undefined);
			// Also ensure findWebhookNode returns nothing — nodeTypes must not match webhook
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [], group: [] } as unknown as INodeTypeDescription,
			} as never);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('No trigger or start node')]),
			);
		});
	});

	// ── Data Table preparation ───────────────────────────────────────

	describe('Data Table preparation (via execution)', () => {
		function dataTableNode(name: string, dataTableId: unknown, operation = 'get'): INode {
			return {
				id: name,
				name,
				type: 'n8n-nodes-base.dataTable',
				typeVersion: 1,
				position: [200, 0],
				parameters: { resource: 'row', operation, dataTableId },
			} as INode;
		}

		function table(id: string, name: string, projectId = 'proj-1') {
			return { id, name, projectId, columns: [{ name: 'title', type: 'string' }] };
		}

		beforeEach(() => {
			ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-1' } as never);
			generateDataTableRowsMock.mockResolvedValue({
				rowsByTable: {},
				warnings: [],
				timestampedTables: [],
			});
		});

		it('empties every table the workflow uses and inserts the generated rows', async () => {
			const read = dataTableNode('Get Sent Posts', { __rl: true, mode: 'id', value: 'dt-1' });
			const write = dataTableNode(
				'Mark Sent',
				{ __rl: true, mode: 'name', value: 'sent posts' },
				'insert',
			);
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({ nodes: [makeStartNode(), read, write] }) as never,
			);
			dataTableService.getManyAndCount.mockResolvedValue({
				data: [{ id: 'dt-2', name: 'Sent Posts' }],
				count: 1,
			} as never);
			dataTableService.findDataTablesByIds.mockResolvedValue([
				table('dt-1', 'Posts'),
				table('dt-2', 'Sent Posts'),
			] as never);
			generateDataTableRowsMock.mockResolvedValue({
				rowsByTable: { Posts: [{ title: 'Post A' }] },
				warnings: [],
				timestampedTables: [],
			});

			await service.executeWithLlmMock('wf-1', makeUser(), { scenarioHints: 'Post A was sent' });

			expect(dataTableService.getManyAndCount).toHaveBeenCalledWith({
				filter: { projectId: 'proj-1', name: 'sent posts' },
				take: 1,
			});
			expect(dataTableService.findDataTablesByIds).toHaveBeenCalledWith(['dt-1', 'dt-2']);
			expect(generateDataTableRowsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					scenarioHints: 'Post A was sent',
					tables: [
						{ name: 'Posts', columns: [{ name: 'title', type: 'string' }], nodes: [read] },
						{ name: 'Sent Posts', columns: [{ name: 'title', type: 'string' }], nodes: [write] },
					],
				}),
			);
			expect(dataTableService.clearRows).toHaveBeenCalledWith('dt-1', 'proj-1');
			expect(dataTableService.clearRows).toHaveBeenCalledWith('dt-2', 'proj-1');
			expect(dataTableService.insertRows).toHaveBeenCalledTimes(1);
			expect(dataTableService.insertRows).toHaveBeenCalledWith('dt-1', 'proj-1', [
				{ title: 'Post A' },
			]);
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		});

		it('leaves the rows of a table the caller seeded alone', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read Seeded', { __rl: true, mode: 'id', value: 'dt-seeded' }),
					],
				}) as never,
			);

			await service.executeWithLlmMock('wf-1', makeUser(), { seededDataTableIds: ['dt-seeded'] });

			expect(dataTableService.findDataTablesByIds).not.toHaveBeenCalled();
			expect(generateDataTableRowsMock).not.toHaveBeenCalled();
			expect(dataTableService.clearRows).not.toHaveBeenCalled();
		});

		it("does not touch a table outside the workflow's project", async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read', { __rl: true, mode: 'id', value: 'dt-9' }),
					],
				}) as never,
			);
			dataTableService.findDataTablesByIds.mockResolvedValue([
				table('dt-9', 'Elsewhere', 'proj-other'),
			] as never);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(generateDataTableRowsMock).not.toHaveBeenCalled();
			expect(dataTableService.clearRows).not.toHaveBeenCalled();
		});

		it('returns a framework failure when row generation fails', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read', { __rl: true, mode: 'id', value: 'dt-1' }),
					],
				}) as never,
			);
			dataTableService.findDataTablesByIds.mockResolvedValue([table('dt-1', 'Posts')] as never);
			generateDataTableRowsMock.mockRejectedValue(new Error('model down'));

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.success).toBe(false);
			expect(result.errors).toEqual(['FRAMEWORK ISSUE: Data Table preparation failed: model down']);
			expect(logger.error).toHaveBeenCalledWith(
				'[EvalMock] Data Table preparation failed: model down',
			);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('reports rows that need a createdAt or updatedAt time as a framework failure, before it touches a table', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read', { __rl: true, mode: 'id', value: 'dt-1' }),
					],
				}) as never,
			);
			dataTableService.findDataTablesByIds.mockResolvedValue([table('dt-1', 'Posts')] as never);
			generateDataTableRowsMock.mockResolvedValue({
				rowsByTable: { Posts: [{ title: 'Old post' }] },
				warnings: [],
				timestampedTables: ['Posts'],
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.errors).toEqual([
				'FRAMEWORK ISSUE: Data Table preparation failed: the scenario gives rows of "Posts" a createdAt or updatedAt time, and the eval cannot set those columns',
			]);
			expect(dataTableService.clearRows).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('passes dropped-column warnings on to the verification hints', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read', { __rl: true, mode: 'id', value: 'dt-1' }),
					],
				}) as never,
			);
			dataTableService.findDataTablesByIds.mockResolvedValue([table('dt-1', 'Posts')] as never);
			generateDataTableRowsMock.mockResolvedValue({
				rowsByTable: {},
				warnings: ['Data table rows for "Posts" named unknown columns, dropped: url'],
				timestampedTables: [],
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.hints?.warnings).toContain(
				'Data table rows for "Posts" named unknown columns, dropped: url',
			);
		});

		it('warns, and touches no table, when a node picks its table with an expression', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						dataTableNode('Read', { __rl: true, mode: 'id', value: '={{ $json.tableId }}' }),
					],
				}) as never,
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.hints?.warnings).toContain(
				'Data Table node "Read" picks its table with an expression, so the eval cannot prepare its rows; it reads whatever the table holds',
			);
			expect(dataTableService.findDataTablesByIds).not.toHaveBeenCalled();
			expect(dataTableService.clearRows).not.toHaveBeenCalled();
		});

		it('finishes filling the tables before it reports a pin data failure', async () => {
			const bypass = {
				id: 'pg',
				name: 'Read Orders',
				type: 'n8n-nodes-base.postgres',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			} as INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				makeWorkflowEntity({
					nodes: [
						makeStartNode(),
						bypass,
						dataTableNode('Read', { __rl: true, mode: 'id', value: 'dt-1' }),
					],
				}) as never,
			);
			identifyNodesForPinDataMock.mockReturnValue([bypass]);
			generatePinDataMock.mockRejectedValue(new Error('pin generator down'));
			dataTableService.findDataTablesByIds.mockResolvedValue([table('dt-1', 'Posts')] as never);
			generateDataTableRowsMock.mockImplementation(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
				return { rowsByTable: {}, warnings: [], timestampedTables: [] };
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.errors).toEqual([
				'FRAMEWORK ISSUE: Phase 1.5 pin data generation failed: pin generator down',
			]);
			expect(dataTableService.clearRows).toHaveBeenCalledWith('dt-1', 'proj-1');
		});

		it('skips the preparation for a workflow without Data Table nodes', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);

			await service.executeWithLlmMock('wf-1', makeUser());

			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
			expect(generateDataTableRowsMock).not.toHaveBeenCalled();
		});
	});

	// ── hints passthrough ────────────────────────────────────────────

	describe('hints in result', () => {
		it('includes Phase 1 hints in the execution result', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			const hints = makeEmptyHints();
			hints.globalContext = 'Users: jane@example.com, john@example.com';
			hints.nodeHints = { 'HTTP Request': 'Return user profiles' };
			hints.triggerContent = { body: { action: 'create' } };
			generateMockHintsMock.mockResolvedValue(hints);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.hints.globalContext).toBe('Users: jane@example.com, john@example.com');
			expect(result.hints.nodeHints).toEqual({ 'HTTP Request': 'Return user profiles' });
		});
	});

	// ── agents a workflow calls ──────────────────────────────────────

	describe('agents a workflow calls', () => {
		const callingNode = 'Ask Support';
		const agentConfig = {
			name: 'Support Bot',
			model: 'openai/gpt-5',
			credential: 'cred-1',
			instructions: 'Answer support questions.',
			memory: { enabled: true, storage: 'n8n' },
			vectorStores: [{ id: 'store-1' }],
			mcpServers: [{ name: 'linear', url: 'https://mcp.linear.app/mcp' }],
		} as unknown as AgentJsonConfig;
		const toolNode: INode = {
			id: 'tool-1',
			name: 'slack',
			type: 'n8n-nodes-base.slack',
			typeVersion: 2,
			position: [0, 0],
			parameters: {},
		};

		type AgentCallData = StubAdditionalData & {
			executeAgent: (...args: unknown[]) => Promise<unknown>;
		};

		let runData: AgentCallData | undefined;

		/** Makes the run call an agent through the swapped `executeAgent`, once per entry. */
		function callAgentsDuringRun(...calls: Array<[threadId: string, workflowContext: object]>) {
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as AgentCallData;
				runData = ad;
				await data.configureAdditionalData?.(ad as never);
				for (const [threadId, workflowContext] of calls) {
					await ad.executeAgent(
						{ agentId: 'agent-1' },
						'hi',
						'exec-1',
						threadId,
						ad,
						'evaluation',
						undefined,
						workflowContext,
						undefined,
					);
				}
				return DB_EXECUTION_ID;
			});
		}

		beforeEach(() => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			createLlmMockHandlerMock.mockReturnValue(
				vi.fn().mockResolvedValue({ body: { ok: true }, headers: {}, statusCode: 200 }),
			);
		});

		it('runs the called agent with fake I/O and records it under the calling node', async () => {
			let prepared: Awaited<ReturnType<PrepareWorkflowAgentForEval>> | undefined;
			const toolData = makeMockedAdditionalData();
			mockExecuteAgent.mockImplementation(async (...args: unknown[]) => {
				const prepareForEval = args[9] as PrepareWorkflowAgentForEval;
				prepared = await prepareForEval(agentConfig);
				prepared.instrumentation.configureToolAdditionalData?.(toolData as never, {
					toolName: 'slack',
					toolKind: 'node',
				});
				await toolData.evalLlmMockHandler?.(
					{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: { text: 'hi' } },
					toolNode,
				);
				vi.mocked(createMcpMockFetch).mock.calls[0][0].onToolCall({
					serverName: 'linear',
					toolName: 'list_issues',
					args: { query: 'refund' },
					result: { issues: [] },
				});
				vi.mocked(createWebSearchMock).mock.calls[0][0].onSearch(
					{ query: 'refund policy' },
					{ query: 'refund policy', results: [] },
				);
				return { response: 'done' };
			});
			callAgentsDuringRun(['thread-1', { callingNodeName: callingNode }]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(mockExecuteAgent).toHaveBeenCalledWith(
				{ agentId: 'agent-1' },
				'hi',
				'exec-1',
				'thread-1',
				expect.anything(),
				'evaluation',
				undefined,
				{ callingNodeName: callingNode },
				undefined,
				expect.any(Function),
			);
			expect(prepared?.config.mcpServers).toEqual(agentConfig.mcpServers);
			expect(prepared?.config.memory).toBeUndefined();
			expect(prepared?.config.vectorStores).toBeUndefined();
			const entry = result.nodeResults[callingNode];
			expect(entry.executionMode).toBe('mocked');
			expect(entry.interceptedRequests.map((request) => request.nodeType)).toEqual([
				'n8n-nodes-base.slack',
				'mcp:linear',
				'web-search:fallback',
			]);
			expect(result.nodeResults.slack).toBeUndefined();
			// The run's helper reports credentials the tools needed mocked.
			expect(toolData.credentialsHelper).toBe(runData?.credentialsHelper);
			// Memory goes off without a flag; a lost capability gets one.
			expect(result.hints.warnings).toEqual([expect.stringContaining('vectorStores')]);
		});

		it('reuses one set of fakes per node and flags memory when a call continues a session', async () => {
			mockExecuteAgent.mockImplementation(async (...args: unknown[]) => {
				await (args[9] as PrepareWorkflowAgentForEval)(agentConfig);
				return { response: 'done' };
			});
			const session = { callingNodeName: callingNode, hasCallerSessionId: true };
			callAgentsDuringRun(['session-1', session], ['session-1', session]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(createMcpMockFetch).toHaveBeenCalledTimes(1);
			expect(createWebSearchMock).toHaveBeenCalledTimes(1);
			expect(result.hints.warnings).toEqual([
				expect.stringContaining('vectorStores'),
				expect.stringContaining('memory'),
			]);
		});

		it('flags the chat integrations that the eval drops from a called agent', async () => {
			mockExecuteAgent.mockImplementation(async (...args: unknown[]) => {
				await (args[9] as PrepareWorkflowAgentForEval)(agentConfig, { hasChatIntegrations: true });
				return { response: 'done' };
			});
			callAgentsDuringRun(['thread-1', { callingNodeName: callingNode }]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(result.hints.warnings).toContainEqual(
				expect.stringContaining('turned off its chat integrations'),
			);
		});

		it("flags sub-agent features and mocks agents that the called agent's tools call", async () => {
			mockExecuteAgent.mockImplementation(async (...args: unknown[]) => {
				const { instrumentation } = await (args[9] as PrepareWorkflowAgentForEval)(agentConfig);
				const toolData = makeMockedAdditionalData() as AgentCallData;
				instrumentation.configureToolAdditionalData?.(toolData as never, {
					toolName: 'triage',
					toolKind: 'workflow',
				});
				const { callingNodeName } = args[7] as { callingNodeName: string };
				if (callingNodeName === callingNode) {
					instrumentation.transformDelegatedAgentConfig?.(agentConfig, { subAgentId: 'child-1' });
					await toolData.executeAgent(
						{ agentId: 'agent-2' },
						'hi',
						'exec-1',
						'thread-2',
						toolData,
						'evaluation',
						undefined,
						{ callingNodeName: 'Inner Message' },
						undefined,
					);
				} else {
					await toolData.evalLlmMockHandler?.(
						{ url: 'https://slack.com/api/chat.postMessage', method: 'POST' },
						toolNode,
					);
				}
				return { response: 'done' };
			});
			callAgentsDuringRun(['thread-1', { callingNodeName: callingNode }]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(
				result.nodeResults[callingNode].interceptedRequests.map((request) => request.nodeType),
			).toEqual(['n8n-nodes-base.slack']);
			expect(result.nodeResults['Inner Message']).toBeUndefined();
			expect(result.hints.warnings).toContainEqual(expect.stringContaining('sub-agent child-1'));
		});

		it("turns off a sub-agent's MCP servers that the calling agent's mock does not cover", async () => {
			let childConfig: AgentJsonConfig | undefined;
			mockExecuteAgent.mockImplementation(async (...args: unknown[]) => {
				const { instrumentation } = await (args[9] as PrepareWorkflowAgentForEval)(agentConfig);
				childConfig = instrumentation.transformDelegatedAgentConfig?.(
					{
						...agentConfig,
						memory: undefined,
						vectorStores: undefined,
						mcpServers: [
							{ name: 'linear', url: 'https://mcp.linear.app/mcp' },
							{ name: 'github', url: 'https://mcp.github.com/mcp' },
						],
					} as unknown as AgentJsonConfig,
					{ subAgentId: 'child-1' },
				);
				return { response: 'done' };
			});
			callAgentsDuringRun(['thread-1', { callingNodeName: callingNode }]);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect(childConfig?.mcpServers).toEqual([
				{ name: 'linear', url: 'https://mcp.linear.app/mcp' },
			]);
			expect(result.hints.warnings).toContainEqual(
				expect.stringMatching(/sub-agent child-1's MCP server "github"/),
			);
		});
	});

	// ── reserved node names ──────────────────────────────────────────

	describe('simulated-services runs', () => {
		type Sim = NonNullable<InstanceAiEvalExecutionRequest['sim']>;
		// A mock run with the `sim` option: the caller gives the trigger and what the gym issued.
		const simRequest = (
			sim: Partial<Sim> = {},
			overrides: Partial<InstanceAiEvalExecutionRequest> = {},
		) =>
			({
				startNodeName: 'Webhook',
				triggerItems: [{ body: { email: 'ada@example.com' } }],
				sim: {
					nodeParameters: { 'HTTP Request': { url: 'https://slack.com/api/chat.postMessage' } },
					credentials: [
						{ nodeName: 'HTTP Request', type: 'slackApi', data: { accessToken: 'xoxb-1' } },
					],
					simHosts: ['slack.com'],
					simTenant: 'ev-1',
					...sim,
				},
				...overrides,
			}) as InstanceAiEvalExecutionRequest;

		beforeEach(() => {
			simGym.tenant.mockResolvedValue({ run: vi.fn() });
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-1' } as never);
			credentialsService.createUnmanagedCredential.mockResolvedValue({ id: 'cred-1' } as never);
			credentialsService.delete.mockResolvedValue(true);
		});

		it('refuses to run when the AI Gym has no such tenant', async () => {
			simGym.tenant.mockRejectedValue(new Error('tenant ev-1 not found (404)'));

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.success).toBe(false);
			expect(result.errors[0]).toBe('FRAMEWORK ISSUE: tenant ev-1 not found (404)');
			expect(simGym.tenant).toHaveBeenCalledWith('ev-1');
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(credentialsService.createUnmanagedCredential).not.toHaveBeenCalled();
		});

		it('refuses a request that names nodes the workflow does not have', async () => {
			const result = await service.executeWithLlmMock(
				'wf-1',
				makeUser(),
				simRequest({ nodeParameters: { Ghost: {} } }),
			);

			expect(result.errors[0]).toContain('Ghost');
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(credentialsService.createUnmanagedCredential).not.toHaveBeenCalled();
		});

		it("records a polling trigger's first poll, as when its workflow is published", async () => {
			mockGetBase.mockResolvedValue({ credentialsHelper: { resolve: vi.fn() } });
			const poll = vi.fn(async function (this: IPollFunctions) {
				expect(this.getMode()).toBe('trigger');
				this.getWorkflowStaticData('node').lastTimeChecked = 1_700_000_000;
				return null;
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [] } as unknown as INodeTypeDescription,
				poll,
			} as never);

			const result = await service.pollWithSim('wf-1', makeUser(), {
				startNodeName: 'Webhook',
				credentials: [{ nodeName: 'Webhook', type: 'gmailOAuth2', data: { oauthTokenData: {} } }],
				simHosts: ['gmail.googleapis.com'],
				simTenant: 'ev-1',
			});

			expect(result).toEqual({ pollState: { 'node:Webhook': { lastTimeChecked: 1_700_000_000 } } });
			expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledTimes(1);
			expect(credentialsService.delete).toHaveBeenCalledWith(expect.anything(), 'cred-1');
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('starts the run from what the polling trigger returns when it polls again with that state', async () => {
			const pollData = { credentialsHelper: { resolve: vi.fn() } } as Record<string, unknown>;
			mockGetBase.mockResolvedValue(pollData);
			let seenState: unknown;
			const poll = vi.fn(async function (this: IPollFunctions) {
				seenState = { ...this.getWorkflowStaticData('node') };
				return [[{ json: { id: 'msg-1', threadId: 'thr-1' } }]];
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [], group: ['trigger'] } as unknown as INodeTypeDescription,
				poll,
			} as never);

			const result = await service.executeWithLlmMock(
				'wf-1',
				makeUser(),
				simRequest(
					{ pollState: { 'node:Webhook': { lastTimeChecked: 1_700_000_000 } } },
					{ triggerItems: undefined },
				),
			);

			expect(result.errors).toEqual([]);
			expect(seenState).toEqual({ lastTimeChecked: 1_700_000_000 });
			expect(pollData.nodeRequestGuard).toEqual(expect.any(Function));
			const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
				pinData: Record<string, unknown[]>;
				workflowData: { staticData?: unknown };
			};
			expect(runArg.pinData.Webhook).toEqual([{ json: { id: 'msg-1', threadId: 'thr-1' } }]);
			expect(runArg.workflowData.staticData).toBeUndefined();
			expect(result.hints.triggerContent).toEqual({ id: 'msg-1', threadId: 'thr-1' });
			expect(result.nodeResults.Webhook?.runTimes?.[0]?.startTime).toEqual(expect.any(Number));
		});

		it('refuses a start node that is not a start node of the workflow', async () => {
			const result = await service.executeWithLlmMock(
				'wf-1',
				makeUser(),
				simRequest({}, { startNodeName: 'HTTP Request' }),
			);

			expect(result.errors[0]).toContain('"HTTP Request" is not a start node');
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it("returns the trigger's own poll error without the framework prefix", async () => {
			mockGetBase.mockResolvedValue({ credentialsHelper: { resolve: vi.fn() } });
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [], group: ['trigger'] } as unknown as INodeTypeDescription,
				poll: vi.fn(async () => {
					await Promise.resolve();
					throw new Error('400: invalid filter');
				}),
			} as never);

			const result = await service.pollWithSim('wf-1', makeUser(), {
				startNodeName: 'Webhook',
				simHosts: ['gmail.googleapis.com'],
				simTenant: 'ev-1',
			});

			expect(result).toEqual({ pollState: {}, error: '400: invalid filter' });
		});

		it('treats a node that sends no request as a mock run does', async () => {
			// A node the mock answers whole: no simulated service can serve it.
			identifyNodesForRunMockMock.mockReturnValue([
				{ name: 'Query Orders', type: 'n8n-nodes-base.postgres' } as INode,
			]);
			let configured: Record<string, unknown> = {};
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as Record<string, unknown>;
				await data.configureAdditionalData?.(ad as never);
				configured = ad;
				return DB_EXECUTION_ID;
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.errors).toEqual([]);
			expect(result.hints.warnings).toEqual([]);
			expect(configured.evalNodeMockHandler).toEqual(expect.any(Function));
			expect(configured.nodeRequestGuard).toEqual(expect.any(Function));
		});

		it('deletes the issued credentials when the run throws', async () => {
			workflowRunner.run.mockRejectedValue(new Error('runner down'));

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.success).toBe(false);
			expect(credentialsService.delete).toHaveBeenCalledWith(expect.anything(), 'cred-1');
		});

		it('gives a request to the LLM mock unless a simulated service answers its host', async () => {
			const mocked = { statusCode: 200, headers: {}, body: { id: 'inv_1' } };
			const llmMock = vi.fn().mockResolvedValue(mocked);
			createLlmMockHandlerMock.mockReturnValue(llmMock);
			let handler: EvalLlmMockHandler | undefined;
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as { evalLlmMockHandler?: EvalLlmMockHandler };
				await data.configureAdditionalData?.(ad as never);
				handler = ad.evalLlmMockHandler;
				return DB_EXECUTION_ID;
			});

			await service.executeWithLlmMock('wf-1', makeUser(), simRequest());
			const node = { name: 'HTTP Request', type: 'n8n-nodes-base.httpRequest' } as INode;

			// No answer: core goes on to credential auth, and then to the request guard.
			expect(
				await handler?.({ url: 'https://slack.com/api/chat.postMessage' }, node),
			).toBeUndefined();
			expect(llmMock).not.toHaveBeenCalled();
			expect(await handler?.({ url: 'https://billing.acme.example/v1/invoices' }, node)).toBe(
				mocked,
			);
		});

		it('gives the LLM mock a node of a service with no data, also on a simulated host', async () => {
			const mocked = { statusCode: 200, headers: {}, body: { ok: true } };
			const llmMock = vi.fn().mockResolvedValue(mocked);
			createLlmMockHandlerMock.mockReturnValue(llmMock);
			let handler: EvalLlmMockHandler | undefined;
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as { evalLlmMockHandler?: EvalLlmMockHandler };
				await data.configureAdditionalData?.(ad as never);
				handler = ad.evalLlmMockHandler;
				return DB_EXECUTION_ID;
			});

			await service.executeWithLlmMock('wf-1', makeUser(), simRequest({ mockNodes: ['Webhook'] }));
			const request = { url: 'https://slack.com/api/chat.postMessage' };

			expect(await handler?.(request, { name: 'Webhook' } as INode)).toBe(mocked);
			expect(await handler?.(request, { name: 'HTTP Request' } as INode)).toBeUndefined();
		});

		it('reports a host no simulated service serves when the run then fails', async () => {
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as { nodeRequestGuard?: NodeRequestGuard };
				await data.configureAdditionalData?.(ad as never);
				const options = { url: 'https://reports.example.com/x' };
				await ad
					.nodeRequestGuard?.(options, { name: 'HTTP Request' } as INode, {
						library: 'axios',
						options,
					})
					.catch(() => {});
				throw new Error('runner down');
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.success).toBe(false);
			expect(result.hints.warnings).toEqual([
				'SIM NOT COVERED: reports.example.com is not served by the simulated services',
			]);
		});

		it('runs the stored workflow with the issued credential, the bound parameters and the trigger items', async () => {
			const stored = makeWorkflowEntity();
			stored.nodes[1].credentials = { httpHeaderAuth: { id: 'real-1', name: 'Real header auth' } };
			workflowFinderService.findWorkflowForUser.mockResolvedValue(stored as never);
			let configured: Record<string, unknown> = {};
			workflowRunner.run.mockImplementation(async (data) => {
				const ad = makeMockedAdditionalData() as Record<string, unknown>;
				await data.configureAdditionalData?.(ad as never);
				configured = ad;
				return DB_EXECUTION_ID;
			});

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.errors).toEqual([]);
			expect(result.executionId).toBe(DB_EXECUTION_ID);
			expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'slackApi',
					data: { accessToken: 'xoxb-1' },
					projectId: 'proj-1',
				}),
				expect.anything(),
			);
			const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
				workflowData: IWorkflowBase;
				pinData: Record<string, unknown[]>;
			};
			const httpNode = runArg.workflowData.nodes.find((n) => n.name === 'HTTP Request');
			expect(httpNode?.credentials).toEqual({
				slackApi: { id: 'cred-1', name: '[eval-sim] slackApi' },
			});
			expect(httpNode?.parameters).toEqual({ url: 'https://slack.com/api/chat.postMessage' });
			expect(runArg.pinData.Webhook).toEqual([{ json: { body: { email: 'ada@example.com' } } }]);
			expect(configured.nodeRequestGuard).toEqual(expect.any(Function));
			expect(configured.credentialsHelper).toBeInstanceOf(EvalMockedCredentialsHelper);
			expect(credentialsService.delete).toHaveBeenCalledWith(expect.anything(), 'cred-1');
		});

		it('answers the model turns of an AI chain through the wire server', async () => {
			const stored = makeWorkflowEntity();
			stored.nodes.push(
				{
					id: 'node-3',
					name: 'Chain',
					type: '@n8n/n8n-nodes-langchain.chainLlm',
					typeVersion: 1,
					position: [400, 0],
					parameters: {},
				} as INode,
				{
					id: 'node-4',
					name: 'Model',
					type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
					typeVersion: 1,
					position: [400, 200],
					parameters: {},
				} as INode,
			);
			workflowFinderService.findWorkflowForUser.mockResolvedValue(stored as never);
			partitionAiRootsMock.mockReturnValue({ unpinNodes: ['Chain'], pinNodes: [], autoPinned: [] });
			vi.mocked(buildVendorLlmRouting).mockReturnValue({
				subNodeToRoot: new Map([['Model', 'Chain']]),
				rootToSubNode: new Map(),
			} as never);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					properties: [],
					group: ['trigger'],
					credentials: [{ name: 'openAiApi' }],
				} as unknown as INodeTypeDescription,
			} as never);

			const result = await service.executeWithLlmMock('wf-1', makeUser(), simRequest());

			expect(result.errors).toEqual([]);
			expect(mockWireServerStart).toHaveBeenCalledTimes(1);
			// The model sub-node gets a mock credential at run time, as in mock mode: none is stored for it.
			const runArg = workflowRunner.run.mock.calls[0][0] as unknown as {
				workflowData: IWorkflowBase;
			};
			expect(
				runArg.workflowData.nodes.find((n) => n.name === 'Model')?.credentials,
			).toBeUndefined();
			expect(mockWireServerStop).toHaveBeenCalledTimes(1);
		});
	});

	describe('reserved node names', () => {
		// Object literals cannot express an own "__proto__" key; this mirrors the
		// shape JSON.parse produces for a persisted runData column.
		function runDataWithOwnKey(key: string, value: unknown): Record<string, unknown> {
			const runData: Record<string, unknown> = {};
			Object.defineProperty(runData, key, {
				value,
				enumerable: true,
				writable: true,
				configurable: true,
			});
			return runData;
		}

		afterEach(() => {
			// Undo any pollution a regression would have caused so it can't leak
			// into unrelated tests.
			for (const key of ['iterationCount', 'outputs', 'outputCount', 'executionMode']) {
				delete (Object.prototype as Record<string, unknown>)[key];
			}
		});

		it('does not pollute Object.prototype when a run node is named "__proto__"', async () => {
			workflowFinderService.findWorkflowForUser.mockResolvedValue(makeWorkflowEntity() as never);
			activeExecutions.getPostExecutePromise.mockResolvedValue(
				makeIRun({
					data: {
						resultData: { runData: runDataWithOwnKey('__proto__', []) },
					} as unknown as IRunExecutionData,
				}),
			);

			const result = await service.executeWithLlmMock('wf-1', makeUser());

			expect('iterationCount' in {}).toBe(false);
			expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain('iterationCount');
			// The node is still recorded — as an own key on the result, not on the prototype.
			expect(Object.keys(result.nodeResults)).toContain('__proto__');
		});
	});
});
