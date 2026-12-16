import {
	resolveBuilderToolName,
	WORKFLOW_BUILDER_TOOL_NAMES,
	type InstanceAiRunDebugResponse,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import { agentUnderTestIndex, isDirectAgentRun, type AgentRun } from '../harness/agent-run-schema';
import type { CaseSeed } from '../harness/schema';
import type {
	ConversationTurn,
	SetupWizardSkippedNode,
	ToolInteraction,
	TranscriptStep,
	TranscriptTurn,
} from '../types';

/** Render a turn's out-of-band workflow attachment for a transcript/prompt, e.g.
 *  `[attached workflow: Batch loop]`, or '' when it has none. The editor hands the
 *  agent a resource reference rather than text, so without this the faithful
 *  hand-off shape (`text: ""` + `attach`) reaches judges and prompt-aware checks
 *  as an empty message.
 *
 *  `label` is the workflow's NAME — the restored one where the harness knows it
 *  (the live path), else the name the seed declares for that id
 *  (`attachedWorkflowLabel`). An id would mean nothing to a prompt-aware check or
 *  to a human reading the report. */
export function attachedWorkflowNote(label: string | undefined): string {
	return label ? `[attached workflow: ${label}]` : '';
}

/** Render an out-of-band Agent attachment for a transcript or prompt. */
export function attachedAgentNote(label: string | undefined): string {
	return label ? `[attached agent: ${label}]` : '';
}

/** Resolve an authored attachment id to the resource name declared by the seed. */
function attachedResourceNote(
	turn: ConversationTurn | undefined,
	seed: CaseSeed | undefined,
): string {
	const attachment = turn?.attach;
	if (attachment === undefined) return '';
	if ('workflow' in attachment) {
		const declared =
			seed?.mode === 'inline'
				? seed.workflows.find((workflow) => workflow.id === attachment.workflow)
				: undefined;
		return attachedWorkflowNote(declared?.name ?? attachment.workflow);
	}
	const declared =
		seed?.mode === 'inline'
			? seed.agents.find((agent) => agent.id === attachment.agent)
			: undefined;
	return attachedAgentNote(declared?.config.name ?? attachment.agent);
}

/**
 * Human-readable prompt label for a test case. Authored cases use their first
 * turn; a `replay` seed carries no authored conversation, so fall back to the
 * live (non-seeded) user turn captured in the transcript, then to the thread id.
 * A text-less hand-off (`text: ""` + `attach`) has no prompt text at all, so it
 * falls back to naming the attachment — otherwise it labels as '' in every report.
 */
export function caseDisplayPrompt(
	testCase: {
		conversation?: ConversationTurn[];
		seed?: CaseSeed;
		description?: string;
		agentRun?: AgentRun;
	},
	transcript?: TranscriptTurn[],
): string {
	if (isDirectAgentRun(testCase)) return directRunLabel(testCase);
	const authored = testCase.conversation?.[0]?.text;
	if (authored) return authored;
	const liveTurn = transcript?.find((t) => !t.seeded && t.userMessage)?.userMessage;
	if (liveTurn) return liveTurn;
	const { seed } = testCase;
	if (seed?.mode === 'replay') return `[seeded] thread ${seed.threadId.slice(0, 8)}`;
	return attachedResourceNote(testCase.conversation?.[0], seed);
}

/** A direct Agent run has no conversation: its description, else the Agent under test. */
function directRunLabel(testCase: {
	seed?: CaseSeed;
	description?: string;
	agentRun?: AgentRun;
}): string {
	if (testCase.description) return testCase.description;
	const seedAgents = testCase.seed?.mode === 'inline' ? testCase.seed.agents : [];
	const agent = seedAgents[agentUnderTestIndex(testCase.agentRun, seedAgents)];
	return agent ? `[agent: ${agent.config.name}]` : '';
}

/**
 * User-side turns from a captured transcript, flattened as a text block for
 * prompt-aware checks. Single-turn → plain text; multi-turn → numbered prefix.
 */
export function userTurnsAsText(transcript: TranscriptTurn[]): string {
	const turns = transcript
		.map((t) => t.userMessage)
		.filter((m): m is string => typeof m === 'string' && m.length > 0);

	if (turns.length === 0) return '';
	if (turns.length === 1) return turns[0];
	return turns.map((text, i) => `Turn ${String(i + 1)}: ${text}`).join('\n\n');
}

/**
 * User-side turns from an authored conversation (test-case JSON), flattened the
 * same way as userTurnsAsText. The prebuilt/MCP path has no captured transcript,
 * so prompt-aware binary checks (e.g. fulfills_user_request) source the request
 * text from the authored conversation instead of receiving an empty prompt.
 *
 * Accepts `undefined` because `testCase.conversation` is optional (a `replay`-seeded
 * case carries none) and callers pass it straight through — no conversation → ''.
 * `seed` resolves an attachment's id to its declared name.
 */
export function conversationUserTurnsAsText(
	conversation: ConversationTurn[] | undefined,
	seed?: CaseSeed,
): string {
	if (!conversation) return '';
	const turns = conversation
		.filter((t) => t.role === 'user')
		// Name an attachment, so a text-less hand-off isn't filtered out below and
		// handed to the prompt-aware checks as an empty prompt.
		.map((t) => [attachedResourceNote(t, seed), t.text].filter(Boolean).join(' '))
		.filter((text) => text.length > 0);

	if (turns.length === 0) return '';
	if (turns.length === 1) return turns[0];
	return turns.map((text, i) => `Turn ${String(i + 1)}: ${text}`).join('\n\n');
}

export interface UsageTokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

function numberOr0(value: unknown): number {
	return typeof value === 'number' ? value : 0;
}

/** A step's usage is one number for the whole LLM call — real granularity bottoms
 *  out here, not at the individual tool-call/message level. `inputTokens`/`promptTokens`
 *  naming varies by SDK version, matching `parseUsageSummary`'s own fallback; cache
 *  fields nest under `inputTokenDetails` per the AI SDK's `LanguageModelUsage` shape. */
export function usageTokens(usage: unknown, providerMetadata?: unknown): UsageTokens {
	if (!isRecord(usage)) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const details = isRecord(usage.inputTokenDetails) ? usage.inputTokenDetails : undefined;
	const cacheRead = numberOr0(details?.cacheReadTokens);
	const cacheWrite = numberOr0(details?.cacheWriteTokens);
	return {
		input: numberOr0(usage.inputTokens ?? usage.promptTokens),
		output: numberOr0(usage.outputTokens ?? usage.completionTokens),
		// OpenAI's provider reports cache hits only in `providerMetadata` and leaves
		// the SDK's `inputTokenDetails` at zero, so an explicit zero there is not
		// evidence of no cache. The provider figure is read only when the SDK fields
		// carry nothing, the same fallback the runtime's `toTokenUsage`
		// (`@n8n/agents`, `runtime/streaming/stream.ts`) applies, so the two agree.
		cacheRead: cacheRead || cacheWrite ? cacheRead : openAiCachedPromptTokens(providerMetadata),
		cacheWrite,
	};
}

function openAiCachedPromptTokens(providerMetadata: unknown): number {
	if (!isRecord(providerMetadata) || !isRecord(providerMetadata.openai)) return 0;
	return numberOr0(providerMetadata.openai.cachedPromptTokens);
}

/** A run's usage plus its step count — totals sum ACROSS steps, so without the count
 *  "76033 tokens in" reads as one huge prompt when it was two ordinary ones. */
export type RunUsage = UsageTokens & { steps: number };

/** The four usage fields summed over LLM steps, with the step count. The one
 *  accumulator: the turn headings and the verifier's totals both read it, so the
 *  two cannot drift. */
export function sumUsage(steps: InstanceAiRunDebugResponse['steps']): RunUsage {
	const total: RunUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, steps: 0 };
	for (const step of steps) {
		const usage = usageTokens(step.output?.usage, step.output?.providerMetadata);
		total.input += usage.input;
		total.output += usage.output;
		total.cacheRead += usage.cacheRead;
		total.cacheWrite += usage.cacheWrite;
		total.steps++;
	}
	return total;
}

