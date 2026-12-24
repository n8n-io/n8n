import type { ProviderOptions } from '@ai-sdk/provider-utils';
import { getProviderPrefix } from '@n8n/ai-utilities/agent-config';
import type { JSONSchema7 } from 'json-schema';

import { getModelCost } from './catalog';
import type { Eval } from './eval';
import type { McpClient } from './mcp-client';
import { Memory, normalizeMemoryConfig, resolveMemoryConfigDefaults } from './memory';
import { Telemetry } from './telemetry';
import { wrapToolForApproval } from './tool';
import type { VectorStore } from './vector-store';
import {
	createContextCueProvider,
	type ContextCueProviderOptions,
	type ContextCueSet,
} from '../context-cues';
import {
	AgentRuntime,
	type AgentRuntimeConfig,
	type ContextCueProvider,
	type VolatileInstructionsProvider,
} from '../runtime/loop/agent-runtime';
import { ensureUniqueMcpToolNames } from '../runtime/mcp/mcp-tool-resolver';
import { RECALL_MEMORY_TOOL_NAME } from '../runtime/memory/episodic-memory';
import { FLAG_MEMORY_TOOL_NAME } from '../runtime/memory/episodic-memory-capture';
import type {
	MemoryTaskEvent,
	MemoryTaskInfo,
	ScopedMemoryTaskEvent,
} from '../runtime/memory/scoped-memory-task-runner';
import { AgentMessageList } from '../runtime/model/message-list';
import { resolveNativeToolDeferral } from '../runtime/model/model-factory';
import type { FetchFn } from '../runtime/model/model-factory';
import { mergeProviderOptions } from '../runtime/model/prompt-cache';
import { AgentEventBus } from '../runtime/state/event-bus';
import { RunStateManager } from '../runtime/state/run-state';
import { assertFunctionId } from '../runtime/telemetry/function-id';
import { deriveSubAgentTelemetry } from '../runtime/telemetry/sub-agent-telemetry';
import { CALL_TOOL_TOOL_NAME, FIND_TOOLS_TOOL_NAME } from '../runtime/tools/tool-catalog';
import {
	DELEGATE_SUB_AGENT_TOOL_NAME,
	INLINE_SUB_AGENT_ID,
	createDelegateSubAgentTool,
	generateResultToDelegateSubAgentOutput,
	getInlineDelegateSubAgentToolOptions,
	isDelegateSubAgentTool,
	renderDelegateSubAgentPrompt,
	type DelegateSubAgentCancelRequest,
	type DelegateSubAgentRequest,
	type DelegateSubAgentResumeRequest,
	type DelegateSubAgentRunnerHelpers,
	type DelegateSubAgentToolOutput,
	type InlineSubAgentProviderToolsResolver,
	type SubAgentTaskDifficulty,
} from '../runtime/tools/delegate-sub-agent-tool';
import { isSdkOwnedBuiltInTool } from '../runtime/tools/sdk-owned-tool';
import { WRITE_TODOS_TOOL_NAME } from '../runtime/tools/write-todos-tool';
import {
	appendSkillCatalogToInstructions,
	createRuntimeSkillSource,
	createRuntimeSkillTools,
	RUNTIME_SKILL_TOOL_NAMES,
} from '../skills';
import type { RuntimeSkill, RuntimeSkillSource } from '../skills';
import type {
	AgentEventHandler,
	AgentMiddleware,
	BuiltAgent,
	BuiltEval,
	BuiltFileStore,
	BuiltGuardrail,
	BuiltMemory,
	BuiltProviderTool,
	BuiltTool,
	BuiltTelemetry,
	ToolCallInterceptor,
	CheckpointStore,
	ExecutionOptions,
	FinishReason,
	GenerateResult,
	MemoryConfig,
	ModelConfig,
	Provider,
	PromptCachingConfig,
	NativeToolDeferralConfig,
	ToolDeferralConfig,
	ReasoningLevel,
	RunOptions,
	StreamResult,
	ThinkingConfig,
	ThinkingConfigFor,
	TokenUsage,
	ResumeOptions,
	McpConnectionFailedEvent,
} from '../types';
import type { AnyZodSchema } from '../types/sdk/tool';
import type { AgentEvent } from '../types/runtime/event';
import type { StreamChunk } from '../types/sdk/agent';
import type { AgentBuilder } from '../types/sdk/agent-builder';
import type { AgentMessage } from '../types/sdk/message';
import { getCatalogModelId, modelConfigToId } from '../utils/model';
import type { Workspace } from '../workspace/workspace';

type ToolParameter = BuiltTool | { build(): BuiltTool };

const SDK_INLINE_SUB_AGENT_BLOCKED_TOOL_NAMES = new Set([
	DELEGATE_SUB_AGENT_TOOL_NAME,
	FLAG_MEMORY_TOOL_NAME,
	RECALL_MEMORY_TOOL_NAME,
	WRITE_TODOS_TOOL_NAME,
]);

const SDK_RESERVED_BUILTIN_TOOL_NAMES = new Set([
	DELEGATE_SUB_AGENT_TOOL_NAME,
	WRITE_TODOS_TOOL_NAME,
]);

function configuredSubAgentNotFound(request: DelegateSubAgentRequest): DelegateSubAgentToolOutput {
	return {
		status: 'failed',
		taskPath: request.taskPath,
		answer: '',
		error: `No configured subagent matched "${request.subAgentId}". Use "inline" for an inline sub-agent, or pass one of the configured subagent IDs.`,
	};
}

interface DeferredToolOptions {
	search?: {
		topK?: number;
	};
	/** Tool catalog mode: the tool group these tools are listed under. Default: `tools`. */
	group?: string;
	/** Tool catalog mode: one line on what the tool group holds, shown next to its tool names. */
	groupDescription?: string;
	/** Tool catalog mode: include each tool's description in the catalog list instead of names only. */
	includeDescriptions?: boolean;
}

type ActiveRuntime = {
	runtime: AgentRuntime;
	bus: AgentEventBus;
};

/** An observer or reflector task event, the kinds `memoryTaskObserver` reports. */
function isObservationalMemoryTaskEvent(event: MemoryTaskEvent): event is ScopedMemoryTaskEvent {
	return event.task.taskKind !== 'episodic';
}

/** True when every runtime drained before `timeoutMs` runs out. */
async function settlesWithin(work: Promise<boolean[]>, timeoutMs: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timedOut = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), timeoutMs);
	});
	try {
		return await Promise.race([work.then((drained) => drained.every(Boolean)), timedOut]);
	} finally {
		clearTimeout(timer);
	}
}

type MemoryTaskObserver =
	| ((event: ScopedMemoryTaskEvent) => void)
	| ((event: MemoryTaskEvent) => void);

/** The `memoryTaskObserver` overloads take an observer of every task event
 *  exactly when `includeEpisodic` is set. */
function observesEpisodic(
	_observer: MemoryTaskObserver,
	options: { includeEpisodic?: boolean } | undefined,
): _observer is (event: MemoryTaskEvent) => void {
	return options?.includeEpisodic === true;
}

/** Drains of a finished run's background tasks before the agent stops waiting for them. */
const MAX_SETTLE_DRAINS = 10;

/** `Agent.waitForBackgroundTasks` ran out of time, or tasks kept scheduling more. Lists the memory tasks still in flight. */
export class BackgroundTasksTimeoutError extends Error {
	constructor(
		readonly timeoutMs: number,
		readonly inFlightTasks: MemoryTaskInfo[],
	) {
		const kinds = inFlightTasks.map((task) => `${task.taskKind} (${task.status})`).join(', ');
		super(`Background tasks did not settle within ${timeoutMs}ms${kinds ? `: ${kinds}` : ''}`);
		this.name = 'BackgroundTasksTimeoutError';
	}
}

/** Options for attaching a workspace to an agent. */
export interface WorkspaceRegistrationOptions {
	/**
	 * Register the workspace's tools as deferred instead of loading them eagerly.
	 * Pair with `.toolDeferral({ mode: 'tool-catalog' })` to expose them through
	 * the tool catalog; otherwise they follow the agent's configured deferral mode.
	 */
	deferred?: boolean;
	/** Tool group name for deferred workspace tools in the tool catalog. Defaults to `'workspace'`. */
	group?: string;
	/** One-line description of the workspace tools in the tool catalog. */
	groupDescription?: string;
}

/** Options for registering an MCP client on an agent. */
export interface McpRegistrationOptions {
	/**
	 * Register this client's tools as deferred instead of loading them eagerly.
	 * Pair with `.toolDeferral({ mode: 'tool-catalog' })` to expose them through
	 * the tool catalog; otherwise they follow the agent's configured deferral mode.
	 */
	deferred?: boolean;
	/** Tool group name for deferred MCP tools in the tool catalog. Defaults to each tool's MCP server name. */
	group?: string;
	/** One-line description of this MCP server's tools in the tool catalog. */
	groupDescription?: string;
}

