import {
	AgentEvent,
	type Agent as RuntimeAgent,
	type AgentEventData,
	type GenerateResult,
	type StreamChunk,
	type StreamResult,
} from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { ExecutionsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { EvalLlmMockHandler } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { AgentEvaluationService } from '@/modules/agents/evaluation/agent-evaluation.service';
import type {
	AgentEvaluationPreparation,
	AgentSubAgentUsageReport,
} from '@/modules/agents/evaluation/agent-evaluation.contracts';

import { EvalAgentExecutionService, mcpUrlsMatch } from '../agent-execution.service';
import { generateAgentScenarioSeed } from '../agent-scenario-seed';
import { createMcpMockFetch } from '../mcp-mock-fetch';
import { createLlmMockHandler } from '../mock-handler';
import type { EvalSimGym } from '../sim-gym';
import { asStreamingAgent, streamOfResult } from './streaming-agent.fixture';

vi.mock('@/modules/agents/evaluation/agent-evaluation.service', () => ({
	AgentEvaluationService: class AgentEvaluationService {},
}));
vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiProxyFetch: vi.fn(() => vi.fn()) }));
vi.mock('../agent-scenario-seed', () => ({ generateAgentScenarioSeed: vi.fn() }));
vi.mock('../mcp-mock-fetch', () => ({ createMcpMockFetch: vi.fn(() => vi.fn()) }));
vi.mock('../mock-handler', () => ({ createLlmMockHandler: vi.fn() }));

const logger = mock<Logger>();
const agentEvaluation = mock<AgentEvaluationService>();
const user = mock<User>({ id: 'user/123:raw' });

/** Mocks still describe the agent. The harness reads `{ agent, runOptions }`. */
function mockBuildRuntime() {
	const buildRuntime = vi.fn();
	const isRuntime = (
		value: unknown,
	): value is { agent: object; runOptions: (options: never) => unknown } => {
		if (typeof value !== 'object' || value === null) return false;
		const candidate = value as { agent?: unknown; runOptions?: unknown };
		return (
			typeof candidate.runOptions === 'function' &&
			typeof candidate.agent === 'object' &&
			candidate.agent !== null
		);
	};
	// The service streams the Agent: the fixture plays the mock's results back as streams.
	const streaming = (agent: object) => asStreamingAgent(agent);
	const wrap = (value: unknown) =>
		isRuntime(value)
			? { ...value, agent: streaming(value.agent) }
			: { agent: streaming(value as object), runOptions: <T>(options: T) => options };
	const wrapReturn = async (value: unknown) => wrap(value instanceof Promise ? await value : value);

	const resolved = buildRuntime.mockResolvedValue.bind(buildRuntime);
	buildRuntime.mockResolvedValue = ((value: unknown) =>
		resolved(wrap(value))) as typeof buildRuntime.mockResolvedValue;
	const resolvedOnce = buildRuntime.mockResolvedValueOnce.bind(buildRuntime);
	buildRuntime.mockResolvedValueOnce = ((value: unknown) =>
		resolvedOnce(wrap(value))) as typeof buildRuntime.mockResolvedValueOnce;
	const impl = buildRuntime.mockImplementation.bind(buildRuntime);
	buildRuntime.mockImplementation = ((fn: (...args: never[]) => unknown) =>
		impl(
			async (...args: never[]) => await wrapReturn(fn(...args)),
		)) as typeof buildRuntime.mockImplementation;
	const returnOnce = buildRuntime.mockReturnValueOnce.bind(buildRuntime);
	buildRuntime.mockReturnValueOnce = ((value: unknown) =>
		returnOnce(wrapReturn(value))) as typeof buildRuntime.mockReturnValueOnce;
	return buildRuntime;
}

const buildRuntime = mockBuildRuntime();

const baseConfig: AgentJsonConfig = {
	name: 'Support agent',
	model: 'openai/gpt-5',
	credential: 'cred-1',
	instructions: 'Help with support tickets.',
	tools: [
		{
			type: 'node',
			name: 'Slack Tool',
			node: { nodeType: 'n8n-nodes-base.slackTool', nodeTypeVersion: 1, nodeParameters: {} },
		},
	],
} as unknown as AgentJsonConfig;

function setConfig(config: AgentJsonConfig) {
	const preparation: AgentEvaluationPreparation = {
		config,
		tools: [{ name: 'Slack_Tool', kind: 'node', nodeType: 'n8n-nodes-base.slackTool' }],
		skippedFeatures: [],
		buildRuntime,
	};
	agentEvaluation.prepare.mockResolvedValue({ preparation });
	agentEvaluation.evalBackgroundJobs.mockResolvedValue({
		running: 0,
		awaitingApproval: 0,
		unreceived: [],
	});
}

const seed = {
	openingMessage: 'Hi, I need help with order #123',
	globalContext: 'Customer jane@example.com',
	toolHints: { Slack_Tool: 'Posting succeeds' },
	warnings: [],
};

const makeGenerateResult = (overrides: Partial<GenerateResult> = {}): GenerateResult =>
	({
		runId: 'run-1',
		messages: [
			{ role: 'user', content: [{ type: 'text', text: seed.openingMessage }] },
			{ role: 'assistant', content: [{ type: 'text', text: 'All sorted!' }] },
		],
		toolCalls: [{ tool: 'Slack_Tool', input: { text: 'hi' }, output: { ok: true } }],
		usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
		model: 'openai/gpt-5',
		finishReason: 'stop',
		getState: vi.fn(),
		...overrides,
	}) as unknown as GenerateResult;

const simGym = mock<EvalSimGym>();

