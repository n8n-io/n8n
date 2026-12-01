// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import {
	UNPUBLISHED_WORKFLOWS_REMINDER_FLAG,
	UnpublishedWorkflowsReminderDayDto,
	UnpublishedWorkflowsReminderShownDto,
	type UnpublishedWorkflowsReminderCandidatesResponse,
	type UnpublishedWorkflowsReminderShownResponse,
} from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { Body, Get, Post, ProjectScope, Query, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';

import { UnpublishedWorkflowsReminderService } from './unpublished-workflows-reminder.service';

@RestController('/projects/:projectId/unpublished-workflows-reminder')
export class UnpublishedWorkflowsReminderController {
	constructor(
		private readonly unpublishedWorkflowsReminder: UnpublishedWorkflowsReminderService,
		private readonly postHogClient: PostHogClient,
	) {}

	/**
	 * Unpublished workflows of the user's personal project that the unpublished workflows reminder can offer.
	 * Only users with a variant of the experiment flag get them. Control is a variant too,
	 * because its exposure also needs the workflows.
	 */
	@Get('/workflows')
	@ProjectScope('workflow:list')
	async listWorkflows(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Query query: UnpublishedWorkflowsReminderDayDto,
	): Promise<UnpublishedWorkflowsReminderCandidatesResponse> {
		await this.ensureInExperiment(req.user);
		return await this.unpublishedWorkflowsReminder.findCandidates(
			req.user,
			req.params.projectId,
			query.day,
		);
	}

	/**
	 * The current status of the workflows that the last modal showed, for the workflow cards.
	 * Read-only: the stored list does not change.
	 */
	@Get('/shown')
	@ProjectScope('workflow:list')
	async listShownWorkflows(
		req: AuthenticatedRequest<{ projectId: string }>,
	): Promise<UnpublishedWorkflowsReminderShownResponse> {
		await this.ensureInExperiment(req.user);
		return {
			workflows: await this.unpublishedWorkflowsReminder.findShownWorkflows(
				req.user,
				req.params.projectId,
			),
			lastShownDay: req.user.settings?.unpublishedWorkflowsReminder?.lastShownDay,
		};
	}

	/**
	 * Records that the modal opened on this day, so that no browser opens it again before the next interval,
	 * and which workflows it showed, so that the workflow cards highlight them in every browser.
	 */
	@Post('/shown')
	@ProjectScope('workflow:list')
	async markShown(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Body payload: UnpublishedWorkflowsReminderShownDto,
	): Promise<void> {
		await this.ensureInExperiment(req.user);
		await this.unpublishedWorkflowsReminder.markShown(req.user, req.params.projectId, payload);
	}

	private async ensureInExperiment(user: User) {
		const flags = await this.postHogClient.getFeatureFlags(user);
		const variant = flags?.[UNPUBLISHED_WORKFLOWS_REMINDER_FLAG];
		// 404 rather than 403: users outside the experiment must not see the endpoint.
		if (variant !== 'control' && variant !== 'variant') throw new NotFoundError('Not found');
	}
}
// EOF Experiment cleanup
