import { isRecord, json, type ParsedRequest } from '../../core/http';
import { notImplemented, type ServiceContext, type ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import {
	defaultState,
	eachIssueNewestFirst,
	findIssue,
	indexIssue,
	KIND,
	newIssue,
	put,
	str,
	unindexIssue,
	uuid,
	viewer,
} from './world';

/**
 * The GraphQL API of Linear (`https://api.linear.app/graphql`), for the operations of the n8n
 * Linear node and a few more. As in the reference Gym, this is not a GraphQL engine: a document has one
 * root field, its arguments are read by name, and the selection only chooses the top-level
 * fields of the reply. Nested objects are always whole.
 */
const CONTENT_TYPE = 'application/json; charset=utf-8';
const MAX_QUERY_BYTES = 2048;
const MAX_PAGE = 50;

/** Root fields that the reference Gym serves and this Gym does not. They get a 501. */
const UNSERVED_FIELDS = new Set([
	'project',
	'projects',
	'webhook',
	'webhooks',
	'cycles',
	'webhookCreate',
	'webhookUpdate',
	'webhookDelete',
	'issueLabelCreate',
	'projectCreate',
	'fileUpload',
	'commentUpdate',
	'commentDelete',
]);

export function handleGraphql(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const body = request.fields;
	if (request.rawBody === '' || request.invalidJson || !body) {
		return gqlError(
			400,
			'BAD_REQUEST',
			'invalid input',
			'The request body is not valid JSON',
			false,
		);
	}
	const query = body.query;
	if (typeof query !== 'string' || query.trim() === '') {
		return gqlError(
			400,
			'INVALID_INPUT',
			'invalid input',
			'GraphQL operations must contain a non-empty `query`.',
		);
	}
	if (Buffer.byteLength(query) > MAX_QUERY_BYTES) {
		return gqlError(
			400,
			'GRAPHQL_PARSE_FAILED',
			'graphql error',
			'Query too long or invalid escape',
		);
	}
	const vars = isRecord(body.variables) ? body.variables : {};
	const doc = parseDocument(query, vars);
	if (!doc) {
		return gqlError(
			400,
			'GRAPHQL_PARSE_FAILED',
			'graphql error',
			'Failed to parse GraphQL document',
		);
	}
	if (UNSERVED_FIELDS.has(doc.field)) {
		return notImplemented(
			'Linear',
			`does not support the GraphQL field ${doc.field} yet. It supports the issues, teams, users and comments of the Linear node`,
		);
	}
	const reply = doc.op === 'query' ? runQuery(context, doc) : runMutation(context, doc);
	if (reply) return reply;
	return gqlError(
		400,
		'GRAPHQL_VALIDATION_FAILED',
		'graphql error',
		`Cannot query field on type ${doc.op === 'query' ? 'Query' : 'Mutation'}`,
	);
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

type Render = (context: ServiceContext, record: StoredRecord, selection: string) => unknown;

const LISTS: Record<string, { kind: string; render: Render }> = {
	users: { kind: KIND.user, render: (_c, r, s) => userOf(r, s) },
	teams: { kind: KIND.team, render: (_c, r, s) => teamOf(r, s) },
	workflowStates: { kind: KIND.state, render: (c, r) => stateOf(c, r) },
	issueLabels: { kind: KIND.label, render: (_c, r) => labelOf(r) },
	comments: { kind: KIND.comment, render: (c, r) => commentOf(c, r) },
	attachments: { kind: KIND.attachment, render: (_c, r) => attachmentOf(r) },
};

const GETS: Record<string, { kind: string; render: Render }> = {
	user: LISTS.users,
	team: LISTS.teams,
	workflowState: LISTS.workflowStates,
	issueLabel: LISTS.issueLabels,
	comment: LISTS.comments,
	attachment: LISTS.attachments,
};

function runQuery(context: ServiceContext, doc: Doc): ServiceReply | undefined {
	switch (doc.field) {
		case 'viewer': {
			const user = viewer(context);
			if (!user) return entityNotFound('Entity not found: User');
			return data(doc, userOf(user, doc.selection));
		}
		case 'organization': {
			const org = context.store.get(KIND.meta, 'org');
			if (!org) return entityNotFound('Entity not found: Organization');
			return data(doc, {
				id: org.id,
				name: org.name,
				urlKey: org.urlKey,
				createdAt: org.createdAt,
			});
		}
		case 'issue': {
			const id = argStr(doc, 'id', 64);
			if (id === undefined) return gqlError(400, 'BAD_USER_INPUT', 'invalid input', 'Missing id');
			const issue = findIssue(context, id);
			if (!issue) return entityNotFound('Entity not found: Issue');
			return data(doc, issueOf(context, issue, doc.selection));
		}
		case 'issues':
			return listIssues(context, doc);
		case 'customers':
		case 'initiatives':
			return data(doc, { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } });
	}
	const get = GETS[doc.field];
	if (get) {
		const id = argStr(doc, 'id', 64);
		if (id === undefined) return gqlError(400, 'BAD_USER_INPUT', 'invalid input', 'Missing id');
		const record = context.store.get(get.kind, id);
		if (!record) return entityNotFound('Entity not found');
		return data(doc, get.render(context, record, doc.selection));
	}
	const list = LISTS[doc.field];
	if (!list) return undefined;
	const teamId = filterNestedEq(doc, 'team', 'id', 64);
	const includeArchived = argBool(doc, 'includeArchived') ?? false;
	const records = context.store.list(list.kind);
	return listPage(context, doc, list.render, (visit) => {
		// Newest first, as the reference Gym lists the records of a kind.
		for (let at = records.length - 1; at >= 0; at--) {
			const record = records[at];
			if (!includeArchived && str(record.archivedAt)) continue;
			if (teamId !== undefined && record.teamId !== teamId) continue;
			if (!visit(record)) return;
		}
	});
}

function listIssues(context: ServiceContext, doc: Doc): ServiceReply {
	const where = issueFilter(context, doc);
	return listPage(context, doc, issueOf, (visit) =>
		eachIssueNewestFirst(context, (issue) => !where(issue) || visit(issue)),
	);
}

/** The filters of the reference Gym for `issues`. A filter that does not resolve matches no issue. */
function issueFilter(context: ServiceContext, doc: Doc): (issue: StoredRecord) => boolean {
	let never = filterHasField(doc, 'needs');
	const eqOf = (outer: string, inner: string, max: number) => {
		const value = filterNestedEq(doc, outer, inner, max);
		if (value === undefined && filterNestedHas(doc, outer, inner)) never = true;
		return value;
	};
	const teamId = filterNestedEq(doc, 'team', 'id', 64);
	const teamName = filterNestedEq(doc, 'team', 'name', 128);
	const teamKey = filterNestedEq(doc, 'team', 'key', 64);
	const stateType = filterNestedEq(doc, 'state', 'type', 64);
	const titlePrefix =
		filterFieldOp(doc, 'title', '', 'startsWithIgnoreCase', 128) ??
		filterFieldOp(doc, 'title', '', 'startsWith', 128);
	const completedFrom =
		filterFieldOp(doc, 'completedAt', '', 'gte', 64) ??
		filterFieldOp(doc, 'completedAt', '', 'gt', 64);
	const label = eqOf('labels', 'name', 96);
	const labelId = eqOf('labels', 'id', 64);
	const creatorEmail = eqOf('creator', 'email', 128);
	const creatorId = eqOf('creator', 'id', 64);
	if (filterHasField(doc, 'labels') && label === undefined && labelId === undefined) never = true;
	if (filterHasField(doc, 'creator') && creatorEmail === undefined && creatorId === undefined) {
		never = true;
	}
	let createdMin = Number.NEGATIVE_INFINITY;
	let createdMax = Number.POSITIVE_INFINITY;
	for (const op of ['gte', 'gt', 'lte', 'lt']) {
		const raw = filterFieldOp(doc, 'createdAt', '', op, 64);
		if (raw === undefined) continue;
		const at = Date.parse(raw);
		if (Number.isNaN(at)) never = true;
		else if (op === 'gte') createdMin = at;
		else if (op === 'gt') createdMin = Math.max(createdMin, at + 1);
		else if (op === 'lte') createdMax = at;
		else createdMax = Math.min(createdMax, at - 1);
	}
	const includeArchived = argBool(doc, 'includeArchived') ?? false;
	const lower = (value: unknown) => str(value).toLowerCase();
	return (issue) => {
		if (never) return false;
		if (!includeArchived && str(issue.archivedAt)) return false;
		if (teamId !== undefined && issue.teamId !== teamId) return false;
		if (titlePrefix && !lower(issue.title).startsWith(titlePrefix.toLowerCase())) return false;
		if (completedFrom && (!str(issue.completedAt) || str(issue.completedAt) < completedFrom)) {
			return false;
		}
		if (teamName || teamKey) {
			const team = context.store.get(KIND.team, str(issue.teamId));
			if (!team) return false;
			if (teamName && lower(team.name) !== teamName.toLowerCase()) return false;
			if (teamKey && lower(team.key) !== teamKey.toLowerCase()) return false;
		}
		if (stateType) {
			const state = context.store.get(KIND.state, str(issue.stateId));
			if (!state || lower(state.type) !== stateType.toLowerCase()) return false;
		}
		const created = Date.parse(str(issue.createdAt)) || 0;
		if (created < createdMin || created > createdMax) return false;
		if (creatorId !== undefined && issue.creatorId !== creatorId) return false;
		if (creatorEmail !== undefined) {
			const creator = context.store.get(KIND.user, str(issue.creatorId));
			if (lower(creator?.email) !== creatorEmail.toLowerCase()) return false;
		}
		if (label === undefined && labelId === undefined) return true;
		return labelIds(issue).some((id) => {
			if (labelId !== undefined && id !== labelId) return false;
			if (label === undefined) return true;
			return lower(context.store.get(KIND.label, id)?.name) === label.toLowerCase();
		});
	};
}

function listPage(
	context: ServiceContext,
	doc: Doc,
	render: Render,
	walk: (visit: (record: StoredRecord) => boolean) => void,
): ServiceReply {
	const first = argInt(doc, 'first') ?? MAX_PAGE;
	const limit = first <= 0 ? 0 : Math.min(first, MAX_PAGE);
	const after = argStr(doc, 'after', 64) ?? '';
	const skip = after ? decodeCursor(after) : 0;
	const selection = subSelection(doc.selection, 'nodes');
	const nodes: unknown[] = [];
	let seen = 0;
	let hasMore = false;
	walk((record) => {
		if (seen < skip) {
			seen++;
			return true;
		}
		if (nodes.length >= limit) {
			hasMore = true;
			return false;
		}
		nodes.push(render(context, record, selection));
		seen++;
		return true;
	});
	const connection: Record<string, unknown> = { nodes };
	if (selectionHas(doc.selection, 'pageInfo')) {
		connection.pageInfo = {
			hasNextPage: hasMore,
			endCursor:
				nodes.length > 0 ? Buffer.from(`c:${skip + nodes.length}`).toString('base64') : null,
		};
	}
	return data(doc, connection);
}

function decodeCursor(cursor: string): number {
	const match = /^c:(\d+)$/.exec(Buffer.from(cursor, 'base64').toString('utf8'));
	return match ? Number(match[1]) : 0;
}

// ---------------------------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------------------------

function runMutation(context: ServiceContext, doc: Doc): ServiceReply | undefined {
	switch (doc.field) {
		case 'issueCreate':
			return issueCreate(context, doc);
		case 'issueUpdate':
			return issueUpdate(context, doc);
		case 'issueDelete': {
			const found = issueArgument(context, doc);
			if ('error' in found) return found.error;
			const { issue } = found;
			context.store.delete(KIND.issue, str(issue.id));
			unindexIssue(context, issue);
			context.recordChange('issue.deleted', { type: 'issue', id: str(issue.id) });
			return data(doc, { success: true });
		}
		case 'issueArchive':
		case 'issueUnarchive': {
			const found = issueArgument(context, doc);
			if ('error' in found) return found.error;
			const now = isoNow(context);
			saveIssue(context, {
				...withoutLabels(found.issue),
				archivedAt: doc.field === 'issueArchive' ? now : '',
				updatedAt: now,
			});
			return data(doc, { success: true });
		}
		case 'commentCreate':
			return commentCreate(context, doc);
		case 'attachmentLinkURL':
			return attachmentLinkUrl(context, doc);
		default:
			return undefined;
	}
}

function issueCreate(context: ServiceContext, doc: Doc): ServiceReply {
	const title = argStr(doc, 'title', 256);
	if (title === undefined) return badInput('title is required');
	const teamId = argStr(doc, 'teamId', 64);
	if (teamId === undefined) return badInput('teamId is required');
	const team = context.store.get(KIND.team, teamId);
	if (!team) return entityNotFound('Entity not found: Team');
	const now = isoNow(context);
	const issue = newIssue(context, team, viewer(context)?.id ?? '', now);
	Object.assign(issue, {
		title,
		description: argStr(doc, 'description', 512) ?? '',
		assigneeId: argStr(doc, 'assigneeId', 64) ?? '',
		projectId: argStr(doc, 'projectId', 64) ?? '',
		dueDate: argStr(doc, 'dueDate', 32) ?? '',
		priority: argInt(doc, 'priority') ?? 0,
		stateId: argStr(doc, 'stateId', 64) ?? defaultState(context, team.id)?.id ?? '',
	});
	put(context, KIND.issue, str(issue.id), issue);
	indexIssue(context, issue);
	context.recordChange('issue.created', { type: 'issue', id: str(issue.id) });
	return issuePayload(context, doc, issue);
}

function issueUpdate(context: ServiceContext, doc: Doc): ServiceReply {
	const found = issueArgument(context, doc);
	if ('error' in found) return found.error;
	const old = found.issue;
	// The reference Gym writes the issue again without its labels. This Gym does the same.
	const issue: StoredRecord = {
		...withoutLabels(old),
		title: argStr(doc, 'title', 256) ?? old.title,
		description: argStr(doc, 'description', 512) ?? old.description,
		teamId: argStr(doc, 'teamId', 64) ?? old.teamId,
		stateId: argStr(doc, 'stateId', 64) ?? old.stateId,
		assigneeId: argStr(doc, 'assigneeId', 64) ?? old.assigneeId,
		projectId: argStr(doc, 'projectId', 64) ?? old.projectId,
		dueDate: argStr(doc, 'dueDate', 32) ?? old.dueDate,
		priority: argInt(doc, 'priority') ?? old.priority,
		updatedAt: isoNow(context),
	};
	saveIssue(context, issue);
	return issuePayload(context, doc, issue);
}

function commentCreate(context: ServiceContext, doc: Doc): ServiceReply {
	const issueId = argStr(doc, 'issueId', 64);
	if (issueId === undefined) return badInput('issueId is required');
	const body = argStr(doc, 'body', 512);
	if (body === undefined) return badInput('body is required');
	const issue = findIssue(context, issueId);
	if (!issue) return entityNotFound('Entity not found: Issue');
	const now = isoNow(context);
	const id = uuid(context.tenantId, 'Comment', String(context.nextSeq()));
	const comment = {
		id,
		issueId: issue.id,
		userId: viewer(context)?.id ?? '',
		body,
		createdAt: now,
		updatedAt: now,
	};
	put(context, KIND.comment, id, comment);
	context.recordChange('comment.created', { type: 'comment', id });
	return data(doc, { success: true, comment: commentOf(context, comment) });
}

function attachmentLinkUrl(context: ServiceContext, doc: Doc): ServiceReply {
	const issueId = argStr(doc, 'issueId', 64);
	if (issueId === undefined) return badInput('issueId is required');
	const url = argStr(doc, 'url', 256);
	if (url === undefined) return badInput('url is required');
	const title = argStr(doc, 'title', 128) ?? url;
	const issue = findIssue(context, issueId);
	if (!issue) return entityNotFound('Entity not found: Issue');
	const id = uuid(context.tenantId, 'Attachment', String(context.nextSeq()));
	const attachment = { id, issueId: issue.id, url, title, createdAt: isoNow(context) };
	put(context, KIND.attachment, id, attachment);
	context.recordChange('attachment.created', { type: 'attachment', id });
	return data(doc, { success: true, attachment: attachmentOf(attachment) });
}

function issueArgument(
	context: ServiceContext,
	doc: Doc,
): { issue: StoredRecord } | { error: ServiceReply } {
	const id = argStr(doc, 'id', 64);
	if (id === undefined) return { error: badInput('id is required') };
	const issue = findIssue(context, id);
	return issue ? { issue } : { error: entityNotFound('Entity not found: Issue') };
}

function saveIssue(context: ServiceContext, issue: StoredRecord) {
	put(context, KIND.issue, str(issue.id), issue);
	context.recordChange('issue.updated', { type: 'issue', id: str(issue.id) });
}

function withoutLabels(issue: StoredRecord): StoredRecord {
	return { ...issue, labelIds: '' };
}

function issuePayload(context: ServiceContext, doc: Doc, issue: StoredRecord): ServiceReply {
	const payload: Record<string, unknown> = {};
	if (selectionHas(doc.selection, 'success')) payload.success = true;
	if (selectionHas(doc.selection, 'issue')) {
		payload.issue = issueOf(context, issue, subSelection(doc.selection, 'issue'));
	}
	return data(doc, payload);
}

// ---------------------------------------------------------------------------------------------
// Rendering: a top-level selection picks fields, a nested object is whole
// ---------------------------------------------------------------------------------------------

function pick(selection: string, fields: Array<[string, () => unknown]>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [name, value] of fields) if (selectionHas(selection, name)) out[name] = value();
	return out;
}

