import type { McpServerChangeset } from '@n8n/api-types';
import { ConflictError } from '@n8n/errors';

/** The draft moved after the publish dialog loaded it. The error carries the new changeset. */
export class McpServerPublishStaleError extends ConflictError {
	constructor(changeset: McpServerChangeset) {
		super(
			'The draft changed after you opened the publish dialog. Check the changes and publish again.',
			undefined,
			{ changeset },
		);
	}
}
