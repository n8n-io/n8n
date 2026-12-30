import * as AgentsRuntime from '@n8n/agents';
import type { AgentSnapshot, BuiltProviderTool, BuiltTool, ToolDescriptor } from '@n8n/agents';
import {
	AI_GATEWAY_MANAGED_TAG,
	AgentJsonConfigSchema,
	RunnableAgentJsonConfigSchema,
	SUB_AGENT_TASK_DIFFICULTIES,
	type AgentJsonConfig,
} from '@n8n/api-types';
import { MockLanguageModelV3 } from 'ai/test';
import type { JSONSchema7 } from 'json-schema';
import { UserError } from '@n8n/errors';

import { buildFromJson, buildProviderToolsForModel } from '../json-config/from-json-config';
import type { BuildFromJsonOptions, ToolExecutor } from '../json-config/from-json-config';
import { buildVectorStore } from '@/modules/knowledge/vector-stores/factory';

const { getCachedCatalog } = vi.hoisted(() => ({ getCachedCatalog: vi.fn() }));
vi.mock('@n8n/agents/catalog', () => ({ getCachedCatalog }));

vi.mock('@/modules/knowledge/vector-stores/factory', () => ({
	buildVectorStore: vi.fn(),
}));

type EmbeddingProviderOpts = {
	apiKey?: string;
	baseURL?: string;
};

vi.mock('@ai-sdk/openai', () => ({
	createOpenAI: (opts?: EmbeddingProviderOpts) =>
		Object.assign(
			(model: string) => ({
				provider: 'openai',
				modelId: model,
				apiKey: opts?.apiKey,
				baseURL: opts?.baseURL,
				specificationVersion: 'v3',
			}),
			{
				embeddingModel: (model: string) => ({
					provider: 'openai',
					modelId: model,
					apiKey: opts?.apiKey,
					baseURL: opts?.baseURL,
					specificationVersion: 'v2',
				}),
			},
		),
}));

// ---------------------------------------------------------------------------
// buildFromJson() tests
// ---------------------------------------------------------------------------

describe('sub-agent difficulty contract', () => {
	it('keeps persisted config difficulties aligned with the agents SDK', () => {
		expect(SUB_AGENT_TASK_DIFFICULTIES).toEqual(AgentsRuntime.SUB_AGENT_TASK_DIFFICULTIES);
	});
});

