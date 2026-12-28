import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
// `node:fs` is mocked globally in `test/setup-mocks.ts`
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { InstanceSettings } from 'n8n-core';
import { tmpdir } from 'node:os';
import path from 'path';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CommunityNodeTypesService } from '@/modules/community-packages/community-node-types.service';
import { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import { CommunityPackagesModule } from '@/modules/community-packages/community-packages.module';
import { CommunityPackagesService } from '@/modules/community-packages/community-packages.service';
import type { InstalledNodes } from '@/modules/community-packages/installed-nodes.entity';
import type { InstalledPackages } from '@/modules/community-packages/installed-packages.entity';

import { COMMUNITY_PACKAGE_VERSION } from '../../../../test/integration/shared/constants';
import { createOwner } from '../../../../test/integration/shared/db/users';
import type { SuperAgentTest } from '../../../../test/integration/shared/types';
import {
	setupTestServer,
	mockPackage,
	mockNode,
	mockPackageName,
} from '../../../../test/integration/shared/utils';

const communityPackagesService = mockInstance(CommunityPackagesService, {
	hasMissingPackages: false,
});
mockInstance(LoadNodesAndCredentials);
mockInstance(CommunityNodeTypesService);

const testServer = setupTestServer({
	endpointGroups: ['community-packages'],
	modules: ['community-packages'],
});

const commonUpdatesProps = {
	createdAt: new Date(),
	updatedAt: new Date(),
	installedVersion: COMMUNITY_PACKAGE_VERSION.CURRENT,
	updateAvailable: COMMUNITY_PACKAGE_VERSION.UPDATED,
};

const parsedNpmPackageName = {
	packageName: 'test',
	rawString: 'test',
};

let authAgent: SuperAgentTest;

beforeAll(async () => {
	const ownerShell = await createOwner();
	authAgent = testServer.authAgentFor(ownerShell);
});

beforeEach(() => {
	jest.resetAllMocks();
});

describe('GET /community-packages', () => {
	test('should respond 200 if no nodes are installed', async () => {
		communityPackagesService.getAllInstalledPackages.mockResolvedValue([]);
		const {
			body: { data },
		} = await authAgent.get('/community-packages').expect(200);

		expect(data).toHaveLength(0);
	});

	test('should return list of one installed package and node', async () => {
		const pkg = mockPackage();
		const node = mockNode(pkg.packageName);
		pkg.installedNodes = [node];
		communityPackagesService.getAllInstalledPackages.mockResolvedValue([pkg]);
		communityPackagesService.matchPackagesWithUpdates.mockReturnValue([pkg]);

		const {
			body: { data },
		} = await authAgent.get('/community-packages').expect(200);

		expect(data).toHaveLength(1);
		expect(data[0].installedNodes).toHaveLength(1);
	});

	test('should return list of multiple installed packages and nodes', async () => {
		const pkgA = mockPackage();
		const nodeA = mockNode(pkgA.packageName);

		const pkgB = mockPackage();
		const nodeB = mockNode(pkgB.packageName);
		const nodeC = mockNode(pkgB.packageName);

		communityPackagesService.getAllInstalledPackages.mockResolvedValue([pkgA, pkgB]);

		communityPackagesService.matchPackagesWithUpdates.mockReturnValue([
			{
				...commonUpdatesProps,
				packageName: pkgA.packageName,
				installedNodes: [nodeA],
			},
			{
				...commonUpdatesProps,
				packageName: pkgB.packageName,
				installedNodes: [nodeB, nodeC],
			},
		]);

		const {
			body: { data },
		} = await authAgent.get('/community-packages').expect(200);

		expect(data).toHaveLength(2);

		const allNodes = data.reduce(
			(acc: InstalledNodes[], cur: InstalledPackages) => acc.concat(cur.installedNodes),
			[],
		);

		expect(allNodes).toHaveLength(3);
	});

	test('should not check for updates if no packages installed', async () => {
		await authAgent.get('/community-packages');

		expect(communityPackagesService.executeNpmCommand).not.toHaveBeenCalled();
	});

	test('should check for updates if packages installed', async () => {
		communityPackagesService.getAllInstalledPackages.mockResolvedValue([mockPackage()]);

		await authAgent.get('/community-packages').expect(200);

		const args = [['outdated', '--json'], { doNotHandleError: true }];

		expect(communityPackagesService.executeNpmCommand).toHaveBeenCalledWith(...args);
	});

	test('should report package updates if available', async () => {
		const pkg = mockPackage();
		communityPackagesService.getAllInstalledPackages.mockResolvedValue([pkg]);

		communityPackagesService.executeNpmCommand.mockImplementation(() => {
			throw {
				code: 1,
				stdout: JSON.stringify({
					[pkg.packageName]: {
						current: COMMUNITY_PACKAGE_VERSION.CURRENT,
						wanted: COMMUNITY_PACKAGE_VERSION.CURRENT,
						latest: COMMUNITY_PACKAGE_VERSION.UPDATED,
						location: path.join('node_modules', pkg.packageName),
					},
				}),
			};
		});

		communityPackagesService.matchPackagesWithUpdates.mockReturnValue([
			{
				packageName: 'test',
				installedNodes: [],
				...commonUpdatesProps,
			},
		]);

		const {
			body: { data },
		} = await authAgent.get('/community-packages').expect(200);

		const [returnedPkg] = data;

		expect(returnedPkg.installedVersion).toBe(COMMUNITY_PACKAGE_VERSION.CURRENT);
		expect(returnedPkg.updateAvailable).toBe(COMMUNITY_PACKAGE_VERSION.UPDATED);
	});
});

describe('POST /community-packages', () => {
	test('should reject if package name is missing', async () => {
		await authAgent.post('/community-packages').expect(400);
	});

	test('should reject if package is duplicate', async () => {
		communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage());
		communityPackagesService.isPackageInstalled.mockResolvedValue(true);
		communityPackagesService.hasPackageLoaded.mockReturnValue(true);
		communityPackagesService.parseNpmPackageName.mockReturnValue(parsedNpmPackageName);

		const {
			body: { message },
		} = await authAgent.post('/community-packages').send({ name: mockPackageName() }).expect(400);

		expect(message).toContain('already installed');
	});

	test('should allow installing packages that could not be loaded', async () => {
		communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage());
		communityPackagesService.hasPackageLoaded.mockReturnValue(false);
		communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
		communityPackagesService.parseNpmPackageName.mockReturnValue(parsedNpmPackageName);
		communityPackagesService.installPackage.mockResolvedValue(mockPackage());

		await authAgent.post('/community-packages').send({ name: mockPackageName() }).expect(200);

		expect(communityPackagesService.removePackageFromMissingList).toHaveBeenCalled();
	});

	test('should not install a banned package', async () => {
		communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'Banned' });
		communityPackagesService.parseNpmPackageName.mockReturnValue(parsedNpmPackageName);

		const {
			body: { message },
		} = await authAgent.post('/community-packages').send({ name: mockPackageName() }).expect(400);

		expect(message).toContain('banned');
	});
});