const optional = (value: unknown) => str(value) || null;

function userOf(user: StoredRecord, selection = '') {
	return pick(selection, [
		['id', () => str(user.id)],
		['name', () => str(user.name)],
		['displayName', () => str(user.displayName)],
		['email', () => str(user.email)],
		['active', () => user.active !== false],
		['admin', () => user.admin === true],
		['createdAt', () => str(user.createdAt)],
	]);
}

function teamOf(team: StoredRecord, selection = '') {
	return pick(selection, [
		['id', () => str(team.id)],
		['key', () => str(team.key)],
		['name', () => str(team.name)],
		['description', () => optional(team.description)],
		['createdAt', () => str(team.createdAt)],
	]);
}

function stateOf(context: ServiceContext, state: StoredRecord) {
	return {
		id: str(state.id),
		name: str(state.name),
		type: str(state.type),
		color: str(state.color),
		position: typeof state.position === 'number' ? state.position : 0,
		team: nested(context, KIND.team, state.teamId, (team) => teamOf(team)),
	};
}

function labelOf(label: StoredRecord) {
	return {
		id: str(label.id),
		name: str(label.name),
		color: str(label.color),
		description: optional(label.description),
		createdAt: str(label.createdAt),
	};
}

function commentOf(context: ServiceContext, comment: StoredRecord) {
	return {
		id: str(comment.id),
		body: str(comment.body),
		issueId: str(comment.issueId),
		createdAt: str(comment.createdAt),
		updatedAt: str(comment.updatedAt),
		user: nested(context, KIND.user, comment.userId, (user) => userOf(user)),
	};
}

