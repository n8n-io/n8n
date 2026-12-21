import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	listTestRunsQueryFieldDocs,
	testCaseExecutionFieldDocs,
	testCaseExecutionListFieldDocs,
	testRunFieldDocs,
	testRunListFieldDocs,
} from './test-run-public.openapi';
import { nullableObjectGuardSchema } from '../../schemas/object-guard.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

export const testRunStatusSchema = z.enum(['new', 'running', 'completed', 'error', 'cancelled']);
export type TestRunStatusPublic = z.infer<typeof testRunStatusSchema>;

export const testRunFinalResultSchema = z.enum(['success', 'error', 'warning']);

export const testRunSummaryPublicSchema = z.object({
	id: z.string().meta(testRunFieldDocs.id),
	status: testRunStatusSchema,
	runAt: isoDateTime().nullable(),
	completedAt: isoDateTime().nullable(),
	metrics: nullableObjectGuardSchema<Record<string, number | boolean>>().meta(
		testRunFieldDocs.metrics,
	),
	errorCode: z.string().nullable(),
	errorDetails: nullableObjectGuardSchema<Record<string, unknown>>().meta(
		testRunFieldDocs.errorDetails,
	),
	finalResult: testRunFinalResultSchema.nullable().meta(testRunFieldDocs.finalResult),
	testCaseCount: z.number().int().meta(testRunFieldDocs.testCaseCount),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});

export type TestRunSummaryPublic = z.infer<typeof testRunSummaryPublicSchema>;

export class TestRunSummaryPublicDto extends Z.class(testRunSummaryPublicSchema.shape) {}

export class TestRunListPublicDto extends Z.class({
	data: z.array(testRunSummaryPublicSchema),
	nextCursor: z.string().nullable().meta(testRunListFieldDocs.nextCursor),
}) {}

export class ListTestRunsQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
	status: testRunStatusSchema.optional().meta(listTestRunsQueryFieldDocs.status),
}) {}

export class CreatedTestRunPublicDto extends Z.class({
	id: z.string().meta(testRunFieldDocs.id),
	status: testRunStatusSchema,
	createdAt: isoDateTime(),
}) {}

export const testCaseExecutionStatusSchema = z.enum([
	'new',
	'running',
	'evaluation_running',
	'success',
	'error',
	'warning',
	'cancelled',
]);
export type TestCaseExecutionStatusPublic = z.infer<typeof testCaseExecutionStatusSchema>;

export const testCaseExecutionPublicSchema = z.object({
	id: z.string().meta(testCaseExecutionFieldDocs.id),
	status: testCaseExecutionStatusSchema,
	runAt: isoDateTime().nullable(),
	completedAt: isoDateTime().nullable(),
	metrics: nullableObjectGuardSchema<Record<string, number | boolean>>().meta(
		testCaseExecutionFieldDocs.metrics,
	),
	errorCode: z.string().nullable(),
	errorDetails: nullableObjectGuardSchema<Record<string, unknown>>().meta(
		testCaseExecutionFieldDocs.errorDetails,
	),
	inputs: nullableObjectGuardSchema<Record<string, unknown>>().meta(
		testCaseExecutionFieldDocs.inputs,
	),
	outputs: nullableObjectGuardSchema<Record<string, unknown>>().meta(
		testCaseExecutionFieldDocs.outputs,
	),
	executionId: z.number().int().nullable().meta(testCaseExecutionFieldDocs.executionId),
});

export type TestCaseExecutionPublic = z.infer<typeof testCaseExecutionPublicSchema>;

export class TestCaseExecutionPublicDto extends Z.class(testCaseExecutionPublicSchema.shape) {}

export class TestCaseExecutionListPublicDto extends Z.class({
	data: z.array(testCaseExecutionPublicSchema),
	nextCursor: z.string().nullable().meta(testCaseExecutionListFieldDocs.nextCursor),
}) {}

export class ListTestCasesQueryPublicDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

export class CancelledTestRunPublicDto extends Z.class({
	id: z.string().meta(testRunFieldDocs.id),
	status: z.literal('cancelled'),
}) {}
