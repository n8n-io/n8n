import { APPROVAL_SUSPEND_SCHEMA, type StreamChunk } from '@n8n/agents';
import {
	AGENT_BUILDER_TOOL_NAMES,
	resolveBuilderToolName,
	unwrapToolCatalogCall,
	instanceAiApprovalAskReasonSchema,
	instanceAiApprovalDetailsSchema,
	instanceAiQuestionSchema,
	credentialRequestSchema,
	workflowSetupNodeSchema,
	gatewayConfirmationRequiredPayloadSchema,
	webSearchMetaSchema,
	skillUpdatePayloadSchema,
	channelConfigSchema,
	mcpConnectRequestSchema,
	credentialDestinationSchema,
	testListenerCardSchema,
	appBlueprintSchema,
	confirmationInputTypeSchema,
	type InstanceAiEvent,
	type InstanceAiConfirmationInputType,
	type InstanceAiErrorCode,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { z } from 'zod';

import { isQuotaExhaustedError, QUOTA_EXHAUSTED_ERROR_CODE } from '../utils/quota-error';

export { isQuotaExhaustedError, QUOTA_EXHAUSTED_ERROR_CODE } from '../utils/quota-error';

function getArrayProperty(record: Record<string, unknown>, key: string): unknown[] | undefined {
	const value = record[key];
	return Array.isArray(value) ? value : undefined;
}

function getRecordProperty(value: unknown, key: string): Record<string, unknown> | undefined {
	if (!isRecord(value)) return undefined;
	const recordValue = value[key];
	return isRecord(recordValue) ? recordValue : undefined;
}

const DEFAULT_TOOL_ERROR_MESSAGE = 'Tool execution failed';

function tryParseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value : undefined;
}

function extractTextContent(content: unknown[]): string | undefined {
	const text = content
		.flatMap((part) => {
			if (!isRecord(part) || part.type !== 'text') return [];
			const textPart = nonEmptyString(part.text);
			return textPart ? [textPart] : [];
		})
		.join('\n');

	return nonEmptyString(text);
}

function extractToolErrorText(error: unknown): string {
	return extractToolErrorTextInner(error) ?? DEFAULT_TOOL_ERROR_MESSAGE;
}

function extractToolErrorTextInner(error: unknown): string | undefined {
	if (error instanceof Error) return nonEmptyString(error.message);

	if (typeof error === 'string') {
		const parsed = tryParseJson(error);
		if (parsed !== undefined && typeof parsed !== 'string') {
			return extractToolErrorTextInner(parsed) ?? nonEmptyString(error);
		}

		return nonEmptyString(error);
	}

	if (!isRecord(error)) return undefined;

	for (const key of ['error', 'message', 'errorMessage']) {
		const text = nonEmptyString(error[key]);
		if (text) return text;
	}

	const nestedError = getRecordProperty(error, 'error');
	const nestedErrorText = extractToolErrorTextInner(nestedError);
	if (nestedErrorText) return nestedErrorText;

	const structuredContentText = extractToolErrorTextInner(error.structuredContent);
	if (structuredContentText) return structuredContentText;

	const content = getArrayProperty(error, 'content');
	if (content) {
		const contentText = extractTextContent(content);
		if (contentText) return extractToolErrorTextInner(contentText) ?? contentText;
	}

	return extractToolErrorTextInner(error.output);
}

const agentStreamChunkTypes = new Set<string>([
	'finish',
	'text-delta',
	'reasoning-delta',
	'tool-input-start',
	'tool-call',
	'tool-result',
	'error',
	'message',
	'tool-call-suspended',
]);

function isAgentStreamChunk(value: unknown): value is StreamChunk {
	return isRecord(value) && typeof value.type === 'string' && agentStreamChunkTypes.has(value.type);
}

interface ErrorInfo {
	content: string;
	statusCode?: number;
	provider?: string;
	technicalDetails?: string;
	code?: InstanceAiErrorCode;
}

