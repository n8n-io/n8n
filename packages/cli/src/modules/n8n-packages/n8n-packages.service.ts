import { getN8nVersion, ModuleRegistry } from '@n8n/backend-common';
import { EventService, loginOf } from '@n8n/backend-services';
import { Container, Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { BadRequestError, ForbiddenError } from '@n8n/errors';

import { isAgentSkillPromotionsEnabled } from './agent-skill-promotions-flag';
import { emptyImportResult } from './engine/import-result';
import { assertPackageImportApiKeyScopes, packageImportScopes } from './engine/import-gates';
import { emitPackageImportedEvent, type ImportOutcome } from './engine/import-telemetry';
import { N8nPackageParser } from './engine/n8n-package-parser';
import { ProjectPackageImporter, type PackageImportPlan } from './engine/project-package-importer';
import { WorkflowPackageImporter } from './engine/workflow-package-importer';
import type { AgentSelectionExportResult } from './entities/agent/agent-export.types';
import {
	AgentSelectionExporter,
	withoutSkillPins,
} from './entities/agent/agent-selection.exporter';
import { CredentialExporter } from './entities/credential/credential.exporter';
import { CustomFieldExporter } from './entities/custom-field/custom-field.exporter';
import { DataTableExporter } from './entities/data-table/data-table.exporter';
import {
	folderPolicyRejection,
	resolveFolderConflictPolicy,
} from './entities/folder/folder-conflict-policy';
import { FolderExporter } from './entities/folder/folder.exporter';
import { PreferenceExporter } from './entities/preference/preference.exporter';
import { ProjectExporter } from './entities/project/project.exporter';
import { mergeRequirements } from './entities/requirements.types';
import { TagExporter } from './entities/tag/tag.exporter';
import { VariableExporter } from './entities/variable/variable.exporter';
import { collectNodeTypeUsage } from './entities/workflow/node-type-usage';
import { assertStaticSubWorkflowsIncluded } from './entities/workflow/static-sub-workflow-requirements';
import {
	AutoIncludedWorkflowResolver,
	type WorkflowExportSeed,
} from './entities/workflow/auto-included-workflow-resolver';
import {
	AutoIncludedWorkflowExporter,
	type AutoIncludedWorkflowExportResult,
} from './entities/workflow/auto-included-workflow.exporter';
import { WorkflowDependencyResolver } from './entities/workflow/workflow-dependency-resolver';
import { WorkflowRequirementExporter } from './entities/workflow/workflow-requirement.exporter';
import { WorkflowExporter } from './entities/workflow/workflow.exporter';
import { DirectoryPackageReader } from './io/directory/directory-package-reader';
import { DirectoryPackageWriter } from './io/directory/directory-package-writer';
import { formatEntityFile } from './io/entity-file-format';
import type { PackageReader } from './io/package-reader';
import type { PackageWriter } from './io/package-writer';
import { TarPackageReader } from './io/tar/tar-package-reader';
import { TarPackageWriter } from './io/tar/tar-package-writer';
import { PackageImportConfig } from './n8n-packages.config';
import {
	CredentialConflictPolicy,
	CredentialExportPolicy,
	DataTableSchemaConflictPolicy,
	ExportDependencyPolicy,
	ExportVersionPolicy,
	OverwriteDeletionPolicy,
	ProjectConflictPolicy,
	LayoutConflictPolicy,
	TagConflictPolicy,
	ImportConflictPolicy,
	WorkflowIdPolicy,
	WorkflowPublishingPolicy,
	type ExportPackageRequest,
	type ExportPackageDirectoryResult,
	type ExportPackageResult,
	type ExportPackageSummary,
	type ImportPackageRequest,
	type ImportPackageSelectionRequest,
	type ImportPlanMode,
	type ImportRequest,
	type ImportResult,
	type ImportSelection,
	type ImportSelectionRequest,
	type PackageImportSource,
	type PromotionLayoutProperties,
	type ResolvedImportPackageRequest,
	type ResolvedImportRequest,
} from './n8n-packages.types';
import { compactRequirements } from './spec/compact-requirements';
import {
	CUSTOM_FIELDS_FILE,
	EXTENDED_FORMAT_VERSION,
	FORMAT_VERSION,
	SKILL_SNAPSHOT_FORMAT_VERSION,
} from './spec/constants';
import {
	packageManifestSchema,
	type ManifestEntry,
	type PackageManifest,
} from './spec/manifest.schema';

interface WrittenExport {
	manifest: PackageManifest;
	counts: ExportPackageSummary['counts'];
	agentIds: string[];
	workflowIds: string[];
	folderIds: string[];
	projectIds: string[];
	credentialExportPolicy: CredentialExportPolicy;
	includeArchived: boolean;
}

type DirectoryProjectPackage =
	| { status: 'empty'; result: ImportResult }
	| { status: 'project'; reader: PackageReader; manifest: PackageManifest };

/**
 * A cherry-pick import acts only on its selection, so most policies are fixed here. Deletion mode is
 * left to the caller (`overwriteDeletionPolicy`): promotion passes `hard-delete` for diff convergence,
 * while the public selection import defaults to the safe `archive`. The caller also sets
 * `dataTableSchemaConflictPolicy`, which defaults to `fail`, `tagConflictPolicy`, which defaults to
 * `skip`, `credentialConflictPolicy`, which defaults to `keep-existing`, `layoutConflictPolicy`,
 * which defaults to `fail`, and `publishingPolicy`, which defaults to `match-source`.
 */
const CHERRY_PICK_IMPORT_POLICY = {
	projectConflictPolicy: 'merge',
	folderConflictPolicy: 'merge',
	missingNodeTypeMode: 'fail',
	credentialMatchingMode: 'id-only',
	credentialMissingMode: 'must-preexist',
	dataTableMatchingMode: 'by-id',
	dataTableMissingMode: 'create',
	variableMissingMode: 'must-preexist',
	variableConflictPolicy: 'keep-existing',
	tagMissingMode: 'create',
} as const satisfies Omit<
	ResolvedImportRequest,
	| 'user'
	| 'projectId'
	| 'folderId'
	| 'apiKeyScopes'
	| 'publicApi'
	| 'bindings'
	| 'selection'
	| 'overwriteDeletionPolicy'
	| 'conflictPolicy'
	| 'idPolicy'
	| 'dataTableSchemaConflictPolicy'
	| 'tagConflictPolicy'
	| 'credentialConflictPolicy'
	| 'layoutConflictPolicy'
	| 'publishingPolicy'
>;

/**
 * Removes the option that lets an import leave a credential unresolved. Only promotions set it,
 * through `planPackage` and `planPackageSelection`. The public request types refuse the option.
 * This removal covers a caller that the compiler does not check.
 */
function withoutUnresolvedCredentials<T extends { allowUnresolvedCredentialIds?: unknown }>(
	request: T,
): Omit<T, 'allowUnresolvedCredentialIds'> {
	const { allowUnresolvedCredentialIds: _, ...rest } = request;
	return rest;
}

@Service()
export class N8nPackagesService {
	constructor(
		private readonly projectExporter: ProjectExporter,
		private readonly preferenceExporter: PreferenceExporter,
		private readonly workflowExporter: WorkflowExporter,
		private readonly folderExporter: FolderExporter,
		private readonly credentialExporter: CredentialExporter,
		private readonly dataTableExporter: DataTableExporter,
		private readonly variableExporter: VariableExporter,
		private readonly tagExporter: TagExporter,
		private readonly customFieldExporter: CustomFieldExporter,
		private readonly instanceSettings: InstanceSettings,
		private readonly packageParser: N8nPackageParser,
		private readonly packageImportConfig: PackageImportConfig,
		private readonly projectPackageImporter: ProjectPackageImporter,
		private readonly workflowPackageImporter: WorkflowPackageImporter,
		private readonly eventService: EventService,
		private readonly workflowRequirementExporter: WorkflowRequirementExporter,
		private readonly workflowDependencyResolver: WorkflowDependencyResolver,
		private readonly autoIncludedWorkflowResolver: AutoIncludedWorkflowResolver,
		private readonly autoIncludedWorkflowExporter: AutoIncludedWorkflowExporter,
		private readonly agentSelectionExporter: AgentSelectionExporter,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	async exportPackage(request: ExportPackageRequest): Promise<ExportPackageResult> {
		const writer = new TarPackageWriter();
		const result = await this.writeExport(writer, request);
		const stream = writer.finalize();

		// This event represents a user-facing archive export, not an internal directory write.
		this.eventService.emit('n8n-package-exported', {
			user: request.user,
			...(result.agentIds.length ? { agentIds: result.agentIds } : {}),
			...(result.workflowIds.length ? { workflowIds: result.workflowIds } : {}),
			...(result.folderIds.length ? { folderIds: result.folderIds } : {}),
			...(result.projectIds.length ? { projectIds: result.projectIds } : {}),
			counts: {
				agents: result.counts.agents,
				workflows: result.counts.workflows,
				folders: result.counts.folders,
				credentials: result.counts.credentials,
				dataTables: result.counts.dataTables,
				variables: result.counts.variables,
				tags: result.counts.tags,
				...(result.counts.skills !== undefined ? { skills: result.counts.skills } : {}),
			},
			credentialExportPolicy: result.credentialExportPolicy,
			includeArchived: result.includeArchived,
			...loginOf(request.ctx),
		});

		return { stream, counts: result.counts };
	}

	/**
	 * Exports the same n8n-packages layout as {@link exportPackage}, but as loose
	 * files on disk (the unzipped format) under `target.targetDir` instead of a tar
	 * stream. Reuses the full export orchestration; only the writer differs.
	 */
	async exportPackageToDirectory(
		request: ExportPackageRequest,
		target: { targetDir: string },
	): Promise<ExportPackageDirectoryResult> {
		const writer = new DirectoryPackageWriter(target.targetDir);
		const result = await this.exportPackageToWriter(request, writer);
		await writer.finalize();
		return { counts: result.counts, manifest: result.manifest };
	}

	async exportPackageToWriter(
		request: ExportPackageRequest,
		writer: PackageWriter,
	): Promise<ExportPackageSummary & { manifest: PackageManifest }> {
		const { manifest, counts } = await this.writeExport(writer, request);
		return { manifest, counts };
	}

	private async writeExport(
		writer: PackageWriter,
		request: ExportPackageRequest,
	): Promise<WrittenExport> {
		const dependencyPolicy = request.dependencyPolicy ?? ExportDependencyPolicy.Fail;
		const isReferenceOnly = dependencyPolicy === ExportDependencyPolicy.ReferenceOnly;

		const includeTags = request.includeTags ?? true;
		const includeCustomFieldUserValues = request.includeCustomFieldUserValues ?? false;
		const versionPolicy = request.versionPolicy ?? ExportVersionPolicy.Latest;
		const credentialExportPolicy =
			request.credentialExportPolicy ?? CredentialExportPolicy.ExpressionValuesOnly;
		const includeArchived = request.includeArchived ?? false;

		const selectedSkillIds = [...new Set(request.skillIds ?? [])];
		if (request.includeSkills && !request.projectIds?.length) {
			throw new BadRequestError('includeSkills requires at least one project ID.');
		}
		if (request.includeSkillAvailability && !isAgentSkillPromotionsEnabled()) {
			throw new BadRequestError('includeSkillAvailability is not available on this instance.');
		}
		const exportProjectSkills = request.includeSkills && request.projectIds?.length;
		const hasSkillSelection = selectedSkillIds.length > 0 || Boolean(exportProjectSkills);
		if (hasSkillSelection) {
			const { SkillAccessService, SkillService, SkillsGate } = await import('../skills/index.js');
			if (!Container.get(SkillsGate).isEnabled) {
				throw new BadRequestError(
					'Skills are unavailable. The requested export cannot be completed.',
				);
			}
			if (exportProjectSkills) {
				const canRead = await Container.get(SkillAccessService).accessCheck(request.user, 'read');
				if (request.projectIds?.some((projectId) => !canRead({ projectId }))) {
					throw new ForbiddenError(
						'You do not have permission to export Skills from every selected project.',
					);
				}
				selectedSkillIds.push(
					...(await Container.get(SkillService).findIdsInProjects(request.projectIds ?? [])),
				);
			}
		}

		const { folderExportResult, workflowExportResult, projectExportResult, agentExportResult } =
			await this.exportSelectedEntities(writer, request, {
				includeTags,
				includeCustomFieldUserValues,
				versionPolicy,
				dependencyPolicy,
				includeArchived,
			});

		const allFoldersBeforeAutoInclude = [
			...(folderExportResult?.entries ?? []),
			...(projectExportResult?.folderEntries ?? []),
			...(agentExportResult?.folderEntries ?? []),
		];
		const allProjectsBeforeAutoInclude = [
			...(projectExportResult?.entries ?? []),
			...(agentExportResult?.projectEntries ?? []),
		];
		const projectTargetsBeforeAutoInclude =
			agentExportResult?.projectTargetsById ?? projectExportResult?.projectTargetsById;
		const allWorkflowsBeforeAutoInclude = [
			...(workflowExportResult?.entries ?? []),
			...(folderExportResult?.workflowEntries ?? []),
			...(projectExportResult?.workflowEntries ?? []),
		];
		const agentWorkflowRequirements = agentExportResult?.workflowRequirements ?? [];
		const exportedWorkflowIds = allWorkflowsBeforeAutoInclude.map(({ id }) => id);
		const workflowIdsToResolve = [...exportedWorkflowIds];
		if (!isReferenceOnly) {
			workflowIdsToResolve.push(
				...agentWorkflowRequirements.map(({ referencedWorkflowId }) => referencedWorkflowId),
			);
		}

		// Reference-only keeps missing dependencies out of the package, so only the
		// direct references of packaged workflows matter — a referenced workflow's
		// own dependency closure is assumed to exist on the target alongside it.
		const workflowRequirements = await this.workflowDependencyResolver.resolve({
			user: request.user,
			workflowIds: workflowIdsToResolve,
			traversal: isReferenceOnly ? 'direct' : 'transitive',
			versionPolicy,
		});
		const allWorkflowRequirements = [...agentWorkflowRequirements, ...workflowRequirements];

		let autoIncludedExportResult: AutoIncludedWorkflowExportResult | undefined;

		if (dependencyPolicy === ExportDependencyPolicy.IncludeInPackage) {
			const autoIncludedWorkflowResolution = await this.autoIncludedWorkflowResolver.resolve({
				user: request.user,
				requirements: workflowRequirements,
				exportedWorkflowIds,
				workflowSeeds: [
					...(workflowExportResult?.entries ?? []).map<WorkflowExportSeed>(({ id }) => ({
						workflowId: id,
						origin: 'top-level',
					})),
					...(folderExportResult?.workflowEntries ?? []).map<WorkflowExportSeed>(({ id }) => ({
						workflowId: id,
						origin: 'folder',
					})),
					...(projectExportResult?.workflowEntries ?? []).map<WorkflowExportSeed>(({ id }) => ({
						workflowId: id,
						origin: 'project',
					})),
					...agentWorkflowRequirements.map(({ referencedWorkflowId, origin }) => ({
						workflowId: referencedWorkflowId,
						origin,
					})),
				],
				includeTags,
				versionPolicy,
			});

			autoIncludedExportResult = await this.autoIncludedWorkflowExporter.export({
				writer,
				workflows: autoIncludedWorkflowResolution.autoIncludedWorkflows,
				existingWorkflowEntries: allWorkflowsBeforeAutoInclude,
				existingFolderEntries: allFoldersBeforeAutoInclude,
				existingProjectEntries: allProjectsBeforeAutoInclude,
				includeTags,
				includeCustomFieldUserValues,
				projectTargetsById: projectTargetsBeforeAutoInclude,
			});
		}

		const requirements = mergeRequirements(
			workflowExportResult?.requirements,
			folderExportResult?.requirements,
			projectExportResult?.requirements,
			agentExportResult?.requirements,
			autoIncludedExportResult?.requirements,
		);

		const includeVariableValues = request.includeVariableValues ?? true;
		if (
			includeVariableValues &&
			requirements.variables.length > 0 &&
			request.canExportVariableValues === false
		) {
			throw new ForbiddenError(
				'The exported entities reference variables, but the API key is missing the variable:list scope needed to bundle their values. Add the scope or set includeVariableValues to false.',
			);
		}

		const allFolders = this.dedupeManifestEntries([
			...allFoldersBeforeAutoInclude,
			...(autoIncludedExportResult?.folderEntries ?? []),
		]);
		const allProjects = this.dedupeManifestEntries([
			...allProjectsBeforeAutoInclude,
			...(autoIncludedExportResult?.projectEntries ?? []),
		]);
		const allWorkflowsInPackage = this.dedupeManifestEntries([
			...allWorkflowsBeforeAutoInclude,
			...(autoIncludedExportResult?.workflowEntries ?? []),
		]);

		// Reference-only records missing dependencies as requirements instead of aborting.
		if (!isReferenceOnly) {
			assertStaticSubWorkflowsIncluded(
				allWorkflowRequirements,
				new Set(allWorkflowsInPackage.map(({ id }) => id)),
			);
		}

		// Workflow dependencies can add project shells to the selected entities' targets.
		const projectTargetsById =
			autoIncludedExportResult?.projectTargetsById ?? projectTargetsBeforeAutoInclude;

		const credentialExportResult = await this.credentialExporter.export({
			user: request.user,
			requirements: requirements.credentials,
			writer,
			credentialExportPolicy,
			// Routes project-owned credentials into their project namespace; others stay top-level.
			projectTargetsById,
			additionalCredentialIds: request.projectCredentialIds,
			omitCredentialsOutsideExportedProjects: request.omitCredentialsOutsideExportedProjects,
		});

		const dataTableExportResult = await this.dataTableExporter.export({
			user: request.user,
			requirements: requirements.dataTables,
			writer,
			// Routes project-owned data tables into their project namespace; others stay top-level.
			projectTargetsById,
		});

		const workflowRequirementExportResult = await this.workflowRequirementExporter.export({
			user: request.user,
			requirements: allWorkflowRequirements,
			workflows: allWorkflowsInPackage,
		});

		const variableExportResult = await this.variableExporter.export({
			user: request.user,
			requirements: requirements.variables,
			writer,
			includeVariableValues,
			projectTargetsById,
		});

		const tagExportResult = await this.tagExporter.export({
			usages: requirements.tags,
			writer,
		});

		const customFields = await this.customFieldExporter.export(requirements.customFields ?? []);
		if (customFields.length > 0) {
			// A promotion commits no manifest, so the definitions also go in their own file.
			const definitions = customFields.map(({ usedBy: _, ...definition }) => definition);
			await writer.writeFile(CUSTOM_FIELDS_FILE, formatEntityFile(definitions));
		}
		const manifestRequirements = compactRequirements({
			agents: agentExportResult?.agentRequirements,
			credentials: credentialExportResult.requirements,
			dataTables: dataTableExportResult.requirements,
			workflows: workflowRequirementExportResult.requirements,
			variables: variableExportResult.requirements,
			tags: tagExportResult.requirements,
			customFields,
			nodeTypes: collectNodeTypeUsage(requirements.nodeTypes),
		});

		const preferencesIncluded = request.includePreferences || !!request.preferenceIds?.length;
		const preferenceEntries = await this.preferenceExporter.export(
			request,
			writer,
			projectTargetsById,
		);
		let skillEntries: ManifestEntry[] = [];
		let snapshotIds = new Map<string, string>();
		let withSkillSnapshots = false;
		if (hasSkillSelection || agentExportResult?.agents.length) {
			const { SkillExporter } = await import('./entities/skill/skill.exporter.js');
			({
				entries: skillEntries,
				snapshotIds,
				withSnapshots: withSkillSnapshots,
			} = await Container.get(SkillExporter).export({
				user: request.user,
				writer,
				skillIds: selectedSkillIds,
				agents: (agentExportResult?.agents ?? []).map(({ projectId, content }) => ({
					projectId,
					skills: content.config?.skills ?? [],
				})),
				projectTargetsById,
				includeAvailability: request.includeSkillAvailability,
			}));
		}
		const agentEntries = agentExportResult
			? await this.agentSelectionExporter.write(agentExportResult, writer, snapshotIds)
			: [];
		const written = {
			packageFormatVersion: withSkillSnapshots
				? SKILL_SNAPSHOT_FORMAT_VERSION
				: preferencesIncluded || hasSkillSelection
					? EXTENDED_FORMAT_VERSION
					: FORMAT_VERSION,
			...(preferencesIncluded ? { preferences: preferenceEntries } : {}),
			sourceN8nVersion: getN8nVersion(),
			sourceId: this.instanceSettings.instanceId,
			...(agentEntries.length > 0 ? { agents: agentEntries } : {}),
			...(hasSkillSelection || skillEntries.length ? { skills: skillEntries } : {}),
			...(hasSkillSelection ? { selectedSkillIds: [...new Set(selectedSkillIds)] } : {}),
			...(credentialExportResult.entries.length > 0
				? { credentials: credentialExportResult.entries }
				: {}),
			...(dataTableExportResult.entries.length > 0
				? { dataTables: dataTableExportResult.entries }
				: {}),
			...(variableExportResult.entries.length > 0
				? { variables: variableExportResult.entries }
				: {}),
			...(tagExportResult.entries.length > 0 ? { tags: tagExportResult.entries } : {}),
			...(manifestRequirements ? { requirements: manifestRequirements } : {}),
			...(allWorkflowsInPackage.length > 0 ? { workflows: allWorkflowsInPackage } : {}),
			...(allFolders.length > 0 ? { folders: allFolders } : {}),
			...(allProjects.length > 0 ? { projects: allProjects } : {}),
		} satisfies PackageManifest;
		const manifest = packageManifestSchema.parse(written);

		await writer.writeFile('manifest.json', formatEntityFile(manifest));

		const counts: ExportPackageSummary['counts'] = {
			...(preferencesIncluded ? { preferences: preferenceEntries.length } : {}),
			...(hasSkillSelection || skillEntries.length ? { skills: skillEntries.length } : {}),
			agents: agentEntries.length,
			workflows: allWorkflowsInPackage.length,
			folders: allFolders.length,
			credentials: credentialExportResult.entries.length,
			dataTables: dataTableExportResult.entries.length,
			variables: variableExportResult.entries.length,
			tags: tagExportResult.entries.length,
		};

		return {
			manifest,
			counts,
			agentIds: agentEntries.map(({ id }) => id),
			workflowIds: allWorkflowsInPackage.map(({ id }) => id),
			folderIds: allFolders.map(({ id }) => id),
			projectIds: allProjects.map(({ id }) => id),
			credentialExportPolicy,
			includeArchived,
		};
	}

	private async exportSelectedEntities(
		writer: PackageWriter,
		request: ExportPackageRequest,
		options: {
			includeTags: boolean;
			includeCustomFieldUserValues: boolean;
			versionPolicy: ExportVersionPolicy;
			dependencyPolicy: ExportDependencyPolicy;
			includeArchived: boolean;
		},
	) {
		const workflowIds = request.workflowIds ?? [];
		const folderIds = request.folderIds ?? [];
		const projectIds = request.projectIds ?? [];
		const {
			includeTags,
			includeCustomFieldUserValues,
			versionPolicy,
			dependencyPolicy,
			includeArchived,
		} = options;

		const folderExportResult =
			folderIds.length > 0
				? await this.folderExporter.export({
						user: request.user,
						folderIds,
						writer,
						includeTags,
						includeCustomFieldUserValues,
						versionPolicy,
						includeArchived,
						includeAgentFolders: request.includeAgents !== false,
					})
				: undefined;

		const workflowsForExport = this.filterWorkflowsAlreadyInFolders(
			folderExportResult?.workflowEntries,
			workflowIds,
		);

		const workflowExportResult =
			workflowsForExport.length > 0
				? await this.workflowExporter.export({
						user: request.user,
						workflowIds: workflowsForExport,
						writer,
						includeTags,
						includeCustomFieldUserValues,
						versionPolicy,
					})
				: undefined;

		const projectExportResult =
			projectIds.length > 0
				? await this.projectExporter.export({
						user: request.user,
						projectIds,
						workflowIds: request.projectWorkflowIds,
						folderIds: request.projectFolderIds,
						writer,
						includeTags,
						includeCustomFieldUserValues,
						versionPolicy,
						includeArchived,
						includeAgentFolders: request.includeAgents !== false,
					})
				: undefined;

		const preparedAgents =
			request.includeAgents === false
				? undefined
				: await this.agentSelectionExporter.prepare({
						user: request.user,
						writer,
						agentIds: request.agentIds,
						folderIds: folderExportResult?.entries.map(({ id }) => id),
						projectIds,
						projectWorkflowIds: request.projectWorkflowIds,
						versionPolicy,
						dependencyPolicy,
						includeArchived,
						projectTargetsById: projectExportResult?.projectTargetsById,
						existingFolderEntries: [
							...(projectExportResult?.folderEntries ?? []),
							...(folderExportResult?.entries ?? []),
						],
					});
		// Skill pins travel only with the preview flag. Without it, Agents follow the latest version.
		const agentExportResult = await this.addAgentCustomFields(
			preparedAgents && !isAgentSkillPromotionsEnabled()
				? withoutSkillPins(preparedAgents)
				: preparedAgents,
			includeCustomFieldUserValues,
		);

		return { folderExportResult, workflowExportResult, projectExportResult, agentExportResult };
	}

	private async addAgentCustomFields(
		selection: AgentSelectionExportResult | undefined,
		includeUserValues: boolean,
	): Promise<AgentSelectionExportResult | undefined> {
		if (!selection?.agents.length) return selection;
		const { values, usages } = await this.customFieldExporter.collect(
			'agent',
			selection.agents.map(({ content }) => content.id),
			includeUserValues,
		);
		if (values.size === 0) return selection;
		return {
			...selection,
			agents: selection.agents.map((snapshot) => {
				const customFields = values.get(snapshot.content.id);
				return customFields
					? { ...snapshot, content: { ...snapshot.content, customFields } }
					: snapshot;
			}),
			requirements: mergeRequirements(selection.requirements, {
				...mergeRequirements(),
				customFields: usages,
			}),
		};
	}

	async importPackage(publicRequest: ImportPackageRequest): Promise<ImportResult> {
		const request = withoutUnresolvedCredentials(publicRequest);
		const reader = new TarPackageReader(request.packageBuffer, this.packageImportConfig);
		const manifest = await this.readImportManifest(reader, { allowAgents: true });
		assertPackageImportApiKeyScopes(request.apiKeyScopes, packageImportScopes(manifest));
		const { result, scopes } = await this.dispatchImport(
			request,
			reader,
			manifest,
			'package-import',
		);

		const resolvedRequest: ResolvedImportPackageRequest = {
			...request,
			folderConflictPolicy: resolveFolderConflictPolicy(
				request,
				isProjectPackage(manifest) ? 'project' : 'workflow',
			),
		};
		emitPackageImportedEvent(this.eventService, {
			request: resolvedRequest,
			manifest,
			scopes,
			skills: result.counts.skills,
		});

		return result;
	}

	async importPackageFromDirectory(
		request: ImportRequest & PromotionLayoutProperties,
		source: { sourceDir: string },
	): Promise<ImportResult> {
		const opened = await this.readDirectoryProjectPackage(source);
		if (opened.status === 'empty') return opened.result;
		const { result } = await this.dispatchImport(
			request,
			opened.reader,
			opened.manifest,
			'git-pull',
		);
		return result;
	}

	async importPackageSelectionFromDirectory(
		request: ImportSelectionRequest,
		source: { sourceDir: string },
		selection: ImportSelection,
	): Promise<ImportResult> {
		const opened = await this.readDirectoryProjectPackage(source);
		if (opened.status === 'empty') return opened.result;
		const { result } = await this.dispatchSelectionImport(
			request,
			opened.reader,
			opened.manifest,
			selection,
			'git-pull',
		);
		return result;
	}

	/** Emit import telemetry for public API requests. Directory imports use the Git pull path. */
	async importPackageSelection(
		publicRequest: ImportPackageSelectionRequest,
		selection: ImportSelection,
	): Promise<ImportResult> {
		const request = withoutUnresolvedCredentials(publicRequest);
		const reader = new TarPackageReader(request.packageBuffer, this.packageImportConfig);
		const manifest = await this.readImportManifest(reader);
		if (!isProjectPackage(manifest)) {
			throw new BadRequestError('A selection import requires a project package.');
		}
		const { result, scopes, resolvedRequest } = await this.dispatchSelectionImport(
			request,
			reader,
			manifest,
			selection,
			'package-import',
		);

		emitPackageImportedEvent(this.eventService, {
			request: { ...resolvedRequest, packageBuffer: request.packageBuffer },
			manifest,
			scopes,
			skills: result.counts.skills,
		});

		return result;
	}

	private async readImportManifest(
		reader: PackageReader,
		{ allowAgents = false } = {},
	): Promise<PackageManifest> {
		const manifest = await this.packageParser.getManifest(reader);
		if (manifest.agents?.length) {
			if (!allowAgents) {
				throw new BadRequestError('Agent packages require the ordinary archive import endpoint.');
			}

			if (!this.moduleRegistry.isActive('agents')) {
				throw new BadRequestError('The Agents module is not enabled.');
			}
		}
		if (!allowAgents && manifest.folders?.length) {
			const prefixes = ['', ...(manifest.projects ?? []).map(({ target }) => `${target}/`)];

			for (const prefix of prefixes) {
				const folders = await this.packageParser.getFolders(reader, prefix);

				if (folders.some((folder) => folder.resourceType === 'agent')) {
					throw new BadRequestError('Agent folders require the ordinary archive import endpoint.');
				}
			}
		}

		return manifest;
	}

	/** An empty working copy needs no import. Reject content without a project. */
	private async readDirectoryProjectPackage(source: {
		sourceDir: string;
	}): Promise<DirectoryProjectPackage> {
		const reader = new DirectoryPackageReader(source.sourceDir, this.packageImportConfig);
		await reader.listEntries();
		const manifest = await this.readImportManifest(reader);
		if (isProjectPackage(manifest)) {
			return { status: 'project', reader, manifest };
		}
		if (hasContentWithoutProjects(manifest)) {
			throw new BadRequestError('Directory packages must contain projects');
		}
		return { status: 'empty', result: emptyImportResult(manifest) };
	}

	/**
	 * Plans a project package import. Like the directory import, it uses the Git pull source and
	 * emits no telemetry. Write the plan with {@link applyPackagePlan}. In `check` mode, refusals
	 * become issues and policy checks write no audit events.
	 */
	async planPackage(
		request: ImportRequest & PromotionLayoutProperties,
		reader: PackageReader,
		mode: ImportPlanMode,
	): Promise<PackageImportPlan> {
		const manifest = await this.readImportManifest(reader);
		if (!isProjectPackage(manifest) && hasContentWithoutProjects(manifest)) {
			throw new BadRequestError('Directory packages must contain projects');
		}
		return await this.projectPackageImporter.planImport(
			this.resolveProjectPackageRequest(request),
			reader,
			manifest,
			'git-pull',
			mode,
		);
	}

	/** Plans a selection import like {@link planPackage}. */
	async planPackageSelection(
		request: ImportSelectionRequest,
		reader: PackageReader,
		selection: ImportSelection,
		mode: ImportPlanMode,
	): Promise<PackageImportPlan> {
		const manifest = await this.readImportManifest(reader);
		return await this.projectPackageImporter.planImport(
			this.resolveSelectionRequest(request, manifest, selection),
			reader,
			manifest,
			'git-pull',
			mode,
		);
	}

	/** Writes a plan from {@link planPackage} or {@link planPackageSelection} that has no issues. */
	async applyPackagePlan(plan: PackageImportPlan): Promise<ImportResult> {
		const { result } = await this.projectPackageImporter.applyPlan(plan);
		return result;
	}

	/** The caller must validate that the manifest describes a project package. */
	private async dispatchSelectionImport(
		request: ImportSelectionRequest,
		reader: PackageReader,
		manifest: PackageManifest,
		selection: ImportSelection,
		importSource: PackageImportSource,
	): Promise<ImportOutcome & { resolvedRequest: ResolvedImportRequest }> {
		const resolvedRequest = this.resolveSelectionRequest(request, manifest, selection);
		const outcome = await this.projectPackageImporter.import(
			resolvedRequest,
			reader,
			manifest,
			importSource,
		);
		return { ...outcome, resolvedRequest };
	}

	private resolveSelectionRequest(
		request: ImportSelectionRequest,
		manifest: PackageManifest,
		selection: ImportSelection,
	): ResolvedImportRequest {
		const packageProjectIds = new Set((manifest.projects ?? []).map((project) => project.id));
		if (!packageProjectIds.has(selection.selectedProjectId)) {
			throw new BadRequestError(
				`The selected project "${selection.selectedProjectId}" is not present in the package.`,
			);
		}

		return {
			user: request.user,
			publicApi: request.publicApi,
			...(request.ctx !== undefined ? { ctx: request.ctx } : {}),
			...(request.apiKeyScopes !== undefined ? { apiKeyScopes: request.apiKeyScopes } : {}),
			...(request.bindings !== undefined ? { bindings: request.bindings } : {}),
			...CHERRY_PICK_IMPORT_POLICY,
			preferenceConflictPolicy: request.preferenceConflictPolicy,
			projectConflictPolicy: request.projectConflictPolicy ?? ProjectConflictPolicy.Merge,
			overwriteDeletionPolicy: request.overwriteDeletionPolicy ?? OverwriteDeletionPolicy.Archive,
			conflictPolicy: request.conflictPolicy ?? ImportConflictPolicy.NewVersion,
			idPolicy: request.idPolicy ?? WorkflowIdPolicy.Source,
			dataTableSchemaConflictPolicy:
				request.dataTableSchemaConflictPolicy ?? DataTableSchemaConflictPolicy.Fail,
			tagConflictPolicy: request.tagConflictPolicy ?? TagConflictPolicy.Skip,
			credentialConflictPolicy:
				request.credentialConflictPolicy ?? CredentialConflictPolicy.KeepExisting,
			layoutConflictPolicy: request.layoutConflictPolicy ?? LayoutConflictPolicy.Fail,
			...(request.credentialPersonalRoute !== undefined
				? { credentialPersonalRoute: request.credentialPersonalRoute }
				: {}),
			...(request.allowUnresolvedCredentialIds !== undefined
				? { allowUnresolvedCredentialIds: request.allowUnresolvedCredentialIds }
				: {}),
			...(request.projectWriteScope !== undefined
				? { projectWriteScope: request.projectWriteScope }
				: {}),
			publishingPolicy: request.publishingPolicy ?? WorkflowPublishingPolicy.MatchSource,
			selection,
		};
	}

	private async dispatchImport(
		request: ImportRequest & PromotionLayoutProperties,
		reader: PackageReader,
		manifest: PackageManifest,
		importSource: PackageImportSource,
	): Promise<ImportOutcome> {
		if (isProjectPackage(manifest)) {
			return await this.projectPackageImporter.import(
				this.resolveProjectPackageRequest(request),
				reader,
				manifest,
				importSource,
			);
		}

		const rejection = folderPolicyRejection(request, 'workflow');
		if (rejection) throw new BadRequestError(rejection);
		return await this.workflowPackageImporter.import(
			{ ...request, folderConflictPolicy: resolveFolderConflictPolicy(request, 'workflow') },
			reader,
			manifest,
		);
	}

	private resolveProjectPackageRequest(
		request: ImportRequest & PromotionLayoutProperties,
	): ResolvedImportRequest {
		if (request.variableParentPolicy !== undefined) {
			throw new BadRequestError(
				'variableParentPolicy is not supported for project packages, where variable placement follows the package layout. Omit it.',
			);
		}
		const rejection = folderPolicyRejection(request, 'project');
		if (rejection) throw new BadRequestError(rejection);
		return { ...request, folderConflictPolicy: resolveFolderConflictPolicy(request, 'project') };
	}

	filterWorkflowsAlreadyInFolders(workflowsInFolders: ManifestEntry[] = [], workflowIds: string[]) {
		const folderWorkflowIds = new Set(workflowsInFolders.map((entry) => entry.id) ?? []);
		return workflowIds.filter((id) => !folderWorkflowIds.has(id));
	}

	private dedupeManifestEntries<T extends ManifestEntry>(entries: T[]): T[] {
		const byId = new Map<string, T>();
		for (const entry of entries) {
			if (!byId.has(entry.id)) {
				byId.set(entry.id, entry);
			}
		}
		return [...byId.values()];
	}
}

function isProjectPackage(manifest: PackageManifest): boolean {
	return (manifest.projects?.length ?? 0) > 0;
}

function hasContentWithoutProjects(manifest: PackageManifest): boolean {
	return (
		[
			manifest.preferences,
			manifest.skills,
			manifest.workflows,
			manifest.folders,
			manifest.credentials,
			manifest.dataTables,
			manifest.variables,
			manifest.tags,
		].some((entries) => (entries?.length ?? 0) > 0) || manifest.requirements !== undefined
	);
}
