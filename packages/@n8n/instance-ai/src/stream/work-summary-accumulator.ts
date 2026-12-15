import { resolveBuilderToolName, type InstanceAiEvent } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import { DOMAIN_TOOL_IDS } from '../tools/tool-ids';

// ── Schema (source of truth) ────────────────────────────────────────────────

export const toolCallSummarySchema = z.object({
	toolCallId: z.string(),
	toolName: z.string(),
	/** The tool name alone does not identify the read surface. */
	action: z.string().optional(),
	/** Track workflow index reads without storing the requested node types. */
	filteredByNodeTypes: z.literal(true).optional(),
	succeeded: z.boolean(),
	/** `succeeded` is also true while the call waits for a result, for example for approval. */
	returned: z.literal(true).optional(),
	/** The user or an admin denied the action. The tool still returned a result. */
	denied: z.literal(true).optional(),
	/** The tool refused the call before it changed anything, for example for a wrong input. */
	refused: z.literal(true).optional(),
	configMutated: z.literal(true).optional(),
	errorSummary: z.string().optional(),
});

export const workSummarySchema = z.object({
	toolCalls: z.array(toolCallSummarySchema),
	totalToolCalls: z.number().int().min(0),
	totalToolErrors: z.number().int().min(0),
	/** Count requests for missing information, not approval requests. */
	askedClarifyingQuestion: z.boolean(),
});

export type ToolCallSummary = z.infer<typeof toolCallSummarySchema>;
export type WorkSummary = z.infer<typeof workSummarySchema>;

/** Tools return `denied: true` or `approved: false` when the user or an admin rejects the action. */
function isDeniedResult(result: unknown): boolean {
	return isRecord(result) && (result.denied === true || result.approved === false);
}

/** Tools return `refused: true` when they refuse a call before they change anything. */
function isRefusedResult(result: unknown): boolean {
	return isRecord(result) && result.refused === true;
}

/** Builder tools stamp `configMutated: true` on results that changed the agent config. */
export function hasConfigMutationMarker(result: unknown): boolean {
	return (
		typeof result === 'object' &&
		result !== null &&
		'configMutated' in result &&
		result.configMutated === true
	);
}

// ── Accumulator ─────────────────────────────────────────────────────────────

/**
 * Lightweight observer that accumulates tool call outcomes from stream events.
 * Instantiated per-stream in `executeResumableStream`, fed each mapped event,
 * and drained at the end to produce a {@link WorkSummary}.
 *
 * Keyed by `toolCallId` — duplicate IDs (e.g. from resumed streams) are
 * de-duplicated by keeping the latest outcome.
 */
export class WorkSummaryAccumulator {
	private readonly calls = new Map<string, ToolCallSummary>();

	private askedClarifyingQuestion = false;

	/** Feed an event from the stream. Only tool-call / tool-result / tool-error and
	 *  confirmation-request events are processed; all others are silently ignored. */
	observe(event: InstanceAiEvent): void {
		switch (event.type) {
			case 'tool-call': {
				const { toolCallId, args } = event.payload;
				if (!toolCallId) break;
				const action = typeof args?.action === 'string' ? args.action : undefined;
				// Resumed streams can replay calls stored under a former tool name.
				const toolName = resolveBuilderToolName(event.payload.toolName, action);
				const filteredByNodeTypes =
					toolName === DOMAIN_TOOL_IDS.LIST_WORKFLOWS &&
					Array.isArray(args?.nodeTypes) &&
					args.nodeTypes.length > 0;
				this.calls.set(toolCallId, {
					toolCallId,
					toolName,
					...(action !== undefined ? { action } : {}),
					...(filteredByNodeTypes ? { filteredByNodeTypes: true as const } : {}),
					succeeded: true, // optimistic — flipped on error
				});
				break;
			}
			case 'tool-result': {
				const { toolCallId } = event.payload;
				if (!toolCallId) break;
				const existing = this.calls.get(toolCallId);
				if (existing) {
					existing.succeeded = true;
					existing.returned = true;
					if (isDeniedResult(event.payload.result)) {
						existing.denied = true;
					} else {
						delete existing.denied;
					}
					if (isRefusedResult(event.payload.result)) {
						existing.refused = true;
					} else {
						delete existing.refused;
					}
					if (hasConfigMutationMarker(event.payload.result)) {
						existing.configMutated = true;
					} else {
						delete existing.configMutated;
					}
				}
				break;
			}
			case 'tool-error': {
				const { toolCallId, error } = event.payload;
				if (!toolCallId) break;
				const existing = this.calls.get(toolCallId);
				if (existing) {
					existing.succeeded = false;
					delete existing.returned;
					existing.errorSummary = typeof error === 'string' ? error.slice(0, 500) : undefined;
				}
				break;
			}
			case 'confirmation-request': {
				// These input types ask for information. Other types ask for a decision.
				const { inputType } = event.payload;
				if (inputType === 'questions' || inputType === 'text') {
					this.askedClarifyingQuestion = true;
				}
				break;
			}
			default:
				// Ignore text-delta, reasoning-delta, error, etc.
				break;
		}
	}

	/** Produce a frozen summary. Safe to call multiple times (idempotent). */
	toSummary(): WorkSummary {
		const toolCalls = [...this.calls.values()].map((c) => ({ ...c }));
		return {
			toolCalls,
			totalToolCalls: toolCalls.length,
			totalToolErrors: toolCalls.filter((c) => !c.succeeded).length,
			askedClarifyingQuestion: this.askedClarifyingQuestion,
		};
	}
}
