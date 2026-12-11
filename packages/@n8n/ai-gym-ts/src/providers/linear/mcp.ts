import { randomBytes } from 'node:crypto';

import { type ParsedRequest, bearerToken, isRecord, json } from '../../core/http';
import { notImplemented, type ServiceContext, type ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
// The definitions of the reference Gym, as data. The conformance test checks each of them
// against the golden file, field by field.
import LINEAR_MCP_TOOLS from './mcp-tools.json';
import {
	findIssue,
	findLabelId,
	findTeam,
	findUser,
	indexIssue,
	issueIndex,
	KIND,
	newIssue,
	put,
	str,
	viewer,
} from './world';

/**
 * The Linear MCP server (`https://mcp.linear.app/mcp`). It implements the issue, team, user and
 * comment tools that n8n agents use. A tool that the reference Gym has and this Gym does not gets a
 * 501, so n8n reports a simulator gap.
 */
const PRIORITY_NAMES = ['No priority', 'Urgent', 'High', 'Medium', 'Low'];
const ROW_DESCRIPTION_LIMIT = 449;
const TRUNCATED_NOTE = '… (truncated, use `get_issue` for full description)';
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
	list_issues: [
		'createdAt',
		'updatedAt',
		'triagedAt',
		'cycle',
		'parentId',
		'customView',
		'delegate',
		'release',
		'orderBy',
	],
	save_issue: [
		'addReleases',
		'blockedBy',
		'blocks',
		'cycle',
		'delegate',
		'duplicateOf',
		'estimate',
		'links',
		'milestone',
		'parentId',
		'patch',
		'relatedTo',
		'removeBlocks',
		'removeBlockedBy',
		'removeRelatedTo',
		'removeReleases',
		'setReleases',
		'slaBreachesAt',
		'slaType',
		'template',
	],
};

/**
 * Arguments that this Gym accepts and ignores. They change what Linear returns, but the reference Gym
 * does not read them either, so it returns the same issue or list with and without them.
 */
export const IGNORED_ARGUMENTS: Readonly<Record<string, string[]>> = {
	get_issue: ['fields', 'includeRelations', 'includeCustomerNeeds', 'includeReleases'],
	list_issues: ['fields', 'includeSubTeams'],
	list_comments: ['orderBy', 'statusUpdateType'],
	list_users: ['orderBy'],
};

type ToolOutcome = { text: string; isError: boolean };
type Tool = (context: ServiceContext, args: Record<string, unknown>) => ToolOutcome;

const TOOL_HANDLERS: Record<string, Tool> = {
	list_teams: listTeams,
	get_team: getTeam,
	list_issues: listIssues,
	get_issue: getIssue,
	save_issue: saveIssue,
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
	if (!token || !context.ownsToken('linear', token)) return unauthorized();
	return handleRpc(context, request);
}

