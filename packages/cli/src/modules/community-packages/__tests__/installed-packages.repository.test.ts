import type { OperationContext, TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import type { PackageDirectoryLoader } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { InstalledNodes } from '../installed-nodes.entity';
import type { InstalledNodesRepository } from '../installed-nodes.repository';
import { InstalledPackages } from '../installed-packages.entity';
import { InstalledPackagesRepository } from '../installed-packages.repository';

const ROOT: OperationContext = {};

const makePackage = (overrides: Partial<InstalledPackages> = {}): InstalledPackages =>
	Object.assign(new InstalledPackages(), {
		packageName: 'n8n-nodes-test',
		installedVersion: '1.0.0',
		installedNodes: [],
		...overrides,
	});

describe('InstalledPackagesRepository', () => {
	let create: ReturnType<typeof vi.fn>;
	let remove: ReturnType<typeof vi.fn>;
	let entityManager: ReturnType<typeof mock<EntityManager>>;
	let transactionRunner: ReturnType<typeof mock<TransactionRunner>>;
	let installedNodesRepository: ReturnType<typeof mock<InstalledNodesRepository>>;
	let repository: InstalledPackagesRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		create = vi.fn();
		remove = vi.fn();
		entityManager = mock<EntityManager>();
		Object.assign(entityManager, { create, remove });
		const dataSource = mock<DataSource>({ manager: entityManager });
		transactionRunner = mock<TransactionRunner>();
		installedNodesRepository = mock<InstalledNodesRepository>();
		repository = new InstalledPackagesRepository(
			dataSource,
			transactionRunner,
			installedNodesRepository,
		);
	});

	describe('findByPackageNameWithNodes', () => {
		test('should query by packageName with the installedNodes relation', async () => {
			const installedPackage = makePackage();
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
		test('should query all installed packages with the installedNodes relation', async () => {
			const installedPackages = [makePackage()];
			entityManager.find.mockResolvedValueOnce(installedPackages);

			const result = await repository.findAllWithNodes(ROOT);

			expect(result).toBe(installedPackages);
			expect(entityManager.find).toHaveBeenCalledWith(InstalledPackages, {
				relations: ['installedNodes'],
			});
		});
	});

	describe('removePackage', () => {
		test('should remove the package entity and return it', async () => {
			const installedPackage = makePackage();
			remove.mockResolvedValueOnce(installedPackage);

			const result = await repository.removePackage(installedPackage, ROOT);

			expect(result).toBe(installedPackage);
			expect(remove).toHaveBeenCalledWith(InstalledPackages, installedPackage);
		});
	});

	describe('saveInstalledPackageWithNodes', () => {
		test('should persist the package and each loaded node with its prefixed type in a transaction', async () => {
			const txCtx: OperationContext = {};
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => await fn(txCtx));

			const createdPackage = makePackage({ installedVersion: '1.2.3' });
			const savedPackage = makePackage({ installedVersion: '1.2.3' });
			const savedNode = Object.assign(new InstalledNodes(), {
				name: 'Test Node',
				type: 'n8n-nodes-test.testNode',
				latestVersion: 2,
			});

			create.mockReturnValueOnce(createdPackage);
			entityManager.save.mockResolvedValueOnce(savedPackage);
			installedNodesRepository.saveForPackage.mockResolvedValueOnce(savedNode);

			const packageLoader = mock<PackageDirectoryLoader>({
				packageJson: {
					name: 'n8n-nodes-test',
					version: '1.2.3',
					author: { name: 'Author', email: 'author@example.com' },
				},
				loadedNodes: [{ name: 'testNode', version: 2 }],
				nodeTypes: {
					testNode: {
						sourcePath: '',
						type: mock({ description: mock({ displayName: 'Test Node' }) }),
					},
				},
			});

			const result = await repository.saveInstalledPackageWithNodes(packageLoader, ROOT);

			expect(result).toBe(savedPackage);
			expect(result.installedNodes).toEqual([savedNode]);
			expect(create).toHaveBeenCalledWith(InstalledPackages, {
				packageName: 'n8n-nodes-test',
				installedVersion: '1.2.3',
				authorName: 'Author',
				authorEmail: 'author@example.com',
			});
			expect(entityManager.save).toHaveBeenCalledWith(InstalledPackages, createdPackage);
			expect(installedNodesRepository.saveForPackage).toHaveBeenCalledWith(
				{
					name: 'Test Node',
					type: 'n8n-nodes-test.testNode',
					latestVersion: 2,
					packageName: 'n8n-nodes-test',
				},
				txCtx,
			);
		});
	});
});