function attachmentOf(attachment: StoredRecord) {
	return {
		id: str(attachment.id),
		title: str(attachment.title),
		url: str(attachment.url),
		subtitle: optional(attachment.subtitle),
		createdAt: str(attachment.createdAt),
	};
}

function issueOf(context: ServiceContext, issue: StoredRecord, selection = '') {
	return pick(selection, [
		['id', () => str(issue.id)],
		['identifier', () => str(issue.identifier)],
		['number', () => (typeof issue.issueNumber === 'number' ? issue.issueNumber : 1)],
		['title', () => str(issue.title)],
		['description', () => optional(issue.description)],
		['priority', () => (typeof issue.priority === 'number' ? issue.priority : 0)],
		['dueDate', () => optional(issue.dueDate)],
		['archivedAt', () => optional(issue.archivedAt)],
		['createdAt', () => str(issue.createdAt)],
		['updatedAt', () => str(issue.updatedAt)],
		['team', () => nested(context, KIND.team, issue.teamId, (team) => teamOf(team))],
		[
			'state',
			() =>
				nested(context, KIND.state, issue.stateId, (state) => ({
					id: str(state.id),
					name: str(state.name),
					type: str(state.type),
					color: str(state.color),
				})),
		],
		['assignee', () => nested(context, KIND.user, issue.assigneeId, (user) => userOf(user))],
		['creator', () => nested(context, KIND.user, issue.creatorId, (user) => userOf(user))],
		// This Gym has no cycles and no projects.
		['cycle', () => null],
		['project', () => null],
		[
			'labels',
			() => ({
				nodes: labelIds(issue).flatMap((id) => {
					const label = context.store.get(KIND.label, id);
					return label ? [labelOf(label)] : [];
				}),
			}),
		],
		['attachments', () => ({ nodes: [] })],
		['comments', () => ({ nodes: [] })],
		['relations', () => ({ nodes: [] })],
		['needs', () => ({ nodes: [] })],
		['history', () => ({ nodes: [] })],
	]);
}

