import { mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeCollectionCatalogService } from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import type { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';

import { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';

function makeService({ collectionsEnabled = true }: { collectionsEnabled?: boolean } = {}) {
	const availability = mock<KnowledgeAvailabilityService>();
	availability.isCollectionsEnabled.mockResolvedValue(collectionsEnabled);
	const collectionCatalog = mock<KnowledgeCollectionCatalogService>();
	collectionCatalog.countAgentCollections.mockResolvedValue(0);

	const logger = mockLogger();

	return {
		service: new AgentCollectionTelemetryService(logger, availability, collectionCatalog),
		collectionCatalog,
		logger,
	};
}

describe('AgentCollectionTelemetryService', () => {
	it('counts the collections of the agent', async () => {
		const { service, collectionCatalog } = makeService();
		collectionCatalog.countAgentCollections.mockResolvedValue(2);

		await expect(service.countCollections('agent-1', 'project-1')).resolves.toBe(2);
		expect(collectionCatalog.countAgentCollections).toHaveBeenCalledWith('agent-1', 'project-1');
	});

	it('returns zero for an agent without collections', async () => {
		const { service } = makeService();

		await expect(service.countCollections('agent-1', 'project-1')).resolves.toBe(0);
	});

	it('returns undefined when collections are not enabled', async () => {
		const { service, collectionCatalog } = makeService({ collectionsEnabled: false });

		await expect(service.countCollections('agent-1', 'project-1')).resolves.toBeUndefined();
		expect(collectionCatalog.countAgentCollections).not.toHaveBeenCalled();
	});

	it('returns undefined and logs a warning when counting fails', async () => {
		const { service, collectionCatalog, logger } = makeService();
		collectionCatalog.countAgentCollections.mockRejectedValue(new Error('db down'));

		await expect(service.countCollections('agent-1', 'project-1')).resolves.toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ agentId: 'agent-1', error: 'db down' }),
		);
	});
});
