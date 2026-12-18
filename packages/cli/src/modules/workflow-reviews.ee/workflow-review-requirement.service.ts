import type { WorkflowReviewRequirementLevel, WorkflowReviewsPolicy } from '@n8n/api-types';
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
		if (project?.type === 'personal') return null;

		// An unknown owner counts as a team project, so the instance rule fails closed.
		if (effectivePolicy.alwaysRequired === true) return 'instance';
		if (!project) return null;

		const { requiredByInstance, requiredByProject } =
			await this.projectSettingsRepository.getRequirements(project.id, {});
		if (requiredByInstance) return 'instance';
		return requiredByProject ? 'project' : null;
	}
}
