// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { z } from 'zod';

import { Z } from '../../zod-class';

/** The workflows that the modal showed, in its order. The server stamps the time itself. */
export class UnpublishedWorkflowsReminderShownDto extends Z.class({
	workflowIds: z.array(z.string().min(1).max(36)).min(1).max(3),
}) {}
// EOF Experiment cleanup