function nested<T>(
	context: ServiceContext,
	kind: string,
	id: unknown,
	render: (record: StoredRecord) => T,
): T | null {
	const record = str(id) ? context.store.get(kind, str(id)) : undefined;
	return record ? render(record) : null;
}

export function labelIds(issue: StoredRecord): string[] {
	return str(issue.labelIds)
		.split(',')
		.filter((id) => id !== '');
}

// ---------------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------------

function data(doc: Doc, value: unknown): ServiceReply {
	return gqlReply(200, { data: { [doc.alias || doc.field]: value } }, true);
}

function badInput(message: string): ServiceReply {
	return gqlError(400, 'BAD_USER_INPUT', 'invalid input', message);
}

function entityNotFound(message: string): ServiceReply {
	return gqlError(200, 'ENTITY_NOT_FOUND', 'EntityNotFound', message);
}

function gqlError(
	status: number,
	code: string,
	type: string,
	message: string,
	rateHeaders = true,
): ServiceReply {
	const body = {
		errors: [
			{ message, extensions: { code, type, userError: true, http: { status, headers: {} } } },
		],
	};
	return gqlReply(status, body, false, rateHeaders);
}

/** The rate limit headers of Linear, with the values of the reference Gym for one cheap request. */
function gqlReply(status: number, body: unknown, ok: boolean, rateHeaders = true): ServiceReply {
	const response = json(status, body, CONTENT_TYPE);
	if (rateHeaders) {
		const reset = String((Math.floor(Date.now() / 1000) + 3600) * 1000);
		Object.assign(response.headers, {
			'x-complexity': '2',
			'x-ratelimit-complexity-limit': '3000000',
			'x-ratelimit-complexity-remaining': '2999998',
			'x-ratelimit-complexity-reset': reset,
			'x-ratelimit-requests-limit': '2500',
			'x-ratelimit-requests-remaining': '2499',
			'x-ratelimit-requests-reset': reset,
		});
	}
	return { response, eventType: 'linear.graphql', ok };
}

