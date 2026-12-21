// ---------------------------------------------------------------------------
// `claude -p --output-format stream-json --verbose` parsing
//
// Turns the NDJSON event stream of one `claude` turn into the final session
// summary plus transcript steps in the harness format, so MCP builds carry the
// same transcript shape as Instance AI builds.
// ---------------------------------------------------------------------------

import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import type { TranscriptStep } from '../types';

export const claudeSessionSchema = z
	.object({
		result: z.string().optional(),
		num_turns: z.number().optional(),
		total_cost_usd: z.number().optional(),
		duration_ms: z.number().optional(),
		subtype: z.string().optional(),
		session_id: z.string().optional(),
	})
	.passthrough();
export type ClaudeSession = z.infer<typeof claudeSessionSchema>;

const streamEventSchema = z
	.object({
		type: z.string(),
		subtype: z.string().optional(),
		session_id: z.string().optional(),
		mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
		message: z
			.object({ content: z.array(z.unknown()) })
			.passthrough()
			.optional(),
	})
	.passthrough();

const textBlockSchema = z.object({ type: z.literal('text'), text: z.string() });
const toolUseBlockSchema = z.object({
	type: z.literal('tool_use'),
	id: z.string(),
	name: z.string(),
	input: z.unknown().optional(),
});
const toolResultBlockSchema = z.object({
	type: z.literal('tool_result'),
	tool_use_id: z.string(),
	content: z.unknown().optional(),
	is_error: z.boolean().optional(),
});

type ToolCall = Extract<TranscriptStep, { kind: 'tool-call' }>;

const createdAgentSchema = z.object({ id: z.string(), projectId: z.string().optional() });
export type CreatedAgent = z.infer<typeof createdAgentSchema>;

export interface ClaudeTurnCapture {
	/** The closing `result` event, or undefined when the stream never finished. */
	session: ClaudeSession | undefined;
	mcpConnectionFailed?: boolean;
	sessionId: string | undefined;
	/** Narration and tool calls in stream order. Thinking blocks are left out. */
	steps: TranscriptStep[];
	/** All assistant text of the turn, joined in order. */
	agentText: string;
	/** Workflow IDs from successful JSON and SDK creation calls, in order. */
	createdWorkflowIds: string[];
	/** Agents returned by successful `create_agent` calls, in order. */
	createdAgents: CreatedAgent[];
	/** Workflow IDs from successful edits, in order. */
	updatedWorkflowIds: string[];
	/** Agent IDs from successful edits, in order. */
	updatedAgentIds: string[];
}

// Keep the original tool call in the transcript. Only unwrap it to identify the edit.
function editOperation({ toolName, args }: ToolCall) {
	if (
		(toolName === 'write_operation' || toolName === 'destructive_operation') &&
		typeof args?.name === 'string' &&
		isRecord(args.input)
	) {
		return { name: args.name, input: args.input };
	}
	return { name: toolName, input: args };
}

function recordArtifact(capture: ClaudeTurnCapture, step: ToolCall) {
	const { name, input } = editOperation(step);
	const params = isRecord(input?.params) ? input.params : undefined;
	const result = isRecord(step.result) ? step.result : undefined;
	if (result?.ok === false || result?.success === false) return;
	// Only legacy calls can confirm an edit with text instead of JSON.
	const legacy =
		name === 'mutate_agent' ||
		(name === 'update_workflow' && typeof input?.workflowId === 'string');
	if (!result && !legacy) return;

	switch (name) {
		case 'create_workflow':
		case 'create_workflow_from_code': {
			const id = name === 'create_workflow' ? result?.id : result?.workflowId;
			if (typeof id === 'string') capture.createdWorkflowIds.push(id);
			break;
		}
		case 'update_workflow':
		case 'update_workflow_from_code':
		case 'update_workflow_tags': {
			// Older calls can skip all edits. A recovery result can omit the count.
			if (result?.appliedOperations === 0) return;
			const id = result?.workflowId ?? params?.workflowId ?? input?.workflowId;
			if (typeof id === 'string') capture.updatedWorkflowIds.push(id);
			break;
		}
		case 'create_agent': {
			// Older servers returned { ok: true, agent } instead of the agent itself.
			const created = createdAgentSchema.safeParse(result?.ok === true ? result.agent : result);
			if (created.success) capture.createdAgents.push(created.data);
			break;
		}
		case 'update_agent': {
			if (isRecord(input?.body) && input.body.config === null) return;
			const id = result?.id ?? params?.agentId;
			if (typeof id === 'string') capture.updatedAgentIds.push(id);
			break;
		}
		case 'mutate_agent':
		case 'create_agent_task':
		case 'update_agent_task':
		case 'delete_agent_task':
		case 'create_agent_skill':
		case 'detach_agent_skill': {
			const id = input?.agentId;
			if (typeof id === 'string') capture.updatedAgentIds.push(id);
			break;
		}
	}
}