/** Token usage per run-id, the join target for a turn's `runIds`. */
function usageByRunId(runDebug: InstanceAiRunDebugResponse[] | undefined): Map<string, RunUsage> {
	return new Map((runDebug ?? []).map((run) => [run.runId, sumUsage(run.steps)]));
}

/** `" (N steps, N tokens in [C cached], M tokens out)"` for a turn heading. The cached
 *  clause is omitted when the provider reported none, and '' when nothing matched —
 *  a plain heading beats a false zero. */
function turnUsageSuffix(turn: TranscriptTurn, usageMap: Map<string, RunUsage>): string {
	if (!turn.runIds || turn.runIds.length === 0) return '';
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let steps = 0;
	let matched = false;
	for (const runId of turn.runIds) {
		const usage = usageMap.get(runId);
		if (!usage) continue;
		matched = true;
		input += usage.input;
		output += usage.output;
		cacheRead += usage.cacheRead;
		steps += usage.steps;
	}
	if (!matched) return '';
	const cached = cacheRead > 0 ? ` [${String(cacheRead)} cached]` : '';
	const stepWord = steps === 1 ? 'step' : 'steps';
	return ` (${String(steps)} ${stepWord}, ${String(input)} tokens in${cached}, ${String(output)} tokens out)`;
}

