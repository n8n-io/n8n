import { splitSettledTurn } from '@/features/ai/shared/components/AiActivityTrace/splitSettledTurn';
import { getMessageThinkingSegments } from './thinking';
import type { AgentsChatMessage, ThinkingSegment } from './types';

/** One part of an agent turn, in the order the agent made it. */
export type AgentTurnPart =
	| { type: 'reasoning'; segment: ThinkingSegment }
	| { type: 'tool-call'; toolCallId: string }
	| { type: 'text'; key: string; text: string; messageId: string; partIndex?: number };

/** A turn split into its trace and its response. */
export interface AgentTurnLayout {
	/** Reasoning, tool calls and the narration between them, in order. */
	trace: AgentTurnPart[];
	/** Text after the last work step or before an interactive card. */
	response: Array<Extract<AgentTurnPart, { type: 'text' }> & { beforeToolCallId?: string }>;
}

/** True when the parts of the message give the order of its reasoning and tool calls. */
export function hasOrderedTrace(message: AgentsChatMessage): boolean {
	return !!message.renderParts?.some(
		(part) => part.type === 'reasoning' || part.type === 'tool-call',
	);
}

/**
 * The parts of one message in order. A message without ordered reasoning or
 * tool calls, such as older history, keeps the old order: thinking, tool calls,
 * then text.
 */
function messageTurnParts(message: AgentsChatMessage): AgentTurnPart[] {
	const segments = getMessageThinkingSegments(message);
	const toolCallIds = (message.toolCalls ?? []).map(({ toolCallId }) => toolCallId);

	if (!hasOrderedTrace(message)) {
		const parts: AgentTurnPart[] = [
			...segments.map((segment) => ({ type: 'reasoning' as const, segment })),
			...toolCallIds.map((toolCallId) => ({ type: 'tool-call' as const, toolCallId })),
		];
		if (message.content.trim()) {
			parts.push({
				type: 'text',
				key: `${message.id}:text`,
				text: message.content,
				messageId: message.id,
			});
		}
		return parts;
	}

	const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
	const seenToolCallIds = new Set<string>();
	const parts: AgentTurnPart[] = [];
	for (const [partIndex, part] of (message.renderParts ?? []).entries()) {
		if (part.type === 'reasoning') {
			const segment = segmentById.get(part.segmentId);
			if (segment) parts.push({ type: 'reasoning', segment });
		} else if (part.type === 'tool-call') {
			if (seenToolCallIds.has(part.toolCallId)) continue;
			seenToolCallIds.add(part.toolCallId);
			parts.push({ type: 'tool-call', toolCallId: part.toolCallId });
		} else if (part.type === 'text' && part.text.trim()) {
			parts.push({
				type: 'text',
				key: `${message.id}:text:${partIndex}`,
				text: part.text,
				messageId: message.id,
				partIndex,
			});
		}
	}
	/** A call that a later record merged in keeps its place at the end. */
	for (const toolCallId of toolCallIds) {
		if (!seenToolCallIds.has(toolCallId)) parts.push({ type: 'tool-call', toolCallId });
	}
	return parts;
}

/**
 * Splits the messages of a turn into the trace and the response. Text before
 * the last reasoning or tool call is narration, so it joins the trace in its
 * place. An interactive call keeps the text after the preceding work visible
 * beside its card. With `toolCallIds`, other tool calls are left out.
 */
export function getTurnLayout(
	messages: readonly AgentsChatMessage[],
	toolCallIds?: ReadonlySet<string>,
	interactiveToolCallIds?: ReadonlySet<string>,
): AgentTurnLayout {
	const parts = messages
		.flatMap(messageTurnParts)
		.filter(
			(part) => part.type !== 'tool-call' || !toolCallIds || toolCallIds.has(part.toolCallId),
		);
	const sections = splitSettledTurn(parts, (part) => {
		if (part.type === 'text') return 'text';
		if (part.type === 'tool-call' && interactiveToolCallIds?.has(part.toolCallId)) return 'stop';
		return 'work';
	});
	const trace: AgentTurnLayout['trace'] = [];
	const response: AgentTurnLayout['response'] = [];
	for (const section of sections) {
		if (section.kind === 'work') {
			trace.push(...section.parts);
			continue;
		}

		let pendingText: AgentTurnLayout['response'] = [];
		for (const part of section.parts) {
			if (part.type === 'text') {
				pendingText.push(part);
			} else if (part.type === 'tool-call') {
				// Keep the tool details in the trace and its prompt next to the card.
				trace.push(part);
				response.push(
					...pendingText.map((text) => ({ ...text, beforeToolCallId: part.toolCallId })),
				);
				pendingText = [];
			}
		}
		response.push(...pendingText);
	}
	return { trace, response };
}

/** Epoch ms range of the turn, from its turn times or else from its steps. */
export function getTurnTimes(messages: readonly AgentsChatMessage[]): {
	start?: number;
	end?: number;
} {
	let start: number | undefined;
	let end: number | undefined;
	const addStart = (time: number | undefined) => {
		if (time !== undefined) start = Math.min(start ?? time, time);
	};
	const addEnd = (time: number | undefined) => {
		if (time !== undefined) end = Math.max(end ?? time, time);
	};

	for (const message of messages) {
		addStart(message.turnStartedAt);
		addEnd(message.turnStoppedAt);
	}
	if (start !== undefined && end !== undefined) return { start, end };

	for (const message of messages) {
		for (const segment of getMessageThinkingSegments(message)) {
			addStart(segment.startTime);
			addEnd(segment.endTime);
		}
		for (const toolCall of message.toolCalls ?? []) {
			addStart(toolCall.startTime);
			addEnd(toolCall.endTime);
		}
	}
	return { start, end };
}
