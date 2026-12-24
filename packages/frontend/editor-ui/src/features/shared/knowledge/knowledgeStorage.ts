import type { useI18n } from '@n8n/i18n';

/** Share of the limit from which the editor warns that storage is running out. */
export const KNOWLEDGE_STORAGE_NEAR_LIMIT_RATIO = 0.9;

/** `ok`: room left. `near`: close to or at the limit, still usable. `over`: above the limit. */
export type KnowledgeStorageState = 'ok' | 'near' | 'over';

/** The storage that an agent uses across its files and collections. */
export interface KnowledgeStorageSummary {
	state: KnowledgeStorageState;
	ownBytes: number;
	collectionsBytes: number;
	usedBytes: number;
	limitBytes: number;
	availableBytes: number;
}

export function getKnowledgeStorageState(
	usedBytes: number,
	limitBytes: number,
): KnowledgeStorageState {
	if (usedBytes > limitBytes) return 'over';
	return usedBytes >= limitBytes * KNOWLEDGE_STORAGE_NEAR_LIMIT_RATIO ? 'near' : 'ok';
}

/** Messages name this many agents at most, so that they stay short. */
const MAX_NAMED_AGENTS = 3;

/** The agent names for a message: all of them, or the first few and a count of the rest. */
export function formatAgentNames(names: string[], i18n: ReturnType<typeof useI18n>): string {
	const list = (items: string[]) =>
		new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' }).format(items);
	if (names.length <= MAX_NAMED_AGENTS) return list(names);

	const rest = names.length - MAX_NAMED_AGENTS;
	return i18n.baseText('agents.builder.storage.agentNamesMore', {
		interpolate: { names: list(names.slice(0, MAX_NAMED_AGENTS)), count: String(rest) },
		adjustToNumber: rest,
	});
}
