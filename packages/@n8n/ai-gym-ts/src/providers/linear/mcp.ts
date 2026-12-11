import { randomBytes } from 'node:crypto';

import { type ParsedRequest, bearerToken, isRecord, json } from '../../core/http';
import { notImplemented, type ServiceContext, type ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
// The definitions of the reference Gym, as data. The conformance test checks each of them
// against the golden file, field by field.
import LINEAR_MCP_TOOLS from './mcp-tools.json';
import { unauthorized } from './graphql';
import { findIssue, findTeam, KIND, str } from './world';

/**
 * The Linear MCP server (`https://mcp.linear.app/mcp`). It implements the team, user and comment
 * tools that n8n agents use. A tool that the reference Gym has and this Gym does not gets a 501,
 * so n8n reports a simulator gap.
 */
const DEFAULT_PAGE = 50;
const MAX_PAGE = 250;

/** The server metadata of the reference Gym, which copies the real Linear server. */
const INITIALIZE_RESULT = {
	protocolVersion: '2025-06-18',
	capabilities: { tools: { listChanged: false } },
	serverInfo: {
		name: 'linear',
		title: 'Linear',
		description: 'Find and manage issues, projects, and documents in your Linear workspace.',
		version: '1.0.2',
		websiteUrl: 'https://linear.app',
		icons: [
			{
				src: 'https://static.linear.app/integrations/mcp/icon.svg',
				mimeType: 'image/svg+xml',
				sizes: ['any'],
			},
			{
				src: 'https://static.linear.app/integrations/mcp/icon-256.png',
				mimeType: 'image/png',
				sizes: ['256x256'],
			},
		],
	},
	instructions:
		'When passing string values to tools, send the content directly without escape sequences. For example, use real newlines in markdown content rather than literal backslash-n (\\n) characters.',
};

/** The tools of the reference Gym that this Gym does not have. */
const UNSERVED_TOOLS = new Set([
	'get_issue',
	'list_issues',
	'save_issue',
	'get_attachment',
	'prepare_attachment_upload',
	'prepare_file_upload',
	'create_attachment_from_upload',
	'create_attachment',
	'delete_attachment',
	'list_agent_skills',
	'get_agent_skill',
	'save_comment',
	'delete_comment',
	'list_cycles',
	'list_custom_views',
	'get_document',
	'list_documents',
	'save_document',
	'extract_images',
	'list_issue_statuses',
	'get_issue_status',
	'list_issue_labels',
	'save_issue_label',
	'create_issue_label',
	'retire_issue_label',
	'restore_issue_label',
	'get_project',
	'list_projects',
	'save_project',
	'retire_project_label',
	'restore_project_label',
	'save_project_label',
	'list_project_labels',
	'list_release_pipelines',
	'list_releases',
	'get_release',
	'save_release',
	'list_release_notes',
	'get_release_note',
	'save_release_note',
	'share_issue',
	'unshare_issue',
	'get_milestone',
	'list_milestones',
	'save_milestone',
	'get_notifications',
	'mark_notification',
	'get_triage_responsibility',
	'list_templates',
	'get_template',
	'get_user',
	'get_workspace',
	'search_documentation',
	'save_status_update',
	'get_status_updates',
	'delete_status_update',
]);

/**
 * Arguments of the reference Gym schemas that the reference Gym refuses with "does not support the …
 * argument in this gym yet". This Gym refuses them with the same text. The order is the order
 * in which the reference Gym checks them, so a call with two of them names the same one.
 *
 * Each other argument of the schemas is implemented, answered as the reference Gym answers it in a
 * world without projects, or accepted and ignored as the reference Gym ignores it (see
 * `IGNORED_ARGUMENTS`).
 */
export const UNSUPPORTED_ARGUMENTS: Readonly<Record<string, string[]>> = {
	list_teams: ['ancestorTeam', 'createdAt', 'updatedAt', 'orderBy'],
};

/**
 * Arguments that this Gym accepts and ignores. They change what Linear returns, but the reference Gym
 * does not read them either, so it returns the same issue or list with and without them.
 */
export const IGNORED_ARGUMENTS: Readonly<Record<string, string[]>> = {
	list_comments: ['orderBy', 'statusUpdateType'],
	list_users: ['orderBy'],
};

type ToolOutcome = { text: string; isError: boolean };
type Tool = (context: ServiceContext, args: Record<string, unknown>) => ToolOutcome;

const TOOL_HANDLERS: Record<string, Tool> = {
	list_teams: listTeams,
	get_team: getTeam,
	list_comments: listComments,
	list_users: listUsers,
};

/** A request to `mcp.linear.app`. */
export function handleMcp(context: ServiceContext, request: ParsedRequest): ServiceReply {
	if (request.path !== '/mcp') return notImplemented('Linear', 'does not serve this path');
	if (request.method === 'DELETE') return reply('mcp.session_closed', 204, '');
	if (request.method === 'GET') {
		return reply('mcp.stream', 405, {
			error: 'method_not_allowed',
			message: 'This MCP server does not open an SSE stream',
			status: 405,
			type: 'method_not_allowed',
		});
	}
	if (request.method !== 'POST') return notImplemented('Linear', 'does not serve this method');
	const token = bearerToken(request);
	if (!token || !context.ownsToken('linear', token)) return unauthorized('mcp.request');
	return handleRpc(context, request);
}

function handleRpc(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const rpc = request.fields;
	if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || !isRpcId(rpc.id)) {
		const valid = !request.invalidJson && request.rawBody !== '';
		const error = valid
			? rpcError(null, -32600, 'Invalid Request')
			: rpcError(null, -32700, 'Parse error');
		return reply('mcp.request', 200, error);
	}
	if (!('id' in rpc)) return reply('mcp.request', 202, '');
	const id = rpc.id ?? null;
	const params = isRecord(rpc.params) ? rpc.params : {};
	switch (rpc.method) {
		case 'initialize':
			return reply('mcp.request', 200, rpcResult(id, INITIALIZE_RESULT));
		case 'ping':
			return reply('mcp.request', 200, rpcResult(id, {}));
		case 'tools/list':
			return reply('mcp.request', 200, rpcResult(id, { tools: LINEAR_MCP_TOOLS }));
		case 'tools/call':
			return callTool(context, id, params);
		default:
			return reply('mcp.request', 200, rpcError(id, -32601, 'Method not found'));
	}
}

