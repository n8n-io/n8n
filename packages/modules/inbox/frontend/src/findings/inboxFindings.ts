/**
 * DESIGN PREVIEW ONLY. NOT CONNECTED TO THE BACKEND.
 *
 * The Inbox as the one place for what self-healing and agent improvement produce. The new item
 * kinds here (better-model results, spend alerts, access requests, and sample workflow fixes) are
 * mock data, so the design can be reviewed on an instance without an Enterprise license.
 *
 * The preview shows only in a dev build, and only when you set this in the browser console:
 *   localStorage.setItem('N8N_DEV_INBOX_FINDINGS_PREVIEW', 'true')
 *
 * Note for the backend team: each kind needs its own inbox source (see inbox-source.registry.ts)
 * that also returns why the viewer got the item (reviewer, follower, Finance admin).
 */
import type { InboxItem, InboxState } from '@n8n/api-types';

export const INBOX_FINDINGS_PREVIEW_STORAGE_KEY = 'N8N_DEV_INBOX_FINDINGS_PREVIEW';

function readPreviewToggle(): boolean {
	if (!import.meta.env.DEV) return false;
	try {
		return globalThis.localStorage?.getItem(INBOX_FINDINGS_PREVIEW_STORAGE_KEY) === 'true';
	} catch {
		return false;
	}
}

export const SHOW_INBOX_FINDINGS_PREVIEW = readPreviewToggle();

/** The query of the Inbox that selects a preview item. */
export const FINDING_QUERY = 'finding';
/** The query of the Inbox that filters by project. */
export const PROJECT_FILTER_QUERY = 'project';
/** The query of the Inbox that filters by workflow or agent: `workflow:<name>` or `agent:<id>`. */
export const SOURCE_FILTER_QUERY = 'source';
/** The name of the agent in a `source=agent:<id>` link, for an agent that the mock does not know. */
export const SOURCE_NAME_QUERY = 'sourceName';
/** The model of now of the agent in a `source=agent:<id>` link, so the mock result names it. */
export const SOURCE_MODEL_QUERY = 'sourceModel';

/**
 * Named for what the user does with the item. `failure`: something broke and there is no fix yet
 * (no mock item yet). `fix`: a fix to review. `improvement`: a better model or prompt for an agent.
 * `spend`: a budget alert. `access`: an access request.
 */
export type InboxFindingKind = 'failure' | 'fix' | 'improvement' | 'spend' | 'access';

/** The query of the Improve tab that names the model row to highlight, from "Compare" in the Inbox. */
export const COMPARE_MODEL_QUERY = 'compareModel';
export type InboxFindingReason = 'reviewer' | 'follower' | 'financeAdmin' | 'projectAdmin';

export type InboxFindingSource =
	| { type: 'workflow'; id: string; name: string }
	| { type: 'agent'; id: string; name: string };

export interface InboxFinding {
	type: 'finding';
	kind: InboxFindingKind;
	id: string;
	state: InboxState;
	title: string;
	/** One or two sentences for the detail pane. */
	body: string;
	reason: InboxFindingReason;
	projectId: string;
	projectName: string;
	source?: InboxFindingSource;
	updatedAt: string;
	/** Spend alerts: the share of the budget used, 75 or 100. */
	percent?: 75 | 100;
	/** Better-model results: the numbers of now and of the better model. */
	models?: {
		now: { model: string; reached: string; cost: string; time: string };
		better: { model: string; reached: string; cost: string; time: string };
	};
	/** Improvements: the model that "Compare" highlights on the Improve tab of the agent. */
	compareModel?: string;
	/** Access requests: who asks. */
	requester?: string;
}

/**
 * The group of an open item. `needs`: the viewer must act (review a fix or an improvement, answer an
 * access request, a paused budget). `info`: items the viewer follows, the 75% spend alert, and later
 * changes applied without review.
 */
export type InboxOpenGroup = 'needs' | 'info';

export function openGroupOf(entry: InboxListEntry): InboxOpenGroup {
	if (!isFinding(entry)) return 'needs';
	if (entry.kind === 'spend') return entry.percent === 100 ? 'needs' : 'info';
	return entry.reason === 'follower' ? 'info' : 'needs';
}

/** A row in the Inbox list: a real item, or a preview item. */
export type InboxListEntry = InboxItem | InboxFinding;

