import {
	MCP_SERVER_EVENT_NAME_MAX_LENGTH,
	mcpServerEventFiltersSchema,
	mcpServerEventNameSchema,
	mcpServerEventPayloadSchema,
	type McpServerEventFilter,
	type McpServerEventPayload,
	type McpServerEventSource,
	type McpServerPerson,
} from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';
import type { SlotNodeTypeIconProps } from '@n8n/frontend-module-sdk';

import { MCP_SERVER_EVENT_EXCLUDED_TRIGGER_TYPES } from '../mcp-servers.constants';

type NodeTypeDescription = NonNullable<SlotNodeTypeIconProps['nodeType']>;

/** The icon of an event type, by the place its occurrences come from. */
export const EVENT_SOURCE_ICONS: Record<McpServerEventSource, IconName> = {
	trigger: 'zap',
	workflow: 'workflow',
	builtin: 'n8n',
};

/** The verb of the default event name for the trigger nodes that have a clear one. */
const DEFAULT_EVENT_VERBS: Record<string, string> = {
	formTrigger: 'submitted',
	scheduleTrigger: 'fired',
	cron: 'fired',
	interval: 'fired',
};

/**
 * The default name of the event type of a trigger node, for example `webhook.received` for
 * `n8n-nodes-base.webhook`. A name that the server has already gets a number at its end.
 */
