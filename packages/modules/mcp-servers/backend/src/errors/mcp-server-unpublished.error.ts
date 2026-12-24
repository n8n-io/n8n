import { NotFoundError } from '@n8n/errors';

/** Only the share page distinguishes an unpublished server from an unknown server. */
export class McpServerUnpublishedError extends NotFoundError {
	override readonly meta = { reason: 'unpublished' };

	constructor() {
		super('This server is not published yet.');
	}
}
