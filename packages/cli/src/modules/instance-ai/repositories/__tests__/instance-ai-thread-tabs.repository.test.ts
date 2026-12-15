import type { AssistantThreadTabsState } from '@n8n/api-types';
import type { TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { InstanceAiThreadTabs } from '../../entities/instance-ai-thread-tabs.entity';
import { InstanceAiThreadTabsRepository } from '../instance-ai-thread-tabs.repository';

const state: AssistantThreadTabsState = {
	tabs: [{ type: 'workflow', id: 'wf-1', name: 'Sync' }],
	closedTabs: [],
	activeTab: { type: 'workflow', id: 'wf-1' },
	previewOpen: true,
};

describe('InstanceAiThreadTabsRepository', () => {
	const entityManager = mockEntityManager(InstanceAiThreadTabs);
	let repo: InstanceAiThreadTabsRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repo = new InstanceAiThreadTabsRepository(entityManager.connection, mock<TransactionRunner>());
	});

	describe('findState', () => {
		it('returns the stored tabs scoped to the thread and user', async () => {
			entityManager.findOne.mockResolvedValueOnce({ state } as InstanceAiThreadTabs);

			await expect(repo.findState('thread-1', 'user-1', {})).resolves.toEqual(state);
			expect(entityManager.findOne).toHaveBeenCalledWith(InstanceAiThreadTabs, {
				where: { threadId: 'thread-1', userId: 'user-1' },
				select: ['state'],
			});
		});

		it('returns null when no tabs are stored', async () => {
			entityManager.findOne.mockResolvedValueOnce(null);

			await expect(repo.findState('thread-1', 'user-1', {})).resolves.toBeNull();
		});
	});

	describe('saveState', () => {
		it('upserts the stored tabs keyed by threadId and userId', async () => {
			entityManager.upsert.mockResolvedValueOnce({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			await expect(repo.saveState('thread-1', 'user-1', state, {})).resolves.toBeUndefined();
			expect(entityManager.upsert).toHaveBeenCalledWith(
				InstanceAiThreadTabs,
				{
					threadId: 'thread-1',
					userId: 'user-1',
					state,
					updatedAt: expect.any(Date),
				},
				['threadId', 'userId'],
			);
		});
	});
});
