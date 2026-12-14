import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import type { PackageDirectoryLoader } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { InstalledNodes } from '../installed-nodes.entity';
import type { InstalledNodesRepository } from '../installed-nodes.repository';
import { InstalledPackages } from '../installed-packages.entity';
import { InstalledPackagesRepository } from '../installed-packages.repository';

const ROOT: OperationContext = {};

const createFixture = () => {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager: entityManager });
	const transactionRunner = mock<TransactionRunner>();
	const installedNodesRepository = mock<InstalledNodesRepository>();
	const repository = new InstalledPackagesRepository(
		dataSource,
		transactionRunner,
		installedNodesRepository,
	);

	return { repository, entityManager, transactionRunner, installedNodesRepository };
};

describe('InstalledPackagesRepository', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('findByPackageNameWithNodes', () => {
		it('queries by packageName and loads the installedNodes relation', async () => {
			const { repository, entityManager } = createFixture();
			const installedPackage = Object.assign(new InstalledPackages(), {
				packageName: 'n8n-nodes-test',
				installedVersion: '1.0.0',
				installedNodes: [],
			});
			entityManager.findOne.mockResolvedValueOnce(installedPackage);

			const result = await repository.findByPackageNameWithNodes('n8n-nodes-test', ROOT);

			expect(result).toBe(installedPackage);
			expect(entityManager.findOne).toHaveBeenCalledWith(InstalledPackages, {
				where: { packageName: 'n8n-nodes-test' },
				relations: ['installedNodes'],
			});
		});
	});

	describe('findAllWithNodes', () => {
		it('loads all installed packages with their installedNodes relation', async () => {
			const { repository, entityManager } = createFixture();
			const installedPackages = [
				Object.assign(new InstalledPackages(), {
					packageName: 'n8n-nodes-test',
					installedVersion: '1.0.0',
					installedNodes: [],
				}),
			];
			entityManager.find.mockResolvedValueOnce(installedPackages);

			const result = await repository.findAllWithNodes(ROOT);

			expect(result).toBe(installedPackages);
			expect(entityManager.find).toHaveBeenCalledWith(InstalledPackages, {
				relations: ['installedNodes'],
			});
		});
	});

	describe('removePackage', () => {
		it('removes the requested package record and returns it', async () => {
			const { repository, entityManager } = createFixture();
			const installedPackage = Object.assign(new InstalledPackages(), {
				packageName: 'n8n-nodes-test',
				installedVersion: '1.0.0',
			});
			entityManager.remove.mockResolvedValueOnce(installedPackage as never);

			const result = await repository.removePackage(installedPackage, ROOT);

			expect(result).toBe(installedPackage);
			expect(entityManager.remove).toHaveBeenCalledWith(InstalledPackages, installedPackage);
		});
	});

	describe('saveInstalledPackageWithNodes', () => {
		it('persists the package and each loaded node with its qualified type in a transaction', async () => {
			const { repository, entityManager, transactionRunner, installedNodesRepository } =
				createFixture();
			const txCtx: OperationContext = {};
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => await fn(txCtx));

			const savedPackage = Object.assign(new InstalledPackages(), {
				packageName: 'n8n-nodes-test',
				installedVersion: '1.0.0',
			});
			const savedNode = Object.assign(new InstalledNodes(), {
				name: 'Node A',
				type: 'n8n-nodes-test.nodeA',
				latestVersion: 2,
			});
			entityManager.create.mockReturnValueOnce(savedPackage as never);
			entityManager.save.mockResolvedValueOnce(savedPackage);
			installedNodesRepository.saveNode.mockResolvedValueOnce(savedNode);

			const loader = mock<PackageDirectoryLoader>({
				packageJson: {
					name: 'n8n-nodes-test',
					version: '1.0.0',
					author: { name: 'Author', email: 'a@n8n.io' },
				},
				loadedNodes: [{ name: 'nodeA', version: 2 }],
				nodeTypes: {
					nodeA: {
						type: { description: { displayName: 'Node A' } },
					},
				},
			});

			const result = await repository.saveInstalledPackageWithNodes(loader, ROOT);

			expect(result).toBe(savedPackage);
			expect(result.installedNodes).toEqual([savedNode]);
			expect(transactionRunner.run).toHaveBeenCalledWith(ROOT, expect.any(Function));
			expect(entityManager.create).toHaveBeenCalledWith(InstalledPackages, {
				packageName: 'n8n-nodes-test',
				installedVersion: '1.0.0',
				authorName: 'Author',
				authorEmail: 'a@n8n.io',
			});
			expect(entityManager.save).toHaveBeenCalledWith(InstalledPackages, savedPackage);
			expect(installedNodesRepository.saveNode).toHaveBeenCalledWith(
				{
					name: 'Node A',
					type: 'n8n-nodes-test.nodeA',
					latestVersion: 2,
					packageName: 'n8n-nodes-test',
				},
				txCtx,
			);
		});
	});
});