function isoNow(context: ServiceContext): string {
	return new Date(context.now()).toISOString();
}

// ---------------------------------------------------------------------------------------------
// The document reader of the reference Gym
// ---------------------------------------------------------------------------------------------

export interface Doc {
	op: 'query' | 'mutation';
	field: string;
	alias: string;
	args: string;
	selection: string;
	vars: Record<string, unknown>;
}

export function parseDocument(query: string, vars: Record<string, unknown>): Doc | undefined {
	let at = skipSpace(query, 0);
	if (at >= query.length) return undefined;
	let op: Doc['op'] = 'query';
	if (query[at] !== '{') {
		const keyword = readIdent(query, at);
		if (keyword === 'mutation') op = 'mutation';
		else if (keyword !== 'query') return undefined;
		const brace = findOpenBrace(query, at + keyword.length);
		if (brace === undefined) return undefined;
		at = brace;
	}
	at = skipSpace(query, at + 1);
	const first = readIdent(query, at);
	if (!first) return undefined;
	at = skipSpace(query, at + first.length);
	let alias = '';
	let field = first;
	if (query[at] === ':') {
		alias = first;
		at = skipSpace(query, at + 1);
		field = readIdent(query, at);
		if (!field) return undefined;
		at = skipSpace(query, at + field.length);
	}
	let args = '';
	if (query[at] === '(') {
		const end = findMatching(query, at, '(', ')');
		if (end === undefined) return undefined;
		args = query.slice(at + 1, end);
		at = skipSpace(query, end + 1);
	}
	let selection = '';
	if (query[at] === '{') {
		const end = findMatching(query, at, '{', '}');
		if (end === undefined) return undefined;
		selection = query.slice(at + 1, end);
	}
	return { op, field, alias, args, selection, vars };
}

