import { ProjectMutationHooksProxy } from '@n8n/backend-services';
import { Container } from '@n8n/di';

import { KnowledgeCollectionCatalogService } from './collections/knowledge-collection-catalog.service';

/**
 * When a project is deleted with a target project, this moves its shared collections to the
 * target. It runs in the transaction that deletes the project, so the delete deletes none of
 * them, also a collection that someone created after the checks of the delete.
 */
export function registerProjectDeletionProvider() {
	Container.get(ProjectMutationHooksProxy).registerProvider({
		beforeProjectDeleted: async ({ projectId, targetProjectId }, ctx) => {
			if (!targetProjectId) {
				return undefined;
			}

			return await Container.get(KnowledgeCollectionCatalogService).transferAllInProject(
				projectId,
				targetProjectId,
				ctx,
				{ sourceIsBeingDeleted: true },
			);
		},
	});
}
