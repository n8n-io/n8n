import {
	isValidSourceWorkflowId,
	type PullWorkFolderRequestDto,
	type SourceControlledFile,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { type User } from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { writeFileSync } from 'fs';
import { jsonParse } from 'n8n-workflow';
import pLimit from 'p-limit';
import * as path from 'path';
import type { PushResult } from 'simple-git';

import { BadRequestError, ForbiddenError, UnexpectedError, UserError } from '@n8n/errors';
import { IWorkflowToImport } from '@/interfaces';
import type { PublicApiCaller } from '@/public-api/public-api-client';

import {
	SOURCE_CONTROL_DEFAULT_BRANCH_COLOR,
	SOURCE_CONTROL_README,
	SOURCE_CONTROL_WORKFLOW_EXPORT_FOLDER,
} from './constants';
import { SourceControlContextFactory } from './source-control-context.factory';
import { SourceControlExportService } from './source-control-export.service.ee';
import { SourceControlGitService } from './source-control-git.service.ee';
import {
	getTagsPath,
	getTrackingInformationFromPostPushResult,
	getTrackingInformationFromPullResult,
	gitAuthor,
	normalizeAndValidateSourceControlledFilePath,
	sourceControlFoldersExistCheck,
} from './source-control-helper.ee';
import { SourceControlImportService } from './source-control-import.service.ee';
import { SourceControlPreferencesService } from './source-control-preferences.service.ee';
import {
	filterByType,
	getDeletedResources,
	getNonDeletedResources,
} from './source-control-resource-helper';
import { SourceControlRemoteAheadError } from './source-control-remote-ahead.error';
import { SourceControlScopedService } from './source-control-scoped.service';
import { SourceControlStatusService } from './source-control-status.service.ee';
import type { ExportableTagEntity } from './types/exportable-tags';
import type { ImportResult } from './types/import-result';
import type { SourceControlGetStatus } from './types/source-control-get-status';
import type { SourceControlPreferences } from './types/source-control-preferences';

export type PushWorkfolderOptions = {
	commitMessage?: string;
	/** Pushes with `git push -f` and skips the file conflict check. */
	force?: boolean;
	/** Skips the file conflict check only. The git push stays a normal push. */
	acceptConflicts?: boolean;
	fileNames: Array<Pick<SourceControlledFile, 'id' | 'type'>>;
};

@Service()
export class SourceControlService {
	/** Path to SSH private key in filesystem. */
	private sshKeyName: string;

	private sshFolder: string;

	private gitFolder: string;

	/** Flag to prevent concurrent configuration reloads */
	private isReloading = false;

	/**
	 * Serializes all operations over the shared git work folder. The work folder is a single
	 * local directory, so a concurrent reset (any push/pull/status call runs `git reset --hard`)
	 * could otherwise discard files exported but not yet staged during an in-flight push.
	 */
	private readonly workfolderMutex = pLimit(1);

	constructor(
		private readonly logger: Logger,
		private gitService: SourceControlGitService,
		private sourceControlPreferencesService: SourceControlPreferencesService,
		private sourceControlExportService: SourceControlExportService,
		private sourceControlImportService: SourceControlImportService,
		private sourceControlContextFactory: SourceControlContextFactory,
		private sourceControlScopedService: SourceControlScopedService,
		private readonly eventService: EventService,
		private readonly sourceControlStatusService: SourceControlStatusService,
	) {
		const { gitFolder, sshFolder, sshKeyName } = sourceControlPreferencesService;
		this.gitFolder = gitFolder;
		this.sshFolder = sshFolder;
		this.sshKeyName = sshKeyName;
	}

	async start(): Promise<void> {
		await this.refreshServiceState();
	}

	/**
	 * Detects SSH host key verification errors.
	 * Note: simple-git doesn't provide structured error codes for SSH failures,
	 * so we must match against standardized SSH error message strings.
	 * These messages are stable across OpenSSH implementations.
	 *
	 * @see https://github.com/openssh/openssh-portable/blob/master/sshconnect.c
	 * - "Host key verification failed" - returned when host key check fails
	 * - "REMOTE HOST IDENTIFICATION HAS CHANGED" - from warn_changed_key()
	 * - "Offending key" - shown alongside changed host warnings
	 */
	private isHostKeyVerificationError(error: Error): boolean {
		const message = error.message.toLowerCase();
		return (
			message.includes('host key verification failed') ||
			message.includes('host identification has changed') ||
			message.includes('offending key')
		);
	}

	private async refreshServiceState(): Promise<void> {
		this.gitService.resetService();
		sourceControlFoldersExistCheck([this.gitFolder, this.sshFolder]);
		await this.sourceControlPreferencesService.loadFromDbAndApplySourceControlPreferences();
		if (this.sourceControlPreferencesService.isSourceControlLicensedAndEnabled()) {
			await this.initGitService();
		}
	}

	/**
	 * Ensures all main instances stay in sync with source control config changes made elsewhere in a multi-main setup.
	 */
	@OnPubSubEvent('reload-source-control-config', { instanceType: 'main' })
	async reloadConfiguration(): Promise<void> {
		if (this.isReloading) {
			this.logger.warn('Source control configuration reload already in progress');
			return;
		}

		this.isReloading = true;
		try {
			this.logger.debug('Source control configuration changed, reloading from database');

			const wasConnected = this.sourceControlPreferencesService.isSourceControlConnected();
			await this.refreshServiceState();
			const isNowConnected = this.sourceControlPreferencesService.isSourceControlConnected();

			if (wasConnected && !isNowConnected) {
				await this.sourceControlExportService.deleteRepositoryFolder();
				this.logger.info('Cleaned up git repository folder after source control disconnect');
			}
		} finally {
			this.isReloading = false;
		}
	}

	private async initGitService(): Promise<void> {
		await this.gitService.initService({
			sourceControlPreferences: this.sourceControlPreferencesService.getPreferences(),
			gitFolder: this.gitFolder,
			sshKeyName: this.sshKeyName,
			sshFolder: this.sshFolder,
		});
	}

	async sanityCheck(): Promise<void> {
		try {
			const foldersExisted = sourceControlFoldersExistCheck(
				[this.gitFolder, this.sshFolder],
				false,
			);

			if (!foldersExisted) {
				throw new UserError('No folders exist');
			}

			if (!this.gitService.git) {
				await this.initGitService();
			}

			const branches = await this.gitService.getCurrentBranch();
			if (
				branches.current === '' ||
				branches.current !==
					this.sourceControlPreferencesService.sourceControlPreferences.branchName
			) {
				throw new UserError('Branch is not set up correctly');
			}
		} catch (error) {
			throw new BadRequestError(
				'Source control is not properly set up, please disconnect and reconnect.',
			);
		}
	}

	async disconnect(options: { keepKeyPair?: boolean } = {}) {
		try {
			const preferences = this.sourceControlPreferencesService.getPreferences();

			await this.sourceControlPreferencesService.setPreferences({
				connected: false,
				branchName: '',
				repositoryUrl: '',
				branchReadOnly: false,
				branchColor: SOURCE_CONTROL_DEFAULT_BRANCH_COLOR,
				connectionType: preferences.connectionType,
			});
			await this.sourceControlPreferencesService.clearLastSyncedCommit();
			await this.sourceControlExportService.deleteRepositoryFolder();

			if (preferences.connectionType === 'https') {
				await this.sourceControlPreferencesService.deleteHttpsCredentials();
			} else if (!options.keepKeyPair) {
				await this.sourceControlPreferencesService.deleteKeyPair();
			}

			// Clear known_hosts to allow fresh host key verification on reconnect
			await this.sourceControlPreferencesService.resetKnownHosts();

			this.gitService.resetService();

			return this.sourceControlPreferencesService.sourceControlPreferences;
		} catch (error) {
			throw new UnexpectedError('Failed to disconnect from source control', { cause: error });
		}
	}

	async initializeRepository(preferences: SourceControlPreferences, user: User) {
		if (!this.gitService.git) {
			await this.initGitService();
		}
		this.logger.debug('Initializing repository...');
		await this.gitService.initRepository(preferences, user);
		let getBranchesResult;
		try {
			getBranchesResult = await this.getBranches();
		} catch (error) {
			if ((error as Error).message.includes('Warning: Permanently added')) {
				this.logger.debug('Added repository host to the list of known hosts. Retrying...');
				getBranchesResult = await this.getBranches();
			} else if (this.isHostKeyVerificationError(error as Error)) {
				throw new UserError(
					"SSH host key verification failed. The remote server's key may have changed. " +
						'If this is expected (e.g., server migration), disconnect and reconnect from Source Control settings to reset the known hosts.',
				);
			} else {
				throw error;
			}
		}
		if (getBranchesResult.branches.includes(preferences.branchName)) {
			await this.gitService.setBranch(preferences.branchName);
		} else {
			if (getBranchesResult.branches?.length === 0) {
				try {
					writeFileSync(path.join(this.gitFolder, '/README.md'), SOURCE_CONTROL_README);

					await this.gitService.stage(new Set<string>(['README.md']));
					await this.gitService.commit('Initial commit');
					await this.gitService.push({
						branch: preferences.branchName,
						force: true,
					});
					getBranchesResult = await this.getBranches();
					await this.gitService.setBranch(preferences.branchName);
				} catch (fileError) {
					this.logger.error(`Failed to create initial commit: ${(fileError as Error).message}`);
				}
			}
		}
		// A first connect moves the instance to Environments v1, also while the promotions flag is off.
		const wasConnected = this.sourceControlPreferencesService.isSourceControlConnected();
		await this.sourceControlPreferencesService.setPreferences({
			branchName: getBranchesResult.currentBranch,
			connected: true,
			...(wasConnected ? {} : { environmentsVersion: 'v1' }),
		});
		return getBranchesResult;
	}

	async getBranches(): Promise<{ branches: string[]; currentBranch: string }> {
		// fetch first to get include remote changes
		if (!this.gitService.git) {
			await this.initGitService();
		}
		await this.gitService.fetch();
		return await this.gitService.getBranches();
	}

	async setBranch(branch: string): Promise<{ branches: string[]; currentBranch: string }> {
		if (!this.gitService.git) {
			await this.initGitService();
		}
		// Check out the branch before persisting it, so a failed switch (for example a
		// remote branch that no longer exists) never leaves the stored preferences
		// pointing at a branch this instance is not on.
		const result = await this.gitService.setBranch(branch);
		await this.sourceControlPreferencesService.setPreferences({
			branchName: branch,
			connected: branch?.length > 0,
		});
		// The stored commit belongs to the previous branch.
		await this.sourceControlPreferencesService.clearLastSyncedCommit();
		return result;
	}

	// will reset the branch to the remote branch and pull
	// this will discard all local changes
	async resetWorkfolder(): Promise<ImportResult | undefined> {
		return await this.workfolderMutex(async () => await this.resetWorkfolderWithoutLock());
	}

	private async resetWorkfolderWithoutLock(): Promise<ImportResult | undefined> {
		if (!this.gitService.git) {
			await this.initGitService();
		}
		try {
			await this.gitService.resetBranch();
			await this.gitService.pull();
		} catch (error) {
			this.logger.error(`Failed to reset workfolder: ${(error as Error).message}`);
			throw new UserError(
				'Unable to fetch updates from git - your folder might be out of sync. Try reconnecting from the Source Control settings page.',
			);
		}
		return;
	}

	async pushWorkfolder(
		user: User,
		options: PushWorkfolderOptions,
		publicApi: PublicApiCaller = false,
	): Promise<{
		statusCode: number;
		pushResult: PushResult | undefined;
		statusResult: SourceControlledFile[];
	}> {
		return await this.workfolderMutex(
			async () => await this.pushWorkfolderWithoutLock(user, options, publicApi),
		);
	}

	/**
	 * Resolves which resources a push may act on. The status service is the single source of
	 * truth for what the user may push: it scopes resources to the user's projects and derives
	 * each resource's file path and status on the server. The client only selects resources by
	 * (id, type); file path and status are always taken from the matching authorized entry, so
	 * an authorized (id, type) cannot be pointed at another resource's file.
	 */
	private async resolveAuthorizedFilesToPush(
		user: User,
		requestedFiles: Array<Pick<SourceControlledFile, 'id' | 'type'>>,
		publicApi: PublicApiCaller,
	): Promise<SourceControlledFile[]> {
		const allowedResources = await this.sourceControlStatusService.getStatus(user, {
			direction: 'push',
			verbose: false,
			preferLocalVersion: true,
			publicApi,
		});

		// No explicit selection: push everything the user is allowed to.
		let filesToPush = allowedResources;

		if (requestedFiles.length) {
			const allowedKeys = new Set(
				allowedResources.map((allowed) => `${allowed.type}:${allowed.id}`),
			);
			const requestedKeys = new Set<string>();
			for (const requested of requestedFiles) {
				const key = `${requested.type}:${requested.id}`;
				if (!allowedKeys.has(key)) {
					throw new ForbiddenError('You are not allowed to push these changes');
				}
				requestedKeys.add(key);
			}
			// Keep every authorized record for the requested resources. Filtering rather than
			// mapping each request to a single record means a server-reported conflict for a
			// (type, id) is never dropped by de-duplication, so the conflict check in the caller
			// still sees it.
			filesToPush = allowedResources.filter((allowed) =>
				requestedKeys.has(`${allowed.type}:${allowed.id}`),
			);
		}

		// Defense in depth: every path we act on must stay inside the git work folder.
		// Server-derived paths already are, but this guards against a regression producing
		// a path outside it.
		return filesToPush.map((file) => ({
			...file,
			file: normalizeAndValidateSourceControlledFilePath(this.gitFolder, file.file),
		}));
	}

	private async pushWorkfolderWithoutLock(
		user: User,
		options: PushWorkfolderOptions,
		publicApi: PublicApiCaller = false,
	): Promise<{
		statusCode: number;
		pushResult: PushResult | undefined;
		statusResult: SourceControlledFile[];
	}> {
		await this.sanityCheck();

		if (this.sourceControlPreferencesService.isBranchReadOnly()) {
			throw new BadRequestError('Cannot push onto read-only branch.');
		}

		const context = await this.sourceControlContextFactory.createContext(user);

		const filesToPush = await this.resolveAuthorizedFilesToPush(user, options.fileNames, publicApi);

		if (!options.force) {
			// Runs after the status: it fast-forwards the work folder, which would hide a remote commit
			// that arrived before it. A commit that arrives later makes the push a non-fast-forward,
			// which git rejects. The check still runs before the export and commit, so a stale push
			// leaves no commit.
			if (await this.isRemoteAheadOfDatabase()) {
				throw new SourceControlRemoteAheadError();
			}
		}

		let statusResult: SourceControlledFile[] = filesToPush;

		if (!options.force && !options.acceptConflicts) {
			const possibleConflicts = filesToPush?.filter((file) => file.conflict);
			if (possibleConflicts?.length > 0) {
				return {
					statusCode: 409,
					pushResult: undefined,
					statusResult: filesToPush,
				};
			}
		}

		try {
			const filesToBePushed = new Set<string>();
			const filesToBeDeleted = new Set<string>();

			/*
			Exclude tags, variables and folders JSON file from being deleted as
			we keep track of them in a single file unlike workflows and credentials
		*/
			filesToPush
				.filter((f) => ['workflow', 'credential', 'project', 'datatable'].includes(f.type))
				.forEach((e) => {
					if (e.status !== 'deleted') {
						filesToBePushed.add(e.file);
					} else {
						filesToBeDeleted.add(e.file);
					}
				});

			await this.sourceControlExportService.rmFilesFromExportFolder(filesToBeDeleted);

			const workflowsToBeExported = getNonDeletedResources(filesToPush, 'workflow');
			await this.sourceControlExportService.exportWorkflowsToWorkFolder(workflowsToBeExported);

			const credentialsToBeExported = getNonDeletedResources(filesToPush, 'credential');
			const credentialExportResult =
				await this.sourceControlExportService.exportCredentialsToWorkFolder(
					credentialsToBeExported,
				);
			if (credentialExportResult.missingIds && credentialExportResult.missingIds.length > 0) {
				credentialExportResult.missingIds.forEach((id) => {
					filesToBePushed.delete(this.sourceControlExportService.getCredentialsPath(id));
					statusResult = statusResult.filter(
						(e) => e.file !== this.sourceControlExportService.getCredentialsPath(id),
					);
				});
			}

			const projectsToBeExported = getNonDeletedResources(filesToPush, 'project');
			await this.sourceControlExportService.exportTeamProjectsToWorkFolder(projectsToBeExported);

			// The tags file is always re-generated and exported to make sure the workflow-tag mappings are up to date
			filesToBePushed.add(getTagsPath(this.gitFolder));
			await this.sourceControlExportService.exportTagsToWorkFolder(context);

			const folderChanges = filterByType(filesToPush, 'folders')[0];
			if (folderChanges) {
				filesToBePushed.add(folderChanges.file);
				await this.sourceControlExportService.exportFoldersToWorkFolder(context);
			}

			const variablesChanges = filterByType(filesToPush, 'variables')[0];
			if (variablesChanges) {
				filesToBePushed.add(variablesChanges.file);
				await this.sourceControlExportService.exportGlobalVariablesToWorkFolder();
			}

			const dataTableCandidates = filterByType(filesToPush, 'datatable');
			if (dataTableCandidates.length > 0) {
				await this.sourceControlExportService.exportDataTablesToWorkFolder(
					dataTableCandidates,
					context,
				);
			}

			await this.gitService.stage(filesToBePushed, filesToBeDeleted);

			// Set the author within the locked section so a concurrent push can't change the
			// repo-wide git config between staging and this commit. Fall back to defaults when the
			// user has no full profile, matching repo initialization, so the commit can't fail on an
			// empty git identity.
			const author = gitAuthor(user);
			await this.gitService.setGitUserDetails(author.name, author.email);

			await this.gitService.commit(options.commitMessage ?? 'Updated Workfolder');
		} catch (error) {
			this.logger.error('Failed to export or commit changes', { error });
			try {
				await this.gitService.resetBranch({ hard: true, target: 'HEAD' });
			} catch (resetError) {
				this.logger.error('Failed to reset branch after export/commit error', {
					error: resetError,
				});
			}
			throw error;
		}

		const branchName = this.sourceControlPreferencesService.getBranchName();
		let pushResult: PushResult | undefined;
		try {
			pushResult = await this.gitService.push({
				branch: branchName,
				force: options.force ?? false,
			});

			// Only mark files as pushed after successful push
			statusResult.forEach((result) => (result.pushed = true));
		} catch (error) {
			this.logger.error('Failed to push changes', { error });
			try {
				await this.gitService.resetBranch({ hard: true, target: `origin/${branchName}` });
			} catch (resetError) {
				this.logger.error('Failed to reset branch after push error', { error: resetError });
			}
			// A commit that arrived after the check makes git reject the push. Report it like the check.
			if (!options.force && (await this.remoteAheadAfterFailedPush())) {
				throw new SourceControlRemoteAheadError();
			}
			throw error;
		}

		// Outside the try block: a failed save must not reset the branch after a push that worked.
		await this.recordSyncedCommit();

		// #region Tracking Information
		this.eventService.emit('source-control-user-finished-push-ui', {
			...getTrackingInformationFromPostPushResult(user.id, statusResult),
			publicApi,
		});
		// #endregion

		return {
			statusCode: 200,
			pushResult,
			statusResult,
		};
	}

	async pullWorkfolder(
		user: User,
		options: PullWorkFolderRequestDto,
		publicApi: PublicApiCaller = false,
		apiKeyScopes?: string[],
	): Promise<{ statusCode: number; statusResult: SourceControlledFile[] }> {
		return await this.workfolderMutex(
			async () => await this.pullWorkfolderWithoutLock(user, options, publicApi, apiKeyScopes),
		);
	}

	private async pullWorkfolderWithoutLock(
		user: User,
		options: PullWorkFolderRequestDto,
		publicApi: PublicApiCaller,
		apiKeyScopes?: string[],
	): Promise<{ statusCode: number; statusResult: SourceControlledFile[] }> {
		await this.sanityCheck();

		const statusResult = await this.sourceControlStatusService.getStatus(user, {
			direction: 'pull',
			apiKeyScopes,
			verbose: false,
			preferLocalVersion: false,
			publicApi,
		});

		if (options.force !== true) {
			const possibleConflicts = statusResult.filter(
				(file) => file.conflict || file.status === 'modified',
			);

			if (possibleConflicts?.length > 0) {
				await this.gitService.resetBranch();
				return {
					statusCode: 409,
					statusResult,
				};
			}
		}

		// Checked before any import, so a bad id does not leave a partial pull behind.
		const invalidWorkflowIds = statusResult.flatMap((file) =>
			file.type === 'workflow' && file.status === 'created' && !isValidSourceWorkflowId(file.id)
				? [file.id]
				: [],
		);
		if (invalidWorkflowIds.length > 0) {
			throw new UserError(`Invalid workflow ids: ${invalidWorkflowIds.join(', ')}`);
		}

		// IMPORTANT: Make sure the projects and folders get processed first as the workflows depend on them
		const projectsToBeImported = getNonDeletedResources(statusResult, 'project');
		this.logger.debug(
			`[Project Debug] Found ${projectsToBeImported.length} projects to import: ${JSON.stringify(projectsToBeImported.map((p) => ({ id: p.id, name: p.name })))}`,
		);
		await this.sourceControlImportService.importTeamProjectsFromWorkFolder(
			projectsToBeImported,
			user.id,
		);

		const foldersToBeImported = getNonDeletedResources(statusResult, 'folders')[0];
		if (foldersToBeImported) {
			await this.sourceControlImportService.importFoldersFromWorkFolder(user, foldersToBeImported);
		}

		// IMPORTANT: Import credentials before workflows so that workflow publishing
		// validates against the freshly imported credential state (e.g. a credential's
		// resolvable/private status), instead of the stale local state.
		const credentialsToBeImported = getNonDeletedResources(statusResult, 'credential');
		const credentialImportResults =
			await this.sourceControlImportService.importCredentialsFromWorkFolder(
				credentialsToBeImported,
				user.id,
			);

		// Add content-import policy violations to status result
		const statusByCredentialId = new Map(
			statusResult.filter((item) => item.type === 'credential').map((item) => [item.id, item]),
		);

		for (const { id, contentImportPolicy } of credentialImportResults) {
			if (!contentImportPolicy) continue;

			if (contentImportPolicy.violations.length) {
				this.logger.warn(
					`Skipped credential ${id}: ${contentImportPolicy.violations.length} policy violation(s)`,
					{ violations: contentImportPolicy.violations },
				);
			}

			const statusItem = statusByCredentialId.get(id);
			if (statusItem) {
				statusItem.contentImportPolicy = contentImportPolicy;
			}
		}

		const workflowsToBeImported = getNonDeletedResources(statusResult, 'workflow');
		const workflowImportResults =
			await this.sourceControlImportService.importWorkflowFromWorkFolder(
				workflowsToBeImported,
				user.id,
				options.autoPublish,
			);

		// Add publishing errors to status result
		const statusByWorkflowId = new Map(
			statusResult.filter((item) => item.type === 'workflow').map((item) => [item.id, item]),
		);

		for (const result of workflowImportResults) {
			const { id, publishingError, publishingErrorDetails, contentImportPolicy } = result;
			const statusItem = statusByWorkflowId.get(id);

			if (result.contentImportPolicy) {
				this.logger.warn(
					`Skipped workflow ${id}: ${result.contentImportPolicy.violations.length} content-import policy violation(s)`,
					{ violations: result.contentImportPolicy.violations },
				);
			} else {
				// A pull writes the workflow directly, so no save event fires for it.
				this.eventService.emit('workflow-imported', {
					workflowId: id,
					userId: user.id,
					timeSaved: result.timeSaved,
				});
			}

			if (contentImportPolicy && statusItem) {
				statusItem.contentImportPolicy = contentImportPolicy;
			}

			if (!publishingError && !publishingErrorDetails) continue;

			if (statusItem) {
				statusItem.publishingError = publishingError;
				if (publishingErrorDetails) {
					statusItem.publishingErrorDetails = publishingErrorDetails;
				}
			}
		}

		const workflowsToBeDeleted = getDeletedResources(statusResult, 'workflow');
		await this.sourceControlImportService.deleteWorkflowsNotInWorkfolder(
			user,
			workflowsToBeDeleted,
		);

		const credentialsToBeDeleted = getDeletedResources(statusResult, 'credential');
		await this.sourceControlImportService.deleteCredentialsNotInWorkfolder(
			user,
			credentialsToBeDeleted,
		);

		const tagsToBeImported = getNonDeletedResources(statusResult, 'tags')[0];
		if (tagsToBeImported) {
			await this.sourceControlImportService.importTagsFromWorkFolder(tagsToBeImported, user);
		}
		const tagsToBeDeleted = getDeletedResources(statusResult, 'tags');
		await this.sourceControlImportService.deleteTagsNotInWorkfolder(tagsToBeDeleted);

		const variablesToBeImported = getNonDeletedResources(statusResult, 'variables')[0];
		if (variablesToBeImported) {
			await this.sourceControlImportService.importVariablesFromWorkFolder(variablesToBeImported);
		}
		const variablesToBeDeleted = getDeletedResources(statusResult, 'variables');
		await this.sourceControlImportService.deleteVariablesNotInWorkfolder(variablesToBeDeleted);

		const dataTableCandidates = getNonDeletedResources(statusResult, 'datatable');
		if (dataTableCandidates.length > 0) {
			const dataTableImportResult =
				await this.sourceControlImportService.importDataTablesFromWorkFolder(
					dataTableCandidates,
					user.id,
				);

			// Surface reconciliation failures as conflicts on the pull result, not
			// just in the logs
			for (const failure of dataTableImportResult?.reconciliationFailures ?? []) {
				for (const item of statusResult) {
					if (item.type === 'datatable' && item.id === failure.id) {
						item.conflict = true;
					}
				}
			}
		}
		const dataTablesToBeDeleted = getDeletedResources(statusResult, 'datatable');
		await this.sourceControlImportService.deleteDataTablesNotInWorkFolder(dataTablesToBeDeleted);

		const foldersToBeDeleted = getDeletedResources(statusResult, 'folders');
		await this.sourceControlImportService.deleteFoldersNotInWorkfolder(foldersToBeDeleted);

		const projectsToBeDeleted = getDeletedResources(statusResult, 'project');
		await this.sourceControlImportService.deleteTeamProjectsNotInWorkfolder(
			user,
			projectsToBeDeleted,
			credentialsToBeImported,
		);

		// #region Tracking Information
		this.eventService.emit(
			'source-control-user-finished-pull-ui',
			getTrackingInformationFromPullResult(user.id, statusResult),
		);
		// #endregion

		await this.recordSyncedCommit();

		return {
			statusCode: 200,
			statusResult,
		};
	}

	/**
	 * Stores the commit that the database now matches, so that the next push can detect newer
	 * remote commits. A failed save is logged only. The sync itself already succeeded, and the
	 * old value makes the next push stricter, not looser.
	 */
	private async recordSyncedCommit(): Promise<void> {
		try {
			await this.sourceControlPreferencesService.setLastSyncedCommit(
				await this.gitService.getHeadCommit(),
			);
		} catch (error) {
			this.logger.warn('Failed to store the last synced commit', { error });
		}
	}

	private async remoteAheadAfterFailedPush(): Promise<boolean> {
		try {
			return await this.isRemoteAheadOfDatabase();
		} catch {
			// The original push error is the useful one.
			return false;
		}
	}

	/** Fetches, then checks whether the remote branch has commits that the database has not synced. */
	private async isRemoteAheadOfDatabase(): Promise<boolean> {
		await this.gitService.fetch();
		const lastSyncedCommit = await this.sourceControlPreferencesService.getLastSyncedCommit();
		// Without a stored commit (an instance that has not synced since the upgrade), the check
		// falls back to the local HEAD.
		return await this.gitService.isRemoteAhead(
			this.sourceControlPreferencesService.getBranchName(),
			lastSyncedCommit,
		);
	}

	async getStatus(user: User, options: SourceControlGetStatus) {
		return await this.workfolderMutex(async () => {
			await this.sanityCheck();
			const result = await this.sourceControlStatusService.getStatus(user, options);

			// Only the preview pays for this; the pull enforces on its own status call.
			if (options.direction === 'pull') {
				const files = Array.isArray(result) ? result : result.sourceControlledFiles;
				await this.sourceControlImportService.previewContentImportPolicy(files, user.id);
			}

			return result;
		});
	}

	async getRemoteFileEntity({
		user,
		type,
		id,
		commit = 'HEAD',
	}: {
		user: User;
		type: SourceControlledFile['type'];
		id?: string;
		commit?: string;
	}): Promise<IWorkflowToImport & { tags: ExportableTagEntity[] }> {
		await this.sanityCheck();
		const context = await this.sourceControlContextFactory.createContext(user);
		switch (type) {
			case 'workflow': {
				if (typeof id === 'undefined') {
					throw new BadRequestError('Workflow ID is required to fetch workflow content');
				}

				const authorizedWorkflows =
					await this.sourceControlScopedService.getWorkflowsInAdminProjectsFromContext(context, id);
				if (authorizedWorkflows && authorizedWorkflows.length === 0) {
					throw new ForbiddenError(`You are not allowed to access workflow with id ${id}`);
				}
				const content = await this.gitService.getFileContent(
					`${SOURCE_CONTROL_WORKFLOW_EXPORT_FOLDER}/${id}.json`,
					commit,
				);
				return {
					...jsonParse<IWorkflowToImport>(content),
					// Git keeps tags in their own file, not in the workflow file.
					tags: await this.sourceControlImportService.getRemoteWorkflowTags(context, id),
				};
			}
			default:
				throw new BadRequestError(`Unsupported file type: ${type}`);
		}
	}
}
