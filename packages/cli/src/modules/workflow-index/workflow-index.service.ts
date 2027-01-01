import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type {
	CredentialDependencyInfo,
	IWorkflowDb,
	OperationContext,
	WorkflowEntity,
} from '@n8n/db';
import {
	FoldTransactionLostError,
	WorkflowDependencies,
	WorkflowDependencyRepository,
	WorkflowRepository,
	withSavepoint,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ErrorReporter, SpanStatus, Tracing } from 'n8n-core';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import {
	DATA_TABLE_NODE_TYPES,
	INode,
	IWorkflowBase,
	IWorkflowSettings,
	isNodeWithWorkflowSelector,
	MESSAGE_AN_AGENT_NODE_TYPE,
	MESSAGE_AN_AGENT_TOOL_NODE_TYPE,
} from 'n8n-workflow';

// A safety limit to prevent infinite loops in indexing.
const LOOP_LIMIT = 1_000_000_000;

// Placeholder key for workflows with no dependencies.
const WORKFLOW_INDEXED_PLACEHOLDER_KEY = '__INDEXED__';

// The length of the `dependencyKey` column. Postgres rejects a longer value, and with it
// all rows of the workflow, because they are written in one insert.
const MAX_DEPENDENCY_KEY_LENGTH = 255;

/**
 * Service for managing the workflow dependency index. The index tracks dependencies such as node types,
 * credentials, workflow calls, and webhook paths used by each workflow. The service builds the index on server start
 * and updates it in response to workflow-related events.
 *
 */
@Service()
export class WorkflowIndexService {
	private readonly batchSize: number;

	constructor(
		private readonly dependencyRepository: WorkflowDependencyRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly eventService: EventService,
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly tracing: Tracing,
		workflowsConfig: WorkflowsConfig,
	) {
		this.batchSize = workflowsConfig.indexingBatchSize;
	}

	init() {
		this.eventService.on('server-started', async (): Promise<void> => {
			this.logger.info('Building workflow dependency index...');
			await this.buildIndex().catch((e) => this.errorReporter.error(e));
		});
		this.eventService.on('workflow-created', async ({ workflow, draftIndexed }) => {
			if (draftIndexed) return;
			await this.updateIndexForDraft(workflow);
		});
		this.eventService.on('workflow-saved', async ({ workflow, draftIndexed }) => {
			if (draftIndexed) return;
			await this.updateIndexForDraft(workflow);
		});
		this.eventService.on('workflow-deleted', async ({ workflowId }) => {
			await this.removeDependenciesForWorkflow(workflowId);
		});
		// `WorkflowService` writes the index of a published version itself, because not every
		// process that publishes listens to events.
		this.eventService.on('workflow-deactivated', async ({ workflow, workflowId }) => {
			if (workflow.activeVersionId !== null) return;
			await this.removePublishedDependenciesForWorkflow(workflowId);
		});
	}

	async buildIndex() {
		return await this.tracing.startSpan(
			{ name: 'WorkflowIndex build', op: 'workflow-index.build' },
			async (span) => {
				const draft = await this.buildIndexInternal(
					async (batchSize, afterId) =>
						await this.workflowRepository.findWorkflowsNeedingIndexing(batchSize, afterId),
					'draft',
				);

				const published = await this.buildIndexInternal(
					async (batchSize, afterId) =>
						await this.workflowRepository.findWorkflowsNeedingPublishedVersionIndexing(
							batchSize,
							afterId,
						),
					'published',
				);

				const unpublishedWorkflowIds =
					await this.dependencyRepository.findUnpublishedWorkflowIdsWithPublishedDependencies({});
				for (const workflowId of unpublishedWorkflowIds) {
					await this.removePublishedDependenciesForWorkflow(workflowId);
				}

				const summary = `Processed ${draft.processedCount} draft workflows, ${published.processedCount} published workflows, ${unpublishedWorkflowIds.length} unpublished workflows.`;
				const notIndexedCount = draft.notIndexedCount + published.notIndexedCount;
				if (notIndexedCount > 0) {
					// Lists that filter by trigger node type do not show workflows without index rows.
					this.logger.warn(
						`The workflow dependency index is not complete. ${summary} Could not index ${draft.notIndexedCount} draft workflows and ${published.notIndexedCount} published workflows. The next start of a main instance tries again.`,
					);
				} else {
					this.logger.info(`Finished building workflow dependency index. ${summary}`);
				}
				span.setStatus({ code: SpanStatus.ok });
			},
		);
	}

