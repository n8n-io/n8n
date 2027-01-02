import { isRecord, json, type ParsedRequest } from '../../core/http';
import { notImplemented, type ServiceContext, type ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import {
	addIssue,
	defaultState,
	eachIssueNewestFirst,
	findIssue,
	issueUrl,
	KIND,
	newIssue,
	put,
	str,
	textLimitError,
	unindexIssue,
	uuid,
	viewer,
} from './world';
import {
	argBool,
	argInt,
	argStr,
	argStrings,
	type Doc,
	filterFields,
	filterIsNull,
	filterNestedEq,
	filterStrings,
	hasFilter,
	parseDocument,
	selectionHas,
	subField,
	subSelection,
} from './graphql-document';

/**
 * The GraphQL API of Linear (`https://api.linear.app/graphql`), for the operations of the n8n
 * Linear node. `graphql-document.ts` reads the document as the reference Gym does. Nested
 * objects of a reply are always whole.
 */
const CONTENT_TYPE = 'application/json; charset=utf-8';
const MAX_QUERY_BYTES = 2048;
const MAX_PAGE = 50;

/**
 * Root fields from the Linear node and the reference Gym that have no handler here.
 * A field can be valid on one root type but not the other.
 */
const UNSERVED_FIELDS = {
	query: new Set([
		'attachment',
		'attachments',
		'comment',
		'comments',
		'customView',
		'customViews',
		'customer',
		'customerNeed',
		'customerNeeds',
		'customers',
		'cycle',
		'cycles',
		'document',
		'documents',
		'initiative',
		'initiatives',
		'issueLabel',
		'issueRelations',
		'organization',
		'project',
		'projectMilestone',
		'projectStatuses',
		'projectUpdate',
		'projects',
		'release',
		'releasePipelines',
		'releases',
		'searchIssues',
		'team',
		'user',
		'webhook',
		'webhooks',
		'workflowState',
	]),
	mutation: new Set([
		'attachmentCreate',
		'attachmentDelete',
		'commentDelete',
		'commentUpdate',
		'customViewCreate',
		'customViewDelete',
		'customViewUpdate',
		'customerCreate',
		'customerDelete',
		'customerNeedCreate',
		'customerNeedDelete',
		'customerNeedUpdate',
		'customerUpdate',
		'cycleArchive',
		'cycleUpdate',
		'documentCreate',
		'documentDelete',
		'documentUpdate',
		'fileUpload',
		'initiativeArchive',
		'initiativeCreate',
		'initiativeDelete',
		'initiativeUpdate',
		'issueArchive',
		'issueLabelCreate',
		'issueLabelDelete',
		'issueLabelUpdate',
		'issueRelationCreate',
		'issueRelationDelete',
		'issueUnarchive',
		'projectCreate',
		'projectDelete',
		'projectMilestoneCreate',
		'projectMilestoneDelete',
		'projectMilestoneUpdate',
		'projectUpdate',
		'projectUpdateArchive',
		'projectUpdateCreate',
		'projectUpdateUpdate',
		'releaseCreate',
		'releaseDelete',
		'releaseUpdate',
		'teamMembershipCreate',
		'teamMembershipDelete',
		'webhookCreate',
		'webhookDelete',
		'webhookUpdate',
	]),
};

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
	const vars = isRecord(body.variables) ? body.variables : {};
	const doc = parseDocument(query, vars);
	// Inline text can exceed the query limit. The request body limit still applies.
	const acceptsText =
		doc?.op === 'mutation' && ['issueCreate', 'issueUpdate', 'commentCreate'].includes(doc.field);
	if (!acceptsText && Buffer.byteLength(query) > MAX_QUERY_BYTES) {
		return gqlError(
			400,
			'GRAPHQL_PARSE_FAILED',
			'graphql error',
			'Query too long or invalid escape',
		);
	}
	if (!doc) {
		return gqlError(
			400,
			'GRAPHQL_PARSE_FAILED',
			'graphql error',
			'Failed to parse GraphQL document',
		);
	}
	const reply = doc.op === 'query' ? runQuery(context, doc) : runMutation(context, doc);
	if (reply) return reply;
	if (UNSERVED_FIELDS[doc.op].has(doc.field)) {
		return notImplemented(
			'Linear',
			`does not support the GraphQL field ${doc.field} yet. It supports the issues, teams, users and comments of the Linear node`,
		);
	}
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

/** The lists that the node loads for its options. */
const LISTS: Record<string, { kind: string; render: Render }> = {
	users: { kind: KIND.user, render: (_c, r, s) => userOf(r, s) },
	teams: { kind: KIND.team, render: (_c, r, s) => teamOf(r, s) },
	workflowStates: { kind: KIND.state, render: (c, r) => stateOf(c, r) },
	issueLabels: { kind: KIND.label, render: labelOf },
};

function runQuery(context: ServiceContext, doc: Doc): ServiceReply | undefined {
	switch (doc.field) {
		case 'viewer': {
			const user = viewer(context);
			if (!user) return entityNotFound('Entity not found: User');
			return data(doc, userOf(user, doc.selection));
		}
		case 'issue': {
			const id = argStr(doc, 'id', 64);
			if (id === undefined) return gqlError(400, 'BAD_USER_INPUT', 'invalid input', 'Missing id');
			const issue = findIssue(context, id);
			if (!issue) return entityNotFound('Entity not found: Issue');
			return data(doc, issueOf(context, issue, doc.selection, doc.vars));
		}
		case 'issues':
			return listIssues(context, doc);
	}
	const list = Object.hasOwn(LISTS, doc.field) ? LISTS[doc.field] : undefined;
	if (!list) return undefined;
	const unread = unreadFilter(doc, LIST_FILTER);
	if (unread) return filterNotImplemented(doc, unread, LIST_FILTER);
	const teamId = filterNestedEq(doc, 'team', 'id', MAX_FILTER_TEXT);
	const includeArchived = argBool(doc, 'includeArchived') ?? false;
	const page = connectionOf(context, doc, list.render, (visit) =>
		eachNewestFirst(
			context,
			list.kind,
			(record) =>
				(includeArchived || !str(record.archivedAt)) &&
				(teamId === undefined || record.teamId === teamId),
			visit,
		),
	);
	return data(doc, page);
}

/** The records of a kind that `keep` takes, the newest first, until `visit` returns `false`. */
function eachNewestFirst(
	context: ServiceContext,
	kind: string,
	keep: (record: StoredRecord) => boolean,
	visit: (record: StoredRecord) => boolean,
) {
	const records = context.store.list(kind);
	for (let at = records.length - 1; at >= 0; at--) {
		if (keep(records[at]) && !visit(records[at])) return;
	}
}

/**
 * The filter fields that this Gym reads, down to each operator and its value: one text or a list.
 * Another field, operator or value gets a 501, so a filter is never ignored.
 */
interface FilterShape {
	readonly [field: string]: FilterShape | 'text' | 'list';
}

const EQ: FilterShape = { eq: 'text', eqIgnoreCase: 'text' };
const ISSUE_FILTER: FilterShape = {
	team: { id: EQ, name: EQ, key: EQ },
	state: { id: EQ, type: EQ },
	assignee: { id: EQ },
	labels: { some: { id: { in: 'list' } } },
};
const LIST_FILTER: FilterShape = { team: { id: EQ } };
const MAX_FILTER_TEXT = 128;

/**
 * The first part of the filter that `shape` does not cover, as a dotted path. A supported field
 * that is `null` filters nothing, as in GraphQL.
 */
function unreadFilter(doc: Doc, shape: FilterShape, path: string[] = []): string | undefined {
	const fields = filterFields(doc, ...path);
	if (path.length === 0) {
		if (!hasFilter(doc) || filterIsNull(doc)) return undefined;
		if (!fields) return 'value';
	} else if (!fields?.length) {
		return path.join('.');
	}
	for (const field of fields ?? []) {
		const at = [...path, field];
		const inner = Object.hasOwn(shape, field) ? shape[field] : undefined;
		if (!inner) return at.join('.');
		if (filterIsNull(doc, ...at)) continue;
		if (typeof inner === 'object') {
			const unread = unreadFilter(doc, inner, at);
			if (unread) return unread;
			continue;
		}
		const value =
			inner === 'list'
				? filterStrings(doc, at, MAX_FILTER_TEXT)
				: filterNestedEq(doc, at[0], at[1], MAX_FILTER_TEXT);
		if (value === undefined) return at.join('.');
	}
	return undefined;
}

/** Each field of the shape with its operators, for example `team.id (eq or eqIgnoreCase)`. */
function supportedFilters(shape: FilterShape, path: string[] = []): string[] {
	return Object.entries(shape).flatMap(([field, inner]) => {
		if (typeof inner !== 'object') return [];
		const at = [...path, field];
		const operators = Object.keys(inner).filter((name) => typeof inner[name] !== 'object');
		return operators.length > 0
			? [`${at.join('.')} (${operators.join(' or ')})`]
			: supportedFilters(inner, at);
	});
}

function filterNotImplemented(doc: Doc, unread: string, shape: FilterShape): ServiceReply {
	return notImplemented(
		'Linear',
		`does not support the ${doc.field} filter ${unread} yet. It supports ${supportedFilters(shape).join(', ')}`,
	);
}

function listIssues(context: ServiceContext, doc: Doc): ServiceReply {
	const unread = unreadFilter(doc, ISSUE_FILTER);
	if (unread) return filterNotImplemented(doc, unread, ISSUE_FILTER);
	const where = issueFilter(context, doc);
	const render: Render = (_c, issue, selection) => issueOf(context, issue, selection, doc.vars);
	const page = connectionOf(context, doc, render, (visit) =>
		eachIssueNewestFirst(context, (issue) => !where(issue) || visit(issue)),
	);
	return data(doc, page);
}

/** The filters of `issues`. An issue must match each of them. */
function issueFilter(context: ServiceContext, doc: Doc): (issue: StoredRecord) => boolean {
	const eq = (outer: string, inner: string) => filterNestedEq(doc, outer, inner, MAX_FILTER_TEXT);
	const teamId = eq('team', 'id');
	const teamName = eq('team', 'name');
	const teamKey = eq('team', 'key');
	const stateId = eq('state', 'id');
	const stateType = eq('state', 'type');
	const assigneeId = eq('assignee', 'id');
	// `some` with `in`: at least one label of the issue is in the list. An empty list matches nothing.
	const anyLabel = filterStrings(doc, ['labels', 'some', 'id', 'in'], MAX_FILTER_TEXT);
	const includeArchived = argBool(doc, 'includeArchived') ?? false;
	const lower = (value: unknown) => str(value).toLowerCase();
	// An issue without a state or an assignee holds `''`, so an empty ID must match nothing.
	const hasId = (value: unknown, id: string) => id !== '' && value === id;
	return (issue) => {
		if (!includeArchived && str(issue.archivedAt)) return false;
		if (teamId !== undefined && issue.teamId !== teamId) return false;
		if (stateId !== undefined && !hasId(issue.stateId, stateId)) return false;
		if (assigneeId !== undefined && !hasId(issue.assigneeId, assigneeId)) return false;
		if (anyLabel && !labelIds(issue).some((id) => anyLabel.includes(id))) return false;
		// An empty string is a filter value too: it matches no team or state, not all of them.
		if (teamName !== undefined || teamKey !== undefined) {
			const team = context.store.get(KIND.team, str(issue.teamId));
			if (!team) return false;
			if (teamName !== undefined && lower(team.name) !== teamName.toLowerCase()) return false;
			if (teamKey !== undefined && lower(team.key) !== teamKey.toLowerCase()) return false;
		}
		if (stateType !== undefined) {
			const state = context.store.get(KIND.state, str(issue.stateId));
			if (!state || lower(state.type) !== stateType.toLowerCase()) return false;
		}
		return true;
	};
}

/** One page of a list, with the `first` and `after` of the list. */
function connectionOf(
	context: ServiceContext,
	doc: Doc,
	render: Render,
	walk: (visit: (record: StoredRecord) => boolean) => void,
): Record<string, unknown> {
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
	return connection;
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
		case 'commentCreate':
			return commentCreate(context, doc);
		case 'attachmentLinkURL':
			return attachmentLinkUrl(context, doc);
		default:
			return undefined;
	}
}

