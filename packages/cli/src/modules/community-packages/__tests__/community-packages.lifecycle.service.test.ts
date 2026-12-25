import type { CommunityNodeType } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type {
	EventService,
	InstalledTypeRestrictionsProxy,
	PushProxy,
} from '@n8n/backend-services';
import type { InstanceSettingsLoaderConfig } from '@n8n/config';
import type { OperationContext } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { CredentialTypeConflictError } from '@/errors/response-errors/credential-type-conflict.error';
import { IncompatibleNodesApiVersionError } from '@/errors/response-errors/incompatible-nodes-api-version.error';
import { BadRequestError, UserError } from '@n8n/errors';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import type { CommunityNodeTypesService } from '../community-node-types.service';
import type { CommunityPackagesConfig } from '../community-packages.config';
import { CommunityPackagesLifecycleService } from '../community-packages.lifecycle.service';
import type { CommunityPackagesService } from '../community-packages.service';
import type { InstalledPackages } from '../installed-packages.entity';
import { executeNpmCommand } from '../npm-utils';

vi.mock('../npm-utils', async () => ({
	...(await vi.importActual<typeof import('../npm-utils')>('../npm-utils')),
	executeNpmCommand: vi.fn(),
	isNpmExecErrorWithStdout: (await vi.importActual<typeof import('../npm-utils')>('../npm-utils'))
		.isNpmExecErrorWithStdout,
}));

const mockedExecuteNpmCommand = vi.mocked(executeNpmCommand);

