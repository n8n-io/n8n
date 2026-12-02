import type { WorkflowPublishBlockedReason } from '@n8n/api-types';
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
		const available = await this.featureGate.isAvailable();
		// An unreadable policy must not be treated as "reviews are off"; it is handled as a
		// missing approval below, after an open review has had the chance to report itself.
		const unreadable = !available && (await this.featureGate.hasUnreadablePolicy());
		if (!available && !unreadable) return;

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
		if (unreadable) {
			if (await this.requirementService.isPersonalProject(workflowId)) return;
		} else if ((await this.requirementService.getReviewRequirement(workflowId)) === null) {
			return;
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
}