/**
 * Lightweight read-only view of an agent's configured state.
 * Returned by `Agent.snapshot` for testing and debugging purposes.
 */
export interface AgentSnapshot {
	/** Agent name. */
	name: string;
	/** Parsed model identifier. Both fields are null if no model has been set. */
	model: { provider: string | null; name: string | null };
	/** Instruction text passed to `.instructions()`, or null if not set. */
	instructions: string | null;
	/** Minimal description of each directly registered tool. */
	tools: ReadonlyArray<{ name: string; description: string | undefined }>;
	/** Minimal description of each deferred tool registered via `.deferredTool()`. */
	deferredTools: ReadonlyArray<{
		name: string;
		description: string | undefined;
		group?: string;
	}>;
	/** True when `.memory()` has been configured. */
	hasMemory: boolean;
	/** True when observation-log memory has been configured on the memory builder. */
	hasObservationalMemory: boolean;
	/** True when episodic memory has been configured on the memory builder. */
	hasEpisodicMemory: boolean;
	/** The provider-specific thinking config if set, otherwise null. */
	thinking: ThinkingConfig | null;
	/** The provider-agnostic reasoning level if set, otherwise null. */
	reasoning: ReasoningLevel | null;
	/** The prompt caching config if set via `.promptCaching()`, otherwise null. */
	promptCaching: PromptCachingConfig | null;
	nativeToolDeferral: NativeToolDeferralConfig | null;
	toolDeferral: ToolDeferralConfig | null;
	/** Tool-call concurrency limit if set, otherwise null. */
	toolCallConcurrency: number | null;
}

/**
 * Builder for creating AI agents with a fluent API.
 *
 * Usage:
 * ```typescript
 * const agent = new Agent('assistant')
 *   .model('anthropic', 'claude-sonnet-4')
 *   .instructions('You are a helpful assistant.')
 *   .tool(searchTool);
 *
 * const result = await agent.generate('Hello!');
 * ```
 */

export class Agent implements BuiltAgent, AgentBuilder {
	readonly name: string;

	private modelConfig?: ModelConfig;

	private modelFetchValue?: FetchFn;

	private functionIdValue?: string;

	private instructionProviderOpts?: ProviderOptions;

	private instructionsText?: string;

	private tools: BuiltTool[] = [];

	private deferredTools: BuiltTool[] = [];

	private deferredToolSearchTopK: number | undefined;

	private nativeToolDeferralConfig?: NativeToolDeferralConfig;

	private toolDeferralConfig?: ToolDeferralConfig;

	private deferredToolGroups: Record<string, string> = {};

	private deferredToolGroupDescriptions: Record<string, string> = {};

	private deferredDescribedTools = new Set<string>();

	private providerTools: BuiltProviderTool[] = [];

	private skillSource?: RuntimeSkillSource;

	private hasRuntimeSkillTool = false;

	private memoryConfig?: MemoryConfig;

	private fileStoreValue?: BuiltFileStore;

	private onMemoryTaskEvent?: (event: MemoryTaskEvent) => void;

	// TODO: Guardrails are accepted by the builder API for forward
	// compatibility but not yet wired to the runtime.
	private inputGuardrails: BuiltGuardrail[] = [];

	private outputGuardrails: BuiltGuardrail[] = [];

	private agentEvals: BuiltEval[] = [];

	private outputSchema?: AnyZodSchema | JSONSchema7;

	private checkpointStore?: 'memory' | CheckpointStore;

	private runStateManager?: RunStateManager;

	private thinkingConfig?: ThinkingConfig;

	private reasoningLevel?: ReasoningLevel;

	private maxOutputTokensLimit?: number;

	private promptCachingConfig?: PromptCachingConfig;

	private concurrencyValue?: number;

	private toolCallInterceptorValue?: ToolCallInterceptor;

	private telemetryBuilder?: Telemetry;

	private telemetryConfig?: BuiltTelemetry;

	private middlewares: AgentMiddleware[] = [];

	private mcpClients: Array<{ client: McpClient; options?: McpRegistrationOptions }> = [];

	/**
	 * MCP connection failures reported by a host that loads MCP tools outside
	 * an attached `McpClient` (e.g. Instance AI's `McpClientManager`).
	 * Merged with `mcpClients`-sourced failures by `getMcpConnectionFailures()`.
	 */
	private externalMcpConnectionFailures: McpConnectionFailedEvent[] = [];

	private volatileInstructionsProviderValue?: VolatileInstructionsProvider;

	private contextCueProviders: ContextCueProvider[] = [];

	private defaultExecutionOptions?: ExecutionOptions;

	private buildPromise: Promise<AgentRuntimeConfig> | undefined;

	private agentHandlers = new Map<AgentEvent, Set<AgentEventHandler>>();

	private activeRuntimes = new Set<ActiveRuntime>();

	/** Finished runtimes whose background tasks have not settled yet. */
	private settlingRuntimes = new Set<AgentRuntime>();

	private workspaceInstance?: Workspace;
	private workspaceOptions?: WorkspaceRegistrationOptions;

	constructor(name: string) {
		this.name = name;
	}

	hasCheckpointStorage(): boolean {
		return this.checkpointStore !== undefined;
	}

	hasMemory(): boolean {
		return this.memoryConfig !== undefined;
	}

	/**
	 * Set the model with provider type information.
	 *
	 * @example
	 * ```typescript
	 * // Typed form — enables provider-specific config on .thinking() etc.
	 * agent.model('anthropic', 'claude-sonnet-5-5')
	 *
	 * // Untyped form — backwards compatible
	 * agent.model('anthropic/claude-sonnet-5-5')
	 * ```
	 */
	model(providerOrIdOrConfig: string | ModelConfig, modelName?: string): this {
		if (typeof providerOrIdOrConfig === 'string') {
			this.modelConfig = modelName ? `${providerOrIdOrConfig}/${modelName}` : providerOrIdOrConfig;
		} else {
			this.modelConfig = providerOrIdOrConfig;
		}
		return this;
	}

	/**
	 * Provide a proxy-aware `fetch` for the agent's model and catalog calls. When unset, model
	 * construction falls back to the ambient HTTP_PROXY resolver.
	 */
	modelFetch(fetch: FetchFn): this {
		this.modelFetchValue = fetch;
		return this;
	}

	/**
	 * Name the caller of this agent's model calls, sent as the `x-n8n-function-id`
	 * header (for example `instance-ai.orchestrator`). Sub-agents send
	 * `<id>.subagent`. When unset, no header is sent. Only `[A-Za-z0-9._-]`: fetch
	 * rejects a header value outside Latin-1 on every call.
	 */
	functionId(id: string): this {
		assertFunctionId(id);
		this.functionIdValue = id;
		return this;
	}

	/** Set the system instructions for the agent. Required before building. */
	instructions(text: string, options?: { providerOptions?: ProviderOptions }): this {
		this.instructionsText = text;
		this.instructionProviderOpts = options?.providerOptions;
		return this;
	}

	/** Set the provider that supplies host instructions before each model call. */
	volatileInstructionsProvider(provider: VolatileInstructionsProvider): this {
		this.volatileInstructionsProviderValue = provider;
		return this;
	}

	/** Add a provider of context cues that the runtime appends to the conversation before each model call. */
	contextCueProvider(provider: ContextCueProvider): this {
		this.contextCueProviders.push(provider);
		return this;
	}

	/**
	 * Add skill-scoped context cues. Before each model call, the runtime
	 * retrieves the cues that match the current step and adds them to the conversation.
	 * Without an embedding model, retrieval uses BM25.
	 */
	contextCues(
		sets: readonly ContextCueSet[],
		options: Omit<ContextCueProviderOptions, 'sets'> = {},
	): this {
		return this.contextCueProvider(createContextCueProvider({ ...options, sets }));
	}

	/** Add a tool to the agent's capabilities. Accepts a built tool or a Tool builder (which will be built automatically). Can also accept an array of tools. */
	tool(t: ToolParameter | ToolParameter[]): this {
		const tools = Array.isArray(t) ? t : [t];
		const builtTools = tools.map((tool) => ('build' in tool ? tool.build() : tool));
		for (const built of builtTools) {
			this.assertToolRegistrationAllowed(built);
		}
		this.tools.push(...builtTools);
		return this;
	}

	/** Attach a vector store as a search tool. Accepts a VectorStore builder. */
	vectorStore(
		store: VectorStore,
		options?: { name?: string; description?: string; filterableKeys?: Record<string, string> },
	): this {
		return this.tool(store.asTool(options));
	}

	/** Set which tools stay eager under provider tool search, the default deferral mode. */
	nativeToolDeferral(config: NativeToolDeferralConfig): this {
		this.nativeToolDeferralConfig = { eagerToolNames: [...config.eagerToolNames] };
		return this;
	}

