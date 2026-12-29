import type { IconName } from '@n8n/design-system';
import { i18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';

import { TOOL_CALL_STATE } from '@/features/ai/shared/agentsChat/constants';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

export interface AgentHeldAction {
	actionId: string;
	toolName: string;
	appName: string;
	actionLabel: string;
	target?: string;
	input?: unknown;
	icon: IconName;
	/** Node type of a known app, such as `n8n-nodes-base.gmail`. Used only to show its icon. */
	nodeType?: string;
}

const KNOWN_APP_NODE_TYPES: ReadonlyArray<{ pattern: RegExp; name: string; nodeType: string }> = [
	{ pattern: /\bgmail\b/, name: 'Gmail', nodeType: 'n8n-nodes-base.gmail' },
	{ pattern: /\boutlook\b/, name: 'Outlook', nodeType: 'n8n-nodes-base.microsoftOutlook' },
	{ pattern: /\bslack\b/, name: 'Slack', nodeType: 'n8n-nodes-base.slack' },
	{ pattern: /\bdiscord\b/, name: 'Discord', nodeType: 'n8n-nodes-base.discord' },
	{ pattern: /\bteams\b/, name: 'Microsoft Teams', nodeType: 'n8n-nodes-base.microsoftTeams' },
	{ pattern: /\btelegram\b/, name: 'Telegram', nodeType: 'n8n-nodes-base.telegram' },
	{ pattern: /\blinear\b/, name: 'Linear', nodeType: 'n8n-nodes-base.linear' },
	{ pattern: /\bjira\b/, name: 'Jira', nodeType: 'n8n-nodes-base.jira' },
	{ pattern: /\bgithub\b/, name: 'GitHub', nodeType: 'n8n-nodes-base.github' },
	{ pattern: /\bhubspot\b/, name: 'HubSpot', nodeType: 'n8n-nodes-base.hubspot' },
	{ pattern: /\bnotion\b/, name: 'Notion', nodeType: 'n8n-nodes-base.notion' },
	{ pattern: /\bairtable\b/, name: 'Airtable', nodeType: 'n8n-nodes-base.airtable' },
	{
		pattern: /\bgoogle ?sheets?\b/,
		name: 'Google Sheets',
		nodeType: 'n8n-nodes-base.googleSheets',
	},
	{
		pattern: /\bgoogle ?calendar\b/,
		name: 'Google Calendar',
		nodeType: 'n8n-nodes-base.googleCalendar',
	},
	{
		pattern: /\bgoogle ?drive\b/,
		name: 'Google Drive',
		nodeType: 'n8n-nodes-base.googleDrive',
	},
];

function normalizeToolName(toolName: string): string {
	return toolName
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[_:-]+/g, ' ')
		.toLowerCase();
}

function inferKnownApp(toolName: string) {
	const normalized = normalizeToolName(toolName);
	return KNOWN_APP_NODE_TYPES.find(({ pattern }) => pattern.test(normalized));
}

function isVerb(word: string): boolean {
	return TITLE_VERBS.has(word.toLowerCase());
}

function startsWithVerb(label: string): boolean {
	return isVerb(label.split(' ')[0] ?? '');
}

const TARGET_KEYS = [
	'channel',
	'channelName',
	'to',
	'recipient',
	'email',
	'issueId',
	'issue',
	'identifier',
	'project',
	'team',
	'title',
	'subject',
	'sheet',
	'table',
	'database',
	'repository',
	'repo',
	'url',
	'id',
] as const;

function titleCase(value: string): string {
	return value
		.replace(/[_-]+/g, ' ')
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.trim()
		.replace(/\b\w/g, (char) => char.toUpperCase());
}

