import { createHash } from 'node:crypto';

import type { ServiceContext } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';

/**
 * The Linear workspace of a tenant, which the GraphQL API and the MCP server share. The names
 * are the ones of the default world of the reference Gym (`tenant.seed("linear", {})`).
 */
export const SEED_TIMESTAMP = '2026-09-30T07:00:00.000Z';
export const ORG = { name: 'Acme', urlKey: 'acme' };
export const TEAM = {
	key: 'ENG',
	name: 'Engineering',
	description: 'Product and platform engineering',
};
export const STATES = [
	{ name: 'Backlog', type: 'backlog', color: '#bec2c8' },
	{ name: 'Todo', type: 'unstarted', color: '#e2e2e2' },
	{ name: 'In Progress', type: 'started', color: '#f2c94c' },
	{ name: 'Done', type: 'completed', color: '#5e6ad2' },
	{ name: 'Canceled', type: 'canceled', color: '#95a2b3' },
];
export const VIEWER = { name: 'Mia Ops', email: 'mia@acme.test' };
/** A label of the workspace, of no team. */
export const LABEL = { name: 'Bug', color: '#eb5757' };

// The store of a tenant is shared by all services, so each kind carries the service slug.
export const KIND = {
	team: 'linear.team',
	state: 'linear.state',
	user: 'linear.user',
	issue: 'linear.issue',
	comment: 'linear.comment',
	attachment: 'linear.attachment',
	label: 'linear.label',
	meta: 'linear.meta',
} as const;

/**
 * The seed records are the same in each tenant, so their IDs are too. The reference Gym derives them
 * from the tenant. A record that a tenant creates still gets an ID of that tenant.
 */
const SEED_NAMESPACE = 'linear-seed';
const VIEWER_ID = uuid(SEED_NAMESPACE, 'User', VIEWER.email);

export function* linearSeedRecords(): Generator<[string, string, StoredRecord]> {
	const orgId = uuid(SEED_NAMESPACE, 'Organization', ORG.urlKey);
	const teamId = uuid(SEED_NAMESPACE, 'Team', TEAM.key);
	yield [KIND.meta, 'org', { id: orgId, ...ORG, createdAt: SEED_TIMESTAMP }];
	yield [
		KIND.user,
		VIEWER_ID,
		{
			id: VIEWER_ID,
			name: VIEWER.name,
			displayName: VIEWER.name,
			email: VIEWER.email,
			admin: true,
			createdAt: SEED_TIMESTAMP,
		},
	];
	yield [
		KIND.team,
		teamId,
		{
			id: teamId,
			key: TEAM.key,
			name: TEAM.name,
			description: TEAM.description,
			private: false,
			issueCount: 0,
			createdAt: SEED_TIMESTAMP,
		},
	];
	for (const [position, state] of STATES.entries()) {
		const stateId = uuid(SEED_NAMESPACE, 'WorkflowState', TEAM.key, state.name);
		yield [KIND.state, stateId, { id: stateId, teamId, position, ...state }];
	}
	const labelId = uuid(SEED_NAMESPACE, 'IssueLabel', LABEL.name);
	yield [KIND.label, labelId, { id: labelId, ...LABEL, createdAt: SEED_TIMESTAMP }];
}

/** The issues in the order of creation, and the ID of each identifier (for example `ENG-1`). */
export interface IssueIndex {
	order: string[];
	position: Map<string, number>;
	byIdentifier: Map<string, string>;
}

export function issueIndex(context: ServiceContext): IssueIndex {
	return context.store.index<IssueIndex>('linear.issues', () => ({
		order: [],
		position: new Map(),
		byIdentifier: new Map(),
	}));
}

/** Records a new issue in the index. The issue is already in the store. */
export function indexIssue(context: ServiceContext, issue: StoredRecord) {
	const index = issueIndex(context);
	index.position.set(String(issue.id), index.order.length);
	index.order.push(String(issue.id));
	index.byIdentifier.set(String(issue.identifier), String(issue.id));
}

/** Removes a deleted issue from the index, so create and delete cycles do not grow it. */
export function unindexIssue(context: ServiceContext, issue: StoredRecord) {
	const index = issueIndex(context);
	const id = String(issue.id);
	const at = index.position.get(id);
	index.position.delete(id);
	index.byIdentifier.delete(String(issue.identifier));
	if (at === undefined) return;
	index.order.splice(at, 1);
	for (let position = at; position < index.order.length; position++) {
		index.position.set(index.order[position], position);
	}
}

/**
 * Issues, newest first, as the reference Gym lists them. The walk stops when `visit` returns `false`,
 * so a page costs the same for 10 issues and for 10,000.
 */
export function eachIssueNewestFirst(
	context: ServiceContext,
	visit: (issue: StoredRecord) => boolean,
	from?: number,
) {
	const { order } = issueIndex(context);
	for (let position = from ?? order.length - 1; position >= 0; position--) {
		const issue = context.store.get(KIND.issue, order[position]);
		if (issue && !visit(issue)) return;
	}
}

/** A team by ID, key or name. The key and the name ignore case. */
export function findTeam(context: ServiceContext, ref: string): StoredRecord | undefined {
	if (!ref) return undefined;
	const byId = context.store.get(KIND.team, ref);
	if (byId) return byId;
	const wanted = ref.toLowerCase();
	const teams = context.store.list(KIND.team);
	return (
		teams.find((team) => str(team.key).toLowerCase() === wanted) ??
		teams.find((team) => str(team.name).toLowerCase() === wanted)
	);
}

