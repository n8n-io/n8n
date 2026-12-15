import '../openapi-extend';

import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from './array-limits';

// in_progress: currently being published
// published: all triggers activated
// partial: some triggers failed to activate
// failed: all triggers failed to activate
// not_published: no version is live
export const workflowPublicationStatusValueSchema = z.enum([
	'in_progress',
	'published',
	'partial',
	'failed',
	'not_published',
]);

export const workflowPublicationTriggerStatusValueSchema = z.enum(['activated', 'failed']);

export const WorkflowPublicationStatusSchema = z.object({
	// overall status of the workflow publication process
	// NOTE: the trigger statuses are finalized at the end of the publication process,
	// so if there is a publication in progress, there may be some mismatch.
	status: workflowPublicationStatusValueSchema,
	// version whose triggers are currently registered; null if nothing is live
	liveVersionId: z.string().nullable(),
	// version being published right now; null unless status === 'in_progress',
	// and null while an unpublish is in progress
	pendingVersionId: z.string().nullable(),
	triggers: z
		.array(
			z.object({
				nodeId: z.string(),
				status: workflowPublicationTriggerStatusValueSchema,
				errorMessage: z.string().nullable(),
			}),
		)
		.max(ARRAY_MAX_LENGTH),
});

export type WorkflowPublicationStatus = z.infer<typeof WorkflowPublicationStatusSchema>;

export const WorkflowPublicationDetailsSchema = WorkflowPublicationStatusSchema.extend({
	versionId: z
		.string()
		.nullable()
		.describe(
			'The version in the latest publication request. If the request record is gone, the version of the trigger rows. `null` if the workflow was never published, and after an unpublish.',
		),
	errorMessage: z.string().nullable().describe('The activation error, if publication failed'),
});

export type WorkflowPublicationDetails = z.infer<typeof WorkflowPublicationDetailsSchema>;

// The list page surfaces only settled/terminal states (no in_progress, no not_published):
// a workflow with no live/failed triggers simply shows no indicator.
export const WorkflowListPublicationStatusSchema = workflowPublicationStatusValueSchema.extract([
	'published',
	'partial',
	'failed',
]);

export type WorkflowListPublicationStatus = z.infer<typeof WorkflowListPublicationStatusSchema>;
