import type {
	ImportedSkillSummary,
	SerializedCredential,
	SerializedVariable,
} from '@n8n/api-types';
import { Service } from '@n8n/di';

import { BadRequestError, UnexpectedError } from '@n8n/errors';

import {
	credentialUpdateScope,
	resolveCredentialConflictPolicy,
} from '../entities/credential/credential-conflict-policy';
import {
	PreferenceImporter,
	type PreferenceImportPlan,
} from '../entities/preference/preference.importer';
import type {
	CredentialBindingRequest,
	CredentialUpdateScope,
} from '../entities/credential/credential.types';
import type { DataTableImportRequest } from '../entities/data-table/data-table.types';
import { SKILL_SNAPSHOT_FORMAT_VERSION } from '../spec/constants';
import type { PreparedAgent, ResolvedAgentSkillRefs } from '../entities/agent/agent-import.types';
import { ProjectImporter, projectRefusalError } from '../entities/project/project-importer';
import type { ProjectImportPlan } from '../entities/project/project-import.types';
import type { TagImportRequest } from '../entities/tag/tag.types';
import type { VariableImportRequest } from '../entities/variable/variable.types';
import { collectPlannedWorkflowBindings } from '../entities/workflow/workflow-importer';
import type { PackageReader } from '../io/package-reader';
import type {
	RemovedFolderSummary,
	RemovedWorkflowSummary,
	BlockingIssue,
	ImportBindingMap,
	ImportedFolderSummary,
	ImportedWorkflowSummary,
	ImportedProjectSummary,
	ImportPlanMode,
	ImportSelection,
	ResolvedImportRequest,
	ImportTagSummary,
	PackageImportBindings,
	PackageImportSource,
} from '../n8n-packages.types';
import { mergeBindings } from '../n8n-packages.types';
import { assertPackageImportApiKeyScopes, assertProjectWritesAllowed } from './import-gates';
import { toImportBlockedError, throwWithSkillResults } from './import-blocked.error';
import { PreferenceImportError } from './preference-import.error';
import {
	needsBundledCredentialFiles,
	needsBundledVariableValues,
	placeByLayout,
} from './package-layout';
import {
	ImportOrchestrator,
	type ImportContentResult,
	type ImportOrchestrationInput,
	type ImportPlan,
} from './import-orchestrator';
import {
	buildImportResult,
	credentialsUpdatedAcrossScopes,
	identifyRequirements,
	reconcileCredentialSummary,
	reconcileVariableSummary,
	scopeCredentialBindingsToRequirements,
	toImportedWorkflowSummaries,
	toPackageSummary,
	toTagSummary,
	unionTagSummaries,
} from './import-result';
import type { ImportOutcome, PackageImportScope } from './import-telemetry';
import { N8nPackageParser } from './n8n-package-parser';
import { PackageImportPreflight } from './package-import-preflight';
import type { ManifestEntry, PackageManifest } from '../spec/manifest.schema';
import type { PackageSkill } from '../spec/serialized/skill.schema';
import type { SkillSelectionPlan } from '../entities/skill/skill-import.types';
import { planSelectedSkills, applySelectedSkills, addSkillResults } from './package-skill-plan';

/** Everything an import will do, read before its first write. */
export interface PackageImportPlan {
	preferences?: PreferenceImportPlan;
	skillPlan?: SkillSelectionPlan;
	request: ResolvedImportRequest;
	manifest: PackageManifest;
	projectPlan: ProjectImportPlan;
	/** Empty when a project conflict stops the import before its contents are planned. */
	scopes: Array<{ project: ManifestEntry; plan: ImportPlan }>;
	/** Everything that blocks the import, from every stage that could run. */
	issues: BlockingIssue[];
}

@Service()
export class ProjectPackageImporter {
	constructor(
		private readonly packageParser: N8nPackageParser,
		private readonly preferenceImporter: PreferenceImporter,
		private readonly projectImporter: ProjectImporter,
		private readonly importOrchestrator: ImportOrchestrator,
		private readonly importPreflight: PackageImportPreflight,
	) {}

