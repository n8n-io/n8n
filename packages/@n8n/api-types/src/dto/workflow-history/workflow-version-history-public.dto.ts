import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { workflowHistoryListItemSchema } from './workflow-history-list-item.dto';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

/**
 * Public list item — same as internal list metadata, minus internal-only fields.
 */
export const workflowVersionListItemPublicSchema = workflowHistoryListItemSchema
	.omit({ autosaved: true })
	.extend({
		createdAt: isoDateTime(),
		updatedAt: isoDateTime(),
	});

export class WorkflowVersionHistoryListPublicDto extends Z.class({
	data: z.array(workflowVersionListItemPublicSchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}