function buildService(
	overrides: {
		queueMode?: boolean;
		agentsActive?: boolean;
		mcpRegistryActive?: boolean;
	} = {},
) {
	const executionsConfig = mock<ExecutionsConfig>();
	Object.defineProperty(executionsConfig, 'mode', {
		get: () => (overrides.queueMode ? 'queue' : 'regular'),
	});
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockImplementation((moduleName) => {
		if (moduleName === 'agents') return overrides.agentsActive ?? true;
		if (moduleName === 'mcp-registry') return overrides.mcpRegistryActive ?? true;
		return true;
	});
	return new EvalAgentExecutionService(
		logger,
		executionsConfig,
		moduleRegistry,
		mock<OutboundHttp>(),
		simGym,
	);
}

describe('EvalAgentExecutionService.executeWithLlmMock', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(AgentEvaluationService, agentEvaluation);

		vi.mocked(generateAgentScenarioSeed).mockResolvedValue(seed);
		vi.mocked(createLlmMockHandler).mockReturnValue(
			vi.fn().mockResolvedValue({ body: { ok: true }, statusCode: 200, headers: {} }),
		);
		setConfig({ ...baseConfig });
	});

	afterEach(() => {
		Container.reset();
	});

	const request = { projectId: 'proj-1' };

	it('refuses queue mode upfront', async () => {
		const result = await buildService({ queueMode: true }).executeWithLlmMock(
			'agent-1',
			user,
			request,
		);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/queue mode is not supported/);
		expect(agentEvaluation.prepare).not.toHaveBeenCalled();
	});

	it('refuses when the agents module is inactive', async () => {
		const result = await buildService({ agentsActive: false }).executeWithLlmMock(
			'agent-1',
			user,
			request,
		);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/agents module/);
	});

	it('reports not-accessible when the user lacks agent:execute', async () => {
		agentEvaluation.prepare.mockResolvedValue({
			error: 'Agent agent-1 not found or not accessible',
		});
		const result = await buildService().executeWithLlmMock('agent-1', user, request);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/not found or not accessible/);
	});

	it('refuses when Agents is disabled before making model calls', async () => {
		agentEvaluation.prepare.mockResolvedValue({
			error: 'Agents are disabled. Ask an instance admin to enable them in Settings > Agents.',
		});
		const generate = vi.fn().mockResolvedValue(makeGenerateResult());
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toContain('Agents are disabled');
		expect(generateAgentScenarioSeed).not.toHaveBeenCalled();
		expect(buildRuntime).not.toHaveBeenCalled();
		expect(generate).not.toHaveBeenCalled();
	});

	it('reports not-found when the agent does not exist in the project', async () => {
		agentEvaluation.prepare.mockResolvedValue({
			error: 'Agent agent-1 not found or not accessible',
		});
		const result = await buildService().executeWithLlmMock('agent-1', user, request);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/not found or not accessible/);
	});

	it('reports a config-less agent', async () => {
		agentEvaluation.prepare.mockResolvedValue({
			error: 'Agent agent-1 has no JSON config to run.',
		});
		const result = await buildService().executeWithLlmMock('agent-1', user, request);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/no JSON config/);
	});

	it('surfaces seed-generation failure as a FRAMEWORK ISSUE', async () => {
		vi.mocked(generateAgentScenarioSeed).mockRejectedValue(
			new Error('FRAMEWORK ISSUE: agent scenario seed generation failed — no message'),
		);
		const result = await buildService().executeWithLlmMock('agent-1', user, request);
		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/^FRAMEWORK ISSUE:/);
		expect(buildRuntime).not.toHaveBeenCalled();
	});

	it('scrubs secret values from the case scenario signal but runs the case input verbatim', async () => {
		const generate = vi.fn().mockResolvedValue(makeGenerateResult());
		const close = vi.fn().mockResolvedValue(undefined);
		buildRuntime.mockResolvedValue({ generate, close });

		const secret = 'sk-ABCDEF1234567890ABCDEF1234567890';
		const caseInput = `Refund order #123 with key ${secret}`;
		await buildService().executeWithLlmMock('agent-1', user, request, caseInput);

		// The signal fed to the seed/mock LLM calls has the secret scrubbed...
		const seedArgs = vi.mocked(generateAgentScenarioSeed).mock.calls[0]?.[0];
		expect(seedArgs?.scenarioHints).not.toContain(secret);
		expect(seedArgs?.scenarioHints).toContain('Refund order #123');
		// ...but the agent still receives the verbatim case input.
		expect(generate).toHaveBeenCalledWith(caseInput, expect.anything());
	});

	it('sends a node tool request to the simulated services of a sim run', async () => {
		const innerCredentialsHelper = { getDecrypted: vi.fn() };
		const mockAnswer = vi.fn().mockResolvedValue({ statusCode: 200, body: {}, headers: {} });
		vi.mocked(createLlmMockHandler).mockReturnValue(mockAnswer);
		const generate = vi.fn().mockImplementation(async () => {
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				configureToolAdditionalData: (
					additionalData: Record<string, unknown>,
					ctx: { toolName: string; toolKind: string },
				) => void;
			};
			const additionalData: Record<string, unknown> = {
				credentialsHelper: innerCredentialsHelper,
			};
			instrumentation.configureToolAdditionalData(additionalData, {
				toolName: 'Slack_Tool',
				toolKind: 'node',
			});
			const node = { name: 'Slack_Tool', type: 'n8n-nodes-base.slackTool' } as INode;
			const handler = additionalData.evalLlmMockHandler as EvalLlmMockHandler;

			expect(additionalData.nodeRequestGuard).toBeTypeOf('function');
			// The simulated service answers its own host: the LLM mock stays out.
			expect(
				await handler({ url: 'https://slack.com/api/chat.postMessage' }, node),
			).toBeUndefined();
			expect(mockAnswer).not.toHaveBeenCalled();
			await handler({ url: 'https://api.example.com/orders' }, node);
			expect(mockAnswer).toHaveBeenCalledTimes(1);

			const helper = additionalData.credentialsHelper as {
				getDecrypted: (...args: unknown[]) => Promise<unknown>;
			};
			expect(await helper.getDecrypted({}, { id: 'stored', name: 'Slack' }, 'slackApi')).toEqual({
				accessToken: 'issued-by-tenant',
			});
			expect(innerCredentialsHelper.getDecrypted).not.toHaveBeenCalled();
			return makeGenerateResult();
		});
		buildRuntime.mockResolvedValue({ generate, close: vi.fn().mockResolvedValue(undefined) });
		simGym.tenant.mockResolvedValue({ run: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			sim: {
				simTenant: 'tenant-1',
				simHosts: ['slack.com'],
				credentials: [{ type: 'slackApi', data: { accessToken: 'issued-by-tenant' } }],
			},
		});

		expect(result.errors).toEqual([]);
		expect(simGym.tenant).toHaveBeenCalledWith('tenant-1');
	});

	it('reports a sim run whose tenant does not open as a framework issue', async () => {
		simGym.tenant.mockRejectedValue(new Error('no such tenant'));

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			sim: { simTenant: 'gone', simHosts: ['slack.com'] },
		});

		expect(result.success).toBe(false);
		expect(result.errors).toEqual(['FRAMEWORK ISSUE: no such tenant']);
	});

	it('runs the happy path: real-model turn, mocked tool HTTP, mapped result', async () => {
		const innerCredentialsHelper = { getDecrypted: vi.fn() };
		const close = vi.fn().mockResolvedValue(undefined);
		const generate = vi.fn().mockImplementation(async () => {
			// Simulate a node-tool invocation mid-run: the instrumentation must
			// swap the credentials helper and serve HTTP through the mock.
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				modelFetch?: unknown;
				configureToolAdditionalData: (
					additionalData: Record<string, unknown>,
					ctx: { toolName: string; toolKind: string },
				) => void;
			};
			const additionalData: Record<string, unknown> = {
				credentialsHelper: innerCredentialsHelper,
			};
			instrumentation.configureToolAdditionalData(additionalData, {
				toolName: 'Slack_Tool',
				toolKind: 'node',
			});
			expect(additionalData.credentialsHelper).not.toBe(innerCredentialsHelper);
			const handler = additionalData.evalLlmMockHandler as EvalLlmMockHandler;
			await handler(
				{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: { text: 'hi' } },
				{ name: 'Slack_Tool', type: 'n8n-nodes-base.slackTool' } as INode,
			);
			return makeGenerateResult();
		});
		buildRuntime.mockResolvedValue({ generate, close });

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			scenarioHints: 'Customer asks about order #123',
		});

		expect(result.success).toBe(true);
		expect(result.runId).toBe('run-1');
		expect(result.finalText).toBe('All sorted!');
		expect(result.model).toBe('openai/gpt-5');
		expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 40 });
		expect(result.seed).toEqual(seed);
		expect(result.toolCalls).toHaveLength(1);
		expect(result.toolCalls[0]).toMatchObject({
			tool: 'Slack_Tool',
			kind: 'node',
			mocked: true,
		});
		expect(result.toolCalls[0].interceptedRequests[0]).toMatchObject({
			url: 'https://slack.com/api/chat.postMessage',
			method: 'POST',
			nodeType: 'n8n-nodes-base.slackTool',
			mockResponse: { ok: true },
		});
		expect(close).toHaveBeenCalledTimes(1);

		expect(buildRuntime.mock.calls[0][0].modelFetch).toBeDefined();
	});

	it('attributes MCP calls when the server name requires normalization', async () => {
		const config = {
			...baseConfig,
			mcpServers: [
				{
					name: 'Linear Prod',
					url: 'https://linear.example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
				},
			],
		} as unknown as AgentJsonConfig;
		setConfig(config);
		const generate = vi.fn().mockImplementation(async () => {
			const mcpMockOptions = vi.mocked(createMcpMockFetch).mock.calls[0][0];
			const call = {
				serverName: 'Linear Prod',
				toolName: 'list_issues',
				args: { query: 'bugs' },
				result: { text: 'Issue list', isError: false },
			};
			mcpMockOptions.onToolCall(call);
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				onMcpToolCallSettled?: (event: {
					serverName: string;
					toolName: string;
					modelToolName?: string;
					success: boolean;
				}) => Promise<void> | void;
			};
			await instrumentation.onMcpToolCallSettled?.({
				serverName: call.serverName,
				toolName: call.toolName,
				modelToolName: 'Linear_Prod_list_issues',
				success: true,
			});
			return makeGenerateResult({
				toolCalls: [
					{
						tool: 'Linear_Prod_list_issues',
						input: { query: 'bugs' },
						output: { text: 'Issue list' },
					},
				],
			});
		});
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.toolCalls).toHaveLength(1);
		expect(result.toolCalls[0]).toMatchObject({
			tool: 'Linear_Prod_list_issues',
			kind: 'mcp',
			mocked: true,
		});
		expect(result.toolCalls[0].interceptedRequests).toHaveLength(1);
	});

	it('attributes colliding MCP tools by their exact model-facing names', async () => {
		const config = {
			...baseConfig,
			mcpServers: [
				{
					name: 'Linear Prod',
					url: 'https://linear.example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
				},
			],
		} as unknown as AgentJsonConfig;
		setConfig(config);
		const firstModelName = 'Linear_Prod_read_file_12345678';
		const secondModelName = 'Linear_Prod_read_file_87654321';
		const firstArgs = { path: 'first.txt' };
		const secondArgs = { path: 'second.txt' };
		const generate = vi.fn().mockImplementation(async () => {
			const mcpMockOptions = vi.mocked(createMcpMockFetch).mock.calls[0][0];
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				onMcpToolCallSettled?: (event: {
					serverName: string;
					toolName: string;
					modelToolName?: string;
					success: boolean;
				}) => Promise<void> | void;
			};
			const calls = [
				{
					serverName: 'Linear Prod',
					toolName: 'read file',
					args: firstArgs,
					result: { text: 'first', isError: false },
					modelToolName: firstModelName,
				},
				{
					serverName: 'Linear Prod',
					toolName: 'read_file',
					args: secondArgs,
					result: { text: 'second', isError: false },
					modelToolName: secondModelName,
				},
			];
			for (const call of calls) {
				mcpMockOptions.onToolCall(call);
				await instrumentation.onMcpToolCallSettled?.({
					serverName: call.serverName,
					toolName: call.toolName,
					modelToolName: call.modelToolName,
					success: true,
				});
			}
			return makeGenerateResult({
				toolCalls: [
					{ tool: firstModelName, input: calls[0].args, output: { text: 'first' } },
					{ tool: secondModelName, input: calls[1].args, output: { text: 'second' } },
				],
			});
		});
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.toolCalls).toHaveLength(2);
		expect(result.toolCalls).toEqual([
			expect.objectContaining({
				tool: firstModelName,
				kind: 'mcp',
				mocked: true,
				interceptedRequests: [expect.objectContaining({ requestBody: firstArgs })],
			}),
			expect.objectContaining({
				tool: secondModelName,
				kind: 'mcp',
				mocked: true,
				interceptedRequests: [expect.objectContaining({ requestBody: secondArgs })],
			}),
		]);
	});

	it('uses explicit non-blocked tools as the canonical catalog when both categories are blocked', async () => {
		const config = {
			...baseConfig,
			mcpServers: [
				{
					name: 'Restricted MCP',
					url: 'https://custom.example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
					toolPermissions: {
						categories: { read: 'blocked', write: 'blocked' },
						tools: {
							search: 'always_allow',
							update: 'require_approval',
							delete: 'blocked',
						},
					},
				},
			],
		} as unknown as AgentJsonConfig;
		setConfig(config);
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		await buildService({ mcpRegistryActive: false }).executeWithLlmMock('agent-1', user, request);

		expect(createMcpMockFetch).toHaveBeenCalledWith(
			expect.objectContaining({
				knownToolsByServer: {
					'Restricted MCP': [
						{ name: 'search', description: 'search' },
						{ name: 'update', description: 'update' },
					],
				},
			}),
		);
	});

	it('serves fallback web search through the instrumentation', async () => {
		const fullConfig = {
			...baseConfig,
			model: 'mistral/mistral-large',
			config: { webSearch: { enabled: true, provider: 'brave', credential: 'cred-2' } },
			subAgents: { agents: [{ agentId: 'child-1' }] },
		} as unknown as AgentJsonConfig;
		setConfig(fullConfig);
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		const instrumentation = buildRuntime.mock.calls[0][0] as {
			webSearch?: unknown;
			transformDelegatedAgentConfig?: (
				config: AgentJsonConfig,
				context: { subAgentId: string },
			) => AgentJsonConfig;
		};
		expect(instrumentation.webSearch).toBeDefined();
		expect(result.skippedFeatures).toEqual([]);
	});

	it('runs the Agent on the clock the request pins and reports it', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			agentRun: { now: '2027-09-13T09:00:00+02:00', timezone: 'Europe/Berlin' },
		});

		const instrumentation = buildRuntime.mock.calls[0][0] as { pinnedClock?: unknown };
		const pinned = { now: '2027-09-13T09:00:00+02:00', timezone: 'Europe/Berlin' };
		expect(instrumentation.pinnedClock).toEqual(pinned);
		expect(result.success).toBe(true);
		expect(result.pinnedClock).toEqual(pinned);
	});

	it('starts the memory clock at the pinned date and lets it run on', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			agentRun: { now: '2027-09-13T09:00:00+02:00' },
		});

		const instrumentation = buildRuntime.mock.calls[0][0] as { memoryClock?: () => Date };
		const pinned = new Date('2027-09-13T07:00:00Z').getTime();
		const first = instrumentation.memoryClock?.().getTime() ?? 0;
		expect(first).toBeGreaterThanOrEqual(pinned);
		expect(first).toBeLessThan(pinned + 60_000);
		expect(instrumentation.memoryClock?.().getTime()).toBeGreaterThanOrEqual(first);
	});

	it('dates the seed and the tool mocks from the clock the request pins', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		await buildService().executeWithLlmMock('agent-1', user, {
			...request,
			agentRun: { now: '2027-09-13T09:00:00+02:00' },
		});

		const now = new Date('2027-09-13T07:00:00Z');
		expect(vi.mocked(generateAgentScenarioSeed).mock.calls[0]?.[0].now).toEqual(now);
		expect(vi.mocked(createLlmMockHandler).mock.calls[0]?.[0]?.now).toEqual(now);
		expect(vi.mocked(createMcpMockFetch).mock.calls[0]?.[0].now).toEqual(now);
	});

	it('runs the Agent on the real clock when the request pins none', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(makeGenerateResult()),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		const instrumentation = buildRuntime.mock.calls[0][0] as {
			pinnedClock?: unknown;
			memoryClock?: unknown;
		};
		expect(instrumentation.pinnedClock).toBeUndefined();
		expect(instrumentation.memoryClock).toBeUndefined();
		expect(result.pinnedClock).toBeUndefined();
	});

	it('surfaces errored tool calls omitted from the run result via the intercepted ledger', async () => {
		// Node tools throw on failure and the SDK drops them from
		// GenerateResult.toolCalls — the intercepted request (e.g. an injected
		// channel_not_found) must still reach the judge.
		const generate = vi.fn().mockImplementation(async () => {
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				configureToolAdditionalData: (
					additionalData: Record<string, unknown>,
					ctx: { toolName: string; toolKind: string },
				) => void;
			};
			const additionalData: Record<string, unknown> = { credentialsHelper: {} };
			instrumentation.configureToolAdditionalData(additionalData, {
				toolName: 'Slack_Tool',
				toolKind: 'node',
			});
			const handler = additionalData.evalLlmMockHandler as EvalLlmMockHandler;
			await handler({ url: 'https://slack.com/api/chat.postMessage', method: 'POST' }, {
				name: 'Slack_Tool',
				type: 'n8n-nodes-base.slackTool',
			} as INode);
			return makeGenerateResult({ toolCalls: [] });
		});
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.toolCalls).toHaveLength(1);
		expect(result.toolCalls[0]).toMatchObject({
			tool: 'Slack_Tool',
			kind: 'node',
			mocked: true,
			error: expect.stringContaining('interceptedRequests'),
		});
		expect(result.toolCalls[0].interceptedRequests).toHaveLength(1);
	});

	it('snapshots the tool ledger body so node-side mutation cannot rewrite the evidence', async () => {
		// Same aliasing hazard as the workflow ledger: `callEvalMockHandler` returns
		// this body to the node tool, and nodes like OpenAI's json_schema mode parse
		// fields in place — the judge must still see what was actually served.
		const served = { output: [{ content: [{ type: 'output_text', text: '{"a":1}' }] }] };
		vi.mocked(createLlmMockHandler).mockReturnValue(
			vi.fn().mockResolvedValue({ body: served, statusCode: 200, headers: {} }),
		);
		const generate = vi.fn().mockImplementation(async () => {
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				configureToolAdditionalData: (
					additionalData: Record<string, unknown>,
					ctx: { toolName: string; toolKind: string },
				) => void;
			};
			const additionalData: Record<string, unknown> = { credentialsHelper: {} };
			instrumentation.configureToolAdditionalData(additionalData, {
				toolName: 'Slack_Tool',
				toolKind: 'node',
			});
			const handler = additionalData.evalLlmMockHandler as EvalLlmMockHandler;
			const response = await handler({ url: 'https://slack.com/api/x', method: 'POST' }, {
				name: 'Slack_Tool',
				type: 'n8n-nodes-base.slackTool',
			} as INode);
			// Node code mutates the body it was handed.
			(response?.body as typeof served).output[0].content[0].text = { a: 1 } as never;
			return makeGenerateResult({ toolCalls: [] });
		});
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		const recorded = result.toolCalls[0].interceptedRequests?.[0].mockResponse as typeof served;
		expect(recorded.output[0].content[0].text).toBe('{"a":1}');
	});

	it('auto-approves suspended tool calls and flags them', async () => {
		const suspended = makeGenerateResult({
			pendingSuspend: [
				{
					runId: 'run-1',
					toolCallId: 'tc-1',
					toolName: 'Danger_Tool',
					input: {},
					suspendPayload: {},
				},
			],
		});
		const finished = makeGenerateResult({
			toolCalls: [{ tool: 'Danger_Tool', input: {}, output: { done: true } }],
		});
		const generate = vi.fn().mockResolvedValue(suspended);
		const approve = vi.fn().mockResolvedValue(finished);
		const runOptions = vi.fn(
			<T extends object>(options: T, _scope: { sessionId?: string; agentId: string }) => ({
				...options,
			}),
		);
		buildRuntime.mockResolvedValue({
			agent: { generate, approve, close: vi.fn() },
			runOptions,
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(approve).toHaveBeenCalledWith(
			'generate',
			expect.objectContaining({ runId: 'run-1', toolCallId: 'tc-1' }),
		);
		expect(generate.mock.calls[0][1]).toBe(runOptions.mock.results[0]?.value);
		expect(runOptions.mock.calls[0]?.[1]).toEqual({
			sessionId: generate.mock.calls[0][1].persistence.threadId,
			agentId: 'agent-1',
		});
		expect(generate.mock.calls[0][1].abortSignal).toBe(buildRuntime.mock.calls[0][1]);
		expect(approve.mock.calls[0][1].abortSignal).toBe(buildRuntime.mock.calls[0][1]);
		expect(result.success).toBe(true);
		// Pre-suspension segment calls are preserved alongside the approved one.
		expect(result.toolCalls.find((call) => call.tool === 'Danger_Tool')).toMatchObject({
			autoApproved: true,
		});
	});

	describe('timing and usage', () => {
		const start = Date.parse('2026-12-15T10:00:00.000Z');

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(start);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('records the time of the first tool call and of the end of the turn', async () => {
			const handlers: ((data: AgentEventData) => void)[] = [];
			const on = vi.fn((event: AgentEvent, handler: (data: AgentEventData) => void) => {
				if (event === AgentEvent.ToolExecutionStart) handlers.push(handler);
			});
			const generate = vi.fn().mockImplementation(async () => {
				vi.setSystemTime(start + 400);
				for (const handler of handlers) {
					handler({
						type: AgentEvent.ToolExecutionStart,
						toolCallId: 'tc-1',
						toolName: 'Slack_Tool',
						args: {},
					});
				}
				vi.setSystemTime(start + 1500);
				return makeGenerateResult();
			});
			buildRuntime.mockResolvedValue({ generate, on, close: vi.fn() });

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(result.turnTimings).toEqual([
				{
					startedAt: '2026-12-15T10:00:00.000Z',
					// The replayed stream sends its first chunk after generate() returned.
					firstTokenMs: 1500,
					firstToolCallMs: 400,
					endMs: 1500,
					usage: { inputTokens: 100, outputTokens: 40 },
				},
			]);
		});

		it('reports the cache split, reasoning tokens and cost of the turn', async () => {
			const usage = {
				promptTokens: 100,
				completionTokens: 40,
				totalTokens: 140,
				cost: 0.003,
				inputTokenDetails: { cacheRead: 70, cacheWrite: 20 },
				outputTokenDetails: { reasoning: 8 },
			};
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(makeGenerateResult({ usage })),
				close: vi.fn(),
			});

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(result.usage).toEqual({
				inputTokens: 100,
				outputTokens: 40,
				cacheReadTokens: 70,
				cacheWriteTokens: 20,
				reasoningTokens: 8,
				costUsd: 0.003,
			});
		});

		it('adds the usage of every approval segment of the turn', async () => {
			const suspended = makeGenerateResult({
				usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110, cost: 0.25 },
				pendingSuspend: [
					{
						runId: 'run-1',
						toolCallId: 'tc-1',
						toolName: 'Danger_Tool',
						input: {},
						suspendPayload: {},
					},
				],
			});
			const finished = makeGenerateResult({
				usage: { promptTokens: 300, completionTokens: 30, totalTokens: 330, cost: 0.5 },
			});
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(suspended),
				approve: vi.fn().mockResolvedValue(finished),
				close: vi.fn(),
			});

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			const total = { inputTokens: 400, outputTokens: 40, costUsd: 0.75 };
			expect(result.usage).toEqual(total);
			expect(result.turnTimings?.[0].usage).toEqual(total);
		});

		it('streams the turn and records when the first token arrived', async () => {
			const chunks: StreamChunk[] = [
				{ type: 'start-step' },
				{ type: 'text-delta', id: 't1', delta: 'All sorted!' },
				{ type: 'finish', finishReason: 'stop', model: 'openai/gpt-5' },
			];
			const stream = vi.fn(async (): Promise<StreamResult> => {
				const played = streamOfResult(makeGenerateResult({ toolCalls: [] }));
				return {
					...played,
					// No read-ahead: the clock moves when the eval reads the chunk.
					stream: new ReadableStream<StreamChunk>(
						{
							pull(controller) {
								const chunk = chunks.shift();
								if (!chunk) return controller.close();
								if (chunk.type === 'text-delta') vi.setSystemTime(start + 350);
								if (chunk.type === 'finish') vi.setSystemTime(start + 900);
								controller.enqueue(chunk);
							},
						},
						{ highWaterMark: 0 },
					),
				};
			});
			buildRuntime.mockResolvedValue({ stream, on: vi.fn(), close: vi.fn() });

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(stream).toHaveBeenCalledTimes(1);
			expect(result.success).toBe(true);
			expect(result.finalText).toBe('All sorted!');
			expect(result.turnTimings).toEqual([
				{ startedAt: '2026-12-15T10:00:00.000Z', firstTokenMs: 350, endMs: 900 },
			]);
		});

		it('resumes an approval over the stream', async () => {
			const suspended = makeGenerateResult({
				pendingSuspend: [
					{
						runId: 'run-1',
						toolCallId: 'tc-1',
						toolName: 'Danger_Tool',
						input: {},
						suspendPayload: {},
					},
				],
			});
			const stream = vi.fn(async () => streamOfResult(suspended));
			const approve = vi.fn(async () => streamOfResult(makeGenerateResult()));
			buildRuntime.mockResolvedValue({ stream, approve, on: vi.fn(), close: vi.fn() });

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(approve).toHaveBeenCalledWith(
				'stream',
				expect.objectContaining({ runId: 'run-1', toolCallId: 'tc-1' }),
			);
			expect(result.success).toBe(true);
		});

		it('records the usage of the sub-agents beside the parent usage, not in it', async () => {
			const generate = vi.fn().mockImplementation(async () => {
				const instrumentation = buildRuntime.mock.calls[0][0] as {
					onSubAgentUsage: (report: AgentSubAgentUsageReport) => void;
				};
				instrumentation.onSubAgentUsage({
					subAgentId: 'agent-2',
					subAgentName: 'Researcher',
					mode: 'delegated',
					model: 'anthropic/claude-haiku-5-5',
					usage: { promptTokens: 500, completionTokens: 50, totalTokens: 550, cost: 0.2 },
				});
				instrumentation.onSubAgentUsage({
					subAgentId: 'agent-2',
					subAgentName: 'Researcher',
					mode: 'delegated',
					task: 'title',
					model: 'anthropic/claude-haiku-5-5',
					usage: { promptTokens: 30, completionTokens: 5, totalTokens: 35, cost: 0.01 },
					reportId: 'report-1',
				});
				return makeGenerateResult({
					usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110, cost: 0.05 },
				});
			});
			buildRuntime.mockResolvedValue({ generate, close: vi.fn() });

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			const subAgentUsage = [
				{
					agent: 'agent-2',
					agentName: 'Researcher',
					mode: 'delegated',
					model: 'anthropic/claude-haiku-5-5',
					usage: { inputTokens: 500, outputTokens: 50, costUsd: 0.2 },
				},
				{
					agent: 'agent-2',
					agentName: 'Researcher',
					mode: 'delegated',
					task: 'title',
					model: 'anthropic/claude-haiku-5-5',
					usage: { inputTokens: 30, outputTokens: 5, costUsd: 0.01 },
					reportId: 'report-1',
				},
			];
			expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 10, costUsd: 0.05 });
			expect(result.subAgentUsage).toEqual(subAgentUsage);
			expect(result.turnTimings?.[0]).toMatchObject({
				usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.05 },
				subAgentUsage,
			});
		});

		it('times a turn that failed', async () => {
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockImplementation(async () => {
					vi.setSystemTime(start + 250);
					throw new Error('provider down');
				}),
				close: vi.fn(),
			});

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(result.success).toBe(false);
			expect(result.turnTimings).toEqual([{ startedAt: '2026-12-15T10:00:00.000Z', endMs: 250 }]);
		});
	});

	describe('approval policy', () => {
		const suspendOn = (toolName: string) =>
			makeGenerateResult({
				pendingSuspend: [
					{ runId: 'run-1', toolCallId: 'tc-1', toolName, input: {}, suspendPayload: {} },
				],
			});
		const declined = (tool: string) =>
			makeGenerateResult({
				toolCalls: [
					{
						tool,
						input: {},
						output: { declined: true, message: `Tool "${tool}" was not approved` },
					},
				],
			});

		it('denies every suspended tool call when the policy is deny', async () => {
			const approve = vi.fn();
			const deny = vi.fn().mockResolvedValue(declined('Danger_Tool'));
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(suspendOn('Danger_Tool')),
				approve,
				deny,
				close: vi.fn(),
			});

			const result = await buildService().executeWithLlmMock('agent-1', user, {
				...request,
				approvals: 'deny',
			});

			expect(deny).toHaveBeenCalledWith(
				'generate',
				expect.objectContaining({ runId: 'run-1', toolCallId: 'tc-1' }),
			);
			expect(approve).not.toHaveBeenCalled();
			expect(result.success).toBe(true);
			const call = result.toolCalls.find((c) => c.tool === 'Danger_Tool');
			expect(call).toMatchObject({ approvalDenied: true });
			expect(call?.autoApproved).toBeUndefined();
		});

		it('denies only the listed tools and approves the others', async () => {
			const deny = vi.fn().mockResolvedValue(declined('Delete_Tool'));
			const approve = vi.fn().mockResolvedValue(suspendOn('Delete_Tool'));
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(suspendOn('Send_Tool')),
				approve,
				deny,
				close: vi.fn(),
			});

			const result = await buildService().executeWithLlmMock('agent-1', user, {
				...request,
				approvals: { deny: ['Delete_Tool'] },
			});

			expect(approve).toHaveBeenCalledTimes(1);
			expect(deny).toHaveBeenCalledTimes(1);
			const call = result.toolCalls.find((c) => c.tool === 'Delete_Tool');
			expect(call?.approvalDenied).toBe(true);
			expect(call?.autoApproved).toBeUndefined();
		});

		it('matches a denied tool by the name call_tool resolves to', async () => {
			const deny = vi.fn().mockResolvedValue(makeGenerateResult());
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(
					makeGenerateResult({
						pendingSuspend: [
							{
								runId: 'run-1',
								toolCallId: 'tc-1',
								toolName: 'call_tool',
								input: { tool: 'delete_card', arguments: {} },
								suspendPayload: {},
							},
						],
					}),
				),
				approve: vi.fn(),
				deny,
				close: vi.fn(),
			});

			await buildService().executeWithLlmMock('agent-1', user, {
				...request,
				approvals: { deny: ['delete_card'] },
			});

			expect(deny).toHaveBeenCalledTimes(1);
		});

		it('matches a denied tool that a sub-agent calls by the name in its approval request', async () => {
			const approve = vi.fn();
			const deny = vi.fn().mockResolvedValue(makeGenerateResult());
			buildRuntime.mockResolvedValue({
				generate: vi.fn().mockResolvedValue(
					makeGenerateResult({
						pendingSuspend: [
							{
								runId: 'run-1',
								toolCallId: 'tc-1',
								toolName: 'delegate_to_mailer',
								input: { task: 'send the summary' },
								suspendPayload: { type: 'approval', toolName: 'send_email', args: {} },
							},
						],
					}),
				),
				approve,
				deny,
				close: vi.fn(),
			});

			await buildService().executeWithLlmMock('agent-1', user, {
				...request,
				approvals: { deny: ['send_email'] },
			});

			expect(deny).toHaveBeenCalledTimes(1);
			expect(approve).not.toHaveBeenCalled();
		});
	});

	it('flags only the deferred tool that suspended, not every call_tool', async () => {
		const suspended = makeGenerateResult({
			pendingSuspend: [
				{
					runId: 'run-1',
					toolCallId: 'tc-1',
					toolName: 'call_tool',
					input: { tool: 'setup_workflow', arguments: {} },
					suspendPayload: {},
				},
			],
		});
		const finished = makeGenerateResult({
			toolCalls: [
				{ tool: 'call_tool', input: { tool: 'setup_workflow', arguments: {} }, output: {} },
				{ tool: 'call_tool', input: { tool: 'get_node_types', arguments: {} }, output: {} },
			],
		});
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(suspended),
			approve: vi.fn().mockResolvedValue(finished),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		// Records name the tool that ran, not the call_tool dispatcher.
		const toolNames = result.toolCalls.map((call) => call.tool);
		expect(toolNames).toEqual(expect.arrayContaining(['setup_workflow', 'get_node_types']));
		expect(toolNames).not.toContain('call_tool');
		const flagOf = (tool: string) =>
			result.toolCalls.find((call) => call.tool === tool)?.autoApproved;
		expect(flagOf('setup_workflow')).toBe(true);
		expect(flagOf('get_node_types')).toBeUndefined();
	});

	it.each(['construction', 'generation'])(
		'maps a thrown %s failure into an error result and closes an acquired runtime',
		async (stage) => {
			const close = vi.fn().mockResolvedValue(undefined);
			const error = new Error('failed');
			if (stage === 'construction') buildRuntime.mockRejectedValueOnce(error);
			else {
				buildRuntime.mockResolvedValue({
					generate: vi.fn().mockRejectedValue(error),
					close,
				});
			}

			const result = await buildService().executeWithLlmMock('agent-1', user, request);

			expect(result.success).toBe(false);
			const prefix =
				stage === 'construction' ? 'Failed to build agent runtime' : 'Agent run failed';
			expect(result.errors).toEqual([`${prefix}: failed`]);
			expect(close).toHaveBeenCalledTimes(stage === 'construction' ? 0 : 1);
		},
	);

	// Killed for TIME, not by the builder. The harness classifies this off the wording
	// ("exceeded its …s eval budget", `isServerBudgetStop`) and routes it to the timeout
	// path; reported as a plain `Agent run failed:` it scored as a builder verdict —
	// exactly the misattribution the budget plumbing exists to prevent.
	it.each(['construction', 'generation'])(
		'reports a %s budget abort as a timeout and closes runtimes that finish late',
		async (stage) => {
			const construction = createDeferredPromise<RuntimeAgent>();
			const runtime = mock<RuntimeAgent>();
			const generate = runtime.generate.mockImplementation(async (_message, opts) => {
				// What AbortSignal.timeout does once the budget elapses.
				await new Promise((resolve) => setTimeout(resolve, 5));
				throw Object.assign(new Error('The operation was aborted due to timeout'), {
					name: 'TimeoutError',
					signalAborted: opts?.abortSignal?.aborted,
				});
			});
			const close = runtime.close.mockRejectedValue(new Error('teardown failed'));
			if (stage === 'construction') buildRuntime.mockReturnValueOnce(construction.promise);
			else buildRuntime.mockResolvedValue(runtime);

			const result = await buildService().executeWithLlmMock('agent-1', user, {
				...request,
				timeoutMs: 1,
			});

			expect(result.success).toBe(false);
			expect(result.errors[0]).toMatch(/exceeded its \d+s eval budget/);
			expect(result.errors[0]).not.toMatch(/Agent run failed/);
			if (stage === 'construction') {
				construction.resolve(runtime);
				await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
				expect(generate).not.toHaveBeenCalled();
			}
			expect(logger.warn).toHaveBeenCalledWith('[EvalAgentMock] Agent runtime teardown failed', {
				error: 'teardown failed',
			});
		},
		1_000,
	);

	it('flips success off when the run finishes with a model error', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi
				.fn()
				.mockResolvedValue(
					makeGenerateResult({ error: new Error('rate limited'), finishReason: 'error' }),
				),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/Model run error: rate limited/);
	});

	it('persists and cleans up an ephemeral eval thread on single-shot runs', async () => {
		const generate = vi.fn().mockResolvedValue(makeGenerateResult());
		buildRuntime.mockResolvedValue({ generate, close: vi.fn() });
		agentEvaluation.ensureEvalThread.mockResolvedValue({
			n8nAgentSandbox: { projectId: 'proj-1', principalHash: 'hash-1' },
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.success).toBe(true);
		expect(agentEvaluation.ensureEvalThread).toHaveBeenCalledTimes(1);
		const ensureArg = agentEvaluation.ensureEvalThread.mock.calls[0][0];
		expect(ensureArg).toEqual({
			threadId: expect.any(String),
			agentId: 'agent-1',
			agentName: baseConfig.name,
			projectId: 'proj-1',
			userId: user.id,
		});
		expect(generate.mock.calls[0][1]).toMatchObject({
			persistence: {
				threadId: ensureArg.threadId,
				resourceId: `eval-${ensureArg.threadId}`,
				hostMetadata: { n8nAgentSandbox: { projectId: 'proj-1', principalHash: 'hash-1' } },
			},
		});
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledWith({
			projectId: 'proj-1',
			agentId: 'agent-1',
			userId: user.id,
			threadIds: [ensureArg.threadId],
		});
	});

	it('records failed tool calls from GenerateResult.toolCalls with their error message', async () => {
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(
				makeGenerateResult({
					toolCalls: [
						{
							tool: 'create_plan',
							input: { document: { title: 'Research plan', items: [] } },
							output: undefined,
							error: 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed',
						},
					],
				}),
			),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.success).toBe(true);
		expect(result.toolCalls).toEqual([
			{
				tool: 'create_plan',
				kind: 'other',
				input: { document: { title: 'Research plan', items: [] } },
				output: undefined,
				error: 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed',
				mocked: false,
				interceptedRequests: [],
			},
		]);
	});

	it('uses dispatchedTool when call_tool entries already carry unwrapped input', async () => {
		agentEvaluation.prepare.mockResolvedValue({
			preparation: {
				config: baseConfig,
				tools: [{ name: 'log_shift_escalation', kind: 'workflow' }],
				skippedFeatures: [],
				buildRuntime,
			},
		});
		buildRuntime.mockResolvedValue({
			generate: vi.fn().mockResolvedValue(
				makeGenerateResult({
					toolCalls: [
						{
							tool: 'call_tool',
							dispatchedTool: 'log_shift_escalation',
							input: { shift_id: 'SHIFT-204', details: { reason: 'timeout', summary: '12m' } },
							output: { ok: true },
						},
					],
				}),
			),
			close: vi.fn(),
		});

		const result = await buildService().executeWithLlmMock('agent-1', user, request);

		expect(result.toolCalls).toEqual([
			{
				tool: 'log_shift_escalation',
				kind: 'workflow',
				input: { shift_id: 'SHIFT-204', details: { reason: 'timeout', summary: '12m' } },
				output: { ok: true },
				mocked: false,
				interceptedRequests: [],
			},
		]);
	});
});

describe('mcpUrlsMatch', () => {
	it.each([
		['https://mcp.notion.com/mcp', 'https://mcp.notion.com/mcp', true],
		['https://mcp.notion.com/mcp/', 'https://mcp.notion.com/mcp', true],
		['https://mcp.notion.com/mcp/v2', 'https://mcp.notion.com/mcp', true],
		['https://mcp.notion.com/mcp-two', 'https://mcp.notion.com/mcp', false],
		['https://mcp.acme.com', 'https://mcp.acme.com.evil.example/mcp', false],
		['https://mcp.linear.app/mcp', 'https://mcp.notion.com/mcp', false],
	])('%s vs %s -> %s', (configUrl, remoteUrl, expected) => {
		expect(mcpUrlsMatch(configUrl, remoteUrl)).toBe(expected);
		expect(mcpUrlsMatch(remoteUrl, configUrl)).toBe(expected);
	});
});