	async import(
		request: ResolvedImportRequest,
		reader: PackageReader,
		manifest: PackageManifest,
		importSource: PackageImportSource,
	): Promise<ImportOutcome> {
		const plan = await this.planImport(request, reader, manifest, importSource, 'enforce');
		const refusal = plan.projectPlan.conflicts.map(projectRefusalError).find((error) => error);
		if (refusal) throw refusal;
		if (plan.issues.length > 0) throw toImportBlockedError(plan.issues);
		return await this.applyPlan(plan);
	}

	/**
	 * Plans every project of the import and collects the issues that block it. Writes no data.
	 * In `enforce` mode, policy checks write audit events. A refused project is an issue in both
	 * modes, so Apply can report it with the other blockers.
	 */
	async planImport(
		request: ResolvedImportRequest,
		reader: PackageReader,
		manifest: PackageManifest,
		importSource: PackageImportSource,
		mode: ImportPlanMode,
	): Promise<PackageImportPlan> {
		this.assertAdequatePermissions(request, manifest);

		const { selection, excludedProjectIds } = request;
		const included = (projectId: string) =>
			(!selection || projectId === selection.selectedProjectId) &&
			!excludedProjectIds?.has(projectId);
		const selectedProjects = (manifest.projects ?? []).filter(({ id }) => included(id));
		const projects = (await this.packageParser.getProjects(reader)).filter(({ sourceProjectId }) =>
			included(sourceProjectId),
		);
		const projectPlan = await this.projectImporter.plan(
			request.user,
			projects,
			request.projectConflictPolicy,
			request.projectWriteScope ?? 'project:update',
		);
		assertProjectWritesAllowed(request.apiKeyScopes, projectPlan.items);
		// A refused project decides the whole import, so report it before reading any project's
		// contents — planning work that is certain to be discarded only delays the same failure.
		if (projectPlan.conflicts.length > 0) {
			return {
				request,
				manifest,
				projectPlan,
				scopes: [],
				issues: projectPlan.conflicts.map(
					(conflict): BlockingIssue => ({ type: 'project-conflict', ...conflict }),
				),
			};
		}

		const bundledVariables = needsBundledVariableValues(
			request,
			(manifest.requirements?.variables?.length ?? 0) > 0,
		)
			? await this.packageParser.getVariables(reader)
			: undefined;
		// Read once for the whole import: every scope looks its credentials up by id.
		const packageCredentials = needsBundledCredentialFiles(
			request,
			(manifest.requirements?.credentials?.length ?? 0) > 0,
		)
			? await this.packageParser.getCredentials(reader)
			: undefined;
		const selectedCredentials = await this.readSelectedCredentials(
			reader,
			manifest,
			selection,
			packageCredentials,
		);
		// Read once: Agents in any project can reference an instance skill.
		const snapshotContents =
			manifest.packageFormatVersion === SKILL_SNAPSHOT_FORMAT_VERSION
				? await this.packageParser.getAgentsAndSkills(reader, manifest)
				: undefined;
		const packageSkills =
			snapshotContents?.skills ?? (await this.packageParser.getSkills(reader, manifest));
		// Projects match by id, so a package project id is also its destination project id.
		const updateScope = credentialUpdateScope(selectedProjects.map(({ id }) => id));
		// Projects the user is creating (vs matching an existing one). They will be admin of these,
		// so publish is always allowed and the project need not exist while its contents are planned.
		const pendingCreateIds = new Set(
			projectPlan.items
				.filter((item) => item.action === 'create')
				.map((item) => item.sourceProjectId),
		);

		const preferences =
			manifest.preferences !== undefined ||
			request.selection?.deletedPreferenceIds?.length ||
			request.deletedPreferenceIds?.length ||
			request.selection?.selectedPreferenceIds?.length
				? await this.preferenceImporter.plan(
						request,
						reader,
						manifest,
						[...pendingCreateIds],
						importSource,
					)
				: undefined;

		// Plan and validate every project's contents before writing anything, so a blocking issue in
		// any project leaves nothing behind — not folders, workflows, nor the project shells.
		const inputs: ImportOrchestrationInput[] = [];
		for (const project of selectedProjects) {
			const input = await this.buildImportContextForProject(
				request,
				reader,
				manifest,
				project,
				pendingCreateIds.has(project.id),
				{
					bundledVariables,
					packageCredentials,
					selectedCredentials,
					packageSkills,
					packageAgents: snapshotContents?.agents,
					credentialUpdateScope: updateScope,
				},
				importSource,
			);
			inputs.push(input);
		}
		const draftPlans = await this.importOrchestrator.planPackage(inputs, mode);
		const skillPlan = await planSelectedSkills(request, manifest, packageSkills, draftPlans, {
			pendingProjectIds: pendingCreateIds,
		});
		const { plans, issues } = await this.importPreflight.check(
			draftPlans,
			reader,
			request.apiKeyScopes,
			mode,
			skillPlan,
		);
		const scopes = selectedProjects.map((project, index) => ({ project, plan: plans[index] }));

		return {
			request,
			manifest,
			projectPlan,
			scopes,
			skillPlan,
			preferences,
			issues: [...issues, ...(preferences?.issues ?? [])],
		};
	}

