import { testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { NODE_PACKAGE_PREFIX } from '@/constants';

import { InstalledNodes } from '../installed-nodes.entity';
import { InstalledNodesRepository } from '../installed-nodes.repository';
import { InstalledPackages } from '../installed-packages.entity';

const PACKAGE_NAME = `${NODE_PACKAGE_PREFIX}nodes-test`;

describe('InstalledNodesRepository', () => {
	let repository: InstalledNodesRepository;
	let installedPackagesTable: Repository<InstalledPackages>;
	let installedNodesTable: Repository<InstalledNodes>;

	beforeAll(async () => {
		await testModules.loadModules(['community-packages']);
		await testDb.init();
		repository = Container.get(InstalledNodesRepository);
		const dataSource = Container.get(DataSource);
		installedPackagesTable = dataSource.getRepository(InstalledPackages);
		installedNodesTable = dataSource.getRepository(InstalledNodes);
	});

	beforeEach(async () => {
		// Delete nodes before packages to satisfy the foreign key
		await installedNodesTable.delete({});
		await installedPackagesTable.delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const seedPackage = async (packageName = PACKAGE_NAME) =>
		await installedPackagesTable.save(
			installedPackagesTable.create({
				packageName,
				installedVersion: '1.0.0',
			}),
		);

	describe('saveForPackage', () => {
		test('should persist a node linked to its installed package', async () => {
			await seedPackage();

			const saved = await repository.saveForPackage(
				{
					name: 'Node A',
					type: `${PACKAGE_NAME}.nodeA`,
					latestVersion: 2,
					packageName: PACKAGE_NAME,
				},
				{},
			);

			expect(saved.name).toBe('Node A');
			expect(saved.type).toBe(`${PACKAGE_NAME}.nodeA`);
			expect(saved.latestVersion).toBe(2);

			const persisted = await installedNodesTable.find({ relations: ['package'] });
			expect(persisted).toHaveLength(1);
			expect(persisted[0].name).toBe('Node A');
			expect(persisted[0].type).toBe(`${PACKAGE_NAME}.nodeA`);
			expect(persisted[0].latestVersion).toBe(2);
			expect(persisted[0].package.packageName).toBe(PACKAGE_NAME);
		});
	});

	describe('deleteByType', () => {
		test('should delete only the node matching the given type', async () => {
			await seedPackage();
			await repository.saveForPackage(
				{
					name: 'Node A',
					type: `${PACKAGE_NAME}.nodeA`,
					latestVersion: 1,
					packageName: PACKAGE_NAME,
				},
				{},
			);
			await repository.saveForPackage(
				{
					name: 'Node B',
					type: `${PACKAGE_NAME}.nodeB`,
					latestVersion: 1,
					packageName: PACKAGE_NAME,
				},
				{},
			);

			await repository.deleteByType(`${PACKAGE_NAME}.nodeA`, {});

			const remaining = await installedNodesTable.find();
			expect(remaining).toHaveLength(1);
			expect(remaining[0].type).toBe(`${PACKAGE_NAME}.nodeB`);
		});
	});
});