	private async buildIndexInternal(
		unindexedWorkflowFinder: (batchSize: number, afterId?: string) => Promise<IWorkflowDb[]>,
		dependencyType: 'draft' | 'published',
	): Promise<{ processedCount: number; notIndexedCount: number }> {
		const batchSize = this.batchSize;
		let processedCount = 0;
		let notIndexedCount = 0;
		// The finder returns workflows ordered by id. A workflow that was not indexed (the write
		// failed, or it was skipped) is still returned by the finder, so the next batch starts
		// after the last id of this batch. Otherwise the same failing workflows come back in
		// each batch, and the workflows after them are never indexed.
		let afterId: string | undefined;

		while (processedCount < LOOP_LIMIT) {
			const workflows = await unindexedWorkflowFinder(batchSize, afterId);

			if (workflows.length === 0) {
				break;
			}

			// Build the index for each workflow in the batch.
			for (const workflow of workflows) {
				let indexed: boolean;
				if (dependencyType === 'draft') {
					indexed = await this.updateIndexForDraft(workflow);
				} else {
					const publishedNodes = workflow.activeVersion?.nodes;
					if (!publishedNodes) {
						this.logger.warn(
							`Workflow ${workflow.id} has activeVersionId but no activeVersion nodes. Skipping published index.`,
						);
						notIndexedCount++;
						continue;
					}
					indexed = await this.updateIndexForPublished(
						workflow,
						workflow.activeVersionId!,
						publishedNodes,
					);
				}
				if (!indexed) notIndexedCount++;
			}

			processedCount += workflows.length;
			afterId = workflows[workflows.length - 1].id;
			this.logger.debug(`Indexed ${processedCount} ${dependencyType} workflows so far`);

			// If we got fewer workflows than the batch size, we're done.
			if (workflows.length < batchSize) {
				break;
			}
		}

		if (processedCount >= LOOP_LIMIT) {
			const message = `Stopping ${dependencyType} workflow indexing because we hit the limit of ${LOOP_LIMIT} workflows. There's probably a bug causing an infinite loop.`;
			this.logger.warn(message);
			this.errorReporter.warn(new Error(message));
		}

		if (notIndexedCount > 0) {
			this.logger.warn(
				`Could not index ${notIndexedCount} ${dependencyType} workflows. The next start of a main instance tries again.`,
			);
		}

		return { processedCount, notIndexedCount };
	}

	async indexNewWorkflows(workflows: IWorkflowBase[], ctx: OperationContext): Promise<boolean> {
		return await this.indexBatch(workflows, ctx, 'create');
	}

	/** Call after the import transaction has locked and saved all workflows in the batch. */
	async indexUpdatedWorkflows(
		workflows: WorkflowEntity[],
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.indexBatch(workflows, ctx, 'update');
	}

	/** Call after the transaction sets each active version. Supply the published nodes. */
	async indexPublishedWorkflows(
		workflows: WorkflowEntity[],
		ctx: OperationContext,
	): Promise<boolean> {
		if (workflows.some((workflow) => !workflow.activeVersionId)) return false;
		return await this.indexBatch(workflows, ctx, 'publish');
	}

	/** If indexing fails, the caller can retry each workflow after commit. */
	private async indexBatch(
		workflows: IWorkflowBase[],
		ctx: OperationContext,
		operation: 'create' | 'update' | 'publish',
	): Promise<boolean> {
		if (workflows.length === 0) return true;
		let savepointCreated = false;
		try {
			await withSavepoint(ctx, 'workflow_index', async (indexCtx) => {
				savepointCreated = true;
				let stale: Map<string, number> | undefined;
				if (operation === 'update') {
					stale = await this.dependencyRepository.clearStaleDraftsForLockedWorkflows(
						workflows.map(({ id }) => id),
						indexCtx,
					);
					if (stale.size === 0) return;
				} else if (operation === 'publish') {
					await this.dependencyRepository.clearPublishedDependenciesForLockedWorkflows(
						workflows.map(({ id }) => id),
						indexCtx,
					);
				}

				const rows = workflows.flatMap((workflow) => {
					if (stale && !stale.has(workflow.id)) return [];
					const dependencies = new WorkflowDependencies(
						workflow.id,
						stale?.get(workflow.id) ?? workflow.versionCounter,
						operation === 'publish' ? workflow.activeVersionId : null,
					);
					this.collectDependencies(dependencies, workflow.nodes, workflow.settings);
					return dependencies.dependencies;
				});
				await this.dependencyRepository.insertBatchDependencies(rows, indexCtx);
			});
			return true;
		} catch (error) {
			// Retry after commit only if the database restored the savepoint.
			if (!savepointCreated || error instanceof FoldTransactionLostError) throw error;
			this.logger.warn(`Could not index dependencies in the workflow ${operation} transaction.`);
			this.errorReporter.warn(ensureError(error));
			return false;
		}
	}

