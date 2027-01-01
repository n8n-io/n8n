import {
	GUARDRAIL_CHECK_FAILED_EVENT,
	guardrailCheckFailureSchema,
	type AgentToolGuardrailKind,
	type GuardrailCheckFailure,
} from '@n8n/api-types';
import type { BaseTextKey, I18nClass } from '@n8n/i18n';

import type { AgentsChatHostEvent, ToolCall } from '@/features/ai/shared/agentsChat/types';

import { TOOL_CALL_STATE } from '../constants';
import { TOOL_GUARDRAIL_KINDS, guardrailKindLabelKey } from './guardrails';
import { resolveToolNameForDisplay } from './toolDisplayName';

/** A tool guardrail stopped a tool call. The stage comes from the error sentence. */
export interface ToolGuardrailStop {
	/** The guardrail kind that stopped the call, from the stop code. */
	kind: AgentToolGuardrailKind;
	/** Which side of the tool call the guardrail stopped. */
	stage: 'before' | 'after';
}

/**
 * A model guardrail stopped the model call. The stop code names the kind.
 * It does not say whether the check ran before or after the call.
 */
export interface ModelGuardrailStop {
	target: 'model';
	kind: AgentToolGuardrailKind;
}

export type GuardrailStop = ToolGuardrailStop | ModelGuardrailStop;

/**
 * A tool call the runtime refused through a tool guardrail reaches the chat
 * as its serialized `GuardrailStopError`: `GuardrailStopError: Tool call
 * stopped by guardrail: guardrail.<kind>.<id>` (or "Tool result blocked by
 * guardrail" after the call). The prefix varies with the serializer — the
 * cancel path and older payloads use `Error: ` — so only the runtime-authored
 * sentence is matched. Cancellation stops reuse the sentence with a
 * non-`guardrail` code, so the anchored `guardrail.` segment keeps them apart.
 */
const GUARDRAIL_STOP_PATTERN =
	/Tool (call stopped|result blocked) by guardrail: guardrail\.([a-zA-Z]+)\.[A-Za-z0-9_-]+/;

/** A model-call stop code: `guardrail.<kind>.<id>`. Budget codes do not match. */
const MODEL_GUARDRAIL_STOP_PATTERN = /^guardrail\.([a-zA-Z]+)\.[A-Za-z0-9_-]+$/;

function knownGuardrailKind(kind: string): AgentToolGuardrailKind | undefined {
	if (!(TOOL_GUARDRAIL_KINDS as readonly string[]).includes(kind)) return undefined;
	return kind as AgentToolGuardrailKind;
}

/** Parses a tool guardrail stop from the text of a failed call's error output. */
export function parseGuardrailStopOutput(output: unknown): ToolGuardrailStop | undefined {
	const match = GUARDRAIL_STOP_PATTERN.exec(String(output ?? '').trim());
	if (!match) return undefined;
	const kind = knownGuardrailKind(match[2]);
	if (!kind) return undefined;
	return { kind, stage: match[1] === 'call stopped' ? 'before' : 'after' };
}

/** Parses a tool guardrail stop from a failed call's error output. */
export function parseGuardrailStop(toolCall: ToolCall): ToolGuardrailStop | undefined {
	if (toolCall.state !== TOOL_CALL_STATE.ERROR) return undefined;
	return parseGuardrailStopOutput(toolCall.output);
}

/**
 * Parses a model guardrail stop from a run finish code.
 * Returns undefined for budget codes, unknown kinds, and any other text.
 */
export function parseModelGuardrailStop(code: string): ModelGuardrailStop | undefined {
	const match = MODEL_GUARDRAIL_STOP_PATTERN.exec(code);
	if (!match) return undefined;
	const kind = knownGuardrailKind(match[1]);
	if (!kind) return undefined;
	return { target: 'model', kind };
}

/** The callout label for a guardrail stop: names the kind that stopped the call. */
export function guardrailStopLabelKey(stop: GuardrailStop): BaseTextKey {
	if ('target' in stop) {
		return 'agents.chat.modelGuardrailStop.label' as BaseTextKey;
	}
	return stop.stage === 'before'
		? ('agents.chat.toolGuardrailStop.call.label' as BaseTextKey)
		: ('agents.chat.toolGuardrailStop.result.label' as BaseTextKey);
}

/** The guardrail kind's display name, the label's `{type}` value. */
export function guardrailStopType(stop: GuardrailStop): BaseTextKey {
	return guardrailKindLabelKey(stop.kind);
}

/** A guardrail check that could not run in a test chat. It stops the call, but it is no refusal. */
export function parseGuardrailCheckFailure(
	event: AgentsChatHostEvent,
): GuardrailCheckFailure | undefined {
	if (event.name !== GUARDRAIL_CHECK_FAILED_EVENT) return undefined;
	return guardrailCheckFailureSchema.safeParse(event.payload).data;
}

/** The sentence that says what the failed check stopped. */
export function guardrailCheckFailureKey({
	stage,
	subAgent,
	toolName,
}: GuardrailCheckFailure): BaseTextKey {
	if (subAgent) {
		return toolName
			? 'agents.chat.guardrailCheckFailed.subAgentTool'
			: 'agents.chat.guardrailCheckFailed.subAgent';
	}
	if (toolName) {
		return stage === 'before'
			? 'agents.chat.guardrailCheckFailed.toolCall'
			: 'agents.chat.guardrailCheckFailed.toolResult';
	}
	return stage === 'before'
		? 'agents.chat.guardrailCheckFailed.message'
		: 'agents.chat.guardrailCheckFailed.reply';
}

/** Says what the failed check stopped, and why it could not run. */
export function guardrailCheckFailureText(
	failure: GuardrailCheckFailure,
	i18n: Pick<I18nClass, 'baseText'>,
): string {
	const { guardrailName, toolName, cause } = failure;
	const text = i18n.baseText(guardrailCheckFailureKey(failure), {
		interpolate: {
			name: guardrailName,
			...(toolName ? { tool: resolveToolNameForDisplay(toolName, i18n) } : {}),
		},
	});
	return cause ? `${text} ${cause}` : text;
}