	/**
	 * Choose how deferred tools reach the model. `provider` (default) uses the
	 * provider's tool search when the model supports it. `tool-catalog` lists tool
	 * names in the prompt and runs them through `find_tools` and `call_tool`.
	 */
	toolDeferral(config: ToolDeferralConfig): this {
		this.toolDeferralConfig = { mode: config.mode };
		return this;
	}

	/** Add tools that the model discovers on demand. See `toolDeferral()` for how. */
	deferredTool(t: ToolParameter | ToolParameter[], options?: DeferredToolOptions): this {
		const tools = Array.isArray(t) ? t : [t];
		for (const tool of tools) {
			const built = 'build' in tool ? tool.build() : tool;
			this.assertToolRegistrationAllowed(built);
			this.deferredTools.push(built);
			if (options?.group) this.deferredToolGroups[built.name] = options.group;
			if (options?.includeDescriptions) this.deferredDescribedTools.add(built.name);
		}
		if (options?.group && options.groupDescription) {
			this.deferredToolGroupDescriptions[options.group] = options.groupDescription;
		}
		if (options?.search?.topK !== undefined) {
			this.deferredToolSearchTopK = options.search.topK;
		}
		return this;
	}

	/**
	 * Add runtime-loadable skills to the agent. The model sees only a compact
	 * name/description catalog in the system prompt, then calls `load_skill`
	 * to retrieve the full instructions for a relevant skill.
	 */
	skills(sourceOrSkills: RuntimeSkillSource | RuntimeSkill[]): this {
		const source = Array.isArray(sourceOrSkills)
			? createRuntimeSkillSource(sourceOrSkills)
			: sourceOrSkills;

		this.removeRuntimeSkillTools();
		this.skillSource = source;
		if (source.registry.skills.length === 0) return this;

		const reservedTool = [...this.tools, ...this.deferredTools].find((tool) =>
			RUNTIME_SKILL_TOOL_NAMES.has(tool.name),
		);
		if (reservedTool) {
			throw new Error(`Tool name "${reservedTool.name}" is reserved for runtime skills`);
		}

		this.tools.push(...createRuntimeSkillTools(source));
		this.hasRuntimeSkillTool = true;
		return this;
	}

	/** Add a provider-defined tool (e.g. Anthropic web search, OpenAI code interpreter). */
	providerTool(builtProviderTool: BuiltProviderTool): this {
		this.providerTools.push(builtProviderTool);
		return this;
	}

	/** Read the declared tools. Lists tools added via tool() and deferredTool(). */
	get declaredTools(): BuiltTool[] {
		return [...this.tools, ...this.deferredTools];
	}

	/** Set the memory configuration. Accepts a MemoryConfig, Memory builder, or bare BuiltMemory. */
	memory(m: MemoryConfig | Memory | BuiltMemory): this {
		if (m instanceof Memory) {
			// Memory builder — call build()
			this.memoryConfig = m.build();
		} else if ('memory' in m) {
			// MemoryConfig — validate the same invariants as the builder path
			this.memoryConfig = normalizeMemoryConfig(m);
		} else if (
			typeof m === 'object' &&
			m !== null &&
			typeof m.getMessages === 'function' &&
			typeof m.saveMessages === 'function'
		) {
			// Bare BuiltMemory — wrap in minimal config
			this.memoryConfig = { memory: m };
		} else {
			throw new Error(
				'Invalid memory configuration. Use: new Memory() for in-process memory, ' +
					'or new Memory().storage(myBuiltMemoryBackend) for a persistent backend. ' +
					'See the Memory class documentation for all options.',
			);
		}
		return this;
	}

	/**
	 * Observe the lifecycle of background memory tasks. By default only the
	 * observational-memory tasks (observer, reflector). With `includeEpisodic`,
	 * also episodic memory processing (`taskKind: 'episodic'`). A second call
	 * replaces the observer.
	 */
	memoryTaskObserver(observer: (event: ScopedMemoryTaskEvent) => void): this;
	memoryTaskObserver(
		observer: (event: MemoryTaskEvent) => void,
		options: { includeEpisodic: true },
	): this;
	memoryTaskObserver(observer: MemoryTaskObserver, options?: { includeEpisodic?: boolean }): this {
		if (observesEpisodic(observer, options)) {
			this.onMemoryTaskEvent = observer;
		} else {
			this.onMemoryTaskEvent = (event) => {
				if (isObservationalMemoryTaskEvent(event)) observer(event);
			};
		}
		return this;
	}

	/** Inject the host store that hydrates file-reference content parts before LLM calls. */
	fileStore(store: BuiltFileStore): this {
		this.fileStoreValue = store;
		return this;
	}

	/** Add a middleware. */
	middleware(m: AgentMiddleware): this {
		this.middlewares.push(m);
		return this;
	}

	// TODO: guardrails can be a middleware internally
	/** Add an input guardrail. Accepts a built guardrail or a Guardrail builder. */
	inputGuardrail(g: BuiltGuardrail | { build(): BuiltGuardrail }): this {
		this.inputGuardrails.push('_config' in g ? g : g.build());
		return this;
	}

	/** Add an output guardrail. Accepts a built guardrail or a Guardrail builder. */
	outputGuardrail(g: BuiltGuardrail | { build(): BuiltGuardrail }): this {
		this.outputGuardrails.push('_config' in g ? g : g.build());
		return this;
	}

	/** Add an eval to run after each agent response. Accepts an Eval builder or BuiltEval. */
	eval(e: Eval | BuiltEval | { ensureBuilt(): BuiltEval }): this {
		const built = '_run' in e ? e : (e as Eval).ensureBuilt();
		this.agentEvals.push(built);
		return this;
	}

	/**
	 * Set the checkpoint storage for tool suspend/resume (human-in-the-loop).
	 * Required when any tool uses `.suspend()` / `.resume()`.
	 *
	 * - `'memory'` — in-process storage (lost on restart, fine for dev)
	 * - A storage provider instance (e.g. `new LibSQLStore(...)`, `new PgStore(...)`)
	 *
	 * @example
	 * ```typescript
	 * const agent = new Agent('assistant')
	 *   .model('anthropic/claude-sonnet-5-5')
	 *   .instructions('...')
	 *   .tool(dangerousTool) // has .suspend() / .resume()
	 *   .checkpoint('memory');
	 * ```
	 */
	checkpoint(storage: 'memory' | CheckpointStore): this {
		if (this.checkpointStore !== storage) {
			this.runStateManager = undefined;
		}
		this.checkpointStore = storage;
		return this;
	}

	/**
	 * Set a structured output schema. When set, the agent's response will be
	 * parsed into a typed object matching the schema, available as `result.output`.
	 *
	 * Accepts either a Zod schema or a raw JSON Schema. JSON Schema is useful
	 * when the schema is supplied dynamically (e.g. entered in a workflow node)
	 * and there is no Zod type to compile against.
	 *
	 * @example
	 * ```typescript
	 * const agent = new Agent('extractor')
	 *   .model('anthropic/claude-sonnet-5-5')
	 *   .instructions('Extract structured data.')
	 *   .structuredOutput(z.object({
	 *     code: z.string(),
	 *     explanation: z.string(),
	 *   }));
	 *
	 * const result = await agent.generate('...');
	 * console.log(result.structuredOutput); // { code: '...', explanation: '...' }
	 * ```
	 */
	structuredOutput(schema: AnyZodSchema | JSONSchema7): this {
		this.outputSchema = schema;
		return this;
	}

	/**
	 * Enable extended thinking / reasoning for the agent.
	 * The config type is inferred from the provider set via `.model()`.
	 *
	 * @example
	 * ```typescript
	 * // Anthropic — adaptive thinking
	 * new Agent('thinker')
	 *   .model('anthropic', 'claude-sonnet-5-5')
	 *   .thinking('anthropic', { mode: 'adaptive', effort: 'high' })
	 *
	 * // OpenAI — reasoningEffort
	 * new Agent('thinker')
	 *   .model('openai', 'o3-mini')
	 *   .thinking('openai', { reasoningEffort: 'high' })
	 * ```
	 */
	thinking<P extends Provider>(_provider: P, config?: ThinkingConfigFor<P>): this {
		this.thinkingConfig = config ?? {};
		return this;
	}

	/**
	 * Enable provider-agnostic reasoning for the agent.
	 *
	 * @example
	 * ```typescript
	 * new Agent('thinker')
	 *   .model('anthropic', 'claude-sonnet-5-5')
	 *   .reasoning('high')
	 * ```
	 */
	reasoning(level: ReasoningLevel = 'medium'): this {
		this.reasoningLevel = level;
		return this;
	}

	/**
	 * Set the output token limit of each model call. A sub-agent can run another
	 * model, so it does not inherit the limit.
	 */
	maxOutputTokens(limit: number): this {
		if (!Number.isInteger(limit) || limit < 1) {
			throw new Error('maxOutputTokens must be a positive integer');
		}
		this.maxOutputTokensLimit = limit;
		return this;
	}