	/** @returns `false` if the index rows could not be written */
	async updateIndexForDraft(workflow: IWorkflowBase): Promise<boolean> {
		const dependencyUpdates = new WorkflowDependencies(
			workflow.id,
			workflow.versionCounter,
			/*publishedVersionId=*/ null,
		);
		return await this.updateIndexInternal(
			dependencyUpdates,
			workflow.nodes,
			workflow.name,
			workflow.settings,
		);
	}

	/** @returns `false` if the index rows could not be written */
	async updateIndexForPublished(
		workflow: IWorkflowBase,
		publishedVersionId: string,
		publishedNodes: INode[],
	): Promise<boolean> {
		const dependencyUpdates = new WorkflowDependencies(
			workflow.id,
			workflow.versionCounter,
			publishedVersionId,
		);
		return await this.updateIndexInternal(
			dependencyUpdates,
			publishedNodes,
			workflow.name,
			workflow.settings,
		);
	}

	async removeDependenciesForWorkflow(workflowId: string) {
		return await this.tracing.startSpan(
			{
				name: 'WorkflowIndex remove',
				op: 'workflow-index.remove',
				attributes: this.tracing.pickWorkflowAttributes({ id: workflowId }),
			},
			async (span) => {
				await this.dependencyRepository.removeDependenciesForWorkflow(workflowId, {});
				span.setStatus({ code: SpanStatus.ok });
			},
		);
	}

	async removePublishedDependenciesForWorkflow(workflowId: string) {
		try {
			await this.dependencyRepository.removePublishedDependenciesForUnpublishedWorkflow(
				workflowId,
				{},
			);
		} catch (e) {
			const error = ensureError(e);
			this.logger.error(
				`Failed to remove published dependency index for workflow ${workflowId}: ${error.message}`,
			);
			this.errorReporter.error(error);
		}
	}

	/**
	 * Update the dependency index for a given workflow.
	 *
	 * NOTE: the draft index is written through events (`workflow-created`, `workflow-saved`),
	 * and directly by imports. The published index is written directly by `WorkflowService`
	 * on each publish path, not through an event, because not every process that publishes
	 * listens to events.
	 *
	 * IMPORTANT: The indexer's input set (`nodes` and `settings`) is mirrored by
	 * the `workflow_version_increment` DB trigger, which only bumps
	 * `versionCounter` when one of those columns changes. If you add code that
	 * indexes any other column on `workflow_entity`, then update the trigger's gate
	 * condition too. Otherwise the staleness check in `findWorkflowsNeedingIndexing`
	 * will miss reindex work. See
	 * `packages/@n8n/db/src/migrations/sqlite/1784000000003-LimitWorkflowVersionTriggerToContent.ts`
	 * (and the postgres equivalent) for the gate condition to extend.
	 */
	private async updateIndexInternal(
		dependencyUpdates: WorkflowDependencies,
		nodes: INode[],
		workflowName?: string,
		settings?: IWorkflowSettings,
	): Promise<boolean> {
		const indexType = dependencyUpdates.publishedVersionId ? 'published' : 'draft';
		const workflowId = dependencyUpdates.workflowId;

		return await this.tracing.startSpan(
			{
				name: 'WorkflowIndex update',
				op: 'workflow-index.update',
				attributes: {
					...this.tracing.pickWorkflowAttributes({ id: workflowId, name: workflowName }),
					'n8n.workflow-index.type': indexType,
				},
			},
			async (span) => {
				this.collectDependencies(dependencyUpdates, nodes, settings);

				let updated: boolean;
				try {
					updated = await this.dependencyRepository.updateDependenciesForWorkflow(
						workflowId,
						dependencyUpdates,
						{},
					);
				} catch (e) {
					const error = ensureError(e);
					this.logger.error(
						`Failed to update workflow ${indexType} dependency index for workflow ${workflowId}: ${error.message}`,
					);
					this.errorReporter.error(error);
					span.setStatus({ code: SpanStatus.error });
					return false;
				}
				this.logger.debug(
					`Workflow ${indexType} dependency index ${updated ? 'updated' : 'skipped'} for workflow ${workflowId}`,
				);
				span.setStatus({ code: SpanStatus.ok });
				return true;
			},
		);
	}

