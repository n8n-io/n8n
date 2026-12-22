import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	type McpServerChangeset,
	type McpServerChangesetCapability,
} from '@n8n/api-types';
import { i18n } from '@n8n/i18n';

type SummaryItem = Pick<McpServerChangesetCapability, 'change' | 'name' | 'previousName'>;
type Change = SummaryItem['change'];

/** The order also breaks a tie between two groups of the same size. */
const CHANGE_ORDER: Change[] = ['added', 'removed', 'changed'];

const NAME_KEYS = {
	added: 'mcpServers.publish.name.add',
	removed: 'mcpServers.publish.name.remove',
	changed: 'mcpServers.publish.name.change',
} as const;

const DESCRIPTION_KEYS = {
	added: 'mcpServers.publish.description.added',
	changed: 'mcpServers.publish.description.changed',
	removed: 'mcpServers.publish.description.removed',
} as const;

function groupByChange(changeset: McpServerChangeset) {
	const groups: Record<Change, SummaryItem[]> = {
		added: [],
		removed: [],
		changed: [],
	};
	for (const capability of changeset.capabilities) groups[capability.change].push(capability);
	for (const { name, change } of changeset.appChanges ?? []) {
		groups[change].push({
			name: i18n.baseText('mcpServers.publish.name.app', { interpolate: { name } }),
			change,
			previousName: null,
		});
	}
	return groups;
}

/** A field differs only after the first publish. Before it, `published` is `null`. */
function fieldChanged(field: McpServerChangeset['name']) {
	return field.published !== null && field.published !== field.draft;
}

/** "a", "a and b", or "a and 2 more". */
function shortList(names: string[]) {
	const [first, second] = names;
	if (names.length === 1) return first;
	if (names.length === 2) {
		return i18n.baseText('mcpServers.publish.name.two', { interpolate: { first, second } });
	}
	return i18n.baseText('mcpServers.publish.name.more', {
		interpolate: { first, count: String(names.length - 1) },
	});
}

/**
 * Suggests a version name from the largest change, with no AI call. The rule:
 * 1. The capability group with the most items: added, removed, or changed. A tie goes to the
 *    first group in that order.
 * 2. With no capability change: the URL, then the server name, then the server description.
 * 3. With no change at all: "First version" before the first publish, else "Update server".
 */
export function suggestVersionName(changeset: McpServerChangeset): string {
	const groups = groupByChange(changeset);
	let largest: Change | null = null;
	for (const change of CHANGE_ORDER) {
		if (groups[change].length > (largest ? groups[largest].length : 0)) largest = change;
	}

	let name: string;
	if (largest) {
		name = i18n.baseText(NAME_KEYS[largest], {
			interpolate: { items: shortList(groups[largest].map((capability) => capability.name)) },
		});
	} else if (fieldChanged(changeset.slug)) {
		name = i18n.baseText('mcpServers.publish.name.url', {
			interpolate: { slug: changeset.slug.draft },
		});
	} else if (fieldChanged(changeset.name)) {
		name = i18n.baseText('mcpServers.publish.name.rename', {
			interpolate: { name: changeset.name.draft },
		});
	} else if (fieldChanged(changeset.description)) {
		name = i18n.baseText('mcpServers.publish.name.description');
	} else if (changeset.publishedVersionNumber === null) {
		name = i18n.baseText('mcpServers.publish.name.first');
	} else {
		name = i18n.baseText('mcpServers.publish.name.none');
	}
	return name.slice(0, MCP_SERVER_VERSION_NAME_MAX_LENGTH);
}

function describeCapability(capability: SummaryItem) {
	if (
		capability.change === 'changed' &&
		capability.previousName !== null &&
		capability.previousName !== capability.name
	) {
		return i18n.baseText('mcpServers.publish.description.renamedItem', {
			interpolate: { name: capability.name, previousName: capability.previousName },
		});
	}
	return capability.name;
}

/**
 * Suggests a version description with one line for each type of change, with no AI call.
 * Before the first publish, every capability is added, so the description lists all of them.
 */
export function suggestVersionDescription(changeset: McpServerChangeset): string {
	const groups = groupByChange(changeset);
	const lines: string[] = [];
	for (const change of ['added', 'changed', 'removed'] as const) {
		if (groups[change].length === 0) continue;
		lines.push(
			i18n.baseText(DESCRIPTION_KEYS[change], {
				interpolate: { items: groups[change].map(describeCapability).join(', ') },
			}),
		);
	}
	if (fieldChanged(changeset.name)) {
		lines.push(
			i18n.baseText('mcpServers.publish.description.name', {
				interpolate: { published: changeset.name.published ?? '', draft: changeset.name.draft },
			}),
		);
	}
	if (fieldChanged(changeset.slug)) {
		lines.push(
			i18n.baseText('mcpServers.publish.description.url', {
				interpolate: { published: changeset.slug.published ?? '', draft: changeset.slug.draft },
			}),
		);
	}
	if (fieldChanged(changeset.description)) {
		lines.push(i18n.baseText('mcpServers.publish.description.description'));
	}
	return lines.join('\n').slice(0, MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH);
}
