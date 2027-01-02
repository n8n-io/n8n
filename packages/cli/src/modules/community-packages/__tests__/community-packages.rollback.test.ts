import type { Logger } from '@n8n/backend-common';
import type { HttpRequestClient, OutboundHttp } from '@n8n/backend-network';
import { mockInstance } from '@n8n/backend-test-utils';
import type { InstanceSettings, PackageDirectoryLoader } from 'n8n-core';
import { N8N_NODES_API_VERSION } from '@n8n/constants';
import { parseNodesApiLevel } from 'n8n-workflow';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { RESPONSE_ERROR_MESSAGES } from '@/constants';
import { CredentialTypeConflictError } from '@/errors/response-errors/credential-type-conflict.error';
import type { License } from '@/license';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { Publisher } from '@n8n/backend-services';

import type { CommunityPackagesConfig } from '../community-packages.config';
import { CommunityPackagesService } from '../community-packages.service';
import type { InstalledPackages } from '../installed-packages.entity';
import { InstalledPackagesRepository } from '../installed-packages.repository';
import { executeNpmCommand } from '../npm-utils';

// Use a plain `execFile` mock (no `[util.promisify.custom]` symbol). Vitest's
// automock preserves that symbol from the real module, which makes the source's
// module-level `promisify(execFile)` bypass the mock and call the real binary.
vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('../npm-utils', async () => ({
	...(await vi.importActual<typeof import('../npm-utils')>('../npm-utils')),
	executeNpmCommand: vi.fn(),
	checkIfVersionExistsOrThrow: vi.fn().mockResolvedValue(true),
	verifyIntegrity: vi.fn().mockResolvedValue(undefined),
}));

const PACKAGE_NAME = 'n8n-nodes-test';
const TARBALL_NAME = `${PACKAGE_NAME}-2.0.0.tgz`;

const { major: supportedMajor, minor: supportedMinor } = parseNodesApiLevel(N8N_NODES_API_VERSION)!;
const oneMinorAboveSupported = `${supportedMajor}.${supportedMinor + 1}`;

/**
 * Exercises the install rollback against a real filesystem rather than mocked `fs`
 * calls. The bug being guarded here is a directory that is deleted with no backup
 * left, which only a real `existsSync` can prove did not happen.
 */