describe('buildFromJson()', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const makeConfig = (overrides: Partial<AgentJsonConfig> = {}): AgentJsonConfig => ({
		name: 'test-agent',
		model: 'anthropic/claude-sonnet-5-5',
		credential: 'my-anthropic-key',
		instructions: 'You are a test agent.',
		...overrides,
	});

	const makeMockToolExecutor = (): ToolExecutor => ({
		executeTool: vi.fn().mockResolvedValue({ result: 'tool result' }),
		executeToMessage: vi.fn().mockResolvedValue(undefined),
	});

	const makeMockCredentialProvider = (model = '') => {
		const isVertex = model.startsWith('google-vertex/');
		return {
			resolve: vi.fn().mockResolvedValue(
				isVertex
					? {
							projectId: 'test-project',
							region: 'global',
							email: 'test@example.com',
							privateKey: 'test-key',
						}
					: { apiKey: 'test-api-key' },
			),
			list: vi
				.fn()
				.mockResolvedValue(
					isVertex
						? [{ id: 'my-anthropic-key', name: 'Test Vertex', type: 'googleVertexAiApi' }]
						: [],
				),
		};
	};

	const makeToolDescriptor = (overrides: Partial<ToolDescriptor> = {}): ToolDescriptor => ({
		name: 'search',
		description: 'Search the web',
		systemInstruction: null,
		inputSchema: { type: 'object', properties: { query: { type: 'string' } } } as JSONSchema7,
		outputSchema: null,
		hasSuspend: false,
		hasResume: false,
		hasToMessage: false,
		requireApproval: false,
		providerOptions: null,
		...overrides,
	});

	const getMemoryConfig = (agent: unknown) =>
		(
			agent as {
				memoryConfig?: {
					observationLog?: {
						renderTokenBudget?: number;
					};
					observationalMemory?: {
						observerThresholdTokens?: number;
						reflectorThresholdTokens?: number;
						observationLogTailLimit?: number;
						lockTtlMs?: number;
						windowShares?: { maxContextWindowTokens?: number };
						observe?: unknown;
						reflect?: unknown;
					};
					episodicMemory?: {
						topK?: number;
						maxEntriesPerRun?: number;
						embedder?: unknown;
						embeddingModel?: string;
						embeddingProviderOptions?: {
							apiKey?: string;
							baseURL?: string;
						};
						consolidate?: unknown;
					};
					titleGeneration?: {
						sync?: boolean;
					};
				};
			}
		).memoryConfig;

	const getProviderToolNames = (agent: unknown): string[] =>
		(
			agent as {
				providerTools?: BuiltProviderTool[];
			}
		).providerTools?.map((tool) => tool.name) ?? [];

	const getProviderTool = (agent: unknown, name: string): BuiltProviderTool | undefined =>
		(
			agent as {
				providerTools?: BuiltProviderTool[];
			}
		).providerTools?.find((tool) => tool.name === name);

	const getLocalToolNames = (agent: unknown): string[] => {
		const a = agent as { tools?: BuiltTool[]; deferredTools?: BuiltTool[] };
		return [...(a.tools ?? []), ...(a.deferredTools ?? [])].map((tool) => tool.name);
	};

	const getDefaultExecutionOptions = (agent: unknown) =>
		(agent as { defaultExecutionOptions?: { maxIterations?: number } }).defaultExecutionOptions;

	const makeMockMemoryFactory = () => vi.fn();

	const makeMockMemoryBackend = () => ({
		getThread: vi.fn(),
		saveThread: vi.fn(),
		deleteThread: vi.fn(),
		getMessages: vi.fn().mockResolvedValue([]),
		saveMessages: vi.fn(),
		deleteMessages: vi.fn(),
		commitObservationLogBatch: vi.fn(),
		appendObservationLogEntries: vi.fn(),
		getActiveObservationLog: vi.fn(),
		getObservationLog: vi.fn(),
		dropObservationLogEntries: vi.fn(),
		supersedeObservationLogEntries: vi.fn(),
		applyObservationLogReflection: vi.fn(),
		getMessagesForObservationScope: vi.fn(),
		getCursor: vi.fn(),
		setCursor: vi.fn(),
		getResumeState: vi.fn(),
		saveResumeState: vi.fn(),
		acquireObservationLogTaskLock: vi.fn(),
		releaseObservationLogTaskLock: vi.fn(),
		episodic: {
			saveEntryWithSources: vi.fn(),
			searchEntries: vi.fn(),
			getEntrySources: vi.fn(),
			applyReflection: vi.fn(),
			getCursor: vi.fn(),
			setCursor: vi.fn(),
		},
		describe: vi
			.fn()
			.mockReturnValue({ name: 'n8n', constructorName: 'N8nMemory', connectionParams: null }),
		close: vi.fn(),
	});

	it('sets name, model, and instructions', async () => {
		const agent = await buildFromJson(
			makeConfig({ name: 'Prodigy' }),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const snap: AgentSnapshot = agent.snapshot;

		expect(snap.name).toBe('Prodigy');
		expect(snap.model.provider).toBe('anthropic');
		expect(snap.model.name).toBe('claude-sonnet-5-5');
		// AGENT-1663: The agent needs its name even if the authored instructions omit it.
		expect(snap.instructions).toBe('Your name is "Prodigy".\n\nYou are a test agent.');
	});

	it('appends the self-modification policy only for the preview chat', async () => {
		const build = async (previewChat?: boolean) =>
			(
				await buildFromJson(
					makeConfig(),
					{},
					{
						toolExecutor: makeMockToolExecutor(),
						credentialProvider: makeMockCredentialProvider(),
						memoryFactory: makeMockMemoryFactory(),
						previewChat,
					},
				)
			).snapshot.instructions ?? '';

		const preview = await build(true);
		expect(preview).toContain('Your name is "test-agent".\n\nYou are a test agent.');
		expect(preview).toContain('Preview chat policy');
		expect(preview).toContain('including your own setup, only through your tools');
		expect(preview).not.toContain('you have no tool that can');
		expect(await build(false)).not.toContain('Preview chat policy');
		expect(await build()).not.toContain('Preview chat policy');
	});

	it('handles multi-slash model string for aggregator providers', async () => {
		const agent = await buildFromJson(
			makeConfig({ model: 'openrouter/amazon/nova-micro-v1' }),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		const snap: AgentSnapshot = agent.snapshot;
		// Provider is always everything before the FIRST slash.
		expect(snap.model.provider).toBe('openrouter');
		// Model name is everything after the first slash, including any further slashes.
		expect(snap.model.name).toBe('amazon/nova-micro-v1');
	});

	it('uses a model from the options in place of the model and credential of the config', async () => {
		const credentialProvider = makeMockCredentialProvider();

		const agent = await buildFromJson(
			makeConfig({ model: '', credential: undefined }),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: makeMockMemoryFactory(),
				model: { id: 'openai/gpt-4o', apiKey: 'host-key' },
			},
		);

		expect(agent.snapshot.model).toMatchObject({ provider: 'openai', name: 'gpt-4o' });
		expect(credentialProvider.resolve).not.toHaveBeenCalled();
	});

	it('handles single-part model string (no slash)', async () => {
		const agent = await buildFromJson(
			makeConfig({ model: 'claude-sonnet-5-5' }),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		const snap: AgentSnapshot = agent.snapshot;
		expect(snap.model.provider).toBeNull();
		expect(snap.model.name).toBe('claude-sonnet-5-5');
	});

	it('executes a custom tool handler and message transform', async () => {
		const descriptor = makeToolDescriptor({
			name: 'my_search',
			hasToMessage: true,
			outputTrust: 'untrusted',
		});
		const config = makeConfig({ tools: [{ type: 'custom', id: 'search_tool' }] });
		const rawOutput = { matches: ['first', 'second'] };
		const toolExecutor: ToolExecutor = {
			executeTool: async () => rawOutput,
			executeToMessage: async (_toolName, output) => ({
				role: 'assistant',
				content: [{ type: 'text', text: JSON.stringify(output) }],
			}),
		};

		const agent = await buildFromJson(
			config,
			{ search_tool: descriptor },
			{
				toolExecutor,
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const tool = agent.declaredTools.find(({ name }) => name === 'my_search');
		if (!tool?.handler || !tool.toMessage) throw new Error('Expected custom tool transforms');
		expect(tool.outputTrust).toBe('untrusted');

		const output = await tool.handler({ query: 'n8n' }, {} as never);

		expect(output).toEqual(rawOutput);
		expect(await tool.toMessage(output)).toEqual({
			role: 'assistant',
			content: [{ type: 'text', text: '{"matches":["first","second"]}' }],
		});
	});

	it('wires attached skills through the shared runtime skill loader without inlining bodies', async () => {
		const config = makeConfig({
			skills: [{ type: 'skill', id: 'skill_0Ab9ZkLm3Pq7Xy2N' }],
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				skills: {
					skill_0Ab9ZkLm3Pq7Xy2N: {
						name: 'Summarize notes',
						description: 'Use for meeting notes and transcripts',
						instructions: 'Extract decisions and action items.',
					},
				},
			},
		);

		const instructions = agent.snapshot.instructions ?? '';
		expect(instructions).toContain('You are a test agent.');
		expect(instructions).not.toContain('Extract decisions and action items.');
		expect(agent.snapshot.tools.some((tool) => tool.name === 'agent-context')).toBe(false);
		expect(agent.snapshot.tools.some((tool) => tool.name === 'load_skill')).toBe(true);
	});

	// Agents can no longer disable a skill. The schema strips a stale `enabled: false`, so the
	// runtime loads every ref it gets. Disabled refs are detached before they reach it.
	it('loads a skill whose ref still says enabled: false', async () => {
		const config = AgentJsonConfigSchema.parse(
			makeConfig({
				skills: [{ type: 'skill', id: 'summarize_notes', enabled: false } as never],
			}),
		);
		expect(config.skills).toEqual([{ type: 'skill', id: 'summarize_notes' }]);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				skills: {
					summarize_notes: {
						name: 'Summarize notes',
						description: 'Use for meeting notes and transcripts',
						instructions: 'Extract decisions and action items.',
					},
				},
			},
		);

		expect(agent.snapshot.tools.some((tool) => tool.name === 'load_skill')).toBe(true);
	});

	it('wires load_skill for attached skills and returns the selected skill body on demand', async () => {
		const config = makeConfig({
			skills: [{ type: 'skill', id: 'summarize_notes' }],
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				skills: {
					summarize_notes: {
						name: 'Summarize notes',
						description: 'Use for meeting notes and transcripts',
						instructions: 'Extract decisions and action items.',
						allowedTools: ['load_workflow'],
						references: [
							{
								path: 'reference/degraded/guide.md',
								content: '# Guide',
							},
							{ path: 'assets/logo.png', content: 'AP8=', isBinary: true },
						],
					},
					unused_skill: {
						name: 'Unused skill',
						description: 'This is not attached',
						instructions: 'This should not load.',
					},
				},
			},
		);

		const loadSkill = agent.declaredTools.find((t) => t.name === 'load_skill');
		expect(loadSkill?.description).not.toContain('Summarize notes');
		expect(loadSkill?.systemInstruction).toBeUndefined();

		const loaded = (await loadSkill!.handler?.({ skillId: 'summarize_notes' }, {})) as {
			type?: string;
			value?: { type: string; text: string }[];
		};
		expect(loaded.type).toBe('content');
		const loadedText = (loaded.value ?? []).map((part) => part.text).join('\n');
		expect(loadedText).toContain('[Skill: "Summarize notes"]');
		expect(loadedText).toContain('Extract decisions and action items.');
		expect(loadedText).toContain('filePath: "reference/degraded/guide.md"');

		await expect(
			loadSkill!.handler?.(
				{ skillId: 'summarize_notes', filePath: './reference/degraded/guide.md' },
				{},
			),
		).resolves.toMatchObject({
			ok: true,
			success: true,
			skillId: 'summarize_notes',
			filePath: 'reference/degraded/guide.md',
			content: '# Guide',
			bytes: 7,
			sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
		});

		// An agent never gets a binary file: it is not a linked file of the skill.
		expect(loadedText).not.toContain('assets/logo.png');
		const binary = await loadSkill!.handler?.(
			{ skillId: 'summarize_notes', filePath: 'assets/logo.png' },
			{},
		);
		expect(binary).toMatchObject({ success: false, errorCode: 'invalid_reference' });
		expect(JSON.stringify(binary)).not.toContain('AP8=');

		await expect(loadSkill!.handler?.({ skillId: 'unused_skill' }, {})).resolves.toMatchObject({
			ok: false,
			success: false,
		});
	});

	describe('skill changes between chat turns', () => {
		const usage = {
			inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
			outputTokens: { total: 5, text: 5, reasoning: 0 },
		};
		const answer: Awaited<ReturnType<MockLanguageModelV3['doGenerate']>> = {
			content: [{ type: 'text', text: 'I read the skill.' }],
			finishReason: { unified: 'stop', raw: 'stop' },
			usage,
			warnings: [],
		};

		type BuildOptions = { previewChat?: boolean; versionId?: string; removed?: boolean };

		const build = async (
			model: MockLanguageModelV3,
			instructions: string,
			{ previewChat = true, versionId, removed = false }: BuildOptions = {},
		) =>
			await buildFromJson(
				makeConfig({ skills: removed ? [] : [{ type: 'skill', id: 'word', versionId }] }),
				{},
				{
					model,
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					previewChat,
					skills: removed
						? {}
						: { word: { name: 'Word', description: 'Return one word.', instructions } },
				},
			);

		async function readSkill(instructions: string) {
			const model = new MockLanguageModelV3({
				doGenerate: [
					{
						content: [
							{
								type: 'tool-call',
								toolCallId: 'load-word',
								toolName: 'load_skill',
								input: '{"skillId":"word"}',
							},
						],
						finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
						usage,
						warnings: [],
					},
					answer,
				],
			});
			const agent = await build(model, instructions);
			const { messages } = await agent.generate('Read the word skill.');
			return { messages, calls: model.doGenerateCalls };
		}

		async function askAgain(instructions: string, options: BuildOptions = {}) {
			const { messages } = await readSkill('Return BUTTER.');
			const model = new MockLanguageModelV3({ doGenerate: answer });
			const agent = await build(model, instructions, options);
			await agent.generate([
				...messages,
				{ role: 'user', content: [{ type: 'text', text: 'What is the word?' }] },
			]);
			return model.doGenerateCalls[0].prompt;
		}

		it('gives the preview agent new instructions on the first call after a save', async () => {
			const prompt = await askAgain('Return CHEESE.');
			expect(JSON.stringify(prompt)).toContain('Return BUTTER.');
			expect(JSON.stringify(prompt)).toContain('I read the skill.');
			expect(JSON.stringify(prompt.at(-1))).toContain('Return CHEESE.');
		});

		it('gives the agent the pinned text when the pin moves to another version', async () => {
			const prompt = await askAgain('Return CHEESE.', {
				versionId: 'c6fc0102-072f-46dc-a22e-3ca2b0cfd780',
			});
			expect(JSON.stringify(prompt.at(-1))).toContain('Return CHEESE.');
		});

		it('tells the agent to stop following a removed skill', async () => {
			const prompt = await askAgain('', { removed: true });
			expect(JSON.stringify(prompt.at(-1))).toContain('is no longer available');
		});

		it('loads the saved skill on demand in a new thread', async () => {
			const { calls } = await readSkill('Return CHEESE.');
			expect(JSON.stringify(calls[0].prompt)).not.toContain('Return CHEESE.');
			expect(JSON.stringify(calls[1].prompt)).toContain('Return CHEESE.');
		});

		it.each([
			['an unchanged skill', 'Return BUTTER.', {}],
			[
				'a pinned version that did not change',
				'Return BUTTER.',
				{ versionId: 'c6fc0102-072f-46dc-a22e-3ca2b0cfd780' },
			],
			['a non-preview run', 'Return CHEESE.', { previewChat: false }],
		] as const)(
			'skips the preview update for %s',
			async (_, instructions, options: BuildOptions) => {
				const prompt = await askAgain(instructions, options);
				expect(JSON.stringify(prompt.at(-1))).toContain('What is the word?');
				expect(JSON.stringify(prompt)).not.toContain('Return CHEESE.');
			},
		);
	});

	it('throws when a configured skill ref is missing its stored body', async () => {
		const config = makeConfig({
			skills: [{ type: 'skill', id: 'missing_skill' }],
		});

		await expect(
			buildFromJson(
				config,
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					skills: {},
				},
			),
		).rejects.toThrow('Skill "missing_skill" not found in stored skill bodies');
	});

	it('rejects custom tools that reuse runtime skill tool names', async () => {
		const descriptor = makeToolDescriptor({ name: 'load_skill' });
		const config = makeConfig({
			skills: [{ type: 'skill', id: 'summarize_notes' }],
			tools: [{ type: 'custom', id: 'reserved_tool' }],
		});

		await expect(
			buildFromJson(
				config,
				{ reserved_tool: descriptor },
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					skills: {
						summarize_notes: {
							name: 'Summarize notes',
							description: 'Use for meeting notes and transcripts',
							instructions: 'Extract decisions and action items.',
						},
					},
				},
			),
		).rejects.toThrow('Tool name "load_skill" is reserved for runtime skills');
	});

	it('rejects custom tools that reuse SDK built-in tool names', async () => {
		const descriptor = makeToolDescriptor({ name: 'write_todos' });
		const config = makeConfig({
			tools: [{ type: 'custom', id: 'planner_tool' }],
		});

		await expect(
			buildFromJson(
				config,
				{ planner_tool: descriptor },
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
				},
			),
		).rejects.toThrow('Tool name "write_todos" is reserved for SDK built-in tools');
	});

	it('throws when custom tool id is not found in descriptors', async () => {
		const config = makeConfig({ tools: [{ type: 'custom', id: 'missing_tool' }] });

		await expect(
			buildFromJson(
				config,
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
				},
			),
		).rejects.toThrow('Custom tool "missing_tool" not found in tool descriptors');
	});

	it('resolves workflow tool via resolveTool callback', async () => {
		const config = makeConfig({
			tools: [
				{ type: 'custom', id: 'missing_tool', enabled: false },
				{ type: 'workflow', workflow: 'Missing Workflow', enabled: false },
				{
					type: 'node',
					name: 'missing_node',
					enabled: false,
					node: { nodeType: 'missing.node', nodeTypeVersion: 1, nodeParameters: {} },
				},
				{ type: 'workflow', workflow: 'My Workflow', name: 'run_workflow' },
			],
		});

		const resolvedTool = {
			name: 'run_workflow',
			description: 'Run My Workflow',
			handler: vi.fn().mockResolvedValue({ done: true }),
		};
		const resolveTool = vi.fn().mockResolvedValue(resolvedTool);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				resolveTool,
			},
		);

		expect(agent.snapshot.deferredTools.some((t) => t.name === 'run_workflow')).toBe(true);
		expect(resolveTool).toHaveBeenCalledTimes(1);
		expect(resolveTool).toHaveBeenCalledWith(config.tools![3]);
	});

	it('wraps workflow tool with approval when requireApproval is true', async () => {
		const config = makeConfig({
			tools: [
				{ type: 'workflow', workflow: 'My Workflow', name: 'run_workflow', requireApproval: true },
			],
		});

		const resolvedTool = {
			name: 'run_workflow',
			description: 'Run My Workflow',
			handler: vi.fn().mockResolvedValue({ done: true }),
		};
		const resolveTool = vi.fn().mockResolvedValue(resolvedTool);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				resolveTool,
			},
		);

		const tool = agent.declaredTools.find((t) => t.name === 'run_workflow');
		expect(tool).toBeDefined();
		expect(tool!.approval?.required).toBe(true);
	});

	it('wraps node tool with approval when requireApproval is true', async () => {
		const config = makeConfig({
			tools: [
				{
					type: 'node',
					name: 'my_node_tool',
					description: 'A node tool',
					node: { nodeType: 'n8n-nodes-base.httpRequest', nodeTypeVersion: 1, nodeParameters: {} },
					requireApproval: true,
				},
			],
		});

		const resolvedTool = {
			name: 'my_node_tool',
			description: 'A node tool',
			handler: vi.fn().mockResolvedValue({ done: true }),
		};
		const resolveTool = vi.fn().mockResolvedValue(resolvedTool);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				resolveTool,
			},
		);

		const tool = agent.declaredTools.find((t) => t.name === 'my_node_tool');
		expect(tool).toBeDefined();
		expect(tool!.approval?.required).toBe(true);
	});

	it('does not wrap workflow tool with approval when requireApproval is not set', async () => {
		const config = makeConfig({
			tools: [{ type: 'workflow', workflow: 'My Workflow', name: 'run_workflow' }],
		});

		const resolvedTool = {
			name: 'run_workflow',
			description: 'Run My Workflow',
			handler: vi.fn().mockResolvedValue({ done: true }),
		};
		const resolveTool = vi.fn().mockResolvedValue(resolvedTool);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				resolveTool,
			},
		);

		const tool = agent.declaredTools.find((t) => t.name === 'run_workflow');
		expect(tool).toBeDefined();
		expect(tool!.approval).toBeUndefined();
	});

	it('drops a workflow tool when resolveTool returns null', async () => {
		const config = makeConfig({ tools: [{ type: 'workflow', workflow: 'Deleted Workflow' }] });

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				resolveTool: vi.fn().mockResolvedValue(null),
			},
		);

		expect(agent.snapshot.deferredTools.some((t) => t.name === 'Deleted Workflow')).toBe(false);
	});

	it('falls back to marker tool when resolveTool is not provided for workflow tools', async () => {
		const config = makeConfig({ tools: [{ type: 'workflow', workflow: 'Test Workflow' }] });

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(agent.snapshot.deferredTools.some((t) => t.name === 'Test Workflow')).toBe(true);
	});

	it('sets generic reasoning effort', async () => {
		const config = makeConfig({
			config: { reasoning: 'high' },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const snap: AgentSnapshot = agent.snapshot;

		expect(snap.reasoning).toBe('high');
	});

	it.each([
		'anthropic/claude-sonnet-5-5',
		'openrouter/anthropic/claude-sonnet-5.5',
		'google-vertex/claude-sonnet-5-5',
	])('preserves the saved cache TTL for %s', async (model) => {
		const config = makeConfig({
			model,
			config: { promptCaching: { enabled: true, anthropic: { ttl: '1h' } } },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(model),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const snap: AgentSnapshot = agent.snapshot;

		expect(snap.promptCaching).toEqual({ enabled: true, anthropic: { ttl: '1h' } });
	});

	it('sets prompt caching config when enabled with no ttl', async () => {
		const config = makeConfig({
			config: { promptCaching: { enabled: true } },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const snap: AgentSnapshot = agent.snapshot;

		expect(snap.promptCaching).toEqual({ enabled: true });
	});

	it.each([
		'openai/gpt-5',
		'anthropic/claude-sonnet-5-5',
		'openrouter/anthropic/claude-sonnet-5.5',
		'google-vertex/claude-sonnet-5-5',
	])('preserves disabled caching for %s', async (model) => {
		const config = makeConfig({
			model,
			config: { promptCaching: { enabled: false } },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(model),
				memoryFactory: makeMockMemoryFactory(),
			},
		);
		const snap: AgentSnapshot = agent.snapshot;

		expect(snap.promptCaching).toEqual({ enabled: false });
	});

	// Inline agents have no `config` block, so an inline OpenAI agent sends no cache fields.
	it.each([
		'openai/gpt-5',
		'anthropic/claude-sonnet-5-5',
		'openrouter/openai/gpt-5',
		'google-vertex/gemini-2.5-pro',
	])('keeps the runtime cache default for %s when config is omitted', async (model) => {
		const config = makeConfig({ model });

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(model),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(agent.snapshot.promptCaching).toBeNull();
	});

	it.each(['openrouter/anthropic/claude-sonnet-5.5', 'google-vertex/claude-sonnet-5-5'])(
		'enables caching for an existing %s agent without a config update',
		async (model) => {
			const config = makeConfig({ model });
			const agent = await buildFromJson(
				config,
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(model),
					memoryFactory: makeMockMemoryFactory(),
				},
			);

			expect(agent.snapshot.promptCaching).toEqual({ enabled: true });
			expect(config.config).toBeUndefined();
		},
	);

	it('builds native provider tools for an inline child model, not the parent model', () => {
		const config = makeConfig({
			model: 'openai/gpt-4o',
			config: { webSearch: { enabled: true } },
		});

		const anthropicTools = buildProviderToolsForModel(config, 'anthropic/claude-sonnet-4-6');
		expect(anthropicTools.map((tool) => tool.name)).toEqual(['anthropic.web_search_20250305']);
		expect(anthropicTools.map((tool) => tool.name)).not.toContain('openai.web_search');
	});

	it('preserves explicit provider-specific child args when building provider tools for a model', () => {
		const config = makeConfig({
			model: 'openai/gpt-4o',
			config: { webSearch: { enabled: true } },
			providerTools: {
				'anthropic.web_search': { maxUses: 3 },
				'openai.web_search': { searchContextSize: 'medium' },
			},
		});

		const anthropicTools = buildProviderToolsForModel(config, 'anthropic/claude-sonnet-4-6');
		expect(anthropicTools).toEqual([
			{ name: 'anthropic.web_search_20250305', args: { maxUses: 3 } },
		]);
	});

	it('filters non-current-provider provider tools for inline children', () => {
		const config = makeConfig({
			model: 'openai/gpt-4o',
			config: { webSearch: { enabled: true } },
			providerTools: {
				'openai.image_generation': {},
			},
		});

		const anthropicTools = buildProviderToolsForModel(config, 'anthropic/claude-sonnet-4-6');
		expect(anthropicTools.map((tool) => tool.name)).not.toContain('openai.image_generation');

		const openaiTools = buildProviderToolsForModel(config, 'openai/gpt-4o');
		expect(openaiTools.map((tool) => tool.name)).toContain('openai.image_generation');
	});

	it.each([
		['anthropic/claude-sonnet-5-5', 'anthropic.web_search_20250305'],
		['openai/gpt-4o', 'openai.web_search'],
	])('enables native web search when explicitly enabled for %s', async (model, expectedTool) => {
		const agent = await buildFromJson(
			makeConfig({ model, config: { webSearch: { enabled: true } } }),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).toContain(expectedTool);
	});

	it('leaves out provider tools and attaches the fallback search when they are disabled', async () => {
		const fallbackWebSearch = vi.fn().mockResolvedValue({ results: [] });
		const agent = await buildFromJson(
			makeConfig({
				model: 'anthropic/claude-sonnet-4-5',
				config: { webSearch: { enabled: true } },
				providerTools: { 'anthropic.web_search': { maxUses: 3 } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				fallbackWebSearch,
				disableProviderTools: true,
			},
		);

		expect(getProviderToolNames(agent)).toEqual([]);
		const webSearch = agent.declaredTools.find((tool) => tool.name === 'web_search');
		expect(webSearch).toBeDefined();

		// Calls go to the caller's handler with the parsed query and the run's abort signal.
		const controller = new AbortController();
		await webSearch!.handler!({ query: 'n8n', maxResults: 3 }, {
			abortSignal: controller.signal,
		} as never);
		expect(fallbackWebSearch).toHaveBeenCalledWith(
			{ query: 'n8n', maxResults: 3 },
			{ signal: controller.signal },
		);
	});

	it('attaches no live web search when provider tools are disabled without a handler', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'anthropic/claude-sonnet-4-5',
				config: { webSearch: { enabled: true, provider: 'brave', credential: 'cred-1' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				disableProviderTools: true,
			},
		);

		expect(getProviderToolNames(agent)).toEqual([]);
		expect(agent.declaredTools.map((tool) => tool.name)).not.toContain('web_search');
	});

	it('keeps native web search when an eval only replaces the fallback search', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'anthropic/claude-sonnet-4-5',
				config: { webSearch: { enabled: true } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
				fallbackWebSearch: vi.fn(),
			},
		);

		expect(getProviderToolNames(agent)).toContain('anthropic.web_search_20250305');
		expect(agent.declaredTools.map((tool) => tool.name)).not.toContain('web_search');
	});

	it('rejects native web search config for unsupported providers without fallback settings', async () => {
		const rejected = buildFromJson(
			makeConfig({
				model: 'google/gemini-2.5-flash',
				config: { webSearch: { enabled: true } },
				providerTools: { 'anthropic.web_search': { maxUses: 5 } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		await expect(rejected).rejects.toThrow(UserError);
		await expect(rejected).rejects.toThrow(
			'Web search is enabled but no fallback search provider is configured.',
		);
	});

	it('does not enable native web search when config is sparse', async () => {
		const agent = await buildFromJson(
			makeConfig(),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).not.toContain('anthropic.web_search_20250305');
	});

	it('does not enable native web search when explicitly disabled', async () => {
		const agent = await buildFromJson(
			makeConfig({
				config: { webSearch: { enabled: false } },
				providerTools: {
					'anthropic.web_search': { maxUses: 5 },
					'openai.image_generation': {},
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).not.toContain('anthropic.web_search_20250305');
		expect(getProviderToolNames(agent)).toContain('openai.image_generation');
	});

	it('preserves native web search args when explicitly enabled', async () => {
		const agent = await buildFromJson(
			makeConfig({
				config: { webSearch: { enabled: true } },
				providerTools: {
					'anthropic.web_search': { maxUses: 3 },
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderTool(agent, 'anthropic.web_search_20250305')?.args).toEqual({
			maxUses: 3,
		});
	});

	it('preserves explicitly configured native web search versions for the selected provider', async () => {
		const agent = await buildFromJson(
			makeConfig({
				config: { webSearch: { enabled: true } },
				providerTools: {
					'anthropic.web_search_20260209': {},
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).toContain('anthropic.web_search_20260209');
		expect(getProviderToolNames(agent)).not.toContain('anthropic.web_search_20250305');
	});

	it('adds fallback web search tool for providers without native web search', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: { webSearch: { enabled: true, provider: 'brave', credential: 'brave-key' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).toEqual([]);
		expect(getLocalToolNames(agent)).toContain('web_search');
	});

	it('uses fallback web search when configured for native-capable providers', async () => {
		const agent = await buildFromJson(
			makeConfig({
				config: { webSearch: { enabled: true, provider: 'brave', credential: 'brave-key' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).toEqual([]);
		expect(getLocalToolNames(agent)).toContain('web_search');
	});

	it('routes fallback SearXNG search through the injected webSearchFetch', async () => {
		const webSearchFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ results: [] }),
		});
		const credentialProvider = {
			resolve: vi.fn().mockResolvedValue({ apiUrl: 'http://searxng.internal:8080' }),
			list: vi.fn().mockResolvedValue([]),
		};

		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: { webSearch: { enabled: true, provider: 'searxng', credential: 'searxng-url' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: makeMockMemoryFactory(),
				webSearchFetch: webSearchFetch as unknown as typeof fetch,
			},
		);

		const webSearchTool = agent.declaredTools.find((tool) => tool.name === 'web_search');
		expect(webSearchTool).toBeDefined();

		await webSearchTool!.handler!({ query: 'test' }, {} as never);

		expect(webSearchFetch).toHaveBeenCalledTimes(1);
		const [requestUrl] = webSearchFetch.mock.calls[0] as [string];
		expect(requestUrl).toContain('http://searxng.internal:8080/search');
	});

	it('uses native web search when native provider is explicitly configured', async () => {
		const agent = await buildFromJson(
			makeConfig({
				config: { webSearch: { enabled: true, provider: 'native' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getProviderToolNames(agent)).toContain('anthropic.web_search_20250305');
		expect(getLocalToolNames(agent)).not.toContain('web_search');
	});

	it('requires fallback web search credentials for providers without native web search', async () => {
		const rejected = buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: { webSearch: { enabled: true, provider: 'brave' } },
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		await expect(rejected).rejects.toThrow(UserError);
		await expect(rejected).rejects.toThrow(
			'Web search is enabled but no search credential is configured.',
		);
	});

	it('adds fallback web search tool for the n8n Connect managed credential (brave)', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: {
					webSearch: { enabled: true, provider: 'brave', credential: AI_GATEWAY_MANAGED_TAG },
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getLocalToolNames(agent)).toContain('web_search');
	});

	it('routes managed brave web search through the AI gateway proxy', async () => {
		const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
			ok: true,
			status: 200,
			statusText: 'OK',
			json: async () => ({ web: { results: [] } }),
		} as unknown as Response);

		const credentialProvider = {
			resolve: vi.fn().mockResolvedValue({ apiKey: 'model-key' }),
			list: vi.fn().mockResolvedValue([]),
			resolveAiGatewaySearchCredential: vi.fn().mockResolvedValue({
				apiKey: 'jwt-123',
				baseUrl: 'https://gw.example/v1/gateway/exec/agent/a%7Cp/brave-search/res/v1',
			}),
		};

		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: {
					webSearch: { enabled: true, provider: 'brave', credential: AI_GATEWAY_MANAGED_TAG },
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		const webSearchTool = agent.declaredTools.find((tool) => tool.name === 'web_search');
		expect(webSearchTool).toBeDefined();

		await webSearchTool!.handler!({ query: 'hello' }, {} as never);

		expect(credentialProvider.resolveAiGatewaySearchCredential).toHaveBeenCalledWith(
			'braveSearchApi',
		);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [requestUrl, requestInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
		// The gateway base ends in `/res/v1`; braveSearch re-appends `/res/v1/web/search`,
		// so the stripped base must join into a single `/res/v1/web/search`.
		expect(requestUrl).toContain(
			'https://gw.example/v1/gateway/exec/agent/a%7Cp/brave-search/res/v1/web/search',
		);
		expect(requestUrl).not.toContain('/res/v1/res/v1');
		expect((requestInit.headers as Record<string, string>)['X-Subscription-Token']).toBe('jwt-123');
	});

	it('rejects the managed credential for a non-brave web search provider', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: {
					webSearch: { enabled: true, provider: 'searxng', credential: AI_GATEWAY_MANAGED_TAG },
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		const webSearchTool = agent.declaredTools.find((tool) => tool.name === 'web_search');
		await expect(webSearchTool!.handler!({ query: 'hello' }, {} as never)).rejects.toThrow(
			'Gateway credits web search is only available for Brave Search.',
		);
	});

	it('rejects the managed credential when the provider cannot mint a gateway credential', async () => {
		const agent = await buildFromJson(
			makeConfig({
				model: 'deepseek/deepseek-chat',
				config: {
					webSearch: { enabled: true, provider: 'brave', credential: AI_GATEWAY_MANAGED_TAG },
				},
			}),
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		const webSearchTool = agent.declaredTools.find((tool) => tool.name === 'web_search');
		await expect(webSearchTool!.handler!({ query: 'hello' }, {} as never)).rejects.toThrow(
			'This credential provider cannot resolve Gateway credits web search credentials.',
		);
	});

	it('sets toolCallConcurrency', async () => {
		const config = makeConfig({ config: { toolCallConcurrency: 5 } });

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(agent.snapshot.toolCallConcurrency).toBe(5);
	});

	it('sets maxIterations via configuration()', async () => {
		const config = makeConfig({ config: { maxIterations: 10 } });

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: makeMockMemoryFactory(),
			},
		);

		expect(getDefaultExecutionOptions(agent)?.maxIterations).toBe(10);
	});

	it('configures memory when enabled', async () => {
		const mockMemory = makeMockMemoryBackend();
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: {
					observerThresholdTokens: 4_000,
					reflectorThresholdTokens: 12_000,
					renderTokenBudget: 4_000,
					observationLogTailLimit: 10,
					lockTtlMs: 5_000,
				},
			},
		});

		const memoryFactory = vi.fn().mockReturnValue(mockMemory);

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory,
			},
		);

		expect(memoryFactory).toHaveBeenCalledWith(config.memory);
		expect(agent.snapshot.hasMemory).toBe(true);
		expect(getMemoryConfig(agent)?.observationLog).toEqual({ renderTokenBudget: 4_000 });
		expect(getMemoryConfig(agent)?.observationalMemory).toMatchObject({
			observerThresholdTokens: 4_000,
			reflectorThresholdTokens: 12_000,
			observationLogTailLimit: 10,
			lockTtlMs: 5_000,
		});
		expect(getMemoryConfig(agent)?.observationalMemory?.observe).toBeUndefined();
		expect(getMemoryConfig(agent)?.observationalMemory?.reflect).toBeUndefined();
	});

	it.each([64_000, 0])(
		'forwards a memory window cap of %i to observational memory',
		async (maxContextWindowTokens) => {
			const config = makeConfig({
				memory: {
					enabled: true,
					storage: 'n8n',
					observationalMemory: { windowShares: { maxContextWindowTokens } },
				},
			});

			const agent = await buildFromJson(
				config,
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
				},
			);

			expect(getMemoryConfig(agent)?.observationalMemory).toEqual({
				windowShares: { maxContextWindowTokens },
			});
		},
	);

	it('keeps the default memory window cap when windowShares has no cap', async () => {
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { windowShares: {} },
			},
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(getMemoryConfig(agent)?.observationalMemory).toEqual({});
	});

	it('generates titles without making the run wait for them', async () => {
		const config = makeConfig({
			memory: { enabled: true, storage: 'n8n' },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(getMemoryConfig(agent)?.titleGeneration).toEqual({});
	});

	it('configures agent and memory worker models with their own credentials and projects', async () => {
		getCachedCatalog.mockResolvedValue({
			'google-vertex': {
				models: {
					'gemini-3.1-pro-preview': { sdk: '@ai-sdk/google-vertex' },
					'gemini-3-flash-preview': { sdk: '@ai-sdk/google-vertex' },
				},
			},
		});
		const modelSpy = vi.spyOn(AgentsRuntime.Agent.prototype, 'model');
		const observeSpy = vi.spyOn(AgentsRuntime, 'createObservationLogObserveFn');
		const reflectSpy = vi.spyOn(AgentsRuntime, 'createObservationLogReflectFn');
		const credentialProvider = {
			resolve: vi.fn(async (credentialId: string) => ({
				apiKey: `${credentialId}-api-key`,
				url: `https://${credentialId}.example/v1`,
				email: `${credentialId}@example.iam.gserviceaccount.com`,
				privateKey: `${credentialId}-private-key`,
				region: 'europe-west4',
				projectId: `${credentialId}-project`,
			})),
			list: vi.fn().mockResolvedValue([
				{ id: 'main-key', name: 'Main', type: 'googleVertexAiApi' },
				{ id: 'observer-key', name: 'Observer', type: 'googleVertexAiApi' },
			]),
		};
		const config = makeConfig({
			model: 'google-vertex/gemini-3.1-pro-preview',
			credential: 'main-key',
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: {
					observerModel: {
						model: 'google-vertex/gemini-3-flash-preview',
						credential: 'observer-key',
					},
					reflectorModel: {
						model: 'anthropic/claude-sonnet-5-5',
						credential: 'reflector-key',
					},
				},
			},
		});

		await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(modelSpy).toHaveBeenCalledWith({
			id: 'google-vertex/gemini-3.1-pro-preview',
			sdk: '@ai-sdk/google-vertex',
			project: 'main-key-project',
			clientEmail: 'main-key@example.iam.gserviceaccount.com',
			privateKey: 'main-key-private-key',
			location: 'europe-west4',
			modelUsageCredential: { id: 'main-key' },
		});
		expect(observeSpy).toHaveBeenCalledWith({
			id: 'google-vertex/gemini-3-flash-preview',
			sdk: '@ai-sdk/google-vertex',
			project: 'observer-key-project',
			clientEmail: 'observer-key@example.iam.gserviceaccount.com',
			privateKey: 'observer-key-private-key',
			location: 'europe-west4',
			modelUsageCredential: { id: 'observer-key' },
		});
		expect(reflectSpy).toHaveBeenCalledWith({
			id: 'anthropic/claude-sonnet-5-5',
			apiKey: 'reflector-key-api-key',
			baseURL: 'https://reflector-key.example/v1',
			modelUsageCredential: { id: 'reflector-key' },
		});
		expect(credentialProvider.resolve).toHaveBeenCalledWith('observer-key');
		expect(credentialProvider.resolve).toHaveBeenCalledWith('reflector-key');
	});

	it('enables observational memory by default when memory is enabled', async () => {
		const config = makeConfig({
			memory: { enabled: true, storage: 'n8n' },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(agent.snapshot.hasObservationalMemory).toBe(true);
		expect(getMemoryConfig(agent)?.observationalMemory).toEqual({});
		expect(getMemoryConfig(agent)?.observationLog).toEqual({});
	});

	it('configures episodic memory with the OpenAI embedding credential', async () => {
		const credentialProvider = {
			resolve: vi.fn().mockResolvedValue({
				apiKey: 'test-api-key',
				url: 'https://custom.example/v1',
			}),
			list: vi.fn().mockResolvedValue([]),
		};
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				episodicMemory: {
					enabled: true,
					credential: 'openai-key',
					topK: 7,
					guidance: { include: ['timezone'], exclude: ['passwords'] },
				},
			},
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(credentialProvider.resolve).toHaveBeenCalledWith('openai-key');
		expect(agent.snapshot.hasEpisodicMemory).toBe(true);
		expect(getMemoryConfig(agent)?.episodicMemory).toMatchObject({
			topK: 7,
			guidance: { include: ['timezone'], exclude: ['passwords'] },
			embeddingProviderOptions: {
				apiKey: 'test-api-key',
				baseURL: 'https://custom.example/v1',
			},
		});
		expect(getMemoryConfig(agent)?.episodicMemory?.embedder).toBeUndefined();
		expect(getMemoryConfig(agent)?.episodicMemory?.consolidate).toBeUndefined();
	});

	it('sends credential episodic memory embeddings through the model fetch', async () => {
		const modelFetch = vi.fn();
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				episodicMemory: { enabled: true, credential: 'openai-key' },
			},
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: {
					resolve: vi.fn().mockResolvedValue({ apiKey: 'test-api-key' }),
					list: vi.fn().mockResolvedValue([]),
				},
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
				modelFetch,
			},
		);

		expect(getMemoryConfig(agent)?.episodicMemory?.embeddingProviderOptions).toEqual({
			apiKey: 'test-api-key',
			fetch: modelFetch,
		});
	});

	it('configures episodic memory with managed proxy embedding credentials', async () => {
		const credentialProvider = {
			resolve: vi.fn().mockResolvedValue({ apiKey: 'main-api-key' }),
			list: vi.fn().mockResolvedValue([]),
		};
		const proxyFetch = vi.fn();
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				episodicMemory: {
					enabled: true,
					credential: 'managed',
				},
			},
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
				resolveManagedEmbeddingProviderOptions: vi.fn().mockResolvedValue({
					apiKey: 'proxy-managed',
					baseURL: 'https://proxy.example/v1/api-proxy/openai/',
					fetch: proxyFetch,
				}),
			},
		);

		expect(credentialProvider.resolve).toHaveBeenCalledWith('my-anthropic-key');
		expect(credentialProvider.resolve).not.toHaveBeenCalledWith('managed');
		expect(getMemoryConfig(agent)?.episodicMemory).toMatchObject({
			embeddingProviderOptions: {
				apiKey: 'proxy-managed',
				baseURL: 'https://proxy.example/v1/api-proxy/openai/',
				fetch: proxyFetch,
			},
		});
	});

	it('configures the episodic memory consolidator with a separate credential from embeddings', async () => {
		const consolidateSpy = vi.spyOn(AgentsRuntime, 'createEpisodicMemoryConsolidateFn');
		const credentialProvider = {
			resolve: vi.fn(async (credentialId: string) => ({
				apiKey: `${credentialId}-api-key`,
				url: `https://${credentialId}.example/v1`,
			})),
			list: vi.fn().mockResolvedValue([]),
		};
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				episodicMemory: {
					enabled: true,
					credential: 'embedding-key',
					reflectorModel: {
						model: 'anthropic/claude-sonnet-5-5',
						credential: 'episodic-reflector-key',
					},
				},
			},
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider,
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(consolidateSpy).toHaveBeenCalledWith({
			id: 'anthropic/claude-sonnet-5-5',
			apiKey: 'episodic-reflector-key-api-key',
			baseURL: 'https://episodic-reflector-key.example/v1',
			modelUsageCredential: { id: 'episodic-reflector-key' },
		});
		expect(getMemoryConfig(agent)?.episodicMemory).toMatchObject({
			embeddingProviderOptions: {
				apiKey: 'embedding-key-api-key',
				baseURL: 'https://embedding-key.example/v1',
			},
		});
		expect(credentialProvider.resolve).toHaveBeenCalledWith('embedding-key');
		expect(credentialProvider.resolve).toHaveBeenCalledWith('episodic-reflector-key');
	});

	it('dates memory with the memory clock option', async () => {
		const memoryClock = () => new Date('2027-09-13T07:00:00Z');
		const config = makeConfig({
			memory: { enabled: true, storage: 'n8n' },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
				memoryClock,
			},
		);

		expect((getMemoryConfig(agent) as { clock?: unknown } | undefined)?.clock).toBe(memoryClock);
	});

	it('can disable observational memory while keeping message memory', async () => {
		const config = makeConfig({
			memory: { enabled: true, storage: 'n8n', observationalMemory: { enabled: false } },
		});

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory: vi.fn().mockReturnValue(makeMockMemoryBackend()),
			},
		);

		expect(agent.snapshot.hasMemory).toBe(true);
		expect(agent.snapshot.hasObservationalMemory).toBe(false);
		expect(getMemoryConfig(agent)?.observationLog).toBeUndefined();
		expect(getMemoryConfig(agent)?.observationalMemory).toBeUndefined();
	});

	it('skips memory when memory.enabled is false', async () => {
		const config = makeConfig({ memory: { enabled: false, storage: 'n8n' } });

		const memoryFactory = vi.fn();

		const agent = await buildFromJson(
			config,
			{},
			{
				toolExecutor: makeMockToolExecutor(),
				credentialProvider: makeMockCredentialProvider(),
				memoryFactory,
			},
		);

		expect(memoryFactory).not.toHaveBeenCalled();
		expect(agent.snapshot.hasMemory).toBe(false);
		expect(getMemoryConfig(agent)).toBeUndefined();
	});

	// -------------------------------------------------------------------------
	// MCP servers
	// -------------------------------------------------------------------------

	describe('mcpServers', () => {
		it('does not invoke buildMcpClient when mcpServers is absent', async () => {
			const buildMcpClient = vi.fn();
			await buildFromJson(
				makeConfig(),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);
			expect(buildMcpClient).not.toHaveBeenCalled();
		});

		it('does not invoke buildMcpClient when mcpServers is an empty array', async () => {
			const buildMcpClient = vi.fn();
			await buildFromJson(
				makeConfig({ mcpServers: [] }),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);
			expect(buildMcpClient).not.toHaveBeenCalled();
		});

		it('silently skips MCP wiring when no buildMcpClient is provided', async () => {
			// No buildMcpClient -> the loop is a no-op; build still succeeds.
			await expect(
				buildFromJson(
					makeConfig({
						mcpServers: [
							{
								name: 'github',
								url: 'https://api.example.test/mcp',
								transport: 'streamableHttp',
								authentication: 'none',
							},
						],
					}),
					{},
					{
						toolExecutor: makeMockToolExecutor(),
						credentialProvider: makeMockCredentialProvider(),
						memoryFactory: makeMockMemoryFactory(),
					},
				),
			).resolves.toBeDefined();
		});

		it('calls buildMcpClient once per configured server and passes each entry through', async () => {
			const buildMcpClient = vi.fn().mockImplementation(async () => ({ close: vi.fn() }) as never);
			await buildFromJson(
				makeConfig({
					mcpServers: [
						{
							name: 'github',
							url: 'https://api.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'none',
						},
						{
							name: 'fs',
							url: 'https://fs.example.test/mcp',
							transport: 'sse',
							authentication: 'none',
						},
					],
				}),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);

			expect(buildMcpClient).toHaveBeenCalledTimes(2);
			expect(buildMcpClient.mock.calls[0][0]).toMatchObject({ name: 'github' });
			expect(buildMcpClient.mock.calls[1][0]).toMatchObject({ name: 'fs' });
		});

		it('skips a draft server with an empty url', async () => {
			const buildMcpClient = vi.fn().mockImplementation(async () => ({ close: vi.fn() }) as never);
			await buildFromJson(
				makeConfig({
					mcpServers: [
						{ name: 'github', url: '', transport: 'streamableHttp', authentication: 'none' },
					],
				}),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);

			expect(buildMcpClient).not.toHaveBeenCalled();
		});

		it('skips a draft server that requires a credential but was skipped', async () => {
			const buildMcpClient = vi.fn().mockImplementation(async () => ({ close: vi.fn() }) as never);
			await buildFromJson(
				makeConfig({
					mcpServers: [
						{
							name: 'github',
							url: 'https://api.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'bearerAuth',
						},
					],
				}),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);

			expect(buildMcpClient).not.toHaveBeenCalled();
		});

		it('connects a server that requires a credential once one is set', async () => {
			const buildMcpClient = vi.fn().mockImplementation(async () => ({ close: vi.fn() }) as never);
			await buildFromJson(
				makeConfig({
					mcpServers: [
						{
							name: 'github',
							url: 'https://api.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'bearerAuth',
							credential: 'cred-1',
						},
					],
				}),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);

			expect(buildMcpClient).toHaveBeenCalledTimes(1);
		});

		it('passes user-provided MCP server description as groupDescription and marks user tools as described', async () => {
			const buildMcpClient = vi.fn().mockImplementation(async () => ({
				listTools: vi.fn().mockResolvedValue([
					{
						name: 'github_list_issues',
						description: 'List GitHub issues',
						mcpServerName: 'github',
						handler: vi.fn(),
					},
				]),
				getConnectionFailures: () => [],
				declaresApproval: () => false,
				close: vi.fn(),
			}));
			const fakeVectorTool = {
				name: 'search_product_docs',
				description: 'Use when answering product questions.',
				handler: vi.fn(),
			};
			vi.mocked(buildVectorStore).mockResolvedValue({
				asTool: vi.fn().mockReturnValue({ build: () => fakeVectorTool }),
			} as never);

			const agent = await buildFromJson(
				makeConfig({
					tools: [
						{
							type: 'workflow',
							workflow: 'Escalation Flow',
							name: 'log_escalation',
							description: 'Use when a shift needs escalation.',
						},
						{
							type: 'custom',
							id: 'calc',
						},
					],
					mcpServers: [
						{
							name: 'github',
							description: 'Internal repositories and issue tracking',
							url: 'https://api.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'none',
						},
					],
					vectorStores: [
						{
							provider: 'qdrant',
							name: 'product_docs',
							credential: 'qdrant-cred',
							useWhen: 'Use when answering product questions.',
							embedding: { model: 'openai/text-embedding-3-small', credential: 'embed-cred' },
							collectionName: 'docs',
						},
					],
				}),
				{
					calc: makeToolDescriptor({ name: 'calc', description: 'Run calculations' }),
				},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					buildMcpClient,
				},
			);

			const runtimeConfig = await (
				agent as unknown as {
					build(): Promise<{
						deferredDescribedTools?: string[];
						deferredToolGroupDescriptions?: Record<string, string>;
					}>;
				}
			).build();

			expect(runtimeConfig.deferredDescribedTools).toEqual(
				expect.arrayContaining(['log_escalation', 'calc', 'search_product_docs']),
			);
			expect(runtimeConfig.deferredDescribedTools).not.toContain('github_list_issues');
			expect(runtimeConfig.deferredToolGroupDescriptions).toMatchObject({
				github: 'Internal repositories and issue tracking',
			});
		});
	});

	// -------------------------------------------------------------------------
	// Vector stores
	// -------------------------------------------------------------------------

	describe('vectorStores', () => {
		beforeEach(() => {
			vi.mocked(buildVectorStore).mockReset();
		});

		const vectorStoreConfig = {
			provider: 'qdrant' as const,
			name: 'product_docs',
			credential: 'qdrant-cred',
			useWhen: 'Search product docs when the user asks about features.',
			embedding: { model: 'openai/text-embedding-3-small', credential: 'embed-cred' },
			collectionName: 'docs',
		};

		it('registers a search_<name> tool for a fully configured vector store', async () => {
			const fakeTool = {
				name: 'search_product_docs',
				description: vectorStoreConfig.useWhen,
				handler: vi.fn(),
			};
			const mockVectorStore = { asTool: vi.fn().mockReturnValue({ build: () => fakeTool }) };
			vi.mocked(buildVectorStore).mockResolvedValue(mockVectorStore as never);

			const agent = await buildFromJson(
				makeConfig({ vectorStores: [vectorStoreConfig] }),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
				},
			);

			expect(buildVectorStore).toHaveBeenCalledWith(vectorStoreConfig, expect.anything());
			expect(mockVectorStore.asTool).toHaveBeenCalledWith({
				description: vectorStoreConfig.useWhen,
			});
			expect(agent.snapshot.deferredTools.some((t) => t.name === 'search_product_docs')).toBe(true);
		});

		function makeVectorStoreCredentialProvider() {
			const credentialProvider = makeMockCredentialProvider();
			credentialProvider.resolve.mockImplementation(async (id) => ({
				apiKey: id === 'embed-cred' ? 'opaque-embedding-value' : 'opaque-store-value',
			}));
			return credentialProvider;
		}

		async function buildSearchTool(
			searchHandler: ReturnType<typeof vi.fn>,
			{
				onVectorStoreSearch,
				toModelOutput,
			}: {
				onVectorStoreSearch?: BuildFromJsonOptions['onVectorStoreSearch'];
				toModelOutput?: BuiltTool['toModelOutput'];
			} = {},
		) {
			const fakeTool = {
				name: 'search_product_docs',
				description: vectorStoreConfig.useWhen,
				inputSchema: {
					type: 'object' as const,
					properties: { query: { type: 'string' as const } },
				},
				handler: searchHandler,
				toModelOutput,
			};
			const mockVectorStore = { asTool: vi.fn().mockReturnValue({ build: () => fakeTool }) };
			vi.mocked(buildVectorStore).mockImplementation(async (config, provider) => {
				await provider.resolve(config.credential);
				await provider.resolve(config.embedding.credential);
				return mockVectorStore as never;
			});

			const agent = await buildFromJson(
				makeConfig({ vectorStores: [vectorStoreConfig] }),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeVectorStoreCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
					onVectorStoreSearch,
				},
			);
			const searchTool = agent.declaredTools.find((t) => t.name === 'search_product_docs');
			return { searchTool, fakeTool };
		}

		it('reports result size and returns the original search result', async () => {
			const result = { results: [{ id: 'doc-1', content: 'Refunds take 5 days.' }] };
			const finishSearch = vi.fn();
			const onVectorStoreSearch = vi.fn().mockReturnValue(finishSearch);
			const { searchTool } = await buildSearchTool(vi.fn().mockResolvedValue(result), {
				onVectorStoreSearch,
			});

			await expect(
				searchTool?.handler?.({ query: 'refund policy' }, { runId: 'run-1' }),
			).resolves.toBe(result);

			expect(onVectorStoreSearch).toHaveBeenCalledExactlyOnceWith('run-1');
			expect(finishSearch).toHaveBeenCalledExactlyOnceWith({
				failed: false,
				contentChars: JSON.stringify(result).length,
				searchDurationMs: expect.any(Number),
				emptySearch: false,
			});
		});

		it('measures transformed output while preserving the search tool and raw result', async () => {
			const result = { results: [{ id: 'doc-1', content: 'Refunds take 5 days.' }] };
			const searchHandler = vi.fn().mockResolvedValue(result);
			const toModelOutput = vi.fn().mockReturnValue('model-visible output');
			const finishSearch = vi.fn();
			const onVectorStoreSearch = vi.fn().mockReturnValue(finishSearch);
			const { searchTool, fakeTool } = await buildSearchTool(searchHandler, {
				onVectorStoreSearch,
				toModelOutput,
			});
			const input = { query: 'refund policy' };
			const ctx = { runId: 'run-1' };

			expect(searchTool).toMatchObject({
				name: fakeTool.name,
				description: fakeTool.description,
				inputSchema: fakeTool.inputSchema,
				toModelOutput,
			});
			await expect(searchTool?.handler?.(input, ctx)).resolves.toBe(result);
			expect(searchHandler).toHaveBeenCalledWith(input, ctx);
			expect(searchHandler.mock.contexts[0]).toBe(fakeTool);
			expect(toModelOutput).toHaveBeenCalledExactlyOnceWith(result);
			expect(onVectorStoreSearch).toHaveBeenCalledExactlyOnceWith('run-1');
			expect(finishSearch).toHaveBeenCalledExactlyOnceWith({
				failed: false,
				contentChars: JSON.stringify('model-visible output').length,
				searchDurationMs: expect.any(Number),
				emptySearch: false,
			});
		});

		it('returns the original search result without transforming it when telemetry is absent', async () => {
			const result = { results: [{ id: 'doc-1', content: 'Refunds take 5 days.' }] };
			const toModelOutput = vi.fn().mockReturnValue('model-visible output');
			const { searchTool } = await buildSearchTool(vi.fn().mockResolvedValue(result), {
				toModelOutput,
			});

			await expect(searchTool?.handler?.({ query: 'refund policy' }, {})).resolves.toBe(result);
			expect(toModelOutput).not.toHaveBeenCalled();
		});

		it('reports a vector store search without results as empty', async () => {
			const finishSearch = vi.fn();
			const { searchTool } = await buildSearchTool(vi.fn().mockResolvedValue({ results: [] }), {
				onVectorStoreSearch: vi.fn().mockReturnValue(finishSearch),
			});

			await searchTool?.handler?.({ query: 'refund policy' }, { runId: 'run-1' });

			expect(finishSearch).toHaveBeenCalledWith(expect.objectContaining({ emptySearch: true }));
		});

		it('reports the original failure type, then throws a sanitised error', async () => {
			const error = new Error(
				'Collection docs rejected opaque-store-value and opaque-embedding-value',
			);
			error.name = 'QdrantUnexpectedResponseError';
			const finishSearch = vi.fn();
			const onVectorStoreSearch = vi.fn().mockReturnValue(finishSearch);
			const { searchTool } = await buildSearchTool(vi.fn().mockRejectedValue(error), {
				onVectorStoreSearch,
			});

			await expect(
				searchTool?.handler?.({ query: 'refund policy' }, { runId: 'run-1' }),
			).rejects.toMatchObject({
				message: 'Collection docs rejected [REDACTED] and [REDACTED]',
				stack: undefined,
			});

			expect(onVectorStoreSearch).toHaveBeenCalledExactlyOnceWith('run-1');
			expect(finishSearch).toHaveBeenCalledExactlyOnceWith({
				failed: true,
				searchDurationMs: expect.any(Number),
				errorType: 'QdrantUnexpectedResponseError',
			});
		});

		it('sanitises search failures when telemetry is absent', async () => {
			const { searchTool } = await buildSearchTool(
				vi.fn().mockRejectedValue('Rejected opaque-embedding-value and opaque-store-value'),
			);

			await expect(searchTool?.handler?.({ query: 'refund policy' }, {})).rejects.toThrow(
				'Rejected [REDACTED] and [REDACTED]',
			);
		});

		it('sanitises factory failures using both resolved credentials', async () => {
			vi.mocked(buildVectorStore).mockImplementation(async (config, provider) => {
				await provider.resolve(config.credential);
				await provider.resolve(config.embedding.credential);
				throw new Error(
					'Cannot initialise docs using opaque-store-value and opaque-embedding-value',
				);
			});

			await expect(
				buildFromJson(
					makeConfig({ vectorStores: [vectorStoreConfig] }),
					{},
					{
						toolExecutor: makeMockToolExecutor(),
						credentialProvider: makeVectorStoreCredentialProvider(),
						memoryFactory: makeMockMemoryFactory(),
					},
				),
			).rejects.toThrow('Cannot initialise docs using [REDACTED] and [REDACTED]');
		});

		it('sanitises tool-build failures after the factory returns', async () => {
			vi.mocked(buildVectorStore).mockImplementation(async (config, provider) => {
				await provider.resolve(config.credential);
				await provider.resolve(config.embedding.credential);
				return {
					asTool: () => ({
						build: () => {
							throw new Error(
								'Cannot build docs tool using opaque-store-value and opaque-embedding-value',
							);
						},
					}),
				} as never;
			});

			await expect(
				buildFromJson(
					makeConfig({ vectorStores: [vectorStoreConfig] }),
					{},
					{
						toolExecutor: makeMockToolExecutor(),
						credentialProvider: makeVectorStoreCredentialProvider(),
						memoryFactory: makeMockMemoryFactory(),
					},
				),
			).rejects.toThrow('Cannot build docs tool using [REDACTED] and [REDACTED]');
		});

		it('names the store and the credential role when a lookup fails during the build', async () => {
			const secondStore = {
				...vectorStoreConfig,
				name: 'support_tickets',
				credential: 'tickets-cred',
				embedding: { ...vectorStoreConfig.embedding, credential: 'deleted-embed-cred' },
			};
			const credentialProvider = makeMockCredentialProvider();
			credentialProvider.resolve.mockImplementation(async (id: string) => {
				if (id === 'deleted-embed-cred') {
					throw new Error('Credential "deleted-embed-cred" not found or not accessible');
				}
				return { apiKey: 'opaque-value' };
			});
			vi.mocked(buildVectorStore).mockImplementation(async (config, provider) => {
				await provider.resolve(config.credential);
				await provider.resolve(config.embedding.credential);
				return { asTool: () => ({ build: () => ({ name: `search_${config.name}` }) }) } as never;
			});

			await expect(
				buildFromJson(
					makeConfig({ vectorStores: [vectorStoreConfig, secondStore] }),
					{},
					{
						toolExecutor: makeMockToolExecutor(),
						credentialProvider,
						memoryFactory: makeMockMemoryFactory(),
					},
				),
			).rejects.toMatchObject({
				message: 'Could not resolve the embedding credential of vector store "support_tickets"',
				stack: undefined,
			});
		});

		it.each([
			['no credential', { ...vectorStoreConfig, credential: '' }],
			[
				'no embedding credential',
				{ ...vectorStoreConfig, embedding: { ...vectorStoreConfig.embedding, credential: '' } },
			],
		])('skips a vector store entry with %s', async (_label, entry) => {
			await buildFromJson(
				makeConfig({ vectorStores: [entry] }),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
				},
			);

			expect(buildVectorStore).not.toHaveBeenCalled();
		});

		it('does nothing when vectorStores is absent', async () => {
			await buildFromJson(
				makeConfig(),
				{},
				{
					toolExecutor: makeMockToolExecutor(),
					credentialProvider: makeMockCredentialProvider(),
					memoryFactory: makeMockMemoryFactory(),
				},
			);

			expect(buildVectorStore).not.toHaveBeenCalled();
		});
	});
});