/** `true` when the selection names the field at its top level. An empty selection names each. */
export function selectionHas(selection: string, name: string): boolean {
	if (selection.trim() === '') return true;
	return topLevel(selection, (ident) => ident === name) !== undefined;
}

export function subSelection(selection: string, name: string): string {
	const at = topLevel(selection, (ident) => ident === name);
	if (at === undefined) return '';
	let i = skipSpace(selection, at + name.length);
	if (selection[i] === '(') {
		const end = findMatching(selection, i, '(', ')');
		if (end === undefined) return '';
		i = skipSpace(selection, end + 1);
	}
	if (selection[i] !== '{') return '';
	const end = findMatching(selection, i, '{', '}');
	return end === undefined ? '' : selection.slice(i + 1, end);
}

/** The position of the first top-level identifier that matches. */
function topLevel(selection: string, matches: (ident: string) => boolean): number | undefined {
	let depth = 0;
	let i = 0;
	while (i < selection.length) {
		i = skipSpace(selection, i);
		if (i >= selection.length) break;
		const char = selection[i];
		if (char === '{') {
			depth++;
			i++;
		} else if (char === '}') {
			if (depth > 0) depth--;
			i++;
		} else if (char === '(') {
			const end = findMatching(selection, i, '(', ')');
			if (end === undefined) break;
			i = end + 1;
		} else if (char === '"') {
			i = skipString(selection, i);
		} else if (depth === 0) {
			const ident = readIdent(selection, i);
			if (!ident) {
				i++;
				continue;
			}
			if (matches(ident)) return i;
			i += ident.length;
		} else {
			i++;
		}
	}
	return undefined;
}