function sentenceCase(value: string): string {
	const words = value
		.replace(/[_-]+/g, ' ')
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.trim()
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

const ACTION_VERBS: ReadonlySet<string> = new Set([
	'send',
	'post',
	'reply',
	'forward',
	'notify',
	'edit',
	'update',
	'modify',
	'rename',
	'delete',
	'remove',
	'archive',
	'create',
	'add',
	'append',
	'insert',
	'set',
]);

/**
 * The number of leading words that name a known app, such as 2 for `microsoft teams`.
 * Returns the full count when the app pattern does not match a leading run of words.
 */
function knownAppWordCount(words: readonly string[], appPattern: RegExp): number {
	for (let count = 1; count <= words.length; count++) {
		if (appPattern.test(words.slice(0, count).join(' ').toLowerCase())) return count;
	}
	return words.length;
}

function inferAppAndAction(
	fullToolName: string,
	knownAppPattern?: RegExp,
): { appName: string; actionLabel: string } {
	// MCP tools carry an `mcp_` prefix before the server name. It is not the app.
	const toolName = fullToolName.replace(/^mcp_+(?=[^_])/i, '');
	// MCP or prefixed names: e.g. "linear__create_issue", "slack:post_message", "gmail_send_email"
	const doubleSep = toolName.split(/__|::|:/);
	if (doubleSep.length >= 2) {
		const [app, ...rest] = doubleSep;
		return {
			appName: titleCase(app),
			actionLabel: sentenceCase(rest.join(' ')),
		};
	}

	const parts = toolName.split('_').filter(Boolean);
	// A name that starts with a verb, such as `edit_message`, has no app. Keep the verb.
	if (parts.length >= 2 && ACTION_VERBS.has(parts[0].toLowerCase())) {
		return { appName: titleCase(toolName), actionLabel: sentenceCase(toolName) };
	}
	// An app name can have more than one word, such as `microsoft_teams_send_message`.
	// Every word before the first verb is the app, unless a known app covers fewer of them.
	// The other words name the object, as in `hubspot_contact_create`: they go after the verb.
	const verbIndex = parts.findIndex((part, index) => index > 0 && isVerb(part));
	if (verbIndex > 0) {
		const beforeVerb = parts.slice(0, verbIndex);
		const appWordCount = knownAppPattern
			? knownAppWordCount(beforeVerb, knownAppPattern)
			: beforeVerb.length;
		const [verb, ...afterVerb] = parts.slice(verbIndex);
		return {
			appName: titleCase(beforeVerb.slice(0, appWordCount).join(' ')),
			actionLabel: sentenceCase([verb, ...beforeVerb.slice(appWordCount), ...afterVerb].join(' ')),
		};
	}
	if (parts.length >= 2) {
		const [app, ...rest] = parts;
		return {
			appName: titleCase(app),
			actionLabel: sentenceCase(rest.join(' ')),
		};
	}

	const formatted = titleCase(toolName);
	return { appName: formatted, actionLabel: formatted };
}

function inferAppIcon(appName: string, toolName: string): IconName {
	const haystack = `${appName} ${toolName}`.toLowerCase();
	if (haystack.includes('mail') || haystack.includes('email') || haystack.includes('gmail')) {
		return 'mail';
	}
	if (
		haystack.includes('slack') ||
		haystack.includes('chat') ||
		haystack.includes('message') ||
		haystack.includes('telegram') ||
		haystack.includes('discord')
	) {
		return 'message-square';
	}
	if (
		haystack.includes('linear') ||
		haystack.includes('jira') ||
		haystack.includes('issue') ||
		haystack.includes('task') ||
		haystack.includes('ticket')
	) {
		return 'check-square';
	}
	if (haystack.includes('calendar') || haystack.includes('event') || haystack.includes('meeting')) {
		return 'calendar';
	}
	if (
		haystack.includes('sheet') ||
		haystack.includes('database') ||
		haystack.includes('postgres') ||
		haystack.includes('airtable') ||
		haystack.includes('notion')
	) {
		return 'database';
	}
	if (haystack.includes('http') || haystack.includes('webhook') || haystack.includes('web')) {
		return 'globe';
	}
	return 'send';
}

function extractTarget(input: unknown, fallbackSummary?: string): string | undefined {
	if (isRecord(input)) {
		for (const key of TARGET_KEYS) {
			const value = input[key];
			if (typeof value === 'string' && value.trim().length > 0) {
				return value.trim();
			}
			if (typeof value === 'number') {
				return String(value);
			}
		}
	}
	if (fallbackSummary && fallbackSummary.trim().length > 0) {
		return fallbackSummary.trim();
	}
	return undefined;
}

/**
 * A tool call is a held write when the simulation reported `world_write` evidence
 * (a send or change held in the simulated world rather than executed in real apps).
 * A call that threw keeps its evidence, but the backend holds no action for it.
 */
export function isHeldWriteToolCall(toolCall: ToolCall): boolean {
	if (toolCall.state !== TOOL_CALL_STATE.DONE) return false;
	const simulation = toolCall.simulation;
	if (!simulation || simulation.route === 'blocked') return false;
	return simulation.evidence?.includes('world_write') === true;
}

export function extractHeldActions(toolCalls: readonly ToolCall[]): AgentHeldAction[] {
	return toolCalls.filter(isHeldWriteToolCall).map((toolCall) => {
		const knownApp = inferKnownApp(toolCall.tool);
		const { appName: inferredAppName, actionLabel } = inferAppAndAction(
			toolCall.tool,
			knownApp?.pattern,
		);
		const appName = knownApp?.name ?? inferredAppName;
		return {
			actionId: toolCall.toolCallId,
			toolName: toolCall.tool,
			appName,
			actionLabel,
			target: extractTarget(toolCall.input, toolCall.displaySummary),
			input: toolCall.input,
			icon: inferAppIcon(appName, toolCall.tool),
			...(knownApp ? { nodeType: knownApp.nodeType } : {}),
		};
	});
}

/**
 * One row per action, with its verb so a delete reads apart from a create: `Linear: Delete issue`.
 */
export function heldActionRowLabel(action: AgentHeldAction): string {
	// A tool named after its app (`github`) or a verb alone (`edit_message`) has one name to show.
	if (action.actionLabel.toLowerCase() === action.appName.toLowerCase()) return action.appName;
	return i18n.baseText('agents.testRun.holdReplay.actionRow', {
		interpolate: { app: action.appName, action: action.actionLabel },
	});
}

export type HeldActionTargetKind = 'issue' | 'channel' | 'recipient' | 'sheet';

export interface HeldActionTarget {
	kind: HeldActionTargetKind;
	text: string;
	/** The row of a sheet target, when the action names one. */
	row?: string;
}

const TITLE_VERBS: ReadonlySet<string> = new Set([
	...ACTION_VERBS,
	'assign',
	'cancel',
	'close',
	'comment',
	'complete',
	'invite',
	'move',
	'publish',
	'reopen',
	'schedule',
	'share',
	'submit',
	'upload',
]);

const ISSUE_KEY_KEYS = ['issueKey', 'issueId', 'issue', 'identifier', 'key', 'ticket', 'ticketId'];
// Not `number`: SMS and phone tools use it for a phone number.
const ISSUE_NUMBER_KEYS = ['issueNumber'];
const CHANNEL_KEYS = ['channel', 'channelName', 'channelId'];
const RECIPIENT_KEYS = ['to', 'recipient', 'recipients', 'sendTo', 'toEmail'];
const SHEET_KEYS = ['sheetName', 'sheet', 'tab', 'tableName', 'table'];
const ROW_KEYS = ['rowNumber', 'row', 'rowIndex', 'rowId'];

const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;
/**
 * Slack channel names are lowercase and have a letter. Channel IDs, such as `C0123ABC`
 * in Slack or `1234567890` in Discord, do not get a `#`.
 */
const CHANNEL_NAME_PATTERN = /^(?=[a-z0-9._-]*[a-z])[a-z0-9][a-z0-9._-]*$/;

/** A plain value, or the shown value of a resource locator, such as `{ value, cachedResultName }`. */
function readText(value: unknown): string | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value === 'string') return value.trim() || undefined;
	if (isRecord(value)) {
		return readText(value.cachedResultName) ?? readText(value.value);
	}
	return undefined;
}

