import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { extractWorkflowRequirements } from './references/extract-workflow-requirements';
import { applyWorkflowVersionPolicy, needsActiveVersion } from './workflow-version-policy';
import type { WorkflowSubWorkflowRequirement } from './workflow.types';
import type { ExportVersionPolicy } from '../../n8n-packages.types';

export interface WorkflowDependencyResolveRequest {
	user: User;
	workflowIds: string[];
	/** Use the references from the versions written to this package, even if a workflow changes. */
	exported?: { ids: string[]; requirements: WorkflowSubWorkflowRequirement[] };
	/**
	 * How far to follow static sub-workflow references: `transitive` (default)
	 * walks the whole reference graph, `direct` stops after the requested
	 * workflows' own references.
	 */
	traversal?: 'transitive' | 'direct';
	versionPolicy: ExportVersionPolicy;
}

@Service()
export class WorkflowDependencyResolver {
	constructor(private readonly workflowFinder: WorkflowFinderService) {}

	async resolve(
		request: WorkflowDependencyResolveRequest,
	): Promise<WorkflowSubWorkflowRequirement[]> {
		const seen = new Set(request.exported?.ids);
		const requirements = request.exported?.requirements.slice() ?? [];
		let pending = [...new Set(request.workflowIds)].filter((id) => !seen.has(id));
		for (const id of pending) seen.add(id);
		let next = 0;

		// Read each level in request order. The first level can also contain workflows
		// that an Agent references and that the export has not written yet.
		do {
			if (pending.length > 0) {
				await this.appendRequirements(request, pending, requirements);
			}
			if (request.traversal === 'direct') break;

			pending = [];
			while (next < requirements.length) {
				const { referencedWorkflowId } = requirements[next++];
				if (seen.has(referencedWorkflowId)) continue;
				seen.add(referencedWorkflowId);
				pending.push(referencedWorkflowId);
			}
		} while (pending.length > 0);

		return requirements;
	}

	private async appendRequirements(
		{ user, versionPolicy }: WorkflowDependencyResolveRequest,
		workflowIds: string[],
		requirements: WorkflowSubWorkflowRequirement[],
	): Promise<void> {
		const loaded = await this.workflowFinder.findWorkflowsByIdsForUser(
			workflowIds,
			user,
			['workflow:export'],
			{ includeActiveVersion: needsActiveVersion(versionPolicy) },
		);
		const workflows = applyWorkflowVersionPolicy(loaded, versionPolicy);
		const workflowsById = new Map(workflows.map((workflow) => [workflow.id, workflow]));

		for (const workflowId of workflowIds) {
			const workflow = workflowsById.get(workflowId);
			// Keep the parent's reference, but do not follow a workflow the user cannot export.
			if (workflow) requirements.push(...extractWorkflowRequirements(workflow));
		}
	}
}