describe('DELETE /community-packages', () => {
	test('should not delete if package name is empty', async () => {
		await authAgent.delete('/community-packages').expect(400);
	});

	test('should reject if package is not installed', async () => {
		const {
			body: { message },
		} = await authAgent
			.delete('/community-packages')
			.query({ name: mockPackageName() })
			.expect(400);

		expect(message).toContain('not installed');
	});

	test('should uninstall package', async () => {
		communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage());

		await authAgent.delete('/community-packages').query({ name: mockPackageName() }).expect(200);

		expect(communityPackagesService.removePackage).toHaveBeenCalledTimes(1);
	});
});

describe('PATCH /community-packages', () => {
	test('should reject if package name is empty', async () => {
		await authAgent.patch('/community-packages').expect(400);
	});

	test('should reject if package is not installed', async () => {
		communityPackagesService.parseNpmPackageName.mockReturnValue(parsedNpmPackageName);

		const {
			body: { message },
		} = await authAgent.patch('/community-packages').send({ name: mockPackageName() }).expect(400);

		expect(message).toContain('not installed');
	});

	test('should update a package', async () => {
		communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage());
		communityPackagesService.parseNpmPackageName.mockReturnValue(parsedNpmPackageName);

		await authAgent.patch('/community-packages').send({ name: mockPackageName() });

		expect(communityPackagesService.updatePackage).toHaveBeenCalledTimes(1);
	});
});

// The module's `loadDir()` provider is what startup goes through
// (`ModuleRegistry` → `LoadNodesAndCredentials`). When it returns `null`,
// no installed community package is loaded.
describe('community packages loading at startup', () => {
	let downloadDir: string;
	let nodeModulesDir: string;
	let config: CommunityPackagesConfig;
	let logger: jest.Mocked<Logger>;
	let originalSettings: InstanceSettings;
	let originalLogger: Logger;

	const writePackage = (name: string) => {
		const dir = path.join(nodeModulesDir, name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
	};

	beforeEach(() => {
		downloadDir = mkdtempSync(path.join(tmpdir(), 'n8n-community-packages-'));
		nodeModulesDir = path.join(downloadDir, 'node_modules');
		mkdirSync(nodeModulesDir);

		config = Container.get(CommunityPackagesConfig);
		originalSettings = Container.get(InstanceSettings);
		originalLogger = Container.get(Logger);
		mockInstance(InstanceSettings, { nodesDownloadDir: downloadDir });
		logger = mockInstance(Logger);
	});

	afterEach(() => {
		config.enabled = true;
		config.preventLoading = false;
		Container.set(InstanceSettings, originalSettings);
		Container.set(Logger, originalLogger);
		rmSync(downloadDir, { recursive: true, force: true });
	});

	test('returns the packages directory when community packages are loaded', async () => {
		writePackage('n8n-nodes-good');

		const loadDir = await Container.get(CommunityPackagesModule).loadDir();

		expect(loadDir).toBe(nodeModulesDir);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	test.each([
		['N8N_COMMUNITY_PACKAGES_ENABLED', { enabled: false }],
		['N8N_COMMUNITY_PACKAGES_PREVENT_LOADING', { preventLoading: true }],
	])(
		'returns no directory and logs the installed packages when %s is set',
		async (setting, overrides) => {
			writePackage('n8n-nodes-good');
			writePackage('@acme/n8n-nodes-scoped');
			Object.assign(config, overrides);

			const loadDir = await Container.get(CommunityPackagesModule).loadDir();

			expect(loadDir).toBeNull();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			const [message] = logger.warn.mock.calls[0];
			expect(message).toContain(setting);
			expect(message).toContain('n8n-nodes-good');
			expect(message).toContain('@acme/n8n-nodes-scoped');
		},
	);

	test('logs nothing when no packages are installed', async () => {
		config.enabled = false;

		const loadDir = await Container.get(CommunityPackagesModule).loadDir();

		expect(loadDir).toBeNull();
		expect(logger.warn).not.toHaveBeenCalled();
	});
});
