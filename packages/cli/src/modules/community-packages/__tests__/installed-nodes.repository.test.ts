import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { InstalledNodes } from '../installed-nodes.entity';
import { InstalledNodesRepository } from '../installed-nodes.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const repository = new InstalledNodesRepository(dataSource, mock<TransactionRunner>());

	return { repository, entityManager };
};

describe('InstalledNodesRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('saveNode', () => {
		it('creates and saves an installed node linked to its package', async () => {
			const { repository, entityManager } = createFixture();
			const createdNode = Object.assign(new InstalledNodes(), {
				name: 'Node A',
				type: 'n8n-nodes-test.nodeA',
				latestVersion: 2,
			});
			entityManager.create.mockReturnValueOnce(createdNode as never);
			entityManager.save.mockResolvedValueOnce(createdNode);

			const result = await repository.saveNode(
				{
					name: 'Node A',
					type: 'n8n-nodes-test.nodeA',
					latestVersion: 2,
					packageName: 'n8n-nodes-test',
				},
				ROOT,
			);

			expect(result).toBe(createdNode);
			expect(entityManager.create).toHaveBeenCalledWith(InstalledNodes, {
				name: 'Node A',
				type: 'n8n-nodes-test.nodeA',
				latestVersion: 2,
				package: { packageName: 'n8n-nodes-test' },
			});
			expect(entityManager.save).toHaveBeenCalledWith(InstalledNodes, createdNode);
		});
	});

	describe('deleteByType', () => {
		it('scopes deletion to the requested node type', async () => {
			const { repository, entityManager } = createFixture();
			entityManager.delete.mockResolvedValueOnce({ raw: [], affected: 1 });

			await repository.deleteByType('n8n-nodes-test.nodeA', ROOT);

			expect(entityManager.delete).toHaveBeenCalledWith(InstalledNodes, {
				type: 'n8n-nodes-test.nodeA',
			});
		});
	});
});
