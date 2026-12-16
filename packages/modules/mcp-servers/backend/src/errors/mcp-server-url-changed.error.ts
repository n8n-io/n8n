import { ConflictError } from '@n8n/errors';

export class McpServerUrlChangedError extends ConflictError {
	constructor() {
		super('The URL of this MCP server changed at the same time. Reload and try again.');
	}
}