describe('CommunityPackagesService install rollback (real filesystem)', () => {
	const license = mock<License>();
	const config = mock<CommunityPackagesConfig>({
		enabled: true,
		preventLoading: false,
		reinstallMissing: false,
		registry: 'https://registry.npmjs.org',
		unverifiedEnabled: true,
		authToken: '',
	});
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
	const installedPackageRepository = mockInstance(InstalledPackagesRepository);
	const logger = mock<Logger>();
	const publisher = mock<Publisher>();
	const request = vi.fn();
	const outboundHttp = mock<OutboundHttp>({
		requests: vi.fn().mockReturnValue(mock<HttpRequestClient>({ request })),
	});

	let nodesDownloadDir: string;
	let packageDirectory: string;
	let communityPackagesService: CommunityPackagesService;

	/** The `package.json` the mocked `tar` extracts, i.e. what the download delivers. */
	let downloadedPackageJson: Record<string, unknown>;

	/** The file that proves the originally installed directory is still the one on disk. */
	const markerPath = () => path.join(packageDirectory, 'marker.txt');

	const nodeModulesEntries = async () => await readdir(path.join(nodesDownloadDir, 'node_modules'));

	const ledgerDependencies = async () =>
		JSON.parse(await readFile(path.join(nodesDownloadDir, 'package.json'), 'utf-8')).dependencies;

	beforeEach(async () => {
		vi.clearAllMocks();

		nodesDownloadDir = await mkdtemp(path.join(tmpdir(), 'n8n-community-packages-'));
		packageDirectory = path.join(nodesDownloadDir, 'node_modules', PACKAGE_NAME);

		// The ledger, plus a package already installed on disk at 1.0.0.
		await writeFile(
			path.join(nodesDownloadDir, 'package.json'),
			JSON.stringify({
				name: 'installed-nodes',
				private: true,
				dependencies: { [PACKAGE_NAME]: '1.0.0' },
			}),
			'utf-8',
		);
		await mkdir(packageDirectory, { recursive: true });
		await writeFile(
			path.join(packageDirectory, 'package.json'),
			JSON.stringify({ name: PACKAGE_NAME, version: '1.0.0' }),
			'utf-8',
		);
		await writeFile(markerPath(), 'installed-and-working', 'utf-8');

		downloadedPackageJson = { name: PACKAGE_NAME, version: '2.0.0' };

		// `npm pack` drops a tarball in the download folder; `npm install` is a no-op here.
		vi.mocked(executeNpmCommand).mockImplementation(async (args: string[]) => {
			if (args[0] === 'pack') {
				await writeFile(path.join(nodesDownloadDir, TARBALL_NAME), 'tarball', 'utf-8');
				return TARBALL_NAME;
			}
			return 'Done';
		});

		// Stand in for `tar -xzf`: write the 2.0.0 payload into the target directory.
		vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
			const cmdArgs = args[1] as string[];
			const target = cmdArgs[cmdArgs.indexOf('-C') + 1];
			const callback = args[args.length - 1] as (
				error: Error | null,
				stdout: string,
				stderr: string,
			) => void;

			// Report a write failure as a `tar` failure, so it surfaces instead of leaving the
			// callback uncalled and the test hanging.
			void writeFile(
				path.join(target, 'package.json'),
				JSON.stringify(downloadedPackageJson),
				'utf-8',
			).then(
				() => callback(null, 'Done', ''),
				(error: Error) => callback(error, '', ''),
			);
		}) as unknown as typeof execFile);

		loadNodesAndCredentials.loadPackage.mockResolvedValue(
			mock<PackageDirectoryLoader>({ loadedNodes: [{ name: 'node', version: 1 }] }),
		);
		loadNodesAndCredentials.unloadPackage.mockResolvedValue(undefined);
		loadNodesAndCredentials.postProcessLoaders.mockResolvedValue(undefined);
		installedPackageRepository.saveInstalledPackageWithNodes.mockResolvedValue(
			mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '2.0.0' }),
		);
		publisher.publishCommand.mockResolvedValue(undefined);

		communityPackagesService = new CommunityPackagesService(
			mock<InstanceSettings>({ nodesDownloadDir }),
			logger,
			installedPackageRepository,
			loadNodesAndCredentials,
			publisher,
			license,
			config,
			outboundHttp,
		);
	});

	afterEach(async () => {
		await rm(nodesDownloadDir, { recursive: true, force: true });
	});

	describe('fresh install over a pre-existing directory', () => {
		test('keeps the existing package when the download fails', async () => {
			vi.mocked(executeNpmCommand).mockRejectedValueOnce(new Error('download failed'));

			await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow(
				'download failed',
			);

			expect(existsSync(markerPath())).toBe(true);
			expect(
				JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf-8')),
			).toEqual({ name: PACKAGE_NAME, version: '1.0.0' });
			// The restored directory has to stay listed, or `npm outdated` stops seeing it.
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
		});

		test('keeps the existing package when loading the downloaded one fails', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(new Error('broken package'));

			await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow(
				'The specified package could not be loaded',
			);

			expect(existsSync(markerPath())).toBe(true);
			// The restored directory is loaded again, so its nodes stay available.
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenCalledTimes(2);
			// The download got as far as writing 2.0.0 to the ledger, so it has to be rolled back.
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
		});

		test('keeps the existing package and reports the clashing credential types', async () => {
			const conflictError = new CredentialTypeConflictError(PACKAGE_NAME, {
				awsAssumeRole: 'n8n-nodes-base',
			});
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(conflictError);

			// Unwrapped, so the caller sees which credential types clash.
			await expect(
				communityPackagesService.installPackage(PACKAGE_NAME, undefined, undefined, {
					rejectCredentialTypeConflicts: true,
				}),
			).rejects.toBe(conflictError);

			expect(logger.error).toHaveBeenCalledWith(conflictError.message);
			expect(existsSync(markerPath())).toBe(true);
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenCalledTimes(2);
			// The restored package is loaded without the check, so it keeps working.
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenNthCalledWith(2, PACKAGE_NAME);
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
		});

		test('keeps the existing package when the downloaded one has no loadable nodes', async () => {
			loadNodesAndCredentials.loadPackage.mockResolvedValueOnce(
				mock<PackageDirectoryLoader>({ loadedNodes: [] }),
			);

			await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow();

			expect(existsSync(markerPath())).toBe(true);
		});

		test('leaves no backup directory behind once the install succeeds', async () => {
			await communityPackagesService.installPackage(PACKAGE_NAME);

			expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
			// The new version replaced the old one, marker and all.
			expect(existsSync(markerPath())).toBe(false);
		});
	});

	describe('fresh install with no pre-existing directory', () => {
		beforeEach(async () => {
			// Nothing on disk and no ledger entry to fall back on, unlike the shared beforeEach.
			await rm(packageDirectory, { recursive: true, force: true });
			await writeFile(
				path.join(nodesDownloadDir, 'package.json'),
				JSON.stringify({ name: 'installed-nodes', private: true, dependencies: {} }),
				'utf-8',
			);
		});

		test('drops the loader when saving the install to the database fails', async () => {
			installedPackageRepository.saveInstalledPackageWithNodes.mockRejectedValueOnce(
				new Error('DB unreachable'),
			);

			await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow(
				'Failed to save installed package',
			);

			// The install is reported as failed with no database record and no directory left,
			// so the loader for what it briefly loaded must go too.
			expect(loadNodesAndCredentials.unloadPackage).toHaveBeenCalledTimes(2);
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenCalledTimes(1);
			expect(await nodeModulesEntries()).toEqual([]);
			expect(await ledgerDependencies()).toEqual({});
		});

		test('drops the loader when the downloaded package has no loadable nodes', async () => {
			loadNodesAndCredentials.loadPackage.mockResolvedValueOnce(
				mock<PackageDirectoryLoader>({ loadedNodes: [] }),
			);

			await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow();

			expect(loadNodesAndCredentials.unloadPackage).toHaveBeenCalledTimes(2);
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenCalledTimes(1);
			expect(await nodeModulesEntries()).toEqual([]);
		});
	});

	describe('update that fails on a file missing from the new package tree', () => {
		const oldEntryPath = () => path.join(packageDirectory, 'node_modules', 'dep', 'lib', 'old.js');

		/** The error Node.js throws when it opens an entry file that a cached `package.json` points to. */
		const enoent = (filePath: string) =>
			Object.assign(new Error(`ENOENT: no such file or directory, open '${filePath}'`), {
				code: 'ENOENT',
				path: filePath,
			});

		const update = async () =>
			await communityPackagesService.updatePackage(
				PACKAGE_NAME,
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '1.0.0' }),
				'2.0.0',
			);

		beforeEach(async () => {
			// The 1.0.0 tree has the dependency entry file. The downloaded 2.0.0 tree does not.
			await mkdir(path.dirname(oldEntryPath()), { recursive: true });
			await writeFile(oldEntryPath(), '', 'utf-8');
		});

		test('rolls back and tells the user to restart n8n', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(enoent(oldEntryPath()));

			await expect(update()).rejects.toThrow(
				`Package "${PACKAGE_NAME}" could not be loaded while n8n is running`,
			);

			// The rollback put 1.0.0 back, so the file exists again and its nodes are reloaded.
			expect(existsSync(markerPath())).toBe(true);
			expect(existsSync(oldEntryPath())).toBe(true);
			expect(loadNodesAndCredentials.loadPackage).toHaveBeenCalledTimes(2);
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
		});

		test('finds the missing file in the cause of a wrapped error', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(
				new Error('Failed to load node', { cause: enoent(oldEntryPath()) }),
			);

			await expect(update()).rejects.toThrow('could not be loaded while n8n is running');
		});

		test('keeps the generic error when the missing file is outside the package', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(
				enoent(path.join(nodesDownloadDir, 'elsewhere.js')),
			);

			await expect(update()).rejects.toThrow(RESPONSE_ERROR_MESSAGES.PACKAGE_LOADING_FAILED);
		});

		test('keeps the generic error when the file exists in the new package tree', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(
				enoent(path.join(packageDirectory, 'package.json')),
			);

			await expect(update()).rejects.toThrow(RESPONSE_ERROR_MESSAGES.PACKAGE_LOADING_FAILED);
		});
	});

	describe('node API version guard', () => {
		beforeEach(() => {
			installedPackageRepository.replaceInstalledPackageWithNodes.mockResolvedValue(
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '2.0.0' }),
			);
			publisher.publishCommand.mockResolvedValue(undefined);
		});

		const updateToIncompatible = async (n8nNodesApiVersion: unknown) => {
			downloadedPackageJson = { name: PACKAGE_NAME, version: '2.0.0', n8n: { n8nNodesApiVersion } };
			return await communityPackagesService.updatePackage(
				PACKAGE_NAME,
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '1.0.0' }),
				'2.0.0',
			);
		};

		test('rejects an update and leaves directory, ledger, and database unchanged', async () => {
			await expect(updateToIncompatible(oneMinorAboveSupported)).rejects.toThrow(
				"isn't compatible with your version of n8n",
			);

			// The original directory is still the one on disk, marker and all.
			expect(existsSync(markerPath())).toBe(true);
			expect(
				JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf-8')),
			).toEqual({ name: PACKAGE_NAME, version: '1.0.0' });
			// The ledger still points at the installed version, `npm outdated` keeps working.
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
			// The database never records the rejected version.
			expect(installedPackageRepository.replaceInstalledPackageWithNodes).not.toHaveBeenCalled();
			// The rejected version's node code was never imported.
			expect(loadNodesAndCredentials.loadPackage).not.toHaveBeenCalled();
			// No backup directory is left behind.
			expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
		});

		test('rejects an update with a malformed declared version', async () => {
			await expect(updateToIncompatible(3.1)).rejects.toThrow('invalid n8n node API version');

			expect(existsSync(markerPath())).toBe(true);
			expect(loadNodesAndCredentials.loadPackage).not.toHaveBeenCalled();
		});

		test('installs a package that declares the supported node API version', async () => {
			await expect(updateToIncompatible(N8N_NODES_API_VERSION)).resolves.toBeDefined();

			// The new version replaced the old one, marker and all.
			expect(existsSync(markerPath())).toBe(false);
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '2.0.0' });
		});

		describe('fresh install with no pre-existing directory', () => {
			beforeEach(async () => {
				// Nothing on disk and no ledger entry, unlike the shared beforeEach. The rollback
				// has to remove the entry the download added, not restore a previous one.
				await rm(packageDirectory, { recursive: true, force: true });
				await writeFile(
					path.join(nodesDownloadDir, 'package.json'),
					JSON.stringify({ name: 'installed-nodes', private: true, dependencies: {} }),
					'utf-8',
				);
			});

			test('rejects the install and leaves no directory, ledger entry, or database row', async () => {
				downloadedPackageJson = {
					name: PACKAGE_NAME,
					version: '2.0.0',
					n8n: { n8nNodesApiVersion: oneMinorAboveSupported },
				};

				await expect(communityPackagesService.installPackage(PACKAGE_NAME)).rejects.toThrow(
					"isn't compatible with your version of n8n",
				);

				expect(await nodeModulesEntries()).toEqual([]);
				expect(await ledgerDependencies()).toEqual({});
				expect(installedPackageRepository.saveInstalledPackageWithNodes).not.toHaveBeenCalled();
				// The rejected version's node code was never imported.
				expect(loadNodesAndCredentials.loadPackage).not.toHaveBeenCalled();
			});
		});

		describe('pub/sub follower', () => {
			test('keeps the existing package and logs both node API versions when the leader sends an incompatible one', async () => {
				downloadedPackageJson = {
					name: PACKAGE_NAME,
					version: '2.0.0',
					n8n: { n8nNodesApiVersion: oneMinorAboveSupported },
				};
				// The follower resolves the version to install from the leader's database record.
				installedPackageRepository.findByPackageNameWithNodes.mockResolvedValue(
					mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '2.0.0' }),
				);

				await communityPackagesService.handleInstallEvent({
					packageName: PACKAGE_NAME,
					packageVersion: '2.0.0',
				});

				// The follower keeps the version it can load.
				expect(existsSync(markerPath())).toBe(true);
				expect(
					JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf-8')),
				).toEqual({ name: PACKAGE_NAME, version: '1.0.0' });
				expect(loadNodesAndCredentials.loadPackage).not.toHaveBeenCalled();
				expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
				expect(logger.error).toHaveBeenCalledWith(
					'Failed to install community package',
					expect.objectContaining({
						packageName: PACKAGE_NAME,
						reason: expect.stringContaining("isn't compatible with your version of n8n"),
						// The operator log names both versions, unlike the user-facing message.
						requiredNodesApiVersion: oneMinorAboveSupported,
						supportedNodesApiVersion: N8N_NODES_API_VERSION,
					}),
				);
			});
		});
	});

	describe('uninstall', () => {
		test('drops the ledger entry along with the directory', async () => {
			await communityPackagesService.removePackage(
				PACKAGE_NAME,
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '1.0.0' }),
			);

			expect(await nodeModulesEntries()).toEqual([]);
			// A leftover entry lets `npm prune` resolve the package from the registry and
			// write it back to disk.
			expect(await ledgerDependencies()).toEqual({});
		});
	});

	describe('update with a missing or malformed ledger', () => {
		test('restores the previous version from the database instead of dropping the entry', async () => {
			// Unlike the shared beforeEach's valid ledger, this one can't be read at all.
			await writeFile(path.join(nodesDownloadDir, 'package.json'), 'not valid json', 'utf-8');
			installedPackageRepository.findAllWithNodes.mockResolvedValue([
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '1.0.0' }),
			]);
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(new Error('broken package'));

			await expect(
				communityPackagesService.updatePackage(
					PACKAGE_NAME,
					mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '1.0.0' }),
					'2.0.0',
				),
			).rejects.toThrow('The specified package could not be loaded');

			// The download rebuilt the ledger from the DB and pointed it at 2.0.0; the rollback
			// has to restore 1.0.0 from the DB record, not drop the entry because the read at the
			// start of the update failed.
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '1.0.0' });
		});
	});

	describe('pub/sub follower', () => {
		// The follower installs the version the leader stored, so the record has to be there.
		beforeEach(() => {
			installedPackageRepository.findByPackageNameWithNodes.mockResolvedValue(
				mock<InstalledPackages>({ packageName: PACKAGE_NAME, installedVersion: '2.0.0' }),
			);
		});

		test('keeps the existing package when the download fails', async () => {
			vi.mocked(executeNpmCommand).mockRejectedValueOnce(new Error('download failed'));

			await communityPackagesService.handleInstallEvent({
				packageName: PACKAGE_NAME,
				packageVersion: '2.0.0',
			});

			expect(existsSync(markerPath())).toBe(true);
			// The ledger is the leader's to own, so a follower rollback must not touch it.
			expect(
				JSON.parse(await readFile(path.join(nodesDownloadDir, 'package.json'), 'utf-8')),
			).toEqual({
				name: 'installed-nodes',
				private: true,
				dependencies: { [PACKAGE_NAME]: '1.0.0' },
			});
		});

		test('keeps the downloaded package when loading it fails', async () => {
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(new Error('broken package'));

			await communityPackagesService.handleInstallEvent({
				packageName: PACKAGE_NAME,
				packageVersion: '2.0.0',
			});

			// Not rolled back to 1.0.0: that would leave this instance behind the leader's
			// record with nothing reporting it. The failure stays visible instead.
			expect(existsSync(markerPath())).toBe(false);
			expect(
				JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf-8')),
			).toEqual({ name: PACKAGE_NAME, version: '2.0.0' });
			// Disk and ledger agree, and the backup is not left behind.
			expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
			expect(await ledgerDependencies()).toEqual({ [PACKAGE_NAME]: '2.0.0' });
		});

		test('keeps the downloaded package when a first install fails to load', async () => {
			// No previous copy to fall back on, unlike the shared beforeEach.
			await rm(packageDirectory, { recursive: true, force: true });
			loadNodesAndCredentials.loadPackage.mockRejectedValueOnce(new Error('broken package'));

			await communityPackagesService.handleInstallEvent({
				packageName: PACKAGE_NAME,
				packageVersion: '2.0.0',
			});

			expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
		});

		test('leaves no backup directory behind once the install succeeds', async () => {
			await communityPackagesService.handleInstallEvent({
				packageName: PACKAGE_NAME,
				packageVersion: '2.0.0',
			});

			expect(await nodeModulesEntries()).toEqual([PACKAGE_NAME]);
			expect(existsSync(markerPath())).toBe(false);
		});
	});
});
