// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { z } from 'zod';

import { UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES } from '../../schemas/instance-ai.schema';
import { Z } from '../../zod-class';

/** The local calendar day of the user, as `YYYY-MM-DD`. The modal opens at most once every few days. */
const day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	// A real calendar day: `2026-02-30` does not round-trip.
	.refine((value) => {
		const date = new Date(`${value}T00:00:00.000Z`);
		return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
	});

export class UnpublishedWorkflowsReminderDayDto extends Z.class({ day }) {}

/** The day that the modal opened and the workflows that it showed, for the workflow cards. */
export class UnpublishedWorkflowsReminderShownDto extends Z.class({
	day,
	workflows: z
		.array(
			z.object({
				id: z.string().min(1).max(36),
				name: z.string().max(128),
				status: z.enum(UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES),
				updatedAt: z.string().datetime(),
				testedAt: z.string().datetime(),
			}),
		)
		.max(3),
}) {}
// EOF Experiment cleanup
