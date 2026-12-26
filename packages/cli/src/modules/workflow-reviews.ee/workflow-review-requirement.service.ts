import type { WorkflowReviewRequirementLevel, WorkflowReviewsPolicy } from '@n8n/api-types';
import type { Project } from '@n8n/db';
import { ProjectWorkflowReviewSettingsRepository, SharedWorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { WorkflowReviewFeatureGate } from './workflow-review-feature-gate.service';

@Service()
export class WorkflowReviewRequirementService {
	constructor(
		private readonly featureGate: WorkflowReviewFeatureGate,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectSettingsRepository: ProjectWorkflowReviewSettingsRepository,
	) {}

	/** Whether the workflow belongs to a personal project, independent of the review policy. */
	async isPersonalProject(workflowId: string): Promise<boolean> {
		const project = await this.sharedWorkflowRepository.getWorkflowOwningProject(workflowId);
		return project?.type === 'personal';
	}

	/**
	 * The highest level that requires an approved review to publish a new version of the
	 * workflow, or `null` when no level requires one.
	 */
	async getReviewRequirement(
		workflowId: string,
		policy?: WorkflowReviewsPolicy | null,
	): Promise<WorkflowReviewRequirementLevel | null> {
		const effectivePolicy =
			policy === undefined ? await this.featureGate.getAvailablePolicy() : policy;
		if (!effectivePolicy) return null;

		const project = await this.sharedWorkflowRepository.getWorkflowOwningProject(workflowId);
		return await this.getRequirementFor(effectivePolicy, project);
	}

	async getProjectReviewRequirement(
		project: Pick<Project, 'id' | 'type'>,
	): Promise<WorkflowReviewRequirementLevel | null> {
		const policy = await this.featureGate.getAvailablePolicy();
		if (!policy) return null;

		return await this.getRequirementFor(policy, project);
	}

	private async getRequirementFor(
		policy: WorkflowReviewsPolicy,
		project: Pick<Project, 'id' | 'type'> | undefined,
	): Promise<WorkflowReviewRequirementLevel | null> {
		if (project?.type === 'personal') return null;

		// An unknown owner counts as a team project, so the instance rule fails closed.
		if (policy.alwaysRequired === true) return 'instance';
		if (!project) return null;

		const { requiredByInstance, requiredByProject } =
			await this.projectSettingsRepository.getRequirements(project.id, {});
		if (requiredByInstance) return 'instance';
		return requiredByProject ? 'project' : null;
	}
}
