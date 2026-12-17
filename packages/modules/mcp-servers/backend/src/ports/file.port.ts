import type { McpServerFileDto } from '@n8n/api-types';
import type { Request, RequestHandler } from 'express';

/** The server of a file call. The module checks the server and the user before it calls. */
export type McpServerFileRef = { projectId: string; serverId: string };

/** The stored text of a file. A PDF is its extracted text. */
export type McpServerFileContent = {
	file: McpServerFileDto;
	content: string;
	/** True when the file has more text than the read returns. */
	truncated: boolean;
};

/**
 * The files that builders upload to a server, stored by the knowledge module. A server
 * serves them to AI clients without a sandbox.
 */
export abstract class McpServerFilePort {
	/** False while the knowledge module is off. Then a server has no files. */
	abstract isAvailable(): boolean;

	/** Reads the multipart upload of the request. The upload route runs it first. */
	abstract uploadMiddleware(): RequestHandler;

	/**
	 * Removes the temp files that `uploadMiddleware` wrote. The upload route calls it when a check
	 * fails before `upload`, which removes them itself. Never throws.
	 */
	abstract discardUpload(req: Request): Promise<void>;

	/** Stores the files that `uploadMiddleware` read. Throws a `BadRequestError` for a bad upload. */
	abstract upload(
		ref: McpServerFileRef & { userId: string },
		req: Request,
	): Promise<McpServerFileDto[]>;

	/** The number of files of each server. A server without files is not in the map. */
	abstract countByServers(serverIds: string[]): Promise<Map<string, number>>;

	/** The files of the server, in upload order. */
	abstract list(ref: McpServerFileRef): Promise<McpServerFileDto[]>;

	/** Null when the server has no file with this id. */
	abstract read(ref: McpServerFileRef & { fileId: string }): Promise<McpServerFileContent | null>;

	/** False when the server has no file with this id. */
	abstract delete(ref: McpServerFileRef & { fileId: string }): Promise<boolean>;

	/** Deletes every file of the server. A server delete calls it. Never throws. */
	abstract deleteAll(ref: McpServerFileRef): Promise<void>;
}
