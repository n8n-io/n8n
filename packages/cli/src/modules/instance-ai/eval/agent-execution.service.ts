import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { isRecord } from '@n8n/utils/is-record';
import {
	sanitizeToolName as sanitizeMcpToolName,
	raceWithAbort,
	throwIfAborted,
	type Agent as RuntimeAgent,
	type AgentMessage,
	type GenerateResult,
	type JSONObject,
	type MemoryTaskEvent,
	type SideCallUsageReport,
	type StreamResult,
} from '@n8n/agents';
import type {
	AgentJsonConfig,
	InstanceAiEvalAgentExecutionRequest,
	InstanceAiEvalAgentExecutionResult,
	InstanceAiEvalAgentThreadTurn,
	InstanceAiEvalAgentScenarioSeed,
	InstanceAiEvalAgentSkippedFeature,
	InstanceAiEvalAgentToolCallRecord,
	InstanceAiEvalInterceptedRequest,
	InstanceAiEvalAgentMemoryTask,
	InstanceAiEvalAgentPinnedClock,
	InstanceAiEvalAgentRunOptions,
	InstanceAiEvalAgentSideCallUsage,
	InstanceAiEvalAgentSubAgentUsage,
	InstanceAiEvalAgentApprovalPolicy,
	InstanceAiEvalAgentBackgroundWake,
	InstanceAiEvalAgentTurnTiming,
	InstanceAiEvalAgentUsage,
} from '@n8n/api-types';
import { addInstanceAiEvalAgentUsage, unwrapToolCatalogCall } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { ExecutionsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { EvalLlmMockHandler, NodeRequestGuard } from 'n8n-core';

import type {
	AgentEvaluationBackgroundJobs,
	AgentEvaluationPreparation,
	AgentEvaluationRuntime,
	AgentSubAgentUsageReport,
} from '@/modules/agents/evaluation/agent-evaluation.contracts';
import { AgentEvaluationService } from '@/modules/agents/evaluation/agent-evaluation.service';
import { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

import { EvalAgentThreadStore, planThreadTurn, type EvalAgentThread } from './agent-eval-threads';
import { createAgentModelTurnRecorder } from './agent-model-turn-recorder';
import { createStreamTurnReader } from './agent-stream-turn';
import { evalAgentUsageOf, startAgentTurnClock, type AgentTurnClock } from './agent-turn-clock';
import { generateAgentScenarioSeed } from './agent-scenario-seed';
import { EvalMockedCredentialsHelper } from './eval-mocked-credentials-helper';
import { snapshotLedgerBody } from './ledger-snapshot';
import {
	createMcpMockFetch,
	type McpMockCanonicalTool,
	type McpMockToolCall,
} from './mcp-mock-fetch';
import { createLlmMockHandler } from './mock-handler';
import { redactSecretValuePatterns, truncateForLlm } from './request-sanitizer';
import { EvalSimGym } from './sim-gym';
import { createSimRequestGuard, isSimRequest } from './sim-request-guard';
import { createWebSearchMock } from './web-search-mock';

/**
 * The tool an approval request is for. A sub-agent's request reaches the parent
 * as a suspension of the delegate tool, so the real tool is the one the request
 * names. Otherwise the suspended call's own tool.
 */
function approvalToolName(pending: { toolName: string; input: unknown; suspendPayload?: unknown }) {
	const payload = pending.suspendPayload;
	if (isRecord(payload) && payload.type === 'approval' && typeof payload.toolName === 'string') {
		return payload.toolName;
	}
	return unwrapToolCatalogCall(pending.toolName, pending.input).toolName;
}

/** Whether the approval policy refuses a call of `tool`. Omitted: approve all. */
function deniesApproval(policy: InstanceAiEvalAgentApprovalPolicy | undefined, tool: string) {
	if (policy === undefined || policy === 'approve') return false;
	if (policy === 'deny') return true;
	return policy.deny.includes(tool);
}

// ---------------------------------------------------------------------------
// Runs a built first-class Agent for ONE scenario turn:
//   - the agent's own model call is REAL (builder-chosen model, keys from the
//     seeded credentials) and recorded via a passthrough fetch;
//   - node-tool and workflow-tool HTTP is intercepted at the same engine
//     choke points the workflow eval uses (`evalLlmMockHandler` on the tools'
//     additionalData) with LLM-generated responses;
//   - MCP servers, the fallback web_search tool, and configured sub-agents
//     are served by dedicated mocks/seams (see mcp-mock-fetch, web-search-mock
//     and AgentRuntimeInstrumentation); features the mock layer can't serve
//     yet (vector stores, SSE-transport MCP, chat integrations; memory unless
//     the request keeps it) are pruned from a config copy and reported as
//     `skippedFeatures`. Kept memory runs for real: worker models, embeddings,
//     and the runtime's own thread history.
// The runtime is built UNCACHED (never through AgentRuntimeCacheService) so an
// instrumented runtime can never leak into a normal chat run.
// ---------------------------------------------------------------------------

/** The simulated services of a run: the Agent's node tools reach them, not the LLM mock. */
interface AgentSim {
	hosts: readonly string[];
	guard: NodeRequestGuard;
	/** The credentials the tenant issued, by credential type. */
	credentials: ReadonlyMap<string, Record<string, unknown>>;
}

const DEFAULT_TIMEOUT_MS = 600_000;
// Case input is used verbatim as the opening message, but as a prompt *signal*
// for seed + mock generation it is bounded — matching the request schema's cap
// on `scenarioHints` so a large Data Table cell can't blow up those prompts.
const MAX_SCENARIO_HINT_CHARS = 2_000;
const DEFAULT_MAX_ITERATIONS = 25;
const MAX_ITERATIONS_CAP = 40;
/** Approval decisions (granted or denied) one turn may make before it stops. */
const MAX_AUTO_APPROVALS = 20;
const MAX_RECORDED_TOOL_VALUE_CHARS = 4_000;
/** Wake turns one eval turn may run. Each wake can start more background jobs. */
const MAX_BACKGROUND_WAKES = 5;
const BACKGROUND_JOB_POLL_MS = 1_000;

// Keyed by the runtime tool name so entries merge with GenerateResult's tool
// calls; a name collision across kinds (e.g. an MCP `<server>_<tool>` equal to
// a node tool's sanitized name) merges into one record — accepted, the
// interceptedRequests still disambiguate.
type ToolLedger = Map<string, InstanceAiEvalInterceptedRequest[]>;

interface AgentRunEvidence {
	recorder: ReturnType<typeof createAgentModelTurnRecorder>;
	toolLedger: ToolLedger;
	credentialHelpers: EvalMockedCredentialsHelper[];
	/** The model calls of sub-agents, delegated and background, while this evidence was current. */
	subAgentUsage: InstanceAiEvalAgentSubAgentUsage[];
}

/** What background sub-agents recorded while the harness waited. */
type BackgroundCalls = Pick<
	InstanceAiEvalAgentExecutionResult,
	'toolCalls' | 'modelTurns' | 'mockedCredentials'
> & { subAgentUsage: InstanceAiEvalAgentSubAgentUsage[] };

interface AgentRunOutput {
	result: GenerateResult;
	segmentToolCalls: NonNullable<GenerateResult['toolCalls']>;
	autoApprovedToolNames: Set<string>;
	/** Tools whose approval the run's policy denied. */
	deniedToolNames: Set<string>;
	/** A tool call suspended and was resumed, so the turn ran in segments. */
	resumed: boolean;
	/** The usage of every segment of the turn. Each segment reports only its own. */
	usage?: InstanceAiEvalAgentUsage;
}

type RuntimeInstrumentation = Parameters<AgentEvaluationPreparation['buildRuntime']>[0];

/**
 * What one simulated user shares across its turns and threads: the prepared
 * Agent, the generated seed, and the tool mocks that seed steers. The mocks
 * record into `evidence.current`, which each turn replaces, so a turn reports
 * only its own tool calls.
 */
interface EvalAgentWorld {
	agentId: string;
	projectId: string;
	userId: string;
	preparation: AgentEvaluationPreparation;
	seed: InstanceAiEvalAgentScenarioSeed;
	instrumentation: RuntimeInstrumentation;
	evidence: { current: AgentRunEvidence };
	/** The prepared config keeps memory: the runtime keeps the threads. */
	memoryOn: boolean;
	/** Every thread of this resource so far, for the memory snapshot. */
	threadIds: Set<string>;
	/** Persisted `AgentExecutionThread` ids to clean up when the world ends. */
	persistedThreadIds: Set<string>;
	/** Sandbox host metadata for persisted eval turns (plans and background jobs). */
	hostMetadata?: JSONObject;
	/** The agentRun the world was prepared with, as `agentRunKey`. */
	agentRunKey: string;
}

type AgentInput = string | AgentMessage[];

interface EvalPersistence {
	threadId: string;
	resourceId: string;
	hostMetadata?: JSONObject;
}

/** A thread turn with memory on: the runtime loads and stores the thread itself. */
interface MemoryTurn {
	agentId: string;
	persistence: { threadId: string; resourceId: string };
	/** Wait for background memory work before responding (`awaitMemory`). */
	awaitMemory: boolean;
	/** Memory tasks that ended during the turn. */
	tasks: InstanceAiEvalAgentMemoryTask[];
}

/** A terminal memory task event as the judge sees it; undefined for queued/started. */
function endedMemoryTask(event: MemoryTaskEvent): InstanceAiEvalAgentMemoryTask | undefined {
	const { taskKind } = event.task;
	if (event.type === 'completed') return { taskKind, outcome: 'completed' };
	if (event.type === 'skipped') return { taskKind, outcome: 'skipped', error: event.reason };
	if (event.type !== 'failed') return undefined;
	const error = event.error instanceof Error ? event.error.message : String(event.error);
	return { taskKind, outcome: 'failed', error };
}

/** JSON with sorted object keys, so equal values give equal text. */
function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
	const entries = Object.entries(value)
		.filter(([, entry]) => entry !== undefined)
		.sort(([a], [b]) => a.localeCompare(b));
	return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

/** Compares memory variants: `keepMemory: false` is the same as leaving it out. */
function agentRunKey(agentRun: InstanceAiEvalAgentRunOptions | undefined): string {
	return canonicalJson({
		keepMemory: agentRun?.keepMemory === true,
		configOverrides: agentRun?.configOverrides ?? null,
		now: agentRun?.now ?? null,
		timezone: agentRun?.timezone ?? null,
		previewChat: agentRun?.previewChat === true,
	});
}

/**
 * Memory reads this clock. It starts at the pinned date and then moves on in
 * real time, so each turn of the run dates its memory later than the one before.
 */
function memoryClockFrom(pinnedClock: InstanceAiEvalAgentPinnedClock): () => Date {
	const offsetMs = new Date(pinnedClock.now).getTime() - Date.now();
	return () => new Date(Date.now() + offsetMs);
}

/** The clock a run pins, or undefined to run on the real clock. */
function pinnedClockOf(
	agentRun: InstanceAiEvalAgentRunOptions | undefined,
): InstanceAiEvalAgentPinnedClock | undefined {
	if (agentRun?.now === undefined) return undefined;
	return { now: agentRun.now, ...(agentRun.timezone ? { timezone: agentRun.timezone } : {}) };
}

function sideCallUsageOf(report: SideCallUsageReport): InstanceAiEvalAgentSideCallUsage {
	return {
		task: report.task,
		model: report.model,
		inputTokens: report.usage.promptTokens,
		outputTokens: report.usage.completionTokens,
		...(report.cost !== undefined ? { cost: report.cost } : {}),
	};
}

/**
 * The messages a successful turn adds to its thread. A turn that ran in
 * segments (approvals) keeps only its final text: its segments' messages may
 * hold a tool call without its result, which a provider rejects on replay.
 */
function threadMessagesOf(output: AgentRunOutput, finalText: string): AgentMessage[] {
	if (!output.resumed) return output.result.messages;
	if (finalText.length === 0) return [];
	return [{ role: 'assistant', content: [{ type: 'text', text: finalText }] }];
}

/**
 * One URL is the other or a path-boundary prefix of it — bare prefix overlap
 * (`…/mcp` vs `…/mcp-two`) must not match.
 */
export function mcpUrlsMatch(configUrl: string, remoteUrl: string): boolean {
	const shorter = configUrl.length <= remoteUrl.length ? configUrl : remoteUrl;
	const longer = shorter === configUrl ? remoteUrl : configUrl;
	const base = shorter.replace(/\/+$/, '');
	return longer === shorter || longer === base || longer.startsWith(`${base}/`);
}

/**
 * Resolve canonical tool catalogs for configured MCP servers, so the mock
 * exposes the tools the real server would: registry entries carry the
 * server's declared catalog (matched by remote URL), and a policy with both
 * categories blocked pins its explicit non-blocked overrides even without a
 * registry match. Best-effort — without a match the mock's LLM-designed
 * catalog applies.
 */
export async function resolveCanonicalMcpCatalogs(
	mcpServers: NonNullable<AgentJsonConfig['mcpServers']>,
	moduleRegistry: ModuleRegistry,
	logger: Logger,
): Promise<Record<string, McpMockCanonicalTool[]> | undefined> {
	if (mcpServers.length === 0) return undefined;
	const result: Record<string, McpMockCanonicalTool[]> = {};

	if (moduleRegistry.isActive('mcp-registry')) {
		try {
			const entries = await Container.get(McpRegistryService).getAll();
			for (const server of mcpServers) {
				const matching = entries.filter((candidate) =>
					candidate.remotes.some((remote) => mcpUrlsMatch(server.url, remote.url)),
				);
				// A URL that matches several servers (an origin that hosts more than one) names none
				// of them. Taking the first would show one server's tools for another.
				const entry = matching.length === 1 ? matching[0] : undefined;
				if (entry && entry.tools.length > 0) {
					result[server.name] = entry.tools.map((tool) => ({
						name: tool.name,
						description: tool.title ?? tool.name,
					}));
				}
			}
		} catch (error) {
			logger.debug(
				`[EvalAgentMock] MCP registry catalog lookup failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	for (const server of mcpServers) {
		if (result[server.name]) continue;
		const permissions = server.toolPermissions;
		if (permissions?.categories.read === 'blocked' && permissions.categories.write === 'blocked') {
			const allowedTools = Object.entries(permissions.tools ?? {})
				.filter(([, permission]) => permission !== 'blocked')
				.map(([name]) => ({ name, description: name }));
			if (allowedTools.length > 0) result[server.name] = allowedTools;
		}
	}

	return Object.keys(result).length > 0 ? result : undefined;
}

function truncateRecordedValue(value: unknown): unknown {
	if (value === undefined || value === null) return value;
	let serialized: string;
	try {
		serialized = JSON.stringify(value);
	} catch {
		return '[unserializable value]';
	}
	if (serialized === undefined || serialized.length <= MAX_RECORDED_TOOL_VALUE_CHARS) return value;
	return truncateForLlm(serialized, MAX_RECORDED_TOOL_VALUE_CHARS);
}

function extractFinalAssistantText(result: GenerateResult): string {
	for (let messageIndex = result.messages.length - 1; messageIndex >= 0; messageIndex--) {
		const message = result.messages[messageIndex];
		if (!('role' in message) || message.role !== 'assistant') continue;
		const texts = message.content
			.filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
			.map((part) => part.text)
			.filter((text) => text.trim().length > 0);
		if (texts.length > 0) return texts.join('\n');
	}
	return '';
}

@Service()
export class EvalAgentExecutionService {
	private readonly threads = new EvalAgentThreadStore<EvalAgentWorld>(Date.now, {
		onEvictWorld: (world) => {
			void this.cleanupPersistedThreads(world);
		},
	});

	/** Cleanups still running, by thread id. A reused thread id waits for its own. */
	private readonly pendingCleanups = new Map<string, Promise<void>>();

	/** Resource ids with a turn in flight. One turn per simulated user at a time:
	 *  turns share the world's evidence and the thread's history. */
	private readonly busyResources = new Set<string>();

	constructor(
		private readonly logger: Logger,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly outboundHttp: OutboundHttp,
		private readonly simGym: EvalSimGym,
	) {}

	async executeWithLlmMock(
		agentId: string,
		user: User,
		options: InstanceAiEvalAgentExecutionRequest,
		// When set, the run uses this exact text as the opening message instead of
		// a generated scenario. The seed is still generated (its shared context +
		// per-tool hints keep the tool mocks coherent), but the message the agent
		// receives is this input verbatim — how a fixed eval case is executed.
		caseInput?: string,
	): Promise<InstanceAiEvalAgentExecutionResult> {
		// Workflow-tool sub-executions carry a configureAdditionalData closure
		// that doesn't survive queue serialization — refuse upfront so tool
		// HTTP can't leak to real services.
		if (this.executionsConfig.mode === 'queue') {
			return this.errorResult(
				'Agent eval execution requires main process mode — queue mode is not supported.',
			);
		}

		if (!this.moduleRegistry.isActive('agents')) {
			return this.errorResult('Agent eval execution requires the agents module to be active.');
		}
		if (options.thread)
			return await this.executeGuardedThreadTurn(agentId, user, options, options.thread);
		// Only a thread turn passes persistence, so a single-shot run would keep
		// the memory config without using it.
		if (options.agentRun?.keepMemory) {
			return this.errorResult(
				'agentRun.keepMemory needs a thread: send the run as a one-turn thread so memory is used',
			);
		}

		const world = await this.createWorld(agentId, user, options, caseInput);
		if ('error' in world) return world.error;

		const threadId = randomUUID();
		const resourceId = `eval-${threadId}`;
		try {
			await this.ensurePersistedThread(world, threadId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return this.errorResult(`Failed to persist eval thread: ${message}`, world.seed);
		}

		try {
			const persistence = this.buildPersistence(threadId, resourceId, world.hostMetadata);
			const { output } = await this.runTurnWithWakes(world, world.seed.openingMessage, options, {
				persistence,
			});
			return output;
		} finally {
			await this.cleanupPersistedThreads(world);
		}
	}

	/** Run a thread turn unless one is already running for its resource id. */
	private async executeGuardedThreadTurn(
		agentId: string,
		user: User,
		options: InstanceAiEvalAgentExecutionRequest,
		turn: InstanceAiEvalAgentThreadTurn,
	): Promise<InstanceAiEvalAgentExecutionResult> {
		if (this.busyResources.has(turn.resourceId)) {
			return this.errorResult(`Resource id ${turn.resourceId} has a turn already running`);
		}
		this.busyResources.add(turn.resourceId);
		try {
			return await this.executeThreadTurn(agentId, user, options, turn);
		} finally {
			this.busyResources.delete(turn.resourceId);
		}
	}

	/**
	 * One turn of a multi-turn run. With memory off, the thread's earlier
	 * messages are replayed before the new one; with memory on, the runtime
	 * keeps the thread (`planThreadTurn`). The world is shared by every thread
	 * of the same resource id. A failed turn is not added to the thread.
	 */
	private async executeThreadTurn(
		agentId: string,
		user: User,
		options: InstanceAiEvalAgentExecutionRequest,
		turn: InstanceAiEvalAgentThreadTurn,
	): Promise<InstanceAiEvalAgentExecutionResult> {
		const thread = this.threads.thread(turn.threadId);
		const refusal =
			this.threadRefusal(agentId, user, turn, thread) ??
			this.agentRunRefusal(turn.resourceId, options.agentRun);
		if (refusal) return this.errorResult(refusal);
		if (thread && turn.final && turn.message === undefined) {
			return await this.releaseThread(turn, thread);
		}

		const world = await this.resolveWorld(agentId, user, options, turn.resourceId);
		if ('error' in world) return world.error;

		const userMessage = turn.message ?? world.seed.openingMessage;
		const plan = planThreadTurn({
			memoryOn: world.memoryOn,
			threadId: turn.threadId,
			resourceId: turn.resourceId,
			history: thread?.messages ?? [],
			userMessage,
		});
		world.threadIds.add(turn.threadId);
		try {
			await this.ensurePersistedThread(world, turn.threadId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const echo = {
				threadId: turn.threadId,
				resourceId: turn.resourceId,
				turn: (thread?.turns ?? 0) + 1,
				userMessage,
			};
			if (turn.final) {
				await this.cleanupPersistedThreads(world);
				this.threads.dropResource(turn.resourceId);
			}
			return {
				...this.errorResult(`Failed to persist eval thread: ${message}`, world.seed),
				thread: echo,
			};
		}

		const persistence = this.buildPersistence(turn.threadId, turn.resourceId, world.hostMetadata);
		const memoryTurn = plan.persistence && {
			agentId,
			persistence: plan.persistence,
			awaitMemory: options.awaitMemory === true,
			tasks: [],
		};
		const { output, threadMessages } = await this.runTurnWithWakes(world, plan.input, options, {
			persistence,
			memoryTurn,
		});
		const turns = (thread?.turns ?? 0) + 1;
		if (threadMessages) {
			const messages = plan.keepsHistory ? [...plan.input, ...threadMessages] : [];
			this.saveThread(turn, { agentId, userId: user.id }, messages, turns);
		}
		// Read before a final turn drops the world, so its thread ids are still known.
		const memory = memoryTurn && (await this.memoryState(world, memoryTurn));
		if (turn.final) {
			await this.cleanupPersistedThreads(world);
			this.threads.dropResource(turn.resourceId);
		}
		const echo = { threadId: turn.threadId, resourceId: turn.resourceId, turn: turns, userMessage };
		return { ...output, thread: echo, ...(memory ? { memory } : {}) };
	}

	/** What the Agent's memory holds for the resource after the turn. Best-effort. */
	private async memoryState(world: EvalAgentWorld, memoryTurn: MemoryTurn) {
		const { agentId, persistence, tasks } = memoryTurn;
		const agentEvaluation = Container.get(AgentEvaluationService);
		try {
			const [stored, pendingCandidates] = await Promise.all([
				agentEvaluation.readStoredMemory(agentId, persistence.resourceId, [...world.threadIds]),
				agentEvaluation.pendingMemoryCandidateCount(agentId, persistence.resourceId),
			]);
			return { ...stored, pendingCandidates, tasks };
		} catch (error) {
			this.logger.warn('[EvalAgentMock] Reading the eval Agent memory failed', {
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/** A final request with no message: forget the resource, run nothing. */
	private async releaseThread(
		turn: InstanceAiEvalAgentThreadTurn,
		thread: EvalAgentThread,
	): Promise<InstanceAiEvalAgentExecutionResult> {
		const world = this.threads.world(turn.resourceId);
		const seed = world?.seed;
		if (world) await this.cleanupPersistedThreads(world);
		this.threads.dropResource(turn.resourceId);
		return {
			runId: '',
			success: true,
			errors: [],
			finalText: '',
			toolCalls: [],
			modelTurns: [],
			seed: seed ?? { openingMessage: '', globalContext: '', toolHints: {}, warnings: [] },
			skippedFeatures: [],
			mockedCredentials: [],
			thread: {
				threadId: turn.threadId,
				resourceId: turn.resourceId,
				turn: thread.turns,
				userMessage: '',
			},
		};
	}

	/** Ensure the eval thread exists in DB so plan tools and background jobs work. */
	private async ensurePersistedThread(world: EvalAgentWorld, threadId: string): Promise<void> {
		if (world.persistedThreadIds.has(threadId)) return;
		await this.pendingCleanups.get(threadId);

		const hostMetadata = await Container.get(AgentEvaluationService).ensureEvalThread({
			threadId,
			agentId: world.agentId,
			agentName: world.preparation.config.name,
			projectId: world.projectId,
			userId: world.userId,
		});
		world.persistedThreadIds.add(threadId);
		if (hostMetadata) world.hostMetadata = hostMetadata;
	}

	/** Remove persisted eval threads for a world once it finishes or expires. */
	private async cleanupPersistedThreads(world: EvalAgentWorld): Promise<void> {
		if (world.persistedThreadIds.size === 0) return;

		const threadIds = [...world.persistedThreadIds];
		world.persistedThreadIds.clear();
		const cleanup = this.deletePersistedThreads(world, threadIds);
		for (const threadId of threadIds) this.pendingCleanups.set(threadId, cleanup);
		try {
			await cleanup;
		} finally {
			for (const threadId of threadIds) {
				if (this.pendingCleanups.get(threadId) === cleanup) this.pendingCleanups.delete(threadId);
			}
		}
	}

	private async deletePersistedThreads(world: EvalAgentWorld, threadIds: string[]): Promise<void> {
		try {
			await Container.get(AgentEvaluationService).deleteEvalThreads({
				projectId: world.projectId,
				agentId: world.agentId,
				userId: world.userId,
				threadIds,
			});
		} catch (error) {
			this.logger.warn('[EvalAgentMock] Cleaning up persisted eval threads failed', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private buildPersistence(
		threadId: string,
		resourceId: string,
		hostMetadata?: JSONObject,
	): EvalPersistence {
		return {
			threadId,
			resourceId,
			...(hostMetadata !== undefined ? { hostMetadata } : {}),
		};
	}

	/** The resource's world, made on its first turn. */
	private async resolveWorld(
		agentId: string,
		user: User,
		options: InstanceAiEvalAgentExecutionRequest,
		resourceId: string,
	): Promise<EvalAgentWorld | { error: InstanceAiEvalAgentExecutionResult }> {
		const existing = this.threads.world(resourceId);
		if (existing) return existing;
		const created = await this.createWorld(agentId, user, options);
		if (!('error' in created)) this.threads.saveWorld(resourceId, created);
		return created;
	}

	private saveThread(
		turn: InstanceAiEvalAgentThreadTurn,
		owner: { agentId: string; userId: string },
		messages: AgentMessage[],
		turns: number,
	): void {
		this.threads.saveThread(turn.threadId, {
			resourceId: turn.resourceId,
			...owner,
			messages,
			turns,
		});
	}

	/** A turn must be the next one of the thread the server holds. */
	private turnStepRefusal(
		turn: InstanceAiEvalAgentThreadTurn,
		thread: EvalAgentThread | undefined,
	): string | undefined {
		if (!thread) {
			return turn.expectedTurn === 1
				? undefined
				: `Eval thread ${turn.threadId} is unknown or expired, so turn ${String(turn.expectedTurn)} cannot continue it`;
		}
		const next = thread.turns + 1;
		if (turn.expectedTurn === next) return undefined;
		return `Eval thread ${turn.threadId} is at turn ${String(thread.turns)}, so the next turn is ${String(next)}, not ${String(turn.expectedTurn)}`;
	}

	/** A resource's world runs one memory variant: a turn must send the same agentRun. */
	private agentRunRefusal(
		resourceId: string,
		agentRun: InstanceAiEvalAgentRunOptions | undefined,
	): string | undefined {
		const world = this.threads.world(resourceId);
		if (!world || world.agentRunKey === agentRunKey(agentRun)) return undefined;
		return `Resource id ${resourceId} was made with another agentRun (keepMemory, configOverrides, now, timezone, previewChat); send the same agentRun on every turn, or use a new resource id for another variant`;
	}

	/** Why a thread turn cannot run, or undefined when it can. */
	private threadRefusal(
		agentId: string,
		user: User,
		turn: InstanceAiEvalAgentThreadTurn,
		thread: EvalAgentThread | undefined,
	): string | undefined {
		const stepRefusal = this.turnStepRefusal(turn, thread);
		if (stepRefusal) return stepRefusal;
		if (thread && (thread.agentId !== agentId || thread.userId !== user.id)) {
			return `Eval thread ${turn.threadId} belongs to another Agent or user`;
		}
		if (thread && thread.resourceId !== turn.resourceId) {
			return `Eval thread ${turn.threadId} belongs to another resource id`;
		}
		if (thread && turn.message === undefined && !turn.final) {
			return `Continuing eval thread ${turn.threadId} needs a message`;
		}
		const world = this.threads.world(turn.resourceId);
		if (world && (world.agentId !== agentId || world.userId !== user.id)) {
			return `Resource id ${turn.resourceId} was made for another Agent or user`;
		}
		return undefined;
	}

	/**
	 * Prepare the Agent and generate the world its turns run in: the seed and
	 * the tool mocks it steers. On failure, the error result to return.
	 */
	private async createWorld(
		agentId: string,
		user: User,
		options: InstanceAiEvalAgentExecutionRequest,
		caseInput?: string,
	): Promise<EvalAgentWorld | { error: InstanceAiEvalAgentExecutionResult }> {
		const { projectId } = options;
		const prepared = await Container.get(AgentEvaluationService).prepare(
			user,
			projectId,
			agentId,
			options.agentRun,
		);
		if (prepared.error !== undefined) return { error: this.errorResult(prepared.error) };
		const preparation = prepared.preparation;
		const { config, tools: toolSummaries } = preparation;

		// The scenario signal steers seed + mock generation. A fixed case input
		// doubles as that signal (bounded) so the generated context, per-tool
		// hints, and mock responses all stay coherent with the message sent.
		// Secret-value shapes pasted into a case are scrubbed before reaching these
		// auxiliary LLM calls (which never need the real value); the opening
		// message the agent actually runs stays verbatim.
		const scenarioSignal =
			options.scenarioHints ??
			(caseInput !== undefined
				? truncateForLlm(redactSecretValuePatterns(caseInput), MAX_SCENARIO_HINT_CHARS)
				: undefined);

		// A pinned clock also dates the seed and the mocks, so their data agrees
		// with the today the Agent reads from get_environment.
		const pinnedClock = pinnedClockOf(options.agentRun);
		const now = pinnedClock ? new Date(pinnedClock.now) : undefined;
		// "Today" in the anchors is the day get_environment reports.
		const timeZone = pinnedClock
			? Container.get(AgentEvaluationService).environmentTimeZone(pinnedClock)
			: undefined;

		let seed: InstanceAiEvalAgentScenarioSeed;
		try {
			seed = await generateAgentScenarioSeed({
				agentName: config.name,
				instructions: config.instructions,
				tools: toolSummaries,
				scenarioHints: scenarioSignal,
				now,
				timeZone,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				error: this.errorResult(
					message.startsWith('FRAMEWORK ISSUE:') ? message : `FRAMEWORK ISSUE: ${message}`,
				),
			};
		}

		// A fixed eval case overrides the generated opening message: keep the
		// seed's context/hints (they steer the tool mocks) but send the case's
		// input verbatim.
		if (caseInput !== undefined) {
			seed = { ...seed, openingMessage: caseInput };
		}

		const mockHandler = createLlmMockHandler({
			scenarioHints: scenarioSignal,
			globalContext: seed.globalContext,
			nodeHints: seed.toolHints,
			now,
			timeZone,
		});

		let sim: AgentSim | undefined;
		if (options.sim) {
			try {
				sim = {
					hosts: options.sim.simHosts,
					guard: createSimRequestGuard({
						tenant: await this.simGym.tenant(options.sim.simTenant),
						simHosts: options.sim.simHosts,
						refusedHosts: new Set(),
						faults: options.sim.faults,
					}),
					credentials: new Map((options.sim.credentials ?? []).map((c) => [c.type, c.data])),
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { error: this.errorResult(`FRAMEWORK ISSUE: ${message}`) };
			}
		}

		const evidence = { current: this.newEvidence() };
		const instrumentation = await this.createRuntimeInstrumentation(
			config,
			seed,
			scenarioSignal,
			mockHandler,
			evidence,
			pinnedClock,
			sim,
		);
		return {
			agentId,
			projectId,
			userId: user.id,
			preparation,
			seed,
			instrumentation,
			evidence,
			memoryOn: config.memory?.enabled === true,
			threadIds: new Set(),
			persistedThreadIds: new Set(),
			agentRunKey: agentRunKey(options.agentRun),
		};
	}

	private newEvidence(): AgentRunEvidence {
		return {
			recorder: createAgentModelTurnRecorder(createAiProxyFetch(this.outboundHttp), this.logger),
			toolLedger: new Map(),
			credentialHelpers: [],
			subAgentUsage: [],
		};
	}

	/**
	 * Run a turn. When it starts background jobs, wait for them and run the
	 * parent's wake turns, as a production wake would. A production wake cannot
	 * run here: it would build an unmocked runtime. The thread messages include
	 * every wake exchange, so a later turn sees the final reply.
	 */
	private async runTurnWithWakes(
		world: EvalAgentWorld,
		input: AgentInput,
		options: InstanceAiEvalAgentExecutionRequest,
		turnContext: { persistence: EvalPersistence; memoryTurn?: MemoryTurn },
	): Promise<{ output: InstanceAiEvalAgentExecutionResult; threadMessages?: AgentMessage[] }> {
		const budgetMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const deadline = Date.now() + budgetMs;
		const first = await this.runTurn(world, input, options, turnContext);
		if (!first.threadMessages) return first;

		let output = first.output;
		let threadMessages = first.threadMessages;
		const wakes: InstanceAiEvalAgentBackgroundWake[] = [];
		const { threadId } = turnContext.persistence;
		for (let index = 0; ; index++) {
			const waitEvidence = this.newEvidence();
			world.evidence.current = waitEvidence;
			const jobs = await this.waitForBackgroundJobs(threadId, deadline);
			const background = await this.backgroundCalls(world, waitEvidence);
			const stopReason =
				'error' in jobs ? jobs.error : backgroundStopReason(jobs, index, deadline - Date.now());
			if ('error' in jobs || stopReason !== undefined || !jobs.wakeMessage) {
				output = withBackgroundCalls(output, background);
				return {
					output: withBackgroundWakes(
						output,
						countInLastWake(wakes, background),
						first.output,
						stopReason,
					),
					threadMessages,
				};
			}
			const wakeMessage = jobs.wakeMessage;
			const wakeInput = world.memoryOn
				? wakeMessage
				: [...toMessages(input), ...threadMessages, userMessageOf(wakeMessage)];
			const wake = await this.runWakeTurn(world, wakeInput, jobs, options, {
				...turnContext,
				deadline,
				budgetMs,
			});
			wakes.push(wakeRecord(jobs, wake.output, background.toolCalls.length));
			output = mergeWakeOutput(withBackgroundCalls(output, background), wake.output);
			if (!wake.threadMessages) {
				return { output: withBackgroundWakes(output, wakes, first.output, wake.consumeError) };
			}
			threadMessages = [...threadMessages, userMessageOf(wakeMessage), ...wake.threadMessages];
			if (wake.consumeError) {
				return {
					output: withBackgroundWakes(output, wakes, first.output, wake.consumeError),
					threadMessages,
				};
			}
		}
	}

	/**
	 * One wake turn, run as an active wake of the thread so it gets no duplicate
	 * cues. Then mark its results as received. `consumeError` is set when that
	 * failed: the next poll would deliver the same results again.
	 */
	private async runWakeTurn(
		world: EvalAgentWorld,
		wakeInput: AgentInput,
		jobs: AgentEvaluationBackgroundJobs,
		options: InstanceAiEvalAgentExecutionRequest,
		context: {
			persistence: EvalPersistence;
			memoryTurn?: MemoryTurn;
			deadline: number;
			budgetMs: number;
		},
	) {
		const { persistence, memoryTurn, deadline, budgetMs } = context;
		const wake = await Container.get(AgentEvaluationService).runEvalWake(
			persistence.threadId,
			async () =>
				await this.runTurn(
					world,
					wakeInput,
					{ ...options, timeoutMs: Math.max(1, deadline - Date.now()) },
					{ persistence, memoryTurn, budgetMs },
				),
		);
		const consumeError = await this.consumeBackgroundResults(persistence.threadId, jobs);
		return { ...wake, consumeError };
	}

	/**
	 * The calls that background sub-agents made while the harness waited. The
	 * mocks record into the current evidence, and no turn reads this one.
	 */
	private async backgroundCalls(
		world: EvalAgentWorld,
		{ recorder, toolLedger, credentialHelpers, subAgentUsage }: AgentRunEvidence,
	): Promise<BackgroundCalls> {
		await recorder.flush();
		return {
			toolCalls: unreportedLedgerCalls(
				toolLedger,
				new Set(),
				toolKindResolver(world.preparation, toolLedger),
			),
			modelTurns: recorder.turns,
			mockedCredentials: credentialHelpers.flatMap((helper) => helper.mockedCredentials),
			subAgentUsage,
		};
	}

	/** Poll the thread's background jobs until none runs or the budget ends. */
	private async waitForBackgroundJobs(
		threadId: string,
		deadline: number,
	): Promise<AgentEvaluationBackgroundJobs | { error: string }> {
		const agentEvaluation = Container.get(AgentEvaluationService);
		for (;;) {
			let jobs: AgentEvaluationBackgroundJobs;
			try {
				jobs = await agentEvaluation.evalBackgroundJobs(threadId);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { error: `Reading the background jobs of the eval thread failed: ${message}` };
			}
			const remainingMs = deadline - Date.now();
			if (jobs.running === 0 || remainingMs <= 0) return jobs;
			await sleep(Math.min(BACKGROUND_JOB_POLL_MS, remainingMs));
		}
	}

	/** Mark the delivered results as received. The error text, or undefined on success. */
	private async consumeBackgroundResults(
		threadId: string,
		jobs: AgentEvaluationBackgroundJobs,
	): Promise<string | undefined> {
		try {
			await Container.get(AgentEvaluationService).consumeEvalBackgroundResults(
				threadId,
				jobs.unreceived.map((job) => job.id),
			);
			return undefined;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return `Marking the background results as received failed: ${message}`;
		}
	}

	/** Run one turn in the world, with fresh evidence so it reports only its own calls. */
	private async runTurn(
		world: EvalAgentWorld,
		input: AgentInput,
		options: InstanceAiEvalAgentExecutionRequest,
		turnContext?: {
			persistence?: EvalPersistence;
			memoryTurn?: MemoryTurn;
			/** The budget that error messages name, when it differs from `options.timeoutMs`. */
			budgetMs?: number;
		},
	) {
		const evidence = this.newEvidence();
		world.evidence.current = evidence;
		const turn = await this.executePreparedRuntime(
			world.preparation,
			{
				...world.instrumentation,
				// Background sub-agents keep this fetch after the turn ends. Their
				// later model calls go to the evidence that is current then.
				modelFetch: async (input, init) => await world.evidence.current.recorder.fetch(input, init),
			},
			world.seed,
			evidence,
			input,
			{
				timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
				budgetMs: turnContext?.budgetMs,
				persistence: turnContext?.persistence,
				memoryTurn: turnContext?.memoryTurn,
				approvals: options.approvals,
				agentId: world.agentId,
			},
		);
		const { pinnedClock } = world.instrumentation;
		return pinnedClock ? { ...turn, output: { ...turn.output, pinnedClock } } : turn;
	}

	private async createRuntimeInstrumentation(
		config: AgentJsonConfig,
		seed: InstanceAiEvalAgentScenarioSeed,
		scenarioSignal: string | undefined,
		mockHandler: EvalLlmMockHandler,
		evidence: { current: AgentRunEvidence },
		pinnedClock?: InstanceAiEvalAgentPinnedClock,
		sim?: AgentSim,
	): Promise<RuntimeInstrumentation> {
		const now = pinnedClock ? new Date(pinnedClock.now) : undefined;
		const timeZone = pinnedClock
			? Container.get(AgentEvaluationService).environmentTimeZone(pinnedClock)
			: undefined;
		const pendingMcpCalls = new Map<string, McpMockToolCall[]>();
		const mcpCallIdentity = (serverName: string, toolName: string) =>
			JSON.stringify([serverName, toolName]);

		// Always created — delegated sub-agents may bring their own servers.
		const mcpServers = config.mcpServers ?? [];
		const knownToolsByServer = await resolveCanonicalMcpCatalogs(
			mcpServers,
			this.moduleRegistry,
			this.logger,
		);
		const mcpFetch = createMcpMockFetch({
			servers: mcpServers.map((server) => ({
				name: server.name,
				url: server.url,
				description: server.description,
			})),
			agentInstructions: config.instructions,
			scenarioHints: scenarioSignal,
			globalContext: seed.globalContext,
			serverHints: seed.toolHints,
			knownToolsByServer,
			logger: this.logger,
			now,
			timeZone,
			onToolCall: (call) => {
				const identity = mcpCallIdentity(call.serverName, call.toolName);
				const calls = pendingMcpCalls.get(identity) ?? [];
				calls.push(call);
				pendingMcpCalls.set(identity, calls);
			},
		});

		const recordSettledMcpCall = (serverName: string, toolName: string, modelToolName?: string) => {
			const identity = mcpCallIdentity(serverName, toolName);
			const calls = pendingMcpCalls.get(identity);
			if (!calls) return;
			const call = calls.shift();
			if (!call) return;
			if (calls.length === 0) pendingMcpCalls.delete(identity);

			const key = modelToolName ?? sanitizeMcpToolName(`${serverName}_${toolName}`);
			const toolLedger = evidence.current.toolLedger;
			let entries = toolLedger.get(key);
			if (!entries) {
				entries = [];
				toolLedger.set(key, entries);
			}
			entries.push({
				url: mcpServers.find((server) => server.name === serverName)?.url ?? serverName,
				method: 'POST',
				nodeType: `mcp:${serverName}`,
				requestBody: call.args,
				mockResponse: call.result,
			});
		};

		// Fallback web_search mock — always created (sub-agents may enable web
		// search); with native search the tool is never built and this goes unused.
		const webSearchMock = createWebSearchMock({
			agentInstructions: config.instructions,
			scenarioHints: scenarioSignal,
			globalContext: seed.globalContext,
			searchHint: seed.toolHints?.web_search,
			logger: this.logger,
			now,
			timeZone,
			onSearch: (args, result) => {
				const toolLedger = evidence.current.toolLedger;
				let entries = toolLedger.get('web_search');
				if (!entries) {
					entries = [];
					toolLedger.set('web_search', entries);
				}
				entries.push({
					url: 'mock://web-search',
					method: 'POST',
					nodeType: 'web-search:fallback',
					requestBody: args,
					mockResponse: result,
				});
			},
		});

		return {
			...(pinnedClock ? { pinnedClock, memoryClock: memoryClockFrom(pinnedClock) } : {}),
			modelFetch: evidence.current.recorder.fetch,
			mcpFetch: () => mcpFetch,
			onMcpToolCallSettled: ({ serverName, toolName, modelToolName }) => {
				recordSettledMcpCall(serverName, toolName, modelToolName);
			},
			// A background sub-agent reports into the evidence current when it ends.
			onSubAgentUsage: (report) => {
				evidence.current.subAgentUsage.push(subAgentUsageOf(report));
			},
			webSearch: webSearchMock,
			configureToolAdditionalData: (additionalData, toolContext) => {
				const helper = new EvalMockedCredentialsHelper(
					additionalData.credentialsHelper,
					undefined,
					this.logger,
					undefined,
					sim?.credentials,
				);
				evidence.current.credentialHelpers.push(helper);
				additionalData.credentialsHelper = helper;
				const answerWithMock = this.createRecordingMockHandler(
					mockHandler,
					toolContext.toolName,
					evidence.current.toolLedger,
				);
				// A request to a simulated service passes on: the guard sends it into the tenant.
				additionalData.evalLlmMockHandler = sim
					? async (requestOptions, node) =>
							isSimRequest(requestOptions, sim.hosts)
								? undefined
								: await answerWithMock(requestOptions, node)
					: answerWithMock;
				if (sim) additionalData.nodeRequestGuard = sim.guard;
			},
		};
	}

	/** The turn's result, and on success the messages it adds to its thread. */
	private async executePreparedRuntime(
		preparation: AgentEvaluationPreparation,
		instrumentation: RuntimeInstrumentation,
		seed: InstanceAiEvalAgentScenarioSeed,
		evidence: AgentRunEvidence,
		input: AgentInput,
		{
			timeoutMs,
			budgetMs = timeoutMs,
			persistence,
			memoryTurn,
			approvals,
			agentId,
		}: {
			timeoutMs: number;
			budgetMs?: number;
			persistence?: EvalPersistence;
			memoryTurn?: MemoryTurn;
			approvals?: InstanceAiEvalAgentApprovalPolicy;
			agentId: string;
		},
	): Promise<{ output: InstanceAiEvalAgentExecutionResult; threadMessages?: AgentMessage[] }> {
		const { config, skippedFeatures } = preparation;
		const { recorder, toolLedger, credentialHelpers } = evidence;
		const deadline = Date.now() + timeoutMs;
		const budgetSignal = AbortSignal.timeout(timeoutMs);
		let agent: RuntimeAgent;
		let runOptions: AgentEvaluationRuntime['runOptions'];
		try {
			const built = await raceWithAbort(async () => {
				const runtime = await preparation.buildRuntime(instrumentation, budgetSignal);
				if (budgetSignal.aborted) await this.closeRuntime(runtime.agent);
				throwIfAborted(budgetSignal);
				return runtime;
			}, budgetSignal);
			agent = built.agent;
			runOptions = built.runOptions;
		} catch (error) {
			return {
				output: this.errorResult(
					this.runErrorMessage(error, budgetSignal, budgetMs, 'Failed to build agent runtime'),
					seed,
					skippedFeatures,
				),
			};
		}

		const maxIterations = Math.min(
			config.config?.maxIterations ?? DEFAULT_MAX_ITERATIONS,
			MAX_ITERATIONS_CAP,
		);
		const sideCalls: InstanceAiEvalAgentSideCallUsage[] = [];
		if (memoryTurn) this.observeMemoryTasks(agent, memoryTurn);
		let run: AgentRunOutput;
		let memoryError: string | undefined;
		let timing: InstanceAiEvalAgentTurnTiming | undefined;
		const clock = startAgentTurnClock(agent);
		try {
			const effectivePersistence = persistence ?? memoryTurn?.persistence;
			run = await this.runWithAutoApprovals(
				agent,
				input,
				approvals,
				clock,
				runOptions(
					{
						abortSignal: budgetSignal,
						maxIterations,
						...(effectivePersistence ? { persistence: effectivePersistence } : {}),
						onSideCallUsage: (report) => {
							sideCalls.push(sideCallUsageOf(report));
						},
					},
					{ sessionId: persistence?.threadId, agentId },
				),
			);
			// Agent time ends here: the memory settle below is not part of the reply.
			timing = clock.finish(run.usage);
			// Same agent, before it is closed: the next request builds a new runtime.
			if (memoryTurn) memoryError = await this.settleMemory(agent, memoryTurn, deadline);
		} catch (error) {
			// Flush so the failure result carries the recorded response bodies too.
			await recorder.flush();
			const failed = this.errorResult(
				this.runErrorMessage(error, budgetSignal, budgetMs, 'Agent run failed'),
				seed,
				skippedFeatures,
				{ modelTurns: recorder.turns, toolLedger, credentialHelpers },
			);
			// The reply can succeed before a later step throws: keep its usage in the total.
			const failedTiming = timing ?? clock.finish();
			// Side calls and sub-agents spent before the failure, as on success.
			const output = {
				...failed,
				...(failedTiming.usage ? { usage: failedTiming.usage } : {}),
				...(sideCalls.length > 0 ? { sideCallUsage: sideCalls } : {}),
				turnTimings: [failedTiming],
			};
			return { output: withSubAgentUsage(output, evidence.subAgentUsage) };
		} finally {
			await recorder.flush();
			if (budgetSignal.aborted) void this.closeRuntime(agent);
			else await this.closeRuntime(agent);
		}
		const output = withSubAgentUsage(
			withTurnExtras(this.executionResult(run, preparation, seed, evidence), {
				timing,
				sideCalls,
				memoryError,
				// Only a turn with persistence used the memory config.
				memoryConfig: memoryTurn ? config.memory : undefined,
			}),
			evidence.subAgentUsage,
		);
		return output.success
			? { output, threadMessages: threadMessagesOf(run, output.finalText) }
			: { output };
	}

	/** Record the memory tasks that end during the turn. */
	private observeMemoryTasks(agent: RuntimeAgent, memoryTurn: MemoryTurn): void {
		agent.memoryTaskObserver(
			(event) => {
				const ended = endedMemoryTask(event);
				if (ended) memoryTurn.tasks.push(ended);
			},
			{ includeEpisodic: true },
		);
	}

	/**
	 * Wait for the turn's background memory work, so its side-call usage
	 * reports are in. With `awaitMemory`, also check no flagged memory is left
	 * pending (an episodic task skipped on a held lock leaves them). The reason
	 * the next session could not rely on memory, or undefined; never a reason
	 * without `awaitMemory`.
	 */
	private async settleMemory(
		agent: RuntimeAgent,
		memoryTurn: MemoryTurn,
		deadline: number,
	): Promise<string | undefined> {
		const waitError = await this.waitForMemoryTasks(agent, deadline);
		if (!memoryTurn.awaitMemory) return undefined;
		const reason = waitError ?? (await this.pendingMemoryReason(memoryTurn));
		return reason && `memory not settled: ${reason}${unfinishedMemoryTasks(memoryTurn.tasks)}`;
	}

	/** Flagged memories of the resource not yet turned into entries, or undefined. */
	private async pendingMemoryReason({ agentId, persistence }: MemoryTurn) {
		const agentEvaluation = Container.get(AgentEvaluationService);
		const pending = await agentEvaluation.pendingMemoryCandidateCount(
			agentId,
			persistence.resourceId,
		);
		if (pending === 0) return undefined;
		return `${String(pending)} flagged memories are still pending for ${persistence.resourceId}`;
	}

	/** Why the agent's background tasks did not settle in the turn budget, or undefined. */
	private async waitForMemoryTasks(
		agent: RuntimeAgent,
		deadline: number,
	): Promise<string | undefined> {
		try {
			await agent.waitForBackgroundTasks({ timeoutMs: Math.max(1, deadline - Date.now()) });
			return undefined;
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}

	private async closeRuntime(agent: RuntimeAgent) {
		try {
			await agent.close();
		} catch (error) {
			this.logger.warn('[EvalAgentMock] Agent runtime teardown failed', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private runErrorMessage(
		error: unknown,
		budgetSignal: AbortSignal,
		timeoutMs: number,
		prefix: string,
	) {
		if (budgetSignal.aborted) {
			const seconds = Math.round(timeoutMs / 1000);
			return `Agent run exceeded its ${seconds}s eval budget and was stopped`;
		}
		const message = error instanceof Error ? error.message : String(error);
		return `${prefix}: ${message}`;
	}

	/**
	 * Run the turn over the Agent's stream, as a chat does, and resume each
	 * suspended approval as the policy says. The clock gets the first token.
	 */
	private async runWithAutoApprovals(
		agent: RuntimeAgent,
		input: AgentInput,
		approvals: InstanceAiEvalAgentApprovalPolicy | undefined,
		clock: AgentTurnClock,
		options: {
			abortSignal: AbortSignal;
			maxIterations: number;
			persistence?: EvalPersistence;
			onSideCallUsage: (report: SideCallUsageReport) => void;
		},
	): Promise<AgentRunOutput> {
		const autoApprovedToolNames = new Set<string>();
		const deniedToolNames = new Set<string>();
		const segmentToolCalls: NonNullable<GenerateResult['toolCalls']> = [];
		let usage: InstanceAiEvalAgentUsage | undefined;
		const collectToolCalls = (segment: GenerateResult) => {
			for (const entry of segment.toolCalls ?? []) {
				if (!segmentToolCalls.includes(entry)) segmentToolCalls.push(entry);
			}
			usage = addInstanceAiEvalAgentUsage(usage, evalAgentUsageOf(segment.usage));
		};
		const reader = createStreamTurnReader(agent);
		const readSegment = async (start: () => Promise<StreamResult>) =>
			await raceWithAbort(
				async () => await reader.read(await start(), () => clock.markFirstToken()),
				options.abortSignal,
			);
		let result = await readSegment(async () => await agent.stream(input, options));
		collectToolCalls(result);
		let decisions = 0;
		while (decisions < MAX_AUTO_APPROVALS) {
			const pending = result.pendingSuspend?.[0];
			if (!pending) break;
			const tool = approvalToolName(pending);
			const deny = deniesApproval(approvals, tool);
			(deny ? deniedToolNames : autoApprovedToolNames).add(tool);
			decisions++;
			const resume = { runId: pending.runId, toolCallId: pending.toolCallId, ...options };
			result = await readSegment(async () =>
				deny ? await agent.deny('stream', resume) : await agent.approve('stream', resume),
			);
			collectToolCalls(result);
		}
		return {
			result,
			segmentToolCalls,
			autoApprovedToolNames,
			deniedToolNames,
			resumed: decisions > 0,
			...(usage ? { usage } : {}),
		};
	}

	private executionResult(
		{ result, segmentToolCalls, autoApprovedToolNames, deniedToolNames, usage }: AgentRunOutput,
		preparation: AgentEvaluationPreparation,
		seed: InstanceAiEvalAgentScenarioSeed,
		{ recorder, toolLedger, credentialHelpers }: AgentRunEvidence,
	): InstanceAiEvalAgentExecutionResult {
		const { skippedFeatures } = preparation;
		const errors: string[] = [];
		if ((result.pendingSuspend?.length ?? 0) > 0) {
			errors.push(`Run still suspended after ${MAX_AUTO_APPROVALS} approval decisions`);
		}
		if (result.error !== undefined) {
			errors.push(
				`Model run error: ${result.error instanceof Error ? result.error.message : String(result.error)}`,
			);
		}

		const kindForTool = toolKindResolver(preparation, toolLedger);
		// A policy decides by tool name, so every call of one tool gets the same decision.
		const approvalFlags = (tool: string) => ({
			...(autoApprovedToolNames.has(tool) ? { autoApproved: true } : {}),
			...(deniedToolNames.has(tool) ? { approvalDenied: true } : {}),
		});
		const toolCalls = segmentToolCalls.map((entry): InstanceAiEvalAgentToolCallRecord => {
			// The ledger and the tool summaries use the real tool name, not `call_tool`.
			const tool = entry.dispatchedTool ?? unwrapToolCatalogCall(entry.tool, entry.input).toolName;
			const interceptedRequests = toolLedger.get(tool) ?? [];
			const error = entry.canceled ? 'canceled' : entry.error;
			return {
				tool,
				kind: kindForTool(tool),
				input: truncateRecordedValue(entry.input),
				output: truncateRecordedValue(entry.output),
				...(error !== undefined
					? { error: truncateForLlm(error, MAX_RECORDED_TOOL_VALUE_CHARS) }
					: {}),
				mocked: interceptedRequests.length > 0,
				interceptedRequests,
				...approvalFlags(tool),
			};
		});
		const reportedTools = new Set(toolCalls.map((entry) => entry.tool));
		toolCalls.push(...unreportedLedgerCalls(toolLedger, reportedTools, kindForTool, approvalFlags));

		return {
			runId: result.runId,
			success: errors.length === 0 && result.finishReason !== 'error',
			errors,
			finalText: extractFinalAssistantText(result),
			model: result.model,
			finishReason: result.finishReason,
			toolCalls,
			modelTurns: recorder.turns,
			...(usage ? { usage } : {}),
			seed,
			skippedFeatures,
			mockedCredentials: credentialHelpers.flatMap((helper) => helper.mockedCredentials),
		};
	}

	/**
	 * Wraps the shared mock handler to record intercepted requests against the
	 * owning tool — the agent-eval analog of the workflow eval's
	 * `createInterceptingHandler`, keyed by tool instead of node.
	 */
	private createRecordingMockHandler(
		mockHandler: EvalLlmMockHandler,
		toolName: string,
		ledger: ToolLedger,
	): EvalLlmMockHandler {
		return async (requestOptions, node) => {
			const response = await mockHandler(requestOptions, node);
			let entries = ledger.get(toolName);
			if (!entries) {
				entries = [];
				ledger.set(toolName, entries);
			}
			entries.push({
				url: requestOptions.url ?? '(no URL)',
				method: requestOptions.method ?? 'GET',
				nodeType: node.type,
				requestBody: requestOptions.body,
				mockResponse: snapshotLedgerBody(response?.body),
			});
			this.logger.debug(
				`[EvalAgentMock] Intercepted ${requestOptions.method ?? 'GET'} ${requestOptions.url} from tool "${toolName}" (${node.type})`,
			);
			return response;
		};
	}

	private errorResult(
		message: string,
		seed?: InstanceAiEvalAgentScenarioSeed,
		skippedFeatures: InstanceAiEvalAgentSkippedFeature[] = [],
		partial?: {
			modelTurns: InstanceAiEvalAgentExecutionResult['modelTurns'];
			toolLedger: ToolLedger;
			credentialHelpers: EvalMockedCredentialsHelper[];
		},
	): InstanceAiEvalAgentExecutionResult {
		this.logger.error(`[EvalAgentMock] ${message}`);
		return {
			runId: '',
			success: false,
			errors: [message],
			finalText: '',
			toolCalls: partial
				? [...partial.toolLedger.entries()].map(([tool, interceptedRequests]) => ({
						tool,
						kind: salvagedToolKind(interceptedRequests),
						mocked: interceptedRequests.length > 0,
						interceptedRequests,
					}))
				: [],
			modelTurns: partial?.modelTurns ?? [],
			seed: seed ?? { openingMessage: '', globalContext: '', toolHints: {}, warnings: [] },
			skippedFeatures,
			mockedCredentials: (partial?.credentialHelpers ?? []).flatMap(
				(helper) => helper.mockedCredentials,
			),
		};
	}
}

function userMessageOf(text: string): AgentMessage {
	return { role: 'user', content: [{ type: 'text', text }] };
}

function toMessages(input: AgentInput): AgentMessage[] {
	return typeof input === 'string' ? [userMessageOf(input)] : input;
}

/** Why the harness stops before the next wake, or undefined to go on. */
function backgroundStopReason(
	jobs: AgentEvaluationBackgroundJobs,
	wakesRun: number,
	remainingMs: number,
): string | undefined {
	if (jobs.running > 0) {
		return `${String(jobs.running)} background job(s) still running when the eval budget ended`;
	}
	if (jobs.wakeMessage && wakesRun >= MAX_BACKGROUND_WAKES) {
		return `Background jobs still had results after ${String(MAX_BACKGROUND_WAKES)} wake turns`;
	}
	if (jobs.wakeMessage && remainingMs <= 0) {
		return `The eval budget ended before the Agent received the results of ${String(jobs.unreceived.length)} background job(s)`;
	}
	if (!jobs.wakeMessage && jobs.awaitingApproval > 0) {
		return `${String(jobs.awaitingApproval)} background job(s) waits for an approval. The eval harness does not resume background approvals`;
	}
	return undefined;
}

/** The wake turn's calls include the background calls before it. */
function wakeRecord(
	jobs: AgentEvaluationBackgroundJobs,
	wake: InstanceAiEvalAgentExecutionResult,
	backgroundCallCount: number,
): InstanceAiEvalAgentBackgroundWake {
	return {
		jobs: jobs.unreceived.map(({ title, status }) => ({ title, status })),
		finalText: wake.finalText,
		toolCallCount: backgroundCallCount + wake.toolCalls.length,
	};
}

/** Append the calls that background sub-agents made while the harness waited. */
function withBackgroundCalls(
	output: InstanceAiEvalAgentExecutionResult,
	background: BackgroundCalls,
): InstanceAiEvalAgentExecutionResult {
	return withSubAgentUsage(
		{
			...output,
			toolCalls: [...output.toolCalls, ...background.toolCalls],
			modelTurns: [...output.modelTurns, ...background.modelTurns],
			mockedCredentials: [...output.mockedCredentials, ...background.mockedCredentials],
		},
		background.subAgentUsage,
	);
}

/**
 * Add sub-agent usage to the result and to the timing of its turn. Background
 * work belongs to the turn that started it, as its wakes do.
 */
function withSubAgentUsage(
	output: InstanceAiEvalAgentExecutionResult,
	entries: InstanceAiEvalAgentSubAgentUsage[],
): InstanceAiEvalAgentExecutionResult {
	if (entries.length === 0) return output;
	const [timing, ...laterTimings] = output.turnTimings ?? [];
	return {
		...output,
		subAgentUsage: [...(output.subAgentUsage ?? []), ...entries],
		...(timing
			? {
					turnTimings: [
						{ ...timing, subAgentUsage: [...(timing.subAgentUsage ?? []), ...entries] },
						...laterTimings,
					],
				}
			: {}),
	};
}

function subAgentUsageOf(report: AgentSubAgentUsageReport): InstanceAiEvalAgentSubAgentUsage {
	return {
		agent: report.subAgentId,
		agentName: report.subAgentName,
		mode: report.mode,
		...(report.task !== undefined ? { task: report.task } : {}),
		...(report.model !== undefined ? { model: report.model } : {}),
		usage: evalAgentUsageOf(report.usage),
		...(report.reportId !== undefined ? { reportId: report.reportId } : {}),
	};
}

/**
 * Background calls after the last wake turn belong to that turn: the
 * transcript splits the tool calls by each wake's count.
 */
function countInLastWake(
	wakes: InstanceAiEvalAgentBackgroundWake[],
	background: BackgroundCalls,
): InstanceAiEvalAgentBackgroundWake[] {
	const last = wakes.at(-1);
	if (!last) return wakes;
	return [
		...wakes.slice(0, -1),
		{ ...last, toolCallCount: last.toolCallCount + background.toolCalls.length },
	];
}

/**
 * A wake turn answers the same user turn, so its timing extends the turn's:
 * the turn ends with the wake, and the wake's usage adds to the turn's.
 */
function extendTurnTiming(
	turn: InstanceAiEvalAgentTurnTiming,
	wake: InstanceAiEvalAgentTurnTiming,
): InstanceAiEvalAgentTurnTiming {
	const turnStart = Date.parse(turn.startedAt);
	const wakeOffsetMs = Date.parse(wake.startedAt) - turnStart;
	const usage = addInstanceAiEvalAgentUsage(turn.usage, wake.usage);
	const subAgentUsage = [...(turn.subAgentUsage ?? []), ...(wake.subAgentUsage ?? [])];
	const firstToolCallMs =
		turn.firstToolCallMs ??
		(wake.firstToolCallMs !== undefined ? wakeOffsetMs + wake.firstToolCallMs : undefined);
	return {
		startedAt: turn.startedAt,
		...(turn.firstTokenMs !== undefined ? { firstTokenMs: turn.firstTokenMs } : {}),
		...(firstToolCallMs !== undefined ? { firstToolCallMs } : {}),
		endMs: wakeOffsetMs + wake.endMs,
		...(usage ? { usage } : {}),
		...(subAgentUsage.length > 0 ? { subAgentUsage } : {}),
	};
}

function mergeWakeTimings(
	turn: InstanceAiEvalAgentTurnTiming[] | undefined,
	wake: InstanceAiEvalAgentTurnTiming[] | undefined,
): InstanceAiEvalAgentTurnTiming[] | undefined {
	const [turnTiming] = turn ?? [];
	const [wakeTiming] = wake ?? [];
	if (!turnTiming || !wakeTiming) return turn ?? wake;
	return [extendTurnTiming(turnTiming, wakeTiming)];
}

/** The turn so far plus one wake turn: the wake's reply, and the calls and usage of both. */
function mergeWakeOutput(
	turn: InstanceAiEvalAgentExecutionResult,
	wake: InstanceAiEvalAgentExecutionResult,
): InstanceAiEvalAgentExecutionResult {
	const sideCallUsage = [...(turn.sideCallUsage ?? []), ...(wake.sideCallUsage ?? [])];
	const subAgentUsage = [...(turn.subAgentUsage ?? []), ...(wake.subAgentUsage ?? [])];
	const usage = addInstanceAiEvalAgentUsage(turn.usage, wake.usage);
	const turnTimings = mergeWakeTimings(turn.turnTimings, wake.turnTimings);
	return {
		...turn,
		success: turn.success && wake.success,
		errors: [...turn.errors, ...wake.errors],
		finalText: wake.finalText,
		model: wake.model ?? turn.model,
		finishReason: wake.finishReason,
		toolCalls: [...turn.toolCalls, ...wake.toolCalls],
		modelTurns: [...turn.modelTurns, ...wake.modelTurns],
		mockedCredentials: [...turn.mockedCredentials, ...wake.mockedCredentials],
		...(usage ? { usage } : {}),
		...(turnTimings ? { turnTimings } : {}),
		...(sideCallUsage.length > 0 ? { sideCallUsage } : {}),
		...(subAgentUsage.length > 0 ? { subAgentUsage } : {}),
	};
}

/** Add the wake record, and fail the turn when the harness stopped early. */
function withBackgroundWakes(
	output: InstanceAiEvalAgentExecutionResult,
	wakes: InstanceAiEvalAgentBackgroundWake[],
	first: InstanceAiEvalAgentExecutionResult,
	stopReason?: string,
): InstanceAiEvalAgentExecutionResult {
	return {
		...output,
		...(wakes.length > 0 ? { backgroundWakes: { firstReplyText: first.finalText, wakes } } : {}),
		...(stopReason ? { success: false, errors: [...output.errors, stopReason] } : {}),
	};
}

/** The turn's failed and skipped memory tasks, as a suffix for "memory not settled". */
function unfinishedMemoryTasks(tasks: InstanceAiEvalAgentMemoryTask[]): string {
	const unfinished = tasks.filter((task) => task.outcome !== 'completed');
	if (unfinished.length === 0) return '';
	const listed = unfinished.map(
		(task) => `${task.taskKind} ${task.outcome}${task.error ? `: ${task.error}` : ''}`,
	);
	return ` (memory tasks this turn: ${listed.join('; ')})`;
}

/** Add the turn's side-call usage and, on a thread turn with memory, the memory
 *  config; fail the turn when memory did not settle. */
function withTurnExtras(
	output: InstanceAiEvalAgentExecutionResult,
	{
		timing,
		sideCalls,
		memoryError,
		memoryConfig,
	}: {
		timing?: InstanceAiEvalAgentTurnTiming;
		sideCalls: InstanceAiEvalAgentSideCallUsage[];
		memoryError?: string;
		memoryConfig?: AgentJsonConfig['memory'];
	},
): InstanceAiEvalAgentExecutionResult {
	return {
		...output,
		...(timing ? { turnTimings: [timing] } : {}),
		...(memoryConfig ? { memoryConfig } : {}),
		...(sideCalls.length > 0 ? { sideCallUsage: sideCalls } : {}),
		...(memoryError ? { success: false, errors: [...output.errors, memoryError] } : {}),
	};
}

// ---------------------------------------------------------------------------
// Config pruning
// ---------------------------------------------------------------------------

/**
 * Strip the config features the eval mock layer can't serve yet. Each removal
 * is reported so the judge (and anyone debugging) can see the run diverged
 * from the authored config, and why.
 */
// ---------------------------------------------------------------------------
// Tool summaries + result shaping
// ---------------------------------------------------------------------------

/**
 * Sanitized tool names must match what the factories register (and therefore
 * what `GenerateResult.toolCalls` reports): `nodeNameToToolName` for node
 * tools, `sanitizeToolName` for workflow tools, the stored descriptor name
 * for custom tools.
 */
/** The kind of a tool call, from the Agent's tool summaries and the ledger. */
function toolKindResolver(
	{ tools, config }: AgentEvaluationPreparation,
	toolLedger: ToolLedger,
): (tool: string) => InstanceAiEvalAgentToolCallRecord['kind'] {
	const kindByToolName = new Map(tools.map((tool) => [tool.name, tool.kind]));
	const mcpServers = config.mcpServers ?? [];
	// MCP summaries are keyed by SERVER name; the model calls the client-side
	// prefixed `<server>_<tool>` names. Sub-agent-brought servers aren't in
	// this agent's summaries — their ledger entries carry an `mcp:` nodeType.
	return (tool) =>
		kindByToolName.get(tool) ??
		(mcpServers.some((server) => tool.startsWith(sanitizeMcpToolName(`${server.name}_`))) ||
		(toolLedger.get(tool) ?? []).some((request) => request.nodeType?.startsWith('mcp:'))
			? 'mcp'
			: 'other');
}

/**
 * Ledger entries with no matching toolCalls record are either errored calls
 * (GenerateResult omits those) or a delegated sub-agent's calls (never
 * reported on the parent). Surface them without asserting failure, so the
 * judge can weigh the intercepted traffic itself.
 */
function unreportedLedgerCalls(
	toolLedger: ToolLedger,
	reportedTools: Set<string>,
	kindForTool: (tool: string) => InstanceAiEvalAgentToolCallRecord['kind'],
	approvalFlags: (tool: string) => Partial<InstanceAiEvalAgentToolCallRecord> = () => ({}),
): InstanceAiEvalAgentToolCallRecord[] {
	return [...toolLedger]
		.filter(([tool]) => !reportedTools.has(tool))
		.map(([tool, interceptedRequests]) => ({
			tool,
			kind: kindForTool(tool),
			error:
				'Not attributed to a reported tool call (a delegated sub-agent call, or an errored call) — see interceptedRequests',
			mocked: interceptedRequests.length > 0,
			interceptedRequests,
			...approvalFlags(tool),
		}));
}

/**
 * Best-effort kind for a salvaged ledger entry on the failure path, where the
 * summary map is gone: MCP and web-search entries are self-describing via
 * nodeType; anything else with a nodeType came through the node/workflow
 * engine seam.
 */
function salvagedToolKind(
	interceptedRequests: InstanceAiEvalInterceptedRequest[],
): InstanceAiEvalAgentToolCallRecord['kind'] {
	const nodeType = interceptedRequests.find((request) => request.nodeType)?.nodeType;
	if (!nodeType) return 'other';
	if (nodeType.startsWith('mcp:')) return 'mcp';
	if (nodeType === 'web-search:fallback') return 'other';
	return 'node';
}
