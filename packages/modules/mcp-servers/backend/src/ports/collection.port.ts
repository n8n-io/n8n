import type { User } from '@n8n/db';

/**
 * Whether a server of the project can serve a knowledge collection. `moved`: the collection is no
 * longer a shared collection of the project. `deleted`: it no longer exists, or collections are
 * off.
 */
export type CollectionCheck =
	| { available: true; name: string; description: string | null }
	| { available: false; reason: 'deleted' | 'moved' };

/** A shared collection of the project, for the collection picker. */
export type CollectionListItem = {
	collectionId: string;
	name: string;
	description: string | null;
	fileCount: number;
};

/** One file of a collection on a server. Every stored file is text. */
export type CollectionFile = {
	fileId: string;
	collectionId: string;
	/** The name that the builder uploaded, for example `guide.pdf`. */
	name: string;
	/** The MIME type of the text that a client reads. A PDF is read as its text. */
	mimeType: string;
	fileSizeBytes: number;
};

/**
 * The knowledge collections of custom MCP servers. A server serves the shared collections of its
 * project. Every runtime read takes the collection ids of the server, so a client never reads a
 * collection that is not on the server.
 */
export abstract class CollectionPort {
	/** Whether collections are on for the instance. */
	abstract isAvailable(): Promise<boolean>;

	/** One entry for each given id. */
	abstract check(projectId: string, collectionIds: string[]): Promise<Map<string, CollectionCheck>>;

	/** The shared collections of the project in name order. Empty when `user` cannot read them. */
	abstract search(user: User, projectId: string): Promise<CollectionListItem[]>;

	/** The files of the collections that the server can serve, in the order of `collectionIds`. */
	abstract listFiles(projectId: string, collectionIds: string[]): Promise<CollectionFile[]>;

	/** One file with its text, or `null` when it is not in one of `collectionIds`. */
	abstract readFile(
		projectId: string,
		collectionIds: string[],
		ref: { collectionId: string; fileId: string },
	): Promise<(CollectionFile & { text: string }) | null>;
}