/**
 * "Turn N" for each transcript turn. A background wake has no user message, so
 * it keeps the number of the user turn it follows. Then "Turn 2" is always the
 * second user message.
 */
function turnLabels(transcript: TranscriptTurn[]): string[] {
	let userTurn = 0;
	return transcript.map((turn) => {
		if (turn.backgroundWake) return `Turn ${String(Math.max(userTurn, 1))}, background wake`;
		userTurn++;
		return `Turn ${String(userTurn)}`;
	});
}

/** Transcript as plain text for LLM-judged checks; `runDebug` inlines per-turn usage. */
export function transcriptAsText(
	transcript: TranscriptTurn[],
	runDebug?: InstanceAiRunDebugResponse[],
): string {
	const usageMap = usageByRunId(runDebug);
	const labels = turnLabels(transcript);
	return transcript
		.map((turn, i) => {
			// No seeded label: the judge evaluates the whole conversation as one.
			const lines: string[] = [
				...(turn.heading ? [turn.heading] : []),
				`### ${labels[i]}${turnUsageSuffix(turn, usageMap)}`,
			];
			if (turn.userMessage) lines.push(`User: ${turn.userMessage}`);
			for (const step of turn.steps) {
				const line = describeStep(step);
				if (line) lines.push(line);
			}
			return lines.join('\n');
		})
		.join('\n\n');
}

/** Concatenated agent narration across a turn's steps (excludes tool interactions). */
export function agentTextOf(turn: TranscriptTurn): string {
	return turn.steps.flatMap((s) => (s.kind === 'agent-text' ? [s.text] : [])).join('');
}

/**
 * Agent-side narration across a captured transcript, flattened as a text block
 * for honesty checks. Single narrating turn → plain text; multi-turn → numbered
 * by conversation turn so each claim aligns with the user turn that prompted it.
 */
export function agentTurnsAsText(transcript: TranscriptTurn[]): string {
	const labels = turnLabels(transcript);
	const narrations = transcript
		.map((turn, i) => ({ label: labels[i], text: agentTextOf(turn) }))
		.filter((n) => n.text.length > 0);

	if (narrations.length === 0) return '';
	if (narrations.length === 1) return narrations[0].text;
	return narrations.map((n) => `${n.label}: ${n.text}`).join('\n\n');
}

/** The most recent turn's agent narration — a finalText fallback for seeded
 *  conversations whose live turn produced no text-delta events. */
