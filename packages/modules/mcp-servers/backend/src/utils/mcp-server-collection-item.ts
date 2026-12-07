import { isRecord } from '@n8n/utils/is-record';

/**
 * The value of the tool name column for a collection row. The unique index on the server and
 * the tool name then refuses the same collection twice. A tool name has no `:`, so no tool takes it.
 */
export function collectionItemKey(collectionId: string): string {
	return `collection:${collectionId}`;
}

/** The `toolData` of a collection row: the collection name at the add, for a collection that is gone. */
export function collectionItemData(name: string): Record<string, unknown> {
	return { collectionName: name };
}

export function storedCollectionName(toolData: unknown, collectionId: string): string {
	return isRecord(toolData) && typeof toolData.collectionName === 'string'
		? toolData.collectionName
		: collectionId;
}

/** The URI that a client reads one file of a collection with. */
export function collectionFileUri(collectionId: string, fileId: string): string {
	return `collection://${collectionId}/${fileId}`;
}

/** The collection and file of a `collection://` URI, or `null` for another URI. */
export function parseCollectionFileUri(
	uri: string,
): { collectionId: string; fileId: string } | null {
	const match = /^collection:\/\/([A-Za-z0-9_-]{1,16})\/([A-Za-z0-9_-]{1,36})$/.exec(uri);
	return match ? { collectionId: match[1], fileId: match[2] } : null;
}

/** Rows that hold content (skills, collections) instead of a tool. A client never calls them. */
export function isContentItemKind(kind: string): boolean {
	return kind === 'skill' || kind === 'collection';
}
