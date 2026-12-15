import '../../openapi-extend';
import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	type ExecutionLimitPeriodUnit,
} from '../../schemas/execution-limit-settings.schema';
import { Z } from '../../zod-class';

const executionUsageShape = {
	periodUnit: executionLimitPeriodUnitSchema.openapi({
		description: 'The period over which executions are counted.',
		example: 'month',
	}),
	startsAt: isoDateTime().openapi({
		description: 'Start of the current period, at 00:00 UTC.',
		example: '2026-11-01T00:00:00.000Z',
	}),
	resetsAt: isoDateTime().openapi({
		description: 'Start of the next period, at 00:00 UTC.',
		example: '2026-12-01T00:00:00.000Z',
	}),
	maxExecutions: executionLimitMaxExecutionsSchema.nullable().openapi({
		description:
			'Maximum executions allowed for the scope per period, or null when the scope has no limit.',
		example: 100_000,
	}),
	executions: z.number().int().min(0).openapi({
		description:
			'Total executions of the instance or the project in the current period that count toward the limit. It is not a count for one workflow.',
		example: 42_500,
	}),
	remaining: z.number().int().min(0).nullable().openapi({
		description:
			'Executions left before the limit is reached, never below 0, or null when the scope has no limit.',
		example: 57_500,
	}),
};

/** Read-only execution usage of a scope. Shared by the internal and the public API. */
export class ExecutionUsageDto extends Z.class(executionUsageShape) {}

/** Same structure as `ExecutionUsage` in the execution limits backend module. */
export type ExecutionUsageSource = {
	period: { unit: ExecutionLimitPeriodUnit; firstDay: string; resetsAt: Date };
	executions: number;
};

export function toExecutionUsage(
	usage: ExecutionUsageSource,
	maxExecutions: number | null,
): ExecutionUsageDto {
	return {
		periodUnit: usage.period.unit,
		startsAt: `${usage.period.firstDay}T00:00:00.000Z`,
		resetsAt: usage.period.resetsAt.toISOString(),
		maxExecutions,
		executions: usage.executions,
		remaining: maxExecutions === null ? null : Math.max(0, maxExecutions - usage.executions),
	};
}