/** A string argument, or a string field of the `input` argument. Longer than `max` is absent. */
export function argStr(doc: Doc, name: string, max: number): string | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return strValue(raw, doc.vars, max);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(
		input,
		name,
		doc.vars,
		(value) => fitting(value, max),
		(raw) => strValue(raw, doc.vars, max),
	);
}

export function argInt(doc: Doc, name: string): number | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return intValue(raw, doc.vars);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(input, name, doc.vars, toInt, (raw) => intValue(raw, doc.vars));
}

export function argBool(doc: Doc, name: string): boolean | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return boolValue(raw, doc.vars);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(
		input,
		name,
		doc.vars,
		(value) => (typeof value === 'boolean' ? value : undefined),
		(raw) => boolValue(raw, doc.vars),
	);
}

/** A field of an object argument: a variable that holds an object, or an object literal. */
function objectField<T>(
	raw: string,
	name: string,
	vars: Record<string, unknown>,
	fromVariable: (value: unknown) => T | undefined,
	fromLiteral: (raw: string) => T | undefined,
): T | undefined {
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return isRecord(value) ? fromVariable(value[name]) : undefined;
	}
	if (raw.startsWith('{') && raw.length >= 2) {
		const field = findRawArg(raw.slice(1, -1), name);
		return field === undefined ? undefined : fromLiteral(field);
	}
	return undefined;
}

function filterRaw(doc: Doc): string | undefined {
	return findRawArg(doc.args, 'filter');
}

/** The `eq` or `eqIgnoreCase` string of `filter.outer.inner`, or of `filter.outer`. */
export function filterNestedEq(
	doc: Doc,
	outer: string,
	inner: string,
	max: number,
): string | undefined {
	const leaf = filterLeaf(doc, outer, inner);
	if (!leaf) return undefined;
	if (leaf.value !== undefined) {
		const eq = leaf.value.eq ?? leaf.value.eqIgnoreCase;
		return typeof eq === 'string' ? fitting(eq, max) : undefined;
	}
	const eq =
		findRawArg(leaf.raw.slice(1, -1), 'eq') ?? findRawArg(leaf.raw.slice(1, -1), 'eqIgnoreCase');
	return eq === undefined ? undefined : strValue(eq, doc.vars, max);
}

function filterNestedHas(doc: Doc, outer: string, inner: string): boolean {
	const filter = filterRaw(doc);
	if (filter === undefined) return false;
	if (filter.startsWith('$')) {
		const value = doc.vars[filter.slice(1)];
		const outerValue = isRecord(value) ? value[outer] : undefined;
		return isRecord(outerValue) && inner in outerValue;
	}
	if (!filter.startsWith('{')) return false;
	const outerRaw = findRawArg(filter.slice(1, -1), outer);
	if (outerRaw === undefined || !outerRaw.startsWith('{')) return false;
	return findRawArg(outerRaw.slice(1, -1), inner) !== undefined;
}

function filterHasField(doc: Doc, field: string): boolean {
	const filter = filterRaw(doc);
	if (filter === undefined) return false;
	if (filter.startsWith('$')) {
		const value = doc.vars[filter.slice(1)];
		return isRecord(value) && field in value;
	}
	return filter.startsWith('{') && findRawArg(filter.slice(1, -1), field) !== undefined;
}

function filterFieldOp(doc: Doc, outer: string, inner: string, op: string, max: number) {
	const leaf = filterLeaf(doc, outer, inner);
	if (!leaf) return undefined;
	if (leaf.value !== undefined) {
		const value = leaf.value[op];
		if (value === undefined) return undefined;
		return fitting(typeof value === 'string' ? value : JSON.stringify(value), max);
	}
	const raw = findRawArg(leaf.raw.slice(1, -1), op);
	return raw === undefined ? undefined : strValue(raw, doc.vars, max);
}

