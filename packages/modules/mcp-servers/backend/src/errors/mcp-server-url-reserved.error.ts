import { ConflictError } from '@n8n/errors';

export class McpServerUrlReservedError extends ConflictError {
	constructor() {
		super('This URL is reserved. Choose another URL.');
	}
}
