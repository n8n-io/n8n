import { SUPPORTED_WORKFLOW_TOOL_TRIGGERS } from '@n8n/api-types';
import type { IConnections, INode } from 'n8n-workflow';
import type { User } from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';

import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

/** A workflow that can be attached to an agent as a `type: "workflow"` tool. */
export interface AttachableWorkflow {
	id: string;
	name: string;
	/** The published agent can only call published workflows. */
	published: boolean;
	triggerType: string;
}

/**
 * A workflow from another project that the agent builder workflow picker can
 * offer. Shaped like the project search result so the same compatibility
 * filter applies, plus the owning project so the picker can show it.
 */
export interface CrossProjectAttachableWorkflow {
	id: string;
	name: string;
	description: string | null;
	isArchived: boolean;
	activeVersionId: string | null;
	nodes: INode[];
	connections: IConnections;
	updatedAt: Date;
	homeProject: { id: string; name: string } | null;
}

const SUPPORTED_TRIGGER_TYPES: readonly string[] = SUPPORTED_WORKFLOW_TOOL_TRIGGERS;

// The result is embedded in an LLM tool response, so cap it because large tenants
// can have thousands of readable workflows in a project.
const MAX_ATTACHABLE_WORKFLOWS = 10;

/**
 * Lists the workflows a user may attach to an agent as `type: "workflow"` tools.
 * Shared by the CLI agent-builder tool and the instance-ai adapter so the trigger
 * policy lives in one place — and, critically, it goes through
 * `WorkflowFinderService` so results are scoped to the user's `workflow:read`
 * access instead of leaking every workflow name in the project.
 */
@Service()
export class AttachableWorkflowsService {
	constructor(
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly projectService: ProjectService,
	) {}

	async list(user: User, projectId: string, searchTerm = ''): Promise<AttachableWorkflow[]> {
		const [{ workflows }, callableFromAnyProject] = await Promise.all([
			this.workflowFinderService.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { projectId },
			}),
			// Workflows with the caller policy "any" are valid tools for an agent in
			// any project, so they are attachable even without read access.
			this.workflowRepository.findManyCallableByAnyProject(),
		]);
		const normalizedSearchTerm = searchTerm.trim().toLowerCase();

		// A workflow can surface via several share paths; dedupe by id.
		const byId = new Map<string, (typeof workflows)[number]>();
		for (const workflow of [...workflows, ...callableFromAnyProject]) {
			if (!byId.has(workflow.id)) byId.set(workflow.id, workflow);
		}

		return Array.from(byId.values())
			.filter(
				(workflow) =>
					normalizedSearchTerm === '' || workflow.name.toLowerCase().includes(normalizedSearchTerm),
			)
			.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
			.flatMap((workflow) => {
				const hasSupportedTrigger = (workflow.nodes ?? []).some((node) =>
					SUPPORTED_TRIGGER_TYPES.includes(node.type),
				);
				if (!hasSupportedTrigger) return [];
				return [
					{
						id: workflow.id,
						name: workflow.name,
						published: workflow.activeVersionId !== null,
						triggerType: 'executeWorkflow',
					},
				];
			})
			.slice(0, MAX_ATTACHABLE_WORKFLOWS);
	}

	/**
	 * Workflows owned by other projects whose caller policy lets any project
	 * call them, in the shape the agent builder workflow picker needs. Rows
	 * owned by `projectId` are left out: the project search already lists
	 * them. No row cap — the picker lists every match, like the project
	 * search does.
	 *
	 * The rows carry the full workflow definition, so a row is returned only
	 * when the user has effective `workflow:read` on the workflow — through
	 * the owning project or through a share into a project the user can read.
	 */
	async listCallableFromOtherProjects(
		projectId: string,
		user: User,
	): Promise<CrossProjectAttachableWorkflow[]> {
		const callable = await this.workflowRepository.findManyCallableByAnyProject();

		const candidates = callable.filter((workflow) => {
			const owner = workflow.shared?.find((share) => share.role === 'workflow:owner');
			// Rows owned by this project come from the project search instead.
			return owner && owner.projectId !== projectId;
		});
		if (candidates.length === 0) return [];

		// Global read reaches every workflow, sparing the access lookup.
		const readableIds = hasGlobalScope(user, ['workflow:read'], { mode: 'allOf' })
			? new Set(candidates.map((workflow) => workflow.id))
			: await this.workflowFinderService.findWorkflowIdsWithScopeForUser(
					candidates.map((workflow) => workflow.id),
					user,
					['workflow:read'],
				);

		return candidates
			.filter((workflow) => readableIds.has(workflow.id))
			.map((workflow) => {
				const owner = workflow.shared?.find((share) => share.role === 'workflow:owner');
				return {
					id: workflow.id,
					name: workflow.name,
					description: workflow.description,
					isArchived: workflow.isArchived,
					activeVersionId: workflow.activeVersionId,
					nodes: workflow.nodes,
					connections: workflow.connections,
					updatedAt: workflow.updatedAt,
					homeProject: owner?.project ? { id: owner.project.id, name: owner.project.name } : null,
				};
			});
	}
}