	/**
	 * Enable prompt caching with defaults tuned for agent workloads. Anthropic
	 * models, including Claude on OpenRouter and Vertex, get a `1h` instruction breakpoint.
	 * OpenAI gets `24h` retention plus an auto-generated, per-agent-version `promptCacheKey`.
	 * Pass `{ anthropic: false }` / `{ openai: false }` to disable per provider,
	 * or override individual fields (e.g. `{ anthropic: { ttl: '5m' } }`).
	 *
	 * @example
	 * ```typescript
	 * new Agent('assistant')
	 *   .model('anthropic/claude-sonnet-5-5')
	 *   .promptCaching()
	 *   .instructions(LONG_SYSTEM_PROMPT);
	 * ```
	 */
	promptCaching(config?: PromptCachingConfig): this {
		this.promptCachingConfig = config ?? { enabled: true };
		return this;
	}

	/** Set telemetry configuration for this agent. Accepts a Telemetry builder or pre-built config. */
	telemetry(t: Telemetry | BuiltTelemetry): this {
		if (t instanceof Telemetry) {
			this.telemetryBuilder = t;
			this.telemetryConfig = undefined;
		} else {
			this.telemetryBuilder = undefined;
			this.telemetryConfig = t;
			this.buildPromise = undefined;
		}
		return this;
	}

	/** @internal Read the declared telemetry builder (used by the execution engine to resolve credentials). */
	protected get declaredTelemetry(): Telemetry | undefined {
		return this.telemetryBuilder;
	}

	/**
	 * Set the number of tool calls to execute concurrently within a single LLM turn.
	 *
	 * - `1` (default) — sequential execution, fully backward-compatible.
	 * - `Infinity` — unlimited parallelism (all tool calls start at once).
	 * - Any number in between — bounded concurrency (e.g. `5` = at most 5 tools run simultaneously).
	 */
	toolCallConcurrency(n: number): this {
		if ((n !== Infinity && !Number.isInteger(n)) || n < 1) {
			throw new Error('toolCallConcurrency must be a positive integer or Infinity');
		}
		this.concurrencyValue = n;
		return this;
	}

	/**
	 * Run a function around every tool handler, including MCP tools and the
	 * tools of inline sub-agents. A host uses it to guard or redirect tool calls.
	 */
	toolCallInterceptor(interceptor: ToolCallInterceptor): this {
		this.toolCallInterceptorValue = interceptor;
		return this;
	}

	private readonly prewarmWorkspace = (): void => {
		this.workspaceInstance?.prewarm();
	};

	/**
	 * Attach a workspace to this agent. Workspace tools and instructions
	 * are injected at build time.
	 */
	workspace(ws: Workspace, options?: WorkspaceRegistrationOptions): this {
		this.workspaceInstance = ws;
		this.workspaceOptions = options;
		return this;
	}

	/** The workspace attached with {@link workspace}, if any. */
	getWorkspace(): Workspace | undefined {
		return this.workspaceInstance;
	}

	/**
	 * Add an MCP client as a tool source for this agent.
	 * Tools from all servers in the client become available to the agent.
	 * Multiple clients can be added; tools are merged across all of them.
	 *
	 * @example
	 * ```typescript
	 * const client = new McpClient([
	 *   { name: 'browser', url: 'http://localhost:9222/mcp', transport: 'streamableHttp' },
	 *   { name: 'fs', command: 'npx', args: ['@anthropic/mcp-fs', '/tmp'] },
	 * ]);
	 *
	 * const agent = new Agent('assistant')
	 *   .model('anthropic', 'claude-sonnet-4')
	 *   .mcp(client)
	 *   .instructions('You are a helpful assistant.');
	 * ```
	 */
	mcp(client: McpClient, options?: McpRegistrationOptions): this {
		this.mcpClients.push({ client, options });
		return this;
	}

	/**
	 * Report MCP connection failures for servers whose tools were loaded
	 * outside an attached `McpClient` (e.g. by a host-side MCP manager that
	 * caches and approval-wraps tools itself). The runtime surfaces these as
	 * non-fatal `warning` stream chunks and injects a short note into the
	 * model's context so the agent can tell the user a server was unavailable.
	 *
	 * Servers attached via `.mcp(client)` report their own failures; do not
	 * double-report them here.
	 */
	mcpConnectionFailures(events: McpConnectionFailedEvent[]): this {
		this.externalMcpConnectionFailures = events;
		return this;
	}

	/**
	 * Per-server MCP connection failures recorded during the last build's
	 * `listTools()` calls. Tools from these servers were skipped; the run
	 * continued with the remaining servers' tools. Empty when every server
	 * connected (or no MCP clients are attached).
	 *
	 * The agent runtime surfaces these as non-fatal `warning` stream chunks so
	 * hosts can show the user that an MCP server was unavailable without
	 * aborting inference.
	 */
	/**
	 * Resolve the tools of every attached MCP client, with the names that the
	 * built agent gives them. Servers that fail to connect are skipped.
	 */
	async listMcpTools(): Promise<BuiltTool[]> {
		const mcpToolLists = await Promise.all(
			this.mcpClients.map(async ({ client }) => await client.listTools()),
		);
		return ensureUniqueMcpToolNames(mcpToolLists.flat());
	}

	getMcpConnectionFailures(): McpConnectionFailedEvent[] {
		return [
			...this.mcpClients.flatMap(({ client }) => [...client.getConnectionFailures()]),
			...this.externalMcpConnectionFailures,
		];
	}

	/**
	 * Set default execution options for all `generate()` and `stream()` calls.
	 * Options passed directly to those methods take precedence over these defaults.
	 *
	 * @example
	 * ```typescript
	 * const agent = new Agent('assistant')
	 *   .model('anthropic/claude-sonnet-5-5')
	 *   .instructions('You are a helpful assistant.')
	 *   .configuration({ maxIterations: 5 });
	 *
	 * // Uses maxIterations: 5 from defaults
	 * await agent.generate('Hello');
	 *
	 * // Overrides maxIterations to 10 for this call only
	 * await agent.generate('Hello', { maxIterations: 10 });
	 * ```
	 */
	configuration(options: ExecutionOptions): this {
		this.defaultExecutionOptions = options;
		return this;
	}

	/** Get the evals attached to this agent. */
	get evaluations(): BuiltEval[] {
		return [...this.agentEvals];
	}

	/**
	 * Register a handler for an agent lifecycle event.
	 * Handlers are called synchronously during the agentic loop.
	 */
	on(event: AgentEvent, handler: AgentEventHandler): void {
		let handlers = this.agentHandlers.get(event);
		if (!handlers) {
			handlers = new Set();
			this.agentHandlers.set(event, handlers);
		}
		handlers.add(handler);
		for (const { bus } of this.activeRuntimes) {
			bus.on(event, handler);
		}
	}

	/**
	 * Remove a previously registered event handler. Pair with `on()` so
	 * per-request subscribers (e.g. the cli's ExecutionRecorder) can detach
	 * cleanly between turns instead of accumulating on a long-lived agent.
	 */
	off(event: AgentEvent, handler: AgentEventHandler): void {
		const handlers = this.agentHandlers.get(event);
		if (!handlers) return;
		handlers.delete(handler);
		if (handlers.size === 0) {
			this.agentHandlers.delete(event);
		}
		for (const { bus } of this.activeRuntimes) {
			bus.off(event, handler);
		}
	}

	/**
	 * Return a lightweight read-only snapshot of the agent's configured state.
	 * Useful for testing and debugging — does not trigger a build.
	 */
	get snapshot(): AgentSnapshot {
		let model: AgentSnapshot['model'];
		const rawModelId = this.modelConfig ? modelConfigToId(this.modelConfig) : undefined;

		if (rawModelId) {
			const slashIdx = rawModelId.indexOf('/');
			if (slashIdx === -1) {
				model = { provider: null, name: rawModelId };
			} else {
				// A pre-built model reports `<provider>.<api>`, for example `anthropic.messages`.
				const provider = rawModelId.slice(0, slashIdx).split('.')[0];
				model = {
					provider: provider || null,
					name: rawModelId.slice(slashIdx + 1),
				};
			}
		} else {
			model = { provider: null, name: null };
		}

		return {
			name: this.name,
			model,
			instructions: this.instructionsText ?? null,
			tools: this.tools.map((t) => ({ name: t.name, description: t.description })),
			deferredTools: this.deferredTools.map((t) => ({
				name: t.name,
				description: t.description,
				...(this.deferredToolGroups[t.name] !== undefined
					? { group: this.deferredToolGroups[t.name] }
					: {}),
			})),
			hasMemory: this.memoryConfig !== undefined,
			hasObservationalMemory: this.memoryConfig?.observationalMemory !== undefined,
			hasEpisodicMemory: this.memoryConfig?.episodicMemory !== undefined,
			thinking: this.thinkingConfig ?? null,
			reasoning: this.reasoningLevel ?? null,
			promptCaching: this.promptCachingConfig ?? null,
			nativeToolDeferral: this.nativeToolDeferralConfig
				? { eagerToolNames: [...this.nativeToolDeferralConfig.eagerToolNames] }
				: null,
			toolDeferral: this.toolDeferralConfig ? { ...this.toolDeferralConfig } : null,
			toolCallConcurrency: this.concurrencyValue ?? null,
		};
	}

