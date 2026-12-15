import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { InstalledNodes } from '../installed-nodes.entity';
import { InstalledNodesRepository } from '../installed-nodes.repository';

const ROOT: OperationContext = {};

describe('InstalledNodesRepository', () => {
	let create = vi.fn();
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let repository: InstalledNodesRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		create = vi.fn();
		entityManager = mock<EntityManager>({ create });
		const dataSource = mock<DataSource>({ manager: entityManager });
		repository = new InstalledNodesRepository(dataSource, mock<TransactionRunner>());
	});

	describe('saveForPackage', () => {
		it('creates and saves an installed node linked to its package', async () => {
			const createdNode = new InstalledNodes();
			const savedNode = Object.assign(new InstalledNodes(), {
				name: 'Test Node',
				type: 'n8n-nodes-test.testNode',
				latestVersion: 2,
			});
			create.mockReturnValueOnce(createdNode);
			entityManager.save.mockResolvedValueOnce(savedNode);

			const result = await repository.saveForPackage(
				{
					name: 'Test Node',
					type: 'n8n-nodes-test.testNode',
					latestVersion: 2,
					packageName: 'n8n-nodes-test',
				},
				ROOT,
			);

			expect(result).toBe(savedNode);
			expect(entityManager.create).toHaveBeenCalledWith(InstalledNodes, {
				name: 'Test Node',
				type: 'n8n-nodes-test.testNode',
				latestVersion: 2,
				package: { packageName: 'n8n-nodes-test' },
			});
			expect(entityManager.save).toHaveBeenCalledWith(InstalledNodes, createdNode);
		});
	});

	describe('deleteByType', () => {
		it('deletes only installed nodes matching the given type', async () => {
			await repository.deleteByType('n8n-nodes-test.testNode', ROOT);

			expect(entityManager.delete).toHaveBeenCalledWith(InstalledNodes, {
				type: 'n8n-nodes-test.testNode',
			});
		});
	});
});
