import type { OperationContext } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeAvailabilityService } from '../../knowledge-availability.service';
import type { KnowledgeCollectionAgent } from '../../knowledge-collection-usage';
import type { KnowledgeCollectionUsageProxy } from '../../knowledge-collection-usage-proxy';
import { KnowledgeConfig } from '../../knowledge.config';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import { KnowledgeStorageLimitError } from '../knowledge-storage-limit.error';
import { KnowledgeStorageUsageService } from '../knowledge-storage-usage.service';

const ctx: OperationContext = {};
const LIMIT_BYTES = 1000;

function makeAgent(overrides: Partial<KnowledgeCollectionAgent> = {}): KnowledgeCollectionAgent {
	return {
		id: 'agent-1',
		name: 'Alpha',
		projectId: 'project-1',
		isArchived: false,
		...overrides,
	};
}

function makeService({ collectionsEnabled = true }: { collectionsEnabled?: boolean } = {}) {
	const fileRepository = mock<KnowledgeFileRepository>();
	fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(new Map());

	const collectionRepository = mock<KnowledgeCollectionRepository>();
	collectionRepository.findAgentIds.mockResolvedValue([]);
	collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(new Map());
	collectionRepository.findPrivateIdsByAgentIds.mockResolvedValue(new Map());
	collectionRepository.findFileTotals.mockResolvedValue(new Map());

	const collectionUsage = mock<KnowledgeCollectionUsageProxy>();
	collectionUsage.findAgents.mockResolvedValue([]);

	const availabilityService = mock<KnowledgeAvailabilityService>();
	availabilityService.isCollectionsEnabled.mockResolvedValue(collectionsEnabled);

	const config = Object.assign(new KnowledgeConfig(), { maxTotalSizeMb: 1 });
	Object.defineProperty(config, 'maxTotalSizeBytes', { value: LIMIT_BYTES });

	return {
		service: new KnowledgeStorageUsageService(
			fileRepository,
			collectionRepository,
			collectionUsage,
			availabilityService,
			config,
		),
		fileRepository,
		collectionRepository,
		collectionUsage,
		availabilityService,
	};
}

function ownTotals(...entries: [agentId: string, totalBytes: number][]) {
	return new Map(entries.map(([id, totalBytes]) => [id, { fileCount: 1, totalBytes }]));
}

function collectionTotals(...entries: [collectionId: string, totalFileSizeBytes: number][]) {
	return new Map(
		entries.map(([id, totalFileSizeBytes]) => [id, { fileCount: 1, totalFileSizeBytes }]),
	);
}