function toolResultText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((item) => {
				const block = textBlockSchema.safeParse(item);
				return block.success ? block.data.text : '';
			})
			.filter((text) => text.length > 0)
			.join('\n');
	}
	return content === undefined ? '' : JSON.stringify(content);
}

function parseMaybeJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function parseLine(line: string): unknown {
	try {
		return JSON.parse(line);
	} catch {
		return undefined;
	}
}

/**
 * Parse one turn of `claude` stream-json output. `serverName` is the sanitized
 * MCP server name, used to strip the `mcp__<server>__` tool-name prefix.
 */
export function parseClaudeStream(
	stdout: string,
	serverName: string,
	configuredName: string,
): ClaudeTurnCapture {
	const toolPrefix = `mcp__${serverName}__`;
	const capture: ClaudeTurnCapture = {
		session: undefined,
		sessionId: undefined,
		steps: [],
		agentText: '',
		createdWorkflowIds: [],
		createdAgents: [],
		updatedWorkflowIds: [],
		updatedAgentIds: [],
	};
	const textParts: string[] = [];
	const toolCallsById = new Map<string, ToolCall>();

	for (const line of stdout.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const event = streamEventSchema.safeParse(parseLine(trimmed));
		if (!event.success) continue;
		const { type, session_id: sessionId, message } = event.data;
		if (sessionId) capture.sessionId = sessionId;

		if (type === 'system' && event.data.subtype === 'init') {
			capture.mcpConnectionFailed = event.data.mcp_servers?.some(
				(server) =>
					server.name === configuredName &&
					(server.status === 'failed' || server.status === 'needs-auth'),
			);
			continue;
		}
		if (type === 'result') {
			const session = claudeSessionSchema.safeParse(event.data);
			if (session.success) capture.session = session.data;
			continue;
		}
		if (!message) continue;

		for (const rawBlock of message.content) {
			if (type === 'assistant') {
				const text = textBlockSchema.safeParse(rawBlock);
				if (text.success) {
					if (text.data.text.trim().length === 0) continue;
					textParts.push(text.data.text);
					capture.steps.push({ kind: 'agent-text', text: text.data.text });
					continue;
				}
				const toolUse = toolUseBlockSchema.safeParse(rawBlock);
				if (toolUse.success) {
					const name = toolUse.data.name;
					const step: ToolCall = {
						kind: 'tool-call',
						toolName: name.startsWith(toolPrefix) ? name.slice(toolPrefix.length) : name,
						toolCallId: toolUse.data.id,
						...(isRecord(toolUse.data.input) ? { args: toolUse.data.input } : {}),
					};
					toolCallsById.set(toolUse.data.id, step);
					capture.steps.push(step);
				}
			} else if (type === 'user') {
				const toolResult = toolResultBlockSchema.safeParse(rawBlock);
				if (!toolResult.success) continue;
				const step = toolCallsById.get(toolResult.data.tool_use_id);
				if (!step) continue;
				const text = toolResultText(toolResult.data.content);
				if (toolResult.data.is_error) {
					step.error = text;
					continue;
				}
				step.result = parseMaybeJson(text);
				recordArtifact(capture, step);
			}
		}
	}

	capture.agentText = textParts.join('\n\n');
	return capture;
}