function callTool(
	context: ServiceContext,
	id: unknown,
	params: Record<string, unknown>,
): ServiceReply {
	const name = params.name;
	if (name === undefined || name === '') {
		return reply('mcp.request', 200, rpcError(id, -32602, 'Missing tool name'));
	}
	if (typeof name !== 'string') {
		return reply('mcp.request', 200, rpcError(id, -32602, 'Bad tool name'));
	}
	const handler = Object.hasOwn(TOOL_HANDLERS, name) ? TOOL_HANDLERS[name] : undefined;
	if (!handler) {
		if (UNSERVED_TOOLS.has(name)) {
			return notImplemented(
				'Linear',
				`does not support the ${name} tool yet. It supports ${Object.keys(TOOL_HANDLERS).join(', ')}`,
			);
		}
		const unknown = { text: `Error: Unknown tool: ${name}`, isError: true };
		return { ...reply('mcp.request', 200, toolResult(id, unknown)), ok: false };
	}
	const args = isRecord(params.arguments) ? params.arguments : {};
	const outcome = handler(context, args);
	return { ...reply(`mcp.tool.${name}`, 200, toolResult(id, outcome)), ok: !outcome.isError };
}

/*
 * The arguments of each tool are read as the reference Gym reads them: a string
 * argument goes into a buffer of a fixed size, so a value that is not a string, or that is longer
 * than the buffer, reads as empty. An integer argument must be a whole number. The checks run in
 * the order of the reference Gym, so a call with two faults gets the same error.
 */

