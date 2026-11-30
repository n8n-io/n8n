import {
	type AgentJsonConfig,
	EVAL_VENDOR_SDK_INTERCEPTION_FLAG,
	type InstanceAiEvalExecutionRequest,
	type InstanceAiEvalInterceptedRequest,
	type InstanceAiEvalNodeResult,
	type InstanceAiEvalExecutionResult,
	type InstanceAiEvalSimExecutionRequest,
	type InstanceAiEvalSimPollRequest,
	type InstanceAiEvalSimPollResult,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { ensureHostsBypassProxy } from '@n8n/backend-network/proxy';
import { NodeTypesProxy, PostHogClient } from '@n8n/backend-services';
import {
	ExecutionsConfig,
	GlobalConfig,
	InstanceAiConfig,
	SsrfProtectionConfig,
} from '@n8n/config';
import { ProcessedDataRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { normalizePinData } from '@n8n/workflow-sdk';
import {
	BinaryDataService,
	type EvalLlmMockHandler,
	type NodeRequestGuard,
	type EvalMockHttpResponse,
	PollContext,
	synthesizeBinaryFixture,
	WorkflowHasIssuesError,
} from 'n8n-core';
import {
	type IBinaryData,
	type IBinaryKeyData,
	type IDataObject,
	type IHttpRequestOptions,
	type INode,
	type INodeExecutionData,
	type INodeParameters,
	type IPinData,
	type IRun,
	type IRunExecutionData,
	type IWorkflowBase,
	type IWorkflowExecuteAdditionalData,
	type IWorkflowExecutionDataProcess,
	createRunExecutionData,
	deepCopy,
	fileTypeFromMimeType,
	MANUAL_TRIGGER_NODE_TYPE,
	NodeHelpers,
	TimeoutExecutionCancelledError,
	Workflow,
	type IWorkflowIssues,
	isTriggerNode,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { ActiveExecutions } from '@/active-executions';
import { CredentialsService } from '@/credentials/credentials.service';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type {
	AgentRuntimeInstrumentation,
	PrepareWorkflowAgentForEval,
} from '@/modules/agents/evaluation/agent-evaluation.contracts';
import { DataTableService } from '@n8n/backend-module-data-table';
import { OwnershipService } from '@/services/ownership.service';
import { executeAgent, getBase } from '@/workflow-execute-additional-data';
import { WorkflowRunner } from '@/workflow-runner';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { pruneConfigForEval } from '@/modules/agents/evaluation/evaluation-config';
import { skipTimeBasedWaits } from '../skip-time-based-waits';
import { resolveCanonicalMcpCatalogs } from './agent-execution.service';
import { createLlmCompletionMockHandler } from './llm-completion-mock';
import {
	EVAL_PROVIDER_URL_FIELD,
	EvalMockedCredentialsHelper,
} from './eval-mocked-credentials-helper';
import { normalizeFormTriggerContent } from './form-trigger-content';
import { createMcpMockFetch } from './mcp-mock-fetch';
import { createWebSearchMock } from './web-search-mock';
import { EvalTimings } from './eval-timings';
import { snapshotLedgerBody } from './ledger-snapshot';
import { type InterceptedTurn, LlmWireServer } from './llm-wire-server';
import { createLlmMockHandler } from './mock-handler';
import { createNodeRunMockHandler } from './node-run-mock';
import {
	extractResponsesRequestModel,
	isOpenAiResponsesUrl,
	normalizeOpenAiResponsesMockResponse,
} from './openai-responses-envelope';
import {
	DATA_TABLE_NODE_TYPES,
	generateDataTableRows,
	picksDataTableByExpression,
	resolveDataTableNodeId,
} from './data-table-rows';
import { generatePinData } from './pin-data-generator';
import { createSimRequestGuard } from './sim-request-guard';
import {
	buildVendorLlmRouting,
	detectBinaryDependencies,
	generateMockHints,
	identifyNodesForHints,
	identifyNodesForPinData,
	identifyNodesForRunMock,
	type MockHints,
	partitionAiRoots,
	type TriggerBinaryRequirement,
	type VendorLlmRouting,
} from './workflow-analysis';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** What one simulated-services run works with: its request guard, and its stored credentials. */
interface SimRun {
	/** The run's guard; `answerModelCall` answers its requests to AI model providers. */
	createGuard(answerModelCall?: EvalLlmMockHandler): NodeRequestGuard;
	/** Hosts the run called that the sim server does not serve. */
	refusedHosts: Set<string>;
	/** Loopback ports that stand in for an AI model provider: the run's wire server. */
	modelPorts: Set<number>;
	/** Stores a credential for the run only, and gives it to a node. */
	attachCredential(issued: {
		nodeName: string;
		type: string;
		data: Record<string, unknown>;
	}): Promise<void>;
}

/** What a run started, and must stop when it ends. */
interface RunResources {
	wireServer?: LlmWireServer;
	restoreNoProxy?: () => void;
	credentialsHelper?: EvalMockedCredentialsHelper;
}

/** Node parameters arrive as JSON; any object is a valid parameter set. */
const isNodeParameters = (value: unknown): value is INodeParameters => isRecord(value);
const isDataObject = (value: unknown): value is IDataObject => isRecord(value);

/** Max output items per branch kept in the artifact. The full count lives in `outputCount`. */
const MAX_OUTPUT_ITEMS_PER_BRANCH = 10;

/** A caller's run budget as a wall-clock deadline; setup counts against it, so
 *  the run gets what is left. `totalMs` is kept for the message. */
interface RunBudget {
	totalMs: number;
	deadlineAt: number;
}

type CalledAgentMocks = Pick<AgentRuntimeInstrumentation, 'mcpFetch' | 'webSearch'>;

/** What the agents a workflow calls share during one eval run. */
interface CalledAgentRun {
	mockHandler: EvalLlmMockHandler;
	nodeResults: Record<string, InstanceAiEvalNodeResult>;
	timings: EvalTimings;
	hints: MockHints;
	scenarioHints?: string;
	credentialsHelper: EvalMockedCredentialsHelper;
	/** MCP and web-search fakes by calling node and agent config. */
	mocks: Map<string, Promise<CalledAgentMocks>>;
	/** Agent sessions this run has already called. */
	sessions: Set<string>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** An error the start node's own poll threw: a result of the built workflow, not of the harness. */
class SimPollError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
	}
}

// Executes workflows with LLM-based HTTP mocking. Phase 1 generates per-node
// mock hints (one LLM call); Phase 2 runs the workflow with a per-execution
// mock handler — additionalData is fresh, no global state mutated.
/** MCP nodes and called Agents open their own connections, which the run's request guard never sees. */
function bypassesRequestGuard(nodeType: string): boolean {
	return (
		nodeType === 'n8n-nodes-base.messageAnAgent' ||
		nodeType.startsWith('@n8n/mcp-registry.') ||
		/^@n8n\/n8n-nodes-langchain\.mcp(Client|ClientTool|RegistryClientTool)$/.test(nodeType)
	);
}

@Service()
export class EvalExecutionService {
	constructor(
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly nodeTypes: NodeTypesProxy,
		private readonly logger: Logger,
		private readonly postHogClient: PostHogClient,
		private readonly workflowRunner: WorkflowRunner,
		private readonly activeExecutions: ActiveExecutions,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly binaryDataService: BinaryDataService,
		private readonly workflowStaticDataService: WorkflowStaticDataService,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly ownershipService: OwnershipService,
		private readonly dataTableService: DataTableService,
		private readonly processedDataRepository: ProcessedDataRepository,
		private readonly instanceAiConfig: InstanceAiConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly credentialsService: CredentialsService,
		private readonly globalConfig: GlobalConfig,
		private readonly ssrfProtectionConfig: SsrfProtectionConfig,
	) {}

	async executeWithLlmMock(
		workflowId: string,
		user: User,
		options: InstanceAiEvalExecutionRequest = {},
	): Promise<InstanceAiEvalExecutionResult> {
		// Anchored at receipt, before any setup: setup is LLM calls, so a budget
		// anchored later would expire after the caller's own deadline.
		const budget: RunBudget | undefined =
			options.timeoutMs === undefined
				? undefined
				: { totalMs: options.timeoutMs, deadlineAt: Date.now() + options.timeoutMs };

		// Eval routes through WorkflowRunner with a configureAdditionalData closure
		// that doesn't survive queue serialization. Refuse upfront so vendor calls
		// can never leak to real providers from a worker that never wires the mock.
		if (this.executionsConfig.mode === 'queue') {
			return this.errorResult(
				randomUUID(),
				'Eval execution requires main process mode — queue mode is not supported.',
			);
		}

		const workflowEntity = await this.findWorkflowToRun(workflowId, user);

		if (!workflowEntity) {
			return this.errorResult(randomUUID(), `Workflow ${workflowId} not found or not accessible`);
		}

		// Partition AI roots into "intercept via wire server" vs "leave pinned".
		// Default-on: every root with compatible sub-nodes gets intercepted;
		// callers can opt specific roots out via `pinNodes` (e.g. for A/B
		// comparison). Roots whose sub-nodes are incompatible auto-pin.
		let partitioned: ReturnType<typeof partitionAiRoots>;
		try {
			partitioned = partitionAiRoots(workflowEntity, options.pinNodes ?? []);
		} catch (error) {
			if (error instanceof UserError) {
				return this.errorResult(randomUUID(), error.message);
			}
			throw error;
		}

		for (const entry of partitioned.autoPinned) {
			this.logger.debug(
				`[EvalMock] Auto-pinning AI root "${entry.root}" — sub-node "${entry.subNode}" (${entry.subNodeType}) is ${entry.reason}`,
			);
		}

		// Kill-switch: when interception is disabled, every root falls back to
		// the pinned path regardless of partition or explicit `pinNodes`.
		let interceptionEnabled = false;
		let unpinNodes = partitioned.unpinNodes;
		if (unpinNodes.length > 0) {
			interceptionEnabled = await this.isInterceptionEnabled(user);
			if (!interceptionEnabled) {
				this.logger.warn(
					'[EvalMock] Vendor SDK interception disabled by kill-switch — pinning all AI roots',
				);
				unpinNodes = [];
			}
		}

		const unpinSet = unpinNodes.length > 0 ? new Set(unpinNodes) : undefined;
		const timings = new EvalTimings();
		let hints: MockHints;
		try {
			hints = await this.analyzeWorkflow(
				workflowEntity,
				timings,
				options.scenarioHints,
				unpinSet,
				options.seededDataTableIds,
				options.scenarioDescription,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return this.errorResult(
				randomUUID(),
				message.startsWith('FRAMEWORK ISSUE:') ? message : `FRAMEWORK ISSUE: ${message}`,
			);
		}
		const vendorLlmRouting = interceptionEnabled
			? buildVendorLlmRouting(workflowEntity, unpinNodes)
			: undefined;

		return await this.execute(
			workflowEntity,
			user,
			hints,
			timings,
			options.scenarioHints,
			interceptionEnabled,
			vendorLlmRouting,
			budget,
		);
	}

	/**
	 * Runs a built workflow against simulated services. The run is a normal execution on
	 * this instance: the stored workflow with the caller's node parameters, the credentials
	 * the sim server issued (stored only while the run lasts), real node code, and every
	 * outbound request answered by the sim server through the run's request guard. Data Tables,
	 * static data and Remove Duplicates history start from the scenario, as in mock mode.
	 */
	async executeWithSim(
		workflowId: string,
		user: User,
		options: InstanceAiEvalSimExecutionRequest,
	): Promise<InstanceAiEvalExecutionResult> {
		const budget: RunBudget | undefined =
			options.timeoutMs === undefined
				? undefined
				: { totalMs: options.timeoutMs, deadlineAt: Date.now() + options.timeoutMs };
		return await this.withSimRun(
			workflowId,
			user,
			options,
			(message) => this.errorResult(randomUUID(), message),
			async (workflowEntity, sim) => {
				const refused = this.simRefusal(workflowEntity, options);
				if (refused) return refused;
				if (isDataObject(options.pollState)) workflowEntity.staticData = options.pollState;
				const timings = new EvalTimings();
				const hints: MockHints = {
					globalContext: options.dataContext ?? '',
					nodeHints: {},
					triggerContent: options.triggerItems[0] ?? {},
					startNodeName: options.startNodeName,
					triggerEmitsNoItems: options.triggerItems.length === 0,
					warnings: [],
					bypassPinData: {},
				};
				await this.prepareDataTables(
					workflowEntity,
					hints,
					timings,
					options.scenarioHints,
					options.seededDataTableIds,
				);
				return await this.executeAgainstSim(
					workflowEntity,
					user,
					hints,
					timings,
					options,
					sim,
					budget,
				);
			},
		);
	}

	/**
	 * The first poll of a polling start node, as when its workflow is published: the node
	 * records in its static data where it starts reading, and returns that state.
	 */
	async pollWithSim(
		workflowId: string,
		user: User,
		options: InstanceAiEvalSimPollRequest,
	): Promise<InstanceAiEvalSimPollResult> {
		return await this.withSimRun(
			workflowId,
			user,
			options,
			(error) => ({ pollState: {}, error }),
			async (workflowEntity, sim) => {
				this.prepareNodesForRun(workflowEntity);
				const workflow = this.buildWorkflow({ ...workflowEntity, staticData: {} });
				const startNode = workflow.nodes[options.startNodeName];
				if (!startNode) {
					throw new OperationalError(`the workflow has no node "${options.startNodeName}"`);
				}
				try {
					await this.pollStartNode(workflow, workflowEntity, startNode, user, sim.createGuard());
				} catch (error) {
					// The node's own poll failed: the built workflow answers for it, like a failed run.
					if (error instanceof SimPollError) return { pollState: {}, error: error.message };
					throw error;
				}
				return { pollState: deepCopy(workflow.staticData) };
			},
		);
	}

	/**
	 * The setup both simulated-services calls share: a run copy of the stored workflow with
	 * the caller's parameters, and the issued credentials stored for the call only.
	 */
	private async withSimRun<T>(
		workflowId: string,
		user: User,
		options: InstanceAiEvalSimPollRequest,
		failed: (message: string) => T,
		run: (workflowEntity: IWorkflowBase, sim: SimRun) => Promise<T>,
	): Promise<T> {
		// Same reason as the mock: configureAdditionalData does not survive queue serialization.
		if (this.executionsConfig.mode === 'queue') {
			return failed('Eval execution requires main process mode — queue mode is not supported.');
		}
		// SSRF protection blocks private addresses, and the sim server has one.
		if (this.ssrfProtectionConfig.enabled) {
			return failed(
				'FRAMEWORK ISSUE: simulated-services runs cannot run with SSRF protection on (N8N_SSRF_PROTECTION_ENABLED): it blocks the requests to the sim server',
			);
		}
		const simUrl = this.instanceAiConfig.evalSimUrl;
		if (!URL.canParse(simUrl)) {
			return failed(
				'FRAMEWORK ISSUE: simulated-services runs need N8N_INSTANCE_AI_EVAL_SIM_URL (the sim server URL) on the eval instance',
			);
		}

		const stored = await this.findWorkflowToRun(workflowId, user);
		if (!stored) return failed(`Workflow ${workflowId} not found or not accessible`);

		// The run's copy of the stored workflow; nothing below is saved.
		const workflowEntity: IWorkflowBase = { ...stored, nodes: structuredClone(stored.nodes) };
		const nodesByName = new Map(workflowEntity.nodes.map((node) => [node.name, node]));
		const unknown = [
			...Object.keys(options.nodeParameters ?? {}),
			...(options.credentials ?? []).map((c) => c.nodeName),
		].filter((name) => !nodesByName.has(name));
		if (unknown.length > 0) {
			return failed(
				`FRAMEWORK ISSUE: the sim request names nodes the workflow does not have: ${[...new Set(unknown)].join(', ')}`,
			);
		}
		for (const [name, parameters] of Object.entries(options.nodeParameters ?? {})) {
			const node = nodesByName.get(name);
			const copy: unknown = structuredClone(parameters);
			if (node && isNodeParameters(copy)) node.parameters = copy;
		}

		// Only what the sim server issued takes part in the run: a stored credential is never sent.
		for (const node of workflowEntity.nodes) delete node.credentials;
		const createdCredentials: string[] = [];
		try {
			const projectId = (await this.ownershipService.getWorkflowProjectCached(stored.id)).id;
			// One stored credential per issued credential, in the workflow's project: the
			// run resolves, refreshes and permission-checks it like any other.
			const idsByIssued = new Map<string, string>();
			const attachCredential: SimRun['attachCredential'] = async (issued) => {
				const key = JSON.stringify([issued.type, issued.data]);
				let id = idsByIssued.get(key);
				if (!id) {
					const created = await this.credentialsService.createUnmanagedCredential(
						{
							name: `[eval-sim] ${issued.type} ${randomUUID().slice(0, 8)}`,
							type: issued.type,
							data: issued.data,
							projectId,
						},
						user,
					);
					id = created.id;
					createdCredentials.push(id);
					idsByIssued.set(key, id);
				}
				const node = nodesByName.get(issued.nodeName);
				if (node) {
					node.credentials = {
						...node.credentials,
						[issued.type]: { id, name: `[eval-sim] ${issued.type}` },
					};
				}
			};
			for (const issued of options.credentials ?? []) await attachCredential(issued);
			const refusedHosts = new Set<string>();
			const modelPorts = new Set<number>();
			const createGuard: SimRun['createGuard'] = (answerModelCall) =>
				createSimRequestGuard({
					simUrl,
					tenant: options.simTenant,
					simHosts: options.simHosts,
					loopbackPorts: [this.globalConfig.port],
					modelHosts: options.modelHosts,
					modelPorts,
					answerModelCall,
					refusedHosts,
				});
			return await run(workflowEntity, {
				createGuard,
				refusedHosts,
				modelPorts,
				attachCredential,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return failed(
				message.startsWith('FRAMEWORK ISSUE:') ? message : `FRAMEWORK ISSUE: ${message}`,
			);
		} finally {
			for (const id of createdCredentials) {
				await this.credentialsService.delete(user, id).catch((error: unknown) => {
					this.logger.warn('[EvalSim] Failed to delete a run credential', {
						error: error instanceof Error ? error.message : String(error),
					});
				});
			}
		}
	}

	// Default-on kill-switch: unset → enabled, explicit `false` → disabled, resolution error → disabled.
	private async isInterceptionEnabled(user: User): Promise<boolean> {
		try {
			const flags = await this.postHogClient.getFeatureFlags(user);
			return flags?.[EVAL_VENDOR_SDK_INTERCEPTION_FLAG] !== false;
		} catch (error) {
			this.logger.warn('[EvalMock] Failed to resolve vendor-SDK interception flag', {
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
	}

	// ── Phase 1: Workflow analysis ─────────────────────────────────────────

	private async analyzeWorkflow(
		workflowEntity: IWorkflowBase,
		timings: EvalTimings,
		scenarioHints?: string,
		unpinSet?: Set<string>,
		seededDataTableIds?: string[],
		scenarioDescription?: string,
	): Promise<MockHints> {
		// Phase 1: Generate mock hints for HTTP-interceptible nodes
		const hintNodes = identifyNodesForHints(workflowEntity);
		const nodeNames = hintNodes.map((n) => n.name);

		this.logger.debug(
			`[EvalMock] Generating hints for ${nodeNames.length} nodes: ${nodeNames.join(', ')}`,
		);

		const defaultStartNode = this.findStartNode(this.buildDetachedWorkflow(workflowEntity));
		const hints = await timings.time(
			'hints',
			undefined,
			async () =>
				await generateMockHints({
					workflow: workflowEntity,
					nodeNames,
					scenarioHints,
					defaultStartNodeName: defaultStartNode?.name,
					triggerNodeNames: workflowEntity.nodes
						.filter((node) => this.asTriggerNode(node))
						.map((node) => node.name),
					scenarioDescription,
				}),
		);

		// A trigger pinned without content runs with no items and blames every downstream miss on the builder.
		// A Manual Trigger is the exception: it emits one empty item (see buildTriggerPinData).
		const triggerStart = this.triggerStartNode(workflowEntity, hints);
		if (
			triggerStart &&
			triggerStart.type !== MANUAL_TRIGGER_NODE_TYPE &&
			lacksTriggerContent(hints)
		) {
			throw new Error(
				`FRAMEWORK ISSUE: Phase 1 produced no trigger content for start node "${triggerStart.name}" (${hints.warnings.join('; ') || 'no details'}); the scenario cannot run without a trigger event`,
			);
		}

		if (!hints.globalContext && nodeNames.length > 0) {
			this.logger.warn(
				'[EvalMock] Phase 1 hint generation returned empty — mock responses will lack cross-node consistency',
			);
		}

		this.logger.debug(
			`[EvalMock] Phase 1 result — globalContext: ${hints.globalContext ? 'present' : 'EMPTY'}, triggerContent keys: ${JSON.stringify(Object.keys(hints.triggerContent))}, nodeHints: ${Object.keys(hints.nodeHints).join(', ')}`,
		);

		// Phase 1.5: pin data for nodes that bypass the HTTP mock layer, and the
		// starting rows of the Data Tables the workflow uses
		const bypassNodeNames = identifyNodesForPinData(workflowEntity, unpinSet).map((n) => n.name);
		if (bypassNodeNames.length > 0) {
			this.logger.debug(
				`[EvalMock] Generating pin data for ${bypassNodeNames.length} bypass nodes: ${bypassNodeNames.join(', ')}`,
			);
		}
		// Both settle before a failure surfaces: a table fill still running after the
		// request ends would reset rows under the next queued scenario.
		const [pinResult, tablesResult] = await Promise.allSettled([
			this.generateBypassPinData(
				workflowEntity,
				bypassNodeNames,
				hints.globalContext,
				timings,
				scenarioHints,
			),
			this.prepareDataTables(workflowEntity, hints, timings, scenarioHints, seededDataTableIds),
		]);
		if (pinResult.status === 'rejected') throw pinResult.reason;
		if (tablesResult.status === 'rejected') throw tablesResult.reason;
		const bypassPinData = pinResult.value;
		if (bypassNodeNames.length > 0) {
			hints.bypassPinData = bypassPinData;
			this.logger.debug(
				`[EvalMock] Phase 1.5 result — pinned nodes: ${Object.keys(bypassPinData).join(', ') || 'none'}`,
			);
		}

		return hints;
	}

	// ── Phase 1.5: Pin data for bypass nodes ─────────────────────────────

	/**
	 * Generate pin data for nodes that bypass the HTTP mock layer.
	 * Uses the existing LLM-based pin data generator with Phase 1's globalContext
	 * for cross-node data consistency.
	 */
	private async generateBypassPinData(
		workflowEntity: IWorkflowBase,
		bypassNodeNames: string[],
		globalContext: string,
		timings: EvalTimings,
		scenarioHints?: string,
	): Promise<IPinData> {
		if (bypassNodeNames.length === 0) return {};

		try {
			// Keep the scenario separate from the general context: the pin generator
			// treats "Test Scenario" as authoritative, and merging them into one blob
			// lets invented context override scenario-specified stored state.
			const result = await timings.time(
				'bypass-pin',
				undefined,
				async () =>
					await generatePinData({
						workflow: workflowEntity as unknown as WorkflowJSON,
						nodeNames: bypassNodeNames,
						instructions:
							globalContext || scenarioHints
								? { dataDescription: globalContext, testScenario: scenarioHints }
								: undefined,
						outputSchemaLookup: this.loadNodesAndCredentials.createOutputSchemaLookup(),
					}),
			);

			const normalized = normalizePinData(result as unknown as IPinData);

			// A MISSING bypass entry would let the node execute for real — for AI
			// roots the vendor SDK then makes real network calls (observed in CI:
			// un-mocked Anthropic request → "Authorization failed"). An EMPTY array
			// is different: the execution engine honors it as "pinned, zero items"
			// (presence check, not length), and zero-item scenario premises depend
			// on it — never replace [] with a phantom item (TRUST-343).
			for (const nodeName of bypassNodeNames) {
				if (!normalized[nodeName]) {
					this.logger.warn(
						`[EvalMock] Phase 1.5 produced no pin data for bypass node "${nodeName}" — pinning empty to prevent real execution`,
					);
					normalized[nodeName] = [];
				}
			}

			return normalized;
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			this.logger.error(`[EvalMock] Phase 1.5 pin data generation failed: ${errorMsg}`);
			throw new Error(`FRAMEWORK ISSUE: Phase 1.5 pin data generation failed: ${errorMsg}`);
		}
	}

	/**
	 * Empty every Data Table the workflow uses and fill it with the scenario's
	 * starting rows, so Data Table nodes run for real against a known state.
	 * Tables the caller already filled (`seededDataTableIds`) keep their rows.
	 * A node whose table does not resolve runs as it is, as it would for a user.
	 */
	private async prepareDataTables(
		workflowEntity: IWorkflowBase,
		hints: MockHints,
		timings: EvalTimings,
		scenarioHints?: string,
		seededDataTableIds?: string[],
	): Promise<void> {
		const nodes = workflowEntity.nodes.filter(
			(node) => !node.disabled && DATA_TABLE_NODE_TYPES.has(node.type),
		);
		if (nodes.length === 0) return;

		try {
			const projectId = (await this.ownershipService.getWorkflowProjectCached(workflowEntity.id))
				.id;
			const seeded = new Set(seededDataTableIds);
			const nodesByTableId = new Map<string, INode[]>();
			for (const node of nodes) {
				if (picksDataTableByExpression(node)) {
					const warning = `Data Table node "${node.name}" picks its table with an expression, so the eval cannot prepare its rows; it reads whatever the table holds`;
					this.logger.warn(`[EvalMock] ${warning}`);
					hints.warnings.push(warning);
					continue;
				}
				const tableId = await resolveDataTableNodeId(this.dataTableService, node, projectId);
				if (!tableId || seeded.has(tableId)) continue;
				nodesByTableId.set(tableId, [...(nodesByTableId.get(tableId) ?? []), node]);
			}
			if (nodesByTableId.size === 0) return;
			// Only the workflow's own project: an id can point anywhere.
			const tables = (
				await this.dataTableService.findDataTablesByIds([...nodesByTableId.keys()])
			).filter((table) => table.projectId === projectId);
			if (tables.length === 0) return;

			const { rowsByTable, warnings, timestampedTables } = await timings.time(
				'data-table-rows',
				undefined,
				async () =>
					await generateDataTableRows({
						tables: tables.map((table) => ({
							name: table.name,
							columns: table.columns.map(({ name, type }) => ({ name, type })),
							nodes: nodesByTableId.get(table.id) ?? [],
						})),
						globalContext: hints.globalContext,
						nodeHints: hints.nodeHints,
						scenarioHints,
					}),
			);
			if (timestampedTables.length > 0) {
				const names = timestampedTables.map((name) => `"${name}"`).join(', ');
				throw new OperationalError(
					`the scenario gives rows of ${names} a createdAt or updatedAt time, and the eval cannot set those columns`,
				);
			}
			for (const warning of warnings) this.logger.warn(`[EvalMock] ${warning}`);
			hints.warnings.push(...warnings);

			for (const table of tables) {
				const rows = rowsByTable[table.name] ?? [];
				await this.dataTableService.clearRows(table.id, projectId);
				if (rows.length > 0) await this.dataTableService.insertRows(table.id, projectId, rows);
				this.logger.debug(
					`[EvalMock] Data Table "${table.name}" starts with ${String(rows.length)} row(s)`,
				);
			}
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			this.logger.error(`[EvalMock] Data Table preparation failed: ${errorMsg}`);
			throw new OperationalError(`FRAMEWORK ISSUE: Data Table preparation failed: ${errorMsg}`, {
				cause: error,
			});
		}
	}

	/** Retries transient lookup misses from concurrent eval runs. */
	private async findWorkflowToRun(workflowId: string, user: User) {
		let workflowEntity = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:execute',
		]);
		if (!workflowEntity) {
			for (const delayMs of [200, 500, 1000]) {
				await sleep(delayMs);
				workflowEntity = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:execute',
				]);
				if (workflowEntity) break;
			}
		}
		return workflowEntity;
	}

	/** Parameter fixes every eval run needs, mock or simulated. */
	private prepareNodesForRun(workflowEntity: IWorkflowBase): void {
		// Fill setup-pending resource locators BEFORE the first normalization pass:
		// Workflow construction runs getNodeParameters(returnNoneDisplayed=false),
		// which STRIPS params whose displayOptions depend on a selected resource
		// (e.g. Google Sheets `columns` vanishes while documentId/sheetName are
		// empty) — destroying the builder's full column mapping before the patcher
		// runs; the engine later re-adds such params from bare defaults and the
		// node crashes. Production never executes in this state — users complete
		// setup first — so filling here mirrors a completed setup.
		for (const node of workflowEntity.nodes) {
			if (node.disabled || !node.parameters) continue;
			fillSetupPendingResourceLocators(node.parameters);
		}

		// Time-based Wait nodes park the execution until a future timestamp
		// (specificTime) or sleep away the scenario budget (timeInterval), so
		// downstream nodes never run inside the eval window even when the built
		// workflow is correct. The verifier still sees the builder's original
		// wait config in the workflow JSON.
		workflowEntity.nodes = skipTimeBasedWaits(workflowEntity.nodes).nodes;
	}

	// ── Simulated-services execution ───────────────────────────────────────

	/**
	 * Refuses, before any setup that costs, a run the simulation cannot measure: a start
	 * node that is not one, and nodes whose calls would not reach the sim server.
	 */
	private simRefusal(
		workflowEntity: IWorkflowBase,
		options: InstanceAiEvalSimExecutionRequest,
	): InstanceAiEvalExecutionResult | undefined {
		// A throwaway copy: building a Workflow rewrites node parameters.
		const probe = this.buildWorkflow({
			...workflowEntity,
			nodes: structuredClone(workflowEntity.nodes),
		});
		const named = probe.nodes[options.startNodeName];
		const isStart =
			this.asTriggerNode(named) ??
			(named && this.findStartNode(probe)?.name === named.name ? named : undefined);
		if (!isStart) {
			return this.errorResult(
				randomUUID(),
				`FRAMEWORK ISSUE: "${options.startNodeName}" is not a start node of the workflow`,
			);
		}

		const reasons = [
			...workflowEntity.nodes
				.filter((node) => !node.disabled && bypassesRequestGuard(node.type))
				.map(
					(node) => `node "${node.name}" (${node.type}) connects outside the run's request guard`,
				),
			// The eval model stands in for a chain's model only through a sub-node it can route.
			...partitionAiRoots(workflowEntity, []).autoPinned.map(
				(entry) =>
					`AI node "${entry.root}" cannot run: its sub-node "${entry.subNode}" (${entry.subNodeType}) is ${entry.reason}`,
			),
		];
		if (reasons.length === 0) return undefined;
		const result = this.errorResult(randomUUID(), reasons.join('; '));
		result.hints.warnings.push(...reasons.map((reason) => `SIM NOT COVERED: ${reason}`));
		return result;
	}

	private async executeAgainstSim(
		workflowEntity: IWorkflowBase,
		user: User,
		hints: MockHints,
		timings: EvalTimings,
		options: InstanceAiEvalSimExecutionRequest,
		sim: SimRun,
		budget?: RunBudget,
	): Promise<InstanceAiEvalExecutionResult> {
		// Null-prototype map, as in execute(): node names come from workflow input.
		const nodeResults: Record<string, InstanceAiEvalNodeResult> = Object.create(null);
		this.prepareNodesForRun(workflowEntity);

		const workflow = this.buildWorkflow(workflowEntity);
		// simRefusal already checked that the caller's node starts the workflow.
		const startNode = workflow.nodes[options.startNodeName];

		// The sim server answers the services. The model turns of AI chains and agents are
		// answered as in mock mode, by the eval model behind the wire server.
		const aiRoots = partitionAiRoots(workflowEntity, []).unpinNodes;
		const vendorLlmRouting =
			aiRoots.length > 0 && (await this.isInterceptionEnabled(user))
				? buildVendorLlmRouting(workflowEntity, aiRoots)
				: undefined;

		// A node that calls a model provider's API itself (not through a chain) is answered as
		// in mock mode too.
		const mockOptions = {
			scenarioHints: options.scenarioHints,
			globalContext: hints.globalContext,
			nodeHints: hints.nodeHints,
		};
		const mockAbort = new AbortController();
		const guard = sim.createGuard(
			this.createInterceptingHandler(
				createLlmMockHandler({
					...mockOptions,
					pinnedOutputs: summarizePinnedOutputs(hints.bypassPinData),
					signal: mockAbort.signal,
				}),
				nodeResults,
				timings,
			),
		);

		const prepare = async (resources: RunResources): Promise<IWorkflowExecutionDataProcess> => {
			let serverUrl: string | undefined;
			if (vendorLlmRouting) {
				serverUrl = await this.startWireServer(
					resources,
					mockOptions,
					timings,
					nodeResults,
					vendorLlmRouting.rootToSubNode,
				);
				// The run points every model credential at the wire server, so a node that calls
				// the provider itself sends its request there.
				sim.modelPorts.add(Number(new URL(serverUrl).port));
				// A model sub-node needs a stored credential to run.
				for (const subNodeName of vendorLlmRouting.subNodeToRoot.keys()) {
					const subNode = workflowEntity.nodes.find((node) => node.name === subNodeName);
					const type = subNode && this.wireServerCredentialType(subNode);
					if (type) {
						await sim.attachCredential({
							nodeName: subNodeName,
							type,
							data: { apiKey: 'eval-sim' },
						});
					}
				}
			}

			let startItems: INodeExecutionData[];
			if (options.pollState) {
				const startTime = Date.now();
				try {
					startItems = await this.pollStartNode(workflow, workflowEntity, startNode, user, guard);
				} finally {
					// The poll's vendor requests happen before the run: its window belongs to the trigger.
					this.markNodeAsPinned(startNode.name, nodeResults);
					nodeResults[startNode.name].runTimes = [
						{ startTime, executionTime: Date.now() - startTime },
					];
				}
				hints.triggerContent = startItems[0]?.json ?? {};
				hints.triggerEmitsNoItems = startItems.length === 0;
			} else {
				startItems = this.writtenStartItems(startNode, workflowEntity, options.triggerItems);
			}
			const pinData: IPinData = { [startNode.name]: startItems };

			this.patchParameterIssuesForEval(workflow, [startNode.name]);
			this.checkNodeConfig(workflow, nodeResults, [startNode.name]);
			const blockingIssues = this.issuesBlockingRun(workflow, startNode, [startNode.name]);
			if (blockingIssues) {
				const reason = new WorkflowHasIssuesError(blockingIssues, workflow.nodes).message;
				throw new OperationalError(`n8n refused to start the workflow: ${reason}`);
			}
			this.markNodeAsPinned(startNode.name, nodeResults);

			return {
				executionMode: 'evaluation',
				// Scenarios start with empty static data, as in mock mode.
				workflowData: { ...workflowEntity, staticData: undefined },
				userId: user.id,
				executionData: this.buildExecutionData(startNode, pinData),
				pinData,
				configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) => {
					resources.credentialsHelper = new EvalMockedCredentialsHelper(
						additionalData.credentialsHelper,
						serverUrl,
						this.logger,
						vendorLlmRouting?.subNodeToRoot,
					);
					additionalData.credentialsHelper = resources.credentialsHelper;
					additionalData.nodeRequestGuard = guard;
				},
			};
		};

		return await this.runPrepared(
			workflowEntity.id,
			nodeResults,
			hints,
			timings,
			mockAbort,
			budget,
			prepare,
			() => {
				// What the run could not simulate: the verifier must not charge it to the workflow.
				for (const host of sim.refusedHosts) {
					hints.warnings.push(`SIM NOT COVERED: ${host} is not served by the simulated services`);
				}
				sim.refusedHosts.clear();
			},
		);
	}

	/** Starts the wire server that answers the model turns of the run's AI chains and agents. */
	private async startWireServer(
		resources: RunResources,
		mockOptions: NonNullable<Parameters<typeof createLlmCompletionMockHandler>[0]>,
		timings: EvalTimings,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		rootToSubNode: VendorLlmRouting['rootToSubNode'] | undefined,
	): Promise<string> {
		const completionMock = createLlmCompletionMockHandler(mockOptions);
		resources.wireServer = new LlmWireServer({
			mockHandler: async (request, node) =>
				await timings.time('ai-turn', node.type, async () => await completionMock(request, node)),
			rootToSubNode,
			onIntercept: (turn) => this.recordWireServerTurn(turn, nodeResults),
			logger: this.logger,
		});
		const serverUrl = await resources.wireServer.start();
		resources.restoreNoProxy = ensureHostsBypassProxy(['127.0.0.1', 'localhost']);
		return serverUrl;
	}

	/**
	 * Runs the execution that `prepare` returns and builds its result. Whatever happens, it
	 * stops what the run started and leaves no state on the workflow.
	 */
	private async runPrepared(
		workflowId: string,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		hints: MockHints,
		timings: EvalTimings,
		/** Aborted when the run ends: a stopped execution can still be looping inside a node. */
		mockAbort: AbortController,
		/** Caller's budget; unbounded when omitted. See awaitRunWithinBudget. */
		budget: RunBudget | undefined,
		prepare: (resources: RunResources) => Promise<IWorkflowExecutionDataProcess>,
		/** Called when the run has ended, before its result is built. */
		onRunEnd: () => void = () => {},
	): Promise<InstanceAiEvalExecutionResult> {
		// try/finally wraps prepare so a throw never leaks the server or NO_PROXY patch.
		const resources: RunResources = {};
		let dbExecutionId: string | undefined;
		try {
			const runData = await prepare(resources);
			// Builder-verify runs and earlier scenarios can leave Remove Duplicates keys behind.
			await this.clearDeduplicationState(workflowId);
			dbExecutionId = await this.workflowRunner.run(runData);
			const runResult = await this.awaitRunWithinBudget(dbExecutionId, budget);
			if (!runResult) throw new OperationalError('Execution finished with no run data');
			onRunEnd();
			return await this.buildResult(
				dbExecutionId,
				runResult,
				nodeResults,
				hints,
				resources.credentialsHelper,
			);
		} catch (error: unknown) {
			onRunEnd();
			return this.buildPartialFailureResult(
				dbExecutionId ?? randomUUID(),
				error,
				nodeResults,
				hints,
				resources.credentialsHelper,
			);
		} finally {
			mockAbort.abort();
			resources.restoreNoProxy?.();
			await resources.wireServer?.stop().catch((error: unknown) => {
				this.logger.warn('[EvalMock] Wire server teardown failed', {
					error: error instanceof Error ? error.message : String(error),
				});
			});
			await this.blankPersistedStaticData(workflowId);
			await this.clearDeduplicationState(workflowId);
			timings.summary(this.logger);
		}
	}

	/** The caller's items for the start node; files declared in them get real bytes. */
	private writtenStartItems(
		startNode: INode,
		workflowEntity: IWorkflowBase,
		items: Array<Record<string, unknown>>,
	): INodeExecutionData[] {
		const binaryRequirement = detectBinaryDependencies(workflowEntity);
		return items.flatMap(
			(item) => this.buildTriggerPinData(startNode, item, binaryRequirement)[startNode.name] ?? [],
		);
	}

	/**
	 * Runs a polling trigger's poll against the simulated service, as an active workflow
	 * polls from where its static data says, so the start node's items are the ones the
	 * real node emits for the seeded data, ids included. An empty poll means the trigger
	 * emitted nothing. An error the poll itself throws is a {@link SimPollError}.
	 */
	private async pollStartNode(
		workflow: Workflow,
		workflowEntity: IWorkflowBase,
		startNode: INode,
		user: User,
		guard: NodeRequestGuard,
	): Promise<INodeExecutionData[]> {
		const nodeType = this.nodeTypes.getByNameAndVersion(startNode.type, startNode.typeVersion);
		if (!nodeType.poll) {
			throw new OperationalError(`FRAMEWORK ISSUE: start node "${startNode.name}" does not poll`);
		}
		const additionalData = await getBase({
			userId: user.id,
			workflowId: workflowEntity.id,
			workflowSettings: workflowEntity.settings,
		});
		additionalData.nodeRequestGuard = guard;
		try {
			const polled = await nodeType.poll.call(
				new PollContext(workflow, startNode, additionalData, 'trigger', 'activate'),
			);
			return polled?.[0] ?? [];
		} catch (error) {
			throw new SimPollError(error);
		}
	}

	/** The credential type of a model sub-node that the wire server can stand in for. */
	private wireServerCredentialType(node: INode): string | undefined {
		const { credentials } = this.nodeTypes.getByNameAndVersion(
			node.type,
			node.typeVersion,
		).description;
		return credentials?.find((credential) => credential.name in EVAL_PROVIDER_URL_FIELD)?.name;
	}
	// ── Phase 2: Mock execution ────────────────────────────────────────────

	private async execute(
		workflowEntity: IWorkflowBase,
		user: User,
		hints: MockHints,
		timings: EvalTimings,
		scenarioHints?: string,
		interceptionEnabled = false,
		vendorLlmRouting?: VendorLlmRouting,
		/** Caller's budget; unbounded when omitted. See awaitRunWithinBudget. */
		budget?: RunBudget,
	): Promise<InstanceAiEvalExecutionResult> {
		// Null-prototype map: node names are the keys here and come from workflow
		// input, so a reserved name (`__proto__`, `constructor`, ...) must land as an
		// own key instead of resolving up the prototype chain. Without this, the
		// `nodeResults[name] ??= {}` + nested-write sinks below would assign onto
		// `Object.prototype`.
		const nodeResults: Record<string, InstanceAiEvalNodeResult> = Object.create(null);

		this.prepareNodesForRun(workflowEntity);

		const workflow = this.buildWorkflow(workflowEntity);
		// Multi-trigger workflows: Phase 1 picks the trigger the scenario targets
		// (firing the wrong one leaves the scenario's branch dormant and fails it).
		const hintedStart = hints.startNodeName
			? this.asTriggerNode(workflow.nodes[hints.startNodeName])
			: undefined;
		const startNode = hintedStart ?? this.findStartNode(workflow);
		this.logger.debug(
			`[EvalMock] Start node: "${startNode?.name}" (Phase 1 named "${hints.startNodeName ?? 'none'}")`,
		);

		if (!startNode) {
			return this.errorResult(randomUUID(), 'No trigger or start node found in the workflow');
		}

		// Aborted when the run ends: a stopped execution can still be looping inside a node.
		const mockAbort = new AbortController();
		const mockHandler = createLlmMockHandler({
			scenarioHints,
			globalContext: hints.globalContext,
			nodeHints: hints.nodeHints,
			pinnedOutputs: summarizePinnedOutputs(hints.bypassPinData),
			signal: mockAbort.signal,
		});

		const runMockNodeNames = new Set(identifyNodesForRunMock(workflowEntity).map((n) => n.name));
		const nodeRunMockHandler = createNodeRunMockHandler({
			nodeNames: runMockNodeNames,
			scenarioHints,
			globalContext: hints.globalContext,
			nodeHints: hints.nodeHints,
			outputSchemaLookup: this.loadNodesAndCredentials.createOutputSchemaLookup(),
			signal: mockAbort.signal,
			onRun: (node, request, response) => {
				this.mockedEntry(nodeResults, node.name).interceptedRequests.push({
					url: '(no HTTP: node run mocked)',
					method: 'RUN',
					nodeType: node.type,
					requestBody: request,
					mockResponse: response,
				});
			},
		});

		const binaryRequirement = detectBinaryDependencies(workflowEntity);
		const triggerPinData = this.buildTriggerPinData(
			startNode,
			hints.triggerContent,
			binaryRequirement,
			hints.triggerEmitsNoItems,
		);
		const pinData: IPinData = { ...triggerPinData, ...hints.bypassPinData };
		const pinDataNodeNames = Object.keys(pinData);

		// Patch setup-pending params first, THEN record remaining config issues.
		// Issues the patcher resolves (empty locators awaiting user setup, eval
		// placeholders) must not fail the scenario — collectConfigIssueErrors folds
		// recorded issues into errors and flips success:false, so recording
		// pre-patch state failed runs the harness had already made executable.
		// Genuinely unresolved misconfigurations are still recorded and still fail.
		this.patchParameterIssuesForEval(workflow, pinDataNodeNames);
		// Run-mocked nodes send no real request, so their filled fields are not config issues, as for pinned nodes.
		this.checkNodeConfig(workflow, nodeResults, [...pinDataNodeNames, ...runMockNodeNames]);

		// The engine drops a refused execution before the runner can await it, so report the refusal first.
		const blockingIssues = this.issuesBlockingRun(workflow, startNode, pinDataNodeNames);
		if (blockingIssues) {
			const reason = new WorkflowHasIssuesError(blockingIssues, workflow.nodes).message;
			this.logger.warn(`[EvalMock] Workflow cannot start: ${reason}`);
			return this.buildPartialFailureResult(
				randomUUID(),
				new Error(`n8n refused to start the workflow: ${reason}`),
				nodeResults,
				hints,
				undefined,
			);
		}
		const executionData = this.buildExecutionData(startNode, pinData);

		// Mark the trigger node as pinned (it gets its output from pin data, not execution).
		if (Object.keys(triggerPinData).length > 0) {
			this.markNodeAsPinned(startNode.name, nodeResults);
		}
		for (const nodeName of Object.keys(hints.bypassPinData)) {
			this.markNodeAsPinned(nodeName, nodeResults);
		}

		const prepare = async (resources: RunResources): Promise<IWorkflowExecutionDataProcess> => {
			let serverUrl: string | undefined;
			if (interceptionEnabled) {
				// Wire server mocks the agent's own model turns (not HTTP APIs) → LLM completion mock.
				serverUrl = await this.startWireServer(
					resources,
					{ scenarioHints, globalContext: hints.globalContext, nodeHints: hints.nodeHints },
					timings,
					nodeResults,
					vendorLlmRouting?.rootToSubNode,
				);
				this.logger.debug(`[EvalMock] Wire server listening at ${serverUrl}`);
			}

			return {
				executionMode: 'evaluation',
				// Builder-verify runs persist staticData (e.g. dedup cursors); scenarios assume it starts empty.
				workflowData: { ...workflowEntity, staticData: undefined },
				userId: user.id,
				executionData,
				pinData,
				configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) => {
					const runCredentialsHelper = new EvalMockedCredentialsHelper(
						additionalData.credentialsHelper,
						serverUrl,
						this.logger,
						vendorLlmRouting?.subNodeToRoot,
					);
					resources.credentialsHelper = runCredentialsHelper;
					additionalData.credentialsHelper = runCredentialsHelper;
					additionalData.evalLlmMockHandler = this.createInterceptingHandler(
						mockHandler,
						nodeResults,
						timings,
					);
					additionalData.evalNodeMockHandler = async (context) => {
						const nodeName = context.getNode().name;
						if (!runMockNodeNames.has(nodeName)) return undefined;
						return await timings.time(
							'node-mock',
							nodeName,
							async () => await nodeRunMockHandler(context),
						);
					};
					additionalData.executeAgent = this.createEvalExecuteAgent({
						mockHandler,
						nodeResults,
						timings,
						hints,
						scenarioHints,
						credentialsHelper: runCredentialsHelper,
						mocks: new Map(),
						sessions: new Set(),
					});
				},
			};
		};

		return await this.runPrepared(
			workflowEntity.id,
			nodeResults,
			hints,
			timings,
			mockAbort,
			budget,
			prepare,
		);
	}

	/**
	 * 'evaluation'-mode runs persist getWorkflowStaticData() writes back to the
	 * workflow row — blank it after the run so scenarios leave no state behind.
	 */
	private async blankPersistedStaticData(workflowId: string): Promise<void> {
		try {
			await this.workflowStaticDataService.saveStaticDataById(workflowId, {});
		} catch (error) {
			this.logger.warn('[EvalMock] Failed to blank workflow staticData after run', {
				workflowId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Remove Duplicates keeps the keys it has seen in processed_data, per workflow,
	 *  so they outlive the run; clear them so each scenario starts from its own state. */
	private async clearDeduplicationState(workflowId: string): Promise<void> {
		// Only an instance that declares itself an eval instance may erase a workflow's
		// history: on a normal instance the workflow is real and its cursors stay.
		if (!this.instanceAiConfig.evalInstance) return;
		try {
			await this.processedDataRepository.deleteForWorkflow(workflowId);
		} catch (error) {
			this.logger.warn('[EvalMock] Failed to clear workflow deduplication state', {
				workflowId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// ── Workflow construction ──────────────────────────────────────────────

	/**
	 * `new Workflow` rewrites each node's `parameters` in place and drops hidden
	 * ones. Phase 2 relies on that: the patches applied to `workflow.nodes` reach
	 * the entity that runs. Phase 1 uses `buildDetachedWorkflow` instead.
	 */
	private buildWorkflow(workflowEntity: IWorkflowBase): Workflow {
		return new Workflow({
			id: workflowEntity.id,
			name: workflowEntity.name,
			nodes: workflowEntity.nodes,
			connections: workflowEntity.connections,
			active: false,
			nodeTypes: this.nodeTypes,
			staticData: workflowEntity.staticData,
			settings: workflowEntity.settings ?? {},
		});
	}

	/**
	 * A Workflow over a copy of the nodes, for Phase-1 lookups. Built from the
	 * entity itself, it would drop params hidden while a resource picker is still
	 * empty (Google Sheets `columns` while `sheetName` is ''), before
	 * `fillSetupPendingResourceLocators` runs in Phase 2.
	 */
	private buildDetachedWorkflow(workflowEntity: IWorkflowBase): Workflow {
		return this.buildWorkflow({ ...workflowEntity, nodes: structuredClone(workflowEntity.nodes) });
	}

	/**
	 * Find the workflow's trigger/start node.
	 * Uses Workflow.getStartNode() first (handles trigger, poll, and STARTING_NODE_TYPES),
	 * then falls back to checking for webhook nodes which getStartNode() doesn't cover.
	 */
	private findStartNode(workflow: Workflow): INode | undefined {
		return workflow.getStartNode() ?? this.findWebhookNode(workflow);
	}

	private triggerStartNode(workflowEntity: IWorkflowBase, hints: MockHints): INode | undefined {
		const hinted = hints.startNodeName
			? workflowEntity.nodes.find((node) => node.name === hints.startNodeName)
			: undefined;
		return (
			this.asTriggerNode(hinted) ??
			this.asTriggerNode(this.findStartNode(this.buildDetachedWorkflow(workflowEntity)))
		);
	}

	// Same rule as `WorkflowExecute.checkReadyForExecution`.
	private issuesBlockingRun(
		workflow: Workflow,
		startNode: INode,
		pinDataNodeNames: string[],
	): IWorkflowIssues | null {
		const issues: IWorkflowIssues = {};
		for (const nodeName of [...workflow.getChildNodes(startNode.name), startNode.name]) {
			const node = workflow.nodes[nodeName];
			if (!node || node.disabled) continue;
			const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			const nodeIssues = nodeType
				? NodeHelpers.getNodeParametersIssues(
						nodeType.description.properties,
						node,
						nodeType.description,
						pinDataNodeNames,
					)
				: { typeUnknown: true };
			if (nodeIssues) issues[node.name] = nodeIssues;
		}
		return Object.keys(issues).length > 0 ? issues : null;
	}

	/** Accept a Phase-1 start-node hint only when it names a real, enabled trigger-capable node. */
	private asTriggerNode(node: INode | undefined): INode | undefined {
		if (!node || node.disabled) return undefined;
		const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		// Not `'webhook' in nodeType`: Slack, Gmail, Wait and Form have one for send-and-wait.
		return nodeType && isTriggerNode(nodeType.description) ? node : undefined;
	}

	private findWebhookNode(workflow: Workflow): INode | undefined {
		return Object.values(workflow.nodes).find((node) => {
			if (node.disabled) return false;
			const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			return nodeType !== undefined && 'webhook' in nodeType;
		});
	}

	/**
	 * Check each node for missing required parameters and record issues
	 * in nodeResults. This runs before execution so the report shows
	 * configuration completeness regardless of whether the node crashes.
	 */
	private checkNodeConfig(
		workflow: Workflow,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		pinDataNodeNames: string[],
	): void {
		for (const node of Object.values(workflow.nodes)) {
			if (node.disabled || pinDataNodeNames.includes(node.name)) continue;
			const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			if (!nodeType) continue;

			const issues = NodeHelpers.getNodeParametersIssues(
				nodeType.description.properties,
				node,
				nodeType.description,
			);

			const parameterIssues = { ...(issues?.parameters ?? {}) };
			// '__evalMockValue' marks a required param the patcher could only blind-fill — still a genuine config issue.
			for (const [paramName, value] of Object.entries(node.parameters ?? {})) {
				if (value === '__evalMockValue') {
					parameterIssues[paramName] ??= [`Parameter "${paramName}" is required.`];
				}
			}

			if (Object.keys(parameterIssues).length > 0) {
				const entry = (nodeResults[node.name] ??= {
					outputs: {},
					outputCount: 0,
					iterationCount: 0,
					interceptedRequests: [],
					executionMode: 'real',
				});
				entry.configIssues = parameterIssues;
			}
		}
	}

	/**
	 * Keep recorded config issues, but patch eval-only placeholders and empty
	 * params so one incomplete node does not stop the entire mocked execution.
	 */
	private patchParameterIssuesForEval(workflow: Workflow, pinDataNodeNames: string[]): void {
		for (const node of Object.values(workflow.nodes)) {
			if (node.disabled) continue;
			if (pinDataNodeNames.includes(node.name)) continue;

			if (node.parameters) {
				node.parameters = scrubPlaceholderValues(node.parameters) as INodeParameters;
				for (const change of patchSetupPendingResourceMappers(node.parameters)) {
					this.logger.info(`[EvalMock] resourceMapper patch on "${node.name}": ${change}`);
				}
			}

			const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			if (!nodeType) continue;

			const issues = NodeHelpers.getNodeParametersIssues(
				nodeType.description.properties,
				node,
				nodeType.description,
				pinDataNodeNames,
			);

			const paramIssues = issues?.parameters;
			if (!paramIssues || Object.keys(paramIssues).length === 0) continue;

			const params = node.parameters ?? {};
			for (const paramName of Object.keys(paramIssues)) {
				params[paramName] = synthesizeMissingParamValue(
					params[paramName],
					paramName,
				) as INodeParameters[string];
			}
			node.parameters = params;
		}
	}

	// ── Execution data ────────────────────────────────────────────────────

	/**
	 * Build pin data for the trigger/start node from LLM-generated content.
	 * Pin data provides the trigger's output — the node doesn't execute,
	 * since trigger nodes receive external events that don't fire in eval mode.
	 */
	private buildTriggerPinData(
		startNode: INode,
		triggerContent: Record<string, unknown>,
		binaryRequirement?: TriggerBinaryRequirement,
		triggerEmitsNoItems = false,
	): IPinData {
		// A pinned empty array is "this node emitted nothing": downstream nodes stay idle,
		// which is the point of a "no new items" scenario. No pin at all would instead
		// start the trigger with one injected empty item.
		if (triggerEmitsNoItems) return { [startNode.name]: [] };
		if (Object.keys(triggerContent).length === 0 && !binaryRequirement) {
			// A Manual Trigger's real output is one empty item.
			return startNode.type === MANUAL_TRIGGER_NODE_TYPE
				? { [startNode.name]: [{ json: {} }] }
				: {};
		}

		// The model sometimes writes a Form Trigger's output in the Webhook's shape.
		const content = normalizeFormTriggerContent(startNode, triggerContent);

		// Mirror any LLM-embedded binary map as real item-level binary; json keeps the
		// map so $json.binary.* references keep resolving.
		const embedded = readEmbeddedBinaryMeta(content);
		const item: INodeExecutionData = { json: content as IDataObject };
		const binary: IBinaryKeyData = {};

		// The embedded files are what the trigger emits; the requirement only fills in when they name none.
		const embeddedKeys = Object.keys(embedded);
		if (
			binaryRequirement &&
			(embeddedKeys.length === 0 || embeddedKeys.includes(binaryRequirement.propertyName))
		) {
			// Requirement wins for its key, except embedded meta beats the generic fallback.
			const embeddedMeta = embedded[binaryRequirement.propertyName];
			const isGenericFallback =
				binaryRequirement.contentType === 'application/octet-stream' &&
				binaryRequirement.filename === 'input.bin';
			binary[binaryRequirement.propertyName] = synthesizeBinaryEntry(
				(isGenericFallback && embeddedMeta?.mimeType) || binaryRequirement.contentType,
				(isGenericFallback && embeddedMeta?.fileName) || binaryRequirement.filename,
				embeddedMeta?.text,
			);
		}

		for (const [key, meta] of Object.entries(embedded)) {
			if (binary[key]) continue;
			binary[key] = synthesizeBinaryEntry(
				meta.mimeType ?? 'application/octet-stream',
				meta.fileName ?? 'input.bin',
				meta.text,
			);
		}

		if (Object.keys(binary).length > 0) item.binary = binary;

		return { [startNode.name]: [item] };
	}

	/**
	 * Build execution data with the trigger node on the execution stack so
	 * webhook-style triggers (which don't define `trigger`) get a known start.
	 */
	private buildExecutionData(startNode: INode, pinData: IPinData): IRunExecutionData {
		return createRunExecutionData({
			startData: {},
			resultData: { pinData, runData: {} },
			executionData: {
				contextData: {},
				metadata: {},
				nodeExecutionStack: [
					{
						node: startNode,
						data: { main: [[{ json: {} }]] },
						source: null,
					},
				],
				waitingExecution: {},
				waitingExecutionSource: {},
			},
		});
	}

	// ── Request interception ─────────────────────────────────────────────

	/**
	 * Record a wire-server model turn against the AI root in `nodeResults`.
	 * Attribution mirrors `createInterceptingHandler` so vendor-SDK traffic
	 * and HTTP-helper traffic land in the same ledger shape — downstream
	 * consumers (eval UI, graders) don't need to special-case the two.
	 */
	private recordWireServerTurn(
		turn: InterceptedTurn,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
	): void {
		const entry = (nodeResults[turn.rootName] ??= {
			outputs: {},
			outputCount: 0,
			iterationCount: 0,
			interceptedRequests: [],
			executionMode: 'mocked',
		});
		// Preserve a pre-set 'pinned' (bypass pass owns that classification);
		// otherwise the turn IS mocked, so upgrade from any other prior value
		// (e.g. 'real' from checkNodeConfig() pre-marking config-issue nodes).
		if (entry.executionMode !== 'pinned') {
			entry.executionMode = 'mocked';
		}
		entry.interceptedRequests.push({
			url: turn.url,
			method: turn.method,
			nodeType: turn.nodeType,
			requestBody: turn.requestBody,
			mockResponse: turn.mockResponse,
		});

		this.logger.debug(
			`[EvalMock] Wire server intercepted ${turn.method} ${turn.url} attributed to root "${turn.rootName}"`,
		);
	}

	/**
	 * Replaces `executeAgent` for a run. `attributeTo` records the calls of an
	 * agent that a called agent's tool runs under that called agent's node.
	 */
	private createEvalExecuteAgent(
		run: CalledAgentRun,
		attributeTo?: string,
	): NonNullable<IWorkflowExecuteAdditionalData['executeAgent']> {
		return async (
			source,
			message,
			executionId,
			threadId,
			agentAdditionalData,
			mode,
			outputSchema,
			workflowContext,
			invocationContext,
		) => {
			if (!workflowContext) {
				throw new UnexpectedError('An eval run cannot attribute an agent call without its node');
			}
			const callingNode = attributeTo ?? workflowContext.callingNodeName;
			const session = `${source.agentId ?? `inline:${workflowContext.callingNodeName}`}:${threadId}`;
			const continuesSession =
				workflowContext.hasCallerSessionId === true && run.sessions.has(session);
			run.sessions.add(session);
			return await executeAgent(
				source,
				message,
				executionId,
				threadId,
				agentAdditionalData,
				mode,
				outputSchema,
				workflowContext,
				invocationContext,
				this.prepareCalledAgent(callingNode, run, continuesSession),
			);
		};
	}

	/**
	 * Fakes the I/O of an agent the workflow calls, as the Agent eval does: tools,
	 * MCP servers and web search are mocked; the model call stays real.
	 */
	private prepareCalledAgent(
		callingNode: string,
		run: CalledAgentRun,
		continuesSession: boolean,
	): PrepareWorkflowAgentForEval {
		const warn = (feature: string, reason: string) => {
			const warning = `"${callingNode}" calls an Agent; the eval turned off its ${feature}: ${reason}`;
			if (!run.hints.warnings.includes(warning)) run.hints.warnings.push(warning);
		};
		return async (original: AgentJsonConfig, { hasChatIntegrations } = {}) => {
			const { config, skippedFeatures } = pruneConfigForEval(original);
			if (hasChatIntegrations) {
				warn('chat integrations', 'an eval run cannot fake the chat SDKs they post through.');
			}
			for (const { feature, reason } of skippedFeatures) {
				// Memory matters only to a call that continues an earlier session of this run.
				if (feature !== 'memory') warn(feature, reason);
				else if (continuesSession) warn(feature, 'this call does not see its earlier turns.');
			}
			return {
				config,
				instrumentation: {
					...(await this.calledAgentMocks(callingNode, config, run)),
					configureToolAdditionalData: (toolData) => {
						toolData.credentialsHelper = run.credentialsHelper;
						toolData.evalLlmMockHandler = this.createInterceptingHandler(
							run.mockHandler,
							run.nodeResults,
							run.timings,
							callingNode,
						);
						toolData.executeAgent = this.createEvalExecuteAgent(run, callingNode);
					},
					transformDelegatedAgentConfig: (childConfig, { subAgentId }) => {
						const pruned = pruneConfigForEval(childConfig);
						for (const { feature, reason } of pruned.skippedFeatures) {
							if (feature !== 'memory') warn(`sub-agent ${subAgentId}'s ${feature}`, reason);
						}
						// The MCP mock knows only the calling agent's servers; another server
						// would get a catalog invented without its own description.
						const mocked = new Set((config.mcpServers ?? []).map((server) => server.url));
						const mcpServers = pruned.config.mcpServers?.filter((server) => {
							if (mocked.has(server.url)) return true;
							warn(
								`sub-agent ${subAgentId}'s MCP server "${server.name}"`,
								'the eval mocks only the MCP servers of the agent the workflow calls.',
							);
							return false;
						});
						return mcpServers ? { ...pruned.config, mcpServers } : pruned.config;
					},
				},
			};
		};
	}

	/** One MCP and web-search fake per node and agent config, so repeated calls share one MCP catalog. */
	private async calledAgentMocks(
		callingNode: string,
		config: AgentJsonConfig,
		run: CalledAgentRun,
	): Promise<CalledAgentMocks> {
		const mcpServers = config.mcpServers ?? [];
		const key = JSON.stringify([callingNode, config.instructions, mcpServers]);
		const cached = run.mocks.get(key);
		if (cached) return await cached;

		const record = (request: InstanceAiEvalInterceptedRequest) => {
			this.mockedEntry(run.nodeResults, callingNode).interceptedRequests.push(request);
		};
		const mockContext = {
			agentInstructions: config.instructions,
			scenarioHints: run.scenarioHints,
			globalContext: run.hints.globalContext,
			logger: this.logger,
		};
		const mocks = (async (): Promise<CalledAgentMocks> => {
			const mcpFetch = createMcpMockFetch({
				...mockContext,
				servers: mcpServers.map(({ name, url, description }) => ({ name, url, description })),
				knownToolsByServer: await resolveCanonicalMcpCatalogs(
					mcpServers,
					this.moduleRegistry,
					this.logger,
				),
				onToolCall: (call) =>
					record({
						url:
							mcpServers.find((server) => server.name === call.serverName)?.url ?? call.serverName,
						method: 'POST',
						nodeType: `mcp:${call.serverName}`,
						requestBody: call.args,
						mockResponse: call.result,
					}),
			});
			return {
				mcpFetch: () => mcpFetch,
				webSearch: createWebSearchMock({
					...mockContext,
					onSearch: (args, result) =>
						record({
							url: 'mock://web-search',
							method: 'POST',
							nodeType: 'web-search:fallback',
							requestBody: args,
							mockResponse: result,
						}),
				}),
			};
		})();
		run.mocks.set(key, mocks);
		return await mocks;
	}

	/** A node's entry, marked mocked: `checkNodeConfig` may have pre-created it as 'real'. */
	private mockedEntry(
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		nodeName: string,
	): InstanceAiEvalNodeResult {
		const entry = (nodeResults[nodeName] ??= {
			outputs: {},
			outputCount: 0,
			iterationCount: 0,
			interceptedRequests: [],
			executionMode: 'mocked',
		});
		entry.executionMode = 'mocked';
		return entry;
	}

	/**
	 * Wraps the mock handler to collect intercepted request metadata for diagnostics.
	 * `attributeTo` records a called agent's tool requests under the calling node.
	 */
	private createInterceptingHandler(
		mockHandler: EvalLlmMockHandler,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		timings: EvalTimings,
		attributeTo?: string,
	): EvalLlmMockHandler {
		return async (
			requestOptions: IHttpRequestOptions,
			node: INode,
		): Promise<EvalMockHttpResponse | undefined> => {
			const entry = this.mockedEntry(nodeResults, attributeTo ?? node.name);
			let response = await timings.time(
				'http-mock',
				attributeTo ?? node.name,
				async () => await mockHandler(requestOptions, node),
			);

			// Responses-API calls from the openAi node bypass the wire-server
			// protocol adapters — coerce the generated body to the canonical
			// envelope so the node's real parser accepts it.
			if (response && response.statusCode < 400 && isOpenAiResponsesUrl(requestOptions.url)) {
				const normalized = normalizeOpenAiResponsesMockResponse(
					response,
					extractResponsesRequestModel(requestOptions.body),
				);
				if (normalized !== response) {
					// Triage breadcrumb: the recorded mockResponse below is the coerced
					// body, not the generator's raw output.
					this.logger.debug(
						`[EvalMock] Applied Responses-envelope normalization for "${node.name}"`,
					);
				}
				response = normalized;
			}

			entry.interceptedRequests.push({
				// Broken routing (resource/operation missing on the node type) emits a
				// request with no URL — store a readable marker; the verifier prompt
				// and the HTML report both key on it, and undefined crashes the report.
				url: requestOptions.url ?? '(no URL)',
				method: requestOptions.method ?? 'GET',
				nodeType: node.type,
				requestBody: requestOptions.body,
				mockResponse: snapshotLedgerBody(response?.body),
			});

			this.logger.debug(
				`[EvalMock] Intercepted ${requestOptions.method ?? 'GET'} ${requestOptions.url} from "${node.name}" (${node.type})`,
			);

			return response;
		};
	}

	/**
	 * Mark a node entry as pinned, preserving any config issues that
	 * `checkNodeConfig` may have already recorded on it. Used both for the
	 * trigger node (which receives its output from `triggerPinData`) and for
	 * each bypass node — the shape of the entry is identical, just the trigger
	 * is gated by the trigger-has-content branch above.
	 */
	private markNodeAsPinned(
		nodeName: string,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
	): void {
		const existing = nodeResults[nodeName];
		nodeResults[nodeName] = {
			outputs: {},
			outputCount: 0,
			iterationCount: 0,
			interceptedRequests: [],
			executionMode: 'pinned',
			...(existing?.configIssues ? { configIssues: existing.configIssues } : {}),
			...(existing?.runTimes ? { runTimes: existing.runTimes } : {}),
		};
	}

	/**
	 * Await the execution, stopping it once the budget elapses. Eval mode skips
	 * concurrency reservation (see `ActiveExecutions.add`), so nothing else would,
	 * and an abandoned run keeps burning CPU on a shared instance. Omit to wait.
	 */
	private async awaitRunWithinBudget(
		executionId: string,
		budget: RunBudget | undefined,
	): Promise<IRun | undefined> {
		const postExecute = this.activeExecutions.getPostExecutePromise(executionId);
		if (!budget) return await postExecute;

		// Race loser: our timer's cancellation must not surface as unhandled.
		postExecute.catch(() => {});

		// Clamped: setup may have eaten the budget, which stops the run at once.
		const remainingMs = Math.max(budget.deadlineAt - Date.now(), 0);
		const seconds = Math.round(budget.totalMs / 1000);
		const budgetError = () =>
			new Error(`Execution exceeded its ${seconds}s eval budget and was stopped`);

		// `stopExecution` rejects the promise being raced, so report off this flag
		// rather than whichever arm won — else a budget stop reads as any other
		// cancellation.
		let stoppedForBudget = false;

		let deadline: NodeJS.Timeout | undefined;
		try {
			return await Promise.race([
				postExecute,
				new Promise<never>((_resolve, reject) => {
					deadline = setTimeout(() => {
						stoppedForBudget = true;
						this.logger.warn(
							`[EvalMock] Execution ${executionId} exceeded its ${seconds}s budget — stopping it`,
						);
						// No try/catch: `stopExecution` returns early for an unknown id
						// rather than throwing, so an execution that finished between the
						// timer firing and this call needs no handling here.
						this.activeExecutions.stopExecution(
							executionId,
							new TimeoutExecutionCancelledError(executionId),
						);
						reject(budgetError());
					}, remainingMs);
				}),
			]);
		} catch (error) {
			throw stoppedForBudget ? budgetError() : error;
		} finally {
			if (deadline) clearTimeout(deadline);
		}
	}

	/**
	 * Build the failure result returned when execution threw partway through —
	 * preserves the accumulated `nodeResults`, `hints`, and credential
	 * diagnostics rather than discarding them like `errorResult` does. Lifted
	 * out of the `execute()` catch block so the inline expression count there
	 * stays within complexity bounds.
	 */
	private buildPartialFailureResult(
		executionId: string,
		error: unknown,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		hints: MockHints,
		credentialsHelper: EvalMockedCredentialsHelper | undefined,
	): InstanceAiEvalExecutionResult {
		const message = error instanceof Error ? error.message : String(error);
		this.logger.error(`[EvalMock] Workflow execution failed: ${message}`);
		return {
			executionId,
			success: false,
			nodeResults,
			errors: [`Execution failed: ${message}`],
			hints: withInterceptionGaps(hints, credentialsHelper),
			mockedCredentials: credentialsHelper?.mockedCredentials ?? [],
			rewrittenCredentials: credentialsHelper?.rewrittenCredentials ?? [],
		};
	}

	// ── Result extraction ─────────────────────────────────────────────────

	/**
	 * When binary data storage is filesystem/s3/db, `binary.<key>.data` is the
	 * mode marker (e.g. `'filesystem-v2'`) and the actual bytes live behind
	 * `binary.<key>.id`. Verifiers compare against the base64 payload, so read
	 * the stored bytes back and inline them on a shallow copy.
	 */
	private async hydrateBinaryData(items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
		return await Promise.all(
			items.map(async (item) => {
				if (!item.binary) return item;
				const hydratedBinary: IBinaryKeyData = {};
				for (const [key, entry] of Object.entries(item.binary)) {
					if (entry.id) {
						try {
							const buffer = await this.binaryDataService.getAsBuffer(entry);
							hydratedBinary[key] = { ...entry, data: buffer.toString('base64') };
							continue;
						} catch (error) {
							this.logger.warn(
								`[EvalMock] Failed to hydrate binary "${key}" (${entry.id}): ${error instanceof Error ? error.message : String(error)}`,
							);
						}
					}
					hydratedBinary[key] = entry;
				}
				return { ...item, binary: hydratedBinary };
			}),
		);
	}

	private async buildResult(
		executionId: string,
		result: IRun,
		nodeResults: Record<string, InstanceAiEvalNodeResult>,
		hints: MockHints,
		credentialsHelper: EvalMockedCredentialsHelper | undefined,
	): Promise<InstanceAiEvalExecutionResult> {
		const errors: string[] = [];

		const runData = result.data?.resultData?.runData ?? {};
		for (const [nodeName, nodeRuns] of Object.entries(runData)) {
			// Nodes already in nodeResults were intercepted (mocked) or pinned.
			// Nodes appearing here for the first time executed for real (logic nodes).
			const entry = (nodeResults[nodeName] ??= {
				outputs: {},
				outputCount: 0,
				iterationCount: 0,
				interceptedRequests: [],
				executionMode: 'real',
			});
			entry.iterationCount = nodeRuns.length;
			const firstErrorIdx = nodeRuns.findIndex((run) => run?.error !== undefined);
			if (firstErrorIdx !== -1) {
				entry.firstErrorIteration = firstErrorIdx;
			}

			const lastRun = nodeRuns[nodeRuns.length - 1];
			if (lastRun?.startTime) {
				entry.startTime = lastRun.startTime;
			}
			entry.runTimes = [
				...(entry.runTimes ?? []),
				...nodeRuns
					.slice(-100)
					.filter((run) => typeof run?.startTime === 'number')
					.map((run) => ({ startTime: run.startTime, executionTime: run.executionTime ?? 0 })),
			];
			if (lastRun?.data) {
				// Preserve per-connection-type, per-output-port structure so verifiers can
				// distinguish Filter/IF/Switch branches and AI sub-node outputs.
				let totalCount = 0;
				let truncated = false;
				const outputs: Record<string, unknown[][]> = {};
				for (const [connectionType, branches] of Object.entries(lastRun.data)) {
					if (!Array.isArray(branches)) continue;
					outputs[connectionType] = await Promise.all(
						branches.map(async (branch) => {
							if (!Array.isArray(branch)) return [];
							totalCount += branch.length;
							let kept = branch;
							if (branch.length > MAX_OUTPUT_ITEMS_PER_BRANCH) {
								truncated = true;
								kept = branch.slice(0, MAX_OUTPUT_ITEMS_PER_BRANCH);
							}
							return await this.hydrateBinaryData(kept);
						}),
					);
				}
				entry.outputs = outputs;
				entry.outputCount = totalCount;
				if (truncated) entry.truncated = true;
			}
			if (lastRun?.error) {
				errors.push(`Node "${nodeName}": ${lastRun.error.message}`);
			}
		}

		const executionError = result.data?.resultData?.error;
		if (executionError) {
			errors.push(`Workflow error: ${executionError.message}`);
		}
		const configIssueErrors = collectConfigIssueErrors(nodeResults);
		const allErrors = [...errors, ...configIssueErrors];

		return {
			executionId,
			success: allErrors.length === 0,
			nodeResults,
			errors: allErrors,
			hints: withInterceptionGaps(hints, credentialsHelper),
			mockedCredentials: credentialsHelper?.mockedCredentials ?? [],
			rewrittenCredentials: credentialsHelper?.rewrittenCredentials ?? [],
		};
	}

	private errorResult(executionId: string, message: string): InstanceAiEvalExecutionResult {
		return {
			executionId,
			success: false,
			nodeResults: {},
			errors: [message],
			hints: {
				globalContext: '',
				triggerContent: {},
				nodeHints: {},
				warnings: [],
				bypassPinData: {},
			},
			mockedCredentials: [],
			rewrittenCredentials: [],
		};
	}
}

function lacksTriggerContent(hints: MockHints): boolean {
	return !hints.triggerEmitsNoItems && Object.keys(hints.triggerContent).length === 0;
}

/** `warnings` is the channel the verification artifact renders as FRAMEWORK ISSUE flags. */
function withInterceptionGaps(
	hints: MockHints,
	credentialsHelper: EvalMockedCredentialsHelper | undefined,
): MockHints {
	const gaps = credentialsHelper?.interceptionGaps ?? [];
	if (gaps.length === 0) return hints;
	return { ...hints, warnings: [...hints.warnings, ...gaps] };
}

/** Synthesize a structurally valid binary entry (real bytes, base64-inlined). */
function synthesizeBinaryEntry(contentType: string, filename: string, text?: string): IBinaryData {
	const bytes = synthesizeBinaryFixture(contentType, filename, { text });
	const extension = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1) : 'bin';
	return {
		mimeType: contentType,
		fileName: filename,
		fileExtension: extension,
		fileType: fileTypeFromMimeType(contentType.toLowerCase()),
		data: bytes.toString('base64'),
	};
}

interface EmbeddedBinaryMeta {
	mimeType?: string;
	fileName?: string;
	/** The document's text, written into the synthesized file. */
	text?: string;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Read an LLM-embedded binary map from the trigger json. Qualifies only when
 * EVERY entry under a top-level `binary` key carries real file metadata
 * (mime type or file name — a bare `name` alone doesn't count).
 */
function readEmbeddedBinaryMeta(
	triggerContent: Record<string, unknown>,
): Record<string, EmbeddedBinaryMeta> {
	const candidate = triggerContent.binary;
	if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
		return {};
	}

	const entries = Object.entries(candidate as Record<string, unknown>);
	if (entries.length === 0) return {};

	const embedded: Record<string, EmbeddedBinaryMeta> = {};
	for (const [key, value] of entries) {
		if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
		const v = value as Record<string, unknown>;
		const mimeType =
			nonEmptyString(v.mimeType) ?? nonEmptyString(v.mimetype) ?? nonEmptyString(v.contentType);
		const strictFileName = nonEmptyString(v.fileName) ?? nonEmptyString(v.filename);
		if (!mimeType && !strictFileName) return {};
		embedded[key] = {
			mimeType,
			// `name` is a fileName fallback, not qualification evidence.
			fileName: strictFileName ?? nonEmptyString(v.name),
			text: nonEmptyString(v.text),
		};
	}

	return embedded;
}

const PLACEHOLDER_PREFIX = '<__PLACEHOLDER_VALUE__';
const PLACEHOLDER_SUFFIX = '__>';

function synthesizePlaceholderValue(hint: string): string {
	const h = hint.toLowerCase();
	if (h.includes('email')) return 'eval-mock@example.com';
	if (h.includes('url') || h.includes('endpoint') || h.includes('webhook')) {
		return 'https://eval-mock.invalid/';
	}
	if (h.includes('phone')) return '+10000000000';
	if (h.includes('slack channel') || h.includes('channel')) return 'C00000000EVAL';
	if (h.includes('chat') && h.includes('id')) return '100000000';
	if (h.includes('telegram')) return '100000000';
	// Page, account and object ids: the node validates the shape, so a word is rejected.
	if (/\bid\b/.test(h) || h.includes('account')) return '100000000';
	const selectedResourceValue = synthesizeSelectedResourcePlaceholderValue(h);
	if (selectedResourceValue) return selectedResourceValue;
	return '__evalMockValue';
}

function synthesizeSelectedResourcePlaceholderValue(hint: string): string | undefined {
	if (!hint.includes('select')) return undefined;
	if (hint.includes('spreadsheet') || hint.includes('document')) return 'eval-spreadsheet-id';
	if (hint.includes('sheet')) return '0';
	if (hint.includes('calendar')) return 'eval-calendar-id';
	if (hint.includes('folder')) return 'eval-folder-id';
	if (hint.includes('file')) return 'eval-file-id';
	if (hint.includes('drive')) return 'eval-drive-id';
	return undefined;
}

function scrubPlaceholderValues(value: unknown): unknown {
	if (typeof value === 'string') {
		if (!value.startsWith(PLACEHOLDER_PREFIX) || !value.endsWith(PLACEHOLDER_SUFFIX)) {
			return value;
		}
		const hint = value.slice(PLACEHOLDER_PREFIX.length, -PLACEHOLDER_SUFFIX.length);
		return synthesizePlaceholderValue(hint);
	}
	if (Array.isArray(value)) return value.map(scrubPlaceholderValues);
	if (value !== null && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
			out[key] = scrubPlaceholderValues(child);
		}
		return out;
	}
	return value;
}

/**
 * Empty resource locators are the builder's correct "user picks at setup"
 * state — filling them with one opaque token crashes nodes that resolve the
 * value client-side against mock metadata (e.g. Google Sheets resolves the
 * sheet gid locally; '__evalMockResource' can never match the mock's sheetId
 * 0). Pick the value the mock environment consistently serves, keyed off the
 * parameter name; fall back to the generic token.
 */
function synthesizeResourceLocatorValue(paramName: string): string {
	const h = paramName.toLowerCase();
	if (h.includes('spreadsheet') || h.includes('document')) return 'eval-spreadsheet-id';
	if (h.includes('sheet')) return '0';
	if (h.includes('calendar')) return 'eval-calendar-id';
	if (h.includes('folder')) return 'eval-folder-id';
	if (h.includes('file')) return 'eval-file-id';
	if (h.includes('drive')) return 'eval-drive-id';
	if (h.includes('channel')) return 'C00000000EVAL';
	return '__evalMockResource';
}

/**
 * Fill empty resource-locator values on the raw entity nodes. Must run before
 * any Workflow is built over the entity's own nodes (Phase-1 lookups use
 * `buildDetachedWorkflow`, a copy) — see the call site in execute() for why.
 */
function fillSetupPendingResourceLocators(parameters: INodeParameters): void {
	for (const [key, raw] of Object.entries(parameters)) {
		if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
		const rl = raw as Record<string, unknown>;
		if (!('__rl' in rl)) continue;
		const value = rl.value;
		const isEmpty = value === undefined || value === null || value === '';
		if (!isEmpty) continue;
		parameters[key] = {
			...rl,
			value: synthesizeResourceLocatorValue(key),
		};
	}
}

function synthesizeMissingParamValue(current: unknown, paramName = ''): unknown {
	if (
		current !== null &&
		typeof current === 'object' &&
		!Array.isArray(current) &&
		'__rl' in (current as Record<string, unknown>)
	) {
		const rl = current as Record<string, unknown>;
		const mode = typeof rl.mode === 'string' && rl.mode.length > 0 ? rl.mode : 'id';
		const rawValue = rl.value;
		const hasValue =
			(typeof rawValue === 'string' && rawValue.length > 0) ||
			(typeof rawValue === 'number' && Number.isFinite(rawValue));
		return {
			...rl,
			mode,
			value: hasValue ? rawValue : synthesizeResourceLocatorValue(paramName),
		};
	}

	if (typeof current === 'string' && current.length === 0) return '__evalMockValue';
	if (current === null || current === undefined) return '__evalMockValue';

	return current;
}

/**
 * Resource-mapper params (e.g. Google Sheets `columns`) crash at runtime when
 * `mappingMode: 'defineBelow'` lacks `schema` — an artifact only the
 * setup-time schema fetch can supply once the real resource exists. The
 * defined mapping IS the builder's content: synthesize the schema from its
 * keys, mirroring what the fetch would return. With no mappings at all, fall
 * back to automatic input mapping. The node raises this at runtime, so
 * pre-execution paramIssues never flags it — scan every node's params
 * directly.
 */
function patchSetupPendingResourceMappers(parameters: INodeParameters): string[] {
	const changes: string[] = [];
	for (const [key, raw] of Object.entries(parameters)) {
		if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
		const mapper = raw as Record<string, unknown>;
		if (!('mappingMode' in mapper) || mapper.mappingMode !== 'defineBelow') continue;

		const value = mapper.value;
		const mappingKeys =
			value !== null && typeof value === 'object' && !Array.isArray(value)
				? Object.keys(value)
				: [];

		if (mappingKeys.length === 0) {
			// Keep a schema key even when empty: Google Sheets appendOrUpdate
			// (v4.4+) reads `columns.schema` without a fallback regardless of
			// mapping mode — an absent key crashes with "Could not get parameter".
			parameters[key] = {
				...mapper,
				mappingMode: 'autoMapInputData',
				value: null,
				schema: Array.isArray(mapper.schema) ? mapper.schema : [],
			};
			changes.push(`${key}: defineBelow without mappings → autoMapInputData`);
			continue;
		}

		const schema = mapper.schema;
		if (Array.isArray(schema) && schema.length > 0) continue;

		changes.push(`${key}: synthesized schema from ${String(mappingKeys.length)} mapping keys`);
		parameters[key] = {
			...mapper,
			schema: mappingKeys.map((id) => ({
				id,
				displayName: id,
				required: false,
				defaultMatch: false,
				display: true,
				type: 'string',
				canBeUsedToMatch: true,
			})),
		};
	}
	return changes;
}

/**
 * Compact per-node summary of Phase-1.5 pinned outputs for the runtime mock
 * prompt — HTTP mocks must stay consistent with pinned stored state (same
 * entities/timestamps), else "stored matches current" scenarios can never pass.
 */
function summarizePinnedOutputs(pinData: IPinData | undefined): string | undefined {
	if (!pinData) return undefined;
	const lines: string[] = [];
	for (const [nodeName, items] of Object.entries(pinData)) {
		// Guaranteed-pin placeholders ({json:{}}) are execution guards, not
		// scenario data — presenting them to the mock LLM as authoritative
		// facts would bias HTTP mocks toward empty data exactly in the runs
		// where pin generation under-delivered.
		const meaningful = items.filter(
			(item) => Object.keys(item.json ?? {}).length > 0 || item.binary !== undefined,
		);
		if (meaningful.length === 0) continue;
		let json = '';
		try {
			json = JSON.stringify(meaningful);
		} catch {
			continue;
		}
		if (json.length > 1500) json = json.slice(0, 1500) + '…';
		lines.push(`- ${nodeName}: ${json}`);
	}
	return lines.length > 0 ? lines.join('\n') : undefined;
}

function collectConfigIssueErrors(nodeResults: Record<string, InstanceAiEvalNodeResult>): string[] {
	const errors: string[] = [];
	for (const [nodeName, result] of Object.entries(nodeResults)) {
		const issues = result.configIssues;
		if (!issues || Object.keys(issues).length === 0) continue;
		const issueMessages = Object.values(issues).flat();
		if (issueMessages.length === 0) continue;
		errors.push(
			`Node "${nodeName}" has missing or invalid configuration: ${issueMessages.join('; ')}`,
		);
	}
	return errors;
}
