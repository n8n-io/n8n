import { z } from 'zod';

type Tool = import('@modelcontextprotocol/server').ListToolsResult['tools'][number];

export const AGENT_SESSION_TOOL_NAMES = {
	sendMessage: 'send_message',
	listSessions: 'list_sessions',
	getSession: 'get_session',
	searchSessions: 'search_sessions',
	stopSession: 'stop_session',
} as const;

export const INSTRUCTIONS_MAX_LENGTH = 2_000;

const sessionIdProperty = {
	type: 'string',
	description: 'The sessionId from the result of a specialist tool.',
} as const;

export const AGENT_SESSION_TOOLS: Tool[] = [
	{
		name: AGENT_SESSION_TOOL_NAMES.sendMessage,
		description:
			'Send a follow-up message to an n8n agent session. When the session is idle, this starts its next turn and the answer arrives like the first one. When the session is still working, the agent reads the message at its next step.',
		inputSchema: {
			type: 'object',
			properties: {
				sessionId: sessionIdProperty,
				message: { type: 'string', description: 'The message to the agent.' },
			},
			required: ['sessionId', 'message'],
		},
	},
	{
		name: AGENT_SESSION_TOOL_NAMES.listSessions,
		description:
			'List your sessions with the specialist agents of this server, newest first, with their status.',
		inputSchema: {
			type: 'object',
			properties: {
				agent: {
					type: 'string',
					description: 'Optional. The tool name of a specialist, to list only its sessions.',
				},
				status: {
					type: 'string',
					enum: ['running', 'awaiting_approval', 'success', 'error', 'cancelled'],
					description: 'Optional. Only sessions whose last turn has this status.',
				},
				cursor: { type: 'string', description: 'The nextCursor of the previous page.' },
			},
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
	{
		name: AGENT_SESSION_TOOL_NAMES.getSession,
		description:
			'Read the status and the transcript of a session: the messages, and the tool calls of the agent with their inputs and outputs. Long sessions come in pages.',
		inputSchema: {
			type: 'object',
			properties: {
				sessionId: sessionIdProperty,
				cursor: { type: 'string', description: 'The nextCursor of the previous page.' },
				maxToolValueLength: {
					type: 'number',
					description:
						'Optional. Cut each tool input and output to this many characters. Default 2000.',
				},
			},
			required: ['sessionId'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
	{
		name: AGENT_SESSION_TOOL_NAMES.searchSessions,
		description:
			'Search the messages of your sessions with the specialist agents of this server. Returns the matching sessions with a snippet.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'The text to find.' },
				agent: {
					type: 'string',
					description: 'Optional. The tool name of a specialist, to search only its sessions.',
				},
			},
			required: ['query'],
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
	},
	{
		name: AGENT_SESSION_TOOL_NAMES.stopSession,
		description:
			'Stop a session that is working or waits for an approval. The agent stops at once.',
		inputSchema: {
			type: 'object',
			properties: { sessionId: sessionIdProperty },
			required: ['sessionId'],
		},
		annotations: { destructiveHint: false, openWorldHint: false },
	},
];

const sessionIdArgument = z
	.string()
	.min(1)
	.transform((id) => id.split('~')[0]);

export const sendMessageArguments = z.object({
	sessionId: sessionIdArgument,
	message: z.string().trim().min(1),
});
export const sessionArguments = z.object({ sessionId: sessionIdArgument });
export const listSessionsArguments = z.object({
	agent: z.string().optional(),
	status: z.enum(['running', 'awaiting_approval', 'success', 'error', 'cancelled']).optional(),
	cursor: z.string().optional(),
});
export const getSessionArguments = z.object({
	sessionId: sessionIdArgument,
	cursor: z.string().optional(),
	maxToolValueLength: z.number().int().min(100).max(20_000).optional(),
});
export const searchSessionsArguments = z.object({
	query: z.string().trim().min(2),
	agent: z.string().optional(),
});

export function agentToolDescription(description: string | null, agentName: string): string {
	const base = description?.trim() || `Ask the n8n agent "${agentName}".`;
	return `${base}\n\nThis starts a session with the n8n specialist agent "${agentName}". It runs in the background and its answer arrives when the task completes. The result has a sessionId: use send_message to follow up, get_session to read the transcript, and stop_session to stop it.`;
}

export interface RosterEntry {
	toolName: string;
	agentName: string;
	description: string | null;
}

const PATTERN_LINES = [
	'How to work with these specialists:',
	'- When a task matches a specialist, delegate it to that tool, even if the user does not name it. Give it the full context in the message.',
	'- Run independent tasks in parallel. Each call runs in the background, and its answer arrives when its task completes.',
	'- Follow up with send_message and the sessionId. Use get_session, list_sessions, and search_sessions to check earlier work.',
];

function firstSentence(text: string): string {
	const match = /^(.+?[.!?])(\s|$)/s.exec(text.trim());
	return (match ? match[1] : text).replace(/\s+/g, ' ').trim();
}

function shorten(text: string, maxLength: number): string {
	return text.length <= maxLength ? text : `${text.slice(0, Math.max(0, maxLength - 3)).trim()}...`;
}

/**
 * The server instructions: the description of the builder, then one line for each
 * specialist and how to use them. Clients cut long instructions, so lines get shorter
 * before specialists are left out.
 */
export function agentRosterInstructions(
	description: string | null,
	entries: RosterEntry[],
): string | undefined {
	const head = description?.trim() ?? '';
	if (entries.length === 0) return head || undefined;
	const build = (lineLength: number, count: number) => {
		const lines = entries.slice(0, count).map((entry) => {
			const summary = entry.description ? firstSentence(entry.description) : '';
			const line = `- ${entry.toolName}: ${entry.agentName}${summary ? `. ${summary}` : ''}`;
			return shorten(line, lineLength);
		});
		const more = entries.length > count ? [`- ...and ${entries.length - count} more tools.`] : [];
		return [
			...(head ? [head, ''] : []),
			'Specialist agents on this n8n server (one tool each):',
			...lines,
			...more,
			'',
			...PATTERN_LINES,
		].join('\n');
	};
	for (const lineLength of [240, 160, 100, 60]) {
		const text = build(lineLength, entries.length);
		if (text.length <= INSTRUCTIONS_MAX_LENGTH) return text;
	}
	for (let count = entries.length - 1; count >= 1; count--) {
		const text = build(60, count);
		if (text.length <= INSTRUCTIONS_MAX_LENGTH) return text;
	}
	return shorten(build(60, 1), INSTRUCTIONS_MAX_LENGTH);
}
