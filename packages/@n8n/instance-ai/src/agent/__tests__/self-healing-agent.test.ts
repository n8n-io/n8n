import {
	Agent,
	Memory,
	Workspace,
	type BuiltTool,
	type CheckpointStore,
	type ObservationLogObserverMemory,
	type WorkspaceFilesystem,
	type WorkspaceSandbox,
} from '@n8n/agents';
import { DEFAULT_INSTANCE_AI_PERMISSIONS } from '@n8n/api-types';
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';
import { mock } from 'vitest-mock-extended';

import { createSelfHealingAgent } from '../self-healing-agent';
import { getSelfHealingWorkflowEngineSection } from '../workflow-engine-prompt';
import { executeTool, parseToolInput } from '../../__tests__/tool-test-utils';
import type { SelfHealingCandidateVerifier } from '../../self-healing';
import { loadInstanceAiSkills } from '../../skills/skills';
import type { InstanceAiContext, WorkflowDetail } from '../../types';
import type { InstanceAiEventBus } from '../../event-bus';
import { streamAgentRun, type StreamableAgent } from '../../runtime/stream-runner';
import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';

function createContext(): InstanceAiContext {
	return {
		userId: 'actor',
		workflowService: mock<InstanceAiContext['workflowService']>(),
		executionService: mock<InstanceAiContext['executionService']>(),
		credentialService: mock<InstanceAiContext['credentialService']>(),
		nodeService: mock<InstanceAiContext['nodeService']>(),
		dataTableService: mock<InstanceAiContext['dataTableService']>(),
		workflowTemplateService: mock<InstanceAiContext['workflowTemplateService']>(),
		webResearchService: mock<NonNullable<InstanceAiContext['webResearchService']>>(),
		logger: mock<InstanceAiContext['logger']>(),
		permissions: {
			...DEFAULT_INSTANCE_AI_PERMISSIONS,
			runWorkflow: 'always_allow',
			publishWorkflow: 'always_allow',
			createDataTable: 'always_allow',
			mutateDataTableRows: 'always_allow',
		},
	};
}

async function createAgent(
	context = createContext(),
	verifyCandidate = vi.fn<SelfHealingCandidateVerifier>(),
) {
	return await createSelfHealingAgent({
		modelId: new MockLanguageModelV3(),
		context,
		verifyCandidate,
		submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
	});
}

function findTool(tools: BuiltTool[], name: string): BuiltTool {
	const tool = tools.find((candidate) => candidate.name === name);
	if (!tool) throw new Error(`Missing tool: ${name}`);
	return tool;
}

type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer P> ? P : never;

function modelTurn(parts: MockStreamPart[], callsTool = false): MockStreamResult {
	return {
		stream: convertArrayToReadableStream<MockStreamPart>([
			{ type: 'stream-start', warnings: [] },
			...parts,
			{
				type: 'finish',
				finishReason: {
					unified: callsTool ? 'tool-calls' : 'stop',
					raw: callsTool ? 'tool_calls' : 'stop',
				},
				usage: {
					inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
					outputTokens: { total: 5, text: 5, reasoning: 0 },
				},
			},
		]),
	};
}

function outputTurn(output: Record<string, unknown>, toolCallId = 'submit'): MockStreamResult {
	return modelTurn(
		[
			{
				type: 'tool-call',
				toolCallId,
				toolName: 'submit_investigation',
				input: JSON.stringify(output),
			},
		],
		true,
	);
}

