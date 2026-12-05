import type { WorkflowReviewsPolicy } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { ForbiddenError } from '@n8n/errors';
import { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';

type WorkflowReviewAvailability =
	| { available: true; policy: WorkflowReviewsPolicy }
	| { available: false; errorMessage: string };

export type WorkflowReviewGateState =
	| { available: true; policy: WorkflowReviewsPolicy }
	| { available: false; unreadable: boolean };

/**
 * Single gate for the workflow reviews feature: license and the instance
 * policy. Every entry point of the review services calls it, so a non-HTTP
 * caller is gated too — the controller's `@Licensed` decorator only covers
 * the routes.
 */
@Service()
export class WorkflowReviewFeatureGate {
	constructor(
		private readonly licenseState: LicenseState,
		private readonly workflowReviewPolicyService: WorkflowReviewPolicyService,
	) {}

	async isAvailable(): Promise<boolean> {
		return (await this.getAvailability()).available;
	}

	/**
	 * One read of the license and stored policy, for callers that must not mix an
	 * availability answer with a later unreadable-policy answer.
	 */
	async getState(): Promise<WorkflowReviewGateState> {
		if (!this.licenseState.isWorkflowReviewsLicensed()) {
			return { available: false, unreadable: false };
		}

		const state = await this.workflowReviewPolicyService.getState();
		if (state.unreadable) return { available: false, unreadable: true };
		if (!state.policy.enabled) return { available: false, unreadable: false };

		return { available: true, policy: state.policy };
	}

	/**
	 * True when a stored policy exists but cannot be decoded. Such a policy is not "reviews
	 * are off", so the publish gate fails closed on it instead of treating it as disabled.
	 */
	async hasUnreadablePolicy(): Promise<boolean> {
		if (!this.licenseState.isWorkflowReviewsLicensed()) return false;

		const state = await this.workflowReviewPolicyService.getState();
		return state.unreadable;
	}

	/** The instance policy when reviews are available, so a caller reads it only once. */
	async getAvailablePolicy(): Promise<WorkflowReviewsPolicy | null> {
		const availability = await this.getAvailability();
		return availability.available ? availability.policy : null;
	}

	async assertAvailable(): Promise<void> {
		const availability = await this.getAvailability();
		if (!availability.available) {
			throw new ForbiddenError(availability.errorMessage);
		}
	}

	private async getAvailability(): Promise<WorkflowReviewAvailability> {
		if (!this.licenseState.isWorkflowReviewsLicensed()) {
			return {
				available: false,
				errorMessage: 'Workflow reviews are not available on this instance',
			};
		}

		const policy = await this.workflowReviewPolicyService.get();
		if (!policy.enabled) {
			return {
				available: false,
				errorMessage: 'Workflow reviews are disabled on this instance',
			};
		}

		return { available: true, policy };
	}
}
