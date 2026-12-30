import { randomUUID } from 'node:crypto';

import type {
	InstanceAiEvalAgentScenarioSeed,
	ToolCallEvidence,
	ToolTestCapability,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { Service } from '@n8n/di';
import type { FetchFn } from '@n8n/agents';
import type { IHttpRequestMethods, INode } from 'n8n-workflow';

import type {
	OpenWorldInput,
	SimulatedAgent,
	SimulatedReply,
	SimulationBackend,
	SimulationWorld,
	ToolCallContext,
} from '@/modules/agents/simulation/tool-simulation.contracts';

import type { AgentSeedToolSummary } from './agent-scenario-seed';

const MAX_SCENARIO_HINT_CHARS = 2_000;

const DEFAULT_MCP_MOCK_ORIGIN = 'https://mcp.invalid';

/** Loads the mocks when a test run opens a world, so a normal startup does not load them. */
async function loadMocks() {
	const [executionService, scenarioSeed, mcpMock, mockHandler, sanitizer, webSearchMock] =
		await Promise.all([
			import('./agent-execution.service.js'),
			import('./agent-scenario-seed.js'),
			import('./mcp-mock-fetch.js'),
			import('@/llm-mock/mock-handler.js'),
			import('@/llm-mock/request-sanitizer.js'),
			import('./web-search-mock.js'),
		]);
	return {
		...executionService,
		...scenarioSeed,
		...mcpMock,
		...mockHandler,
		...sanitizer,
		...webSearchMock,
	};
}

type Mocks = Awaited<ReturnType<typeof loadMocks>>;

const LOOKUP_UNSUPPORTED: SimulatedReply = {
	outcome: 'unsupported',
	detail: 'The test world does not have this list yet.',
};

/** Tool kinds the LLM mock can answer. n8n blocks the other kinds before they get here. */
const SERVED_KINDS = new Set<ToolTestCapability['kind']>(['node', 'workflow', 'mcp', 'web_search']);

/**
 * Simulation backend on the agent eval LLM mock: every reply is `made_up`. A world is a scenario
 * seed from the chat's first message, so later replies stay coherent. A saved world holds the
 * seed and the scenario hints, so another main restores the same scenario.
 */
@Service()
export class LlmMockSimulationBackend implements SimulationBackend {
	readonly id = 'llm-mock' as const;

	/** The scenario of each open world, by world ID. */
	private readonly scenarios = new Map<string, SavedLlmMockWorld>();

	constructor(
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	async describeTools(agent: SimulatedAgent): Promise<ToolTestCapability[]> {
		return await Promise.resolve(
			agent.tools.map(
				(tool): ToolTestCapability =>
					SERVED_KINDS.has(tool.kind)
						? { toolName: tool.toolName, kind: tool.kind, testability: 'simulated' }
						: {
								toolName: tool.toolName,
								kind: tool.kind,
								testability: 'blocked',
								reason: 'unsupported_by_simulator',
								detail: 'The LLM mock cannot answer this kind of tool.',
							},
			),
		);
	}

	async openWorld({ agent, firstMessage, signal }: OpenWorldInput): Promise<SimulationWorld> {
		const mocks = await loadMocks();
		const scenarioHints = mocks.truncateForLlm(
			mocks.redactSecretValuePatterns(firstMessage),
			MAX_SCENARIO_HINT_CHARS,
		);
		const seed = await untilStopped(
			mocks.generateAgentScenarioSeed({
				agentName: agent.name,
				instructions: agent.instructions,
				tools: seedTools(agent),
				scenarioHints,
				...(signal ? { signal } : {}),
			}),
			signal,
		);
		return await this.buildWorld(mocks, `llm-mock-${randomUUID()}`, agent, seed, scenarioHints);
	}

	async saveWorld(worldId: string): Promise<string | undefined> {
		const scenario = this.scenarios.get(worldId);
		return await Promise.resolve(scenario ? JSON.stringify(scenario) : undefined);
	}

	/** Builds the world again from the saved seed and hints, not from the chat input of the turn. */
	async restoreWorld(
		worldId: string,
		saved: unknown,
		{ agent }: OpenWorldInput,
	): Promise<SimulationWorld> {
		if (!isSavedLlmMockWorld(saved)) {
			throw new UnexpectedError(`The saved LLM mock world is not ${SAVED_WORLD_FORMAT} format.`);
		}
		return await this.buildWorld(
			await loadMocks(),
			worldId,
			agent,
			saved.seed,
			saved.scenarioHints,
		);
	}

	async closeWorld(worldId: string): Promise<void> {
		this.scenarios.delete(worldId);
		await Promise.resolve();
	}

	private async buildWorld(
		mocks: Mocks,
		worldId: string,
		agent: SimulatedAgent,
		seed: InstanceAiEvalAgentScenarioSeed,
		scenarioHints: string,
	): Promise<SimulationWorld> {
		const {
			createLlmMockHandler,
			createMcpMockFetch,
			createWebSearchMock,
			resolveCanonicalMcpCatalogs,
			MCP_MOCK_GENERATION_FAILURE_PREFIX,
			WEB_SEARCH_MOCK_FAILURE_NOTE,
		} = mocks;
		const httpMock = createLlmMockHandler({
			scenarioHints,
			globalContext: seed.globalContext,
			nodeHints: seed.toolHints,
		});
		// The mock tells servers apart by URL. The simulator never gets the real one, so each
		// server gets a URL made from its name, under its origin for a registry catalog match.
		const mcpServers = agent.tools
			.filter((tool) => tool.kind === 'mcp')
			.map((tool) => {
				const origin = tool.origin === undefined ? undefined : safeMcpOrigin(tool.origin);
				return {
					name: tool.toolName,
					url: mockMcpUrl(tool.toolName, origin),
					origin,
					description: tool.description,
				};
			});
		const mcpFetch: FetchFn = createMcpMockFetch({
			servers: mcpServers,
			agentInstructions: agent.instructions,
			scenarioHints,
			globalContext: seed.globalContext,
			serverHints: seed.toolHints,
			knownToolsByServer: await resolveCanonicalMcpCatalogs(
				mcpServers.map((server) => ({
					name: server.name,
					url: server.origin ?? server.url,
					transport: 'streamableHttp' as const,
					authentication: 'none',
				})),
				this.moduleRegistry,
				this.logger,
			),
			logger: this.logger,
			onToolCall: () => {},
		});
		const webSearch = createWebSearchMock({
			agentInstructions: agent.instructions,
			scenarioHints,
			globalContext: seed.globalContext,
			searchHint: seed.toolHints?.web_search,
			logger: this.logger,
			onSearch: () => {},
		});

		this.scenarios.set(worldId, { format: SAVED_WORLD_FORMAT, seed, scenarioHints });
		return {
			worldId,
			backend: this.id,
			handleRequest: async (request, call): Promise<SimulatedReply> => {
				// A stopped run neither starts nor waits for a generation.
				const { signal } = call;
				// The mock writes nothing, but a held send or change shows as held in the test chat.
				const evidence = heldWriteEvidence(call);
				if (signal?.aborted) throw stoppedError();
				// A lookup takes only the state of a world, and every reply here is made up. So the
				// mock does not pay for a reply that n8n would not use.
				if (call.lookup) return LOOKUP_UNSUPPORTED;
				if (request.protocol === 'web_search') {
					const body = await untilStopped(webSearch(request.args, { signal }), signal);
					if (body.note === WEB_SEARCH_MOCK_FAILURE_NOTE) {
						return { outcome: 'unavailable', detail: 'The LLM mock failed to answer this search.' };
					}
					return { outcome: 'served', source: 'made_up', ...evidence, status: 200, body };
				}
				if (request.protocol === 'mcp') {
					const server = mcpServers.find((entry) => entry.name === request.server);
					if (!server) {
						return {
							outcome: 'unsupported',
							detail: 'The LLM mock does not know this MCP server.',
						};
					}
					const response = await untilStopped(
						mcpFetch(server.url, {
							method: request.method,
							headers: { 'content-type': 'application/json', ...(request.headers ?? {}) },
							...(request.body === undefined
								? {}
								: {
										body:
											typeof request.body === 'string'
												? request.body
												: JSON.stringify(request.body),
									}),
							...(signal ? { signal } : {}),
						}),
						signal,
					);
					const text = await response.text();
					// The MCP mock reports a failure as a JSON-RPC internal error, or a failed tool
					// generation as an error result with a fixed text.
					if (
						isMcpInternalError(text) ||
						isMcpGenerationFailure(text, MCP_MOCK_GENERATION_FAILURE_PREFIX)
					) {
						return {
							outcome: 'unavailable',
							detail: 'The LLM mock failed to answer this MCP call.',
						};
					}
					return {
						outcome: 'served',
						source: 'made_up',
						...evidence,
						status: response.status,
						headers: Object.fromEntries(response.headers.entries()),
						body: text,
					};
				}
				const node: INode = {
					id: call.toolCallId ?? call.toolName,
					name: call.toolName,
					type: call.nodeType ?? 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				};
				const response = await untilStopped(
					httpMock(
						{
							url: request.url,
							method: request.method as IHttpRequestMethods,
							headers: request.headers,
							body: request.body as never,
						},
						node,
						// The handler stops the model call and records no write when this signal aborts.
						signal,
					),
					signal,
				);
				if (!response) {
					return { outcome: 'unsupported', detail: 'The LLM mock could not answer this request.' };
				}
				// A failed generation comes back as a 200 with an error marker, not as a reply.
				if (isMockGenerationError(response.body)) {
					return { outcome: 'unavailable', detail: 'The LLM mock failed to answer this request.' };
				}
				return {
					outcome: 'served',
					source: 'made_up',
					...evidence,
					status: response.statusCode,
					headers: response.headers,
					body: response.body,
				};
			},
		};
	}
}

const SAVED_WORLD_FORMAT = 'n8n-llm-mock-world';

interface SavedLlmMockWorld {
	format: typeof SAVED_WORLD_FORMAT;
	seed: InstanceAiEvalAgentScenarioSeed;
	scenarioHints: string;
}

function isSavedLlmMockWorld(value: unknown): value is SavedLlmMockWorld {
	if (typeof value !== 'object' || value === null) return false;
	const { format, seed, scenarioHints } = value as Record<string, unknown>;
	if (format !== SAVED_WORLD_FORMAT || typeof scenarioHints !== 'string') return false;
	if (typeof seed !== 'object' || seed === null) return false;
	const { globalContext, toolHints } = seed as Record<string, unknown>;
	return (
		typeof globalContext === 'string' &&
		typeof toolHints === 'object' &&
		toolHints !== null &&
		Object.values(toolHints).every((hint) => typeof hint === 'string')
	);
}

/** `world_write` for every reply of a call that n8n holds as a send or change. Reads get none. */
function heldWriteEvidence(call: ToolCallContext): { evidence?: ToolCallEvidence[] } {
	return call.actionMode === 'write_hold' ? { evidence: ['world_write'] } : {};
}

function mockMcpUrl(serverName: string, origin = DEFAULT_MCP_MOCK_ORIGIN): string {
	return `${origin}/n8n-mcp-server/${encodeURIComponent(serverName)}`;
}

/**
 * Keep only the scheme and host of an HTTP(S) URL. The mock puts the URL in its prompt, and the
 * user info, path or query of a real URL can hold a key.
 */
function safeMcpOrigin(origin: string): string {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return DEFAULT_MCP_MOCK_ORIGIN;
	}
	return url.protocol === 'http:' || url.protocol === 'https:'
		? url.origin
		: DEFAULT_MCP_MOCK_ORIGIN;
}

function seedTools(agent: SimulatedAgent): AgentSeedToolSummary[] {
	return agent.tools
		.filter((tool) => SERVED_KINDS.has(tool.kind))
		.map((tool) => ({
			name: tool.toolName,
			kind: tool.kind === 'web_search' ? 'other' : (tool.kind as AgentSeedToolSummary['kind']),
			...(tool.description ? { description: tool.description } : {}),
			...(tool.nodeType ? { nodeType: tool.nodeType } : {}),
		}));
}

function isMockGenerationError(body: unknown): boolean {
	return typeof body === 'object' && body !== null && '_evalMockError' in body;
}

function stoppedError() {
	return new OperationalError('The test run was stopped.');
}

/** Stops waiting for a generation when the run stops. The session then blocks the call. */
async function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return await work;
	return await new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(stoppedError());
		signal.addEventListener('abort', onAbort, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
		// The abort event does not fire again for a signal that is already aborted.
		if (signal.aborted) onAbort();
	});
}

/** A `tools/call` result that the MCP mock made because it failed to generate one. */
function isMcpGenerationFailure(text: string, failurePrefix: string): boolean {
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== 'object' || parsed === null || !('result' in parsed)) return false;
		const result = parsed.result;
		if (typeof result !== 'object' || result === null || !('isError' in result)) return false;
		if (result.isError !== true || !('content' in result) || !Array.isArray(result.content)) {
			return false;
		}
		const first: unknown = result.content[0];
		return (
			typeof first === 'object' &&
			first !== null &&
			'text' in first &&
			typeof first.text === 'string' &&
			first.text.startsWith(failurePrefix)
		);
	} catch {
		return false;
	}
}

const JSON_RPC_INTERNAL_ERROR = -32603;

function isMcpInternalError(text: string): boolean {
	try {
		const parsed: unknown = JSON.parse(text);
		return (
			typeof parsed === 'object' &&
			parsed !== null &&
			'error' in parsed &&
			typeof parsed.error === 'object' &&
			parsed.error !== null &&
			'code' in parsed.error &&
			parsed.error.code === JSON_RPC_INTERNAL_ERROR
		);
	} catch {
		return false;
	}
}
