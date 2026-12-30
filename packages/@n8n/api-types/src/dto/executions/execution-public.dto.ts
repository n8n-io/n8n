import { z } from 'zod';

import {
	customDataOpenApi,
	dataOpenApi,
	deletedExecutionIdOpenApi,
	executionFieldDocs,
	tracingContextOpenApi,
	workflowDataOpenApi,
} from './execution-public.openapi';
import { objectGuardSchema } from '../../schemas/object-guard.schema';
import { Z } from '../../zod-class';

const anyObjectSchema = objectGuardSchema<Record<string, unknown>>();

const tracingContextSchema = z
	.object({ traceparent: z.string(), tracestate: z.string().optional() })
	.nullable();

const executionBaseShape = {
	finished: z.boolean().meta(executionFieldDocs.finished),
	mode: z.string().meta(executionFieldDocs.mode),
	retryOf: z.string().nullable().meta(executionFieldDocs.retryOf),
	retrySuccessId: z.string().nullable().meta(executionFieldDocs.retrySuccessId),
	status: z.string().meta(executionFieldDocs.status),
	createdAt: z.string().meta(executionFieldDocs.createdAt),
	startedAt: z.string().nullable().meta(executionFieldDocs.startedAt),
	stoppedAt: z.string().nullable().meta(executionFieldDocs.stoppedAt),
	deletedAt: z.string().nullable().meta(executionFieldDocs.deletedAt),
	workflowId: z.string().meta(executionFieldDocs.workflowId),
	waitTill: z.string().nullable().meta(executionFieldDocs.waitTill),
	storedAt: z.string().meta(executionFieldDocs.storedAt),
	tracingContext: tracingContextSchema.meta(tracingContextOpenApi),
	deduplicationKey: z.string().nullable().meta(executionFieldDocs.deduplicationKey),
	jsonSizeBytes: z.number().meta(executionFieldDocs.jsonSizeBytes),
	binaryDataSizeBytes: z.number().meta(executionFieldDocs.binaryDataSizeBytes),
	workflowVersionId: z.string().nullable().meta(executionFieldDocs.workflowVersionId),
	usedPrivateCredentials: z.boolean().meta(executionFieldDocs.usedPrivateCredentials),
};

export const executionPublicSchema = z.object({
	id: z.string().meta(executionFieldDocs.id),
	...executionBaseShape,
	data: anyObjectSchema.optional().meta(dataOpenApi),
	customData: z.record(z.string(), z.string()).optional().meta(customDataOpenApi),
	workflowData: anyObjectSchema.optional().meta(workflowDataOpenApi),
	dataTooLargeToDisplay: z.boolean().optional().meta(executionFieldDocs.dataTooLargeToDisplay),
});

export class ExecutionPublicDto extends Z.class(executionPublicSchema.shape) {}

export const deletedExecutionPublicSchema = z.object({
	id: z.number().meta(deletedExecutionIdOpenApi),
	...executionBaseShape,
});

export class DeletedExecutionPublicDto extends Z.class(deletedExecutionPublicSchema.shape) {}

export const executionListItemPublicSchema = executionPublicSchema
	.pick({
		id: true,
		finished: true,
		mode: true,
		retryOf: true,
		retrySuccessId: true,
		status: true,
		startedAt: true,
		stoppedAt: true,
		workflowId: true,
		waitTill: true,
	})
	.extend({
		storedAt: executionPublicSchema.shape.storedAt.optional(),
		jsonSizeBytes: executionPublicSchema.shape.jsonSizeBytes.optional(),
		workflowVersionId: executionPublicSchema.shape.workflowVersionId.optional(),
		data: executionPublicSchema.shape.data,
		workflowData: executionPublicSchema.shape.workflowData,
		customData: executionPublicSchema.shape.customData,
		dataTooLargeToDisplay: executionPublicSchema.shape.dataTooLargeToDisplay,
	});

export class ExecutionListPublicDto extends Z.class({
	data: z.array(executionListItemPublicSchema),
	nextCursor: z
		.string()
		.nullable()
		.meta({
			description:
				'Paginate through executions by setting the cursor parameter to a nextCursor attribute ' +
				'returned by a previous request. Default value fetches the first "page" of the collection. ' +
				'A page can be empty and still have a nextCursor. Continue until nextCursor is null.',
			example: 'eyJsYXN0SWQiOiIxMDAwIiwibGltaXQiOjEwMH0=',
		}),
}) {}