function handleRpc(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const rpc = request.fields;
	if (!rpc || typeof rpc.method !== 'string' || !isRpcId(rpc.id)) {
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
	const handler = TOOL_HANDLERS[name];
	if (!handler) {
		if (UNSERVED_TOOLS.has(name)) {
			return notImplemented(
				'Linear',
				`does not support the ${name} tool yet. It supports ${Object.keys(TOOL_HANDLERS).join(', ')}`,
			);
		}
		const unknown = { text: `Error: Unknown tool: ${name}`, isError: true };
		return reply('mcp.request', 200, toolResult(id, unknown));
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

function listIssues(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const refused =
		unsupportedArgument('list_issues', args) ??
		tooLong(args, 'query', 128) ??
		tooLong(args, 'state', 96) ??
		tooLong(args, 'label', 96);
	if (refused) return refused;
	let teamId: unknown;
	if (arg(args, 'team', 128)) {
		teamId = findTeam(context, arg(args, 'team', 128))?.id;
		if (!teamId) return notFound('Team');
	}
	let assigneeId: unknown;
	if (arg(args, 'assignee', 128)) {
		assigneeId = findUser(context, arg(args, 'assignee', 128))?.id;
		if (!assigneeId) return notFound('User');
	}
	let creatorId: unknown;
	if (arg(args, 'creator', 128)) {
		creatorId = findUser(context, arg(args, 'creator', 128))?.id;
		if (!creatorId) return notFound('User');
	}
	// This Gym has no projects.
	if (arg(args, 'project', 128)) return notFound('Project');
	const state = arg(args, 'state', 96).toLowerCase();
	const label = arg(args, 'label', 96);
	const query = arg(args, 'query', 128).toLowerCase();
	const priority = intArg(args, 'priority');
	const includeArchived = args.includeArchived === true;
	const unassigned = args.assignee === null;
	const matches = (issue: StoredRecord) => {
		if (!includeArchived && str(issue.archivedAt)) return false;
		if (teamId && issue.teamId !== teamId) return false;
		if (assigneeId && issue.assigneeId !== assigneeId) return false;
		if (unassigned && str(issue.assigneeId)) return false;
		if (creatorId && issue.creatorId !== creatorId) return false;
		if (priority !== undefined && issue.priority !== priority) return false;
		if (state) {
			const record = context.store.get(KIND.state, str(issue.stateId));
			const matchesState =
				str(issue.stateId).toLowerCase() === state ||
				str(record?.name).toLowerCase() === state ||
				str(record?.type).toLowerCase() === state;
			if (!matchesState) return false;
		}
		if (label && !issueLabelIds(issue).some((id) => labelMatches(context, id, label))) {
			return false;
		}
		if (query) {
			return (
				str(issue.identifier).toLowerCase() === query ||
				str(issue.title).toLowerCase().includes(query) ||
				str(issue.description).toLowerCase().includes(query)
			);
		}
		return true;
	};
	// Newest issue first, as the reference Gym lists them. The read stops at the end of the page, so
	// an unfiltered page costs the same for 10 issues and for 10,000.
	const index = issueIndex(context);
	const limit = pageLimit(args);
	let from = index.order.length - 1;
	// A cursor is an issue that still exists. The page starts after it, as in the reference Gym, even
	// when the filter leaves it out. Any other cursor starts from the top.
	const cursor = str(args.cursor);
	const position = cursor ? index.position.get(cursor) : undefined;
	if (position !== undefined && context.store.get(KIND.issue, cursor)) from = position - 1;
	const rows: StoredRecord[] = [];
	let hasNextPage = false;
	for (let at = from; at >= 0; at--) {
		const issue = context.store.get(KIND.issue, index.order[at]);
		if (!issue || !matches(issue)) continue;
		if (rows.length === limit) {
			hasNextPage = true;
			break;
		}
		rows.push(issue);
	}
	const result: Record<string, unknown> = {
		issues: rows.map((issue) => renderIssue(context, issue, 'row')),
		hasNextPage,
	};
	if (hasNextPage && rows.length > 0) result.cursor = rows[rows.length - 1].id;
	return done(result);
}

function labelMatches(context: ServiceContext, id: string, ref: string): boolean {
	return (
		id === ref || str(context.store.get(KIND.label, id)?.name).toLowerCase() === ref.toLowerCase()
	);
}

function getIssue(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const issue = findIssue(context, arg(args, 'id', 96));
	if (!issue) return notFound('Issue');
	return done(renderIssue(context, issue, 'full'));
}

/** The IDs of the labels of an issue hold at most this many bytes, with commas: 13 labels. */
const MAX_LABEL_BYTES = 512;

function saveIssue(context: ServiceContext, args: Record<string, unknown>): ToolOutcome {
	const ref = arg(args, 'id', 96);
	const existing = ref ? findIssue(context, ref) : undefined;
	if (ref && !existing) return notFound('Issue');
	const teamRef = arg(args, 'team', 96);
	if (!existing && !teamRef) return failText('Error: team is required when creating an issue');
	const team = teamRef
		? findTeam(context, teamRef)
		: context.store.get(KIND.team, str(existing?.teamId));
	if (!team) return notFound('Team');
	const unsupported = unsupportedArgument('save_issue', args);
	if (unsupported) return unsupported;
	if (!existing && !('title' in args)) {
		return failText('Error: title is required when creating an issue');
	}
	if (existing && teamRef && existing.teamId !== team.id && !('state' in args)) {
		return failText(
			'Error: give a state of the new team when you move an issue to another team. Nothing was changed.',
		);
	}
	const { maxLinearTitleBytes, maxLinearDescriptionBytes } = context.limits;
	if (Buffer.byteLength(str(args.title)) > maxLinearTitleBytes) {
		return failText(
			`Error: title is too long (${maxLinearTitleBytes} bytes at most). Nothing was changed.`,
		);
	}
	if (Buffer.byteLength(str(args.description)) > maxLinearDescriptionBytes) {
		return failText(
			`Error: description is too long (${maxLinearDescriptionBytes} bytes at most). Nothing was changed.`,
		);
	}
	const edits: StoredRecord = {};
	for (const key of ['title', 'description', 'dueDate'])
		if (key in args) edits[key] = str(args[key]);
	const priority = intArg(args, 'priority');
	if (priority !== undefined) edits.priority = priority;
	if (teamRef) edits.teamId = team.id;
	const stateRef = arg(args, 'state', 96);
	if (stateRef) {
		const wanted = stateRef.toLowerCase();
		const state = context.store
			.list(KIND.state)
			.find(
				(candidate) =>
					candidate.teamId === team.id &&
					(candidate.id === stateRef ||
						str(candidate.name).toLowerCase() === wanted ||
						str(candidate.type).toLowerCase() === wanted),
			);
		if (!state) return notFound('WorkflowState');
		edits.stateId = state.id;
	}
	if (args.assignee === null) edits.assigneeId = '';
	if (arg(args, 'assignee', 96)) {
		const assignee = findUser(context, arg(args, 'assignee', 96));
		if (!assignee) return notFound('User');
		edits.assigneeId = assignee.id;
	}
	if (args.project === null) edits.projectId = '';
	// This Gym has no projects, so a reference to one is not found.
	if (arg(args, 'project', 128)) return notFound('Project');
	const labels = labelEdits(context, args, team.id, existing);
	if (typeof labels === 'object') return labels;
	if (labels !== undefined) edits.labelIds = labels;
	const now = new Date(context.now()).toISOString();
	const issue: StoredRecord = {
		...(existing ?? newIssue(context, team, viewer(context)?.id ?? '', now)),
		...edits,
		updatedAt: now,
	};
	put(context, KIND.issue, String(issue.id), issue);
	if (!existing) indexIssue(context, issue);
	context.recordChange(existing ? 'issue.updated' : 'issue.created', {
		type: 'issue',
		id: String(issue.id),
	});
	return done(renderIssue(context, issue, 'saved'));
}

/**
 * The new label IDs of an issue, as a comma list. `labels` replaces the labels, `addLabels`
 * and `removeLabels` change the current ones. `undefined` when the call changes no label.
 */
function labelEdits(
	context: ServiceContext,
	args: Record<string, unknown>,
	teamId: unknown,
	existing: StoredRecord | undefined,
): string | ToolOutcome | undefined {
	const replacing = 'labels' in args;
	if (!replacing && !('addLabels' in args) && !('removeLabels' in args)) return undefined;
	const ids = replacing ? [] : issueLabelIds(existing ?? {});
	for (const key of ['labels', 'addLabels']) {
		for (const ref of stringItems(args[key])) {
			const id = findLabelId(context, teamId, ref, true);
			if (!id) return notFound('IssueLabel');
			if (ids.includes(id)) continue;
			if (ids.join(',').length + id.length + 1 > MAX_LABEL_BYTES) {
				return failText(
					'Error: an issue holds 13 labels at most in this gym. Nothing was changed.',
				);
			}
			ids.push(id);
		}
	}
	const drop: string[] = [];
	for (const ref of stringItems(args.removeLabels)) {
		const id = findLabelId(context, teamId, ref, false);
		if (!id) return notFound('IssueLabel');
		drop.push(id);
	}
	return ids.filter((id) => !drop.includes(id)).join(',');
}

/** The strings of an array argument. The reference Gym skips an item that is not a string. */
function stringItems(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(item): item is string => typeof item === 'string' && Buffer.byteLength(item) <= 96,
	);
}

function issueLabelIds(issue: StoredRecord): string[] {
	return str(issue.labelIds)
		.split(',')
		.filter((id) => id !== '');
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

type IssueMode = 'row' | 'saved' | 'full';

function renderIssue(context: ServiceContext, issue: StoredRecord, mode: IssueMode) {
	const { store } = context;
	const title = str(issue.title);
	const description = str(issue.description);
	const priority = typeof issue.priority === 'number' ? issue.priority : 0;
	const creator = store.get(KIND.user, str(issue.creatorId));
	const assignee = store.get(KIND.user, str(issue.assigneeId));
	const team = store.get(KIND.team, str(issue.teamId));
	const state = store.get(KIND.state, str(issue.stateId));
	const identifier = str(issue.identifier);
	const urlKey = str(store.get(KIND.meta, 'org')?.urlKey);
	const localPart = str(creator?.email).split('@')[0];
	const out: Record<string, unknown> = {
		id: identifier,
		uuid: issue.id,
		title,
		description: mode === 'row' ? rowDescription(description) : description || null,
		priority: { value: priority, name: PRIORITY_NAMES[priority] ?? PRIORITY_NAMES[0] },
		url: `https://linear.app/${urlKey}/issue/${identifier}/${slug(title, 60)}`,
		gitBranchName: `${slug(localPart, 30) || 'user'}/${identifier.toLowerCase()}-${slug(title, 40)}`,
		createdAt: issue.createdAt || null,
		updatedAt: issue.updatedAt || null,
		archivedAt: issue.archivedAt || null,
		completedAt: null,
		startedAt: null,
		canceledAt: null,
		dueDate: issue.dueDate || null,
		slaStartedAt: null,
		slaMediumRiskAt: null,
		slaHighRiskAt: null,
		slaBreachesAt: null,
		status: state?.name ?? null,
		statusType: state?.type ?? null,
		labels: issueLabelIds(issue).flatMap((id) => {
			const name = str(store.get(KIND.label, id)?.name);
			return name ? [name] : [];
		}),
	};
	if (mode !== 'row') {
		// Attachments come only from the GraphQL API, so most tenants have none to scan.
		const attachments = store.count(KIND.attachment) > 0 ? store.list(KIND.attachment) : [];
		out.attachments = attachments
			.filter((attachment) => attachment.issueId === issue.id && !str(attachment.archivedAt))
			.map((attachment) => ({
				id: attachment.id,
				title: str(attachment.title) || null,
				subtitle: str(attachment.subtitle) || null,
				url: str(attachment.url) || null,
			}));
		// This Gym has no documents.
		out.documents = [];
	}
	if (mode === 'full') out.stateHistory = [];
	if (creator) Object.assign(out, { createdBy: creator.name, createdById: creator.id });
	if (assignee) Object.assign(out, { assignee: assignee.name, assigneeId: assignee.id });
	if (team) Object.assign(out, { team: team.name, teamId: team.id });
	return out;
}

/** A description of more than 450 UTF-8 bytes, cut at a character, as the reference Gym cuts it. */
function rowDescription(description: string): string | null {
	const bytes = Buffer.from(description);
	if (bytes.length <= ROW_DESCRIPTION_LIMIT + 1) return description || null;
	let cut = ROW_DESCRIPTION_LIMIT;
	while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--;
	return `${bytes.subarray(0, cut).toString('utf8').replace(/ +$/, '')}${TRUNCATED_NOTE}`;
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

/** The reply of Linear to a missing or unknown token, on the MCP server and on GraphQL. */
export function unauthorized(): ServiceReply {
	const response = reply('mcp.request', 401, {
		errors: [
			{
				message: 'Authentication required, not authenticated',
				extensions: {
					type: 'authentication error',
					code: 'AUTHENTICATION_ERROR',
					statusCode: 401,
					userError: true,
					userPresentableMessage: 'You need to authenticate to access this operation.',
					meta: {},
					http: { status: 401 },
				},
			},
		],
	});
	response.response.headers['content-type'] = 'application/json; charset=utf-8';
	return response;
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

/**
 * Lower case ASCII letters and digits, with a dash for each run of other bytes, as the reference Gym
 * builds URLs. The slug stops after `max` characters, and a dash before the
 * last letter can take it one past `max`, as there.
 */
function slug(text: string, max: number): string {
	let out = '';
	let dash = false;
	for (const byte of Buffer.from(text)) {
		if (out.length >= max) break;
		const lower = byte >= 65 && byte <= 90 ? byte + 32 : byte;
		if (!((lower >= 48 && lower <= 57) || (lower >= 97 && lower <= 122))) {
			dash = true;
			continue;
		}
		if (dash && out.length > 0) out += '-';
		out += String.fromCharCode(lower);
		dash = false;
	}
	return out;
}
