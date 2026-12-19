import { isRecord } from '@n8n/utils/is-record';
import { toJsonValue } from '@n8n/utils/json/to-json-value';

import type { AgentDbMessage, MessageContent } from '../../types/sdk/message';
import type { JSONObject, JSONValue } from '../../types/utils/json';
import { isToolResultPath, type ToolResultKind } from '../../workspace/tool-result-storage';
import { isContentToolResultOutput, type ContentToolResultOutput } from '../model/messages';

// Memory and the observer read this marker during the originating run too, so the
// message must stay true while the run can still read the stored result.
export const RUN_SCOPED_OFFLOADED_TOOL_RESULT = {
	_offloaded: true,
	runScoped: true,
	message:
		'A large tool result was stored only for its originating run. It is not available in later runs.',
} satisfies JSONObject;

type OffloadedToolResult = Record<string, unknown> & { _offloaded: true; path: string };

export interface OffloadedToolResultReference {
	path: string;
	kind: ToolResultKind;
	toolName?: string;
	originalCharCount?: number;
	estimatedTokenCount?: number;
}

/** Keeps the size of the stored result so a reader knows what the run received. */
function toMemoryMarker(envelope: OffloadedToolResult): JSONObject {
	const marker: JSONObject = { ...RUN_SCOPED_OFFLOADED_TOOL_RESULT };
	for (const key of ['originalCharCount', 'estimatedTokenCount'] as const) {
		const value = envelope[key];
		if (typeof value === 'number') marker[key] = value;
	}
	return marker;
}

function toReference(
	envelope: OffloadedToolResult,
	kind: ToolResultKind,
	toolName?: string,
): OffloadedToolResultReference {
	return {
		path: envelope.path,
		kind,
		...(toolName ? { toolName } : {}),
		...(typeof envelope.originalCharCount === 'number'
			? { originalCharCount: envelope.originalCharCount }
			: {}),
		...(typeof envelope.estimatedTokenCount === 'number'
			? { estimatedTokenCount: envelope.estimatedTokenCount }
			: {}),
	};
}

function isOffloadedToolResult(value: unknown): value is OffloadedToolResult {
	return (
		isRecord(value) &&
		value._offloaded === true &&
		typeof value.path === 'string' &&
		isToolResultPath(value.path)
	);
}

