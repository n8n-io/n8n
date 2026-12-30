import { z } from 'zod';

import { executionPublicSchema } from './execution-public.dto';
import {
	executionAnnotationVoteOpenApi,
	retriedExecutionAnnotationOpenApi,
	retriedExecutionCustomDataOpenApi,
	retriedExecutionDataOpenApi,
	retriedExecutionIdOpenApi,
	retriedExecutionModeOpenApi,
	retriedExecutionStartedAtOpenApi,
	retriedExecutionWorkflowDataOpenApi,
} from './retried-execution-public.openapi';
import { objectGuardSchema } from '../../schemas/object-guard.schema';
import { Z } from '../../zod-class';

const executionAnnotationPublicSchema = z.object({
	id: z.number(),
	vote: z.string().nullable().meta(executionAnnotationVoteOpenApi),
	tags: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const retriedExecutionPublicSchema = z.object({
	id: z.string().meta(retriedExecutionIdOpenApi),
	mode: executionPublicSchema.shape.mode.meta(retriedExecutionModeOpenApi),
	startedAt: executionPublicSchema.shape.startedAt.meta(retriedExecutionStartedAtOpenApi),
	workflowId: executionPublicSchema.shape.workflowId,
	finished: executionPublicSchema.shape.finished,
	retryOf: executionPublicSchema.shape.retryOf,
	status: executionPublicSchema.shape.status,
	waitTill: executionPublicSchema.shape.waitTill.optional(),
	data: objectGuardSchema<Record<string, unknown>>().optional().meta(retriedExecutionDataOpenApi),
	workflowData: objectGuardSchema<Record<string, unknown>>()
		.optional()
		.meta(retriedExecutionWorkflowDataOpenApi),
	customData: z.record(z.string(), z.string()).optional().meta(retriedExecutionCustomDataOpenApi),
	annotation: executionAnnotationPublicSchema.optional().meta(retriedExecutionAnnotationOpenApi),
	storedAt: executionPublicSchema.shape.storedAt,
});

export class RetriedExecutionPublicDto extends Z.class(retriedExecutionPublicSchema.shape) {}
