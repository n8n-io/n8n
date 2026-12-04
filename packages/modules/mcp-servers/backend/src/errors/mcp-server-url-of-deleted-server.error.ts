import { ConflictError } from '@n8n/errors';

export class McpServerUrlOfDeletedServerError extends ConflictError {
	constructor() {
		super('This URL belonged to a deleted MCP server and cannot be used again.');
	}
}