describe('CommunityPackagesLifecycleService', () => {
	const logger = mock<Logger>();
	const push = mock<PushProxy>();
	const communityPackagesService = mock<CommunityPackagesService>();
	const eventService = mock<EventService>();
	const communityNodeTypesService = mock<CommunityNodeTypesService>();
	const instanceSettings = mock<{ nodesDownloadDir: string }>({
		nodesDownloadDir: '/tmp/n8n-nodes-download',
	});
	const communityPackagesConfig = mock<CommunityPackagesConfig>({
		unverifiedEnabled: true,
		registry: 'https://registry.npmjs.org',
		authToken: '',
	});
	const instanceSettingsLoaderConfig = mock<InstanceSettingsLoaderConfig>({
		communityPackagesManagedByEnv: false,
	});

	const installedTypeRestrictions = mock<InstalledTypeRestrictionsProxy>();
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();

	const lifecycle = new CommunityPackagesLifecycleService(
		logger,
		push,
		communityPackagesService,
		eventService,
		communityNodeTypesService,
		instanceSettings as never,
		communityPackagesConfig,
		instanceSettingsLoaderConfig,
		installedTypeRestrictions,
		loadNodesAndCredentials,
	);

	const user = { id: 'user123' };

	const mockPackage = (installedVersion: string) =>
		mock<InstalledPackages>({
			installedNodes: [{ type: 'testNode', latestVersion: 1, name: 'testNode' }],
			installedVersion,
			authorName: 'Author',
			authorEmail: 'author@example.com',
		});

	beforeEach(() => {
		vi.clearAllMocks();
		communityPackagesConfig.unverifiedEnabled = true;
		communityPackagesService.withLoadStatus.mockImplementation((packages) => packages);
	});

	describe('install', () => {
		it('should reject an install when package changes are not allowed', async () => {
			communityPackagesService.assertPackageChangesAllowed.mockImplementationOnce(() => {
				throw new UserError('Community packages are disabled on this instance');
			});

			await expect(
				lifecycle.install({ name: 'n8n-nodes-test', version: '1.0.0' }, user, 'ui'),
			).rejects.toThrow('Community packages are disabled on this instance');

			expect(communityPackagesService.installPackage).not.toHaveBeenCalled();
		});

		it('should reject an install when unverified packages are disabled and the package is not vetted', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityNodeTypesService.findVetted.mockResolvedValue(undefined);

			await expect(
				lifecycle.install({ name: 'n8n-nodes-test', version: '1.0.0' }, user, 'ui'),
			).rejects.toThrow('Package n8n-nodes-test is not vetted for installation');

			expect(communityNodeTypesService.findVetted).toHaveBeenCalledWith('n8n-nodes-test');
		});

		it.each(['echo "hello"', '1.a.b', '0.1.29#;ls'])(
			'should throw error if version is invalid',
			async (version) => {
				await expect(
					lifecycle.install({ name: 'n8n-nodes-test', version }, user, 'ui'),
				).rejects.toThrow(`Invalid version: ${version}`);
			},
		);

		it('should install the requested version without a checksum when unverified packages are enabled', async () => {
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);
			communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
			communityPackagesService.installPackage.mockResolvedValue(
				mock<InstalledPackages>({ installedNodes: [] }),
			);

			await lifecycle.install({ name: 'n8n-nodes-test', version: '1.5.0' }, user, 'ui');

			expect(communityNodeTypesService.findVetted).not.toHaveBeenCalled();
			expect(communityPackagesService.installPackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				'1.5.0',
				undefined,
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should install a vetted version with its checksum when unverified packages are disabled', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					npmVersion: '1.1.1',
					checksum: 'latest-checksum',
					// The requested version is older than the registry's latest, so its
					// checksum must come from the per-version history.
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'checksum' }],
				}),
			);
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: '1.1.1',
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);
			communityPackagesService.checkNpmPackageStatus.mockResolvedValue({
				status: 'OK',
			});
			communityPackagesService.installPackage.mockResolvedValue(
				mock<InstalledPackages>({
					installedNodes: [],
				}),
			);

			await lifecycle.install({ name: 'n8n-nodes-test', version: '1.0.0' }, user, 'ui');

			expect(communityPackagesService.installPackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				'1.0.0',
				'checksum',
				{ rejectCredentialTypeConflicts: true },
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'community-package-installed',
				expect.objectContaining({
					packageVersion: '1.0.0',
				}),
			);
		});

		it('should install the latest vetted version when unverified packages are disabled and no version is given', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({ checksum: 'vetted-checksum', npmVersion: '1.2.3' }),
			);
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);
			communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
			communityPackagesService.installPackage.mockResolvedValue(
				mock<InstalledPackages>({ installedNodes: [] }),
			);

			await lifecycle.install({ name: 'n8n-nodes-test' }, user, 'ui');

			expect(communityPackagesService.installPackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				'1.2.3',
				'vetted-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should resolve a scoped package with a version suffix against the vetted list', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: '@scope/n8n-nodes-test@1.0.0',
				packageName: '@scope/n8n-nodes-test',
				scope: '@scope',
				version: '1.0.0',
			});
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'latest-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'v1-checksum' }],
				}),
			);
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);
			communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
			communityPackagesService.installPackage.mockResolvedValue(
				mock<InstalledPackages>({ installedNodes: [] }),
			);

			await lifecycle.install({ name: '@scope/n8n-nodes-test@1.0.0' }, user, 'ui');

			expect(communityNodeTypesService.findVetted).toHaveBeenCalledWith('@scope/n8n-nodes-test');
			expect(communityPackagesService.installPackage).toHaveBeenCalledWith(
				'@scope/n8n-nodes-test',
				'1.0.0',
				'v1-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should reject an install of a version that is not in the vetted list when unverified packages are disabled', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'latest-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'v1-checksum' }],
				}),
			);

			await expect(
				lifecycle.install({ name: 'n8n-nodes-test', version: '1.5.0' }, user, 'ui'),
			).rejects.toThrow(
				'Version 1.5.0 of n8n-nodes-test is not verified by n8n. Latest verified version is 2.0.0',
			);
			expect(communityPackagesService.installPackage).not.toHaveBeenCalled();
		});

		it('should reject install when the package is already installed and loaded', async () => {
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
			communityPackagesService.isPackageLoaded.mockReturnValue(true);

			await expect(lifecycle.install({ name: 'n8n-nodes-test' }, user, 'ui')).rejects.toThrow(
				'already installed',
			);

			expect(communityPackagesService.installPackage).not.toHaveBeenCalled();
		});

		it('should repair a broken package when installing with a version-suffixed name', async () => {
			// Regression test: `install()` used to derive "is it loaded" from the raw request
			// name via broken string matching, so `{ name: "pkg@1.0.0" }` on a broken package
			// was rejected with "already installed" instead of being repaired. It now derives
			// that from the installed row itself, so the raw name's shape doesn't matter.
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test@1.0.0',
				packageName: 'n8n-nodes-test',
				version: '1.0.0',
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
			communityPackagesService.isPackageLoaded.mockReturnValue(false);
			communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
			communityPackagesService.installPackage.mockResolvedValue(
				mock<InstalledPackages>({ installedNodes: [] }),
			);

			await lifecycle.install({ name: 'n8n-nodes-test@1.0.0' }, user, 'ui');

			expect(communityPackagesService.installPackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				'1.0.0',
				undefined,
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should reject with BadRequestError when package name parsing fails', async () => {
			communityPackagesService.parseNpmPackageName.mockImplementationOnce(() => {
				throw new Error('Package name "n8n-nodes-invalid" is not allowed');
			});

			const promise = lifecycle.install({ name: 'n8n-nodes-invalid' }, user, 'ui');

			await expect(promise).rejects.toBeInstanceOf(BadRequestError);
			await expect(promise).rejects.toThrow('Package name "n8n-nodes-invalid" is not allowed');
			expect(communityPackagesService.installPackage).not.toHaveBeenCalled();
		});
	});

	const mockInstallPath = () => {
		communityNodeTypesService.findVetted.mockResolvedValue(
			mock<CommunityNodeType>({ checksum: 'checksum' }),
		);
		communityPackagesService.parseNpmPackageName.mockReturnValue({
			rawString: 'n8n-nodes-test',
			packageName: 'n8n-nodes-test',
			version: undefined,
		});
		communityPackagesService.findInstalledPackage.mockResolvedValue(null);
		communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
	};

	it('should rethrow a compatibility rejection unwrapped, keeping status and metadata', async () => {
		mockInstallPath();
		communityPackagesService.installPackage.mockRejectedValue(
			new IncompatibleNodesApiVersionError(
				'This community node requires n8n node API version 3, but this instance supports up to 1.',
				{ requiredNodesApiVersion: '3', supportedNodesApiVersion: '1' },
			),
		);

		const promise = lifecycle.install({ name: 'n8n-nodes-test' }, user, 'ui');
		await expect(promise).rejects.toBeInstanceOf(IncompatibleNodesApiVersionError);
		await expect(promise).rejects.toMatchObject({
			httpStatusCode: 400,
			meta: { requiredNodesApiVersion: '3', supportedNodesApiVersion: '1' },
			message:
				'This community node requires n8n node API version 3, but this instance supports up to 1.',
		});
		// The failure telemetry still records the rejection.
		expect(eventService.emit).toHaveBeenCalledWith(
			'community-package-installed',
			expect.objectContaining({ success: false }),
		);
	});

	it('should rethrow a credential type conflict unwrapped, keeping status and message', async () => {
		mockInstallPath();
		communityPackagesService.installPackage.mockRejectedValue(
			new CredentialTypeConflictError('n8n-nodes-test', { awsAssumeRole: 'n8n-nodes-base' }),
		);

		const promise = lifecycle.install({ name: 'n8n-nodes-test' }, user, 'ui');
		await expect(promise).rejects.toBeInstanceOf(CredentialTypeConflictError);
		await expect(promise).rejects.toMatchObject({
			httpStatusCode: 400,
			message: expect.stringContaining('"awsAssumeRole" (provided by "n8n-nodes-base")'),
		});
	});

	describe('describePolicyRestrictions', () => {
		const installedPackage = {
			packageName: 'n8n-nodes-test',
			installedNodes: [
				mock<InstalledPackages['installedNodes'][number]>({ type: 'n8n-nodes-test.alpha' }),
				mock<InstalledPackages['installedNodes'][number]>({ type: 'n8n-nodes-test.beta' }),
			],
		};

		it('evaluates the node types and credential types of the installed package', async () => {
			const restrictions = {
				nodeTypes: [
					{ type: 'n8n-nodes-test.alpha', blockedOn: 'instance' as const, optInAvailable: false },
				],
				credentialTypes: [
					{ type: 'testApi', blockedOn: 'projects' as const, optInAvailable: false },
				],
			};
			loadNodesAndCredentials.getPackageCredentialTypes.mockReturnValue(['testApi']);
			installedTypeRestrictions.describeRestrictions.mockResolvedValue(restrictions);

			await expect(lifecycle.describePolicyRestrictions(installedPackage)).resolves.toBe(
				restrictions,
			);
			expect(installedTypeRestrictions.describeRestrictions).toHaveBeenCalledWith({
				nodeTypes: ['n8n-nodes-test.alpha', 'n8n-nodes-test.beta'],
				credentialTypes: ['testApi'],
			});
			expect(loadNodesAndCredentials.getPackageCredentialTypes).toHaveBeenCalledWith(
				'n8n-nodes-test',
			);
		});

		it('returns undefined when no policy was evaluated', async () => {
			installedTypeRestrictions.describeRestrictions.mockResolvedValue(null);

			await expect(lifecycle.describePolicyRestrictions(installedPackage)).resolves.toBeUndefined();
		});

		it('logs a warning and returns undefined when the evaluation fails', async () => {
			installedTypeRestrictions.describeRestrictions.mockRejectedValue(new Error('db down'));

			await expect(lifecycle.describePolicyRestrictions(installedPackage)).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to evaluate policy restrictions for an installed package',
				expect.objectContaining({ packageName: 'n8n-nodes-test' }),
			);
		});
	});

	describe('uninstall', () => {
		it('should reject with BadRequestError when package name parsing fails', async () => {
			communityPackagesService.parseNpmPackageName.mockImplementationOnce(() => {
				throw new Error('Package name "n8n-nodes-invalid" is not allowed');
			});

			const promise = lifecycle.uninstall('n8n-nodes-invalid', user, 'notFound');

			await expect(promise).rejects.toBeInstanceOf(BadRequestError);
			await expect(promise).rejects.toThrow('Package name "n8n-nodes-invalid" is not allowed');
			expect(communityPackagesService.removePackage).not.toHaveBeenCalled();
		});
	});

	describe('listInstalledPackages', () => {
		const installedPackage = mock<InstalledPackages>({
			packageName: 'n8n-nodes-test',
			installedVersion: '1.0.0',
			installedNodes: [],
		});

		it('should run npm outdated when unverifiedEnabled is true', async () => {
			communityPackagesConfig.unverifiedEnabled = true;
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([installedPackage]);
			communityPackagesService.matchPackagesWithUpdates.mockReturnValue([
				{ ...installedPackage, updateAvailable: '2.0.0' },
			]);

			await lifecycle.listInstalledPackages();

			expect(mockedExecuteNpmCommand).toHaveBeenCalledWith(['outdated', '--json'], {
				doNotHandleError: true,
				cwd: '/tmp/n8n-nodes-download',
				registry: communityPackagesConfig.registry,
				authToken: communityPackagesConfig.authToken || undefined,
			});
		});

		it('should pass custom registry and auth token to npm outdated', async () => {
			communityPackagesConfig.unverifiedEnabled = true;
			communityPackagesConfig.registry = 'http://localhost:4873';
			communityPackagesConfig.authToken = 'my-secret-token';
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([installedPackage]);
			communityPackagesService.matchPackagesWithUpdates.mockReturnValue([installedPackage]);
			Object.defineProperty(communityPackagesService, 'hasMissingPackages', { value: false });

			await lifecycle.listInstalledPackages();

			expect(mockedExecuteNpmCommand).toHaveBeenCalledWith(['outdated', '--json'], {
				doNotHandleError: true,
				cwd: '/tmp/n8n-nodes-download',
				registry: 'http://localhost:4873',
				authToken: 'my-secret-token',
			});

			communityPackagesConfig.registry = 'https://registry.npmjs.org';
			communityPackagesConfig.authToken = '';
		});

		it('should not run npm outdated when unverifiedEnabled is false', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([installedPackage]);
			communityPackagesService.matchPackagesWithUpdates.mockReturnValue([installedPackage]);

			await lifecycle.listInstalledPackages();

			expect(mockedExecuteNpmCommand).not.toHaveBeenCalled();
			expect(communityPackagesService.matchPackagesWithUpdates).toHaveBeenCalledWith(
				[installedPackage],
				undefined,
			);
		});

		it('should not report update for verified package at Strapi version when unverifiedEnabled is false', async () => {
			// Scenario: package installed at Strapi-vetted version (0.2.2), newer version (0.2.4) exists on npm.
			// With unverifiedEnabled=false, npm outdated is skipped so updateAvailable stays undefined.
			// Update detection in this mode is handled by the frontend via Strapi version comparison.
			communityPackagesConfig.unverifiedEnabled = false;
			const vettedPackage = mock<InstalledPackages>({
				packageName: 'n8n-nodes-elevenlabs',
				installedVersion: '0.2.2',
				installedNodes: [],
			});
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([vettedPackage]);
			// Simulate real matchPackagesWithUpdates: without updates arg, returns packages without updateAvailable
			const returnedPackage = {
				packageName: 'n8n-nodes-elevenlabs',
				installedVersion: '0.2.2',
				installedNodes: [],
			};
			communityPackagesService.matchPackagesWithUpdates.mockReturnValue([returnedPackage as never]);

			const result = await lifecycle.listInstalledPackages();

			expect(mockedExecuteNpmCommand).not.toHaveBeenCalled();
			expect(communityPackagesService.matchPackagesWithUpdates).toHaveBeenCalledWith(
				[vettedPackage],
				undefined,
			);
			// Package should not have updateAvailable — npm outdated was never consulted
			expect(result).toHaveLength(1);
			expect(result[0]).not.toHaveProperty('updateAvailable');
		});

		it('should return empty array when no packages are installed', async () => {
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([]);

			const result = await lifecycle.listInstalledPackages();

			expect(result).toEqual([]);
			expect(mockedExecuteNpmCommand).not.toHaveBeenCalled();
		});

		it('should parse npm outdated output and pass updates to matchPackagesWithUpdates', async () => {
			communityPackagesConfig.unverifiedEnabled = true;
			communityPackagesService.getAllInstalledPackages.mockResolvedValue([installedPackage]);
			communityPackagesService.matchPackagesWithUpdates.mockReturnValue([installedPackage]);

			const npmOutdatedOutput = JSON.stringify({
				'n8n-nodes-test': { current: '1.0.0', wanted: '2.0.0', latest: '2.0.0' },
			});
			mockedExecuteNpmCommand.mockRejectedValue(
				Object.assign(new Error(), { code: 1, stdout: npmOutdatedOutput }),
			);

			await lifecycle.listInstalledPackages();

			expect(communityPackagesService.matchPackagesWithUpdates).toHaveBeenCalledWith(
				[installedPackage],
				{ 'n8n-nodes-test': { current: '1.0.0', wanted: '2.0.0', latest: '2.0.0' } },
			);
		});
	});

	describe('update', () => {
		it('should reject an update when package changes are not allowed', async () => {
			communityPackagesService.assertPackageChangesAllowed.mockImplementationOnce(() => {
				throw new UserError('Community packages are disabled on this instance');
			});

			await expect(
				lifecycle.update({ name: 'n8n-nodes-test', version: '2.0.0' }, user, 'badRequest'),
			).rejects.toThrow('Community packages are disabled on this instance');

			expect(communityPackagesService.updatePackage).not.toHaveBeenCalled();
		});

		it('should update without a checksum when unverified packages are enabled', async () => {
			const previouslyInstalledPackage = mockPackage('1.0.0');
			const newInstalledPackage = mockPackage('2.0.0');

			communityPackagesService.findInstalledPackage.mockResolvedValue(previouslyInstalledPackage);
			communityPackagesService.updatePackage.mockResolvedValue(newInstalledPackage);
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});

			const result = await lifecycle.update(
				{ name: 'n8n-nodes-test', version: '2.0.0' },
				user,
				'badRequest',
			);

			expect(communityNodeTypesService.findVetted).not.toHaveBeenCalled();
			expect(communityPackagesService.updatePackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				previouslyInstalledPackage,
				'2.0.0',
				undefined,
				{ rejectCredentialTypeConflicts: true },
			);

			expect(result).toBe(newInstalledPackage);
		});

		it.each(['echo "hello"', '1.a.b', '0.1.29#;ls'])(
			'should throw error if version is invalid',
			async (version) => {
				await expect(
					lifecycle.update({ name: 'n8n-nodes-test', version }, user, 'badRequest'),
				).rejects.toThrow(`Invalid version: ${version}`);
			},
		);

		it('should update with the vetted checksum when unverified packages are disabled and the version matches latest', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'vetted-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [],
				}),
			);
			const previouslyInstalledPackage = mockPackage('1.0.0');
			const newInstalledPackage = mockPackage('2.0.0');
			communityPackagesService.findInstalledPackage.mockResolvedValue(previouslyInstalledPackage);
			communityPackagesService.updatePackage.mockResolvedValue(newInstalledPackage);
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});

			await lifecycle.update({ name: 'n8n-nodes-test', version: '2.0.0' }, user, 'badRequest');

			expect(communityPackagesService.updatePackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				previouslyInstalledPackage,
				'2.0.0',
				'vetted-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should use version-specific checksum from nodeVersions when targeting older version', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'latest-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'v1-checksum' }],
				}),
			);
			const previouslyInstalledPackage = mockPackage('0.5.0');
			const newInstalledPackage = mockPackage('1.0.0');
			communityPackagesService.findInstalledPackage.mockResolvedValue(previouslyInstalledPackage);
			communityPackagesService.updatePackage.mockResolvedValue(newInstalledPackage);
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});

			await lifecycle.update({ name: 'n8n-nodes-test', version: '1.0.0' }, user, 'badRequest');

			expect(communityPackagesService.updatePackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				previouslyInstalledPackage,
				'1.0.0',
				'v1-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should update to the latest vetted version when unverified packages are disabled and no version is given', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({ checksum: 'vetted-checksum', npmVersion: '2.0.0' }),
			);
			const previouslyInstalledPackage = mockPackage('1.0.0');
			communityPackagesService.findInstalledPackage.mockResolvedValue(previouslyInstalledPackage);
			communityPackagesService.updatePackage.mockResolvedValue(mockPackage('2.0.0'));
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});

			await lifecycle.update({ name: 'n8n-nodes-test' }, user, 'badRequest');

			expect(communityPackagesService.updatePackage).toHaveBeenCalledWith(
				'n8n-nodes-test',
				previouslyInstalledPackage,
				'2.0.0',
				'vetted-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should resolve a scoped package with a version suffix against the vetted list', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityPackagesService.parseNpmPackageName.mockReturnValueOnce({
				rawString: '@scope/n8n-nodes-test@1.0.0',
				packageName: '@scope/n8n-nodes-test',
				scope: '@scope',
				version: '1.0.0',
			});
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'latest-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'v1-checksum' }],
				}),
			);
			const previouslyInstalledPackage = mockPackage('0.5.0');
			communityPackagesService.findInstalledPackage.mockResolvedValue(previouslyInstalledPackage);
			communityPackagesService.updatePackage.mockResolvedValue(mockPackage('1.0.0'));

			await lifecycle.update({ name: '@scope/n8n-nodes-test@1.0.0' }, user, 'badRequest');

			expect(communityNodeTypesService.findVetted).toHaveBeenCalledWith('@scope/n8n-nodes-test');
			expect(communityPackagesService.findInstalledPackage).toHaveBeenCalledWith(
				'@scope/n8n-nodes-test',
			);
			expect(communityPackagesService.updatePackage).toHaveBeenCalledWith(
				'@scope/n8n-nodes-test',
				previouslyInstalledPackage,
				'1.0.0',
				'v1-checksum',
				{ rejectCredentialTypeConflicts: true },
			);
		});

		it('should reject an update when unverified packages are disabled and the package is not vetted', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(undefined);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-test', version: '2.0.0' }, user, 'badRequest'),
			).rejects.toThrow('Package n8n-nodes-test is not vetted for installation');
			expect(communityPackagesService.updatePackage).not.toHaveBeenCalled();
		});

		it('should reject an update to a version that is not in the vetted list when unverified packages are disabled', async () => {
			communityPackagesConfig.unverifiedEnabled = false;
			communityNodeTypesService.findVetted.mockResolvedValue(
				mock<CommunityNodeType>({
					checksum: 'latest-checksum',
					npmVersion: '2.0.0',
					nodeVersions: [{ npmVersion: '1.0.0', checksum: 'v1-checksum' }],
				}),
			);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-test', version: '1.5.0' }, user, 'badRequest'),
			).rejects.toThrow(
				'Version 1.5.0 of n8n-nodes-test is not verified by n8n. Latest verified version is 2.0.0',
			);
			expect(communityPackagesService.updatePackage).not.toHaveBeenCalled();
		});

		it('should throw NotFoundError when package missing and whenMissing is notFound', async () => {
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-missing', version: '1.0.0' }, user, 'notFound'),
			).rejects.toMatchObject({ httpStatusCode: 404 });
		});

		it('should throw BadRequestError when package missing and whenMissing is badRequest', async () => {
			communityPackagesService.findInstalledPackage.mockResolvedValue(null);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-missing', version: '1.0.0' }, user, 'badRequest'),
			).rejects.toBeInstanceOf(BadRequestError);
		});

		it('should rethrow a compatibility rejection unwrapped, keeping status and metadata', async () => {
			communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
			communityPackagesService.updatePackage.mockRejectedValue(
				new IncompatibleNodesApiVersionError(
					"This community node isn't compatible with your version of n8n. Update n8n to use it.",
					{ requiredNodesApiVersion: '3', supportedNodesApiVersion: '1' },
				),
			);

			const promise = lifecycle.update(
				{ name: 'n8n-nodes-test', version: '2.0.0' },
				user,
				'badRequest',
			);
			await expect(promise).rejects.toBeInstanceOf(IncompatibleNodesApiVersionError);
			await expect(promise).rejects.toMatchObject({
				httpStatusCode: 400,
				meta: { requiredNodesApiVersion: '3', supportedNodesApiVersion: '1' },
			});
		});

		it('should rethrow a credential type conflict unwrapped on update', async () => {
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
			communityPackagesService.updatePackage.mockRejectedValue(
				new CredentialTypeConflictError('n8n-nodes-test', { awsAssumeRole: 'n8n-nodes-base' }),
			);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-test', version: '2.0.0' }, user, 'badRequest'),
			).rejects.toBeInstanceOf(CredentialTypeConflictError);
		});

		it('should keep the still-loaded previous version on a compatibility rejection', async () => {
			communityPackagesService.parseNpmPackageName.mockReturnValue({
				rawString: 'n8n-nodes-test',
				packageName: 'n8n-nodes-test',
				version: undefined,
			});
			communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
			communityPackagesService.updatePackage.mockRejectedValue(
				new IncompatibleNodesApiVersionError('Not compatible', {
					requiredNodesApiVersion: '3',
					supportedNodesApiVersion: '1',
				}),
			);

			await expect(
				lifecycle.update({ name: 'n8n-nodes-test', version: '2.0.0' }, user, 'badRequest'),
			).rejects.toBeInstanceOf(IncompatibleNodesApiVersionError);

			// The check runs before the previous version is unloaded, so its node types
			// must stay in the UI.
			expect(push.broadcast).not.toHaveBeenCalledWith(
				expect.objectContaining({ type: 'removeNodeType' }),
			);
		});
	});

	describe('login id on the audit events', () => {
		const parsedName = {
			rawString: 'n8n-nodes-test',
			packageName: 'n8n-nodes-test',
			version: undefined,
		};

		type Case = {
			write: string;
			event: string;
			act: (ctx?: OperationContext) => Promise<unknown>;
		};

		const serviceAccountCtx: OperationContext = {
			security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
		};

		const cases: Case[] = [
			{
				write: 'install',
				event: 'community-package-installed',
				act: async (ctx) => {
					communityPackagesService.parseNpmPackageName.mockReturnValue(parsedName);
					communityPackagesService.findInstalledPackage.mockResolvedValue(null);
					communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
					communityPackagesService.installPackage.mockResolvedValue(mockPackage('1.0.0'));
					return await lifecycle.install({ name: 'n8n-nodes-test' }, user, 'publicApi', ctx);
				},
			},
			{
				write: 'install that fails',
				event: 'community-package-installed',
				act: async (ctx) => {
					communityPackagesService.parseNpmPackageName.mockReturnValue(parsedName);
					communityPackagesService.findInstalledPackage.mockResolvedValue(null);
					communityPackagesService.checkNpmPackageStatus.mockResolvedValue({ status: 'OK' });
					communityPackagesService.installPackage.mockRejectedValue(new Error('npm failed'));
					return await lifecycle
						.install({ name: 'n8n-nodes-test' }, user, 'publicApi', ctx)
						.catch(() => undefined);
				},
			},
			{
				write: 'update',
				event: 'community-package-updated',
				act: async (ctx) => {
					communityPackagesService.parseNpmPackageName.mockReturnValue(parsedName);
					communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
					communityPackagesService.updatePackage.mockResolvedValue(mockPackage('2.0.0'));
					return await lifecycle.update({ name: 'n8n-nodes-test' }, user, 'notFound', ctx);
				},
			},
			{
				write: 'uninstall',
				event: 'community-package-deleted',
				act: async (ctx) => {
					communityPackagesService.parseNpmPackageName.mockReturnValue(parsedName);
					communityPackagesService.findInstalledPackage.mockResolvedValue(mockPackage('1.0.0'));
					communityPackagesService.removePackage.mockResolvedValue(undefined);
					return await lifecycle.uninstall('n8n-nodes-test', user, 'notFound', ctx);
				},
			},
		];

		it.each(cases)(
			'$write passes the login id of the operation context to $event',
			async ({ act, event }) => {
				await act(serviceAccountCtx);

				expect(eventService.emit).toHaveBeenCalledWith(
					event,
					expect.objectContaining({ loginId: 'login-1' }),
				);
			},
		);

		it.each(cases)(
			'$write emits no login id without an operation context',
			async ({ act, event }) => {
				await act();

				const call = eventService.emit.mock.calls.find(([name]) => name === event);
				expect(call?.[1]).toMatchObject({ loginId: undefined });
			},
		);
	});
});
