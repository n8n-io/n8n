import { OwnershipTransferHandlerRegistry } from '@n8n/backend-services';
import { ProjectRepository } from '@n8n/db';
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
		// Moves the rows to the transferee project. Empty: the files do not move, `deleteAllForUser` deletes them.
		transferAll: async () => {},
		// Deletes the rows of a project with no transferee. Empty: `deleteAllForUser` does it, except on an LDAP reset.
		deleteAll: async () => {},
		deleteAllForUser: async (userId) => {
			const personalProject =
				await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(userId);
			await Container.get(KnowledgeProjectDeletionService).deleteFilesBeforeUserDeletion(
				personalProject.id,
			);
		},
		finalizeUserDeletion: async (_userId, personalProjectId, ctx) => {
			await Container.get(KnowledgeProjectDeletionService).completeUserDeletion(
				personalProjectId,
				ctx,
			);
		},
	});
}