function firstText(input: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const text = readText(input[key]);
		if (text) return text;
	}
	return undefined;
}

function readRecipients(input: Record<string, unknown>): string | undefined {
	for (const key of RECIPIENT_KEYS) {
		const value = input[key];
		const list = Array.isArray(value)
			? value.map(readText).filter((item): item is string => Boolean(item))
			: (readText(value)
					?.split(',')
					.map((item) => item.trim())
					.filter(Boolean) ?? []);
		if (list.length === 0) continue;
		if (list.length === 1) return list[0];
		return i18n.baseText('agents.testRun.holdReplay.targetMore', {
			interpolate: { first: list[0], count: String(list.length - 1) },
		});
	}
	return undefined;
}

/**
 * The object that an action changes, from the tool arguments: an issue key, a channel,
 * a recipient, or a sheet and row. Returns nothing when the arguments name none of these.
 */
export function heldActionTarget(input: unknown): HeldActionTarget | undefined {
	if (!isRecord(input)) return undefined;

	for (const key of ISSUE_KEY_KEYS) {
		const text = readText(input[key]);
		if (text && ISSUE_KEY_PATTERN.test(text)) return { kind: 'issue', text };
	}
	const issueNumber = firstText(input, ISSUE_NUMBER_KEYS);
	if (issueNumber && /^\d+$/.test(issueNumber)) return { kind: 'issue', text: `#${issueNumber}` };

	const channel = firstText(input, CHANNEL_KEYS);
	if (channel) {
		const text = CHANNEL_NAME_PATTERN.test(channel) ? `#${channel}` : channel;
		return { kind: 'channel', text };
	}

	const recipients = readRecipients(input);
	if (recipients) return { kind: 'recipient', text: recipients };

	const sheet = firstText(input, SHEET_KEYS);
	if (sheet) {
		const row = firstText(input, ROW_KEYS);
		return row ? { kind: 'sheet', text: sheet, row } : { kind: 'sheet', text: sheet };
	}

	return undefined;
}