	/** Writes a plan that has no issues. */
	async applyPlan(plan: PackageImportPlan): Promise<ImportOutcome> {
		const { request, projectPlan, scopes: planned } = plan;
		if (plan.issues.length > 0) {
			throw new UnexpectedError('An import plan with blocking issues cannot be applied');
		}

		await this.importOrchestrator.assertCanUpdateCredentials(planned.map(({ plan }) => plan));

		if (plan.preferences) await this.preferenceImporter.check(request, plan.preferences);

		const projectSummaries = await this.projectImporter.apply(request.user, projectPlan.items);
		const { outcomes: skillOutcomes, agentSkillRefs } = await applySelectedSkills(
			request,
			plan.skillPlan,
			planned.map(({ plan }) => plan),
			'writes',
		);
		try {
			const outcome = await this.applyProjectContent(
				plan,
				projectSummaries,
				skillOutcomes,
				agentSkillRefs,
			);
			return { ...outcome, result: addSkillResults(outcome.result, skillOutcomes, plan.skillPlan) };
		} catch (error) {
			throwWithSkillResults(error, skillOutcomes);
		}
	}

	private async applyProjectContent(
		{
			request,
			manifest,
			scopes: planned,
			skillPlan,
			preferences: preferencePlan,
		}: PackageImportPlan,
		projectSummaries: ImportedProjectSummary[],
		skillOutcomes: ImportedSkillSummary[],
		agentSkillRefs: ResolvedAgentSkillRefs,
	): Promise<ImportOutcome> {
		// Resolve every project's workflow ids up front so a sub-workflow reference
		// that points into another project resolves when its parent is applied.
		const packageWorkflowBindings: ImportBindingMap = new Map(
			planned.flatMap(({ plan }) => [...collectPlannedWorkflowBindings(plan.workflowPlan.items)]),
		);

		// Write every project's content first. Publishing waits for the sweep below, so a project's
		// position here does not decide whether a cross-project sub-workflow exists in time.
		const applied: Array<{
			project: ManifestEntry;
			plan: ImportPlan;
			content: ImportContentResult;
		}> = [];
		// A scope that shares a credential must follow the scope that creates it. The sort is stable.
		const contents = new Map<ImportPlan, ImportContentResult>();
		const applyOrder = [...planned].sort(
			(a, b) =>
				Number(a.plan.appliesAfterCreator === true) - Number(b.plan.appliesAfterCreator === true),
		);
		for (const { plan } of applyOrder) {
			contents.set(
				plan,
				await this.importOrchestrator.apply(plan, packageWorkflowBindings, agentSkillRefs),
			);
		}
		for (const { project, plan } of planned) {
			const content = contents.get(plan);
			if (content) applied.push({ project, plan, content });
		}
		skillOutcomes.push(...(await applySelectedSkills(request, skillPlan, [], 'removals')).outcomes);

		const preferences = preferencePlan
			? await this.preferenceImporter.apply(request, preferencePlan)
			: undefined;

		const { workflows: published, agentOutcomes } = await this.importOrchestrator
			.publishPackage({
				user: request.user,
				publicApi: request.publicApi,
				ctx: request.ctx,
				content: applied.map(({ content }) => content),
				policy: request.publishingPolicy,
				subWorkflowRequirements: manifest.requirements?.workflows,
			})
			.catch((error: unknown) => {
				if (preferences) throw new PreferenceImportError(error, preferences);
				throw error;
			});

		const workflows: ImportedWorkflowSummary[] = [];
		const removedWorkflows: RemovedWorkflowSummary[] = [];
		const removedFolders: RemovedFolderSummary[] = [];
		const folders: ImportedFolderSummary[] = [];
		const scopedBindings: PackageImportBindings[] = [];
		const matched: string[] = [];
		const stubbed: string[] = [];
		let dataTablesMatched = 0;
		let dataTablesCreated = 0;
		let dataTablesUpdated = 0;
		const seeded: string[] = [];
		const incomplete: string[] = [];
		const variablesMatched: string[] = [];
		const variablesMissing: string[] = [];
		const variablesCreated: string[] = [];
		const variablesStubbed: string[] = [];
		const variablesSkipped: string[] = [];
		const variablesUpdated: string[] = [];
		const tagSummaries: ImportTagSummary[] = [];
		const scopes: PackageImportScope[] = [];

		for (const { project, plan, content } of applied) {
			workflows.push(
				...toImportedWorkflowSummaries(content.workflowOutcomes, project.id, published),
			);
			removedWorkflows.push(...content.removedWorkflows);
			removedFolders.push(...content.removedFolders);
			folders.push(...content.folderSummaries);
			scopedBindings.push(content.bindings);
			matched.push(...content.credentialResult.matched);
			stubbed.push(...content.credentialResult.stubbed);
			dataTablesMatched += content.dataTablePlan.matchedCount;
			dataTablesCreated += content.dataTablePlan.creations.length;
			dataTablesUpdated += content.dataTablePlan.updates.length;
			seeded.push(...content.credentialResult.seeded);
			incomplete.push(...content.credentialResult.incomplete);
			variablesMatched.push(...content.variablePlan.matched.map(({ name }) => name));
			variablesMissing.push(...content.variablePlan.missing.map(({ name }) => name));
			variablesCreated.push(...content.variableResult.created);
			variablesStubbed.push(...content.variableResult.stubbed);
			variablesSkipped.push(...content.variableResult.skippedExisting);
			variablesUpdated.push(...content.variableResult.updated);
			tagSummaries.push(toTagSummary(content.tagPlan));
			scopes.push({
				context: plan.input.context,
				imported: content,
				credentialRequest: plan.input.credentialRequest,
				dataTableRequest: plan.input.dataTableRequest,
				variableRequest: plan.input.variableRequest,
				tagRequest: plan.input.tagRequest,
			});
		}

		const result = buildImportResult({
			preferences,
			package: toPackageSummary(manifest),
			agentOutcomes,
			workflows,
			removedWorkflows,
			removedFolders,
			folders,
			projects: projectSummaries,
			bindings: mergeBindings(...scopedBindings),
			credentials: reconcileCredentialSummary({
				matched,
				stubbed,
				seeded,
				incomplete,
				updated: credentialsUpdatedAcrossScopes(
					applied.map(({ content }) => content.credentialResult),
				),
			}),
			dataTables: {
				matched: dataTablesMatched,
				created: dataTablesCreated,
				updated: dataTablesUpdated,
			},
			variables: reconcileVariableSummary({
				matched: variablesMatched,
				missing: variablesMissing,
				created: variablesCreated,
				stubbed: variablesStubbed,
				skipped: variablesSkipped,
				updated: variablesUpdated,
			}),
			tags: unionTagSummaries(tagSummaries),
		});

		return { result, scopes, agentOutcomes };
	}

