import { AsyncLocalStorage } from 'node:async_hooks';

import {
	DELEGATE_SUB_AGENT_TOOL_NAME,
	type BuiltTool,
	type FetchFn,
	type ToolCallInterceptor,
} from '@n8n/agents';
import {
	AGENT_TEST_RUN_MAX_HELD_ACTIONS,
	toolCallEvidenceSchema,
	toolCallFallbackReasonSchema,
	type GuardrailCheckFailure,
	type ToolCallEvidence,
	type ToolCallFallbackReason,
	type ToolCallReason,
	type ToolCallSimulation,
	type ToolTestCapability,
	type ToolTestKind,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import type { EvalLlmMockHandler, EvalMockHttpResponse, EvalNodeMockHandler } from 'n8n-core';
import type { IHttpRequestOptions, IWorkflowExecuteAdditionalData } from 'n8n-workflow';

import type {
	AgentRuntimeInstrumentation,
	GuardrailCheckCall,
} from '../evaluation/agent-evaluation.contracts';
import { InstrumentedRunUnsupportedError } from '../tools/instrumented-run-guard';
import { nodeSimulationGap } from './non-http-node-types';
import { redactOutboundRequest } from './outbound-redaction';
import { TestRunCredentialsHelper } from './test-run-credentials-helper';
import { classifyBuiltToolAction, classifyHttpMethod } from './tool-action-classifier';
import type { ToolActionMode } from './tool-action-classifier';
import {
	type OutboundRequest,
	type SimulatedReply,
	type SimulationBackendId,
	type SimulationWorld,
	validReply,
	type WebSearchArgs,
} from './tool-simulation.contracts';
import { WEB_SEARCH_TOOL_NAME } from '../tools/built-in-tool-names';

// Built-ins that only touch n8n or the sandbox: they run and get no route. `call_tool` is
// missing on purpose: the interceptor sees the dispatched tool, so a bare `call_tool` stays blocked.
const LOCAL_TOOL_NAMES: ReadonlySet<string> = new Set([
	DELEGATE_SUB_AGENT_TOOL_NAME,
	'load_skill',
	'find_tools',
	'get_environment',
	'read_binary_data',
	'import_files',
	'find_file',
	'search_text',
	'read_file',
	'write_todos',
	'mark_session_failed',
	'create_plan',
	'read_plan',
	'update_plan',
	'close_plan',
	'workspace_read_file',
	'workspace_read_files',
	'workspace_read_tool_result',
	'workspace_write_file',
	'workspace_str_replace_file',
	'workspace_edit_files',
	'workspace_append_file',
	'workspace_list_files',
	'workspace_file_stat',
	'workspace_mkdir',
	'workspace_delete_file',
	'workspace_copy_file',
	'workspace_move_file',
	'workspace_rmdir',
	'workspace_list_processes',
	'workspace_kill_process',
]);

/** The tool name that a backend sees for a lookup of node settings. */
const LOOKUP_TOOL_NAME = 'node_settings_lookup';

const MADE_UP_LOOKUP = 'The test world does not have this list yet.';

/** Decisions nobody takes (an aborted call, for example) are dropped oldest first past this. */
const MAX_PENDING_DECISIONS = 500;

/** Held write actions kept per test chat for later replay, dropped oldest first past this. */
const MAX_HELD_ACTIONS = AGENT_TEST_RUN_MAX_HELD_ACTIONS;

/** Statuses that `new Response()` rejects with a body. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/**
 * Kinds that never reach a seam the simulator answers: custom code, integration SDKs and
 * anything unknown. The session blocks them itself and never trusts a `simulated` list entry.
 */
const UNSIMULATABLE_KINDS: Partial<Record<ToolTestKind, string>> = {
	custom: 'Custom code tools can reach any service, so they cannot run in a test run.',
	integration: 'This integration calls its service directly, so the simulator cannot answer it.',
	other: 'This kind of tool cannot run in a test run yet.',
};

/** The error the model receives when a test run blocks a tool call. */
export class SimulationBlockedError extends Error {
	constructor(readonly simulation: ToolCallSimulation) {
		super(
			`This tool did not run because this is a test run, and nothing was sent. ${simulation.detail ?? ''}`.trim(),
		);
		this.name = 'SimulationBlockedError';
	}
}

export interface HeldActionDescriptor {
	actionId: string;
	toolName: string;
	input: unknown;
	createdAt: string;
	committedAt?: string;
	/** A replay started and failed. The service may have accepted the write. */
	failedAt?: string;
	/** The safe error message of the failed replay. */
	error?: string;
}

export type BeginCommitActionResult =
	| { status: 'ready'; action: HeldActionDescriptor }
	| { status: 'already_committed'; action: HeldActionDescriptor }
	| { status: 'already_failed'; action: HeldActionDescriptor }
	| { status: 'not_found' };

type ReplySource = 'world_state' | 'made_up';

interface ActiveToolCall {
	/** Absent in the guardrail check of a model call. */
	toolCallId?: string;
	toolName: string;
	sources: ReplySource[];
	/** Only known values, so nothing large a backend sends is kept until the call ends. */
	evidence: Set<ToolCallEvidence>;
	/** The reason of the first request that the LLM mock answered in place of the AI Gym. */
	fallbackReason?: ToolCallFallbackReason;
	/** Absent in a guardrail check, so that a write in the check never counts as a held write. */
	actionMode?: ToolActionMode;
	blocked?: ToolCallSimulation;
	readThrough?: boolean;
	/** Aborts when the run stops. */
	signal?: AbortSignal;
}

type ToolClassification =
	| { type: 'local' }
	| {
			type: 'simulated';
			/** The tool's entry in the capability list: its name, or its server's name for MCP. */
			key: string;
			kind: ToolTestKind;
			nodeType?: string;
			parameters?: unknown;
	  };

export interface SimulationSessionInit {
	testChatId: string;
	/** Absent when no backend is set up or the world failed to open: every simulated call is blocked. */
	world?: SimulationWorld;
	unavailableDetail?: string;
	/** Keyed by tool name (MCP: server name). */
	capabilities: ToolTestCapability[];
	/** Stores the test chat marker. Runs before each turn starts, with the source of the turn. */
	markTestChat?: (source?: string) => Promise<void>;
	/** When true, safe read-only HTTP calls may pass through while writes stay held. Default: false. */
	allowReadThrough?: boolean;
	/** The held actions of a world that another main saved. */
	heldActions?: HeldActionDescriptor[];
	/** The tool calls whose simulated review another main saved, before their results came. */
	simulatedReviews?: string[];
	/** Saves the world and the held actions for the other mains. Never throws. */
	saveWorld?: () => Promise<void>;
	/** Set when the chat lost the world of its earlier turns. The first tool call shows it. */
	lostWorldDetail?: string;
}

/** Guards every tool call of one test chat and records each call's route. Fails closed. */
export class SimulationSession {
	readonly testChatId: string;

	readonly worldId: string | undefined;

	readonly backend: SimulationBackendId | undefined;

	private readonly world: SimulationWorld | undefined;

	private unavailableDetail: string;

	/** Aborts when the turn that uses this session now stops. */
	private turnSignal: AbortSignal | undefined;

	private readonly allowReadThrough: boolean;

	private capabilities: Map<string, ToolTestCapability>;

	private readonly markTestChatFn: SimulationSessionInit['markTestChat'];

	private readonly saveWorldFn: SimulationSessionInit['saveWorld'];

	private lostWorldDetail: string | undefined;

	private onLostWorldShown: (() => void) | undefined;

	private readonly activeCalls = new AsyncLocalStorage<ActiveToolCall>();

	private readonly decisions = new Map<string, ToolCallSimulation>();

	/** Calls of built-in local tools, kept apart so a call with no decision is never taken for one. */
	private readonly localCalls = new Set<string>();

	/** The outermost sub-agent call of the main agent, while a sub-agent runs. */
	private readonly delegateCalls = new AsyncLocalStorage<string>();

	/** Guardrail checks that could not run, until the turn shows them in the chat. */
	private guardrailCheckFailures: GuardrailCheckFailure[] = [];

	/** Tool calls whose human review this session simulated, dropped oldest first past the limit. */
	private readonly simulatedReviews = new Set<string>();

	private readonly heldActions = new Map<string, HeldActionDescriptor>();

	private readonly committingActions = new Set<string>();

	private admittedTurnCount = 0;

	constructor(init: SimulationSessionInit) {
		this.testChatId = init.testChatId;
		this.world = init.world;
		this.worldId = init.world?.worldId;
		this.backend = init.world?.backend;
		this.unavailableDetail = init.unavailableDetail ?? 'The simulator is not available.';
		this.allowReadThrough = init.allowReadThrough === true;
		this.capabilities = new Map(init.capabilities.map((tool) => [tool.toolName, tool]));
		this.markTestChatFn = init.markTestChat;
		this.saveWorldFn = init.saveWorld;
		this.lostWorldDetail = init.lostWorldDetail;
		for (const action of init.heldActions ?? []) this.recordHeldAction({ ...action });
		for (const toolCallId of init.simulatedReviews ?? []) this.recordSimulatedReview(toolCallId);
	}

	/**
	 * Store that this chat is a test chat before the turn runs, so a later turn never runs live.
	 * `source` is the run source of the turn, for telemetry only.
	 */
	async markTestChat(source?: string): Promise<void> {
		await this.markTestChatFn?.(source);
		this.admittedTurnCount++;
		// A stopped turn can leave failures that nobody took.
		this.guardrailCheckFailures = [];
	}

	/** The number of turns that stored the marker. A turn that fails before that never ran. */
	admittedTurns(): number {
		return this.admittedTurnCount;
	}

	/**
	 * After a turn or a commit: saves the world and the held actions, so that the main that runs
	 * the next turn can restore them. Does nothing when the mains share no store.
	 */
	async saveWorld(): Promise<void> {
		await this.saveWorldFn?.();
	}

	/**
	 * A chat keeps its session, so each turn sets its own signal. A request that belongs to no tool
	 * call, for example the tool list of an MCP server, has no other signal to stop it.
	 */
	startTurn(signal: AbortSignal | undefined): void {
		this.turnSignal = signal;
	}

	/** The controller of an admitted chat turn. Its signal replaces the one from `startTurn`. */
	newTurnController(): AbortController {
		const controller = new AbortController();
		this.turnSignal = controller.signal;
		return controller;
	}

	/** A session without a world tries again on each turn, and the reason can change. */
	updateUnavailableDetail(detail: string | undefined): void {
		if (detail) this.unavailableDetail = detail;
	}

	/** For example after the agent's tools changed mid-chat. */
	updateCapabilities(capabilities: ToolTestCapability[]): void {
		this.capabilities = new Map(capabilities.map((tool) => [tool.toolName, tool]));
	}

	private recordDecision(toolCallId: string, decision: ToolCallSimulation): void {
		this.decisions.delete(toolCallId);
		this.decisions.set(toolCallId, this.withLostWorldDetail(decision));
		if (this.decisions.size > MAX_PENDING_DECISIONS) {
			const oldest = this.decisions.keys().next().value;
			if (oldest !== undefined) this.decisions.delete(oldest);
		}
	}

	/**
	 * The next tool call tells the user, then calls `onShown`. A message that already waits stays,
	 * and `onShown` is then not called, because the user does not see `detail`.
	 */
	noteLostWorld(detail: string, onShown: () => void): void {
		if (this.lostWorldDetail) return;
		this.lostWorldDetail = detail;
		this.onLostWorldShown = onShown;
	}

	/** The first tool call after a lost world tells the user, so the chat never goes on silently. */
	private withLostWorldDetail(decision: ToolCallSimulation): ToolCallSimulation {
		const lost = this.lostWorldDetail;
		if (!lost) return decision;
		this.lostWorldDetail = undefined;
		this.onLostWorldShown?.();
		this.onLostWorldShown = undefined;
		return { ...decision, detail: decision.detail ? `${lost} ${decision.detail}` : lost };
	}

	peekDecision(toolCallId: string): ToolCallSimulation | undefined {
		const decision = this.decisions.get(toolCallId);
		if (!decision || !this.simulatedReviews.has(toolCallId)) return decision;
		const detail = decision.detail
			? `${decision.detail} ${SIMULATED_REVIEW_DETAIL}`
			: SIMULATED_REVIEW_DETAIL;
		return { ...decision, detail };
	}

	takeDecision(toolCallId: string): ToolCallSimulation | undefined {
		const decision = this.peekDecision(toolCallId);
		if (decision) this.simulatedReviews.delete(toolCallId);
		this.decisions.delete(toolCallId);
		return decision;
	}

	listSimulatedReviews(): string[] {
		return [...this.simulatedReviews];
	}

	private recordSimulatedReview(toolCallId: string): void {
		this.simulatedReviews.add(toolCallId);
		if (this.simulatedReviews.size > MAX_PENDING_DECISIONS) {
			const oldest = this.simulatedReviews.values().next().value;
			if (oldest !== undefined) this.simulatedReviews.delete(oldest);
		}
	}

	private recordLocalCall(toolCallId: string): void {
		this.localCalls.add(toolCallId);
		if (this.localCalls.size > MAX_PENDING_DECISIONS) {
			const oldest = this.localCalls.values().next().value;
			if (oldest !== undefined) this.localCalls.delete(oldest);
		}
	}

	/** True once for a call of a built-in local tool that this session let run. */
	takeLocalCall(toolCallId: string): boolean {
		return this.localCalls.delete(toolCallId);
	}

	/** The guardrail checks that could not run since the last call. */
	takeGuardrailCheckFailures(): GuardrailCheckFailure[] {
		return this.guardrailCheckFailures.splice(0);
	}

	private recordHeldAction(action: HeldActionDescriptor): void {
		this.heldActions.delete(action.actionId);
		this.heldActions.set(action.actionId, action);
		if (this.heldActions.size > MAX_HELD_ACTIONS) {
			const oldest = this.heldActions.keys().next().value;
			if (oldest !== undefined) this.heldActions.delete(oldest);
		}
	}

	getHeldAction(actionId: string): HeldActionDescriptor | undefined {
		const action = this.heldActions.get(actionId);
		return action ? { ...action } : undefined;
	}

	listHeldActions(): HeldActionDescriptor[] {
		return [...this.heldActions.values()].map((action) => ({ ...action }));
	}

	/** True while an action waits for its replay: not committed, and no replay failed. */
	hasPendingHeldActions(): boolean {
		for (const action of this.heldActions.values()) {
			if (action.committedAt === undefined && action.failedAt === undefined) return true;
		}
		return false;
	}

	/**
	 * Claims a held action for one-shot replay. Returns `already_committed` when the action
	 * already finished or is currently replaying, so duplicate requests never execute twice.
	 * Returns `already_failed` when a replay started and failed: the service may have accepted
	 * the write before the failure, so a second replay could send it twice.
	 */
	beginCommitAction(actionId: string): BeginCommitActionResult {
		const action = this.heldActions.get(actionId);
		if (!action) return { status: 'not_found' };
		if (action.failedAt !== undefined) {
			return { status: 'already_failed', action: { ...action } };
		}
		if (action.committedAt !== undefined || this.committingActions.has(actionId)) {
			return { status: 'already_committed', action: { ...action } };
		}
		this.committingActions.add(actionId);
		return { status: 'ready', action: { ...action } };
	}

	completeCommitAction(actionId: string, committedAt: string): void {
		this.committingActions.delete(actionId);
		const action = this.heldActions.get(actionId);
		if (action) action.committedAt = committedAt;
	}

	/** Records a replay that started and failed. The action never replays again. */
	failCommitAction(actionId: string, failedAt: string, error: string): void {
		this.committingActions.delete(actionId);
		const action = this.heldActions.get(actionId);
		if (action) {
			action.failedAt = failedAt;
			action.error = error;
		}
	}

	/** Releases the claim. Use it only when the replay did not start, so nothing was sent. */
	abortCommitAction(actionId: string): void {
		this.committingActions.delete(actionId);
	}

	readonly interceptor: ToolCallInterceptor = async (
		{ tool, toolCallId, input, abortSignal },
		run,
	) => {
		const classification = classifyTool(tool);
		if (classification.type === 'local') {
			this.recordLocalCall(toolCallId);
			if (tool.name !== DELEGATE_SUB_AGENT_TOOL_NAME) return await run();
			return await this.delegateCalls.run(this.delegateCalls.getStore() ?? toolCallId, run);
		}

		const preflight = this.preflight(classification);
		if (preflight) {
			this.recordDecision(toolCallId, preflight);
			throw new SimulationBlockedError(preflight);
		}

		const actionMode = classifyBuiltToolAction(tool);
		const active: ActiveToolCall = {
			toolCallId,
			toolName: tool.name,
			sources: [],
			evidence: new Set(),
			actionMode,
			readThrough: this.allowReadThrough && actionMode === 'read_through',
			...(abortSignal ? { signal: abortSignal } : {}),
		};
		let output: unknown;
		try {
			output = await this.activeCalls.run(active, run);
		} catch (error) {
			// The workflow would have left this process, or paused; it was refused or stopped.
			if (!active.blocked && error instanceof InstrumentedRunUnsupportedError) {
				active.blocked = blocked('not_simulatable', error.message);
			}
			if (active.blocked) {
				this.recordDecision(toolCallId, active.blocked);
				throw new SimulationBlockedError(active.blocked);
			}
			// A failed call has no held action to run later, so it must not show as held.
			active.evidence.delete('world_write');
			const decision = foldSources(active.sources, active.evidence, active.fallbackReason);
			if (decision) this.recordDecision(toolCallId, decision);
			throw error;
		}
		// A node can catch a failed request and return an error item instead.
		if (active.blocked) {
			this.recordDecision(toolCallId, active.blocked);
			throw new SimulationBlockedError(active.blocked);
		}
		// An MCP tool returns its error as a result, so the agent reads it. It is still a failed call.
		const failed = classification.kind === 'mcp' && isMcpToolError(output);
		if (failed) active.evidence.delete('world_write');
		const decision = foldSources(active.sources, active.evidence, active.fallbackReason);
		if (decision) this.recordDecision(toolCallId, decision);
		if (actionMode === 'write_hold' && !failed) {
			this.recordHeldAction({
				actionId: toolCallId,
				toolName: tool.name,
				input,
				createdAt: new Date().toISOString(),
			});
		}
		return output;
	};

	instrumentation(): AgentRuntimeInstrumentation {
		return {
			toolCallInterceptor: this.interceptor,
			onReviewSimulated: (toolCallId) => this.recordSimulatedReview(toolCallId),
			mcpFetch: (serverName) => this.mcpFetch(serverName),
			// Provider tools (native web search included) would run for real where no seam
			// sees them. The fallback search tool runs through the interceptor instead.
			webSearch: this.webSearch,
			disableProviderTools: true,
			configureToolAdditionalData: (additionalData, context) => {
				const { world } = this;
				additionalData.credentialsHelper = new TestRunCredentialsHelper(
					additionalData.credentialsHelper,
					world?.credentialValues
						? async (credentialType) => {
								const signal = this.activeCalls.getStore()?.signal;
								return await world.credentialValues?.(credentialType, signal ? { signal } : {});
							}
						: undefined,
				);
				additionalData.evalLlmMockHandler = this.createHttpHandler(context.toolName);
				additionalData.evalNodeMockHandler = this.nodeGuard;
			},
			simulateGuardrailCheck: async (call, run) => await this.runGuardrailCheck(call, run),
		};
	}

	/**
	 * Runs the check workflow of a guardrail in the world of this chat. It has its own record, so
	 * its requests change neither the route of the guarded call nor the held actions. Throws when
	 * the simulation could not serve the check, also when the workflow went on after the error:
	 * its answer then does not count.
	 */
	private async runGuardrailCheck<T>(
		{ guardrailName, toolName, toolCallId, stage }: GuardrailCheckCall,
		run: () => Promise<T>,
	): Promise<T> {
		const turn = this.admittedTurnCount;
		const active: ActiveToolCall = {
			...(toolCallId ? { toolCallId } : {}),
			toolName,
			sources: [],
			evidence: new Set(),
		};
		let result: T | undefined;
		let failure: { error: unknown } | undefined;
		try {
			result = await this.activeCalls.run(active, run);
		} catch (error) {
			failure = { error };
			if (!active.blocked && error instanceof InstrumentedRunUnsupportedError) {
				active.blocked = blocked('not_simulatable', error.message);
			}
		}
		if (!active.blocked) {
			if (failure) throw failure.error;
			return result as T;
		}

		const { reason, detail: cause } = active.blocked;
		const effect =
			stage === 'before'
				? 'this call was stopped'
				: 'the agent did not get the result of this call';
		const detail =
			`The guardrail check "${guardrailName}" cannot run in a test chat, so ${effect}. ${cause ?? ''}`.trim();
		// The guardrail stop carries only a code, so the chat gets the cause apart from it.
		const delegateCallId = this.delegateCalls.getStore();
		const shownCallId = delegateCallId ?? toolCallId;
		// A check goes on after its turn stops. Its failure must not show in the reply of a later turn.
		if (turn === this.admittedTurnCount) {
			this.guardrailCheckFailures.push({
				guardrailName,
				stage,
				...(toolCallId ? { toolName } : {}),
				...(shownCallId ? { toolCallId: shownCallId } : {}),
				...(delegateCallId ? { subAgent: true } : {}),
				...(cause ? { cause: scrubSecretsInText(cause) } : {}),
			});
		}
		if (toolCallId && stage === 'before') {
			this.recordDecision(toolCallId, blocked(reason, detail));
		} else if (toolCallId) {
			// The tool already ran, so the call is not blocked and keeps its route. A local tool, or a
			// tool that sent no request, has no route.
			const ran = this.decisions.get(toolCallId);
			if (ran) {
				this.recordDecision(toolCallId, {
					...ran,
					detail: ran.detail ? `${ran.detail} ${detail}` : detail,
				});
			}
		}
		Container.get(Logger).warn('[SafeTesting] A guardrail check could not run in a test chat', {
			testChatId: this.testChatId,
			guardrailName,
			toolName,
			stage,
			reason,
			detail: cause,
		});
		throw new OperationalError(detail);
	}

	/**
	 * Sends the requests of a node settings lookup, for example the items of a dropdown, to the
	 * world of this chat. Only the state of the world answers. A request that the world cannot
	 * answer fails, and `failure()` then tells why. Nothing goes to the network.
	 */
	routeLookup(additionalData: IWorkflowExecuteAdditionalData): {
		failure: () => string | undefined;
		served: () => boolean;
	} {
		let failure: string | undefined;
		let served = false;
		const fail = (detail: string) => {
			failure ??= detail;
			return new OperationalError(detail);
		};
		const { world } = this;
		additionalData.credentialsHelper = new TestRunCredentialsHelper(
			additionalData.credentialsHelper,
			world?.credentialValues
				? async (credentialType) => await world.credentialValues?.(credentialType)
				: undefined,
		);
		additionalData.evalLlmMockHandler = async (options, node) => {
			if (!world) throw fail(this.unavailableDetail);
			let reply: SimulatedReply;
			try {
				reply = validReply(
					await world.handleRequest(
						redactOutboundRequest({
							protocol: 'http',
							method: options.method ?? 'GET',
							url: requestUrl(options),
							headers: stringHeaders(options.headers),
							body: options.body,
						}),
						{ toolName: LOOKUP_TOOL_NAME, nodeType: node.type, lookup: true },
					),
				);
			} catch (error) {
				reply = { outcome: 'unavailable', detail: errorDetail(error) };
			}
			if (reply.outcome !== 'served') {
				throw fail(reply.detail ?? 'The test world does not support this request yet.');
			}
			if (reply.source !== 'world_state') throw fail(MADE_UP_LOOKUP);
			served = true;
			return {
				body: NULL_BODY_STATUSES.has(reply.status) ? null : reply.body,
				headers: reply.headers ?? {},
				statusCode: reply.status,
			};
		};
		// The last stop before the network: a request that the world did not answer never leaves.
		additionalData.nodeRequestGuard = async () => {
			throw fail('The test world does not answer this request.');
		};
		return { failure: () => failure, served: () => served };
	}

	private preflight(
		classification: Extract<ToolClassification, { type: 'simulated' }>,
	): ToolCallSimulation | undefined {
		if (classification.kind === 'node') {
			const gap = classification.nodeType
				? nodeSimulationGap(
						classification.nodeType,
						isRecord(classification.parameters) ? classification.parameters : undefined,
					)
				: 'This node tool has no node type.';
			if (gap) return blocked('not_simulatable', gap);
		}
		const capability = this.capabilities.get(classification.key);
		// A stale or same-name list entry of another kind cannot allow a tool.
		if (!capability || capability.kind !== classification.kind) {
			return blocked('not_simulatable', 'This kind of tool cannot run in a test run yet.');
		}
		if (capability.testability === 'blocked') {
			return blocked(capability.reason, capability.detail);
		}
		const unsimulatable = UNSIMULATABLE_KINDS[classification.kind];
		if (unsimulatable) return blocked('not_simulatable', unsimulatable);
		if (!this.world) return blocked('simulator_unavailable', this.unavailableDetail);
		return undefined;
	}

	private async ask(request: OutboundRequest, nodeType?: string, callSignal?: AbortSignal) {
		const active = this.activeCalls.getStore();
		const signals = [callSignal, this.turnSignal].filter((entry) => entry !== undefined);
		const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
		let reply: SimulatedReply;
		if (!this.world) {
			reply = { outcome: 'unavailable', detail: this.unavailableDetail };
		} else {
			try {
				reply = validReply(
					await this.world.handleRequest(request, {
						toolCallId: active?.toolCallId,
						toolName: active?.toolName ?? 'unknown',
						...(active?.actionMode ? { actionMode: active.actionMode } : {}),
						...(nodeType ? { nodeType } : {}),
						...(signal ? { signal } : {}),
					}),
				);
			} catch (error) {
				reply = { outcome: 'unavailable', detail: errorDetail(error) };
			}
		}
		if (reply.outcome === 'served') {
			active?.sources.push(reply.source);
			// Only a made-up reply can be a fallback. A known value only, so no backend text is kept.
			if (
				active &&
				active.fallbackReason === undefined &&
				reply.source === 'made_up' &&
				isToolCallFallbackReason(reply.fallbackReason)
			) {
				active.fallbackReason = reply.fallbackReason;
			}
			if (Array.isArray(reply.evidence)) {
				// A valid list holds each value at most once, so a longer one is cut before parsing.
				const items = reply.evidence.slice(0, toolCallEvidenceSchema.options.length);
				for (const item of items) {
					if (isToolCallEvidence(item)) active?.evidence.add(item);
				}
			} else if (reply.evidence !== undefined) {
				Container.get(Logger).warn('[SafeTesting] The simulator sent evidence that is not a list', {
					toolName: active?.toolName,
				});
			}
			return reply;
		}
		const decision =
			reply.outcome === 'unsupported'
				? blocked(
						'unsupported_by_simulator',
						reply.detail ?? 'The simulator does not support this call yet.',
					)
				: blocked('simulator_unavailable', reply.detail ?? this.unavailableDetail);
		if (active && !active.blocked) active.blocked = decision;
		throw new SimulationBlockedError(decision);
	}

	// Never return `undefined` unless read-through is enabled and the HTTP method is GET/HEAD.
	private createHttpHandler(toolName: string): EvalLlmMockHandler {
		return async (
			options: IHttpRequestOptions,
			node,
		): Promise<EvalMockHttpResponse | undefined> => {
			const method = options.method ?? 'GET';
			if (
				this.allowReadThrough &&
				this.activeCalls.getStore()?.readThrough === true &&
				classifyHttpMethod(method) === 'read_through'
			) {
				return undefined;
			}
			const request = redactOutboundRequest({
				protocol: 'http',
				method,
				url: requestUrl(options),
				headers: stringHeaders(options.headers),
				body: options.body,
			});
			const signal = options.abortSignal instanceof AbortSignal ? options.abortSignal : undefined;
			const reply = await this.ask(request, node.type, signal);
			if (reply.outcome !== 'served') throw new UnexpectedError(`Unexpected reply for ${toolName}`);
			// `null`, not `undefined`: core returns only the body, and an undefined body sends the real request.
			return {
				body: NULL_BODY_STATUSES.has(reply.status) ? null : reply.body,
				headers: reply.headers ?? {},
				statusCode: reply.status,
			};
		};
	}

	// Blocks nodes the HTTP seam cannot see, also inside workflow tools.
	private readonly nodeGuard: EvalNodeMockHandler = async (context) => {
		const node = context.getNode();
		const gap = nodeSimulationGap(node.type, node.parameters);
		if (!gap) return undefined;
		const decision = blocked('not_simulatable', `${node.name}: ${gap}`);
		const active = this.activeCalls.getStore();
		if (active && !active.blocked) active.blocked = decision;
		throw new SimulationBlockedError(decision);
	};

	/** One per MCP server: the simulator knows a server by its configured name, never by its URL. */
	private mcpFetch(server: string): FetchFn {
		return async (input, init) => {
			const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
			const rawBody =
				init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
			const body = typeof rawBody === 'string' ? parseJson(rawBody) : rawBody;
			const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
			// Stateful MCP needs headers such as `mcp-session-id`. Redaction removes auth headers.
			const headers = Object.fromEntries(
				new Headers({
					...Object.fromEntries(input instanceof Request ? input.headers : []),
					...Object.fromEntries(new Headers(init?.headers)),
				}),
			);
			const reply = await this.ask(
				redactOutboundRequest({ protocol: 'mcp', server, method, headers, body }),
				undefined,
				signal ?? undefined,
			);
			if (reply.outcome !== 'served') throw new UnexpectedError('Unexpected MCP reply');
			const payload = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
			return new Response(NULL_BODY_STATUSES.has(reply.status) ? null : payload, {
				status: reply.status,
				headers: responseHeaders(reply.headers),
			});
		};
	}

	private readonly webSearch = async (args: WebSearchArgs, options?: { signal?: AbortSignal }) => {
		const reply = await this.ask(
			redactOutboundRequest({ protocol: 'web_search', args }),
			undefined,
			options?.signal,
		);
		return reply.body;
	};
}

function classifyTool(tool: BuiltTool): ToolClassification {
	if (tool.mcpTool) return { type: 'simulated', key: tool.mcpServerName ?? tool.name, kind: 'mcp' };
	const metadata = tool.metadata;
	const simulated = (kind: ToolTestKind) => ({ type: 'simulated' as const, key: tool.name, kind });
	if (metadata?.kind === 'node') {
		return {
			...simulated('node'),
			nodeType: typeof metadata.nodeType === 'string' ? metadata.nodeType : undefined,
			parameters: metadata.nodeParameters,
		};
	}
	if (metadata?.kind === 'workflow') return simulated('workflow');
	if (metadata?.kind === 'integration') return simulated('integration');
	if (metadata?.customTool === true) return simulated('custom');
	if (tool.name === WEB_SEARCH_TOOL_NAME) return simulated('web_search');
	if (LOCAL_TOOL_NAMES.has(tool.name)) return { type: 'local' };
	// Memory, shell commands and anything new: blocked.
	return { type: 'simulated', key: `unknown:${tool.name}`, kind: 'other' };
}

/** A result of an MCP `tools/call` that reports an error of the tool. */
function isMcpToolError(output: unknown): boolean {
	return isRecord(output) && output.isError === true;
}

function isToolCallEvidence(value: unknown): value is ToolCallEvidence {
	return toolCallEvidenceSchema.safeParse(value).success;
}

function isToolCallFallbackReason(value: unknown): value is ToolCallFallbackReason {
	return toolCallFallbackReasonSchema.safeParse(value).success;
}

/** Shown on a call that the LLM mock answered in place of the AI Gym. */
export const FALLBACK_DETAIL =
	'The test world cannot answer this call, so an LLM made up the reply. A later read in this chat may not show what this call wrote.';

/** Shown on a call that a human review covers. The test chat never contacts the reviewer. */
export const SIMULATED_REVIEW_DETAIL =
	'This call goes to human review. This test chat simulated the review as approved, and no reviewer got a request.';

export function foldSources(
	sources: ReplySource[],
	reported: ReadonlySet<unknown> = new Set(),
	fallbackReason?: ToolCallFallbackReason,
): ToolCallSimulation | undefined {
	if (sources.length === 0) return undefined;
	// Only known values pass, in the order of the enum, so the list is stable for one tool call.
	const evidence = toolCallEvidenceSchema.options.filter((item) => reported.has(item));
	const madeUp = sources.includes('made_up');
	return {
		...(madeUp
			? { route: 'simulated_made_up', reason: 'invented_by_llm' }
			: { route: 'simulated', reason: 'served_from_world' }),
		...(madeUp && fallbackReason ? { detail: FALLBACK_DETAIL, fallbackReason } : {}),
		...(evidence.length > 0 ? { evidence } : {}),
	};
}

function blocked(reason: ToolCallReason, detail?: string): ToolCallSimulation {
	return { route: 'blocked', reason, ...(detail ? { detail } : {}) };
}

function requestUrl(options: IHttpRequestOptions): string {
	// Join like axios: a relative path is appended to `baseURL`, keeping the base path.
	const joined =
		options.baseURL && !/^[a-z][a-z\d+.-]*:\/\//i.test(options.url)
			? `${options.baseURL.replace(/\/+$/, '')}/${options.url.replace(/^\/+/, '')}`
			: options.url;
	let url: URL;
	try {
		url = new URL(joined);
	} catch {
		return joined;
	}
	// Nodes often pass search terms, filters and ids in `qs` instead of the URL.
	for (const [name, value] of Object.entries(options.qs ?? {})) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (item === undefined || item === null) continue;
			url.searchParams.append(name, typeof item === 'object' ? JSON.stringify(item) : `${item}`);
		}
	}
	return url.toString();
}

function stringHeaders(headers: IHttpRequestOptions['headers']): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (typeof value === 'string') result[name] = value;
		else if (typeof value === 'number' || typeof value === 'boolean') result[name] = `${value}`;
		else if (Array.isArray(value))
			result[name] = value.filter((part) => typeof part === 'string').join(', ');
	}
	return result;
}

/** Appends each value of a list, so `set-cookie` stays one header for each cookie. */
function responseHeaders(headers: Record<string, string | string[]> = {}): Headers {
	const result = new Headers({ 'content-type': 'application/json' });
	for (const [name, value] of Object.entries(headers)) {
		result.delete(name);
		for (const item of Array.isArray(value) ? value : [value]) result.append(name, item);
	}
	return result;
}

function errorDetail(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}