export function isFinding(entry: InboxListEntry): entry is InboxFinding {
	return entry.type === 'finding';
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const support = { id: 'mock-project-support', name: 'Customer support' };
const finance = { id: 'mock-project-finance', name: 'Finance ops' };

/** "anthropic/claude-sonnet-5-5" to "Claude Sonnet 5.5", like the better model next to it. */
function modelLabel(model: string) {
	const words = (model.split('/').pop() ?? model).split('-');
	const version = [];
	while (words.length > 1 && /^\d+$/.test(words[words.length - 1])) version.unshift(words.pop());
	const name = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
	return version.length ? `${name} ${version.join('.')}` : name;
}

function betterModelFinding(
	agent: { id: string; name: string; model?: string },
	project: { id: string; name: string },
	id: string,
	minutes: number,
): InboxFinding {
	return {
		type: 'finding',
		kind: 'improvement',
		id,
		state: 'open',
		title: 'Claude Haiku 4.5 did better than now',
		body: 'A background check ran the examples of this agent with other models. Claude Haiku 4.5 reached more goals and costs less for each chat.',
		reason: 'reviewer',
		projectId: project.id,
		projectName: project.name,
		source: { type: 'agent', id: agent.id, name: agent.name },
		updatedAt: minutesAgo(minutes),
		compareModel: 'anthropic/claude-haiku-4-5',
		models: {
			now: {
				model: agent.model ? modelLabel(agent.model) : 'GPT-5',
				reached: '4 of 5',
				cost: '$0.021',
				time: '14s',
			},
			better: { model: 'Claude Haiku 4.5', reached: '5 of 5', cost: '$0.008', time: '9s' },
		},
	};
}

const MOCK_FINDINGS: InboxFinding[] = [
	{
		type: 'finding',
		kind: 'fix',
		id: 'mock-fix-1',
		state: 'open',
		title: 'Retry the Zendesk call when it times out',
		body: 'The workflow failed 6 times since Monday because the Zendesk API timed out. The fix adds a retry with a short wait before the call.',
		reason: 'reviewer',
		projectId: support.id,
		projectName: support.name,
		source: { type: 'workflow', id: 'mock-wf-1', name: 'Sync Zendesk tickets' },
		updatedAt: minutesAgo(12),
	},
	betterModelFinding({ id: 'mock-agent-1', name: 'Support triage' }, support, 'mock-better-1', 45),
	{
		type: 'finding',
		kind: 'spend',
		id: 'mock-spend-75',
		state: 'open',
		title: `${support.name} used 75% of budget`,
		body: 'Customer support used $75 of its $100 budget for December. At 100%, self-healing pauses until 1 January. Workflows keep running.',
		reason: 'financeAdmin',
		projectId: support.id,
		projectName: support.name,
		updatedAt: minutesAgo(90),
		percent: 75,
	},
	{
		type: 'finding',
		kind: 'fix',
		id: 'mock-fix-2',
		state: 'open',
		title: 'Map the new invoice date field',
		body: 'The payment provider renamed a field, so the invoice date was empty. The fix maps the new field name.',
		reason: 'follower',
		projectId: finance.id,
		projectName: finance.name,
		source: { type: 'workflow', id: 'mock-wf-2', name: 'Monthly invoice export' },
		updatedAt: minutesAgo(180),
	},
	{
		type: 'finding',
		kind: 'access',
		id: 'mock-access-1',
		state: 'open',
		title: 'Dana Kim asks for access to Finance ops',
		body: 'Dana wants to review self-healing fixes for the workflows in this project.',
		reason: 'projectAdmin',
		projectId: finance.id,
		projectName: finance.name,
		updatedAt: minutesAgo(300),
		requester: 'Dana Kim',
	},
	{
		type: 'finding',
		kind: 'spend',
		id: 'mock-spend-100',
		state: 'open',
		title: `Self-healing paused in ${finance.name}`,
		body: 'Finance ops used its $50 budget for this week. Self-healing pauses until Monday. Workflows keep running.',
		reason: 'financeAdmin',
		projectId: finance.id,
		projectName: finance.name,
		updatedAt: minutesAgo(26 * 60),
		percent: 100,
	},
	{
		type: 'finding',
		kind: 'fix',
		id: 'mock-fix-applied',
		state: 'open',
		title: 'Sam Lee applied a fix to skip empty rows',
		body: 'The CRM import stopped at empty rows in the sheet. Sam Lee reviewed the fix and applied it. Nothing for you to do.',
		reason: 'follower',
		projectId: support.id,
		projectName: support.name,
		source: { type: 'workflow', id: 'mock-wf-3', name: 'Import leads to CRM' },
		updatedAt: minutesAgo(8 * 60),
	},
	{
		type: 'finding',
		kind: 'improvement',
		id: 'mock-better-closed',
		state: 'closed',
		title: 'Gemini 2.5 Flash did better than now',
		body: 'Applied to the draft of the agent.',
		reason: 'reviewer',
		projectId: finance.id,
		projectName: finance.name,
		source: { type: 'agent', id: 'mock-agent-2', name: 'Expense checker' },
		updatedAt: minutesAgo(3 * 24 * 60),
	},
];

/**
 * The preview items. An agent that a link names (the Improve tab) gets a better-model result, so the
 * filtered Inbox and the count on the Improve tab agree for any real agent.
 */
export function inboxFindings(agent?: {
	id: string;
	name: string;
	projectId?: string;
	model?: string;
}) {
	if (!agent || MOCK_FINDINGS.some(({ source }) => source?.id === agent.id)) return MOCK_FINDINGS;
	const project = { id: agent.projectId ?? support.id, name: agent.projectId ? '' : support.name };
	return [betterModelFinding(agent, project, `mock-better-${agent.id}`, 5), ...MOCK_FINDINGS];
}

/**
 * The numbers of the model that "Compare" highlights, for an agent whose Improve tab has not tested
 * that model. The Improve tab then shows it as a preview row.
 */
export function comparePreview(model: string) {
	if (model !== 'anthropic/claude-haiku-4-5') return undefined;
	return {
		label: 'Claude Haiku 4.5',
		model,
		numbers: { reached: 5, total: 5, costUsd: 0.008, durationMs: 9000 },
		now: { reached: 4, total: 5, costUsd: 0.021, durationMs: 14000 },
	};
}

/** The open preview items of one agent, for the link on its Improve tab. */
export function openFindingsForAgent(agent: { id: string; name: string; projectId?: string }) {
	return inboxFindings(agent).filter(
		({ state, source }) => state === 'open' && source?.type === 'agent' && source.id === agent.id,
	).length;
}

/** The value of the `source` filter for one item. */
export function sourceKey(entry: InboxListEntry): string | undefined {
	// A workflow review has the name of its workflow only, so workflows match by name.
	if (isFinding(entry)) {
		if (!entry.source) return undefined;
		return entry.source.type === 'agent'
			? `agent:${entry.source.id}`
			: `workflow:${entry.source.name}`;
	}
	if (entry.type === 'promotion_review' || !entry.workflowName) return undefined;
	return `workflow:${entry.workflowName}`;
}

export function sourceLabel(
	entry: InboxListEntry,
): { icon: 'workflow' | 'bot'; name: string } | undefined {
	if (isFinding(entry)) {
		return entry.source
			? { icon: entry.source.type === 'agent' ? 'bot' : 'workflow', name: entry.source.name }
			: undefined;
	}
	if (entry.type === 'promotion_review' || !entry.workflowName) return undefined;
	return { icon: 'workflow', name: entry.workflowName };
}

export function projectIdOf(entry: InboxListEntry): string | undefined {
	return 'projectId' in entry && typeof entry.projectId === 'string' ? entry.projectId : undefined;
}

/** Why the viewer got a real item. Preview items carry their own reason. */
export function reasonOf(
	entry: InboxListEntry,
	section: string,
): InboxFindingReason | 'author' | 'approver' {
	if (isFinding(entry)) return entry.reason;
	if (entry.type === 'promotion_review') return 'approver';
	if (entry.type === 'workflow_review' && section === 'authored') return 'author';
	return 'reviewer';
}

/** The kinds that can also go to Slack. */
export type SlackRuleKind = 'fix' | 'improvement' | 'spend';
export type SlackRuleScope = 'source' | 'project' | 'all';

/** "Get fixes like this in Slack": one kind, for one workflow or agent, one project, or all. */
export interface SlackRule {
	id: string;
	kind: SlackRuleKind;
	scope: SlackRuleScope;
	/** The workflow or agent name (scope `source`), or the project name (scope `project`). */
	name?: string;
	/** The workflow or agent (`source`) or project (`project`) id, to find the rule again. */
	targetId?: string;
	/** `source` rules only: a workflow or an agent, for the wording. */
	sourceType?: 'workflow' | 'agent';
}

export type NotificationPreferences = {
	email: boolean;
	slackConnected: boolean;
	/** `digest` is the daily digest. */
	followed: 'every' | 'digest' | 'weekly';
	slackRules: SlackRule[];
};

const PREFERENCES_STORAGE_KEY = 'N8N_DEV_INBOX_FINDINGS_PREFERENCES';

export function loadPreferences(): NotificationPreferences {
	const fallback: NotificationPreferences = {
		email: true,
		slackConnected: false,
		followed: 'every',
		slackRules: [],
	};
	try {
		const saved = globalThis.localStorage?.getItem(PREFERENCES_STORAGE_KEY);
		return saved
			? { ...fallback, ...(JSON.parse(saved) as Partial<NotificationPreferences>) }
			: fallback;
	} catch {
		return fallback;
	}
}

export function savePreferences(preferences: NotificationPreferences) {
	try {
		globalThis.localStorage?.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
	} catch {
		// A preview without storage keeps the choice until reload.
	}
}
