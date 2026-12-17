import type { McpServerPublishBlocker } from '@n8n/api-types';
import { UnprocessableRequestError } from '@n8n/errors';

/** A workflow or an agent of the draft cannot run. The error carries the blockers. */
export class McpServerPublishBlockedError extends UnprocessableRequestError {
	constructor(blockers: McpServerPublishBlocker[]) {
		super(
			'Publish the workflows and agents of the tools first.',
			'A published server must not have a tool that cannot run.',
			{ blockers },
		);
	}
}
