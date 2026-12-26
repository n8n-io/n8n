import type { WorkflowPublishBlockedReason } from '@n8n/api-types';
import type { Project } from '@n8n/db';
import { WorkflowReviewRequestRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import type { WorkflowPublishGuard, WorkflowPublishTarget } from '@n8n/backend-services';

import { WorkflowReviewFeatureGate } from './workflow-review-feature-gate.service';
import { WorkflowReviewRequirementService } from './workflow-review-requirement.service';

@Service()
export class WorkflowReviewPublishGuard implements WorkflowPublishGuard {
	constructor(
		private readonly featureGate: WorkflowReviewFeatureGate,
		private readonly workflowReviewRequestRepository: WorkflowReviewRequestRepository,
		private readonly requirementService: WorkflowReviewRequirementService,
	) {}

	/**
	 * An open review blocks every publish. A source control pull is blocked only by an open review.
	 * When the instance or the project requires it, a team project version also needs an approved review.
	 */
	async assertCanPublish(workflowId: string, target: WorkflowPublishTarget): Promise<void> {
		// Read the gate state once: an availability read followed by a separate unreadable-policy
		// read can observe a policy that was repaired in between and skip a newly enabled review.
		const gateState = await this.featureGate.getState();
		if (!gateState.available && !gateState.unreadable) return;

		const request = await this.workflowReviewRequestRepository.findOpenRequestForWorkflow(
			workflowId,
			{},
		);
		if (request) {
			const reason: WorkflowPublishBlockedReason =
				request.decision === 'changes_requested' ? 'changes_requested' : 'review_pending';

			throw new WorkflowPublishBlockedError({
				reason,
				workflowReviewRequestId: request.id,
			});
		}

		if (target.fromSourceControlPull) return;

		// A personal project never requires an approved review under a readable policy, and
		// the project type does not depend on the unreadable policy row. Keep that behavior
		// instead of blocking every personal publish while the row is damaged. A team project
		// still needs its approval: an unreadable row cannot rule out a requirement.
		if (!gateState.available) {
			if (await this.requirementService.isPersonalProject(workflowId)) return;
		} else {
			const requirement = await this.requirementService.getReviewRequirement(
				workflowId,
				gateState.policy,
			);
			if (requirement === null) return;
		}
		if (
			await this.workflowReviewRequestRepository.hasApprovedReviewForVersion(
				workflowId,
				target.versionId,
				{},
			)
		) {
			return;
		}

		throw new WorkflowPublishBlockedError({
			reason: 'review_required',
			versionId: target.versionId,
		});
	}

	async findWorkflowsRequiringReviewAfterMove(
		versions: Array<{ workflowId: string; versionId: string }>,
		project: Pick<Project, 'id' | 'type'>,
	): Promise<Set<string>> {
		if (versions.length === 0) return new Set();
		if ((await this.requirementService.getProjectReviewRequirement(project)) === null) {
			return new Set();
		}

		const approved = await this.workflowReviewRequestRepository.findWorkflowIdsWithApprovedVersion(
			versions,
			{},
		);
		return new Set(
			versions
				.map(({ workflowId }) => workflowId)
				.filter((workflowId) => !approved.has(workflowId)),
		);
	}
}