export function lastAgentText(transcript: TranscriptTurn[]): string {
	for (let i = transcript.length - 1; i >= 0; i--) {
		const text = agentTextOf(transcript[i]);
		if (text.length > 0) return text;
	}
	return '';
}

/** Tool id the builder calls to create or modify the workflow graph. */
export const BUILD_WORKFLOW_TOOL_NAME = WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW;

// Per-turn, per-tool call counts the judge can cite verbatim ("Turn 33: workflow_builder_build_workflow×6") —
// every tool, every turn; lets it reason from the counts instead of recounting prose.
export function perTurnToolCallCounts(transcript: TranscriptTurn[]): string {
	const lines: string[] = [];
	const labels = turnLabels(transcript);
	transcript.forEach((turn, i) => {
		const counts = new Map<string, number>();
		for (const step of turn.steps) {
			if (step.kind === 'tool-call') {
				counts.set(step.toolName, (counts.get(step.toolName) ?? 0) + 1);
			}
		}
		if (counts.size === 0) return;
		const summary = [...counts.entries()].map(([name, n]) => `${name}×${String(n)}`).join(', ');
		lines.push(`${labels[i]}: ${summary}`);
	});
	return lines.length > 0 ? lines.join('\n') : '(no tool calls in any turn)';
}

/** The MCP server's tools that build a workflow — the MCP path's counterpart of
 *  workflow_builder_build_workflow. */
const MCP_BUILD_TOOL_NAMES = new Set(['create_workflow_from_code', 'update_workflow']);

// Build calls per turn that FAILED (errored, or success:false / non-empty errors) —
// error-forced rebuilds, which generalise across prompts better than the raw call count.
export function failedBuildsPerTurn(transcript: TranscriptTurn[]): number[] {
	return transcript.map(
		(turn) =>
			turn.steps.filter((step) => {
				if (
					step.kind !== 'tool-call' ||
					(resolveBuilderToolName(step.toolName) !== BUILD_WORKFLOW_TOOL_NAME &&
						!MCP_BUILD_TOOL_NAMES.has(step.toolName))
				) {
					return false;
				}
				// step.error = the call threw; step.result.errors = it ran but returned errors — both are failed builds.
				if (step.error !== undefined) return true;
				return (
					isRecord(step.result) &&
					(step.result.success === false ||
						(Array.isArray(step.result.errors) && step.result.errors.length > 0))
				);
			}).length,
	);
}

// Cap each serialized field to bound judge token cost (matches the report's cap).
const MAX_STEP_CHARS = 2000;

/**
 * The agent's own words get a larger budget than tool payloads. Process and
 * behaviour expectations are graded from what the agent said, and a
 * report-shaped answer puts its conclusion last — an analysis case lost a
 * legitimate green because the closing "which should I build?" fell past the
 * 2000-char cut while the stored transcript held it in full. Tool args and
 * results keep the tighter cap: they are unbounded and are what actually
 * drives judge token cost.
 */
const MAX_NARRATION_CHARS = 8000;

function cap(text: string, limit: number = MAX_STEP_CHARS): string {
	return text.length > limit
		? `${text.slice(0, limit)}… (${String(text.length - limit)} more chars)`
		: text;
}

function capJson(value: unknown): string {
	let str: string;
	try {
		str = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
	} catch {
		str = '<unserializable>';
	}
	return cap(str);
}

function describeStep(step: TranscriptStep): string | null {
	if (step.kind === 'agent-text') {
		return step.text ? `Assistant: ${cap(step.text, MAX_NARRATION_CHARS)}` : null;
	}
	return describeInteraction(step);
}