	private collectDependencies(
		dependencyUpdates: WorkflowDependencies,
		nodes: INode[],
		settings?: IWorkflowSettings,
	) {
		nodes.forEach((node) => {
			this.addNodeTypeDependencies(node, dependencyUpdates);
			// A node with unexpected content must not stop the indexing of the workflow,
			// or of the workflows after it in `buildIndex`. Lists that filter by node type
			// read this index.
			try {
				this.addCredentialDependencies(node, dependencyUpdates);
				this.addDataTableDependencies(node, dependencyUpdates);
				this.addWorkflowCallDependencies(node, dependencyUpdates);
				this.addWebhookPathDependencies(node, dependencyUpdates);
			} catch (e) {
				const error = ensureError(e);
				this.logger.warn(
					`Failed to index node ${node.id} of workflow ${dependencyUpdates.workflowId}: ${error.message}`,
				);
				this.errorReporter.warn(error);
			}
		});

		this.addErrorWorkflowDependency(settings, dependencyUpdates);

		this.removeOverlongKeys(dependencyUpdates);

		// If no dependencies were extracted, add a placeholder to mark the workflow as indexed
		if (dependencyUpdates.dependencies.length === 0) {
			dependencyUpdates.add({
				dependencyType: 'workflowIndexed',
				dependencyKey: WORKFLOW_INDEXED_PLACEHOLDER_KEY,
				dependencyInfo: null,
			});
		}
	}

	/**
	 * Remove the rows with a key that is too long for the `dependencyKey` column, for example
	 * a long webhook path or a long expression in a workflow selector. Postgres rejects such a
	 * value, and with it all rows of the workflow, also the `nodeType` rows.
	 */
	private removeOverlongKeys(dependencyUpdates: WorkflowDependencies) {
		const { dependencies, workflowId } = dependencyUpdates;
		for (let i = dependencies.length - 1; i >= 0; i--) {
			const { dependencyKey, dependencyType } = dependencies[i];
			// Postgres counts characters (code points), not UTF-16 code units.
			if (typeof dependencyKey !== 'string' || dependencyKey.length <= MAX_DEPENDENCY_KEY_LENGTH)
				continue;
			if ([...dependencyKey].length <= MAX_DEPENDENCY_KEY_LENGTH) continue;
			this.logger.warn(
				`Not indexing a ${dependencyType} dependency of workflow ${workflowId}, because its key is longer than ${MAX_DEPENDENCY_KEY_LENGTH} characters`,
			);
			dependencies.splice(i, 1);
		}
	}

	private addNodeTypeDependencies(node: INode, dependencyUpdates: WorkflowDependencies): void {
		if (!node.type) {
			return;
		}
		const dependencyInfo: Record<string, unknown> = {
			nodeId: node.id,
			nodeVersion: node.typeVersion,
		};
		const agentId = this.getCalledAgentIdFrom(node);
		if (agentId) {
			dependencyInfo.agentId = agentId;
		}
		dependencyUpdates.add({
			dependencyType: 'nodeType',
			dependencyKey: node.type,
			dependencyInfo,
		});
	}

	/** The saved agent that a Message an Agent node calls, or undefined. **/
	private getCalledAgentIdFrom(node: INode): string | undefined {
		if (node.type !== MESSAGE_AN_AGENT_NODE_TYPE && node.type !== MESSAGE_AN_AGENT_TOOL_NODE_TYPE) {
			return undefined;
		}
		/** An inline agent does not reference a saved agent. A missing source means 'referenced'. **/
		if (node.parameters?.agentSource === 'inline') {
			return undefined;
		}
		const agentIdParam = node.parameters?.agentId;
		const agentId =
			agentIdParam && typeof agentIdParam === 'object' && 'value' in agentIdParam
				? agentIdParam.value
				: undefined;
		/** Expressions resolve at runtime, so they are not static dependencies. **/
		if (typeof agentId !== 'string' || agentId === '' || agentId.trim().startsWith('=')) {
			return undefined;
		}
		return agentId;
	}

	private addCredentialDependencies(node: INode, dependencyUpdates: WorkflowDependencies): void {
		if (!node.credentials) {
			return;
		}
		for (const credentialDetails of Object.values(node.credentials)) {
			const { id } = credentialDetails;
			if (!id) {
				continue;
			}
			// Only the node's own `disabled` counts, as in the check before a run. An enabled
			// sub-node of a disabled node keeps a row without the flag.
			dependencyUpdates.add({
				dependencyType: 'credentialId',
				dependencyKey: id,
				dependencyInfo: {
					nodeId: node.id,
					nodeVersion: node.typeVersion,
					...(node.disabled === true && { disabled: true }),
				} satisfies CredentialDependencyInfo,
			});
		}
	}