describe('createSelfHealingAgent', () => {
	it('runs the factory, read tools, verifier, and stream consumer with a deterministic model', async () => {
		// Keep model pricing requests offline.
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
		const context = createContext();
		vi.mocked(context.executionService.getStatus).mockResolvedValue({
			executionId: 'execution',
			status: 'error',
		});
		const output = {
			outcome: 'fix_ready',
			summary: 'Correct the field mapping'.repeat(4),
			report:
				'**What happened**\n\nThe node used the wrong field.\n\n' +
				'**What changed**\n\nThe proposed mapping passed verification. Nothing has been applied.',
			candidateWorkflowIds: ['workflow'],
		};
		const turns = [
			modelTurn(
				[
					{
						type: 'tool-call',
						toolCallId: 'read',
						toolName: DOMAIN_TOOL_IDS.GET_EXECUTION,
						input: JSON.stringify({ executionId: 'execution' }),
					},
				],
				true,
			),
			modelTurn(
				[
					{
						type: 'tool-call',
						toolCallId: 'verify',
						toolName: 'verify_candidate',
						input: JSON.stringify({
							workflowId: output.candidateWorkflowIds[0],
							filePath: 'src/workflows/candidate.workflow.ts',
						}),
					},
				],
				true,
			),
			outputTurn(output),
		];
		const model = new MockLanguageModelV3({
			doStream: async () => {
				const turn = turns.shift();
				if (!turn) throw new Error('Unexpected model call');
				return turn;
			},
		});
		const verifyCandidate = vi
			.fn<SelfHealingCandidateVerifier>()
			.mockResolvedValue({ valid: true });
		const submitInvestigation = vi.fn().mockReturnValue({ accepted: true });
		const agent = await createSelfHealingAgent({
			context,
			modelId: model,
			verifyCandidate,
			submitInvestigation,
		});
		const eventBus = mock<InstanceAiEventBus>();
		const signal = new AbortController().signal;
		const result = await streamAgentRun(
			agent as unknown as StreamableAgent,
			'Investigate the supplied failure.',
			{
				maxIterations: 5,
				abortSignal: signal,
				recoverUsageOnAbort: true,
				persistence: { threadId: 'internal-thread', resourceId: 'ia-self-healing:actor' },
			},
			{
				threadId: 'internal-thread',
				runId: 'run',
				agentId: 'self-healing',
				signal,
				eventBus,
				logger: context.logger,
			},
		);

		expect(result.status).toBe('completed');
		expect(model.doStreamCalls).toHaveLength(3);
		expect(submitInvestigation).toHaveBeenCalledExactlyOnceWith({
			...output,
			summary: output.summary.slice(0, 80),
		});
		expect(result.finishReason).toBe('stop');
		expect(context.executionService.getStatus).toHaveBeenCalledWith('execution');
		expect(verifyCandidate).toHaveBeenCalledTimes(1);
		expect(turns).toHaveLength(0);

		const persistence = { threadId: 'internal-thread', resourceId: 'ia-self-healing:actor' };
		turns.push(outputTurn(output));
		const continued = await agent.stream('Continue the investigation.', { persistence });
		await continued.stream.pipeTo(new WritableStream());
		expect(JSON.stringify(model.doStreamCalls.at(-1)?.prompt)).toContain(
			output.summary.slice(0, 80),
		);

		const nextAgent = await createSelfHealingAgent({
			context,
			modelId: model,
			verifyCandidate,
			submitInvestigation,
		});
		turns.push(outputTurn(output));
		const fresh = await nextAgent.stream('Investigate another failure.', { persistence });
		await fresh.stream.pipeTo(new WritableStream());
		expect(model.doStreamCalls).toHaveLength(5);
		expect(JSON.stringify(model.doStreamCalls.at(-1)?.prompt)).not.toContain(
			output.summary.slice(0, 80),
		);
	});

	it('stores the investigation and its checkpoints in the supplied stores', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
		const memory = new Memory().storage('memory').build().memory as ObservationLogObserverMemory;
		const checkpointStore = mock<CheckpointStore>();
		const output = {
			outcome: 'could_not_fix',
			summary: 'No fix found',
			report: 'No changes were made.',
			candidateWorkflowIds: [],
		};
		const model = new MockLanguageModelV3({
			doStream: [outputTurn(output), outputTurn(output, 'retry')],
		});
		const agent = await createSelfHealingAgent({
			context: createContext(),
			modelId: model,
			verifyCandidate: vi.fn(),
			submitInvestigation: vi
				.fn()
				.mockReturnValueOnce({ accepted: false, error: 'Try again.' })
				.mockReturnValue({ accepted: true }),
			persistence: { memory, checkpointStore },
		});
		const { stream } = await agent.stream('Investigate execution 42.', {
			stepCheckpoints: true,
			persistence: { threadId: 'internal-thread', resourceId: 'ia-self-healing:actor' },
		});
		await stream.pipeTo(new WritableStream());

		expect(JSON.stringify(await memory.getMessages('internal-thread'))).toContain(
			'Investigate execution 42.',
		);
		expect(checkpointStore.save).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ status: 'running' }),
		);
	});

	it('lets the model correct invalid and unverified submissions before ending the turn', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
		const output = {
			outcome: 'fix_ready',
			summary: 'Repair',
			report: 'Changed the mapping.',
			candidateWorkflowIds: ['workflow'],
		};
		const model = new MockLanguageModelV3({
			doStream: [
				outputTurn({ ...output, candidateWorkflowIds: [] }, 'invalid'),
				outputTurn(output),
				outputTurn({ ...output, outcome: 'needs_you', candidateWorkflowIds: [] }, 'corrected'),
			],
		});
		const submitInvestigation = vi
			.fn()
			.mockReturnValueOnce({ accepted: false, error: 'Verify the workflow first.' })
			.mockReturnValue({ accepted: true });
		const agent = await createSelfHealingAgent({
			context: createContext(),
			modelId: model,
			verifyCandidate: vi.fn(),
			submitInvestigation,
		});
		const { stream } = await agent.stream('Investigate.', { maxIterations: 4 });
		await stream.pipeTo(new WritableStream());
		expect(model.doStreamCalls).toHaveLength(3);
		expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain('Verify the workflow first.');
		expect(submitInvestigation).toHaveBeenCalledTimes(2);
		expect(submitInvestigation).toHaveBeenLastCalledWith(
			expect.objectContaining({ outcome: 'needs_you' }),
		);
	});

	it('sends model calls through the given transport', async () => {
		const setModelFetch = vi.spyOn(Agent.prototype, 'modelFetch');
		const modelFetch = vi.fn();

		await createSelfHealingAgent({
			modelId: new MockLanguageModelV3(),
			context: createContext(),
			verifyCandidate: vi.fn(),
			submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
			modelFetch,
		});

		expect(setModelFetch).toHaveBeenCalledWith(modelFetch);
		setModelFetch.mockRestore();
	});

	it('sets the output token limit on the agent', async () => {
		const setMaxOutputTokens = vi.spyOn(Agent.prototype, 'maxOutputTokens');

		await createSelfHealingAgent({
			modelId: new MockLanguageModelV3(),
			context: createContext(),
			verifyCandidate: vi.fn(),
			submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
			maxOutputTokens: 20_000,
		});

		expect(setMaxOutputTokens).toHaveBeenCalledWith(20_000);
		setMaxOutputTokens.mockRestore();
	});

	it('names its model calls only when request labels are on', async () => {
		const setFunctionId = vi.spyOn(Agent.prototype, 'functionId');
		const options = {
			modelId: new MockLanguageModelV3(),
			context: createContext(),
			verifyCandidate: vi.fn(),
			submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
		};

		await createSelfHealingAgent(options);
		expect(setFunctionId).not.toHaveBeenCalled();

		await createSelfHealingAgent({ ...options, requestLabels: true });
		expect(setFunctionId).toHaveBeenCalledWith('instance-ai.self-healing');
		setFunctionId.mockRestore();
	});

	it('restricts the final SDK tools and includes the investigation prompt', async () => {
		const context = createContext();
		context.workspace = new Workspace({
			filesystem: mock<WorkspaceFilesystem>({ status: 'ready', basePath: '/workspace' }),
			sandbox: mock<WorkspaceSandbox>({ status: 'running' }),
		});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
		const model = new MockLanguageModelV3({
			doStream: async () =>
				outputTurn({
					outcome: 'could_not_fix',
					summary: 'No fix found',
					report: 'No changes were made.',
					candidateWorkflowIds: [],
				}),
		});
		const agent = await createSelfHealingAgent({
			context,
			modelId: model,
			verifyCandidate: vi.fn<SelfHealingCandidateVerifier>(),
			submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
		});
		const { stream } = await agent.stream('Investigate the failed execution.');
		await stream.pipeTo(new WritableStream());
		expect(model.doStreamCalls).toHaveLength(1);
		const request = model.doStreamCalls[0];
		expect(request.responseFormat?.type).not.toBe('json');
		const instructions = request.prompt
			.filter((message) => message.role === 'system')
			.map((message) => message.content)
			.join('\n');

		expect(request.tools?.map((tool) => tool.name).sort()).toEqual(
			[
				DOMAIN_TOOL_IDS.GET_WORKFLOW,
				DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE,
				DOMAIN_TOOL_IDS.LIST_EXECUTIONS,
				DOMAIN_TOOL_IDS.GET_EXECUTION,
				DOMAIN_TOOL_IDS.DEBUG_EXECUTION,
				DOMAIN_TOOL_IDS.GET_EXECUTION_NODE_OUTPUT,
				DOMAIN_TOOL_IDS.GET_RESOLVED_NODE_PARAMETERS,
				DOMAIN_TOOL_IDS.LIST_DATA_TABLES,
				DOMAIN_TOOL_IDS.GET_DATA_TABLE_SCHEMA,
				DOMAIN_TOOL_IDS.QUERY_DATA_TABLE,
				DOMAIN_TOOL_IDS.SEARCH_NODES,
				DOMAIN_TOOL_IDS.GET_NODE_TYPES,
				DOMAIN_TOOL_IDS.N8N_DOCS,
				DOMAIN_TOOL_IDS.RESEARCH,
				'verify_candidate',
				'submit_investigation',
				'workspace_read_file',
				'workspace_read_files',
				'workspace_read_tool_result',
				'workspace_write_file',
				'workspace_edit_files',
				'workspace_str_replace_file',
				'workspace_execute_command',
			].sort(),
		);
		expect(instructions).toContain('# Self-healing');
		expect(instructions).toContain('knowledge-base/reference/workflow-sdk-language.md');
		expect(instructions).toContain('Filesystem access is scoped to `/workspace`');
		expect(instructions).toContain('execute commands in the workspace');
		expect(agent.hasCheckpointStorage()).toBe(true);
		expect(agent.snapshot.hasObservationalMemory).toBe(false);
		expect(await loadInstanceAiSkills().loadSkill('self-healing')).toBeNull();
	});

	it('adds the engine section only with the engine-v2 module', async () => {
		const setInstructions = vi.spyOn(Agent.prototype, 'instructions');
		const instructionsFor = async (engineSetup?: InstanceAiContext['engineSetup']) => {
			setInstructions.mockClear();
			await createAgent({ ...createContext(), engineSetup });
			return setInstructions.mock.calls[0][0];
		};

		const withoutSetup = await instructionsFor();
		const withoutModule = await instructionsFor({
			engineV2Available: false,
			newWorkflowEngine: 'v1',
		});
		const engineSetup = { engineV2Available: true, newWorkflowEngine: 'v2' } as const;
		const withModule = await instructionsFor(engineSetup);
		setInstructions.mockRestore();

		expect(withoutModule).toBe(withoutSetup);
		expect(withoutSetup).not.toContain('## Workflow Engine');
		expect(withModule).toBe(
			`${withoutSetup}\n\n${getSelfHealingWorkflowEngineSection(engineSetup)}`,
		);
	});

	it('does not declare workflow tools that change a workflow', async () => {
		const names = (await createAgent()).declaredTools.map((tool) => tool.name);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.RUN_WORKFLOW);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.RUN_WORKFLOW_STEP);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.STOP_EXECUTION);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.CHANGE_DATA_TABLES);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.PUBLISH_WORKFLOW);
		expect(names).not.toContain(DOMAIN_TOOL_IDS.SETUP_WORKFLOW);
	});

	it('keeps execution reads and adapter access checks', async () => {
		const context = createContext();
		vi.mocked(context.executionService.getStatus).mockResolvedValue({
			executionId: 'execution',
			status: 'error',
		});
		const tool = findTool(
			(await createAgent(context)).declaredTools,
			DOMAIN_TOOL_IDS.GET_EXECUTION,
		);
		await expect(executeTool(tool, { executionId: 'execution' })).resolves.toMatchObject({
			status: 'error',
		});
		vi.mocked(context.executionService.getStatus).mockRejectedValue(new Error('Access denied'));
		await expect(executeTool(tool, { executionId: 'other' })).rejects.toThrow('Access denied');
	});

	it('keeps the candidate unchanged when a live workflow is read as source', async () => {
		const context = createContext();
		const candidatePath = 'self-healing/candidate.workflow.ts';
		const files = new Map([[candidatePath, 'edited candidate']]);
		const filesystem = mock<WorkspaceFilesystem>({ status: 'ready', basePath: '/workspace' });
		filesystem.readFile.mockImplementation(async (path) => {
			const content = files.get(path);
			if (content === undefined) throw new Error('File not found');
			return content;
		});
		filesystem.writeFile.mockImplementation(async (path, content) => {
			files.set(path, typeof content === 'string' ? content : content.toString());
		});
		context.workspace = new Workspace({ filesystem });
		vi.mocked(context.workflowService.get).mockResolvedValue(
			mock<WorkflowDetail>({
				id: 'workflow',
				name: 'Live workflow',
				versionId: 'current',
				checksum: 'current',
			}),
		);
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			id: 'workflow',
			name: 'Live workflow',
			nodes: [],
			connections: {},
			settings: { executionOrder: 'v1' },
		});
		const tool = findTool(
			(await createAgent(context)).declaredTools,
			DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE,
		);
		const result = await executeTool(tool, { workflowId: 'workflow' });

		expect(result).toMatchObject({
			filePath: 'src/workflows/live-workflow.workflow.ts',
			status: 'written',
		});
		expect(result.note).toContain('verify_candidate');
		expect(result.note).not.toContain(DOMAIN_TOOL_IDS.BUILD_WORKFLOW);
		expect(tool.description).toContain('verify_candidate');
		expect(tool.description).not.toContain(DOMAIN_TOOL_IDS.BUILD_WORKFLOW);
		expect(files.get(candidatePath)).toBe('edited candidate');
	});

	it('permits data table reads through the existing service', async () => {
		const context = createContext();
		vi.mocked(context.dataTableService.list).mockResolvedValue([]);
		vi.mocked(context.dataTableService.getSchema).mockResolvedValue([]);
		vi.mocked(context.dataTableService.queryRows).mockResolvedValue({
			count: 1,
			data: [{ id: 1, status: 'ready' }],
		});
		const tools = (await createAgent(context)).declaredTools;
		const tool = (name: string) => findTool(tools, name);
		await expect(executeTool(tool(DOMAIN_TOOL_IDS.LIST_DATA_TABLES), {})).resolves.toEqual({
			tables: [],
		});
		await expect(
			executeTool(tool(DOMAIN_TOOL_IDS.GET_DATA_TABLE_SCHEMA), { dataTableId: 'table' }),
		).resolves.toMatchObject({ columns: [] });
		await expect(
			executeTool(tool(DOMAIN_TOOL_IDS.QUERY_DATA_TABLE), { dataTableId: 'table', limit: 1 }),
		).resolves.toMatchObject({ count: 1, data: [{ id: 1, status: 'ready' }] });
	});

	it('tells the agent to report a restricted node type, because it cannot ask the user', async () => {
		const context = createContext();
		const reason = 'Node type "n8n-nodes-base.slack" is blocked by an instance policy';
		const violation = {
			kind: 'node-type-unavailable',
			checkId: 'node-type-availability',
			message: reason,
			subject: 'n8n-nodes-base.slack',
			subjectType: 'nodeType',
			scope: 'instance',
			optInAvailable: false,
		} as const;
		const slack = { name: 'n8n-nodes-base.slack', displayName: 'Slack', violation };
		vi.mocked(context.nodeService.listSearchable).mockResolvedValue([]);
		vi.mocked(context.nodeService.listRestrictedNodes!).mockResolvedValue([slack]);
		vi.mocked(context.nodeService.getNodeTypeDefinition!).mockResolvedValue({
			content: 'export interface SlackV2Params {}',
			version: 'v2',
			unavailable: reason,
		});
		const tools = (await createAgent(context)).declaredTools;
		const tool = (name: string) => findTool(tools, name);
		const reportStep = expect.not.stringMatching(/ask_user|call_tool/);

		await expect(
			executeTool(tool(DOMAIN_TOOL_IDS.SEARCH_NODES), { query: 'slack' }),
		).resolves.toMatchObject({
			restrictedMatches: [{ name: 'n8n-nodes-base.slack', displayName: 'Slack' }],
			violations: [violation],
			nextStep: reportStep,
		});
		await expect(
			executeTool(tool(DOMAIN_TOOL_IDS.GET_NODE_TYPES), { nodeTypes: ['n8n-nodes-base.slack'] }),
		).resolves.toEqual({
			definitions: [
				{
					nodeType: 'n8n-nodes-base.slack',
					content: '',
					unavailable: reason,
					nextStep: reportStep,
				},
			],
			violations: [violation],
		});
	});

	it('runs research when policy permits it', async () => {
		const context = createContext();
		context.permissions = {
			...DEFAULT_INSTANCE_AI_PERMISSIONS,
			webSearch: 'always_allow',
			fetchUrl: 'always_allow',
		};
		vi.mocked(context.webResearchService!.search!).mockResolvedValue({
			query: 'API docs',
			results: [],
		});
		vi.mocked(context.webResearchService!.fetchUrl).mockResolvedValue({
			url: 'https://example.com',
			finalUrl: 'https://example.com',
			title: 'Docs',
			content: 'Reference',
			contentLength: 9,
			truncated: false,
		});
		const tool = findTool((await createAgent(context)).declaredTools, DOMAIN_TOOL_IDS.RESEARCH);
		const suspend = vi.fn();
		const toolContext = { suspend };
		await expect(
			executeTool(tool, { action: 'web-search', query: 'API docs' }, toolContext),
		).resolves.toMatchObject({ results: [] });
		await expect(
			executeTool(tool, { action: 'fetch-url', url: 'https://example.com' }, toolContext),
		).resolves.toMatchObject({ title: 'Docs' });
		expect(suspend).not.toHaveBeenCalled();
	});

	it.each([{}, { triggerNodeName: 'Incoming Order', inputData: { body: { price: '12' } } }])(
		'passes candidate input and the host abort signal to the verifier (%#)',
		async (options) => {
			const verifyCandidate = vi
				.fn<SelfHealingCandidateVerifier>()
				.mockResolvedValue({ valid: true });
			const controller = new AbortController();
			const agent = await createSelfHealingAgent({
				context: createContext(),
				modelId: new MockLanguageModelV3(),
				verifyCandidate,
				submitInvestigation: vi.fn().mockReturnValue({ accepted: true }),
				abortSignal: controller.signal,
			});
			const tool = findTool(agent.declaredTools, 'verify_candidate');
			const input = {
				workflowId: 'workflow',
				filePath: 'src/workflows/candidate.workflow.ts',
				validationOnly: true,
				...options,
			};
			expect(parseToolInput(tool, input).success).toBe(true);
			expect(parseToolInput(tool, { ...input, triggerNodeName: '' }).success).toBe(false);
			expect(parseToolInput(tool, { ...input, workflowId: undefined }).success).toBe(false);
			expect(parseToolInput(tool, { ...input, projectId: 'other' }).success).toBe(false);
			await expect(executeTool(tool, input)).resolves.toEqual({ valid: true });
			expect(verifyCandidate).toHaveBeenCalledWith(input, controller.signal);
			controller.abort();
			await expect(executeTool(tool, input)).rejects.toThrow();
			expect(verifyCandidate).toHaveBeenCalledTimes(1);
		},
	);
});