/** Find an ai-sdk `statusCode` on the error or its `cause` chain, alongside the response body. */
function readStatusCode(error: unknown, visited = new WeakSet<object>()): number | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	if (visited.has(error)) return undefined;
	visited.add(error);
	if ('statusCode' in error && typeof error.statusCode === 'number') return error.statusCode;
	if ('cause' in error && error.cause !== error) return readStatusCode(error.cause, visited);
	return undefined;
}

/** Find an ai-sdk `responseBody` on the error or its `cause` chain (the API error can arrive wrapped). */
function readResponseBody(error: unknown, visited = new WeakSet<object>()): string | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	if (visited.has(error)) return undefined;
	visited.add(error);
	if ('responseBody' in error && typeof error.responseBody === 'string') return error.responseBody;
	if ('cause' in error && error.cause !== error) return readResponseBody(error.cause, visited);
	return undefined;
}

const RESPONSE_INTERRUPTED_ERROR_CODE = 'response_interrupted' satisfies InstanceAiErrorCode;

/**
 * Shown when the model reply stops after the provider accepted the request. The cause is
 * the connection or the reply, not the user's message. Tool calls before the stop can be
 * complete, so the text tells the user to review the changes before they continue.
 * Keep in sync with the FE i18n copy `instanceAi.error.responseInterrupted.*`.
 */
const RESPONSE_INTERRUPTED_USER_MESSAGE =
	"The AI model's response was interrupted. This isn't a problem with your message. " +
	'Some changes might already be saved, so review them before you ask the Assistant to continue.';

/**
 * The ai-sdk sets a 2xx `statusCode` on an `APICallError` only when it cannot read the body
 * of a successful response ("Failed to process successful response"). For example, the
 * connection closes while the model reply streams.
 */
function isUnreadableSuccessResponse(statusCode: number | undefined): statusCode is number {
	return statusCode !== undefined && statusCode >= 200 && statusCode < 300;
}

/** The messages of the error and its `cause` chain, for the technical details. */
function describeErrorChain(error: Error): string {
	const messages: string[] = [];
	const visited = new WeakSet<object>();
	let current: unknown = error;
	while (current instanceof Error && !visited.has(current) && messages.length < 5) {
		visited.add(current);
		if (current.message) messages.push(current.message);
		current = current.cause;
	}
	return messages.join(': ');
}

/** Parse an ai-sdk JSON `responseBody` into its message and machine-readable code, if present. */
function parseResponseBody(responseBody: string): { message?: string; code?: string } {
	try {
		const body = JSON.parse(responseBody) as {
			message?: string;
			code?: string;
			error?: { message?: string; type?: string };
		};
		return {
			message: body?.error?.message ?? body?.message,
			code: body?.code ?? body?.error?.type,
		};
	} catch {
		return {};
	}
}

function extractErrorInfo(error: unknown): ErrorInfo {
	if (typeof error === 'string') return { content: error };

	if (error instanceof Error) {
		const info: ErrorInfo = { content: error.message };

		// APICallError from ai-sdk carries statusCode and responseBody
		const statusCode = readStatusCode(error);
		if (isUnreadableSuccessResponse(statusCode)) {
			// The request was accepted, so the 2xx status and the provider are not the error.
			return {
				content: RESPONSE_INTERRUPTED_USER_MESSAGE,
				code: RESPONSE_INTERRUPTED_ERROR_CODE,
				technicalDetails: `HTTP ${statusCode}: ${describeErrorChain(error)}`,
			};
		}
		if (statusCode !== undefined) {
			info.statusCode = statusCode;
		}

		if ('responseBody' in error && typeof error.responseBody === 'string') {
			info.technicalDetails = error.responseBody;
			const { message } = parseResponseBody(error.responseBody);
			if (message) info.content = message;
		} else {
			// No direct responseBody — unwrap the cause chain (mirrors `readErrorCode`).
			const wrappedBody = readResponseBody(error.cause);
			if (wrappedBody) {
				info.technicalDetails = wrappedBody;
				const { message } = parseResponseBody(wrappedBody);
				if (message) info.content = message;
			}
		}

		// Extract provider from error name or URL if available
		if ('url' in error && typeof error.url === 'string') {
			const urlStr = error.url;
			if (urlStr.includes('anthropic')) info.provider = 'Anthropic';
			else if (urlStr.includes('openai')) info.provider = 'OpenAI';
		}

		if (isQuotaExhaustedError(error)) info.code = QUOTA_EXHAUSTED_ERROR_CODE;

		return info;
	}

	if (isRecord(error)) {
		if (error.type === 'overloaded_error') {
			return { content: 'The model is overloaded. Try again in a few minutes.' };
		}

		const message = nonEmptyString(error.message);
		if (message) return { content: message };
	}

	return { content: 'Unknown error' };
}