	/**
	 * Cancel the currently running agent.
	 * Synchronous — sets an abort flag; the agentic loop checks it asynchronously.
	 */
	abort(): void {
		for (const { bus } of this.activeRuntimes) {
			bus.abort();
		}
	}

	/**
	 * Close the agent and release all held resources.
	 *
	 * - Waits for any in-flight background tasks (title generation, observer
	 *   cycles) to settle via the runtime's `dispose()`.
	 * - Disconnects every MCP client attached via `.mcp()`. Errors from
	 *   individual client disconnects are swallowed so a single misbehaving
	 *   server does not prevent the others from closing.
	 *
	 * Safe to call multiple times.
	 */
	async close(): Promise<void> {
		const tasks: Array<Promise<unknown>> = [];
		for (const active of this.activeRuntimes) {
			active.bus.abort();
			tasks.push(this.cleanupRuntime(active));
		}
		tasks.push(...this.mcpClients.map(async ({ client }) => await client.close()));
		await Promise.allSettled(tasks);
	}

	/** Generate a response (non-streaming). Lazy-builds on first call. */
	async generate(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<GenerateResult> {
		const config = await this.ensureBuilt();
		const active = this.createRuntime(config);
		const mergedOptions = this.mergeWithDefaults(options);
		try {
			return await active.runtime.generate(this.toMessages(input), mergedOptions);
		} finally {
			await this.cleanupRuntime(active);
		}
	}

	/** Stream a response. Lazy-builds on first call. */
	async stream(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<StreamResult> {
		const config = await this.ensureBuilt();
		const active = this.createRuntime(config);
		const mergedOptions = this.mergeWithDefaults(options);
		try {
			const result = await active.runtime.stream(this.toMessages(input), mergedOptions);
			return { ...result, stream: this.trackStreamRuntime(result.stream, active) };
		} catch (error) {
			await this.cleanupRuntime(active);
			throw error;
		}
	}

	/** Resume a suspended tool call with data. Lazy-builds on first call. */
	async resume(
		method: 'generate',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult>;
	async resume(
		method: 'stream',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<StreamResult>;
	async resume(
		method: 'generate' | 'stream',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult | StreamResult> {
		const config = await this.ensureBuilt();
		if (method === 'generate') {
			const active = this.createRuntime(config, options.runId);
			try {
				return await active.runtime.resume('generate', data, options);
			} finally {
				await this.cleanupRuntime(active);
			}
		}
		const active = this.createRuntime(config, options.runId);
		try {
			const result = await active.runtime.resume('stream', data, options);
			return { ...result, stream: this.trackStreamRuntime(result.stream, active) };
		} catch (error) {
			await this.cleanupRuntime(active);
			throw error;
		}
	}

	async resumePaused(
		options: Omit<ResumeOptions, 'toolCallId'> & ExecutionOptions,
	): Promise<StreamResult> {
		const config = await this.ensureBuilt();
		const active = this.createRuntime(config, options.runId);
		try {
			const result = await active.runtime.resumePaused(options);
			return { ...result, stream: this.trackStreamRuntime(result.stream, active) };
		} catch (error) {
			await this.cleanupRuntime(active);
			throw error;
		}
	}

	/**
	 * Durable-log RFC (resilience phase): re-drive a run from a `running`-status
	 * step checkpoint after a process crash. There is no pending tool call to
	 * settle — the loop re-enters at the next model call. See
	 * AgentRuntime.crashResume for `contextNotes` semantics.
	 */
	async crashResume(
		options: { runId: string; contextNotes?: string[] } & ExecutionOptions,
	): Promise<StreamResult> {
		const config = await this.ensureBuilt();
		const active = this.createRuntime(config, options.runId);
		try {
			const result = await active.runtime.crashResume(options);
			return { ...result, stream: this.trackStreamRuntime(result.stream, active) };
		} catch (error) {
			await this.cleanupRuntime(active);
			throw error;
		}
	}

	approve(method: 'generate', options: ResumeOptions & ExecutionOptions): Promise<GenerateResult>;
	approve(method: 'stream', options: ResumeOptions & ExecutionOptions): Promise<StreamResult>;
	async approve(
		method: 'generate' | 'stream',
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult | StreamResult> {
		if (method === 'generate') {
			return await this.resume('generate', { approved: true }, options);
		}
		return await this.resume('stream', { approved: true }, options);
	}

	deny(method: 'generate', options: ResumeOptions & ExecutionOptions): Promise<GenerateResult>;
	deny(method: 'stream', options: ResumeOptions & ExecutionOptions): Promise<StreamResult>;
	async deny(
		method: 'generate' | 'stream',
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult | StreamResult> {
		if (method === 'generate') {
			return await this.resume('generate', { approved: false }, options);
		}
		return await this.resume('stream', { approved: false }, options);
	}

	private mergeWithDefaults(
		options?: RunOptions & ExecutionOptions,
	): (RunOptions & ExecutionOptions) | undefined {
		if (!this.defaultExecutionOptions) return options;
		const merged = { ...this.defaultExecutionOptions, ...options };
		const providerOptions = mergeProviderOptions(
			this.defaultExecutionOptions.providerOptions,
			options?.providerOptions,
		);
		return providerOptions ? { ...merged, providerOptions } : merged;
	}

	/**
	 * @internal Lazy-build the agent on first use. Stores the promise so
	 * concurrent callers share one build operation. An error clears the promise.
	 * An MCP connection failure also clears it so the next run can retry discovery.
	 */
	private async ensureBuilt(): Promise<AgentRuntimeConfig> {
		if (!this.buildPromise) {
			const p = this.build();
			this.buildPromise = p;
			void p.then(
				(config) => {
					if (config.mcpConnectionFailures?.length && this.buildPromise === p) {
						this.buildPromise = undefined;
					}
				},
				() => {
					if (this.buildPromise === p) this.buildPromise = undefined;
				},
			);
		}
		return await this.buildPromise;
	}

	private createRuntime(config: AgentRuntimeConfig, runId?: string): ActiveRuntime {
		const bus = new AgentEventBus();
		for (const [event, handlers] of this.agentHandlers) {
			for (const handler of handlers) {
				bus.on(event, handler);
			}
		}
		const runtime = new AgentRuntime({ ...config, eventBus: bus, runId });
		const active = { runtime, bus };
		this.activeRuntimes.add(active);
		return active;
	}

	private trackStreamRuntime(
		stream: ReadableStream<StreamChunk>,
		active: ActiveRuntime,
	): ReadableStream<StreamChunk> {
		const reader = stream.getReader();
		let cleanupPromise: Promise<void> | undefined;
		const cleanup = async () => {
			const doCleanup = async () => {
				try {
					reader.releaseLock();
				} catch {
					// The lock may already be released after cancellation/error cleanup.
				}
				await this.cleanupRuntime(active);
			};
			cleanupPromise ??= doCleanup();
			return await cleanupPromise;
		};

		return new ReadableStream<StreamChunk>({
			async pull(controller) {
				try {
					const { done, value } = await reader.read();
					if (done) {
						controller.close();
						await cleanup();
						return;
					}
					controller.enqueue(value);
				} catch (error) {
					controller.error(error);
					await cleanup();
				}
			},
			async cancel(reason) {
				try {
					await reader.cancel(reason);
				} finally {
					await cleanup();
				}
			},
		});
	}

	private async cleanupRuntime(active: ActiveRuntime): Promise<void> {
		if (!this.activeRuntimes.delete(active)) return;
		active.bus.dispose();
		this.settlingRuntimes.add(active.runtime);
		try {
			await active.runtime.dispose();
		} finally {
			void this.settleRuntime(active.runtime);
		}
	}

	/** Forget a finished runtime once its background tasks have drained. A drain
	 *  that gave up with tasks left is retried; each round awaits those tasks.
	 *  Tasks that keep scheduling more past `MAX_SETTLE_DRAINS` are let go, so
	 *  the runtime is not kept forever.
	 *  Runs detached, so a failed drain must not become an unhandled rejection. */
	private async settleRuntime(runtime: AgentRuntime): Promise<void> {
		try {
			for (let drain = 0; drain < MAX_SETTLE_DRAINS; drain++) {
				// Until it drains, the runtime stays visible to `waitForBackgroundTasks`.
				if (await runtime.waitForBackgroundTasks()) return;
			}
		} catch {
			// Nothing left to wait for once the drain itself failed.
		} finally {
			this.settlingRuntimes.delete(runtime);
		}
	}

	/**
	 * Wait until every background task of this agent's runs has settled: title
	 * generation, observer and reflector cycles, and episodic memory
	 * processing. Covers runs that already returned, and the tasks runs still
	 * in progress have already queued; it does not wait for a run in progress
	 * to queue more, so call it after the runs it should cover returned.
	 * Unlike `close()`, nothing is disposed: the agent keeps working.
	 *
	 * @throws BackgroundTasksTimeoutError when tasks are still running after
	 * `timeoutMs`, listing the memory tasks in flight.
	 */
	async waitForBackgroundTasks({ timeoutMs }: { timeoutMs: number }): Promise<void> {
		const runtimes = [
			...[...this.activeRuntimes].map(({ runtime }) => runtime),
			...this.settlingRuntimes,
		];
		const drained = Promise.all(
			runtimes.map(async (runtime) => await runtime.waitForBackgroundTasks()),
		);
		if (await settlesWithin(drained, timeoutMs)) return;
		const inFlight = runtimes.flatMap((runtime) => runtime.getInFlightMemoryTasks());
		throw new BackgroundTasksTimeoutError(timeoutMs, inFlight);
	}

	private toMessages(input: string | AgentMessage[]): AgentMessage[] {
		if (Array.isArray(input)) return input;
		return [{ role: 'user', content: [{ type: 'text', text: input }] }];
	}

	/** @internal Validate configuration and produce an AgentRuntime. Overridden by the execution engine. */
	protected async build(): Promise<AgentRuntimeConfig> {
		if (!this.modelConfig) {
			throw new Error(`Agent "${this.name}" requires a model`);
		}
		if (!this.instructionsText) {
			throw new Error(`Agent "${this.name}" requires instructions`);
		}

		const finalTools = [...this.tools];
		const configuredDeferredTools = [...this.deferredTools];
		let deferredWorkspaceTools: BuiltTool[] = [];

		if (this.workspaceInstance) {
			const wsTools = this.workspaceInstance.getTools();
			if (this.workspaceOptions?.deferred) {
				deferredWorkspaceTools = wsTools;
				configuredDeferredTools.push(...wsTools);
			} else {
				finalTools.push(...wsTools);
			}
		}

		const finalStaticTools = finalTools;
		const finalDeferredTools = configuredDeferredTools;

		// Validate checkpoint requirement from static tools and known MCP approval config
		// before attempting any network connections (allows fast failure).
		const staticNeedsCheckpoint =
			finalStaticTools.some((t) => t.suspendSchema) ||
			finalDeferredTools.some((t) => t.suspendSchema);
		const mcpNeedsCheckpoint = this.mcpClients.some(({ client }) => client.declaresApproval());
		if ((staticNeedsCheckpoint || mcpNeedsCheckpoint) && !this.checkpointStore) {
			throw new Error(
				`Agent "${this.name}" has tools requiring approval or suspend/resume but no checkpoint storage. ` +
					"Add .checkpoint('memory') for in-process storage, " +
					'or pass a persistent store (e.g. LibSQLStore, PgStore).',
			);
		}

		const mcpClientToolLists = await Promise.all(
			this.mcpClients.map(async ({ client, options }) => ({
				tools: await client.listTools(),
				options,
			})),
		);
		const uniqueMcpTools = ensureUniqueMcpToolNames(
			mcpClientToolLists.flatMap((entry) => entry.tools),
		);
		const mcpTools: BuiltTool[] = [];
		const deferredMcpEntries: Array<{ tool: BuiltTool; options: McpRegistrationOptions }> = [];
		let mcpOffset = 0;
		for (const entry of mcpClientToolLists) {
			const slice = uniqueMcpTools.slice(mcpOffset, mcpOffset + entry.tools.length);
			mcpOffset += entry.tools.length;
			if (entry.options?.deferred) {
				for (const tool of slice) deferredMcpEntries.push({ tool, options: entry.options });
			} else {
				mcpTools.push(...slice);
			}
		}

		const deferredToolGroups: Record<string, string> = Object.assign(
			Object.create(null) as Record<string, string>,
			this.deferredToolGroups,
		);
		const deferredToolGroupDescriptions: Record<string, string> = Object.assign(
			Object.create(null) as Record<string, string>,
			this.deferredToolGroupDescriptions,
		);
		if (deferredWorkspaceTools.length > 0) {
			const workspaceGroup = this.workspaceOptions?.group ?? 'workspace';
			for (const tool of deferredWorkspaceTools) {
				deferredToolGroups[tool.name] = workspaceGroup;
			}
			if (
				this.workspaceOptions?.groupDescription &&
				!Object.hasOwn(deferredToolGroupDescriptions, workspaceGroup)
			) {
				deferredToolGroupDescriptions[workspaceGroup] = this.workspaceOptions.groupDescription;
			}
		}
		const existingNonMcpGroups = new Set(Object.values(deferredToolGroups));
		for (const { tool, options } of deferredMcpEntries) {
			finalDeferredTools.push(tool);
			const rawGroup = options.group ?? tool.mcpServerName ?? 'mcp';
			const group =
				options.group === undefined && existingNonMcpGroups.has(rawGroup)
					? `mcp_${rawGroup}`
					: rawGroup;
			deferredToolGroups[tool.name] = group;
			const description =
				options.groupDescription ??
				(tool.mcpServerName ? `MCP server: ${tool.mcpServerName}` : undefined);
			if (description && !Object.hasOwn(deferredToolGroupDescriptions, group)) {
				deferredToolGroupDescriptions[group] = description;
			}
		}
		const mcpConnectionFailures = this.getMcpConnectionFailures();

		// Detect collisions between direct, deferred, and MCP tools.
		const staticCollisions = findDuplicateToolNames(finalStaticTools);
		if (staticCollisions.length > 0) {
			throw new Error(
				`Static tool name collision — the following tool names resolve to duplicates: ${staticCollisions.join(', ')}`,
			);
		}

		const staticNames = new Set(finalStaticTools.map((t) => t.name));
		const reservedDeferredToolNames = new Set([
			FIND_TOOLS_TOOL_NAME,
			CALL_TOOL_TOOL_NAME,
			...RUNTIME_SKILL_TOOL_NAMES,
		]);
		const deferredNames = new Set<string>();
		const deferredCollisions: string[] = [];
		for (const tool of finalDeferredTools) {
			if (
				staticNames.has(tool.name) ||
				reservedDeferredToolNames.has(tool.name) ||
				deferredNames.has(tool.name)
			) {
				deferredCollisions.push(tool.name);
			}
			deferredNames.add(tool.name);
		}
		if (deferredCollisions.length > 0) {
			throw new Error(
				`Deferred tool name collision — the following tool names resolve to duplicates or reserved tools: ${deferredCollisions.join(', ')}`,
			);
		}

		// The tool catalog adds find_tools and call_tool, and would silently replace a direct
		// or MCP tool with the same name. Provider tool search adds neither.
		const usesToolCatalog =
			this.toolDeferralConfig?.mode === 'tool-catalog' ||
			!this.modelConfig ||
			resolveNativeToolDeferral(this.modelConfig) === undefined;
		if (finalDeferredTools.length > 0 && usesToolCatalog) {
			const toolCatalogNames = new Set([FIND_TOOLS_TOOL_NAME, CALL_TOOL_TOOL_NAME]);
			const reserved = [...finalStaticTools, ...mcpTools]
				.filter((t) => toolCatalogNames.has(t.name))
				.map((t) => t.name);
			if (reserved.length > 0) {
				throw new Error(
					`Tool name collision — the following tool names are reserved for the tool catalog: ${reserved.join(', ')}`,
				);
			}
		}

		const collisions = mcpTools
			.filter((t) => staticNames.has(t.name) || deferredNames.has(t.name))
			.map((t) => t.name);
		if (collisions.length > 0) {
			throw new Error(
				`MCP tool name collision — the following tool names resolve to duplicates: ${collisions.join(', ')}`,
			);
		}

		let allTools = [...finalStaticTools, ...mcpTools];

		// Validate checkpoint again after discovering actual MCP tools
		// (catches the case where MCP tools have suspendSchema after listing).
		const allNeedCheckpoint =
			allTools.some((t) => t.suspendSchema) || finalDeferredTools.some((t) => t.suspendSchema);
		if (allNeedCheckpoint && !this.checkpointStore) {
			throw new Error(
				`Agent "${this.name}" has tools requiring approval or suspend/resume but no checkpoint storage. ` +
					"Add .checkpoint('memory') for in-process storage, " +
					'or pass a persistent store (e.g. LibSQLStore, PgStore).',
			);
		}

		const modelConfig: ModelConfig = this.modelConfig;
		const memoryConfig = this.memoryConfig
			? resolveMemoryConfigDefaults(this.memoryConfig, { defaultModel: modelConfig })
			: undefined;

		let instructions = this.instructionsText;
		if (this.skillSource) {
			const dynamicIds = new Set(this.skillSource.dynamicCatalog?.skillIds);
			instructions = appendSkillCatalogToInstructions(instructions, {
				...this.skillSource.registry,
				skills: this.skillSource.registry.skills.filter(
					(skill) =>
						!dynamicIds.has(skill.id) &&
						(!skill.parents || skill.parents.some((parentId) => !dynamicIds.has(parentId))),
				),
			});
		}
		if (this.workspaceInstance) {
			const wsInstructions = this.workspaceInstance.getInstructions();
			if (wsInstructions) {
				instructions = `${instructions}\n\n${wsInstructions}`;
			}
		}
		const telemetry = this.telemetryConfig ?? (await this.telemetryBuilder?.build());
		const toolSearch =
			finalDeferredTools.length > 0 && this.deferredToolSearchTopK !== undefined
				? { topK: this.deferredToolSearchTopK }
				: undefined;
		const runState = (this.runStateManager ??= new RunStateManager(this.checkpointStore));

		const deferredDescribedTools = [...this.deferredDescribedTools];

		allTools = this.completeInlineDelegateTools(allTools, {
			deferredTools: finalDeferredTools,
			deferredToolGroups,
			deferredToolGroupDescriptions,
			deferredDescribedTools,
			modelConfig,
			runState,
			...(telemetry !== undefined ? { telemetry } : {}),
			...(this.concurrencyValue !== undefined
				? { toolCallConcurrency: this.concurrencyValue }
				: {}),
			...(toolSearch !== undefined ? { toolSearch } : {}),
		});

		let modelCost: Awaited<ReturnType<typeof getModelCost>> | undefined;
		try {
			modelCost = await getModelCost(getCatalogModelId(modelConfig), this.modelFetchValue);
		} catch {
			modelCost = undefined;
		}

		return {
			name: this.name,
			model: modelConfig,
			...(this.modelFetchValue !== undefined ? { modelFetch: this.modelFetchValue } : {}),
			...(this.functionIdValue !== undefined ? { functionId: this.functionIdValue } : {}),
			instructions,
			...(this.skillSource ? { skillSource: this.skillSource } : {}),
			tools: allTools.length > 0 ? allTools : undefined,
			deferredTools: finalDeferredTools.length > 0 ? finalDeferredTools : undefined,
			...(this.workspaceInstance?.filesystem && this.workspaceInstance.filesystem.readOnly !== true
				? { workspaceFilesystem: this.workspaceInstance.filesystem }
				: {}),
			...(this.workspaceInstance ? { prewarmWorkspace: this.prewarmWorkspace } : {}),
			toolSearch,
			instructionProviderOptions: this.instructionProviderOpts,
			providerTools: this.providerTools.length > 0 ? this.providerTools : undefined,
			memory: memoryConfig?.memory,
			...(this.fileStoreValue !== undefined ? { fileStore: this.fileStoreValue } : {}),
			observationLog: memoryConfig?.observationLog,
			observationalMemory: memoryConfig?.observationalMemory,
			episodicMemory: memoryConfig?.episodicMemory,
			...(memoryConfig?.clock ? { memoryClock: memoryConfig.clock } : {}),
			structuredOutput: this.outputSchema,
			checkpointStorage: this.checkpointStore,
			thinking: this.thinkingConfig,
			reasoning: this.reasoningLevel,
			maxOutputTokens: this.maxOutputTokensLimit,
			promptCaching: this.promptCachingConfig,
			nativeToolDeferral: this.nativeToolDeferralConfig,
			toolDeferral: this.toolDeferralConfig,
			deferredToolGroups,
			deferredToolGroupDescriptions,
			...(deferredDescribedTools.length > 0 ? { deferredDescribedTools } : {}),
			toolCallConcurrency: this.concurrencyValue,
			...(this.toolCallInterceptorValue !== undefined
				? { toolCallInterceptor: this.toolCallInterceptorValue }
				: {}),
			titleGeneration: memoryConfig?.titleGeneration,
			telemetry: this.telemetryConfig ?? (await this.telemetryBuilder?.build()),
			modelCost,
			runState,
			...(this.onMemoryTaskEvent ? { onMemoryTaskEvent: this.onMemoryTaskEvent } : {}),
			...(mcpConnectionFailures.length > 0 ? { mcpConnectionFailures } : {}),
			...(this.volatileInstructionsProviderValue
				? { volatileInstructionsProvider: this.volatileInstructionsProviderValue }
				: {}),
			...(this.contextCueProviders.length > 0
				? { contextCueProviders: [...this.contextCueProviders] }
				: {}),
		};
	}

	private completeInlineDelegateTools(
		tools: BuiltTool[],
		options: {
			deferredTools: BuiltTool[];
			deferredToolGroups: Record<string, string>;
			deferredToolGroupDescriptions: Record<string, string>;
			deferredDescribedTools?: string[];
			modelConfig: ModelConfig;
			runState: RunStateManager;
			telemetry?: BuiltTelemetry;
			toolCallConcurrency?: number;
			toolSearch?: { topK?: number };
		},
	): BuiltTool[] {
		return tools.map((tool) => {
			const delegateOptions = getInlineDelegateSubAgentToolOptions(tool);
			if (!delegateOptions) return tool;

			const runInlineSubAgent = this.createInlineSubAgentRunner({
				...options,
				tools,
				inlineSubAgentBlockedTools: delegateOptions.inlineSubAgentBlockedTools,
				inlineSubAgentModelsByDifficulty: delegateOptions.inlineSubAgentModelsByDifficulty,
				resolveInlineSubAgentProviderTools: delegateOptions.resolveInlineSubAgentProviderTools,
			});
			const hostRunner = delegateOptions.runSubAgent;
			const hostResumeRunner = delegateOptions.resumeSubAgent;
			const hostCancelRunner = delegateOptions.cancelSubAgent;
			const inlineChildCanSuspend = [...tools, ...options.deferredTools].some(
				(candidate) => !isDelegateSubAgentTool(candidate) && candidate.suspendSchema !== undefined,
			);
			const childCanSuspend = hostResumeRunner !== undefined || inlineChildCanSuspend;
			const completedTool = createDelegateSubAgentTool({
				...delegateOptions,
				runSubAgent: async (request, helpersFromHandler) => {
					const helpers = {
						runInlineSubAgent: async (req: DelegateSubAgentRequest) =>
							await runInlineSubAgent(req, helpersFromHandler.emitChunk),
						emitChunk: helpersFromHandler.emitChunk,
					};
					if (hostRunner) {
						return await hostRunner(request, helpers);
					}
					if (request.subAgentId === INLINE_SUB_AGENT_ID) {
						return await runInlineSubAgent(request, helpersFromHandler.emitChunk);
					}
					return configuredSubAgentNotFound(request);
				},
				...(childCanSuspend
					? {
							resumeSubAgent: async (
								request: DelegateSubAgentResumeRequest,
								helpersFromHandler: DelegateSubAgentRunnerHelpers,
							) => {
								if (hostResumeRunner !== undefined) {
									return await hostResumeRunner(request, helpersFromHandler);
								}
								if (request.subAgentId === INLINE_SUB_AGENT_ID) {
									return await runInlineSubAgent(request, helpersFromHandler.emitChunk, request);
								}
								return configuredSubAgentNotFound(request);
							},
							cancelSubAgent: async (
								request: DelegateSubAgentCancelRequest,
								helpersFromHandler: DelegateSubAgentRunnerHelpers,
							) => {
								if (hostCancelRunner !== undefined) {
									await hostCancelRunner(request, helpersFromHandler);
									return;
								}
								if (request.subAgentId === INLINE_SUB_AGENT_ID) {
									await options.runState.cancel(request.childRunId);
									return;
								}
								throw new Error(
									`No cancellation handler is available for "${request.subAgentId}".`,
								);
							},
						}
					: {}),
			});

			if (tool.approval?.required === true) {
				return wrapToolForApproval(completedTool, { requireApproval: true });
			}
			return completedTool;
		});
	}

	private createInlineSubAgentRunner(options: {
		deferredTools: BuiltTool[];
		deferredToolGroups: Record<string, string>;
		deferredToolGroupDescriptions: Record<string, string>;
		deferredDescribedTools?: string[];
		modelConfig: ModelConfig;
		runState: RunStateManager;
		telemetry?: BuiltTelemetry;
		toolCallConcurrency?: number;
		toolSearch?: { topK?: number };
		tools: BuiltTool[];
		inlineSubAgentBlockedTools?: string[];
		inlineSubAgentModelsByDifficulty?: Partial<Record<SubAgentTaskDifficulty, ModelConfig>>;
		resolveInlineSubAgentProviderTools?: InlineSubAgentProviderToolsResolver;
	}): (
		request: DelegateSubAgentRequest,
		onChunk?: (chunk: StreamChunk) => void,
		resume?: Pick<DelegateSubAgentResumeRequest, 'childRunId' | 'childToolCallId' | 'resumeData'>,
	) => Promise<DelegateSubAgentToolOutput> {
		return async (request, onChunk, resume) => {
			const tools = filterInlineSubAgentTools(options.tools, options.inlineSubAgentBlockedTools);
			const deferredTools = filterInlineSubAgentTools(
				options.deferredTools,
				options.inlineSubAgentBlockedTools,
			);
			const childModelConfig = resolveInlineSubAgentModelConfig(request, options);
			const providerTools = options.resolveInlineSubAgentProviderTools
				? filterInlineSubAgentTools(
						await options.resolveInlineSubAgentProviderTools(childModelConfig),
						options.inlineSubAgentBlockedTools,
					)
				: [];
			const childModelId = modelConfigToId(childModelConfig);
			const childThinkingConfig = shouldInheritThinking(options.modelConfig, childModelConfig)
				? this.thinkingConfig
				: undefined;
			const telemetry = deriveSubAgentTelemetry(request.parentTelemetry) ?? options.telemetry;
			const childRuntime = new AgentRuntime({
				name: `${this.name}:${request.taskName}`,
				model: childModelConfig,
				// Inherit the parent's transport so children can't bypass a
				// guarded/instrumented fetch via the ambient default.
				...(this.modelFetchValue !== undefined ? { modelFetch: this.modelFetchValue } : {}),
				...(this.functionIdValue !== undefined
					? { functionId: `${this.functionIdValue}.subagent` }
					: {}),
				instructions:
					'You are a focused subagent working on a specific delegated task. Complete the delegated task independently and return a concise, self-contained summary to your parent agent.',
				tools: tools.length > 0 ? tools : undefined,
				deferredTools: deferredTools.length > 0 ? deferredTools : undefined,
				toolSearch: deferredTools.length > 0 ? options.toolSearch : undefined,
				providerTools: providerTools.length > 0 ? providerTools : undefined,
				instructionProviderOptions: this.instructionProviderOpts,
				promptCaching: this.promptCachingConfig,
				nativeToolDeferral: this.nativeToolDeferralConfig,
				toolDeferral: this.toolDeferralConfig,
				deferredToolGroups: options.deferredToolGroups,
				deferredToolGroupDescriptions: options.deferredToolGroupDescriptions,
				...(options.deferredDescribedTools?.length
					? { deferredDescribedTools: options.deferredDescribedTools }
					: {}),
				runState: options.runState,
				...(childThinkingConfig !== undefined ? { thinking: childThinkingConfig } : {}),
				...(this.reasoningLevel !== undefined ? { reasoning: this.reasoningLevel } : {}),
				...(telemetry !== undefined ? { telemetry } : {}),
				...(options.toolCallConcurrency !== undefined
					? { toolCallConcurrency: options.toolCallConcurrency }
					: {}),
				// Children run under the parent's guard, like the model transport above.
				...(this.toolCallInterceptorValue !== undefined
					? { toolCallInterceptor: this.toolCallInterceptorValue }
					: {}),
			});

			try {
				const executionOptions: ExecutionOptions = {
					...(request.parentAbortSignal !== undefined
						? { abortSignal: request.parentAbortSignal }
						: {}),
					...(telemetry !== undefined ? { telemetry } : {}),
					...(request.parentExecutionCounter !== undefined
						? { executionCounter: request.parentExecutionCounter }
						: {}),
					...(request.parentHostContext !== undefined
						? { hostContext: request.parentHostContext }
						: {}),
				};
				const resultStream = resume
					? await childRuntime.resume('stream', resume.resumeData, {
							...executionOptions,
							runId: resume.childRunId,
							toolCallId: resume.childToolCallId,
						})
					: await childRuntime.stream(renderDelegateSubAgentPrompt(request), executionOptions);

				let text = '';
				let model: string | undefined;
				let usage: TokenUsage | undefined;
				let finishReason: FinishReason | undefined;
				let structuredOutput: unknown;
				let error: unknown;
				const pendingSuspend: NonNullable<GenerateResult['pendingSuspend']> = [];

				const reader = resultStream.stream.getReader();
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						const chunk = value;
						onChunk?.(chunk);
						switch (chunk.type) {
							case 'text-delta':
								text += chunk.delta;
								break;
							case 'tool-call-suspended':
								pendingSuspend.push({
									runId: chunk.runId,
									toolCallId: chunk.toolCallId,
									toolName: chunk.toolName,
									input: chunk.input,
									suspendPayload: chunk.suspendPayload,
									...(chunk.resumeSchema !== undefined ? { resumeSchema: chunk.resumeSchema } : {}),
								});
								break;
							case 'error':
								error = chunk.error;
								break;
							case 'finish':
								finishReason = chunk.finishReason;
								if (chunk.usage !== undefined) usage = chunk.usage;
								if (chunk.model !== undefined) model = chunk.model;
								if (chunk.structuredOutput !== undefined) {
									structuredOutput = chunk.structuredOutput;
								}
								break;
							default:
								break;
						}
					}
				} finally {
					reader.releaseLock();
				}

				// The runtime only serializes its message list into state on success
				// and on suspend, so an errored child falls back to the streamed text.
				const responseMessages = AgentMessageList.deserialize(
					resultStream.getState().messageList,
				).responseDelta();
				const messages: AgentMessage[] =
					responseMessages.length > 0
						? responseMessages
						: text.trim()
							? [{ role: 'assistant', content: [{ type: 'text', text }] }]
							: [];

				const result: GenerateResult = {
					runId: resultStream.runId,
					messages,
					...((model ?? childModelId) ? { model: model ?? childModelId } : {}),
					...(finishReason !== undefined ? { finishReason } : {}),
					...(usage !== undefined ? { usage } : {}),
					...(structuredOutput !== undefined ? { structuredOutput } : {}),
					...(error !== undefined ? { error } : {}),
					...(pendingSuspend.length > 0 ? { pendingSuspend } : {}),
					getState: () => resultStream.getState(),
				};
				return generateResultToDelegateSubAgentOutput(request.taskPath, result);
			} finally {
				await childRuntime.dispose();
			}
		};
	}

	private assertToolRegistrationAllowed(tool: BuiltTool): void {
		this.assertToolNameAvailable(tool.name);
		this.assertReservedSdkBuiltInToolName(tool);
	}

	private assertToolNameAvailable(toolName: string): void {
		if (!this.hasRuntimeSkillTool || !RUNTIME_SKILL_TOOL_NAMES.has(toolName)) return;

		throw new Error(`Tool name "${toolName}" is reserved for runtime skills`);
	}

	private assertReservedSdkBuiltInToolName(tool: BuiltTool): void {
		if (!SDK_RESERVED_BUILTIN_TOOL_NAMES.has(tool.name)) return;
		if (isDelegateSubAgentTool(tool)) {
			if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) return;
		} else if (isSdkOwnedBuiltInTool(tool)) {
			return;
		}

		throw new Error(`Tool name "${tool.name}" is reserved for SDK built-in tools`);
	}

	private removeRuntimeSkillTools(): void {
		if (!this.hasRuntimeSkillTool) return;

		this.tools = this.tools.filter((tool) => !RUNTIME_SKILL_TOOL_NAMES.has(tool.name));
		this.hasRuntimeSkillTool = false;
	}
}

function resolveInlineSubAgentModelConfig(
	request: DelegateSubAgentRequest,
	options: {
		modelConfig: ModelConfig;
		inlineSubAgentModelsByDifficulty?: Partial<Record<SubAgentTaskDifficulty, ModelConfig>>;
	},
): ModelConfig {
	if (request.difficulty === undefined) {
		return options.modelConfig;
	}

	const mappedModel = options.inlineSubAgentModelsByDifficulty?.[request.difficulty];
	return mappedModel ?? options.modelConfig;
}

function modelConfigProvider(modelConfig: ModelConfig): string | undefined {
	const id = modelConfigToId(modelConfig);
	if (id === undefined) return undefined;
	return getProviderPrefix(id) || undefined;
}

function shouldInheritThinking(
	parentModelConfig: ModelConfig,
	childModelConfig: ModelConfig,
): boolean {
	const parentProvider = modelConfigProvider(parentModelConfig);
	const childProvider = modelConfigProvider(childModelConfig);
	return parentProvider !== undefined && parentProvider === childProvider;
}

export function buildInlineSubAgentBlockedToolNames(hostBlockedTools?: string[]): Set<string> {
	return new Set([...SDK_INLINE_SUB_AGENT_BLOCKED_TOOL_NAMES, ...(hostBlockedTools ?? [])]);
}

export function filterInlineSubAgentTools<T extends { readonly name: string }>(
	tools: T[],
	hostBlockedTools?: string[],
): T[] {
	const blocked = buildInlineSubAgentBlockedToolNames(hostBlockedTools);
	return tools.filter((tool) => !blocked.has(tool.name) && !isDelegateSubAgentTool(tool));
}

function findDuplicateToolNames(tools: BuiltTool[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const tool of tools) {
		if (seen.has(tool.name)) {
			duplicates.add(tool.name);
		}
		seen.add(tool.name);
	}
	return [...duplicates].sort();
}