/** `filter.outer.inner` (or `filter.outer`), from a variable or from a literal. */
function filterLeaf(
	doc: Doc,
	outer: string,
	inner: string,
): { value: Record<string, unknown>; raw: string } | { value: undefined; raw: string } | undefined {
	const filter = filterRaw(doc);
	if (filter === undefined) return undefined;
	if (filter.startsWith('$')) {
		const value = doc.vars[filter.slice(1)];
		if (!isRecord(value) || !isRecord(value[outer])) return undefined;
		const leaf = inner ? value[outer][inner] : value[outer];
		return isRecord(leaf) ? { value: leaf, raw: '' } : undefined;
	}
	if (!filter.startsWith('{')) return undefined;
	const outerRaw = findRawArg(filter.slice(1, -1), outer);
	if (outerRaw === undefined || !outerRaw.startsWith('{')) return undefined;
	const leafRaw = inner ? findRawArg(outerRaw.slice(1, -1), inner) : outerRaw;
	if (leafRaw === undefined || !leafRaw.startsWith('{')) return undefined;
	return { value: undefined, raw: leafRaw };
}

function strValue(raw: string, vars: Record<string, unknown>, max: number): string | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return typeof value === 'string' ? fitting(value, max) : undefined;
	}
	if (raw.startsWith('"')) {
		try {
			const value: unknown = JSON.parse(raw);
			return typeof value === 'string' ? fitting(value, max) : undefined;
		} catch {
			return undefined;
		}
	}
	return fitting(raw, max);
}

function intValue(raw: string, vars: Record<string, unknown>): number | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) return toInt(vars[raw.slice(1)]);
	return /^-?\d+$/.test(raw) ? Number(raw) : undefined;
}

function boolValue(raw: string, vars: Record<string, unknown>): boolean | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return typeof value === 'boolean' ? value : undefined;
	}
	return raw === 'true' ? true : raw === 'false' ? false : undefined;
}

function toInt(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

/** The reference Gym reads a value into a fixed buffer. A longer value does not fit and is absent. */
function fitting(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	return max > 0 && Buffer.byteLength(value) > max ? undefined : value;
}

function findRawArg(source: string, target: string): string | undefined {
	let i = 0;
	for (let steps = 0; i < source.length && steps < 64; steps++) {
		i = skipSpace(source, i);
		if (i >= source.length) return undefined;
		const name = readIdent(source, i);
		if (!name) return undefined;
		i = skipSpace(source, i + name.length);
		if (source[i] !== ':') return undefined;
		i = skipSpace(source, i + 1);
		const end = scanValueEnd(source, i);
		if (end === undefined) return undefined;
		if (name === target) return source.slice(i, end);
		i = end;
	}
	return undefined;
}

function scanValueEnd(source: string, start: number): number | undefined {
	if (start >= source.length) return undefined;
	const char = source[start];
	if (char === '"') return scanStringEnd(source, start);
	if (char === '{' || char === '[') {
		const end = findMatching(source, start, char, char === '{' ? '}' : ']');
		return end === undefined ? undefined : end + 1;
	}
	let i = start;
	while (i < source.length && !' \t\n\r,)}]'.includes(source[i])) i++;
	return i;
}

function scanStringEnd(source: string, start: number): number | undefined {
	for (let i = start + 1; i < source.length; i++) {
		if (source[i] === '\\') i++;
		else if (source[i] === '"') return i + 1;
	}
	return undefined;
}

function skipString(source: string, start: number): number {
	return scanStringEnd(source, start) ?? source.length;
}

function findOpenBrace(source: string, start: number): number | undefined {
	let i = start;
	for (let steps = 0; i < source.length && steps < 2048; steps++) {
		i = skipSpace(source, i);
		if (i >= source.length) return undefined;
		if (source[i] === '{') return i;
		if (source[i] === '(') {
			const end = findMatching(source, i, '(', ')');
			if (end === undefined) return undefined;
			i = end + 1;
			continue;
		}
		i++;
	}
	return undefined;
}

function findMatching(source: string, start: number, open: string, close: string) {
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		const char = source[i];
		if (char === '"') {
			const end = scanStringEnd(source, i);
			if (end === undefined) return undefined;
			i = end - 1;
		} else if (char === open) {
			depth++;
		} else if (char === close) {
			depth--;
			if (depth === 0) return i;
		}
	}
	return undefined;
}

function skipSpace(source: string, start: number): number {
	let i = start;
	while (i < source.length) {
		const char = source[i];
		if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === ',') {
			i++;
		} else if (char === '#') {
			while (i < source.length && source[i] !== '\n') i++;
		} else {
			break;
		}
	}
	return i;
}

function readIdent(source: string, start: number): string {
	let i = start;
	while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i++;
	return source.slice(start, i);
}
