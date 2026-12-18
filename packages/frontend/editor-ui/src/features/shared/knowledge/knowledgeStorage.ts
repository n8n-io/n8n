/** Share of the limit from which the editor warns that storage is running out. */
export const KNOWLEDGE_STORAGE_NEAR_LIMIT_RATIO = 0.9;

/** `ok`: room left. `near`: close to or at the limit, still usable. `over`: above the limit. */
export type KnowledgeStorageState = 'ok' | 'near' | 'over';

export function getKnowledgeStorageState(
	usedBytes: number,
	limitBytes: number,
): KnowledgeStorageState {
	if (usedBytes > limitBytes) return 'over';
	return usedBytes >= limitBytes * KNOWLEDGE_STORAGE_NEAR_LIMIT_RATIO ? 'near' : 'ok';
}