describe('KnowledgeStorageUsageService', () => {
	describe('getAgentUsedBytes', () => {
		it('is zero for an agent without files and collections', async () => {
			const { service } = makeService();

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(0);
		});

		it('counts the own files only', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(ownTotals(['agent-1', 300]));

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(300);
		});

		it('counts the collections only', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1', 'c-2']]]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['c-1', 200], ['c-2', 100]),
			);

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(300);
		});

		it('adds the own files and the collections', async () => {
			const { service, fileRepository, collectionRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(ownTotals(['agent-1', 300]));
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1']]]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(collectionTotals(['c-1', 600]));

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(900);
		});

		it('counts the private collection of the agent with its linked collections', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1']]]),
			);
			collectionRepository.findPrivateIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', 'private-1']]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['c-1', 600], ['private-1', 300]),
			);

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(900);
		});

		it('counts a collection once, also when the agent links it twice', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1', 'c-1']]]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(collectionTotals(['c-1', 600]));

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(600);
		});

		it('counts the private collection but no linked collection while collections are off, and reads no links', async () => {
			const { service, fileRepository, collectionRepository } = makeService({
				collectionsEnabled: false,
			});
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(ownTotals(['agent-1', 300]));
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1']]]),
			);
			collectionRepository.findPrivateIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', 'private-1']]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['c-1', 600], ['private-1', 200]),
			);

			await expect(service.getAgentUsedBytes('agent-1', ctx)).resolves.toBe(500);
			expect(collectionRepository.findCollectionIdsByAgentIds).not.toHaveBeenCalled();
		});
	});

	describe('getUsageOfCollectionAgents', () => {
		it('is empty for a collection that no agent uses, and reads no usage or settings', async () => {
			const { service, fileRepository, availabilityService } = makeService();

			await expect(service.getUsageOfCollectionAgents('c-1', ctx)).resolves.toEqual([]);
			expect(fileRepository.getKnowledgeTotalsByAgentIds).not.toHaveBeenCalled();
			expect(availabilityService.isCollectionsEnabled).not.toHaveBeenCalled();
		});

		it('gives each agent its own total and leaves out archived agents', async () => {
			const { service, fileRepository, collectionRepository, collectionUsage } = makeService();
			collectionRepository.findAgentIds.mockResolvedValue(['agent-1', 'agent-2', 'agent-3']);
			collectionUsage.findAgents.mockResolvedValue([
				makeAgent({ id: 'agent-1', name: 'Alpha' }),
				makeAgent({ id: 'agent-2', name: 'Beta' }),
				makeAgent({ id: 'agent-3', name: 'Gamma', isArchived: true }),
			]);
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(ownTotals(['agent-1', 100]));
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([
					['agent-1', ['c-1']],
					['agent-2', ['c-1', 'c-2']],
				]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['c-1', 200], ['c-2', 50]),
			);

			await expect(service.getUsageOfCollectionAgents('c-1', ctx)).resolves.toEqual([
				{ id: 'agent-1', name: 'Alpha', projectId: 'project-1', usedBytes: 300 },
				{ id: 'agent-2', name: 'Beta', projectId: 'project-1', usedBytes: 250 },
			]);
		});

		it('reads the usage of all agents with the same number of queries', async () => {
			const { service, fileRepository, collectionRepository, collectionUsage } = makeService();
			const agents = ['agent-1', 'agent-2', 'agent-3'].map((id) => makeAgent({ id }));
			collectionRepository.findAgentIds.mockResolvedValue(agents.map(({ id }) => id));
			collectionUsage.findAgents.mockResolvedValue(agents);

			await service.getUsageOfCollectionAgents('c-1', ctx);

			expect(fileRepository.getKnowledgeTotalsByAgentIds).toHaveBeenCalledOnce();
			expect(collectionRepository.findCollectionIdsByAgentIds).toHaveBeenCalledOnce();
			expect(collectionRepository.findFileTotals).toHaveBeenCalledOnce();
		});
	});

	describe('isOverLimit', () => {
		it('is false exactly at the limit', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES]),
			);

			await expect(service.isOverLimit('agent-1', ctx)).resolves.toBe(false);
		});

		it('is true one byte over the limit', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES + 1]),
			);

			await expect(service.isOverLimit('agent-1', ctx)).resolves.toBe(true);
		});

		it('counts collections only while they are on', async () => {
			const { service, fileRepository, collectionRepository, availabilityService } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(ownTotals(['agent-1', 600]));
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['collection-1']]]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['collection-1', 600]),
			);

			await expect(service.isOverLimit('agent-1', ctx)).resolves.toBe(true);

			availabilityService.isCollectionsEnabled.mockResolvedValue(false);

			await expect(service.isOverLimit('agent-1', ctx)).resolves.toBe(false);
		});
	});

	describe('getOverLimitMessage', () => {
		it('gives the message for the model while the agent is over its limit', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES + 1]),
			);

			await expect(service.getOverLimitMessage('agent-1', ctx)).resolves.toMatch(
				/^Knowledge is off: this agent is over its .* storage limit\./,
			);
		});

		it('gives no message exactly at the limit', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES]),
			);

			await expect(service.getOverLimitMessage('agent-1', ctx)).resolves.toBeUndefined();
		});
	});
	describe('assertAgentHasRoomForFiles', () => {
		it('accepts an addition that reaches the limit exactly', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES - 10]),
			);

			await expect(service.assertAgentHasRoomForFiles('agent-1', 10, ctx)).resolves.toBeUndefined();
		});

		it('refuses an addition of one byte more, with the space left in meta', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES - 10]),
			);

			const check = service.assertAgentHasRoomForFiles('agent-1', 11, ctx);

			await expect(check).rejects.toBeInstanceOf(KnowledgeStorageLimitError);
			await expect(check).rejects.toMatchObject({
				meta: {
					limit: 'storage',
					scope: 'agent',
					limitBytes: LIMIT_BYTES,
					requiredBytes: 11,
					availableBytes: 10,
				},
			});
		});

		it('counts the collections of the agent', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findCollectionIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', ['c-1']]]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(collectionTotals(['c-1', LIMIT_BYTES]));

			await expect(service.assertAgentHasRoomForFiles('agent-1', 1, ctx)).rejects.toBeInstanceOf(
				KnowledgeStorageLimitError,
			);
		});
	});

	describe('assertAgentHasRoomForCollection', () => {
		function makeServiceWithAgent({ ownBytes, linked }: { ownBytes: number; linked: string[] }) {
			const setup = makeService();
			setup.fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', ownBytes]),
			);
			setup.collectionRepository.findAgentCollectionIds.mockResolvedValue(linked);
			setup.collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['c-1', 300], ['c-new', 200]),
			);
			return setup;
		}

		it('accepts a collection that takes the agent to the limit exactly', async () => {
			const { service } = makeServiceWithAgent({ ownBytes: LIMIT_BYTES - 500, linked: ['c-1'] });

			await expect(
				service.assertAgentHasRoomForCollection('agent-1', 'c-new', ctx),
			).resolves.toBeUndefined();
		});

		it('refuses a collection that does not fit, with the space left in meta', async () => {
			const { service } = makeServiceWithAgent({ ownBytes: LIMIT_BYTES - 499, linked: ['c-1'] });

			await expect(
				service.assertAgentHasRoomForCollection('agent-1', 'c-new', ctx),
			).rejects.toMatchObject({
				meta: { scope: 'agent', limitBytes: LIMIT_BYTES, requiredBytes: 200, availableBytes: 199 },
			});
		});

		it('counts the private collection of the agent', async () => {
			const { service, collectionRepository } = makeServiceWithAgent({ ownBytes: 0, linked: [] });
			collectionRepository.findPrivateIdsByAgentIds.mockResolvedValue(
				new Map([['agent-1', 'private-1']]),
			);
			collectionRepository.findFileTotals.mockResolvedValue(
				collectionTotals(['private-1', LIMIT_BYTES - 199], ['c-new', 200]),
			);

			await expect(
				service.assertAgentHasRoomForCollection('agent-1', 'c-new', ctx),
			).rejects.toMatchObject({ meta: { requiredBytes: 200, availableBytes: 199 } });
			expect(collectionRepository.findFileTotals).toHaveBeenCalledWith(['private-1', 'c-new'], ctx);
		});

		it('reads the sizes of the linked and the new collection in one query, and no settings', async () => {
			const { service, collectionRepository, availabilityService } = makeServiceWithAgent({
				ownBytes: 0,
				linked: ['c-1'],
			});

			await service.assertAgentHasRoomForCollection('agent-1', 'c-new', ctx);

			expect(collectionRepository.findFileTotals).toHaveBeenCalledExactlyOnceWith(
				['c-1', 'c-new'],
				ctx,
			);
			expect(availabilityService.isCollectionsEnabled).not.toHaveBeenCalled();
		});

		it('accepts a collection that the agent already uses, without reading sizes', async () => {
			const { service, collectionRepository } = makeServiceWithAgent({
				ownBytes: LIMIT_BYTES,
				linked: ['c-new'],
			});

			await expect(
				service.assertAgentHasRoomForCollection('agent-1', 'c-new', ctx),
			).resolves.toBeUndefined();
			expect(collectionRepository.findFileTotals).not.toHaveBeenCalled();
		});
	});

	describe('assertAgentNotOverLimit', () => {
		it('accepts an agent exactly at the limit', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES]),
			);

			await expect(service.assertAgentNotOverLimit('agent-1', ctx)).resolves.toBeUndefined();
		});

		it('refuses an agent over the limit, with the publish scope in meta', async () => {
			const { service, fileRepository } = makeService();
			fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(['agent-1', LIMIT_BYTES + 1]),
			);

			await expect(service.assertAgentNotOverLimit('agent-1', ctx)).rejects.toMatchObject({
				meta: {
					limit: 'storage',
					scope: 'agentOverLimit',
					limitBytes: LIMIT_BYTES,
					usedBytes: LIMIT_BYTES + 1,
				},
			});
		});
	});

	describe('assertCollectionAgentsHaveRoom', () => {
		function makeServiceWithAgentsAt(
			usage: Record<string, number>,
			options: { collectionsEnabled?: boolean } = {},
		) {
			const setup = makeService(options);
			const agentIds = Object.keys(usage);
			setup.collectionRepository.findAgentIds.mockResolvedValue(agentIds);
			setup.collectionUsage.findAgents.mockResolvedValue(
				agentIds.map((id) => makeAgent({ id, name: `Agent ${id}` })),
			);
			setup.fileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				ownTotals(...Object.entries(usage)),
			);
			return setup;
		}

		it('accepts an upload when no agent uses the collection, and reads no settings', async () => {
			const { service, availabilityService } = makeService();

			await expect(
				service.assertCollectionAgentsHaveRoom('c-1', LIMIT_BYTES * 2, ctx),
			).resolves.toBeUndefined();
			expect(availabilityService.isCollectionsEnabled).not.toHaveBeenCalled();
		});

		it('accepts an upload that takes each agent to the limit exactly', async () => {
			const { service } = makeServiceWithAgentsAt({ a: LIMIT_BYTES - 10, b: LIMIT_BYTES - 20 });

			await expect(service.assertCollectionAgentsHaveRoom('c-1', 10, ctx)).resolves.toBeUndefined();
		});

		it('refuses with the agents that go over, and not with the others', async () => {
			const { service } = makeServiceWithAgentsAt({ a: LIMIT_BYTES - 10, b: LIMIT_BYTES - 20 });

			const check = service.assertCollectionAgentsHaveRoom('c-1', 11, ctx);

			await expect(check).rejects.toBeInstanceOf(KnowledgeStorageLimitError);
			await expect(check).rejects.toMatchObject({
				meta: {
					limit: 'storage',
					scope: 'agents',
					limitBytes: LIMIT_BYTES,
					agents: [
						{ id: 'a', name: 'Agent a', projectId: 'project-1', usedBytes: LIMIT_BYTES - 10 },
					],
				},
			});
		});

		it('refuses any upload while an agent of the collection is already over its limit', async () => {
			const { service } = makeServiceWithAgentsAt({ a: LIMIT_BYTES + 1, b: 0 });

			await expect(service.assertCollectionAgentsHaveRoom('c-1', 1, ctx)).rejects.toMatchObject({
				meta: { scope: 'agents', agents: [expect.objectContaining({ id: 'a' })] },
			});
		});

		it('accepts any upload while collections are off, because collections do not count then', async () => {
			const { service, fileRepository } = makeServiceWithAgentsAt(
				{ a: LIMIT_BYTES - 10 },
				{ collectionsEnabled: false },
			);

			await expect(service.assertCollectionAgentsHaveRoom('c-1', 11, ctx)).resolves.toBeUndefined();
			expect(fileRepository.getKnowledgeTotalsByAgentIds).not.toHaveBeenCalled();
		});
	});
});
