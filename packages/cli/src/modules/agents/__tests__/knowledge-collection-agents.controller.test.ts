import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';

import { KnowledgeCollectionAgentsController } from '../knowledge-collection-agents.controller';

const user = { id: 'user-1' };

describe('KnowledgeCollectionAgentsController', () => {
	it('returns the agents of the collection with their usage', async () => {
		const catalogService = mock<KnowledgeCollectionCatalogService>();
		const agents = [
			{ id: 'agent-1', name: 'Alpha', projectId: 'project-1', usedBytes: 10 },
			{ id: 'agent-2', name: 'Beta', projectId: 'project-2', usedBytes: 20 },
		];
		catalogService.listAgentsWithUsage.mockResolvedValue(agents);
		const controller = new KnowledgeCollectionAgentsController(catalogService);

		await expect(
			controller.listAgents({ user } as never, undefined as never, 'project-1', 'collection-1'),
		).resolves.toEqual(agents);
		expect(catalogService.listAgentsWithUsage).toHaveBeenCalledWith(user, {
			projectId: 'project-1',
			collectionId: 'collection-1',
		});
	});

	it('passes on the error when the collection is not in the project', async () => {
		const catalogService = mock<KnowledgeCollectionCatalogService>();
		catalogService.listAgentsWithUsage.mockRejectedValue(
			new NotFoundError('Knowledge collection not found'),
		);
		const controller = new KnowledgeCollectionAgentsController(catalogService);

		await expect(
			controller.listAgents({ user } as never, undefined as never, 'project-1', 'collection-1'),
		).rejects.toThrow(NotFoundError);
	});
});
