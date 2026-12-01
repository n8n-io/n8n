import type { SourceControlledFile, WorkflowPublishBlockedDetails } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import type { FindOptionsWhere, TagEntity, User, Variables, WorkflowEntity } from '@n8n/db';
import {
	accountFullName,
	CredentialsRepository,
	Folder,
	FolderRepository,
	PersonRepository,
	Project,
	ProjectRelationRepository,
	ProjectRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	TagRepository,
	UserRepository,
	VariablesRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
	WorkflowTagMapping,
	WorkflowTagMappingRepository,
} from '@n8n/db';
import type { ContentImportContext, PolicyCleared } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { PROJECT_ADMIN_ROLE_SLUG } from '@n8n/permissions';
import { In, type DataSourceOptions, type EntityManager } from '@n8n/typeorm';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sleep } from '@n8n/utils/sleep';
import glob from 'fast-glob';
import isEqual from 'lodash/isEqual';
import { Credentials, ErrorReporter, InstanceSettings } from 'n8n-core';
import type { AutoPublishMode, INode } from 'n8n-workflow';
import {
	shouldAutoPublishWorkflow,
	jsonParse,
	pickVersionedSettings,
	versionedSettingsEqual,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { readFile as fsReadFile } from 'node:fs/promises';
import path from 'path';
import { v4 as uuid } from 'uuid';

import { CredentialsService } from '@/credentials/credentials.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import type { IWorkflowToImport } from '@/interfaces';
import {
	DataTableColumn,
	DataTableColumnRepository,
	DataTableDDLService,
	DataTableSizeValidator,
	DataTable,
	DataTableRepository,
	isValidColumnName,
	isValidDataTableId,
} from '@n8n/backend-module-data-table';

import { RedactionEnforcementService } from '@/modules/redaction/redaction-enforcement.service';
import { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { isUniqueConstraintError } from '@/response-helper';
import { TagService } from '@/services/tag.service';
import { assertNever } from '@/utils';
import { validateWorkflowNodeGroups, sanitizeNodeGroupDescriptions } from '@/workflow-helpers';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import { sortSubWorkflowsFirst } from '@/workflows/sub-workflow-order';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowMutationHooksProxy, WorkflowPublishGuardProxy } from '@n8n/backend-services';

import { WorkflowService } from '@/workflows/workflow.service';

import {
	SOURCE_CONTROL_CREDENTIAL_EXPORT_FOLDER,
	SOURCE_CONTROL_DATATABLES_EXPORT_FOLDER,
	SOURCE_CONTROL_FOLDERS_EXPORT_FILE,
	SOURCE_CONTROL_GIT_FOLDER,
	SOURCE_CONTROL_PROJECT_EXPORT_FOLDER,
	SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
	SOURCE_CONTROL_TAGS_EXPORT_FILE,
	SOURCE_CONTROL_VARIABLES_EXPORT_FILE,
	SOURCE_CONTROL_WORKFLOW_EXPORT_FOLDER,
} from './constants';
import { SourceControlContextFactory } from './source-control-context.factory';
import { getNonDeletedResources } from './source-control-resource-helper';
import {
	getCredentialExportPath,
	getDataTableColumnKey,
	getDataTableExportPath,
	getProjectExportPath,
	getWorkflowExportPath,
	isValidDataTableColumnType,
	mapInBatches,
	mergeRemoteCrendetialDataIntoLocalCredentialData,
	sanitizeCredentialData,
} from './source-control-helper.ee';
import { SourceControlScopedService } from './source-control-scoped.service';
import type {
	ExportableCredential,
	StatusExportableCredential,
} from './types/exportable-credential';
import type {
	DataTableResourceOwner,
	ExportableDataTable,
	StatusExportableDataTable,
} from './types/exportable-data-table';
import type { ExportableFolder } from './types/exportable-folders';
import type { ExportableProject, ExportableProjectWithFileName } from './types/exportable-project';
import type { ExportableTags } from './types/exportable-tags';
import { ExportableVariable } from './types/exportable-variable';
import type { CredentialImportResult, WorkflowImportResult } from './types/import-result';
import type {
	RemoteResourceOwner,
	StatusResourceOwner,
	TeamResourceOwner,
} from './types/resource-owner';
import { SourceControlContext } from './types/source-control-context';
import type { SourceControlWorkflowVersionId } from './types/source-control-workflow-version-id';
import { VariablesService } from '../../environments.ee/variables/variables.service.ee';

type ImportVersionIdOptions = {
	existingWorkflow: WorkflowEntity | undefined;
	importedWorkflow: IWorkflowToImport;
	/** The versionId in the file from Git */
	pulledVersionId: string;
	shouldPublishAfterImport: boolean;
};

type WorkflowHistoryInput = {
	id: string;
	versionId: string;
	nodes: IWorkflowToImport['nodes'];
	connections: IWorkflowToImport['connections'];
	nodeGroups: IWorkflowToImport['nodeGroups'];
	settings: IWorkflowToImport['settings'];
};

type DeferredWorkflowHistory = {
	existingWorkflow: WorkflowEntity;
	historyData: WorkflowHistoryInput;
};

type PendingWorkflowPublish = {
	id: string;
	versionId: string;
	nodes: INode[];
	shouldUnpublishBeforePublish: boolean;
	deferredHistory?: DeferredWorkflowHistory;
	result: WorkflowImportResult;
};

type SingleWorkflowImportOutcome = {
	result: WorkflowImportResult;
	pendingPublish?: Omit<PendingWorkflowPublish, 'result'>;
};

const toStatusOwner = (project: Project | undefined): StatusResourceOwner | undefined => {
	if (project?.type) {
		return { type: project.type, projectId: project.id, projectName: project.name };
	}
	return undefined;
};

/** Shared by the pull and its preview, so both evaluate the same input. */
const workflowImportPolicyContext = (
	workflow: { id: string; name: string; nodes: INode[] },
	projectId: string,
): ContentImportContext => ({
	workflow: { id: workflow.id, name: workflow.name, nodes: workflow.nodes },
	projectId,
	transport: 'source-control',
});

const credentialImportPolicyContext = (
	credential: { id: string | null; type: string },
	projectId: string,
): ContentImportContext => ({
	credential: { id: credential.id, type: credential.type },
	projectId,
	transport: 'source-control',
});

/**
 * How long a pull waits for one workflow's unpublish to settle before it gives
 * up on deleting it. The outbox consumer normally drains within a second.
 */
const UNPUBLISH_SETTLE_TIMEOUT_MS = 30_000;
const UNPUBLISH_SETTLE_POLL_INTERVAL_MS = 250;

@Service()
export class SourceControlImportService {
	private gitFolder: string;

	private workflowExportFolder: string;

	private credentialExportFolder: string;

	private projectExportFolder: string;

	private dataTableExportFolder: string;

	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly variablesService: VariablesService,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly projectRelationRepository: ProjectRelationRepository,
		private readonly tagRepository: TagRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly userRepository: UserRepository,
		private readonly personRepository: PersonRepository,
		private readonly variablesRepository: VariablesRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowTagMappingRepository: WorkflowTagMappingRepository,
		private readonly workflowService: WorkflowService,
		private readonly credentialsService: CredentialsService,
		private readonly tagService: TagService,
		private readonly folderRepository: FolderRepository,
		instanceSettings: InstanceSettings,
		private readonly sourceControlContextFactory: SourceControlContextFactory,
		private readonly sourceControlScopedService: SourceControlScopedService,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly dataTableRepository: DataTableRepository,
		private readonly dataTableColumnRepository: DataTableColumnRepository,
		private readonly dataTableDDLService: DataTableDDLService,
		private readonly redactionEnforcementService: RedactionEnforcementService,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly dataTableSizeValidator: DataTableSizeValidator,
		private readonly workflowPublishedVersionRepository: WorkflowPublishedVersionRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly workflowPublishGuard: WorkflowPublishGuardProxy,
		private readonly workflowMutationHooks: WorkflowMutationHooksProxy,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly workflowIndexService: WorkflowIndexService,
	) {
		this.gitFolder = path.join(instanceSettings.n8nFolder, SOURCE_CONTROL_GIT_FOLDER);
		this.workflowExportFolder = path.join(this.gitFolder, SOURCE_CONTROL_WORKFLOW_EXPORT_FOLDER);
		this.credentialExportFolder = path.join(
			this.gitFolder,
			SOURCE_CONTROL_CREDENTIAL_EXPORT_FOLDER,
		);
		this.projectExportFolder = path.join(this.gitFolder, SOURCE_CONTROL_PROJECT_EXPORT_FOLDER);
		this.dataTableExportFolder = path.join(this.gitFolder, SOURCE_CONTROL_DATATABLES_EXPORT_FOLDER);
	}

	async getRemoteVersionIdsFromFiles(
		context: SourceControlContext,
	): Promise<SourceControlWorkflowVersionId[]> {
		const remoteWorkflowFiles = await glob('*.json', {
			cwd: this.workflowExportFolder,
			absolute: true,
			followSymbolicLinks: false,
		});

		// Parse in bounded batches and project each workflow to its slim status shape
		// right away, so at most one batch of full workflow graphs is in memory at a time
		const remoteWorkflowFilesParsed = await mapInBatches(
			remoteWorkflowFiles,
			SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
			async (file): Promise<SourceControlWorkflowVersionId | undefined> => {
				const remote = await this.parseWorkflowFromFile(file);

				if (!remote?.id) {
					return undefined;
				}

				const project = remote.owner
					? context.findAuthorizedProjectByOwner(remote.owner)
					: undefined;

				if (!context.hasAccessToAllProjects() && !project) {
					return undefined;
				}

				return {
					id: remote.id,
					versionId: remote.versionId ?? '',
					name: remote.name,
					description: remote.description,
					parentFolderId: remote.parentFolderId,
					remoteId: remote.id,
					filename: getWorkflowExportPath(remote.id, this.workflowExportFolder),
					owner: toStatusOwner(project),
					isRemoteArchived: remote.isArchived,
					versionedSettings: pickVersionedSettings(remote.settings),
				};
			},
		);

		return remoteWorkflowFilesParsed.filter(
			(workflow): workflow is SourceControlWorkflowVersionId => workflow !== undefined,
		);
	}

	async getAllLocalVersionIdsFromDb(): Promise<SourceControlWorkflowVersionId[]> {
		const localWorkflows = await this.workflowRepository.find({
			relations: ['parentFolder'],
			select: {
				id: true,
				versionId: true,
				name: true,
				description: true,
				updatedAt: true,
				settings: {},
				parentFolder: {
					id: true,
				},
			},
		});
		return localWorkflows.map((local) => {
			let updatedAt: Date;
			if (local.updatedAt instanceof Date) {
				updatedAt = local.updatedAt;
			} else {
				this.errorReporter.warn('updatedAt is not a Date', {
					extra: {
						type: typeof local.updatedAt,
						value: local.updatedAt,
					},
				});
				updatedAt = isNaN(Date.parse(local.updatedAt)) ? new Date() : new Date(local.updatedAt);
			}
			return {
				id: local.id,
				versionId: local.versionId,
				name: local.name,
				description: local.description ?? null,
				localId: local.id,
				parentFolderId: local.parentFolder?.id ?? null,
				filename: getWorkflowExportPath(local.id, this.workflowExportFolder),
				updatedAt: updatedAt.toISOString(),
				versionedSettings: pickVersionedSettings(local.settings),
			};
		});
	}

	async getLocalVersionIdsFromDb(
		context: SourceControlContext,
	): Promise<SourceControlWorkflowVersionId[]> {
		const localWorkflows = await this.workflowRepository.find({
			relations: {
				parentFolder: true,
				shared: {
					project: true,
				},
			},
			select: {
				id: true,
				versionId: true,
				name: true,
				description: true,
				updatedAt: true,
				settings: {},
				parentFolder: {
					id: true,
				},
				shared: {
					project: {
						id: true,
						name: true,
						type: true,
					},
					role: true,
				},
			},
			where: this.sourceControlScopedService.getWorkflowsInAdminProjectsFromContextFilter(context),
		});

		return localWorkflows.map((local) => {
			let updatedAt: Date;
			if (local.updatedAt instanceof Date) {
				updatedAt = local.updatedAt;
			} else {
				this.errorReporter.warn('updatedAt is not a Date', {
					extra: {
						type: typeof local.updatedAt,
						value: local.updatedAt,
					},
				});
				updatedAt = isNaN(Date.parse(local.updatedAt)) ? new Date() : new Date(local.updatedAt);
			}

			const ownerProject = local.shared?.find((s) => s.role === 'workflow:owner')?.project;

			return {
				id: local.id,
				versionId: local.versionId,
				name: local.name,
				description: local.description ?? null,
				localId: local.id,
				parentFolderId: local.parentFolder?.id ?? null,
				filename: getWorkflowExportPath(local.id, this.workflowExportFolder),
				updatedAt: updatedAt.toISOString(),
				owner: toStatusOwner(ownerProject),
				versionedSettings: pickVersionedSettings(local.settings),
			};
		});
	}

	async getRemoteCredentialsFromFiles(
		context: SourceControlContext,
	): Promise<StatusExportableCredential[]> {
		const remoteCredentialFiles = await glob('*.json', {
			cwd: this.credentialExportFolder,
			absolute: true,
			followSymbolicLinks: false,
		});

		const remoteCredentialFilesRead = await mapInBatches(
			remoteCredentialFiles,
			SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
			async (file): Promise<ExportableCredential | undefined> => {
				this.logger.debug(`Parsing credential file ${file}`);
				const fileContent = await fsReadFile(file, { encoding: 'utf8' });
				try {
					return jsonParse<ExportableCredential>(fileContent);
				} catch {
					// Do not log the parser error: its message can include fragments of the credential file
					this.logger.warn(`Failed to parse credential from file ${file}: invalid JSON format`);
					return undefined;
				}
			},
		);

		const remoteIds = remoteCredentialFilesRead.flatMap((remote) =>
			remote?.id ? [remote.id] : [],
		);
		const localUsageScope = new Map(
			remoteIds.length === 0
				? []
				: (
						await this.credentialsRepository.find({
							where: { id: In(remoteIds) },
							select: ['id', 'usageScope'],
						})
					).map((local) => [local.id, local.usageScope]),
		);

		const remoteCredentialFilesParsed = remoteCredentialFilesRead
			.filter((remote): remote is NonNullable<typeof remote> => {
				if (!remote?.id) {
					return false;
				}
				// Instance credentials (provider connections) are instance-local and never synced
				if (remote.usageScope === 'instance' || localUsageScope.get(remote.id) === 'instance') {
					return false;
				}
				const owner = remote.ownedBy;
				return (
					!owner ||
					context.hasAccessToAllProjects() ||
					!!context.findAuthorizedProjectByOwner(owner)
				);
			})
			.map((remote) => {
				const project = remote.ownedBy
					? context.findAuthorizedProjectByOwner(remote.ownedBy)
					: null;
				return {
					...remote,
					ownedBy: project
						? {
								type: project.type,
								projectId: project.id,
								projectName: project.name,
							}
						: undefined,
					filename: getCredentialExportPath(remote.id, this.credentialExportFolder),
				};
			});

		return remoteCredentialFilesParsed.filter(
			(e) => e !== undefined,
		) as StatusExportableCredential[];
	}

	async getLocalCredentialsFromDb(
		context: SourceControlContext,
	): Promise<StatusExportableCredential[]> {
		const localCredentials = await this.credentialsRepository.find({
			relations: {
				shared: {
					project: true,
				},
			},
			select: {
				id: true,
				name: true,
				type: true,
				data: true,
				isGlobal: true,
				isResolvable: true,
				resolvableAllowFallback: true,
				shared: {
					project: {
						id: true,
						name: true,
						type: true,
					},
					role: true,
				},
			},
			// A credential the user never finished authorizing must not reach the push dialog or git
			where: this.credentialsRepository.excludePendingAuthorization(
				this.sourceControlScopedService.getCredentialsInAdminProjectsFromContextFilter(context),
			),
		});

		// Batched to bound the transient decryption allocations (plaintext + parsed object)
		return (await mapInBatches(
			localCredentials,
			SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
			async (local) => {
				const ownerProject = local.shared?.find((s) => s.role === 'credential:owner')?.project;

				let data: Record<string, unknown> = {};
				try {
					const credentials = new Credentials(
						{ id: local.id, name: local.name },
						local.type,
						local.data,
					);
					data = sanitizeCredentialData(await credentials.getData());
				} catch {
					// Credential data may not be decryptable (e.g. empty or corrupted data)
				}

				return {
					id: local.id,
					name: local.name,
					type: local.type,
					data,
					filename: getCredentialExportPath(local.id, this.credentialExportFolder),
					ownedBy: toStatusOwner(ownerProject),
					isGlobal: local.isGlobal,
					isResolvable: local.isResolvable,
					resolvableAllowFallback: local.resolvableAllowFallback,
				};
			},
		)) as StatusExportableCredential[];
	}

	async getRemoteVariablesFromFile(): Promise<ExportableVariable[]> {
		const variablesFile = await glob(SOURCE_CONTROL_VARIABLES_EXPORT_FILE, {
			cwd: this.gitFolder,
			absolute: true,
			followSymbolicLinks: false,
		});
		if (variablesFile.length > 0) {
			this.logger.debug(`Importing variables from file ${variablesFile[0]}`);
			return jsonParse<ExportableVariable[]>(
				await fsReadFile(variablesFile[0], { encoding: 'utf8' }),
				{
					fallbackValue: [],
				},
			);
		}
		return [];
	}

	async getLocalGlobalVariablesFromDb(): Promise<Variables[]> {
		return await this.variablesService.getAllCached({ globalOnly: true });
	}

	async getRemoteDataTablesFromFiles(
		context: SourceControlContext,
	): Promise<ExportableDataTable[]> {
		const dataTableFiles = await glob('*.json', {
			cwd: this.dataTableExportFolder,
			absolute: true,
			followSymbolicLinks: false,
		});

		if (dataTableFiles.length === 0) {
			return [];
		}

		const remoteTables = await mapInBatches(
			dataTableFiles,
			SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
			async (file): Promise<ExportableDataTable | undefined> => {
				this.logger.debug(`Parsing data table file ${file}`);
				const fileContent = await fsReadFile(file, { encoding: 'utf8' });
				try {
					return jsonParse<ExportableDataTable>(fileContent);
				} catch (error) {
					this.logger.warn(`Failed to parse data table from file ${file}: invalid JSON format`);
					return undefined;
				}
			},
		);

		return remoteTables.filter((table): table is ExportableDataTable => {
			// Filter out null/undefined values from failed parses
			if (!table) {
				return false;
			}

			// Unless data is corrupted, there should always be an owner.
			// We keep tables without an owner because they can still be imported
			// and assigned to the pulling user's personal project.
			if (!table.ownedBy) {
				return true;
			}

			const isOwnedByAuthorizedProject = !!context.findAuthorizedProjectByOwner(table.ownedBy);
			return context.hasAccessToAllProjects() || isOwnedByAuthorizedProject;
		});
	}

	async getLocalDataTablesFromDb(
		context: SourceControlContext,
	): Promise<StatusExportableDataTable[]> {
		try {
			const dataTables = await this.dataTableRepository.find({
				relations: ['columns', 'project'],
				where:
					this.sourceControlScopedService.getDataTablesInAdminProjectsFromContextFilter(context),
			});
			const ownerEmails = await this.projectRelationRepository.findPersonalOwnerEmails(
				dataTables.flatMap((table) => (table.project?.type === 'personal' ? table.project.id : [])),
			);
			return dataTables.map((table) => {
				let ownedBy: StatusResourceOwner | null = null;
				if (table.project?.type === 'personal') {
					if (ownerEmails.has(table.project.id)) {
						ownedBy = {
							type: 'personal',
							projectId: table.project.id,
							projectName: table.project.name,
						};
					}
				} else if (table.project?.type === 'team') {
					ownedBy = {
						type: 'team',
						projectId: table.project.id,
						projectName: table.project.name,
					};
				}

				return {
					id: table.id,
					name: table.name,
					columns: (table.columns || [])
						.sort((a, b) => a.index - b.index)
						.map((col) => ({
							id: col.id,
							name: col.name,
							type: col.type,
							index: col.index,
						})),
					ownedBy,
					filename: getDataTableExportPath(table.id, this.dataTableExportFolder),
					createdAt: table.createdAt.toISOString(),
					updatedAt: table.updatedAt.toISOString(),
				};
			});
		} catch (error) {
			// Return empty array if DataTable entity is not registered (e.g., in test environments)
			if (error instanceof Error && error.message.includes('No metadata for "DataTable"')) {
				return [];
			}
			throw error;
		}
	}

	async getRemoteFoldersAndMappingsFromFile(context: SourceControlContext): Promise<{
		folders: ExportableFolder[];
	}> {
		const foldersFile = await glob(SOURCE_CONTROL_FOLDERS_EXPORT_FILE, {
			cwd: this.gitFolder,
			absolute: true,
			followSymbolicLinks: false,
		});
		if (foldersFile.length > 0) {
			this.logger.debug(`Importing folders from file ${foldersFile[0]}`);
			const mappedFolders = jsonParse<{
				folders: ExportableFolder[];
			}>(await fsReadFile(foldersFile[0], { encoding: 'utf8' }), {
				fallbackValue: { folders: [] },
			});

			if (!context.hasAccessToAllProjects()) {
				mappedFolders.folders = mappedFolders.folders.filter((folder) =>
					context.canAccessProject(folder.homeProjectId),
				);
			}

			return mappedFolders;
		}
		return { folders: [] };
	}

	async getLocalFoldersAndMappingsFromDb(context: SourceControlContext): Promise<{
		folders: ExportableFolder[];
	}> {
		const localFolders = await this.folderRepository.find({
			relations: ['parentFolder', 'homeProject'],
			select: {
				id: true,
				name: true,
				createdAt: true,
				updatedAt: true,
				parentFolder: { id: true },
				homeProject: { id: true },
			},
			where: this.sourceControlScopedService.getFoldersInAdminProjectsFromContextFilter(context),
		});

		return {
			folders: localFolders.map((f) => ({
				id: f.id,
				name: f.name,
				parentFolderId: f.parentFolder?.id ?? null,
				homeProjectId: f.homeProject.id,
				createdAt: f.createdAt.toISOString(),
				updatedAt: f.updatedAt.toISOString(),
			})),
		};
	}

	async getRemoteTagsAndMappingsFromFile(context: SourceControlContext): Promise<ExportableTags> {
		const tagsFile = await glob(SOURCE_CONTROL_TAGS_EXPORT_FILE, {
			cwd: this.gitFolder,
			absolute: true,
			followSymbolicLinks: false,
		});
		if (tagsFile.length > 0) {
			this.logger.debug(`Importing tags from file ${tagsFile[0]}`);
			const mappedTags = jsonParse<ExportableTags>(
				await fsReadFile(tagsFile[0], { encoding: 'utf8' }),
				{ fallbackValue: { tags: [], mappings: [] } },
			);

			const accessibleWorkflows =
				await this.sourceControlScopedService.getWorkflowsInAdminProjectsFromContext(context);

			if (accessibleWorkflows) {
				mappedTags.mappings = mappedTags.mappings.filter((mapping) =>
					accessibleWorkflows.some((workflow) => workflow.id === mapping.workflowId),
				);
			}

			return mappedTags;
		}
		return { tags: [], mappings: [] };
	}

	async getLocalTagsAndMappingsFromDb(context: SourceControlContext): Promise<ExportableTags> {
		const localTags = await this.tagRepository.find({ select: ['id', 'name'] });
		const localMappings = await this.workflowTagMappingRepository.find({
			select: ['workflowId', 'tagId'],
			where:
				this.sourceControlScopedService.getWorkflowTagMappingInAdminProjectsFromContextFilter(
					context,
				),
		});
		return { tags: localTags, mappings: localMappings };
	}

	/**
	 * Reads projects from the git work folder and returns the projects that are accessible to the context user
	 */
	async getRemoteProjectsFromFiles(
		context: SourceControlContext,
	): Promise<ExportableProjectWithFileName[]> {
		const remoteProjectFiles = await glob('*.json', {
			cwd: this.projectExportFolder,
			absolute: true,
			followSymbolicLinks: false,
		});

		const remoteProjects = await mapInBatches(
			remoteProjectFiles,
			SOURCE_CONTROL_READ_FILE_BATCH_SIZE,
			async (file): Promise<ExportableProjectWithFileName | undefined> => {
				this.logger.debug(`Parsing project file ${file}`);
				const fileContent = await fsReadFile(file, { encoding: 'utf8' });
				try {
					const parsedProject = jsonParse<ExportableProject>(fileContent);
					return {
						...parsedProject,
						filename: getProjectExportPath(parsedProject.id, this.projectExportFolder),
					};
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					this.logger.warn(`Failed to parse project from file ${file}: ${reason}`);
					return undefined;
				}
			},
		);

		const remoteProjectsParsed = remoteProjects.filter(
			(remoteProject): remoteProject is ExportableProjectWithFileName =>
				remoteProject !== undefined,
		);
		if (context.hasAccessToAllProjects()) {
			return remoteProjectsParsed;
		}

		return remoteProjectsParsed.filter((remoteProject) => {
			return context.findAuthorizedProjectByOwner(remoteProject.owner);
		});
	}

	/**
	 * Fetches team projects from the database that are accessible to the context user
	 * If context is not provided, it will return all team projects, regardless of the context user's access
	 */
	async getLocalTeamProjectsFromDb(
		context?: SourceControlContext,
	): Promise<ExportableProjectWithFileName[]> {
		let where: FindOptionsWhere<Project> = { type: 'team' };

		if (context) {
			where = {
				type: 'team',
				...(this.sourceControlScopedService.getProjectsWithPushScopeByContextFilter(context) ?? {}),
			};
		}

		const localProjects = await this.projectRepository.find({
			select: ['id', 'name', 'description', 'icon', 'type'],
			relations: ['variables'],
			where,
		});

		return localProjects.map((local) =>
			this.mapProjectEntityToExportableProjectWithFileName(local),
		);
	}

	private mapProjectEntityToExportableProjectWithFileName(
		project: Project,
	): ExportableProjectWithFileName {
		return {
			id: project.id,
			name: project.name,
			description: project.description,
			icon: project.icon,
			filename: getProjectExportPath(project.id, this.projectExportFolder),
			type: 'team', // This is safe because we only select team projects
			owner: {
				type: 'team',
				teamId: project.id,
				teamName: project.name,
			},
			variableStubs: project.variables.map((variable) => ({
				id: variable.id,
				key: variable.key,
				type: variable.type,
				value: '',
			})),
		};
	}

	async importWorkflowFromWorkFolder(
		candidates: SourceControlledFile[],
		userId: string,
		autoPublish: AutoPublishMode = 'none',
	) {
		const personalProject = await this.projectRepository.getPersonalProjectForUserOrFail(userId);
		const candidateIds = candidates.map((c) => c.id);
		const existingWorkflows = await this.workflowRepository.findByIds(candidateIds, {
			fields: ['id', 'name', 'versionId', 'active', 'activeVersionId', 'isArchived', 'nodes'],
		});

		const folders = await this.folderRepository.find({ select: ['id'] });
		const existingFolderIds = folders.map((f) => f.id);

		const importWorkflowsResult: WorkflowImportResult[] = [];
		const pendingPublishes: PendingWorkflowPublish[] = [];

		// Due to SQLite concurrency issues, we cannot save all workflows at once
		// as project creation might cause constraint issues.
		// We must iterate over the array and run the whole process workflow by workflow
		try {
			for (const candidate of candidates) {
				const imported = await this.importSingleWorkflowFromFile(
					candidate,
					userId,
					autoPublish,
					existingWorkflows,
					existingFolderIds,
					personalProject,
				);

				if (imported) {
					importWorkflowsResult.push(imported.result);
					if (imported.pendingPublish) {
						pendingPublishes.push({ ...imported.pendingPublish, result: imported.result });
					}
				}
			}
		} catch (error) {
			// Publish workflows saved before the failure so they do not stay unpublished.
			try {
				await this.publishImportedWorkflows(pendingPublishes, userId);
			} catch (publishError) {
				this.logger.error('Failed to publish earlier imported workflows after import error', {
					error: ensureError(publishError),
				});
			}
			throw error;
		}

		// Publish after all workflows are saved so sub-workflows publish before callers.
		await this.publishImportedWorkflows(pendingPublishes, userId);

		return importWorkflowsResult;
	}

	private async publishImportedWorkflows(
		pendingPublishes: PendingWorkflowPublish[],
		userId: string,
	): Promise<void> {
		if (pendingPublishes.length === 0) return;

		const { ordered, cyclic } = sortSubWorkflowsFirst(pendingPublishes, ({ id, nodes }) => ({
			id,
			nodes,
		}));

		if (cyclic.length > 0) {
			this.logger.warn(
				`Detected circular sub-workflow references among pulled workflows: [${cyclic.map((w) => w.id).join(', ')}]. Publishing them in original order.`,
			);
		}

		for (let i = 0; i < ordered.length; i++) {
			const { id, versionId, shouldUnpublishBeforePublish, deferredHistory, result } = ordered[i];
			let deferredHistoryHandled = false;

			try {
				if (shouldUnpublishBeforePublish) {
					const unpublished = await this.unpublishWorkflow(id, userId);
					if (!unpublished) {
						let draftHistoryError: string | undefined;
						if (deferredHistory) {
							deferredHistoryHandled = true;
							draftHistoryError = await this.saveDeferredDraftHistory(deferredHistory, userId);
						}
						result.publishingError = draftHistoryError
							? `Failed to unpublish workflow before publish; failed to save draft history: ${draftHistoryError}`
							: 'Failed to unpublish workflow before publish';
						continue;
					}
				}

				if (deferredHistory) {
					try {
						await this.saveOrUpdateWorkflowHistory(deferredHistory.historyData, userId, {
							propagateErrors: true,
						});
						deferredHistoryHandled = true;
					} catch (error) {
						const e = ensureError(error);
						this.logger.error(`Failed to save or update workflow history for workflow ${id}`, {
							error: e,
						});
						// Restore the previously live version (still intact in workflow_history) and save
						// pulled changes as a draft so the workflow row and history stay aligned.
						try {
							const restored = await this.publishWorkflow(id, versionId, userId);
							if (!restored.success) {
								this.logger.error(
									`Failed to restore previous published version for workflow ${id}`,
									{ error: restored.error },
								);
							}
						} catch (restoreError) {
							this.logger.error(`Failed to restore previous published version for workflow ${id}`, {
								error: ensureError(restoreError),
							});
						}
						deferredHistoryHandled = true;
						const draftHistoryError = await this.saveDeferredDraftHistory(deferredHistory, userId);
						result.publishingError = draftHistoryError
							? `${e.message}; failed to save draft history: ${draftHistoryError}`
							: e.message;
						continue;
					}
				}

				const publishResult = await this.publishWorkflow(id, versionId, userId);
				if (!publishResult.success) {
					result.publishingError = publishResult.error;
					if (publishResult.errorDetails) {
						result.publishingErrorDetails = publishResult.errorDetails;
					}
				}
			} catch (error) {
				if (deferredHistory && !deferredHistoryHandled) {
					await this.saveDeferredDraftHistory(deferredHistory, userId);
				}
				for (let j = i + 1; j < ordered.length; j++) {
					const remaining = ordered[j];
					if (remaining.deferredHistory) {
						await this.saveDeferredDraftHistory(remaining.deferredHistory, userId);
					}
				}
				throw error;
			}
		}
	}

	private async importSingleWorkflowFromFile(
		candidate: SourceControlledFile,
		userId: string,
		autoPublish: AutoPublishMode,
		existingWorkflows: WorkflowEntity[],
		existingFolderIds: string[],
		personalProject: Project,
	): Promise<SingleWorkflowImportOutcome | undefined> {
		this.logger.debug(`Importing workflow file ${candidate.file}`);

		const importedWorkflow = await this.parseWorkflowFromFile(candidate.file);

		importedWorkflow.nodeGroups ??= [];

		try {
			// Basic checks only: a git import should not reset groups for graph-shape
			// rules, only for structural integrity (missing refs, duplicate ids/names).
			validateWorkflowNodeGroups(importedWorkflow, null);
		} catch {
			this.logger.warn(
				`Workflow file ${candidate.file} has invalid nodeGroups, resetting to empty`,
			);
			importedWorkflow.nodeGroups = [];
		}

		for (const warning of sanitizeNodeGroupDescriptions(importedWorkflow)) {
			this.logger.warn(`Workflow file ${candidate.file}: ${warning}`);
		}

		const { versionId, nodes, connections, id, owner, nodeGroups, settings } = importedWorkflow;

		if (!id || !versionId || !nodes || !connections) {
			this.logger.error(
				`Workflow file ${candidate.file} is missing required fields (id, versionId, nodes, connections)`,
			);
			// Skip invalid workflow file
			return;
		}
		const existingWorkflow = existingWorkflows.find((e) => e.id === id);

		// Apply the same deprecated-node enforcement as the REST/public API
		// endpoints. A re-sync that leaves the deprecated nodes untouched is
		// allowed; introducing or in-place editing them through git is not.
		if (existingWorkflow) {
			this.deprecatedNodesValidationService.validateOnUpdate(
				nodes,
				existingWorkflow.nodes ?? [],
				id,
			);
		} else {
			this.deprecatedNodesValidationService.validateOnCreate(nodes, id);
		}

		if (settings?.redactionPolicy !== undefined) {
			const pulledPolicy = settings.redactionPolicy;
			settings.redactionPolicy =
				await this.redactionEnforcementService.raiseImportedPolicyToFloor(pulledPolicy);
			if (settings.redactionPolicy !== pulledPolicy) {
				this.logger.debug(`Raised redaction policy of workflow ${id} to the instance floor`, {
					pulledPolicy,
					storedPolicy: settings.redactionPolicy,
				});
			}
		}

		// Resolved before the write so the clearance binds to the project the workflow lands in,
		// and reused by the ownership sync below rather than resolved twice.
		const targetOwnerProject = await this.resolveTargetOwnerProject(owner, personalProject);

		// Admitted before `preparePublishStateForImport`, which unpublishes the local workflow: a
		// skip after that point would leave it stopped with nothing imported in its place.
		let cleared: PolicyCleared<'contentImport'>;
		try {
			cleared = await this.policyEnforcementService.enforceContentImport(
				workflowImportPolicyContext(
					{ id, name: importedWorkflow.name, nodes },
					targetOwnerProject.id,
				),
				{ kind: 'user', user: { id: userId } },
			);
		} catch (error) {
			// A blocked workflow is skipped, not fatal — the rest of the pull still lands. A check
			// that broke is not scoped to one workflow, so it fails the pull rather than silently
			// skipping every workflow in turn.
			if (!(error instanceof PolicyViolationError)) throw error;

			this.logger.warn(`Skipping workflow ${id}: blocked by the content-import policy`);

			return {
				result: {
					id,
					name: candidate.file,
					contentImportPolicy: { violations: error.violations, checkErrors: [] },
				},
			};
		}

		const {
			shouldPublishAfterImport,
			shouldUnpublishBeforePublish,
			publishingError,
			publishingErrorDetails,
		} = await this.preparePublishStateForImport(
			existingWorkflow,
			importedWorkflow,
			versionId,
			autoPublish,
			userId,
		);

		const importVersionId = await this.resolveImportVersionId({
			existingWorkflow,
			importedWorkflow,
			pulledVersionId: versionId,
			shouldPublishAfterImport,
		});
		importedWorkflow.versionId = importVersionId;

		const parentFolderId = importedWorkflow.parentFolderId ?? '';

		this.logger.debug(`Updating workflow id ${id ?? 'new'}`);

		// The upsert below writes `isArchived` directly instead of going through
		// `WorkflowService.archive()`, so detect the transition to run its
		// side effects (e.g. closing open review requests) ourselves.
		const archivedByPull =
			!!existingWorkflow && !existingWorkflow.isArchived && !!importedWorkflow.isArchived;

		const historyData: WorkflowHistoryInput = {
			id,
			versionId: importVersionId,
			nodes,
			connections,
			nodeGroups,
			settings,
		};

		// Keep the live published workflow_history row intact until deferred unpublish succeeds.
		const deferredHistory: DeferredWorkflowHistory | undefined =
			existingWorkflow &&
			shouldUnpublishBeforePublish &&
			importedWorkflow.activeVersionId === importVersionId
				? { existingWorkflow, historyData }
				: undefined;

		await this.workflowRepository.upsertImportedContent(
			{
				...importedWorkflow,
				parentFolder: existingFolderIds.includes(parentFolderId) ? { id: parentFolderId } : null,
			},
			{ policyCleared: cleared },
		);

		try {
			if (archivedByPull) {
				// A pull is a system mutation: no acting user to attribute the archive to.
				await this.workflowMutationHooks.afterWorkflowArchived(id, null);
			}

			const storedWorkflow = await this.workflowRepository.findOneBy({ id });
			if (storedWorkflow) {
				await this.workflowIndexService.updateIndexForDraft(storedWorkflow);
			}

			if (!deferredHistory) {
				try {
					await this.saveOrUpdateWorkflowHistory(historyData, userId);
				} catch (error) {
					const e = ensureError(error);
					this.logger.error(`Failed to save or update workflow history for workflow ${id}`, {
						error: e,
					});
					return;
				}
			}

			const moved = await this.sharedWorkflowRepository.syncImportedWorkflowOwner(
				id,
				targetOwnerProject.id,
			);
			if (moved) {
				await this.workflowMutationHooks.afterWorkflowsTransferred([id], null);
			}
		} catch (error) {
			if (deferredHistory) {
				await this.saveDeferredDraftHistory(deferredHistory, userId);
			}
			throw error;
		}

		const result: WorkflowImportResult = {
			id,
			name: candidate.file,
			publishingError,
			...(publishingErrorDetails && {
				publishingErrorDetails,
			}),
		};

		return {
			result,
			...(shouldPublishAfterImport && {
				pendingPublish: {
					id,
					versionId: importVersionId,
					nodes,
					shouldUnpublishBeforePublish,
					...(deferredHistory && { deferredHistory }),
				},
			}),
		};
	}

	private async parseWorkflowFromFile(file: string): Promise<IWorkflowToImport> {
		this.logger.debug(`Parsing workflow file ${file}`);
		try {
			const fileContent = await fsReadFile(file, { encoding: 'utf8' });
			return jsonParse<IWorkflowToImport>(fileContent);
		} catch (error) {
			this.logger.error(`Failed to parse workflow file ${file}`, { error });
			throw new UnexpectedError(
				`Failed to parse workflow file ${file}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	private shouldAutoPublishWorkflow(
		existingWorkflow: WorkflowEntity | undefined,
		importedWorkflow: IWorkflowToImport,
		autoPublish: AutoPublishMode,
	): boolean {
		return shouldAutoPublishWorkflow({
			isNewWorkflow: !existingWorkflow,
			isLocalPublished: !!existingWorkflow?.activeVersionId,
			isRemoteArchived: !!importedWorkflow.isArchived,
			autoPublish,
		});
	}

	private mustUnpublishLocalWorkflow(
		isLocalPublished: boolean,
		isRemoteArchived: boolean,
		shouldAutoPublishRemote: boolean,
	): boolean {
		if (!isLocalPublished) {
			return false;
		}

		if (isRemoteArchived) {
			return true;
		}

		return shouldAutoPublishRemote;
	}

	private async unpublishWorkflow(workflowId: string, userId: string): Promise<boolean> {
		const user = await this.userRepository.findOne({ where: { id: userId }, relations: ['role'] });
		if (!user) {
			this.logger.error(`User ${userId} not found, cannot unpublish workflow ${workflowId}`);
			return false;
		}

		try {
			this.logger.debug(`Unpublishing workflow id ${workflowId}`);
			await this.workflowService.deactivateWorkflow(user, workflowId);
			return true;
		} catch (e) {
			const error = ensureError(e);
			this.logger.error(`Failed to unpublish workflow ${workflowId}`, { error });
			return false;
		}
	}

	private async publishWorkflow(
		workflowId: string,
		versionId: string,
		userId: string,
	): Promise<{
		success: boolean;
		error?: string;
		errorDetails?: WorkflowPublishBlockedDetails;
	}> {
		const user = await this.userRepository.findOne({ where: { id: userId }, relations: ['role'] });
		if (!user) {
			const errorMessage = `User ${userId} not found, cannot publish workflow ${workflowId}`;
			this.logger.error(errorMessage);
			return { success: false, error: errorMessage };
		}

		try {
			this.logger.debug(`Publishing imported workflow id ${workflowId}`);
			await this.workflowService.activateWorkflowFromSourceControlPull(user, workflowId, versionId);
			return { success: true };
		} catch (e) {
			const error = ensureError(e);
			this.logger.error(`Failed to publish workflow ${workflowId}`, { error });
			return {
				success: false,
				error: error.message,
				errorDetails: e instanceof WorkflowPublishBlockedError ? e.details : undefined,
			};
		}
	}

	/**
	 * Marks each incoming workflow and credential that the pull would skip, by setting its
	 * `contentImportPolicy`. Evaluates only: it writes nothing and creates no project.
	 */
	async previewContentImportPolicy(files: SourceControlledFile[], userId: string): Promise<void> {
		if (!this.policyEnforcementService.hasChecksFor('contentImport')) return;

		const workflows = getNonDeletedResources(files, 'workflow');
		const credentials = getNonDeletedResources(files, 'credential');
		if (workflows.length === 0 && credentials.length === 0) return;

		const personalProject = await this.projectRepository.getPersonalProjectForUserOrFail(userId);
		const projectIdByOwner = new Map<string, Promise<string>>();
		const targetProjectId = async (owner: RemoteResourceOwner | null | undefined) => {
			const key = JSON.stringify(owner ?? null);
			let projectId = projectIdByOwner.get(key);
			if (!projectId) {
				projectId = this.findTargetOwnerProjectId(owner, personalProject.id);
				projectIdByOwner.set(key, projectId);
			}
			return await projectId;
		};

		const evaluate = async (file: SourceControlledFile, context: ContentImportContext) => {
			const { violations, checkErrors = [] } =
				await this.policyEnforcementService.evaluateContentImport(context);
			if (violations.length > 0 || checkErrors.length > 0) {
				file.contentImportPolicy = { violations, checkErrors };
			}
		};

		await mapInBatches(workflows, SOURCE_CONTROL_READ_FILE_BATCH_SIZE, async (file) => {
			const { id, versionId, name, nodes, connections, owner } = await this.parseWorkflowFromFile(
				file.file,
			);
			// The import skips a file missing these before the policy runs.
			if (!id || !versionId || !nodes || !connections) return;

			const projectId = await targetProjectId(owner);
			await evaluate(file, workflowImportPolicyContext({ id, name, nodes }, projectId));
		});

		await mapInBatches(credentials, SOURCE_CONTROL_READ_FILE_BATCH_SIZE, async (file) => {
			const fileContent = await fsReadFile(file.file, { encoding: 'utf8' });
			let credential: ExportableCredential;
			try {
				credential = jsonParse<ExportableCredential>(fileContent);
			} catch {
				// Do not log the parser error: its message can include fragments of the credential file
				this.logger.warn(`Failed to parse credential from file ${file.file}: invalid JSON format`);
				return;
			}
			if (!credential?.id) {
				this.logger.warn(`Skipping credential file ${file.file} without a credential id`);
				return;
			}

			const { id, type, ownedBy } = credential;

			const projectId = await targetProjectId(ownedBy);
			await evaluate(file, credentialImportPolicyContext({ id: id ?? null, type }, projectId));
		});
	}

	async importCredentialsFromWorkFolder(candidates: SourceControlledFile[], userId: string) {
		const personalProject = await this.projectRepository.getPersonalProjectForUserOrFail(userId);
		const candidateIds = candidates.map((c) => c.id);
		const existingCredentials = await this.credentialsRepository.find({
			where: {
				id: In(candidateIds),
			},
			select: ['id', 'name', 'type', 'data', 'usageScope'],
		});
		const existingCredentialsById = new Map(
			existingCredentials.map((credential) => [credential.id, credential]),
		);
		const existingSharedCredentials = await this.sharedCredentialsRepository.find({
			select: ['credentialsId', 'projectId', 'role'],
			where: {
				credentialsId: In(candidateIds),
				role: 'credential:owner',
			},
		});

		const importCredentialsResult: Array<CredentialImportResult | undefined> = await Promise.all(
			candidates.map(async (candidate) => {
				this.logger.debug(`Importing credentials file ${candidate.file}`);
				const fileContent = await fsReadFile(candidate.file, { encoding: 'utf8' });
				let credential: ExportableCredential;
				try {
					credential = jsonParse<ExportableCredential>(fileContent);
				} catch {
					// Do not log the parser error: its message can include fragments of the credential file
					this.logger.warn(
						`Failed to parse credential from file ${candidate.file}: invalid JSON format`,
					);
					return undefined;
				}
				if (!credential?.id) {
					this.logger.warn(`Skipping credential file ${candidate.file} without a credential id`);
					return undefined;
				}
				const existingCredentialById = existingCredentialsById.get(credential.id);

				// Instance credentials (provider connections) are instance-local and never synced
				if (
					credential.usageScope === 'instance' ||
					existingCredentialById?.usageScope === 'instance'
				) {
					this.logger.debug(`Skipping provider connection file ${candidate.file}`);
					return undefined;
				}

				const existingCredential =
					existingCredentialById?.type === credential.type ? existingCredentialById : undefined;

				// Carry the "private"/resolvable nature across environments. resolverId is
				// instance-local and handled separately (see IAM-906).
				const {
					name,
					type,
					data,
					id,
					isGlobal = false,
					isResolvable = false,
					resolvableAllowFallback = false,
				} = credential;

				const targetOwnerProject = await this.resolveTargetOwnerProject(
					credential.ownedBy,
					personalProject,
				);

				// Enforced before the decrypt and merge, so a blocked credential is skipped even when
				// its stored data can't be read.
				let cleared: PolicyCleared<'contentImport'>;
				try {
					cleared = await this.policyEnforcementService.enforceContentImport(
						credentialImportPolicyContext(
							{ id: credential.id ?? null, type },
							targetOwnerProject.id,
						),
						{ kind: 'user', user: { id: userId } },
					);
				} catch (error) {
					if (!(error instanceof PolicyViolationError)) throw error;

					this.logger.warn(`Skipping credential ${id}: blocked by policy`);

					return {
						id,
						name: candidate.file,
						type,
						contentImportPolicy: { violations: error.violations, checkErrors: [] },
					};
				}

				const newCredentialObject = new Credentials({ id, name }, type);

				if (existingCredential?.data) {
					// Credential exists - merge expressions from remote while preserving local plain values
					const existingDecrypted = new Credentials(
						{ id: existingCredential.id, name: existingCredential.name },
						existingCredential.type,
						existingCredential.data,
					);
					const localData = await existingDecrypted.getData();
					const mergedData = mergeRemoteCrendetialDataIntoLocalCredentialData({
						local: localData,
						remote: data,
					});
					await newCredentialObject.setData(mergedData);
				} else {
					// This is a safe guard, in principle remote data should already be sanitized
					// This prevents importing invalid data that should have not been synched in the first place
					const sanitizedData = sanitizeCredentialData(data);
					await newCredentialObject.setData(sanitizedData);
				}

				this.logger.debug(`Updating credential id ${newCredentialObject.id as string}`);
				await this.credentialsRepository.runInTransaction({}, async (transactionManager, ctx) => {
					await this.credentialsRepository.upsertImportedContent(
						{
							...newCredentialObject,
							isGlobal,
							isResolvable,
							resolvableAllowFallback,
						},
						{ ...ctx, policyCleared: cleared },
					);

					const localOwner = existingSharedCredentials.find(
						(c) => c.credentialsId === credential.id && c.role === 'credential:owner',
					);

					if (localOwner && localOwner.projectId !== targetOwnerProject.id) {
						await this.sharedCredentialsRepository.deleteByIds(
							[credential.id],
							localOwner.projectId,
							transactionManager,
						);
					}
					await this.sharedCredentialsRepository.makeOwner(
						[credential.id],
						targetOwnerProject.id,
						transactionManager,
					);
				});

				return {
					id: newCredentialObject.id as string,
					name: newCredentialObject.name,
					type: newCredentialObject.type,
				};
			}),
		);
		return importCredentialsResult.filter((e) => e !== undefined);
	}

	async importTagsFromWorkFolder(candidate: SourceControlledFile, user: User) {
		let mappedTags;
		try {
			this.logger.debug(`Importing tags from file ${candidate.file}`);
			mappedTags = jsonParse<{ tags: TagEntity[]; mappings: WorkflowTagMapping[] }>(
				await fsReadFile(candidate.file, { encoding: 'utf8' }),
				{ fallbackValue: { tags: [], mappings: [] } },
			);
		} catch (e) {
			const error = ensureError(e);
			this.logger.error(`Failed to import tags from file ${candidate.file}`, { error });
			return;
		}

		if (mappedTags.mappings.length === 0 && mappedTags.tags.length === 0) {
			return;
		}

		const existingWorkflowIds = new Set(
			(
				await this.workflowRepository.find({
					select: ['id'],
				})
			).map((e) => e.id),
		);

		await Promise.all(
			mappedTags.tags.map(async (tag) => {
				const findByName = await this.tagRepository.findOne({
					where: { name: tag.name },
					select: ['id'],
				});
				if (findByName && findByName.id !== tag.id) {
					throw new UserError(
						`A tag with the name <strong>${tag.name}</strong> already exists locally.<br />Please either rename the local tag, or the remote one with the id <strong>${tag.id}</strong> in the tags.json file.`,
					);
				}

				const tagCopy = this.tagRepository.create(tag);
				await this.tagRepository.upsert(tagCopy, {
					skipUpdateIfNoValuesChanged: true,
					conflictPaths: { id: true },
				});
			}),
		);

		// Get all workflow IDs from remote files (in scope for this import)
		// This ensures we delete mappings for workflows with zero tags
		const context = await this.sourceControlContextFactory.createContext(user);
		const remoteWorkflowIds = (await this.getRemoteVersionIdsFromFiles(context)).map((wf) => wf.id);

		// Include both workflows with mappings AND workflows in remote files (even with zero tags)
		const workflowIdsInImport = [
			...new Set([
				...mappedTags.mappings.map((mapping) => String(mapping.workflowId)),
				...remoteWorkflowIds,
			]),
		].filter((workflowId) => existingWorkflowIds.has(workflowId));

		const existingTagIds = new Set(
			(await this.tagRepository.find({ select: ['id'] })).map((tag) => tag.id),
		);
		const mappingsToImport = mappedTags.mappings.filter((mapping) => {
			if (!existingWorkflowIds.has(String(mapping.workflowId))) return false;
			if (!existingTagIds.has(String(mapping.tagId))) {
				this.logger.warn('Skipping tag mapping because the tag does not exist locally', {
					tagId: mapping.tagId,
					workflowId: mapping.workflowId,
				});
				return false;
			}
			return true;
		});

		/**
		 * Use a transaction here as we "delete" them all and then "create" them again.
		 *
		 * Without a transaction we run the risk of deleting them all, then experiencing a failure on the "create" and
		 * leaving the customer with a partial tag/workflow import
		 */
		await this.workflowTagMappingRepository.manager.transaction(async (transactionManager) => {
			if (workflowIdsInImport.length > 0) {
				await transactionManager.delete(WorkflowTagMapping, {
					workflowId: In(workflowIdsInImport),
				});
			}

			if (mappingsToImport.length > 0) {
				await transactionManager.upsert(
					WorkflowTagMapping,
					mappingsToImport.map((mapping) => ({
						tagId: String(mapping.tagId),
						workflowId: String(mapping.workflowId),
					})),
					{
						skipUpdateIfNoValuesChanged: true,
						conflictPaths: { tagId: true, workflowId: true },
					},
				);
			}
		});

		return mappedTags;
	}

	async importFoldersFromWorkFolder(user: User, candidate: SourceControlledFile) {
		let mappedFolders;
		const projects = await this.projectRepository.find();
		const personalProject = await this.projectRepository.getPersonalProjectForUserOrFail(user.id);

		try {
			this.logger.debug(`Importing folders from file ${candidate.file}`);
			mappedFolders = jsonParse<{
				folders: ExportableFolder[];
			}>(await fsReadFile(candidate.file, { encoding: 'utf8' }), {
				fallbackValue: { folders: [] },
			});
		} catch (e) {
			const error = ensureError(e);
			this.logger.error(`Failed to import folders from file ${candidate.file}`, { error });
			return;
		}

		if (mappedFolders.folders.length === 0) {
			return;
		}

		await Promise.all(
			mappedFolders.folders.map(async (folder) => {
				const folderCopy = this.folderRepository.create({
					id: folder.id,
					name: folder.name,
					homeProject: {
						id: projects.find((p) => p.id === folder.homeProjectId)?.id ?? personalProject.id,
					},
				});

				await this.folderRepository.upsert(folderCopy, {
					skipUpdateIfNoValuesChanged: true,
					conflictPaths: { id: true },
				});
			}),
		);

		// After folders are created, setup the parentFolder relationship
		await Promise.all(
			mappedFolders.folders.map(async (folder) => {
				await this.folderRepository.update(
					{ id: folder.id },
					{
						parentFolder: folder.parentFolderId ? { id: folder.parentFolderId } : null,
						createdAt: folder.createdAt,
						updatedAt: folder.updatedAt,
					},
				);
			}),
		);

		return mappedFolders;
	}

	async importVariables(
		variables: ExportableVariable[],
		valueOverrides?: {
			[key: string]: string;
		},
	) {
		const result: { imported: string[] } = { imported: [] };
		const overriddenKeys = Object.keys(valueOverrides ?? {});

		const existingVariables = await this.variablesRepository.find({ select: ['id'] });
		const existingVariableIds = new Set(existingVariables.map(({ id }) => id));

		for (const variable of variables) {
			if (!variable.key) {
				continue;
			}
			if (overriddenKeys.includes(variable.key) && valueOverrides) {
				variable.value = valueOverrides[variable.key];
				overriddenKeys.splice(overriddenKeys.indexOf(variable.key), 1);
			}
			try {
				const isNewVariable = !existingVariableIds.has(variable.id);
				const defaultNewValue = isNewVariable ? '' : undefined;

				// By default no value is stored remotely, so an empty string is returned.
				// For an existing variable, keep it untouched (`undefined`) so re-importing
				// doesn't overwrite the local value. For a brand-new variable, create it with
				// an empty value rather than leaving the column unset (which would insert `NULL`).
				const variableToUpsert = {
					...variable,
					value: variable.value === '' ? defaultNewValue : variable.value,
					project: variable.projectId ? { id: variable.projectId } : null,
				};

				await this.variablesRepository.upsert(variableToUpsert, ['id']);

				if (isNewVariable) {
					existingVariableIds.add(variable.id);
				}
			} catch (errorUpsert) {
				if (isUniqueConstraintError(errorUpsert as Error)) {
					this.logger.debug(`Variable ${variable.key} already exists, updating instead`);
					try {
						// The remote value is the sync placeholder (values are instance-local), so
						// adopting the variable by key must not blank the local value — same rule
						// as the same-id path above, which leaves existing values untouched.
						await this.variablesRepository.update(
							{ key: variable.key },
							{ ...variable, value: variable.value === '' ? undefined : variable.value },
						);
					} catch (errorUpdate) {
						this.logger.debug(`Failed to update variable ${variable.key}, skipping`);
						this.logger.debug((errorUpdate as Error).message);
					}
				}
			} finally {
				result.imported.push(variable.key);
			}
		}

		// add remaining overrides as new variables
		if (overriddenKeys.length > 0 && valueOverrides) {
			for (const key of overriddenKeys) {
				result.imported.push(key);
				const newVariable = this.variablesRepository.create({
					key,
					value: valueOverrides[key],
				});
				await this.variablesRepository.save(newVariable, { transaction: false });
			}
		}

		await this.variablesService.updateCache();

		return result;
	}

	async importVariablesFromWorkFolder(
		candidate: SourceControlledFile,
		valueOverrides?: {
			[key: string]: string;
		},
	) {
		let importedVariables;
		try {
			this.logger.debug(`Importing variables from file ${candidate.file}`);
			importedVariables = jsonParse<ExportableVariable[]>(
				await fsReadFile(candidate.file, { encoding: 'utf8' }),
				{ fallbackValue: [] },
			);
		} catch (e) {
			this.logger.error(`Failed to import tags from file ${candidate.file}`, { error: e });
			return;
		}

		return await this.importVariables(importedVariables, valueOverrides);
	}

	async importDataTablesFromWorkFolder(candidates: SourceControlledFile[], userId: string) {
		if (candidates.length === 0) {
			return;
		}

		// Get database type from the repository's connection
		const dbType = this.dataTableRepository.manager.connection.options.type;

		const result: {
			imported: string[];
			reconciliationFailures: Array<{ id: string; name: string }>;
		} = {
			imported: [],
			reconciliationFailures: [],
		};

		// Phase 1: Parse all data table files and resolve target projects upfront
		// so name collisions can be resolved before any imports happen.
		const parsedTables: Array<{
			dataTable: ExportableDataTable;
			candidate: SourceControlledFile;
			targetProjectId: string;
		}> = [];

		for (const candidate of candidates) {
			this.logger.debug(`Parsing data table from file ${candidate.file}`);
			let dataTable: ExportableDataTable;
			try {
				dataTable = jsonParse<ExportableDataTable>(
					await fsReadFile(candidate.file, { encoding: 'utf8' }),
				);
			} catch (error) {
				this.logger.error(`Failed to parse data table from file ${candidate.file}`, {
					error: ensureError(error),
				});
				continue;
			}

			if (!dataTable || typeof dataTable !== 'object' || !dataTable.id || !dataTable.name) {
				this.logger.warn(`Failed to parse data table from file ${candidate.file}`);
				continue;
			}

			if (!isValidDataTableId(dataTable.id)) {
				this.logger.warn(
					`Invalid data table ID "${dataTable.id}" in file ${candidate.file}. Skipping.`,
				);
				continue;
			}

			let targetProjectId: string;

			if (dataTable.ownedBy?.type === 'team') {
				const teamProject =
					(await this.projectRepository.findOne({
						where: { id: dataTable.ownedBy.teamId },
					})) ??
					(await this.createTeamProject({
						type: 'team',
						teamId: dataTable.ownedBy.teamId,
						teamName: dataTable.ownedBy.teamName,
					}));
				targetProjectId = teamProject.id;
			} else {
				targetProjectId = await this.resolveRemoteDataTableProjectId(dataTable.ownedBy, userId);
			}

			parsedTables.push({ dataTable, candidate, targetProjectId });
		}

		// Phase 2: Resolve name collisions (same (project, name), different id —
		// typically a delete+recreate upstream). A same-named table in the same
		// project is the same logical table: it adopts the incoming id, then the
		// regular import path below aligns the schema. A failed adoption degrades
		// to a per-table conflict so the rest of the pull proceeds.
		const importableTables: typeof parsedTables = [];
		for (const entry of parsedTables) {
			const { dataTable, targetProjectId } = entry;
			const localTable = await this.dataTableRepository.findOne({
				where: { name: dataTable.name, projectId: targetProjectId },
				relations: ['columns'],
			});
			if (localTable && localTable.id !== dataTable.id) {
				try {
					await this.adoptDataTableIdentity(localTable, dataTable, dbType);
				} catch (error) {
					this.logger.error(`Failed to reconcile data table ${dataTable.name}`, {
						error: ensureError(error),
					});
					result.reconciliationFailures.push({ id: dataTable.id, name: dataTable.name });
					continue;
				}
			}
			importableTables.push(entry);
		}

		// Phase 3: Import all data tables (no name collisions at this point)
		for (const { dataTable, candidate, targetProjectId } of importableTables) {
			try {
				this.logger.debug(`Importing data table from file ${candidate.file}`);

				const existingDataTable = await this.dataTableRepository.findOne({
					where: { id: dataTable.id },
					relations: ['columns'],
				});

				const isNewTable = !existingDataTable;

				// Upsert data table - preserve timestamps from file to avoid false "modified" detections
				await this.dataTableRepository.upsert(
					{
						id: dataTable.id,
						name: dataTable.name,
						projectId: targetProjectId,
						createdAt: dataTable.createdAt,
						updatedAt: dataTable.updatedAt,
					},
					['id'],
				);

				// Get existing columns for this table to handle deletions/updates
				const existingColumns = await this.dataTableColumnRepository.find({
					where: { dataTable: { id: dataTable.id } },
					select: ['id', 'name'],
				});
				const existingColumnIds = new Set(existingColumns.map((c) => c.id));
				const existingColumnNameMap = new Map(existingColumns.map((c) => [c.id, c.name]));
				const importedColumnIds = new Set(dataTable.columns.map((c) => c.id));

				// Wrap all DDL + metadata operations in a transaction
				await this.dataTableRepository.manager.transaction(async (trx) => {
					// Delete columns that no longer exist in the imported data
					const columnsToDelete = Array.from(existingColumnIds).filter(
						(id) => !importedColumnIds.has(id),
					);
					if (columnsToDelete.length > 0) {
						if (!isNewTable) {
							// Drop columns from physical table
							for (const columnId of columnsToDelete) {
								const columnName = existingColumnNameMap.get(columnId);
								if (columnName) {
									await this.dataTableDDLService.dropColumnFromTable(
										dataTable.id,
										columnName,
										dbType,
										trx,
									);
								}
							}
						}
						await trx.delete(DataTableColumn, { id: In(columnsToDelete) });
					}

					// Upsert columns
					const columnEntities = [];
					for (const column of dataTable.columns) {
						if (!isValidColumnName(column.name)) {
							this.logger.warn(
								`Invalid column name "${column.name}" in data table ${dataTable.name}. Skipping column.`,
							);
							continue;
						}

						if (!isValidDataTableColumnType(column.type)) {
							this.logger.warn(
								`Invalid column type "${column.type}" in data table ${dataTable.name}, column ${column.name}. Skipping column.`,
							);
							continue;
						}

						const columnEntity = await trx.save(DataTableColumn, {
							id: column.id,
							name: column.name,
							type: column.type,
							index: column.index,
							dataTable: { id: dataTable.id },
						});
						columnEntities.push(columnEntity);

						// Rename columns whose name changed (same ID, different name)
						if (!isNewTable && existingColumnIds.has(column.id)) {
							const oldName = existingColumnNameMap.get(column.id);
							if (oldName && oldName !== column.name) {
								await this.dataTableDDLService.renameColumn(
									dataTable.id,
									oldName,
									column.name,
									dbType,
									trx,
								);
							}
						}

						// Add new columns to existing physical table
						if (!isNewTable && !existingColumnIds.has(column.id)) {
							await this.dataTableDDLService.addColumn(dataTable.id, columnEntity, dbType, trx);
						}
					}

					// Create physical table for new data tables
					if (isNewTable) {
						await this.dataTableDDLService.createTableWithColumns(
							dataTable.id,
							columnEntities,
							trx,
						);
					}
				});

				result.imported.push(dataTable.name);
			} catch (error) {
				this.logger.error(`Failed to import data table ${candidate.name}`, {
					error: ensureError(error),
				});
			}
		}

		return result;
	}

	/**
	 * Resolves the local project a remote data table belongs to: the team id
	 * for team-owned tables, the owner's personal project for personal ones,
	 * falling back to the pulling user's personal project when the owner is
	 * unknown locally. The status service uses this for collision detection so
	 * the pull preview matches where the import will place the table.
	 */
	async resolveRemoteDataTableProjectId(
		ownedBy: DataTableResourceOwner | null,
		pullingUserId: string,
	): Promise<string> {
		if (ownedBy?.type === 'team') {
			return ownedBy.teamId;
		}
		if (ownedBy?.type === 'personal' && ownedBy.personalEmail) {
			const person = await this.personRepository.findByEmail(ownedBy.personalEmail);
			if (person) {
				return (await this.projectRepository.getPersonalProjectForUserOrFail(person.id)).id;
			}
			this.logger.debug(
				`User ${ownedBy.personalEmail} not found locally. Using pulling user's personal project as fallback.`,
			);
		}
		return (await this.projectRepository.getPersonalProjectForUserOrFail(pullingUserId)).id;
	}

	/**
	 * Re-keys a local data table (metadata and physical rows table) to the
	 * incoming id, preserving its rows, so the regular import path can then
	 * align the schema. Local columns adopt the incoming column id where
	 * `(name, type)` matches, so an identical recreate imports as a no-op.
	 *
	 * Idempotent as defense in depth: a retry that finds the physical table
	 * already renamed skips the rename and only completes the metadata swap,
	 * so a half-finished adoption cannot wedge the pull.
	 */
	private async adoptDataTableIdentity(
		localTable: DataTable,
		incoming: ExportableDataTable,
		dbType: DataSourceOptions['type'],
	) {
		this.logger.info(
			`Reconciling data table "${localTable.name}": adopting id ${incoming.id} (was ${localTable.id})`,
		);
		await this.dataTableRepository.manager.transaction(async (trx) => {
			const alreadyRenamed = await this.dataTableDDLService.tableExists(incoming.id, trx);
			if (!alreadyRenamed) {
				await this.dataTableDDLService.renameTable(localTable.id, incoming.id, dbType, trx);
			}
			// Spread the loaded entities so future scalar fields carry over
			// automatically; only the id (and the column FK) are re-keyed.
			const { columns: localColumns, ...localTableProps } = localTable;
			// The delete cascades to the old data_table_column rows
			await trx.delete(DataTable, { id: localTable.id });
			await trx.insert(DataTable, { ...localTableProps, id: incoming.id });
			const incomingIdByColumnKey = new Map(
				incoming.columns.map((c) => [getDataTableColumnKey(c), c.id]),
			);
			for (const column of localColumns) {
				await trx.insert(DataTableColumn, {
					...column,
					id: incomingIdByColumnKey.get(getDataTableColumnKey(column)) ?? column.id,
					dataTableId: incoming.id,
				});
			}
		});
		this.dataTableSizeValidator.reset();
	}

	/**
	 * Reads project files candidates from the work folder and imports them into the database.
	 *
	 * Only team projects are supported.
	 * Personal project are not supported because they are not stable across instances
	 * (different ids across instances).
	 *
	 * @param candidates - The project files to import
	 * @param pullingUserId - The ID of the user pulling the changes (will be assigned as project admin for new projects)
	 */
	async importTeamProjectsFromWorkFolder(
		candidates: SourceControlledFile[],
		pullingUserId: string,
	) {
		const importResults = [];
		const importedProjectIds: string[] = [];
		const importedVariableIds = new Set<string>();

		for (const candidate of candidates) {
			try {
				this.logger.debug(`Importing project file ${candidate.file}`);
				const project = jsonParse<ExportableProject>(
					await fsReadFile(candidate.file, { encoding: 'utf8' }),
				);

				// Ensure that only team owned projects are imported as we can't resolve owners for personal projects
				// This is a safety check as only team owned projects should be exported in the first place
				if (
					typeof project.owner !== 'object' ||
					project.owner.type !== 'team' ||
					project.owner.teamId !== project.id
				) {
					this.logger.warn(`Project ${project.id} has inconsistent owner data, skipping`);
					continue;
				}

				// Upsert team project with metadata only
				await this.projectRepository.upsert(
					{
						id: project.id,
						name: project.name,
						icon: project.icon,
						description: project.description,
						type: 'team',
					},
					['id'],
				);

				const existingProject = await this.projectRepository.findOne({
					where: { id: project.id },
				});

				// For newly created projects OR existing projects without an admin,
				// assign the pulling user as project admin
				const hasExistingAdmin =
					existingProject &&
					(await this.projectRelationRepository.findOne({
						where: { projectId: project.id, role: { slug: PROJECT_ADMIN_ROLE_SLUG } },
					}));

				if (!hasExistingAdmin) {
					await this.projectRelationRepository.save({
						projectId: project.id,
						userId: pullingUserId,
						role: { slug: PROJECT_ADMIN_ROLE_SLUG },
					});
					this.logger.debug(`Assigned user ${pullingUserId} as admin for project ${project.name}`);
				}

				await this.importVariables(
					project.variableStubs?.map((v) => ({ ...v, projectId: project.id })) ?? [],
				);

				importedProjectIds.push(project.id);
				project.variableStubs?.forEach((v) => importedVariableIds.add(v.id));

				this.logger.info(`Imported team project: ${project.name}`);
				importResults.push({
					id: project.id,
					name: project.name,
				});
			} catch (error) {
				const errorMessage = ensureError(error);
				this.logger.error(`Failed to import project from file ${candidate.file}`, {
					error: errorMessage,
				});
			}
		}

		// Prune after all imports so a variable moved between projects survives in any file order.
		for (const id of importedProjectIds) {
			try {
				const currentProjectVariables = await this.variablesRepository.find({
					where: { project: { id } },
				});
				const deletedVariables = currentProjectVariables.filter(
					(v) => !importedVariableIds.has(v.id),
				);
				await this.variablesService.deleteByIds(deletedVariables.map((v) => v.id));
			} catch (error) {
				const errorMessage = ensureError(error);
				this.logger.error(`Failed to prune variables of project ${id}`, {
					error: errorMessage,
				});
			}
		}

		return importResults;
	}

	async deleteWorkflowsNotInWorkfolder(user: User, candidates: SourceControlledFile[]) {
		for (const candidate of candidates) {
			try {
				await this.unpublishBeforeDelete(candidate.id, user);
				await this.workflowService.delete(user, candidate.id, true);
			} catch (error) {
				throw this.deletionError('workflow', [candidate], error);
			}
		}
	}

	async deleteCredentialsNotInWorkfolder(user: User, candidates: SourceControlledFile[]) {
		for (const candidate of candidates) {
			const deleted = await this.credentialsService.delete(user, candidate.id, {
				includeInstanceCredentials: true,
			});
			// A project deleted by an earlier pull can leave a credential without an owner,
			// which `delete()` cannot find.
			if (!deleted) await this.credentialsService.deleteUnowned(user, candidate.id);
		}
	}

	async deleteVariablesNotInWorkfolder(candidates: SourceControlledFile[]) {
		for (const candidate of candidates) {
			await this.variablesService.delete(candidate.id);
		}
	}

	async deleteDataTablesNotInWorkFolder(candidates: SourceControlledFile[]) {
		if (candidates.length === 0) {
			return;
		}

		for (const candidate of candidates) {
			await this.dataTableRepository.deleteDataTable(candidate.id);
		}
	}

	async deleteTagsNotInWorkfolder(candidates: SourceControlledFile[]) {
		for (const candidate of candidates) {
			await this.tagService.delete(candidate.id);
		}
	}

	async deleteFoldersNotInWorkfolder(candidates: SourceControlledFile[]) {
		if (candidates.length === 0) {
			return;
		}
		const candidateIds = candidates.map((c) => c.id);

		try {
			// Deleting a folder cascades to its subfolders and any workflows still
			// inside the hierarchy, so those workflows must be prepared first.
			const folderIds = [...candidateIds];
			for (const folderId of candidateIds) {
				folderIds.push(...(await this.folderRepository.getAllFolderIdsInHierarchy(folderId)));
			}
			const workflows = await this.workflowRepository.find({
				select: ['id'],
				where: { parentFolder: { id: In(folderIds) } },
			});
			const cascadedWorkflowIds = await this.deactivateWorkflowsAndHardDeleteExecutions(
				workflows.map((workflow) => workflow.id),
			);

			await this.deleteWithCallerAllowlistPurge(async (trx) => {
				await trx.delete(Folder, { id: In(candidateIds), resourceType: 'workflow' });
			});

			await this.sweepAfterWorkflowCascade(cascadedWorkflowIds);
		} catch (error) {
			throw this.deletionError('folder', candidates, error);
		}
	}

	async deleteTeamProjectsNotInWorkfolder(
		user: User,
		candidates: SourceControlledFile[],
		credentialsInWorkfolder: SourceControlledFile[],
	) {
		if (candidates.length === 0) {
			return;
		}
		const candidateIds = candidates.map((c) => c.id);

		try {
			// Deleting a project removes its `shared_credentials` rows but keeps the credentials.
			// A credential without an owner row cannot be found or deleted later, so delete them first.
			const ownedCredentials =
				await this.sharedCredentialsRepository.findOwnedCredentialsByProjects(candidateIds);
			const credentialIdsInWorkfolder = new Set(credentialsInWorkfolder.map((c) => c.id));
			for (const credential of ownedCredentials) {
				// The work folder moved this credential to another project, but its import was
				// skipped (e.g. blocked by policy). Git has no secret values, so keep the local ones:
				// a later pull can still give the credential its new owner.
				if (credentialIdsInWorkfolder.has(credential.id)) {
					this.logger.warn(
						`Keeping credential ${credential.id} of deleted project: it was not imported into its new project`,
					);
					continue;
				}
				await this.credentialsService.delete(user, credential.id);
			}

			// Deleting a project cascades to its folders and workflows. Workflows are
			// normally deleted individually before this point, but any still owned by
			// the project (e.g. skipped for lack of permission) must be prepared for
			// deletion via the cascade.
			const ownedWorkflows = await this.sharedWorkflowRepository.find({
				select: ['workflowId'],
				where: { projectId: In(candidateIds), role: 'workflow:owner' },
			});
			const cascadedWorkflowIds = await this.deactivateWorkflowsAndHardDeleteExecutions(
				ownedWorkflows.map((sw) => sw.workflowId),
			);

			await this.deleteWithCallerAllowlistPurge(async (trx) => {
				await trx.delete(Project, { id: In(candidateIds) });
			});

			await this.sweepAfterWorkflowCascade(cascadedWorkflowIds);
		} catch (error) {
			throw this.deletionError('project', candidates, error);
		}
	}

	/**
	 * Unpublish the given workflows and hard-delete all their executions.
	 * To be called right before the workflows are removed via FK cascade
	 * (project/folder deletion): without it, the cascade can hit a DB statement
	 * timeout on large execution histories, published workflows would keep
	 * their triggers registered, and the RESTRICT FK from the published-version
	 * mapping would reject the cascade outright.
	 *
	 * Not using `WorkflowService.delete` here: it only deletes workflows the
	 * pulling user holds `workflow:delete` on, and the pull already ran it for
	 * those (see `deleteWorkflowsNotInWorkfolder`). Any workflow still standing
	 * was skipped by that permission check, yet the FK cascade below deletes it
	 * regardless — so we do the physical cleanup directly beforehand. The
	 * `beforeWorkflowDeleted` mutation hook fires here so modules can run their
	 * pre-delete side effects (e.g. closing open review requests), and the
	 * caller fires `afterWorkflowsDeleted` once the cascade has run (see
	 * {@link sweepAfterWorkflowCascade}) — but external hooks
	 * (`workflow.delete`/`workflow.afterDelete`) and the `workflow-deleted`
	 * event still don't fire, a pre-existing gap for any cascade-deleted
	 * workflow.
	 *
	 * REVIEW(question): should we instead extract the permission-free part of
	 * `WorkflowService.delete` (deactivate + drain + delete row + hooks/events)
	 * into an internal method and call it here? That would restore full
	 * hook/event parity, at the cost of refactoring a hot service for this
	 * edge path.
	 */
	private async deactivateWorkflowsAndHardDeleteExecutions(workflowIds: string[]) {
		const workflows: WorkflowEntity[] = [];
		for (const workflowId of workflowIds) {
			const workflow = await this.workflowRepository.findOne({
				select: ['id', 'activeVersionId'],
				where: { id: workflowId },
			});
			if (workflow) workflows.push(workflow);
		}

		// Capture-only, before any destructive teardown, while the rows the deletes
		// will cascade away still exist. A pull is a system mutation: no acting user.
		for (const workflow of workflows) {
			await this.workflowMutationHooks.beforeWorkflowDeleted(workflow.id, null);
		}

		for (const workflow of workflows) {
			if (workflow.activeVersionId !== null) {
				await this.workflowService.deactivateWorkflowAsSystem(workflow.id, 'source-control-pull');
			}
			await this.waitForUnpublishToSettle(workflow.id);
			await this.executionPersistence.hardDeleteByWorkflowId(workflow.id);
		}

		return workflows.map((workflow) => workflow.id);
	}

	/**
	 * Unpublish a workflow on behalf of the pulling user and wait until the
	 * teardown has settled, so the following `WorkflowService.delete` is not
	 * refused for a workflow that is published or still unpublishing.
	 */
	private async unpublishBeforeDelete(workflowId: string, user: User) {
		// Same check as `WorkflowService.delete`: a workflow the user cannot delete is
		// skipped there, so it must keep its publication state here too.
		const deletable = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:delete',
		]);
		if (!deletable) return;

		await this.workflowService.deactivateWorkflow(user, workflowId);
		await this.waitForUnpublishToSettle(workflowId);
	}

	/**
	 * With the publication service, unpublishing clears `activeVersionId` at once
	 * but tears the triggers down through the outbox, which removes the
	 * published-version mapping only once that succeeded. The mapping's FK to the
	 * workflow row is RESTRICT, so the row cannot go before the mapping does.
	 * On the legacy path the mapping never exists and this returns immediately.
	 */
	private async waitForUnpublishToSettle(workflowId: string) {
		const deadline = Date.now() + UNPUBLISH_SETTLE_TIMEOUT_MS;
		while (
			(await this.workflowPublishedVersionRepository.getPublishedVersionId(workflowId)) !== null
		) {
			if (Date.now() >= deadline) {
				throw new OperationalError(
					`Timed out waiting for workflow "${workflowId}" to unpublish before deletion`,
				);
			}
			await sleep(UNPUBLISH_SETTLE_POLL_INTERVAL_MS);
		}
	}

	/**
	 * Fire `afterWorkflowsDeleted` once the folder/project row delete has
	 * cascaded the given workflows away, mirroring `WorkflowService.delete`:
	 * the sweep behind the hook closes review requests opened after the
	 * pre-delete hooks ran and now left without a workflow.
	 */
	private async sweepAfterWorkflowCascade(cascadedWorkflowIds: string[]) {
		if (cascadedWorkflowIds.length === 0) return;
		await this.workflowMutationHooks.afterWorkflowsDeleted(cascadedWorkflowIds);
	}

	/**
	 * Run a folder/project row delete and drop every id left without a row from the `callerIds`
	 * allowlists, in one transaction, so no new workflow can take a freed id first.
	 */
	private async deleteWithCallerAllowlistPurge(deleteRows: (trx: EntityManager) => Promise<void>) {
		await this.workflowRepository.runInTransaction({}, async (trx, ctx) => {
			await deleteRows(trx);
			// Purge by what is gone rather than by the ids collected before the delete: the cascade
			// also removes a workflow moved into a deleted folder since.
			await this.workflowRepository.removeMissingFromCallerAllowlists(ctx);
		});
	}

	/** Contextual error for a failed deletion during pull, so the operator learns which resource to look at. */
	private deletionError(
		type: 'workflow' | 'folder' | 'project',
		candidates: SourceControlledFile[],
		error: unknown,
	) {
		const maxListed = 10; // keep the message readable when a pull deletes many resources
		const resources = candidates
			.slice(0, maxListed)
			.map((c) => `"${c.name}" (${c.id})`)
			.join(', ');
		const overflow =
			candidates.length > maxListed ? ` and ${candidates.length - maxListed} more` : '';
		const message = `Failed to delete ${type}(s) ${resources}${overflow} while pulling from source control: ${ensureError(error).message}`;
		// report centrally: the controller rewraps this as a 4xx, which would
		// otherwise hide an unexpected server-side failure from monitoring
		this.errorReporter.error(ensureError(error), { extra: { message } });
		return new UnexpectedError(message, { cause: error });
	}

	private async resolveTargetOwnerProject(
		remoteOwner: RemoteResourceOwner | null | undefined,
		fallbackProject: Project,
	): Promise<Project> {
		const targetOwnerProject = await this.findOwnerProjectInLocalDb(remoteOwner ?? undefined);
		if (targetOwnerProject) return targetOwnerProject;

		const isSharedResource =
			remoteOwner && typeof remoteOwner !== 'string' && remoteOwner.type === 'team';
		return isSharedResource ? await this.createTeamProject(remoteOwner) : fallbackProject;
	}

	/** Read-only twin of `resolveTargetOwnerProject`: the pull creates a missing team project with the team id. */
	private async findTargetOwnerProjectId(
		remoteOwner: RemoteResourceOwner | null | undefined,
		fallbackProjectId: string,
	): Promise<string> {
		const project = await this.findOwnerProjectInLocalDb(remoteOwner ?? undefined);
		if (project) return project.id;

		const isSharedResource =
			remoteOwner && typeof remoteOwner !== 'string' && remoteOwner.type === 'team';
		return isSharedResource ? remoteOwner.teamId : fallbackProjectId;
	}

	private async findOwnerProjectInLocalDb(owner: RemoteResourceOwner | IWorkflowToImport['owner']) {
		if (!owner) {
			return null;
		}

		if (typeof owner === 'string' || owner.type === 'personal') {
			const email = typeof owner === 'string' ? owner : owner.personalEmail;
			// A lookup with no email matches any person. The caller falls back to the puller.
			if (!email) return null;
			const person = await this.personRepository.findByEmail(email);

			if (!person) {
				return null;
			}

			return await this.projectRepository.getPersonalProjectForUserOrFail(person.id);
		} else if (owner.type === 'team') {
			return await this.projectRepository.findOne({
				where: { id: owner.teamId },
			});
		}

		assertNever(owner);

		const errorOwner = owner as RemoteResourceOwner;
		throw new UnexpectedError(
			`Unknown resource owner type "${
				typeof errorOwner !== 'string' ? errorOwner.type : 'UNKNOWN'
			}" found when finding owner project`,
		);
	}

	private async createTeamProject(owner: TeamResourceOwner) {
		let teamProject: Project | null = null;

		try {
			teamProject = await this.projectRepository.save(
				this.projectRepository.create({
					id: owner.teamId,
					name: owner.teamName,
					type: 'team',
				}),
			);
		} catch (error) {
			// Workaround to handle the race condition where another worker created the project
			// between our check and insert
			teamProject = await this.projectRepository.findOne({
				where: { id: owner.teamId },
			});

			if (!teamProject) {
				throw error;
			}
		}

		return teamProject;
	}

	/**
	 * Picks the versionId that the import saves under. Usually it is the one from the file.
	 *
	 * The exception: the file changes the engine but keeps the versionId of the published
	 * version, and this pull does not publish. Then the pulled content gets a draft
	 * versionId, so production keeps its engine until someone publishes.
	 */
	private async resolveImportVersionId({
		existingWorkflow,
		importedWorkflow,
		pulledVersionId,
		shouldPublishAfterImport,
	}: ImportVersionIdOptions): Promise<string> {
		const staysPublishedOnPulledVersion =
			!shouldPublishAfterImport && importedWorkflow.activeVersionId === pulledVersionId;
		if (!existingWorkflow || !staysPublishedOnPulledVersion) return pulledVersionId;

		const publishedVersion = await this.workflowHistoryService.findVersion(
			existingWorkflow.id,
			pulledVersionId,
		);
		if (
			!publishedVersion ||
			versionedSettingsEqual(publishedVersion.settings, importedWorkflow.settings)
		) {
			return pulledVersionId;
		}

		return await this.findOrMintDraftVersionId(existingWorkflow, pulledVersionId, importedWorkflow);
	}

	private async findOrMintDraftVersionId(
		existingWorkflow: WorkflowEntity,
		pulledVersionId: string,
		pulledContent: Pick<IWorkflowToImport, 'nodes' | 'connections' | 'nodeGroups' | 'settings'>,
	): Promise<string> {
		if (existingWorkflow.versionId && existingWorkflow.versionId !== pulledVersionId) {
			// Pulling the same file again reuses the draft from the first pull
			const draft = await this.workflowHistoryService.findVersion(
				existingWorkflow.id,
				existingWorkflow.versionId,
			);
			const draftHasPulledContent =
				!!draft &&
				isEqual(draft.nodes, pulledContent.nodes) &&
				isEqual(draft.connections, pulledContent.connections) &&
				isEqual(draft.nodeGroups, pulledContent.nodeGroups) &&
				versionedSettingsEqual(draft.settings, pulledContent.settings);

			if (draftHasPulledContent) {
				return draft.versionId;
			}
		}

		return uuid();
	}

	/**
	 * Saves changed content under a draft versionId when the workflow stays live on the pulled
	 * versionId after a deferred unpublish or post-upsert import failure.
	 * Returns the error message if saving the draft history or updating the workflow version fails.
	 */
	private async saveDeferredDraftHistory(
		deferredHistory: DeferredWorkflowHistory,
		userId: string,
	): Promise<string | undefined> {
		const { existingWorkflow, historyData } = deferredHistory;
		const {
			id,
			versionId: pulledVersionId,
			nodes,
			connections,
			nodeGroups,
			settings,
		} = historyData;

		try {
			const publishedVersion = await this.workflowHistoryService.findVersion(id, pulledVersionId);
			if (!publishedVersion) {
				await this.saveOrUpdateWorkflowHistory(historyData, userId, { propagateErrors: true });
				return undefined;
			}

			const publishedContentMatches =
				isEqual(publishedVersion.nodes, nodes) &&
				isEqual(publishedVersion.connections, connections) &&
				isEqual(publishedVersion.nodeGroups, nodeGroups) &&
				versionedSettingsEqual(publishedVersion.settings, settings);
			if (publishedContentMatches) return undefined;

			const draftVersionId = await this.findOrMintDraftVersionId(
				existingWorkflow,
				pulledVersionId,
				historyData,
			);

			await this.saveOrUpdateWorkflowHistory(
				{ ...historyData, versionId: draftVersionId },
				userId,
				{ propagateErrors: true },
			);
			await this.workflowRepository.update(id, { versionId: draftVersionId });
			return undefined;
		} catch (error) {
			const e = ensureError(error);
			this.logger.error(`Failed to save draft workflow history for workflow ${id}`, {
				error: e,
			});
			return e.message;
		}
	}

	/**
	 * Saves or updates workflow version history during import.
	 * - If versionId is new: Creates new history record
	 * - If versionId exists with different nodes/connections: Updates existing record
	 * - If versionId exists with same content: No action
	 */
	private async saveOrUpdateWorkflowHistory(
		importedWorkflow: WorkflowHistoryInput,
		userId: string,
		options?: { propagateErrors?: boolean },
	): Promise<void> {
		const { versionId, nodes, connections, nodeGroups, settings, id } = importedWorkflow;

		// Fetch user for author info
		const user = await this.userRepository.findOne({ where: { id: userId } });
		const authors = user ? `import by ${accountFullName(user)}` : 'import';

		const existingVersion = await this.workflowHistoryService.findVersion(id, versionId);

		if (existingVersion) {
			// Check if workflow content changed
			const nodesChanged = !isEqual(existingVersion.nodes, nodes);
			const connectionsChanged = !isEqual(existingVersion.connections, connections);
			const nodeGroupsChanged = !isEqual(existingVersion.nodeGroups, nodeGroups);
			const settingsChanged = !versionedSettingsEqual(existingVersion.settings, settings);

			if (nodesChanged || connectionsChanged || nodeGroupsChanged) {
				await this.workflowHistoryService.updateVersion(id, versionId, {
					nodes,
					connections,
					nodeGroups,
					settings: pickVersionedSettings(settings),
					authors,
				});
			} else if (settingsChanged) {
				await this.workflowHistoryService.updateVersion(id, versionId, {
					settings: pickVersionedSettings(settings),
				});
			}
		} else {
			// Create new version history record
			if (options?.propagateErrors) {
				await this.workflowHistoryService.saveVersion(
					authors,
					{ versionId, nodes, connections, nodeGroups, settings },
					id,
					false,
					undefined,
					undefined,
					undefined,
					{ propagateErrors: true },
				);
			} else {
				await this.workflowHistoryService.saveVersion(
					authors,
					{ versionId, nodes, connections, nodeGroups, settings },
					id,
				);
			}
		}
	}

	/**
	 * Prepares the publish state for importing a workflow.
	 * Determines if auto-publish should occur, handles unpublishing if needed,
	 * and resolves the final publish status for the workflow upsert.
	 *
	 * @param existingWorkflow - The existing workflow entity, if it exists
	 * @param importedWorkflow - The workflow being imported (mutated by this method)
	 * @param versionId - The version the import publishes
	 * @param autoPublish - The auto-publish mode
	 * @param userId - The ID of the user performing the import
	 * @returns Object indicating whether to publish after import and any activation error
	 */
	private async preparePublishStateForImport(
		existingWorkflow: WorkflowEntity | undefined,
		importedWorkflow: IWorkflowToImport,
		versionId: string,
		autoPublish: AutoPublishMode,
		userId: string,
	): Promise<{
		shouldPublishAfterImport: boolean;
		shouldUnpublishBeforePublish: boolean;
		publishingError?: string;
		publishingErrorDetails?: WorkflowPublishBlockedDetails;
	}> {
		const shouldAutoPublishRemote = this.shouldAutoPublishWorkflow(
			existingWorkflow,
			importedWorkflow,
			autoPublish,
		);

		const isLocalPublished = !!existingWorkflow?.activeVersionId;
		const isRemoteArchived = !!importedWorkflow.isArchived;

		const mustUnpublishLocal = this.mustUnpublishLocalWorkflow(
			isLocalPublished,
			isRemoteArchived,
			shouldAutoPublishRemote,
		);

		let unpublishedLocal = false;
		let publishingError: string | undefined;
		let publishingErrorDetails: WorkflowPublishBlockedDetails | undefined;
		if (mustUnpublishLocal && shouldAutoPublishRemote && existingWorkflow) {
			try {
				await this.workflowPublishGuard.assertCanPublish(existingWorkflow.id, {
					versionId,
					fromSourceControlPull: true,
				});
			} catch (error) {
				if (!(error instanceof WorkflowPublishBlockedError)) throw error;

				publishingError = error.message;
				publishingErrorDetails = error.details;
			}
		}

		// Defer unpublishing live workflows scheduled for auto-publish until right before
		// each publish attempt so cyclic peers and sub-workflows stay active until then.
		const deferUnpublishToPublishPhase =
			mustUnpublishLocal &&
			shouldAutoPublishRemote &&
			!publishingErrorDetails &&
			!existingWorkflow?.isArchived;

		const mustUnpublishBeforeImport = mustUnpublishLocal && !deferUnpublishToPublishPhase;

		if (mustUnpublishBeforeImport && existingWorkflow && !publishingErrorDetails) {
			unpublishedLocal = await this.unpublishWorkflow(existingWorkflow.id, userId);
			if (!unpublishedLocal) {
				publishingError = 'Failed to unpublish workflow before import';
			}
		}

		const shouldPublishAfterImport =
			!publishingErrorDetails &&
			shouldAutoPublishRemote &&
			(!mustUnpublishBeforeImport || unpublishedLocal);

		this.resolvePublishedStatus(
			importedWorkflow,
			existingWorkflow,
			mustUnpublishBeforeImport,
			unpublishedLocal,
		);

		return {
			shouldPublishAfterImport,
			shouldUnpublishBeforePublish: deferUnpublishToPublishPhase,
			publishingError,
			publishingErrorDetails,
		};
	}

	/**
	 * Resolves the publish status for the upsert of the imported workflow.
	 * Preserves the existing active version unless the workflow was unpublished before import
	 * or is locally archived.
	 * @param importedWorkflow The imported workflow.
	 * @param existingWorkflow The existing workflow entity, if it exists.
	 * @param mustUnpublishBeforeImport Whether the local workflow must be unpublished before upsert.
	 * @param unpublishedLocal Whether the local workflow was unpublished.
	 */
	private resolvePublishedStatus(
		// Note: Workflow's active status is not saved in the remote workflow files,
		// and the field is missing despite IWorkflowToImport having it typed as boolean.
		importedWorkflow: IWorkflowToImport,
		existingWorkflow: WorkflowEntity | undefined,
		mustUnpublishBeforeImport: boolean,
		unpublishedLocal: boolean,
	) {
		const existingWorkflowActiveVersionId = existingWorkflow?.activeVersionId;
		const isExistingArchived = !!existingWorkflow?.isArchived;

		const shouldPreserve =
			!isExistingArchived &&
			!!existingWorkflowActiveVersionId &&
			(!mustUnpublishBeforeImport || !unpublishedLocal);

		if (shouldPreserve) {
			importedWorkflow.active = !!existingWorkflowActiveVersionId;
			importedWorkflow.activeVersionId = existingWorkflowActiveVersionId;
		} else {
			importedWorkflow.active = false;
			importedWorkflow.activeVersionId = null;
		}
	}
}
