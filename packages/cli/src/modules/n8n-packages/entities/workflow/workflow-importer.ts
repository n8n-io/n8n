import { isValidSourceWorkflowId } from '@n8n/api-types';
import { WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';

import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { isNodeWithWorkflowSelector, PROJECT_ROOT, type INode } from 'n8n-workflow';
import assert from 'node:assert';

import { ProjectService } from '@/services/project.service.ee';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { workflowReferences } from './references/workflow-references';
import {
	decideWorkflowArchiveTransition,
	type WorkflowArchiveTransition,
} from './workflow-archive-transition';
import {
	WorkflowImportMatchService,
	type WorkflowIdConflict,
} from './workflow-import-match.service';
import type {
	PersistedWorkflowOutcome,
	PreparedWorkflow,
	WorkflowArchiveForbidden,
	WorkflowConflict,
	WorkflowFolderConflict,
	WorkflowImportContext,
	WorkflowImportPlan,
	WorkflowPlanItem,
	WorkflowImportDecision,
	WorkflowWriteForbidden,
} from './workflow-import.types';
import { decidePlannedPublishingAction } from './workflow-publishing-policy';
import { LayoutConflictPolicy } from '../../n8n-packages.types';
import type {
	ImportBindingMap,
	ImportContext,
	ImportWorkflowProperties,
	PackageImportBindings,
	WorkflowIdPolicy,
} from '../../n8n-packages.types';
import { visitWorkflowCredentials } from '../credential/workflow-credential-references';
import { decideImportConflictAction, type ImportDecision } from '../import-conflict-policy';
import { decideImportId } from '../import-id-policy';

// Limit the number of workflow and history rows in each transaction.
// Updates must also load the stored drafts, which can be larger than the input.
const BATCH_SIZE = { create: 200, update: 25 };
// Limit the number of index entries and the volume of JSON in each transaction.
const BATCH_NODES = 25_000;
const BATCH_BYTES = 16 * 1024 * 1024;

export interface WorkflowImportResult {
	outcomes: PersistedWorkflowOutcome[];
	bindings: PackageImportBindings;
}

/**
 * Imports a batch of prepared workflows in two phases:
 * {@link plan} matches each workflow against the destination project and decides what action create/update/skip
 * {@link apply} writes that plan into n8n. Publishing is a separate package-wide sweep.
 */
@Service()
export class WorkflowImporter {
	constructor(
		private readonly workflowImportMatchService: WorkflowImportMatchService,
		private readonly workflowCreationService: WorkflowCreationService,
		private readonly workflowService: WorkflowService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly projectService: ProjectService,
	) {}

	async plan(
		context: ImportContext,
		prepared: PreparedWorkflow[],
		options: ImportWorkflowProperties,
		{
			checkRootPlacement,
			layoutConflictPolicy,
			projectPendingCreation = false,
		}: {
			checkRootPlacement: boolean;
			layoutConflictPolicy?: LayoutConflictPolicy;
			/** The import creates the project, and its creator becomes project admin. */
			projectPendingCreation?: boolean;
		},
	): Promise<WorkflowImportPlan> {
		// Every source id, not only creates: the lineage column stores it on any policy.
		// Checked at plan time, so preview fails and apply stops before any write.
		const invalidIds = prepared.flatMap(({ sourceWorkflowId }) =>
			isValidSourceWorkflowId(sourceWorkflowId) ? [] : [sourceWorkflowId],
		);
		if (invalidIds.length > 0) {
			throw new BadRequestError(`Invalid workflow ids in package: ${invalidIds.join(', ')}`);
		}

		const { matches: existingBySourceWorkflowId, lineageConflicts } =
			await this.workflowImportMatchService.findBySourceWorkflowIds(
				context.projectId,
				prepared.map(({ sourceWorkflowId }) => sourceWorkflowId),
				{ metadataOnly: options.conflictPolicy === 'new-version' },
			);

		const items: WorkflowPlanItem[] = [];
		const conflicts: WorkflowConflict[] = [];
		const folderConflicts: WorkflowFolderConflict[] = [];
		// `source`-policy ids that would be freshly created — candidates for a
		// global id collision check below. Blocked creates are excluded: they
		// already report a workflow-conflict for the same workflow.
		const sourceCreateIds: string[] = [];
		const archiveTransitionItems: ArchiveTransitionPlanItem[] = [];
		const ambiguousSourceIds = new Set(
			lineageConflicts.map(({ sourceWorkflowId }) => sourceWorkflowId),
		);

		for (const workflow of prepared) {
			const existing = existingBySourceWorkflowId.get(workflow.sourceWorkflowId) ?? null;
			if (existing && ambiguousSourceIds.has(workflow.sourceWorkflowId)) {
				items.push({ action: 'skip', ...workflow, existing, publishingAction: 'noop' });
				continue;
			}
			const { action, blocked } = decideImportConflictAction(
				options.conflictPolicy,
				existing !== null,
			);

			const decision = toPlanItem(workflow, existing, action, options.idPolicy);
			const item: WorkflowPlanItem = {
				...decision,
				publishingAction: decidePlannedPublishingAction(options.publishingPolicy, decision),
			};
			items.push(item);

			if (item.action === 'create' && !blocked) {
				sourceCreateIds.push(item.decidedId);
			}

			if (hasArchiveTransition(item)) {
				archiveTransitionItems.push(item);
			}

			if (blocked && existing) {
				conflicts.push({
					sourceWorkflowId: workflow.sourceWorkflowId,
					existingWorkflowId: existing.id,
					name: existing.name,
				});
			}

			// Only an update writes the workflow in place, so only an update can clash on location.
			// A `null` target is the project root. It is a location only when the package sets the
			// layout. Otherwise no location was asked for, and the update keeps the current folder.
			const targetFolderId = workflow.parentFolderId ?? context.folderId;
			if (item.action === 'update' && (targetFolderId !== null || checkRootPlacement)) {
				const existingParentFolderId = item.existing.parentFolder?.id ?? null;
				if (existingParentFolderId !== targetFolderId) {
					if (layoutConflictPolicy === LayoutConflictPolicy.FollowPackage) {
						item.moveToFolderId = targetFolderId;
						continue;
					}
					folderConflicts.push({
						sourceWorkflowId: workflow.sourceWorkflowId,
						existingWorkflowId: item.existing.id,
						existingParentFolderId,
						targetFolderId,
						name: item.existing.name,
					});
				}
			}
		}

		const blockedIds = new Set(conflicts.map(({ sourceWorkflowId }) => sourceWorkflowId));
		const [idConflicts, archiveForbidden, writeForbidden] = await Promise.all([
			this.collectIdConflicts(sourceCreateIds),
			this.collectArchiveForbidden(context, archiveTransitionItems),
			projectPendingCreation
				? []
				: this.collectWriteForbidden(
						context,
						items.filter(({ sourceWorkflowId }) => !blockedIds.has(sourceWorkflowId)),
					),
		]);

		return {
			items,
			conflicts,
			lineageConflicts,
			idConflicts,
			folderConflicts,
			archiveForbidden,
			writeForbidden,
		};
	}

	/**
	 * The workflow writes check `workflow:create` and `workflow:update` only when they run, after
	 * the import has written tags, folders, credentials and data tables. Report the misses at plan
	 * time, so a preview shows them and the import writes nothing.
	 */
	private async collectWriteForbidden(
		context: ImportContext,
		items: WorkflowPlanItem[],
	): Promise<WorkflowWriteForbidden[]> {
		const creates = items.filter((item) => item.action === 'create');
		const updates = items.filter((item) => item.action === 'update');

		const [canCreate, canUpdate] = await Promise.all([
			creates.length === 0 ||
				this.projectService.getProjectWithScope(context.user, context.projectId, [
					'workflow:create',
				]),
			this.workflowFinderService.findWorkflowIdsWithScopeForUser(
				updates.map(({ existing }) => existing.id),
				context.user,
				['workflow:update'],
			),
		]);

		const { projectId } = context;
		return [
			...(canCreate
				? []
				: creates.map(({ sourceWorkflowId, entity }) => ({
						sourceWorkflowId,
						name: entity.name,
						projectId,
						action: 'create' as const,
					}))),
			...updates
				.filter(({ existing }) => !canUpdate.has(existing.id))
				.map(({ sourceWorkflowId, existing }) => ({
					sourceWorkflowId,
					existingWorkflowId: existing.id,
					name: existing.name,
					projectId,
					action: 'update' as const,
				})),
		];
	}

	/**
	 * Archive changes need `workflow:delete`, which `update` does not check. Report the misses at
	 * plan time so nothing is written first.
	 */
	private async collectArchiveForbidden(
		context: ImportContext,
		items: ArchiveTransitionPlanItem[],
	): Promise<WorkflowArchiveForbidden[]> {
		if (items.length === 0) return [];

		const allowed = await this.workflowFinderService.findWorkflowIdsWithScopeForUser(
			items.map(({ existing }) => existing.id),
			context.user,
			['workflow:delete'],
		);

		return items.flatMap(({ sourceWorkflowId, existing, archiveTransition }) => {
			if (allowed.has(existing.id)) return [];
			return [
				{
					sourceWorkflowId,
					existingWorkflowId: existing.id,
					name: existing.name,
					projectId: context.projectId,
					transition: archiveTransition,
				},
			];
		});
	}

	/**
	 * For `source`-policy creates, a workflow id is only safe to reuse if it
	 * exists nowhere else in the instance (ids are a global primary key). Any hit
	 * — even in another project — blocks the import.
	 */
	private async collectIdConflicts(candidateIds: string[]): Promise<WorkflowIdConflict[]> {
		const existing =
			await this.workflowImportMatchService.findOwningProjectsByWorkflowId(candidateIds);

		return candidateIds.flatMap((id) => {
			const location = existing.get(id);
			if (!location) return [];
			return [
				{
					sourceWorkflowId: id,
					existingWorkflowId: id,
					existingProjectId: location.projectId,
					isArchived: location.isArchived,
					name: location.name,
				},
			];
		});
	}

	/**
	 * Writes the planned workflows. Publishing is deliberately not done here: activation rejects a
	 * parent whose sub-workflow is not yet published, so it has to wait until every workflow in the
	 * package exists — see `WorkflowPublisher.applyToPackage`.
	 */
	async apply(
		context: WorkflowImportContext,
		plan: WorkflowImportPlan,
		bindings: PackageImportBindings,
	): Promise<WorkflowImportResult> {
		const workflowBindings = new Map([
			...bindings.workflows,
			...collectPlannedWorkflowBindings(plan.items),
		]);
		const resolvedBindings: PackageImportBindings = { ...bindings, workflows: workflowBindings };
		const createItems = plan.items.filter((item) => item.action === 'create');
		const batchContext =
			createItems.length === 0
				? undefined
				: await this.workflowCreationService.prepareBatchContext(
						context.user,
						context.projectId,
						createItems.flatMap((item) => {
							const folderId = item.parentFolderId ?? context.folderId;
							return folderId ? [folderId] : [];
						}),
						createItems.map(({ entity }) => entity),
						resolvedBindings.credentials,
						unresolvedCredentialIds(context),
					);

		const outcomes: PersistedWorkflowOutcome[] = [];
		// Keep plan order. A move, an archive transition or an unresolved reference needs
		// the result of earlier writes before it can proceed.
		for (const batch of workflowBatches(plan.items, Boolean(context.unresolvedCredentials?.size))) {
			if (batch.action === 'create') {
				assert(batchContext);
				const workflows = await this.workflowCreationService.createWorkflowsFromImport(
					context.user,
					batch.items.map((item) => ({
						workflow: prepareEntityForPersist(item.entity, resolvedBindings, context, item),
						parentFolderId: item.parentFolderId ?? context.folderId ?? undefined,
						sourceWorkflowId: item.sourceWorkflowId,
						tagIds: retainedTagIds(item, context),
					})),
					batchContext,
					context.publicApi,
					context.ctx,
				);
				for (const [i, item] of batch.items.entries())
					outcomes.push({
						status: 'created',
						projectId: context.projectId,
						workflow: workflows[i],
						sourceWorkflowId: item.sourceWorkflowId,
						item,
					});
			} else if (batch.action === 'update') {
				const workflows = await this.workflowService.updateWorkflowsFromImport(
					context.user,
					context.projectId,
					batch.items.map((item) => ({
						workflowId: item.existing.id,
						update: prepareEntityForPersist(item.entity, resolvedBindings, context, {
							action: 'update',
						}),
						tagIds: retainedTagIds(item, context),
						allowArchivedUpdate: item.existing.isArchived,
					})),
					context.publicApi,
					context.ctx,
				);
				for (const [i, item] of batch.items.entries())
					outcomes.push({
						status: 'updated',
						projectId: context.projectId,
						workflow: workflows[i],
						sourceWorkflowId: item.sourceWorkflowId,
						item,
					});
			} else {
				const { item } = batch;
				const { sourceWorkflowId } = item;
				if (item.action === 'skip')
					outcomes.push({ status: 'skipped', workflow: item.existing, sourceWorkflowId });
				else {
					const workflow = await this.updateWorkflow(context, item, resolvedBindings);
					outcomes.push({
						status: 'updated',
						projectId: context.projectId,
						workflow,
						sourceWorkflowId,
						item,
					});
				}
			}
		}
		return { outcomes, bindings: resolvedBindings };
	}

	private async updateWorkflow(
		context: WorkflowImportContext,
		item: UpdatePlanItem,
		bindings: PackageImportBindings,
	): Promise<WorkflowEntity> {
		const tagIds = retainedTagIds(item, context);
		const entity = prepareEntityForPersist(item.entity, bindings, context);
		const allowMissingCredentialIds = unresolvedCredentialIds(context);

		const updated = await this.workflowService.update(
			context.user,
			entity,
			item.existing.id,
			{
				publicApi: context.publicApi,
				source: 'import',
				allowArchivedUpdate: item.existing.isArchived,
				...(item.moveToFolderId !== undefined
					? { parentFolderId: item.moveToFolderId ?? PROJECT_ROOT }
					: {}),
				// `settings.errorWorkflow` is a package reference this importer rebinds. The
				// handler it now points at can still be unwritten (later in this loop) and is
				// unpublished until the package-wide sweep, so the write-time check on that
				// reference cannot apply here.
				allowUnresolvedErrorWorkflow: true,
				...(allowMissingCredentialIds ? { allowMissingCredentialIds } : {}),
				...(tagIds !== undefined ? { tagIds } : {}),
			},
			context.ctx,
		);

		if (item.archiveTransition !== null) {
			return await this.transitionArchive(context, item, item.archiveTransition);
		}

		return updated;
	}

	private async transitionArchive(
		context: WorkflowImportContext,
		item: UpdatePlanItem,
		transition: WorkflowArchiveTransition,
	): Promise<WorkflowEntity> {
		const workflow =
			transition === 'archive'
				? await this.workflowService.archive(
						context.user,
						item.existing.id,
						{ skipArchived: true, publicApi: context.publicApi },
						context.ctx,
					)
				: await this.workflowService.unarchive(
						context.user,
						item.existing.id,
						{ publicApi: context.publicApi },
						context.ctx,
					);

		// The plan already checked `workflow:delete`; this only trips if access changed since.
		if (!workflow) {
			throw new ForbiddenError(
				`You do not have permission to ${transition} workflow ${item.existing.id}.`,
			);
		}

		return workflow;
	}
}

type UpdatePlanItem = Extract<WorkflowPlanItem, { action: 'update' }>;
type CreatePlanItem = Extract<WorkflowPlanItem, { action: 'create' }>;
type WorkflowBatch =
	| { action: 'create'; items: CreatePlanItem[] }
	| { action: 'update'; items: UpdatePlanItem[] }
	| { action: 'single'; item: Exclude<WorkflowPlanItem, CreatePlanItem> };

function readyBatch(batch: Exclude<WorkflowBatch, { action: 'single' }>): WorkflowBatch {
	return batch.action === 'update' && batch.items.length === 1
		? { action: 'single', item: batch.items[0] }
		: batch;
}

function* workflowBatches(
	items: WorkflowPlanItem[],
	unresolved: boolean,
): Generator<WorkflowBatch> {
	let pending: Exclude<WorkflowBatch, { action: 'single' }> | undefined;
	let nodes = 0;
	let bytes = 0;
	const targets = new Set<string>();
	for (const item of items) {
		const single =
			item.action === 'skip' ||
			(item.action === 'update' &&
				(unresolved || item.archiveTransition !== null || item.moveToFolderId !== undefined));
		const size = item.sourceBytes ?? 0;
		if (
			pending &&
			(single ||
				pending.action !== item.action ||
				pending.items.length === BATCH_SIZE[pending.action] ||
				nodes + item.entity.nodes.length > BATCH_NODES ||
				bytes + size > BATCH_BYTES ||
				(item.action === 'update' && targets.has(item.existing.id)))
		) {
			yield readyBatch(pending);
			pending = undefined;
			nodes = 0;
			bytes = 0;
			targets.clear();
		}
		if (single) {
			yield { action: 'single', item };
			continue;
		}
		if (item.action === 'create') {
			if (pending?.action !== 'create') pending = { action: 'create', items: [] };
			pending.items.push(item);
		} else {
			if (pending?.action !== 'update') pending = { action: 'update', items: [] };
			pending.items.push(item);
			targets.add(item.existing.id);
		}
		nodes += item.entity.nodes.length;
		bytes += size;
	}
	if (pending) yield readyBatch(pending);
}

type ArchiveTransitionPlanItem = UpdatePlanItem & {
	archiveTransition: WorkflowArchiveTransition;
};

function hasArchiveTransition(item: WorkflowPlanItem): item is ArchiveTransitionPlanItem {
	return item.action === 'update' && item.archiveTransition !== null;
}

function planItemTargetId(item: WorkflowPlanItem): string {
	return item.action === 'create' ? item.decidedId : item.existing.id;
}

export function collectPlannedWorkflowBindings(items: WorkflowPlanItem[]): ImportBindingMap {
	return new Map(items.map((item) => [item.sourceWorkflowId, planItemTargetId(item)]));
}

/** Only workflow selectors can have parameters that the importer must rewrite. */
function copyNodeForWrite(node: INode): INode {
	const copy = { ...node };
	if (isNodeWithWorkflowSelector(node)) copy.parameters = structuredClone(node.parameters);
	if (node.credentials) {
		copy.credentials = Object.fromEntries(
			Object.entries(node.credentials).map(([type, details]) => [type, { ...details }]),
		);
	}
	return copy;
}

/** Isolate edits to the package bindings. Individual updates can also run external hooks. */
function prepareEntityForPersist(
	source: WorkflowEntity,
	bindings: PackageImportBindings,
	{ unresolvedCredentials }: Pick<WorkflowImportContext, 'unresolvedCredentials'>,
	batch?: { action: 'create'; decidedId: string } | { action: 'update' },
): WorkflowEntity {
	const entity = Object.assign(new WorkflowEntity(), source, {
		nodes: batch ? source.nodes.map(copyNodeForWrite) : structuredClone(source.nodes),
		...(source.settings ? { settings: structuredClone(source.settings) } : {}),
		...(batch?.action === 'create' ? { id: batch.decidedId } : {}),
	});
	applyCredentialBindingsInPlace(entity, bindings.credentials, unresolvedCredentials);
	for (const reference of workflowReferences) reference.apply(entity, bindings);
	return entity;
}

function retainedTagIds(item: PreparedWorkflow, context: WorkflowImportContext) {
	return item.tagIds && [...new Set(item.tagIds)].filter((id) => !context.droppedTagIds.has(id));
}

function unresolvedCredentialIds({
	unresolvedCredentials,
}: Pick<WorkflowImportContext, 'unresolvedCredentials'>): ReadonlySet<string> | undefined {
	return unresolvedCredentials && new Set(unresolvedCredentials.keys());
}

/**
 * Mutates node credential ids on `entity` using the resolved import binding map. A reference that
 * stays unresolved has no credential to read the name from, so it takes the name of its
 * requirement row. An older package workflow holds no credential name.
 */
function applyCredentialBindingsInPlace(
	entity: WorkflowEntity,
	credentialBindings: ImportBindingMap,
	unresolvedCredentials: ReadonlyMap<string, string | undefined> = new Map(),
): void {
	visitWorkflowCredentials(entity.nodes, (_credentialType, details) => {
		if (!details.id) return false;

		const targetId = credentialBindings.get(details.id);
		if (!targetId) {
			const name = unresolvedCredentials.get(details.id);
			if (name === undefined) return false;
			details.name = name;
			return true;
		}
		if (targetId === details.id) return false;

		details.id = targetId;
		return true;
	});
}

function toPlanItem(
	prepared: PreparedWorkflow,
	existing: WorkflowEntity | null,
	action: ImportDecision['action'],
	idPolicy: WorkflowIdPolicy,
): WorkflowImportDecision {
	if (existing === null) {
		return {
			action: 'create',
			decidedId: decideImportId(idPolicy, prepared.sourceWorkflowId),
			...prepared,
		};
	}

	switch (action) {
		case 'update': {
			return {
				action,
				...prepared,
				existing,
				archiveTransition: decideWorkflowArchiveTransition(
					prepared.sourceArchived,
					existing.isArchived,
				),
			};
		}
		case 'skip':
			return { action, ...prepared, existing };
		case 'create':
			// Only `fail` reaches here with a match; it records a conflict the gate rejects first.
			return {
				action,
				decidedId: decideImportId(idPolicy, prepared.sourceWorkflowId),
				...prepared,
			};
	}
}
