import { OwnershipTransferHandlerRegistry } from '@n8n/backend-services';
import { Container } from '@n8n/di';

import { KnowledgeCollectionCatalogService } from './collections/knowledge-collection-catalog.service';
import { KnowledgeProjectDeletionService } from './collections/knowledge-project-deletion.service';

/**
 * When a user is deleted and their work goes to another user, this moves the shared
 * collections of the personal project to the project of the other user.
 * Then the personal project is deleted. `finalizeUserDeletion` deletes the stored
 * files of the collections that did not move.
 */
export function registerUserDeletionHandler() {
	Container.get(OwnershipTransferHandlerRegistry).register({
		resource: 'knowledge-collection-files',
		// Moves the shared collections and their files to the other project.
		transferAll: async (fromProjectId, toProjectId, _trx, ctx) =>
			await Container.get(KnowledgeCollectionCatalogService).transferAllInProject(
				fromProjectId,
				toProjectId,
				ctx,
				{ sourceIsBeingDeleted: false },
			),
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
