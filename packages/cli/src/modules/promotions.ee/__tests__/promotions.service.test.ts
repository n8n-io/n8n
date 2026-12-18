import type {
	PromotionApplyCheck,
	PromotionDependencyWarning,
	PromotionMissingDependency,
} from '@n8n/api-types';
import { LockService, type Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { Person } from '@n8n/db';
import type {
	OperationContext,
	Project,
	ProjectRepository,
	SharedWorkflowRepository,
	User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import type { InstanceSettings } from 'n8n-core';
import assert from 'node:assert';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
	BadRequestError,
	ConflictError,
	LockedError,
	NotFoundError,
	ServiceUnavailableError,
	UserError,
} from '@n8n/errors';

import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import type {
	InventoryProject,
	InventoryWorkflow,
	PackageDirectoryInventory,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import type { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import type { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import {
	ExportDependencyPolicy,
	CredentialExportPolicy,
	ExportVersionPolicy,
} from '@/modules/n8n-packages/n8n-packages.types';
import { packageManifestSchema } from '@/modules/n8n-packages/spec/manifest.schema';
import type { Publisher } from '@n8n/backend-services';
import type { FolderService } from '@/services/folder.service';
import type { ProjectService } from '@/services/project.service.ee';

import type { PromotionEnvironmentResolver } from '../promotion-environment.resolver';
import type { PromotionProvidersService } from '../promotion-providers.service';
import type { PromotionRun } from '../database/entities/promotion-run.entity';
import type { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import type { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import type { PromotionReviewsService } from '../promotion-reviews.service';
import { PromotionCheckoutCleanupService } from '../promotion-checkout-cleanup.service';
import {
	PromotionEnvironmentLockService,
	PromotionLockLostError,
} from '../promotion-environment-lock.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import type { PromotionsGitService } from '../promotions-git.service';
import { ApplyPreviewService } from '../apply-preview.service';
import type { PromotePreviewService } from '../promote-preview.service';
import type { PromotionCredentialSelectionService } from '../promotion-credential-selection.service';
import { GitCommitPackageReader } from '../git-commit-package-reader';
import { NO_APPLY_PACKAGE_MESSAGE } from '../constants';
import type { DerivedPackage, DerivedPackageReader, SliceOutside } from '../derived-package';
import { PromotionGitError } from '../promotions-git.error';
import { PromotionsService } from '../promotions.service';
import type { PromotionOperationInput, ResolvedPromotionConfig } from '../promotions.types';
import { WorkingCopyUpdater } from '../working-copy-updater';
import { holdEnvironmentLock } from './utils/environment-lock';
import { expectPushed } from './utils/promotion-fixtures';

// These dependencies are injected as mocks. Do not load their implementation graphs.
vi.mock('@/modules/n8n-packages/n8n-packages.service', () => ({
	N8nPackagesService: class {},
}));
vi.mock('@/services/folder.service', () => ({ FolderService: class {} }));

vi.mock('node:fs/promises', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs/promises')>();
	return { ...fs, rm: vi.fn(fs.rm), stat: vi.fn(fs.stat) };
});

const ENVIRONMENT_ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const REMOTE_URL = 'git@github.com:o/r.git';

const emptyManifest = packageManifestSchema.parse({
	packageFormatVersion: '1',
	sourceN8nVersion: '1.0.0',
	sourceId: 'inst-1',
});

/** A complete inventory. The lists that a test does not give are empty. */
const inventoryOf = (
	lists: Partial<PackageDirectoryInventory> = {},
): PackageDirectoryInventory => ({
	projects: [],
	workflows: [],
	folders: [],
	credentials: [],
	variables: [],
	dataTables: [],
	tags: [],
	...lists,
});

const dependencyConsumers = [
	{ project: { id: 'p1', name: 'Alpha' }, workflows: [{ id: 'w1', name: 'W1' }] },
];

/** A credential that a promoted workflow uses and that the Promote leaves out. */
const missingCredential: PromotionMissingDependency = {
	kind: 'credential',
	id: 'c9',
	name: 'CRM key',
	credentialType: 'httpHeaderAuth',
	group: 'other-project',
	reason: 'not-on-branch',
	accessible: true,
	blocking: false,
	consumers: dependencyConsumers,
};

/** A reference to a workflow that this instance does not hold. */
const brokenReference: PromotionDependencyWarning = {
	kind: 'workflow',
	code: 'missing-on-source',
	id: 'gone',
	name: 'gone',
	consumers: dependencyConsumers,
};

const requirementsWithMissing = {
	credentials: [
		{
			id: 'c9',
			name: 'CRM key',
			type: 'httpHeaderAuth',
			usedBy: [{ kind: 'workflow', id: 'w1' }],
		},
	],
	workflows: [{ id: 'gone', usedBy: [{ kind: 'workflow', id: 'w1' }] }],
};

const missingDependenciesSection = 'Missing dependencies:\n- credential: CRM key (c9)';

/** What an export writes for a workflow, so the branch can be read back. */
const branchWorkflowFile = (id: string, name: string) =>
	JSON.stringify({
		id,
		name,
		nodes: [],
		connections: {},
		versionId: `version-${id}`,
		parentFolderId: null,
		isPublished: false,
		isArchived: false,
	});

/** The exporter writes this file next to every `workflow.json`. */
const branchMetadataFile = JSON.stringify({ versionId: 'v1', publishedVersionId: null });

describe('PromotionsService', () => {
	const resolver = mock<PromotionEnvironmentResolver>();
	const providersService = mock<PromotionProvidersService>();
	const gitService = mock<PromotionsGitService>();
	const projectRepository = mock<ProjectRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const projectService = mock<ProjectService>();
	const folderService = mock<FolderService>();
	const credentialSelection = mock<PromotionCredentialSelectionService>();
	const n8nPackagesService = mock<N8nPackagesService>();
	const derivedPackageReader = mock<DerivedPackageReader>();
	const packageImportConfig = mock<PackageImportConfig>();
	const runRepository = mock<PromotionRunRepository>();
	const reviewsService = mock<PromotionReviewsService>();
	const eventService = mock<EventService>();
	const promotePreviewService = mock<PromotePreviewService>();
	const actor = Object.assign(new Person(), {
		id: 'actor',
		firstName: 'Ada',
		lastName: 'Lovelace',
		email: 'ada@example.com',
	});
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const publisher = mock<Publisher>();

	let n8nFolder: string;
	let workingDirectory: PromotionWorkingDirectoryService;
	let environmentLock: PromotionEnvironmentLockService;
	let service: PromotionsService;
	let applyPreviewService: ApplyPreviewService;

	const operationInput = (
		config: ResolvedPromotionConfig,
		over: Partial<PromotionOperationInput> = {},
	): PromotionOperationInput => ({
		environmentId: ENVIRONMENT_ID,
		environmentName: 'Production',
		scope: 'instance',
		providerId: 'prov1',
		providerType: 'git',
		authType: 'ssh-key',
		encryptedAuth: 'enc:auth',
		hostBaseUrl: null,
		remote: { schemaVersion: 1, remoteUrl: REMOTE_URL },
		config,
		...over,
	});

	const promoteInput = (over: Partial<PromotionOperationInput> = {}) =>
		operationInput(
			{
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: false },
			},
			over,
		);

	const applyInput = (over: Partial<PromotionOperationInput> = {}) =>
		operationInput({ direction: 'apply', settings: { schemaVersion: 1, branchName: 'dev' } }, over);

	/** Mark the checkout as cloned from the configuration the resolver returns. */
	const markCloned = async (input: PromotionOperationInput, branchName: string) => {
		await workingDirectory.writeDescriptor({
			schemaVersion: 1,
			environmentId: input.environmentId,
			providerId: input.providerId,
			remoteUrl: input.remote.remoteUrl,
			checkoutBranchName: branchName,
		});
		gitService.hasCheckout.mockResolvedValue(true);
	};

	/** Runs the locked part with a signal that already fired, as after a lost Redis lease. */
	const loseLock = () =>
		vi.spyOn(environmentLock, 'run').mockImplementation(async (_environmentId, fn) => {
			const controller = new AbortController();
			controller.abort();
			return await fn(controller.signal);
		});

	const holdLock = async () => await holdEnvironmentLock(environmentLock, ENVIRONMENT_ID);

	/**
	 * Sets the package that the reader derives at each commit. The reader still reads the commit
	 * files, as on a cache miss, so a test can check the Git read.
	 */
	const derives = (result: DerivedPackage | null | UserError) => {
		derivedPackageReader.readAtCommit.mockImplementation(async (_commitSha, readFiles) => {
			await readFiles();
			if (result instanceof UserError) throw result;
			return result;
		});
		derivedPackageReader.readCommit.mockImplementation(async ({ files }) => {
			if (result instanceof UserError) throw result;
			if (result === null) throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
			return { ...result, reader: new GitCommitPackageReader(files, result.manifest) };
		});
	};

	/** Sets a package with this inventory and an empty manifest. */
	const derivesInventory = (lists: Partial<PackageDirectoryInventory>) =>
		derives({ inventory: inventoryOf(lists), manifest: emptyManifest });

	beforeEach(async () => {
		vi.clearAllMocks();
		// A test can change the limit, so every test starts from the default.
		packageImportConfig.maxEntryBytes = 5 * 1024 * 1024;
		logger.scoped.mockReturnValue(logger);
		publisher.publishCommand.mockResolvedValue();
		folderService.getFoldersByIds.mockResolvedValue([]);
		resolver.findProjectIdsWithOwnEnvironment.mockResolvedValue(new Set());
		// Projects p1 and p2 exist on this instance.
		projectRepository.findTypesByIds.mockImplementation(async (ids) =>
			ids.filter((id) => ['p1', 'p2'].includes(id)).map((id) => ({ id, type: 'team' as const })),
		);
		// An empty remote by default, so the promote check for moved workflows has nothing to read.
		gitService.listBranchTree.mockResolvedValue({ commitSha: null, lsTreeOutput: '' });
		// The remote holds the base branch, so every promote resets the checkout to it.
		gitService.hasRemoteBranch.mockResolvedValue(true);
		// The base commit a promote resets to holds no package by default.
		gitService.prepareCheckoutForPromotion.mockResolvedValue({ commitSha: 'b'.repeat(40) });
		gitService.findPathsAtCommit.mockResolvedValue(new Set());
		// The base commit holds no package files by default, so its index is empty.
		gitService.listFilesAtCommit.mockResolvedValue(new Map());
		// The export of a Promote has no missing dependencies by default.
		promotePreviewService.checkExport.mockResolvedValue({
			missingDependencies: [],
			warnings: [],
			revision: 'check-revision',
		});
		credentialSelection.findUnreadableOwnedIds.mockResolvedValue(new Set());
		gitService.readTreeAtCommit.mockResolvedValue(new Map());
		// The commits hold no package by default.
		derives(null);
		n8nFolder = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-'));
		workingDirectory = new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder }));
		environmentLock = new PromotionEnvironmentLockService(Container.get(LockService));
		// Real, so that the move checks read the repository and folder mocks above.
		applyPreviewService = new ApplyPreviewService(
			n8nPackagesService,
			derivedPackageReader,
			mock(),
			sharedWorkflowRepository,
			projectRepository,
			folderService,
			mock(),
			mock(),
			credentialSelection,
		);
		service = new PromotionsService(
			resolver,
			providersService,
			workingDirectory,
			new PromotionCheckoutCleanupService(
				workingDirectory,
				mock<PromotionEnvironmentRepository>(),
				environmentLock,
				logger,
				publisher,
				mock<InstanceSettings>({ isMultiMain: true }),
			),
			environmentLock,
			new WorkingCopyUpdater(
				mock<InstanceSettings>({ n8nFolder, instanceId: 'inst-test' }),
				logger,
				packageImportConfig,
			),
			gitService,
			projectRepository,
			sharedWorkflowRepository,
			projectService,
			folderService,
			credentialSelection,
			n8nPackagesService,
			applyPreviewService,
			promotePreviewService,
			derivedPackageReader,
			packageImportConfig,
			runRepository,
			reviewsService,
			eventService,
			logger,
		);
		runRepository.insertRun.mockResolvedValue(mock<PromotionRun>({ id: 'run-1' }));
		reviewsService.openMergeRequest.mockResolvedValue({ warnings: [] });
		providersService.decryptCredentials.mockResolvedValue({
			authType: 'ssh-key',
			privateKey: 'PRIV',
		});
	});

	afterEach(async () => {
		vi.mocked(rm).mockReset();
		vi.mocked(stat).mockReset();
		await rm(n8nFolder, { recursive: true, force: true });
	});

	describe('clone', () => {
		it('clones the configured branch and records what it cloned', async () => {
			const input = promoteInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);

			const result = await service.clone(ENVIRONMENT_ID, actor);

			expect(gitService.clone).toHaveBeenCalledWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'staging',
					environmentId: ENVIRONMENT_ID,
					credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
				}),
			);
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toMatchObject({
				providerId: 'prov1',
				remoteUrl: REMOTE_URL,
				checkoutBranchName: 'staging',
			});
			expect(result).toEqual({
				environmentId: ENVIRONMENT_ID,
				direction: 'promote',
				branchName: 'staging',
				hasCheckout: true,
			});
			expect(eventService.emit).toHaveBeenCalledWith('promotion-environment-connected', {
				user: actor,
				environmentId: ENVIRONMENT_ID,
				direction: 'promote',
				outcome: 'success',
				durationMs: expect.any(Number),
			});
		});

		it('records a user failure when the clone is rejected as a bad request', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			gitService.clone.mockRejectedValueOnce(new BadRequestError('cannot connect'));

			await expect(service.clone(ENVIRONMENT_ID, actor)).rejects.toThrow(BadRequestError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-environment-connected',
				expect.objectContaining({ outcome: 'failed', failureKind: 'user' }),
			);
		});

		it('records a git remote failure when Git cannot reach the remote', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			gitService.clone.mockRejectedValueOnce(
				new PromotionGitError('Could not complete the Git operation'),
			);

			await expect(service.clone(ENVIRONMENT_ID, actor)).rejects.toThrow(PromotionGitError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-environment-connected',
				expect.objectContaining({ outcome: 'failed', failureKind: 'git_remote' }),
			);
		});

		it('records nothing when the clone fails, so the checkout stays unusable', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			gitService.clone.mockRejectedValueOnce(new BadRequestError('cannot connect'));

			await expect(service.clone(ENVIRONMENT_ID, actor)).rejects.toThrow(BadRequestError);
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toBeNull();
		});
	});

	describe('disconnect', () => {
		it('removes the checkout but keeps the trusted host keys', async () => {
			const input = promoteInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);
			await markCloned(input, 'staging');
			const paths = workingDirectory.paths(ENVIRONMENT_ID);
			await mkdir(paths.repositoryFolder, { recursive: true });
			await mkdir(paths.sshDir, { recursive: true });
			await writeFile(path.join(paths.sshDir, 'known_hosts'), 'github.com ssh-ed25519 AAAA');

			const result = await service.disconnect(ENVIRONMENT_ID);

			await expect(stat(paths.repositoryFolder)).rejects.toThrow();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toBeNull();
			expect(await readFile(path.join(paths.sshDir, 'known_hosts'), 'utf-8')).toBe(
				'github.com ssh-ed25519 AAAA',
			);
			expect(result.hasCheckout).toBe(false);
		});

		const createCheckout = async () => {
			const input = promoteInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);
			await markCloned(input, 'staging');
			const { repositoryFolder } = workingDirectory.paths(ENVIRONMENT_ID);
			await mkdir(repositoryFolder, { recursive: true });
			return repositoryFolder;
		};

		it('resolves the environment again while it holds the lock', async () => {
			await createCheckout();
			const lockFreeOnResolve: boolean[] = [];
			resolver.resolveForEnvironment.mockImplementation(async () => {
				lockFreeOnResolve.push(
					await environmentLock.run(ENVIRONMENT_ID, async () => true).catch(() => false),
				);
				return promoteInput();
			});

			await service.disconnect(ENVIRONMENT_ID);

			expect(lockFreeOnResolve).toEqual([true, false]);
		});

		it('fails with 423 and changes nothing when another operation holds the lock', async () => {
			const repositoryFolder = await createCheckout();
			const release = await holdLock();

			await expect(service.disconnect(ENVIRONMENT_ID)).rejects.toThrow(LockedError);

			await expect(stat(repositoryFolder)).resolves.toBeDefined();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
			expect(publisher.publishCommand).not.toHaveBeenCalled();
			await release();
		});

		it('stops with 503 before the removal when the lock is lost', async () => {
			const repositoryFolder = await createCheckout();
			loseLock();

			await expect(service.disconnect(ENVIRONMENT_ID)).rejects.toThrow(PromotionLockLostError);

			await expect(stat(repositoryFolder)).resolves.toBeDefined();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
			expect(publisher.publishCommand).not.toHaveBeenCalled();
		});

		it('changes nothing when the environment is gone once it holds the lock', async () => {
			const repositoryFolder = await createCheckout();
			resolver.resolveForEnvironment
				.mockResolvedValueOnce(promoteInput())
				.mockRejectedValueOnce(new NotFoundError('Promotion environment not found'));

			await expect(service.disconnect(ENVIRONMENT_ID)).rejects.toThrow(NotFoundError);

			await expect(stat(repositoryFolder)).resolves.toBeDefined();
			expect(publisher.publishCommand).not.toHaveBeenCalled();
		});

		it('asks the other mains to remove their checkouts', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());

			await service.disconnect(ENVIRONMENT_ID);

			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'promotion-environment-changed',
				payload: { environmentIds: [ENVIRONMENT_ID], change: 'checkout-disconnected' },
			});
		});

		it('fails when the checkout removal fails', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			vi.spyOn(workingDirectory, 'resetCheckout').mockRejectedValueOnce(new Error('EBUSY'));

			await expect(service.disconnect(ENVIRONMENT_ID)).rejects.toThrow('EBUSY');
		});
	});

	describe('promote', () => {
		beforeEach(async () => {
			const input = promoteInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);
			resolver.findInstanceEnvironmentProjectIds.mockResolvedValue(['project-a', 'project-b']);
			await markCloned(input, 'staging');
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
			gitService.commitAndPush.mockResolvedValue({ commitSha: 'newsha' });
			n8nPackagesService.exportPackageToDirectory.mockImplementation(
				async (_request, { targetDir }) => {
					await mkdir(path.join(targetDir, 'projects', 'alpha'), { recursive: true });
					await writeFile(path.join(targetDir, 'manifest.json'), '{"projects":[]}');
					await writeFile(path.join(targetDir, 'projects', 'alpha', 'project.json'), '{}');
					return {
						manifest: emptyManifest,
						counts: {
							agents: 0,
							workflows: 0,
							folders: 0,
							credentials: 0,
							dataTables: 0,
							variables: 0,
							tags: 0,
						},
					};
				},
			);
		});

		it.each([false, true])(
			'stops before the commit and keeps the checkout trusted when the lock is lost (branch on promotion: %s)',
			async (createBranchOnPromotion) => {
				const input = operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion },
				});
				resolver.resolveForEnvironment.mockResolvedValue(input);
				loseLock();

				await expect(service.promote(ENVIRONMENT_ID, actor, {})).rejects.toThrow(
					PromotionLockLostError,
				);

				expect(n8nPackagesService.exportPackageToDirectory).toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(runRepository.insertRun).not.toHaveBeenCalled();
				await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
				expect(eventService.emit).toHaveBeenCalledWith(
					'promotion-promoted',
					expect.objectContaining({ outcome: 'failed', failureKind: 'unexpected' }),
				);
			},
		);

		it('keeps the package folder when the lock is lost during the export', async () => {
			const { repositoryFolder } = workingDirectory.paths(ENVIRONMENT_ID);
			const packageFolder = path.join(repositoryFolder, 'n8n');
			await mkdir(packageFolder, { recursive: true });
			await writeFile(path.join(packageFolder, 'manifest.json'), '{"projects":["before"]}');
			const controller = new AbortController();
			vi.spyOn(environmentLock, 'run').mockImplementation(
				async (_environmentId, fn) => await fn(controller.signal),
			);
			const exportPackage = n8nPackagesService.exportPackageToDirectory.getMockImplementation()!;
			n8nPackagesService.exportPackageToDirectory.mockImplementation(async (...args) => {
				const result = await exportPackage(...args);
				// The lease expires while the export runs.
				controller.abort();
				return result;
			});

			await expect(service.promote(ENVIRONMENT_ID, actor, {})).rejects.toThrow(
				PromotionLockLostError,
			);

			expect(await readFile(path.join(packageFolder, 'manifest.json'), 'utf-8')).toBe(
				'{"projects":["before"]}',
			);
			await expect(stat(path.join(packageFolder, 'projects'))).rejects.toThrow();
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
		});

		it.each([false, true])(
			'stops before the commit and keeps the checkout trusted when the lock is lost during the package write (branch on promotion: %s)',
			async (createBranchOnPromotion) => {
				resolver.resolveForEnvironment.mockResolvedValue(
					operationInput({
						direction: 'promote',
						settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion },
					}),
				);
				const { repositoryFolder } = workingDirectory.paths(ENVIRONMENT_ID);
				const packageFolder = path.join(repositoryFolder, 'n8n');
				const controller = new AbortController();
				vi.spyOn(environmentLock, 'run').mockImplementation(
					async (_environmentId, fn) => await fn(controller.signal),
				);
				const { rm: realRm } =
					await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
				vi.mocked(rm).mockImplementation(async (target, options) => {
					// The lease expires while the new package replaces the old one.
					if (target === packageFolder) controller.abort();
					await realRm(target, options);
				});

				await expect(service.promote(ENVIRONMENT_ID, actor, {})).rejects.toThrow(
					PromotionLockLostError,
				);

				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(runRepository.insertRun).not.toHaveBeenCalled();
				await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
			},
		);

		it('stops before the push when the lock is lost after the commit check', async () => {
			const controller = new AbortController();
			vi.spyOn(environmentLock, 'run').mockImplementation(
				async (_environmentId, fn) => await fn(controller.signal),
			);
			gitService.commitAndPush.mockImplementation(async ({ beforePush }) => {
				// The lease expires while Git stages and commits.
				controller.abort();
				beforePush?.();
				return { commitSha: 'c'.repeat(40) };
			});

			await expect(service.promote(ENVIRONMENT_ID, actor, {})).rejects.toThrow(
				PromotionLockLostError,
			);

			expect(runRepository.insertRun).not.toHaveBeenCalled();
		});

		describe('workflows on the branch that moved to another project', () => {
			const billing = { id: 'p-billing', name: 'Billing', path: 'projects/billing' };
			const branchInventory = inventoryOf({
				projects: [billing],
				workflows: [
					mock<InventoryWorkflow>({ id: 'w1', name: 'Invoices', projectId: 'p-billing' }),
					mock<InventoryWorkflow>({ id: 'w2', name: 'Reminders', projectId: 'p-billing' }),
				],
			});

			beforeEach(() => {
				gitService.prepareCheckoutForPromotion.mockResolvedValue({ commitSha: 'a'.repeat(40) });
				gitService.listBranchTree.mockResolvedValue({
					commitSha: 'a'.repeat(40),
					lsTreeOutput: 'n8n/manifest.json',
				});
				gitService.readTreeAtCommit.mockResolvedValue(
					new Map([['manifest.json', Buffer.from('{}')]]),
				);
				derives({ inventory: branchInventory, manifest: emptyManifest });
				projectRepository.findTypesByIds.mockResolvedValue([{ id: 'p-billing', type: 'team' }]);
			});

			it('refuses a promote while a branch workflow belongs to a personal project', async () => {
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([
						['w1', mock<Project>({ id: 'p-billing', type: 'team', name: 'Billing' })],
						['w2', mock<Project>({ id: 'p-personal', type: 'personal', name: 'Ada Lovelace' })],
					]),
				);

				const refusal = service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
				});

				await expect(refusal).rejects.toMatchObject({
					httpStatusCode: 400,
					message: expect.stringContaining(
						'"Reminders" (w2) is in a personal project here and in team project "Billing" on the branch',
					),
				});
				// A personal project's name holds its owner's email.
				await expect(refusal).rejects.not.toMatchObject({
					message: expect.stringContaining('Ada Lovelace'),
				});
				// The check derives the whole package at the remote head, not the checkout on disk.
				expect(gitService.readTreeAtCommit).toHaveBeenCalledWith(
					expect.objectContaining({ commitSha: 'a'.repeat(40), directory: 'n8n' }),
				);
				expect(gitService.readTreeAtCommit.mock.calls[0][0].projectId).toBeUndefined();
				expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});

			it('refuses a promote while a branch workflow belongs to another team project', async () => {
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([
						['w1', mock<Project>({ id: 'p-ops', type: 'team', name: 'Ops' })],
						['w2', mock<Project>({ id: 'p-billing', type: 'team', name: 'Billing' })],
					]),
				);

				await expect(
					service.promote(ENVIRONMENT_ID, actor, {
						commitMessage: 'sync projects',
					}),
				).rejects.toMatchObject({
					httpStatusCode: 400,
					message: expect.stringContaining(
						'workflow "Invoices" (w1) is in project "Ops" here and in project "Billing" on the branch',
					),
				});
				expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});

			it('refuses a promote while a branch folder belongs to another team project', async () => {
				derivesInventory({
					...branchInventory,
					folders: [
						{
							path: 'projects/billing/folders/payments/folder.json',
							projectId: 'p-billing',
							folder: {
								id: 'f1',
								name: 'Payments',
								parentFolderId: null,
								resourceType: 'workflow',
							},
						},
					],
				});
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
				folderService.getFoldersByIds.mockResolvedValue([
					{ id: 'f1', homeProject: { id: 'p-ops', name: 'Ops', type: 'team' } },
				] as never);

				await expect(
					service.promote(ENVIRONMENT_ID, actor, {
						commitMessage: 'sync projects',
					}),
				).rejects.toThrow(
					'folder "Payments" (f1) is in project "Ops" here and in project "Billing" on the branch',
				);
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});

			it('promotes a move out of a branch project that no longer exists here', async () => {
				// Billing was deleted here and its workflows moved to Ops, so they can't move back. The
				// destination moves them to match instead.
				projectRepository.findTypesByIds.mockResolvedValue([]);
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([['w1', mock<Project>({ id: 'p-ops', type: 'team', name: 'Ops' })]]),
				);

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
				});

				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			it('promotes when branch workflows stay in their project or are gone', async () => {
				// w1 stays in Billing. w2 has no owner any more, so the promote removes it.
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([['w1', mock<Project>({ id: 'p-billing', type: 'team', name: 'Billing' })]]),
				);

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
				});

				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			// The integration tests check that the real derive names the damaged file.
			it('stops a promote before the export when the branch package cannot be read', async () => {
				derives(new UserError('Invalid JSON in "projects/billing/workflows/w1/workflow.json"'));

				await expect(
					service.promote(ENVIRONMENT_ID, actor, {
						commitMessage: 'sync projects',
					}),
				).rejects.toThrow('"projects/billing/workflows/w1/workflow.json"');
				expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			});

			it('promotes when the branch package holds no workflows', async () => {
				derivesInventory({ ...branchInventory, workflows: [] });

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
				});

				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			it('skips the check on an empty remote or a branch without a package', async () => {
				gitService.listBranchTree.mockResolvedValue({
					commitSha: 'a'.repeat(40),
					lsTreeOutput: '',
				});
				gitService.readTreeAtCommit.mockResolvedValue(new Map());
				derives(null);

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'first promote',
				});

				expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			it('promotes, and so creates the branch, when the remote does not hold the branch', async () => {
				gitService.listBranchTree.mockRejectedValue(new Error("couldn't find remote ref staging"));
				gitService.hasRemoteBranch.mockResolvedValue(false);

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'first promote',
				});

				expect(gitService.prepareCheckoutForPromotion).not.toHaveBeenCalled();
				expect(gitService.readTreeAtCommit).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			it('prepares the checkout for a first push before the export when the remote does not hold the branch', async () => {
				gitService.listBranchTree.mockRejectedValue(new Error("couldn't find remote ref staging"));
				gitService.hasRemoteBranch.mockResolvedValue(false);

				await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'first promote',
				});

				expect(gitService.prepareCheckoutForFirstPush).toHaveBeenCalledOnce();
				expect(gitService.prepareCheckoutForFirstPush).toHaveBeenCalledWith(
					expect.objectContaining({ environmentId: ENVIRONMENT_ID }),
				);
				expect(gitService.prepareCheckoutForFirstPush.mock.invocationCallOrder[0]).toBeLessThan(
					n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
				);
			});

			it('refuses a promote when the branch exists but cannot be read', async () => {
				const readFailure = new BadRequestError('Could not complete the Git operation');
				// A direct promote reads the branch when it resets the checkout to it.
				gitService.prepareCheckoutForPromotion.mockRejectedValue(readFailure);
				gitService.hasRemoteBranch.mockResolvedValue(true);

				await expect(
					service.promote(ENVIRONMENT_ID, actor, {
						commitMessage: 'sync projects',
					}),
				).rejects.toBe(readFailure);
				expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});

			it('refuses a promote when the remote cannot be reached', async () => {
				gitService.listBranchTree.mockRejectedValue(new Error('fetch failed'));
				gitService.hasRemoteBranch.mockRejectedValue(
					new BadRequestError('Could not complete the Git operation'),
				);

				await expect(
					service.promote(ENVIRONMENT_ID, actor, {
						commitMessage: 'sync projects',
					}),
				).rejects.toThrow('Could not complete the Git operation');
				expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});
		});

		it('writes the package into n8n and leaves the repository root alone', async () => {
			const { repositoryFolder } = workingDirectory.paths(ENVIRONMENT_ID);
			const packageFolder = path.join(repositoryFolder, 'n8n');
			await mkdir(path.join(repositoryFolder, '.git'), { recursive: true });
			await writeFile(path.join(repositoryFolder, '.git', 'HEAD'), 'ref: refs/heads/staging');
			// A file the user keeps at the repository root must survive the export.
			await writeFile(path.join(repositoryFolder, 'README.md'), '# my repo');
			// A stale package from a project that no longer exists must be removed.
			await mkdir(packageFolder, { recursive: true });
			await writeFile(path.join(packageFolder, 'stale.json'), '{}');

			const result = await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'sync projects',
			});
			const stagingFolder = n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;

			expect(resolver.findInstanceEnvironmentProjectIds).toHaveBeenCalledWith('promote');
			expect(n8nPackagesService.exportPackageToDirectory).toHaveBeenCalledWith(
				{
					user: actor,
					projectIds: ['project-a', 'project-b'],
					includeAgents: false,
					includeVariableValues: true,
					includeTags: true,
					includeArchived: true,
					dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
					versionPolicy: ExportVersionPolicy.Latest,
					credentialExportPolicy: CredentialExportPolicy.ExpressionsAndSettings,
					omitCredentialsOutsideExportedProjects: true,
				},
				{ targetDir: stagingFolder },
			);
			// The check reads the export of this Promote. The branch adds nothing to a whole package.
			expect(promotePreviewService.checkExport).toHaveBeenCalledWith({
				user: actor,
				manifest: emptyManifest,
				projectIds: ['project-a', 'project-b'],
				branchManifest: null,
			});
			expect(path.dirname(stagingFolder)).toBe(repositoryFolder);
			expect(path.basename(stagingFolder)).toMatch(/^\.n8n-/);
			expect(await readFile(path.join(packageFolder, 'manifest.json'), 'utf-8')).toBe(
				'{"projects":[]}',
			);
			// `.git` and user files at the root are untouched.
			expect(await readFile(path.join(repositoryFolder, '.git', 'HEAD'), 'utf-8')).toBe(
				'ref: refs/heads/staging',
			);
			expect(await readFile(path.join(repositoryFolder, 'README.md'), 'utf-8')).toBe('# my repo');
			expect(result).toEqual({
				status: 'promoted',
				environmentId: ENVIRONMENT_ID,
				counts: {
					agents: 0,
					workflows: 0,
					folders: 0,
					credentials: 0,
					dataTables: 0,
					variables: 0,
					tags: 0,
				},
				git: { commitSha: 'newsha', branchName: 'staging' },
				missingDependencies: [],
			});
			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'staging',
					environmentId: ENVIRONMENT_ID,
					author: { name: 'Ada Lovelace', email: 'ada@example.com' },
					commitMessage: 'sync projects',
					force: false,
					stagePathspec: 'n8n',
					credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
				}),
			);
			// A direct promote resets the checkout to the remote base branch before it exports.
			expect(gitService.prepareCheckoutForPromotion).toHaveBeenCalledWith(
				expect.objectContaining({ branchName: 'staging', environmentId: ENVIRONMENT_ID }),
			);
			expect(gitService.prepareCheckoutForPromotion.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
			// The remote holds the branch, so the local branch keeps its commits.
			expect(gitService.prepareCheckoutForFirstPush).not.toHaveBeenCalled();
			// The stale package is gone; only the freshly written one remains.
			await expect(stat(path.join(packageFolder, 'stale.json'))).rejects.toThrow();
			await expect(stat(stagingFolder)).rejects.toThrow();
		});

		it('emits one event with the exported counts when the push works', async () => {
			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'sync projects',
			});

			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('promotion-promoted', {
				user: actor,
				environmentId: ENVIRONMENT_ID,
				scope: 'instance',
				outcome: 'success',
				durationMs: expect.any(Number),
				counts: {
					agents: 0,
					workflows: 0,
					folders: 0,
					credentials: 0,
					dataTables: 0,
					variables: 0,
					tags: 0,
				},
				openedReview: false,
				confirmedMissingDependencyCount: 0,
			});
		});

		it('generates a commit message when the request has none', async () => {
			await service.promote(ENVIRONMENT_ID, actor, {});

			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({
					commitMessage: 'Promote instance: 2 projects, 0 workflows',
				}),
			);
		});

		describe('missing dependencies', () => {
			const exported = packageManifestSchema.parse({
				...emptyManifest,
				requirements: requirementsWithMissing,
			});
			const noCounts = {
				agents: 0,
				workflows: 0,
				folders: 0,
				credentials: 0,
				dataTables: 0,
				variables: 0,
				tags: 0,
			};
			const previousManifest = '{"previous":true}';
			let packageFolder: string;

			const readPackageManifest = async () =>
				await readFile(path.join(packageFolder, 'manifest.json'), 'utf-8');

			beforeEach(async () => {
				packageFolder = path.join(workingDirectory.paths(ENVIRONMENT_ID).repositoryFolder, 'n8n');
				await mkdir(packageFolder, { recursive: true });
				await writeFile(path.join(packageFolder, 'manifest.json'), previousManifest);
				n8nPackagesService.exportPackageToDirectory.mockImplementation(
					async (_request, { targetDir }) => {
						await writeFile(path.join(targetDir, 'manifest.json'), JSON.stringify(exported));
						return { manifest: exported, counts: noCounts };
					},
				);
				promotePreviewService.checkExport.mockResolvedValue({
					missingDependencies: [missingCredential],
					warnings: [brokenReference],
					revision: 'reviewed',
				});
			});

			it('pushes nothing and returns the lists when the caller did not confirm them', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {});

				expect(result).toEqual({
					status: 'missing-dependencies',
					environmentId: ENVIRONMENT_ID,
					missingDependencies: [missingCredential],
					dependencyWarnings: [brokenReference],
				});
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(runRepository.insertRun).not.toHaveBeenCalled();
				expect(await readPackageManifest()).toBe(previousManifest);
				const stagingFolder =
					n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;
				await expect(stat(stagingFolder)).rejects.toThrow();
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('promotion-promoted', {
					user: actor,
					environmentId: ENVIRONMENT_ID,
					scope: 'instance',
					outcome: 'missing_dependencies',
					durationMs: expect.any(Number),
				});
			});

			it('pushes with the confirmation, keeps the requirement rows and lists the entries in the commit message', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
					confirmMissingDependencies: true,
				});

				expect(result).toMatchObject({
					status: 'promoted',
					missingDependencies: [missingCredential],
				});
				expect(JSON.parse(await readPackageManifest()).requirements).toEqual({
					credentials: [requirementsWithMissing.credentials[0]],
					workflows: [requirementsWithMissing.workflows[0]],
				});
				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({
						commitMessage: `sync projects\n\n${missingDependenciesSection}`,
					}),
				);
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
					'promotion-promoted',
					expect.objectContaining({ outcome: 'success', confirmedMissingDependencyCount: 1 }),
				);
			});

			it('lists the confirmed entries after a generated commit message', async () => {
				await service.promote(ENVIRONMENT_ID, actor, {
					confirmMissingDependencies: true,
				});

				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({
						commitMessage: `Promote instance: 2 projects, 0 workflows\n\n${missingDependenciesSection}`,
					}),
				);
			});

			it('needs no confirmation when the export has only warnings', async () => {
				promotePreviewService.checkExport.mockResolvedValue({
					missingDependencies: [],
					warnings: [brokenReference],
					revision: 'reviewed',
				});

				const result = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'sync projects',
				});

				expect(result).toMatchObject({ status: 'promoted', missingDependencies: [] });
				expect(JSON.parse(await readPackageManifest()).requirements).toEqual({
					credentials: requirementsWithMissing.credentials,
					workflows: [requirementsWithMissing.workflows[0]],
				});
				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({ commitMessage: 'sync projects' }),
				);
			});

			it('pushes nothing when the lists changed after the reviewed check', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {
					confirmMissingDependencies: true,
					expectedPreviewRevision: 'older',
				});

				expect(result).toEqual({ status: 'preview-changed', environmentId: ENVIRONMENT_ID });
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(await readPackageManifest()).toBe(previousManifest);
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
					'promotion-promoted',
					expect.objectContaining({ outcome: 'preview_changed' }),
				);
			});

			it('pushes when the lists still match the reviewed check', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {
					confirmMissingDependencies: true,
					expectedPreviewRevision: 'reviewed',
				});

				expect(result).toMatchObject({ status: 'promoted' });
				expect(gitService.commitAndPush).toHaveBeenCalled();
			});

			it('returns the lists, not a changed preview, when the reviewed check matches without a confirmation', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {
					expectedPreviewRevision: 'reviewed',
				});

				expect(result).toMatchObject({ status: 'missing-dependencies' });
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
			});
		});

		it('keeps the previous package when the export fails', async () => {
			const { repositoryFolder } = workingDirectory.paths(ENVIRONMENT_ID);
			const packageFolder = path.join(repositoryFolder, 'n8n');
			await mkdir(path.join(repositoryFolder, '.git'), { recursive: true });
			await writeFile(path.join(repositoryFolder, '.git', 'HEAD'), 'ref: refs/heads/staging');
			await writeFile(path.join(repositoryFolder, 'README.md'), '# my repo');
			await mkdir(packageFolder, { recursive: true });
			await writeFile(path.join(packageFolder, 'manifest.json'), '{"previous":true}');
			n8nPackagesService.exportPackageToDirectory.mockRejectedValueOnce(
				new BadRequestError('A project dependency is missing'),
			);

			await expect(
				service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				}),
			).rejects.toThrow(BadRequestError);
			const stagingFolder = n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;

			expect(eventService.emit).toHaveBeenCalledWith('promotion-promoted', {
				user: actor,
				environmentId: ENVIRONMENT_ID,
				scope: 'instance',
				outcome: 'failed',
				failureKind: 'user',
				durationMs: expect.any(Number),
			});
			expect(await readFile(path.join(repositoryFolder, '.git', 'HEAD'), 'utf-8')).toBe(
				'ref: refs/heads/staging',
			);
			expect(await readFile(path.join(repositoryFolder, 'README.md'), 'utf-8')).toBe('# my repo');
			expect(await readFile(path.join(packageFolder, 'manifest.json'), 'utf-8')).toBe(
				'{"previous":true}',
			);
			await expect(stat(stagingFolder)).rejects.toThrow();
		});

		it('clones on demand before exporting when this main has no checkout', async () => {
			gitService.hasCheckout.mockResolvedValueOnce(false);

			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
			});

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'staging',
					environmentId: ENVIRONMENT_ID,
					beforeSwap: expect.any(Function),
				}),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
			expect(gitService.commitAndPush).toHaveBeenCalled();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toMatchObject({
				remoteUrl: REMOTE_URL,
				checkoutBranchName: 'staging',
			});
			expect(logger.info).toHaveBeenCalledWith('Cloned a promotion branch on demand', {
				environmentId: ENVIRONMENT_ID,
				direction: 'promote',
				durationMs: expect.any(Number),
			});
			// Connect reports its own outcome. An on-demand clone belongs to the operation.
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'promotion-environment-connected',
				expect.anything(),
			);
		});

		it('does not clone when the checkout is ready', async () => {
			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
			});

			expect(gitService.clone).not.toHaveBeenCalled();
			expect(n8nPackagesService.exportPackageToDirectory).toHaveBeenCalled();
		});

		it('fails without exporting when the on-demand clone fails', async () => {
			gitService.hasCheckout.mockResolvedValueOnce(false);
			gitService.clone.mockRejectedValueOnce(
				new PromotionGitError('Could not complete the Git operation'),
			);
			await workingDirectory.invalidateDescriptor(ENVIRONMENT_ID);

			await expect(
				service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				}),
			).rejects.toThrow(PromotionGitError);

			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toBeNull();
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-promoted',
				expect.objectContaining({ outcome: 'failed', failureKind: 'git_remote' }),
			);
		});

		it('clones again before exporting when the checkout was cloned from another branch', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: {
						schemaVersion: 1,
						baseBranchName: 'release',
						createBranchOnPromotion: false,
					},
				}),
			);

			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
			});

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'release' }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toMatchObject({
				checkoutBranchName: 'release',
			});
		});

		it('clones again before exporting when the checkout was cloned with another provider', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput({ providerId: 'prov2' }));

			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
			});

			expect(gitService.clone).toHaveBeenCalledOnce();
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toMatchObject({
				providerId: 'prov2',
			});
		});

		it('checks the base commit it reset to in branch mode, without a second fetch', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				}),
			);
			gitService.readTreeAtCommit.mockResolvedValue(
				new Map([['manifest.json', Buffer.from('{}')]]),
			);
			derivesInventory({
				projects: [{ id: 'p-billing', name: 'Billing', path: 'projects/billing' }],
				workflows: [
					mock<InventoryWorkflow>({ id: 'w1', name: 'Invoices', projectId: 'p-billing' }),
				],
			});
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w1', mock<Project>({ id: 'p9', type: 'personal' })]]),
			);

			await expect(
				service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				}),
			).rejects.toThrow('"Invoices" (w1) is in a personal project here');
			expect(gitService.listBranchTree).not.toHaveBeenCalled();
			expect(gitService.readTreeAtCommit).toHaveBeenCalledWith(
				expect.objectContaining({ commitSha: 'b'.repeat(40) }),
			);
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
		});

		it('pushes to a new timestamped branch when branching is enabled', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				}),
			);

			const result = await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
				force: true,
			});
			expectPushed(result);
			const targetBranchName = result.git.branchName;

			expect(targetBranchName).toMatch(
				/^n8n-promotion\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
			);
			expect(gitService.validateBranchName).toHaveBeenCalledWith(targetBranchName);
			expect(gitService.prepareCheckoutForPromotion).toHaveBeenCalledWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'staging',
					environmentId: ENVIRONMENT_ID,
					credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
				}),
				{
					createBaseOnEmptyRemote: { author: expect.any(Object), beforePush: expect.any(Function) },
				},
			);
			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({ targetBranchName, force: false }),
			);
		});

		describe('review hook', () => {
			const branched = () =>
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				});

			it('opens a review for the pushed promotion branch and returns the review', async () => {
				const input = branched();
				resolver.resolveForEnvironment.mockResolvedValue(input);
				reviewsService.openMergeRequest.mockResolvedValue({
					review: { reviewId: 'review1', number: 3, webUrl: 'https://gitlab/mr/3' },
					warnings: [],
				});

				const result = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: '\nReal title\nMore detail',
				});
				expectPushed(result);

				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({ commitMessage: '\nReal title\nMore detail' }),
				);
				expect(reviewsService.openMergeRequest).toHaveBeenCalledWith(
					input,
					actor,
					{
						projectId: null,
						branchName: result.git.branchName,
						baseBranchName: 'staging',
						commitSha: 'newsha',
						title: 'Real title',
						body: 'More detail',
					},
					'run-1',
				);
				expect(result.review).toEqual({
					reviewId: 'review1',
					number: 3,
					webUrl: 'https://gitlab/mr/3',
				});
				expect(result.warnings).toBeUndefined();
				expect(eventService.emit).toHaveBeenCalledWith(
					'promotion-promoted',
					expect.objectContaining({ outcome: 'success', openedReview: true }),
				);
				expect(runRepository.insertRun).toHaveBeenCalledWith(
					expect.objectContaining({
						details: expect.objectContaining({
							contents: { projectIds: ['project-a', 'project-b'] },
						}),
					}),
				);
			});

			it('titles the review with the generated message when the request has none', async () => {
				const input = branched();
				resolver.resolveForEnvironment.mockResolvedValue(input);

				const result = await service.promote(ENVIRONMENT_ID, actor, {});
				expectPushed(result);

				expect(reviewsService.openMergeRequest).toHaveBeenCalledWith(
					input,
					actor,
					{
						projectId: null,
						branchName: result.git.branchName,
						baseBranchName: 'staging',
						commitSha: 'newsha',
						title: 'Promote instance: 2 projects, 0 workflows',
						body: '',
					},
					'run-1',
				);
			});

			it('does not open a review for a direct push to the base branch', async () => {
				const result = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				});
				expectPushed(result);

				expect(reviewsService.openMergeRequest).not.toHaveBeenCalled();
				expect(runRepository.insertRun).toHaveBeenCalledWith({
					environmentId: ENVIRONMENT_ID,
					createdById: 'actor',
					direction: 'promote',
					type: 'git',
					details: { schemaVersion: 1, branchName: 'staging', commitSha: 'newsha' },
					reviewId: null,
				});
				expect(result.review).toBeUndefined();
				expect(result.warnings).toBeUndefined();
			});

			it('keeps the push and skips the review when the run cannot be recorded', async () => {
				runRepository.insertRun.mockRejectedValue(new Error('db down'));
				resolver.resolveForEnvironment.mockResolvedValue(branched());

				const plain = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				});
				expectPushed(plain);

				expect(plain.git.commitSha).toBe('newsha');
				expect(plain.review).toBeUndefined();
				expect(reviewsService.openMergeRequest).not.toHaveBeenCalled();
				expect(plain.warnings).toEqual([
					{ message: 'The push succeeded, but n8n could not record the promotion run.' },
				]);

				resolver.resolveForEnvironment.mockResolvedValue({
					...branched(),
					providerType: 'gitlab',
				});
				// The first promote drops trust until Git restores the base branch.
				await markCloned(branched(), 'staging');
				const gitlab = await service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				});
				expectPushed(gitlab);

				expect(reviewsService.openMergeRequest).not.toHaveBeenCalled();
				expect(gitlab.warnings).toEqual([
					{
						message:
							'The push succeeded, but n8n could not record the promotion run, so no merge request was opened.',
					},
				]);
			});
		});

		it('stops before the commit when descriptor invalidation fails', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				}),
			);
			vi.spyOn(workingDirectory, 'invalidateDescriptor').mockRejectedValueOnce(
				new Error('Descriptor removal failed'),
			);

			await expect(
				service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				}),
			).rejects.toThrow('Descriptor removal failed');
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			expect(runRepository.insertRun).not.toHaveBeenCalled();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
		});

		it('keeps the checkout trusted when a branched promotion fails before the commit', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				}),
			);
			n8nPackagesService.exportPackageToDirectory.mockRejectedValueOnce(
				new Error('Missing workflow dependency'),
			);

			await expect(
				service.promote(ENVIRONMENT_ID, actor, {
					commitMessage: 'm',
				}),
			).rejects.toThrow('Missing workflow dependency');
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
		});

		it('clones again before exporting when the checkout was cloned from another remote', async () => {
			const otherRemoteUrl = 'git@github.com:o/other.git';
			resolver.resolveForEnvironment.mockResolvedValue(
				promoteInput({ remote: { schemaVersion: 1, remoteUrl: otherRemoteUrl } }),
			);

			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
			});

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ remoteUrl: otherRemoteUrl }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
		});

		it('commits as n8n when the actor has no name or email', async () => {
			const bareActor = Object.assign(new Person(), {
				id: 'x',
				firstName: '',
				lastName: '',
				email: undefined,
			});

			await service.promote(ENVIRONMENT_ID, bareActor, {
				commitMessage: 'm',
			});

			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({
					author: { name: 'n8n user', email: 'n8n@example.com' },
				}),
			);
		});

		it.each([
			{ firstName: 'Ada', lastName: '', name: 'Ada' },
			{ firstName: '', lastName: 'Lovelace', name: 'Lovelace' },
		])('uses the available profile name: $name', async ({ firstName, lastName, name }) => {
			const partialActor = Object.assign(new Person(), {
				firstName,
				lastName,
				email: 'ada@example.com',
			});

			await service.promote(ENVIRONMENT_ID, partialActor, {
				commitMessage: 'm',
			});

			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({ author: { name, email: 'ada@example.com' } }),
			);
		});

		it('forwards the force option to Git', async () => {
			await service.promote(ENVIRONMENT_ID, actor, {
				commitMessage: 'm',
				force: true,
			});

			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({ force: true }),
			);
		});
	});

	describe('promoteProjectSelection push mechanics', () => {
		const actor = Object.assign(new Person(), {
			id: 'actor',
			firstName: 'Ada',
			lastName: 'Lovelace',
			email: 'ada@example.com',
		});

		// classifySelection turns the sent ids into a selection: an id the project
		// owns becomes a push, an id it no longer owns becomes a deletion. Each test
		// declares the ownership it needs, so the resolved core runs on a real selection.
		const ownedByP1 = (...ids: string[]) =>
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map(ids.map((id) => [id, mock<Project>({ id: 'p1' })])),
			);

		let packageFolder: string;
		let repositoryFolder: string;

		const writeExportTree = async (base: string, files: Record<string, string>) => {
			for (const [filePath, content] of Object.entries(files)) {
				const fullPath = path.join(base, filePath);
				await mkdir(path.dirname(fullPath), { recursive: true });
				await writeFile(fullPath, content);
			}
		};

		const buildManifest = (overrides: Record<string, unknown> = {}) =>
			JSON.stringify(
				{
					packageFormatVersion: '1',
					sourceN8nVersion: '1.0.0',
					sourceId: 'inst-1',
					...overrides,
				},
				null,
				'\t',
			);

		const mockExport = (files: Record<string, string>) => {
			n8nPackagesService.exportPackageToDirectory.mockImplementation(
				async (_request, { targetDir }) => {
					await writeExportTree(targetDir, files);
					const manifest = packageManifestSchema.parse(JSON.parse(files['manifest.json']));
					return {
						manifest,
						counts: {
							agents: 0,
							workflows: manifest.workflows?.length ?? 0,
							folders: manifest.folders?.length ?? 0,
							credentials: manifest.credentials?.length ?? 0,
							dataTables: manifest.dataTables?.length ?? 0,
							variables: manifest.variables?.length ?? 0,
							tags: manifest.tags?.length ?? 0,
						},
					};
				},
			);
		};

		const readExported = async (relative: string) =>
			await readFile(path.join(packageFolder, relative), 'utf-8');

		const alpha = { id: 'p1', name: 'Alpha', target: 'projects/alpha' };
		const wf = (id: string, name = id.toUpperCase()) => ({
			id,
			name,
			target: `projects/alpha/workflows/${id}`,
		});
		const workflowFile = (id: string, name = id.toUpperCase()) =>
			JSON.stringify({
				id,
				name,
				nodes: [],
				connections: {},
				versionId: `version-${id}`,
				parentFolderId: null,
				isPublished: false,
				isArchived: false,
			});

		beforeEach(async () => {
			const input = promoteInput();
			resolver.resolveForProject.mockResolvedValue(input);
			await markCloned(input, 'staging');
			repositoryFolder = workingDirectory.paths(ENVIRONMENT_ID).repositoryFolder;
			packageFolder = path.join(repositoryFolder, 'n8n');
			projectRepository.findOneBy.mockResolvedValue({
				id: 'p1',
				name: 'Alpha',
				type: 'team',
			} as never);
			gitService.commitAndPush.mockResolvedValue({ commitSha: 'selsha' });
		});

		it('asks the exporter for the selected workflows of the project with reference-only dependencies', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
			});
			mockExport({
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1'), wf('w2')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
			});

			ownedByP1('w1', 'w2');
			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1', 'w2'],
				commitMessage: 'm',
			});

			expect(n8nPackagesService.exportPackageToDirectory).toHaveBeenCalledWith(
				expect.objectContaining({
					projectIds: ['p1'],
					projectWorkflowIds: ['w1', 'w2'],
					includeAgents: false,
					includeArchived: true,
					dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
					versionPolicy: ExportVersionPolicy.Latest,
					omitCredentialsOutsideExportedProjects: true,
				}),
				expect.any(Object),
			);
		});

		it('pushes the selection to a new branch when branching is enabled', async () => {
			resolver.resolveForProject.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				}),
			);
			const invalidateDescriptor = vi.spyOn(workingDirectory, 'invalidateDescriptor');
			const files = {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			};
			await writeExportTree(packageFolder, files);
			mockExport(files);

			ownedByP1('w1');
			const result = await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
				commitMessage: 'm',
			});
			expectPushed(result);

			const targetBranchName = result.git.branchName;
			expect(targetBranchName).toMatch(
				/^n8n-promotion\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
			);
			expect(gitService.validateBranchName).toHaveBeenCalledWith(targetBranchName);
			expect(gitService.prepareCheckoutForPromotion).toHaveBeenCalledWith(
				expect.objectContaining({ branchName: 'staging', environmentId: ENVIRONMENT_ID }),
				{
					createBaseOnEmptyRemote: { author: expect.any(Object), beforePush: expect.any(Function) },
				},
			);
			expect(invalidateDescriptor).toHaveBeenCalledWith(ENVIRONMENT_ID);
			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({ targetBranchName, branchName: 'staging', force: false }),
			);
		});

		it('fails without exporting when the package folder cannot be read', async () => {
			const readError = Object.assign(new Error('permission denied'), { code: 'EACCES' });
			const { stat: realStat } =
				await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
			vi.mocked(stat).mockImplementation(async (target, options) => {
				if (target === packageFolder) throw readError;
				return await realStat(target, options);
			});
			ownedByP1('w1');

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).rejects.toBe(readError);
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
		});

		it('keeps the pushed selection and reports a warning when the review could not be opened', async () => {
			const input = operationInput({
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
			});
			resolver.resolveForProject.mockResolvedValue(input);
			const files = {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			};
			await writeExportTree(packageFolder, files);
			mockExport(files);
			reviewsService.openMergeRequest.mockResolvedValue({
				warnings: [{ message: 'no merge request' }],
			});

			ownedByP1('w1');
			const result = await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
				commitMessage: 'm',
			});
			expectPushed(result);

			expect(reviewsService.openMergeRequest).toHaveBeenCalledWith(
				input,
				actor,
				{
					projectId: 'p1',
					branchName: result.git.branchName,
					baseBranchName: 'staging',
					commitSha: 'selsha',
					title: 'm',
					body: '',
				},
				'run-1',
			);
			expect(result.warnings).toEqual([{ message: 'no merge request' }]);
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-promoted',
				expect.objectContaining({ outcome: 'success_with_warnings', openedReview: false }),
			);
			// The package keeps the pushed selection. No rollback happened.
			await expect(
				readFile(path.join(packageFolder, 'projects/alpha/workflows/w1/workflow.json'), 'utf8'),
			).resolves.toBe(workflowFile('w1'));
			await expect(stat(`${packageFolder}.pre-selection`)).rejects.toThrow();
		});

		it('opens the review with the generated message when the request has none', async () => {
			const input = operationInput({
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
			});
			resolver.resolveForProject.mockResolvedValue(input);
			const files = {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			};
			await writeExportTree(packageFolder, files);
			mockExport(files);

			ownedByP1('w1');
			const result = await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
			});
			expectPushed(result);

			expect(reviewsService.openMergeRequest).toHaveBeenCalledWith(
				input,
				actor,
				{
					projectId: 'p1',
					branchName: result.git.branchName,
					baseBranchName: 'staging',
					commitSha: 'selsha',
					title: 'Promote 1 workflow from "Alpha"',
					body: '\nUpdated:\n- W1 (w1)',
				},
				'run-1',
			);
		});

		it('refuses a selection when the export does not match the selected workflows', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			mockExport({
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			ownedByP1('w1', 'w2');
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1', 'w2'],
					commitMessage: 'm',
				}),
			).rejects.toThrow('The export does not match the selection (missing w2)');
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('cleans up the staging folder even when the export fails', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
			});
			n8nPackagesService.exportPackageToDirectory.mockRejectedValueOnce(
				new BadRequestError('export failed'),
			);

			ownedByP1('w1');
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).rejects.toThrow(BadRequestError);

			const stagingFolder = n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;
			await expect(stat(stagingFolder)).rejects.toThrow();
		});

		it('refuses a deletion that is not on the branch before export', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/alpha/workflows/w1/workflow.json': branchWorkflowFile('w1', 'W1'),
			});

			// The project no longer owns w-unknown, so it classifies as a deletion.
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w-unknown'],
					commitMessage: 'm',
				}),
			).rejects.toThrow('Deleted workflows not found on the branch: w-unknown');
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				branchWorkflowFile('w1', 'W1'),
			);
		});

		it('refuses a workflow that moved to another project before export', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({
					projects: [alpha, beta],
					workflows: [{ id: 'w1', name: 'W1', target: 'projects/beta/workflows/w1' }],
				}),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/beta/project.json': JSON.stringify(beta),
				'projects/beta/workflows/w1/workflow.json': branchWorkflowFile('w1', 'W1'),
				'projects/beta/workflows/w1/workflow-metadata.json': branchMetadataFile,
			});

			ownedByP1('w1');
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).rejects.toMatchObject({
				meta: { workflowIds: ['w1'] },
			});
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			expect(await readExported('projects/beta/workflows/w1/workflow.json')).toBe(
				branchWorkflowFile('w1', 'W1'),
			);
		});

		it('refuses the delete of a workflow that moved out to another project, and names it', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/alpha/workflows/w1/workflow.json': branchWorkflowFile('w1', 'W1'),
			});
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w1', mock<Project>({ id: 'p2', name: 'Ops', type: 'team' })]]),
			);

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).rejects.toMatchObject({
				message: expect.stringContaining('w1 (now in project "Ops" here)'),
				meta: { workflowIds: ['w1'] },
			});
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				branchWorkflowFile('w1', 'W1'),
			);
		});

		it('refuses the delete of a workflow that moved to a personal project, without its name', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/alpha/workflows/w1/workflow.json': branchWorkflowFile('w1', 'W1'),
			});
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([
					[
						'w1',
						mock<Project>({ id: 'p9', name: 'Ada Lovelace <ada@example.com>', type: 'personal' }),
					],
				]),
			);

			const refusal = service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
				commitMessage: 'm',
			});

			await expect(refusal).rejects.toMatchObject({
				message: expect.stringContaining('w1 (now in a personal project here)'),
			});
			// A personal project's name holds its owner's email.
			await expect(refusal).rejects.not.toMatchObject({
				message: expect.stringContaining('ada@example.com'),
			});
		});

		it('still refuses a foreign id as not belonging to the project, not as a move', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({
					projects: [alpha, beta],
					workflows: [{ id: 'w-other', name: 'WOther', target: 'projects/beta/workflows/w-other' }],
				}),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/beta/project.json': JSON.stringify(beta),
				'projects/beta/workflows/w-other/workflow.json': branchWorkflowFile('w-other', 'WOther'),
				'projects/beta/workflows/w-other/workflow-metadata.json': branchMetadataFile,
			});
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w-other', mock<Project>({ id: 'p2', name: 'Beta' })]]),
			);

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w-other'],
					commitMessage: 'm',
				}),
			).rejects.toThrow('Deleted workflows do not belong to the selected project: w-other');
		});

		it('describes the added, updated and removed workflows in the commit message', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1'), wf('w3')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/workflows/w3/workflow.json': workflowFile('w3'),
			});
			mockExport({
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1'), wf('w2')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
			});

			// w3 is not owned by p1 anymore, so it leaves the branch.
			ownedByP1('w1', 'w2');
			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1', 'w2', 'w3'],
			});

			expect(gitService.commitAndPush).toHaveBeenCalledWith(
				expect.objectContaining({
					commitMessage: [
						'Promote 3 workflows from "Alpha"',
						'Added:\n- W2 (w2)',
						'Updated:\n- W1 (w1)',
						'Removed:\n- W3 (w3)',
					].join('\n\n'),
				}),
			);
		});

		describe('missing dependencies', () => {
			const projectFile = JSON.stringify({ id: alpha.id, name: alpha.name });
			const branchManifest = buildManifest({ projects: [alpha] });
			const exportedManifest = buildManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				requirements: requirementsWithMissing,
			});

			beforeEach(async () => {
				await writeExportTree(packageFolder, {
					'manifest.json': branchManifest,
					'projects/alpha/project.json': projectFile,
				});
				mockExport({
					'manifest.json': exportedManifest,
					'projects/alpha/project.json': projectFile,
					'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				});
				ownedByP1('w1');
				promotePreviewService.checkExport.mockResolvedValue({
					missingDependencies: [missingCredential],
					warnings: [brokenReference],
					revision: 'revision',
				});
			});

			it('writes nothing and returns the lists when the caller did not confirm them', async () => {
				// The base commit holds the project under another directory than the checkout.
				gitService.listFilesAtCommit.mockResolvedValue(
					new Map([['n8n/projects/alpha-p1/project.json', 'blob']]),
				);

				const result = await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				});

				expect(result).toEqual({
					status: 'missing-dependencies',
					environmentId: ENVIRONMENT_ID,
					missingDependencies: [missingCredential],
					dependencyWarnings: [brokenReference],
				});
				// The check reads the export of the selection and the base commit, not the checkout.
				expect(promotePreviewService.checkExport).toHaveBeenCalledWith({
					user: actor,
					manifest: packageManifestSchema.parse(JSON.parse(exportedManifest)),
					projectIds: ['p1'],
					// The check uses no project names, so the push reads no project file.
					branchManifest: {
						projects: [{ id: 'p1', name: 'p1', target: 'projects/alpha-p1' }],
						workflows: [],
						credentials: [],
						dataTables: [],
					},
				});
				expect(gitService.listFilesAtCommit).toHaveBeenCalledWith(
					expect.objectContaining({ commitSha: 'b'.repeat(40), directory: 'n8n' }),
				);
				expect(gitService.readFilesAtCommit).not.toHaveBeenCalled();
				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(await readExported('manifest.json')).toBe(branchManifest);
				await expect(stat(path.join(packageFolder, 'projects/alpha/workflows'))).rejects.toThrow();
				// Neither the staging folder nor the backup of the package stays in the checkout.
				expect(await readdir(repositoryFolder)).toEqual(['n8n']);
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('promotion-promoted', {
					user: actor,
					environmentId: ENVIRONMENT_ID,
					scope: 'project',
					projectId: 'p1',
					selectedWorkflowCount: 1,
					selectedFolderCount: 0,
					outcome: 'missing_dependencies',
					durationMs: expect.any(Number),
				});
			});

			it('checks against the local branch that the checkout kept when the remote branch is gone', async () => {
				gitService.hasRemoteBranch.mockResolvedValue(false);
				gitService.findLocalBranchHead.mockResolvedValue('d'.repeat(40));
				gitService.listFilesAtCommit.mockResolvedValue(
					new Map([['n8n/projects/beta-p2/credentials/key-c2/credential.json', 'blob']]),
				);

				await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				});

				expect(gitService.listFilesAtCommit).toHaveBeenCalledWith(
					expect.objectContaining({ commitSha: 'd'.repeat(40), directory: 'n8n' }),
				);
				expect(promotePreviewService.checkExport).toHaveBeenCalledWith(
					expect.objectContaining({
						branchManifest: {
							projects: [],
							workflows: [],
							credentials: [{ id: 'c2', target: 'projects/beta-p2/credentials/key-c2' }],
							dataTables: [],
						},
					}),
				);
			});

			it('checks against no branch when a first push starts from an empty branch', async () => {
				gitService.hasRemoteBranch.mockResolvedValue(false);
				gitService.findLocalBranchHead.mockResolvedValue(undefined);

				await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				});

				expect(gitService.listFilesAtCommit).not.toHaveBeenCalled();
				expect(promotePreviewService.checkExport).toHaveBeenCalledWith(
					expect.objectContaining({ branchManifest: null }),
				);
			});

			it('keeps the requirement rows and lists the entries after the message of the caller', async () => {
				const result = await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
					confirmMissingDependencies: true,
				});

				expectPushed(result);
				expect(result.missingDependencies).toEqual([missingCredential]);
				expect(JSON.parse(await readExported('manifest.json')).requirements).toEqual({
					credentials: [requirementsWithMissing.credentials[0]],
					workflows: [requirementsWithMissing.workflows[0]],
				});
				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({ commitMessage: `m\n\n${missingDependenciesSection}` }),
				);
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
					'promotion-promoted',
					expect.objectContaining({ outcome: 'success', confirmedMissingDependencyCount: 1 }),
				);
			});

			it('puts the entries in the description of the review of a generated message', async () => {
				const input = operationInput({
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion: true },
				});
				resolver.resolveForProject.mockResolvedValue(input);

				const result = await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					confirmMissingDependencies: true,
				});

				expectPushed(result);
				expect(reviewsService.openMergeRequest).toHaveBeenCalledWith(
					input,
					actor,
					expect.objectContaining({
						title: 'Promote 1 workflow from "Alpha"',
						body: `\nAdded:\n- W1 (w1)\n\n${missingDependenciesSection}`,
					}),
					'run-1',
				);
			});

			it('needs no confirmation when the export has only warnings', async () => {
				promotePreviewService.checkExport.mockResolvedValue({
					missingDependencies: [],
					warnings: [brokenReference],
					revision: 'revision',
				});

				const result = await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				});

				expectPushed(result);
				expect(result.missingDependencies).toEqual([]);
				expect(JSON.parse(await readExported('manifest.json')).requirements).toEqual({
					credentials: requirementsWithMissing.credentials,
					workflows: [requirementsWithMissing.workflows[0]],
				});
				expect(gitService.commitAndPush).toHaveBeenCalledWith(
					expect.objectContaining({ commitMessage: 'm' }),
				);
			});
		});

		it('writes an import inventory that still lists unselected workflows', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			mockExport({
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w2')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
			});

			ownedByP1('w2');
			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w2'],
				commitMessage: 'add w2',
			});

			const snapshot = JSON.parse(await readExported('manifest.json')) as {
				workflows: Array<{ id: string }>;
			};
			expect(snapshot.workflows.map((w) => w.id).sort()).toEqual(['w1', 'w2']);
		});

		it('derives the slice that it writes before the commit, and pushes nothing that fails', async () => {
			// The folder of the project must match its id, or the file is outside the slice.
			const project = { ...alpha, target: 'projects/alpha-p1' };
			const workflowPath = `${project.target}/workflows/w1/workflow.json`;
			const manifest = buildManifest({
				projects: [project],
				workflows: [{ ...wf('w1'), target: `${project.target}/workflows/w1` }],
			});
			const branchFiles = {
				'manifest.json': manifest,
				[`${project.target}/project.json`]: JSON.stringify(project),
				[workflowPath]: workflowFile('w1'),
				// The branch holds a credential in the folder of another project.
				'projects/beta-p2/credentials/key-c2/credential.json': '{"id":"c2"}',
			};
			const stagedWorkflow = workflowFile('w1', 'Renamed');
			await writeExportTree(packageFolder, branchFiles);
			mockExport({ ...branchFiles, [workflowPath]: stagedWorkflow });
			ownedByP1('w1');
			const refusal = new UserError('Package workflow file is not valid');
			derivedPackageReader.read.mockRejectedValueOnce(refusal);

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).rejects.toBe(refusal);

			const [sliceSource, options] = derivedPackageReader.read.mock.calls[0];
			// The check sees the workflow that the push stages, not the one of the branch.
			expect((await sliceSource.readFile(workflowPath)).toString()).toBe(stagedWorkflow);
			expect(options).toEqual({ outside: { credentialIds: new Set(['c2']) } });
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			// The package on disk is back to the branch.
			expect(await readExported(workflowPath)).toBe(workflowFile('w1'));
			expect(await readExported('manifest.json')).toBe(manifest);
		});

		it('keeps the push result and removes staging when backup cleanup fails', async () => {
			const files = {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify(alpha),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			};
			await writeExportTree(packageFolder, files);
			mockExport(files);
			const cleanupError = new Error('Backup cleanup failed');
			gitService.commitAndPush.mockImplementationOnce(async () => {
				vi.mocked(rm).mockRejectedValueOnce(cleanupError);
				return { commitSha: 'selsha' };
			});

			ownedByP1('w1');
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					commitMessage: 'm',
				}),
			).resolves.toMatchObject({ git: { commitSha: 'selsha', branchName: 'staging' } });

			const stagingFolder = n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;
			await expect(stat(stagingFolder)).rejects.toMatchObject({ code: 'ENOENT' });
			expect(logger.warn.mock.calls).toContainEqual([
				'Failed to remove the selection backup',
				{ prePushBackup: `${packageFolder}.pre-selection`, error: cleanupError },
			]);
		});

		describe('when the lock is lost', () => {
			let controller: AbortController;

			beforeEach(async () => {
				await writeExportTree(packageFolder, {
					'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
					'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
					'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				});
				mockExport({
					'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w2')] }),
					'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
					'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
				});
				ownedByP1('w2');
				controller = new AbortController();
				vi.spyOn(environmentLock, 'run').mockImplementation(
					async (_environmentId, fn) => await fn(controller.signal),
				);
			});

			const promoteW2 = async () =>
				await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w2'],
					commitMessage: 'm',
				});

			it('stops before it changes the package and keeps the backup when the lock is lost during the export', async () => {
				const exportPackage = n8nPackagesService.exportPackageToDirectory.getMockImplementation()!;
				n8nPackagesService.exportPackageToDirectory.mockImplementation(async (...args) => {
					const result = await exportPackage(...args);
					// The lease expires while the export runs.
					controller.abort();
					return result;
				});

				await expect(promoteW2()).rejects.toThrow(PromotionLockLostError);

				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
					workflowFile('w1'),
				);
				await expect(readExported('projects/alpha/workflows/w2/workflow.json')).rejects.toThrow();
				await expect(stat(`${packageFolder}.pre-selection`)).resolves.toBeDefined();
				await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
			});

			it('stops before the commit and keeps the package and the backup when the lock is lost during the package write', async () => {
				const applySelection = WorkingCopyUpdater.prototype.applySelection;
				vi.spyOn(WorkingCopyUpdater.prototype, 'applySelection').mockImplementationOnce(
					async function (this: WorkingCopyUpdater, ...args) {
						await applySelection.apply(this, args);
						// The lease expires while the selection is written.
						controller.abort();
					},
				);

				await expect(promoteW2()).rejects.toThrow(PromotionLockLostError);

				expect(gitService.commitAndPush).not.toHaveBeenCalled();
				expect(await readExported('projects/alpha/workflows/w2/workflow.json')).toBe(
					workflowFile('w2'),
				);
				await expect(stat(`${packageFolder}.pre-selection`)).resolves.toBeDefined();
				await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.not.toBeNull();
			});

			it('does not restore the package or remove the backup when the lock is lost before the push', async () => {
				gitService.commitAndPush.mockImplementation(async ({ beforePush }) => {
					// The lease expires while Git stages and commits.
					controller.abort();
					beforePush?.();
					return { commitSha: 'c'.repeat(40) };
				});

				await expect(promoteW2()).rejects.toThrow(PromotionLockLostError);

				expect(await readExported('projects/alpha/workflows/w2/workflow.json')).toBe(
					workflowFile('w2'),
				);
				await expect(stat(`${packageFolder}.pre-selection`)).resolves.toBeDefined();
			});

			it('keeps the backup when the lock is lost and the export fails with another error', async () => {
				const exportError = new Error('Export failed');
				n8nPackagesService.exportPackageToDirectory.mockImplementation(async () => {
					// The lease expires while the export runs, and the export fails.
					controller.abort();
					throw exportError;
				});

				await expect(promoteW2()).rejects.toBe(exportError);

				expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
					workflowFile('w1'),
				);
				await expect(stat(`${packageFolder}.pre-selection`)).resolves.toBeDefined();
			});

			it('does not restore the package or remove the backup when the lock is lost and the push fails with another error', async () => {
				const pushError = new Error('Push failed');
				gitService.commitAndPush.mockImplementation(async () => {
					// The lease expires while Git works, and Git fails.
					controller.abort();
					throw pushError;
				});

				await expect(promoteW2()).rejects.toBe(pushError);

				expect(await readExported('projects/alpha/workflows/w2/workflow.json')).toBe(
					workflowFile('w2'),
				);
				await expect(stat(`${packageFolder}.pre-selection`)).resolves.toBeDefined();
			});
		});

		it('restores the package and keeps the push error when staging cleanup fails', async () => {
			await writeExportTree(packageFolder, {
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w1')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			mockExport({
				'manifest.json': buildManifest({ projects: [alpha], workflows: [wf('w2')] }),
				'projects/alpha/project.json': JSON.stringify({ id: alpha.id, name: alpha.name }),
				'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
			});
			const pushError = new ServiceUnavailableError('timed out');
			const cleanupError = new Error('Staging cleanup failed');
			const { rm: realRm } =
				await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
			gitService.commitAndPush.mockImplementationOnce(async () => {
				const stagingFolder =
					n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;
				vi.mocked(rm).mockImplementation(async (target, options) => {
					if (target === stagingFolder) throw cleanupError;
					await realRm(target, options);
				});
				throw pushError;
			});

			ownedByP1('w2');
			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w2'],
					commitMessage: 'm',
				}),
			).rejects.toBe(pushError);

			const stagingFolder = n8nPackagesService.exportPackageToDirectory.mock.calls[0][1].targetDir;
			expect(logger.warn.mock.calls).toContainEqual([
				'Failed to remove the selection staging folder',
				{ stagingFolder, error: cleanupError },
			]);
			expect(gitService.commitAndPush.mock.calls).toContainEqual([
				expect.objectContaining({ rollbackOnFailure: true }),
			]);
			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
			await expect(readExported('projects/alpha/workflows/w2/workflow.json')).rejects.toThrow();
		});

		it('clones on demand before exporting a selection when this main has no checkout', async () => {
			gitService.hasCheckout.mockResolvedValueOnce(false);
			gitService.clone.mockImplementationOnce(async ({ paths }) => {
				await mkdir(paths.repositoryFolder, { recursive: true });
			});
			ownedByP1('w1', 'w2');
			// Stop at the export: this test only checks that the clone comes first.
			const stopped = new Error('stopped at the export');
			n8nPackagesService.exportPackageToDirectory.mockRejectedValueOnce(stopped);

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1', 'w2'],
					commitMessage: 'm',
				}),
			).rejects.toBe(stopped);

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'staging', beforeSwap: expect.any(Function) }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
		});

		it('clones again before exporting a selection when the checkout was cloned from another branch', async () => {
			resolver.resolveForProject.mockResolvedValue(
				operationInput({
					direction: 'promote',
					settings: {
						schemaVersion: 1,
						baseBranchName: 'release',
						createBranchOnPromotion: false,
					},
				}),
			);
			gitService.clone.mockImplementationOnce(async ({ paths }) => {
				await mkdir(paths.repositoryFolder, { recursive: true });
			});
			ownedByP1('w1', 'w2');
			const stopped = new Error('stopped at the export');
			n8nPackagesService.exportPackageToDirectory.mockRejectedValueOnce(stopped);

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1', 'w2'],
					commitMessage: 'm',
				}),
			).rejects.toBe(stopped);

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'release' }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				n8nPackagesService.exportPackageToDirectory.mock.invocationCallOrder[0],
			);
		});

		it('refuses a missing project', async () => {
			projectRepository.findOneBy.mockResolvedValue(null);
			ownedByP1('w1', 'w2');

			await expect(
				service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1', 'w2'],
					commitMessage: 'm',
				}),
			).rejects.toThrow(NotFoundError);
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
		});
	});

	describe('promoteProjectSelection', () => {
		const actor = Object.assign(new Person(), { id: 'actor', email: 'ada@example.com' });

		// The promote resolves the environment the same way the change preview does,
		// so a selection pushes to the environment the user previewed.
		beforeEach(() => {
			resolver.resolveForProject.mockResolvedValue(promoteInput());
		});

		const pushed = { status: 'promoted', missingDependencies: [] };

		// promoteSelectionResolved is private; the cast lets the spy see it.
		const spyPromoteSelectionResolved = () =>
			vi.spyOn(
				service as unknown as {
					promoteSelectionResolved: (...args: unknown[]) => Promise<unknown>;
				},
				'promoteSelectionResolved',
			);

		it('reports a changed preview without success counts or an opened review', async () => {
			promotePreviewService.build.mockResolvedValueOnce(
				mock<Awaited<ReturnType<PromotePreviewService['build']>>>({ revision: 'current' }),
			);

			expect(
				await service.promoteProjectSelection('p1', actor, {
					workflowIds: ['w1'],
					expectedPreviewRevision: 'reviewed',
				}),
			).toEqual({ status: 'preview-changed', environmentId: ENVIRONMENT_ID });
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('promotion-promoted', {
				user: actor,
				environmentId: ENVIRONMENT_ID,
				scope: 'project',
				projectId: 'p1',
				selectedWorkflowCount: 1,
				selectedFolderCount: 0,
				outcome: 'preview_changed',
				durationMs: expect.any(Number),
			});
		});

		it('promotes live and archived workflows and pushes only missing ones as deletions', async () => {
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([
					['w1', mock<Project>({ id: 'p1' })],
					['w2', mock<Project>({ id: 'p1' })],
					['w4', mock<Project>({ id: 'p1' })],
					// w3 is left out on purpose: it no longer exists.
				]),
			);
			const promoteSelectionResolved = spyPromoteSelectionResolved().mockResolvedValue(pushed);

			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1', 'w2', 'w3', 'w4'],
			});

			expect(resolver.resolveForProject).toHaveBeenCalledWith('p1', 'promote');
			expect(promoteSelectionResolved).toHaveBeenCalledWith(
				promoteInput(),
				actor,
				expect.objectContaining({
					commitMessage: undefined,
				}),
				{
					projectId: 'p1',
					workflowIds: ['w1', 'w2', 'w4'],
					deletedWorkflowIds: ['w3'],
					folderIds: [],
					credentialIds: [],
				},
				new Map(),
				expect.any(AbortSignal),
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-promoted',
				expect.objectContaining({
					scope: 'project',
					projectId: 'p1',
					selectedWorkflowCount: 4,
				}),
			);
		});

		it('forwards the confirmation of the missing dependencies', async () => {
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w1', mock<Project>({ id: 'p1' })]]),
			);
			const promoteSelectionResolved = spyPromoteSelectionResolved().mockResolvedValue(pushed);

			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
				confirmMissingDependencies: true,
			});

			expect(promoteSelectionResolved).toHaveBeenCalledWith(
				promoteInput(),
				actor,
				expect.objectContaining({ confirmMissingDependencies: true }),
				expect.objectContaining({ workflowIds: ['w1'] }),
				new Map(),
				expect.any(AbortSignal),
			);
		});

		it('forwards a client commit message when one is sent', async () => {
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w1', mock<Project>({ id: 'p1' })]]),
			);
			const promoteSelectionResolved = spyPromoteSelectionResolved().mockResolvedValue(pushed);

			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1'],
				commitMessage: 'Promote checkout flow',
			});

			expect(promoteSelectionResolved).toHaveBeenCalledWith(
				promoteInput(),
				actor,
				expect.objectContaining({ commitMessage: 'Promote checkout flow' }),
				{
					projectId: 'p1',
					workflowIds: ['w1'],
					deletedWorkflowIds: [],
					folderIds: [],
					credentialIds: [],
				},
				new Map(),
				expect.any(AbortSignal),
			);
		});

		it('pushes a workflow that is gone from the instance as a deletion', async () => {
			// w9 has no owner any more. The change list shows it as a deletion for p1.
			// assertDeletionsOnBranch rejects it later if the branch does not hold it.
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['w1', mock<Project>({ id: 'p1' })]]),
			);
			const promoteSelectionResolved = spyPromoteSelectionResolved().mockResolvedValue(pushed);

			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1', 'w9'],
			});

			expect(promoteSelectionResolved).toHaveBeenCalledWith(
				promoteInput(),
				actor,
				expect.anything(),
				{
					projectId: 'p1',
					workflowIds: ['w1'],
					deletedWorkflowIds: ['w9'],
					folderIds: [],
					credentialIds: [],
				},
				new Map(),
				expect.any(AbortSignal),
			);
		});

		it('passes a workflow that another project owns now as a deletion, with where it is now', async () => {
			// w9 moved to "Ops". The branch check refuses it as a move when the branch holds it under p1.
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([
					['w1', mock<Project>({ id: 'p1' })],
					['w9', mock<Project>({ id: 'other', name: 'Ops', type: 'team' })],
				]),
			);
			const promoteSelectionResolved = spyPromoteSelectionResolved().mockResolvedValue(pushed);

			await service.promoteProjectSelection('p1', actor, {
				workflowIds: ['w1', 'w9'],
			});

			expect(promoteSelectionResolved).toHaveBeenCalledWith(
				promoteInput(),
				actor,
				expect.anything(),
				{
					projectId: 'p1',
					workflowIds: ['w1'],
					deletedWorkflowIds: ['w9'],
					folderIds: [],
					credentialIds: [],
				},
				new Map([['w9', 'project "Ops"']]),
				expect.any(AbortSignal),
			);
		});
	});

	describe('readBranchPackage', () => {
		const commitSha = 'c'.repeat(40);
		const workflowPath = 'n8n/projects/orders-p1/workflows/order-w1/workflow.json';

		beforeEach(async () => {
			const input = applyInput();
			resolver.resolveForProject.mockResolvedValue(input);
			await markCloned(input, 'dev');
		});

		it('lists the package of the branch at one commit', async () => {
			gitService.listBranchTree.mockResolvedValue({
				commitSha,
				lsTreeOutput:
					[
						'100644 blob m1\tn8n/manifest.json',
						'100644 blob p1\tn8n/projects/orders-p1/project.json',
						`100644 blob w1\t${workflowPath}`,
						'100644 blob x1\tn8n/projects/other-p2/project.json',
					].join('\0') + '\0',
			});

			const branch = await service.readBranchPackage('p1', 'apply');

			expect(resolver.resolveForProject).toHaveBeenCalledWith('p1', 'apply');
			expect(gitService.listBranchTree).toHaveBeenCalledWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'dev',
					environmentId: ENVIRONMENT_ID,
					credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
					pathspecs: [
						'n8n/projects/',
						'n8n/credentials/',
						'n8n/data-tables/',
						'n8n/variables/',
						'n8n/tags/',
						'n8n/manifest.json',
					],
				}),
			);
			expect(branch).toMatchObject({
				environmentId: ENVIRONMENT_ID,
				branchName: 'dev',
				commitSha,
				hasManifest: true,
			});
			expect(branch.files.map(({ entityId, type }) => ({ entityId, type }))).toEqual([
				{ entityId: 'p1', type: 'project' },
				{ entityId: 'w1', type: 'workflow' },
			]);
		});

		it('reads the project files of the index with the size limit of a package entry', async () => {
			packageImportConfig.maxEntryBytes = 1024;
			gitService.listBranchTree.mockResolvedValue({
				commitSha,
				lsTreeOutput:
					[
						'100644 blob p1\tn8n/projects/orders-p1/project.json',
						'100644 blob x1\tn8n/projects/other-p2/project.json',
					].join('\0') + '\0',
			});
			// The file of other-p2 is above the limit, so the Git service leaves it out.
			gitService.readFilesAtCommit.mockResolvedValue(
				new Map([['n8n/projects/orders-p1/project.json', '{"id":"p1","name":"Orders"}']]),
			);

			const index = await (await service.readBranchPackage('p1', 'promote')).readIndex();

			expect(gitService.readFilesAtCommit).toHaveBeenCalledWith(
				expect.objectContaining({
					commitSha,
					filePaths: ['n8n/projects/orders-p1/project.json', 'n8n/projects/other-p2/project.json'],
					limits: expect.objectContaining({ maxEntryBytes: 1024 }),
				}),
			);
			expect(index.projects).toEqual([
				{ id: 'p1', name: 'Orders', target: 'projects/orders-p1' },
				{ id: 'p2', name: 'p2', target: 'projects/other-p2' },
			]);
		});

		it('reads the slice with the credentials that the branch holds in other projects', async () => {
			gitService.listBranchTree.mockResolvedValue({ commitSha, lsTreeOutput: '' });
			gitService.listPathsAtCommit.mockResolvedValue([
				'n8n/projects/orders-p1/credentials/own-c1/credential.json',
				'n8n/projects/other-p2/credentials/key-c2/credential.json',
				'n8n/credentials/shared-c3/credential.json',
			]);
			let outside: SliceOutside | undefined;
			derivedPackageReader.readAtCommit.mockImplementation(
				async (_commit, _readFiles, readOutside) => {
					outside = await readOutside?.();
					return null;
				},
			);

			await (await service.readBranchPackage('p1', 'promote')).readPackage();

			expect(derivedPackageReader.readAtCommit).toHaveBeenCalledWith(
				{ commitSha, projectId: 'p1' },
				expect.any(Function),
				expect.any(Function),
			);
			expect(gitService.listPathsAtCommit).toHaveBeenCalledWith(
				expect.objectContaining({ commitSha, directory: 'n8n' }),
			);
			expect(outside).toEqual({ credentialIds: new Set(['c2']) });
		});

		it('lists a branch without commits as empty and reads nothing from it', async () => {
			gitService.listBranchTree.mockResolvedValue({ commitSha: null, lsTreeOutput: '' });

			const branch = await service.readBranchPackage('p1', 'apply');

			expect(branch).toMatchObject({
				environmentId: ENVIRONMENT_ID,
				branchName: 'dev',
				commitSha: null,
				files: [],
				hasManifest: false,
			});
			await expect(branch.readPackage()).resolves.toBeNull();
			await expect(branch.readIndex()).resolves.toEqual({
				projects: [],
				workflows: [],
				credentials: [],
				dataTables: [],
			});
			expect(gitService.readFilesAtCommit).not.toHaveBeenCalled();
		});

		it('clones on demand before reading when this main has no checkout', async () => {
			gitService.hasCheckout.mockResolvedValue(false);

			await service.readBranchPackage('p1', 'apply');

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'dev', environmentId: ENVIRONMENT_ID }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				gitService.listBranchTree.mock.invocationCallOrder[0],
			);
		});
	});

	describe('listMissingProjects', () => {
		beforeEach(async () => {
			const input = applyInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);
			await markCloned(input, 'dev');
		});

		it('lists the package projects that do not exist on this instance, sorted by name', async () => {
			const commitSha = 'a'.repeat(40);
			gitService.listBranchTree.mockResolvedValue({ commitSha, lsTreeOutput: '' });
			gitService.readTreeAtCommit.mockResolvedValue(
				new Map([
					['manifest.json', Buffer.from('{}')],
					['projects/billing/project.json', Buffer.from('{}')],
				]),
			);
			derivesInventory({
				projects: [
					{ id: 'p-support', name: 'Support', path: 'projects/support' },
					{ id: 'p1', name: 'Exists here', path: 'projects/exists' },
					{
						id: 'p-billing',
						name: 'Billing',
						icon: { type: 'emoji', value: '💰' },
						path: 'projects/billing',
					},
				],
			});

			await expect(service.listMissingProjects(ENVIRONMENT_ID)).resolves.toEqual({
				environmentId: ENVIRONMENT_ID,
				git: { commitSha, branchName: 'dev' },
				data: [
					{ id: 'p-billing', name: 'Billing', icon: { type: 'emoji', value: '💰' } },
					{ id: 'p-support', name: 'Support' },
				],
			});
		});

		it('lists no projects when the branch has no package yet', async () => {
			gitService.listBranchTree.mockResolvedValue({ commitSha: null, lsTreeOutput: '' });

			await expect(service.listMissingProjects(ENVIRONMENT_ID)).resolves.toEqual({
				environmentId: ENVIRONMENT_ID,
				git: null,
				data: [],
			});
		});

		it('lists no projects when the package folder holds no package', async () => {
			gitService.listBranchTree.mockResolvedValue({ commitSha: 'a'.repeat(40), lsTreeOutput: '' });
			gitService.readTreeAtCommit.mockResolvedValue(new Map([['.gitkeep', Buffer.from('')]]));
			derives(null);

			await expect(service.listMissingProjects(ENVIRONMENT_ID)).resolves.toEqual({
				environmentId: ENVIRONMENT_ID,
				git: null,
				data: [],
			});
		});
	});

	describe('readBranchFilesAtCommit', () => {
		const commitSha = 'c'.repeat(40);
		const workflowPath = 'n8n/projects/orders-p1/workflows/order-w1/workflow.json';

		beforeEach(async () => {
			const input = applyInput();
			resolver.resolveForProject.mockResolvedValue(input);
			await markCloned(input, 'dev');
		});

		it('makes the commit available, then reads the files that the commit holds', async () => {
			gitService.findPathsAtCommit.mockResolvedValue(new Set([workflowPath]));
			gitService.readFilesAtCommit.mockResolvedValue(new Map([[workflowPath, '{"id":"w1"}']]));

			const files = await service.readBranchFilesAtCommit('p1', 'apply', commitSha, [
				workflowPath,
				'n8n/manifest.json',
			]);

			expect(files).toEqual(new Map([[workflowPath, '{"id":"w1"}']]));
			expect(gitService.ensureCommit).toHaveBeenCalledExactlyOnceWith({
				paths: workingDirectory.paths(ENVIRONMENT_ID),
				branchName: 'dev',
				environmentId: ENVIRONMENT_ID,
				remoteUrl: REMOTE_URL,
				credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
				commitSha,
			});
			expect(gitService.readFilesAtCommit).toHaveBeenCalledWith(
				expect.objectContaining({ commitSha, branchName: 'dev', filePaths: [workflowPath] }),
			);
			expect(gitService.ensureCommit.mock.invocationCallOrder[0]).toBeLessThan(
				gitService.findPathsAtCommit.mock.invocationCallOrder[0],
			);
		});

		it('does not read when the commit is not available', async () => {
			const missing = new BadRequestError(
				'The branch no longer has the commit of the preview. Load the preview again.',
			);
			gitService.ensureCommit.mockRejectedValueOnce(missing);

			await expect(
				service.readBranchFilesAtCommit('p1', 'apply', commitSha, [workflowPath]),
			).rejects.toBe(missing);

			expect(gitService.findPathsAtCommit).not.toHaveBeenCalled();
			expect(gitService.readFilesAtCommit).not.toHaveBeenCalled();
		});

		it('fetches from the environment that the on-demand clone read again', async () => {
			const newRemoteUrl = 'git@github.com:o/new.git';
			gitService.hasCheckout.mockResolvedValue(false);
			resolver.resolveForProject
				.mockResolvedValueOnce(applyInput())
				.mockResolvedValueOnce(
					applyInput({ remote: { schemaVersion: 1, remoteUrl: newRemoteUrl } }),
				);

			await service.readBranchFilesAtCommit('p1', 'apply', commitSha, [workflowPath]);

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ remoteUrl: newRemoteUrl }),
			);
			expect(gitService.ensureCommit).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ remoteUrl: newRemoteUrl, commitSha }),
			);
		});
	});

	describe('instance Apply preview reads', () => {
		const commitSha = 'c'.repeat(40);

		beforeEach(() => {
			resolver.resolveForEnvironment.mockResolvedValue(applyInput());
			gitService.hasCheckout.mockResolvedValue(false);
		});

		it('clones on demand before reading the package when this main has no checkout', async () => {
			gitService.listBranchTree.mockResolvedValue({ commitSha, lsTreeOutput: '' });
			gitService.readTreeAtCommit.mockResolvedValue(
				new Map([['manifest.json', Buffer.from('{}')]]),
			);

			await service.readInstanceApplyPackage(ENVIRONMENT_ID);

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'dev', environmentId: ENVIRONMENT_ID }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				gitService.listBranchTree.mock.invocationCallOrder[0],
			);
		});

		it('clones on demand before reading files at a commit when this main has no checkout', async () => {
			gitService.findPathsAtCommit.mockResolvedValue(new Set());

			await service.readInstanceApplyFilesAtCommit(ENVIRONMENT_ID, commitSha, [
				'n8n/manifest.json',
			]);

			expect(gitService.clone).toHaveBeenCalledOnce();
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				gitService.ensureCommit.mock.invocationCallOrder[0],
			);
		});
	});

	describe('readReviewCommits', () => {
		it('reads review files without the commit fetch of the change details', async () => {
			const commitSha = 'c'.repeat(40);
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			await markCloned(promoteInput(), 'staging');
			gitService.fetchReviewCommits.mockResolvedValue({ baselineCommitSha: commitSha });
			gitService.findPathsAtCommit.mockResolvedValue(new Set(['n8n/manifest.json']));
			gitService.readFilesAtCommit.mockResolvedValue(new Map([['n8n/manifest.json', '{}']]));

			const { baseline, head } = await service.readReviewCommits(ENVIRONMENT_ID, {
				headRef: 'refs/heads/promotion',
				headCommitSha: commitSha,
				baseline: { targetBranchName: 'staging' },
			});
			await baseline.readFiles(['n8n/manifest.json']);
			await head.readFiles(['n8n/manifest.json']);

			expect(gitService.readFilesAtCommit).toHaveBeenCalledTimes(2);
			expect(gitService.ensureCommit).not.toHaveBeenCalled();
		});
	});

	describe('apply', () => {
		const actor = mock<User>({ id: 'actor', role: { slug: 'global:owner' } });

		const importResult = () =>
			({
				package: { sourceN8nVersion: '1.0.0', sourceId: 'src' },
				projects: [
					{ status: 'created', localId: 'p1' },
					{ status: 'updated', localId: 'p2' },
				],
				folders: [
					{ status: 'created' },
					{ status: 'skipped' },
					{ status: 'created' },
					{ status: 'updated', moved: true },
					{ status: 'updated', moved: true, renamed: true },
					{ status: 'updated', renamed: true },
				],
				workflows: [
					{ status: 'created', publishing: { state: 'published' } },
					{ status: 'created', publishing: { state: 'blocked', blockedReason: 'stub-credential' } },
					{ status: 'updated', moved: true, publishing: { state: 'unchanged' } },
				],
				removedWorkflows: [
					{ deletion: 'archived' },
					{ deletion: 'deleted' },
					{ deletion: 'deleted' },
				],
				removedFolders: [{}, {}],
				bindings: { workflows: {}, credentials: {} },
				credentials: { matched: ['c1'], stubbed: ['c2', 'c3'], updated: ['c4'] },
				dataTables: { matched: 1, created: 2, updated: 3 },
				variables: { matched: ['v1'], created: ['v2'], updated: ['v3'], stubbed: [], missing: [] },
				tags: { matched: [], created: ['t1'], renamed: ['t2'], reconciled: [], skipped: [] },
			}) as unknown as Awaited<ReturnType<N8nPackagesService['applyPackagePlan']>>;

		const plan = mock<PackageImportPlan>();
		const packageInventory = inventoryOf({
			projects: [mock<InventoryProject>({ id: 'p1' }), mock<InventoryProject>({ id: 'p2' })],
		});
		const checked = (applyCheck: PromotionApplyCheck) => ({
			...applyCheck,
			movedWorkflows: [],
			movedFolders: [],
		});
		const noMoves = { workflows: [], folders: [] };
		let check: MockInstance<ApplyPreviewService['check']>;

		beforeEach(async () => {
			// The check of the plan is covered on its own. Here it only passes the moves through.
			check = vi
				.spyOn(applyPreviewService, 'check')
				.mockImplementation(async (_plan, _inventory, _selection, moves) => ({
					...checked({
						missingProjects: [],
						missingBindings: [],
						accessRequirements: [],
						conflicts: [],
						warnings: [],
						missingDependencies: [],
					}),
					movedWorkflows: moves.workflows,
					movedFolders: moves.folders,
				}));
			const input = applyInput();
			resolver.resolveForEnvironment.mockResolvedValue(input);
			await markCloned(input, 'dev');
			gitService.listBranchTree.mockResolvedValue({ commitSha: 'remotesha', lsTreeOutput: '' });
			gitService.readTreeAtCommit.mockResolvedValue(
				new Map([['manifest.json', Buffer.from('{}')]]),
			);
			derives({ inventory: packageInventory, manifest: emptyManifest });
			n8nPackagesService.planPackage.mockResolvedValue(plan);
			n8nPackagesService.applyPackagePlan.mockResolvedValue(importResult());
			projectRepository.findTeamProjectIds.mockResolvedValue(['p1', 'p2']);
			projectRepository.findTypesByIds.mockResolvedValue([
				{ id: 'p1', type: 'team' },
				{ id: 'p2', type: 'team' },
			]);
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
			folderService.getFoldersByIds.mockResolvedValue([]);
		});

		describe('moves between projects', () => {
			const alpha = { id: 'p1', name: 'Alpha', path: 'projects/alpha' };
			const beta = { id: 'p2', name: 'Beta', path: 'projects/beta' };
			const invoices = (projectId: string) =>
				mock<InventoryWorkflow>({ id: 'wa1', name: 'Invoices', projectId });
			const inventoryWith = (
				workflows: InventoryWorkflow[],
				folders: Array<{ projectId: string; folder: { id: string; name: string } }> = [],
				projects = [alpha, beta],
			) => ({
				projects,
				workflows,
				folders: folders.map((entry) => ({
					path: 'projects/any/folders/payments/folder.json',
					...entry,
					folder: { ...entry.folder, parentFolderId: null, resourceType: 'workflow' as const },
				})),
			});
			const movedConflict = async () => {
				const result = await service.apply(ENVIRONMENT_ID, actor);
				assert(result.status === 'blocked');
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
				return result.check.conflicts.filter(({ code }) => code === 'moved');
			};

			it('blocks a workflow that the branch holds in another project, and names both projects', async () => {
				derivesInventory(inventoryWith([invoices('p2')]));
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([['wa1', mock<Project>({ id: 'p1', name: 'Alpha', type: 'team' })]]),
				);

				expect(await movedConflict()).toEqual([
					{
						kind: 'workflow',
						code: 'moved',
						id: 'wa1',
						name: 'Invoices',
						project: { id: 'p2', name: 'Beta' },
						projectExists: true,
						instanceProject: { id: 'p1', name: 'Alpha' },
					},
				]);
			});

			it('blocks a folder that the branch holds in another project', async () => {
				derivesInventory(
					inventoryWith([], [{ projectId: 'p2', folder: { id: 'f1', name: 'Payments' } }]),
				);
				folderService.getFoldersByIds.mockResolvedValue([
					{ id: 'f1', homeProject: { id: 'p1', name: 'Alpha', type: 'team' } },
				] as never);

				expect(await movedConflict()).toEqual([
					expect.objectContaining({
						kind: 'folder',
						id: 'f1',
						project: { id: 'p2', name: 'Beta' },
						instanceProject: { id: 'p1', name: 'Alpha' },
					}),
				]);
			});

			it('imports when workflows and folders stay in their own project', async () => {
				derivesInventory(
					inventoryWith(
						[invoices('p1')],
						[{ projectId: 'p1', folder: { id: 'f1', name: 'Payments' } }],
					),
				);
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([['wa1', mock<Project>({ id: 'p1' })]]),
				);
				folderService.getFoldersByIds.mockResolvedValue([
					{ id: 'f1', homeProject: { id: 'p1' } },
				] as never);

				expect(await service.apply(ENVIRONMENT_ID, actor)).toMatchObject({ status: 'applied' });
			});
		});

		it('imports n8n with the fixed policy and counts the result by status', async () => {
			const result = await service.apply(ENVIRONMENT_ID, actor, undefined, 'editor_ui');

			expect(n8nPackagesService.planPackage).toHaveBeenCalledWith(
				{
					user: actor,
					publicApi: 'editor_ui',
					projectConflictPolicy: 'overwrite',
					conflictPolicy: 'new-version',
					idPolicy: 'source',
					publishingPolicy: 'preserve-target-state',
					missingNodeTypeMode: 'fail',
					credentialMatchingMode: 'id-only',
					credentialMissingMode: 'must-preexist',
					credentialConflictPolicy: 'overwrite',
					folderConflictPolicy: 'overwrite',
					overwriteDeletionPolicy: 'hard-delete',
					dataTableMatchingMode: 'by-id',
					dataTableMissingMode: 'create',
					dataTableSchemaConflictPolicy: 'overwrite-non-destructive',
					variableMissingMode: 'must-preexist',
					variableConflictPolicy: 'keep-existing',
					tagMissingMode: 'create',
					tagConflictPolicy: 'rename',
					layoutConflictPolicy: 'follow-package',
					credentialPersonalRoute: 'exclude',
					excludedProjectIds: new Set(),
					projectWriteScope: 'project:update',
					ctx: {},
				},
				expect.any(GitCommitPackageReader),
				'enforce',
			);
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledWith(plan);
			expect(gitService.listBranchTree).toHaveBeenCalledWith(
				expect.objectContaining({
					remoteUrl: REMOTE_URL,
					branchName: 'dev',
					environmentId: ENVIRONMENT_ID,
					credentials: { authType: 'ssh-key', privateKey: 'PRIV' },
				}),
			);
			expect(result).toEqual({
				environmentId: ENVIRONMENT_ID,
				counts: {
					projects: { created: 1, updated: 1, skipped: 0, deleted: 0 },
					folders: { created: 2, updated: 3, skipped: 1, moved: 2, renamed: 2, removed: 2 },
					workflows: {
						created: 2,
						updated: 1,
						skipped: 0,
						moved: 1,
						archived: 1,
						deleted: 2,
						publishing: { published: 1, unpublished: 0, unchanged: 1, blocked: 1, failed: 0 },
					},
					credentials: { matched: 1, stubbed: 2, updated: 1 },
					dataTables: { matched: 1, created: 2, updated: 3 },
					variables: { matched: 1, created: 1, updated: 1, stubbed: 0, missing: 0 },
					tags: { matched: 0, created: 1, renamed: 1, reconciled: 0, skipped: 0 },
				},
				git: { commitSha: 'remotesha', branchName: 'dev' },
				status: 'applied',
				warnings: [],
				missingDependencies: [],
			});
			expect(eventService.emit).toHaveBeenCalledWith('promotion-applied', {
				user: actor,
				environmentId: ENVIRONMENT_ID,
				scope: 'instance',
				outcome: 'applied',
				durationMs: expect.any(Number),
				workflowsChanged: 6,
				workflowsFailedToPublish: 0,
				foldersChanged: 7,
				projectsChanged: 2,
				confirmedMissingDependencyCount: 0,
			});
		});

		const consumers = [
			{ project: { id: 'p1', name: 'Orders' }, workflows: [{ id: 'w1', name: 'Process order' }] },
		];
		const unresolved: PromotionApplyCheck = {
			missingProjects: [],
			missingBindings: [
				{
					kind: 'variable',
					name: 'API_URL',
					variableType: 'string',
					scope: { kind: 'global' },
					sourceValue: '',
					consumers,
				},
			],
			accessRequirements: [
				{
					kind: 'credential',
					code: 'access-required',
					sourceId: 'c1',
					name: 'Header',
					credentialType: 'httpHeaderAuth',
					consumers,
				},
			],
			conflicts: [
				{
					kind: 'variable',
					code: 'missing-definition',
					name: 'REGION',
					referenceFiles: ['workflow.json'],
					consumers,
				},
			],
			warnings: [
				{
					kind: 'variable',
					code: 'variable-shadowed',
					name: 'API_URL',
					scope: { kind: 'global' },
					consumers,
				},
			],
			missingDependencies: [],
		};
		/** A check that holds one missing dependency, which no other list repeats. */
		const withDependency = (
			blocking: boolean,
			kind: 'credential' | 'workflow' = 'credential',
		): PromotionApplyCheck => ({
			missingProjects: [],
			missingBindings: [],
			accessRequirements: [],
			conflicts: [],
			warnings: [],
			missingDependencies: [
				{
					kind,
					id: 'c1',
					name: 'Header',
					...(kind === 'credential' ? { credentialType: 'httpHeaderAuth' } : {}),
					group: 'outside-access',
					reason: 'not-on-instance',
					accessible: false,
					blocking,
					consumers,
				},
			],
		});
		const unconfirmedPlan = expect.not.objectContaining({
			allowUnresolvedCredentialIds: expect.anything(),
		});
		const request = {
			expectedSource: { environmentId: ENVIRONMENT_ID, branchName: 'dev', commitSha: 'remotesha' },
		};

		it.each(['apply', 'continueApply'] as const)(
			'%s stops before the import when the lock is lost',
			async (method) => {
				loseLock();

				const attempt =
					method === 'apply'
						? service.apply(ENVIRONMENT_ID, actor, request)
						: service.continueApply(ENVIRONMENT_ID, actor, request);

				await expect(attempt).rejects.toThrow(PromotionLockLostError);

				expect(n8nPackagesService.planPackage).toHaveBeenCalled();
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
				expect(projectService.deleteProject).not.toHaveBeenCalled();
			},
		);

		it('imports when only projects are missing', async () => {
			check.mockResolvedValueOnce(
				checked({
					missingProjects: [{ id: 'p1', name: 'Orders' }],
					missingBindings: [],
					accessRequirements: [],
					conflicts: [],
					warnings: [],
					missingDependencies: [],
				}),
			);
			expect(await service.apply(ENVIRONMENT_ID, actor)).toMatchObject({ status: 'applied' });
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledWith(plan);
		});

		it.each(['missingBindings', 'accessRequirements', 'conflicts'] as const)(
			'blocks on %s before import or reconciliation',
			async (group) => {
				const applyCheck = {
					missingProjects: [],
					missingBindings: [],
					accessRequirements: [],
					conflicts: [],
					warnings: [],
					missingDependencies: [],
					[group]: unresolved[group],
				};
				check.mockResolvedValueOnce(checked(applyCheck));
				expect(await service.apply(ENVIRONMENT_ID, actor)).toEqual({
					status: 'blocked',
					environmentId: ENVIRONMENT_ID,
					git: { commitSha: 'remotesha', branchName: 'dev' },
					check: applyCheck,
				});
				expect(check).toHaveBeenCalledWith(plan, packageInventory, undefined, noMoves);
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
				expect(eventService.emit).toHaveBeenCalledWith(
					'promotion-applied',
					expect.objectContaining({ outcome: 'blocked' }),
				);
				expect(projectService.deleteProject).not.toHaveBeenCalled();
			},
		);

		it('returns fresh groups on Continue and imports only after they clear', async () => {
			check.mockResolvedValueOnce(checked(unresolved));
			expect(await service.apply(ENVIRONMENT_ID, actor)).toMatchObject({
				status: 'blocked',
				check: unresolved,
			});
			const fresh = { ...unresolved, missingBindings: [] };
			check.mockResolvedValueOnce(checked(fresh));
			expect(await service.continueApply(ENVIRONMENT_ID, actor, request)).toMatchObject({
				status: 'blocked',
				check: fresh,
			});
			expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
			check.mockResolvedValueOnce(
				checked({
					missingProjects: [],
					missingBindings: [],
					accessRequirements: [],
					conflicts: [],
					warnings: unresolved.warnings,
					missingDependencies: [],
				}),
			);
			expect(await service.continueApply(ENVIRONMENT_ID, actor, request)).toMatchObject({
				status: 'applied',
				warnings: unresolved.warnings,
			});
			expect(check).toHaveBeenCalledTimes(3);
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledOnce();
		});

		it('imports with warnings on initial Apply', async () => {
			check.mockResolvedValueOnce(
				checked({
					missingProjects: [],
					missingBindings: [],
					accessRequirements: [],
					conflicts: [],
					warnings: unresolved.warnings,
					missingDependencies: [],
				}),
			);
			expect(await service.apply(ENVIRONMENT_ID, actor)).toMatchObject({
				status: 'applied',
				warnings: unresolved.warnings,
			});
		});

		it('blocks on a missing dependency that stops the Apply, also on a confirmed Continue', async () => {
			const applyCheck = withDependency(true);
			check.mockResolvedValue(checked(applyCheck));
			const blocked = {
				status: 'blocked',
				environmentId: ENVIRONMENT_ID,
				git: { commitSha: 'remotesha', branchName: 'dev' },
				check: applyCheck,
			};

			expect(await service.apply(ENVIRONMENT_ID, actor)).toEqual(blocked);
			expect(
				await service.continueApply(ENVIRONMENT_ID, actor, {
					...request,
					confirmDestructiveChanges: true,
					confirmMissingDependencies: true,
				}),
			).toEqual(blocked);
			expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
		});

		it('returns a missing dependency that does not stop the Apply until Continue confirms it', async () => {
			const applyCheck = withDependency(false);
			check.mockResolvedValue(checked(applyCheck));
			const blocked = {
				status: 'blocked',
				environmentId: ENVIRONMENT_ID,
				git: { commitSha: 'remotesha', branchName: 'dev' },
				check: applyCheck,
			};

			expect(await service.apply(ENVIRONMENT_ID, actor)).toEqual(blocked);
			expect(await service.continueApply(ENVIRONMENT_ID, actor, request)).toEqual(blocked);
			// The confirmation of the destructive changes does not confirm the list.
			expect(
				await service.continueApply(ENVIRONMENT_ID, actor, {
					...request,
					confirmDestructiveChanges: true,
				}),
			).toEqual(blocked);
			expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
			expect(n8nPackagesService.planPackage).toHaveBeenCalledTimes(3);
			for (const [planRequest] of n8nPackagesService.planPackage.mock.calls) {
				expect(planRequest).toEqual(unconfirmedPlan);
			}
		});

		it('plans again without the confirmed credentials, and returns the confirmed list', async () => {
			const applyCheck = withDependency(false);
			check.mockResolvedValue(checked(applyCheck));
			const confirmedPlan = mock<PackageImportPlan>({ issues: [] });
			n8nPackagesService.planPackage
				.mockResolvedValueOnce(plan)
				.mockResolvedValueOnce(confirmedPlan);

			const result = await service.continueApply(ENVIRONMENT_ID, actor, {
				...request,
				confirmMissingDependencies: true,
			});

			expect(result).toMatchObject({
				status: 'applied',
				missingDependencies: applyCheck.missingDependencies,
			});
			// The check reads the plan that stops on every unresolved credential.
			expect(check).toHaveBeenCalledExactlyOnceWith(plan, packageInventory, undefined, noMoves);
			expect(n8nPackagesService.planPackage).toHaveBeenNthCalledWith(
				1,
				unconfirmedPlan,
				expect.any(GitCommitPackageReader),
				'enforce',
			);
			expect(n8nPackagesService.planPackage).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					allowUnresolvedCredentialIds: ['c1'],
					dataTableSchemaConflictPolicy: 'overwrite-non-destructive',
				}),
				expect.any(GitCommitPackageReader),
				'enforce',
			);
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledExactlyOnceWith(confirmedPlan);
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-applied',
				expect.objectContaining({ outcome: 'applied', confirmedMissingDependencyCount: 1 }),
			);
		});

		it('writes the checked plan when the confirmed list holds no credential', async () => {
			check.mockResolvedValue(checked(withDependency(false, 'workflow')));

			const result = await service.continueApply(ENVIRONMENT_ID, actor, {
				...request,
				confirmMissingDependencies: true,
			});

			expect(result).toMatchObject({ status: 'applied' });
			expect(n8nPackagesService.planPackage).toHaveBeenCalledOnce();
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledExactlyOnceWith(plan);
		});

		it('writes nothing when the second plan has an issue, because the instance changed after the check', async () => {
			check.mockResolvedValue(checked(withDependency(false)));
			n8nPackagesService.planPackage.mockResolvedValueOnce(plan).mockResolvedValueOnce(
				mock<PackageImportPlan>({
					issues: [
						{ type: 'credential-unresolved', kind: 'not_found', sourceId: 'c1', usedBy: [] },
					],
				}),
			);

			const result = await service.continueApply(ENVIRONMENT_ID, actor, {
				...request,
				confirmMissingDependencies: true,
			});

			expect(result).toEqual({
				status: 'preview-changed',
				environmentId: ENVIRONMENT_ID,
				git: { commitSha: 'remotesha', branchName: 'dev' },
			});
			expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
			expect(projectService.deleteProject).not.toHaveBeenCalled();
		});

		it.each([{ commitSha: 'older' }, { branchName: 'older' }, { environmentId: 'older' }])(
			'stops Continue before the check when source differs: %j',
			async (change) => {
				expect(
					await service.continueApply(ENVIRONMENT_ID, actor, {
						expectedSource: { ...request.expectedSource, ...change },
					}),
				).toEqual({
					status: 'source-changed',
					environmentId: ENVIRONMENT_ID,
					git: { branchName: 'dev', commitSha: 'remotesha' },
				});
				expect(gitService.listBranchTree).toHaveBeenCalledOnce();
				expect(gitService.readTreeAtCommit).not.toHaveBeenCalled();
				expect(check).not.toHaveBeenCalled();
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
				expect(eventService.emit).toHaveBeenCalledWith(
					'promotion-applied',
					expect.objectContaining({ outcome: 'source_changed' }),
				);
				expect(projectRepository.findTeamProjectIds).not.toHaveBeenCalled();
			},
		);

		it('passes the operation context to the import plan and the project deletion', async () => {
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};
			projectRepository.findTeamProjectIds.mockResolvedValue(['p1', 'p2', 'p3']);
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([
				{ id: 'p3', name: 'Gamma' },
			] as never);

			const result = await service.continueApply(
				ENVIRONMENT_ID,
				actor,
				{ ...request, confirmDestructiveChanges: true },
				false,
				ctx,
			);

			expect(result).toMatchObject({ status: 'applied' });
			expect(n8nPackagesService.planPackage.mock.calls[0][0].ctx).toBe(ctx);
			expect(projectService.deleteProject).toHaveBeenCalledExactlyOnceWith(
				actor,
				'p3',
				{ publicApi: false },
				ctx,
			);
		});

		it('stops before deleting a project when the own Apply environments cannot be read', async () => {
			projectRepository.findTeamProjectIds.mockResolvedValue(['p1', 'p2', 'p3']);
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([
				{ id: 'p3', name: 'Gamma' },
			] as never);
			resolver.findProjectIdsWithOwnEnvironment
				.mockResolvedValueOnce(new Set())
				.mockRejectedValueOnce(new Error('Settings read failed'));

			await expect(
				service.continueApply(ENVIRONMENT_ID, actor, {
					...request,
					confirmDestructiveChanges: true,
				}),
			).rejects.toThrow('Settings read failed');
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledOnce();
			expect(projectService.deleteProject).not.toHaveBeenCalled();
		});

		it('keeps importer errors and does not reconcile projects after failure', async () => {
			n8nPackagesService.applyPackagePlan.mockRejectedValueOnce(
				new BadRequestError('Import blocked'),
			);
			await expect(service.continueApply(ENVIRONMENT_ID, actor, request)).rejects.toThrow(
				'Import blocked',
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-applied',
				expect.objectContaining({ outcome: 'failed', failureKind: 'user' }),
			);
			expect(projectService.deleteProject).not.toHaveBeenCalled();
		});

		it('explains that the branch holds no package to import', async () => {
			gitService.readTreeAtCommit.mockResolvedValueOnce(new Map());
			await expect(service.apply(ENVIRONMENT_ID, actor)).rejects.toThrow(
				'no exported package to import',
			);
			expect(n8nPackagesService.planPackage).not.toHaveBeenCalled();
		});

		it('clones on demand before fetching when this main has no checkout', async () => {
			gitService.hasCheckout.mockResolvedValueOnce(false);

			await service.apply(ENVIRONMENT_ID, actor);

			expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ branchName: 'dev', beforeSwap: expect.any(Function) }),
			);
			expect(gitService.clone.mock.invocationCallOrder[0]).toBeLessThan(
				gitService.listBranchTree.mock.invocationCallOrder[0],
			);
			expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalled();
		});

		describe('apply project selection', () => {
			const branchWorkflow = mock<InventoryWorkflow>({ id: 'w1', name: 'Orders', projectId: 'p1' });
			const foreignWorkflow = mock<InventoryWorkflow>({
				id: 'foreign',
				name: 'Foreign',
				projectId: 'p2',
			});
			// Owned by p1 on the instance, but the package now holds it under p2: a move.
			const movedWorkflow = mock<InventoryWorkflow>({
				id: 'moved',
				name: 'Moved',
				projectId: 'p2',
			});
			const project = mock<Project>({ id: 'p1', name: 'Alpha', type: 'team' });
			const foreignProject = mock<Project>({ id: 'p2', name: 'Ops', type: 'team' });
			const alpha = { id: 'p1', name: 'Alpha' };
			const ops = { id: 'p2', name: 'Ops' };
			const inventory = inventoryOf({
				projects: [
					{ ...alpha, path: 'projects/alpha' },
					{ ...ops, path: 'projects/ops' },
				],
				workflows: [branchWorkflow, foreignWorkflow, movedWorkflow],
			});
			const payments = (projectId: string) => ({
				path: 'projects/any/folders/payments/folder.json',
				projectId,
				folder: {
					id: 'f1',
					name: 'Payments',
					parentFolderId: null,
					resourceType: 'workflow' as const,
				},
			});

			beforeEach(async () => {
				const input = applyInput({ scope: 'projects' });
				resolver.resolveForProject.mockResolvedValue(input);
				await markCloned(input, 'dev');
				derives({ inventory, manifest: emptyManifest });
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([
						['deleted', project],
						['foreign', foreignProject],
						['moved', project],
					]),
				);
				n8nPackagesService.planPackageSelection.mockResolvedValue(plan);
			});

			it('selects the credentials that the branch holds under the project', async () => {
				derivesInventory({
					...inventory,
					credentials: [
						{
							path: 'projects/alpha/credentials/c1/credential.json',
							projectId: 'p1',
							credential: { id: 'c1', name: 'Stripe', type: 'stripeApi' },
						},
					],
				});

				await service.applyProjectSelection('p1', actor, { credentialIds: ['c1'] }, 'other');

				expect(credentialSelection.findUnreadableOwnedIds).toHaveBeenCalledWith(actor, 'p1', [
					'c1',
				]);
				expect(n8nPackagesService.planPackageSelection).toHaveBeenCalledWith(
					expect.anything(),
					expect.any(GitCommitPackageReader),
					expect.objectContaining({ selectedCredentialIds: ['c1'] }),
					'enforce',
				);
			});

			it('does not look up unreadable credentials when no credential is selected', async () => {
				await service.applyProjectSelection('p1', actor, { workflowIds: [] }, 'other');

				expect(credentialSelection.findUnreadableOwnedIds).not.toHaveBeenCalled();
			});

			it('rejects a selected credential that the user cannot read', async () => {
				derivesInventory({
					...inventory,
					credentials: [
						{
							path: 'projects/alpha/credentials/c1/credential.json',
							projectId: 'p1',
							credential: { id: 'c1', name: 'Stripe', type: 'stripeApi' },
						},
					],
				});
				credentialSelection.findUnreadableOwnedIds.mockResolvedValue(new Set(['c1']));

				await expect(
					service.applyProjectSelection('p1', actor, { credentialIds: ['c1'] }, 'other'),
				).rejects.toThrow('You cannot read one of the selected credentials');
				expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
			});

			it('leaves a credential that the user cannot read out of the Apply preview', async () => {
				const credential = (id: string, name: string) => ({
					path: `projects/alpha/credentials/${id}/credential.json`,
					projectId: 'p1',
					credential: { id, name, type: 'stripeApi' },
				});
				derivesInventory({
					...inventory,
					credentials: [credential('c1', 'Stripe'), credential('c2', 'Payroll')],
				});
				credentialSelection.findUnreadableOwnedIds.mockResolvedValue(new Set(['c2']));
				sharedWorkflowRepository.findOwnedWorkflowIdsByProjects.mockResolvedValue([]);
				// The preview lists only the credentials of this selection, so the test stops at the plan.
				n8nPackagesService.planPackageSelection.mockRejectedValue(new Error('planned'));

				await expect(
					applyPreviewService.build({
						user: actor,
						projectId: 'p1',
						files: {
							commitSha: 'a'.repeat(40),
							files: new Map([['manifest.json', Buffer.from(JSON.stringify(emptyManifest))]]),
						},
						instance: { manifest: emptyManifest, files: [], contents: new Map() },
					}),
				).rejects.toThrow('planned');
				expect(n8nPackagesService.planPackageSelection).toHaveBeenCalledWith(
					expect.anything(),
					expect.any(GitCommitPackageReader),
					expect.objectContaining({ selectedCredentialIds: ['c1'] }),
					'check',
				);
			});

			it('rejects a credential that the branch does not hold under the project', async () => {
				derivesInventory({
					...inventory,
					credentials: [
						{
							path: 'projects/ops/credentials/c2/credential.json',
							projectId: 'p2',
							credential: { id: 'c2', name: 'Other', type: 'stripeApi' },
						},
					],
				});

				await expect(
					service.applyProjectSelection('p1', actor, { credentialIds: ['c2'] }, 'other'),
				).rejects.toThrow('The following credentials are not selectable in this project: c2');
				expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
			});

			it.each([
				{ workflowIds: ['w1'], selectedWorkflowIds: ['w1'], deletedWorkflowIds: [] },
				{ workflowIds: ['deleted'], selectedWorkflowIds: [], deletedWorkflowIds: ['deleted'] },
			])('classifies $workflowIds for import or deletion', async (selection) => {
				await service.applyProjectSelection(
					'p1',
					actor,
					{ workflowIds: selection.workflowIds },
					'other',
				);

				expect(derivedPackageReader.readCommit).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ commitSha: 'remotesha' }),
				);
				expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).toHaveBeenCalledWith(
					selection.workflowIds,
				);
				const planned = {
					selectedProjectId: 'p1',
					selectedWorkflowIds: selection.selectedWorkflowIds,
					deletedWorkflowIds: selection.deletedWorkflowIds,
					selectedFolderIds: [],
					selectedCredentialIds: [],
				};
				expect(n8nPackagesService.planPackageSelection).toHaveBeenCalledWith(
					{
						user: actor,
						publicApi: 'other',
						projectConflictPolicy: 'overwrite',
						overwriteDeletionPolicy: 'hard-delete',
						dataTableSchemaConflictPolicy: 'overwrite-non-destructive',
						tagConflictPolicy: 'rename',
						credentialConflictPolicy: 'overwrite',
						publishingPolicy: 'preserve-target-state',
						layoutConflictPolicy: 'follow-package',
						credentialPersonalRoute: 'exclude',
						projectWriteScope: 'promotions:apply',
						ctx: {},
					},
					expect.any(GitCommitPackageReader),
					planned,
					'enforce',
				);
				expect(check).toHaveBeenCalledWith(plan, inventory, planned, noMoves);
			});

			it('passes the operation context to the selection import plan', async () => {
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				await service.applyProjectSelection('p1', actor, { workflowIds: ['w1'] }, false, ctx);

				expect(n8nPackagesService.planPackageSelection.mock.calls[0][0].ctx).toBe(ctx);
			});

			it.each(['applyProjectSelection', 'continueApplyProjectSelection'] as const)(
				'%s reports a changed preview without importing',
				async (method) => {
					n8nPackagesService.exportPackageToWriter.mockResolvedValue(
						mock({ manifest: emptyManifest }),
					);
					const build = vi
						.spyOn(applyPreviewService, 'build')
						.mockResolvedValue(
							mock<Awaited<ReturnType<ApplyPreviewService['build']>>>({ revision: 'current' }),
						);

					expect(
						await service[method]('p1', actor, {
							workflowIds: ['w1'],
							expectedSource: request.expectedSource,
							expectedPreviewRevision: 'reviewed',
						}),
					).toMatchObject({ status: 'preview-changed' });
					expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('promotion-applied', {
						user: actor,
						environmentId: ENVIRONMENT_ID,
						scope: 'project',
						projectId: 'p1',
						outcome: 'preview_changed',
						durationMs: expect.any(Number),
					});
					expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
					expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
					build.mockRestore();
				},
			);

			it.each([
				{ invalidIds: ['unknown'], label: 'unknown IDs' },
				{ invalidIds: ['foreign'], label: 'foreign project IDs' },
				{ invalidIds: ['unknown', 'foreign'], label: 'all invalid IDs together' },
			])('rejects $label before the check or import', async ({ invalidIds }) => {
				await expect(
					service.applyProjectSelection('p1', actor, {
						workflowIds: ['w1', 'deleted', ...invalidIds],
					}),
				).rejects.toMatchObject({
					httpStatusCode: 400,
					message: `The following workflows are not in this project's branch or instance: ${invalidIds.join(', ')}`,
				});
				expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
			});

			it('blocks a workflow that moved into the project, and names both projects', async () => {
				// The branch holds `moved-in` under p1, while this instance still has it in p2.
				derivesInventory({
					...inventory,
					workflows: [
						...inventory.workflows,
						mock<InventoryWorkflow>({ id: 'moved-in', name: 'Moved in', projectId: 'p1' }),
					],
				});
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
					new Map([['moved-in', foreignProject]]),
				);

				expect(
					await service.applyProjectSelection('p1', actor, { workflowIds: ['moved-in'] }),
				).toMatchObject({
					status: 'blocked',
					check: {
						conflicts: [
							expect.objectContaining({
								kind: 'workflow',
								code: 'moved',
								id: 'moved-in',
								project: alpha,
								instanceProject: ops,
							}),
						],
					},
				});
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
			});

			it('blocks every selection while a folder of this project on the branch is elsewhere here', async () => {
				derivesInventory({ ...inventory, folders: [payments('p1')] });
				folderService.getFoldersByIds.mockResolvedValue([
					{ id: 'f1', homeProject: { id: 'p2', name: 'Ops', type: 'team' } },
				] as never);

				expect(
					await service.applyProjectSelection('p1', actor, { workflowIds: ['w1'] }),
				).toMatchObject({
					status: 'blocked',
					check: {
						conflicts: [
							expect.objectContaining({
								kind: 'folder',
								code: 'moved',
								id: 'f1',
								project: alpha,
								instanceProject: ops,
							}),
						],
					},
				});
				expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
			});

			it('applies while a folder of this project moved to another project on the branch', async () => {
				// The import of this project never reads a folder the branch holds elsewhere.
				derivesInventory({ ...inventory, folders: [payments('p2')] });
				folderService.getFoldersByIds.mockResolvedValue([
					{ id: 'f1', homeProject: { id: 'p1', name: 'Alpha', type: 'team' } },
				] as never);

				await service.applyProjectSelection('p1', actor, { workflowIds: ['w1'] });

				expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalled();
			});

			// Duplicate ids are rejected by ApplySelectionDto before the service runs.
			// See promotion-operations.dto.test.ts.

			it('continues a selection without the confirmed credentials, and plans the selection again', async () => {
				const applyCheck = withDependency(false);
				check.mockResolvedValue(checked(applyCheck));
				const selection = { workflowIds: ['w1'], ...request };

				const unconfirmed = await service.continueApplyProjectSelection('p1', actor, selection);
				const confirmed = await service.continueApplyProjectSelection('p1', actor, {
					...selection,
					confirmMissingDependencies: true,
				});

				expect(unconfirmed).toMatchObject({ status: 'blocked', check: applyCheck });
				expect(confirmed).toMatchObject({
					status: 'applied',
					missingDependencies: applyCheck.missingDependencies,
				});
				expect(n8nPackagesService.planPackageSelection).toHaveBeenCalledTimes(3);
				expect(n8nPackagesService.planPackageSelection).toHaveBeenLastCalledWith(
					expect.objectContaining({ allowUnresolvedCredentialIds: ['c1'] }),
					expect.any(GitCommitPackageReader),
					expect.objectContaining({ selectedProjectId: 'p1', selectedWorkflowIds: ['w1'] }),
					'enforce',
				);
				expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledOnce();
			});

			describe.each(['applyProjectSelection', 'continueApplyProjectSelection'] as const)(
				'%s',
				(method) => {
					it('stops before the import when the lock is lost', async () => {
						loseLock();

						await expect(
							service[method]('p1', actor, { workflowIds: ['w1'], ...request }),
						).rejects.toThrow(PromotionLockLostError);

						expect(n8nPackagesService.planPackageSelection).toHaveBeenCalled();
						expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
					});

					it.each([{ commitSha: 'older' }, { branchName: 'older' }, { environmentId: 'older' }])(
						'stops before classification when source differs: %j',
						async (change) => {
							expect(
								await service[method]('p1', actor, {
									workflowIds: ['w1'],
									expectedSource: { ...request.expectedSource, ...change },
								}),
							).toEqual({
								status: 'source-changed',
								environmentId: ENVIRONMENT_ID,
								git: { branchName: 'dev', commitSha: 'remotesha' },
							});
							expect(gitService.listBranchTree).toHaveBeenCalledOnce();
							expect(derivedPackageReader.readCommit).not.toHaveBeenCalled();
							expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
						},
					);

					it.each(['missingBindings', 'accessRequirements', 'conflicts'] as const)(
						'blocks on scoped %s before import',
						async (group) => {
							const applyCheck = {
								missingProjects: [],
								missingBindings: [],
								accessRequirements: [],
								conflicts: [],
								warnings: [],
								missingDependencies: [],
								[group]: unresolved[group],
							};
							check.mockResolvedValueOnce(checked(applyCheck));
							expect(
								await service[method]('p1', actor, {
									workflowIds: ['w1', 'deleted'],
									...request,
								}),
							).toEqual({
								status: 'blocked',
								environmentId: ENVIRONMENT_ID,
								git: { branchName: 'dev', commitSha: 'remotesha' },
								check: applyCheck,
							});
							expect(check).toHaveBeenCalledWith(
								plan,
								inventory,
								{
									selectedProjectId: 'p1',
									selectedWorkflowIds: ['w1'],
									deletedWorkflowIds: ['deleted'],
									selectedFolderIds: [],
									selectedCredentialIds: [],
								},
								noMoves,
							);
							expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
							expect(projectRepository.findTeamProjectIds).not.toHaveBeenCalled();
							expect(projectService.deleteProject).not.toHaveBeenCalled();
						},
					);

					it('blocks the selection on a missing dependency that stops the Apply', async () => {
						const applyCheck = withDependency(true);
						check.mockResolvedValueOnce(checked(applyCheck));

						expect(await service[method]('p1', actor, { workflowIds: ['w1'], ...request })).toEqual(
							{
								status: 'blocked',
								environmentId: ENVIRONMENT_ID,
								git: { branchName: 'dev', commitSha: 'remotesha' },
								check: applyCheck,
							},
						);
						expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
					});

					it('returns a missing dependency that does not stop the Apply, and writes nothing', async () => {
						const applyCheck = withDependency(false);
						check.mockResolvedValueOnce(checked(applyCheck));

						expect(await service[method]('p1', actor, { workflowIds: ['w1'], ...request })).toEqual(
							{
								status: 'blocked',
								environmentId: ENVIRONMENT_ID,
								git: { branchName: 'dev', commitSha: 'remotesha' },
								check: applyCheck,
							},
						);
						expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
					});

					it('imports the selection and returns counts without project reconciliation', async () => {
						check.mockResolvedValueOnce(
							checked({
								missingProjects: [],
								missingBindings: [],
								accessRequirements: [],
								conflicts: [],
								warnings: unresolved.warnings,
								missingDependencies: [],
							}),
						);
						const result = await service[method]('p1', actor, {
							workflowIds: ['w1', 'deleted'],
							...request,
						});

						expect(resolver.resolveForProject).toHaveBeenCalledWith('p1', 'apply');
						expect(n8nPackagesService.planPackageSelection).toHaveBeenCalledExactlyOnceWith(
							expect.objectContaining({ publishingPolicy: 'preserve-target-state' }),
							expect.any(GitCommitPackageReader),
							{
								selectedProjectId: 'p1',
								selectedWorkflowIds: ['w1'],
								deletedWorkflowIds: ['deleted'],
								selectedFolderIds: [],
								selectedCredentialIds: [],
							},
							'enforce',
						);
						expect(n8nPackagesService.applyPackagePlan).toHaveBeenCalledExactlyOnceWith(plan);
						expect(n8nPackagesService.planPackage).not.toHaveBeenCalled();
						expect(projectRepository.findTeamProjectIds).not.toHaveBeenCalled();
						expect(projectService.deleteProject).not.toHaveBeenCalled();
						expect(result).toMatchObject({
							status: 'applied',
							environmentId: ENVIRONMENT_ID,
							git: { branchName: 'dev', commitSha: 'remotesha' },
							counts: {
								projects: { created: 1, updated: 1, skipped: 0, deleted: 0 },
								workflows: { created: 2, updated: 1, skipped: 0, archived: 1, deleted: 2 },
							},
							warnings: unresolved.warnings,
						});
					});
				},
			);
		});
	});

	describe('environment lock', () => {
		const source = { environmentId: ENVIRONMENT_ID, branchName: 'dev', commitSha: 'a'.repeat(40) };

		type EntryPoint = {
			name: string;
			route: 'environment' | 'project';
			input: (over?: Partial<PromotionOperationInput>) => PromotionOperationInput;
			event: string;
			call: () => Promise<unknown>;
		};

		const entryPoints: EntryPoint[] = [
			{
				name: 'clone',
				route: 'environment',
				input: promoteInput,
				event: 'promotion-environment-connected',
				call: async () => await service.clone(ENVIRONMENT_ID, actor),
			},
			{
				name: 'promote',
				route: 'environment',
				input: promoteInput,
				event: 'promotion-promoted',
				call: async () => await service.promote(ENVIRONMENT_ID, actor, {}),
			},
			{
				name: 'promoteProjectSelection',
				route: 'project',
				input: promoteInput,
				event: 'promotion-promoted',
				call: async () =>
					await service.promoteProjectSelection('p1', actor, {
						workflowIds: ['w1'],
					}),
			},
			{
				name: 'apply',
				route: 'environment',
				input: applyInput,
				event: 'promotion-applied',
				call: async () => await service.apply(ENVIRONMENT_ID, actor),
			},
			{
				name: 'continueApply',
				route: 'environment',
				input: applyInput,
				event: 'promotion-applied',
				call: async () =>
					await service.continueApply(ENVIRONMENT_ID, actor, {
						expectedSource: source,
						confirmDestructiveChanges: true,
					}),
			},
			{
				name: 'applyProjectSelection',
				route: 'project',
				input: applyInput,
				event: 'promotion-applied',
				call: async () => await service.applyProjectSelection('p1', actor, { workflowIds: ['w1'] }),
			},
			{
				name: 'continueApplyProjectSelection',
				route: 'project',
				input: applyInput,
				event: 'promotion-applied',
				call: async () =>
					await service.continueApplyProjectSelection('p1', actor, {
						workflowIds: ['w1'],
						expectedSource: source,
						confirmDestructiveChanges: true,
					}),
			},
		];

		const resolveMock = (route: EntryPoint['route']) =>
			(route === 'environment'
				? resolver.resolveForEnvironment
				: resolver.resolveForProject) as unknown as MockInstance<
				() => Promise<PromotionOperationInput>
			>;

		const expectNothingRan = () => {
			expect(gitService.clone).not.toHaveBeenCalled();
			expect(gitService.hasCheckout).not.toHaveBeenCalled();
			expect(gitService.listBranchTree).not.toHaveBeenCalled();
			expect(gitService.prepareCheckoutForPromotion).not.toHaveBeenCalled();
			expect(gitService.commitAndPush).not.toHaveBeenCalled();
			expect(gitService.readTreeAtCommit).not.toHaveBeenCalled();
			expect(n8nPackagesService.exportPackageToDirectory).not.toHaveBeenCalled();
			expect(n8nPackagesService.planPackage).not.toHaveBeenCalled();
			expect(n8nPackagesService.planPackageSelection).not.toHaveBeenCalled();
			expect(n8nPackagesService.applyPackagePlan).not.toHaveBeenCalled();
		};

		it.each(entryPoints)(
			'$name takes the lock for its environment and reads the environment again inside it',
			async (entry) => {
				const resolve = resolveMock(entry.route);
				resolve
					.mockResolvedValueOnce(entry.input())
					.mockRejectedValueOnce(new NotFoundError('Promotion environment not found'));
				const run = vi.spyOn(environmentLock, 'run');

				await expect(entry.call()).rejects.toThrow(NotFoundError);

				expect(run).toHaveBeenCalledExactlyOnceWith(ENVIRONMENT_ID, expect.any(Function));
				expect(resolve).toHaveBeenCalledTimes(2);
				const [firstResolve, secondResolve] = resolve.mock.invocationCallOrder;
				expect(firstResolve).toBeLessThan(run.mock.invocationCallOrder[0]);
				expect(secondResolve).toBeGreaterThan(run.mock.invocationCallOrder[0]);
				expectNothingRan();
			},
		);

		it.each(entryPoints)(
			'$name fails with 423 and runs nothing while another operation holds the lock',
			async (entry) => {
				resolveMock(entry.route).mockResolvedValue(entry.input());
				const release = await holdLock();

				try {
					await expect(entry.call()).rejects.toThrow(LockedError);
				} finally {
					await release();
				}

				expect(resolveMock(entry.route)).toHaveBeenCalledOnce();
				expectNothingRan();
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
					entry.event,
					expect.objectContaining({
						environmentId: ENVIRONMENT_ID,
						outcome: 'failed',
						failureKind: 'busy',
					}),
				);
			},
		);

		it.each(entryPoints.filter(({ route }) => route === 'project'))(
			"$name fails with 409 when the project's environment changed before the lock",
			async (entry) => {
				resolveMock(entry.route)
					.mockResolvedValueOnce(entry.input())
					.mockResolvedValueOnce(entry.input({ environmentId: 'other-environment' }));

				const attempt = entry.call();

				await expect(attempt).rejects.toThrow(ConflictError);
				await expect(attempt).rejects.toThrow(
					'The promotion environment of this project changed. Reload and try again.',
				);
				expectNothingRan();
			},
		);

		it('connects with the environment read inside the lock', async () => {
			const newRemoteUrl = 'git@github.com:o/new.git';
			resolver.resolveForEnvironment
				.mockResolvedValueOnce(promoteInput())
				.mockResolvedValueOnce(
					promoteInput({ remote: { schemaVersion: 1, remoteUrl: newRemoteUrl } }),
				);

			await service.clone(ENVIRONMENT_ID, actor);

			expect(gitService.clone).toHaveBeenCalledWith(
				expect.objectContaining({ remoteUrl: newRemoteUrl }),
			);
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toMatchObject({
				remoteUrl: newRemoteUrl,
			});
		});

		it('stops a connect before the folder swap when the lock is lost', async () => {
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			const swap = vi.fn();
			gitService.clone.mockImplementation(async ({ beforeSwap }) => {
				beforeSwap?.();
				swap();
			});
			loseLock();

			await expect(service.clone(ENVIRONMENT_ID, actor)).rejects.toThrow(PromotionLockLostError);

			expect(swap).not.toHaveBeenCalled();
			await expect(workingDirectory.readDescriptor(ENVIRONMENT_ID)).resolves.toBeNull();
			expect(eventService.emit).toHaveBeenCalledWith(
				'promotion-environment-connected',
				expect.objectContaining({ outcome: 'failed', failureKind: 'unexpected' }),
			);
		});

		it('reads branch files, review commits, and the Apply package without the lock', async () => {
			const run = vi.spyOn(environmentLock, 'run');
			const commitSha = 'c'.repeat(40);
			resolver.resolveForProject.mockImplementation(async (_projectId, direction) =>
				direction === 'apply' ? applyInput() : promoteInput(),
			);
			resolver.resolveForEnvironment.mockResolvedValue(promoteInput());
			await markCloned(promoteInput(), 'staging');
			gitService.fetchReviewCommits.mockResolvedValue({ baselineCommitSha: commitSha });
			gitService.readFilesAtCommit.mockResolvedValue(new Map());
			gitService.readTreeAtCommit.mockResolvedValue(new Map());

			await service.readBranchPackage('p1', 'promote');
			await service.readBranchFilesAtCommit('p1', 'promote', commitSha, ['n8n/manifest.json']);
			await service.readReviewCommits(ENVIRONMENT_ID, {
				headRef: 'refs/heads/promotion',
				headCommitSha: commitSha,
				baseline: { targetBranchName: 'staging' },
			});
			await markCloned(applyInput(), 'dev');
			await service.readApplyPackageAtCommit('p1', commitSha);

			expect(gitService.listBranchTree).toHaveBeenCalled();
			expect(gitService.fetchReviewCommits).toHaveBeenCalled();
			expect(gitService.readTreeAtCommit).toHaveBeenCalled();
			expect(run).not.toHaveBeenCalled();
		});

		describe('read paths without a ready checkout', () => {
			const commitSha = 'c'.repeat(40);

			type ReadPath = {
				name: string;
				route: 'environment' | 'project';
				input: (over?: Partial<PromotionOperationInput>) => PromotionOperationInput;
				read: () => Promise<unknown>;
				gitRead: () => MockInstance;
			};

			const readPaths: ReadPath[] = [
				{
					name: 'readBranchPackage',
					route: 'project',
					input: applyInput,
					read: async () => await service.readBranchPackage('p1', 'apply'),
					gitRead: () => gitService.listBranchTree as unknown as MockInstance,
				},
				{
					name: 'readBranchFilesAtCommit',
					route: 'project',
					input: applyInput,
					read: async () =>
						await service.readBranchFilesAtCommit('p1', 'apply', commitSha, ['n8n/manifest.json']),
					gitRead: () => gitService.findPathsAtCommit as unknown as MockInstance,
				},
				{
					name: 'readApplyPackageAtCommit',
					route: 'project',
					input: applyInput,
					read: async () => await service.readApplyPackageAtCommit('p1', commitSha),
					gitRead: () => gitService.readTreeAtCommit as unknown as MockInstance,
				},
				{
					name: 'readReviewCommits',
					route: 'environment',
					input: promoteInput,
					read: async () =>
						await service.readReviewCommits(ENVIRONMENT_ID, {
							headRef: 'refs/heads/promotion',
							headCommitSha: commitSha,
							baseline: { targetBranchName: 'staging' },
						}),
					gitRead: () => gitService.fetchReviewCommits as unknown as MockInstance,
				},
			];

			beforeEach(() => {
				gitService.hasCheckout.mockResolvedValue(false);
				gitService.readFilesAtCommit.mockResolvedValue(new Map());
				gitService.readTreeAtCommit.mockResolvedValue(new Map());
				gitService.fetchReviewCommits.mockResolvedValue({ baselineCommitSha: commitSha });
			});

			it.each(readPaths)(
				'$name takes the lock only to clone, then reads the environment read inside it',
				async (entry) => {
					const newRemoteUrl = 'git@github.com:o/new.git';
					resolveMock(entry.route)
						.mockResolvedValueOnce(entry.input())
						.mockResolvedValueOnce(
							entry.input({ remote: { schemaVersion: 1, remoteUrl: newRemoteUrl } }),
						);
					const run = vi.spyOn(environmentLock, 'run');
					const lockHeldDuringRead: boolean[] = [];
					entry.gitRead().mockImplementationOnce(async () => {
						lockHeldDuringRead.push(
							!(await environmentLock.run(ENVIRONMENT_ID, async () => true).catch(() => false)),
						);
						return entry.name === 'readReviewCommits'
							? { baselineCommitSha: commitSha }
							: entry.name === 'readBranchPackage'
								? { commitSha: null, lsTreeOutput: '' }
								: new Set();
					});

					await entry.read();

					// One run for the clone, one for the probe inside the read.
					expect(run).toHaveBeenCalledTimes(2);
					expect(gitService.clone).toHaveBeenCalledExactlyOnceWith(
						expect.objectContaining({ remoteUrl: newRemoteUrl, beforeSwap: expect.any(Function) }),
					);
					expect(lockHeldDuringRead).toEqual([false]);
					expect(entry.gitRead()).toHaveBeenCalledWith(
						expect.objectContaining({ environmentId: ENVIRONMENT_ID }),
					);
					if (entry.name !== 'readBranchFilesAtCommit') {
						expect(entry.gitRead()).toHaveBeenCalledWith(
							expect.objectContaining({ remoteUrl: newRemoteUrl }),
						);
					}
				},
			);

			it.each(readPaths)(
				'$name does not clone when a clone finished before it took the lock',
				async (entry) => {
					resolveMock(entry.route).mockResolvedValue(entry.input());
					await markCloned(entry.input(), entry.route === 'project' ? 'dev' : 'staging');
					// Not ready before the lock, ready inside it.
					gitService.hasCheckout.mockResolvedValueOnce(false).mockResolvedValue(true);
					const run = vi.spyOn(environmentLock, 'run');

					await entry.read();

					expect(run).toHaveBeenCalledOnce();
					expect(gitService.clone).not.toHaveBeenCalled();
					expect(entry.gitRead()).toHaveBeenCalled();
				},
			);

			it.each(readPaths)(
				'$name fails with 423 and does not read while another operation holds the lock',
				async (entry) => {
					resolveMock(entry.route).mockResolvedValue(entry.input());
					const release = await holdLock();

					try {
						await expect(entry.read()).rejects.toThrow(LockedError);
					} finally {
						await release();
					}

					expect(gitService.clone).not.toHaveBeenCalled();
					expect(entry.gitRead()).not.toHaveBeenCalled();
				},
			);
		});
	});
});
