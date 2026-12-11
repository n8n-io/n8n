import { mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import type { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';

import { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';

function makeService({ collectionsEnabled = true }: { collectionsEnabled?: boolean } = {}) {
	const availability = mock<KnowledgeAvailabilityService>();
	availability.isCollectionsEnabled.mockResolvedValue(collectionsEnabled);
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	collectionRepository.findAgentCollectionIds.mockResolvedValue([]);

	const logger = mockLogger();

	return {
		service: new AgentCollectionTelemetryService(logger, availability, collectionRepository),
		collectionRepository,
		logger,
	};
}

describe('AgentCollectionTelemetryService', () => {
	it('counts the collections of the agent', async () => {
		const { service, collectionRepository } = makeService();
		collectionRepository.findAgentCollectionIds.mockResolvedValue(['c-1', 'c-2']);

		await expect(service.countCollections('agent-1')).resolves.toBe(2);
		expect(collectionRepository.findAgentCollectionIds).toHaveBeenCalledWith('agent-1', {});
	});

	it('returns zero for an agent without collections', async () => {
		const { service } = makeService();

		await expect(service.countCollections('agent-1')).resolves.toBe(0);
	});

	it('returns undefined when collections are not enabled', async () => {
		const { service, collectionRepository } = makeService({ collectionsEnabled: false });

		await expect(service.countCollections('agent-1')).resolves.toBeUndefined();
		expect(collectionRepository.findAgentCollectionIds).not.toHaveBeenCalled();
	});

	it('returns undefined and logs a warning when counting fails', async () => {
		const { service, collectionRepository, logger } = makeService();
		collectionRepository.findAgentCollectionIds.mockRejectedValue(new Error('db down'));

		await expect(service.countCollections('agent-1')).resolves.toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ agentId: 'agent-1', error: 'db down' }),
		);
	});
});