	private async buildImportContextForProject(
		request: ResolvedImportRequest,
		reader: PackageReader,
		manifest: PackageManifest,
		project: ManifestEntry,
		projectPendingCreation: boolean,
		/** Read or resolved once for every scope of the import. */
		importWide: {
			bundledVariables: Map<string, SerializedVariable> | undefined;
			packageCredentials: Map<string, SerializedCredential> | undefined;
			selectedCredentials: SerializedCredential[];
			packageSkills: PackageSkill[];
			packageAgents?: PreparedAgent[];
			credentialUpdateScope: CredentialUpdateScope;
		},
		importSource: PackageImportSource,
	): Promise<ImportOrchestrationInput> {
		const basePrefix = `${project.target}/`;
		const allFolders = await this.packageParser.getFolders(reader, basePrefix);
		const allWorkflows = await this.packageParser.getWorkflows(reader, basePrefix);
		const scopeAgentIds = new Set(
			manifest.agents
				?.filter(
					({ target }) =>
						target.startsWith(`${basePrefix}agents/`) || target.startsWith(`${basePrefix}folders/`),
				)
				.map(({ id }) => id),
		);
		const agents =
			!request.selection && manifest.agents?.length
				? (importWide.packageAgents?.filter(({ sourceAgentId }) =>
						scopeAgentIds.has(sourceAgentId),
					) ?? (await this.packageParser.getAgents(reader, basePrefix)))
				: [];

		// Do not expand the selection to include referenced sub-workflows.
		const workflows = request.selection
			? allWorkflows.filter((workflow) =>
					request.selection!.selectedWorkflowIds.includes(workflow.sourceWorkflowId),
				)
			: allWorkflows;
		const selectedFolderIds = request.selection
			? foldersInSelection(allFolders, workflows, request.selection.selectedFolderIds ?? [])
			: undefined;
		const folders = selectedFolderIds
			? allFolders.filter(({ sourceFolderId }) => selectedFolderIds.has(sourceFolderId))
			: allFolders;

		// Requirements and bindings are both scoped to this project's workflows so another project's
		// binding is not seen as an orphan here (which would block the whole multi-project import).
		const requirements = identifyRequirements(
			manifest.requirements?.credentials,
			workflows,
			agents,
		);
		const credentialRequest: CredentialBindingRequest = {
			requirements,
			matchingMode: request.credentialMatchingMode,
			missingMode: request.credentialMissingMode,
			credentialBindings: scopeCredentialBindingsToRequirements(
				request.bindings?.credentials,
				requirements,
			),
			conflictPolicy: resolveCredentialConflictPolicy(request.credentialConflictPolicy),
			personalRoute: request.credentialPersonalRoute,
			packageCredentials: importWide.packageCredentials,
			updateScope: importWide.credentialUpdateScope,
			...(request.allowUnresolvedCredentialIds?.length
				? { allowUnresolvedIds: new Set(request.allowUnresolvedCredentialIds) }
				: {}),
			selectedCredentials: importWide.selectedCredentials,
		};

		const dataTableRequest: DataTableImportRequest = {
			requirements: identifyRequirements(manifest.requirements?.dataTables, workflows, agents),
			packageDataTables: await this.packageParser.getDataTables(reader),
			matchingMode: request.dataTableMatchingMode,
			missingMode: request.dataTableMissingMode,
			schemaConflictPolicy: request.dataTableSchemaConflictPolicy,
		};

		const variableRequest: VariableImportRequest = {
			requirements: placeByLayout({
				requirements: identifyRequirements(manifest.requirements?.variables, workflows, agents),
				manifestVariables: manifest.variables,
				scopePrefix: basePrefix,
				bundledVariables: importWide.bundledVariables,
			}),
			missingMode: request.variableMissingMode,
			conflictPolicy: request.variableConflictPolicy,
		};

		// Untrimmed on purpose: the tag importer scopes by this project's workflows' own
		// `tagIds`, so another project's requirements are simply never referenced here.
		const tagRequest: TagImportRequest = {
			requirements: manifest.requirements?.tags,
			missingMode: request.tagMissingMode,
			conflictPolicy: request.tagConflictPolicy,
		};

		return {
			context: {
				user: request.user,
				ctx: request.ctx,
				projectId: project.id,
				folderId: null,
				publicApi: request.publicApi,
			},
			folders,
			workflows,
			agents,
			skills: importWide.packageSkills,
			packageFormatVersion: manifest.packageFormatVersion,
			skipEmptyWorkflowPublishing:
				!!manifest.skills && workflows.length === 0 && agents.length === 0,
			agentRequirements: identifyRequirements(manifest.requirements?.agents, workflows, agents),
			credentialRequest,
			dataTableRequest,
			variableRequest,
			tagRequest,
			options: request,
			projectPendingCreation,
			importSource,
			// Scoped like the requirements above: reconciliation must retain a referenced-but-not-carried
			// sub-workflow, or it would archive a dependency and leave its packaged parent unpublishable.
			subWorkflowRequirements: identifyRequirements(
				manifest.requirements?.workflows,
				workflows,
				agents,
			),
			explicitDeleteWorkflowIds: deletesForProject(request.selection, project.id),
			checkRootPlacement: true,
		};
	}