function issueText(context: ServiceContext, doc: Doc) {
	const title = argStr(doc, 'title', Infinity);
	const description = argStr(doc, 'description', Infinity);
	const error =
		textLimitError(context, 'title', title) ?? textLimitError(context, 'description', description);
	return error ? { error: badInput(error) } : { title, description };
}

function issueCreate(context: ServiceContext, doc: Doc): ServiceReply {
	const text = issueText(context, doc);
	if (text.error) return text.error;
	const { title, description } = text;
	if (title === undefined) return badInput('title is required');
	const teamId = argStr(doc, 'teamId', 64);
	if (teamId === undefined) return badInput('teamId is required');
	const team = context.store.get(KIND.team, teamId);
	if (!team) return entityNotFound('Entity not found: Team');
	const labels = labelsArgument(context, doc, teamId);
	if ('error' in labels) return labels.error;
	const now = isoNow(context);
	const issue = newIssue(context, team, viewer(context)?.id ?? '', now);
	Object.assign(issue, {
		title,
		description: description ?? '',
		assigneeId: argStr(doc, 'assigneeId', 64) ?? '',
		projectId: argStr(doc, 'projectId', 64) ?? '',
		dueDate: argStr(doc, 'dueDate', 32) ?? '',
		priority: argInt(doc, 'priority') ?? 0,
		stateId: argStr(doc, 'stateId', 64) ?? defaultState(context, team.id)?.id ?? '',
		...labels,
	});
	addIssue(context, issue);
	context.recordChange('issue.created', { type: 'issue', id: str(issue.id) });
	return issuePayload(context, doc, issue);
}

