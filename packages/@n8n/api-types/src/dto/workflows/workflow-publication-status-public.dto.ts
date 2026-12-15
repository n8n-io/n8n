import '../../openapi-extend';

import { z } from 'zod';

import {
	workflowPublicationStatusValueSchema,
	workflowPublicationTriggerStatusValueSchema,
} from '../../schemas/workflow-publication-status.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const publicationStatusPublicSchema = workflowPublicationStatusValueSchema.openapi({
	description:
		'`in_progress`: n8n is registering the triggers. `published`: all triggers are active. ' +
		'`partial`: some triggers failed. `failed`: the publication failed. ' +
		'The triggers of `liveVersionId` stay active, if any. `not_published`: no version is live.',
});

const triggerPublicationStatusPublicSchema = z.object({
	nodeId: z.string().openapi({
		description: 'ID of the trigger node.',
	}),
	status: workflowPublicationTriggerStatusValueSchema.openapi({
		description:
			'`activated`: the trigger is active. `failed`: n8n could not activate the trigger.',
	}),
	errorMessage: z.string().nullable().openapi({
		description: 'Why the trigger failed. `null` when the trigger is active.',
	}),
});

export const workflowPublicationStatusPublicSchema = z.object({
	status: publicationStatusPublicSchema,
	versionId: z
		.string()
		.nullable()
		.openapi({
			description:
				'ID of the version in the latest publication request. If the request record is gone, the ' +
				'version of the trigger rows. `null` if the workflow was never published, and after an unpublish.',
		}),
	liveVersionId: z.string().nullable().openapi({
		description: 'ID of the version whose triggers are active. `null` when no trigger is active.',
	}),
	pendingVersionId: z
		.string()
		.nullable()
		.openapi({
			description:
				'ID of the version that n8n is publishing now. `null` unless `status` is `in_progress`, ' +
				'and `null` while an unpublish is in progress.',
		}),
	errorMessage: z.string().nullable().openapi({
		description: 'Why the publication failed or is partial. `null` otherwise.',
	}),
	triggers: z.array(triggerPublicationStatusPublicSchema).max(ARRAY_MAX_LENGTH).openapi({
		description: 'The status of each trigger in the workflow.',
	}),
});

export class WorkflowPublicationStatusPublicDto extends Z.class(
	workflowPublicationStatusPublicSchema.shape,
) {}
