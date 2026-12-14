import { mock } from 'vitest-mock-extended';

import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import type { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';
import type {
	KnowledgeFileRepository,
	KnowledgeFileTotals,
} from '@/modules/knowledge/repositories/knowledge-file.repository';

import { AgentCollectionsSnapshotService } from '../agent-collections-snapshot.service';
import type { AgentRepository, AgentVectorStoreCount } from '../repositories/agent.repository';

type CollectionPage = Awaited<ReturnType<KnowledgeCollectionRepository['findSharedSnapshotPage']>>;

describe('AgentCollectionsSnapshotService', () => {
	function makeService({
		collectionPages = [],
		agentPages = [],
		collectionFileTotals = {},
		collectionAgentCounts = {},
		agentFileTotals = {},
		agentCollectionIds = {},
		isKnowledgeActive = true,
		collectionsFlag = false,
	}: {
		collectionPages?: CollectionPage[];
		agentPages?: AgentVectorStoreCount[][];
		collectionFileTotals?: Record<string, { fileCount: number; totalFileSizeBytes: number }>;
		collectionAgentCounts?: Record<string, { agentCount: number; publishedAgentCount: number }>;
		agentFileTotals?: Record<string, KnowledgeFileTotals>;
		agentCollectionIds?: Record<string, string[]>;
		isKnowledgeActive?: boolean;
		collectionsFlag?: boolean;
	} = {}) {
		const agentRepository = mock<AgentRepository>();
		const knowledgeFileRepository = mock<KnowledgeFileRepository>();
		const knowledgeCollectionRepository = mock<KnowledgeCollectionRepository>();

		for (const page of collectionPages) {
			knowledgeCollectionRepository.findSharedSnapshotPage.mockResolvedValueOnce(page);
		}
		knowledgeCollectionRepository.findSharedSnapshotPage.mockResolvedValue([]);

		for (const page of agentPages) {
			agentRepository.findUnarchivedVectorStoreCountsPage.mockResolvedValueOnce(page);
		}
		agentRepository.findUnarchivedVectorStoreCountsPage.mockResolvedValue([]);

		knowledgeCollectionRepository.findFileTotals.mockImplementation(
			async (ids) =>
				new Map(
					ids.filter((id) => collectionFileTotals[id]).map((id) => [id, collectionFileTotals[id]]),
				),
		);
		agentRepository.countUnarchivedAndPublishedByKnowledgeCollection.mockImplementation(
			async (ids) =>
				new Map(
					ids
						.filter((id) => collectionAgentCounts[id])
						.map((id) => [id, collectionAgentCounts[id]]),
				),
		);
		knowledgeFileRepository.getKnowledgeTotalsByAgentIds.mockImplementation(
			async (ids) =>
				new Map(ids.filter((id) => agentFileTotals[id]).map((id) => [id, agentFileTotals[id]])),
		);
		knowledgeCollectionRepository.findCollectionIdsByAgentIds.mockImplementation(
			async (ids) =>
				new Map(
					ids.filter((id) => agentCollectionIds[id]).map((id) => [id, agentCollectionIds[id]]),
				),
		);

		return {
			service: new AgentCollectionsSnapshotService(
				agentRepository,
				knowledgeFileRepository,
				knowledgeCollectionRepository,
				makeKnowledgeAvailabilityService({ isKnowledgeActive, collectionsFlag }),
			),
			agentRepository,
			knowledgeFileRepository,
			knowledgeCollectionRepository,
		};
	}

	const collection = (id: string) => ({ id, projectId: `project-${id}` });

	const agent = (agentId: string, published = true, vectorStoreCount = 0) => ({
		agentId,
		published,
		vectorStoreCount,
	});

	const manyCollections = (prefix: string) =>
		Array.from({ length: 500 }, (_, i) => collection(`${prefix}${i}`));

	const manyAgents = (prefix: string) =>
		Array.from({ length: 500 }, (_, i) => agent(`${prefix}${i}`, true, 1));

	async function collectSnapshot(options: Parameters<typeof makeService>[0]) {
		const { service } = makeService(options);
		const snapshot = await service.collect();
		if (!snapshot) throw new Error('Expected a snapshot');
		return snapshot;
	}

	describe('send rule', () => {
		it('returns zeros when collections are on and there are none', async () => {
			const snapshot = await collectSnapshot({ collectionsFlag: true });

			expect(snapshot).toEqual({
				collections_enabled: true,
				agent_count: 0,
				published_agent_count: 0,
				collection_count: 0,
				files_in_collections_count: 0,
				files_per_collection_count_max: 0,
				files_per_collection_count_median: 0,
				empty_collection_count: 0,
				collections_with_1_file_count: 0,
				collections_with_2_to_5_files_count: 0,
				collections_with_6_to_20_files_count: 0,
				collections_with_21_to_100_files_count: 0,
				collections_with_101_to_500_files_count: 0,
				collections_with_over_500_files_count: 0,
				total_bytes_in_collections: 0,
				bytes_per_collection_max: 0,
				bytes_per_collection_median: 0,
				agents_per_collection_count_sum: 0,
				agents_per_collection_count_max: 0,
				agents_per_collection_count_median: 0,
				collections_on_no_agent_count: 0,
				collections_on_multiple_agents_count: 0,
				collections_on_published_agent_count: 0,
				collections_on_multiple_published_agents_count: 0,
				published_agents_per_collection_count_max: 0,
				published_agents_per_collection_count_median: 0,
				agents_with_collections_count: 0,
				agents_with_multiple_collections_count: 0,
				published_agents_with_collections_count: 0,
				collections_per_agent_count_max: 0,
				collections_per_agent_count_median: 0,
				published_agents_with_knowledge_count: 0,
				published_agents_with_over_50_knowledge_items_count: 0,
				agents_with_own_files_count: 0,
				own_files_in_agents_count: 0,
				total_bytes_in_own_files: 0,
				own_files_per_agent_count_max: 0,
				own_files_per_agent_count_median: 0,
				agents_with_own_vector_stores_count: 0,
				own_vector_stores_per_agent_count_max: 0,
			});
		});

		it('returns a snapshot when collections are off and there are some', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: false,
				collectionPages: [[collection('c1')]],
			});

			expect(snapshot).toEqual(
				expect.objectContaining({ collections_enabled: false, collection_count: 1 }),
			);
		});

		it('returns undefined when collections are off and there are none', async () => {
			const { service, agentRepository } = makeService({ collectionsFlag: false });

			expect(await service.collect()).toBeUndefined();
			expect(agentRepository.findUnarchivedVectorStoreCountsPage).not.toHaveBeenCalled();
		});
	});

	describe('collection statistics', () => {
		it('covers all collections, including empty and unused ones', async () => {
			const snapshot = await collectSnapshot({
				collectionPages: [[collection('c1'), collection('c2'), collection('c3')]],
				collectionFileTotals: {
					c1: { fileCount: 4, totalFileSizeBytes: 400 },
					c2: { fileCount: 2, totalFileSizeBytes: 100 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					collection_count: 3,
					files_in_collections_count: 6,
					files_per_collection_count_max: 4,
					files_per_collection_count_median: 2,
					empty_collection_count: 1,
					total_bytes_in_collections: 500,
					bytes_per_collection_max: 400,
					bytes_per_collection_median: 100,
				}),
			);
		});

		it('counts the collections that no agent uses and the ones that two or more agents use', async () => {
			const snapshot = await collectSnapshot({
				collectionPages: [[collection('c1'), collection('c2'), collection('c3'), collection('c4')]],
				collectionAgentCounts: {
					c1: { agentCount: 1, publishedAgentCount: 0 },
					c2: { agentCount: 2, publishedAgentCount: 2 },
					c3: { agentCount: 5, publishedAgentCount: 1 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					collections_on_no_agent_count: 1,
					collections_on_multiple_agents_count: 2,
					agents_per_collection_count_max: 5,
					agents_per_collection_count_median: 1.5,
				}),
			);
		});

		it('reports the published agents of each collection', async () => {
			const snapshot = await collectSnapshot({
				collectionPages: [[collection('c1'), collection('c2'), collection('c3')]],
				collectionAgentCounts: {
					c1: { agentCount: 3, publishedAgentCount: 3 },
					c2: { agentCount: 2, publishedAgentCount: 1 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					published_agents_per_collection_count_max: 3,
					published_agents_per_collection_count_median: 1,
				}),
			);
		});

		it('puts each collection in one file-count bucket', async () => {
			const sizes = [0, 1, 2, 5, 6, 20, 21, 100, 101, 500, 501];
			const snapshot = await collectSnapshot({
				collectionPages: [sizes.map((_, i) => collection(`c${i}`))],
				collectionFileTotals: Object.fromEntries(
					sizes.map((fileCount, i) => [`c${i}`, { fileCount, totalFileSizeBytes: 0 }]),
				),
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					empty_collection_count: 1,
					collections_with_1_file_count: 1,
					collections_with_2_to_5_files_count: 2,
					collections_with_6_to_20_files_count: 2,
					collections_with_21_to_100_files_count: 2,
					collections_with_101_to_500_files_count: 2,
					collections_with_over_500_files_count: 1,
				}),
			);
		});

		it('sums the agent links of all collections', async () => {
			const snapshot = await collectSnapshot({
				collectionPages: [[collection('c1'), collection('c2'), collection('c3')]],
				collectionAgentCounts: {
					c1: { agentCount: 3, publishedAgentCount: 1 },
					c2: { agentCount: 2, publishedAgentCount: 0 },
				},
			});

			expect(snapshot.agents_per_collection_count_sum).toBe(5);
		});

		it('counts the collections that published agents use', async () => {
			const snapshot = await collectSnapshot({
				collectionPages: [[collection('c1'), collection('c2'), collection('c3'), collection('c4')]],
				collectionAgentCounts: {
					c1: { agentCount: 1, publishedAgentCount: 0 },
					c2: { agentCount: 2, publishedAgentCount: 1 },
					c3: { agentCount: 3, publishedAgentCount: 3 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					collections_on_published_agent_count: 2,
					collections_on_multiple_published_agents_count: 1,
				}),
			);
		});

		it('reads two pages of collections', async () => {
			const { service, knowledgeCollectionRepository } = makeService({
				collectionPages: [manyCollections('a'), [collection('b1')]],
			});

			const snapshot = await service.collect();

			expect(snapshot?.collection_count).toBe(501);
			expect(knowledgeCollectionRepository.findSharedSnapshotPage).toHaveBeenNthCalledWith(
				2,
				'a499',
				500,
				{},
			);
		});

		it('stops reading pages when the signal aborts', async () => {
			const { service, knowledgeCollectionRepository, agentRepository } = makeService({
				collectionPages: [manyCollections('a'), [collection('b1')]],
				agentPages: [manyAgents('x'), [agent('y1')]],
			});
			const abortController = new AbortController();
			abortController.abort();

			const snapshot = await service.collect(abortController.signal);

			expect(snapshot?.collection_count).toBe(500);
			expect(knowledgeCollectionRepository.findSharedSnapshotPage).toHaveBeenCalledTimes(1);
			expect(agentRepository.findUnarchivedVectorStoreCountsPage).toHaveBeenCalledTimes(1);
		});
	});

	describe('agent statistics', () => {
		it('counts only the agents that have collections, and splits out the published ones', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1', true), agent('a2', false), agent('a3', true), agent('a4', true)]],
				agentCollectionIds: { a1: ['c1'], a2: ['c1', 'c2', 'c3'], a3: ['c1', 'c2'] },
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					agents_with_collections_count: 3,
					published_agents_with_collections_count: 2,
					collections_per_agent_count_max: 3,
					collections_per_agent_count_median: 2,
				}),
			);
		});

		it('counts only the agents that have own files', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1'), agent('a2'), agent('a3')]],
				agentFileTotals: {
					a1: { fileCount: 2, totalBytes: 20 },
					a2: { fileCount: 5, totalBytes: 50 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					agents_with_own_files_count: 2,
					own_files_per_agent_count_max: 5,
					own_files_per_agent_count_median: 3.5,
				}),
			);
		});

		it('counts only the agents that have vector stores', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1', true, 0), agent('a2', false, 3), agent('a3', true, 1)]],
			});

			expect(snapshot).toEqual(
				expect.objectContaining({
					agents_with_own_vector_stores_count: 2,
					own_vector_stores_per_agent_count_max: 3,
				}),
			);
		});

		it('counts the agents and the published agents', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1', true), agent('a2', false), agent('a3', true)]],
			});

			expect(snapshot).toEqual(
				expect.objectContaining({ agent_count: 3, published_agent_count: 2 }),
			);
		});

		it('counts the agents that use two or more collections', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1', true), agent('a2', false), agent('a3', true)]],
				agentCollectionIds: { a1: ['c1'], a2: ['c1', 'c2'], a3: ['c1', 'c2', 'c3'] },
			});

			expect(snapshot.agents_with_multiple_collections_count).toBe(2);
		});

		it('totals the own files and their bytes over all agents', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [[agent('a1'), agent('a2', false), agent('a3')]],
				agentFileTotals: {
					a1: { fileCount: 2, totalBytes: 20 },
					a2: { fileCount: 5, totalBytes: 50 },
				},
			});

			expect(snapshot).toEqual(
				expect.objectContaining({ own_files_in_agents_count: 7, total_bytes_in_own_files: 70 }),
			);
		});

		it('counts the published agents that have any knowledge', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				agentPages: [
					[
						agent('vector-store', true, 1),
						agent('collection', true),
						agent('files', true),
						agent('unpublished', false, 2),
						agent('nothing', true),
					],
				],
				agentCollectionIds: { collection: ['c1'] },
				agentFileTotals: {
					files: { fileCount: 1, totalBytes: 1 },
					unpublished: { fileCount: 4, totalBytes: 4 },
				},
			});

			expect(snapshot.published_agents_with_knowledge_count).toBe(3);
		});

		it('counts the published agents with more than 50 knowledge items', async () => {
			const snapshot = await collectSnapshot({
				collectionsFlag: true,
				collectionPages: [
					[collection('c21'), collection('c20'), collection('c30a'), collection('c30b')],
				],
				collectionFileTotals: {
					c21: { fileCount: 21, totalFileSizeBytes: 0 },
					c20: { fileCount: 20, totalFileSizeBytes: 0 },
					c30a: { fileCount: 30, totalFileSizeBytes: 0 },
					c30b: { fileCount: 30, totalFileSizeBytes: 0 },
				},
				agentPages: [
					[agent('over'), agent('exact'), agent('unpublished', false), agent('two-collections')],
				],
				agentFileTotals: {
					over: { fileCount: 30, totalBytes: 0 },
					exact: { fileCount: 30, totalBytes: 0 },
					unpublished: { fileCount: 100, totalBytes: 0 },
				},
				agentCollectionIds: {
					over: ['c21'],
					exact: ['c20'],
					'two-collections': ['c30a', 'c30b'],
				},
			});

			expect(snapshot.published_agents_with_over_50_knowledge_items_count).toBe(2);
		});

		it('reads two pages of agents', async () => {
			const { service, agentRepository } = makeService({
				collectionsFlag: true,
				agentPages: [manyAgents('a'), [agent('b1', true, 1)]],
			});

			const snapshot = await service.collect();

			expect(snapshot?.agents_with_own_vector_stores_count).toBe(501);
			expect(agentRepository.findUnarchivedVectorStoreCountsPage).toHaveBeenNthCalledWith(
				2,
				'a499',
				500,
			);
		});
	});

	describe('with the knowledge module off', () => {
		// An inactive module turns collections off, so the send rule returns no snapshot.
		it('returns no snapshot and reads no collection or file tables', async () => {
			const { service, agentRepository, knowledgeCollectionRepository, knowledgeFileRepository } =
				makeService({
					isKnowledgeActive: false,
					collectionsFlag: true,
					collectionPages: [[collection('c1')]],
					agentPages: [[agent('vs', true, 1), agent('files', true, 0)]],
					agentFileTotals: { files: { fileCount: 2, totalBytes: 20 } },
					agentCollectionIds: { files: ['c1'] },
				});

			expect(await service.collect()).toBeUndefined();
			expect(agentRepository.findUnarchivedVectorStoreCountsPage).not.toHaveBeenCalled();
			expect(knowledgeCollectionRepository.findSharedSnapshotPage).not.toHaveBeenCalled();
			expect(knowledgeCollectionRepository.findCollectionIdsByAgentIds).not.toHaveBeenCalled();
			expect(knowledgeFileRepository.getKnowledgeTotalsByAgentIds).not.toHaveBeenCalled();
		});
	});
});