function listTeams(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const refused = unsupportedArgument('list_teams', args) ?? tooLong(args, 'query', 128);
	if (refused) return refused;
	const query = arg(args, 'query', 128).toLowerCase();
	const parentTeam = arg(args, 'parentTeam', 96);
	const includeArchived = args.includeArchived === true;
	return newestFirstPage(
		context,
		args,
		KIND.team,
		'teams',
		(team) =>
			(includeArchived || !str(team.archivedAt)) &&
			(!parentTeam || str(team.parentId) === parentTeam) &&
			(!query || `${str(team.name)} ${str(team.key)}`.toLowerCase().includes(query)),
		renderTeam,
	);
}

function getTeam(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const team = findTeam(context, arg(args, 'query', 96));
	if (!team) return notFound('Team');
	return done(renderTeam(team));
}

/** A string argument as the reference Gym reads it into a buffer of `max` bytes. */
function arg(args: Record<string, unknown>, key: string, max: number): string {
	const value = args[key];
	if (typeof value !== 'string') return '';
	return Buffer.byteLength(value) > max ? '' : value;
}

function intArg(args: Record<string, unknown>, key: string): number | undefined {
	const value = args[key];
	return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function tooLong(args: Record<string, unknown>, key: string, max: number): ToolOutcome | undefined {
	const value = args[key];
	if (typeof value !== 'string' || Buffer.byteLength(value) <= max) return undefined;
	return failText(`Error: ${key} is too long (${max} bytes at most). Nothing was changed.`);
}

function renderTeam(team: StoredRecord) {
	return {
		id: team.id,
		key: team.key,
		parentId: null,
		displayName: team.name,
		icon: null,
		name: team.name,
		visibility: team.private === true ? 'private' : 'public',
		createdAt: team.createdAt,
		updatedAt: team.updatedAt ?? team.createdAt,
	};
}

function pageLimit(args: Record<string, unknown>): number {
	const wanted = intArg(args, 'limit');
	return wanted === undefined || wanted <= 0 ? DEFAULT_PAGE : Math.min(wanted, MAX_PAGE);
}

const COMMENT_PARENT_REQUIRED =
	'Error: one of issueId, projectId, initiativeId, documentId, milestoneId or statusUpdateId is required';
const COMMENT_PARENT_UNAVAILABLE =
	'Error: comments on initiatives, documents, milestones and status updates are not available in this gym yet';

function listComments(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	let issueId: unknown;
	// The reference Gym also reads `parentId`, which the schema does not list: the comments of the
	// issue of that comment.
	const replyTo = arg(args, 'parentId', 96);
	if (replyTo && !('issueId' in args) && !('projectId' in args)) {
		const parent = context.store.get(KIND.comment, replyTo);
		if (!parent) return notFound('Comment');
		if (!context.store.get(KIND.issue, str(parent.issueId))) return notFound('Issue');
		issueId = parent.issueId;
	} else {
		for (const key of ['initiativeId', 'documentId', 'milestoneId', 'statusUpdateId']) {
			if (arg(args, key, 96)) return failText(COMMENT_PARENT_UNAVAILABLE);
		}
		if (arg(args, 'issueId', 96)) {
			issueId = findIssue(context, arg(args, 'issueId', 96))?.id;
			if (!issueId) return notFound('Issue');
		} else if (!arg(args, 'projectId', 96)) {
			return failText(COMMENT_PARENT_REQUIRED);
		} else {
			// This Gym has no projects.
			return notFound('Project');
		}
	}
	return newestFirstPage(
		context,
		args,
		KIND.comment,
		'comments',
		(comment) => !str(comment.archivedAt) && comment.issueId === issueId,
		(comment) => renderComment(context, comment),
	);
}

function listUsers(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const query = arg(args, 'query', 128).toLowerCase();
	const team = arg(args, 'team', 96);
	if (team && !findTeam(context, team)) return notFound('Team');
	// The teams of this Gym have no member list, so each user is a member of each team.
	return newestFirstPage(
		context,
		args,
		KIND.user,
		'users',
		(user) =>
			!query ||
			`${str(user.name)} ${str(user.email)} ${str(user.displayName)}`.toLowerCase().includes(query),
		(user) => ({
			id: user.id,
			name: str(user.name),
			email: str(user.email),
			displayName: str(user.displayName),
			isAdmin: user.admin === true,
			isGuest: user.guest === true,
			isActive: user.active !== false,
			createdAt: str(user.createdAt) || null,
			updatedAt: str(user.updatedAt) || str(user.createdAt) || null,
			status: 'Offline',
		}),
	);
}

function renderComment(context: ServiceContext, comment: StoredRecord) {
	const author = context.store.get(KIND.user, str(comment.userId));
	return {
		id: comment.id,
		body: str(comment.body),
		attachments: [],
		createdAt: str(comment.createdAt) || null,
		updatedAt: str(comment.updatedAt) || null,
		parentId: str(comment.parentId) || null,
		resolvedAt: str(comment.resolvedAt) || null,
		quotedText: str(comment.quotedText) || null,
		author: author && str(author.name) ? { id: author.id, name: str(author.name) } : null,
		onBehalfOf: null,
	};
}

/**
 * A page of the records of a kind, newest first, as the reference Gym lists them. The cursor is the ID
 * of the last record of the previous page. A cursor that names no record starts from the top.
 */
function newestFirstPage(
	context: ServiceContext,
	args: Record<string, unknown>,
	kind: string,
	key: string,
	keep: (record: StoredRecord) => boolean,
	render: (record: StoredRecord) => unknown,
): ToolOutcome {
	const limit = pageLimit(args);
	const cursor = str(args.cursor);
	let skipping = cursor !== '' && context.store.get(kind, cursor) !== undefined;
	const rows: StoredRecord[] = [];
	let hasNextPage = false;
	const records = context.store.list(kind);
	for (let at = records.length - 1; at >= 0; at--) {
		const record = records[at];
		if (skipping) {
			if (record.id === cursor) skipping = false;
			continue;
		}
		if (!keep(record)) continue;
		if (rows.length >= limit) {
			hasNextPage = true;
			break;
		}
		rows.push(record);
	}
	const result: Record<string, unknown> = { [key]: rows.map(render), hasNextPage };
	if (hasNextPage && rows.length > 0) result.cursor = rows[rows.length - 1].id;
	return done(result);
}

function unsupportedArgument(tool: string, args: Record<string, unknown>): ToolOutcome | undefined {
	const key = UNSUPPORTED_ARGUMENTS[tool]?.find((candidate) => candidate in args);
	if (!key) return undefined;
	return failText(`Error: ${tool} does not support the ${key} argument in this gym yet.`);
}

function notFound(type: string): ToolOutcome {
	return {
		text: JSON.stringify({
			error: 'invalid_request',
			message: `Could not find referenced ${type}.`,
			status: 400,
			requestId: randomBytes(8).toString('hex'),
		}),
		isError: true,
	};
}

function done(result: unknown): ToolOutcome {
	return { text: JSON.stringify(result), isError: false };
}

function failText(text: string): ToolOutcome {
	return { text, isError: true };
}

function toolResult(id: unknown, outcome: ToolOutcome) {
	return {
		jsonrpc: '2.0',
		id,
		result: {
			content: [{ type: 'text', text: outcome.text }],
			...(outcome.isError ? { isError: true } : {}),
		},
	};
}

function rpcResult(id: unknown, result: unknown) {
	return { jsonrpc: '2.0', id, result };
}

function rpcError(id: unknown, code: number, message: string) {
	return { jsonrpc: '2.0', id, error: { code, message } };
}

function reply(eventType: string, status: number, body: unknown): ServiceReply {
	return { response: json(status, body), eventType, ok: status < 400 };
}

function isRpcId(id: unknown): boolean {
	return id === undefined || id === null || typeof id === 'string' || typeof id === 'number';
}