type EventBase = { runId: string; agentId: string; responseId?: string };

/**
 * The tool and arguments for a tool event. A tool catalog `call_tool` call reports
 * the tool it runs, so the UI labels and renders the real tool.
 */
function displayedToolCall(
	toolName: unknown,
	input: unknown,
): { toolName: string; args: Record<string, unknown> } {
	return unwrapToolCatalogCall(
		typeof toolName === 'string' ? toolName : '',
		isRecord(input) ? input : {},
	);
}

/** A non-empty string, or undefined for anything else (matches the legacy `value ? value : undefined` gate). */
function presentString(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

function parseSchemaArray<T>(value: unknown, schema: z.ZodType<T>): T[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const parsed = value
		.map((item) => schema.safeParse(item))
		.filter((r) => r.success)
		.map((r) => r.data);
	return parsed.length > 0 ? parsed : undefined;
}

function parseSchemaRecord<T>(value: unknown, schema: z.ZodType<T>): T | undefined {
	if (!isRecord(value)) return undefined;
	const parsed = schema.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

function parseSeverity(value: unknown): 'destructive' | 'warning' | 'info' {
	const raw = typeof value === 'string' ? value : '';
	const valid = ['destructive', 'warning', 'info'] as const;
	return (valid as readonly string[]).includes(raw) ? (raw as (typeof valid)[number]) : 'warning';
}

function parseInputType(value: unknown): InstanceAiConfirmationInputType | undefined {
	const parsed = confirmationInputTypeSchema.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

function parseDomainAccess(value: unknown): { url: string; host: string } | undefined {
	const raw = isRecord(value) ? value : undefined;
	return raw && typeof raw.url === 'string' && typeof raw.host === 'string'
		? { url: raw.url, host: raw.host }
		: undefined;
}

function parseCredentialFlow(value: unknown): { stage: 'generic' | 'finalize' } | undefined {
	const raw = isRecord(value) ? value : undefined;
	const validStages = new Set<'generic' | 'finalize'>(['generic', 'finalize']);
	const stage = raw && typeof raw.stage === 'string' ? raw.stage : undefined;
	return stage !== undefined && validStages.has(stage as 'generic' | 'finalize')
		? { stage: stage as 'generic' | 'finalize' }
		: undefined;
}

function mapToolCallChunk(
	chunk: Extract<StreamChunk, { type: 'tool-call' }>,
	base: EventBase,
): InstanceAiEvent {
	return {
		type: 'tool-call',
		...base,
		payload: { toolCallId: chunk.toolCallId, ...displayedToolCall(chunk.toolName, chunk.input) },
	};
}

function mapToolResultChunk(
	chunk: Extract<StreamChunk, { type: 'tool-result' }>,
	base: EventBase,
): InstanceAiEvent {
	if (chunk.isError === true) {
		return {
			type: 'tool-error',
			...base,
			payload: { toolCallId: chunk.toolCallId, error: extractToolErrorText(chunk.output) },
		};
	}

	return {
		type: 'tool-result',
		...base,
		payload: { toolCallId: chunk.toolCallId, result: chunk.output },
	};
}

function mapSuspendedChunk(
	chunk: Extract<StreamChunk, { type: 'tool-call-suspended' }>,
	base: EventBase,
): InstanceAiEvent | null {
	const suspendPayload = isRecord(chunk.suspendPayload) ? chunk.suspendPayload : {};
	const toolCallId = typeof chunk.toolCallId === 'string' ? chunk.toolCallId : '';
	const requestId =
		typeof suspendPayload.requestId === 'string' && suspendPayload.requestId
			? suspendPayload.requestId
			: toolCallId;

	if (!requestId || !toolCallId) return null;
	const call = displayedToolCall(chunk.toolName, chunk.input);

	const credentialRequests = parseSchemaArray(
		suspendPayload.credentialRequests,
		credentialRequestSchema,
	);
	const requireUserSelection = suspendPayload.requireUserSelection === true;
	const projectId = presentString(suspendPayload.projectId);
	const inputType = parseInputType(suspendPayload.inputType);
	const questions = parseSchemaArray(suspendPayload.questions, instanceAiQuestionSchema);
	const introMessage = presentString(suspendPayload.introMessage);
	const domainAccess = parseDomainAccess(suspendPayload.domainAccess);
	const webSearch = parseSchemaRecord(suspendPayload.webSearch, webSearchMetaSchema);
	const credentialFlow = parseCredentialFlow(suspendPayload.credentialFlow);
	const credentialDestination = parseSchemaRecord(
		suspendPayload.credentialDestination,
		credentialDestinationSchema,
	);
	const setupRequests = parseSchemaArray(suspendPayload.setupRequests, workflowSetupNodeSchema);
	const workflowId = presentString(suspendPayload.workflowId);
	const resourceName = presentString(suspendPayload.resourceName);
	const approvalDetails = parseSchemaRecord(
		suspendPayload.approvalDetails,
		instanceAiApprovalDetailsSchema,
	);
	const askReason = parseSchemaRecord(suspendPayload.askReason, instanceAiApprovalAskReasonSchema);
	const resourceDecision = parseSchemaRecord(
		suspendPayload.resourceDecision,
		gatewayConfirmationRequiredPayloadSchema,
	);
	const channelConfig = parseSchemaRecord(suspendPayload.channelConfig, channelConfigSchema);
	const mcpConnectRequest = parseSchemaRecord(
		suspendPayload.mcpConnectRequest,
		mcpConnectRequestSchema,
	);
	const testListener = parseSchemaRecord(suspendPayload.testListener, testListenerCardSchema);
	const appBlueprint = parseSchemaRecord(suspendPayload.appBlueprint, appBlueprintSchema);
	// A test run of the target Agent pauses for the target's own tool approvals.
	const isTargetTestRun =
		resolveBuilderToolName(call.toolName) === AGENT_BUILDER_TOOL_NAMES.CALL_AGENT;
	const targetApprovalResult = isTargetTestRun
		? APPROVAL_SUSPEND_SCHEMA.safeParse(suspendPayload)
		: undefined;
	const targetApproval = targetApprovalResult?.success
		? {
				toolName: targetApprovalResult.data.toolName,
				...(targetApprovalResult.data.displayName
					? { displayName: targetApprovalResult.data.displayName }
					: {}),
				args: targetApprovalResult.data.args,
			}
		: undefined;

	return {
		type: 'confirmation-request',
		...base,
		payload: {
			requestId,
			toolCallId,
			toolName: call.toolName,
			args: call.args,
			severity: parseSeverity(suspendPayload.severity),
			message:
				typeof suspendPayload.message === 'string'
					? suspendPayload.message
					: 'Confirmation required',
			...(targetApproval ? { targetApproval } : {}),
			...(credentialRequests ? { credentialRequests } : {}),
			...(requireUserSelection ? { requireUserSelection } : {}),
			...(projectId ? { projectId } : {}),
			...(inputType ? { inputType } : {}),
			...(domainAccess ? { domainAccess } : {}),
			...(webSearch ? { webSearch } : {}),
			...(credentialFlow ? { credentialFlow } : {}),
			...(credentialDestination ? { credentialDestination } : {}),
			...(setupRequests ? { setupRequests } : {}),
			...(workflowId ? { workflowId } : {}),
			...(resourceName ? { resourceName } : {}),
			...(approvalDetails ? { approvalDetails } : {}),
			...(askReason ? { askReason } : {}),
			...(questions ? { questions } : {}),
			...(introMessage ? { introMessage } : {}),
			...(resourceDecision ? { resourceDecision } : {}),
			...(channelConfig ? { channelConfig } : {}),
			...(mcpConnectRequest ? { mcpConnectRequest } : {}),
			...(testListener ? { testListener } : {}),
			...(appBlueprint ? { appBlueprint } : {}),
		},
	};
}

function toolCallFromContent(part: unknown, base: EventBase): InstanceAiEvent | null {
	if (!isRecord(part) || part.type !== 'tool-call') return null;
	return {
		type: 'tool-call',
		...base,
		payload: {
			toolCallId: typeof part.toolCallId === 'string' ? part.toolCallId : '',
			...displayedToolCall(part.toolName, part.input),
		},
	};
}

function toolResultFromContent(part: unknown, base: EventBase): InstanceAiEvent | null {
	if (!isRecord(part) || part.type !== 'tool-result') return null;
	const toolCallId = typeof part.toolCallId === 'string' ? part.toolCallId : '';
	if (part.isError === true) {
		return {
			type: 'tool-error',
			...base,
			payload: { toolCallId, error: extractToolErrorText(part.result) },
		};
	}
	return {
		type: 'tool-result',
		...base,
		payload: { toolCallId, result: part.result },
	};
}

function mapMessageChunk(
	chunk: Extract<StreamChunk, { type: 'message' }>,
	base: EventBase,
): InstanceAiEvent | null {
	const message = getRecordProperty(chunk, 'message');
	const data = getRecordProperty(message, 'data');
	if (message?.type === 'custom' && data?.type === 'n8n:runtime-skill-update') {
		const update = skillUpdatePayloadSchema.safeParse(data.skillUpdate);
		return update.success ? { type: 'skill-update', ...base, payload: update.data } : null;
	}
	if (message?.role !== 'tool') return null;

	const content = getArrayProperty(message, 'content');
	if (!content) return null;

	const toolCall = toolCallFromContent(
		content.find((part) => isRecord(part) && part.type === 'tool-call'),
		base,
	);
	if (toolCall) return toolCall;

	return toolResultFromContent(
		content.find((part) => isRecord(part) && part.type === 'tool-result'),
		base,
	);
}

function mapErrorChunk(
	chunk: Extract<StreamChunk, { type: 'error' }>,
	base: EventBase,
): InstanceAiEvent {
	const errorInfo = extractErrorInfo(chunk.error);
	return {
		type: 'error',
		...base,
		payload: {
			content: errorInfo.content,
			...(errorInfo.statusCode !== undefined ? { statusCode: errorInfo.statusCode } : {}),
			...(errorInfo.code ? { code: errorInfo.code } : {}),
			...(errorInfo.provider ? { provider: errorInfo.provider } : {}),
			...(errorInfo.technicalDetails ? { technicalDetails: errorInfo.technicalDetails } : {}),
		},
	};
}

export function mapAgentChunkToEvent(
	runId: string,
	agentId: string,
	chunk: unknown,
	responseId?: string,
): InstanceAiEvent | null {
	if (!isAgentStreamChunk(chunk)) return null;

	const base: EventBase = { runId, agentId, ...(responseId ? { responseId } : {}) };

	switch (chunk.type) {
		case 'text-delta':
			return { type: 'text-delta', ...base, payload: { text: chunk.delta } };
		case 'reasoning-delta':
			return { type: 'reasoning-delta', ...base, payload: { text: chunk.delta } };
		case 'tool-input-start':
			// Surfaces the pending tool call while its arguments stream — the
			// full `tool-call` event follows once the args are complete.
			return {
				type: 'tool-input-start',
				...base,
				payload: { toolCallId: chunk.toolCallId, toolName: chunk.toolName },
			};
		case 'tool-call':
			return mapToolCallChunk(chunk, base);
		case 'tool-result':
			return mapToolResultChunk(chunk, base);
		case 'tool-call-suspended':
			return mapSuspendedChunk(chunk, base);
		case 'message':
			return mapMessageChunk(chunk, base);
		case 'error':
			return mapErrorChunk(chunk, base);
		default:
			return null;
	}
}
