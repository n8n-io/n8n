import { Logger } from '@n8n/backend-common';
import { isEntityNotFoundError } from '@n8n/db';
import { Container } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { OwnershipService } from '@/services/ownership.service';

/**
 * The owner project, read before a status transaction so the ledger insert needs no
 * separate lookup and no second connection. Undefined when the workflow has no owner
 * project or the lookup fails; the ledger writer then reads it on the transaction.
 */
export async function readOwnerProjectId(workflowId: string): Promise<string | undefined> {
	try {
		const project = await Container.get(OwnershipService).getWorkflowProjectCached(workflowId);
		return project.id;
	} catch (error) {
		if (!isEntityNotFoundError(error)) {
			Container.get(Logger).warn('Failed to read the owner project for an ended ledger row', {
				workflowId,
				error: ensureError(error),
			});
		}
		return undefined;
	}
}