	/** The package files of the selected credentials. Each must sit in the selected project's folder. */
	private async readSelectedCredentials(
		reader: PackageReader,
		manifest: PackageManifest,
		selection: ImportSelection | undefined,
		packageCredentials: Map<string, SerializedCredential> | undefined,
	): Promise<SerializedCredential[]> {
		const ids = new Set(selection?.selectedCredentialIds);
		if (ids.size === 0) return [];

		const projectTarget = manifest.projects?.find(
			({ id }) => id === selection?.selectedProjectId,
		)?.target;
		const owned = new Set(
			(manifest.credentials ?? [])
				.filter(
					({ target }) => projectTarget !== undefined && target.startsWith(`${projectTarget}/`),
				)
				.map(({ id }) => id),
		);
		const notSelectable = [...ids].filter((id) => !owned.has(id));
		if (notSelectable.length > 0) {
			throw new BadRequestError(
				`The following credentials are not selectable in this project: ${notSelectable.join(', ')}`,
			);
		}
		// The parser throws for a manifest entry without its file, so every selected id is found.
		const loaded = packageCredentials ?? (await this.packageParser.getCredentials(reader, ids));
		return [...ids].flatMap((id) => {
			const credential = loaded.get(id);
			return credential ? [credential] : [];
		});
	}