function issueUpdate(context: ServiceContext, doc: Doc): ServiceReply {
	const found = issueArgument(context, doc);
	if ('error' in found) return found.error;
	const text = issueText(context, doc);
	if (text.error) return text.error;
	const old = found.issue;
	const teamId = argStr(doc, 'teamId', 64) ?? str(old.teamId);
	if (!context.store.get(KIND.team, teamId)) return entityNotFound('Entity not found: Team');
	const stateId = argStr(doc, 'stateId', 64);
	// As `save_issue`: a move to another team needs a state of that team.
	if (teamId !== old.teamId && stateId === undefined) {
		return badInput('stateId is required when the issue moves to another team');
	}
	if (stateId !== undefined && context.store.get(KIND.state, stateId)?.teamId !== teamId) {
		return entityNotFound('Entity not found: WorkflowState');
	}
	const labels = labelsArgument(context, doc, teamId);
	if ('error' in labels) return labels.error;
	// The reference Gym drops the labels on each update. Linear changes them only with `labelIds`.
	const issue: StoredRecord = {
		...old,
		...labels,
		title: text.title ?? old.title,
		description: text.description ?? old.description,
		teamId,
		stateId: stateId ?? old.stateId,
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
	const body = argStr(doc, 'body', Infinity);
	const error = textLimitError(context, 'body', body);
	if (error) return badInput(error);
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
		// The node sends the comment that this one replies to. The MCP server shows it.
		parentId: argStr(doc, 'parentId', 64) ?? '',
		createdAt: now,
		updatedAt: now,
	};
	put(context, KIND.comment, id, comment);
	context.recordChange('comment.created', { type: 'comment', id });
	return data(doc, {
		success: true,
		comment: commentOf(context, comment, subSelection(doc.selection, 'comment')),
	});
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
	return data(doc, {
		success: true,
		attachment: attachmentOf(context, attachment, subSelection(doc.selection, 'attachment')),
	});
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

/**
 * The `labelIds` of an issue input, which replace the labels of the issue. Empty when the input
 * has none. Each label must be one that an issue of the team can have.
 */
function labelsArgument(
	context: ServiceContext,
	doc: Doc,
	teamId: string,
): { labelIds?: string } | { error: ServiceReply } {
	const ids = argStrings(doc, 'labelIds', 64);
	if (!ids) return {};
	for (const id of ids) {
		const label = context.store.get(KIND.label, id);
		const ofOtherTeam = str(label?.teamId) !== '' && label?.teamId !== teamId;
		if (!label || str(label.archivedAt) || label.isGroup === true || ofOtherTeam) {
			return { error: entityNotFound('Entity not found: IssueLabel') };
		}
	}
	return { labelIds: [...new Set(ids)].join(',') };
}

function issuePayload(context: ServiceContext, doc: Doc, issue: StoredRecord): ServiceReply {
	const payload: Record<string, unknown> = {};
	if (selectionHas(doc.selection, 'success')) payload.success = true;
	if (selectionHas(doc.selection, 'issue')) {
		payload.issue = issueOf(context, issue, subSelection(doc.selection, 'issue'), doc.vars);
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

function labelOf(context: ServiceContext, label: StoredRecord, selection = '') {
	return pick(selection, [
		['id', () => str(label.id)],
		['name', () => str(label.name)],
		['color', () => str(label.color)],
		['description', () => optional(label.description)],
		['createdAt', () => str(label.createdAt)],
		['updatedAt', () => str(label.updatedAt) || str(label.createdAt)],
		// `null` for a label of the workspace.
		['team', () => nested(context, KIND.team, label.teamId, (team) => teamOf(team))],
	]);
}

/** The issue of a comment or an attachment, with the fields that the node asks for. */
const parentIssueOf = (context: ServiceContext, id: unknown) =>
	nested(context, KIND.issue, id, (issue) => issueOf(context, issue, 'id identifier title'));

/** A field that the reference Gym does not give is in the reply only when the selection names it. */
const named = (selection: string, fields: Array<[string, () => unknown]>) =>
	selection.trim() === '' ? {} : pick(selection, fields);

function commentOf(context: ServiceContext, comment: StoredRecord, selection: string) {
	return {
		id: str(comment.id),
		body: str(comment.body),
		issueId: str(comment.issueId),
		createdAt: str(comment.createdAt),
		updatedAt: str(comment.updatedAt),
		user: nested(context, KIND.user, comment.userId, (user) => userOf(user)),
		...named(selection, [
			['url', () => commentUrl(context, comment)],
			['issue', () => parentIssueOf(context, comment.issueId)],
		]),
	};
}

/** The page of the issue, with the anchor of the comment: the start of its ID. */
const commentUrl = (context: ServiceContext, comment: StoredRecord) =>
	nested(
		context,
		KIND.issue,
		comment.issueId,
		(issue) => `${issueUrl(context, issue)}#comment-${str(comment.id).slice(0, 8)}`,
	);

function attachmentOf(context: ServiceContext, attachment: StoredRecord, selection: string) {
	return {
		id: str(attachment.id),
		title: str(attachment.title),
		url: str(attachment.url),
		subtitle: optional(attachment.subtitle),
		createdAt: str(attachment.createdAt),
		...named(selection, [
			// Nothing changes an attachment after its creation.
			['updatedAt', () => str(attachment.createdAt)],
			['issue', () => parentIssueOf(context, attachment.issueId)],
		]),
	};
}

function issueOf(
	context: ServiceContext,
	issue: StoredRecord,
	selection = '',
	vars: Doc['vars'] = {},
): Record<string, unknown> {
	/** The records of a kind that belong to the issue, as a page of the nested list `field`. */
	const ofIssue = (field: string, kind: string, render: Render) => () =>
		connectionOf(context, subField(selection, field, vars), render, (visit) =>
			eachNewestFirst(
				context,
				kind,
				(record) => record.issueId === issue.id && !str(record.archivedAt),
				visit,
			),
		);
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
					return label ? [labelOf(context, label)] : [];
				}),
			}),
		],
		['attachments', ofIssue('attachments', KIND.attachment, attachmentOf)],
		['comments', ofIssue('comments', KIND.comment, commentOf)],
		// The node does not read these lists of an issue.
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

/** The reply of Linear to a missing or unknown token, on GraphQL and on the MCP server. */
export function unauthorized(eventType = 'linear.graphql'): ServiceReply {
	const body = {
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
	};
	return { response: json(401, body, CONTENT_TYPE), eventType, ok: false };
}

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