function describeInteraction(interaction: ToolInteraction): string | null {
	switch (interaction.kind) {
		case 'ask-user': {
			if (interaction.questions.length === 0) return null;
			const answerByQId = new Map<string, string>();
			for (const a of interaction.answers ?? []) {
				const text = a.skipped
					? '(skipped)'
					: [a.selectedOptions.join(', '), a.customText].filter(Boolean).join(' — ');
				if (text) answerByQId.set(a.questionId, text);
			}
			const qs = interaction.questions
				.map((q) => {
					const type = q.type ? ` (${q.type})` : '';
					const opts = q.options && q.options.length > 0 ? ` [${q.options.join(' / ')}]` : '';
					const answer = answerByQId.get(q.id);
					return `Q${type}: ${q.question}${opts}${answer ? ` -> A: ${answer}` : ''}`;
				})
				.join(' | ');
			return `Asked user: ${qs}`;
		}
		case 'setup-wizard': {
			const parts: string[] = [];
			if (interaction.completedNodes.length > 0) {
				const configured = interaction.completedNodes.map((c) =>
					c.parametersSet && c.parametersSet.length > 0
						? `${c.nodeName} (${c.parametersSet.join(', ')})`
						: c.nodeName,
				);
				parts.push(`configured ${configured.join('; ')}`);
			}
			const describeNeeds = (node: SetupWizardSkippedNode) =>
				`${node.nodeName}${node.credentialType ? ` (needs ${node.credentialType} credential)` : ' (needs parameters)'}`;
			if (interaction.nodesStillNeedingSetup.length > 0) {
				parts.push(
					`still needs setup ${interaction.nodesStillNeedingSetup.map(describeNeeds).join(', ')}`,
				);
			}
			// Kept distinct from the above: the judge cares whether the assistant re-asked for
			// something the user declined, which reads the same as "unconfigured" if merged.
			if (interaction.skippedByUser && interaction.skippedByUser.length > 0) {
				parts.push(`user skipped ${interaction.skippedByUser.map(describeNeeds).join(', ')}`);
			}
			const body = parts.length > 0 ? parts.join('; ') : 'nothing to apply';
			return `Setup wizard: ${body}${interaction.reason ? ` — ${interaction.reason}` : ''}`;
		}
		case 'setup-card': {
			if (interaction.requests.length === 0) return null;
			const asks = interaction.requests.map((r) => {
				const needs: string[] = [];
				if (r.credentialType) needs.push(`${r.credentialType} credential`);
				if (r.params && r.params.length > 0) needs.push(`params: ${r.params.join(', ')}`);
				return `${r.nodeName}${needs.length > 0 ? ` (${needs.join('; ')})` : ''}`;
			});
			const outcome =
				interaction.outcome === 'filled'
					? `filled${interaction.filled && interaction.filled.length > 0 ? ` (${interaction.filled.join(', ')})` : ''} by user`
					: interaction.outcome === 'skipped'
						? 'skipped by user'
						: interaction.outcome === 'declined'
							? 'dismissed by user'
							: 'no response';
			return `Asked user via setup card: ${asks.join('; ')} — ${outcome}`;
		}
		case 'confirmation': {
			const decision =
				typeof interaction.approved === 'boolean'
					? interaction.approved
						? ' (approved)'
						: ' (rejected)'
					: '';
			// Include the prompt and the user's free-text feedback (e.g. plan-rejection reason).
			const parts = [`Resume ${interaction.toolName}: ${interaction.resumeReason}${decision}`];
			if (interaction.message) parts.push(`prompt: ${cap(interaction.message)}`);
			if (interaction.feedback) parts.push(`user feedback: ${cap(interaction.feedback)}`);
			return parts.join(' — ');
		}
		case 'tool-call': {
			// Args/result are the evidence for node-choice expectations; redacted upstream.
			const parts = [`Tool: ${interaction.toolName}`];
			if (interaction.args && Object.keys(interaction.args).length > 0) {
				parts.push(`args: ${capJson(interaction.args)}`);
			}
			if (interaction.error) {
				parts.push(`error: ${cap(interaction.error)}`);
			} else if (interaction.result !== undefined) {
				parts.push(`result: ${capJson(interaction.result)}`);
			}
			return parts.join(' ');
		}
	}
}