	private addDataTableDependencies(node: INode, dependencyUpdates: WorkflowDependencies): void {
		if (!DATA_TABLE_NODE_TYPES.includes(node.type)) {
			return;
		}
		const dataTableId = node.parameters?.['dataTableId'] as
			| { mode?: string; value?: string }
			| undefined;
		if (!dataTableId?.value || typeof dataTableId.value !== 'string') {
			return;
		}
		// Skip expression-based IDs that can't be statically resolved
		if (dataTableId.value.includes('{')) {
			return;
		}

		dependencyUpdates.add({
			dependencyType: 'dataTableId',
			dependencyKey: dataTableId.value,
			dependencyInfo: { nodeId: node.id, nodeVersion: node.typeVersion, mode: dataTableId.mode },
		});
	}

	private addWorkflowCallDependencies(node: INode, dependencyUpdates: WorkflowDependencies): void {
		// Covers the Execute Sub-workflow node, the sub-workflow tool, and the workflow retriever.
		if (!isNodeWithWorkflowSelector(node)) {
			return;
		}
		const calledWorkflowId: string | undefined = this.getCalledWorkflowIdFrom(node);
		if (!calledWorkflowId) {
			return;
		}
		// Expressions resolve at runtime, so they are not static dependencies.
		if (calledWorkflowId.trim().startsWith('=')) {
			return;
		}
		dependencyUpdates.add({
			dependencyType: 'workflowCall',
			dependencyKey: calledWorkflowId,
			dependencyInfo: { nodeId: node.id, nodeVersion: node.typeVersion },
		});
	}

	private addWebhookPathDependencies(node: INode, dependencyUpdates: WorkflowDependencies): void {
		if (node.type !== 'n8n-nodes-base.webhook') {
			return;
		}
		const webhookPath = node.parameters?.path as string;
		if (webhookPath) {
			dependencyUpdates.add({
				dependencyType: 'webhookPath',
				dependencyKey: webhookPath,
				dependencyInfo: { nodeId: node.id, nodeVersion: node.typeVersion },
			});
		}
	}

	private addErrorWorkflowDependency(
		settings: IWorkflowSettings | undefined,
		dependencyUpdates: WorkflowDependencies,
	): void {
		const errorWorkflowId = settings?.errorWorkflow;
		if (!errorWorkflowId || errorWorkflowId === 'DEFAULT') {
			return;
		}
		dependencyUpdates.add({
			dependencyType: 'errorWorkflow',
			dependencyKey: errorWorkflowId,
			dependencyInfo: null,
		});
	}

	private getCalledWorkflowIdFrom(node: INode): string | undefined {
		if (node.parameters?.['source'] === 'parameter') {
			return undefined; // The sub-workflow is provided directly in the parameters, so no dependency to track.
		}
		if (node.parameters?.['source'] === 'localFile') {
			return undefined; // The sub-workflow is provided via a local file, so no dependency to track.
		}
		if (node.parameters?.['source'] === 'url') {
			return undefined; // The sub-workflow is provided via a URL, so no dependency to track.
		}
		if (!node.parameters || !('workflowId' in node.parameters)) {
			// This happens when the node is first added to the canvas.
			return undefined; // The workflowId is not present in the parameters, so no dependency to track.
		}
		// We have a workflowId. This might be either directly as a string, or an object.
		if (typeof node.parameters?.['workflowId'] === 'string') {
			return node.parameters?.['workflowId'];
		}
		if (
			node.parameters &&
			typeof node.parameters['workflowId'] === 'object' &&
			node.parameters['workflowId'] !== null &&
			'value' in node.parameters['workflowId'] &&
			typeof node.parameters['workflowId']['value'] === 'string'
		) {
			return node.parameters['workflowId']['value'];
		}
		const workflowIdParam = node.parameters['workflowId'];
		const workflowIdValueType =
			workflowIdParam === null
				? 'null'
				: Array.isArray(workflowIdParam)
					? 'array'
					: typeof workflowIdParam;
		this.errorReporter.warn(
			`While indexing, could not determine called workflow ID from ${node.type} node ${node.id}`,
			{
				extra: {
					nodeType: node.type,
					workflowIdValueType,
				},
			},
		);
		return undefined;
	}
}
