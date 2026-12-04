import { BadRequestError } from '@n8n/errors';

export class McpServerNodeToolTextFixedError extends BadRequestError {
	constructor() {
		super('n8n takes the name and the description of a node tool from its node.');
	}
}
