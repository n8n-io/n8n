import { testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import type { PackageDirectoryLoader } from 'n8n-core';

import { NODE_PACKAGE_PREFIX } from '@/constants';

import { InstalledNodes } from '../installed-nodes.entity';
import { InstalledPackages } from '../installed-packages.entity';
import { InstalledPackagesRepository } from '../installed-packages.repository';

const PACKAGE_NAME = `${NODE_PACKAGE_PREFIX}test`;
const OTHER_PACKAGE_NAME = `${NODE_PACKAGE_PREFIX}other`;

type LoaderNode = { name: string; displayName: string; version: number };

const buildLoader = (
	version: string,
	nodes: LoaderNode[],
	packageName = PACKAGE_NAME,
): PackageDirectoryLoader =>
	({
		packageJson: { name: packageName, version, author: { name: 'Author', email: 'a@n8n.io' } },
		loadedNodes: nodes.map(({ name, version: nodeVersion }) => ({ name, version: nodeVersion })),
		nodeTypes: Object.fromEntries(
			nodes.map(({ name, displayName }) => [name, { type: { description: { displayName } } }]),
		),
	}) as unknown as PackageDirectoryLoader;

describe('InstalledPackagesRepository', () => {
	let repository: InstalledPackagesRepository;
	let installedPackagesTable: Repository<InstalledPackages>;
	let installedNodesTable: Repository<InstalledNodes>;

	beforeAll(async () => {
		await testModules.loadModules(['community-packages']);
		await testDb.init();
		repository = Container.get(InstalledPackagesRepository);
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

	describe('replaceInstalledPackageWithNodes', () => {
		test('should replace the previous package and its nodes in a single record', async () => {
			const previous = await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [
					{ name: 'nodeA', displayName: 'Node A', version: 1 },
					{ name: 'nodeOld', displayName: 'Node Old', version: 1 },
				]),
				{},
			);

			const replaced = await repository.replaceInstalledPackageWithNodes(
				previous,
				buildLoader('2.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 2 }]),
				{},
			);

			expect(replaced.installedNodes).toHaveLength(1);
			expect(replaced.installedNodes[0].type).toBe(`${PACKAGE_NAME}.nodeA`);

			const packages = await installedPackagesTable.find({ relations: ['installedNodes'] });
			expect(packages).toHaveLength(1);
			expect(packages[0].packageName).toBe(PACKAGE_NAME);
			expect(packages[0].installedVersion).toBe('2.0.0');

			const nodes = await installedNodesTable.find();
			expect(nodes).toHaveLength(1);
			expect(nodes[0].type).toBe(`${PACKAGE_NAME}.nodeA`);
			expect(nodes[0].latestVersion).toBe(2);
		});

		test('should preserve the previous record when persisting the new one fails', async () => {
			const previous = await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 1 }]),
				{},
			);

			// A loader whose nodeTypes lack the loaded node makes the transaction throw mid-way
			const brokenLoader = {
				packageJson: { name: PACKAGE_NAME, version: '2.0.0' },
				loadedNodes: [{ name: 'missing', version: 1 }],
				nodeTypes: {},
			} as unknown as PackageDirectoryLoader;

			await expect(
				repository.replaceInstalledPackageWithNodes(previous, brokenLoader, {}),
			).rejects.toThrow();

			const packages = await installedPackagesTable.find({ relations: ['installedNodes'] });
			expect(packages).toHaveLength(1);
			expect(packages[0].installedVersion).toBe('1.0.0');
			expect(packages[0].installedNodes).toHaveLength(1);
		});
	});

	describe('findByPackageNameWithNodes', () => {
		test('should return only the matching package with its installed nodes', async () => {
			await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 1 }], PACKAGE_NAME),
				{},
			);
			await repository.saveInstalledPackageWithNodes(
				buildLoader(
					'2.0.0',
					[{ name: 'nodeB', displayName: 'Node B', version: 3 }],
					OTHER_PACKAGE_NAME,
				),
				{},
			);

			const found = await repository.findByPackageNameWithNodes(OTHER_PACKAGE_NAME, {});

			expect(found).not.toBeNull();
			expect(found?.packageName).toBe(OTHER_PACKAGE_NAME);
			expect(found?.installedVersion).toBe('2.0.0');
			expect(found?.installedNodes).toHaveLength(1);
			expect(found?.installedNodes[0].type).toBe(`${OTHER_PACKAGE_NAME}.nodeB`);
			expect(found?.installedNodes[0].latestVersion).toBe(3);
		});

		test('should return null when no package matches the given name', async () => {
			await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 1 }], PACKAGE_NAME),
				{},
			);

			const found = await repository.findByPackageNameWithNodes(OTHER_PACKAGE_NAME, {});

			expect(found).toBeNull();
		});
	});

	describe('findAllWithNodes', () => {
		test('should return all installed packages with their installed nodes', async () => {
			await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 1 }], PACKAGE_NAME),
				{},
			);
			await repository.saveInstalledPackageWithNodes(
				buildLoader(
					'2.0.0',
					[{ name: 'nodeB', displayName: 'Node B', version: 2 }],
					OTHER_PACKAGE_NAME,
				),
				{},
			);

			const packages = await repository.findAllWithNodes({});
			const byName = new Map(packages.map((pkg) => [pkg.packageName, pkg]));

			expect(packages).toHaveLength(2);
			expect(byName.get(PACKAGE_NAME)?.installedNodes).toHaveLength(1);
			expect(byName.get(PACKAGE_NAME)?.installedNodes[0].type).toBe(`${PACKAGE_NAME}.nodeA`);
			expect(byName.get(OTHER_PACKAGE_NAME)?.installedNodes).toHaveLength(1);
			expect(byName.get(OTHER_PACKAGE_NAME)?.installedNodes[0].type).toBe(
				`${OTHER_PACKAGE_NAME}.nodeB`,
			);
		});
	});

	describe('removePackage', () => {
		test('should delete the package and return it without affecting other packages', async () => {
			const first = await repository.saveInstalledPackageWithNodes(
				buildLoader('1.0.0', [{ name: 'nodeA', displayName: 'Node A', version: 1 }], PACKAGE_NAME),
				{},
			);
			await repository.saveInstalledPackageWithNodes(
				buildLoader(
					'2.0.0',
					[{ name: 'nodeB', displayName: 'Node B', version: 2 }],
					OTHER_PACKAGE_NAME,
				),
				{},
			);

			const removed = await repository.removePackage(first, {});

			expect(removed).toBe(first);
			const remaining = await installedPackagesTable.find({ relations: ['installedNodes'] });
			expect(remaining).toHaveLength(1);
			expect(remaining[0].packageName).toBe(OTHER_PACKAGE_NAME);
			expect(remaining[0].installedNodes).toHaveLength(1);
		});
	});
});