function parseOffloadedToolResult(value: string): OffloadedToolResult | undefined {
	if (!value.includes('"_offloaded"')) return undefined;
	try {
		const parsed: unknown = JSON.parse(value);
		return isOffloadedToolResult(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** Returns the serialized memory marker, or undefined when `value` is not an offloaded result. */
function serializedMemoryMarker(value: string): string | undefined {
	const envelope = parseOffloadedToolResult(value);
	return envelope ? JSON.stringify(toMemoryMarker(envelope)) : undefined;
}

/**
 * Extracts readable offloaded tool-result references from messages in first-seen
 * order, deduplicated by workspace path.
 */
export function extractOffloadedToolResultReferences(
	messages: readonly AgentDbMessage[],
): OffloadedToolResultReference[] {
	const references: OffloadedToolResultReference[] = [];
	const seenPaths = new Set<string>();
	const add = (envelope: OffloadedToolResult, kind: ToolResultKind, toolName?: string) => {
		if (seenPaths.has(envelope.path)) return;
		seenPaths.add(envelope.path);
		references.push(toReference(envelope, kind, toolName));
	};

	for (const message of messages) {
		if (!('content' in message)) continue;
		for (const block of message.content) {
			if (block.type === 'text') {
				const envelope = parseOffloadedToolResult(block.text);
				if (envelope) add(envelope, 'message', message.origin?.toolName);
				continue;
			}
			if (block.type !== 'tool-call') continue;
			if (block.state === 'rejected') {
				const envelope = parseOffloadedToolResult(block.error);
				if (envelope) add(envelope, 'error', block.toolName);
				continue;
			}
			if (block.state !== 'resolved') continue;
			if (isOffloadedToolResult(block.output)) {
				add(block.output, 'result', block.toolName);
				continue;
			}
			if (!isContentToolResultOutput(block.output)) continue;
			for (const part of block.output.value) {
				if (!('text' in part)) continue;
				const envelope = parseOffloadedToolResult(part.text);
				if (envelope) add(envelope, 'result', block.toolName);
			}
		}
	}

	return references;
}

export const MAX_OFFLOADED_TOOL_RESULT_REFERENCES = 20;

function formatReferenceLine(reference: OffloadedToolResultReference): string {
	const label = reference.toolName ? JSON.stringify(reference.toolName) : 'tool';
	const kindSuffix = reference.kind === 'result' ? '' : ` (${reference.kind})`;
	const sizeParts: string[] = [];
	if (reference.originalCharCount !== undefined) {
		sizeParts.push(`${reference.originalCharCount} chars`);
	}
	if (reference.estimatedTokenCount !== undefined) {
		sizeParts.push(`~${reference.estimatedTokenCount} tokens`);
	}
	const sizeSuffix = sizeParts.length > 0 ? ` [${sizeParts.join(', ')}]` : '';
	return `- ${label}${kindSuffix}: ${reference.path}${sizeSuffix}`;
}

export function formatOffloadedToolResultsReminder(
	references: readonly OffloadedToolResultReference[],
	maxReferences = MAX_OFFLOADED_TOOL_RESULT_REFERENCES,
): string | undefined {
	const limit = Math.floor(maxReferences);
	if (references.length === 0 || !(limit > 0)) return undefined;
	const omittedCount = Math.max(0, references.length - limit);
	const recentReferences = omittedCount > 0 ? references.slice(-limit) : references;
	const omissionLine =
		omittedCount > 0
			? `Omitted ${omittedCount} older offloaded tool ${omittedCount === 1 ? 'result' : 'results'} (showing the ${recentReferences.length === 1 ? 'most recent result' : `${recentReferences.length} most recent results`}).`
			: undefined;
	return [
		'<system-reminder>',
		'Earlier messages from this run were moved to memory, but these offloaded tool results are still readable in the workspace during this run. If you still need data from one, read it with workspace_read_tool_result (use its path with view "json" and pointer "", or view "describe") instead of repeating the tool call:',
		...recentReferences.map(formatReferenceLine),
		...(omissionLine ? [omissionLine] : []),
		'</system-reminder>',
	].join('\n');
}

export function sanitizeOffloadedToolResultsForMemory(
	messages: AgentDbMessage[],
): AgentDbMessage[] {
	return messages.map((message) => {
		if (!('content' in message)) return { ...message };

		const content = message.content.map(sanitizeOffloadedContentBlock);
		return { ...message, content };
	});
}

function sanitizeOffloadedContentBlock(block: MessageContent): MessageContent {
	if (block.type === 'tool-call') {
		if (block.state === 'resolved' && isOffloadedToolResult(block.output)) {
			return { ...block, output: toMemoryMarker(block.output) };
		}
		if (block.state === 'resolved' && isContentToolResultOutput(block.output)) {
			return { ...block, output: sanitizeOffloadedContentResult(block.output) };
		}
		if (block.state === 'rejected') {
			const error = serializedMemoryMarker(block.error);
			if (error !== undefined) return { ...block, error };
		}
	}

	if (block.type === 'text') {
		const text = serializedMemoryMarker(block.text);
		if (text !== undefined) return { ...block, text };
	}

	return { ...block };
}

function sanitizeOffloadedContentResult(output: ContentToolResultOutput): JSONValue {
	return toJsonValue({
		type: 'content',
		value: output.value.map((part) => {
			const text = 'text' in part ? serializedMemoryMarker(part.text) : undefined;
			return text === undefined ? part : { ...part, text };
		}),
	});
}
