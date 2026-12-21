import type { User, WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';

import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { WorkflowSerializer } from './workflow.serializer';
import { applyWorkflowVersionPolicy, needsActiveVersion } from './workflow-version-policy';
import { packageDirectory, writeWorkflowManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { ExportVersionPolicy } from '../../n8n-packages.types';
import type { WorkflowManifestEntry } from '../../spec/manifest.schema';
import { CredentialRequirementsExtractor } from '../credential/credential-requirements.extractor';
import { CustomFieldExporter } from '../custom-field/custom-field.exporter';
import type { WorkflowCredentialRequirement } from '../credential/credential.types';
import { DataTableRequirementsExtractor } from '../data-table/data-table-requirements.extractor';
import type { WorkflowDataTableRequirement } from '../data-table/data-table.types';
import type { NodeTypeSource } from './node-type-usage';
import { assertEveryRequestedEntityAccessible } from '../package-export.errors';
import type { ExportRequirements } from '../requirements.types';
import { TagRequirementsExtractor } from '../tag/tag-requirements.extractor';
import type { WorkflowTagUsage } from '../tag/tag.types';
import { VariableRequirementsExtractor } from '../variable/variable-requirements.extractor';
import type { WorkflowVariableRequirement } from '../variable/variable.types';

export interface WorkflowExportRequest {
	user: User;
	workflowIds: string[];
	writer: PackageWriter;
	includeTags: boolean;
	includeCustomFieldUserValues?: boolean;
	versionPolicy: ExportVersionPolicy;

	/**
	 * Target of the folder or project holding the workflows, which are written
	 * under `<basePrefix>/workflows/`. Empty for a top-level workflow export.
	 */
	basePrefix?: string;
}

export interface WorkflowExportResult {
	entries: WorkflowManifestEntry[];
	requirements: ExportRequirements;
}

@Service()
export class WorkflowExporter {
	constructor(
		private readonly workflowFinder: WorkflowFinderService,
		private readonly workflowSerializer: WorkflowSerializer,
		private readonly credentialRequirementsExtractor: CredentialRequirementsExtractor,
		private readonly dataTableRequirementsExtractor: DataTableRequirementsExtractor,
		private readonly variableRequirementsExtractor: VariableRequirementsExtractor,
		private readonly tagRequirementsExtractor: TagRequirementsExtractor,
		private readonly customFieldExporter: CustomFieldExporter,
	) {}

	async export(request: WorkflowExportRequest): Promise<WorkflowExportResult> {
		const workflows = await this.workflowFinder.findWorkflowsByIdsForUser(
			request.workflowIds,
			request.user,
			['workflow:export'],
			{
				includeParentFolder: true,
				includeTags: request.includeTags,
				includeActiveVersion: needsActiveVersion(request.versionPolicy),
			},
		);

		await assertEveryRequestedEntityAccessible(
			'workflow',
			request.workflowIds,
			workflows,
			async (ids) => await this.workflowFinder.findExistingWorkflowIds(ids),
		);

		const workflowsForExport = this.orderWorkflowsByRequest(
			request.workflowIds,
			applyWorkflowVersionPolicy(workflows, request.versionPolicy),
		);

		const entries: WorkflowManifestEntry[] = [];
		const credentials: WorkflowCredentialRequirement[] = [];
		const dataTables: WorkflowDataTableRequirement[] = [];
		const variables: WorkflowVariableRequirement[] = [];
		const tags: WorkflowTagUsage[] = [];
		const nodeTypes: NodeTypeSource[] = [];
		const workflowsDir = packageDirectory('workflows', request.basePrefix);
		const customFields = await this.customFieldExporter.collect(
			'workflow',
			workflowsForExport.map(({ id }) => id),
			request.includeCustomFieldUserValues ?? false,
		);

		for (const workflow of workflowsForExport) {
			const [content, metadata] = this.workflowSerializer.serializeForExport(workflow, {
				includeTags: request.includeTags,
			});
			const values = customFields.values.get(workflow.id);
			entries.push(
				await writeWorkflowManifestEntry(
					request.writer,
					workflowsDir,
					workflow,
					values ? { ...content, customFields: values } : content,
					metadata,
				),
			);

			credentials.push(...this.credentialRequirementsExtractor.extractFromWorkflow(workflow));
			dataTables.push(...this.dataTableRequirementsExtractor.extract(workflow));
			variables.push(...this.variableRequirementsExtractor.extract(workflow));
			tags.push(...this.tagRequirementsExtractor.extract(workflow));
			nodeTypes.push({ workflowId: workflow.id, nodes: workflow.nodes ?? [] });
		}

		return {
			entries,
			requirements: {
				credentials,
				dataTables,
				variables,
				tags,
				customFields: customFields.usages,
				nodeTypes,
			},
		};
	}

	private orderWorkflowsByRequest(
		workflowIds: string[],
		workflows: WorkflowEntity[],
	): WorkflowEntity[] {
		const workflowsById = new Map(workflows.map((workflow) => [workflow.id, workflow]));
		const seen = new Set<string>();
		const orderedWorkflows: WorkflowEntity[] = [];

		for (const workflowId of workflowIds) {
			if (seen.has(workflowId)) continue;

			const workflow = workflowsById.get(workflowId);
			if (!workflow) continue;

			seen.add(workflowId);
			orderedWorkflows.push(workflow);
		}

		return orderedWorkflows;
	}
}
