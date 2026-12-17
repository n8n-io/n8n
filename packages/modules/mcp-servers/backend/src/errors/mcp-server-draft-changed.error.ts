import { ConflictError } from '@n8n/errors';

export class McpServerDraftChangedError extends ConflictError {
	constructor() {
		super('Someone else changed this MCP server. Reload it and try again.');
	}
}
