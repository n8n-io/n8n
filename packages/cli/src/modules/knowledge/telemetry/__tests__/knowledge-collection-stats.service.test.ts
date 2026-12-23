import { mock } from 'vitest-mock-extended';

import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import { KnowledgeCollectionStatsService } from '../knowledge-collection-stats.service';

describe('KnowledgeCollectionStatsService', () => {
	const repository = mock<KnowledgeCollectionRepository>();
	const service = new KnowledgeCollectionStatsService(repository);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	describe('findSnapshotPage', () => {
		it('merges the file totals into the page rows in page order', async () => {
			repository.findSharedSnapshotPage.mockResolvedValue([
				{ id: 'c1', projectId: 'p1' },
				{ id: 'c2', projectId: 'p1' },
			]);
			repository.findFileTotals.mockResolvedValue(
				new Map([
					['c2', { fileCount: 3, totalFileSizeBytes: 300 }],
					['c1', { fileCount: 1, totalFileSizeBytes: 10 }],
				]),
			);

			const rows = await service.findSnapshotPage('c0', 500);

			expect(rows).toEqual([
				{ id: 'c1', fileCount: 1, totalBytes: 10 },
				{ id: 'c2', fileCount: 3, totalBytes: 300 },
			]);
			expect(repository.findSharedSnapshotPage).toHaveBeenCalledWith('c0', 500, {});
			expect(repository.findFileTotals).toHaveBeenCalledWith(['c1', 'c2'], {});
		});

		it('gives a collection without totals zero files and zero bytes', async () => {
			repository.findSharedSnapshotPage.mockResolvedValue([{ id: 'c1', projectId: 'p1' }]);
			repository.findFileTotals.mockResolvedValue(new Map());

			expect(await service.findSnapshotPage(null, 10)).toEqual([
				{ id: 'c1', fileCount: 0, totalBytes: 0 },
			]);
		});

		it('returns an empty list and reads no totals for an empty page', async () => {
			repository.findSharedSnapshotPage.mockResolvedValue([]);

			expect(await service.findSnapshotPage(null, 10)).toEqual([]);
			expect(repository.findFileTotals).not.toHaveBeenCalled();
		});
	});

	describe('findCollectionIdsByAgentIds', () => {
		it('returns the map of the repository', async () => {
			const collectionIds = new Map([['a1', ['c1', 'c2']]]);
			repository.findCollectionIdsByAgentIds.mockResolvedValue(collectionIds);

			expect(await service.findCollectionIdsByAgentIds(['a1'])).toBe(collectionIds);
			expect(repository.findCollectionIdsByAgentIds).toHaveBeenCalledWith(['a1'], {});
		});
	});
});
