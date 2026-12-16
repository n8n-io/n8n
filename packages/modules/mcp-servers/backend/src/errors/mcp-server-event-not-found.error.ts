import { NotFoundError } from '@n8n/errors';

export class McpServerEventNotFoundError extends NotFoundError {
	constructor() {
		super('Event not found');
	}
}