/** The target that the title names. A title needs a verb to put the target after. */
function titleTarget(action: AgentHeldAction): HeldActionTarget | undefined {
	if (!startsWithVerb(action.actionLabel)) return undefined;
	return heldActionTarget(action.input);
}

/** True when `heldActionTitle` names the target, so a caller need not show it again. */
export function heldActionTitleNamesTarget(action: AgentHeldAction): boolean {
	return titleTarget(action) !== undefined;
}

/**
 * Names an action by its verb, object and target, such as `Update issue BILL-482`.
 * Falls back to `heldActionRowLabel` when the action has no verb or no known target.
 */
export function heldActionTitle(action: AgentHeldAction): string {
	const target = titleTarget(action);
	if (!target) return heldActionRowLabel(action);

	const interpolate = { action: action.actionLabel, target: target.text };
	switch (target.kind) {
		case 'issue':
			return i18n.baseText('agents.testRun.holdReplay.actionTitle.issue', { interpolate });
		case 'channel':
			return i18n.baseText('agents.testRun.holdReplay.actionTitle.channel', { interpolate });
		case 'recipient':
			return i18n.baseText('agents.testRun.holdReplay.actionTitle.recipient', { interpolate });
		case 'sheet':
			return target.row
				? i18n.baseText('agents.testRun.holdReplay.actionTitle.sheetRow', {
						interpolate: { ...interpolate, row: target.row },
					})
				: i18n.baseText('agents.testRun.holdReplay.actionTitle.sheet', { interpolate });
	}
}

export function formatPreviewEntries(input: unknown): Array<{ key: string; value: string }> {
	if (!isRecord(input)) {
		if (input === undefined || input === null) return [];
		const key = i18n.baseText('agents.testRun.holdReplay.previewInputKey');
		return [{ key, value: typeof input === 'string' ? input : JSON.stringify(input) }];
	}
	return Object.entries(input)
		.filter(([, value]) => value !== undefined && value !== null && value !== '')
		.map(([key, value]) => ({
			key: titleCase(key),
			value: typeof value === 'string' ? value : JSON.stringify(value),
		}));
}

export function formatCommitTime(isoTimestamp: string): string {
	const date = new Date(isoTimestamp);
	if (Number.isNaN(date.getTime())) return '';
	const hours = String(date.getHours()).padStart(2, '0');
	const minutes = String(date.getMinutes()).padStart(2, '0');
	return `${hours}:${minutes}`;
}