	private assertAdequatePermissions(
		request: ResolvedImportRequest,
		manifest: PackageManifest,
	): void {
		if (
			(request.selection
				? request.selection.selectedWorkflowIds.length +
					(request.selection.deletedWorkflowIds?.length ?? 0)
				: (manifest.workflows?.length ?? 0)) > 0
		) {
			assertPackageImportApiKeyScopes(request.apiKeyScopes, ['workflow:import']);
		}

		// Selection imports preserve folders, so deletions need no folder permissions.
		if (request.selection?.deletedWorkflowIds?.length) {
			assertPackageImportApiKeyScopes(request.apiKeyScopes, ['workflow:delete']);
		}
	}
}

function deletesForProject(
	selection: ImportSelection | undefined,
	projectId: string,
): string[] | undefined {
	if (!selection || selection.selectedProjectId !== projectId) return undefined;
	return selection.deletedWorkflowIds;
}

/**
 * The folders that a selection creates, moves or renames: the selected folders and the folders
 * that hold a selected workflow, with every folder above them. Other folders stay as they are.
 */
function foldersInSelection(
	folders: Array<{ sourceFolderId: string; parentFolderId: string | null }>,
	workflows: Array<{ parentFolderId: string | null }>,
	selectedFolderIds: string[],
): Set<string> {
	const parentOf = new Map(
		folders.map(({ sourceFolderId, parentFolderId }) => [sourceFolderId, parentFolderId]),
	);
	const result = new Set<string>();
	for (const start of [...selectedFolderIds, ...workflows.map((w) => w.parentFolderId)]) {
		// A visited folder ends the walk, which also stops a cycle.
		for (
			let current = start;
			current !== null && !result.has(current);
			current = parentOf.get(current) ?? null
		) {
			result.add(current);
		}
	}
	return result;
}