export function defaultEventName(nodeTypeName: string, taken: ReadonlySet<string>): string {
	const short = nodeTypeName.slice(nodeTypeName.lastIndexOf('.') + 1);
	const verb = DEFAULT_EVENT_VERBS[short] ?? 'received';
	const subject =
		short
			.replace(/Trigger$/, '')
			.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^_+|_+$/g, '') || 'trigger';

	for (let attempt = 1; attempt < 100; attempt++) {
		const suffix = attempt === 1 ? `.${verb}` : `.${verb}_${attempt}`;
		const name = `${subject.slice(0, MCP_SERVER_EVENT_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
		if (!taken.has(name)) return name;
	}
	return `${subject}.${verb}`;
}

/** Why the server would refuse the name of a new event type. `null` for a good name. */
export function eventNameError(
	name: string,
	taken: ReadonlySet<string>,
): 'invalid' | 'taken' | null {
	if (!mcpServerEventNameSchema.safeParse(name).success) return 'invalid';
	return taken.has(name.trim()) ? 'taken' : null;
}

export function latestNodeTypeVersion(version: number | number[]): number {
	return Array.isArray(version) ? Math.max(...version) : version;
}

/** The trigger nodes that most event types start from. The list shows them first, in this order. */
const COMMON_TRIGGER_TYPES = [
	'n8n-nodes-base.webhook',
	'n8n-nodes-base.formTrigger',
	'n8n-nodes-base.scheduleTrigger',
];

/**
 * The trigger nodes that can be the source of an event type: one entry for each node type, at its
 * latest version. The common trigger nodes come first, then the others in name order.
 */
export function eventTriggerNodeTypes(nodeTypes: NodeTypeDescription[]): NodeTypeDescription[] {
	const latest = new Map<string, NodeTypeDescription>();
	for (const nodeType of nodeTypes) {
		if (!nodeType.group.includes('trigger') || nodeType.hidden) continue;
		if (MCP_SERVER_EVENT_EXCLUDED_TRIGGER_TYPES.includes(nodeType.name)) continue;
		const known = latest.get(nodeType.name);
		if (!known || latestNodeTypeVersion(nodeType.version) > latestNodeTypeVersion(known.version)) {
			latest.set(nodeType.name, nodeType);
		}
	}
	const rank = (nodeType: NodeTypeDescription) => {
		const index = COMMON_TRIGGER_TYPES.indexOf(nodeType.name);
		return index === -1 ? COMMON_TRIGGER_TYPES.length : index;
	};
	return [...latest.values()].sort(
		(a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName),
	);
}

export type EventPayloadParseResult =
	| { ok: true; value: McpServerEventPayload | null }
	| { ok: false };

/** Reads the text of a payload field. No text gives `null`. Only a JSON object is a payload. */
export function parseEventPayload(text: string): EventPayloadParseResult {
	if (text.trim() === '') return { ok: true, value: null };
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
			return { ok: false };
		}
		const result = mcpServerEventPayloadSchema.safeParse(parsed);
		return result.success ? { ok: true, value: result.data } : { ok: false };
	} catch {
		return { ok: false };
	}
}

export function formatEventPayload(payload: McpServerEventPayload | null | undefined): string {
	return payload ? JSON.stringify(payload, null, 2) : '';
}

export type JsonTokenKind = 'key' | 'string' | 'number' | 'literal' | 'plain';

export interface JsonToken {
	text: string;
	kind: JsonTokenKind;
}

const JSON_TOKEN =
	/("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Splits JSON text into the parts that the event log shows in different colors. */
export function jsonTokens(text: string): JsonToken[] {
	const tokens: JsonToken[] = [];
	let last = 0;
	for (const match of text.matchAll(JSON_TOKEN)) {
		if (match.index > last) tokens.push({ text: text.slice(last, match.index), kind: 'plain' });
		if (match[1] !== undefined) {
			tokens.push({ text: match[1], kind: match[2] === undefined ? 'string' : 'key' });
			if (match[2] !== undefined) tokens.push({ text: match[2], kind: 'plain' });
		} else {
			tokens.push({ text: match[0], kind: /^[tfn]/.test(match[0]) ? 'literal' : 'number' });
		}
		last = match.index + match[0].length;
	}
	if (last < text.length) tokens.push({ text: text.slice(last), kind: 'plain' });
	return tokens;
}

/**
 * The URL of a JSON string token, when its value is one `http` or `https` URL and no other text.
 * `text` is the token with its quotes, as `jsonTokens` gives it.
 */
export function jsonStringUrl(text: string): string | null {
	try {
		const value: unknown = JSON.parse(text);
		if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value)) return null;
		const { protocol } = new URL(value);
		return protocol === 'http:' || protocol === 'https:' ? value : null;
	} catch {
		return null;
	}
}

/** One row of the filters editor. `options` is the text of the field, with commas between values. */
export interface EventFilterDraft {
	key: number;
	name: string;
	description: string;
	options: string;
}

export type EventFilterDraftError = 'invalidName' | 'duplicateName' | 'invalidOptions';

let nextDraftKey = 0;

export function emptyFilterDraft(): EventFilterDraft {
	return { key: nextDraftKey++, name: '', description: '', options: '' };
}

export function toFilterDrafts(filters: McpServerEventFilter[]): EventFilterDraft[] {
	return filters.map((filter) => ({
		key: nextDraftKey++,
		name: filter.name,
		description: filter.description,
		options: (filter.options ?? []).join(', '),
	}));
}

function isBlankDraft(draft: EventFilterDraft): boolean {
	return draft.name.trim() === '' && draft.description.trim() === '' && draft.options.trim() === '';
}

function toFilter(draft: EventFilterDraft): McpServerEventFilter {
	const options = draft.options
		.split(',')
		.map((option) => option.trim())
		.filter((option) => option !== '');
	return {
		name: draft.name.trim(),
		description: draft.description.trim(),
		...(options.length > 0 ? { options } : {}),
	};
}

/** The filters of the editor rows. A row with no text in it does not count. */
export function fromFilterDrafts(drafts: EventFilterDraft[]): McpServerEventFilter[] {
	return drafts.filter((draft) => !isBlankDraft(draft)).map(toFilter);
}

/** The error of each editor row that the server would refuse, by the key of the row. */
export function filterDraftErrors(
	drafts: EventFilterDraft[],
): Record<number, EventFilterDraftError> {
	const errors: Record<number, EventFilterDraftError> = {};
	const seen = new Set<string>();
	for (const draft of drafts) {
		if (isBlankDraft(draft)) continue;
		const filter = toFilter(draft);
		const result = mcpServerEventFiltersSchema.safeParse([filter]);
		if (!result.success) {
			errors[draft.key] = result.error.issues.some((issue) => issue.path.includes('options'))
				? 'invalidOptions'
				: 'invalidName';
		} else if (seen.has(filter.name)) {
			errors[draft.key] = 'duplicateName';
		}
		seen.add(filter.name);
	}
	return errors;
}

/** The name of a person, then the email address, then the fallback text. */
export function personDisplayName(person: McpServerPerson | null, fallback: string): string {
	if (!person) return fallback;
	const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
	return name || person.email || fallback;
}
