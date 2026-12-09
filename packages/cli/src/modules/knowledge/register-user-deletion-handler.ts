import { OwnershipTransferHandlerRegistry } from '@n8n/backend-services';
import { Container } from '@n8n/di';

import { KnowledgeProjectDeletionService } from './collections/knowledge-project-deletion.service';

/**
 * Deletes the stored content of the collection files of the personal project
 * when a user is deleted. The collections are not moved to a transferee: the
 * account transaction deletes them with the personal project.
 */
export function registerUserDeletionHandler() {
	Container.get(OwnershipTransferHandlerRegistry).register({
		resource: 'knowledge-collection-files',
		// Moves the rows to the transferee project. Empty: the files do not move, `finalizeUserDeletion`
		// deletes them. An agent delete passes its team project as the transferee of the service account,
		// so a move would put the private collection of the agent there, right before the cascade removes it.
		transferAll: async () => {},
		// Deletes the rows of a project with no transferee. Empty: `finalizeUserDeletion` does it, except on an LDAP reset.
		deleteAll: async () => {},
		// Runs in the account transaction, so a failed delete keeps the files.
		finalizeUserDeletion: async (_userId, personalProjectId, ctx) =>
			await Container.get(KnowledgeProjectDeletionService).deleteFilesInUserDeletion(
				personalProjectId,
				ctx,
			),
	});
}