/** A user by ID, email, name or display name, or the viewer for `me`. */
export function findUser(context: ServiceContext, ref: string): StoredRecord | undefined {
	if (!ref) return undefined;
	if (ref === 'me') return viewer(context);
	const byId = context.store.get(KIND.user, ref);
	if (byId) return byId;
	const wanted = ref.toLowerCase();
	const users = context.store.list(KIND.user);
	for (const field of ['email', 'name', 'displayName']) {
		const user = users.find((candidate) => str(candidate[field]).toLowerCase() === wanted);
		if (user) return user;
	}
	return undefined;
}

/** An issue by ID or identifier. Both ignore case, as a UUID does. */
export function findIssue(context: ServiceContext, ref: string): StoredRecord | undefined {
	if (!ref) return undefined;
	const byId = context.store.get(KIND.issue, ref.toLowerCase());
	if (byId) return byId;
	const id = issueIndex(context).byIdentifier.get(ref.toUpperCase());
	return id === undefined ? undefined : context.store.get(KIND.issue, id);
}

/**
 * A label by ID, or by name: a label of the team wins over a label of the workspace, as in the
 * reference Gym. `assignable` leaves out a label group, which an issue cannot carry.
 */
export function findLabelId(
	context: ServiceContext,
	teamId: unknown,
	ref: string,
	assignable: boolean,
): string | undefined {
	if (!ref) return undefined;
	let found: StoredRecord | undefined;
	const labels = context.store.list(KIND.label);
	for (let at = labels.length - 1; at >= 0; at--) {
		const label = labels[at];
		if (str(label.archivedAt)) continue;
		if (label.id === ref) {
			found = label;
			break;
		}
		if (str(label.name).toLowerCase() !== ref.toLowerCase()) continue;
		const ownTeam = str(label.teamId) !== '' && label.teamId === teamId;
		if (!ownTeam && (str(label.teamId) !== '' || found)) continue;
		found = label;
		if (ownTeam) break;
	}
	if (!found || (assignable && found.isGroup === true)) return undefined;
	return str(found.id);
}

export function viewer(context: ServiceContext): StoredRecord | undefined {
	return context.store.get(KIND.user, VIEWER_ID);
}

/** The state that a new issue of the team gets: its backlog state, or else its first state. */
export function defaultState(context: ServiceContext, teamId: unknown): StoredRecord | undefined {
	const states = context.store.list(KIND.state).filter((state) => state.teamId === teamId);
	return states.find((state) => state.type === 'backlog') ?? states[0];
}

/**
 * A new issue of a team, with the next number of the team. Nothing is saved: the caller fills its
 * fields, then saves it with `addIssue`.
 */
export function newIssue(
	context: ServiceContext,
	team: StoredRecord,
	creatorId: unknown,
	now: string,
): StoredRecord {
	const issueNumber = Number(team.issueCount ?? 0) + 1;
	return {
		id: uuid(context.tenantId, 'Issue', str(team.key), String(issueNumber)),
		identifier: `${str(team.key)}-${issueNumber}`,
		issueNumber,
		teamId: team.id,
		creatorId,
		projectId: '',
		labelIds: '',
		createdAt: now,
		updatedAt: now,
		archivedAt: '',
		dueDate: '',
		stateId: defaultState(context, team.id)?.id ?? '',
		assigneeId: '',
		title: '',
		description: '',
		priority: 0,
	};
}

/**
 * Saves a new issue from `newIssue`, with the issue count of its team, and indexes it. When the
 * issue does not fit, the team keeps its count, so the next issue gets the same number.
 */
export function addIssue(context: ServiceContext, issue: StoredRecord) {
	const teamId = str(issue.teamId);
	const team = context.store.get(KIND.team, teamId);
	if (!team) throw new Error(`The Linear world has no team ${teamId}.`);
	put(context, KIND.team, teamId, { ...team, issueCount: issue.issueNumber });
	try {
		put(context, KIND.issue, str(issue.id), issue);
	} catch (error) {
		put(context, KIND.team, teamId, team);
		throw error;
	}
	indexIssue(context, issue);
}

/** The page of an issue in Linear. */
export function issueUrl(context: ServiceContext, issue: StoredRecord): string {
	const urlKey = str(context.store.get(KIND.meta, 'org')?.urlKey);
	return `https://linear.app/${urlKey}/issue/${str(issue.identifier)}/${slug(str(issue.title), 60)}`;
}

/**
 * Lower case ASCII letters and digits, with a dash for each run of other bytes, as the reference Gym
 * builds URLs. The slug stops after `max` characters, and a dash before the
 * last letter can take it one past `max`, as there.
 */
export function slug(text: string, max: number): string {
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

export function textLimitError(
	{ limits }: ServiceContext,
	field: 'title' | 'description' | 'body',
	value: unknown,
): string | undefined {
	const max = {
		title: limits.maxLinearTitleBytes,
		description: limits.maxLinearDescriptionBytes,
		body: limits.maxLinearCommentBodyBytes,
	}[field];
	if (typeof value !== 'string' || Buffer.byteLength(value) <= max) return undefined;
	return `${field} is too long (${max} bytes at most)`;
}

export function str(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

/** A UUID derived from the tenant and the entity. The reference Gym uses a different hash. */
export function uuid(...parts: string[]): string {
	const hex = createHash('sha256').update(parts.join('\u0000')).digest('hex');
	const groups = [
		hex.slice(0, 8),
		hex.slice(8, 12),
		`4${hex.slice(13, 16)}`,
		`a${hex.slice(17, 20)}`,
	];
	return `${groups.join('-')}-${hex.slice(20, 32)}`;
}

export function put(context: ServiceContext, kind: string, key: string, record: StoredRecord) {
	if (!context.store.put(kind, key, record)) throw new CapacityExceededError();
}