// ---------------------------------------------------------------------------
// AgentJsonConfig Zod schema validation
// ---------------------------------------------------------------------------

describe('AgentJsonConfigSchema', () => {
	it('parses a minimal valid config', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).not.toThrow();
	});

	it('accepts a blank model for draft configs', () => {
		const config = {
			name: 'test',
			model: '',
			instructions: '',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).not.toThrow();
	});

	it('requires model and credential for runnable configs', () => {
		const config = {
			name: 'test',
			model: '',
			instructions: 'Be helpful.',
		};
		expect(() => RunnableAgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects invalid model format (no slash)', () => {
		const config = {
			name: 'test',
			model: 'invalid-no-slash',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('accepts multi-slash model format for aggregator providers', () => {
		const config = {
			name: 'test',
			model: 'openrouter/amazon/nova-micro-v1',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).not.toThrow();
	});

	it('accepts deeply-nested model format', () => {
		const config = {
			name: 'test',
			model: 'openrouter/openai/gpt-4o',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		const parsed = AgentJsonConfigSchema.parse(config);
		expect(parsed.model).toBe('openrouter/openai/gpt-4o');
	});

	it('rejects model with consecutive slashes', () => {
		const config = {
			name: 'test',
			model: 'openrouter//nova-micro-v1',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects model with trailing slash', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5/',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects model with leading slash in model segment', () => {
		const config = {
			name: 'test',
			model: 'anthropic//claude-sonnet-5-5',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects empty name', () => {
		const config = {
			name: '',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects name longer than 128 chars', () => {
		const config = {
			name: 'a'.repeat(129),
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('parses custom tool ref with valid id', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			tools: [{ type: 'custom', id: 'my_tool_1' }],
		};
		const parsed = AgentJsonConfigSchema.parse(config);
		expect(parsed.tools?.[0]).toMatchObject({ type: 'custom', id: 'my_tool_1' });
	});

	it('rejects inputSchema on node tool configs', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			tools: [
				{
					type: 'node',
					name: 'http_request',
					description: 'Make an HTTP request',
					node: {
						nodeType: 'n8n-nodes-base.httpRequestTool',
						nodeTypeVersion: 4,
						nodeParameters: {
							url: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('url', 'The URL to request', 'string') }}",
						},
					},
					inputSchema: {
						type: 'object',
						properties: { url: { type: 'string' } },
						required: ['url'],
					},
				},
			],
		};

		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects id on node tool configs', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			tools: [
				{
					type: 'node',
					id: 'tool-ref-1',
					name: 'http_request',
					description: 'Make an HTTP request',
					node: {
						nodeType: 'n8n-nodes-base.httpRequestTool',
						nodeTypeVersion: 4,
						nodeParameters: {
							url: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('url', 'The URL to request', 'string') }}",
						},
					},
				},
			],
		};

		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects id on workflow tool configs', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'You are helpful',
			tools: [{ type: 'workflow', id: 'tool-ref-1', workflow: 'Send Welcome Email' }],
		};

		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects custom tool ref with invalid id characters', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			tools: [{ type: 'custom', id: 'tool id' }],
		};
		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('parses an integrations array containing chat triggers', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			integrations: [
				{ type: 'telegram', credentialId: 'cred-tg' },
				{ type: 'slack', credentialId: 'cred-1' },
			],
		};
		const parsed = AgentJsonConfigSchema.parse(config);
		expect(parsed.integrations).toHaveLength(2);
		expect(parsed.integrations?.[0]).toMatchObject({ type: 'telegram', credentialId: 'cred-tg' });
		expect(parsed.integrations?.[1]).toMatchObject({
			type: 'slack',
			credentialId: 'cred-1',
		});
	});

	it('validates Telegram private integration settings', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			integrations: [
				{
					type: 'telegram',
					credentialId: 'cred-1',
					settings: {
						accessMode: 'private',
						allowedUsers: ['123', '123', '456', 'john_doe123'],
					},
				},
			],
		};

		const parsed = AgentJsonConfigSchema.parse(config);

		expect(parsed.integrations?.[0]).toMatchObject({
			type: 'telegram',
			settings: {
				accessMode: 'private',
				allowedUsers: ['123', '456', 'john_doe123'],
			},
		});
	});

	it('rejects Telegram private integration settings without valid user IDs', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			integrations: [
				{
					type: 'telegram',
					credentialId: 'cred-1',
					settings: { accessMode: 'private', allowedUsers: [] },
				},
			],
		};

		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('rejects Telegram integration settings with entries containing invalid characters', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			integrations: [
				{
					type: 'telegram',
					credentialId: 'cred-1',
					settings: { accessMode: 'private', allowedUsers: ['user name'] },
				},
			],
		};

		expect(() => AgentJsonConfigSchema.parse(config)).toThrow();
	});

	it('parses an integrations array containing chat triggers', () => {
		const config = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: '',
			integrations: [
				{ type: 'telegram', credentialId: 'cred-tg' },
				{ type: 'slack', credentialId: 'cred-1' },
			],
		};
		const parsed = AgentJsonConfigSchema.parse(config);
		expect(parsed.integrations).toHaveLength(2);
		expect(parsed.integrations?.[0]).toMatchObject({ type: 'telegram', credentialId: 'cred-tg' });
		expect(parsed.integrations?.[1]).toMatchObject({
			type: 'slack',
			credentialId: 'cred-1',
		});
	});

	describe('mcpServers', () => {
		const base = {
			name: 'test',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'my-key',
			instructions: 'Be helpful.',
		};

		it('parses a minimal MCP server entry with defaults', () => {
			const parsed = AgentJsonConfigSchema.parse({
				...base,
				mcpServers: [{ name: 'github', url: 'https://api.example.test/mcp' }],
			});
			expect(parsed.mcpServers?.[0]).toMatchObject({
				name: 'github',
				url: 'https://api.example.test/mcp',
				transport: 'streamableHttp',
				authentication: 'none',
			});
		});

		it('accepts a native OAuth2 credential type', () => {
			const parsed = AgentJsonConfigSchema.parse({
				...base,
				mcpServers: [
					{
						name: 'github',
						url: 'https://api.githubcopilot.com/mcp/',
						authentication: 'githubOAuth2Api',
						credential: 'github-credential',
					},
				],
			});

			expect(parsed.mcpServers?.[0].authentication).toBe('githubOAuth2Api');
		});

		it('rejects duplicate MCP server names', () => {
			expect(() =>
				AgentJsonConfigSchema.parse({
					...base,
					mcpServers: [
						{ name: 'dup', url: 'https://a.example.test/mcp' },
						{ name: 'dup', url: 'https://b.example.test/mcp' },
					],
				}),
			).toThrow();
		});

		it('preserves human-readable MCP server names', () => {
			const parsed = AgentJsonConfigSchema.parse({
				...base,
				mcpServers: [{ name: 'Linear production (EU)', url: 'https://a.example.test/mcp' }],
			});

			expect(parsed.mcpServers?.[0].name).toBe('Linear production (EU)');
		});

		it('rejects whitespace-only MCP server names', () => {
			expect(() =>
				AgentJsonConfigSchema.parse({
					...base,
					mcpServers: [{ name: '   ', url: 'https://a.example.test/mcp' }],
				}),
			).toThrow();
		});

		it('rejects more than 20 MCP server entries', () => {
			const servers = Array.from({ length: 21 }, (_, i) => ({
				name: `s${i}`,
				url: 'https://a.example.test/mcp',
			}));
			expect(() => AgentJsonConfigSchema.parse({ ...base, mcpServers: servers })).toThrow();
		});

		it('parses MCP tool permissions', () => {
			const parsed = AgentJsonConfigSchema.parse({
				...base,
				mcpServers: [
					{
						name: 'github',
						url: 'https://a.example.test/mcp',
						toolPermissions: {
							categories: { read: 'always_allow', write: 'require_approval' },
							tools: { delete_repository: 'blocked' },
						},
					},
				],
			});
			expect(parsed.mcpServers?.[0].toolPermissions).toEqual({
				categories: { read: 'always_allow', write: 'require_approval' },
				tools: { delete_repository: 'blocked' },
			});
		});

		it('rejects an unknown MCP tool permission', () => {
			expect(() =>
				AgentJsonConfigSchema.parse({
					...base,
					mcpServers: [
						{
							name: 'github',
							url: 'https://a.example.test/mcp',
							toolPermissions: {
								categories: { read: 'always_allow', write: 'ask' },
							},
						},
					],
				}),
			).toThrow();
		});
	});
});
