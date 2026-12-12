// ---------------------------------------------------------------------------
// Multi-turn Agent runs. A scenario with `sessions` (or the deprecated
// `userTurns`) talks to the Agent through a simulated user, one eval thread
// per session, all for the same simulated user (resource id). The server
// keeps each thread (agent-execution.service.ts, `thread`).
//
// Resource id rule: one plain id per scenario run (`eval-user-<uuid>`). Plain,
// because an integration-style id turns episodic memory off. Fresh per run, so
// memory cannot leak between cases, scenarios, or iterations. Reused by every
// session of the run, so a later session is the same user.
// ---------------------------------------------------------------------------

import type {
	InstanceAiEvalAgentBackgroundWake,
	InstanceAiEvalAgentExecutionResult,
	InstanceAiEvalAgentMemoryState,
	InstanceAiEvalAgentThreadTurn,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { randomUUID } from 'node:crypto';

import type { AgentApprovals } from './agent-run-schema';
import type { ExecutionScenario, TranscriptStep, TranscriptTurn } from '../types';
import type {
	AgentUserContext,
	AgentUserProxy,
	AgentUserReply,
	AgentUserTurn,
} from '../utils/user-proxy/agent-user';

/** One thread the simulated user drives toward `goal`. `opening`: who writes the
 *  thread's first message — the seed (generated from the data setup, as a
 *  single-shot run does), the case (`firstMessage`, word for word), or the
 *  simulated user, from the goal. `approvals` is sent on every turn of the
 *  session; omitted, every approval is granted. */
export type AgentSessionPlan = { goal: string; maxTurns: number; approvals?: AgentApprovals } & (
	| { opening: 'seed' | 'user' }
	| { opening: 'fixed'; firstMessage: string }
);

export interface AgentConversationTurn {
	userMessage: string;
	result: InstanceAiEvalAgentExecutionResult;
	/** Sent as the scenario's last request (`final`), so the server dropped the world. */
	final?: boolean;
}

export interface AgentConversationSession {
	threadId: string;
	goal: string;
	turns: AgentConversationTurn[];
}

export interface AgentConversation {
	resourceId: string;
	sessions: AgentConversationSession[];
	/** The transcript marks each session (see `marksSessions`). */
	usesSessions: boolean;
}

/** An Agent run that failed after `turnCount` turns got a reply. Keeps the
 *  original message, which the pipeline classifies (FRAMEWORK ISSUE, timeouts). */
export class AgentRunError extends Error {
	constructor(
		message: string,
		readonly turnCount: number,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = 'AgentRunError';
	}
}

/** `error` as an AgentRunError that records `turnCount`. */
export function withTurnCount(error: unknown, turnCount: number): AgentRunError {
	if (error instanceof AgentRunError) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new AgentRunError(message, turnCount, { cause: error });
}

/** `awaitMemory`: wait for the turn's background memory work before the
 *  response, because a later session of the same user follows. `approvals`:
 *  the session's approval policy. */
export type ExecuteAgentTurn = (
	thread: InstanceAiEvalAgentThreadTurn,
	options: { awaitMemory: boolean; approvals?: AgentApprovals },
) => Promise<InstanceAiEvalAgentExecutionResult>;

/** The sessions a scenario runs, or undefined for a single-shot scenario. */
export function agentSessionPlans(scenario: ExecutionScenario): AgentSessionPlan[] | undefined {
	// A session's own policy replaces the scenario's.
	const policy = (approvals: AgentApprovals | undefined) => {
		const effective = approvals ?? scenario.approvals;
		return effective === undefined ? {} : { approvals: effective };
	};
	if (scenario.sessions) {
		return scenario.sessions.map(({ goal, maxTurns, firstMessage, approvals }) =>
			firstMessage !== undefined
				? { goal, maxTurns, opening: 'fixed', firstMessage, ...policy(approvals) }
				: { goal, maxTurns, opening: 'user', ...policy(approvals) },
		);
	}
	// Deprecated: one session that opens with the seed's message.
	if (scenario.userTurns) {
		const { goal, maxTurns } = scenario.userTurns;
		return [{ goal, maxTurns, opening: 'seed', ...policy(undefined) }];
	}
	return undefined;
}

/**
 * Whether the judge's transcript marks each session: when there are several,
 * or when a session grades its own expectations ("In session 1: …"). A lone
 * session graded by the scenario reads as one plain chat.
 */
export function marksSessions(scenario: ExecutionScenario): boolean {
	const sessions = scenario.sessions ?? [];
	return sessions.length > 1 || sessions.some((session) => (session.expectations ?? []).length > 0);
}

export function newEvalResourceId(): string {
	return `eval-user-${randomUUID()}`;
}

interface ConversationContext {
	resourceId: string;
	awaitMemory?: boolean;
	approvals?: AgentApprovals;
	dataSetup: string;
	user: AgentUserProxy;
	executeTurn: ExecuteAgentTurn;
}

/**
 * Run every session in order, each in a new thread for the same resource id.
 * Each session opens as its plan says: with the seed's message, its fixed
 * first message, or the simulated user's own opening for its goal. A failed
 * turn ends the conversation.
 */
export async function runAgentConversation(input: {
	plans: AgentSessionPlan[];
	/** Mark each session in the transcript (`marksSessions`). */
	markSessions?: boolean;
	dataSetup: string;
	user: AgentUserProxy;
	executeTurn: ExecuteAgentTurn;
}): Promise<AgentConversation> {
	const context: ConversationContext = { ...input, resourceId: newEvalResourceId() };
	const sessions: AgentConversationSession[] = [];
	try {
		for (const [index, plan] of input.plans.entries()) {
			const earlier = [...sessions];
			const session: AgentConversationSession = {
				threadId: randomUUID(),
				goal: plan.goal,
				turns: [],
			};
			sessions.push(session);
			const last = index === input.plans.length - 1;
			// Which turn ends a session is known only after the simulated user stops,
			// so every turn of a session that another session follows waits for memory.
			await runSession(plan, last, session, earlier, {
				...context,
				awaitMemory: !last,
				approvals: plan.approvals,
			});
			if (session.turns.some((turn) => !turn.result.success)) break;
		}
	} catch (error) {
		throw withTurnCount(error, countTurns(sessions));
	}
	await releaseWorld(sessions, context);
	return { resourceId: context.resourceId, sessions, usesSessions: input.markSessions === true };
}

/**
 * Tell the server the scenario is over, so it drops the simulated user's world,
 * unless the last turn already did (it was sent `final` and succeeded). Best
 * effort: the server drops idle worlds on its own.
 */
async function releaseWorld(
	sessions: AgentConversationSession[],
	context: ConversationContext,
): Promise<void> {
	const session = sessions.filter((s) => s.turns.length > 0).at(-1);
	const lastTurn = session?.turns.at(-1);
	if (!session || !lastTurn || (lastTurn.final && lastTurn.result.success)) return;
	try {
		await context.executeTurn(
			{
				threadId: session.threadId,
				resourceId: context.resourceId,
				expectedTurn: session.turns.length + 1,
				final: true,
			},
			{ awaitMemory: false },
		);
	} catch {
		// The server forgets the world after its idle TTL anyway.
	}
}

/**
 * The simulated user's next message, or undefined when it is done. A failed
 * simulated user is the harness's problem, not the Agent's: the run is not
 * graded.
 */
async function askUser(
	user: AgentUserProxy,
	userContext: AgentUserContext,
): Promise<string | undefined> {
	let reply: AgentUserReply;
	try {
		reply = await user.nextMessage(userContext);
	} catch (error) {
		reply = { kind: 'error', error: error instanceof Error ? error.message : String(error) };
	}
	if (reply.kind === 'error') {
		throw new Error(`FRAMEWORK ISSUE: the simulated user failed — ${reply.error}`);
	}
	return reply.kind === 'message' ? reply.message : undefined;
}

/** Run one session, adding each turn to `session` as it gets a reply. */
async function runSession(
	plan: AgentSessionPlan,
	last: boolean,
	session: AgentConversationSession,
	earlier: AgentConversationSession[],
	context: ConversationContext,
): Promise<void> {
	const nextMessage = async () =>
		await askUser(context.user, {
			goal: plan.goal,
			dataSetup: context.dataSetup,
			transcript: userTurnsOf(session.turns),
			earlierSessions: earlier.map((done) => userTurnsOf(done.turns)),
		});
	let message = await openingMessage(plan, nextMessage);
	if (plan.opening !== 'seed' && message === undefined) return;
	while (session.turns.length < plan.maxTurns) {
		const expectedTurn = session.turns.length + 1;
		const final = last && expectedTurn === plan.maxTurns;
		const turn = await runTurn(
			{ threadId: session.threadId, expectedTurn, message, final },
			context,
		);
		session.turns.push(turn);
		if (!turn.result.success || session.turns.length >= plan.maxTurns) break;
		message = await nextMessage();
		if (message === undefined) break;
	}
}

/** The session's first message; undefined lets the seed open it. */
async function openingMessage(
	plan: AgentSessionPlan,
	fromUser: () => Promise<string | undefined>,
): Promise<string | undefined> {
	if (plan.opening === 'fixed') return plan.firstMessage;
	return plan.opening === 'user' ? await fromUser() : undefined;
}

async function runTurn(
	request: { threadId: string; expectedTurn: number; message?: string; final: boolean },
	context: ConversationContext,
): Promise<AgentConversationTurn> {
	const { threadId, expectedTurn, message, final } = request;
	const result = await context.executeTurn(
		{
			threadId,
			resourceId: context.resourceId,
			expectedTurn,
			...(message !== undefined ? { message } : {}),
			...(final ? { final } : {}),
		},
		{
			awaitMemory: context.awaitMemory === true,
			...(context.approvals !== undefined ? { approvals: context.approvals } : {}),
		},
	);
	throwIfTurnOutOfStep(result, expectedTurn);
	const userMessage = result.thread?.userMessage ?? message ?? result.seed.openingMessage;
	return { userMessage, result, ...(final ? { final } : {}) };
}

/**
 * The server must report the turn the harness sent. Anything else (a refused,
 * unknown, or expired thread) means the Agent did not see the conversation the
 * harness thinks it did, so the run is not graded.
 */
function throwIfTurnOutOfStep(
	result: InstanceAiEvalAgentExecutionResult,
	expectedTurn: number,
): void {
	const turn = result.thread?.turn;
	if (turn === expectedTurn) return;
	const errors = result.errors.length > 0 ? ` (${result.errors.join('; ')})` : '';
	throw new Error(
		`FRAMEWORK ISSUE: eval thread out of step — expected turn ${String(expectedTurn)}, got ${turn === undefined ? 'none' : String(turn)}${errors}`,
	);
}

function userTurnsOf(turns: AgentConversationTurn[]): AgentUserTurn[] {
	return turns.flatMap(({ userMessage, result }): AgentUserTurn[] => [
		{ role: 'user', text: userMessage },
		...agentRepliesOf(result).map((text) => ({ role: 'assistant' as const, text })),
	]);
}

/** Every reply the Agent sent for one user message: the first reply, then each wake's. */
function agentRepliesOf(result: InstanceAiEvalAgentExecutionResult): string[] {
	const background = result.backgroundWakes;
	const replies = background
		? [background.firstReplyText, ...background.wakes.map((wake) => wake.finalText)]
		: [result.finalText];
	return replies.filter((text) => text.length > 0);
}

function sumOptional(values: Array<number | undefined>): number | undefined {
	const present = values.filter((value): value is number => value !== undefined);
	return present.length > 0 ? present.reduce((sum, value) => sum + value, 0) : undefined;
}

/** User messages sent across every session. */
export function conversationTurnCount(conversation: AgentConversation): number {
	return countTurns(conversation.sessions);
}

function countTurns(sessions: AgentConversationSession[]): number {
	return sessions.reduce((count, session) => count + session.turns.length, 0);
}

/**
 * One result for the whole conversation, in the single-shot shape the reports
 * and artifacts read: every turn's tool calls, model turns, errors, and usage,
 * the last turn's reply, and success only when every turn succeeded.
 */
export function mergeConversationResult(
	conversation: AgentConversation,
): InstanceAiEvalAgentExecutionResult {
	const results = conversation.sessions.flatMap((session) => session.turns.map((t) => t.result));
	const [first] = results;
	const last = results[results.length - 1];
	if (!first || !last) {
		throw new Error(
			'FRAMEWORK ISSUE: the Agent conversation ran no turns — the simulated user wrote no opening message',
		);
	}
	const memory = conversationMemory(results);
	const sideCallUsage = results.flatMap((r) => r.sideCallUsage ?? []);
	const inputTokens = sumOptional(results.map((r) => r.usage?.inputTokens));
	const outputTokens = sumOptional(results.map((r) => r.usage?.outputTokens));
	return {
		...last,
		success: results.every((r) => r.success),
		errors: results.flatMap((r) => r.errors),
		toolCalls: results.flatMap((r) => r.toolCalls),
		modelTurns: results.flatMap((r) => r.modelTurns),
		mockedCredentials: results.flatMap((r) => r.mockedCredentials),
		llmUsage: results.flatMap((r) => r.llmUsage ?? []),
		seed: first.seed,
		skippedFeatures: first.skippedFeatures,
		...(inputTokens !== undefined || outputTokens !== undefined
			? { usage: { inputTokens, outputTokens } }
			: {}),
		...(memory ? { memory } : {}),
		...(sideCallUsage.length > 0 ? { sideCallUsage } : {}),
	};
}

/** The memory stored after the last turn that reported it, with the memory
 *  tasks of every turn; stale when the last memory turn could not read it,
 *  unavailable when no memory turn could. Undefined when memory was off. */
function conversationMemory(
	results: InstanceAiEvalAgentExecutionResult[],
): InstanceAiEvalAgentMemoryState | undefined {
	const states = results.flatMap((r) => (r.memory ? [r.memory] : []));
	const last = states[states.length - 1];
	const lastMemoryTurn = results.filter((r) => r.memoryConfig !== undefined).at(-1);
	if (!last) {
		return lastMemoryTurn === undefined
			? undefined
			: {
					observations: [],
					episodicEntries: [],
					pendingCandidates: 0,
					tasks: [],
					unavailable: true,
				};
	}
	const stale = lastMemoryTurn !== undefined && lastMemoryTurn.memory === undefined;
	return {
		...last,
		tasks: states.flatMap((state) => state.tasks),
		...(stale ? { stale: true } : {}),
	};
}

type ToolCallRecord = InstanceAiEvalAgentExecutionResult['toolCalls'][number];

/** The user's answer to a call's approval request, when it asked for one. */
function approvalStep(call: ToolCallRecord): TranscriptStep[] {
	if (!call.autoApproved && !call.approvalDenied) return [];
	return [
		{
			kind: 'confirmation',
			toolName: call.tool,
			resumeReason: 'the tool asked the user for approval',
			approved: call.approvalDenied !== true,
		},
	];
}

function toolStepsOf(calls: ToolCallRecord[]): TranscriptStep[] {
	return calls.flatMap((call): TranscriptStep[] => [
		...approvalStep(call),
		{
			kind: 'tool-call',
			toolName: call.tool,
			...(isRecord(call.input) ? { args: call.input } : {}),
			...(call.output !== undefined ? { result: call.output } : {}),
			...(call.error ? { error: call.error } : {}),
		},
	]);
}

/**
 * The transcript turns of one result. A turn that started background jobs
 * adds one turn for each wake, after the first reply, with no user message.
 */
function turnsOf(
	userMessage: string,
	result: InstanceAiEvalAgentExecutionResult,
): TranscriptTurn[] {
	const background = result.backgroundWakes;
	if (!background) {
		return [
			{ userMessage, steps: [...toolStepsOf(result.toolCalls), agentText(result.finalText)] },
		];
	}
	const wakeCallCount = background.wakes.reduce((sum, wake) => sum + wake.toolCallCount, 0);
	let offset = result.toolCalls.length - wakeCallCount;
	const firstSteps = toolStepsOf(result.toolCalls.slice(0, offset));
	const wakeTurns = background.wakes.map((wake): TranscriptTurn => {
		const calls = result.toolCalls.slice(offset, offset + wake.toolCallCount);
		offset += wake.toolCallCount;
		return {
			heading: wakeHeading(wake),
			backgroundWake: true,
			steps: [...toolStepsOf(calls), agentText(wake.finalText)],
		};
	});
	return [
		{ userMessage, steps: [...firstSteps, agentText(background.firstReplyText)] },
		...wakeTurns,
	];
}

function agentText(text: string): TranscriptStep {
	return { kind: 'agent-text', text };
}

function wakeHeading(wake: InstanceAiEvalAgentBackgroundWake): string {
	const jobs = wake.jobs.map((job) => `${JSON.stringify(job.title)} (${job.status})`).join(', ');
	return `Background jobs settled: ${jobs}. The Agent woke to receive their results. No user message was sent.`;
}

/** The judge's transcript. Each session of a `sessions` scenario starts with a heading. */
export function conversationTranscript(conversation: AgentConversation): TranscriptTurn[] {
	const marked = conversation.usesSessions;
	return conversation.sessions.flatMap((session, sessionIndex) =>
		session.turns.flatMap((turn, turnIndex): TranscriptTurn[] => {
			const [first, ...wakes] = turnsOf(turn.userMessage, turn.result);
			const heading =
				marked && turnIndex === 0
					? `## Session ${String(sessionIndex + 1)} (a new chat thread, same user)`
					: undefined;
			return [{ ...(heading ? { heading } : {}), ...first }, ...wakes];
		}),
	);
}

/** A single-shot run as a one-turn transcript. */
export function singleTurnTranscript(result: InstanceAiEvalAgentExecutionResult): TranscriptTurn[] {
	return turnsOf(result.seed.openingMessage, result);
}
